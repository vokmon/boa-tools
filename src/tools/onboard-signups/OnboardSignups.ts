import type { MembersService } from "@/clients/wix/MembersService";
import type { MemberGroupsService } from "@/clients/wix/MemberGroupsService";
import type { RoleAssigner } from "@/clients/wix/SiteRolesFunction";
import type { PlansService } from "@/clients/wix/PlansService";
import type { PricingPlanOrdersService } from "@/clients/wix/PricingPlanOrdersService";
import type { OnlineProgramsService } from "@/clients/wix/OnlineProgramsService";
import type { WixMember, WixOrder, WixParticipant, WixPlan } from "@/clients/wix/types";
import { formatDateTime, type DateWindow } from "@/lib/date";
import type { Progress, Task } from "@/lib/progress";

export interface OnboardingConfig {
  /** Site Member Access roles, by id (from the role's page in the dashboard). */
  roles: readonly { id: string; title: string }[];
  planName: string;
  programTitle: string;
}

export interface OnboardDependencies {
  members: Pick<MembersService, "listMembersCreatedBetween" | "latestMember" | "findByEmail">;
  groups: Pick<MemberGroupsService, "listGroups">;
  /** The site's assignRoles function; without it roles are skipped (Wix has no API key access to custom roles). */
  roles?: RoleAssigner;
  plans: Pick<PlansService, "listPlans">;
  orders: Pick<PricingPlanOrdersService, "listOrdersFor" | "createOfflineOrder">;
  programs: Pick<OnlineProgramsService, "listPrograms" | "listParticipantsOf" | "invite">;
}

export interface OnboardOptions {
  window: DateWindow;
  /** Shown in the title, e.g. "23/11/2026". */
  dayLabel: string;
  timeZone: string;
  dryRun: boolean;
  /** Only this member, whenever they signed up (for trying it on one person). The window is ignored. */
  email?: string;
  config: OnboardingConfig;
  progress: Progress;
}

/** done = changed (or would change, in a dry run); already = nothing needed; failed = Wix refused. */
export interface Counts {
  done: number;
  already: number;
  failed: number;
}

export interface OnboardSummary {
  dryRun: boolean;
  signedUp: number;
  /** Not approved (pending or blocked): left alone. */
  skipped: number;
  roles: Counts;
  trial: Counts;
  program: Counts;
}

type Outcome = keyof Counts;

interface Targets {
  roles: { id: string; title: string }[];
  plan: { id: string; name: string };
  program: { id: string; title: string };
}

const sameName = (a: string | null | undefined, b: string) => (a ?? "").trim().toLowerCase() === b.trim().toLowerCase();

export function totalChanges(summary: OnboardSummary): number {
  return summary.roles.done + summary.trial.done + summary.program.done;
}

export function totalFailures(summary: OnboardSummary): number {
  return summary.roles.failed + summary.trial.failed + summary.program.failed;
}

/**
 * Gives everyone who signed up in the window the student roles, the Trial plan and an invitation
 * to the beginners' program. Each piece is skipped when the member already has it, so a second
 * run changes nothing. With dryRun, only reads and reports what it would do.
 */
export class OnboardSignups {
  constructor(private readonly deps: OnboardDependencies) {}

  async run(options: OnboardOptions): Promise<OnboardSummary> {
    const { progress, dryRun } = options;
    const mode = dryRun ? "🔍 DRY RUN: nothing will be changed" : "🚀 LIVE: changes will be made in Wix";
    const scope = options.email ? `member ${options.email}` : `sign-ups of ${options.dayLabel} (${options.timeZone})`;
    progress.title(`Onboard ${scope} · ${mode}`, "🎓");

    progress.step(options.email ? `Member ${options.email}` : `Who signed up on ${options.dayLabel}`);
    const found = progress.task("👥", "Wix site members");
    const signedUp = options.email
      ? [await this.deps.members.findByEmail(options.email)].filter((m): m is WixMember => m !== undefined)
      : // Oldest first, the order they signed up in.
        (await this.deps.members.listMembersCreatedBetween(options.window.start, options.window.end)).reverse();
    const approved = signedUp.filter((m) => m.status === "APPROVED");
    for (const [index, member] of signedUp.entries()) {
      const left = member.status === "APPROVED" ? "" : ` · ⚠️ ${member.status}, left alone`;
      const at = options.email ? formatDateTime(new Date(member._createdDate ?? 0), options.timeZone) : signedUpAt(member, options.timeZone);
      found.info("👤", `${String(index + 1).padStart(2)}. ${at}  ${describeMember(member)}${left}`);
    }
    if (signedUp.length === 0 && options.email) {
      found.fail(`no member with login email ${options.email}`);
    } else if (signedUp.length === 0) {
      const latest = await this.deps.members.latestMember();
      if (latest?._createdDate) {
        const at = formatDateTime(new Date(latest._createdDate), options.timeZone);
        found.info("🕐", `latest sign-up: ${at} (${describeMember(latest)}); for that day: --date ${at.slice(0, 10)}`);
      }
      found.done(`nobody signed up on ${options.dayLabel}`);
    } else {
      found.done(`${signedUp.length} signed up${approved.length < signedUp.length ? `, ${approved.length} to set up` : ""}`);
    }

    const summary: OnboardSummary = {
      dryRun,
      signedUp: signedUp.length,
      skipped: signedUp.length - approved.length,
      roles: { done: 0, already: 0, failed: 0 },
      trial: { done: 0, already: 0, failed: 0 },
      program: { done: 0, already: 0, failed: 0 },
    };
    if (approved.length === 0) return summary;

    progress.step("Setup");
    const targets = await this.findTargets(options.config, progress);

    progress.step("What they already have");
    const reading = progress.task("📥", "Trial orders and program participants");
    const ids = approved.map((m) => m._id!);
    const [orders, participants] = await Promise.all([
      this.deps.orders.listOrdersFor(ids, [targets.plan.id]),
      this.deps.programs.listParticipantsOf(targets.program.id, ids),
    ]);
    const trialByMember = new Map<string, WixOrder>();
    for (const order of orders) {
      const id = order.buyer?.memberId;
      if (id && order.planId === targets.plan.id && !trialByMember.has(id)) trialByMember.set(id, order);
    }
    const participantByMember = new Map<string, WixParticipant>();
    for (const p of participants) if (p.memberId && p.programId === targets.program.id) participantByMember.set(p.memberId, p);
    reading.done(`${orders.length} Trial orders, ${participants.length} in the program`);

    progress.step(dryRun ? "Members (dry run)" : "Members");
    for (const [index, member] of approved.entries()) {
      const id = member._id!;
      const task = progress.task("👤", `[${index + 1}/${approved.length}] ${describeMember(member)} · signed up ${signedUpAt(member, options.timeZone)}`);
      const outcomes: Outcome[] = [];

      if (targets.roles.length) outcomes.push(...(await this.assignRoles(task, summary.roles, dryRun, id, targets.roles)));

      const trial = trialByMember.get(id);
      outcomes.push(await this.step(task, summary.trial, dryRun, {
        has: trial !== undefined,
        already: `🎟️  ${targets.plan.name}: already has one (${describeOrder(trial, options.timeZone)})`,
        would: `🎟️  ${targets.plan.name}: would create subscription`,
        done: `🎟️  ${targets.plan.name}: subscription created`,
        failed: `🎟️  ${targets.plan.name}`,
        act: () => this.deps.orders.createOfflineOrder(targets.plan.id, id),
      }));

      const participant = participantByMember.get(id);
      outcomes.push(await this.step(task, summary.program, dryRun, {
        has: participant !== undefined,
        already: `📚 ${targets.program.title}: already in (${participant?.enrollmentStatus ?? "?"}, ${participant?.progressStatus ?? "?"})`,
        would: `📚 ${targets.program.title}: would invite`,
        done: `📚 ${targets.program.title}: invited`,
        failed: `📚 ${targets.program.title}`,
        act: () => this.deps.programs.invite(targets.program.id, [id]),
      }));

      const changed = outcomes.filter((o) => o === "done").length;
      const failed = outcomes.filter((o) => o === "failed").length;
      if (failed > 0) task.fail(`${failed} failed${changed ? `, ${changed} ${dryRun ? "to change" : "changed"}` : ""}`);
      else if (changed === 0) task.done("already set up");
      else task.done(dryRun ? `${changed} to change` : `${changed} changed`);
    }

    progress.step("Summary");
    const verb = dryRun ? "would" : "";
    const line = (counts: Counts, doneWord: string) =>
      `${counts.done} ${verb ? `${verb} ${doneWord}` : doneWord} · ${counts.already} already${counts.failed ? ` · ${counts.failed} failed ❌` : ""}`;
    const result = progress.task("📊", `${approved.length} members checked${summary.skipped ? `, ${summary.skipped} left alone` : ""}`);
    result.info("🎭", `Roles:   ${line(summary.roles, dryRun ? "assign" : "assigned")}`);
    result.info("🎟️ ", `Trial:   ${line(summary.trial, dryRun ? "create" : "created")}`);
    result.info("📚", `Program: ${line(summary.program, dryRun ? "invite" : "invited")}`);
    const failures = totalFailures(summary);
    if (failures) result.fail(`${failures} failed, see ❌ above`);
    else if (dryRun) result.done(`${totalChanges(summary)} changes to make`);
    else result.done(`${totalChanges(summary)} changes made`);
    return summary;
  }

  /** Looks up the roles, plan and program by their dashboard names; fails with what does exist. */
  private async findTargets(config: OnboardingConfig, progress: Progress): Promise<Targets> {
    const groups = await this.deps.groups.listGroups();
    const roles = config.roles.map((role) => {
      const group = groups.find((g) => g.id === role.id);
      if (!group) {
        progress.task("🎭", "Roles (Site Member Access)").fail(`role ${role.title} not found`);
        throw new Error(`No Site Member Access role with id ${role.id} (${role.title}). Custom roles in Wix: ${groups.filter((g) => !g.type || g.type === "None").map((g) => `${g.title} ${g.id}`).join(", ") || "none"}`);
      }
      return { id: role.id, title: group.title ?? role.title };
    });
    const roleNames = roles.map((r) => r.title).join(", ");
    if (!this.deps.roles) {
      const skipped = progress.task("⚠️ ", `Roles ${roleNames}: SKIPPED, the site function is not set up`);
      skipped.info("👉", "one-time setup: src/tools/onboard-signups/README.md, section \"Roles\"");
    } else {
      progress.task("🎭", "Roles (Site Member Access)").done(roleNames);
    }

    const planTask = progress.task("🎟️ ", "Plan");
    const plans = await this.deps.plans.listPlans();
    const plan = plans.find((p) => sameName(p.name, config.planName) && !p.archived);
    if (!plan?._id) {
      planTask.fail(`plan "${config.planName}" not found`);
      throw new Error(`No active plan named "${config.planName}". Plans: ${plans.filter((p) => !p.archived).map((p) => p.name).join(", ") || "none"}`);
    }
    planTask.done(`${plan.name} (${planDuration(plan)})`);

    const programTask = progress.task("📚", "Online program");
    const programs = await this.deps.programs.listPrograms();
    const program = programs.find((p) => sameName(p.description?.title, config.programTitle));
    if (!program?._id) {
      programTask.fail(`program "${config.programTitle}" not found`);
      throw new Error(`No online program titled "${config.programTitle}". Programs: ${programs.map((p) => p.description?.title).join(", ") || "none"}`);
    }
    programTask.done(program.description!.title!);

    return { roles: this.deps.roles ? roles : [], plan: { id: plan._id, name: plan.name ?? config.planName }, program: { id: program._id, title: program.description!.title! } };
  }

  /**
   * Roles go through the site's function in one call per member. Wix cannot tell from outside who
   * already has a custom role, so a dry run says what it would ask for and the live run reports what
   * the site answered: assigned, already had it, or failed.
   */
  private async assignRoles(task: Task, counts: Counts, dryRun: boolean, memberId: string, roles: Targets["roles"]): Promise<Outcome[]> {
    if (dryRun) {
      for (const role of roles) task.info("💭", `🎭 role ${role.title}: would assign (skipped by the site if already there)`);
      counts.done += roles.length;
      return roles.map(() => "done");
    }
    let results;
    try {
      results = await this.deps.roles!.assignRoles(memberId, roles.map((r) => r.id));
    } catch (error) {
      for (const role of roles) task.info("❌", `🎭 role ${role.title}: ${describeError(error)}`);
      counts.failed += roles.length;
      return roles.map(() => "failed");
    }
    return roles.map((role) => {
      const result = results.find((r) => r.roleId === role.id);
      const outcome: Outcome = result?.status === "assigned" ? "done" : result?.status === "already" ? "already" : "failed";
      if (outcome === "done") task.info("✅", `🎭 role ${role.title}: assigned`);
      else if (outcome === "already") task.info("⏭️ ", `🎭 role ${role.title}: already assigned`);
      else task.info("❌", `🎭 role ${role.title}: ${result?.error ?? "no answer from the site"}`);
      counts[outcome]++;
      return outcome;
    });
  }

  /** One piece for one member: skip when it is already there, report in a dry run, otherwise do it. */
  private async step(
    task: Task,
    counts: Counts,
    dryRun: boolean,
    s: { has: boolean; already: string; would: string; done: string; failed: string; act: () => Promise<unknown> },
  ): Promise<Outcome> {
    const outcome = await (async (): Promise<Outcome> => {
      if (s.has) {
        task.info("⏭️ ", s.already);
        return "already";
      }
      if (dryRun) {
        task.info("💭", s.would);
        return "done";
      }
      try {
        await s.act();
        task.info("✅", s.done);
        return "done";
      } catch (error) {
        task.info("❌", `${s.failed}: ${describeError(error)}`);
        return "failed";
      }
    })();
    counts[outcome]++;
    return outcome;
  }
}

function describeMember(member: WixMember): string {
  const name = [member.contact?.firstName, member.contact?.lastName].filter(Boolean).join(" ") || member.profile?.nickname || "(no name)";
  return member.loginEmail ? `${name} <${member.loginEmail}>` : name;
}

function signedUpAt(member: WixMember, timeZone: string): string {
  return member._createdDate ? formatDateTime(new Date(member._createdDate), timeZone).slice(11) : "?";
}

function describeOrder(order: WixOrder | undefined, timeZone: string): string {
  if (!order) return "";
  const until = order.endDate ? `, until ${formatDateTime(new Date(order.endDate), timeZone).slice(0, 10)}` : "";
  return `${order.status ?? "?"}${until}`;
}

function planDuration(plan: WixPlan): string {
  const d = plan.pricing?.singlePaymentForDuration ?? plan.pricing?.subscription?.cycleDuration;
  return d ? `${d.count ?? 1} ${String(d.unit ?? "").toLowerCase()}${(d.count ?? 1) === 1 ? "" : "s"}` : "no end";
}

/** Wix SDK errors often have an empty message and the reason in `details`. */
export function describeError(error: unknown): string {
  if (error instanceof Error && error.message.trim() && !error.message.trim().startsWith("{")) return error.message.trim();
  const details = (error as { details?: { applicationError?: { code?: unknown; description?: string } } })?.details;
  const app = details?.applicationError;
  if (app) return [app.code, app.description].filter((x) => x !== undefined && x !== "").join(" ") || "Wix error";
  if (details) return JSON.stringify(details).slice(0, 200);
  return error instanceof Error ? error.message.slice(0, 200) : String(error);
}
