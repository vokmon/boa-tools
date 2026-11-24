import { describe, expect, test } from "bun:test";
import { OfflineSale, describeSaleLength, doubledEnd, parseEmails, type OfflineSaleDependencies, type SalePlan } from "@/tools/offline-sale/OfflineSale";
import type { WixMember, WixOrder } from "@/clients/wix/types";
import { addDuration } from "@/lib/date";
import { Progress } from "@/lib/progress";

const trial: SalePlan = { id: "trial", name: "Trial", duration: { count: 7, unit: "DAY" } };
const month: SalePlan = { id: "m1", name: "Bot 1 Month", duration: { count: 1, unit: "MONTH" } };
const months3: SalePlan = { id: "m3", name: "Bot 3 Months", duration: { count: 3, unit: "MONTH" } };
const now = new Date("2026-11-23T05:00:00Z");
// Wix ends a 1-month order at the end of the day, Bangkok time
const naturalEnd = new Date("2026-12-23T16:59:59.999Z");

function member(id: string, status: WixMember["status"] = "APPROVED"): WixMember {
  return { _id: id, status, loginEmail: `${id}@x.test`, contact: { firstName: `F${id}` } };
}
const order = (memberId: string, planId: string, status: string, id = `o-${memberId}-${planId}`): WixOrder =>
  ({ _id: id, buyer: { memberId }, planId, planName: planId, status, startDate: new Date("2026-11-22T17:00:00Z"), endDate: new Date("2026-11-29T16:59:59.999Z") }) as WixOrder;

function setup(o: { orders?: WixOrder[]; failCreate?: string; failPostpone?: string } = {}) {
  const calls: string[] = [];
  const members = new Map([["a@x.test", member("a")], ["b@x.test", member("b")], ["c@x.test", member("c")], ["p@x.test", member("p", "PENDING")]]);
  const deps: OfflineSaleDependencies = {
    members: { findByEmails: async (emails) => new Map([...emails].flatMap((e): [string, WixMember][] => (members.has(e) ? [[e, members.get(e)!]] : []))) },
    orders: {
      listOrdersFor: async (ids) => (o.orders ?? []).filter((x) => ids.includes(x.buyer!.memberId!)),
      createOfflineOrder: async (planId, memberId, opts) => {
        if (memberId === o.failCreate) throw new Error("PLAN_NOT_AVAILABLE");
        calls.push(`create ${memberId} ${planId} paid=${opts?.paid}`);
        return { _id: `new-${memberId}`, planId, status: "ACTIVE", startDate: now, endDate: naturalEnd } as WixOrder;
      },
      getOrder: async () => undefined,
      postponeEndDate: async (id, end) => {
        if (id === `new-${o.failPostpone}`) throw new Error("INVALID_END_DATE");
        calls.push(`postpone ${id} ${end.toISOString()}`);
      },
      cancelOrder: async (id) => void calls.push(`cancel ${id}`),
    },
  };
  let output = "";
  const progress = new Progress({ write: (t) => (output += t), isTTY: false });
  const run = (emails: string[], extra: { dryRun?: boolean; double?: boolean; plan?: SalePlan } = {}) =>
    new OfflineSale(deps).run({
      emails,
      plan: extra.plan ?? month,
      trial,
      allPlanIds: ["trial", "m1", "m3"],
      double: extra.double ?? true,
      dryRun: extra.dryRun ?? false,
      timeZone: "Asia/Bangkok",
      progress,
      now,
    });
  return { calls, run, output: () => output };
}

describe("offline-sale helpers", () => {
  test("emails: any separator, lower-cased, duplicates and typos dropped", () => {
    expect(parseEmails("A@x.test, b@x.test\nb@X.test;c@x.test  oops @nope")).toEqual({ emails: ["a@x.test", "b@x.test", "c@x.test"], invalid: ["oops", "@nope"] });
  });

  test("doubled length is twice the plan plus the Trial", () => {
    expect(describeSaleLength(month, trial, true)).toBe("2 months + 7 days");
    expect(describeSaleLength(months3, trial, true)).toBe("6 months + 7 days");
    expect(describeSaleLength({ id: "y", name: "Year", duration: { count: 12, unit: "MONTH" } }, trial, true)).toBe("24 months + 7 days");
    expect(describeSaleLength(month, trial, false)).toBe("1 month");
  });

  test("doubled end: Wix's own end + the plan again + 7 days", () => {
    expect(doubledEnd(naturalEnd, month, trial).toISOString()).toBe("2027-01-30T16:59:59.999Z");
    // Bot 3 Months bought 23/11: Wix ends 23/02, doubled ends 23/05 + 7 days
    expect(doubledEnd(new Date("2027-02-23T16:59:59.999Z"), months3, trial).toISOString()).toBe("2027-05-30T16:59:59.999Z");
  });

  test("adding a month to the 31st lands on the month's last day", () => {
    expect(addDuration(new Date("2027-01-31T16:59:59.999Z"), { count: 1, unit: "MONTH" }).toISOString()).toBe("2027-02-28T16:59:59.999Z");
  });
});

describe("offline-sale", () => {
  const orders = [
    order("a", "trial", "ACTIVE"),
    order("b", "trial", "ENDED"),
    // c already bought a plan: skipped
    order("c", "trial", "CANCELED"),
    order("c", "m3", "ACTIVE"),
  ];

  test("a live run: create (paid), extend, then cancel the running Trial, in that order", async () => {
    const { calls, run, output } = setup({ orders });
    const summary = await run(["a@x.test", "b@x.test", "c@x.test", "p@x.test", "zz@x.test"]);
    expect(calls).toEqual([
      "create a m1 paid=true",
      "postpone new-a 2027-01-30T16:59:59.999Z",
      "cancel o-a-trial",
      // b's Trial already ended: nothing to cancel
      "create b m1 paid=true",
      "postpone new-b 2027-01-30T16:59:59.999Z",
    ]);
    expect(summary).toMatchObject({ emails: 5, toSell: 2, skipped: 3, sold: 2, extended: 2, trialsCancelled: 1, failed: 0 });
    expect(output()).toContain("Fc <c@x.test>: already has m3 (ACTIVE, 23/11/2026 → 29/11/2026), skipped");
    expect(output()).toContain("Fp <p@x.test>: status PENDING, skipped");
    expect(output()).toContain("zz@x.test: no member with this email, skipped");
  });

  test("a dry run writes nothing", async () => {
    const { calls, run, output } = setup({ orders });
    const summary = await run(["a@x.test", "b@x.test"], { dryRun: true });
    expect(calls).toEqual([]);
    expect(summary).toMatchObject({ dryRun: true, sold: 2, extended: 2, trialsCancelled: 1 });
    expect(output()).toContain("would extend to about 30/01/2027 (2 months + 7 days)");
  });

  test("not doubled: the plain plan, no extension", async () => {
    const { calls, run } = setup({ orders });
    await run(["a@x.test"], { double: false });
    expect(calls).toEqual(["create a m1 paid=true", "cancel o-a-trial"]);
  });

  test("if the sale fails, the Trial is kept and the next member still runs", async () => {
    const { calls, run, output } = setup({ orders, failCreate: "a" });
    const summary = await run(["a@x.test", "b@x.test"]);
    expect(calls).toEqual(["create b m1 paid=true", "postpone new-b 2027-01-30T16:59:59.999Z"]);
    expect(summary.failed).toBe(1);
    expect(output()).toContain("❌ 💳 Bot 1 Month: PLAN_NOT_AVAILABLE; nothing else done for this member");
  });

  test("if extending fails, the order stays and the Trial is kept", async () => {
    const { calls, run, output } = setup({ orders, failPostpone: "a" });
    const summary = await run(["a@x.test"]);
    expect(calls).toEqual(["create a m1 paid=true"]);
    expect(summary).toMatchObject({ sold: 1, extended: 0, trialsCancelled: 0, failed: 1 });
    expect(output()).toContain("extend it by hand");
  });
});
