import { useState } from 'react';
import type { ClinicalNote, OpeningHistoryAndPhysicalDraft } from '../lib/types';
import { Button } from './ui/Button';
import { Card, CardHeader, CardTitle, CardContent } from './ui/Card';

interface Props {
  roomLabel: string;
  existing?: ClinicalNote;
  sourceNotes: ClinicalNote[];
  saving: boolean;
  onCancel: () => void;
  onPublish: (draft: OpeningHistoryAndPhysicalDraft, expectedRevision?: string) => void;
}

export function OpeningHistoryAndPhysicalEditor({
  roomLabel, existing, sourceNotes, saving, onCancel, onPublish,
}: Props) {
  const existingSource = existing?.openingHistoryAndPhysical?.sourceNoteId;
  const [sourceId, setSourceId] = useState(existingSource ?? '');
  const [title, setTitle] = useState(existingSource ? '' : existing?.title ?? '');
  const [content, setContent] = useState(existingSource ? '' : existing?.content ?? '');
  const selected = sourceNotes.find((note) => note.id === sourceId);
  const canPublish = sourceId ? selected?.recordVersion !== undefined : Boolean(title.trim() && content.trim());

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
                value={sourceId} disabled={saving} onChange={(event) => setSourceId(event.target.value)}>
                <option value="">Write a new H&amp;P</option>
                {sourceNotes.map((note) => <option key={note.id} value={note.id}>{note.title}</option>)}
              </select>
            </label>
          )}
          {selected ? (
            <div className="rounded-md border border-border p-3">
              <p className="text-sm">The evaluation will keep its title, content, author, and timestamp.</p>
              <pre className="mt-2 max-h-56 overflow-y-auto whitespace-pre-wrap text-sm">{selected.content}</pre>
            </div>
          ) : (
            <>
              <label className="block text-sm">
                H&amp;P title
                <input className="mt-1 w-full rounded-md border border-border px-3 py-2"
                  maxLength={160} value={title} disabled={saving} onChange={(event) => setTitle(event.target.value)} />
              </label>
              <label className="block text-sm">
                H&amp;P content
                <textarea className="mt-1 w-full resize-y text-base rounded-md border border-border px-3 py-2"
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
