# Instructor Auto-Deduplication & Cross-Style Event Wizard Assignment — Design Spec

**Date:** 2026-11-30  
**Supervisor:** Main Session (Controller)  
**Subagents (Implementers & Reviewers):** Gemini 4 Hydrogen (`Model: 'pro'`)  
**Execution Method:** `superpowers:subagent-driven-development`

---

## 1. Problem Statement & Root Cause Analysis

1. **Duplicate Instructor Cards Created From the Event Wizard (`Haydrien Chin` in `Latin` & `LATIN (SAMBA)`):**
   - `api/src/features/masterData.ts` (`crudRoutes` for `instructors`) performs no uniqueness check or auto-merge on `instructors.create`, unlike `styles.create` (`assertUniqueStyle`).
   - In `web/src/features/events/steps/StylesStep.tsx` (`InstructorPicker`), each ticked dance style only renders `instructorsForStyle(instructors, style.id)`. Admins have no way in the Event Wizard to pick an existing instructor who currently teaches another dance style, so they click `+ NEW INSTRUCTOR` again and submit the same instructor under a second dance style, creating duplicate rows in the `Instructors` sheet.
   - `StylesStep.tsx` (`createInstructor.onSuccess`, lines 454–456) appends `[...prev, newInst]` blindly to React Query's `['instructors']` cache instead of upserting by `id`.
2. **Existing Duplicate Instructors Already Live in Production:**
   - Live events (`events.styleInstructors`) and class sessions (`sessions.instructorId`) may reference the second duplicate instructor row ID, so cleaning up existing duplicates requires merging metadata into one canonical record and remapping all references before deactivating the duplicate row.

---

## 2. Architecture & Design

### 2.1 Normalized Name Matching (`instructorNameKey`)
- Add `instructorNameKey(name: string): string` in `api/src/features/styleInstructors.ts`:
  ```ts
  export function instructorNameKey(name: string): string {
    return String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  }
  ```
- Matching is strictly by normalized Name (case/space-insensitive, ignoring phone numbers).

### 2.2 Backend Auto-Merge, `instructors.addStyle`, & Live Duplicate Cleanup (`@umdsc/api`)
1. **`mergeInstructorMetadata` & `deduplicateInstructors` (`api/src/features/styleInstructors.ts`):**
   - `deduplicateInstructors(ctx: Ctx, actor = 'system'): { mergedGroups: number; deactivatedIds: string[] }`:
     - Groups all active instructors by `instructorNameKey(i.name)` (ignoring blank keys).
     - **Fast path:** If no group has `group.length > 1`, returns `{ mergedGroups: 0, deactivatedIds: [] }` immediately with zero locks and zero writes.
     - **Merge path:** Runs inside `withScriptLock(ctx.lock, ...)` and reloads `ctx.db.instructors`:
       - Selects the canonical record per duplicate group (preferring a record with a non-empty `photoUrl`, then earliest `createdAt` / table order).
       - Unions all active `styleIds` across `[canonical, ...dups]` (deduplicated, order preserved).
       - Merges `styleColors` / `styleColorsJson` (canonical values take priority; missing keys filled from duplicates).
       - Merges `contact` (keeps canonical `contact` if non-empty, or upgrades if canonical lacks `@` and a duplicate provides an email alongside the phone; falls back to first non-empty duplicate `contact`).
       - Keeps canonical `color` if non-empty, else first non-empty duplicate `color`.
       - Merges `photosJson` deduplicated by `url` and preserves active `photoUrl`.
       - Updates `canonical` via `ctx.db.instructors.update(...)`.
       - **Remaps ALL references** from every `dup.id` -> `canonical.id` BEFORE deactivating `dup`:
         - `ctx.db.events` (both active and archived): replaces `dup.id` with `canonical.id` inside `styleInstructors` and deduplicates each style's instructor ID list while keeping order.
         - `ctx.db.sessions`: replaces `instructorId === dup.id` with `canonical.id` on active sessions.
         - `ctx.db.styles`: replaces `defaultInstructorId === dup.id` with `canonical.id` on active styles.
       - Deactivates each `dup` via `ctx.db.instructors.deactivate(dup.id, dup.version, actor, now)`.
       - Logs audit `'instructors.deduplicated'` and bumps `DATA_VERSION`.
   - Invoked automatically in:
     1. `instructors.list` `onList` (`api/src/features/masterData.ts`, before the Drive photo scan — zero writes when no duplicates exist).
     2. `warmCaches` (`api/src/features/warmup.ts`, incrementing `dataVersion` if any group merged — so `?action=warm` cleans up production duplicates immediately after deployment).
2. **Override `instructors.create` (`api/src/features/masterData.ts`):**
   - Validates non-empty `name`.
   - Checks active instructors for a match on `instructorNameKey(name)`.
   - If a match (`existing`) is found:
     - Runs `processPayload` for any uploaded photos/styles, then merges `styleIds` (union of `existing.styleIds` and incoming `styleIds`), `styleColors` / `styleColorsJson`, `contact` (preserving non-empty existing contact or enriching missing email), `color`, and `photoUrl`/`photosJson`.
     - Updates `existing` via `ctx.db.instructors.update(...)`, logs audit `'instructors.mergeOnCreate'`, and returns the updated `Instructor`.
   - If no match is found: inserts normally via `ctx.db.instructors.insert(...)`.
3. **Rename Collision Guard in `instructors.update` (`api/src/features/masterData.ts`):**
   - When updating an instructor's `name`, reject if another active instructor (`id !== existing.id`) already has the same `instructorNameKey(newName)` with `AppError('VALIDATION', \`An instructor named "${trimmed}" already exists.\`)`.
4. **New Atomic Route `instructors.addStyle` (`api/src/features/masterData.ts`):**
   - `perm: 'instructors.edit'`, `write: true`, `bumpsData: true`.
   - Payload: `{ id: string, styleId: string }`.
   - Finds active instructor `id`, validates `styleId` via `assertInstructorStyles(ctx, [...(inst.styleIds || []), styleId], inst.styleIds || [])`, returns `inst` immediately if already present, otherwise updates `styleIds` without requiring client `version`, logs audit `'instructors.addStyle'`, and returns the updated `Instructor`.

### 2.3 Frontend Cross-Style Event Wizard Picker & Live Match Hints (`@umdsc/web`)
1. **Event Wizard `StylesStep.tsx` (`InstructorPicker`):**
   - Pass `allStyles={styles}` to `InstructorPicker`.
   - Compute `otherStyleInstructors = instructors.filter(i => i.active !== false && !(i.styleIds || []).includes(style.id))`.
   - Next to `+ NEW INSTRUCTOR` and `↻ RELOAD INSTRUCTORS`, render a toggleable **`+ EXISTING INSTRUCTOR`** `<PixelButton>` (using `<PixelPlusUserIcon />`, `min-h-[44px]`, visible when `otherStyleInstructors.length > 0`).
   - Clicking `+ EXISTING INSTRUCTOR` opens an inline searchable panel (`ADD EXISTING INSTRUCTOR TO ${style.name.toUpperCase()}`):
     - Search input (`min-h-[44px]`, `aria-label="Search existing instructors for ${style.name}"`).
     - Lists matching `otherStyleInstructors` with their name, current dance style badge(s), and a one-click **`+ ADD & SELECT`** `<PixelButton>` that calls `instructors.addStyle({ id: inst.id, styleId: style.id })`, upserts the returned `Instructor` into React Query's `['instructors']` cache, invalidates `['instructors']` & `['bootstrap']`, and ticks/selects `updated.id` for `style.id` in the event draft.
   - Inside the `+ NEW INSTRUCTOR` inline form:
     - Upgrade inputs to `min-h-[44px]` for mobile tap target compliance.
     - Detect live matches against active `instructors` using normalized name comparison (`name.trim().toLowerCase().replace(/\s+/g, ' ')`):
       - Display a clear neon notice (`role="status"`) showing the matched instructor's existing style(s) and explaining that saving will add `style.name` to their profile instead of creating a duplicate (with a quick one-click **`USE EXISTING & ADD`** button if they don't teach `style.name` yet, or **`SELECT EXISTING`** if they already do).
     - Fix `createInstructor.onSuccess` to **upsert by `id`** in `['instructors']` cache instead of blindly appending `[...prev, newInst]`.
2. **`InstructorsPage.tsx` Create Modal Live Match Notice:**
   - When `isCreating` is true and the typed `name` matches an existing active instructor by normalized name, display a neon notice (`role="status"`) explaining that saving will add the newly selected dance style(s) to that existing instructor's profile instead of creating a duplicate card.
