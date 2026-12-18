import { hasCalendarDate, writtenTime } from '../lib/studentDisplayTime';
import { useState } from 'react';
import type { ClinicalNote, OpeningHistoryAndPhysicalDraft } from '../lib/types';
import { Button } from './ui/Button';
import { Card, CardHeader, CardTitle, CardContent } from './ui/Card';

interface Props {
  roomLabel: string;
  admissionDate?: string;
  existing?: ClinicalNote;
  sourceNotes: ClinicalNote[];
  saving: boolean;
  onCancel: () => void;
  onPublish: (draft: OpeningHistoryAndPhysicalDraft, expectedRevision?: string) => void;
}

export function OpeningHistoryAndPhysicalEditor({
  roomLabel, admissionDate, existing, sourceNotes, saving, onCancel, onPublish,
}: Props) {
  const existingSource = existing?.openingHistoryAndPhysical?.sourceNoteId;
  const [choice, setChoice] = useState(() => existingSource
    ? { id: existingSource, version: existing?.recordVersion } : null);
  const [title, setTitle] = useState(existingSource ? '' : existing?.title ?? '');
  const [content, setContent] = useState(existingSource ? '' : existing?.content ?? '');
  // A refreshed evaluation needs its own review even if it reuses the same note ID.
  const selected = choice && sourceNotes.find(note => note.id === choice.id && note.recordVersion === choice.version);
  const canPublish = choice ? selected?.recordVersion !== undefined : Boolean(title.trim() && content.trim());
  const labels = sourceNotes.map(note => {
    const scope = note.openingHistoryAndPhysical ? 'Published' : note.roomId == null ? 'Chart' : roomLabel;
    return [hasCalendarDate(note.title) ? 'Evaluation' : note.title.trim(), scope, 'v' + note.recordVersion, writtenTime(note.timestamp, admissionDate)].join(' · ');
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Opening H&amp;P for room {roomLabel}</CardTitle>
        <p className="text-sm text-muted-foreground">Published H&amp;Ps appear on future attempts in this room.</p>
      </CardHeader>
      <CardContent>
        <form className="space-y-3" onSubmit={(event) => {
          event.preventDefault();
          if (saving || !canPublish) return;
          const draft = selected?.recordVersion !== undefined
            ? { sourceNoteId: selected.id, sourceRecordVersion: selected.recordVersion }
            : { title: title.trim(), content: content.trim() };
          onPublish(draft, existing?.openingHistoryAndPhysical?.revision);
        }}>
          {sourceNotes.length > 0 && (
            <label className="block text-sm">
              H&amp;P source
              <select className="mt-1 w-full rounded-md border border-border px-3 py-2"
                value={selected?.id ?? ''} disabled={saving} onChange={(event) => {
                  const note = sourceNotes.find(item => item.id === event.target.value);
                  setChoice(note ? { id: note.id, version: note.recordVersion } : null);
                }}>
                {choice && !selected && <option value="" disabled>Select the evaluation again</option>}
                {(!choice || selected) && <option value="">Write a new H&amp;P</option>}
                {sourceNotes.map((note, index) => {
                  const label = labels[index];
                  const repeated = labels.indexOf(label) !== labels.lastIndexOf(label);
                  return (
                    <option key={note.id} value={note.id}>
                      {repeated ? (index + 1) + '. ' + label : label}
                    </option>
                  );
                })}
              </select>
            </label>
          )}
          {choice && !selected ? (
            <div role="alert" className="rounded-md border p-3 text-sm">
              <p>This source changed or is no longer available. Select the evaluation again or return to your draft.</p>
              <Button type="button" variant="outline" className="mt-2" disabled={saving}
                onClick={() => setChoice(null)}>Return to draft</Button>
            </div>
          ) : selected ? (
            <section aria-label="Selected evaluation" className="min-w-0 rounded-md border border-border p-3 text-sm">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <strong>Version {selected.recordVersion}</strong>
                <span>Unsigned</span>
                <span>Written · {writtenTime(selected.timestamp, admissionDate)}</span>
              </div>
              <p className="mt-1 break-all text-xs text-muted-foreground">Source ID {selected.id}</p>
              <pre className="my-3 max-h-80 overflow-y-auto whitespace-pre-wrap break-words font-sans text-sm leading-snug">{selected.content.replace(/\r?\n(?:[ \t]*\r?\n)+/g, '\n')}</pre>
              <p>Future attempts will show this evaluation once, under H&amp;P. Earlier attempts keep the original note.</p>
            </section>
          ) : (
            <>
              <label className="block text-sm">
                H&amp;P title
                <input className="mt-1 w-full rounded-md border border-border px-3 py-2"
                  maxLength={160} value={title} disabled={saving} onChange={(event) => setTitle(event.target.value)} />
              </label>
              <label className="block text-sm">
                H&amp;P content
                <textarea className="mt-1 w-full resize-y text-sm leading-snug rounded-md border border-border px-3 py-2"
                  rows={16} maxLength={16000} value={content} disabled={saving} onChange={(event) => setContent(event.target.value)} />
              </label>
            </>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={saving} onClick={onCancel}>Cancel</Button>
            <Button type="submit" disabled={saving || !canPublish}>
              {saving ? 'Publishing…' : 'Publish opening H&P'}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
