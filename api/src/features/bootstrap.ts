import { Route, AuthInfo } from '../router';
import { AppError } from '../errors';
import { Ctx } from '../ports';
import {
  AdminBootstrap,
  DancerBootstrap,
  PermMap,
  ClassSession,
  VideoItem,
  MusicItem,
  Section,
  EventItem,
  TokenClaims
} from '@umdsc/shared';
import { withoutUploaderEmail } from './masterData';
import { dancerStylesInEvent } from './eventMembers';
import { ensureEventSheets } from './eventSheets';
import { safeCachePut } from '../logic/cache';
import { createTimer, logTimings, type Timer } from '../logic/timing';
import { normalizeMatric, nameKey } from '../logic/normalize';
import { isDummyDancerName } from '../logic/buildMembers';

export function getAdminBootstrap(
  ctx: Ctx,
  username: string,
  displayName: string,
  perms: PermMap,
  sinceVersion?: number
): AdminBootstrap | { notModified: true } {
  const dataVersion = Number(ctx.props.get('DATA_VERSION') || 1);
  if (sinceVersion !== undefined && Number(sinceVersion) === dataVersion) {
    return { notModified: true };
  }

  const cacheKey = 'boot:admin:' + dataVersion;
  const cached = ctx.cache.get(cacheKey);
  let sharedData: Omit<AdminBootstrap, 'profile'> | null = null;

  if (cached) {
    try {
      sharedData = JSON.parse(cached);
    } catch {
      // ignore
    }
  }

  if (!sharedData) {
    const styles = ctx.db.styles.find(s => s.active);
    const instructors = ctx.db.instructors.find(i => i.active);
    const sessions = ctx.db.sessions.find(s => s.active);
    const roles = ctx.db.roles.find(r => r.active);
    const events = ctx.db.events.find(e => e.active).sort((a, b) => b.startDate.localeCompare(a.startDate));
    const settings: Record<string, string> = {};
    for (const s of ctx.db.settings.find(s => s.active)) {
      settings[s.key] = s.value;
    }
    const videos = ctx.db.videos.find(v => v.active);
    const music = ctx.db.music.find(m => m.active);
    const sections = ctx.db.sections.find(s => s.active);

    sharedData = { styles, instructors, sessions, roles: roles as any, events, settings, videos, music, sections };
    safeCachePut(ctx.cache, cacheKey, JSON.stringify(sharedData), 60);
  }

  return {
    profile: { username, displayName, perms },
    ...sharedData
  };
}

/** The admin starting data only if it is already cached; never reads a sheet, so login stays fast. */
export function peekAdminBootstrap(
  ctx: Ctx,
  username: string,
  displayName: string,
  perms: PermMap
): AdminBootstrap | null {
  const dataVersion = Number(ctx.props.get('DATA_VERSION') || 1);
  const cached = ctx.cache.get('boot:admin:' + dataVersion);
  if (!cached) return null;
  try {
    return { profile: { username, displayName, perms }, ...JSON.parse(cached) };
  } catch {
    return null;
  }
}

/** The dancer's MemberIndex row, from the 10-minute cache when present. */
export function loadDancerIndex(ctx: Ctx, matricKey: string): any {
  const normKey = normalizeMatric(matricKey) || matricKey;
  const miKey = 'mi:' + normKey;
  const miCached = ctx.cache.get(miKey) ?? (normKey !== matricKey ? ctx.cache.get('mi:' + matricKey) : null);
  if (miCached) {
    try {
      return JSON.parse(miCached);
    } catch {
      // fall through to the sheet
    }
  }

  const matches = ctx.db.memberIndex.find(
    m =>
      m.active &&
      ((normalizeMatric(m.matricKey) || m.matricKey) === normKey ||
        m.id === normKey ||
        m.id === 'M-' + normKey ||
        m.id === matricKey ||
        m.id === 'M-' + matricKey)
  );
  if (matches.length === 0) {
    throw new AppError('NOT_FOUND', 'Dancer record not found');
  }

  let dancer = matches[0];

  // If multiple active rows or an unnormalized matricKey exist for the same dancer, consolidate them
  if (matches.length > 1 || dancer.matricKey !== normKey) {
    const allEventIds = Array.from(new Set(matches.flatMap(m => m.eventIds || [])));
    const mergedEventStyles: Record<string, string[]> = {};
    for (const m of matches) {
      if (m.eventStyles) {
        for (const [eId, sIds] of Object.entries(m.eventStyles)) {
          mergedEventStyles[eId] = Array.isArray(sIds) ? sIds : [];
        }
      }
    }
    const maxEnd = matches.reduce((max, m) => (m.lastEventEnd && m.lastEventEnd > max ? m.lastEventEnd : max), '');
    const primary = matches.find(m => m.id === 'M-' + normKey) || matches[0];
    const now = ctx.now();

    const eventStartById = new Map<string, string>();
    for (const ev of ctx.db.events.find(e => e.active)) {
      if (ev.startDate) eventStartById.set(ev.id, ev.startDate);
    }
    let canonicalName = '';
    let bestStart = '\uffff';
    for (const m of matches) {
      const candidate = String(m.fullName || '').trim();
      if (isDummyDancerName(candidate)) continue;
      let rowEarliest = '\uffff';
      for (const eid of m.eventIds || []) {
        const start = eventStartById.get(eid);
        if (start && start < rowEarliest) rowEarliest = start;
      }
      if (!canonicalName || rowEarliest < bestStart) {
        canonicalName = candidate;
        bestStart = rowEarliest;
      }
    }
    if (!canonicalName) canonicalName = primary.fullName;

    for (const extra of matches) {
      if (extra.id !== primary.id) {
        try {
          ctx.db.memberIndex.deactivate(extra.id, extra.version, 'dedup', now);
          ctx.cache.remove('mi:' + extra.id);
          if (extra.matricKey) ctx.cache.remove('mi:' + extra.matricKey);
        } catch {
          // ignore
        }
      }
    }

    try {
      dancer = ctx.db.memberIndex.update(
        primary.id,
        primary.version,
        {
          matricKey: normKey,
          fullName: canonicalName,
          nameKey: nameKey(canonicalName),
          eventIds: allEventIds,
          eventStyles: mergedEventStyles,
          lastEventEnd: maxEnd || primary.lastEventEnd
        } as any,
        'dedup',
        now
      );
    } catch {
      dancer = {
        ...primary,
        matricKey: normKey,
        fullName: canonicalName,
        nameKey: nameKey(canonicalName),
        eventIds: allEventIds,
        eventStyles: mergedEventStyles
      };
    }
    if (primary.matricKey && primary.matricKey !== normKey) ctx.cache.remove('mi:' + primary.matricKey);
    ctx.cache.remove('mi:' + primary.id);
    if (matricKey !== normKey) ctx.cache.remove('mi:' + matricKey);
  }

  safeCachePut(ctx.cache, miKey, JSON.stringify(dancer), 60);
  return dancer;
}

/** The dancer's events, and which styles they take in each (limited by calendar.view). */
export function resolveDancerEventStyles(
  ctx: Ctx,
  dancer: any,
  matricKey: string,
  perms: PermMap,
  timer?: Timer
): { dancerEvents: EventItem[]; eventStylesMap: Map<string, Set<string>> } {
  let dancerEventIds: string[] = Array.isArray(dancer.eventIds) ? [...dancer.eventIds] : [];
  let dancerEvents = ctx.db.events.find(e => e.active && dancerEventIds.includes(e.id));
  timer?.mark('events');

  // Self-healing: if an active event has this dancer enrolled in its Members sheet but is missing from memberIndex, discover it
  const activeEvents = ctx.db.events.find(e => e.active && e.status !== 'archived');
  let healed = false;
  for (const event of activeEvents) {
    if (!dancerEventIds.includes(event.id)) {
      try {
        const stylesInEvent = dancerStylesInEvent(ctx, event, matricKey);
        if (stylesInEvent.length > 0) {
          dancerEventIds.push(event.id);
          dancerEvents.push(event);
          if (!dancer.eventStyles) dancer.eventStyles = {};
          dancer.eventStyles[event.id] = stylesInEvent;
          healed = true;
        }
      } catch {
        // ignore unreadable sheets
      }
    }
  }

  if (healed) {
    dancer.eventIds = dancerEventIds;
    try {
      const freshMi = ctx.db.memberIndex.get(dancer.id);
      if (freshMi) {
        ctx.db.memberIndex.update(
          dancer.id,
          freshMi.version,
          { eventIds: dancerEventIds, eventStyles: dancer.eventStyles } as any,
          'self-heal',
          ctx.now()
        );
        ctx.cache.remove('mi:' + matricKey);
      }
    } catch {
      // ignore
    }
  }

  const eventStylesMap = new Map<string, Set<string>>();
  const calPerm = perms['calendar.view'];
  const allStyles = ctx.db.styles.find(s => s.active);

  for (const event of dancerEvents) {
    const rawTokens = new Set<string>();
    // Styles stored at sync time need no sheet read; dancers indexed before that fall back to the Members sheet.
    const stored = dancer.eventStyles?.[event.id];
    if (Array.isArray(stored) && stored.length > 0) {
      for (const sId of stored) rawTokens.add(sId);
    }
    if (rawTokens.size === 0) {
      try {
        for (const sId of dancerStylesInEvent(ctx, event, matricKey)) rawTokens.add(sId);
      } catch {
        // unreadable Members sheet: the dancer simply sees nothing for this event
      }
    }
    for (const mr of ctx.db.memberRoles.find(r => r.matricKey === matricKey && r.active)) {
      for (const sId of mr.styleIds || []) {
        if (event.styleIds.includes(sId)) rawTokens.add(sId);
      }
    }

    // Resolve tokens to canonical style IDs belonging to this event
    const styleSet = new Set<string>();
    for (const token of rawTokens) {
      const match = allStyles.find(
        st => st.id === token || st.name.toLowerCase() === token.toLowerCase() || (st.aliases || []).some(a => a.toLowerCase() === token.toLowerCase())
      );
      if (match && event.styleIds.includes(match.id)) {
        styleSet.add(match.id);
      } else if (event.styleIds.includes(token)) {
        styleSet.add(token);
      }
    }

    // If dancer is registered in this event but has no specific style restriction or mapping yet,
    // fall back to the event's assigned styles so their calendar classes appear.
    if (styleSet.size === 0 && event.styleIds.length > 0) {
      for (const sId of event.styleIds) {
        styleSet.add(sId);
      }
    }

    if (Array.isArray(calPerm)) {
      for (const sId of Array.from(styleSet)) {
        if (!calPerm.includes(sId)) styleSet.delete(sId);
      }
    }
    eventStylesMap.set(event.id, styleSet);
  }
  timer?.mark('styles');

  return { dancerEvents, eventStylesMap };
}

/**
 * For a dancer token: true when an item of this event and style belongs to a class they registered for.
 * The Dancer role grants videos.view and music.view for every style, so the event alone is not enough.
 */
export function dancerCanSee(ctx: Ctx, auth: AuthInfo): (item: { eventId: string; styleId: string }) => boolean {
  const matricKey = auth.claims.sub.replace(/^M-/, '');
  let eventStylesMap: Map<string, Set<string>>;
  try {
    const dancer = loadDancerIndex(ctx, matricKey);
    eventStylesMap = resolveDancerEventStyles(ctx, dancer, matricKey, auth.claims.perms).eventStylesMap;
  } catch {
    eventStylesMap = new Map();
  }
  return item => Boolean(eventStylesMap.get(item.eventId)?.has(item.styleId));
}

/**
 * True for media on a class that still exists (or on no class). Deleting a class leaves its videos and
 * music behind; the admin Media page can't show them under any class, so nobody else sees them either.
 */
export function onLiveClass(ctx: Ctx): (item: { sessionId?: string }) => boolean {
  const live = new Set(ctx.db.sessions.find(s => s.active).map(s => s.id));
  return item => !item.sessionId || live.has(item.sessionId);
}

/** The signed-in dancer's own attendance per class. Loaded after the calendar so login never waits on it. */
export function getDancerAttendance(
  ctx: Ctx,
  matricKey: string,
  perms: PermMap,
  timer?: Timer
): { sessionId: string; present: boolean }[] {
  const dancer = loadDancerIndex(ctx, matricKey);
  const { eventStylesMap } = resolveDancerEventStyles(ctx, dancer, matricKey, perms, timer);

  const attendance: { sessionId: string; present: boolean }[] = [];
  const memberId = 'M-' + matricKey;

  for (const [eventId, styleSet] of eventStylesMap.entries()) {
    for (const styleId of styleSet) {
      let attRec = ctx.db.attendanceSheets.find(
        a => a.eventId === eventId && a.styleId === styleId && a.active
      )[0];
      if (!attRec) {
        try {
          const ev = ctx.db.events.get(eventId);
          if (ev) {
            ensureEventSheets(ctx, ev);
            attRec = ctx.db.attendanceSheets.find(
              a => a.eventId === eventId && a.styleId === styleId && a.active
            )[0];
          }
        } catch {
          // ignore
        }
      }
      if (!attRec) continue;

      const curAttVer = Number(ctx.cache.get(`attv:${eventId}:${styleId}`) || 1);
      const cachedGridStr = ctx.cache.get(`att:${eventId}:${styleId}:${curAttVer}`);
      let presentMap: Record<string, string[]> | null = null;
      let gridSessions: ClassSession[] = [];

      if (cachedGridStr) {
        try {
          const parsed = JSON.parse(cachedGridStr);
          presentMap = parsed.present;
          gridSessions = parsed.sessions;
        } catch {
          // ignore
        }
      }

      if (!presentMap) {
        const sheet = ctx.drive.openSpreadsheet(attRec.spreadsheetId).sheet('Attendance');
        const data = sheet ? sheet.getDisplayValues() : [];
        if (data.length >= 2) {
          const keyRow = data[0];
          const mIdCol = keyRow.indexOf('memberId');
          gridSessions = ctx.db.sessions
            .find(s => s.eventId === eventId && s.styleId === styleId && s.active)
            .sort((a, b) => a.date.localeCompare(b.date) || a.seq - b.seq);
          const sessCols = gridSessions
            .map(s => ({ id: s.id, colIdx: keyRow.indexOf(s.id) }))
            .filter(x => x.colIdx !== -1);

          presentMap = {};
          for (let r = 2; r < data.length; r++) {
            const rowMId = data[r][mIdCol];
            if (!rowMId) continue;
            presentMap[rowMId] = sessCols.filter(sc => data[r][sc.colIdx] === '/').map(sc => sc.id);
          }

          safeCachePut(
            ctx.cache,
            `att:${eventId}:${styleId}:${curAttVer}`,
            JSON.stringify({ present: presentMap, sessions: gridSessions }),
            60
          );
        }
      }

      if (presentMap) {
        const attended = new Set(presentMap[memberId] || []);
        for (const s of gridSessions) {
          attendance.push({ sessionId: s.id, present: attended.has(s.id) });
        }
      }
    }
  }

  timer?.mark('attendance');
  return attendance;
}

export interface DancerChunk {
  sessions: ClassSession[];
  videos: VideoItem[];
  music: MusicItem[];
  sections: Section[];
}

/** One event+style's shared content (same for every dancer in it), cached per data version. */
export function getDancerChunk(ctx: Ctx, eventId: string, styleId: string, dataVersion: number): DancerChunk {
  const chunkKey = `boot:chunk:${eventId}:${styleId}:${dataVersion}`;
  const cachedChunk = ctx.cache.get(chunkKey);
  if (cachedChunk) {
    try {
      return JSON.parse(cachedChunk);
    } catch {
      // rebuild below
    }
  }

  const sessions = ctx.db.sessions.find(s => s.eventId === eventId && s.styleId === styleId && s.active);
  const sessionIds = new Set(sessions.map(s => s.id));
  const onLive = (item: { sessionId?: string }) => !item.sessionId || sessionIds.has(item.sessionId);
  const chunkMusic = ctx.db.music.find(
    mus => mus.eventId === eventId && mus.styleId === styleId && mus.active && onLive(mus)
  );
  const musicIds = new Set(chunkMusic.map(mus => mus.id));
  const chunkData: DancerChunk = {
    sessions,
    videos: ctx.db.videos.find(v => v.eventId === eventId && v.styleId === styleId && v.active && onLive(v)),
    music: chunkMusic,
    sections: ctx.db.sections.find(sec => musicIds.has(sec.musicId) && sec.active)
  };
  safeCachePut(ctx.cache, chunkKey, JSON.stringify(chunkData), 60);
  return chunkData;
}

/**
 * The dancer's calendar data only if it is already cached for the current data version. Never reads
 * a sheet, so login can include it for free on a repeat visit and skip a second round trip.
 */
export function peekDancerBootstrap(ctx: Ctx, matricKey: string): DancerBootstrap | null {
  const dataVersion = Number(ctx.props.get('DATA_VERSION') || 1);
  const cached = ctx.cache.get(`boot:dancer:${matricKey}:${dataVersion}`);
  if (!cached) return null;
  try {
    return JSON.parse(cached);
  } catch {
    return null;
  }
}

export function getDancerBootstrap(
  ctx: Ctx,
  matricKey: string,
  perms: PermMap,
  sinceVersion?: number,
  timer?: Timer
): DancerBootstrap | { notModified: true } {
  const dataVersion = Number(ctx.props.get('DATA_VERSION') || 1);
  if (sinceVersion !== undefined && Number(sinceVersion) === dataVersion) {
    return { notModified: true };
  }

  const dancerBootKey = `boot:dancer:${matricKey}:${dataVersion}`;
  const cachedDancerBoot = ctx.cache.get(dancerBootKey);
  if (cachedDancerBoot) {
    try {
      return JSON.parse(cachedDancerBoot);
    } catch {
      // ignore
    }
  }

  const dancer = loadDancerIndex(ctx, matricKey);
  const dancerEventIds: string[] = dancer.eventIds || [];
  const { dancerEvents, eventStylesMap } = resolveDancerEventStyles(ctx, dancer, matricKey, perms, timer);

  const sessionsMap = new Map<string, ClassSession>();
  const videosMap = new Map<string, VideoItem>();
  const musicMap = new Map<string, MusicItem>();
  const sectionsMap = new Map<string, Section>();
  const allDancerStyleIds = new Set<string>();

  for (const [eventId, styleSet] of eventStylesMap.entries()) {
    for (const styleId of styleSet) {
      allDancerStyleIds.add(styleId);

      const chunkData = getDancerChunk(ctx, eventId, styleId, dataVersion);
      for (const s of chunkData.sessions) sessionsMap.set(s.id, s);
      for (const v of chunkData.videos) videosMap.set(v.id, v);
      for (const mus of chunkData.music) musicMap.set(mus.id, mus);
      for (const sec of chunkData.sections) sectionsMap.set(sec.id, sec);
    }
  }

  timer?.mark('chunks');

  const styles = ctx.db.styles.find(s => allDancerStyleIds.has(s.id) && s.active);
  const instructorIds = new Set(Array.from(sessionsMap.values()).map(s => s.instructorId).filter(Boolean));
  for (const st of styles) {
    if (st.defaultInstructorId) instructorIds.add(st.defaultInstructorId);
  }
  const instructors = ctx.db.instructors.find(i => (instructorIds.size === 0 ? true : instructorIds.has(i.id)) && i.active);

  const result: DancerBootstrap = {
    profile: {
      matricKey,
      fullName: dancer.fullName,
      eventIds: dancerEventIds,
      perms
    },
    events: dancerEvents.map(e => ({
      id: e.id,
      name: e.name,
      type: e.type,
      startDate: e.startDate,
      endDate: e.endDate,
      status: e.status,
      styleIds: (e.styleIds || []).filter(sId => eventStylesMap.get(e.id)?.has(sId))
    })),
    styles: styles.map(withoutUploaderEmail),
    instructors,
    sessions: Array.from(sessionsMap.values()).sort((a, b) => a.date.localeCompare(b.date)),
    attendance: [],
    videos: Array.from(videosMap.values()),
    music: Array.from(musicMap.values()),
    sections: Array.from(sectionsMap.values())
  };

  safeCachePut(ctx.cache, dancerBootKey, JSON.stringify(result), 60);

  return result;
}

export function getWalkInBootstrap(
  ctx: Ctx,
  claims: TokenClaims,
  sinceVersion?: number
): DancerBootstrap | { notModified: true } {
  const dataVersion = Number(ctx.props.get('DATA_VERSION') || 1);
  if (sinceVersion !== undefined && Number(sinceVersion) === dataVersion) {
    return { notModified: true };
  }

  const withoutPrefix = claims.sub.replace(/^W-/, '');
  const session = ctx.db.sessions.find(s => s.active && withoutPrefix.startsWith(s.id + '-'))[0]
    || ctx.db.sessions.find(s => s.active)[0];

  if (!session) {
    throw new AppError('NOT_FOUND', 'Walk-in session not found or inactive');
  }

  const event = ctx.db.events.find(e => e.id === session.eventId && e.active)[0];
  const style = ctx.db.styles.find(st => st.id === session.styleId && st.active)[0];
  const instructor = session.instructorId ? ctx.db.instructors.find(i => i.id === session.instructorId && i.active)[0] : undefined;
  const videos = ctx.db.videos.find(v => v.sessionId === session.id && v.active);
  const music = ctx.db.music.find(m => m.sessionId === session.id && m.active);
  const musicIds = new Set(music.map(m => m.id));
  const sections = ctx.db.sections.find(sec => musicIds.has(sec.musicId) && sec.active);

  return {
    profile: {
      matricKey: 'WALK-IN',
      fullName: claims.name,
      eventIds: event ? [event.id] : [],
      perms: claims.perms
    },
    events: event ? [event] : [],
    styles: style ? [style] : [],
    instructors: instructor ? [instructor] : [],
    sessions: [session],
    videos,
    music,
    sections,
    attendance: [{ sessionId: session.id, present: true }]
  };
}

export function getBootstrapRoutes(): Record<string, Route> {
  return {
    'admin.bootstrap': {
      perm: 'signedIn',
      write: false,
      handler: (ctx, auth, payload: any) => {
        if (!auth || auth.claims.role !== 'admin') {
          throw new AppError('FORBIDDEN', 'Admin access required');
        }
        return getAdminBootstrap(
          ctx,
          auth.claims.sub,
          auth.claims.name,
          auth.claims.perms,
          payload?.sinceVersion
        );
      }
    },

    'dancer.bootstrap': {
      perm: 'signedIn',
      write: false,
      handler: (ctx, auth, payload: any) => {
        if (!auth || auth.claims.role !== 'dancer') {
          throw new AppError('FORBIDDEN', 'Dancer access required');
        }
        if (auth.claims.sub.startsWith('W-')) {
          return getWalkInBootstrap(ctx, auth.claims, payload?.sinceVersion);
        }
        const timer = createTimer();
        const result = getDancerBootstrap(
          ctx,
          auth.claims.sub.replace(/^M-/, ''),
          auth.claims.perms,
          payload?.sinceVersion,
          timer
        );
        logTimings('dancer.bootstrap', timer.result());
        return result;
      }
    },

    'dancer.attendance': {
      perm: 'signedIn',
      write: false,
      handler: (ctx, auth) => {
        if (!auth || auth.claims.role !== 'dancer') {
          throw new AppError('FORBIDDEN', 'Dancer access required');
        }
        if (auth.claims.sub.startsWith('W-')) {
          const withoutPrefix = auth.claims.sub.replace(/^W-/, '');
          const session = ctx.db.sessions.find(s => s.active && withoutPrefix.startsWith(s.id + '-'))[0];
          return session ? [{ sessionId: session.id, present: true }] : [];
        }
        const timer = createTimer();
        const result = getDancerAttendance(ctx, auth.claims.sub.replace(/^M-/, ''), auth.claims.perms, timer);
        logTimings('dancer.attendance', timer.result());
        return result;
      }
    }
  };
}
