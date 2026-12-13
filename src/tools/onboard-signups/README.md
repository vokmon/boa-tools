# onboard-signups

Sets up everyone who signed up on a day (today by default):

1. 🎭 roles **Student** and **Student OTC** (Site Member Access)
2. 🎟️ a **Trial** subscription (the 7-day free plan), as an offline order starting now
3. 📚 an invitation to the online program **บทเรียนสำหรับผู้เริ่มต้น**

Whatever a member already has is skipped (⏭️), so running it twice is safe.

```
bun run onboard-signups                          # today; asks the day and whether to dry run first
bun run onboard-signups --dry-run                # only shows what it would do
bun run onboard-signups --no-dry-run             # makes the changes
bun run onboard-signups --date 22/11/2026 --dry-run
```

After a dry run in a terminal it asks "Apply these N changes now?"; yes runs it again for real
(reading Wix afresh). Without a terminal it is always a dry run unless `--no-dry-run` is passed.

```
🎓 Onboard sign-ups of 22/11/2026 (Asia/Bangkok) · 🔍 DRY RUN: nothing will be changed
① Who signed up on 22/11/2026
   👥 Wix site members
      👤  1. 14:22  Name <email>
      ...
      👤 24. 15:40  Name <email>
      ✅ 24 signed up
② Setup
   🎭 Roles (Site Member Access)   ✅ Student, Student OTC
   🎟️  Plan                         ✅ Trial (7 days)
   📚 Online program               ✅ บทเรียนสำหรับผู้เริ่มต้น
③ What they already have           ✅ 25 Trial orders, 14 in the program, 2 invited
④ Members (dry run)
   👤 [6/24] Name <email> · signed up 14:31
      💭 🎭 role Student: would assign (skipped by the site if already there)
      ⏭️  🎟️  Trial: already has one (ACTIVE, until 29/11/2026)
      💭 📚 บทเรียนสำหรับผู้เริ่มต้น: would invite
⑤ Summary
      🎭 Roles:   48 would assign · 0 already
      🎟️  Trial:   0 would create · 24 already
      📚 Program: 10 would invite · 14 already
```

On a day nobody signed up it says so, shows the latest sign-up and the `--date` to use for that
day, and stops.

Rules:
- The day is the local day in `--tz` (default Asia/Bangkok).
- Only approved members are set up; pending or blocked ones are listed (⚠️) and left alone.
- "Already has Trial" is any Trial order, whatever its status (active, ended or canceled).
- "Already in the program" is any participation (joined, completed, left, removed...) or a pending
  invitation they have not accepted yet, so nobody is invited twice.
- Roles are set by id, the plan and program by the names shown in the Wix dashboard
  (`ONBOARDING` in `src/config/constants.ts`). If one is missing the run stops before any change.
- A failed change (❌) is shown with Wix's reason; the rest still runs and the exit code is 1.

The Wix API key needs: Members (read), Pricing Plans (read, offline orders) and Online Programs
(read, add participants).

## Roles: one-time site setup

Wix has no API-key route for Site Member Access roles: its role API only knows the built-in roles,
and custom roles can only be assigned by Velo code running on the site. So the script calls a small
function on the site for that part. Until it is set up, roles are skipped (⚠️) and the rest runs.

1. Wix dashboard → Developer Tools → Secrets Manager → add `BOA_TOOLS_SECRET` with a long random
   value (e.g. `openssl rand -hex 32`).
2. Editor → Dev Mode → Backend → `http-functions.js`: paste [velo/http-functions.js](velo/http-functions.js)
   (add to the file if it already exists), then publish the site. It only accepts calls with the
   secret, and can only assign the two student roles.
3. In `.env`:
   ```
   WIX_ROLES_FUNCTION_URL=https://www.boacademyth.com/_functions/assignRoles
   WIX_ROLES_FUNCTION_SECRET=<the same value>
   ```
4. Check it: `curl https://www.boacademyth.com/_functions/ping` answers `{"ok":true}`, and
   `curl -X POST https://www.boacademyth.com/_functions/assignRoles -d '{}'` answers 403. A 500 on
   every function means `http-functions.js` fails to load (the response header
   `x-wix-code-user-error-details` says `MODULE_LOAD_ERROR`): check it has a single import line from
   `wix-http-functions` and was published.

Wix cannot show from outside who already has a custom role, so the dry run lists the roles it would
ask for; in the live run the site answers per role ✅ assigned, ⏭️ already had it, or ❌ failed.
