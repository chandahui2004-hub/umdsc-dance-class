# Canonical Matric Identity, First-Registered Name & Self-Healing Consolidation — Design Specification

**Date:** 2026-12-14  
**Scope:** `@umdsc/api` (`table.ts`, `buildMembers.ts`, `eventMembers.ts`, `eventImport.ts`, `bootstrap.ts`, `members.ts`, `warmup.ts`), `@umdsc/web` (`MembersPage.tsx`, `AddDancerDialog.tsx`), live self-healing pass  
**Status:** Draft for owner review

---

## 1. Problem Statement & Verified Root Causes

Administrators observed dancers appearing under **multiple different names for the same Matric Number** and **missing events under that Matric Number**. Codebase forensics identified five interacting bugs causing both symptoms:

1. **Inactive-Row Shadowing in `Table.upsertMany` (`api/src/db/table.ts:213-227`):**
   - `eventImport.ts:567` deactivates duplicate `MemberIndex` rows (`active: false`) and immediately runs `ctx.db.memberIndex.upsertMany('matricKey', rowsToUpsert, 'sync', now)`.
   - `Table.upsertMany` indexes **all** rows including `active === false` rows, overwriting `indexByKey` with the last matching row (the just-deactivated duplicate) and preserving `active: current.active` (`false`). New `eventIds` get written into a deactivated row while the active row stays missing the event.
2. **Unnormalized `matricKey` Splitting (`eventImport.ts:539`, `bootstrap.ts:99`, `eventMembers.ts:69,96`, `MembersPage.tsx:67`):**
   - Comparing raw `matricKey` strings without `normalizeMatric(...)` causes legacy/suffix variants (`23005147/1` vs `23005147` vs `2300-5147` vs case/whitespace) to split into multiple rows with split `eventIds`.
3. **Latest-Name-Wins Overwriting (`buildMembers.ts:256`, `eventImport.ts:594`, `members.ts:210`, `MembersPage.tsx:71`):**
   - When a dancer submits a second form or registers for a later event with a different name (e.g., short name or spelling variation), all four places currently overwrite `fullName` with the **latest** submission instead of preserving the **first** registered full name.
4. **Blocking Different-Name Returning Matric in `members.add` (`members.ts:444-473`):**
   - `members.add` still rejects a returning matric number if the typed name differs instead of treating the same normalized matric as the same dancer under their canonical first registered full name.
5. **Pre-Existing Split Rows in Live `UMDSC_System`:**
   - Existing duplicate or unnormalized rows in `MemberIndex` require an automated self-healing consolidation pass (`reconcileMemberIndex`) to reunite split `eventIds` / `eventStyles` under one canonical row.

---

## 2. Canonical Identity & Naming Rules (Authoritative Specification)

1. **One Matric = One Dancer:**
   - Dancer identity everywhere in the system is strictly `normalizeMatric(matricRaw || matricKey)` (trim, strip scientific notation, strip trailing `/\d+`, uppercase, strip spaces and hyphens).
   - Two registrations with the same normalized `matricKey` are **always** the same dancer, regardless of differences in `fullName`.
2. **First Registered Full Name Wins:**
   - A dancer's canonical `fullName` (and `nameKey`) is the **first non-dummy full name** they registered under that normalized `matricKey` (ignoring dummy `^testing\s*\d*$` and `'Removed dancer'` placeholders).
   - Any subsequent registration for that same normalized `matricKey` — whether a duplicate submission inside the same Google Form, a new event Google Form sync, or an admin **`+ ADD DANCER`** call — automatically joins under the same `matricKey` and adopts the canonical first registered full name across `MemberIndex`, the event's `Members` sheet, the event's `Attendance` sheet(s), and the `ALL EVENTS` roster.
   - Raw Google Form response sheets remain untouched as historical audit records (except when an admin explicitly edits/adds via `members.edit`/`members.add`/`members.selfEdit`).
3. **Explicit Corrections Still Honored:**
   - Explicit admin name edits via **`EDIT DETAILS` (`members.edit`)** and dancer self-corrections via **`members.selfEdit`** intentionally update the dancer's canonical `fullName` and `nameKey` in `MemberIndex` and propagate to the event's `Members` and `Attendance` sheets.
   - Strict cross-student matric collision protection remains intact in `members.edit` and `members.selfEdit` (changing Student A's matric to Student B's existing matric is still blocked).

---

## 3. Global Constraints & Invariants

- **8-Bit Retro Neon Aesthetic (Spec §13.1):** Preserve 8-bit retro UI, `>= 10px` fonts (verified by `neon.test.tsx`), `>= 44px` tap targets, and zero horizontal overflow at `360px`/`390px`.
- **Zero Spreadsheet Schema Migration:** No new columns added to `MemberIndex` or event `Members` sheets.
- **Historical Preservation:** `members.add` writes only to the target event's response sheet; past/archived event response sheets are never modified.
- **Form Closure Guard:** Admin additions keep `suppressFormReopen: true` so full public Google Forms remain closed.
- **Secrets:** Never log, commit, or expose club credentials, tokens, or `.clasprc.json`.

---

## 4. Backend Architecture (`@umdsc/api`)

### 4.1 Fix `Table.upsertMany` Active-Row Precedence (`api/src/db/table.ts`)
- In `Table.upsertMany(key, rows, actor, now)`:
  - Track `activeIndexByKey` (first `active === true` row for each key) and `fallbackIndexByKey` (last inactive row only if no active row exists).
  - Resolve `idx = activeIndexByKey.get(k) ?? fallbackIndexByKey.get(k)`.
  - Guarantees a deactivated duplicate row can **never** shadow an active row with the same `matricKey`.

### 4.2 First-Registered Full Name Within a Form (`api/src/logic/buildMembers.ts`)
- Add helper `isDummyName(name: string): boolean` (`!name.trim() || /^testing\s*[0-9]*$/i.test(name.trim()) || name.trim().toLowerCase() === 'removed dancer'`).
- Track `earliestNameTimestamp: number` alongside `timestampValue: number` per `matricKey` in `membersByMatric`.
- When merging a duplicate `matricKey` row in the same form:
  - **Styles & timestamps:** Still union `styleIds` / `styleNames`, keep the latest `sourceTimestamp`, and take newer non-empty `contact`, `email`, `gender`, `nationality` (preserving existing test contracts).
  - **Canonical `fullName` / `nameKey`:** Keep the **earliest** non-dummy `fullName`! Only replace `existing.member.fullName` if:
    - `isDummyName(existing.member.fullName) && !isDummyName(fullNameRaw)`, OR
    - `!isDummyName(fullNameRaw) && currentTimestampValue > 0 && (existing.earliestNameTimestamp === 0 || currentTimestampValue < existing.earliestNameTimestamp)`.

### 4.3 Normalized Event Member Reads (`api/src/features/eventMembers.ts`)
- In `readEventMembers(ctx, event)`: normalize `matricKey = normalizeMatric(get(r, 'matricKey') || matricRaw)` (keeping `memberId` consistent as `M-${matricKey}` for non-retention-wiped rows if `matricKey` is present).
- In `dancerStylesInEvent(ctx, event, matricKey)`: compare `normalizeMatric(m.matricKey || m.matricRaw) === normalizeMatric(matricKey)`.

### 4.4 Canonical First-Name Unification in `importEventMembers` (`api/src/features/eventImport.ts`)
- Extend `importEventMembers` options with optional `explicitNameOverrides?: Record<string, string>` (map of canonical `matricKey -> explicitFullName`, passed **only** by `members.edit` and `members.selfEdit`).
- Before writing the event's `Members` sheet and `Attendance` sheets:
  1. Read active `MemberIndex` rows and group them by `normalizeMatric(em.matricKey)` (fixing unnormalized splits!).
  2. For each `m` in `members`:
     - Let `canonKey = normalizeMatric(m.matricKey)`.
     - If `opts.explicitNameOverrides?.[canonKey]` is provided, use that explicit name as the canonical `fullName` & `nameKey`.
     - Else if an existing active `MemberIndex` row for `canonKey` already has a non-dummy `fullName`, adopt that canonical `fullName` and `nameKey(canonicalFullName)` on `m`!
     - Because `m.fullName` and `m.nameKey` are unified *before* `Members` sheet diff/write and `Attendance` fixed-column refresh, the event's `Members` sheet, `Attendance` sheet(s), and `MemberIndex` all stay 100% unified under the first registered full name while the raw Google Form response sheet remains untouched.
  3. When upserting `MemberIndex`:
     - Consolidate matching rows strictly by `normalizeMatric(em.matricKey)`.
     - Always write normalized `matricKey: canonKey`, `id: primary.id` (preferring `M-${canonKey}`), merged `eventIds`, merged `eventStyles`, max `lastEventEnd`, and canonical `fullName` / `nameKey`.
     - Deactivate any excess duplicate rows (safe now that `Table.upsertMany` never lets inactive rows shadow active rows!) and clear `mi:` cache for every variant (`raw`, `normalized`, and `id`).
  4. In `dropEventFromIndex(ctx, event, matricKey)`: match rows by `normalizeMatric(m.matricKey) === normalizeMatric(matricKey)`.

### 4.5 Normalized `loadDancerIndex` (`api/src/features/bootstrap.ts`)
- Match `MemberIndex` rows using `normalizeMatric(m.matricKey) === normKey || m.id === normKey || m.id === 'M-' + normKey` (where `normKey = normalizeMatric(matricKey)`).
- When consolidating multiple matching rows, normalize `matricKey: normKey`, pick the earliest non-dummy `fullName` (preferring the earliest `updatedAt` / earliest event `startDate`), merge all `eventIds` and `eventStyles`, deactivate excess rows, and clear old/new `mi:` caches.

### 4.6 Auto-Merge Returning Dancers in `members.add` & Earliest-First `consolidateMemberIndex` (`api/src/features/members.ts`)
- **`consolidateMemberIndex`:** When merging multiple `MemberIndex` rows for the same normalized `matricKey`, pick the **earliest** non-dummy `fullName` (by earliest event `startDate` when `eventsById` is available, or earliest row/timestamp) rather than the newest, while keeping max `lastEventEnd` and unioning all `eventIds`.
- **`members.add`:**
  - Keep active-event validation, non-empty `fullName`, valid `matricKey` (`>= 4` chars), contact/email validation, class selection validation, and **duplicate-in-target-event blocking** (`Matric ... is already registered in <event>`).
  - Remove the `EXISTING_DANCER_NAME_MISMATCH` rejection block: if `signIn` exists in `MemberIndex` (from any prior/other event) with a non-dummy `fullName`, **always** treat this as the same returning dancer and adopt `canonicalName = signIn.fullName` (writing `canonicalName` into the target event's response sheet row and syncing under `signIn.fullName`, while writing **nothing** to any prior event's sheet!).
  - Audit log notes the returning enrollment (`Added returning dancer ${canonicalName} (${matricRaw}) to ${event.name} ...`).
- **`members.edit` & `members.selfEdit`:**
  - When `fullName` is explicitly changed by admin (`members.edit`) or dancer (`members.selfEdit`), pass `explicitNameOverrides: { [targetMatricKey]: newFullName }` into `importEventMembers` so explicit corrections update `MemberIndex`, `Members`, and `Attendance` cleanly instead of being reverted by the first-name rule.

### 4.7 Self-Healing `reconcileMemberIndex(ctx)` (`api/src/features/warmup.ts`)
- Export `reconcileMemberIndex(ctx: Ctx): { mergedGroups: number; healedEvents: number; normalizedKeys: number }` and invoke it under `withScriptLock` inside `warmCaches(ctx)` (right alongside `deduplicateInstructors`).
- Logic:
  1. Read all active `MemberIndex` rows and all active/archived `Events` (sorted chronologically by `startDate` asc, then `updatedAt` asc).
  2. Group active `MemberIndex` rows by `canonKey = normalizeMatric(row.matricKey)`.
  3. Scan all active (non-archived, non-past-retention) events' `Members` sheets (`readEventMembers` in `try/catch`) to build `discoveredByMatric`: every `canonKey -> { eventIds, eventStyles, earliestEventStart, earliestName }`.
  4. For each `canonKey` that needs repair (any of: `rows.length > 1`, `row.matricKey !== canonKey`, missing any discovered active `eventId` or `eventStyles`, or dummy `fullName` when a real name exists):
     - Choose canonical `fullName`:
       - If a single existing active row already has a non-dummy `fullName` and `rows.length === 1`, preserve `row.fullName` (respecting any prior explicit admin/self-edit correction!).
       - Otherwise (duplicate rows or dummy name), pick the earliest non-dummy `fullName` from the chronologically earliest event's `Members` sheet (or earliest `MemberIndex` row by earliest event `startDate` / row order).
     - Merge all `eventIds` and `eventStyles` across all duplicate `MemberIndex` rows + discovered active event sheets, compute max `lastEventEnd`, pick primary row (`M-${canonKey}` or first row), deactivate all excess duplicate rows, update primary row with normalized `matricKey: canonKey`, canonical `fullName`/`nameKey`, and merged `eventIds`/`eventStyles`, and remove all `mi:` / `prof:` cache keys.
  5. Bump `DATA_VERSION` if any repair occurred.
- Idempotent: on a clean database, does zero writes!

---

## 5. Frontend Consistency (`@umdsc/web`)

### 5.1 `MembersPage.tsx` (`ALL EVENTS` Roster Merge)
- Import `normalizeMatricClient` from `./AddDancerDialog`.
- In `ALL EVENTS` query (`MembersPage.tsx:52-104`):
  - Sort `events` chronologically oldest → newest (`startDate` asc) when merging into `dedupedMap` so the **first registered non-dummy `fullName`** is kept as the canonical display name!
  - Key `dedupedMap` by `normalizeMatricClient(m.matricKey || m.matricRaw) || m.fullName.trim().toLowerCase()` so matric variants (`23005147/1` vs `23005147` vs `2300-5147`) **never** render as multiple rows.
  - Merge `eventIds`, `eventNames`, `styleIds`, `styleNames`, `eventStylesMap`, and keep the newest non-empty `contact`, `email`, `gender`, `nationality`, `matricRaw`, and `sourceTimestamp`.

### 5.2 `AddDancerDialog.tsx`
- Keep the two-mode **`EXISTING DANCER`** / **`NEW DANCER`** UI and live returning-dancer detection banner (`[data-testid="returning-dancer-banner"]`).
- Update the banner copy to clearly state the canonical rule:
  - *"Returning dancer found: **\<First Name\>** (previous: …). Enrolling will add this event under their existing matric and registered name."* + one-click **`AUTO-FILL <NAME>`** button (`min-h-[44px]`).
- Keep `ALREADY IN EVENT` blocking when the matric is already in the selected target event.

---

## 6. Verification Plan (`test-driven-development` + `webapp-testing`)

1. **Backend TDD Unit Tests:**
   - `api/test/db/table.test.ts`: `upsertMany` updates the active row when a deactivated duplicate row with the same key appears after it.
   - `api/test/logic/buildMembers.test.ts`: duplicate matric with two different names in the same form keeps the **earliest (first)** non-dummy `fullName` & `nameKey` while still taking latest contact/email/timestamp and unioning styles.
   - `api/test/features/eventImport.test.ts`:
     - Returning dancer registering in Event 2 with a different name under the same matric (`23005147/1` vs `23005147`) keeps their Event 1 first registered full name in `MemberIndex`, Event 2 `Members` sheet, and Event 2 `Attendance` sheet, with both events linked in `MemberIndex` (1 active row).
     - `explicitNameOverrides` updates canonical name across `MemberIndex`, `Members`, and `Attendance`.
   - `api/test/features/members.test.ts`:
     - `members.add` with existing matric + different name auto-merges under canonical first registered full name (no error), links both events in `MemberIndex`, writes only to target event sheet, still blocks duplicate in same event.
     - `members.edit` explicit name correction updates canonical name cleanly (not reverted by sync!).
     - `members.directory` returns earliest registered full name when consolidating duplicate rows.
   - `api/test/features/warmup.test.ts`: `reconcileMemberIndex` merges duplicate/unnormalized `MemberIndex` rows (`23005147/1` + `23005147` with different names), recovers missing active event from `Members` sheet, picks earliest registered full name, deactivates duplicate row, and is idempotent on second run.
2. **Frontend TDD Unit Tests:**
   - `web/src/features/members/MembersPage.test.tsx`: `ALL EVENTS` merges `23005147/1` ("Chan Da Hui" in earlier event) and `23005147` ("Da Hui" in later event) into **one single row** displaying `"Chan Da Hui"` with **both** events and all classes combined.
   - `web/src/features/members/AddDancerDialog.test.tsx`: updated banner copy & smooth returning-dancer enrollment.
3. **Playwright E2E Verification (`webapp-testing`):**
   - Run Playwright browser verification against local dev server (mocked multi-event returning-dancer fixture with same matric + different names across events) verifying **1 merged row**, canonical first registered full name, all events visible in `DETAILS`, and `360px`/`390px` zero overflow.
4. **Live Deploy & Self-Healing Execution:**
   - Deploy GAS backend (`npm run push -w api`), immediately invoke `node scripts/live-sandbox-verify.mjs` (which runs `?action=warm` → executes `reconcileMemberIndex` live on `UMDSC_System` to heal any existing duplicates/missing events!), and push `origin/main` to deploy the frontend to Cloudflare Workers.
