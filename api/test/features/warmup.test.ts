import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeCtx } from '../fakes/makeCtx';
import { seedEvent } from '../fixtures/events';
import { membersCacheKey } from '../../src/features/eventMembers';
import { warmCaches, reconcileMemberIndex } from '../../src/features/warmup';
import { FULL_HOUSE_CLOSED_MESSAGE } from '../../src/features/formGating';
import { EventItem } from '@umdsc/shared';

describe('warmCaches', () => {
  let ctx: ReturnType<typeof makeCtx>;
  let event: EventItem;

  beforeEach(() => {
    ctx = makeCtx();
    event = seedEvent(ctx, {
      name: 'OCT MONTHLY CLASS',
      styleIds: ['st_popping', 'st_hiphop'],
      members: [
        { matricKey: '22001111', fullName: 'Popper Ali', styleIds: ['st_popping'] },
        { matricKey: '22002222', fullName: 'Both Bob', styleIds: ['st_popping', 'st_hiphop'] }
      ]
    });
    for (const [matricKey, fullName] of [['22001111', 'Popper Ali'], ['22002222', 'Both Bob']]) {
      ctx.db.memberIndex.insert(
        { matricKey, nameKey: fullName.toLowerCase(), fullName, eventIds: [event.id], lastEventEnd: '2026-10-31' },
        'system',
        ctx.now()
      );
    }
  });

  it('pre-builds the members cache and one chunk per event style at the current data version', () => {
    warmCaches(ctx);

    const dv = Number(ctx.props.get('DATA_VERSION') || 1);
    expect(ctx.cache.get(membersCacheKey(ctx, event))).toBeTruthy();
    expect(ctx.cache.get(`boot:chunk:${event.id}:st_popping:${dv}`)).toBeTruthy();
    expect(ctx.cache.get(`boot:chunk:${event.id}:st_hiphop:${dv}`)).toBeTruthy();
  });

  it('backfills eventStyles for dancers indexed before it existed, and drops their cached copy', () => {
    ctx.cache.put('mi:22002222', JSON.stringify({ stale: true }), 600);

    const result = warmCaches(ctx);

    const bob = ctx.db.memberIndex.find(m => m.matricKey === '22002222')[0];
    expect([...bob.eventStyles![event.id]].sort()).toEqual(['st_hiphop', 'st_popping']);
    expect(ctx.cache.get('mi:22002222')).toBeNull();
    expect(result.backfilled).toBe(2);
  });

  it('does nothing the second time (no rewrite, no version bump)', () => {
    warmCaches(ctx);
    const before = ctx.db.memberIndex.find(m => m.matricKey === '22001111')[0].version;

    const again = warmCaches(ctx);

    expect(again.backfilled).toBe(0);
    expect(ctx.db.memberIndex.find(m => m.matricKey === '22001111')[0].version).toBe(before);
  });

  it('keeps warming other events when one event cannot be read', () => {
    const broken = seedEvent(ctx, { name: 'BROKEN EVENT', styleIds: ['st_popping'] });
    const open = ctx.drive.openSpreadsheet.bind(ctx.drive);
    vi.spyOn(ctx.drive, 'openSpreadsheet').mockImplementation((id: string) => {
      if (id === broken.membersSpreadsheetId) throw new Error('No access');
      return open(id);
    });

    const result = warmCaches(ctx);

    const dv = Number(ctx.props.get('DATA_VERSION') || 1);
    expect(ctx.cache.get(`boot:chunk:${event.id}:st_popping:${dv}`)).toBeTruthy();
    expect(result.errors).toBe(1);
  });

  it('warmCaches checks Google Form status every 10 min and bumps DATA_VERSION and warms chunks at bumped version', () => {
    const formId = 'warmup_form_test';
    const form = ctx.form.createForm(formId);

    ctx.db.events.update(event.id, event.version, {
      formId,
      formClosed: false,
      formClosedReason: 'none'
    }, 'test', ctx.now());

    ctx.props.set('DATA_VERSION', '1');

    // Admin closes form directly in Google Forms
    form.setAcceptingResponses(false);
    form.setCustomClosedFormMessage(FULL_HOUSE_CLOSED_MESSAGE);

    const result = warmCaches(ctx);

    expect(ctx.cache.get(`sync:formCheck:${event.id}`)).toBe('1');
    expect(Number(ctx.props.get('DATA_VERSION'))).toBe(2);

    const updated = ctx.db.events.get(event.id)!;
    expect(updated.formClosed).toBe(true);
    expect(updated.formClosedReason).toBe('capacity');

    // Chunks should be warmed at bumped dataVersion (2)
    expect(ctx.cache.get(`boot:chunk:${event.id}:st_popping:2`)).toBeTruthy();
    expect(ctx.cache.get(`boot:chunk:${event.id}:st_hiphop:2`)).toBeTruthy();
  });

  it('warmCaches respects sync:check key and skips source check when already checked within 60s', () => {
    const sourceSs = ctx.drive.createSpreadsheet('Source Sheet', 'root');
    const sourceTab = sourceSs.addSheet('Form Responses 1', [
      ['Timestamp', 'Full Name', 'Matric Number', 'Contact Number', 'Email', 'Classes'],
      ['2026-10-01', 'Popper Ali', '22001111', '0123456789', 'a@t.com', 'Popping']
    ]);

    ctx.db.events.update(event.id, event.version, {
      sourceSheetId: sourceSs.id,
      sourceTab: 'Form Responses 1',
      sourceRowCount: 2,
      sourceLastRowHash: 'dummy_hash',
      memberCount: 1
    }, 'test', ctx.now());

    // Mark sync:check:<eventId> as already checked (e.g. by events.autoSync)
    ctx.cache.put(`sync:check:${event.id}`, '1', 60);

    const getDisplayValuesSpy = vi.spyOn(sourceTab, 'getDisplayValues');

    warmCaches(ctx);

    // Since sync:check is cached, sourceTab.getDisplayValues should NOT be called
    expect(getDisplayValuesSpy).not.toHaveBeenCalled();

    // Now clear the cache and warm again: sourceTab.getDisplayValues SHOULD be called and sync:check set
    ctx.cache.remove(`sync:check:${event.id}`);
    warmCaches(ctx);

    expect(getDisplayValuesSpy).toHaveBeenCalled();
    expect(ctx.cache.get(`sync:check:${event.id}`)).toBe('1');
  });

  it('warmCaches deduplicates pre-existing duplicate active instructors, remaps references, and bumps DATA_VERSION', () => {
    ctx.props.set('DATA_VERSION', '1');
    const stPop = ctx.db.styles.insert(
      { name: 'Popping', aliases: [], colorKey: 'blue', defaultWeekday: 1, defaultStart: '20:00', defaultEnd: '22:00',
        defaultInstructorId: '', defaultVenue: '', attendanceFolderId: '', videoFolderId: '' } as any,
      'system', ctx.now()
    ).id;
    const stHip = ctx.db.styles.insert(
      { name: 'Hip Hop', aliases: [], colorKey: 'orange', defaultWeekday: 2, defaultStart: '20:00', defaultEnd: '22:00',
        defaultInstructorId: '', defaultVenue: '', attendanceFolderId: '', videoFolderId: '' } as any,
      'system', ctx.now()
    ).id;

    const dup1 = ctx.db.instructors.insert({ name: 'Haydrien Chin', contact: '012', styleIds: [stPop] } as any, 'system', ctx.now());
    const dup2 = ctx.db.instructors.insert({ name: 'haydrien  chin', contact: '', styleIds: [stHip] } as any, 'system', ctx.now());
    ctx.db.events.update(event.id, event.version, {
      styleInstructors: { st_popping: [dup1.id], st_hiphop: [dup2.id] }
    }, 'system', ctx.now());

    warmCaches(ctx);

    expect(Number(ctx.props.get('DATA_VERSION'))).toBe(2);
    expect(ctx.db.instructors.find(i => i.active)).toHaveLength(1);
    expect(ctx.db.instructors.get(dup1.id)!.styleIds).toEqual([stPop, stHip]);
    expect(ctx.db.instructors.get(dup2.id)!.active).toBe(false);
    expect(ctx.db.events.get(event.id)!.styleInstructors).toEqual({ st_popping: [dup1.id], st_hiphop: [dup1.id] });
    expect(ctx.cache.get(`boot:chunk:${event.id}:st_popping:2`)).toBeTruthy();
  });

  describe('reconcileMemberIndex', () => {
    it('merges duplicate/unnormalized MemberIndex rows, recovers missing events/styles, picks earliest non-dummy name, bumps DATA_VERSION, and is idempotent', () => {
      ctx.props.set('DATA_VERSION', '1');
      const ev1 = seedEvent(ctx, {
        name: 'OCT 2026 CLASS',
        startDate: '2026-10-01',
        endDate: '2026-10-31',
        styleIds: ['st_popping'],
        members: [
          { matricKey: '23005147', matricRaw: '23005147/1', fullName: 'Chan Da Hui', styleIds: ['st_popping'] }
        ]
      });
      const ev2 = seedEvent(ctx, {
        name: 'DEC 2026 CLASS',
        startDate: '2026-12-01',
        endDate: '2026-12-31',
        styleIds: ['st_hiphop'],
        members: [
          { matricKey: '23005147', matricRaw: '23005147', fullName: 'Da Hui', styleIds: ['st_hiphop'] }
        ]
      });

      // Seed split MemberIndex rows: unnormalized 23005147/1 with ev1, and 23005147 with wrong name and missing ev2!
      const dupRow = ctx.db.memberIndex.insert(
        {
          id: 'M-23005147/1',
          matricKey: '23005147/1',
          nameKey: 'chan da hui',
          fullName: 'Chan Da Hui',
          eventIds: [ev1.id],
          eventStyles: { [ev1.id]: ['st_popping'] },
          lastEventEnd: '2026-10-31'
        },
        'system',
        ctx.now()
      );
      const primaryRow = ctx.db.memberIndex.insert(
        {
          id: 'M-23005147',
          matricKey: '23005147',
          nameKey: 'da hui',
          fullName: 'Da Hui',
          eventIds: [ev1.id],
          eventStyles: {},
          lastEventEnd: '2026-10-31'
        },
        'system',
        ctx.now()
      );

      ctx.cache.put('mi:23005147', '{"stale":1}', 600);
      ctx.cache.put('mi:23005147/1', '{"stale":2}', 600);
      ctx.cache.put('prof:23005147', '{"stale":3}', 600);
      ctx.cache.put('prof:23005147/1', '{"stale":4}', 600);

      warmCaches(ctx);

      const activeRows = ctx.db.memberIndex.find(m => m.active && m.matricKey.startsWith('23005147'));
      expect(activeRows).toHaveLength(1);
      const merged = activeRows[0];
      expect(merged.id).toBe(primaryRow.id);
      expect(merged.matricKey).toBe('23005147');
      expect(merged.fullName).toBe('Chan Da Hui');
      expect(merged.nameKey).toBe('chan da hui');
      expect(merged.eventIds.sort()).toEqual([ev1.id, ev2.id].sort());
      expect(merged.eventStyles?.[ev1.id]).toEqual(['st_popping']);
      expect(merged.eventStyles?.[ev2.id]).toEqual(['st_hiphop']);
      expect(merged.lastEventEnd).toBe('2026-12-31');

      expect(ctx.db.memberIndex.get(dupRow.id)!.active).toBe(false);
      expect(Number(ctx.props.get('DATA_VERSION'))).toBe(2);
      expect(ctx.cache.get(`boot:chunk:${ev2.id}:st_hiphop:2`)).toBeTruthy();

      expect(ctx.cache.get('mi:23005147')).toBeNull();
      expect(ctx.cache.get('mi:23005147/1')).toBeNull();
      expect(ctx.cache.get('prof:23005147')).toBeNull();
      expect(ctx.cache.get('prof:23005147/1')).toBeNull();

      // Second run must be 100% idempotent (zero writes, zero version bumps)
      const versionBefore = ctx.db.memberIndex.get(merged.id)!.version;
      const secondReconcile = reconcileMemberIndex(ctx);
      expect(secondReconcile).toEqual({ mergedGroups: 0, healedEvents: 0, normalizedKeys: 0 });
      warmCaches(ctx);
      expect(ctx.db.memberIndex.get(merged.id)!.version).toBe(versionBefore);
      expect(Number(ctx.props.get('DATA_VERSION'))).toBe(2);
    });

    it('preserves prior explicit admin/self-edit fullName on a single clean MemberIndex row', () => {
      const ev1 = seedEvent(ctx, {
        name: 'NOV CLEAN',
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        styleIds: ['st_popping'],
        members: [
          { matricKey: '23009001', fullName: 'Original Name', styleIds: ['st_popping'] }
        ]
      });
      const editedRow = ctx.db.memberIndex.insert(
        {
          id: 'M-23009001',
          matricKey: '23009001',
          nameKey: 'chan da hui edited',
          fullName: 'Chan Da Hui Edited',
          eventIds: [ev1.id],
          eventStyles: { [ev1.id]: ['st_popping'] },
          lastEventEnd: '2026-11-30'
        },
        'admin1',
        ctx.now()
      );

      const res = reconcileMemberIndex(ctx);
      expect(res).toEqual({ mergedGroups: 0, healedEvents: 0, normalizedKeys: 0 });
      const after = ctx.db.memberIndex.get(editedRow.id)!;
      expect(after.fullName).toBe('Chan Da Hui Edited');
      expect(after.version).toBe(editedRow.version);
    });

    it('heals a dancer missing from MemberIndex, normalizes an unnormalized key, and ignores dummy names', () => {
      const evDummy = seedEvent(ctx, {
        name: 'SEP DUMMY',
        startDate: '2026-09-01',
        endDate: '2026-09-30',
        styleIds: ['st_popping'],
        members: [
          { matricKey: '23007001', fullName: 'testing 1', styleIds: ['st_popping'] }
        ]
      });
      const evReal = seedEvent(ctx, {
        name: 'NOV REAL',
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        styleIds: ['st_hiphop'],
        members: [
          { matricKey: '23007001', fullName: 'Real Dancer', styleIds: ['st_hiphop'] },
          { matricKey: '23008001', fullName: 'Missing From Index', styleIds: ['st_hiphop'] }
        ]
      });

      // Unnormalized single row with dummy name and missing evReal
      ctx.db.memberIndex.insert(
        {
          id: 'mi_legacy_7001',
          matricKey: '23007001/1',
          nameKey: 'testing 1',
          fullName: 'testing 1',
          eventIds: [evDummy.id],
          eventStyles: { [evDummy.id]: ['st_popping'] },
          lastEventEnd: '2026-09-30'
        },
        'system',
        ctx.now()
      );

      const res = reconcileMemberIndex(ctx);
      expect(res.normalizedKeys).toBe(1);
      expect(res.healedEvents).toBe(2); // evReal for 23007001 + evReal for 23008001

      const healed7001 = ctx.db.memberIndex.find(m => m.active && m.matricKey === '23007001')[0];
      expect(healed7001).toBeTruthy();
      expect(healed7001.fullName).toBe('Real Dancer');
      expect(healed7001.eventIds.sort()).toEqual([evDummy.id, evReal.id].sort());
      expect(healed7001.eventStyles?.[evDummy.id]).toEqual(['st_popping']);
      expect(healed7001.eventStyles?.[evReal.id]).toEqual(['st_hiphop']);

      const healed8001 = ctx.db.memberIndex.find(m => m.active && m.matricKey === '23008001')[0];
      expect(healed8001).toBeTruthy();
      expect(healed8001.id).toBe('M-23008001');
      expect(healed8001.fullName).toBe('Missing From Index');
      expect(healed8001.eventIds).toEqual([evReal.id]);
      expect(healed8001.eventStyles?.[evReal.id]).toEqual(['st_hiphop']);
    });
  });
});
