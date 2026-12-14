# Returning Dancer Enrollment & Database Lookup — Design Specification

**Date:** 2026-12-14  
**Scope:** `@umdsc/shared`, `@umdsc/api`, `@umdsc/web`, handover & bilingual admin guides  
**Status:** Draft for owner review

---

## 1. Problem Statement & Root Cause

When an admin tries to add a previously registered dancer into a new event (for example, adding a dancer from an earlier monthly class or archived workshop into a new Latin workshop) via **Dancers › `+ ADD DANCER`**, two problems occur:

1. **Unnecessary manual re-entry:** `AddDancerDialog` ([web/src/features/members/AddDancerDialog.tsx](../../../web/src/features/members/AddDancerDialog.tsx)) has no way to search or select dancers already stored in the Google Drive database (`MemberIndex` and historical event `Members` sheets). Admins must re-type all 6 fields (`Full Name`, `Matric Number`, `Phone Number`, `Email`, `Gender`, `Nationality`) from scratch.
2. **Blocking name-mismatch validation error:** In [api/src/features/members.ts](../../../api/src/features/members.ts), `members.add` checks:
   ```ts
   const signIn = ctx.db.memberIndex.find(m => m.matricKey === matricKey && m.active)[0];
   if (signIn && signIn.eventIds.length > 0 && signIn.nameKey !== nameKey(fullName)) {
     throw new AppError('VALIDATION', `Matric ${matricRaw} already belongs to ${signIn.fullName}`);
   }
   ```
   Any minor spelling, spacing, word-order, or naming variation compared to a prior event's `MemberIndex.nameKey` throws `Matric <raw> already belongs to <name>` and completely blocks enrolling the returning dancer into the new event.

---

## 2. Goals & Non-Goals

### Goals
- Allow admins to enroll **previously registered dancers** (from either active or archived events) into any active, writable event with minimal typing via a fast two-stage database lookup and one-click auto-fill.
- Keep adding **brand-new dancers** equally fast in the same `+ ADD DANCER` dialog, with instant client-side matric auto-detection if the typed matric already exists in the database.
- Prevent dead-end validation errors when adding a returning dancer to a new event: allow confirmed existing-dancer links (`linkExisting: true`) and fuzzy name matches (`fullNameMatches`), while protecting against accidental wrong-person matric typos via a structured one-click **"Use Existing Dancer & Auto-Fill"** recovery prompt.
- Preserve historical event data: enrolling a returning dancer writes **only** to the target event's Google Form response sheet and links the new event into `MemberIndex`, leaving previous event sheets untouched.
- Add a **`+ ENROLL IN EVENT`** shortcut directly inside a dancer's `DETAILS` drawer on `/admin/members` (including dancers viewed from archived events or `ALL EVENTS`).

### Non-Goals
- No spreadsheet schema migration for `MemberIndex` (no new PII columns added to `UMDSC_System`).
- No modification to past or archived event response sheets when a returning dancer updates contact details for a new event.
- No automatic reopening of full public Google Forms (`suppressFormReopen: true` remains enforced for admin-added enrollments).

---

## 3. Global Constraints & Invariants

- **8-Bit Retro Neon Aesthetic (Spec §13.1):** Strictly preserve the 8-bit retro UI (`px-panel`, `px-well`, `--outline`, Press Start 2P / Pixelify Sans / VT323). Do **not** apply minimalist/soft/brutalist/redesign styles.
- **Typography Floor:** Zero sub-10px fonts anywhere across `web/src/**/*.{ts,tsx}` (enforced by `web/src/components/ui/neon.test.tsx`).
- **Tap Targets:** All interactive buttons, mode tabs, list items, and inputs must have `min-h-[44px]`.
- **Responsive Zero-Overflow:** Zero horizontal overflow at `360px` and `390px` viewports.
- **Security & Secrets:** Never log, commit, or expose club credentials, tokens, or `.clasprc.json`.
- **Data Retention:** Respect the 3-year retention rule (`pastRetention`); never write to archived or past-retention events, and gracefully fall back when a historical `Members` sheet is unreadable or retention-wiped.

---

## 4. Shared Types (`@umdsc/shared`)

Add to `shared/src/types.ts`:

```ts
export interface DancerDirectoryEntry {
  matricKey: string;
  fullName: string;
  eventIds: string[];
  eventNames: string[];
  lastEventEnd: ISODate;
  registeredInTargetEvent: boolean;
}

export interface DancerProfile {
  matricKey: string;
  matricRaw: string;
  fullName: string;
  contact: string;
  email: string;
  gender: string;
  nationality: string;
  eventIds: string[];
  eventNames: string[];
}

export interface DancerProfileLookup {
  found: boolean;
  profile?: DancerProfile;
}

export interface ExistingMatricConflictLatest {
  kind: 'EXISTING_DANCER_NAME_MISMATCH';
  existingMatricKey: string;
  existingFullName: string;
  existingEventIds: string[];
  existingEventNames: string[];
}
```

---

## 5. Backend Architecture (`@umdsc/api`)

All changes live cleanly in `api/src/features/members.ts` (reusing `fullNameMatches`, `normalizeMatric`, `nameKey` from `api/src/logic/normalize.ts`, `readEventMembers` from `api/src/features/eventMembers.ts`, and `CacheService` via `ctx.cache`).

### 5.1 New Route: `members.directory`
- **Permission:** `members.view` (`write: false`)
- **Payload:** `{ eventId?: string }` (optional target event ID)
- **Behavior:**
  1. Reads active `MemberIndex` rows (`ctx.db.memberIndex.find(m => m.active)`). Deduplicates by `matricKey` defensively (combining `eventIds`, keeping the latest `lastEventEnd` and canonical `fullName`).
  2. Reads all `Events` (`ctx.db.events.find(e => e.active)`) to map every `eventId` → `event.name` (covers both active and archived events).
  3. Computes `registeredInTargetEvent`:
     - When `eventId` is provided and resolves to an active event, reads that single target event's active members via `readEventMembers(ctx, targetEvent).filter(isActiveMember)` (already cached in `CacheService`) and sets `registeredInTargetEvent = targetActiveMatrics.has(entry.matricKey)`.
     - When `eventId` is omitted (or does not match an event), sets `registeredInTargetEvent = false`.
  4. Sorts entries alphabetically by `fullName` (`localeCompare`, case-insensitive).
  5. Returns `DancerDirectoryEntry[]`.

### 5.2 New Route: `members.lookupProfile`
- **Permission:** `members.view` (`write: false`)
- **Payload:** `{ matricKey?: string; matricRaw?: string }`
- **Behavior:**
  1. Computes `key = normalizeMatric(payload?.matricKey || payload?.matricRaw || '')`. If `!key`, throws `AppError('VALIDATION', 'Enter a valid matric number')`.
  2. Finds active `MemberIndex` row(s) matching `key`. If none exist, returns `{ found: false }`.
  3. Checks short-lived cache key `prof:${key}` (TTL 60s). If hit, returns `{ found: true, profile: cached }`.
  4. Resolves all `eventIds` referenced by matching `MemberIndex` rows, maps them to `EventItem` records, and sorts descending by `endDate` (newest first, falling back to `updatedAt` desc).
  5. Walks events newest → oldest:
     - Calls `readEventMembers(ctx, ev)` inside a `try/catch` (one inaccessible/deleted archived sheet never crashes lookup).
     - Picks the first active (`isActiveMember`) row with `m.matricKey === key` (or if only a non-removed historical row exists, prefers one with non-empty contact/email).
     - Stops immediately on first complete match (typically 1 Drive spreadsheet read).
  6. Builds `DancerProfile`:
     - `matricKey`: `key`
     - `matricRaw`: found `m.matricRaw` or `key`
     - `fullName`: found `m.fullName` or `signIn.fullName`
     - `contact`, `email`, `gender`, `nationality`: from found member (or `''` if past retention / unavailable)
     - `eventIds`, `eventNames`: combined unique active/archived event IDs and human names from `MemberIndex` + `Events`.
  7. Caches `profile` in `ctx.cache` (`prof:${key}`, 60s) and returns `{ found: true, profile }`.

### 5.3 Enhanced Route: `members.add`
- **Permission:** `members.import` (`write: true`, `bumpsData: true`)
- **Payload additions:** optional `linkExisting?: boolean` (defaults to `false`).
- **Behavior changes:**
  1. Existing validations remain intact: active writable `eventId`, non-empty `fullName`, valid `matricKey` (`>= 4` chars), valid optional `contact`/`email`, at least 1 valid `styleId` belonging to `event`.
  2. **Duplicate in target event check (unchanged):** If `activeMembers.some(m => m.matricKey === matricKey)` in target `event`, throws `AppError('VALIDATION', 'Matric ${matricRaw} is already registered in ${event.name}')`.
  3. **Returning dancer check (replaces strict `signIn.nameKey !== nameKey(fullName)`):**
     - Look up `signIn = ctx.db.memberIndex.find(m => m.matricKey === matricKey && m.active)[0]`.
     - If `signIn && signIn.eventIds.length > 0`:
       - Compute `isConfirmedExisting = Boolean(payload?.linkExisting)` and `isFuzzyNameMatch = signIn.nameKey === nameKey(fullName) || fullNameMatches(fullName, signIn.fullName)`.
       - If `!isConfirmedExisting && !isFuzzyNameMatch`:
         - Build `existingEventNames` from `ctx.db.events`.
         - Throw `AppError('VALIDATION', 'Matric ${matricRaw} already belongs to ${signIn.fullName}', false, { kind: 'EXISTING_DANCER_NAME_MISMATCH', existingMatricKey: signIn.matricKey, existingFullName: signIn.fullName, existingEventIds: signIn.eventIds, existingEventNames })`.
       - Otherwise: allow enrollment!
  4. **Historical sheet preservation:** Append the new row **only** to the target `event`'s Google Form response sheet (never modifying any previous event's sheet).
  5. **Immediate sync & cache hygiene:**
     - Run `runMemberSync(ctx, event.id, event)` (`full: true, purgeRemoved: true, suppressFormReopen: true`), which updates the target event's `Members` sheet, target `Attendance` sheet(s), and merges `event.id` + `styleIds` into `MemberIndex` while keeping full public forms closed.
     - Invalidate `ctx.cache.remove('prof:' + matricKey)` in `members.add`, `members.edit`, `members.remove`, and `members.selfEdit`.
  6. **Audit log:** Record `Added returning dancer ${fullName} (${matricRaw}) to ${event.name} [${styleIds.join(',')}]` when `Boolean(signIn)`, or `Added ${fullName} ...` for first-time dancers.
  7. **Scope boundary:** `members.edit` and `members.selfEdit` retain their existing strict cross-student matric ownership guards (they only invalidate `prof:${matricKey}` cache on update).

---

## 6. Frontend Architecture (`@umdsc/web`)

### 6.1 Enhanced `AddDancerDialog.tsx`
- **Props:**
  ```ts
  export interface AddDancerDialogProps {
    events: EventListItem[];
    styles: DanceStyle[];
    defaultEventId?: string;
    initialMode?: 'existing' | 'new';
    initialDancer?: Partial<DancerProfile> & { matricKey?: string; eventIds?: string[] };
    onClose: () => void;
    onSaved: () => void;
  }
  ```
- **Directory Query:**
  - Fetches `members.directory` via React Query (`queryKey: ['members-directory', selectedEvent?.id || '']`) while the dialog is open.
- **Mode Switcher (`role="tablist"`, `min-h-[44px]` tabs):**
  - **`EXISTING DANCER`** | **`NEW DANCER`**
  - Defaults to `initialMode ?? 'new'` (when opened from `+ ADD DANCER`, defaults to `'new'` with instant matric auto-detect, or user taps `'EXISTING DANCER'` in 1 click; when opened from a dancer's `DETAILS` drawer via `+ ENROLL IN EVENT`, defaults to `'existing'` with that dancer pre-selected and pre-filled immediately from `initialDancer` without requiring an extra `members.lookupProfile` round-trip).
- **`EXISTING DANCER` Mode:**
  1. Target Event selector (if multiple active events exist; when `initialDancer` is supplied, automatically defaults to the first active event NOT in `initialDancer.eventIds`!).
  2. Search input (`min-h-[44px]`, placeholder `"Search existing dancer by name or matric..."`) filtering `directory` client-side by `fullName` or `matricKey`.
  3. Scrollable 8-bit result list (`max-h-56 overflow-y-auto`):
     - Each item is a `min-h-[44px]` button showing `fullName`, `matricKey`, and previous event count/names.
     - Entries with `registeredInTargetEvent === true` display an **`ALREADY IN EVENT`** badge and are disabled (`disabled`) so admins cannot accidentally double-enroll.
  4. Clicking an eligible dancer:
     - Marks that dancer as selected (`linkedExisting = { matricKey, fullName, eventNames }`), displays a gold confirmation chip (**`LINKED EXISTING DANCER: <Name> (<Matric>)`** + `CHANGE` button), and calls `members.lookupProfile({ matricKey })` (showing an inline loading state while fetching).
     - Populates all 6 form inputs (`fullName`, `matricRaw`, `contact`, `email`, `gender`, `nationality`) — all remaining editable for this new event — and preserves the user's selected dance class(es).
     - Submit button reads **`ENROLL DANCER`** (or **`ENROLLING…`**) and passes `linkExisting: true` to `members.add`.
- **`NEW DANCER` Mode (with Live Returning-Dancer Detection):**
  1. As the admin types `Matric Number`, normalize client-side (same rule: strip trailing `/\d+`, uppercase, strip spaces/hyphens) and check `directory` in memory.
  2. **Match already in target event:** Show red/amber inline status notice: *"`<matric>` (`<fullName>`) is already registered in `<event.name>`. Open their Details on the roster to change classes."*
  3. **Match in previous events (not in target event):** Show gold 8-bit status banner (`role="status"`, `data-testid="returning-dancer-banner"`):
     - *"Returning dancer found in database: **Chan Da Hui** (previous: …)."*
     - One-click **`AUTO-FILL & LINK CHAN DA HUI`** button (`min-h-[44px]`) that switches to linked existing-dancer state, calls `members.lookupProfile`, auto-fills all 6 fields, and sets `linkExisting = true`.
  4. **Conflict Recovery on Submit:** If the admin submits anyway with an unrelated name and `members.add` returns `ApiError` with `latest.kind === 'EXISTING_DANCER_NAME_MISMATCH'`, render the validation message together with a one-click **`USE <existingFullName> & AUTO-FILL`** button (`min-h-[44px]`) that immediately loads their profile and sets `linkExisting = true`.

### 6.2 `MembersPage.tsx` `DETAILS` Drawer Shortcut
- Inside the `DETAILS` `Sheet` action bar (alongside `EDIT DETAILS`):
  - Compute `unenrolledActiveEvents = openEvents.filter(ev => !(selectedMember.eventIds || []).includes(ev.id))` (where `openEvents` are active non-archived events).
  - Whenever `canImport && unenrolledActiveEvents.length > 0`, render a **`+ ENROLL IN EVENT`** `PixelButton` (`variant="primary"`, `size="sm"`, `min-h-[44px]`).
  - Clicking it closes the `DETAILS` sheet and opens `AddDancerDialog` with:
    - `initialMode="existing"`
    - `defaultEventId={unenrolledActiveEvents[0].id}`
    - `initialDancer={{ matricKey: selectedMember.matricKey, matricRaw: selectedMember.matricRaw, fullName: selectedMember.fullName, contact: selectedMember.contact, email: selectedMember.email, gender: selectedMember.gender, nationality: selectedMember.nationality, eventIds: selectedMember.eventIds }}`
- In `handleDancerMutated()`, also invalidate `['members-directory']` so the directory cache stays fresh after any add/edit/remove.

---

## 7. Error Handling & Edge Cases

1. **Dancer from an archived or retention-wiped event:** `members.directory` still lists them from `MemberIndex`; `members.lookupProfile` tolerates missing/wiped spreadsheets and falls back to `{ matricKey, matricRaw: matricKey, fullName, contact: '', email: '', gender: '', nationality: '' }` so the admin can fill missing contact info and still enroll cleanly.
2. **Matric format variants (`23005147/1` vs `23005147` vs `2300-5147`):** Both client-side live detection and backend `normalizeMatric` normalize identically so `23005147/1` always matches `23005147`.
3. **Switching Target Event inside `AddDancerDialog`:** Re-evaluates `registeredInTargetEvent` against the newly chosen event; if the currently linked dancer is already in the newly selected event, displays an inline notice and disables submit until another event or dancer is chosen.
4. **Full dance classes in target event:** Continues showing `FULL — ADMIN OVERRIDE (FORM STAYS CLOSED)` and passes `suppressFormReopen: true` on backend sync so public registration remains closed.
5. **Rapid edit after auto-fill:** Editing any auto-filled field (e.g., new phone number) keeps `linkExisting: true` as long as `normalizeMatric(matricRaw)` still equals `linkedExisting.matricKey`; if the admin changes the matric number to a completely different student, `linkedExisting` automatically resets to `null`.

---

## 8. Testing & Verification Strategy

1. **Backend Unit Tests (`api/test/features/members.test.ts`):**
   - `members.directory`: returns dancers across both active and archived events, deduplicates duplicate `MemberIndex` rows, accurately flags `registeredInTargetEvent`.
   - `members.lookupProfile`: resolves full profile from newest event first, falls back across older events when newest is missing/unreadable, returns `{ found: false }` for unknown matrics, invalidates cache on `members.edit`.
   - `members.add`:
     - Enrolls returning dancer from previous/archived event when `fullNameMatches` passes (even with case/spacing/order/1-char typo differences).
     - Enrolls returning dancer with `linkExisting: true` even if name changed (e.g., legal vs preferred name), writing ONLY to target event response sheet and leaving previous event response sheet unchanged, while merging both `eventIds` in `MemberIndex`.
     - Rejects unrelated name when `linkExisting` is false/omitted with `latest.kind === 'EXISTING_DANCER_NAME_MISMATCH'`.
     - Still blocks duplicate enrollment into the SAME active event even when `linkExisting: true`.
2. **Frontend Unit Tests (`web/src/features/members/AddDancerDialog.test.tsx` & `MembersPage.test.tsx`):**
   - `EXISTING DANCER` search, disabled `ALREADY IN EVENT` rows, auto-fill from `members.lookupProfile`, editable fields, `ENROLL DANCER` submission with `linkExisting: true`.
   - `NEW DANCER` live returning-dancer gold banner on matric match + one-click `AUTO-FILL & LINK` action.
   - `EXISTING_DANCER_NAME_MISMATCH` backend conflict recovery button (`USE <NAME> & AUTO-FILL`).
   - `DETAILS` drawer `+ ENROLL IN EVENT` shortcut for both active-event and archived-event dancers.
3. **Quality Gates & Deployment:**
   - `npm test -ws --if-present` (including `neon.test.tsx` `>= 10px` invariant)
   - `impeccable detect --json` on modified UI files
   - `npm run build`
   - Mobile zero-overflow Playwright check (`web/e2e/phone-layout.spec.ts`)
   - Update `docs/HANDOVER.md`, bilingual guides (`docs/guides/en/2-admin-guide.md`, `docs/guides/zh/2-admin-guide.md`, `4-admin-handover-guide.md`), and rebuild all `.docx` guides (`node scripts/build-guide-docx.mjs`)
   - Deploy GAS backend (`npm run push -w api`) + `node scripts/live-sandbox-verify.mjs` + push frontend to `origin/main`.
