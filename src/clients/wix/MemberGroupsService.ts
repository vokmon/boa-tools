import { createFetchWithRetry } from "@/lib/http/fetchWithRetry";

export interface MemberGroup {
  id: string;
  title?: string;
  /** "None" for Site Member Access roles; also badge, plan, OnlineProgram, Community... */
  type?: string;
}

/**
 * Wix member groups: where Site Member Access roles (and badges, plans...) live. The SDK has no
 * module for it, but the REST route works with the API key. Read-only: Wix offers no API-key route
 * to change who is in a group.
 */
export class MemberGroupsService {
  constructor(
    private readonly env: { WIX_API_KEY: string; WIX_SITE_ID: string },
    private readonly fetch: typeof globalThis.fetch = createFetchWithRetry(),
  ) {}

  async listGroups(): Promise<MemberGroup[]> {
    const response = await this.fetch("https://www.wixapis.com/members-groups/v1/groups", {
      headers: { Authorization: this.env.WIX_API_KEY, "wix-site-id": this.env.WIX_SITE_ID },
    });
    if (!response.ok) throw new Error(`Wix list member groups: HTTP ${response.status} ${(await response.text()).slice(0, 200)}`);
    const body = (await response.json()) as { groups?: MemberGroup[] };
    return body.groups ?? [];
  }
}
