import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, ClipboardList, Maximize2, X } from 'lucide-react';
import { Button } from './ui/Button';
import { entryTimingLabel, groupOpeningEntries, type OpeningNoteEntry } from '../lib/openingNotes';

/**
 * Read-only opening notes (learner view, and the Super Admin preview of a saved set). Completed entries and plans are kept
 * apart: plans sit in their own section with a dashed border and a "Plan — not yet done" label, never in the completed list.
 * Every entry is expandable in place; "Open full view" shows the whole set in a large dialog.
 */
function EntryMeta({ entry }: { entry: OpeningNoteEntry }) {
  return (
    <span className="text-xs text-slate-600">
      {entry.discipline} · {entryTimingLabel(entry)}
    </span>
  );
}

function PlanBadge() {
  return (
    <span className="rounded border border-amber-500 bg-amber-50 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-amber-800">
      Plan — not yet done
    </span>
  );
}

function ExpandableEntry({ entry, defaultOpen = false }: { entry: OpeningNoteEntry; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const plan = entry.planOnly;
  return (
    <li
      data-testid={plan ? 'opening-note-plan' : 'opening-note-completed'}
      data-entry-id={entry.id}
      className={plan ? 'rounded-md border-2 border-dashed border-amber-400 bg-amber-50/40' : 'rounded-md border border-slate-200 bg-white'}
    >
      <button
        type="button"
        className="flex w-full items-center gap-2 px-3 py-2 text-left"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-slate-900">{entry.title}</span>
            {plan && <PlanBadge />}
          </span>
          <EntryMeta entry={entry} />
        </span>
      </button>
      {open && (
        <div className="border-t border-slate-100 px-4 py-3">
          <p className="whitespace-pre-wrap text-sm leading-6 text-slate-800">{entry.body}</p>
        </div>
      )}
    </li>
  );
}

function EntrySections({ entries, expanded }: { entries: OpeningNoteEntry[]; expanded: boolean }) {
  const { opening, completed, plans } = groupOpeningEntries(entries);
  return (
    <div className="space-y-4">
      {opening && (
        <section data-testid="opening-note-opening" className="rounded-lg border border-sky-300 bg-sky-50/60 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded bg-sky-700 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-white">Opening note</span>
            <h4 className="text-base font-semibold text-slate-900">{opening.title}</h4>
          </div>
          <EntryMeta entry={opening} />
          <p className={`mt-2 whitespace-pre-wrap text-sm leading-6 text-slate-800 ${expanded ? '' : 'line-clamp-6'}`}>{opening.body}</p>
        </section>
      )}
      {completed.length > 0 && (
        <section>
          <h4 className="mb-2 text-sm font-semibold text-slate-700">Earlier entries ({completed.length})</h4>
          <ul className="space-y-2">
            {completed.map((entry) => (
              <ExpandableEntry key={entry.id} entry={entry} defaultOpen={expanded} />
            ))}
          </ul>
        </section>
      )}
      {plans.length > 0 && (
        <section data-testid="opening-notes-plans">
          <h4 className="mb-2 text-sm font-semibold text-amber-800">Plans — not completed visits ({plans.length})</h4>
          <ul className="space-y-2">
            {plans.map((entry) => (
              <ExpandableEntry key={entry.id} entry={entry} defaultOpen={expanded} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export function OpeningNotesView({
  entries,
  title = 'Opening notes',
  subtitle,
}: {
  entries: OpeningNoteEntry[];
  title?: string;
  subtitle?: string;
}) {
  const [fullView, setFullView] = useState(false);
  useEffect(() => {
    if (!fullView) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setFullView(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullView]);

  return (
    <div data-testid="opening-notes-view" className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/50 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ClipboardList className="h-5 w-5 text-slate-700" />
          <div>
            <h3 className="text-lg font-semibold text-slate-900">{title}</h3>
            {subtitle && <p className="text-xs text-slate-600">{subtitle}</p>}
          </div>
        </div>
        {entries.length > 0 && (
          <Button variant="outline" size="sm" onClick={() => setFullView(true)} className="flex items-center gap-1">
            <Maximize2 className="h-4 w-4" /> Open full view
          </Button>
        )}
      </div>
      {entries.length === 0 ? (
        <p className="text-sm text-slate-600">No opening notes for this case.</p>
      ) : (
        <EntrySections entries={entries} expanded={false} />
      )}
      {fullView && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => setFullView(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label={title}
            data-testid="opening-notes-modal"
            className="relative flex max-h-[90vh] w-full max-w-5xl flex-col rounded-lg bg-white shadow-xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
              <h3 className="text-lg font-semibold">{title}</h3>
              <Button variant="ghost" size="sm" onClick={() => setFullView(false)} aria-label="Close full view">
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="overflow-y-auto px-5 py-4 text-base">
              <EntrySections entries={entries} expanded />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
