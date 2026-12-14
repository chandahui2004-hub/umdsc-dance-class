# Canonical Matric Identity & First-Registered Name Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Guarantee that one normalized Matric Number always equals one dancer across the entire system using their **first registered full name**, never splits into duplicate names or drops events, and automatically self-heals existing duplicate/missing-event rows in the live Google Drive database.

**Architecture:** Fix `Table.upsertMany` inactive-row shadowing, unify first-registered-name retention across `buildMembers`, `eventMembers`, `eventImport`, `bootstrap`, and `members`, add an idempotent `reconcileMemberIndex` self-healing pass inside `warmCaches`, and normalize chronological `ALL EVENTS` merging in `MembersPage` + returning-dancer UX in `AddDancerDialog`.

**Tech Stack:** TypeScript, Google Apps Script (`@umdsc/api`), React 19, TanStack React Query, Tailwind CSS v4 (8-bit retro neon), Vitest, React Testing Library, Playwright.

**Spec:** [`docs/superpowers/specs/2026-12-14-canonical-matric-identity-design.md`](../specs/2026-12-14-canonical-matric-identity-design.md)

## Global Constraints

- **8-Bit Retro Neon Aesthetic (Spec §13.1):** Strictly preserve 8-bit retro UI, zero sub-10px fonts (`neon.test.tsx`), `min-h-[44px]` tap targets on all interactive controls, zero horizontal overflow at `360px` & `390px`.
- **Zero Spreadsheet Schema Migration:** Do not add columns to `MemberIndex` or event `Members` sheets.
- **Historical Preservation:** `members.add` writes only to the target event's Google Form response sheet; raw Google Form response sheets of prior/archived events are never mutated.
- **Explicit Correction Preservation:** Admin `EDIT DETAILS` (`members.edit`) and dancer `Self-Edit` (`members.selfEdit`) name changes must intentionally update the canonical name (never reverted by the first-name sync rule), and cross-student matric collision guards in `members.edit`/`members.selfEdit` remain intact.
- **Form Closure Guard:** Admin additions keep `suppressFormReopen: true` so full public Google Forms stay closed.
- **Secrets:** Never expose, log, or commit Gmail password, `TOKEN_SECRET`, `SETUP_CODE`, `.admin-token`, or `.clasprc.json`.

## Review Focus

1. **Deactivated duplicate row shadowing in `Table.upsertMany`:** When an older duplicate `MemberIndex` row is deactivated right before `upsertMany('matricKey', ...)`, the update MUST land on the `active === true` row rather than the deactivated row — pinned in Task 1 (`table.test.ts` + `eventSync.test.ts`).
2. **Admin `EDIT DETAILS` & dancer `selfEdit` name corrections not reverted by sync:** When an admin intentionally fixes a typo in `EDIT DETAILS`, `importEventMembers` receives `explicitNameOverrides` and updates `MemberIndex`, `Members`, and `Attendance` cleanly instead of reverting to the old typo — pinned in Task 1 & Task 2 (`members.test.ts`).
3. **Dummy placeholder names (`testing`, `testing 1`, `Removed dancer`):** Never treat dummy/placeholder names as the canonical first registered full name when a real name exists — pinned in Task 1 & Task 2 (`buildMembers.test.ts`, `warmup.test.ts`).
4. **Matric suffix/format variants (`23005147/1` vs `23005147` vs `2300-5147`):** Must normalize identically across `readEventMembers`, `eventImport`, `loadDancerIndex`, `reconcileMemberIndex`, `members.add`, and `MembersPage` `ALL EVENTS` — pinned in Tasks 1, 2, and 3.
5. **Idempotency of `reconcileMemberIndex`:** On an already-clean database (including dancers whose names were explicitly edited earlier via `EDIT DETAILS`), `reconcileMemberIndex` performs zero writes and preserves single clean rows untouched — pinned in Task 2 (`warmup.test.ts`).

---

### Task 1: Core Data Layer, Form Ingestion & Sync Unification (`@umdsc/api`)

**Files:**
- Modify: `api/src/db/table.ts:201-255`
- Modify: `api/src/logic/buildMembers.ts:230-285`
- Modify: `api/src/features/eventMembers.ts:41-99`
- Modify: `api/src/features/eventImport.ts:255-285,315-360,445-615`
- Modify: `api/src/features/bootstrap.ts:86-152`
- Test: `api/test/db/table.test.ts`, `api/test/logic/buildMembers.test.ts`, `api/test/features/eventSync.test.ts`

**Interfaces:**
- Consumes: `normalizeMatric`, `nameKey` from `api/src/logic/normalize.ts`.
- Produces:
  - `export function isDummyDancerName(name: string): boolean` (exported from `api/src/logic/buildMembers.ts` for reuse in `eventImport.ts`, `members.ts`, `warmup.ts`, `bootstrap.ts`).
  - `importEventMembers(ctx, event, opts?: { full?: boolean; purgeRemoved?: boolean; suppressFormReopen?: boolean; explicitNameOverrides?: Record<string, string> })`.
  - Fixed `Table.upsertMany` preferring the first `active === true` row over inactive rows for the same key.

- [ ] **Step 1: Write failing unit tests (TDD RED)**

1. In `api/test/db/table.test.ts`: test `upsertMany` when a table has an active row followed by a deactivated duplicate row with the same key (`name` / `matricKey`) — assert `upsertMany` updates the **active** row (`active === true`), leaves the deactivated row `active === false`, and preserves updated data on `table.all()`.
2. In `api/test/logic/buildMembers.test.ts`:
   - Test duplicate matric (`23005147` and `23005147/1`) in the same form with two different names (`"Chan Da Hui"` at `09:00`, `"Da Hui"` at `14:00`) — assert `fullName` remains `"Chan Da Hui"` (earliest non-dummy), `nameKey` is `"chan da hui"`, while `email` / `sourceTimestamp` take the latest submission and `styleIds` are unioned.
   - Test dummy earlier name (`"testing 1"`) followed by real name (`"Chan Da Hui"`) — assert real name `"Chan Da Hui"` replaces the dummy name.
3. In `api/test/features/eventSync.test.ts`:
   - Test returning dancer registered in Event 1 (`23005147`, `"Chan Da Hui"`) who later submits Event 2's Google Form as `23005147/1` with name `"Da Hui"`: assert Event 2's `Members` sheet, Event 2's `Attendance` sheet, and `MemberIndex` ALL unify under `"Chan Da Hui"` (1 active `MemberIndex` row with both `eventIds` and `eventStyles`), while Event 2's raw Google Form response sheet remains untouched.
   - Test pre-existing duplicate `MemberIndex` rows (active + deactivated duplicate or unnormalized `23005147/1` row): assert `importEventMembers` leaves 1 active normalized `23005147` row with ALL events intact (regression test for the `Table.upsertMany` inactive-row shadowing bug).
   - Test `importEventMembers(..., { explicitNameOverrides: { '23005147': 'Chan Da Hui Corrected' } })`: assert `MemberIndex`, Event `Members`, and `Attendance` update to `'Chan Da Hui Corrected'`.

- [ ] **Step 2: Run targeted tests to verify RED phase**

Run: `npm test -w api -- test/db/table.test.ts test/logic/buildMembers.test.ts test/features/eventSync.test.ts`
Expected: FAIL on the new assertions.

- [ ] **Step 3: Implement fixes across `table.ts`, `buildMembers.ts`, `eventMembers.ts`, `eventImport.ts`, and `bootstrap.ts`**

1. `api/src/db/table.ts`: In `upsertMany`, track `activeIndexByKey` (first active row per key) and `fallbackIndexByKey` (inactive fallback only when no active row exists); look up `activeIndexByKey.get(k) ?? fallbackIndexByKey.get(k)`.
2. `api/src/logic/buildMembers.ts`: Export `isDummyDancerName(name: string): boolean`. Track `earliestNameTimestamp` per `matricKey`; keep the earliest non-dummy `fullName` & `nameKey` while still taking newer contact/email/gender/nationality/sourceTimestamp and unioning `styleIds`.
3. `api/src/features/eventMembers.ts`: Normalize `matricKey = normalizeMatric(get(r, 'matricKey') || matricRaw)` in `readEventMembers` (preserving retention-wiped `X-` rows safely), and compare normalized matrics in `dancerStylesInEvent`.
4. `api/src/features/eventImport.ts`:
   - Add optional `explicitNameOverrides?: Record<string, string>` to `importEventMembers` options.
   - Read active `MemberIndex` rows grouped by `normalizeMatric(em.matricKey)` BEFORE writing `Members`/`Attendance` sheets.
   - For each member `m`, resolve canonical `fullName` (prefer `explicitNameOverrides[canonKey]`, else earliest non-dummy `MemberIndex` `fullName` for `canonKey`, else `m.fullName`) and set `m.fullName` & `m.nameKey` so `Members`, `Attendance`, and `MemberIndex` all stay unified.
   - When upserting `MemberIndex`, group by `normalizeMatric(em.matricKey)`, write normalized `matricKey: canonKey`, deactivate excess duplicates, and clear `mi:` cache for all raw/normalized/id variants.
   - Normalize `matricKey` matching in `dropEventFromIndex` and reactivation loop (`!m.active && inForm.has(normalizeMatric(m.matricKey))`).
5. `api/src/features/bootstrap.ts`: In `loadDancerIndex`, match `normalizeMatric(m.matricKey) === normKey || m.id === normKey || m.id === 'M-' + normKey`, normalize `matricKey: normKey`, preserve earliest non-dummy `fullName` on duplicate consolidation, and clear raw + normalized `mi:` cache keys.

- [ ] **Step 4: Run API tests to verify GREEN phase**

Run: `npm test -w api -- test/db/table.test.ts test/logic/buildMembers.test.ts test/features/eventSync.test.ts`
Expected: PASS (all green).

- [ ] **Step 5: Commit Task 1**

```powershell
git add api/src/db/table.ts api/src/logic/buildMembers.ts api/src/features/eventMembers.ts api/src/features/eventImport.ts api/src/features/bootstrap.ts api/test/db/table.test.ts api/test/logic/buildMembers.test.ts api/test/features/eventSync.test.ts
git commit -m "fix(api): unify dancer identity by normalized matric and preserve first registered name"
```

---

### Task 2: Auto-Merge `members.add`, Explicit Edit Overrides & Self-Healing `reconcileMemberIndex` (`@umdsc/api`)

**Files:**
- Modify: `api/src/features/members.ts:185-235,405-770,830-955`
- Modify: `api/src/features/warmup.ts:1-120`
- Test: `api/test/features/members.test.ts`, `api/test/features/warmup.test.ts`

**Interfaces:**
- Consumes: `isDummyDancerName` from `api/src/logic/buildMembers.ts`; `importEventMembers` (`explicitNameOverrides`) from `api/src/features/eventImport.ts`; `normalizeMatric`, `nameKey` from `api/src/logic/normalize.ts`.
- Produces:
  - `export interface ReconcileMemberIndexResult { mergedGroups: number; healedEvents: number; normalizedKeys: number; }`
  - `export function reconcileMemberIndex(ctx: Ctx): ReconcileMemberIndexResult` (exported from `api/src/features/warmup.ts` and invoked under `withScriptLock` in `warmCaches`).
  - `members.add`: auto-merges returning matrics under canonical first registered full name (no name-mismatch error), still blocking duplicate in same target event.

- [ ] **Step 1: Write failing tests (TDD RED)**

1. In `api/test/features/members.test.ts`:
   - Update returning-dancer `members.add` tests to assert:
     - Adding matric `23005147/1` with ANY different name (e.g. `"Da Hui"`, `"Totally Different"`, or non-Latin `"李小龙"`) when `23005147` already belongs to `"Chan Da Hui"` in an earlier/archived event **succeeds automatically**, enrolls them into the target event under canonical `"Chan Da Hui"` in the target event's response sheet, `Members`, `Attendance`, and `MemberIndex`, links both `eventIds`, and leaves the earlier event's sheet completely untouched.
     - Adding matric `23005147/1` when `23005147` is **already registered in the same target event** still fails with `VALIDATION` (`already registered in ...`).
   - Add test for `members.edit`: explicitly changing `"Chan Da Hiu"` → `"Chan Da Hui"` updates `MemberIndex.fullName`, `Members`, and `Attendance` to `"Chan Da Hui"` (NOT reverted by first-name rule), while changing a matric to another student's matric still fails with `already belongs to`.
   - Add test for `members.directory`: when duplicate `MemberIndex` rows exist for the same matric with different names across an earlier and later event, returns the **earliest registered** full name.
2. In `api/test/features/warmup.test.ts`:
   - Test `reconcileMemberIndex` (and `warmCaches`):
     - Seeds Event 1 (`2026-10-01`, `"Chan Da Hui"`, `23005147/1`) and Event 2 (`2026-12-01`, `"Da Hui"`, `23005147`) with two split `MemberIndex` rows (one unnormalized `23005147/1`, one missing Event 2).
     - Runs `warmCaches(ctx)` → asserts: 1 single active `MemberIndex` row with normalized `matricKey: '23005147'`, canonical first name `'Chan Da Hui'`, BOTH `eventIds` and `eventStyles` merged, duplicate row deactivated (`active: false`), `DATA_VERSION` bumped, and `mi:`/`prof:` caches cleared.
     - Runs `warmCaches(ctx)` a second time → asserts zero writes, `mergedGroups: 0`, `healedEvents: 0`, `normalizedKeys: 0`, and no `DATA_VERSION` bump (idempotency!).
     - Seeds a single clean `MemberIndex` row whose name was explicitly edited by admin (`"Chan Da Hui Edited"`) → asserts `reconcileMemberIndex` preserves `"Chan Da Hui Edited"` untouched!

- [ ] **Step 2: Run targeted tests to verify RED phase**

Run: `npm test -w api -- test/features/members.test.ts test/features/warmup.test.ts`
Expected: FAIL on the new assertions.

- [ ] **Step 3: Implement `members.ts` and `reconcileMemberIndex` in `warmup.ts`**

1. `api/src/features/members.ts`:
   - Update `consolidateMemberIndex(rows, eventsById?)` to pick the **earliest** non-dummy `fullName` (comparing earliest event `startDate` asc, then earliest `updatedAt` / row order) while keeping max `lastEventEnd` and unioning `eventIds`.
   - Update `members.add`: if `signIn` exists in `MemberIndex` with a non-dummy `fullName`, adopt `canonicalName = signIn.fullName` (never throw `EXISTING_DANCER_NAME_MISMATCH`), append `canonicalName` to the target event's response sheet row, sync via `runMemberSync`, invalidate `prof:` cache, and log `Added returning dancer ...`.
   - Update `members.edit` and `members.selfEdit`: when `fullName` is explicitly updated, pass `explicitNameOverrides: { [targetKey]: nextFullName }` into `importEventMembers` / `runMemberSync` so explicit corrections update `MemberIndex`, `Members`, and `Attendance` permanently.
2. `api/src/features/warmup.ts`:
   - Implement and export `reconcileMemberIndex(ctx: Ctx): ReconcileMemberIndexResult` per Spec §4.7 (grouping active `MemberIndex` rows by `normalizeMatric`, scanning active events' `Members` sheets in chronological order to recover missing `eventIds`/`eventStyles` and determine earliest non-dummy `fullName` only for split/dummy rows, preserving single clean rows, deactivating duplicates, updating primary row with normalized `matricKey`, clearing `mi:`/`prof:` caches, and bumping `DATA_VERSION` only if repairs occurred).
   - Call `withScriptLock(ctx.lock, () => reconcileMemberIndex(ctx), 10000)` inside `warmCaches(ctx)` (safely ignoring `BUSY` lock contention, mirroring `deduplicateInstructors`).

- [ ] **Step 4: Run full API test suite & build to verify GREEN phase**

Run:
```powershell
npm test -w api
npm run build -w api
```
Expected: 100% PASS across all API test files and clean GAS bundle build.

- [ ] **Step 5: Commit Task 2**

```powershell
git add api/src/features/members.ts api/src/features/warmup.ts api/test/features/members.test.ts api/test/features/warmup.test.ts
git commit -m "feat(api): auto-merge returning matrics under first registered name and self-heal MemberIndex"
```

---

### Task 3: Frontend `ALL EVENTS` Unification, Playwright E2E (`webapp-testing`) & Live Self-Healing Deploy

**Files:**
- Modify: `web/src/features/members/MembersPage.tsx:50-115`
- Modify: `web/src/features/members/AddDancerDialog.tsx:520-585`
- Modify: `web/src/features/members/MembersPage.test.tsx`
- Modify: `web/src/features/members/AddDancerDialog.test.tsx`
- Create: `web/e2e/returning-dancer.spec.ts`

**Interfaces:**
- Consumes: `normalizeMatricClient` from `web/src/features/members/AddDancerDialog.tsx`; updated returning-dancer `members.add` & `members.directory` from Task 1 & Task 2.
- Produces: Unified chronological `ALL EVENTS` deduplication by normalized matric, updated returning-dancer banner copy, Playwright E2E verification, live GAS deployment + `?action=warm` repair pass.

- [ ] **Step 1: Write failing frontend unit tests (TDD RED)**

1. In `web/src/features/members/MembersPage.test.tsx`:
   - Add test where `ALL EVENTS` has Event 1 (`startDate: '2026-10-01'`, `matricRaw: '23005147/1'`, `matricKey: '23005147/1'`, `fullName: 'Chan Da Hui'`, `contact: '0111111111'`, `styleIds: ['st_popping']`) and Event 2 (`startDate: '2026-12-01'`, `matricRaw: '23005147'`, `matricKey: '23005147'`, `fullName: 'Da Hui'`, `contact: '0128178863'`, `styleIds: ['st_hiphop']`) — assert `ALL EVENTS` renders **1 single row** displaying `'Chan Da Hui'` (first registered full name), **both** events combined, **both** classes combined, and latest contact `'0128178863'`.
2. In `web/src/features/members/AddDancerDialog.test.tsx`:
   - Verify the returning-dancer banner copy informs the admin that enrolling will add this event under the dancer's existing matric and registered name (`Chan Da Hui`), with one-click `AUTO-FILL & LINK CHAN DA HUI`.

- [ ] **Step 2: Run targeted frontend tests to verify RED phase**

Run: `npm test -w web -- src/features/members/MembersPage.test.tsx src/features/members/AddDancerDialog.test.tsx`
Expected: FAIL on the new `ALL EVENTS` normalized-matric + earliest-name test.

- [ ] **Step 3: Implement `MembersPage.tsx` chronological normalized merge and `AddDancerDialog.tsx` banner copy**

1. `web/src/features/members/MembersPage.tsx`:
   - Import `normalizeMatricClient` from `./AddDancerDialog`.
   - In `isAll` query: sort fetched event batches chronologically oldest → newest (`(a.startDate || '').localeCompare(b.startDate || '')`), key `dedupedMap` by `normalizeMatricClient(m.matricKey || m.matricRaw) || m.fullName.trim().toLowerCase()`, preserve the **earliest** non-dummy `fullName` (`!/^testing\s*[0-9]*$/i.test(...)`), and update non-empty `contact`, `email`, `gender`, `nationality`, `matricRaw`, `sourceTimestamp` from newer events while unioning `eventIds`, `eventNames`, `styleIds`, `styleNames`, and `eventStylesMap`.
2. `web/src/features/members/AddDancerDialog.tsx`:
   - Clarify `[data-testid="returning-dancer-banner"]` text: `"Returning dancer found: <fullName> (previous: ...). Enrolling will link this event under their existing matric and registered name."` (keeping all `>= 10px` fonts and `min-h-[44px]` buttons).

- [ ] **Step 4: Write Playwright E2E test (`web/e2e/returning-dancer.spec.ts`) & verify (`webapp-testing`)**

Create `web/e2e/returning-dancer.spec.ts` using Playwright route mocking on `/api` to verify in a real headless Chromium browser (desktop + `360px` mobile):
- Navigating to `/admin/members` under `ALL EVENTS` merges `23005147/1` (`Chan Da Hui`, Oct event) + `23005147` (`Da Hui`, Dec event) into **1 row** showing `Chan Da Hui`, opens `DETAILS` showing both events, and has zero horizontal overflow at `360px`.
- Opening `+ ADD DANCER`, switching to `EXISTING DANCER`, searching `23005147`, seeing `ALREADY IN EVENT` disabled for joined events and enrolling cleanly into an unenrolled Latin Workshop event.

Run:
```powershell
npm test -ws --if-present
.\.agents\skills\impeccable\scripts\impeccable.cmd detect --json web/src/features/members/MembersPage.tsx web/src/features/members/AddDancerDialog.tsx
npm run build
Push-Location web; npx playwright test e2e/returning-dancer.spec.ts e2e/phone-layout.spec.ts; Pop-Location
git checkout -- docs/superpowers/reports/shots/
```
Expected: 100% unit tests pass, `impeccable detect` returns `[]`, `npm run build` exits `0`, and all Playwright E2E tests pass.

- [ ] **Step 5: Commit Task 3**

```powershell
git add web/src/features/members/MembersPage.tsx web/src/features/members/AddDancerDialog.tsx web/src/features/members/MembersPage.test.tsx web/src/features/members/AddDancerDialog.test.tsx web/e2e/returning-dancer.spec.ts
git commit -m "feat(web): unify ALL EVENTS roster by normalized matric and add Playwright E2E"
```

- [ ] **Step 6: Deploy GAS Backend, Trigger Live Self-Healing Pass & Push Frontend (after Final Whole-Branch Review approves)**

Run:
```powershell
npm run push -w api
node scripts/live-sandbox-verify.mjs
git push origin main
```
Expected: GAS deploys cleanly (`@108+`), `live-sandbox-verify.mjs` triggers `?action=warm` which runs `reconcileMemberIndex` immediately on live `UMDSC_System` with `errors=0`, and `origin/main` deploys the frontend to Cloudflare Workers.
