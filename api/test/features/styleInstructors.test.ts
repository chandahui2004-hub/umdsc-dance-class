import { describe, it, expect, beforeEach, vi } from 'vitest';
import crypto from 'node:crypto';
import { handleRequest } from '../../src/router';
import { makeCtx } from '../fakes/makeCtx';
import { Hmac, signToken } from '../../src/security/tokens';
import {
  ensureStyleInstructors,
  instructorNameKey,
  mergeInstructorMetadata,
  deduplicateInstructors
} from '../../src/features/styleInstructors';
import { seedEvent } from '../fixtures/events';

const nodeHmac: Hmac = (key: string, message: string) =>
  new Uint8Array(crypto.createHmac('sha256', key).update(message).digest());
const secrets = { tokenSecret: 'test_secret_key_123456789012345678901234567890', hmac: nodeHmac };

describe('Feature: one-time style-instructor fill-in (features/styleInstructors)', () => {
  let ctx: ReturnType<typeof makeCtx>;
  let A: string, B: string, K: string, C: string, L: string, E: string, F: string;
  let sesA1: string, sesA2: string, sesB1: string;

  const style = (name: string, defaultInstructorId: string) =>
    ctx.db.styles.insert(
      { name, aliases: [], colorKey: 'blue', defaultWeekday: null, defaultStart: '20:00', defaultEnd: '22:00',
        defaultInstructorId, defaultVenue: '', attendanceFolderId: '', videoFolderId: '' } as any,
      'system', ctx.now()
    ).id;
  const instructor = (name: string) =>
    ctx.db.instructors.insert({ name, contact: '', styleIds: [] } as any, 'system', ctx.now()).id;
  const session = (eventId: string, styleId: string, seq: number, date: string, instructorId: string) =>
    ctx.db.sessions.insert(
      { eventId, styleId, seq, date, start: '20:00', end: '22:00', instructorId, venue: '', status: 'scheduled', note: '' },
      'system', ctx.now()
    ).id;
  const styleIdsOf = (id: string) => ctx.db.instructors.get(id)!.styleIds;
  const dataVersion = () => Number(ctx.props.get('DATA_VERSION') || 1);

  beforeEach(() => {
    ctx = makeCtx({ styleInstructorsMigrated: false });
    K = instructor('Kelvin');
    C = instructor('Cara');
    L = instructor('Lee');
    A = style('Alpha', K);
    B = style('Beta', C);
    E = seedEvent(ctx, { name: 'EVENT E', styleIds: [A, B] }).id;
    F = seedEvent(ctx, { name: 'EVENT F', styleIds: [A] }).id;
    sesA1 = session(E, A, 1, '2026-10-06', L);
    sesA2 = session(E, A, 2, '2026-10-13', '');
    sesB1 = session(E, B, 1, '2026-10-06', '');
  });

  it('fills instructor styles from style defaults and their classes', () => {
    ensureStyleInstructors(ctx);
    expect(styleIdsOf(K)).toEqual([A]);
    expect(styleIdsOf(C)).toEqual([B]);
    expect(styleIdsOf(L)).toEqual([A]);
  });

  it('fills event lists from classes, else the style default', () => {
    ensureStyleInstructors(ctx);
    // A#2 received K first, so the list is the classes' distinct instructors in date, seq order
    expect(ctx.db.events.get(E)!.styleInstructors).toEqual({ [A]: [L, K], [B]: [C] });
    expect(ctx.db.events.get(F)!.styleInstructors).toEqual({ [A]: [K] });
  });

  it('gives empty classes the style default instructor', () => {
    ensureStyleInstructors(ctx);
    expect(ctx.db.sessions.get(sesA1)!.instructorId).toBe(L);
    expect(ctx.db.sessions.get(sesA2)!.instructorId).toBe(K);
    expect(ctx.db.sessions.get(sesB1)!.instructorId).toBe(C);
  });

  it('never overwrites existing values', () => {
    ctx.db.instructors.update(K, 1, { styleIds: [B] }, 'system', ctx.now());
    ctx.db.events.update(E, 1, { styleInstructors: { [A]: [K] } }, 'system', ctx.now());
    ensureStyleInstructors(ctx);
    expect(styleIdsOf(K)).toEqual([B]);
    expect(ctx.db.events.get(E)!.styleInstructors).toEqual({ [A]: [K] });
  });

  it('second run writes nothing and DATA_VERSION bumps once', () => {
    const before = dataVersion();
    expect(ensureStyleInstructors(ctx)).toBe(true);
    expect(ctx.props.get('STYLE_INSTRUCTORS_V1')).toBe('done');

    let updates = 0;
    for (const t of [ctx.db.sessions, ctx.db.instructors, ctx.db.events] as any[]) {
      const orig = t.update.bind(t);
      t.update = (...args: any[]) => { updates++; return orig(...args); };
    }
    expect(ensureStyleInstructors(ctx)).toBe(false);
    expect(updates).toBe(0);
    expect(dataVersion()).toBe(before + 1);
  });

  it('skips via the property when the cache entry is gone', () => {
    ctx.props.set('STYLE_INSTRUCTORS_V1', 'done');
    expect(ensureStyleInstructors(ctx)).toBe(false);
    expect(ctx.db.sessions.get(sesA2)!.instructorId).toBe('');
    expect(ctx.cache.get('mig:si1')).not.toBeNull();
  });

  it('writes nothing and does not bump DATA_VERSION when there is nothing to fill', () => {
    const empty = makeCtx({ styleInstructorsMigrated: false });
    const before = Number(empty.props.get('DATA_VERSION') || 1);
    expect(ensureStyleInstructors(empty)).toBe(false);
    expect(empty.props.get('STYLE_INSTRUCTORS_V1')).toBe('done');
    expect(Number(empty.props.get('DATA_VERSION') || 1)).toBe(before);
  });

  it('leaves inactive events untouched', () => {
    const inactive = seedEvent(ctx, { name: 'EVENT OLD', styleIds: [A] });
    ctx.db.events.update(inactive.id, 1, { active: false }, 'system', ctx.now());
    ensureStyleInstructors(ctx);
    expect(ctx.db.events.get(inactive.id)!.styleInstructors).toEqual({});
  });

  it('ignores the default instructor of an inactive style', () => {
    const P = instructor('Pat');
    const dead = style('Gamma', P);
    ctx.db.styles.update(dead, 1, { active: false }, 'system', ctx.now());
    const emptyClass = session(E, dead, 1, '2026-10-06', '');
    ensureStyleInstructors(ctx);
    expect(styleIdsOf(P)).toEqual([]);
    expect(ctx.db.sessions.get(emptyClass)!.instructorId).toBe('');
  });

  it('a class taught by a deactivated instructor does not put them in the event list', () => {
    const l = ctx.db.instructors.get(L)!;
    ctx.db.instructors.deactivate(L, l.version, 'system', ctx.now());
    ensureStyleInstructors(ctx);
    expect(ctx.db.events.get(E)!.styleInstructors).toEqual({ [A]: [K], [B]: [C] });
    expect(styleIdsOf(L)).toEqual([]);
  });

  it('a deactivated default instructor is not used', () => {
    const k = ctx.db.instructors.get(K)!;
    ctx.db.instructors.deactivate(K, k.version, 'system', ctx.now());
    ensureStyleInstructors(ctx);
    expect(ctx.db.sessions.get(sesA2)!.instructorId).toBe('');
    expect(ctx.db.events.get(E)!.styleInstructors).toEqual({ [A]: [L], [B]: [C] });
    expect(ctx.db.events.get(F)!.styleInstructors).toEqual({});
    expect(styleIdsOf(K)).toEqual([]);
  });

  it("a class of an inactive style adds nothing to anyone's styles", () => {
    const dead = style('Gamma', '');
    ctx.db.styles.deactivate(dead, 1, 'system', ctx.now());
    const P = instructor('Pat');
    session(E, dead, 1, '2026-10-06', L);
    session(E, dead, 2, '2026-10-13', P);
    ensureStyleInstructors(ctx);
    expect(styleIdsOf(L)).toEqual([A]);
    expect(styleIdsOf(P)).toEqual([]);
  });

  it('a non-BUSY fill-in error does not fail an admin request and leaves the fill-in pending', () => {
    const exp = Math.floor(ctx.now().getTime() / 1000) + 3600;
    const admin = signToken(
      { sub: 'admin1', role: 'admin', name: 'Admin', exp, pv: 1, perms: { 'members.view': '*' } },
      secrets.tokenSecret, secrets.hmac
    );
    const orig = ctx.db.sessions.find.bind(ctx.db.sessions);
    let broken = true;
    (ctx.db.sessions as any).find = (...args: any[]) => {
      if (broken) throw new Error('sheet exploded');
      return (orig as any)(...args);
    };
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = handleRequest({ action: 'events.list', token: admin, payload: {} } as any, ctx, secrets);
      expect(res.ok, JSON.stringify(res)).toBe(true);
      expect(ctx.props.get('STYLE_INSTRUCTORS_V1')).toBeNull();
      expect(errors).toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }

    broken = false;
    handleRequest({ action: 'events.list', token: admin, payload: {} } as any, ctx, secrets);
    expect(ctx.props.get('STYLE_INSTRUCTORS_V1')).toBe('done');
  });

  it('a busy lock does not fail an admin request and leaves the fill-in pending', () => {
    const exp = Math.floor(ctx.now().getTime() / 1000) + 3600;
    const admin = signToken(
      { sub: 'admin1', role: 'admin', name: 'Admin', exp, pv: 1, perms: { 'members.view': '*' } },
      secrets.tokenSecret, secrets.hmac
    );
    ctx.lock.isLocked = true; // another request holds the lock: tryLock fails
    const res = handleRequest({ action: 'events.list', token: admin, payload: {} } as any, ctx, secrets);
    expect(res.ok).toBe(true);
    expect(ctx.props.get('STYLE_INSTRUCTORS_V1')).toBeNull();
    expect(ctx.lock.tryLockCalls).toBeGreaterThan(0);

    ctx.lock.isLocked = false;
    handleRequest({ action: 'events.list', token: admin, payload: {} } as any, ctx, secrets);
    expect(ctx.props.get('STYLE_INSTRUCTORS_V1')).toBe('done');
  });

  it('dancer requests do not trigger it; admin requests do', () => {
    const exp = Math.floor(ctx.now().getTime() / 1000) + 3600;
    const dancer = signToken(
      { sub: 'M-22001111', role: 'dancer', name: 'Dancer D', exp, pv: 1, perms: { 'calendar.view': '*' } },
      secrets.tokenSecret, secrets.hmac
    );
    const admin = signToken(
      { sub: 'admin1', role: 'admin', name: 'Admin', exp, pv: 1, perms: { 'members.view': '*' } },
      secrets.tokenSecret, secrets.hmac
    );
    ctx.db.memberIndex.insert(
      { matricKey: '22001111', nameKey: 'dancer d', fullName: 'Dancer D', eventIds: [E], lastEventEnd: '2026-10-31' },
      'system', ctx.now()
    );
    const r1 = handleRequest({ action: 'dancer.bootstrap', token: dancer, payload: {} } as any, ctx, secrets);
    expect(r1.ok, JSON.stringify(r1)).toBe(true);
    expect(ctx.props.get('STYLE_INSTRUCTORS_V1')).toBeNull();

    const r2 = handleRequest({ action: 'events.list', token: admin, payload: {} } as any, ctx, secrets);
    expect(r2.ok).toBe(true);
    expect(ctx.props.get('STYLE_INSTRUCTORS_V1')).toBe('done');
  });
});

describe('Feature: instructor deduplication helpers (features/styleInstructors)', () => {
  it('instructorNameKey trims, lowercases, and collapses whitespace', () => {
    expect(instructorNameKey('  Haydrien   CHIN \t\n')).toBe('haydrien chin');
    expect(instructorNameKey('Jane Doe')).toBe('jane doe');
    expect(instructorNameKey('')).toBe('');
    expect(instructorNameKey(undefined as any)).toBe('');
  });

  it('mergeInstructorMetadata unions styles, merges colors/photos, and upgrades contact with email', () => {
    const merged = mergeInstructorMetadata(
      {
        name: 'Haydrien Chin',
        contact: '012-3456789',
        color: '#ff00ff',
        styleIds: ['st_latin'],
        styleColors: { st_latin: '#ff0000' },
        styleColorsJson: '{"st_latin":"#ff0000"}',
        photoUrl: '',
        photosJson: JSON.stringify([{ id: 'p1', url: 'https://lh3.googleusercontent.com/d/p1', active: false, uploadedAt: '2026-10-01T00:00:00Z' }])
      },
      {
        name: 'haydrien chin',
        contact: '012-3456789 / haydrien@example.com',
        color: '#00ff00',
        styleIds: ['st_latin', 'st_samba'],
        styleColors: { st_latin: '#111111', st_samba: '#0000ff' },
        styleColorsJson: '{"st_latin":"#111111","st_samba":"#0000ff"}',
        photoUrl: 'https://lh3.googleusercontent.com/d/p2',
        photosJson: JSON.stringify([
          { id: 'p1', url: 'https://lh3.googleusercontent.com/d/p1', active: false, uploadedAt: '2026-10-01T00:00:00Z' },
          { id: 'p2', url: 'https://lh3.googleusercontent.com/d/p2', active: true, uploadedAt: '2026-10-02T00:00:00Z' }
        ])
      }
    );

    expect(merged.styleIds).toEqual(['st_latin', 'st_samba']);
    expect(merged.styleColors).toEqual({ st_latin: '#ff0000', st_samba: '#0000ff' });
    expect(JSON.parse(merged.styleColorsJson!)).toEqual({ st_latin: '#ff0000', st_samba: '#0000ff' });
    expect(merged.contact).toBe('012-3456789 / haydrien@example.com');
    expect(merged.color).toBe('#ff00ff');
    expect(merged.photoUrl).toBe('https://lh3.googleusercontent.com/d/p2');
    const photos = JSON.parse(merged.photosJson!);
    expect(photos.map((p: any) => p.url)).toEqual([
      'https://lh3.googleusercontent.com/d/p1',
      'https://lh3.googleusercontent.com/d/p2'
    ]);
    expect(photos.map((p: any) => p.active)).toEqual([false, true]);
  });

  it('mergeInstructorMetadata normalizes photosJson so at most one photo has active: true matching photoUrl', () => {
    const merged = mergeInstructorMetadata(
      {
        name: 'Haydrien Chin',
        photoUrl: 'https://lh3.googleusercontent.com/d/p1',
        photosJson: JSON.stringify([
          { id: 'p1', url: 'https://lh3.googleusercontent.com/d/p1', active: true }
        ])
      },
      {
        name: 'haydrien chin',
        photoUrl: 'https://lh3.googleusercontent.com/d/p2',
        photosJson: JSON.stringify([
          { id: 'p2', url: 'https://lh3.googleusercontent.com/d/p2', active: true }
        ])
      }
    );

    expect(merged.photoUrl).toBe('https://lh3.googleusercontent.com/d/p1');
    expect(JSON.parse(merged.photosJson!)).toEqual([
      { id: 'p1', url: 'https://lh3.googleusercontent.com/d/p1', active: true },
      { id: 'p2', url: 'https://lh3.googleusercontent.com/d/p2', active: false }
    ]);
  });

  it('deduplicateInstructors fast path does zero writes and acquires no lock when names are unique', () => {
    const ctx = makeCtx();
    const stLatin = ctx.db.styles.insert(
      { name: 'Latin', aliases: [], colorKey: 'pink', defaultWeekday: 1, defaultStart: '20:00', defaultEnd: '22:00',
        defaultInstructorId: '', defaultVenue: '', attendanceFolderId: '', videoFolderId: '' } as any,
      'system', ctx.now()
    ).id;
    ctx.db.instructors.insert({ name: 'Haydrien Chin', contact: '012', styleIds: [stLatin] } as any, 'system', ctx.now());
    ctx.db.instructors.insert({ name: 'Kelvin', contact: '013', styleIds: [stLatin] } as any, 'system', ctx.now());
    ctx.props.set('DATA_VERSION', '5');

    let updates = 0;
    const origUpdate = ctx.db.instructors.update.bind(ctx.db.instructors);
    (ctx.db.instructors as any).update = (...args: any[]) => { updates++; return (origUpdate as any)(...args); };

    const res = deduplicateInstructors(ctx, 'test_actor');

    expect(res).toEqual({ mergedGroups: 0, deactivatedIds: [] });
    expect(updates).toBe(0);
    expect(ctx.lock.tryLockCalls).toBe(0);
    expect(ctx.props.get('DATA_VERSION')).toBe('5');
  });

  it('deduplicateInstructors merges duplicate rows, remaps events/sessions/styles, deactivates dup, and bumps DATA_VERSION', () => {
    const ctx = makeCtx();
    ctx.props.set('DATA_VERSION', '3');

    const stLatin = ctx.db.styles.insert(
      { name: 'Latin', aliases: [], colorKey: 'pink', defaultWeekday: 1, defaultStart: '20:00', defaultEnd: '22:00',
        defaultInstructorId: '', defaultVenue: '', attendanceFolderId: '', videoFolderId: '' } as any,
      'system', ctx.now()
    ).id;
    const stSamba = ctx.db.styles.insert(
      { name: 'LATIN (SAMBA)', aliases: [], colorKey: 'yellow', defaultWeekday: 3, defaultStart: '20:00', defaultEnd: '22:00',
        defaultInstructorId: '', defaultVenue: '', attendanceFolderId: '', videoFolderId: '' } as any,
      'system', ctx.now()
    ).id;

    const inst1 = ctx.db.instructors.insert({
      name: 'Haydrien Chin',
      contact: '012-3456789',
      color: 'pink',
      styleColorsJson: JSON.stringify({ [stLatin]: '#ff00aa' }),
      photoUrl: 'https://lh3.googleusercontent.com/d/photo1',
      photosJson: JSON.stringify([{ id: 'photo1', url: 'https://lh3.googleusercontent.com/d/photo1', active: true, uploadedAt: '2026-10-01T00:00:00Z' }]),
      styleIds: [stLatin]
    } as any, 'system', ctx.now());

    const inst2 = ctx.db.instructors.insert({
      name: '  haydrien   chin ',
      contact: '012-3456789 / haydrien@um.edu.my',
      color: 'yellow',
      styleColorsJson: JSON.stringify({ [stLatin]: '#999999', [stSamba]: '#ffee00' }),
      photoUrl: '',
      photosJson: JSON.stringify([{ id: 'photo2', url: 'https://lh3.googleusercontent.com/d/photo2', active: false, uploadedAt: '2026-10-02T00:00:00Z' }]),
      styleIds: [stSamba]
    } as any, 'system', ctx.now());

    // Style default pointing to inst2
    ctx.db.styles.update(stSamba, 1, { defaultInstructorId: inst2.id }, 'system', ctx.now());

    // Active and archived events referencing inst2 (including [inst1, inst2] deduplication)
    const activeEv = seedEvent(ctx, {
      name: 'ACTIVE EVENT',
      status: 'active',
      styleIds: [stLatin, stSamba],
      styleInstructors: { [stLatin]: [inst1.id, inst2.id], [stSamba]: [inst2.id] }
    });
    const archivedEv = seedEvent(ctx, {
      name: 'ARCHIVED EVENT',
      status: 'archived',
      styleIds: [stSamba],
      styleInstructors: { [stSamba]: [inst2.id] }
    });

    // Session referencing inst2
    const ses = ctx.db.sessions.insert({
      eventId: activeEv.id,
      styleId: stSamba,
      seq: 1,
      date: '2026-11-10',
      start: '20:00',
      end: '22:00',
      instructorId: inst2.id,
      venue: 'Studio',
      status: 'scheduled',
      note: ''
    }, 'system', ctx.now());

    const res = deduplicateInstructors(ctx, 'admin1');

    expect(res).toEqual({ mergedGroups: 1, deactivatedIds: [inst2.id] });
    expect(Number(ctx.props.get('DATA_VERSION'))).toBe(4);

    // inst1 merged, inst2 deactivated
    const merged = ctx.db.instructors.get(inst1.id)!;
    expect(merged.active).toBe(true);
    expect(merged.styleIds).toEqual([stLatin, stSamba]);
    expect(merged.styleColors).toEqual({ [stLatin]: '#ff00aa', [stSamba]: '#ffee00' });
    expect(merged.contact).toBe('012-3456789 / haydrien@um.edu.my');
    expect(merged.color).toBe('pink');
    expect(merged.photoUrl).toBe('https://lh3.googleusercontent.com/d/photo1');
    expect(JSON.parse(merged.photosJson!).map((p: any) => p.url)).toEqual([
      'https://lh3.googleusercontent.com/d/photo1',
      'https://lh3.googleusercontent.com/d/photo2'
    ]);
    expect(ctx.db.instructors.get(inst2.id)!.active).toBe(false);

    // References remapped cleanly (and event version kept)
    const updatedActiveEv = ctx.db.events.get(activeEv.id)!;
    expect(updatedActiveEv.styleInstructors).toEqual({ [stLatin]: [inst1.id], [stSamba]: [inst1.id] });
    expect(updatedActiveEv.version).toBe(activeEv.version);

    const updatedArchivedEv = ctx.db.events.get(archivedEv.id)!;
    expect(updatedArchivedEv.styleInstructors).toEqual({ [stSamba]: [inst1.id] });
    expect(updatedArchivedEv.version).toBe(archivedEv.version);

    expect(ctx.db.sessions.get(ses.id)!.instructorId).toBe(inst1.id);
    expect(ctx.db.styles.get(stSamba)!.defaultInstructorId).toBe(inst1.id);

    const audits = ctx.db.auditLog.find(a => a.action === 'instructors.deduplicated');
    expect(audits).toHaveLength(1);
    expect(audits[0].target).toBe('Haydrien Chin');
  });

  it('deduplicateInstructors prefers the first record with non-empty photoUrl as canonical', () => {
    const ctx = makeCtx();
    const stLatin = ctx.db.styles.insert(
      { name: 'Latin', aliases: [], colorKey: 'pink', defaultWeekday: 1, defaultStart: '20:00', defaultEnd: '22:00',
        defaultInstructorId: '', defaultVenue: '', attendanceFolderId: '', videoFolderId: '' } as any,
      'system', ctx.now()
    ).id;
    const stSamba = ctx.db.styles.insert(
      { name: 'Samba', aliases: [], colorKey: 'yellow', defaultWeekday: 2, defaultStart: '20:00', defaultEnd: '22:00',
        defaultInstructorId: '', defaultVenue: '', attendanceFolderId: '', videoFolderId: '' } as any,
      'system', ctx.now()
    ).id;

    const noPhoto = ctx.db.instructors.insert({
      name: 'Haydrien Chin',
      contact: '012',
      photoUrl: '',
      styleIds: [stLatin]
    } as any, 'system', ctx.now());
    const withPhoto = ctx.db.instructors.insert({
      name: 'Haydrien Chin',
      contact: '',
      photoUrl: 'https://lh3.googleusercontent.com/d/portrait1',
      styleIds: [stSamba]
    } as any, 'system', ctx.now());

    const ev = seedEvent(ctx, {
      styleIds: [stLatin, stSamba],
      styleInstructors: { [stLatin]: [noPhoto.id], [stSamba]: [withPhoto.id] }
    });

    const res = deduplicateInstructors(ctx, 'system');

    expect(res).toEqual({ mergedGroups: 1, deactivatedIds: [noPhoto.id] });
    expect(ctx.db.instructors.get(noPhoto.id)!.active).toBe(false);
    const canonical = ctx.db.instructors.get(withPhoto.id)!;
    expect(canonical.active).toBe(true);
    expect(canonical.styleIds).toEqual([stSamba, stLatin]);
    expect(canonical.contact).toBe('012');
    expect(ctx.db.events.get(ev.id)!.styleInstructors).toEqual({ [stLatin]: [withPhoto.id], [stSamba]: [withPhoto.id] });
  });
});
