import { EventItem, Instructor, InstructorPhoto } from '@umdsc/shared';
import { Ctx } from '../ports';
import { withScriptLock } from '../db/lock';
import { AppError } from '../errors';
import { logAudit } from '../logic/audit';

const PROP_KEY = 'STYLE_INSTRUCTORS_V1';
const CACHE_KEY = 'mig:si1';
const CACHE_TTL_SEC = 6 * 3600;
const ACTOR = 'system';

/**
 * One-time, write-only fill-in for "one style, many instructors": gives classes without an
 * instructor their style's default, records which styles each instructor teaches, and builds
 * each event's per-style instructor list. Existing values are never overwritten.
 * Returns true when it wrote anything.
 */
export function ensureStyleInstructors(ctx: Ctx): boolean {
  if (ctx.cache.get(CACHE_KEY)) return false;
  if (ctx.props.get(PROP_KEY) === 'done') {
    ctx.cache.put(CACHE_KEY, '1', CACHE_TTL_SEC);
    return false;
  }

  return withScriptLock(ctx.lock, () => {
    // Another request may have finished while this one waited for the lock.
    if (ctx.props.get(PROP_KEY) === 'done') {
      ctx.cache.put(CACHE_KEY, '1', CACHE_TTL_SEC);
      return false;
    }

    const now = ctx.now();
    let wrote = false;

    // Only active styles and active (not deleted) instructors take part.
    const styles = ctx.db.styles.find(s => s.active);
    const activeInstructors = ctx.db.instructors.find(i => i.active);
    const isActiveInstructor = new Set(activeInstructors.map(i => i.id));
    const defaultOf = new Map(
      styles.map(s => [s.id, isActiveInstructor.has(s.defaultInstructorId) ? s.defaultInstructorId : ''])
    );

    // 1. Classes without an instructor take the style default (before the lists below read them).
    const classes = ctx.db.sessions.find(s => s.active);
    for (const cls of classes) {
      const def = defaultOf.get(cls.styleId);
      if (!cls.instructorId && def) {
        ctx.db.sessions.update(cls.id, cls.version, { instructorId: def }, ACTOR, now);
        cls.instructorId = def;
        wrote = true;
      }
    }

    // 2. Instructors with no styles yet: the styles whose default they are, plus styles of their classes.
    const stylesByInstructor = new Map<string, string[]>();
    const addStyle = (instructorId: string, styleId: string) => {
      if (!instructorId || !styleId || !defaultOf.has(styleId)) return; // defaultOf holds the active styles
      const list = stylesByInstructor.get(instructorId) || [];
      if (!list.includes(styleId)) list.push(styleId);
      stylesByInstructor.set(instructorId, list);
    };
    for (const s of styles) addStyle(defaultOf.get(s.id) || '', s.id);
    for (const cls of classes) addStyle(cls.instructorId, cls.styleId);
    for (const ins of activeInstructors.filter(i => (i.styleIds || []).length === 0)) {
      const found = stylesByInstructor.get(ins.id);
      if (found?.length) {
        ctx.db.instructors.update(ins.id, ins.version, { styleIds: found }, ACTOR, now);
        wrote = true;
      }
    }

    // 3. Events with no lists yet: per style, the distinct instructors of its classes in date, seq order, else the style default.
    for (const ev of ctx.db.events.find(e => e.active && Object.keys(e.styleInstructors || {}).length === 0)) {
      const lists: Record<string, string[]> = {};
      for (const styleId of ev.styleIds) {
        const ids: string[] = [];
        classes
          .filter(c => c.eventId === ev.id && c.styleId === styleId)
          .sort((a, b) => a.date.localeCompare(b.date) || a.seq - b.seq)
          .forEach(c => {
            if (isActiveInstructor.has(c.instructorId) && !ids.includes(c.instructorId)) ids.push(c.instructorId);
          });
        if (ids.length === 0 && defaultOf.get(styleId)) ids.push(defaultOf.get(styleId)!);
        if (ids.length) lists[styleId] = ids;
      }
      if (Object.keys(lists).length) {
        ctx.db.events.update(ev.id, ev.version, { styleInstructors: lists }, ACTOR, now);
        wrote = true;
      }
    }

    ctx.props.set(PROP_KEY, 'done');
    ctx.cache.put(CACHE_KEY, '1', CACHE_TTL_SEC);
    if (wrote) {
      ctx.props.set('DATA_VERSION', String(Number(ctx.props.get('DATA_VERSION') || 1) + 1));
    }
    return wrote;
  });
}

/** Comparison key for style names and aliases: trimmed, lower-case, runs of whitespace collapsed. */
export function styleKey(s: string): string {
  return String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Comparison key for instructor names: trimmed, lower-case, runs of whitespace collapsed. */
export function instructorNameKey(name: string): string {
  return String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function parseStyleColorsMap(rawObj?: Record<string, string>, rawJson?: string): Record<string, string> {
  const out: Record<string, string> = {};
  let parsedJson: unknown;
  if (rawJson) {
    try {
      parsedJson = JSON.parse(rawJson);
    } catch {
      // Ignore malformed styleColorsJson
    }
  }
  for (const src of [parsedJson, rawObj]) {
    if (!src || typeof src !== 'object' || Array.isArray(src)) continue;
    for (const [k, v] of Object.entries(src as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) out[k] = v.trim();
    }
  }
  return out;
}

function parsePhotosList(rawList?: InstructorPhoto[], rawJson?: string): InstructorPhoto[] {
  if (Array.isArray(rawList) && rawList.length > 0) return rawList;
  if (!rawJson) return [];
  try {
    const parsed = JSON.parse(rawJson);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function mergeUniqueStrings(first: string[] = [], second: string[] = []): string[] {
  const out: string[] = [];
  for (const raw of [...first, ...second]) {
    const val = typeof raw === 'string' ? raw.trim() : '';
    if (val && !out.includes(val)) out.push(val);
  }
  return out;
}

/**
 * Merges incoming instructor metadata onto an existing instructor record.
 * Existing non-empty fields take priority, except when existing contact lacks '@' and incoming includes an email.
 */
export function mergeInstructorMetadata(
  existing: Partial<Instructor>,
  incoming: Partial<Instructor>
): Partial<Instructor> {
  const styleIds = mergeUniqueStrings(existing.styleIds, incoming.styleIds);
  const existingColors = parseStyleColorsMap(existing.styleColors, existing.styleColorsJson);
  const incomingColors = parseStyleColorsMap(incoming.styleColors, incoming.styleColorsJson);
  const styleColors = { ...incomingColors, ...existingColors };
  const styleColorsJson = JSON.stringify(styleColors);

  const existingContact = String(existing.contact ?? '').trim();
  const incomingContact = String(incoming.contact ?? '').trim();
  let contact = existingContact || incomingContact;
  if (existingContact && !existingContact.includes('@') && incomingContact.includes('@')) {
    contact = incomingContact;
  }

  const color = String(existing.color ?? '').trim() || String(incoming.color ?? '').trim();

  const mergedPhotos: InstructorPhoto[] = [];
  const seenUrls = new Set<string>();
  for (const photo of [
    ...parsePhotosList(existing.photos, existing.photosJson),
    ...parsePhotosList(incoming.photos, incoming.photosJson)
  ]) {
    const url = typeof photo?.url === 'string' ? photo.url.trim() : '';
    if (!url || seenUrls.has(url)) continue;
    seenUrls.add(url);
    mergedPhotos.push({ ...photo, url });
  }

  const existingPhotoUrl = String(existing.photoUrl ?? '').trim();
  const incomingPhotoUrl = String(incoming.photoUrl ?? '').trim();
  const activeMergedUrl = mergedPhotos.find(p => p.active && p.url)?.url || mergedPhotos[0]?.url || '';
  const photoUrl = existingPhotoUrl || activeMergedUrl || incomingPhotoUrl;
  const normalizedPhotos = mergedPhotos.map(p => ({
    ...p,
    active: Boolean(photoUrl && p.url === photoUrl)
  }));
  const photosJson = JSON.stringify(normalizedPhotos);

  const result: Partial<Instructor> = {
    styleIds,
    styleColors,
    styleColorsJson,
    contact,
    color,
    photoUrl,
    photosJson
  };
  const existingName = String(existing.name ?? '').trim();
  const incomingName = String(incoming.name ?? '').trim();
  if (!existingName && incomingName) {
    result.name = incomingName;
  }
  return result;
}

function groupDuplicateInstructors(rows: Instructor[]): Instructor[][] {
  const groups = new Map<string, Instructor[]>();
  for (const inst of rows) {
    const key = instructorNameKey(inst.name);
    if (!key) continue;
    const list = groups.get(key) || [];
    list.push(inst);
    groups.set(key, list);
  }
  return Array.from(groups.values()).filter(g => g.length > 1);
}

function remapInstructorReferences(
  ctx: Ctx,
  canonicalId: string,
  dupIds: Set<string>,
  actor: string,
  now: Date
): void {
  const eventsToUpdate = ctx.db.events.find(e =>
    Object.values(e.styleInstructors || {}).some(list => Array.isArray(list) && list.some(id => dupIds.has(id)))
  );
  for (const ev of eventsToUpdate) {
    const nextLists: Record<string, string[]> = {};
    for (const [styleId, ids] of Object.entries(ev.styleInstructors || {})) {
      const mapped: string[] = [];
      for (const id of ids) {
        const targetId = dupIds.has(id) ? canonicalId : id;
        if (targetId && !mapped.includes(targetId)) mapped.push(targetId);
      }
      nextLists[styleId] = mapped;
    }
    ctx.db.events.update(ev.id, ev.version, { styleInstructors: nextLists }, actor, now, { keepVersion: true });
  }

  for (const ses of ctx.db.sessions.find(s => s.active && dupIds.has(s.instructorId))) {
    ctx.db.sessions.update(ses.id, ses.version, { instructorId: canonicalId }, actor, now);
  }

  for (const style of ctx.db.styles.find(s => s.active && dupIds.has(s.defaultInstructorId))) {
    ctx.db.styles.update(style.id, style.version, { defaultInstructorId: canonicalId }, actor, now);
  }
}

/**
 * Merges active instructors that share a normalized name, remaps event/session/style references
 * to the canonical record before deactivating duplicates, and bumps DATA_VERSION when changed.
 * Fast-paths with zero locks and zero writes when all active instructor names are unique.
 */
export function deduplicateInstructors(
  ctx: Ctx,
  actor = 'system',
  opts?: { alreadyLocked?: boolean }
): { mergedGroups: number; deactivatedIds: string[] } {
  if (groupDuplicateInstructors(ctx.db.instructors.find(i => i.active)).length === 0) {
    return { mergedGroups: 0, deactivatedIds: [] };
  }

  const runMerge = (): { mergedGroups: number; deactivatedIds: string[] } => {
    ctx.db.instructors.reload();
    const dupGroups = groupDuplicateInstructors(ctx.db.instructors.find(i => i.active));
    if (dupGroups.length === 0) {
      return { mergedGroups: 0, deactivatedIds: [] };
    }

    ctx.db.styles.reload();
    ctx.db.events.reload();
    ctx.db.sessions.reload();

    const now = ctx.now();
    const activeStyles = new Set(ctx.db.styles.find(s => s.active).map(s => s.id));
    const deactivatedIds: string[] = [];
    let mergedGroups = 0;

    for (const group of dupGroups) {
      const canonical = group.find(i => Boolean(String(i.photoUrl || '').trim())) || group[0];
      const dups = group.filter(i => i.id !== canonical.id);
      if (dups.length === 0) continue;

      let merged: Partial<Instructor> = { ...canonical };
      for (const dup of dups) {
        merged = { ...merged, ...mergeInstructorMetadata(merged, dup) };
      }

      const rawStyleIds = merged.styleIds || [];
      const activeStyleIds = rawStyleIds.filter(id => activeStyles.has(id));
      const finalStyleIds = activeStyleIds.length > 0 ? activeStyleIds : rawStyleIds;

      ctx.db.instructors.update(
        canonical.id,
        canonical.version,
        {
          styleIds: finalStyleIds,
          styleColors: merged.styleColors,
          styleColorsJson: merged.styleColorsJson,
          contact: merged.contact,
          color: merged.color,
          photoUrl: merged.photoUrl,
          photosJson: merged.photosJson
        },
        actor,
        now
      );

      const dupIds = new Set(dups.map(d => d.id));
      remapInstructorReferences(ctx, canonical.id, dupIds, actor, now);

      for (const dup of dups) {
        ctx.db.instructors.deactivate(dup.id, dup.version, actor, now);
        deactivatedIds.push(dup.id);
      }

      logAudit(
        ctx,
        actor,
        'instructors.deduplicated',
        canonical.name,
        `Merged ${dups.map(d => d.id).join(', ')} into ${canonical.id}`
      );
      mergedGroups++;
    }

    if (mergedGroups > 0) {
      ctx.props.set('DATA_VERSION', String(Number(ctx.props.get('DATA_VERSION') || 1) + 1));
    }
    return { mergedGroups, deactivatedIds };
  };

  return opts?.alreadyLocked ? runMerge() : withScriptLock(ctx.lock, runMerge, 10000);
}

/**
 * Refuses a style whose name matches another active style's name or alias, or whose alias
 * matches another active style's name or alias. selfId excludes the style being edited.
 */
export function assertUniqueStyle(ctx: Ctx, name: string, aliases: string[], selfId?: string): void {
  const others = ctx.db.styles.find(s => s.active && s.id !== selfId);
  const takenAny = new Set<string>();
  for (const o of others) {
    takenAny.add(styleKey(o.name));
    for (const a of o.aliases || []) takenAny.add(styleKey(a));
  }
  const shown = String(name ?? '').trim();
  if (takenAny.has(styleKey(shown))) {
    throw new AppError('VALIDATION', `A style named "${shown}" already exists.`);
  }
  for (const alias of aliases) {
    if (takenAny.has(styleKey(alias))) {
      throw new AppError('VALIDATION', `A style named "${String(alias).trim()}" already exists.`);
    }
  }
}

/**
 * Validates the styles an instructor teaches: at least one active style. Inactive or unknown ids the
 * instructor already had (previous) are dropped silently; newly sent ones are refused. Returns the cleaned ids.
 */
export function assertInstructorStyles(ctx: Ctx, styleIds: unknown, previous: string[] = []): string[] {
  const ids: string[] = [];
  if (Array.isArray(styleIds)) {
    for (const raw of styleIds) {
      const id = typeof raw === 'string' ? raw.trim() : '';
      if (id && !ids.includes(id)) ids.push(id);
    }
  }
  const active = new Set(ctx.db.styles.find(s => s.active).map(s => s.id));
  const bad = ids.filter(id => !active.has(id) && !previous.includes(id));
  if (bad.length) {
    throw new AppError('VALIDATION', `Unknown or inactive dance style: ${bad.join(', ')}`);
  }
  const kept = ids.filter(id => active.has(id));
  if (kept.length === 0) {
    throw new AppError('VALIDATION', 'Choose at least one dance style this instructor teaches.');
  }
  return kept;
}

/** Takes a deleted instructor out of every event's per-style instructor lists. Classes are left alone. */
export function removeInstructorFromEvents(ctx: Ctx, instructorId: string, actor: string): void {
  const now = ctx.now();
  for (const ev of ctx.db.events.find(e => Object.values(e.styleInstructors || {}).some(l => l.includes(instructorId)))) {
    const lists: Record<string, string[]> = {};
    for (const [styleId, ids] of Object.entries(ev.styleInstructors)) {
      lists[styleId] = ids.filter(id => id !== instructorId);
    }
    ctx.db.events.update(ev.id, ev.version, { styleInstructors: lists }, actor, now);
  }
}

const styleName = (ctx: Ctx, styleId: string): string => ctx.db.styles.find(s => s.id === styleId)[0]?.name || styleId;

/**
 * Cleans an event's per-style instructor lists. Keeps only styles in styleIds, drops duplicates
 * (order kept), and requires every ACTIVE style to have at least one instructor. Each newly added
 * instructor must be active and teach the style; one already in that style's list (previous) is
 * kept as is, even if they stopped teaching it or were deleted.
 */
export function cleanStyleInstructors(
  ctx: Ctx,
  styleIds: string[],
  raw: unknown,
  previous: Record<string, string[]> = {}
): Record<string, string[]> {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const instructors = new Map(ctx.db.instructors.find(i => i.active).map(i => [i.id, i]));
  const activeStyles = new Set(ctx.db.styles.find(s => s.active).map(s => s.id));
  const out: Record<string, string[]> = {};
  for (const styleId of styleIds) {
    const ids: string[] = [];
    const given = input[styleId];
    if (Array.isArray(given)) {
      for (const v of given) {
        const id = typeof v === 'string' ? v.trim() : '';
        if (id && !ids.includes(id)) ids.push(id);
      }
    }
    if (ids.length === 0 && activeStyles.has(styleId)) {
      throw new AppError('VALIDATION', `Choose at least one instructor for ${styleName(ctx, styleId)}.`);
    }
    const listed = previous[styleId] || [];
    for (const id of ids) {
      if (listed.includes(id)) continue;
      const ins = instructors.get(id);
      if (!ins || !(ins.styleIds || []).includes(styleId)) {
        const name = ins?.name || ctx.db.instructors.find(i => i.id === id)[0]?.name || id;
        throw new AppError('VALIDATION', `${name} doesn't teach ${styleName(ctx, styleId)}.`);
      }
    }
    out[styleId] = ids;
  }
  return out;
}

/** The first instructor listed for a style in an event, or '' when there is none. */
export function firstInstructor(event: EventItem, styleId: string): string {
  return (event.styleInstructors || {})[styleId]?.[0] || '';
}

/**
 * A class's instructor must be one of its event's instructors for that style. An empty id and the
 * instructor the class already has (previous) always pass.
 */
export function assertClassInstructor(ctx: Ctx, event: EventItem, styleId: string, instructorId: string, previous?: string): void {
  if (instructorId === '' || instructorId === previous) return;
  if ((event.styleInstructors || {})[styleId]?.includes(instructorId)) return;
  const name = ctx.db.instructors.find(i => i.id === instructorId)[0]?.name || instructorId;
  throw new AppError('VALIDATION', `${name} isn't an instructor for ${styleName(ctx, styleId)} in this event.`);
}
