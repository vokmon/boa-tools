import { chunk, uniq } from "@/lib/collections";
import { retry } from "@/lib/retry";
import type { WixClient } from "./createWixClient";
import type { WixMember } from "./types";

const PAGE_SIZE = 100;

/** Wix site members (people with a login on the site). */
export class MembersService {
  constructor(private readonly wix: Pick<WixClient, "members">) {}

  async *iterateMembers(): AsyncGenerator<WixMember> {
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const page = await retry(
        () => this.wix.members.listMembers({ paging: { limit: PAGE_SIZE, offset }, fieldsets: ["FULL"] }),
        { label: "Wix list members" },
      );
      const items = page.members ?? [];
      yield* items;
      const total = page.metadata?.total ?? 0;
      if (items.length === 0 || offset + items.length >= total) return;
    }
  }

  async listMembers(): Promise<WixMember[]> {
    return Array.fromAsync(this.iterateMembers());
  }

  /** Members who signed up inside the window, newest first. Reads newest-first and stops at the first older one. */
  async listMembersCreatedBetween(start: Date, end: Date): Promise<WixMember[]> {
    const result: WixMember[] = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const page = await retry(
        () =>
          this.wix.members.listMembers({
            paging: { limit: PAGE_SIZE, offset },
            sorting: [{ fieldName: "createdDate", order: "DESC" }],
            fieldsets: ["FULL"],
          }),
        { label: "Wix list members" },
      );
      const items = page.members ?? [];
      for (const member of items) {
        if (!member._createdDate) continue;
        const created = new Date(member._createdDate);
        if (created < start) return result;
        if (created <= end) result.push(member);
      }
      const total = page.metadata?.total ?? 0;
      if (items.length === 0 || offset + items.length >= total) return result;
    }
  }

  /** The most recent sign-up, or undefined on a site with no members. */
  async latestMember(): Promise<WixMember | undefined> {
    const page = await retry(
      () => this.wix.members.listMembers({ paging: { limit: 1 }, sorting: [{ fieldName: "createdDate", order: "DESC" }], fieldsets: ["FULL"] }),
      { label: "Wix list members" },
    );
    return page.members?.[0];
  }

  /** The member with this login email (case-insensitive), whenever they signed up. */
  async findByEmail(email: string): Promise<WixMember | undefined> {
    const page = await retry(
      () => this.wix.members.queryMembers({ fieldsets: ["FULL"] }).eq("loginEmail", email.trim().toLowerCase()).limit(1).find(),
      { label: "Wix query members" },
    );
    return page.items[0];
  }

  /** Members per lower-cased login email; emails with no member are absent. */
  async findByEmails(emails: Iterable<string>): Promise<Map<string, WixMember>> {
    const result = new Map<string, WixMember>();
    for (const batch of chunk(uniq([...emails].map((e) => e.trim().toLowerCase())), PAGE_SIZE)) {
      const page = await retry(
        () => this.wix.members.queryMembers({ fieldsets: ["FULL"] }).in("loginEmail", batch).limit(PAGE_SIZE).find(),
        { label: "Wix query members" },
      );
      for (const member of page.items) if (member.loginEmail) result.set(member.loginEmail.toLowerCase(), member);
    }
    return result;
  }
}
