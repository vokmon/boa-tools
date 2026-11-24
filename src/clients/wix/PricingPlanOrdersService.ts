import { chunk, uniq } from "@/lib/collections";
import { retry } from "@/lib/retry";
import type { WixClient } from "./createWixClient";
import type { WixOrder } from "./types";

const PAGE_SIZE = 50;
const MAX_IDS_PER_QUERY = 100;

/** Wix Pricing Plans orders (the site's subscriptions). */
export class PricingPlanOrdersService {
  constructor(private readonly wix: Pick<WixClient, "orders">) {}

  async *iterateOrders(): AsyncGenerator<WixOrder> {
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const page = await retry(() => this.wix.orders.managementListOrders({ limit: PAGE_SIZE, offset }), {
        label: "Wix list orders",
      });
      const items = page.orders ?? [];
      yield* items;
      const total = page.pagingMetadata?.total ?? 0;
      if (items.length === 0 || offset + items.length >= total) return;
    }
  }

  async listOrders(): Promise<WixOrder[]> {
    return Array.fromAsync(this.iterateOrders());
  }

  /** Orders of the given plans bought by the given members, any status. */
  async listOrdersFor(memberIds: string[], planIds: string[]): Promise<WixOrder[]> {
    const items: WixOrder[] = [];
    for (const batch of chunk(uniq(memberIds), MAX_IDS_PER_QUERY)) {
      for (let offset = 0; ; offset += PAGE_SIZE) {
        const page = await retry(() => this.wix.orders.managementListOrders({ buyerIds: batch, planIds, limit: PAGE_SIZE, offset }), {
          label: "Wix list orders",
        });
        const orders = page.orders ?? [];
        items.push(...orders);
        if (orders.length === 0 || offset + orders.length >= (page.pagingMetadata?.total ?? 0)) break;
      }
    }
    return items;
  }

  /** An order made by the site, not paid online (free plans need no payment). Not retried: a write. */
  async createOfflineOrder(planId: string, memberId: string, options: { paid?: boolean } = {}): Promise<WixOrder | undefined> {
    const response = await this.wix.orders.createOfflineOrder(planId, memberId, options.paid ? { paid: true } : undefined);
    return response.order;
  }

  async getOrder(orderId: string): Promise<WixOrder | undefined> {
    const response = await retry(() => this.wix.orders.managementGetOrder(orderId), { label: "Wix get order" });
    return response.order;
  }

  /** Moves the order's end later; payments are not affected. Not retried: a write. */
  async postponeEndDate(orderId: string, endDate: Date): Promise<void> {
    await this.wix.orders.postponeEndDate(orderId, endDate);
  }

  /** Ends the order now. Not retried: a write. */
  async cancelOrder(orderId: string): Promise<void> {
    await this.wix.orders.cancelOrder(orderId, "IMMEDIATELY");
  }
}
