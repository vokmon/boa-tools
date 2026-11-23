import { retry } from "@/lib/retry";
import type { WixClient } from "./createWixClient";
import type { WixPlan } from "./types";

const PAGE_SIZE = 100;

/** Wix Pricing Plans: the plans on sale (and archived ones). */
export class PlansService {
  constructor(private readonly wix: Pick<WixClient, "plans">) {}

  async listPlans(): Promise<WixPlan[]> {
    const items: WixPlan[] = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const page = await retry(() => this.wix.plans.listPlans({ limit: PAGE_SIZE, offset }), { label: "Wix list plans" });
      const plans = page.plans ?? [];
      items.push(...plans);
      if (plans.length < PAGE_SIZE) return items;
    }
  }
}
