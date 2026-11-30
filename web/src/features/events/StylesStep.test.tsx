// @vitest-environment jsdom
import { useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { DanceStyle, Instructor } from '@umdsc/shared';
import { StylesStep } from './steps/StylesStep';
import { emptyDraft, type EventDraft } from './eventDraft';

const mockCall = vi.fn();
vi.mock('../../lib/api', () => ({
  call: (...args: any[]) => mockCall(...args),
  errorMessage: (err: any) => (err instanceof Error ? err.message : String(err))
}));

const makeStyle = (id: string, name: string, active = true): DanceStyle => ({
  id,
  name,
  aliases: [name.toLowerCase()],
  colorKey: 'cyan',
  defaultWeekday: null,
  defaultStart: '20:00',
  defaultEnd: '22:00',
  defaultInstructorId: '',
  defaultVenue: '',
  attendanceFolderId: 'fld-att',
  videoFolderId: 'fld-vid',
  version: 1,
  updatedBy: 'admin',
  updatedAt: '2026-11-30T00:00:00Z',
  active
});

const makeInstructor = (id: string, name: string, styleIds: string[], active = true): Instructor => ({
  id,
  name,
  contact: '+60123456789',
  styleIds,
  version: 1,
  updatedBy: 'admin',
  updatedAt: '2026-11-30T00:00:00Z',
  active
});

const STYLES: DanceStyle[] = [
  makeStyle('st-latin', 'Latin'),
  makeStyle('st-samba', 'LATIN (SAMBA)'),
  makeStyle('st-pop', 'Popping'),
  makeStyle('st-legacy', 'Legacy Jazz', false)
];

function WizardStylesHarness({
  initialDraft,
  styles = STYLES
}: {
  initialDraft: EventDraft;
  styles?: DanceStyle[];
}) {
  const [draft, setDraft] = useState<EventDraft>(initialDraft);
  const { data: instructors = [] } = useQuery<Instructor[]>({
    queryKey: ['instructors'],
    queryFn: async () => (await mockCall('instructors.list')).data
  });

  return (
    <StylesStep
      draft={draft}
      onChange={patch => setDraft(d => ({ ...d, ...patch }))}
      onNext={vi.fn()}
      onBack={vi.fn()}
      isEdit={false}
      events={[]}
      styles={styles}
      instructors={instructors}
    />
  );
}

describe('StylesStep InstructorPicker cross-style selection & dedup hints', () => {
  let queryClient: QueryClient;
  let serverInstructors: Instructor[];

  beforeEach(() => {
    vi.clearAllMocks();
    serverInstructors = [
      makeInstructor('inst-haydrien', 'Haydrien Chin', ['st-latin', 'st-legacy']),
      makeInstructor('inst-carmen', 'Carmen Loh', ['st-pop']),
      makeInstructor('inst-inactive', 'Old Coach', ['st-latin'], false)
    ];

    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });
    queryClient.setQueryData(['instructors'], serverInstructors);

    mockCall.mockImplementation(async (action: string, payload?: any) => {
      if (action === 'instructors.list') {
        return { data: serverInstructors, dataVersion: 2 };
      }
      if (action === 'instructors.addStyle') {
        const updated = {
          ...serverInstructors.find(i => i.id === payload.id)!,
          styleIds: [...new Set([...(serverInstructors.find(i => i.id === payload.id)?.styleIds || []), payload.styleId])],
          version: 2
        };
        serverInstructors = serverInstructors.map(i => (i.id === updated.id ? updated : i));
        return { data: updated, dataVersion: 3 };
      }
      if (action === 'instructors.create') {
        const existing = serverInstructors.find(
          i => i.active && i.name.trim().toLowerCase().replace(/\s+/g, ' ') === payload.name.trim().toLowerCase().replace(/\s+/g, ' ')
        );
        if (existing) {
          const merged: Instructor = {
            ...existing,
            styleIds: [...new Set([...existing.styleIds, ...(payload.styleIds || [])])],
            version: existing.version + 1
          };
          serverInstructors = serverInstructors.map(i => (i.id === merged.id ? merged : i));
          return { data: merged, dataVersion: 3 };
        }
        const created = makeInstructor('inst-new', payload.name, payload.styleIds || []);
        serverInstructors = [...serverInstructors, created];
        return { data: created, dataVersion: 3 };
      }
      return { data: [], dataVersion: 1 };
    });
  });

  const renderStep = (draftOverrides: Partial<EventDraft> = {}) => {
    const draft: EventDraft = {
      ...emptyDraft('2026-11-30'),
      styleIds: ['st-samba'],
      ...draftOverrides
    };
    return render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <WizardStylesHarness initialDraft={draft} />
        </MemoryRouter>
      </QueryClientProvider>
    );
  };

  it('renders + EXISTING INSTRUCTOR button for other-style active instructors and reveals searchable list with style badges', async () => {
    renderStep();

    const toggleBtn = await screen.findByTestId('toggle-existing-inst-st-samba');
    expect(toggleBtn).toHaveTextContent(/\+ EXISTING INSTRUCTOR \(2\)/i);
    expect(screen.queryByTestId('existing-inst-panel-st-samba')).not.toBeInTheDocument();

    fireEvent.click(toggleBtn);

    const panel = screen.getByTestId('existing-inst-panel-st-samba');
    expect(panel).toBeInTheDocument();
    expect(within(panel).getByText(/ADD EXISTING INSTRUCTOR TO LATIN \(SAMBA\)/i)).toBeInTheDocument();
    expect(within(panel).getByText('Haydrien Chin')).toBeInTheDocument();
    expect(within(panel).getByText('Latin')).toBeInTheDocument();
    expect(within(panel).queryByText('Legacy Jazz')).not.toBeInTheDocument();
    expect(within(panel).queryByText('st-legacy')).not.toBeInTheDocument();
    expect(within(panel).getByText('Carmen Loh')).toBeInTheDocument();
    expect(within(panel).getByText('Popping')).toBeInTheDocument();
    expect(within(panel).queryByText('Old Coach')).not.toBeInTheDocument();
    expect(toggleBtn).toHaveTextContent(/CLOSE EXISTING/i);
  });

  it('filters other-style instructors by search input and adds + selects via instructors.addStyle', async () => {
    renderStep();

    fireEvent.click(await screen.findByTestId('toggle-existing-inst-st-samba'));

    const searchInput = screen.getByLabelText(/Search existing instructors for LATIN \(SAMBA\)/i);
    expect(searchInput.className).toContain('min-h-[44px]');
    fireEvent.change(searchInput, { target: { value: 'haydrien' } });

    const panel = screen.getByTestId('existing-inst-panel-st-samba');
    expect(within(panel).getByText('Haydrien Chin')).toBeInTheDocument();
    expect(within(panel).queryByText('Carmen Loh')).not.toBeInTheDocument();

    // Also supports searching by existing dance style name
    fireEvent.change(searchInput, { target: { value: 'popping' } });
    expect(within(panel).getByText('Carmen Loh')).toBeInTheDocument();
    expect(within(panel).queryByText('Haydrien Chin')).not.toBeInTheDocument();

    // Deactivated legacy style should not be searchable either
    fireEvent.change(searchInput, { target: { value: 'legacy' } });
    expect(within(panel).queryByText('Haydrien Chin')).not.toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: 'latin' } });
    const addBtn = screen.getByTestId('add-existing-inst-st-samba-inst-haydrien');
    fireEvent.click(addBtn);

    await waitFor(() => {
      expect(mockCall).toHaveBeenCalledWith('instructors.addStyle', {
        id: 'inst-haydrien',
        styleId: 'st-samba'
      });
    });

    await waitFor(() => {
      expect(screen.getByRole('checkbox', { name: 'Haydrien Chin' })).toBeChecked();
    });
    expect(screen.getByRole('status')).toHaveTextContent(/Added LATIN \(SAMBA\) to Haydrien Chin and selected\./i);
    const cached = queryClient.getQueryData<Instructor[]>(['instructors']) || [];
    expect(cached.filter(i => i.id === 'inst-haydrien')).toHaveLength(1);
    expect(cached.find(i => i.id === 'inst-haydrien')?.styleIds).toEqual(['st-latin', 'st-legacy', 'st-samba']);
  });

  it('shows live duplicate hint in + NEW INSTRUCTOR, executes quick shortcut, and upserts cache on submit without duplicating', async () => {
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    renderStep();

    // Open + NEW INSTRUCTOR for LATIN (SAMBA)
    fireEvent.click(screen.getByRole('button', { name: /\+ NEW INSTRUCTOR/i }));

    const nameInput = screen.getByLabelText(/Instructor Name/i);
    const contactInput = screen.getByLabelText(/Instructor Contact/i);
    const emailInput = screen.getByLabelText(/Instructor Email/i);

    expect(nameInput.className).toContain('min-h-[44px]');
    expect(contactInput.className).toContain('min-h-[44px]');
    expect(emailInput.className).toContain('min-h-[44px]');

    // Type messy spacing & lowercase matching Haydrien Chin
    fireEvent.change(nameInput, { target: { value: '  haydrien   chin ' } });

    const hint = await screen.findByTestId('existing-match-hint-st-samba');
    expect(hint).toHaveAttribute('role', 'status');
    expect(hint).toHaveTextContent(
      /Existing instructor detected: Haydrien Chin \(Latin\)\. Saving will add LATIN \(SAMBA\) to their profile instead of creating a duplicate\./i
    );

    const shortcutBtn = within(hint).getByRole('button', { name: /ADD LATIN \(SAMBA\) TO HAYDRIEN CHIN/i });
    fireEvent.click(shortcutBtn);

    await waitFor(() => {
      expect(mockCall).toHaveBeenCalledWith('instructors.addStyle', {
        id: 'inst-haydrien',
        styleId: 'st-samba'
      });
    });
    await waitFor(() => {
      expect(screen.getByRole('checkbox', { name: 'Haydrien Chin' })).toBeChecked();
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['bootstrap'] });
    expect(screen.queryByTestId('existing-match-hint-st-samba')).not.toBeInTheDocument();

    // Re-open + NEW INSTRUCTOR after deliberately unchecking Haydrien Chin so SELECT exercises onToggle
    const haydrienBox = screen.getByRole('checkbox', { name: 'Haydrien Chin' });
    fireEvent.click(haydrienBox);
    expect(haydrienBox).not.toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: /\+ NEW INSTRUCTOR/i }));
    fireEvent.change(screen.getByLabelText(/Instructor Name/i), { target: { value: 'HAYDRIEN CHIN' } });

    const alreadyHint = await screen.findByTestId('existing-match-hint-st-samba');
    expect(alreadyHint).toHaveTextContent(/Haydrien Chin already teaches LATIN \(SAMBA\)\./i);
    const selectShortcut = within(alreadyHint).getByRole('button', { name: /SELECT HAYDRIEN CHIN/i });
    const addStyleCallsBefore = mockCall.mock.calls.filter(c => c[0] === 'instructors.addStyle').length;
    fireEvent.click(selectShortcut);
    expect(mockCall.mock.calls.filter(c => c[0] === 'instructors.addStyle')).toHaveLength(addStyleCallsBefore);
    expect(screen.getByRole('checkbox', { name: 'Haydrien Chin' })).toBeChecked();

    // Now test full submit path when Carmen Loh (currently Popping only) is submitted via + NEW INSTRUCTOR
    fireEvent.click(screen.getByRole('button', { name: /\+ NEW INSTRUCTOR/i }));
    fireEvent.change(screen.getByLabelText(/Instructor Name/i), { target: { value: '  carmen  loh ' } });
    fireEvent.change(screen.getByLabelText(/Instructor Contact/i), { target: { value: '+60198887777' } });
    fireEvent.click(screen.getByRole('button', { name: /ADD & SELECT/i }));

    await waitFor(() => {
      expect(mockCall).toHaveBeenCalledWith(
        'instructors.create',
        expect.objectContaining({
          name: 'carmen  loh',
          styleIds: ['st-samba']
        })
      );
    });

    await waitFor(() => {
      expect(screen.getByRole('checkbox', { name: 'Carmen Loh' })).toBeChecked();
    });
    const cachedAfterCreate = queryClient.getQueryData<Instructor[]>(['instructors']) || [];
    expect(cachedAfterCreate.filter(i => i.id === 'inst-carmen')).toHaveLength(1);
    expect(cachedAfterCreate).toHaveLength(3);
  });

  it('closes the other inline panel on toggle, hides toggle when none left, and displays alert on addStyle error', async () => {
    mockCall.mockImplementation(async (action: string) => {
      if (action === 'instructors.addStyle') {
        throw new Error('Permission denied');
      }
      return { data: serverInstructors, dataVersion: 2 };
    });

    renderStep();

    fireEvent.click(await screen.findByTestId('toggle-existing-inst-st-samba'));
    expect(screen.getByTestId('existing-inst-panel-st-samba')).toBeInTheDocument();

    // Opening + NEW INSTRUCTOR closes + EXISTING INSTRUCTOR
    fireEvent.click(screen.getByRole('button', { name: /\+ NEW INSTRUCTOR/i }));
    expect(screen.queryByTestId('existing-inst-panel-st-samba')).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Instructor Name/i)).toBeInTheDocument();

    // Opening + EXISTING INSTRUCTOR closes + NEW INSTRUCTOR
    fireEvent.click(screen.getByTestId('toggle-existing-inst-st-samba'));
    expect(screen.queryByLabelText(/Instructor Name/i)).not.toBeInTheDocument();
    expect(screen.getByTestId('existing-inst-panel-st-samba')).toBeInTheDocument();

    // Error on addStyle shows alert
    fireEvent.click(screen.getByTestId('add-existing-inst-st-samba-inst-haydrien'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Permission denied/i);

    // When all active instructors already teach st-samba, toggle button is hidden
    queryClient.setQueryData(
      ['instructors'],
      serverInstructors.map(i => (i.active ? { ...i, styleIds: ['st-samba'] } : i))
    );
    await waitFor(() => {
      expect(screen.queryByTestId('toggle-existing-inst-st-samba')).not.toBeInTheDocument();
    });
  });

  it('updates draft selection and closes panel immediately without waiting for background refetches', async () => {
    let resolvePendingList!: (val: { data: Instructor[]; dataVersion: number }) => void;
    const pendingRefetch = new Promise<{ data: Instructor[]; dataVersion: number }>((resolve) => {
      resolvePendingList = resolve;
    });
    let listCalls = 0;

    // Seed another active st-samba instructor so auto-tick (candidates.length === 1) cannot mask onToggle
    serverInstructors = [
      ...serverInstructors,
      makeInstructor('inst-existing-samba', 'Kelvin', ['st-samba'])
    ];
    queryClient.setQueryData(['instructors'], serverInstructors);

    mockCall.mockImplementation(async (action: string, payload?: any) => {
      if (action === 'instructors.list') {
        listCalls++;
        if (listCalls >= 1) return pendingRefetch;
        return { data: serverInstructors, dataVersion: 2 };
      }
      if (action === 'instructors.addStyle') {
        const updated = {
          ...serverInstructors.find(i => i.id === payload.id)!,
          styleIds: ['st-latin', 'st-legacy', 'st-samba'],
          version: 2
        };
        serverInstructors = serverInstructors.map(i => (i.id === updated.id ? updated : i));
        return { data: updated, dataVersion: 3 };
      }
      return { data: [], dataVersion: 1 };
    });

    renderStep();

    fireEvent.click(await screen.findByTestId('toggle-existing-inst-st-samba'));
    fireEvent.click(screen.getByTestId('add-existing-inst-st-samba-inst-haydrien'));

    await waitFor(() => {
      expect(screen.getByRole('checkbox', { name: 'Haydrien Chin' })).toBeChecked();
    });
    expect(screen.queryByTestId('existing-inst-panel-st-samba')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/Added LATIN \(SAMBA\) to Haydrien Chin and selected\./i);

    resolvePendingList({ data: serverInstructors, dataVersion: 3 });
  });
});
