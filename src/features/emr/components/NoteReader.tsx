import { chartCategory, chartNarrative } from '../lib/chartHistory';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { CheckCircle, Clock, Maximize2, Minimize2 } from 'lucide-react';
import type { ClinicalNote } from '../lib/types';
import './note-reader.css';

export type ReaderItem = ClinicalNote | {
  id: string;
  type: 'Delivery';
  title: string;
  content: string;
  author: string;
};

interface Props {
  notes: ReaderItem[];
  present: (note: ReaderItem) => { title: string; byline: string; written?: string };
  displayText: (text: string, source?: ClinicalNote) => string;
  showSource: boolean;
  editingId: string | null;
  renderActions: (note: ClinicalNote) => ReactNode;
  renderEditor: (note: ClinicalNote) => ReactNode;
  size: number;
  onSize: (size: number) => void;
}

// Emphasize familiar standalone labels without modifying the saved text.
const section = /^(?:cc|hpi|pmh|psh|fh|sh|ros|pe|a&p|chief complaint|reason for admission|interval history|history of present illness|past medical history|medical history|social history|family history|medications|allergies|review of systems|subjective|objective|exam(?:ination)?|physical exam(?:ination)?|assessment(?: and plan| & plan)?|plan|communication|handoff|activity|mobility|patient priorities|at start of shift|overnight observations|initial assessment|prior function|patient goal):?$/i;

function noteText(text: string, compact: boolean) {
  if (compact) text = text.trim().replace(/\r?\n(?:[ \t]*\r?\n)+/g, '\n');
  return text.split(/(\r?\n)/).map((line, i) =>
    section.test(line.trim()) ? <strong key={i}>{line}</strong> : line,
  );
}

export function NoteReader({ notes, present, displayText, showSource, editingId, renderActions, renderEditor, size, onSize }: Props) {
  const [selected, setSelected] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const position = useRef(0);
  const fromRow = useRef(false);
  const wasExpanded = useRef(false);
  const selectedRow = useRef<HTMLButtonElement>(null);
  const note = notes.find(item => item.id === (editingId ?? selected)) ?? notes[0];

  function openRow(id: string) {
    fromRow.current = true;
    position.current = 0;
    setSelected(id);
    setExpanded(true);
  }

  function resize(open: boolean) {
    const el = body.current;
    position.current = el ? el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight) : 0;
    setExpanded(open);
  }

  useLayoutEffect(() => {
    if (expanded) dialog.current?.showModal?.();
    if (wasExpanded.current || expanded) {
      const el = body.current;
      if (el) el.scrollTop = position.current * (el.scrollHeight - el.clientHeight);
      if (!expanded && selectedRow.current) {
        const item = selectedRow.current;
        const list = item.parentElement;
        if (list) list.scrollTop = Math.max(0, item.offsetTop - (list.clientHeight - item.offsetHeight) / 2);
      }
      const target = !expanded && fromRow.current ? selectedRow.current : toggle.current;
      target?.focus({ preventScroll: true });
      if (!expanded) fromRow.current = false;
    }
    wasExpanded.current = expanded;
  }, [expanded]);

  if (!note) return null;
  const labels = new Map(notes.map(item => [item.id, present(item)]));
  const shown = labels.get(note.id)!;
  const editor = note.type !== 'Delivery' ? renderEditor(note) : null;
  const opening = note.type !== 'Delivery' && (note.openingNurseNote || note.openingHistoryAndPhysical);
  const multiple = notes.length > 1;
  const category = (item: ReaderItem) => item.type === 'Delivery' ? item.type : chartCategory(item);
  const period = (item: ReaderItem) => {
    const written = labels.get(item.id)?.written;
    if (written && written !== 'Time unavailable') return written;
    if (item.type === 'Delivery') return 'Delivery';
    if (item.historicalEntry) return labels.get(item.id)?.byline.split(' · ').at(-1) || 'History';
    if (item.id.startsWith('assignment-chain:')) return 'Prior stage';
    const stated = labels.get(item.id)?.title.match(/\b(?:(?:hospital|postoperative|postpartum) day \d+|\d+ (?:hours?|minutes?) prior|admission|triage|floor transfer|overnight)\b/i);
    if (stated) return stated[0];
    if (item.openingHistoryAndPhysical || item.openingNurseNote || !item.assignmentId) return 'Chart history';
    return 'Time unavailable';
  };
  const reader = (
    <div className="na-notes">
      <div className="na-workspace">
        {!expanded && (
          <div className="na-index" role="group" aria-label="Note list">
            <div className="na-head" aria-hidden="true">
              <span>Case time</span><span>Summary</span><span>Type</span><span>Author</span>
            </div>
            {notes.map(item => (
              <button key={item.id} type="button" ref={item.id === note.id ? selectedRow : undefined}
                aria-pressed={item.id === note.id} aria-haspopup="dialog"
                disabled={!!editor} onClick={() => openRow(item.id)}>
                <span>{period(item)}</span>
                <strong>{labels.get(item.id)?.title}</strong>
                <span>{category(item)}</span>
                <span>{labels.get(item.id)?.byline.split(' · ')[0] || '—'}</span>
              </button>
            ))}
          </div>
        )}
        <section className="na-sheet" aria-label="Selected note">
          {multiple && !expanded && (
            <select className="na-picker" aria-label="Select a note" value={note.id}
              disabled={!!editor} onChange={event => setSelected(event.target.value)}>
              {notes.map((item, index) => (
                <option key={item.id} value={item.id}>{index + 1} · {[labels.get(item.id)?.title, labels.get(item.id)?.byline, period(item)].filter(Boolean).join(' — ')}</option>
              ))}
            </select>
          )}
          <div className="na-tools">
            <div className="na-byline" aria-live="polite">
              <h3>{shown.title}</h3>
              <div>
                <b>{note.type === 'Delivery' ? note.type : chartCategory(note)}</b>
                <span data-testid="clinical-note-byline">{shown.byline}</span>
                {shown.written && shown.written !== 'Time unavailable' ? (
                  <span>Written · {shown.written}</span>
                ) : !note.id.startsWith('assignment-chain:') && note.type !== 'Delivery' && !note.historicalEntry &&
                  period(note) !== 'Chart history' && <span>{period(note)}</span>}
                {note.type === 'Delivery' ? <span>Read only</span> : opening ? showSource && <span>{note.historicalEntry ? 'Chart history' : 'Opening note'}</span> : (
                  <span className={note.signed ? 'na-signed' : ''}>
                    {note.signed ? <CheckCircle size={15} /> : <Clock size={15} />}
                    {note.signed ? 'Signed' : 'Pending'}
                  </span>
                )}
              </div>
            </div>
            {!editor && (
              <div className="na-options">
                <button type="button" aria-label="Decrease text size" disabled={size <= 12}
                  onClick={() => onSize(size - 2)}>A−</button>
                <button type="button" aria-label="Increase text size" disabled={size >= 24}
                  onClick={() => onSize(size + 2)}>A+</button>
                <button type="button" ref={toggle} onClick={() => resize(!expanded)}>
                  {expanded ? <><Minimize2 size={16} /> Back to chart</> : <><Maximize2 size={16} /> Expand</>}
                </button>
              </div>
            )}
            {!expanded && note.type !== 'Delivery' && renderActions(note)}
          </div>
          {editor ? <div className="na-edit">{editor}</div> : (
            <div className="na-body" key={note.id} ref={body} tabIndex={0} role="region"
              aria-label="Note text" style={{ fontSize: `${size / 16}rem` }}>
              <div>{noteText(note.type === 'Delivery' ? displayText(note.content) : displayText(chartNarrative(note), note), note.type === 'H&P')}</div>
            </div>
          )}
        </section>
      </div>
    </div>
  );

  return expanded ? (
    <dialog className="na-full" ref={dialog} aria-label={shown.title}
      onCancel={event => { event.preventDefault(); resize(false); }}>
      {reader}
    </dialog>
  ) : reader;
}
