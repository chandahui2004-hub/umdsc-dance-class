import { test, expect, type Page } from '@playwright/test';
import { loginAsAdmin, mockApi, makeEvent } from './fixtures/mockApi';
import { adminBootstrap } from './fixtures/mockData';

const THREE_STYLES = [
  ...adminBootstrap.styles,
  {
    ...adminBootstrap.styles[0],
    id: 'style-popping',
    name: 'Popping',
    aliases: ['popping'],
    colorKey: 'blue'
  },
  {
    ...adminBootstrap.styles[0],
    id: 'style-latin',
    name: 'Latin',
    aliases: ['latin'],
    colorKey: 'pink'
  }
];

const EVT_DEC = makeEvent({
  id: 'evt-dec',
  name: 'DEC MONTHLY',
  nameKey: 'dec monthly',
  startDate: '2026-12-01',
  endDate: '2026-12-31',
  styleIds: ['style-hiphop'],
  memberCount: 1
});

const EVT_LATIN = makeEvent({
  id: 'evt-latin',
  name: 'LATIN WORKSHOP',
  nameKey: 'latin workshop',
  type: 'workshop',
  startDate: '2026-11-15',
  endDate: '2026-11-20',
  styleIds: ['style-latin', 'style-popping'],
  memberCount: 0
});

const EVT_OCT = makeEvent({
  id: 'evt-oct',
  name: 'OCT MONTHLY',
  nameKey: 'oct monthly',
  startDate: '2026-10-01',
  endDate: '2026-10-31',
  styleIds: ['style-popping'],
  memberCount: 1
});

async function setupReturningDancerMocks(page: Page) {
  await loginAsAdmin(page);

  const octMembers = [
    {
      memberId: 'M-23005147-1',
      fullName: 'Chan Da Hui',
      matricRaw: '23005147/1',
      matricKey: '23005147/1',
      nameKey: 'chan da hui',
      contact: '0111111111',
      email: 'old@um.edu.my',
      gender: 'Female',
      nationality: 'Malaysian',
      styleIds: ['style-popping'],
      styleNames: ['Popping'],
      sourceTimestamp: '2026-10-02T01:00:00.000Z',
      flags: []
    }
  ];

  const decMembers = [
    {
      memberId: 'M-23005147',
      fullName: 'Da Hui',
      matricRaw: '23005147',
      matricKey: '23005147',
      nameKey: 'da hui',
      contact: '0128178863',
      email: 'dahui@um.edu.my',
      gender: 'Female',
      nationality: 'Malaysian',
      styleIds: ['style-hiphop'],
      styleNames: ['Hip Hop'],
      sourceTimestamp: '2026-12-02T01:00:00.000Z',
      flags: []
    }
  ];

  let latinMembers: any[] = [];

  const getEnrolledEvents = () => {
    const ids = ['evt-oct', 'evt-dec'];
    const names = ['OCT MONTHLY', 'DEC MONTHLY'];
    if (latinMembers.length > 0) {
      ids.push('evt-latin');
      names.push('LATIN WORKSHOP');
    }
    return { ids, names };
  };

  return mockApi(page, {
    'admin.bootstrap': () => ({ ...adminBootstrap, styles: THREE_STYLES }),
    'styles.list': () => THREE_STYLES,
    // Ordered newest-first so client must sort chronologically before merging
    'events.list': () => [EVT_DEC, EVT_LATIN, EVT_OCT],
    'members.list': (p) => {
      if (p?.eventId === 'evt-oct') return octMembers;
      if (p?.eventId === 'evt-dec') return decMembers;
      if (p?.eventId === 'evt-latin') return latinMembers;
      return [];
    },
    'members.directory': (p) => {
      const { ids, names } = getEnrolledEvents();
      return [
        {
          matricKey: '23005147',
          fullName: 'Chan Da Hui',
          eventIds: ids,
          eventNames: names,
          lastEventEnd: '2026-12-31',
          registeredInTargetEvent: ids.includes(p?.eventId)
        }
      ];
    },
    'members.lookupProfile': () => {
      const { ids, names } = getEnrolledEvents();
      return {
        found: true,
        profile: {
          matricKey: '23005147',
          matricRaw: '23005147',
          fullName: 'Chan Da Hui',
          contact: '0128178863',
          email: 'dahui@um.edu.my',
          gender: 'Female',
          nationality: 'Malaysian',
          eventIds: ids,
          eventNames: names
        }
      };
    },
    'members.add': (p) => {
      const styleNames = (p.styleIds || []).map(
        (id: string) => THREE_STYLES.find((s) => s.id === id)?.name || id
      );
      if (p?.eventId === 'evt-latin') {
        latinMembers = [
          ...latinMembers,
          {
            memberId: 'M-23005147',
            fullName: p.fullName,
            matricRaw: p.matricRaw,
            matricKey: '23005147',
            nameKey: p.fullName.toLowerCase(),
            contact: p.contact || '',
            email: p.email || '',
            gender: p.gender || '',
            nationality: p.nationality || '',
            styleIds: p.styleIds,
            styleNames,
            sourceTimestamp: '2026-12-14T01:00:00.000Z',
            flags: []
          }
        ];
      }
      return { memberId: 'M-23005147', result: { added: 1 } };
    }
  });
}

async function assertZeroHorizontalOverflow(page: Page) {
  const dims = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth
  }));
  expect(dims.scrollWidth).toBeLessThanOrEqual(dims.clientWidth);
}

test.describe('Returning dancer unified roster & enrollment — desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('merges ALL EVENTS by normalized matric and enrolls returning dancer into unenrolled event', async ({
    page
  }) => {
    const calls = await setupReturningDancerMocks(page);
    await page.goto('/admin/members');

    // Select ALL EVENTS
    await page.getByRole('button', { name: /Current event/i }).click();
    await page.getByRole('option', { name: /ALL EVENTS/i }).click();

    await expect(page.getByText(/ROSTER COUNT: 1 OF 1 DANCERS/i)).toBeVisible();

    const table = page.getByRole('table');
    const bodyRows = table.locator('tbody tr');
    await expect(bodyRows).toHaveCount(1);
    await expect(bodyRows.first()).toContainText('Chan Da Hui');
    await expect(bodyRows.first()).toContainText('0128178863');
    await expect(bodyRows.first()).toContainText('OCT MONTHLY');
    await expect(bodyRows.first()).toContainText('DEC MONTHLY');
    await expect(bodyRows.first()).toContainText('Popping');
    await expect(bodyRows.first()).toContainText('Hip Hop');
    await expect(bodyRows.first().getByText('Da Hui', { exact: true })).toHaveCount(0);

    // Open DETAILS and verify both events and both classes
    await bodyRows.first().getByRole('button', { name: 'DETAILS' }).click();
    const detailsSheet = page.getByRole('dialog');
    await expect(detailsSheet).toContainText('Chan Da Hui');
    await expect(detailsSheet).toContainText('OCT MONTHLY');
    await expect(detailsSheet).toContainText('DEC MONTHLY');
    await expect(detailsSheet).toContainText('Popping');
    await expect(detailsSheet).toContainText('Hip Hop');
    await detailsSheet.getByRole('button', { name: 'CLOSE', exact: true }).click();
    await expect(detailsSheet).toBeHidden();

    // Open + ADD DANCER -> EXISTING DANCER -> search 23005147
    await page.getByRole('button', { name: /\+ ADD DANCER/i }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('tab', { name: /EXISTING DANCER/i }).click();
    await dialog.getByPlaceholder(/Search existing dancer by name or matric/i).fill('23005147');

    // Target defaults to DEC MONTHLY (newest active event), where dancer is already enrolled
    const targetSelect = dialog.getByLabel(/Target event/i);
    await expect(targetSelect).toHaveValue('evt-dec');
    const chanRowBtn = dialog.locator('button', { hasText: 'Chan Da Hui' }).first();
    await expect(chanRowBtn).toBeDisabled();
    await expect(chanRowBtn).toContainText('ALREADY IN EVENT');

    // Switch target to unenrolled LATIN WORKSHOP
    await targetSelect.selectOption('evt-latin');
    await expect(chanRowBtn).toBeEnabled();
    await chanRowBtn.click();

    await expect(dialog.getByText(/LINKED EXISTING DANCER: Chan Da Hui \(23005147\)/i)).toBeVisible();
    await expect(dialog.getByLabel(/Full name/i)).toHaveValue('Chan Da Hui');
    await expect(dialog.getByLabel(/Phone number/i)).toHaveValue('0128178863');
    await expect(dialog.getByLabel(/Email/i)).toHaveValue('dahui@um.edu.my');

    await dialog.getByLabel(/Latin/i).check();
    await dialog.getByRole('button', { name: /ENROLL DANCER/i }).click();

    await expect.poll(() => calls.find((c) => c.action === 'members.add')?.payload).toEqual({
      eventId: 'evt-latin',
      fullName: 'Chan Da Hui',
      matricRaw: '23005147',
      contact: '0128178863',
      email: 'dahui@um.edu.my',
      gender: 'Female',
      nationality: 'Malaysian',
      styleIds: ['style-latin'],
      linkExisting: true
    });

    await expect(dialog).toBeHidden();
    await expect(bodyRows).toHaveCount(1);
    await expect(bodyRows.first()).toContainText('LATIN WORKSHOP');
    await expect(bodyRows.first()).toContainText('Latin');
  });
});

test.describe('Returning dancer unified roster & enrollment — 360px phone', () => {
  test.use({ viewport: { width: 360, height: 800 } });

  test('renders unified row, DETAILS, and EXISTING DANCER enrollment with zero horizontal overflow at 360px', async ({
    page
  }) => {
    const calls = await setupReturningDancerMocks(page);
    await page.goto('/admin/members');

    await page.getByRole('button', { name: /Current event/i }).click();
    await page.getByRole('option', { name: /ALL EVENTS/i }).click();

    await expect(page.getByText(/ROSTER COUNT: 1 OF 1 DANCERS/i)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Chan Da Hui' })).toBeVisible();
    await expect(page.getByText(/OCT MONTHLY · DEC MONTHLY/i)).toBeVisible();
    await assertZeroHorizontalOverflow(page);

    // Open INFO -> verify both events & classes
    await page.getByRole('button', { name: /^INFO$/i }).click();
    const detailsSheet = page.getByRole('dialog');
    await expect(detailsSheet).toContainText('Chan Da Hui');
    await expect(detailsSheet).toContainText('OCT MONTHLY');
    await expect(detailsSheet).toContainText('DEC MONTHLY');
    await expect(detailsSheet).toContainText('Popping');
    await expect(detailsSheet).toContainText('Hip Hop');
    await assertZeroHorizontalOverflow(page);
    await detailsSheet.getByRole('button', { name: 'CLOSE', exact: true }).click();

    // Open + ADD DANCER -> EXISTING DANCER -> search 23005147 -> switch to LATIN WORKSHOP -> submit
    await page.getByRole('button', { name: /\+ ADD DANCER/i }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('tab', { name: /EXISTING DANCER/i }).click();
    await dialog.getByPlaceholder(/Search existing dancer by name or matric/i).fill('23005147');

    const targetSelect = dialog.getByLabel(/Target event/i);
    await expect(targetSelect).toHaveValue('evt-dec');
    const chanRowBtn = dialog.locator('button', { hasText: 'Chan Da Hui' }).first();
    await expect(chanRowBtn).toBeDisabled();
    await expect(chanRowBtn).toContainText('ALREADY IN EVENT');
    await assertZeroHorizontalOverflow(page);

    await targetSelect.selectOption('evt-latin');
    await expect(chanRowBtn).toBeEnabled();
    await chanRowBtn.click();

    await expect(dialog.getByText(/LINKED EXISTING DANCER: Chan Da Hui \(23005147\)/i)).toBeVisible();
    await dialog.getByLabel(/Latin/i).check();
    await assertZeroHorizontalOverflow(page);

    await dialog.getByRole('button', { name: /ENROLL DANCER/i }).click();
    await expect
      .poll(() => calls.find((c) => c.action === 'members.add')?.payload)
      .toMatchObject({
        eventId: 'evt-latin',
        matricRaw: '23005147',
        styleIds: ['style-latin'],
        linkExisting: true
      });
    await expect(dialog).toBeHidden();
  });
});
