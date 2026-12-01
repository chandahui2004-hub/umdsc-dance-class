// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { DanceStyle, Instructor } from '@umdsc/shared';
import { InstructorsPage } from './InstructorsPage';
import { session } from '../../lib/session';

const mockApiPost = vi.fn();
vi.mock('../../lib/api', () => ({
  call: (...args: any[]) => mockApiPost(...args),
  api: {
    post: (...args: any[]) => mockApiPost(...args)
  },
  errorMessage: (err: any) => (err instanceof Error ? err.message : String(err)),
  newOpId: () => 'op-test-1'
}));

const mockCutOutPerson = vi.fn();
vi.mock('../../lib/media/removeBackground', () => ({
  cutOutPerson: (...args: any[]) => mockCutOutPerson(...args)
}));

const mockOptimizeInstructorPhoto = vi.fn();
vi.mock('../../lib/instructorPhotos', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/instructorPhotos')>();
  return {
    ...actual,
    fetchGoogleDrivePhotos: vi.fn().mockResolvedValue([]),
    optimizeInstructorPhoto: (...args: any[]) => mockOptimizeInstructorPhoto(...args)
  };
});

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
    localStorage.clear();
    sessionStorage.clear();
    session.clear();
    mockCutOutPerson.mockResolvedValue(new Blob(['cut'], { type: 'image/png' }));
    mockOptimizeInstructorPhoto.mockResolvedValue('data:image/webp;base64,UklGRh4AAABXRUJQ');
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
      if (action === 'instructors.update') {
        const updated: Instructor = {
          ...serverInstructors[0],
          ...payload,
          version: (serverInstructors[0]?.version || 1) + 1
        };
        serverInstructors = [updated];
        return { data: updated, dataVersion: 2 };
      }
      return { data: [], dataVersion: 1 };
    });
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    session.clear();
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

  it('falls back to cached adminBootstrap styles when styles.list fails, keeping badges and SAVE INSTRUCTOR enabled', async () => {
    session.set(
      'admin-token',
      {
        role: 'admin',
        sub: 'admin-1',
        name: 'Club Admin',
        exp: Math.floor(Date.now() / 1000) + 3600,
        perms: {}
      } as any,
      true
    );
    localStorage.setItem(
      'boot:admin:admin-1',
      JSON.stringify({
        dataVersion: 1,
        data: { styles: mockStyles }
      })
    );

    mockApiPost.mockImplementation(async (action: string, payload?: any) => {
      if (action === 'instructors.list') return { data: serverInstructors, dataVersion: 1 };
      if (action === 'styles.list') throw new Error('Transient GAS error');
      if (action === 'admin.bootstrap') return { data: { notModified: true }, dataVersion: 1 };
      if (action === 'events.list') return { data: [], dataVersion: 1 };
      if (action === 'instructors.drivePhotos') return { data: { files: [] }, dataVersion: 1 };
      if (action === 'instructors.update') {
        const updated: Instructor = { ...serverInstructors[0], ...payload, version: 2 };
        serverInstructors = [updated];
        return { data: updated, dataVersion: 2 };
      }
      return { data: [], dataVersion: 1 };
    });

    renderPage();

    await waitFor(() => {
      expect(screen.getByText('Haydrien Chin')).toBeInTheDocument();
    });

    // Must render the style badge from bootstrap instead of "No dance styles yet"
    expect(screen.getByText('Latin')).toBeInTheDocument();
    expect(screen.queryByText(/No dance styles yet/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^EDIT$/i }));

    const saveBtn = screen.getByRole('button', { name: /^SAVE INSTRUCTOR$/i });
    expect(saveBtn).not.toBeDisabled();

    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledWith(
        'instructors.update',
        expect.objectContaining({
          id: 'inst-haydrien',
          styleIds: ['st-latin']
        }),
        expect.objectContaining({ opId: 'op-test-1' })
      );
    });
  });

  it('preserves existing styleIds, shows retry button, and allows saving a photo edit even when both styles.list and bootstrap fail', async () => {
    let stylesCalls = 0;
    mockApiPost.mockImplementation(async (action: string, payload?: any) => {
      if (action === 'instructors.list') return { data: serverInstructors, dataVersion: 1 };
      if (action === 'styles.list') {
        stylesCalls += 1;
        if (stylesCalls === 1) throw new Error('Network unavailable');
        return { data: mockStyles, dataVersion: 1 };
      }
      if (action === 'events.list') return { data: [], dataVersion: 1 };
      if (action === 'instructors.drivePhotos') return { data: { files: [] }, dataVersion: 1 };
      if (action === 'instructors.update') {
        const updated: Instructor = { ...serverInstructors[0], ...payload, version: 2 };
        serverInstructors = [updated];
        return { data: updated, dataVersion: 2 };
      }
      return { data: [], dataVersion: 1 };
    });

    const { container } = renderPage();

    await waitFor(() => {
      expect(screen.getByText('Haydrien Chin')).toBeInTheDocument();
    });

    // Wait for failed styles.list query to settle — card must NOT falsely claim "No dance styles yet"
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /RETRY LOADING STYLES/i })).toBeInTheDocument();
    });
    expect(screen.queryByText(/No dance styles yet/i)).not.toBeInTheDocument();

    // Open Edit modal for existing instructor with styleIds: ['st-latin']
    fireEvent.click(screen.getByRole('button', { name: /^EDIT$/i }));

    // Upload a picture
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const fakeFile = new File(['img-bytes'], 'haydrien.png', { type: 'image/png' });
    fireEvent.change(fileInput, { target: { files: [fakeFile] } });

    await waitFor(() => {
      expect(screen.getByText(/PICTURE GALLERY \(1\)/i)).toBeInTheDocument();
    });

    // SAVE INSTRUCTOR must remain enabled and preserve existing styleIds
    const saveBtn = screen.getByRole('button', { name: /^SAVE INSTRUCTOR$/i });
    expect(saveBtn).not.toBeDisabled();

    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledWith(
        'instructors.update',
        expect.objectContaining({
          id: 'inst-haydrien',
          styleIds: ['st-latin'],
          photoUrl: 'data:image/webp;base64,UklGRh4AAABXRUJQ'
        }),
        expect.objectContaining({ opId: 'op-test-1' })
      );
    });

    // Reopen Edit and verify clicking RETRY LOADING STYLES recovers style choices
    fireEvent.click(screen.getByRole('button', { name: /^EDIT$/i }));
    const retryButtons = screen.getAllByRole('button', { name: /RETRY LOADING STYLES/i });
    fireEvent.click(retryButtons[retryButtons.length - 1]);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /✓ Latin/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /^LATIN \(SAMBA\)$/i })).toBeInTheDocument();
    });
  });

  it('disables SAVE INSTRUCTOR and shows PROCESSING PHOTO... while a photo cutout is still running', async () => {
    let resolveCutout!: (blob: Blob) => void;
    mockCutOutPerson.mockImplementation(
      () =>
        new Promise<Blob>((resolve) => {
          resolveCutout = resolve;
        })
    );

    const { container } = renderPage();

    await waitFor(() => {
      expect(screen.getByText('Haydrien Chin')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /^EDIT$/i }));

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const fakeFile = new File(['img-bytes'], 'haydrien.png', { type: 'image/png' });
    fireEvent.change(fileInput, { target: { files: [fakeFile] } });

    const processingBtn = await screen.findByRole('button', { name: /PROCESSING PHOTO\.\.\./i });
    expect(processingBtn).toBeDisabled();

    resolveCutout(new Blob(['cut-done'], { type: 'image/png' }));

    await waitFor(() => {
      const saveBtn = screen.getByRole('button', { name: /^SAVE INSTRUCTOR$/i });
      expect(saveBtn).not.toBeDisabled();
    });
  });

  it('picks a dark RGB color for an instructor dance style via the RGB plate, saves it, and applies light auto-contrast text on badges', async () => {
    renderPage();

    await waitFor(() => {
      expect(screen.getByText('Haydrien Chin')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /^EDIT$/i }));

    // Open RGB color plate for Latin
    fireEvent.click(screen.getByRole('button', { name: /RGB COLOR PLATE/i }));

    // Pick dark maroon rgb(117, 7, 22) -> #750716 via R/G/B channel inputs
    fireEvent.change(screen.getByLabelText('Red channel'), { target: { value: '117' } });
    fireEvent.change(screen.getByLabelText('Green channel'), { target: { value: '7' } });
    fireEvent.change(screen.getByLabelText('Blue channel'), { target: { value: '22' } });

    fireEvent.click(screen.getByRole('button', { name: /^SAVE INSTRUCTOR$/i }));

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledWith(
        'instructors.update',
        expect.objectContaining({
          id: 'inst-haydrien',
          color: '#750716',
          styleColors: expect.objectContaining({ 'st-latin': '#750716' })
        }),
        expect.objectContaining({ opId: 'op-test-1' })
      );
    });

    // After saving, the instructor card banner & Latin badge render light contrast text for dark #750716
    await waitFor(() => {
      const latinBadge = screen.getByText('Latin');
      expect(latinBadge.style.color).toBe('var(--text-1)');
      const banner = screen.getByText('INSTRUCTOR');
      expect(banner.style.color).toBe('var(--text-1)');
    });
  });
});
