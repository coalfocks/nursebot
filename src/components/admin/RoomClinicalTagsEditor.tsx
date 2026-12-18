import { useId, useState } from 'react';
import { clinicalTagKey, normalizeClinicalTag } from '../../lib/clinicalRoomTags';

type Props = {
  labels: string[];
  suggestions: string[];
  onSave: (labels: string[], previous: string[]) => Promise<string[]>;
};

export default function RoomClinicalTagsEditor({ labels, suggestions, onSave }: Props) {
  const fieldId = useId();
  const [saved, setSaved] = useState(labels);
  const [draft, setDraft] = useState(labels);
  const [entry, setEntry] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const dirty = draft.length !== saved.length || draft.some((label, index) => label !== saved[index]);

  const addTag = () => {
    const newLabel = normalizeClinicalTag(entry);
    if (!newLabel || draft.length >= 3) return;
    const key = clinicalTagKey(newLabel);
    if (!draft.some((label) => clinicalTagKey(label) === key)) {
      const existing = suggestions.find((label) => clinicalTagKey(label) === key);
      setDraft([...draft, existing ?? newLabel]);
      setStatus('');
    }
    setEntry('');
  };

  const save = async () => {
    if (draft.length > 3) return;
    setPending(true);
    setError('');
    setStatus('');
    try {
      const labels = await onSave(draft, saved);
      setSaved(labels);
      setDraft(labels);
      setStatus('Tags saved.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The clinical tags could not be saved.');
    } finally {
      setPending(false);
    }
  };

  return (
    <section className="mb-4 rounded-lg border bg-white p-4" aria-labelledby={`${fieldId}-heading`}>
      <h3 id={`${fieldId}-heading`} className="font-semibold text-gray-900">Clinical tags</h3>
      <p className="mt-1 text-sm text-gray-600">Choose up to three teaching topics. Name the condition and the decision to practice. Learners see tags in their completed feedback.</p>
      <p className="text-xs text-slate-700" aria-live="polite">{draft.length} of 3 topics{draft.length >= 3 && ' · Remove a topic to add another.'}</p>
      <ul aria-label="Clinical tags" className="mt-3 flex flex-wrap gap-2">
        {draft.map((label) => (
          <li key={label} className="flex items-center gap-2 rounded-full border border-teal-200 bg-teal-50 px-3 py-1 text-sm text-teal-950">
            {label}
            <button
              type="button"
              disabled={pending}
              aria-label={`Remove ${label}`}
              onClick={() => {
                setDraft(draft.filter((entry) => entry !== label));
                setStatus('');
              }}
              className="rounded-full px-1 hover:bg-teal-100"
            >×</button>
          </li>
        ))}
      </ul>
      <label htmlFor={fieldId} className="mt-3 block text-sm font-medium">Clinical tag</label>
      <div className="mt-1 flex flex-wrap gap-2">
        <input
          id={fieldId}
          list={`${fieldId}-suggestions`}
          value={entry}
          maxLength={80}
          disabled={pending || draft.length >= 3}
          onChange={(event) => setEntry(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              addTag();
            }
          }}
          className="rounded-md border border-gray-300 px-3 py-1.5 text-sm"
        />
        <datalist id={`${fieldId}-suggestions`}>
          {suggestions.map((label) => <option value={label} key={label} />)}
        </datalist>
        <button type="button" onClick={addTag} disabled={pending || !entry.trim() || draft.length >= 3} className="rounded border border-gray-300 px-3 text-sm disabled:opacity-50">Add tag</button>
        <button type="button" onClick={() => void save()} disabled={pending || !dirty || draft.length > 3} className="rounded bg-blue-700 px-3 text-sm text-white disabled:opacity-50">{pending ? 'Saving…' : 'Save tags'}</button>
      </div>
      {status && <p className="mt-2 text-sm text-green-800" role="status">{status}</p>}
      {error && <p className="mt-2 text-sm text-red-800" role="alert">{error}</p>}
    </section>
  );
}
