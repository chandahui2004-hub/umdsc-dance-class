# Instructor Auto-Deduplication & Cross-Style Event Wizard Assignment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate duplicate instructor records by auto-detecting existing instructors by normalized name on creation, automatically merging existing live duplicates (remapping all event/session/style references), adding an atomic `instructors.addStyle` endpoint, and adding a toggleable `+ EXISTING INSTRUCTOR` cross-style selector and live duplicate hint in the Event Wizard (`StylesStep.tsx`) and `InstructorsPage.tsx`.

**Architecture:** Supervised by the main session using `superpowers:subagent-driven-development`, dispatching **Gemini 4 Hydrogen** (`Model: 'pro'`) implementer (`TypeName: 'self'`) and reviewer (`TypeName: 'research'`) subagents across 3 tasks: (1) Backend Instructor Name Deduplication, Merge-on-Create, `instructors.addStyle` & Automatic Live Duplicate Cleanup, (2) Frontend Event Wizard `+ EXISTING INSTRUCTOR` Panel, Live Match Hints & Cache Upsert, and (3) Playwright E2E Coverage, Bilingual Handover Guide/Word Updates, GAS Deployment (`npm run push -w api`) & Live Verification.

**Tech Stack:** TypeScript, Google Apps Script (`@umdsc/api` + `clasp`), React 19, Vite, Tailwind CSS v4, Vitest, Playwright, Node.js (`scripts/`).

**Spec:** `docs/superpowers/specs/2026-11-30-instructor-dedup-and-cross-style-picker-design.md`

---

## Global Constraints

- Never ask for, log, or commit the club Gmail password, `TOKEN_SECRET`, `SETUP_CODE`, `.admin-token`, or `.clasprc.json`.
- Strictly preserve the 8-bit retro neon pixel aesthetic (Spec §13.1); do **not** use banned non-retro design skills. Use custom 8-bit SVG icons from `web/src/components/ui/pixelIcons.tsx` (no generic OS emojis on new buttons).
- Enforce `>= 10px` typography across `web/src/` (`neon.test.tsx`), `>= 44px` tap targets on new/modified interactive controls, and `0` horizontal overflow at `360px` and `390px`. Run `.agents/skills/impeccable/scripts/impeccable.cmd detect --json` on modified UI files.
- Match instructors strictly by normalized Name (`instructorNameKey`: trimmed, lowercased, collapsed whitespace, ignoring phone numbers).
- Follow TDD strictly (write failing tests first, watch them fail, then implement minimal code to pass).
- Always run workspace tests via `npm test -w <workspace>` or `npm test -ws --if-present` (PowerShell: use `; if ($LASTEXITCODE -eq 0) { ... }`, never `&&`).

## Review Focus

1. Calling `instructors.create` with `"  haydrien   chin "` when active instructor `"Haydrien Chin"` (`styleIds: ['st_latin']`) already exists -> merges `'st_samba'` into existing record (`styleIds: ['st_latin', 'st_samba']`), preserves existing `contact`/`photoUrl`/`color`, returns the updated existing `id`, and creates zero duplicate rows.
2. Live database already contains two active `"Haydrien Chin"` rows (`inst_1` teaching `Latin`, `inst_2` teaching `LATIN (SAMBA)`), where an event's `styleInstructors` and a scheduled session's `instructorId` reference `inst_2` -> `deduplicateInstructors` merges styles/colors/photos into `inst_1`, remaps `events.styleInstructors`, `sessions.instructorId`, and `styles.defaultInstructorId` from `inst_2` to `inst_1` (deduplicating lists), deactivates `inst_2`, and bumps `DATA_VERSION`.
3. Clicking `+ EXISTING INSTRUCTOR` under `LATIN (SAMBA)` in `StylesStep.tsx` and clicking `+ ADD & SELECT` on `Haydrien Chin` (`[Latin]`) -> calls `instructors.addStyle({ id, styleId })`, updates `['instructors']` cache cleanly, ticks `Haydrien Chin` for `LATIN (SAMBA)` in the event draft, and adds `LATIN (SAMBA)` to their profile.
4. Typing `"haydrien chin"` inside `+ NEW INSTRUCTOR` in `StylesStep.tsx` -> displays live match notice (`role="status"`) with existing styles and quick shortcut; submitting updates the existing instructor in `['instructors']` cache (upsert by `id`, zero duplicate entries in UI).
5. Attempting to rename an instructor on `/admin/instructors` (`instructors.update`) to another active instructor's normalized name -> rejected cleanly with `VALIDATION` error.

---

### Task 1: Backend Instructor Name Deduplication, Merge-on-Create, `instructors.addStyle` & Automatic Live Duplicate Merge (`@umdsc/api`)

**Subagent Model:** Gemini 4 Hydrogen (`invoke_subagent`, `TypeName: 'self'`, `Model: 'pro'`)  
**Skills Used:** `test-driven-development`, `systematic-debugging`, `code-simplifier`

**Files:**
- Modify: `api/src/features/styleInstructors.ts`
- Modify: `api/src/features/masterData.ts`
- Modify: `api/src/features/warmup.ts`
- Test: `api/test/features/styleInstructors.test.ts`
- Test: `api/test/features/masterData.test.ts`
- Test: `api/test/features/warmup.test.ts`

- [ ] **Step 1: Write failing unit tests in `api/test/features/styleInstructors.test.ts`, `api/test/features/masterData.test.ts`, and `api/test/features/warmup.test.ts`**
- [ ] **Step 2: Run Vitest in `api` to verify the new tests fail**
- [ ] **Step 3: Implement `instructorNameKey`, `mergeInstructorMetadata`, `deduplicateInstructors`, merge-on-create in `instructors.create`, rename collision check in `instructors.update`, `instructors.addStyle`, and auto-dedup hooks in `instructors.list` & `warmCaches`**
- [ ] **Step 4: Run full `api` test suite and build (`npm test -w api ; if ($LASTEXITCODE -eq 0) { npm run build -w api }`)**
- [ ] **Step 5: Commit Task 1**

---

### Task 2: Event Wizard `+ EXISTING INSTRUCTOR` Cross-Style Picker, Live Duplicate Hint & `InstructorsPage` Notice (`@umdsc/web`)

**Subagent Model:** Gemini 4 Hydrogen (`invoke_subagent`, `TypeName: 'self'`, `Model: 'pro'`)  
**Skills Used:** `impeccable`, `ui-ux-pro-max`, `ui-styling`, `test-driven-development`

**Files:**
- Modify: `web/src/features/events/steps/StylesStep.tsx`
- Modify: `web/src/features/masterdata/InstructorsPage.tsx`
- Create: `web/src/features/events/StylesStep.test.tsx`
- Create: `web/src/features/masterdata/InstructorsPage.test.tsx`

- [ ] **Step 1: Write failing component tests in `web/src/features/events/StylesStep.test.tsx` and `web/src/features/masterdata/InstructorsPage.test.tsx`**
- [ ] **Step 2: Run Vitest in `web` to verify the new tests fail**
- [ ] **Step 3: Implement `+ EXISTING INSTRUCTOR` searchable cross-style panel, `instructors.addStyle` integration, live normalized-name match hints, cache upsert-by-id, and `min-h-[44px]` inputs in `StylesStep.tsx` and `InstructorsPage.tsx`**
- [ ] **Step 4: Run `npm test -w web` (including `neon.test.tsx`), `impeccable.cmd detect --json`, and `npm run build`**
- [ ] **Step 5: Commit Task 2**

---

### Task 3: Playwright E2E Coverage, Bilingual Handover Guides/Docx Update, GAS Deploy, Live Dedup Verification & GitHub Push

**Subagent Model:** Gemini 4 Hydrogen (`invoke_subagent`, `TypeName: 'self'`, `Model: 'pro'`) + Final Reviewer (`TypeName: 'research'`, `Model: 'pro'`)  
**Skills Used:** `webapp-testing`, `verification-before-completion`, `requesting-code-review`, `finishing-a-development-branch`

**Files:**
- Modify: `web/e2e/admin-event-wizard.spec.ts`
- Modify: `docs/guides/en/2-admin-guide.md`
- Modify: `docs/guides/zh/2-admin-guide.md`
- Modify: `docs/HANDOVER.md`
- Modify: `docs/SETUP-VALUES.md`
- Regenerate: `docs/guides/word/*-{en,zh}.docx` via `node scripts/build-guide-docx.mjs`

- [ ] **Step 1: Add Playwright E2E tests in `web/e2e/admin-event-wizard.spec.ts` and run `admin-event-wizard.spec.ts` + `phone-layout.spec.ts` (0 failures)**
- [ ] **Step 2: Update `docs/guides/en/2-admin-guide.md`, `docs/guides/zh/2-admin-guide.md`, and `docs/HANDOVER.md`, then recompile all 10 Word `.docx` guides via `node scripts/build-guide-docx.mjs`**
- [ ] **Step 3: Run full monorepo tests (`npm test -ws --if-present`), builds (`npm run build`, `npm run build -w api`), deploy to GAS (`npm run push -w api`), and run `node scripts/live-sandbox-verify.mjs` (triggering live `warm` dedup of existing duplicate instructors)**
- [ ] **Step 4: Record final GAS `@version` in `docs/SETUP-VALUES.md`, dispatch Final Whole-Branch Reviewer (`TypeName: 'research'`, `Model: 'pro'`), clean up `.superpowers/sdd/`, and `git push origin main`**
