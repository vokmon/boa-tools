export interface RoleResult {
  roleId: string;
  status: "assigned" | "already" | "failed";
  error?: string;
}

export interface RoleAssigner {
  assignRoles(memberId: string, roleIds: string[]): Promise<RoleResult[]>;
}

/**
 * Calls the site's own `assignRoles` HTTP function (src/tools/onboard-signups/velo/http-functions.js),
 * which assigns Site Member Access roles with Velo. Wix has no API-key route for custom roles.
 * Not retried: a write.
 */
export class SiteRolesFunction implements RoleAssigner {
  constructor(
    private readonly url: string,
    private readonly secret: string,
    private readonly fetch: typeof globalThis.fetch = globalThis.fetch,
  ) {}

  async assignRoles(memberId: string, roleIds: string[]): Promise<RoleResult[]> {
    const response = await this.fetch(this.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-boa-secret": this.secret },
      body: JSON.stringify({ memberId, roleIds }),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`site function: HTTP ${response.status} ${text.slice(0, 200)}`);
    const body = JSON.parse(text) as { results?: RoleResult[] };
    return body.results ?? [];
  }
}
