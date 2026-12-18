import { useEffect, useRef, useState } from 'react';
import { Button } from './ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from './ui/Card';
import { emrApi } from '../lib/api';
import { formatOffsetDraft, parseBaselineOffsetInput, unreleasedLabLabel } from '../lib/labSets';
import { openingLabSetsFromChart, separateLabSource, type OpeningLabHistory, type OpeningLabReading, type OpeningLabSet } from '../lib/openingLabHistory';
import type { LabResult } from '../lib/types';

type DraftSet = Omit<OpeningLabSet, 'hoursPrior'> & { time: string };
const newReading = (): OpeningLabReading => ({ id: crypto.randomUUID(), testName: '', value: '' });
const newSet = (): DraftSet => ({ id: crypto.randomUUID(), time: '', results: [newReading()] });
const inputClass = 'w-full rounded-md border border-border bg-background px-3 py-2 text-sm';

// SQL JSONB can reorder object keys. Compare every chart field in display order.
function sameSets(a: OpeningLabSet[], b: OpeningLabSet[]): boolean {
  return a.length === b.length && a.every((set, i) => {
    const other = b[i];
    return set.id === other.id && (set.hoursPrior ?? null) === (other.hoursPrior ?? null)
      && set.timeLabel === other.timeLabel && set.results.length === other.results.length
      && set.results.every((row, j) => {
        const reading = other.results[j];
        return reading.id === row.id && reading.testName === row.testName && reading.value === row.value
          && reading.unit === row.unit && reading.referenceRange === row.referenceRange && reading.status === row.status;
      });
  });
}

interface LabSourceReviewProps {
  labs: LabResult[];
  roomId: number;
  included?: number;
}

/** Super Admin chart only. Keep stored IDs out of the review and distinguish null from missing metadata. */
export function LabSourceReview({ labs, roomId, included }: LabSourceReviewProps) {
  const separate = labs.flatMap(lab => {
    const source = separateLabSource(lab, roomId);
    return source ? [{ lab, source }] : [];
  });
  if (!separate.length) return null;
  return (
    <details className="mt-2 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm">
      <summary className="cursor-pointer font-medium text-slate-800">
        Review lab sources · {included != null && <>{included} opening result{included === 1 ? '' : 's'} · </>}
        {separate.length} separate result{separate.length === 1 ? '' : 's'}
      </summary>
      <p className="mt-2 text-slate-600">These results stay outside the opening sets. Publishing leaves their source records unchanged.</p>
      <ul className="mt-2 max-h-64 divide-y divide-slate-200 overflow-auto" aria-label="Separate lab results">
        {separate.map(({lab, source}) => (
          <li key={lab.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 break-words py-2">
            <span>{lab.testName} · {source}{!unreleasedLabLabel(lab) && lab.value !== '' ? ' · ' + (lab.reportedValue ?? lab.value) + (lab.unit ? ' ' + lab.unit : '') : ''}</span>
            <span className="flex gap-3 text-xs text-slate-600">
              <span>{lab.sourceOrderId ? 'Order linked' : lab.sourceOrderId === null ? 'No order link' : 'Order link unavailable'}</span>
              <span>{Number.isSafeInteger(lab.recordVersion) && (lab.recordVersion ?? 0) > 0
                ? 'Version ' + lab.recordVersion : 'Version unavailable'}</span>
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

interface OpeningLabSetsEditorProps {
  roomId: number;
  roomLabel: string;
  patientId: string;
  currentLabs: LabResult[];
  incomplete: boolean;
  onCancel: () => void;
  onSaved: (history: OpeningLabHistory) => void;
}

export function OpeningLabSetsEditor({ roomId, roomLabel, patientId, currentLabs, incomplete, onCancel, onSaved }: OpeningLabSetsEditorProps) {
  const [capturedChart] = useState(currentLabs);
  // Keep the draft while a retry is in flight. A different source needs a new review.
  const changed = !incomplete && JSON.stringify(capturedChart) !== JSON.stringify(currentLabs);
  const blocked = incomplete || changed;
  const [draft, setDraft] = useState<{ revision?: string; sets: DraftSet[] } | null>(null);
  const [error, setError] = useState('');
  const [isPublishing, setIsPublishing] = useState(false);
  const currentRequest = useRef(0);
  const included = draft?.sets.reduce((total, set) => total + set.results.filter(row => row.testName.trim() && row.value.trim()).length, 0) ?? 0;

  useEffect(() => {
    let current = true;
    const load = async () => {
      try {
        const history = await emrApi.getOpeningLabHistory(patientId, roomId);
        if (!current) return;
        const sets = (history?.sets ?? openingLabSetsFromChart(capturedChart)).map((set) => ({
          ...set, time: formatOffsetDraft(set.hoursPrior), timeLabel: set.timeLabel ?? (set.hoursPrior == null ? 'Prior to encounter' : undefined),
        }));
        setDraft({ revision: history?.revision, sets: sets.length ? sets : [newSet()] });
      } catch {
        if (current) setError('Could not open these lab sets. Reopen the chart before trying again.');
      }
    };
    void load();
    return () => { current = false; currentRequest.current += 1; };
  }, [patientId, roomId, capturedChart]);

  const updateSet = (id: string, update: (set: DraftSet) => DraftSet) => {
    setDraft((current) => current && ({ ...current, sets: current.sets.map((set) => set.id === id ? update(set) : set) }));
  };

  const changeOrder = (index: number, direction: number) => {
    setDraft((current) => {
      if (!current) return current;
      const sets = [...current.sets];
      const other = index + direction;
      [sets[index], sets[other]] = [sets[other], sets[index]];
      return { ...current, sets };
    });
  };

  const publish = async () => {
    if (!draft || isPublishing || blocked) return;
    const sets: OpeningLabSet[] = [];
    for (const [index, set] of draft.sets.entries()) {
      const timing = parseBaselineOffsetInput(set.time);
      if (!timing.ok) {
        setError(`Lab set ${index + 1}. ${timing.error}`);
        return;
      }
      if (timing.hours === null && !set.timeLabel?.trim()) {
        setError(`Enter a time or a case timing label for lab set ${index + 1}.`);
        return;
      }
      if (set.results.some((result) => !result.testName.trim() || !result.value.trim())) {
        setError(`Enter the test name and result for each row in lab set ${index + 1}.`);
        return;
      }
      sets.push({
        id: set.id, hoursPrior: timing.hours, ...(set.timeLabel?.trim() && { timeLabel: set.timeLabel.trim() }),
        results: set.results.map((row) => ({ ...row, testName: row.testName.trim(), value: row.value.trim() })),
      });
    }
    const request = ++currentRequest.current;
    setIsPublishing(true);
    setError('');
    try {
      const result = await emrApi.saveOpeningLabHistory(patientId, roomId, sets, draft.revision);
      if (request !== currentRequest.current) return;
      if (result.error || !result.history) setError(result.error || 'Could not verify the published lab history.');
      else {
        const reopened = await emrApi.getOpeningLabHistory(patientId, roomId);
        if (request !== currentRequest.current) return;
        if (!reopened || reopened.patientId !== patientId || reopened.revision !== result.history.revision
          || !sameSets(sets, reopened.sets)) {
          setError('Could not verify the published lab sets. Keep a copy of your edits and reopen this room.');
          return;
        }
        onSaved(reopened);
      }
    } catch {
      if (request === currentRequest.current) setError('Could not confirm the publish. Reopen the room to check the saved lab sets.');
    } finally {
      if (request === currentRequest.current) setIsPublishing(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Opening laboratory results for room {roomLabel}</CardTitle>
        <p className="text-sm text-muted-foreground">
          These sets become the baseline lab columns for new attempts in this room. List case-labelled sets from oldest to newest.
        </p>
        {draft && !incomplete && !changed && (
          <LabSourceReview labs={capturedChart} roomId={roomId} included={included} />
        )}
      </CardHeader>
      <CardContent>
        {!draft && !error && <p role="status">Loading lab sets…</p>}
        {changed && <p role="alert" className="mb-3 text-sm text-red-700">
          Source results changed. Copy your edits, then close and reopen the lab sets to review the latest results.
        </p>}
        {error && <p role="alert" className="mb-3 text-sm text-red-700">{error}</p>}
        <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void publish(); }}>
          {draft?.sets.map((set, index) => (
            <fieldset key={set.id} disabled={isPublishing} className="space-y-3 rounded-md border border-border p-4">
              <legend className="px-1 text-sm font-semibold">Lab set {index + 1}</legend>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="text-sm">Time before encounter
                  <input className={inputClass} value={set.time} placeholder="12 hours prior"
                    onChange={(event) => updateSet(set.id, (item) => ({ ...item, time: event.target.value, timeLabel: event.target.value.trim() ? undefined : item.timeLabel }))} />
                </label>
                <label className="text-sm">Case timing label
                  <input className={inputClass} value={set.timeLabel ?? ''} placeholder="Hospital day 2 morning" maxLength={100}
                    onChange={(event) => updateSet(set.id, (item) => ({ ...item, timeLabel: event.target.value, time: event.target.value.trim() ? '' : item.time }))} />
                </label>
              </div>
              {set.results.map((row, rowIndex) => {
                const updateReading = (details: Partial<OpeningLabReading>) =>
                  updateSet(set.id, (item) => ({
                    ...item, results: item.results.map((reading) => reading.id === row.id ? { ...reading, ...details } : reading),
                  }));
                return (
                  <div key={row.id} className="grid gap-2 rounded-md bg-muted/40 p-2 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_1fr_1fr_auto]">
                    <label className="text-xs">Test
                      <input className={inputClass} value={row.testName} onChange={(event) => updateReading({ testName: event.target.value })} />
                    </label>
                    <label className="text-xs">Result
                      <input className={inputClass} value={row.value} onChange={(event) => updateReading({ value: event.target.value })} />
                    </label>
                    <label className="text-xs">Unit
                      <input className={inputClass} value={row.unit ?? ''} onChange={(event) => updateReading({ unit: event.target.value })} />
                    </label>
                    <label className="text-xs">Reference range
                      <input className={inputClass} value={row.referenceRange ?? ''}
                        onChange={(event) => updateReading({ referenceRange: event.target.value })} />
                    </label>
                    <label className="text-xs">Flag
                      <select className={inputClass} value={row.status ?? ''} onChange={(event) => updateReading({
                        status: (event.target.value || undefined) as OpeningLabReading['status'],
                      })}>
                        <option value="">None</option><option>Normal</option><option>Abnormal</option><option>Critical</option>
                      </select>
                    </label>
                    <Button type="button" variant="ghost" size="sm" disabled={set.results.length === 1}
                      aria-label={`Remove result ${rowIndex + 1} from lab set ${index + 1}`}
                      onClick={() => updateSet(set.id, (item) => ({ ...item, results: item.results.filter((result) => result.id !== row.id) }))}>
                      Remove
                    </Button>
                  </div>
                );
              })}
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm"
                  onClick={() => updateSet(set.id, (item) => ({ ...item, results: [...item.results, newReading()] }))}>
                  Add result
                </Button>
                <Button type="button" variant="ghost" size="sm" disabled={index === 0} onClick={() => changeOrder(index, -1)}>Move earlier</Button>
                <Button type="button" variant="ghost" size="sm" disabled={index === draft.sets.length - 1} onClick={() => changeOrder(index, 1)}>Move later</Button>
                <Button type="button" variant="ghost" size="sm" disabled={draft.sets.length === 1}
                  onClick={() => setDraft({ ...draft, sets: draft.sets.filter((item) => item.id !== set.id) })}>
                  Remove set
                </Button>
              </div>
            </fieldset>
          ))}
          <div className="flex flex-wrap justify-between gap-2">
            {draft && <Button type="button" variant="outline" disabled={isPublishing}
              onClick={() => setDraft({ ...draft, sets: [...draft.sets, newSet()] })}>Add lab set</Button>}
            <div className="ml-auto flex gap-2">
              <Button type="button" variant="ghost" disabled={isPublishing} onClick={onCancel}>Cancel</Button>
              <Button type="submit" disabled={!draft || isPublishing || blocked}>{isPublishing ? 'Publishing…' : 'Publish lab sets'}</Button>
            </div>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
