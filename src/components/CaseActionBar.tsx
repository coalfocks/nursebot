import { BookOpen, ExternalLink, Loader2, Stethoscope, Wand2 } from 'lucide-react';

export type CaseActionBarProps = {
  onBedside: () => void;
  onConsult?: () => void;
  onOpenEmr: () => void;
  onComplete: () => void;
  bedsideTitle: string;
  emrTitle: string;
  emrDisabled: boolean;
  emrLoading: boolean;
  completeDisabled: boolean;
  isCompleting: boolean;
  emrStatusLabel?: string | null;
};

const secondaryButton =
  'inline-flex min-h-[2.75rem] min-w-0 flex-col items-center justify-center gap-0.5 rounded-md px-1.5 py-1.5 text-[11px] leading-tight sm:flex-row sm:gap-1.5 sm:px-3 sm:py-2 sm:text-sm border border-[hsl(var(--border))] bg-[hsl(var(--card))] font-medium text-[hsl(var(--foreground))] shadow-xs transition-colors hover:bg-[hsl(var(--accent))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] focus-visible:ring-offset-2 focus-visible:ring-offset-[hsl(var(--card))] disabled:cursor-not-allowed disabled:opacity-50';

/**
 * One action area for the learner case workspace: the clinical actions
 * (bedside, consult, EMR) sit together, and the completion entry point is
 * visually separated at the end. Completion still only opens the existing
 * confirmation modal owned by ChatInterface.
 */
export function CaseActionBar({
  onBedside,
  onConsult,
  onOpenEmr,
  onComplete,
  bedsideTitle,
  emrTitle,
  emrDisabled,
  emrLoading,
  completeDisabled,
  isCompleting,
  emrStatusLabel,
}: CaseActionBarProps) {
  return (
    <div
      role="toolbar"
      aria-label="Case actions"
      data-testid="case-action-bar"
      className="flex items-stretch gap-1.5 sm:items-center sm:justify-between sm:gap-3"
    >
      <div
        role="group"
        aria-label="Clinical actions"
        className={`grid min-w-0 flex-1 gap-1.5 sm:flex sm:flex-none sm:flex-wrap sm:items-center sm:gap-2 ${onConsult ? 'grid-cols-3' : 'grid-cols-2'}`}
      >
        <button type="button" onClick={onBedside} className={secondaryButton} title={bedsideTitle} aria-label="Go to Bedside">
          <Stethoscope aria-hidden="true" className="h-4 w-4" />
          <span className="sm:hidden">Bedside</span>
          <span className="hidden sm:inline">Go to Bedside</span>
        </button>
        {onConsult && (
          <button type="button" onClick={onConsult} className={secondaryButton} title="Open Consultant Portal" aria-label="Consultant Portal">
            <BookOpen aria-hidden="true" className="h-4 w-4" />
            <span className="sm:hidden">Consult</span>
            <span className="hidden sm:inline">Consultant Portal</span>
          </button>
        )}
        <button type="button" onClick={onOpenEmr} disabled={emrDisabled} className={secondaryButton} title={emrTitle} aria-label="Open EMR">
          {emrLoading ? (
            <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin motion-reduce:animate-none" />
          ) : (
            <ExternalLink aria-hidden="true" className="h-4 w-4" />
          )}
          Open EMR
        </button>
        {emrStatusLabel && (
          <span className="hidden text-xs font-medium text-[hsl(var(--muted-foreground))] md:inline">{emrStatusLabel}</span>
        )}
      </div>
      <div className="flex shrink-0 items-stretch border-l border-[hsl(var(--border))] pl-1.5 sm:items-center sm:pl-3">
        <button
          type="button"
          onClick={onComplete}
          disabled={completeDisabled}
          className="inline-flex min-h-[2.75rem] flex-col items-center justify-center gap-0.5 rounded-md bg-emerald-700 px-3 py-1.5 text-[11px] font-semibold leading-tight sm:flex-row sm:gap-1.5 sm:px-4 sm:py-2 sm:text-sm text-white shadow-xs transition-colors hover:bg-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 focus-visible:ring-offset-2 focus-visible:ring-offset-[hsl(var(--card))] disabled:cursor-not-allowed disabled:opacity-50"
          title="Complete assignment"
        >
          {isCompleting ? (
            <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin motion-reduce:animate-none" />
          ) : (
            <Wand2 aria-hidden="true" className="h-4 w-4" />
          )}
          Complete
        </button>
      </div>
    </div>
  );
}
