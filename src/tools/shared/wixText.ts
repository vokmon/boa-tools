import type { WixMember } from "@/clients/wix/types";

/** "Name <email>", falling back to the nickname or "(no name)". */
export function describeMember(member: WixMember): string {
  const name = [member.contact?.firstName, member.contact?.lastName].filter(Boolean).join(" ") || member.profile?.nickname || "(no name)";
  return member.loginEmail ? `${name} <${member.loginEmail}>` : name;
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
