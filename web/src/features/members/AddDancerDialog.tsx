import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type {
  DanceStyle,
  DancerDirectoryEntry,
  DancerProfile,
  DancerProfileLookup,
  EventListItem,
  ExistingMatricConflictLatest
} from '@umdsc/shared';
import { ApiError, call, errorMessage } from '../../lib/api';
import { Sheet } from '../../components/ui/Sheet';
import { Field } from '../../components/ui/Field';
import { PixelButton } from '../../components/ui/PixelButton';
import { DANCER_FIELDS, DancerClassChecklist, DancerFieldKey } from './DancerClassChecklist';

export interface AddDancerDialogProps {
  events: EventListItem[];
  styles: DanceStyle[];
  defaultEventId?: string;
  initialMode?: 'existing' | 'new';
  initialDancer?: Partial<DancerProfile> & { matricKey?: string; eventIds?: string[] };
  onClose: () => void;
  onSaved: () => void;
}

interface LinkedExistingDancer {
  matricKey: string;
  fullName: string;
  eventNames: string[];
  eventIds: string[];
}

const EMPTY_VALUES: Record<DancerFieldKey, string> = {
  fullName: '',
  matricRaw: '',
  contact: '',
  email: '',
  gender: '',
  nationality: ''
};

/**
 * Mirrors backend `normalizeMatric`: trims, strips trailing `/n` suffix
 * (e.g. `23005147/1` -> `23005147`), uppercases, and removes spaces and hyphens.
 */
export function normalizeMatricClient(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/\/\d+$/, '')
    .toUpperCase()
    .replace(/[\s-]/g, '');
}

function getConflictLatest(err: unknown): ExistingMatricConflictLatest | null {
  const candidate =
    err instanceof ApiError
      ? err.latest
      : (err as { latest?: unknown } | null)?.latest;
  if (
    candidate &&
    typeof candidate === 'object' &&
    (candidate as { kind?: unknown }).kind === 'EXISTING_DANCER_NAME_MISMATCH'
  ) {
    return candidate as ExistingMatricConflictLatest;
  }
  return null;
}

/**
 * Registers a brand-new or returning dancer directly into an active event's
 * Google Form response sheet and triggers an immediate sync without reopening full forms.
 */
export const AddDancerDialog: React.FC<AddDancerDialogProps> = ({
  events,
  styles,
  defaultEventId,
  initialMode,
  initialDancer,
  onClose,
  onSaved
}) => {
  const openEvents = useMemo(() => events.filter((e) => e.status !== 'archived'), [events]);

  const [selectedEventId, setSelectedEventId] = useState<string>(() => {
    const enrolledIds = new Set(initialDancer?.eventIds || []);
    if (
      defaultEventId &&
      openEvents.some((e) => e.id === defaultEventId) &&
      (!initialDancer || !enrolledIds.has(defaultEventId))
    ) {
      return defaultEventId;
    }
    if (initialDancer) {
      const firstUnenrolled = openEvents.find((e) => !enrolledIds.has(e.id));
      if (firstUnenrolled) return firstUnenrolled.id;
    }
    if (defaultEventId && openEvents.some((e) => e.id === defaultEventId)) {
      return defaultEventId;
    }
    return openEvents[0]?.id || '';
  });

  const selectedEvent = useMemo(
    () => openEvents.find((e) => e.id === selectedEventId) || openEvents[0] || null,
    [openEvents, selectedEventId]
  );

  const [mode, setMode] = useState<'existing' | 'new'>(() => initialMode ?? 'new');
  const [directorySearch, setDirectorySearch] = useState('');

  const initialMatricKey = normalizeMatricClient(
    initialDancer?.matricKey || initialDancer?.matricRaw || ''
  );

  const [values, setValues] = useState<Record<DancerFieldKey, string>>(() =>
    initialDancer
      ? {
          fullName: initialDancer.fullName || '',
          matricRaw: initialDancer.matricRaw || initialDancer.matricKey || '',
          contact: initialDancer.contact || '',
          email: initialDancer.email || '',
          gender: initialDancer.gender || '',
          nationality: initialDancer.nationality || ''
        }
      : EMPTY_VALUES
  );

  const [linkedExisting, setLinkedExisting] = useState<LinkedExistingDancer | null>(() => {
    if (initialDancer && initialMatricKey && initialDancer.fullName) {
      return {
        matricKey: initialMatricKey,
        fullName: initialDancer.fullName,
        eventNames: initialDancer.eventNames || [],
        eventIds: initialDancer.eventIds || []
      };
    }
    return null;
  });

  const [selectedStyleIds, setSelectedStyleIds] = useState<string[]>(() => {
    const enrolledIds = new Set(initialDancer?.eventIds || []);
    const initialEv =
      (defaultEventId &&
        (!initialDancer || !enrolledIds.has(defaultEventId)) &&
        openEvents.find((e) => e.id === defaultEventId)) ||
      (initialDancer && openEvents.find((e) => !enrolledIds.has(e.id))) ||
      (defaultEventId && openEvents.find((e) => e.id === defaultEventId)) ||
      openEvents[0];
    return initialEv?.styleIds.length === 1 ? [initialEv.styleIds[0]] : [];
  });

  const [loadingProfile, setLoadingProfile] = useState(false);
  const [profileNotice, setProfileNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [conflictLatest, setConflictLatest] = useState<ExistingMatricConflictLatest | null>(null);
  const lookupSeqRef = useRef(0);

  const { data: directory = [], isFetching: loadingDirectory } = useQuery<DancerDirectoryEntry[]>({
    queryKey: ['members-directory', selectedEvent?.id || ''],
    queryFn: async () => {
      try {
        const res = await call<DancerDirectoryEntry[]>('members.directory', {
          eventId: selectedEvent?.id
        });
        return Array.isArray(res?.data) ? res.data : [];
      } catch {
        return [];
      }
    }
  });

  const selectExistingDancer = async (
    entry: Pick<DancerDirectoryEntry, 'matricKey' | 'fullName' | 'eventIds' | 'eventNames'>,
    opts?: { preserveFieldsOnMiss?: boolean }
  ) => {
    const seq = ++lookupSeqRef.current;
    setError('');
    setConflictLatest(null);
    setProfileNotice('');
    setLinkedExisting({
      matricKey: entry.matricKey,
      fullName: entry.fullName,
      eventNames: entry.eventNames || [],
      eventIds: entry.eventIds || []
    });
    if (!opts?.preserveFieldsOnMiss) {
      setValues({
        fullName: entry.fullName,
        matricRaw: entry.matricKey,
        contact: '',
        email: '',
        gender: '',
        nationality: ''
      });
    }
    setLoadingProfile(true);
    try {
      const res = await call<DancerProfileLookup>('members.lookupProfile', {
        matricKey: entry.matricKey
      });
      if (lookupSeqRef.current !== seq) return;
      const profile = res?.data?.found ? res.data.profile : undefined;
      if (profile) {
        setValues({
          fullName: profile.fullName || entry.fullName,
          matricRaw: profile.matricRaw || profile.matricKey || entry.matricKey,
          contact: profile.contact || '',
          email: profile.email || '',
          gender: profile.gender || '',
          nationality: profile.nationality || ''
        });
        setLinkedExisting({
          matricKey: profile.matricKey || entry.matricKey,
          fullName: profile.fullName || entry.fullName,
          eventNames: profile.eventNames || entry.eventNames || [],
          eventIds: profile.eventIds || entry.eventIds || []
        });
      }
    } catch {
      if (lookupSeqRef.current === seq) {
        setProfileNotice(
          'Could not load saved contact details — you can enter them manually below.'
        );
      }
    } finally {
      if (lookupSeqRef.current === seq) {
        setLoadingProfile(false);
      }
    }
  };

  // Only fetch profile for initialDancer when both contact and email are missing
  useEffect(() => {
    if (
      initialDancer &&
      initialMatricKey &&
      !initialDancer.contact &&
      !initialDancer.email
    ) {
      void selectExistingDancer(
        {
          matricKey: initialMatricKey,
          fullName: initialDancer.fullName || '',
          eventIds: initialDancer.eventIds || [],
          eventNames: initialDancer.eventNames || []
        },
        { preserveFieldsOnMiss: true }
      );
    }
    // Run once for initialDancer on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const normalizedTypedMatric = normalizeMatricClient(values.matricRaw);
  const activeCheckKey = linkedExisting
    ? linkedExisting.matricKey
    : normalizedTypedMatric.length >= 4
      ? normalizedTypedMatric
      : '';

  const matchedDirectoryEntry = useMemo(
    () => (activeCheckKey ? directory.find((d) => d.matricKey === activeCheckKey) || null : null),
    [directory, activeCheckKey]
  );

  const isAlreadyInSelectedEvent = useMemo(() => {
    if (!selectedEvent) return false;
    if (matchedDirectoryEntry) {
      if (matchedDirectoryEntry.registeredInTargetEvent) return true;
      if (matchedDirectoryEntry.eventIds.includes(selectedEvent.id)) return true;
    }
    if (linkedExisting?.eventIds?.includes(selectedEvent.id)) return true;
    if (
      initialDancer?.eventIds?.includes(selectedEvent.id) &&
      initialMatricKey &&
      initialMatricKey === activeCheckKey
    ) {
      return true;
    }
    return false;
  }, [
    selectedEvent,
    matchedDirectoryEntry,
    linkedExisting,
    initialDancer,
    initialMatricKey,
    activeCheckKey
  ]);

  const filteredDirectory = useMemo(() => {
    const q = directorySearch.trim().toLowerCase();
    const qNorm = normalizeMatricClient(directorySearch);
    if (!q && !qNorm) return directory;
    return directory.filter((entry) => {
      if (entry.fullName.toLowerCase().includes(q)) return true;
      if (entry.matricKey.toLowerCase().includes(q)) return true;
      if (qNorm && entry.matricKey.includes(qNorm)) return true;
      return false;
    });
  }, [directory, directorySearch]);

  const handleEventChange = (nextEventId: string) => {
    setSelectedEventId(nextEventId);
    setError('');
    const nextEvent = openEvents.find((e) => e.id === nextEventId);
    if (!nextEvent) {
      setSelectedStyleIds([]);
      return;
    }
    if (nextEvent.styleIds.length === 1) {
      setSelectedStyleIds([nextEvent.styleIds[0]]);
    } else {
      setSelectedStyleIds((prev) => prev.filter((id) => nextEvent.styleIds.includes(id)));
    }
  };

  const handleFieldChange = (key: DancerFieldKey, nextValue: string) => {
    setValues((prev) => ({ ...prev, [key]: nextValue }));
    if (key === 'matricRaw') {
      setConflictLatest(null);
      if (linkedExisting && normalizeMatricClient(nextValue) !== linkedExisting.matricKey) {
        lookupSeqRef.current += 1;
        setLoadingProfile(false);
        setProfileNotice('');
        setLinkedExisting(null);
      }
    }
  };

  const switchMode = (nextMode: 'existing' | 'new') => {
    setMode(nextMode);
    setError('');
    setConflictLatest(null);
    setProfileNotice('');
  };

  const toggleStyle = (styleId: string) => {
    setSelectedStyleIds((prev) =>
      prev.includes(styleId) ? prev.filter((id) => id !== styleId) : [...prev, styleId]
    );
  };

  const submit = async () => {
    if (loadingProfile) return;
    if (!selectedEvent) {
      setError('No active event available for registration');
      return;
    }
    if (isAlreadyInSelectedEvent) {
      setError(`This dancer is already registered in ${selectedEvent.name}.`);
      return;
    }
    if (!values.fullName.trim()) {
      setError('Full name is required');
      return;
    }
    if (!values.matricRaw.trim()) {
      setError('Matric number is required');
      return;
    }
    if (selectedStyleIds.length === 0) {
      setError('Select at least one dance class');
      return;
    }

    setSaving(true);
    setError('');
    setConflictLatest(null);
    setProfileNotice('');
    try {
      const payload: Record<string, unknown> = {
        eventId: selectedEvent.id,
        fullName: values.fullName.trim(),
        matricRaw: values.matricRaw.trim(),
        contact: values.contact.trim(),
        email: values.email.trim(),
        gender: values.gender.trim(),
        nationality: values.nationality.trim(),
        styleIds: selectedStyleIds
      };
      if (linkedExisting) {
        payload.linkExisting = true;
      }
      await call('members.add', payload);
      onSaved();
    } catch (err) {
      setConflictLatest(getConflictLatest(err));
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const alreadyNoticeName =
    linkedExisting?.fullName || matchedDirectoryEntry?.fullName || values.fullName.trim();
  const alreadyNoticeMatric =
    linkedExisting?.matricKey || values.matricRaw.trim() || matchedDirectoryEntry?.matricKey;

  return (
    <Sheet
      isOpen
      onClose={onClose}
      title={mode === 'existing' ? 'ENROLL EXISTING DANCER' : 'ADD NEW DANCER'}
    >
      <form
        noValidate
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div
          role="tablist"
          aria-label="Enrollment mode"
          className="grid grid-cols-2 gap-2 p-1 border-2 border-[var(--outline)] bg-[var(--night-1)]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'existing'}
            onClick={() => switchMode('existing')}
            className={`min-h-[44px] px-2 py-2 border-2 font-display text-[10px] sm:text-[11px] uppercase tracking-wider cursor-pointer transition-none ${
              mode === 'existing'
                ? 'border-[var(--neon-gold)] bg-[var(--night-2)] text-[var(--neon-gold)] shadow-[2px_2px_0_var(--outline)]'
                : 'border-transparent bg-transparent text-[var(--text-2)] hover:text-[var(--text-1)]'
            }`}
          >
            EXISTING DANCER
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'new'}
            onClick={() => switchMode('new')}
            className={`min-h-[44px] px-2 py-2 border-2 font-display text-[10px] sm:text-[11px] uppercase tracking-wider cursor-pointer transition-none ${
              mode === 'new'
                ? 'border-[var(--neon-cyan)] bg-[var(--night-2)] text-[var(--neon-cyan)] shadow-[2px_2px_0_var(--outline)]'
                : 'border-transparent bg-transparent text-[var(--text-2)] hover:text-[var(--text-1)]'
            }`}
          >
            NEW DANCER
          </button>
        </div>

        <p className="font-body text-[14px] text-[var(--text-2)]">
          Adds this dancer directly to the event&apos;s Google Form response sheet and syncs attendance, database, and sign-in immediately.
          Full classes remain closed on the public form.
        </p>

        {openEvents.length > 1 ? (
          <div className="flex flex-col gap-2 w-full">
            <label
              htmlFor="add-dancer-event"
              className="font-display text-[10px] text-[var(--text-2)] tracking-wider uppercase"
            >
              Target event
            </label>
            <select
              id="add-dancer-event"
              value={selectedEvent?.id || ''}
              onChange={(e) => handleEventChange(e.target.value)}
              className="w-full min-h-[44px] px-3 py-2 px-well text-[16px] font-body text-[var(--text-1)] bg-[var(--night-1)]"
            >
              {openEvents.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.name}
                </option>
              ))}
            </select>
          </div>
        ) : selectedEvent ? (
          <div className="px-3 py-2 border-2 border-[var(--outline)] bg-[var(--night-1)] font-body text-[14px] text-[var(--text-2)]">
            Event: <strong className="text-[var(--neon-cyan)]">{selectedEvent.name}</strong>
          </div>
        ) : null}

        {mode === 'existing' && !linkedExisting && (
          <div className="space-y-2">
            <label
              htmlFor="existing-dancer-search"
              className="font-display text-[10px] text-[var(--text-2)] tracking-wider uppercase block"
            >
              Search dancer database
            </label>
            <input
              id="existing-dancer-search"
              type="text"
              value={directorySearch}
              onChange={(e) => setDirectorySearch(e.target.value)}
              placeholder="Search existing dancer by name or matric..."
              className="w-full min-h-[44px] px-3 py-2 px-well text-[16px] font-body text-[var(--text-1)] placeholder:text-[var(--text-3)]"
            />
            <div className="max-h-56 overflow-y-auto pixel-scrollbar border-2 border-[var(--outline)] bg-[var(--night-1)] p-2 space-y-1.5">
              {loadingDirectory && directory.length === 0 ? (
                <p className="font-body text-[14px] text-[var(--text-2)] p-2">
                  Loading dancer directory…
                </p>
              ) : filteredDirectory.length === 0 ? (
                <p className="font-body text-[14px] text-[var(--text-2)] p-2">
                  No matching dancers found in database.
                </p>
              ) : (
                filteredDirectory.map((entry) => {
                  const isRowInEvent = Boolean(
                    entry.registeredInTargetEvent ||
                      (selectedEvent && entry.eventIds.includes(selectedEvent.id))
                  );
                  return (
                    <button
                      key={entry.matricKey}
                      type="button"
                      disabled={isRowInEvent}
                      onClick={() => void selectExistingDancer(entry)}
                      className={`w-full min-h-[44px] px-3 py-2 border-2 text-left flex flex-wrap items-center justify-between gap-2 transition-none ${
                        isRowInEvent
                          ? 'border-[var(--outline)] bg-[var(--night-2)] opacity-60 cursor-not-allowed'
                          : 'border-[var(--outline)] bg-[var(--night-2)] hover:border-[var(--neon-cyan)] hover:bg-[var(--violet-1)] cursor-pointer'
                      }`}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block font-body font-bold text-[15px] text-[var(--text-1)] break-words">
                          {entry.fullName}
                        </span>
                        <span className="block font-mono text-[12px] text-[var(--text-2)] break-words">
                          {entry.matricKey}
                          {entry.eventNames.length > 0
                            ? ` · ${entry.eventNames.join(', ')}`
                            : ''}
                        </span>
                      </span>
                      {isRowInEvent ? (
                        <span className="shrink-0 px-2 py-0.5 border border-[var(--neon-gold)] bg-[var(--night-1)] font-display text-[10px] text-[var(--neon-gold)]">
                          ALREADY IN EVENT
                        </span>
                      ) : (
                        <span className="shrink-0 font-display text-[10px] text-[var(--neon-cyan)]">
                          SELECT
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}

        {linkedExisting && (
          <div className="p-3 border-2 border-[var(--neon-gold)] bg-[var(--night-1)] flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1 space-y-1">
              <p className="font-display text-[10px] sm:text-[11px] text-[var(--neon-gold)] break-words">
                LINKED EXISTING DANCER: {linkedExisting.fullName} ({linkedExisting.matricKey})
              </p>
              {loadingProfile && (
                <p className="font-body text-[13px] text-[var(--neon-cyan)]">
                  Loading saved contact details…
                </p>
              )}
              {profileNotice && !loadingProfile && (
                <p role="status" className="font-body text-[13px] text-[var(--neon-gold)] break-words">
                  {profileNotice}
                </p>
              )}
            </div>
            <PixelButton
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                lookupSeqRef.current += 1;
                setLoadingProfile(false);
                setProfileNotice('');
                setLinkedExisting(null);
              }}
              className="min-h-[44px] shrink-0"
            >
              CHANGE
            </PixelButton>
          </div>
        )}

        {isAlreadyInSelectedEvent && selectedEvent && (
          <div
            role="status"
            className="p-3 border-2 border-[var(--neon-red)] bg-[var(--night-1)] font-body text-[14px] text-[var(--neon-red)] font-bold break-words"
          >
            ALREADY IN EVENT: {alreadyNoticeMatric} ({alreadyNoticeName}) is already registered in{' '}
            {selectedEvent.name}. Open their Details on the roster to change classes or pick another event.
          </div>
        )}

        {mode === 'new' &&
          !linkedExisting &&
          matchedDirectoryEntry &&
          !isAlreadyInSelectedEvent && (
            <div
              role="status"
              data-testid="returning-dancer-banner"
              className="p-3 border-2 border-[var(--neon-gold)] bg-[var(--night-1)] space-y-2"
            >
              <p className="font-body text-[14px] text-[var(--text-1)] break-words">
                Returning dancer found:{' '}
                <strong className="text-[var(--neon-gold)]">{matchedDirectoryEntry.fullName}</strong>
                {matchedDirectoryEntry.eventNames.length > 0 && (
                  <span className="text-[var(--text-2)]">
                    {' '}
                    (previous: {matchedDirectoryEntry.eventNames.join(', ')})
                  </span>
                )}
                . Enrolling will link this event under their existing matric and registered name.
              </p>
              <PixelButton
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void selectExistingDancer(matchedDirectoryEntry)}
                className="w-full sm:w-auto min-h-[44px]"
              >
                AUTO-FILL &amp; LINK {matchedDirectoryEntry.fullName.toUpperCase()}
              </PixelButton>
            </div>
          )}

        {DANCER_FIELDS.map(({ key, label, required }) => (
          <Field
            key={key}
            id={`add-dancer-${key}`}
            label={required ? `${label} *` : label}
            required={required}
            value={values[key]}
            autoCapitalize={key === 'fullName' ? 'words' : 'off'}
            onChange={(e) => handleFieldChange(key, e.target.value)}
          />
        ))}

        {selectedEvent && (
          <DancerClassChecklist
            heading="DANCE CLASSES"
            event={selectedEvent}
            styles={styles}
            selectedStyleIds={selectedStyleIds}
            fullBadgeLabel="FULL — ADMIN OVERRIDE (FORM STAYS CLOSED)"
            idPrefix="add-dancer"
            onToggle={toggleStyle}
          />
        )}

        {error && (
          <div className="space-y-2">
            <p role="alert" className="font-body text-[14px] font-bold text-[var(--neon-red)] break-words">
              {error}
            </p>
            {conflictLatest && (
              <PixelButton
                type="button"
                variant="secondary"
                size="sm"
                onClick={() =>
                  void selectExistingDancer({
                    matricKey: conflictLatest.existingMatricKey,
                    fullName: conflictLatest.existingFullName,
                    eventIds: conflictLatest.existingEventIds,
                    eventNames: conflictLatest.existingEventNames
                  })
                }
                className="w-full sm:w-auto min-h-[44px]"
              >
                USE {conflictLatest.existingFullName.toUpperCase()} &amp; AUTO-FILL
              </PixelButton>
            )}
          </div>
        )}

        <div className="flex flex-wrap gap-2 justify-end pt-2 border-t-2 border-[var(--outline)]">
          <PixelButton type="button" variant="secondary" onClick={onClose} disabled={saving}>
            CANCEL
          </PixelButton>
          <PixelButton
            type="submit"
            disabled={saving || loadingProfile || !selectedEvent || isAlreadyInSelectedEvent}
          >
            {loadingProfile
              ? 'LOADING PROFILE…'
              : linkedExisting
                ? saving
                  ? 'ENROLLING…'
                  : 'ENROLL DANCER'
                : saving
                  ? 'ADDING…'
                  : 'ADD DANCER'}
          </PixelButton>
        </div>
      </form>
    </Sheet>
  );
};
