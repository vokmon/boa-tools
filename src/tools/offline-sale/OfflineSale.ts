import type { MembersService } from "@/clients/wix/MembersService";
import type { PricingPlanOrdersService } from "@/clients/wix/PricingPlanOrdersService";
import type { WixMember, WixOrder, WixPlan } from "@/clients/wix/types";
import { addDuration, describeDuration, formatDate, type Duration } from "@/lib/date";
import type { Progress, Task } from "@/lib/progress";
import { describeError, describeMember } from "@/tools/shared/wixText";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export interface OfflineSaleDependencies {
  members: Pick<MembersService, "findByEmails">;
  orders: Pick<PricingPlanOrdersService, "listOrdersFor" | "createOfflineOrder" | "getOrder" | "postponeEndDate" | "cancelOrder">;
}

export interface SalePlan {
  id: string;
  name: string;
  duration: Duration;
}

export interface OfflineSaleOptions {
  emails: string[];
  plan: SalePlan;
  /** The Trial plan: its orders are cancelled, and its length is the bonus when doubling. */
  trial: SalePlan;
  /** Every plan on the site, to spot members who already have an active paid one. */
  allPlanIds: string[];
  /** 1 Month → 2 months + the Trial's length. */
  double: boolean;
  dryRun: boolean;
  timeZone: string;
  progress: Progress;
  now?: Date;
}

export interface OfflineSaleSummary {
  dryRun: boolean;
  emails: number;
  /** Ready to sell to. */
  toSell: number;
  /** Not a member, not approved, or already on a paid plan. */
  skipped: number;
  sold: number;
  extended: number;
  trialsCancelled: number;
  failed: number;
}

/** Statuses that mean the member has (or is about to have) the plan. */
const LIVE_STATUSES = new Set(["ACTIVE", "PENDING", "PAUSED"]);

/** Splits pasted text into emails: commas, spaces, semicolons or new lines. Lower-cased, duplicates dropped. */
export function parseEmails(text: string): { emails: string[]; invalid: string[] } {
  const words = text.split(/[\s,;]+/).map((w) => w.trim().toLowerCase()).filter(Boolean);
  const valid = words.filter((w) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(w));
  return { emails: [...new Set(valid)], invalid: [...new Set(words.filter((w) => !valid.includes(w)))] };
}

/** Length after doubling: twice the plan plus the Trial, e.g. "2 months + 7 days". */
export function describeSaleLength(plan: SalePlan, trial: SalePlan, double: boolean): string {
  if (!double) return describeDuration(plan.duration);
  return `${describeDuration({ ...plan.duration, count: plan.duration.count * 2 })} + ${describeDuration(trial.duration)}`;
}

/** The doubled end: Wix's own end for the plan, plus the plan once more, plus the Trial. */
export function doubledEnd(naturalEnd: Date, plan: SalePlan, trial: SalePlan): Date {
  return addDuration(addDuration(naturalEnd, plan.duration), trial.duration);
}

export function planDuration(plan: WixPlan): Duration | undefined {
  const d = plan.pricing?.singlePaymentForDuration ?? plan.pricing?.subscription?.cycleDuration;
  if (!d?.unit || !["DAY", "WEEK", "MONTH", "YEAR"].includes(d.unit)) return undefined;
  return { count: d.count ?? 1, unit: d.unit as Duration["unit"] };
}

interface Buyer {
  member: WixMember;
  trials: WixOrder[];
}

/**
 * Offline promotion sales: gives each member the chosen plan (marked paid), optionally doubled
 * plus the Trial's length, and cancels their running Trial. Members already on a paid plan are
 * skipped. Per member: create the order, then extend it, then cancel the Trial, so a failure never
 * leaves someone with nothing.
 */
export class OfflineSale {
  constructor(private readonly deps: OfflineSaleDependencies) {}

  async run(options: OfflineSaleOptions): Promise<OfflineSaleSummary> {
    const { progress, dryRun, plan, trial, timeZone } = options;
    const now = options.now ?? new Date();
    const length = describeSaleLength(plan, trial, options.double);
    const mode = dryRun ? "🔍 DRY RUN: nothing will be changed" : "🚀 LIVE: changes will be made in Wix";
    progress.title(`Offline sale: ${plan.name}${options.double ? ` doubled (${length})` : ""} · ${mode}`, "💰");

    progress.step(`Members (${plural(options.emails.length, "email")})`);
    const found = progress.task("👥", "Looking up the emails");
    const members = await this.deps.members.findByEmails(options.emails);
    const memberIds = [...members.values()].map((m) => m._id!);
    const orders = memberIds.length ? await this.deps.orders.listOrdersFor(memberIds, options.allPlanIds) : [];

    const buyers: Buyer[] = [];
    for (const [index, email] of options.emails.entries()) {
      const n = `${String(index + 1).padStart(2)}.`;
      const member = members.get(email);
      if (!member) {
        found.info("❌", `${n} ${email}: no member with this email, skipped`);
        continue;
      }
      if (member.status !== "APPROVED") {
        found.info("⚠️ ", `${n} ${describeMember(member)}: status ${member.status}, skipped`);
        continue;
      }
      const own = orders.filter((o) => o.buyer?.memberId === member._id && LIVE_STATUSES.has(o.status ?? ""));
      const paid = own.find((o) => o.planId !== trial.id);
      if (paid) {
        found.info("⏭️ ", `${n} ${describeMember(member)}: already has ${paid.planName} (${describeOrder(paid, timeZone)}), skipped`);
        continue;
      }
      const trials = own.filter((o) => o.planId === trial.id);
      found.info("👤", `${n} ${describeMember(member)}: ${trials.length ? `Trial ${describeOrder(trials[0]!, timeZone)}` : "no running Trial"}`);
      buyers.push({ member, trials });
    }
    const skipped = options.emails.length - buyers.length;
    found.done(`${buyers.length} to sell to${skipped ? `, ${skipped} skipped` : ""}`);

    const summary: OfflineSaleSummary = { dryRun, emails: options.emails.length, toSell: buyers.length, skipped, sold: 0, extended: 0, trialsCancelled: 0, failed: 0 };
    if (buyers.length === 0) return summary;

    progress.step(dryRun ? "Sell (dry run)" : "Sell");
    for (const [index, buyer] of buyers.entries()) {
      const task = progress.task("👤", `[${index + 1}/${buyers.length}] ${describeMember(buyer.member)}`);
      const ok = dryRun ? this.preview(task, buyer, options, now, summary) : await this.sell(task, buyer, options, summary);
      if (!ok) task.fail("stopped, see ❌");
      else task.done(dryRun ? "ready" : "done");
    }

    progress.step("Summary");
    const would = dryRun ? "would be " : "";
    const result = progress.task("📊", `${plural(options.emails.length, "email")} · ${buyers.length} to sell to · ${skipped} skipped`);
    result.info("💳", `${plan.name}: ${summary.sold} ${would}sold (paid, offline)`);
    if (options.double) result.info("➕", `Doubled to ${length}: ${summary.extended} ${would}extended`);
    result.info("🛑", `Trials: ${summary.trialsCancelled} ${would}cancelled`);
    if (summary.failed) result.fail(`${summary.failed} failed, see ❌ above`);
    else result.done(dryRun ? "nothing changed" : "all done");
    return summary;
  }

  /** Dry run: what would happen, with the dates Wix would most likely give. */
  private preview(task: Task, buyer: Buyer, options: OfflineSaleOptions, now: Date, summary: OfflineSaleSummary): boolean {
    const { plan, trial, timeZone } = options;
    const naturalEnd = addDuration(now, plan.duration);
    task.info("💭", `💳 would sell ${plan.name}, paid: ${formatDate(now, timeZone)} → about ${formatDate(naturalEnd, timeZone)}`);
    summary.sold++;
    if (options.double) {
      task.info("💭", `➕ would extend to about ${formatDate(doubledEnd(naturalEnd, plan, trial), timeZone)} (${describeSaleLength(plan, trial, true)})`);
      summary.extended++;
    }
    for (const order of buyer.trials) {
      task.info("💭", `🛑 would cancel Trial (${describeOrder(order, timeZone)})`);
      summary.trialsCancelled++;
    }
    return true;
  }

  private async sell(task: Task, buyer: Buyer, options: OfflineSaleOptions, summary: OfflineSaleSummary): Promise<boolean> {
    const { plan, trial, timeZone } = options;
    const memberId = buyer.member._id!;

    let order: WixOrder | undefined;
    try {
      const created = await this.deps.orders.createOfflineOrder(plan.id, memberId, { paid: true });
      if (!created?._id) throw new Error("Wix returned no order");
      order = created.endDate ? created : ((await this.deps.orders.getOrder(created._id)) ?? created);
      summary.sold++;
      task.info("✅", `💳 sold ${plan.name}, paid (${describeOrder(order, timeZone)})`);
    } catch (error) {
      summary.failed++;
      task.info("❌", `💳 ${plan.name}: ${describeError(error)}; nothing else done for this member`);
      return false;
    }

    if (options.double) {
      try {
        if (!order.endDate) throw new Error("the new order has no end date to extend");
        const end = doubledEnd(new Date(order.endDate), plan, trial);
        await this.deps.orders.postponeEndDate(order._id!, end);
        summary.extended++;
        task.info("✅", `➕ extended to ${formatDate(end, timeZone)} (${describeSaleLength(plan, trial, true)})`);
      } catch (error) {
        summary.failed++;
        task.info("❌", `➕ extend: ${describeError(error)}; the ${plan.name} order is there, extend it by hand. Trial left as it is`);
        return false;
      }
    }

    let ok = true;
    for (const t of buyer.trials) {
      try {
        await this.deps.orders.cancelOrder(t._id!);
        summary.trialsCancelled++;
        task.info("✅", `🛑 Trial cancelled`);
      } catch (error) {
        summary.failed++;
        ok = false;
        task.info("❌", `🛑 cancel Trial: ${describeError(error)}`);
      }
    }
    return ok;
  }
}

function describeOrder(order: WixOrder, timeZone: string): string {
  const from = order.startDate ? formatDate(new Date(order.startDate), timeZone) : "?";
  const to = order.endDate ? formatDate(new Date(order.endDate), timeZone) : "no end";
  return `${order.status ?? "?"}, ${from} → ${to}`;
}
