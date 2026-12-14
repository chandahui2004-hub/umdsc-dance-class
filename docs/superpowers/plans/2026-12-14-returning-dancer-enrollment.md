# Returning Dancer Enrollment & Database Lookup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable admins to search, auto-fill, and enroll previously registered dancers (from active or archived events) into any active event via a two-mode `+ ADD DANCER` dialog and a `DETAILS` drawer shortcut, while keeping new-dancer registration fast and preserving historical event records.

**Architecture:** Two-stage backend lookup in `@umdsc/api` (`members.directory` reading `MemberIndex` in one sheet read + `members.lookupProfile` resolving full contact details on demand from the dancer's newest `Members` sheet with 60s `CacheService` caching) combined with returning-dancer support in `members.add` (`linkExisting` flag, `fullNameMatches` fuzzy match, structured `EXISTING_DANCER_NAME_MISMATCH` recovery payload) and a two-mode 8-bit `AddDancerDialog` + `DETAILS` drawer shortcut in `@umdsc/web`.

**Tech Stack:** TypeScript, React 19, TanStack React Query, Tailwind CSS v4 (8-bit retro neon tokens), Google Apps Script (`@umdsc/api`), Vitest, React Testing Library, Playwright.

**Spec:** [`docs/superpowers/specs/2026-12-14-returning-dancer-enrollment-design.md`](../specs/2026-12-14-returning-dancer-enrollment-design.md)

## Global Constraints

- **8-Bit Retro Neon Aesthetic (Spec §13.1):** Strictly preserve the 8-bit retro UI (`px-panel`, `px-well`, `--outline`, Press Start 2P / Pixelify Sans / VT323). Never apply `taste-skill`, `soft-skill`, `minimalist-skill`, `brutalist-skill`, `gpt-tasteskill`, `stitch-skill`, or `redesign-skill`.
- **Typography Floor:** Zero sub-10px fonts anywhere in `web/src/**/*.{ts,tsx}` (verified by `web/src/components/ui/neon.test.tsx`).
- **Tap Targets:** Every interactive button, mode tab, directory row, checkbox row, and input must have `min-h-[44px]`.
- **Responsive Zero-Overflow:** Zero horizontal overflow at `360px` and `390px` viewports.
- **No Schema Migration:** Do not add new columns to `MemberIndex` in `UMDSC_System`.
- **Historical Preservation:** `members.add` writes only to the target event's Google Form response sheet and merges `eventId` + `styleIds` into `MemberIndex`; never edit prior/archived event sheets.
- **Form Closure Guard:** Admin overrides into full classes keep `suppressFormReopen: true` so full public Google Forms stay closed.
- **Secrets:** Never log, store, or commit Gmail password, `TOKEN_SECRET`, `SETUP_CODE`, `.admin-token`, or `.clasprc.json`.

## Review Focus

1. **Matric suffix & format variants (`23005147/1` vs `23005147` vs `2300-5147`):** Must normalize identically in `members.directory`, `members.lookupProfile`, `members.add`, and client-side live detection — pinned in Task 1 & Task 2 tests.
2. **Returning dancer from an archived or unreadable/retention-wiped event:** `members.lookupProfile` must catch unreadable/missing Drive sheet errors and gracefully fall back to `MemberIndex` (`fullName`, `matricKey`, empty optional fields) — pinned in Task 1 tests.
3. **Editing matric number after linking an existing dancer:** Changing the matric field to a different student's matric in `AddDancerDialog` must automatically clear `linkedExisting` so it cannot bypass another student's matric conflict check — pinned in Task 2 tests.
4. **Switching Target Event while an existing dancer is linked:** Switching Target Event in `AddDancerDialog` to an event the linked dancer already joined must show `ALREADY IN EVENT` and prevent duplicate submission — pinned in Task 2 tests.
5. **Single-event or archived-event `DETAILS` drawer enrollment:** Clicking `+ ENROLL IN EVENT` from a single-event (or archived-event) `DETAILS` sheet must pre-fill immediately from `initialDancer` while consulting `members.directory` to identify any other active events the dancer already joined — pinned in Task 2 tests.

---

### Task 1: Shared Types & Backend Returning-Dancer API (`@umdsc/shared` + `@umdsc/api`)

**Files:**
- Modify: `shared/src/types.ts:70-80`
- Modify: `api/src/features/members.ts:1-25,165-345,515-565,670-690`
- Test: `api/test/features/members.test.ts:470-560`

**Interfaces:**
- Consumes: `normalizeMatric`, `nameKey`, `fullNameMatches` from `api/src/logic/normalize.ts`; `readEventMembers` from `api/src/features/eventMembers.ts`; `isActiveMember` from `api/src/logic/styleMatcher.ts`; `AppError` (4th arg `latest`) from `api/src/errors.ts`.
- Produces:
  - `@umdsc/shared`: `DancerDirectoryEntry`, `DancerProfile`, `DancerProfileLookup`, `ExistingMatricConflictLatest`
  - `@umdsc/api` routes:
    - `members.directory` (`perm: 'members.view'`, payload `{ eventId?: string }`) -> `DancerDirectoryEntry[]`
    - `members.lookupProfile` (`perm: 'members.view'`, payload `{ matricKey?: string; matricRaw?: string }`) -> `DancerProfileLookup`
    - `members.add` (`perm: 'members.import'`, payload `{ eventId, fullName, matricRaw, contact?, email?, gender?, nationality?, styleIds?, linkExisting?: boolean }`) -> `{ memberId: string, result: ImportResult }`, throwing `AppError('VALIDATION', ..., false, ExistingMatricConflictLatest)` only when `!linkExisting && !fullNameMatches(fullName, signIn.fullName)`.

- [ ] **Step 1: Add shared interfaces to `shared/src/types.ts` and rebuild `@umdsc/shared`**

Add `DancerDirectoryEntry`, `DancerProfile`, `DancerProfileLookup`, and `ExistingMatricConflictLatest` right after `Member` in `shared/src/types.ts` matching Section 4 of the spec verbatim.

Run: `npm run build -w shared`
Expected: PASS (`tsc` exits `0`).

- [ ] **Step 2: Write failing backend tests in `api/test/features/members.test.ts`**

Add tests covering:
1. `members.directory` returns deduplicated active `MemberIndex` entries across both active and archived events, sorted alphabetically by `fullName`, with accurate `eventNames` and `registeredInTargetEvent` (using active members of the target `eventId`, and `false` when `eventId` is omitted).
2. `members.lookupProfile` normalizes `23005147/1` → `23005147`, resolves full profile (`matricRaw`, `contact`, `email`, `gender`, `nationality`) from the dancer's newest event sheet first, gracefully falls back across older sheets or to `MemberIndex` when a sheet is missing/unreadable, returns `{ found: false }` for unknown matrics, and invalidates its `prof:<matricKey>` cache when `members.edit` updates the dancer's phone/email.
3. `members.add` for returning dancers:
   - Enrolls a returning dancer from an archived or earlier active event into a new event when `fullNameMatches` passes (e.g., `"CHAN DA HUI"` or `"Chan DaHui"` / word-order / minor 1-char variation for `"Chan Da Hui"` with matric `"23005147/1"`), writing **only** to the new event's response sheet (leaving the previous event's sheet untouched) and merging both `eventIds` + `eventStyles` into `MemberIndex`.
   - Enrolls a returning dancer with `linkExisting: true` even when the name differs substantially (e.g., preferred vs legal name), logging `Added returning dancer ...` in `AuditLog`.
   - Rejects an unrelated name when `linkExisting` is false/omitted with `code === 'VALIDATION'` and `error.latest` matching `{ kind: 'EXISTING_DANCER_NAME_MISMATCH', existingMatricKey, existingFullName, existingEventIds, existingEventNames }`.
   - Still rejects duplicate enrollment into the **same** target event even when `linkExisting: true`.
   - Preserves existing `members.edit` and `members.selfEdit` cross-student matric conflict protection.

- [ ] **Step 3: Run backend tests to verify RED phase**

Run: `npm test -w api -- test/features/members.test.ts`
Expected: FAIL on the new tests (`Unknown action: members.directory`, `Unknown action: members.lookupProfile`, missing `latest` / failed fuzzy returning-dancer `members.add`).

- [ ] **Step 4: Implement `members.directory`, `members.lookupProfile`, cache invalidation, and returning-dancer `members.add` in `api/src/features/members.ts`**

1. Import `fullNameMatches` from `../logic/normalize` and `DancerDirectoryEntry`, `DancerProfile`, `DancerProfileLookup`, `ExistingMatricConflictLatest` from `@umdsc/shared`.
2. Add helper `invalidateProfileCache(ctx: Ctx, matricKey: string)` calling `ctx.cache.remove('prof:' + matricKey)` and invoke it in `members.add`, `members.edit` (old + new keys), `members.remove`, and `members.selfEdit` (old + new keys).
3. Implement `members.directory` (`perm: 'members.view'`, `write: false`):
   - Deduplicate active `MemberIndex` rows by `matricKey` (merging `eventIds`, keeping newest `lastEventEnd` and canonical `fullName`).
   - Map all active & archived `ctx.db.events` IDs → names.
   - When `payload?.eventId` matches an event, compute `targetActiveMatrics` via `readEventMembers(ctx, targetEvent).filter(isActiveMember)` (catching errors safely so a broken sheet never crashes directory listing).
   - Sort alphabetically by `fullName` and return `DancerDirectoryEntry[]`.
4. Implement `members.lookupProfile` (`perm: 'members.view'`, `write: false`):
   - Normalize `payload?.matricKey || payload?.matricRaw`, validate non-empty.
   - Check `MemberIndex` active rows; return `{ found: false }` if none.
   - Check `ctx.cache.get('prof:' + key)`; parse and return cached `DancerProfile` on hit.
   - Order referenced `EventItem` rows newest → oldest (`endDate` desc, `updatedAt` desc), read each event's `Members` sheet in `try/catch`, pick the first active match (`m.matricKey === key`) with contact/email details (or fall back to `MemberIndex` fields if none readable).
   - Cache `prof:${key}` for `60` seconds and return `{ found: true, profile }`.
5. Update `members.add`:
   - Keep duplicate-in-target-event check unchanged (blocks even if `linkExisting: true`).
   - For `signIn` in `MemberIndex` (`signIn.eventIds.length > 0`): allow if `Boolean(payload?.linkExisting)` OR `signIn.nameKey === nameKey(fullName)` OR `fullNameMatches(fullName, signIn.fullName)`.
   - Otherwise throw `AppError('VALIDATION', 'Matric ${matricRaw} already belongs to ${signIn.fullName}', false, conflictLatest)` with `ExistingMatricConflictLatest`.
   - Log `Added returning dancer ...` when `Boolean(signIn)`, otherwise `Added ...`.
   - Call `invalidateProfileCache(ctx, matricKey)`.

- [ ] **Step 5: Run backend tests to verify GREEN phase**

Run: `npm test -w api -- test/features/members.test.ts`
Expected: PASS (all existing + new member tests green).

- [ ] **Step 6: Commit Task 1**

```powershell
git add shared/src/types.ts api/src/features/members.ts api/test/features/members.test.ts
git commit -m "feat(api): add dancer directory/profile lookup and returning-dancer enrollment"
```

---

### Task 2: Two-Mode `AddDancerDialog` & `DETAILS` Drawer `+ ENROLL IN EVENT` Shortcut (`@umdsc/web`)

**Files:**
- Modify: `web/src/features/members/AddDancerDialog.tsx:1-201`
- Modify: `web/src/features/members/MembersPage.tsx:35-45,400-470`
- Create: `web/src/features/members/AddDancerDialog.test.tsx`
- Modify: `web/src/features/members/MembersPage.test.tsx:215-428`

**Interfaces:**
- Consumes: `members.directory`, `members.lookupProfile`, `members.add` (with optional `linkExisting?: boolean`), and `@umdsc/shared` types `DancerDirectoryEntry`, `DancerProfile`, `DancerProfileLookup`, `ExistingMatricConflictLatest`; `ApiError` from `web/src/lib/api.ts`.
- Produces:
  - `AddDancerDialogProps` extended with optional `initialMode?: 'existing' | 'new'` and `initialDancer?: Partial<DancerProfile> & { matricKey?: string; eventIds?: string[] }`.
  - Pure helper `normalizeMatricClient(raw: string): string` (exported for tests; mirrors backend `normalizeMatric`: trims, strips trailing `/\d+`, uppercases, removes spaces and hyphens).

- [ ] **Step 1: Write failing frontend tests in `web/src/features/members/AddDancerDialog.test.tsx` and `web/src/features/members/MembersPage.test.tsx`**

In `web/src/features/members/AddDancerDialog.test.tsx`, write tests for:
1. **`EXISTING DANCER` mode search & auto-fill:** Switching to `EXISTING DANCER` searches `members.directory` across active & archived events, disables entries with `registeredInTargetEvent: true` showing `ALREADY IN EVENT`, clicks an eligible dancer (`Chan Da Hui`, `23005147`), fetches `members.lookupProfile`, auto-fills all 6 editable fields, selects a dance class, and submits `members.add` with `linkExisting: true`.
2. **`NEW DANCER` mode live matric auto-detect (`23005147/1` suffix variant):** Typing `23005147/1` matches `matricKey: '23005147'` in `members.directory`, displays `[data-testid="returning-dancer-banner"]` with `AUTO-FILL & LINK CHAN DA HUI`, and clicking it auto-fills all fields and submits with `linkExisting: true`.
3. **Resetting `linkExisting` on matric change:** After linking Chan Da Hui, changing `Matric Number` to a brand-new matric `25009999` clears the linked state and submits **without** `linkExisting: true`.
4. **Switching Target Event while linked:** Selecting a Target Event where the linked dancer is already registered displays the already-registered notice and disables submit until another event or dancer is selected.
5. **Backend conflict recovery (`EXISTING_DANCER_NAME_MISMATCH`):** When `members.add` throws `ApiError('VALIDATION', 'Matric 23005147/1 already belongs to Chan Da Hui', false, { kind: 'EXISTING_DANCER_NAME_MISMATCH', existingMatricKey: '23005147', existingFullName: 'Chan Da Hui', existingEventIds: ['evt_old'], existingEventNames: ['OCT CLASS'] })`, renders a `USE CHAN DA HUI & AUTO-FILL` button (`min-h-[44px]`) that fetches their profile, links them, and clears the error.
6. **Zero-latency `initialDancer` pre-fill:** Opening with `initialMode="existing"` and a complete `initialDancer` pre-fills all 6 fields immediately without calling `members.lookupProfile`, defaults Target Event to an active event not in `initialDancer.eventIds`, and respects `members.directory` if the dancer is already in another active event.

In `web/src/features/members/MembersPage.test.tsx`, add tests for:
7. **`DETAILS` drawer `+ ENROLL IN EVENT` shortcut (active & archived views):** Opening `DETAILS` for a dancer when an unenrolled active event exists shows `+ ENROLL IN EVENT` (even when viewing an archived event where `EDIT DETAILS` is hidden!), clicking it opens `AddDancerDialog` pre-filled with that dancer on the unenrolled active event, and completing enrollment invalidates `['members-directory']` and refreshes the roster.

- [ ] **Step 2: Run frontend tests to verify RED phase**

Run: `npm test -w web -- src/features/members/AddDancerDialog.test.tsx src/features/members/MembersPage.test.tsx`
Expected: FAIL on the new tests.

- [ ] **Step 3: Implement two-mode `AddDancerDialog.tsx` and `MembersPage.tsx` shortcut**

1. In `web/src/features/members/AddDancerDialog.tsx`:
   - Export `normalizeMatricClient(raw: string): string`.
   - Query `members.directory` with `useQuery<DancerDirectoryEntry[]>({ queryKey: ['members-directory', selectedEvent?.id || ''], queryFn: ... })` (gracefully defaulting to `[]` if query fails or mock returns empty).
   - Render 8-bit `role="tablist"` mode switcher (`EXISTING DANCER` / `NEW DANCER`, each `min-h-[44px]`, `font-display text-[10px] sm:text-[11px]`). Keep `Sheet` title as `ADD NEW DANCER` when in `'new'` mode (and `ENROLL EXISTING DANCER` when in `'existing'` mode) for backward compatibility.
   - Implement `EXISTING DANCER` search box + `max-h-56 overflow-y-auto` list (`min-h-[44px]` buttons, `ALREADY IN EVENT` badge + `disabled` when `registeredInTargetEvent === true`), linked confirmation chip (`LINKED EXISTING DANCER: <Name>` + `CHANGE` button), and on-demand `members.lookupProfile` loading/auto-fill.
   - Implement `initialDancer` zero-latency pre-fill (skipping `members.lookupProfile` when `initialDancer.fullName` and at least one of `contact`/`email` are already present; selecting the first active event not in `initialDancer.eventIds`).
   - Implement `NEW DANCER` live returning-dancer detection against `directory` using `normalizeMatricClient(values.matricRaw)`:
     - Already in target event → inline warning notice + disable submit.
     - Exists in previous events → `[data-testid="returning-dancer-banner"]` with `AUTO-FILL & LINK <NAME>` (`min-h-[44px]`).
   - Clear `linkedExisting` automatically if admin edits `matricRaw` to a different `normalizeMatricClient` key.
   - Re-check `registeredInTargetEvent` whenever `selectedEventId` changes (combining `directory` + `initialDancer?.eventIds`).
   - Pass `linkExisting: true` in `members.add` payload **only** when `linkedExisting` is active (keeping new-dancer payload identical to existing contract).
   - Catch `ApiError` with `latest?.kind === 'EXISTING_DANCER_NAME_MISMATCH'` and render one-click `USE <existingFullName> & AUTO-FILL` (`min-h-[44px]`).
   - Enforce `>= 10px` fonts, `>= 44px` tap targets, and zero horizontal overflow at `360px`/`390px`.
2. In `web/src/features/members/MembersPage.tsx`:
   - Replace `addingDancer: boolean` with `addDialogState: null | { mode: 'new' | 'existing'; defaultEventId?: string; initialDancer?: Partial<DancerProfile> & { matricKey?: string; eventIds?: string[] } }`.
   - In `DETAILS` `Sheet`, compute `unenrolledActiveEvents = events.filter(e => e.status !== 'archived' && !(selectedMember.eventIds || []).includes(e.id))` and render a `flex flex-wrap gap-2` action row with `EDIT DETAILS` (when `editableEventIds(selectedMember).length > 0`) and `+ ENROLL IN EVENT` (`min-h-[44px]`, when `canImport && unenrolledActiveEvents.length > 0`).
   - In `handleDancerMutated()`, also invalidate `queryClient.invalidateQueries({ queryKey: ['members-directory'] })`.

- [ ] **Step 4: Run frontend tests & `impeccable detect` to verify GREEN phase**

Run:
```powershell
npm test -w web -- src/features/members/AddDancerDialog.test.tsx src/features/members/MembersPage.test.tsx src/components/ui/neon.test.tsx
.\.agents\skills\impeccable\scripts\impeccable.cmd detect --json web/src/features/members/AddDancerDialog.tsx web/src/features/members/MembersPage.tsx
```
Expected: All tests PASS (including `neon.test.tsx` zero sub-10px check) and `impeccable detect` returns `[]` (or zero findings on modified lines).

- [ ] **Step 5: Commit Task 2**

```powershell
git add web/src/features/members/AddDancerDialog.tsx web/src/features/members/AddDancerDialog.test.tsx web/src/features/members/MembersPage.tsx web/src/features/members/MembersPage.test.tsx
git commit -m "feat(web): add two-mode returning dancer enrollment dialog and DETAILS shortcut"
```

---

### Task 3: Handover Guides, Full Verification, Mobile Layout & Live Deployment

**Files:**
- Modify: `docs/HANDOVER.md`
- Modify: `docs/guides/en/2-admin-guide.md`
- Modify: `docs/guides/zh/2-admin-guide.md`
- Modify: `docs/guides/en/4-admin-handover-guide.md`
- Modify: `docs/guides/zh/4-admin-handover-guide.md`
- Regenerate: `docs/guides/docx/*.docx` (via `node scripts/build-guide-docx.mjs`)

**Interfaces:**
- Consumes: Final implemented behavior from Task 1 and Task 2.
- Produces: Up-to-date English & Chinese operational guides + compiled `.docx` files, verified full monorepo test/build/mobile-layout passes, live GAS deployment (`@107+`), and verified live sandbox check.

- [ ] **Step 1: Update `docs/HANDOVER.md` and bilingual Admin & Handover Guides (EN & ZH)**

Document:
- Two-mode `+ ADD DANCER` dialog (`EXISTING DANCER` database lookup across active + archived events with one-click auto-fill, and `NEW DANCER` live returning-dancer detection + recovery prompt).
- `+ ENROLL IN EVENT` shortcut inside any dancer's `DETAILS` drawer.
- Historical record preservation (only the new event's response sheet is written; `MemberIndex` links all events cleanly; full public forms remain closed).

- [ ] **Step 2: Recompile all 10 Word `.docx` guides**

Run: `node scripts/build-guide-docx.mjs`
Expected: PASS (`exit 0`, all 10 `.docx` guides rebuilt cleanly).

- [ ] **Step 3: Run full monorepo unit tests, production build, and Playwright mobile layout check**

Run:
```powershell
npm test -ws --if-present
npm run build
Push-Location web; npx playwright test e2e/phone-layout.spec.ts; Pop-Location
git checkout -- docs/superpowers/reports/shots/
```
Expected: 100% pass across `@umdsc/shared`, `@umdsc/api`, `@umdsc/web` (`neon.test.tsx` included), `npm run build` exits `0`, and Playwright `360px`/`390px` zero-overflow test passes.

- [ ] **Step 4: Commit documentation & guide updates**

```powershell
git add docs/HANDOVER.md docs/guides/
git commit -m "docs(guides): document returning dancer enrollment and rebuild Word guides"
```

- [ ] **Step 5: Deploy GAS backend, run live sandbox verification, and push `main` (after final whole-branch review passes)**

Run:
```powershell
npm run push -w api
node scripts/live-sandbox-verify.mjs
git push origin main
```
Expected: GAS backend deploys cleanly to immutable Web App deployment, `live-sandbox-verify.mjs` passes with zero leftover test records, and `origin/main` triggers Cloudflare Workers frontend deployment.
