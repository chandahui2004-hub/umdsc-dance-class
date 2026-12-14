import { describe, it, expect, beforeEach } from 'vitest';
import crypto from 'node:crypto';
import { handleRequest, registerRoutes } from '../../src/router';
import { makeCtx } from '../fakes/makeCtx';
import { FakeSheet, FakeSpreadsheet } from '../fakes/fakeSheets';
import { Hmac, signToken } from '../../src/security/tokens';
import { getMemberRoutes } from '../../src/features/members';
import { getEventRoutes } from '../../src/features/events';
import { getAttendanceRoutes } from '../../src/features/attendance';
import { readEventMembers, dancerStylesInEvent } from '../../src/features/eventMembers';
import { importEventMembers } from '../../src/features/eventImport';
import { FULL_HOUSE_CLOSED_MESSAGE } from '../../src/features/formGating';
import { seedEvent, seedSourceSheet } from '../fixtures/events';
import {
  DancerDirectoryEntry,
  DancerProfileLookup,
  EventItem
} from '@umdsc/shared';

const nodeHmac: Hmac = (key: string, message: string) => {
  return new Uint8Array(crypto.createHmac('sha256', key).update(message).digest());
};

const secrets = {
  tokenSecret: 'test_secret_key_123456789012345678901234567890',
  hmac: nodeHmac
};

describe('Feature: Members (features/members)', () => {
  let ctx: ReturnType<typeof makeCtx>;
  let adminToken: string;
  let event: EventItem;

  function call(action: string, payload: any) {
    return handleRequest({ action, token: adminToken, payload }, ctx, secrets);
  }

  beforeEach(() => {
    ctx = makeCtx();
    registerRoutes(getMemberRoutes());
    adminToken = signToken(
      {
        sub: 'admin1', role: 'admin', name: 'Admin', exp: Math.floor(ctx.now().getTime() / 1000) + 3600, pv: 1,
        perms: { 'members.view': '*', 'members.import': '*' }
      },
      secrets.tokenSecret,
      secrets.hmac
    );
    ctx.props.set('ATTENDANCE_MASTER_FOLDER_ID', 'fld_att_master');
    ctx.db.settings.insert({ key: 'defaultAttendanceFolderId', value: 'fld_att_master' }, 'seed', ctx.now());
    const sourceSheetId = seedSourceSheet(ctx, [
      ['Timestamp', 'Full Name', 'Matric', 'Phone', 'Class'],
      ['2026-10-01 10:00:00', 'Popper One', '22001111', '0123456789', 'Popping'],
      ['2026-10-01 10:05:00', 'Hopper Two', '22002222', '0123456788', 'Hip Hop']
    ]);
    event = seedEvent(ctx, {
      sourceSheetId,
      sourceTab: 'Form Responses 1',
      styleIds: ['st_popping', 'st_hiphop'],
      members: [
        { matricKey: '22001111', fullName: 'Popper One', contact: '0123456789', styleIds: ['st_popping'], sourceTimestamp: '2026-10-01 10:00:00' },
        { matricKey: '22002222', fullName: 'Hopper Two', styleIds: ['st_hiphop'] }
      ]
    });
    ctx.db.memberIndex.insert(
      { matricKey: '22001111', nameKey: 'popper one', fullName: 'Popper One', eventIds: [event.id], lastEventEnd: '2026-10-31' },
      'system',
      ctx.now()
    );
  });

  it('members.list returns the event members, optionally filtered by style', () => {
    const all = call('members.list', { eventId: event.id });
    expect(all.ok && (all.data as any[]).map(m => m.fullName)).toEqual(['Popper One', 'Hopper Two']);

    const popping = call('members.list', { eventId: event.id, styleId: 'st_popping' });
    expect(popping.ok && (popping.data as any[]).map(m => m.matricKey)).toEqual(['22001111']);
  });

  it('members.list keeps other events separate', () => {
    const other = seedEvent(ctx, { members: [{ matricKey: '22009999', fullName: 'Other Dancer' }] });
    const res = call('members.list', { eventId: other.id });
    expect(res.ok && (res.data as any[]).map(m => m.fullName)).toEqual(['Other Dancer']);
  });

  it('members.list for an unknown event → NOT_FOUND', () => {
    const res = call('members.list', { eventId: 'evt_missing' });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('NOT_FOUND');
  });

  it('old import and edit actions no longer exist (edits go through the form sheet: members.edit)', () => {
    for (const action of ['members.previewImport', 'members.confirmImport', 'members.resync', 'members.autoSync', 'members.importedMonths', 'members.update']) {
      const res = call(action, { month: '2026-10' });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.message).toContain('Unknown action');
    }
  });

  describe('members.selfEdit', () => {
    it('allows a dancer to update their own name and matric, updating form, index, and token', () => {
      const dancerToken = signToken(
        {
          sub: 'M-22001111', role: 'dancer', name: 'Popper One', exp: Math.floor(ctx.now().getTime() / 1000) + 3600, pv: 1,
          perms: { 'calendar.view': '*' }
        },
        secrets.tokenSecret,
        secrets.hmac
      );

      const res = handleRequest(
        {
          action: 'members.selfEdit',
          token: dancerToken,
          payload: { fullName: 'Popper Master', matric: '22008888' }
        },
        ctx,
        secrets
      );

      expect(res.ok).toBe(true);
      if (res.ok) {
        const data = res.data as any;
        expect(data.token).toBeTruthy();
        expect(data.claims.sub).toBe('M-22008888');
        expect(data.claims.name).toBe('Popper Master');

        // Verify MemberIndex updated
        const updatedIndex = ctx.db.memberIndex.find(m => m.matricKey === '22008888')[0];
        expect(updatedIndex).toBeTruthy();
        expect(updatedIndex.fullName).toBe('Popper Master');

        // Verify old index entry no longer maps to this event or is moved
        const oldIndex = ctx.db.memberIndex.find(m => m.matricKey === '22001111')[0];
        expect(oldIndex?.eventIds.includes(event.id)).toBeFalsy();

        // Verify admin mode (members.list) sees the updated dancer name and matric
        const adminList = handleRequest(
          { action: 'members.list', token: adminToken, payload: { eventId: event.id } },
          ctx,
          secrets
        );
        expect(adminList.ok).toBe(true);
        if (adminList.ok) {
          const members = adminList.data as any[];
          const newMember = members.find(m => m.matricKey === '22008888');
          expect(newMember).toBeTruthy();
          expect(newMember.fullName).toBe('Popper Master');
          const oldMember = members.find(m => m.matricKey === '22001111');
          expect(oldMember).toBeFalsy();
        }
      }
    });

    it('rejects taking a matric number already belonging to another dancer', () => {
      ctx.db.memberIndex.insert(
        { matricKey: '22002222', nameKey: 'hopper two', fullName: 'Hopper Two', eventIds: [event.id], lastEventEnd: '2026-10-31' },
        'system',
        ctx.now()
      );

      const dancerToken = signToken(
        {
          sub: 'M-22001111', role: 'dancer', name: 'Popper One', exp: Math.floor(ctx.now().getTime() / 1000) + 3600, pv: 1,
          perms: { 'calendar.view': '*' }
        },
        secrets.tokenSecret,
        secrets.hmac
      );

      const res = handleRequest(
        {
          action: 'members.selfEdit',
          token: dancerToken,
          payload: { matric: '22002222' }
        },
        ctx,
        secrets
      );

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe('VALIDATION');
        expect(res.error.message).toContain('already belongs to');
      }
    });

    it('rejects empty name', () => {
      const dancerToken = signToken(
        {
          sub: 'M-22001111', role: 'dancer', name: 'Popper One', exp: Math.floor(ctx.now().getTime() / 1000) + 3600, pv: 1,
          perms: { 'calendar.view': '*' }
        },
        secrets.tokenSecret,
        secrets.hmac
      );

      const res = handleRequest(
        {
          action: 'members.selfEdit',
          token: dancerToken,
          payload: { fullName: '   ' }
        },
        ctx,
        secrets
      );

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe('VALIDATION');
        expect(res.error.message).toContain('Name cannot be empty');
      }
    });

    it('refuses with LINK_NO_ACCESS and changes nothing when the form sheet cannot be written', () => {
      const formSheet = ctx.drive.openSpreadsheet(event.sourceSheetId!).sheet('Form Responses 1')!;
      formSheet.setValues = () => {
        throw new Error('You do not have permission to edit this sheet');
      };

      const dancerToken = signToken(
        {
          sub: 'M-22001111', role: 'dancer', name: 'Popper One', exp: Math.floor(ctx.now().getTime() / 1000) + 3600, pv: 1,
          perms: { 'calendar.view': '*' }
        },
        secrets.tokenSecret,
        secrets.hmac
      );

      const res = handleRequest(
        { action: 'members.selfEdit', token: dancerToken, payload: { fullName: 'Popper Master', matric: '22008888' } },
        ctx,
        secrets
      );

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe('LINK_NO_ACCESS');
        expect(res.error.message).toContain(ctx.clubEmail);
      }
      // No second sign-in entry was created, and the original one is untouched
      expect(ctx.db.memberIndex.find(m => m.matricKey === '22008888' && m.active)).toHaveLength(0);
      const original = ctx.db.memberIndex.find(m => m.matricKey === '22001111' && m.active)[0];
      expect(original.fullName).toBe('Popper One');
      expect(original.eventIds).toContain(event.id);
    });
  });

  describe('admin dancer & class CRUD (members.add, members.edit with styleIds, members.remove)', () => {
    const HEADERS = ['Timestamp', 'Full Name', 'Matric Number', 'Contact Number', 'Email', 'Classes'];
    let multiEvent: EventItem;
    let multiSourceId: string;
    let popSessionId: string;
    let hhSessionId: string;

    function addStyle(id: string, name: string, aliases: string[]) {
      ctx.db.styles.insert(
        {
          id,
          name,
          aliases,
          colorKey: 'cyan',
          defaultWeekday: null,
          defaultStart: '20:00',
          defaultEnd: '22:00',
          defaultInstructorId: '',
          defaultVenue: '',
          attendanceFolderId: '',
          videoFolderId: ''
        } as any,
        'system',
        ctx.now()
      );
    }

    const sourceTab = (id: string) =>
      (ctx.drive.openSpreadsheet(id) as FakeSpreadsheet).sheet('Form Responses 1') as FakeSheet;

    const attendanceSheet = (ev: EventItem, styleId: string) => {
      const rec = ctx.db.attendanceSheets.find(a => a.eventId === ev.id && a.styleId === styleId && a.active)[0];
      return (ctx.drive.openSpreadsheet(rec.spreadsheetId) as FakeSpreadsheet).sheet('Attendance') as FakeSheet;
    };

    beforeEach(() => {
      ctx = makeCtx();
      ctx.props.set('SYSTEM_SPREADSHEET_ID', 'test_system_ss');
      registerRoutes(getMemberRoutes());
      registerRoutes(getEventRoutes());
      registerRoutes(getAttendanceRoutes());
      adminToken = signToken(
        {
          sub: 'admin1',
          role: 'admin',
          name: 'Admin',
          exp: Math.floor(ctx.now().getTime() / 1000) + 3600,
          pv: 1,
          perms: { 'members.view': '*', 'members.import': '*', 'attendance.view.all': '*' }
        },
        secrets.tokenSecret,
        secrets.hmac
      );
      const master = ctx.drive.createFolder('root', 'Attendance');
      ctx.db.settings.insert({ key: 'defaultAttendanceFolderId', value: master }, 'seed', ctx.now());
      addStyle('st_popping', 'Popping', ['popping']);
      addStyle('st_hiphop', 'Hip Hop', ['hip hop', 'hiphop']);
      addStyle('st_locking', 'Locking', ['locking']);

      multiSourceId = seedSourceSheet(ctx, [
        HEADERS,
        ['2026-10-01 10:00:00', 'Alice Tan', '22001111', '0123456789', 'alice@test.com', 'Popping']
      ]);
      const created = call('events.create', {
        name: 'OCT CRUD EVENT',
        type: 'monthly',
        startDate: '2026-10-01',
        endDate: '2026-10-31',
        sheetUrl: `https://docs.google.com/spreadsheets/d/${multiSourceId}/edit`,
        columnMap: { fullName: 1, matric: 2, contact: 3, email: 4, gender: null, nationality: null },
        classIndex: 5,
        styleIds: ['st_popping', 'st_hiphop'],
        styleFormLabels: { st_popping: 'Popping (RM60)', st_hiphop: 'Hip Hop (RM60)' },
        sessions: [
          { styleId: 'st_popping', seq: 1, date: '2026-10-06', start: '20:00', end: '22:00' },
          { styleId: 'st_hiphop', seq: 1, date: '2026-10-08', start: '20:00', end: '22:00' }
        ]
      });
      expect(created.ok, JSON.stringify(created)).toBe(true);
      multiEvent = (created.data as any).event;
      popSessionId = ctx.db.sessions.find(s => s.eventId === multiEvent.id && s.styleId === 'st_popping')[0].id;
      hhSessionId = ctx.db.sessions.find(s => s.eventId === multiEvent.id && s.styleId === 'st_hiphop')[0].id;
      ctx.mail.reset();
    });

    describe('members.add', () => {
      it('adds a new dancer to the response sheet, syncs Members/Attendance/MemberIndex, and sends confirmation email', () => {
        const res = call('members.add', {
          eventId: multiEvent.id,
          fullName: 'Bala Kumar',
          matricRaw: '22002222',
          contact: '0198765432',
          email: 'bala@test.com',
          gender: 'Male',
          nationality: 'Malaysian',
          styleIds: ['st_popping', 'st_hiphop']
        });

        expect(res.ok, JSON.stringify(res)).toBe(true);
        if (res.ok) {
          expect((res.data as any).memberId).toBe('M-22002222');
          expect((res.data as any).result.added).toBe(1);
        }

        // Response sheet got the new row with styleFormLabels formatted and Gender/Nationality headers appended
        const srcRows = sourceTab(multiSourceId).getDisplayValues();
        expect(srcRows[0]).toContain('Gender');
        expect(srcRows[0]).toContain('Nationality');
        const balaRow = srcRows[2];
        expect(balaRow[1]).toBe('Bala Kumar');
        expect(balaRow[2]).toBe('22002222');
        expect(balaRow[5]).toBe('Popping (RM60), Hip Hop (RM60)');

        // Synced to Members & both Attendance sheets
        const members = readEventMembers(ctx, ctx.db.events.get(multiEvent.id)!);
        const bala = members.find(m => m.matricKey === '22002222')!;
        expect(bala).toBeTruthy();
        expect(bala.styleIds.sort()).toEqual(['st_hiphop', 'st_popping']);
        expect(bala.gender).toBe('Male');
        expect(bala.nationality).toBe('Malaysian');

        expect(attendanceSheet(multiEvent, 'st_popping').getDisplayValues().slice(2).map(r => r[0])).toContain('M-22002222');
        expect(attendanceSheet(multiEvent, 'st_hiphop').getDisplayValues().slice(2).map(r => r[0])).toContain('M-22002222');

        // MemberIndex updated
        const mi = ctx.db.memberIndex.find(m => m.matricKey === '22002222' && m.active)[0];
        expect(mi.eventIds).toContain(multiEvent.id);
        expect(mi.eventStyles?.[multiEvent.id].sort()).toEqual(['st_hiphop', 'st_popping']);

        // Confirmation email sent
        const confirm = ctx.mail.sent.find(m => m.to === 'bala@test.com');
        expect(confirm).toBeTruthy();
        expect(confirm!.subject).toContain('[UMDSC] Registration Confirmed');
      });

      it('allows admin slot override when a single-style class is full and keeps the Google Form closed', () => {
        const singleSourceId = seedSourceSheet(ctx, [
          ['Timestamp', 'Full Name', 'Matric Number', 'Contact Number', 'Email'],
          ...Array.from({ length: 20 }, (_, idx) => [
            '2026-10-01 10:00:00',
            `Dancer ${idx + 1}`,
            `2300${String(idx + 1).padStart(4, '0')}`,
            '0123456789',
            `d${idx + 1}@test.com`
          ])
        ]);
        const formId = 'single_full_form';
        const form = ctx.form.createForm(formId);
        form.addQuestion({ id: 'q1', title: 'Full Name', choices: [], helpText: '' });
        ctx.form.setLinkedForm(singleSourceId, `https://docs.google.com/forms/d/${formId}/edit`);

        const evRes = call('events.create', {
          name: 'SINGLE FULL EVENT',
          type: 'monthly',
          startDate: '2026-10-01',
          endDate: '2026-10-31',
          sheetUrl: `https://docs.google.com/spreadsheets/d/${singleSourceId}/edit`,
          formUrl: `https://docs.google.com/forms/d/${formId}/edit`,
          columnMap: { fullName: 1, matric: 2, contact: 3, email: 4, gender: null, nationality: null },
          classIndex: -1,
          styleIds: ['st_popping'],
          styleSlots: { st_popping: 20 },
          sessions: []
        });
        expect(evRes.ok).toBe(true);
        const fullEv = (evRes.data as any).event as EventItem;

        // Trigger initial gating -> 20/20 closes form
        expect(ctx.db.events.get(fullEv.id)!.formClosed).toBe(true);
        expect(form.isAcceptingResponses()).toBe(false);

        // Admin overrides and adds 21st dancer
        ctx.mail.reset();
        const addRes = call('members.add', {
          eventId: fullEv.id,
          fullName: 'Twenty First',
          matricRaw: '23009999',
          contact: '0129998888',
          email: 'd21@test.com',
          styleIds: ['st_popping']
        });

        expect(addRes.ok, JSON.stringify(addRes)).toBe(true);
        const refreshed = ctx.db.events.get(fullEv.id)!;
        expect(refreshed.memberCount).toBe(21);
        expect(refreshed.formClosed).toBe(true);
        expect(refreshed.formClosedReason).toBe('capacity');
        expect(form.isAcceptingResponses()).toBe(false);
        expect(form.getCustomClosedFormMessage()).toBe(FULL_HOUSE_CLOSED_MESSAGE);
        expect(ctx.mail.sent.some(m => m.to === 'd21@test.com' && m.subject.includes('Registration Confirmed'))).toBe(true);
      });

      it('keeps full style choice closed on multi-style Google Form during admin override', () => {
        const formId = 'multi_override_form';
        const form = ctx.form.createForm(formId);
        form.addQuestion({
          id: 'q_cls',
          title: 'Dance Class',
          choices: ['Popping (RM60)', 'Hip Hop (RM60)'],
          helpText: ''
        });
        ctx.form.setLinkedForm(multiSourceId, `https://docs.google.com/forms/d/${formId}/edit`);

        // Cap Popping at 1 (Alice is already in Popping -> 1/1 full!)
        const ev = ctx.db.events.get(multiEvent.id)!;
        call('events.update', {
          id: ev.id,
          version: ev.version,
          formUrl: `https://docs.google.com/forms/d/${formId}/edit`,
          styleSlots: { st_popping: 1, st_hiphop: 10 }
        });
        expect(form.getStyleQuestion()!.choices).toEqual(['Hip Hop (RM60)']);

        // Admin overrides and adds a 2nd dancer into full Popping
        const addRes = call('members.add', {
          eventId: multiEvent.id,
          fullName: 'Override Dancer',
          matricRaw: '22007777',
          styleIds: ['st_popping']
        });

        expect(addRes.ok).toBe(true);
        expect(ctx.db.events.get(multiEvent.id)!.memberCount).toBe(2);
        // Popping stays removed from Google Form choices!
        expect(form.getStyleQuestion()!.choices).toEqual(['Hip Hop (RM60)']);
      });

      it('rejects duplicate matric in the same event, and auto-merges a returning matric from another event under canonical name', () => {
        const dupInEvent = call('members.add', {
          eventId: multiEvent.id,
          fullName: 'Alice Clone',
          matricRaw: '22001111',
          styleIds: ['st_hiphop']
        });
        expect(dupInEvent.ok).toBe(false);
        if (!dupInEvent.ok) {
          expect(dupInEvent.error.code).toBe('VALIDATION');
          expect(dupInEvent.error.message).toContain('already registered');
        }

        ctx.db.memberIndex.insert(
          {
            matricKey: '22008888',
            nameKey: 'someone else',
            fullName: 'Someone Else',
            eventIds: ['evt_other'],
            lastEventEnd: '2026-11-30'
          },
          'system',
          ctx.now()
        );
        const returningRes = call('members.add', {
          eventId: multiEvent.id,
          fullName: 'Different Name',
          matricRaw: '22008888',
          styleIds: ['st_hiphop']
        });
        expect(returningRes.ok, JSON.stringify(returningRes)).toBe(true);
        const added = readEventMembers(ctx, ctx.db.events.get(multiEvent.id)!).find(m => m.matricKey === '22008888');
        expect(added?.fullName).toBe('Someone Else');
      });

      it('rejects invalid styleIds, empty name, or invalid matric', () => {
        const emptyName = call('members.add', { eventId: multiEvent.id, fullName: '  ', matricRaw: '22003333', styleIds: ['st_popping'] });
        expect(emptyName.ok).toBe(false);
        if (!emptyName.ok) expect(emptyName.error.message).toContain('Name cannot be empty');

        const badMatric = call('members.add', { eventId: multiEvent.id, fullName: 'Bob', matricRaw: '12', styleIds: ['st_popping'] });
        expect(badMatric.ok).toBe(false);
        if (!badMatric.ok) expect(badMatric.error.message).toContain('valid matric');

        const noStyle = call('members.add', { eventId: multiEvent.id, fullName: 'Bob', matricRaw: '22003333', styleIds: [] });
        expect(noStyle.ok).toBe(false);
        if (!noStyle.ok) expect(noStyle.error.message).toContain('Select at least one');

        const foreignStyle = call('members.add', { eventId: multiEvent.id, fullName: 'Bob', matricRaw: '22003333', styleIds: ['st_locking'] });
        expect(foreignStyle.ok).toBe(false);
        if (!foreignStyle.ok) expect(foreignStyle.error.message).toContain('not part of this event');
      });

      it('initializes default headers on an empty sheet and appends Dance Class column when classIndex < 0 for multi-style events', () => {
        const emptySrcId = seedSourceSheet(ctx, []);
        const ev = seedEvent(ctx, {
          name: 'EMPTY SOURCE MULTI',
          sourceSheetId: emptySrcId,
          sourceTab: 'Form Responses 1',
          classIndex: -1,
          styleIds: ['st_popping', 'st_hiphop']
        });

        const res = call('members.add', {
          eventId: ev.id,
          fullName: 'Fresh Dancer',
          matricRaw: '23001234',
          contact: '0123456789',
          email: 'fresh@test.com',
          styleIds: ['st_hiphop']
        });

        expect(res.ok, JSON.stringify(res)).toBe(true);
        const rows = sourceTab(emptySrcId).getDisplayValues();
        expect(rows[0]).toEqual(['Timestamp', 'Full Name', 'Matric Number', 'Contact Number', 'Email', 'Gender', 'Nationality', 'Dance Class']);
        expect(rows[1][1]).toBe('Fresh Dancer');
        expect(rows[1][7]).toBe('Hip Hop');
        expect(ctx.db.events.get(ev.id)!.classIndex).toBe(7);
        const members = readEventMembers(ctx, ctx.db.events.get(ev.id)!);
        expect(members.map(m => m.styleIds)).toEqual([['st_hiphop']]);
      });

      it('adds dancer to single-style event without a class column without creating a Dance Class column', () => {
        const singleSrcId = seedSourceSheet(ctx, [
          ['Timestamp', 'Full Name', 'Matric Number', 'Contact Number', 'Email'],
          ['2026-10-01 10:00:00', 'First', '23001111', '0123456789', 'first@test.com']
        ]);
        const ev = seedEvent(ctx, {
          name: 'SINGLE NO CLASS COL',
          sourceSheetId: singleSrcId,
          sourceTab: 'Form Responses 1',
          classIndex: -1,
          styleIds: ['st_popping']
        });

        const res = call('members.add', {
          eventId: ev.id,
          fullName: 'Second',
          matricRaw: '23002222',
          contact: '0123456788',
          email: 'second@test.com'
        });
        expect(res.ok, JSON.stringify(res)).toBe(true);
        expect(sourceTab(singleSrcId).getDisplayValues()[0]).toEqual(['Timestamp', 'Full Name', 'Matric Number', 'Contact Number', 'Email']);
        expect(ctx.db.events.get(ev.id)!.classIndex).toBe(-1);
        const members = readEventMembers(ctx, ctx.db.events.get(ev.id)!);
        expect(members.find(m => m.matricKey === '23002222')?.styleIds).toEqual(['st_popping']);
      });
    });

    describe('members.edit with styleIds', () => {
      it('switches a dancer from Popping to Hip Hop, clears Popping attendance (even with ticks), adds to Hip Hop, and updates MemberIndex', () => {
        // Tick Alice present in Popping
        const popSheet = attendanceSheet(multiEvent, 'st_popping');
        const popHeader = popSheet.getDisplayValues()[0];
        const sesCol = popHeader.indexOf(popSessionId);
        const aliceRow = popSheet.getDisplayValues().findIndex(r => r[0] === 'M-22001111');
        popSheet.setValues(aliceRow + 1, sesCol + 1, [['/']]);

        const res = call('members.edit', {
          eventId: multiEvent.id,
          memberId: 'M-22001111',
          styleIds: ['st_hiphop']
        });
        expect(res.ok, JSON.stringify(res)).toBe(true);

        // Response sheet updated using styleFormLabels
        expect(sourceTab(multiSourceId).getDisplayValues()[1][5]).toBe('Hip Hop (RM60)');

        // Popping Attendance sheet cleared of Alice (despite '/' tick)
        expect(popSheet.getDisplayValues().slice(2).filter(r => r[0])).toEqual([]);

        // Hip Hop Attendance sheet now has Alice
        const hhRows = attendanceSheet(multiEvent, 'st_hiphop').getDisplayValues().slice(2).filter(r => r[0]);
        expect(hhRows.map(r => r[0])).toEqual(['M-22001111']);

        // attendance.get reflects the change
        const popGrid = call('attendance.get', { eventId: multiEvent.id, styleId: 'st_popping' });
        expect(popGrid.ok && (popGrid.data as any).members).toEqual([]);
        const hhGrid = call('attendance.get', { eventId: multiEvent.id, styleId: 'st_hiphop' });
        expect(hhGrid.ok && (hhGrid.data as any).members.map((m: any) => m.memberId)).toEqual(['M-22001111']);

        // MemberIndex.eventStyles updated
        const mi = ctx.db.memberIndex.find(m => m.matricKey === '22001111' && m.active)[0];
        expect(mi.eventStyles?.[multiEvent.id]).toEqual(['st_hiphop']);
      });

      it('clears duplicate response rows when dropping a style so buildMembers does not re-union the dropped style', () => {
        // Alice submits a 2nd form response adding Hip Hop
        sourceTab(multiSourceId).appendRows([
          ['2026-10-05 12:00:00', 'Alice Tan', '22001111', '0123456789', 'alice@test.com', 'Hip Hop']
        ]);
        importEventMembers(ctx, ctx.db.events.get(multiEvent.id)!, { full: true });
        expect(readEventMembers(ctx, ctx.db.events.get(multiEvent.id)!)[0].styleIds.sort()).toEqual(['st_hiphop', 'st_popping']);

        // Admin drops Popping, keeping only Hip Hop
        const res = call('members.edit', {
          eventId: multiEvent.id,
          memberId: 'M-22001111',
          fullName: 'Alice Tan Updated',
          styleIds: ['st_hiphop']
        });
        expect(res.ok, JSON.stringify(res)).toBe(true);

        // Primary row updated and duplicate row cleared
        const rows = sourceTab(multiSourceId).getDisplayValues();
        const nonEmptyDataRows = rows.slice(1).filter(r => r.some(c => c.trim() !== ''));
        expect(nonEmptyDataRows).toHaveLength(1);
        expect(nonEmptyDataRows[0][1]).toBe('Alice Tan Updated');
        expect(nonEmptyDataRows[0][5]).toBe('Hip Hop (RM60)');

        const aliceAfter = readEventMembers(ctx, ctx.db.events.get(multiEvent.id)!)[0];
        expect(aliceAfter.styleIds).toEqual(['st_hiphop']);
        expect(aliceAfter.fullName).toBe('Alice Tan Updated');
      });

      it('preserves newest non-empty unedited fields when consolidating duplicate response rows', () => {
        // Alice submits a 2nd response with a newer phone number and blank email
        sourceTab(multiSourceId).appendRows([
          ['2026-10-05 12:00:00', 'Alice Tan', '22001111', '0199998888', '', 'Hip Hop']
        ]);
        importEventMembers(ctx, ctx.db.events.get(multiEvent.id)!, { full: true });

        const res = call('members.edit', {
          eventId: multiEvent.id,
          memberId: 'M-22001111',
          styleIds: ['st_hiphop']
        });
        expect(res.ok, JSON.stringify(res)).toBe(true);

        const nonEmptyDataRows = sourceTab(multiSourceId)
          .getDisplayValues()
          .slice(1)
          .filter(r => r.some(c => c.trim() !== ''));
        expect(nonEmptyDataRows).toHaveLength(1);
        expect(nonEmptyDataRows[0][3]).toBe('0199998888');
        expect(nonEmptyDataRows[0][4]).toBe('alice@test.com');

        const aliceAfter = readEventMembers(ctx, ctx.db.events.get(multiEvent.id)!)[0];
        expect(aliceAfter.contact).toBe('0199998888');
        expect(aliceAfter.email).toBe('alice@test.com');
      });

      it('removes the dancer completely when styleIds is passed as []', () => {
        const res = call('members.edit', {
          eventId: multiEvent.id,
          memberId: 'M-22001111',
          styleIds: []
        });
        expect(res.ok, JSON.stringify(res)).toBe(true);
        if (res.ok) {
          expect((res.data as any).removed).toBe(true);
        }
        expect(readEventMembers(ctx, ctx.db.events.get(multiEvent.id)!)).toEqual([]);
        expect(attendanceSheet(multiEvent, 'st_popping').getDisplayValues().slice(2).filter(r => r[0])).toEqual([]);
        const mi = ctx.db.memberIndex.find(m => m.matricKey === '22001111')[0];
        expect(mi.active).toBe(false);
        expect(mi.eventIds).toEqual([]);
      });
    });

    describe('members.remove', () => {
      it('removes all response rows, purges Members and Attendance (even with ticks), and deactivates MemberIndex when 0 events remain', () => {
        // Add duplicate row and an attendance tick
        sourceTab(multiSourceId).appendRows([
          ['2026-10-05 12:00:00', 'Alice Tan', '22001111', '0123456789', 'alice@test.com', 'Hip Hop']
        ]);
        importEventMembers(ctx, ctx.db.events.get(multiEvent.id)!, { full: true });
        const popSheet = attendanceSheet(multiEvent, 'st_popping');
        const sesCol = popSheet.getDisplayValues()[0].indexOf(popSessionId);
        popSheet.setValues(3, sesCol + 1, [['/']]);

        const miBefore = ctx.db.memberIndex.find(m => m.matricKey === '22001111' && m.active)[0];
        ctx.cache.put('mi:22001111', JSON.stringify(miBefore), 600);
        ctx.cache.put('mi:' + miBefore.id, JSON.stringify(miBefore), 600);

        const res = call('members.remove', { eventId: multiEvent.id, memberId: 'M-22001111' });
        expect(res.ok, JSON.stringify(res)).toBe(true);
        if (res.ok) {
          expect((res.data as any).removed).toBe(true);
        }

        // Source sheet rows cleared
        const nonEmptySource = sourceTab(multiSourceId).getDisplayValues().slice(1).filter(r => r.some(c => c.trim() !== ''));
        expect(nonEmptySource).toEqual([]);

        // Members & Attendance sheets empty
        expect(readEventMembers(ctx, ctx.db.events.get(multiEvent.id)!)).toEqual([]);
        expect(popSheet.getDisplayValues().slice(2).filter(r => r[0])).toEqual([]);
        expect(attendanceSheet(multiEvent, 'st_hiphop').getDisplayValues().slice(2).filter(r => r[0])).toEqual([]);

        // MemberIndex deactivated & caches cleared
        const miAfter = ctx.db.memberIndex.get(miBefore.id)!;
        expect(miAfter.active).toBe(false);
        expect(miAfter.eventIds).toEqual([]);
        expect(ctx.cache.get('mi:22001111')).toBeNull();
        expect(ctx.cache.get('mi:' + miBefore.id)).toBeNull();
      });

      it('preserves other events in MemberIndex when dancer is still enrolled elsewhere', () => {
        const otherSourceId = seedSourceSheet(ctx, [
          HEADERS,
          ['2026-10-02 10:00:00', 'Alice Tan', '22001111', '0123456789', 'alice@test.com', 'Hip Hop']
        ]);
        const otherRes = call('events.create', {
          name: 'OTHER EVENT',
          type: 'monthly',
          startDate: '2026-11-01',
          endDate: '2026-11-30',
          sheetUrl: `https://docs.google.com/spreadsheets/d/${otherSourceId}/edit`,
          columnMap: { fullName: 1, matric: 2, contact: 3, email: 4, gender: null, nationality: null },
          classIndex: 5,
          styleIds: ['st_hiphop'],
          sessions: []
        });
        expect(otherRes.ok).toBe(true);
        const otherEvent = (otherRes.data as any).event as EventItem;

        const res = call('members.remove', { eventId: multiEvent.id, memberId: 'M-22001111' });
        expect(res.ok).toBe(true);

        const mi = ctx.db.memberIndex.find(m => m.matricKey === '22001111' && m.active)[0];
        expect(mi).toBeTruthy();
        expect(mi.active).toBe(true);
        expect(mi.eventIds).toEqual([otherEvent.id]);
        expect(mi.eventStyles?.[multiEvent.id]).toBeUndefined();
        expect(mi.eventStyles?.[otherEvent.id]).toEqual(['st_hiphop']);
      });
    });

    describe('dancerStylesInEvent cleanup', () => {
      it('ignores members flagged as removed-from-form', () => {
        const ev = seedEvent(ctx, {
          styleIds: ['st_popping'],
          members: [
            { matricKey: '22009999', fullName: 'Removed Dancer', styleIds: ['st_popping'], styleNames: ['Popping'], flags: ['removed-from-form'] }
          ]
        });
        expect(dancerStylesInEvent(ctx, ev, '22009999')).toEqual([]);
      });
    });

    describe('members.directory', () => {
      it('returns deduplicated active MemberIndex entries across active and archived events, sorted alphabetically with eventNames', () => {
        const archivedEvent = seedEvent(ctx, {
          name: 'AUG ARCHIVED WORKSHOP',
          status: 'archived',
          startDate: '2026-08-01',
          endDate: '2026-08-31',
          styleIds: ['st_popping'],
          members: [
            { matricKey: '23005147', matricRaw: '23005147/1', fullName: 'Chan Da Hui', styleIds: ['st_popping'] }
          ]
        });
        const novEvent = seedEvent(ctx, {
          name: 'NOV CLASS',
          status: 'active',
          startDate: '2026-11-01',
          endDate: '2026-11-30',
          styleIds: ['st_hiphop'],
          members: [
            { matricKey: '23005147', matricRaw: '23005147', fullName: 'Chan Da Hui', styleIds: ['st_hiphop'] }
          ]
        });

        // Duplicate MemberIndex rows for same dancer (including format variant) + an inactive row + case-mixed name
        // Insert later event row BEFORE earlier event row to prove earliest registered event wins regardless of row order
        ctx.db.memberIndex.insert(
          {
            matricKey: '23005147/1',
            nameKey: 'da hui',
            fullName: 'Da Hui',
            eventIds: [novEvent.id],
            lastEventEnd: '2026-11-30'
          },
          'system',
          ctx.now()
        );
        ctx.db.memberIndex.insert(
          {
            matricKey: '23005147',
            nameKey: 'chan da hui',
            fullName: 'Chan Da Hui',
            eventIds: [archivedEvent.id],
            lastEventEnd: '2026-08-31'
          },
          'system',
          ctx.now()
        );
        ctx.db.memberIndex.insert(
          {
            matricKey: '24009999',
            nameKey: 'aaron lim',
            fullName: 'aaron lim',
            eventIds: [archivedEvent.id],
            lastEventEnd: '2026-08-31'
          },
          'system',
          ctx.now()
        );
        const inactiveRow = ctx.db.memberIndex.insert(
          {
            matricKey: '24008888',
            nameKey: 'ghost dancer',
            fullName: 'Ghost Dancer',
            eventIds: [archivedEvent.id],
            lastEventEnd: '2026-08-31'
          },
          'system',
          ctx.now()
        );
        ctx.db.memberIndex.deactivate(inactiveRow.id, inactiveRow.version, 'system', ctx.now());

        const res = call('members.directory', {});
        expect(res.ok, JSON.stringify(res)).toBe(true);
        if (res.ok) {
          const entries = res.data as DancerDirectoryEntry[];
          // Sorted alphabetically case-insensitive: aaron lim, Alice Tan, Chan Da Hui (Ghost Dancer excluded)
          expect(entries.map(e => e.fullName)).toEqual(['aaron lim', 'Alice Tan', 'Chan Da Hui']);
          const chan = entries.find(e => e.matricKey === '23005147')!;
          expect(chan).toBeTruthy();
          expect(chan.eventIds.sort()).toEqual([archivedEvent.id, novEvent.id].sort());
          expect(chan.eventNames.sort()).toEqual(['AUG ARCHIVED WORKSHOP', 'NOV CLASS']);
          expect(chan.lastEventEnd).toBe('2026-11-30');
          // When eventId is omitted, registeredInTargetEvent is false for everyone
          expect(entries.every(e => e.registeredInTargetEvent === false)).toBe(true);
        }
      });

      it('flags registeredInTargetEvent only for active members of the requested target event', () => {
        const archivedEvent = seedEvent(ctx, {
          name: 'SEP ARCHIVED',
          status: 'archived',
          startDate: '2026-09-01',
          endDate: '2026-09-30',
          styleIds: ['st_popping'],
          members: [
            { matricKey: '23005147', fullName: 'Chan Da Hui', styleIds: ['st_popping'] },
            { matricKey: '23006666', fullName: 'Removed From Target', styleIds: ['st_popping'] }
          ]
        });
        const targetEvent = seedEvent(ctx, {
          name: 'DEC TARGET',
          status: 'active',
          startDate: '2026-12-01',
          endDate: '2026-12-31',
          styleIds: ['st_popping'],
          members: [
            { matricKey: '22001111', fullName: 'Alice Tan', styleIds: ['st_popping'] },
            { matricKey: '23006666', fullName: 'Removed From Target', styleIds: ['st_popping'], flags: ['removed-from-form'] }
          ]
        });
        ctx.db.memberIndex.insert(
          { matricKey: '23005147', nameKey: 'chan da hui', fullName: 'Chan Da Hui', eventIds: [archivedEvent.id], lastEventEnd: '2026-09-30' },
          'system',
          ctx.now()
        );
        ctx.db.memberIndex.insert(
          { matricKey: '23006666', nameKey: 'removed from target', fullName: 'Removed From Target', eventIds: [archivedEvent.id, targetEvent.id], lastEventEnd: '2026-12-31' },
          'system',
          ctx.now()
        );

        const res = call('members.directory', { eventId: targetEvent.id });
        expect(res.ok, JSON.stringify(res)).toBe(true);
        if (res.ok) {
          const entries = res.data as DancerDirectoryEntry[];
          expect(entries.find(e => e.matricKey === '22001111')?.registeredInTargetEvent).toBe(true);
          expect(entries.find(e => e.matricKey === '23005147')?.registeredInTargetEvent).toBe(false);
          expect(entries.find(e => e.matricKey === '23006666')?.registeredInTargetEvent).toBe(false);
        }
      });

      it('does not crash when the target event Members spreadsheet throws on read', () => {
        const brokenTarget = seedEvent(ctx, {
          name: 'BROKEN TARGET',
          status: 'active',
          membersSpreadsheetId: 'ss_broken_target'
        });
        const origOpen = ctx.drive.openSpreadsheet.bind(ctx.drive);
        ctx.drive.openSpreadsheet = (id: string) => {
          if (id === 'ss_broken_target') throw new Error('Spreadsheet deleted');
          return origOpen(id);
        };

        const res = call('members.directory', { eventId: brokenTarget.id });
        expect(res.ok, JSON.stringify(res)).toBe(true);
        if (res.ok) {
          const entries = res.data as DancerDirectoryEntry[];
          expect(entries.find(e => e.matricKey === '22001111')?.registeredInTargetEvent).toBe(false);
        }
      });
    });

    describe('members.lookupProfile', () => {
      it('normalizes matric variants and resolves full profile from the newest event sheet first', () => {
        const olderEvent = seedEvent(ctx, {
          name: 'AUG ARCHIVED',
          status: 'archived',
          startDate: '2026-08-01',
          endDate: '2026-08-31',
          members: [
            {
              matricKey: '23005147',
              matricRaw: '23005147',
              fullName: 'Chan Da Hui',
              contact: '0111111111',
              email: 'old@test.com',
              gender: 'Female',
              nationality: 'Malaysian'
            }
          ]
        });
        const newerEvent = seedEvent(ctx, {
          name: 'NOV ACTIVE',
          status: 'active',
          startDate: '2026-11-01',
          endDate: '2026-11-30',
          members: [
            {
              matricKey: '23005147',
              matricRaw: '23005147/1',
              fullName: 'Chan Da Hui',
              contact: '0199999999',
              email: 'new@test.com',
              gender: 'Female',
              nationality: 'Malaysian'
            }
          ]
        });
        ctx.db.memberIndex.insert(
          {
            matricKey: '23005147',
            nameKey: 'chan da hui',
            fullName: 'Chan Da Hui',
            eventIds: [olderEvent.id, newerEvent.id],
            lastEventEnd: '2026-11-30'
          },
          'system',
          ctx.now()
        );

        for (const variant of [
          { matricRaw: '23005147/1' },
          { matricRaw: '2300-5147' },
          { matricKey: '23005147' }
        ]) {
          const res = call('members.lookupProfile', variant);
          expect(res.ok, JSON.stringify(res)).toBe(true);
          if (res.ok) {
            const data = res.data as DancerProfileLookup;
            expect(data.found).toBe(true);
            expect(data.profile).toEqual({
              matricKey: '23005147',
              matricRaw: '23005147/1',
              fullName: 'Chan Da Hui',
              contact: '0199999999',
              email: 'new@test.com',
              gender: 'Female',
              nationality: 'Malaysian',
              eventIds: [olderEvent.id, newerEvent.id],
              eventNames: ['AUG ARCHIVED', 'NOV ACTIVE']
            });
          }
        }
      });

      it('falls through to older readable event when newest sheet is unreadable, and falls back to MemberIndex when none are readable', () => {
        const readableOlder = seedEvent(ctx, {
          name: 'JUL OLD EVENT',
          status: 'archived',
          startDate: '2026-07-01',
          endDate: '2026-07-31',
          members: [
            {
              matricKey: '23005147',
              matricRaw: '23005147/1',
              fullName: 'Chan Da Hui',
              contact: '0123334444',
              email: 'chan@test.com',
              gender: 'Female',
              nationality: 'Malaysian'
            }
          ]
        });
        const brokenNewer = seedEvent(ctx, {
          name: 'DEC BROKEN EVENT',
          status: 'archived',
          startDate: '2026-12-01',
          endDate: '2026-12-31',
          membersSpreadsheetId: 'ss_unreadable_newest'
        });
        const wipedOnly = seedEvent(ctx, {
          name: '2022 RETENTION WIPED',
          status: 'archived',
          startDate: '2022-01-01',
          endDate: '2022-01-31',
          members: [
            {
              memberId: 'X-001',
              matricKey: '',
              matricRaw: '',
              fullName: 'Removed dancer',
              contact: '',
              email: ''
            }
          ]
        });

        ctx.db.memberIndex.insert(
          {
            matricKey: '23005147',
            nameKey: 'chan da hui',
            fullName: 'Chan Da Hui',
            eventIds: [readableOlder.id, brokenNewer.id],
            lastEventEnd: '2026-12-31'
          },
          'system',
          ctx.now()
        );
        ctx.db.memberIndex.insert(
          {
            matricKey: '21009999',
            nameKey: 'alumni dancer',
            fullName: 'Alumni Dancer',
            eventIds: [wipedOnly.id],
            lastEventEnd: '2022-01-31'
          },
          'system',
          ctx.now()
        );

        const origOpen = ctx.drive.openSpreadsheet.bind(ctx.drive);
        ctx.drive.openSpreadsheet = (id: string) => {
          if (id === 'ss_unreadable_newest') throw new Error('Access denied or file deleted');
          return origOpen(id);
        };

        // Case 1: Newest throws -> falls through cleanly to readableOlder
        const fellThrough = call('members.lookupProfile', { matricRaw: '23005147/1' });
        expect(fellThrough.ok, JSON.stringify(fellThrough)).toBe(true);
        if (fellThrough.ok) {
          const data = fellThrough.data as DancerProfileLookup;
          expect(data.found).toBe(true);
          expect(data.profile?.contact).toBe('0123334444');
          expect(data.profile?.email).toBe('chan@test.com');
        }

        // Case 2: Only retention-wiped event -> falls back cleanly to MemberIndex
        const fallback = call('members.lookupProfile', { matricKey: '21009999' });
        expect(fallback.ok, JSON.stringify(fallback)).toBe(true);
        if (fallback.ok) {
          const data = fallback.data as DancerProfileLookup;
          expect(data.found).toBe(true);
          expect(data.profile).toEqual({
            matricKey: '21009999',
            matricRaw: '21009999',
            fullName: 'Alumni Dancer',
            contact: '',
            email: '',
            gender: '',
            nationality: '',
            eventIds: [wipedOnly.id],
            eventNames: ['2022 RETENTION WIPED']
          });
        }
      });

      it('returns { found: false } for unknown matric and VALIDATION for empty/invalid matric', () => {
        const missing = call('members.lookupProfile', { matricRaw: '99999999' });
        expect(missing.ok, JSON.stringify(missing)).toBe(true);
        if (missing.ok) {
          expect(missing.data).toEqual({ found: false });
        }

        for (const bad of [{}, { matricRaw: '   ' }, { matricKey: '---' }, { matricRaw: '/1' }]) {
          const err = call('members.lookupProfile', bad);
          expect(err.ok).toBe(false);
          if (!err.ok) {
            expect(err.error.code).toBe('VALIDATION');
          }
        }
      });

      it('caches resolved profile in ctx.cache (prof:<matricKey>) and invalidates on members.edit, members.add, members.remove, and members.selfEdit', () => {
        // Warm cache for Alice (22001111)
        const first = call('members.lookupProfile', { matricKey: '22001111' });
        expect(first.ok, JSON.stringify(first)).toBe(true);
        if (first.ok) {
          expect((first.data as DancerProfileLookup).profile?.contact).toBe('0123456789');
          expect((first.data as DancerProfileLookup).profile?.email).toBe('alice@test.com');
        }
        expect(ctx.cache.get('prof:22001111')).not.toBeNull();

        // 1. members.edit updates phone & email -> cache invalidated, next lookup reflects immediately
        const editRes = call('members.edit', {
          eventId: multiEvent.id,
          memberId: 'M-22001111',
          contact: '0177778888',
          email: 'alice.new@test.com'
        });
        expect(editRes.ok, JSON.stringify(editRes)).toBe(true);
        expect(ctx.cache.get('prof:22001111')).toBeNull();

        const afterEdit = call('members.lookupProfile', { matricKey: '22001111' });
        expect(afterEdit.ok).toBe(true);
        if (afterEdit.ok) {
          expect((afterEdit.data as DancerProfileLookup).profile?.contact).toBe('0177778888');
          expect((afterEdit.data as DancerProfileLookup).profile?.email).toBe('alice.new@test.com');
        }
        expect(ctx.cache.get('prof:22001111')).not.toBeNull();

        // 2. members.add into a second event invalidates prof:22001111
        const secondSrcId = seedSourceSheet(ctx, [HEADERS]);
        const secondEvRes = call('events.create', {
          name: 'NOV SECOND EVENT',
          type: 'monthly',
          startDate: '2026-11-01',
          endDate: '2026-11-30',
          sheetUrl: `https://docs.google.com/spreadsheets/d/${secondSrcId}/edit`,
          columnMap: { fullName: 1, matric: 2, contact: 3, email: 4, gender: null, nationality: null },
          classIndex: 5,
          styleIds: ['st_hiphop'],
          sessions: []
        });
        expect(secondEvRes.ok).toBe(true);
        const secondEvent = ((secondEvRes as any).data as any).event as EventItem;

        const addRes = call('members.add', {
          eventId: secondEvent.id,
          fullName: 'Alice Tan',
          matricRaw: '22001111',
          contact: '0188889999',
          email: 'alice.nov@test.com',
          styleIds: ['st_hiphop']
        });
        expect(addRes.ok, JSON.stringify(addRes)).toBe(true);
        expect(ctx.cache.get('prof:22001111')).toBeNull();

        const afterAdd = call('members.lookupProfile', { matricKey: '22001111' });
        expect(afterAdd.ok).toBe(true);
        if (afterAdd.ok) {
          expect((afterAdd.data as DancerProfileLookup).profile?.contact).toBe('0188889999');
          expect((afterAdd.data as DancerProfileLookup).profile?.eventIds).toContain(secondEvent.id);
        }
        expect(ctx.cache.get('prof:22001111')).not.toBeNull();

        // 3. members.remove invalidates prof:22001111
        const removeRes = call('members.remove', { eventId: secondEvent.id, memberId: 'M-22001111' });
        expect(removeRes.ok).toBe(true);
        expect(ctx.cache.get('prof:22001111')).toBeNull();

        // Re-warm cache and verify members.selfEdit invalidates both old and new prof keys
        const beforeSelf = call('members.lookupProfile', { matricKey: '22001111' });
        expect(beforeSelf.ok).toBe(true);
        expect(ctx.cache.get('prof:22001111')).not.toBeNull();
        ctx.cache.put('prof:22009876', JSON.stringify({ stale: true }), 60);

        const dancerToken = signToken(
          {
            sub: 'M-22001111',
            role: 'dancer',
            name: 'Alice Tan',
            exp: Math.floor(ctx.now().getTime() / 1000) + 3600,
            pv: 1,
            perms: { 'calendar.view': '*' }
          },
          secrets.tokenSecret,
          secrets.hmac
        );
        const selfRes = handleRequest(
          {
            action: 'members.selfEdit',
            token: dancerToken,
            payload: { fullName: 'Alice Tan Self', matric: '22009876' }
          },
          ctx,
          secrets
        );
        expect(selfRes.ok, JSON.stringify(selfRes)).toBe(true);
        expect(ctx.cache.get('prof:22001111')).toBeNull();
        expect(ctx.cache.get('prof:22009876')).toBeNull();
      });
    });

    describe('members.add returning dancers', () => {
      it('enrolls a returning dancer from an archived event on fuzzy name/case/spacing/word-order/typo matches without touching the previous event sheet', () => {
        const archivedSrcId = seedSourceSheet(ctx, [
          HEADERS,
          ['2026-08-01 10:00:00', 'Chan Da Hui', '23005147', '0121112222', 'chan@test.com', 'Popping'],
          ['2026-08-01 10:05:00', 'Sarah Binti Ahmad', '23005200', '0123334444', 'sarah@test.com', 'Popping']
        ]);
        const archivedCreate = call('events.create', {
          name: 'AUG ARCHIVED CLASS',
          type: 'monthly',
          startDate: '2026-08-01',
          endDate: '2026-08-31',
          sheetUrl: `https://docs.google.com/spreadsheets/d/${archivedSrcId}/edit`,
          columnMap: { fullName: 1, matric: 2, contact: 3, email: 4, gender: null, nationality: null },
          classIndex: 5,
          styleIds: ['st_popping'],
          sessions: []
        });
        expect(archivedCreate.ok, JSON.stringify(archivedCreate)).toBe(true);
        const archivedEvent = ((archivedCreate as any).data as any).event as EventItem;
        const archRes = call('events.archive', { id: archivedEvent.id, version: archivedEvent.version });
        expect(archRes.ok).toBe(true);

        const archivedRowsBefore = sourceTab(archivedSrcId).getDisplayValues();

        // 1. Uppercase + matric /1 suffix ("CHAN DA HUI" with "23005147/1")
        const addChan = call('members.add', {
          eventId: multiEvent.id,
          fullName: 'CHAN DA HUI',
          matricRaw: '23005147/1',
          contact: '0198887777',
          email: 'chan.new@test.com',
          styleIds: ['st_hiphop']
        });
        expect(addChan.ok, JSON.stringify(addChan)).toBe(true);

        // 2. 1-char typo + binti omission ("Sarah Ahmed" for "Sarah Binti Ahmad")
        const addSarah = call('members.add', {
          eventId: multiEvent.id,
          fullName: 'Sarah Ahmed',
          matricRaw: '2300-5200',
          contact: '0195556666',
          email: 'sarah.new@test.com',
          styleIds: ['st_popping']
        });
        expect(addSarah.ok, JSON.stringify(addSarah)).toBe(true);

        // 3. Compact spacing ("Chan DaHui") & word-order ("Da Hui Chan") into additional active events
        const thirdSrcId = seedSourceSheet(ctx, [HEADERS]);
        const thirdEvRes = call('events.create', {
          name: 'NOV WORKSHOP',
          type: 'workshop',
          startDate: '2026-11-01',
          endDate: '2026-11-30',
          sheetUrl: `https://docs.google.com/spreadsheets/d/${thirdSrcId}/edit`,
          columnMap: { fullName: 1, matric: 2, contact: 3, email: 4, gender: null, nationality: null },
          classIndex: 5,
          styleIds: ['st_locking'],
          sessions: []
        });
        expect(thirdEvRes.ok).toBe(true);
        const thirdEv = ((thirdEvRes as any).data as any).event as EventItem;
        const addCompact = call('members.add', {
          eventId: thirdEv.id,
          fullName: 'Chan DaHui',
          matricRaw: '2300-5147',
          styleIds: ['st_locking']
        });
        expect(addCompact.ok, JSON.stringify(addCompact)).toBe(true);

        const fourthSrcId = seedSourceSheet(ctx, [HEADERS]);
        const fourthEvRes = call('events.create', {
          name: 'DEC WORKSHOP',
          type: 'workshop',
          startDate: '2026-12-01',
          endDate: '2026-12-31',
          sheetUrl: `https://docs.google.com/spreadsheets/d/${fourthSrcId}/edit`,
          columnMap: { fullName: 1, matric: 2, contact: 3, email: 4, gender: null, nationality: null },
          classIndex: 5,
          styleIds: ['st_locking'],
          sessions: []
        });
        expect(fourthEvRes.ok).toBe(true);
        const fourthEv = ((fourthEvRes as any).data as any).event as EventItem;
        const addReordered = call('members.add', {
          eventId: fourthEv.id,
          fullName: 'Da Hui Chan',
          matricRaw: '23005147',
          styleIds: ['st_locking']
        });
        expect(addReordered.ok, JSON.stringify(addReordered)).toBe(true);

        // Previous archived event's response sheet rows are COMPLETELY unchanged!
        expect(sourceTab(archivedSrcId).getDisplayValues()).toEqual(archivedRowsBefore);

        // Target event response sheet got canonical first registered name Chan Da Hui
        const targetRows = sourceTab(multiSourceId).getDisplayValues();
        expect(targetRows.some(r => r[1] === 'Chan Da Hui' && r[2] === '23005147/1')).toBe(true);

        // MemberIndex merged all eventIds and eventStyles cleanly
        const miChan = ctx.db.memberIndex.find(m => m.matricKey === '23005147' && m.active)[0];
        expect(miChan).toBeTruthy();
        expect(miChan.fullName).toBe('Chan Da Hui');
        expect(miChan.eventIds).toEqual(expect.arrayContaining([archivedEvent.id, multiEvent.id, thirdEv.id, fourthEv.id]));
        expect(miChan.eventStyles?.[archivedEvent.id]).toEqual(['st_popping']);
        expect(miChan.eventStyles?.[multiEvent.id]).toEqual(['st_hiphop']);
        expect(miChan.eventStyles?.[thirdEv.id]).toEqual(['st_locking']);
        expect(miChan.eventStyles?.[fourthEv.id]).toEqual(['st_locking']);

        // AuditLog recorded returning dancer enrollment under canonical name
        const audits = ctx.db.auditLog.find(a => a.action === 'members.add' && a.target === 'M-23005147');
        expect(audits.some(a => a.detail.startsWith('Added returning dancer Chan Da Hui (23005147/1)'))).toBe(true);
      });

      it('auto-merges a returning dancer when the name differs substantially under canonical first registered name, without modifying prior event sheet', () => {
        const prevSrcId = seedSourceSheet(ctx, [
          HEADERS,
          ['2026-09-01 10:00:00', 'Chan Da Hui', '23005147', '0121112222', 'chan@test.com', 'Popping']
        ]);
        const prevEvRes = call('events.create', {
          name: 'SEP CLASS',
          type: 'monthly',
          startDate: '2026-09-01',
          endDate: '2026-09-30',
          sheetUrl: `https://docs.google.com/spreadsheets/d/${prevSrcId}/edit`,
          columnMap: { fullName: 1, matric: 2, contact: 3, email: 4, gender: null, nationality: null },
          classIndex: 5,
          styleIds: ['st_popping'],
          sessions: []
        });
        expect(prevEvRes.ok).toBe(true);
        const prevEv = ((prevEvRes as any).data as any).event as EventItem;
        const prevRowsBefore = sourceTab(prevSrcId).getDisplayValues();

        const res = call('members.add', {
          eventId: multiEvent.id,
          fullName: 'Sunny Chan',
          matricRaw: '23005147/1',
          contact: '0197776666',
          email: 'sunny@test.com',
          styleIds: ['st_hiphop'],
          linkExisting: true
        });
        expect(res.ok, JSON.stringify(res)).toBe(true);

        // Prior event sheet completely untouched
        expect(sourceTab(prevSrcId).getDisplayValues()).toEqual(prevRowsBefore);

        // Target event response sheet, Members, Attendance, and MemberIndex all adopt canonical Chan Da Hui
        expect(sourceTab(multiSourceId).getDisplayValues().some(r => r[1] === 'Chan Da Hui' && r[2] === '23005147/1')).toBe(true);
        const targetMember = readEventMembers(ctx, ctx.db.events.get(multiEvent.id)!).find(m => m.matricKey === '23005147');
        expect(targetMember?.fullName).toBe('Chan Da Hui');
        const attRows = attendanceSheet(multiEvent, 'st_hiphop').getDisplayValues();
        expect(attRows.some(r => r[0] === 'M-23005147' && r[1] === 'Chan Da Hui')).toBe(true);

        // MemberIndex merges both events and styles
        const mi = ctx.db.memberIndex.find(m => m.matricKey === '23005147' && m.active)[0];
        expect(mi.fullName).toBe('Chan Da Hui');
        expect(mi.eventIds).toEqual(expect.arrayContaining([prevEv.id, multiEvent.id]));
        expect(mi.eventStyles?.[prevEv.id]).toEqual(['st_popping']);
        expect(mi.eventStyles?.[multiEvent.id]).toEqual(['st_hiphop']);

        // AuditLog mentions returning dancer under canonical name
        const audit = ctx.db.auditLog.find(a => a.action === 'members.add' && a.target === 'M-23005147').pop();
        expect(audit?.detail).toContain('Added returning dancer Chan Da Hui (23005147/1)');
      });

      it('auto-merges an unrelated typed name (even with linkExisting omitted/false) under canonical first registered name', () => {
        const prevEv = seedEvent(ctx, {
          name: 'SEP ARCHIVED CLASS',
          status: 'archived',
          startDate: '2026-09-01',
          endDate: '2026-09-30'
        });
        ctx.db.memberIndex.insert(
          {
            matricKey: '23005147',
            nameKey: 'chan da hui',
            fullName: 'Chan Da Hui',
            eventIds: [prevEv.id],
            lastEventEnd: '2026-09-30'
          },
          'system',
          ctx.now()
        );

        const res = call('members.add', {
          eventId: multiEvent.id,
          fullName: 'Tan Mei Ling',
          matricRaw: '23005147/1',
          styleIds: ['st_hiphop'],
          linkExisting: false
        });
        expect(res.ok, JSON.stringify(res)).toBe(true);

        expect(sourceTab(multiSourceId).getDisplayValues().some(r => r[1] === 'Chan Da Hui' && r[2] === '23005147/1')).toBe(true);
        const mi = ctx.db.memberIndex.find(m => m.matricKey === '23005147' && m.active)[0];
        expect(mi.fullName).toBe('Chan Da Hui');
        expect(mi.eventIds).toEqual(expect.arrayContaining([prevEv.id, multiEvent.id]));
      });

      it('auto-merges a different non-Latin name under canonical first registered non-Latin name', () => {
        const prevEv = seedEvent(ctx, {
          name: 'SEP CHINESE CLASS',
          status: 'archived',
          startDate: '2026-09-01',
          endDate: '2026-09-30'
        });
        ctx.db.memberIndex.insert(
          {
            matricKey: '23007777',
            nameKey: '',
            fullName: '陈伟明',
            eventIds: [prevEv.id],
            lastEventEnd: '2026-09-30'
          },
          'system',
          ctx.now()
        );

        const autoMergeRes = call('members.add', {
          eventId: multiEvent.id,
          fullName: '李小龙',
          matricRaw: '23007777/1',
          styleIds: ['st_hiphop']
        });
        expect(autoMergeRes.ok, JSON.stringify(autoMergeRes)).toBe(true);

        expect(sourceTab(multiSourceId).getDisplayValues().some(r => r[1] === '陈伟明' && r[2] === '23007777/1')).toBe(true);
        const mi = ctx.db.memberIndex.find(m => m.matricKey === '23007777' && m.active)[0];
        expect(mi.fullName).toBe('陈伟明');
        expect(mi.eventIds).toEqual(expect.arrayContaining([prevEv.id, multiEvent.id]));
      });

      it('replaces a dummy name in MemberIndex when a real dancer registers under that matric', () => {
        const prevEv = seedEvent(ctx, {
          name: 'SEP TEST EVENT',
          status: 'archived',
          startDate: '2026-09-01',
          endDate: '2026-09-30'
        });
        ctx.db.memberIndex.insert(
          {
            matricKey: '23006543',
            nameKey: 'testing 1',
            fullName: 'testing 1',
            eventIds: [prevEv.id],
            lastEventEnd: '2026-09-30'
          },
          'system',
          ctx.now()
        );

        const res = call('members.add', {
          eventId: multiEvent.id,
          fullName: 'Real Dancer',
          matricRaw: '23006543',
          styleIds: ['st_hiphop']
        });
        expect(res.ok, JSON.stringify(res)).toBe(true);
        expect(sourceTab(multiSourceId).getDisplayValues().some(r => r[1] === 'Real Dancer' && r[2] === '23006543')).toBe(true);
        const mi = ctx.db.memberIndex.find(m => m.matricKey === '23006543' && m.active)[0];
        expect(mi.fullName).toBe('Real Dancer');
      });

      it('members.edit explicit name correction updates MemberIndex, Members, and Attendance permanently even when another event exists', () => {
        const prevEv = seedEvent(ctx, {
          name: 'AUG ARCHIVED',
          status: 'archived',
          startDate: '2026-08-01',
          endDate: '2026-08-31',
          members: [{ matricKey: '23005147', fullName: 'Chan Da Hiu', styleIds: ['st_popping'] }]
        });
        const novSrcId = seedSourceSheet(ctx, [
          HEADERS,
          ['2026-11-01 10:00:00', 'Chan Da Hiu', '23005147', '0121112222', 'chan@test.com', 'Popping']
        ]);
        const novEvRes = call('events.create', {
          name: 'NOV ACTIVE',
          type: 'monthly',
          startDate: '2026-11-01',
          endDate: '2026-11-30',
          sheetUrl: `https://docs.google.com/spreadsheets/d/${novSrcId}/edit`,
          columnMap: { fullName: 1, matric: 2, contact: 3, email: 4, gender: null, nationality: null },
          classIndex: 5,
          styleIds: ['st_popping'],
          sessions: []
        });
        expect(novEvRes.ok).toBe(true);
        const novEv = ((novEvRes as any).data as any).event as EventItem;

        // Ensure MemberIndex holds both events under the old typo
        const miBefore = ctx.db.memberIndex.find(m => m.matricKey === '23005147' && m.active)[0];
        ctx.db.memberIndex.update(
          miBefore.id,
          miBefore.version,
          { eventIds: [prevEv.id, novEv.id], fullName: 'Chan Da Hiu', nameKey: 'chan da hiu' },
          'system',
          ctx.now()
        );

        // Admin explicitly fixes the typo via EDIT DETAILS
        const editRes = call('members.edit', {
          eventId: novEv.id,
          memberId: 'M-23005147',
          fullName: 'Chan Da Hui'
        });
        expect(editRes.ok, JSON.stringify(editRes)).toBe(true);

        const miAfter = ctx.db.memberIndex.find(m => m.matricKey === '23005147' && m.active)[0];
        expect(miAfter.fullName).toBe('Chan Da Hui');
        const novMember = readEventMembers(ctx, ctx.db.events.get(novEv.id)!).find(m => m.matricKey === '23005147');
        expect(novMember?.fullName).toBe('Chan Da Hui');
        const attRows = attendanceSheet(novEv, 'st_popping').getDisplayValues();
        expect(attRows.some(r => r[0] === 'M-23005147' && r[1] === 'Chan Da Hui')).toBe(true);
      });

      it('members.selfEdit explicit name correction updates MemberIndex, Members, and Attendance permanently even with an archived event', () => {
        const prevEv = seedEvent(ctx, {
          name: 'AUG ARCHIVED',
          status: 'archived',
          startDate: '2026-08-01',
          endDate: '2026-08-31',
          members: [{ matricKey: '22001111', fullName: 'Alice Tan', styleIds: ['st_popping'] }]
        });
        const miBefore = ctx.db.memberIndex.find(m => m.matricKey === '22001111' && m.active)[0];
        ctx.db.memberIndex.update(
          miBefore.id,
          miBefore.version,
          { eventIds: [prevEv.id, multiEvent.id] },
          'system',
          ctx.now()
        );

        const dancerToken = signToken(
          {
            sub: 'M-22001111',
            role: 'dancer',
            name: 'Alice Tan',
            exp: Math.floor(ctx.now().getTime() / 1000) + 3600,
            pv: 1,
            perms: { 'calendar.view': '*' }
          },
          secrets.tokenSecret,
          secrets.hmac
        );
        const selfRes = handleRequest(
          {
            action: 'members.selfEdit',
            token: dancerToken,
            payload: { fullName: 'Alice Tan Corrected' }
          },
          ctx,
          secrets
        );
        expect(selfRes.ok, JSON.stringify(selfRes)).toBe(true);

        const miAfter = ctx.db.memberIndex.find(m => m.matricKey === '22001111' && m.active)[0];
        expect(miAfter.fullName).toBe('Alice Tan Corrected');
        const multiMember = readEventMembers(ctx, ctx.db.events.get(multiEvent.id)!).find(m => m.matricKey === '22001111');
        expect(multiMember?.fullName).toBe('Alice Tan Corrected');
        const attRows = attendanceSheet(multiEvent, 'st_popping').getDisplayValues();
        expect(attRows.some(r => r[0] === 'M-22001111' && r[1] === 'Alice Tan Corrected')).toBe(true);
      });

      it('still blocks duplicate enrollment into the same target active event even when linkExisting: true', () => {
        const res = call('members.add', {
          eventId: multiEvent.id,
          fullName: 'Alice Tan',
          matricRaw: '22001111/1',
          styleIds: ['st_hiphop'],
          linkExisting: true
        });
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe('VALIDATION');
          expect(res.error.message).toContain('already registered');
        }
      });

      it('preserves members.edit cross-student matric ownership guard', () => {
        ctx.db.memberIndex.insert(
          {
            matricKey: '23005147',
            nameKey: 'chan da hui',
            fullName: 'Chan Da Hui',
            eventIds: ['evt_prior'],
            lastEventEnd: '2026-09-30'
          },
          'system',
          ctx.now()
        );

        const res = call('members.edit', {
          eventId: multiEvent.id,
          memberId: 'M-22001111',
          matricRaw: '23005147'
        });
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe('VALIDATION');
          expect(res.error.message).toContain('already belongs to Chan Da Hui');
        }
      });
    });
  });
});

