import { describe, expect, test } from "bun:test";
import { OnboardSignups, describeError, totalChanges, totalFailures, type OnboardDependencies } from "@/tools/onboard-signups/OnboardSignups";
import type { WixMember, WixOrder, WixParticipant } from "@/clients/wix/types";
import { buildPeriod } from "@/lib/date";
import { Progress } from "@/lib/progress";

const day = buildPeriod("23/11/2026", "23/11/2026", "Asia/Bangkok").days[0]!;
const config = { roles: [{ id: "r-student", title: "Student" }, { id: "r-otc", title: "Student OTC" }], planName: "Trial", programTitle: "บทเรียนสำหรับผู้เริ่มต้น" };

function member(id: string, status: WixMember["status"] = "APPROVED"): WixMember {
  return { _id: id, status, loginEmail: `${id}@x.test`, contact: { firstName: `F${id}` }, _createdDate: new Date("2026-11-23T03:00:00Z") };
}

interface Writes {
  roles: string[];
  orders: string[];
  invites: string[];
}

function setup(overrides: Partial<{ hasRole: string[]; orders: WixOrder[]; participants: WixParticipant[]; invited: string[]; failRole: string; noRoles: boolean; nobody: boolean }> = {}) {
  const writes: Writes = { roles: [], orders: [], invites: [] };
  const deps: OnboardDependencies = {
    members: {
      listMembersCreatedBetween: async (start, end) => {
        expect(start).toEqual(day.window.start);
        expect(end).toEqual(day.window.end);
        // Newest first, like Wix
        return overrides.nobody ? [] : [member("c", "PENDING"), member("b"), member("a")];
      },
      findByEmail: async (email) => (email === "b@x.test" ? member("b") : undefined),
      latestMember: async () => ({ ...member("z"), _createdDate: new Date("2026-11-22T08:40:00Z") }),
    },
    groups: {
      listGroups: async () => [
        { id: "r-student", title: "Student", type: "None" },
        { id: "r-otc", title: "Student OTC", type: "None" },
        { id: "badge", title: "BOT Pro", type: "badge" },
      ],
    },
    roles: overrides.noRoles
      ? undefined
      : {
          // Like the site function: already-held roles come back as "already".
          assignRoles: async (memberId, roleIds) =>
            roleIds.map((roleId) => {
              const key = `${memberId}:${roleId}`;
              if (key === overrides.failRole) return { roleId, status: "failed" as const, error: "MEMBER_BLOCKED" };
              if (overrides.hasRole?.includes(key)) return { roleId, status: "already" as const };
              writes.roles.push(key);
              return { roleId, status: "assigned" as const };
            }),
        },
    plans: {
      listPlans: async () => [
        { _id: "old", name: "Trial", archived: true },
        { _id: "trial", name: "Trial", archived: false, pricing: { singlePaymentForDuration: { count: 7, unit: "DAY" } } },
      ],
    },
    orders: {
      listOrdersFor: async (memberIds, planIds) => {
        expect(planIds).toEqual(["trial"]);
        return (overrides.orders ?? []).filter((o) => memberIds.includes(o.buyer!.memberId!));
      },
      createOfflineOrder: async (planId, memberId) => {
        writes.orders.push(`${memberId}:${planId}`);
        return undefined;
      },
    },
    programs: {
      listPrograms: async () => [
        { _id: "p-en", description: { title: "Lessons for beginners (EN)" } },
        { _id: "p-th", description: { title: "บทเรียนสำหรับผู้เริ่มต้น" } },
      ],
      listParticipantsOf: async (programId) => (overrides.participants ?? []).filter((p) => p.programId === programId),
      listInvitedMembers: async (programId, memberIds) => {
        expect(programId).toBe("p-th");
        return new Set((overrides.invited ?? []).filter((id) => memberIds.includes(id)));
      },
      invite: async (programId, memberIds) => {
        writes.invites.push(`${memberIds.join(",")}:${programId}`);
      },
    },
  };
  let output = "";
  const progress = new Progress({ write: (t) => (output += t), isTTY: false });
  const run = (dryRun: boolean, email?: string) =>
    new OnboardSignups(deps).run({ window: day.window, dayLabel: day.label, timeZone: "Asia/Bangkok", dryRun, email, config, progress });
  return { writes, run, output: () => output };
}

// a already has Student, a Trial and the program; b has nothing.
const partlyDone = {
  hasRole: ["a:r-student"],
  orders: [{ buyer: { memberId: "a" }, planId: "trial", status: "ACTIVE" }] as WixOrder[],
  participants: [{ memberId: "a", programId: "p-th", enrollmentStatus: "JOINED" }, { memberId: "b", programId: "p-en" }] as WixParticipant[],
};

describe("onboard-signups", () => {
  test("a dry run reads everything and writes nothing", async () => {
    const { writes, run, output } = setup(partlyDone);
    const summary = await run(true);
    expect(writes).toEqual({ roles: [], orders: [], invites: [] });
    expect(summary).toMatchObject({ dryRun: true, signedUp: 3, skipped: 1 });
    // Wix cannot show custom roles from outside, so a dry run lists every role it would ask for
    expect(summary.roles).toEqual({ done: 4, already: 0, failed: 0 });
    expect(summary.trial).toEqual({ done: 1, already: 1, failed: 0 });
    expect(summary.program).toEqual({ done: 1, already: 1, failed: 0 });
    expect(totalChanges(summary)).toBe(6);
    expect(output()).toContain("DRY RUN");
    expect(output()).toContain("💭 🎭 role Student OTC: would assign");
    // Everyone is listed first, in sign-up order, before setup
    expect(output()).toContain("① Who signed up on 23/11/2026");
    expect(output().indexOf(" 1. 10:00  Fa <a@x.test>")).toBeLessThan(output().indexOf("② Setup"));
    expect(output()).toContain(" 3. 10:00  Fc <c@x.test> · ⚠️ PENDING, left alone");
  });

  test("a live run only adds what is missing, for approved members", async () => {
    const { writes, run } = setup(partlyDone);
    const summary = await run(false);
    expect(writes.roles).toEqual(["a:r-otc", "b:r-student", "b:r-otc"]);
    expect(summary.roles).toEqual({ done: 3, already: 1, failed: 0 });
    expect(writes.orders).toEqual(["b:trial"]);
    // b is in the English program only, so still invited to the Thai one
    expect(writes.invites).toEqual(["b:p-th"]);
    expect(totalFailures(summary)).toBe(0);
  });

  test("a pending invitation counts as already in the program, so nobody is invited twice", async () => {
    const { writes, run, output } = setup({ invited: ["b"] });
    const summary = await run(false);
    expect(writes.invites).toEqual(["a:p-th"]);
    expect(summary.program).toEqual({ done: 1, already: 1, failed: 0 });
    expect(output()).toContain("⏭️  📚 บทเรียนสำหรับผู้เริ่มต้น: already invited, waiting for them to accept");
  });

  test("a failed write is reported and the rest still runs", async () => {
    const { writes, run, output } = setup({ failRole: "b:r-student" });
    const summary = await run(false);
    expect(summary.roles).toEqual({ done: 3, already: 0, failed: 1 });
    expect(writes.orders).toEqual(["a:trial", "b:trial"]);
    expect(output()).toContain("❌ 🎭 role Student: MEMBER_BLOCKED");
    expect(totalFailures(summary)).toBe(1);
  });

  test("nothing to do when everyone is set up", async () => {
    const { writes, run } = setup({
      hasRole: ["a:r-student", "a:r-otc", "b:r-student", "b:r-otc"],
      orders: [{ buyer: { memberId: "a" }, planId: "trial", status: "ENDED" }, { buyer: { memberId: "b" }, planId: "trial", status: "ACTIVE" }] as WixOrder[],
      participants: [{ memberId: "a", programId: "p-th" }, { memberId: "b", programId: "p-th" }] as WixParticipant[],
    });
    const summary = await run(false);
    expect(totalChanges(summary)).toBe(0);
    expect(writes).toEqual({ roles: [], orders: [], invites: [] });
  });

  test("stops before any change when a role is missing", async () => {
    const assigned: string[] = [];
    const missing = new OnboardSignups({
      members: { listMembersCreatedBetween: async () => [member("a")], latestMember: async () => undefined, findByEmail: async () => undefined },
      groups: { listGroups: async () => [{ id: "r-student", title: "Student", type: "None" }] },
      roles: { assignRoles: async (id, roleIds) => roleIds.map((roleId) => (assigned.push(`${id}:${roleId}`), { roleId, status: "assigned" as const })) },
      plans: { listPlans: async () => [] },
      orders: { listOrdersFor: async () => [], createOfflineOrder: async () => undefined },
      programs: { listPrograms: async () => [], listParticipantsOf: async () => [], listInvitedMembers: async () => new Set<string>(), invite: async () => {} },
    });
    const progress = new Progress({ write: () => {}, isTTY: false });
    await expect(missing.run({ window: day.window, dayLabel: day.label, timeZone: "Asia/Bangkok", dryRun: false, config, progress })).rejects.toThrow(
      "No Site Member Access role with id r-otc (Student OTC). Custom roles in Wix: Student r-student",
    );
    expect(assigned).toEqual([]);
  });

  test("without the site function, roles are skipped and the rest still runs", async () => {
    const { writes, run, output } = setup({ noRoles: true });
    const summary = await run(false);
    expect(summary.roles).toEqual({ done: 0, already: 0, failed: 0 });
    expect(writes.orders).toEqual(["a:trial", "b:trial"]);
    expect(output()).toContain("Roles Student, Student OTC: SKIPPED, the site function is not set up");
  });

  test("nobody signed up: says so, shows the latest sign-up and stops", async () => {
    const { writes, run, output } = setup({ nobody: true });
    const summary = await run(false);
    expect(summary.signedUp).toBe(0);
    expect(output()).toContain("latest sign-up: 22/11/2026 15:40 (Fz <z@x.test>); for that day: --date 22/11/2026");
    expect(output()).toContain("nobody signed up on 23/11/2026");
    expect(output()).not.toContain("Setup");
    expect(writes).toEqual({ roles: [], orders: [], invites: [] });
  });

  test("--email sets up only that member", async () => {
    const { writes, run } = setup();
    const first = await run(false, "b@x.test");
    expect(first.signedUp).toBe(1);
    expect(writes.roles).toEqual(["b:r-student", "b:r-otc"]);
    expect(writes.orders).toEqual(["b:trial"]);
    expect(writes.invites).toEqual(["b:p-th"]);
  });

  test("--email with an unknown member stops without changes", async () => {
    const { writes, run, output } = setup();
    await run(false, "nobody@x.test");
    expect(output()).toContain("no member with login email nobody@x.test");
    expect(writes).toEqual({ roles: [], orders: [], invites: [] });
  });

  test("Wix errors with an empty message are described from their details", () => {
    expect(describeError(Object.assign(new Error(""), { details: { applicationError: { code: 403, description: "" } } }))).toBe("403");
    expect(describeError(new Error("boom"))).toBe("boom");
  });
});
