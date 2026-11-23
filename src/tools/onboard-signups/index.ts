#!/usr/bin/env bun
import { loadEnv } from "@/config/env";
import { DEFAULT_TIMEZONE, ONBOARDING } from "@/config/constants";
import { createWixClient } from "@/clients/wix/createWixClient";
import { MembersService } from "@/clients/wix/MembersService";
import { MemberGroupsService } from "@/clients/wix/MemberGroupsService";
import { SiteRolesFunction } from "@/clients/wix/SiteRolesFunction";
import { PlansService } from "@/clients/wix/PlansService";
import { PricingPlanOrdersService } from "@/clients/wix/PricingPlanOrdersService";
import { OnlineProgramsService } from "@/clients/wix/OnlineProgramsService";
import { buildPeriod, formatDate } from "@/lib/date";
import { askParsed, askYesNo, defineCommand, isInteractive, resolveFlag, resolveOption } from "@/lib/cli";
import { Progress } from "@/lib/progress";
import { parseDate } from "@/tools/shared/commonOptions";
import { OnboardSignups, totalChanges, totalFailures } from "./OnboardSignups";

defineCommand({
  name: "onboard-signups",
  description: `
Sets up everyone who signed up on a day: roles ${ONBOARDING.roles.map((r) => r.title).join(" and ")}, a ${ONBOARDING.planName}
subscription and an invitation to the online program ${ONBOARDING.programTitle}.
Whatever a member already has is skipped, so running it twice is safe.`,
  examples: [
    "bun run onboard-signups                          today; asks whether to dry run first",
    "bun run onboard-signups --dry-run                only shows what it would do",
    "bun run onboard-signups --no-dry-run             makes the changes",
    "bun run onboard-signups --date 22/11/2026 --dry-run",
    "bun run onboard-signups --email someone@x.com         one member only, whenever they signed up",
  ],
  options: {
    "dry-run": { type: "boolean", description: "only read and show what would change (asked if omitted; without a terminal, a dry run)" },
    date: { type: "string", placeholder: "dd/mm/yyyy", description: "sign-up day (default today; asked if omitted)" },
    email: { type: "string", placeholder: "login email", description: "only this member, whatever day they signed up (to try it on one person)" },
    tz: { type: "string", placeholder: "zone", description: "timezone of the day", default: DEFAULT_TIMEZONE },
  },
  env: [
    { name: "WIX_API_KEY", description: "Wix API key: members, pricing plans and online programs permissions" },
    { name: "WIX_SITE_ID", description: "Wix site" },
    { name: "WIX_ROLES_FUNCTION_URL", description: "the site's assignRoles function, e.g. https://www.boacademyth.com/_functions/assignRoles; without it roles are skipped", optional: true },
    { name: "WIX_ROLES_FUNCTION_SECRET", description: "same value as BOA_TOOLS_SECRET in the site's Secrets Manager", optional: true },
  ],
  notes: `
Only approved members are set up; pending or blocked ones are listed and left alone.
"Already has ${ONBOARDING.planName}" means any ${ONBOARDING.planName} order, whatever its status. "Already in the
program" means any participation (joined, completed, left...). The ${ONBOARDING.planName} order is an offline
order starting now, like adding it by hand in the dashboard.`,
  run: async (values) => {
    const timeZone = values.tz;
    const today = formatDate(new Date(), timeZone);

    const email = values.email?.trim() || undefined;
    const date = email ? today : await resolveOption({
      flag: "--date",
      value: values.date,
      parse: parseDate,
      ask: () => askParsed("Sign-up day (dd/mm/yyyy):", parseDate, { default: today }),
      fallback: () => today,
    });
    const dryRun = await resolveFlag({
      flag: "--dry-run",
      value: values["dry-run"],
      ask: () => askYesNo("Dry run first? (only shows what would change)", { default: true }),
      fallback: true,
    });

    const env = loadEnv();
    const wix = createWixClient(env);
    const rolesUrl = process.env.WIX_ROLES_FUNCTION_URL?.trim();
    const rolesSecret = process.env.WIX_ROLES_FUNCTION_SECRET?.trim();
    if (rolesUrl && !rolesSecret) throw new Error("WIX_ROLES_FUNCTION_URL is set but WIX_ROLES_FUNCTION_SECRET is not");
    const onboarding = new OnboardSignups({
      members: new MembersService(wix),
      groups: new MemberGroupsService(env),
      roles: rolesUrl && rolesSecret ? new SiteRolesFunction(rolesUrl, rolesSecret) : undefined,
      plans: new PlansService(wix),
      orders: new PricingPlanOrdersService(wix),
      programs: new OnlineProgramsService(wix),
    });
    const day = buildPeriod(date, date, timeZone).days[0]!;
    const run = (dry: boolean) => onboarding.run({ window: day.window, dayLabel: day.label, timeZone, dryRun: dry, email, config: ONBOARDING, progress: new Progress() });

    let summary = await run(dryRun);
    if (summary.dryRun && totalChanges(summary) > 0 && isInteractive()) {
      const apply = await askYesNo(`\nApply these ${totalChanges(summary)} changes now?`, { default: false });
      // A fresh run: it reads Wix again, so anything done meanwhile is skipped.
      if (apply) summary = await run(false);
    }
    if (totalFailures(summary) > 0) process.exitCode = 1;
  },
});
