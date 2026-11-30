// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { DanceStyle, Instructor } from '@umdsc/shared';
import { InstructorsPage } from './InstructorsPage';

const mockApiPost = vi.fn();
vi.mock('../../lib/api', () => ({
  call: (...args: any[]) => mockApiPost(...args),
  api: {
    post: (...args: any[]) => mockApiPost(...args)
  },
  errorMessage: (err: any) => (err instanceof Error ? err.message : String(err)),
  newOpId: () => 'op-test-1'
}));

const mockStyles: DanceStyle[] = [
  {
    id: 'st-latin',
    name: 'Latin',
    aliases: ['latin'],
    colorKey: 'pink',
    defaultWeekday: null,
    defaultStart: '20:00',
    defaultEnd: '22:00',
    defaultInstructorId: '',
    defaultVenue: '',
    attendanceFolderId: 'fld-1',
    videoFolderId: 'fld-2',
    version: 1,
    updatedBy: 'admin',
    updatedAt: '2026-11-30T00:00:00Z',
    active: true
  },
  {
    id: 'st-samba',
    name: 'LATIN (SAMBA)',
    aliases: ['samba'],
    colorKey: 'gold',
    defaultWeekday: null,
    defaultStart: '20:00',
    defaultEnd: '22:00',
    defaultInstructorId: '',
    defaultVenue: '',
    attendanceFolderId: 'fld-3',
    videoFolderId: 'fld-4',
    version: 1,
    updatedBy: 'admin',
    updatedAt: '2026-11-30T00:00:00Z',
    active: true
  }
];

const mockInstructors: Instructor[] = [
  {
    id: 'inst-haydrien',
    name: 'Haydrien Chin',
    contact: '+60123456789',
    color: 'orange',
    styleIds: ['st-latin'],
    version: 1,
    updatedBy: 'admin',
    updatedAt: '2026-11-30T00:00:00Z',
    active: true
  }
];

describe('InstructorsPage live duplicate match notice', () => {
  let queryClient: QueryClient;
  let serverInstructors: Instructor[];

  beforeEach(() => {
    vi.clearAllMocks();
    serverInstructors = [...mockInstructors];
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });

    mockApiPost.mockImplementation(async (action: string, payload?: any) => {
      if (action === 'instructors.list') return { data: serverInstructors, dataVersion: 1 };
      if (action === 'styles.list') return { data: mockStyles, dataVersion: 1 };
      if (action === 'events.list') return { data: [], dataVersion: 1 };
      if (action === 'instructors.drivePhotos') return { data: { files: [] }, dataVersion: 1 };
      if (action === 'instructors.create') {
        const merged: Instructor = {
          ...serverInstructors[0],
          styleIds: [...new Set([...serverInstructors[0].styleIds, ...(payload?.styleIds || [])])],
          version: 2
        };
        serverInstructors = [merged];
        return { data: merged, dataVersion: 2 };
      }
      return { data: [], dataVersion: 1 };
    });
  });

  const renderPage = () =>
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <InstructorsPage />
        </MemoryRouter>
      </QueryClientProvider>
    );

  it('displays live duplicate hint and updates button label when creating an instructor matching an existing active name', async () => {
    renderPage();

    await waitFor(() => {
      expect(screen.getByText('Haydrien Chin')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /\+ NEW INSTRUCTOR/i }));

    const nameInput = screen.getByLabelText(/Full Name/i);
    expect(screen.queryByTestId('instructor-duplicate-hint')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^SAVE INSTRUCTOR$/i })).toBeInTheDocument();

    fireEvent.change(nameInput, { target: { value: '  haydrien   chin ' } });

    const hint = await screen.findByTestId('instructor-duplicate-hint');
    expect(hint).toHaveAttribute('role', 'status');
    expect(hint).toHaveTextContent(
      /Existing instructor detected: Haydrien Chin \(Latin\)\. Saving will merge the newly selected dance style\(s\) into their existing profile instead of creating a duplicate\./i
    );
    const mergeBtn = screen.getByRole('button', { name: /MERGE & ADD STYLES/i });
    expect(mergeBtn).toBeInTheDocument();

    // Select LATIN (SAMBA) and submit merge
    fireEvent.click(screen.getByRole('button', { name: 'LATIN (SAMBA)' }));
    fireEvent.click(mergeBtn);

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledWith(
        'instructors.create',
        expect.objectContaining({
          name: 'haydrien   chin',
          styleIds: ['st-samba']
        }),
        expect.objectContaining({ opId: 'op-test-1' })
      );
    });

    await waitFor(() => {
      expect(screen.queryByTestId('instructor-duplicate-hint')).not.toBeInTheDocument();
    });
    const cached = queryClient.getQueryData<Instructor[]>(['instructors']) || [];
    expect(cached).toHaveLength(1);
    expect(cached[0].styleIds).toEqual(['st-latin', 'st-samba']);
    expect(screen.getAllByText('Haydrien Chin')).toHaveLength(1);
    expect(screen.getByText('LATIN (SAMBA)')).toBeInTheDocument();
  });

  it('does not show duplicate hint when editing an existing instructor', async () => {
    renderPage();

    await waitFor(() => {
      expect(screen.getByText('Haydrien Chin')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /^EDIT$/i }));

    expect(screen.getByLabelText(/Full Name/i)).toHaveValue('Haydrien Chin');
    expect(screen.queryByTestId('instructor-duplicate-hint')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^SAVE INSTRUCTOR$/i })).toBeInTheDocument();
  });
});
