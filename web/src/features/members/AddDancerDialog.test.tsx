import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DanceStyle, DancerDirectoryEntry, EventListItem } from '@umdsc/shared';
import { AddDancerDialog, normalizeMatricClient } from './AddDancerDialog';
import { ApiError } from '../../lib/api';

const mockCall = vi.fn();

vi.mock('../../lib/api', async () => {
  const actual = await vi.importActual<typeof import('../../lib/api')>('../../lib/api');
  return {
    ...actual,
    call: (...args: any[]) => mockCall(...args)
  };
});

const STYLES: DanceStyle[] = [
  {
    id: 'st_popping',
    name: 'Popping',
    aliases: [],
    colorKey: 'cyan',
    defaultWeekday: 1,
    defaultStart: '20:00',
    defaultEnd: '22:00',
    defaultInstructorId: 'inst1',
    defaultVenue: 'DK1',
    attendanceFolderId: 'f1',
    videoFolderId: 'vf1',
    id_unused: undefined,
    version: 1,
    updatedBy: 'admin',
    updatedAt: '2026-01-01',
    active: true
  } as DanceStyle,
  {
    id: 'st_latin',
    name: 'Latin',
    aliases: [],
    colorKey: 'pink',
    defaultWeekday: 3,
    defaultStart: '20:00',
    defaultEnd: '22:00',
    defaultInstructorId: 'inst2',
    defaultVenue: 'DK2',
    attendanceFolderId: 'f2',
    videoFolderId: 'vf2',
    version: 1,
    updatedBy: 'admin',
    updatedAt: '2026-01-01',
    active: true
  } as DanceStyle
];

const EVENTS: EventListItem[] = [
  {
    id: 'evt_nov',
    name: 'NOV LATIN WORKSHOP',
    nameKey: 'nov latin workshop',
    type: 'workshop',
    startDate: '2026-11-01',
    endDate: '2026-11-30',
    sourceSheetId: 's2',
    sourceTab: 'Form Responses 1',
    columnMapJson: '{}',
    classIndex: 5,
    styleIds: ['st_latin', 'st_popping'],
    styleInstructors: {},
    folderId: 'fld2',
    videoFolderId: 'vfld2',
    membersSpreadsheetId: 'ms2',
    status: 'active',
    sourceRowCount: 0,
    sourceLastRowHash: '',
    lastSyncAt: '',
    lastSyncError: '',
    memberCount: 5,
    folderMissing: false,
    version: 1,
    updatedBy: 'admin',
    updatedAt: '2026-11-01',
    active: true
  },
  {
    id: 'evt_oct',
    name: 'OCT CLASS',
    nameKey: 'oct class',
    type: 'monthly',
    startDate: '2026-10-01',
    endDate: '2026-10-31',
    sourceSheetId: 's1',
    sourceTab: 'Form Responses 1',
    columnMapJson: '{}',
    classIndex: 5,
    styleIds: ['st_popping'],
    styleInstructors: {},
    folderId: 'fld1',
    videoFolderId: 'vfld1',
    membersSpreadsheetId: 'ms1',
    status: 'active',
    sourceRowCount: 0,
    sourceLastRowHash: '',
    lastSyncAt: '',
    lastSyncError: '',
    memberCount: 10,
    folderMissing: false,
    version: 1,
    updatedBy: 'admin',
    updatedAt: '2026-10-01',
    active: true
  },
  {
    id: 'evt_arch',
    name: 'SEP ARCHIVED',
    nameKey: 'sep archived',
    type: 'monthly',
    startDate: '2026-09-01',
    endDate: '2026-09-30',
    sourceSheetId: 's0',
    sourceTab: 'Form Responses 1',
    columnMapJson: '{}',
    classIndex: 5,
    styleIds: ['st_popping'],
    styleInstructors: {},
    folderId: 'fld0',
    videoFolderId: 'vfld0',
    membersSpreadsheetId: 'ms0',
    status: 'archived',
    sourceRowCount: 0,
    sourceLastRowHash: '',
    lastSyncAt: '',
    lastSyncError: '',
    memberCount: 15,
    folderMissing: false,
    version: 1,
    updatedBy: 'admin',
    updatedAt: '2026-09-01',
    active: true
  }
];

function buildDirectory(targetEventId: string): DancerDirectoryEntry[] {
  return [
    {
      matricKey: '23005147',
      fullName: 'Chan Da Hui',
      eventIds: ['evt_oct', 'evt_arch'],
      eventNames: ['OCT CLASS', 'SEP ARCHIVED'],
      lastEventEnd: '2026-10-31',
      registeredInTargetEvent: targetEventId === 'evt_oct'
    },
    {
      matricKey: '24001122',
      fullName: 'Already Here Lee',
      eventIds: ['evt_nov'],
      eventNames: ['NOV LATIN WORKSHOP'],
      lastEventEnd: '2026-11-30',
      registeredInTargetEvent: targetEventId === 'evt_nov'
    }
  ];
}

describe('AddDancerDialog', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.clearAllMocks();
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });
  });

  const renderDialog = (props: Partial<React.ComponentProps<typeof AddDancerDialog>> = {}) =>
    render(
      <QueryClientProvider client={queryClient}>
        <AddDancerDialog
          events={EVENTS}
          styles={STYLES}
          defaultEventId="evt_nov"
          onClose={vi.fn()}
          onSaved={vi.fn()}
          {...props}
        />
      </QueryClientProvider>
    );

  it('normalizes matric numbers identically to backend normalizeMatric', () => {
    expect(normalizeMatricClient(' 23005147/1 ')).toBe('23005147');
    expect(normalizeMatricClient('u2300-5147 /2')).toBe('U23005147/2'.replace(/\/\d+$/, ''));
    expect(normalizeMatricClient('s210 0459-1/1')).toBe('S21004591');
  });

  it('searches EXISTING DANCER directory, disables ALREADY IN EVENT rows, auto-fills profile, and submits with linkExisting: true', async () => {
    const onSaved = vi.fn();
    mockCall.mockImplementation((action: string, payload: any) => {
      if (action === 'members.directory') {
        return Promise.resolve({ data: buildDirectory(payload?.eventId), dataVersion: 1 });
      }
      if (action === 'members.lookupProfile') {
        return Promise.resolve({
          data: {
            found: true,
            profile: {
              matricKey: '23005147',
              matricRaw: '23005147/1',
              fullName: 'Chan Da Hui',
              contact: '0123456789',
              email: 'chan@um.edu.my',
              gender: 'Female',
              nationality: 'Malaysian',
              eventIds: ['evt_oct', 'evt_arch'],
              eventNames: ['OCT CLASS', 'SEP ARCHIVED']
            }
          },
          dataVersion: 1
        });
      }
      if (action === 'members.add') {
        return Promise.resolve({ data: { memberId: 'M-23005147' }, dataVersion: 2 });
      }
      return Promise.resolve({ data: [], dataVersion: 1 });
    });

    renderDialog({ onSaved });

    // Switch to EXISTING DANCER mode
    const existingTab = screen.getByRole('tab', { name: /EXISTING DANCER/i });
    fireEvent.click(existingTab);
    expect(screen.getByText(/ENROLL EXISTING DANCER/i)).toBeInTheDocument();

    // Directory entries appear; Already Here Lee is disabled with ALREADY IN EVENT badge
    const alreadyBtn = (await screen.findByText(/Already Here Lee/i)).closest('button')!;
    expect(alreadyBtn).toBeDisabled();
    expect(within(alreadyBtn).getByText(/ALREADY IN EVENT/i)).toBeInTheDocument();

    // Search filters by name or matric
    const searchInput = screen.getByPlaceholderText(/Search existing dancer by name or matric/i);
    fireEvent.change(searchInput, { target: { value: '23005147' } });
    expect(screen.queryByText(/Already Here Lee/i)).not.toBeInTheDocument();

    // Click Chan Da Hui
    const chanBtn = screen.getByText(/Chan Da Hui/i).closest('button')!;
    expect(chanBtn).not.toBeDisabled();
    fireEvent.click(chanBtn);

    await waitFor(() =>
      expect(mockCall).toHaveBeenCalledWith('members.lookupProfile', { matricKey: '23005147' })
    );

    // Gold confirmation banner + all 6 fields auto-filled and editable
    expect(await screen.findByText(/LINKED EXISTING DANCER: Chan Da Hui \(23005147\)/i)).toBeInTheDocument();
    expect((screen.getByLabelText(/Full name/i) as HTMLInputElement).value).toBe('Chan Da Hui');
    expect((screen.getByLabelText(/Matric number/i) as HTMLInputElement).value).toBe('23005147/1');
    expect((screen.getByLabelText(/Phone number/i) as HTMLInputElement).value).toBe('0123456789');
    expect((screen.getByLabelText(/Email/i) as HTMLInputElement).value).toBe('chan@um.edu.my');
    expect((screen.getByLabelText(/Gender/i) as HTMLInputElement).value).toBe('Female');
    expect((screen.getByLabelText(/Nationality/i) as HTMLInputElement).value).toBe('Malaysian');

    // Edit phone number for the new event — keeps linkExisting active
    fireEvent.change(screen.getByLabelText(/Phone number/i), { target: { value: '0199998888' } });

    // Select Latin class & submit
    fireEvent.click(screen.getByLabelText(/Latin/i));
    fireEvent.click(screen.getByRole('button', { name: /ENROLL DANCER/i }));

    await waitFor(() =>
      expect(mockCall).toHaveBeenCalledWith('members.add', {
        eventId: 'evt_nov',
        fullName: 'Chan Da Hui',
        matricRaw: '23005147/1',
        contact: '0199998888',
        email: 'chan@um.edu.my',
        gender: 'Female',
        nationality: 'Malaysian',
        styleIds: ['st_latin'],
        linkExisting: true
      })
    );
    expect(onSaved).toHaveBeenCalled();
  });

  it('detects returning dancer in NEW DANCER mode on 23005147/1 suffix variant and links on one click', async () => {
    mockCall.mockImplementation((action: string, payload: any) => {
      if (action === 'members.directory') {
        return Promise.resolve({ data: buildDirectory(payload?.eventId), dataVersion: 1 });
      }
      if (action === 'members.lookupProfile') {
        return Promise.resolve({
          data: {
            found: true,
            profile: {
              matricKey: '23005147',
              matricRaw: '23005147',
              fullName: 'Chan Da Hui',
              contact: '0123456789',
              email: 'chan@um.edu.my',
              gender: 'Female',
              nationality: 'Malaysian',
              eventIds: ['evt_oct'],
              eventNames: ['OCT CLASS']
            }
          },
          dataVersion: 1
        });
      }
      if (action === 'members.add') {
        return Promise.resolve({ data: { memberId: 'M-23005147' }, dataVersion: 2 });
      }
      return Promise.resolve({ data: [], dataVersion: 1 });
    });

    renderDialog();
    await waitFor(() => expect(mockCall).toHaveBeenCalledWith('members.directory', { eventId: 'evt_nov' }));

    fireEvent.change(screen.getByLabelText(/Matric number/i), { target: { value: '23005147/1' } });

    const banner = await screen.findByTestId('returning-dancer-banner');
    expect(banner).toHaveTextContent(/Returning dancer found: Chan Da Hui/i);
    expect(banner).toHaveTextContent(/Enrolling will link this event under their existing matric and registered name/i);
    const linkBtn = within(banner).getByRole('button', { name: /AUTO-FILL & LINK CHAN DA HUI/i });
    fireEvent.click(linkBtn);

    await waitFor(() =>
      expect(mockCall).toHaveBeenCalledWith('members.lookupProfile', { matricKey: '23005147' })
    );
    expect(await screen.findByText(/LINKED EXISTING DANCER: Chan Da Hui/i)).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText(/Latin/i));
    fireEvent.click(screen.getByRole('button', { name: /ENROLL DANCER/i }));

    await waitFor(() =>
      expect(mockCall).toHaveBeenCalledWith(
        'members.add',
        expect.objectContaining({ linkExisting: true, matricRaw: '23005147' })
      )
    );
  });

  it('clears linkedExisting when matric number is edited to a different student', async () => {
    mockCall.mockImplementation((action: string, payload: any) => {
      if (action === 'members.directory') {
        return Promise.resolve({ data: buildDirectory(payload?.eventId), dataVersion: 1 });
      }
      if (action === 'members.lookupProfile') {
        return Promise.resolve({
          data: {
            found: true,
            profile: {
              matricKey: '23005147',
              matricRaw: '23005147',
              fullName: 'Chan Da Hui',
              contact: '0123456789',
              email: 'chan@um.edu.my',
              gender: 'Female',
              nationality: 'Malaysian',
              eventIds: ['evt_oct'],
              eventNames: ['OCT CLASS']
            }
          },
          dataVersion: 1
        });
      }
      if (action === 'members.add') {
        return Promise.resolve({ data: { memberId: 'M-25009999' }, dataVersion: 2 });
      }
      return Promise.resolve({ data: [], dataVersion: 1 });
    });

    renderDialog();
    fireEvent.click(screen.getByRole('tab', { name: /EXISTING DANCER/i }));
    const chanBtn = (await screen.findByText(/Chan Da Hui/i)).closest('button')!;
    fireEvent.click(chanBtn);

    expect(await screen.findByText(/LINKED EXISTING DANCER: Chan Da Hui/i)).toBeInTheDocument();

    // Edit matric to a completely different student
    fireEvent.change(screen.getByLabelText(/Matric number/i), { target: { value: '25009999' } });
    expect(screen.queryByText(/LINKED EXISTING DANCER/i)).not.toBeInTheDocument();

    // Submit should read ADD DANCER and omit linkExisting
    fireEvent.change(screen.getByLabelText(/Full name/i), { target: { value: 'Brand New' } });
    fireEvent.click(screen.getByLabelText(/Latin/i));
    fireEvent.click(screen.getByRole('button', { name: /ADD DANCER/i }));

    await waitFor(() =>
      expect(mockCall).toHaveBeenCalledWith('members.add', {
        eventId: 'evt_nov',
        fullName: 'Brand New',
        matricRaw: '25009999',
        contact: '0123456789',
        email: 'chan@um.edu.my',
        gender: 'Female',
        nationality: 'Malaysian',
        styleIds: ['st_latin']
      })
    );
  });

  it('warns and disables submit when switching Target Event to one the linked dancer already joined', async () => {
    mockCall.mockImplementation((action: string, payload: any) => {
      if (action === 'members.directory') {
        return Promise.resolve({ data: buildDirectory(payload?.eventId), dataVersion: 1 });
      }
      if (action === 'members.lookupProfile') {
        return Promise.resolve({
          data: {
            found: true,
            profile: {
              matricKey: '23005147',
              matricRaw: '23005147',
              fullName: 'Chan Da Hui',
              contact: '0123456789',
              email: 'chan@um.edu.my',
              gender: 'Female',
              nationality: 'Malaysian',
              eventIds: ['evt_oct'],
              eventNames: ['OCT CLASS']
            }
          },
          dataVersion: 1
        });
      }
      return Promise.resolve({ data: [], dataVersion: 1 });
    });

    renderDialog({ defaultEventId: 'evt_nov' });
    fireEvent.click(screen.getByRole('tab', { name: /EXISTING DANCER/i }));
    const chanBtn = (await screen.findByText(/Chan Da Hui/i)).closest('button')!;
    fireEvent.click(chanBtn);

    expect(await screen.findByText(/LINKED EXISTING DANCER: Chan Da Hui/i)).toBeInTheDocument();

    // Switch target event to evt_oct (which Chan Da Hui already joined)
    fireEvent.change(screen.getByLabelText(/Target event/i), { target: { value: 'evt_oct' } });

    await waitFor(() => {
      expect(screen.getByText(/already registered in OCT CLASS/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /ENROLL DANCER/i })).toBeDisabled();
    });
  });

  it('offers one-click USE <NAME> & AUTO-FILL recovery on EXISTING_DANCER_NAME_MISMATCH error', async () => {
    mockCall.mockImplementation((action: string, payload: any) => {
      if (action === 'members.directory') {
        return Promise.resolve({ data: [], dataVersion: 1 });
      }
      if (action === 'members.add') {
        return Promise.reject(
          new ApiError('VALIDATION', 'Matric 23005147/1 already belongs to Chan Da Hui', false, {
            kind: 'EXISTING_DANCER_NAME_MISMATCH',
            existingMatricKey: '23005147',
            existingFullName: 'Chan Da Hui',
            existingEventIds: ['evt_oct'],
            existingEventNames: ['OCT CLASS']
          })
        );
      }
      if (action === 'members.lookupProfile' && payload?.matricKey === '23005147') {
        return Promise.resolve({
          data: {
            found: true,
            profile: {
              matricKey: '23005147',
              matricRaw: '23005147',
              fullName: 'Chan Da Hui',
              contact: '0123456789',
              email: 'chan@um.edu.my',
              gender: 'Female',
              nationality: 'Malaysian',
              eventIds: ['evt_oct'],
              eventNames: ['OCT CLASS']
            }
          },
          dataVersion: 1
        });
      }
      return Promise.resolve({ data: [], dataVersion: 1 });
    });

    renderDialog();
    fireEvent.change(screen.getByLabelText(/Full name/i), { target: { value: 'Different Person' } });
    fireEvent.change(screen.getByLabelText(/Matric number/i), { target: { value: '23005147/1' } });
    fireEvent.click(screen.getByLabelText(/Latin/i));
    fireEvent.click(screen.getByRole('button', { name: /ADD DANCER/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/already belongs to Chan Da Hui/i);
    const recoverBtn = await screen.findByRole('button', { name: /USE CHAN DA HUI & AUTO-FILL/i });
    fireEvent.click(recoverBtn);

    await waitFor(() =>
      expect(mockCall).toHaveBeenCalledWith('members.lookupProfile', { matricKey: '23005147' })
    );
    expect(await screen.findByText(/LINKED EXISTING DANCER: Chan Da Hui/i)).toBeInTheDocument();
    expect((screen.getByLabelText(/Full name/i) as HTMLInputElement).value).toBe('Chan Da Hui');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('pre-fills initialDancer immediately without redundant lookupProfile and picks unenrolled active event', async () => {
    mockCall.mockImplementation((action: string, payload: any) => {
      if (action === 'members.directory') {
        return Promise.resolve({ data: buildDirectory(payload?.eventId), dataVersion: 1 });
      }
      return Promise.resolve({ data: [], dataVersion: 1 });
    });

    renderDialog({
      defaultEventId: 'evt_oct',
      initialMode: 'existing',
      initialDancer: {
        matricKey: '23005147',
        matricRaw: '23005147',
        fullName: 'Chan Da Hui',
        contact: '0123456789',
        email: 'chan@um.edu.my',
        gender: 'Female',
        nationality: 'Malaysian',
        eventIds: ['evt_oct'],
        eventNames: ['OCT CLASS']
      }
    });

    // Automatically defaults to evt_nov (first active event NOT in initialDancer.eventIds)
    expect((screen.getByLabelText(/Target event/i) as HTMLSelectElement).value).toBe('evt_nov');
    expect(screen.getByText(/LINKED EXISTING DANCER: Chan Da Hui/i)).toBeInTheDocument();
    expect((screen.getByLabelText(/Full name/i) as HTMLInputElement).value).toBe('Chan Da Hui');
    expect((screen.getByLabelText(/Phone number/i) as HTMLInputElement).value).toBe('0123456789');

    await waitFor(() =>
      expect(mockCall).toHaveBeenCalledWith('members.directory', { eventId: 'evt_nov' })
    );
    expect(mockCall).not.toHaveBeenCalledWith('members.lookupProfile', expect.anything());
  });

  it('disables submit and blocks Enter submission while members.lookupProfile is pending, then submits after resolve', async () => {
    let resolveLookup!: (value: any) => void;
    const lookupPromise = new Promise((resolve) => {
      resolveLookup = resolve;
    });

    mockCall.mockImplementation((action: string, payload: any) => {
      if (action === 'members.directory') {
        return Promise.resolve({ data: buildDirectory(payload?.eventId), dataVersion: 1 });
      }
      if (action === 'members.lookupProfile') {
        return lookupPromise;
      }
      if (action === 'members.add') {
        return Promise.resolve({ data: { memberId: 'M-23005147' }, dataVersion: 2 });
      }
      return Promise.resolve({ data: [], dataVersion: 1 });
    });

    const onSaved = vi.fn();
    renderDialog({ onSaved });

    fireEvent.click(screen.getByRole('tab', { name: /EXISTING DANCER/i }));
    const chanBtn = (await screen.findByText(/Chan Da Hui/i)).closest('button')!;
    fireEvent.click(chanBtn);

    // Select a class while lookup is still pending
    fireEvent.click(screen.getByLabelText(/Latin/i));

    const loadingSubmitBtn = screen.getByRole('button', { name: /LOADING PROFILE/i });
    expect(loadingSubmitBtn).toBeDisabled();

    // Attempting to submit the form (e.g. pressing Enter) while loadingProfile is true must NOT call members.add
    fireEvent.submit(loadingSubmitBtn.closest('form')!);
    expect(mockCall).not.toHaveBeenCalledWith('members.add', expect.anything());

    // Now resolve profile lookup
    resolveLookup({
      data: {
        found: true,
        profile: {
          matricKey: '23005147',
          matricRaw: '23005147',
          fullName: 'Chan Da Hui',
          contact: '0123456789',
          email: 'chan@um.edu.my',
          gender: 'Female',
          nationality: 'Malaysian',
          eventIds: ['evt_oct'],
          eventNames: ['OCT CLASS']
        }
      },
      dataVersion: 1
    });

    const enrollBtn = await screen.findByRole('button', { name: /ENROLL DANCER/i });
    await waitFor(() => expect(enrollBtn).not.toBeDisabled());
    expect((screen.getByLabelText(/Phone number/i) as HTMLInputElement).value).toBe('0123456789');

    fireEvent.click(enrollBtn);
    await waitFor(() =>
      expect(mockCall).toHaveBeenCalledWith(
        'members.add',
        expect.objectContaining({
          contact: '0123456789',
          email: 'chan@um.edu.my',
          linkExisting: true
        })
      )
    );
    expect(onSaved).toHaveBeenCalled();
  });

  it('shows non-blocking notice when members.lookupProfile rejects and still allows manual fill + submit', async () => {
    mockCall.mockImplementation((action: string, payload: any) => {
      if (action === 'members.directory') {
        return Promise.resolve({ data: buildDirectory(payload?.eventId), dataVersion: 1 });
      }
      if (action === 'members.lookupProfile') {
        return Promise.reject(new Error('Network error'));
      }
      if (action === 'members.add') {
        return Promise.resolve({ data: { memberId: 'M-23005147' }, dataVersion: 2 });
      }
      return Promise.resolve({ data: [], dataVersion: 1 });
    });

    const onSaved = vi.fn();
    renderDialog({ onSaved });

    fireEvent.click(screen.getByRole('tab', { name: /EXISTING DANCER/i }));
    const chanBtn = (await screen.findByText(/Chan Da Hui/i)).closest('button')!;
    fireEvent.click(chanBtn);

    expect(
      await screen.findByText(/Could not load saved contact details — you can enter them manually below\./i)
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Phone number/i), { target: { value: '0121112222' } });
    fireEvent.click(screen.getByLabelText(/Latin/i));

    const enrollBtn = screen.getByRole('button', { name: /ENROLL DANCER/i });
    expect(enrollBtn).not.toBeDisabled();
    fireEvent.click(enrollBtn);

    await waitFor(() =>
      expect(mockCall).toHaveBeenCalledWith(
        'members.add',
        expect.objectContaining({
          contact: '0121112222',
          linkExisting: true
        })
      )
    );
    expect(onSaved).toHaveBeenCalled();
  });
});
