import { Ctx } from '../ports';
import { AppError } from '../errors';
import { withScriptLock } from '../db/lock';
import type { MemberIndexRow } from '../db/db';
import { readEventMembers } from './eventMembers';
import { getDancerChunk } from './bootstrap';
import { importEventMembers, checkSourceState, AUTO_SYNC_SECONDS } from './eventImport';
import { syncFormStatusIfDue } from './formGating';
import { pastRetention } from './events';
import { deduplicateInstructors } from './styleInstructors';
import { todayKL } from '../logic/events';
import { isDummyDancerName } from '../logic/buildMembers';
import { normalizeMatric, nameKey } from '../logic/normalize';
import { isActiveMember } from '../logic/styleMatcher';
import type { EventItem, Member } from '@umdsc/shared';

export interface WarmResult {
  events: number;
  chunks: number;
  backfilled: number;
  errors: number;
}

export interface ReconcileMemberIndexResult {
  mergedGroups: number;
  healedEvents: number;
  normalizedKeys: number;
}

interface DiscoveredMatricInfo {
  eventIds: string[];
  eventStyles: Record<string, string[]>;
  earliestEventStart: string;
  earliestName: string;
}

/**
 * Self-heals MemberIndex by consolidating duplicate/unnormalized active rows under their
 * normalized matricKey, recovering missing active event enrollments/styles from event Members
 * sheets, and picking the earliest non-dummy fullName for split/dummy entries while preserving
 * single clean rows (including prior explicit admin/self-edit corrections).
 */
export function reconcileMemberIndex(ctx: Ctx): ReconcileMemberIndexResult {
  ctx.db.memberIndex.reload();
  ctx.db.events.reload();

  const activeRows = ctx.db.memberIndex.find(m => m.active);
  const allEvents = ctx.db.events.find(e => e.active);
  const sortedEvents = [...allEvents].sort(
    (a, b) =>
      (a.startDate || '').localeCompare(b.startDate || '') ||
      (a.updatedAt || '').localeCompare(b.updatedAt || '')
  );
  const eventById = new Map(sortedEvents.map(e => [e.id, e]));
  const eventStartById = new Map<string, string>();
  for (const ev of sortedEvents) {
    if (ev.startDate) eventStartById.set(ev.id, ev.startDate);
  }

  const groupedRows = new Map<string, MemberIndexRow[]>();
  for (const row of activeRows) {
    const canonKey = normalizeMatric(row.matricKey);
    if (!canonKey) continue;
    const list = groupedRows.get(canonKey) || [];
    list.push(row);
    groupedRows.set(canonKey, list);
  }

  const today = todayKL(ctx.now());
  const discoveredByMatric = new Map<string, DiscoveredMatricInfo>();
  for (const ev of sortedEvents) {
    if (ev.status !== 'active' || pastRetention(ev, today)) continue;
    try {
      const activeMembers = readEventMembers(ctx, ev).filter(isActiveMember);
      for (const m of activeMembers) {
        const canonKey = normalizeMatric(m.matricKey || m.matricRaw);
        if (!canonKey) continue;
        let info = discoveredByMatric.get(canonKey);
        if (!info) {
          info = {
            eventIds: [],
            eventStyles: {},
            earliestEventStart: '\uffff',
            earliestName: ''
          };
          discoveredByMatric.set(canonKey, info);
        }
        if (!info.eventIds.includes(ev.id)) {
          info.eventIds.push(ev.id);
        }
        const curStyles = info.eventStyles[ev.id] || [];
        info.eventStyles[ev.id] = Array.from(new Set([...curStyles, ...(m.styleIds || [])]));

        const trimmedName = String(m.fullName || '').trim();
        if (!isDummyDancerName(trimmedName)) {
          const evStart = ev.startDate || '\uffff';
          if (!info.earliestName || evStart < info.earliestEventStart) {
            info.earliestName = trimmedName;
            info.earliestEventStart = evStart;
          }
        }
      }
    } catch {
      // One broken Members sheet never stops repair of other events
    }
  }

  const allKeys = new Set<string>([...groupedRows.keys(), ...discoveredByMatric.keys()]);
  let mergedGroups = 0;
  let healedEvents = 0;
  let normalizedKeys = 0;
  const now = ctx.now();

  for (const canonKey of allKeys) {
    const rows = groupedRows.get(canonKey) || [];
    const discovered = discoveredByMatric.get(canonKey);

    let needsRepair = false;
    if (rows.length === 0 || rows.length > 1) {
      needsRepair = true;
    } else {
      const only = rows[0];
      if (only.matricKey !== canonKey) {
        needsRepair = true;
      } else if (isDummyDancerName(only.fullName) && Boolean(discovered?.earliestName)) {
        needsRepair = true;
      } else if (discovered) {
        const rowEventIds = only.eventIds || [];
        const missingEvent = discovered.eventIds.some(eid => !rowEventIds.includes(eid));
        const missingStyle = Object.entries(discovered.eventStyles).some(([eid, sIds]) => {
          const cur = only.eventStyles?.[eid];
          return Array.isArray(cur) && sIds.some(s => !cur.includes(s));
        });
        if (missingEvent || missingStyle) {
          needsRepair = true;
        }
      }
    }

    if (!needsRepair) continue;

    const primary = rows.length > 0 ? rows.find(r => r.id === 'M-' + canonKey) || rows[0] : undefined;

    let canonicalFullName = '';
    if (rows.length === 1 && !isDummyDancerName(rows[0].fullName)) {
      canonicalFullName = String(rows[0].fullName).trim();
    } else {
      let bestName = '';
      let bestStart = '\uffff';
      let bestUpd = '\uffff';

      if (discovered && discovered.earliestName && !isDummyDancerName(discovered.earliestName)) {
        bestName = discovered.earliestName;
        bestStart = discovered.earliestEventStart || '\uffff';
      }

      for (const r of rows) {
        const candidate = String(r.fullName || '').trim();
        if (isDummyDancerName(candidate)) continue;
        let rowStart = '\uffff';
        for (const eid of r.eventIds || []) {
          const start = eventStartById.get(eid);
          if (start && start < rowStart) rowStart = start;
        }
        const rowUpd = r.updatedAt || '\uffff';
        if (
          !bestName ||
          rowStart < bestStart ||
          (rowStart === bestStart && !discovered?.earliestName && rowUpd < bestUpd)
        ) {
          bestName = candidate;
          bestStart = rowStart;
          bestUpd = rowUpd;
        }
      }

      canonicalFullName = bestName || String(primary?.fullName || rows[0]?.fullName || '').trim();
    }

    const existingEventIds = new Set(rows.flatMap(r => r.eventIds || []));
    const recoveredEventCount = (discovered?.eventIds || []).filter(eid => !existingEventIds.has(eid)).length;
    const mergedEventIds = Array.from(
      new Set([...rows.flatMap(r => r.eventIds || []), ...(discovered?.eventIds || [])])
    );

    const mergedEventStyles: Record<string, string[]> = {};
    const addStyles = (evId: string, sIds: unknown) => {
      if (!Array.isArray(sIds)) return;
      const cur = mergedEventStyles[evId] || [];
      mergedEventStyles[evId] = Array.from(new Set([...cur, ...sIds.map(String).filter(Boolean)]));
    };
    for (const r of rows) {
      if (r.eventStyles) {
        for (const [evId, sIds] of Object.entries(r.eventStyles)) {
          addStyles(evId, sIds);
        }
      }
    }
    if (discovered) {
      for (const [evId, sIds] of Object.entries(discovered.eventStyles)) {
        addStyles(evId, sIds);
      }
    }

    let maxLastEventEnd = '';
    for (const r of rows) {
      if (r.lastEventEnd && r.lastEventEnd > maxLastEventEnd) maxLastEventEnd = r.lastEventEnd;
    }
    for (const eid of mergedEventIds) {
      const ev = eventById.get(eid);
      if (ev?.endDate && ev.endDate > maxLastEventEnd) maxLastEventEnd = ev.endDate;
    }

    const patch = {
      matricKey: canonKey,
      fullName: canonicalFullName,
      nameKey: nameKey(canonicalFullName),
      eventIds: mergedEventIds,
      eventStyles: mergedEventStyles,
      lastEventEnd: maxLastEventEnd
    };

    if (primary) {
      for (const extra of rows) {
        if (extra.id !== primary.id) {
          ctx.db.memberIndex.deactivate(extra.id, extra.version, 'warmup_reconcile', now);
        }
      }
      ctx.db.memberIndex.update(primary.id, primary.version, patch, 'warmup_reconcile', now);
      if (primary.matricKey !== canonKey) normalizedKeys++;
    } else {
      const inactiveMatches = ctx.db.memberIndex.find(
        m => !m.active && (m.id === 'M-' + canonKey || normalizeMatric(m.matricKey) === canonKey)
      );
      const inactiveTarget = inactiveMatches.find(m => m.id === 'M-' + canonKey) || inactiveMatches[0];
      if (inactiveTarget) {
        ctx.db.memberIndex.update(
          inactiveTarget.id,
          inactiveTarget.version,
          { ...patch, active: true },
          'warmup_reconcile',
          now
        );
      } else {
        ctx.db.memberIndex.insert({ id: 'M-' + canonKey, ...patch } as any, 'warmup_reconcile', now);
      }
    }

    if (rows.length > 1) mergedGroups++;
    healedEvents += recoveredEventCount;

    ctx.cache.remove('mi:' + canonKey);
    ctx.cache.remove('prof:' + canonKey);
    ctx.cache.remove('mi:M-' + canonKey);
    if (primary) ctx.cache.remove('mi:' + primary.id);
    for (const r of rows) {
      ctx.cache.remove('mi:' + r.id);
      if (r.matricKey) {
        ctx.cache.remove('mi:' + r.matricKey);
        ctx.cache.remove('prof:' + r.matricKey);
      }
    }
  }

  return { mergedGroups, healedEvents, normalizedKeys };
}

/**
 * Stores each member's styles for this event in MemberIndex when it is not there yet, so a dancer
 * indexed before `eventStyles` existed stops needing the event's Members sheet at login.
 * Returns how many dancers were updated.
 */
function backfillEventStyles(ctx: Ctx, event: EventItem, members: Member[]): number {
  const index = new Map(ctx.db.memberIndex.find(m => m.active).map(m => [m.matricKey, m]));
  const rows = [];
  for (const member of members) {
    const row = index.get(member.matricKey);
    if (!row || row.eventStyles?.[event.id]) continue;
    rows.push({
      matricKey: row.matricKey,
      nameKey: row.nameKey,
      fullName: row.fullName,
      eventIds: row.eventIds,
      lastEventEnd: row.lastEventEnd,
      eventStyles: { ...(row.eventStyles || {}), [event.id]: [...member.styleIds] }
    });
    ctx.cache.remove('mi:' + row.matricKey);
  }
  if (rows.length > 0) {
    ctx.db.memberIndex.upsertMany('matricKey', rows, 'system', ctx.now());
  }
  return rows.length;
}

/**
 * Rebuilds the caches a dancer's first request would otherwise pay for (the event Members list and
 * each event+style chunk at the current data version). One unreadable event never stops the rest.
 */
export function warmCaches(ctx: Ctx): WarmResult {
  let dataVersion = Number(ctx.props.get('DATA_VERSION') || 1);
  const result: WarmResult = { events: 0, chunks: 0, backfilled: 0, errors: 0 };
  try {
    const dedup = deduplicateInstructors(ctx, 'warmup_dedup');
    if (dedup.mergedGroups > 0) {
      dataVersion = Number(ctx.props.get('DATA_VERSION') || 1);
    }
  } catch (err) {
    if (!(err instanceof AppError && err.code === 'BUSY')) result.errors++;
  }
  try {
    const reconcile = withScriptLock(ctx.lock, () => reconcileMemberIndex(ctx), 10000);
    if (reconcile.mergedGroups > 0 || reconcile.healedEvents > 0 || reconcile.normalizedKeys > 0) {
      dataVersion = Number(ctx.props.get('DATA_VERSION') || 1) + 1;
      ctx.props.set('DATA_VERSION', String(dataVersion));
    }
  } catch (err) {
    if (!(err instanceof AppError && err.code === 'BUSY')) result.errors++;
  }
  const events = ctx.db.events.find(e => e.active && e.status !== 'archived');
  result.events = events.length;
  const today = todayKL(ctx.now());

  for (const event of events) {
    try {
      if (event.status === 'active' && !pastRetention(event, today)) {
        if (syncFormStatusIfDue(ctx, event)) {
          dataVersion = Number(ctx.props.get('DATA_VERSION') || 1) + 1;
          ctx.props.set('DATA_VERSION', String(dataVersion));
        }

        if (event.sourceSheetId) {
          const checkKey = `sync:check:${event.id}`;
          if (ctx.cache.get(checkKey) === null) {
            ctx.cache.put(checkKey, '1', AUTO_SYNC_SECONDS);
            const { unchanged } = checkSourceState(ctx, event);
            if (!unchanged) {
              try {
                withScriptLock(ctx.lock, () => {
                  ctx.db.reload();
                  const fresh = ctx.db.events.get(event.id);
                  if (fresh && fresh.active && fresh.status === 'active') {
                    const res = importEventMembers(ctx, fresh, { full: false, purgeRemoved: true });
                    if (res.changed || fresh.memberCount !== res.memberCount) {
                      dataVersion = Number(ctx.props.get('DATA_VERSION') || 1) + 1;
                      ctx.props.set('DATA_VERSION', String(dataVersion));
                    }
                  }
                }, 10000);
              } catch {
                // If lock is held, next warm round picks it up
              }
            }
          }
        }
      }

      const freshEvent = ctx.db.events.get(event.id) || event;
      const members = readEventMembers(ctx, freshEvent);
      try {
        result.backfilled += withScriptLock(ctx.lock, () => backfillEventStyles(ctx, freshEvent, members), 5000);
      } catch (err) {
        // Another request holds the lock: skip the backfill this round, the next run retries.
        if (!(err instanceof AppError && err.code === 'BUSY')) throw err;
      }
      for (const styleId of freshEvent.styleIds) {
        getDancerChunk(ctx, event.id, styleId, dataVersion);
        result.chunks++;
      }
    } catch {
      result.errors++;
    }
  }
  return result;
}
