// Paste into your Wix site: Dev Mode → Backend → http-functions.js (add to it if the file exists,
// keeping a single import line from 'wix-http-functions'), then Publish.
// Exposes POST https://www.boacademyth.com/_functions/assignRoles for bun run onboard-signups, and
// GET /_functions/ping to check the file loads (expect {"ok":true}).
// Secret: Wix dashboard → Developer Tools → Secrets Manager → add BOA_TOOLS_SECRET (same value as
// WIX_ROLES_FUNCTION_SECRET in .env). Only the two student roles below can be assigned.
// wix-secrets-backend and wix-members-backend are loaded inside the function: imported at the top
// they broke the whole file on this site (MODULE_LOAD_ERROR, every function answered 500). Loaded
// here, a failure comes back as a readable error instead.
import { ok, forbidden, badRequest, serverError } from 'wix-http-functions';

const ALLOWED_ROLES = [
  'efb67ef6-e466-4f17-a477-5bba988dc807', // Student
  'dd1dc9c0-9eaa-4b65-a5d2-5d9d2be7de15', // Student OTC
];

const json = (body) => ({ headers: { 'Content-Type': 'application/json' }, body });

export function get_ping() {
  return ok(json({ ok: true }));
}

export async function post_assignRoles(request) {
  let getSecret, authorization;
  try {
    ({ getSecret } = await import('wix-secrets-backend'));
  } catch (e) {
    return serverError(json({ error: 'cannot load wix-secrets-backend', detail: String((e && e.message) || e) }));
  }
  try {
    ({ authorization } = await import('wix-members-backend'));
  } catch (e) {
    return serverError(json({ error: 'cannot load wix-members-backend', detail: String((e && e.message) || e) }));
  }

  let secret;
  try {
    secret = await getSecret('BOA_TOOLS_SECRET');
  } catch (e) {
    return serverError(json({ error: 'cannot read BOA_TOOLS_SECRET', detail: String((e && e.message) || e) }));
  }
  if (!secret || request.headers['x-boa-secret'] !== secret) return forbidden(json({ error: 'forbidden' }));

  let input;
  try {
    input = await request.body.json();
  } catch (e) {
    return badRequest(json({ error: 'invalid JSON' }));
  }
  const { memberId, roleIds } = input || {};
  if (typeof memberId !== 'string' || !Array.isArray(roleIds) || roleIds.length === 0 || roleIds.some((id) => !ALLOWED_ROLES.includes(id))) {
    return badRequest(json({ error: 'memberId and roleIds (student roles only) are required' }));
  }

  const results = [];
  for (const roleId of roleIds) {
    try {
      await authorization.assignRole(roleId, memberId, { suppressAuth: true });
      results.push({ roleId, status: 'assigned' });
    } catch (e) {
      const error = String((e && e.message) || e);
      results.push({ roleId, status: /already/i.test(error) ? 'already' : 'failed', error });
    }
  }
  return ok(json({ results }));
}
