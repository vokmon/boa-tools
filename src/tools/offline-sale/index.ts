#!/usr/bin/env bun
import { loadEnv } from "@/config/env";
import { DEFAULT_TIMEZONE, ONBOARDING } from "@/config/constants";
import { createWixClient } from "@/clients/wix/createWixClient";
import { MembersService } from "@/clients/wix/MembersService";
import { PlansService } from "@/clients/wix/PlansService";
import { PricingPlanOrdersService } from "@/clients/wix/PricingPlanOrdersService";
import { addDuration, describeDuration } from "@/lib/date";
import { askLines, askYesNo, chooseOne, defineCommand, isInteractive, resolveFlag, resolveOption, UsageError } from "@/lib/cli";
import { logger } from "@/lib/logger";
import { Progress } from "@/lib/progress";
import { OfflineSale, describeSaleLength, parseEmails, planDuration, type SalePlan } from "./OfflineSale";

defineCommand({
  name: "offline-sale",
  description: `
Offline promotion sales: asks for the buyers' emails and the plan, then gives each member that plan
(marked paid) and cancels their running ${ONBOARDING.planName}. Optionally doubles it, plus the
${ONBOARDING.planName}'s length: 1 Month → 2 months + 7 days. Members already on a paid plan are skipped.`,
  examples: [
    "bun run offline-sale                    asks emails, plan, doubling and whether to dry run first",
    "bun run offline-sale --plan \"Bot 1 Month\" --double --dry-run",
  ],
  options: {
    plan: { type: "string", placeholder: "name", description: "plan to sell, by its name in Wix (asked if omitted)" },
    double: { type: "boolean", description: "double the plan and add the Trial's length (asked if omitted)" },
    "dry-run": { type: "boolean", description: "only read and show what would change (asked if omitted; without a terminal, a dry run)" },
    tz: { type: "string", placeholder: "zone", description: "timezone for dates", default: DEFAULT_TIMEZONE },
  },
  env: [
    { name: "WIX_API_KEY", description: "Wix API key: members, pricing plans (read, offline orders, manage orders)" },
    { name: "WIX_SITE_ID", description: "Wix site" },
  ],
  notes: `
The emails are always asked: paste them, one per line or separated by commas or spaces, then an
empty line. Without a terminal they are read from stdin.
Per member: create the order (paid), extend it when doubling, then cancel the Trial, so a failure
never leaves someone with nothing. Skipped: emails with no member, members not approved, and members
who already have an active, pending or paused paid plan.`,
  run: async (values) => {
    const timeZone = values.tz;

    const lines = await askLines("Buyers' emails (paste them, one per line or comma separated; empty line to finish):");
    const { emails, invalid } = parseEmails(lines.join("\n"));
    if (invalid.length) logger.warn(`Not emails, ignored: ${invalid.join(", ")}`);
    if (emails.length === 0) throw new UsageError("no emails given");
    logger.info(`${emails.length} email${emails.length === 1 ? "" : "s"}`);

    const wix = createWixClient(loadEnv());
    const allPlans = await new PlansService(wix).listPlans();
    const toSalePlan = (p: (typeof allPlans)[number]): SalePlan | undefined => {
      const duration = planDuration(p);
      return p._id && p.name && duration ? { id: p._id, name: p.name, duration } : undefined;
    };
    const trialPlan = allPlans.find((p) => p.name?.trim().toLowerCase() === ONBOARDING.planName.toLowerCase() && !p.archived);
    const trial = trialPlan && toSalePlan(trialPlan);
    if (!trial) throw new Error(`No active plan named "${ONBOARDING.planName}" with a fixed length`);
    const forSale = allPlans
      .filter((p) => !p.archived && p._id !== trial.id && Number(p.pricing?.price?.value ?? 0) > 0)
      .flatMap((p) => {
        const plan = toSalePlan(p);
        return plan ? [{ plan, price: `${p.pricing?.price?.value} ${p.pricing?.price?.currency ?? ""}`.trim() }] : [];
      })
      .sort((a, b) => addDuration(new Date(0), a.plan.duration).getTime() - addDuration(new Date(0), b.plan.duration).getTime());
    if (forSale.length === 0) throw new Error("No active paid plans with a fixed length");

    const plan = await resolveOption({
      flag: "--plan",
      value: values.plan,
      parse: (raw) => {
        const match = forSale.find((p) => p.plan.name.toLowerCase() === raw.trim().toLowerCase());
        if (!match) throw new Error(`unknown plan "${raw}". Plans: ${forSale.map((p) => p.plan.name).join(", ")}`);
        return match.plan;
      },
      ask: () =>
        chooseOne(
          "Which plan did they buy?",
          forSale.map(({ plan, price }) => ({ name: `${plan.name}  (${describeDuration(plan.duration)}, ${price})`, value: plan })),
        ),
    });
    const double = await resolveFlag({
      flag: "--double",
      value: values.double,
      ask: () => askYesNo(`Double it? ${plan.name} → ${describeSaleLength(plan, trial, true)}`, { default: false }),
    });
    const dryRun = await resolveFlag({
      flag: "--dry-run",
      value: values["dry-run"],
      ask: () => askYesNo("Dry run first? (only shows what would change)", { default: true }),
      fallback: true,
    });

    const sale = new OfflineSale({ members: new MembersService(wix), orders: new PricingPlanOrdersService(wix) });
    const allPlanIds = allPlans.flatMap((p) => (p._id ? [p._id] : []));
    const run = (dry: boolean) => sale.run({ emails, plan, trial, allPlanIds, double, dryRun: dry, timeZone, progress: new Progress() });

    let summary = await run(dryRun);
    if (summary.dryRun && summary.toSell > 0 && isInteractive()) {
      const apply = await askYesNo(`\nSell ${plan.name}${double ? ` (doubled)` : ""} to ${summary.toSell === 1 ? "this member" : `these ${summary.toSell} members`} now?`, { default: false });
      // A fresh run: it reads Wix again, so anyone who got a plan meanwhile is skipped.
      if (apply) summary = await run(false);
    }
    if (summary.failed > 0) process.exitCode = 1;
  },
});
