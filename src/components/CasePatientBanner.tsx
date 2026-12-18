import type { ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';
import type { Patient } from '../features/emr/lib/types';
import { ageFromDateOfBirth } from '../lib/patientAge';
import { codeStatusDisplay } from '../features/emr/lib/codeStatus';
import { formatResolvedWeight, resolvePatientWeight, weightLabel, type ResolvedWeight } from '../features/emr/lib/patientWeight';

export type CasePatientBannerProps = {
  roomNumber: string | number | null;
  statusBadge?: ReactNode;
  caseContext?: string;
  /** Patient already loaded by the case chat (no extra fetch). Omitted fields are not shown. */
  patient?: Patient | null;
  /**
   * Weight resolved for this attempt (resolvePatientWeight over the attempt's cutoff-filtered vitals). When omitted the
   * banner falls back to the patient record weight only, never to a guess. 'loading' shows a neutral placeholder so
   * the record weight never flashes before the charted weight arrives.
   */
  weight?: ResolvedWeight | 'loading' | null;
  /** Re-read the chart's vitals; offered when the weight is 'unavailable' (the vitals read failed). */
  onRetryWeight?: () => void;
  onBack: () => void;
  /** Single-line banner for short viewports (on-screen keyboard open). */
  compact?: boolean;
};

function Fact({
  label,
  children,
  emphasis = false,
  muted = false,
  hideWhenCompact = false,
  compact = false,
  valueTestId,
  after,
}: {
  label: string;
  children: ReactNode;
  emphasis?: boolean;
  /** Placeholder value (not documented / not recorded). */
  muted?: boolean;
  /** Dropped from the compact banner. Safety facts (allergies) never set this. */
  hideWhenCompact?: boolean;
  compact?: boolean;
  valueTestId?: string;
  /** Rendered after the value (outside it), e.g. a Retry action. */
  after?: ReactNode;
}) {
  return (
    <div className={`${hideWhenCompact && compact ? 'hidden' : 'flex'} min-w-0 items-baseline gap-1`}>
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-300">{label}</dt>
      <dd data-testid={valueTestId} className={`min-w-0 [overflow-wrap:anywhere] text-sm ${emphasis ? 'font-semibold text-amber-200' : muted ? 'italic text-slate-300' : 'text-white'}`}>{children}</dd>
      {after}
    </div>
  );
}

/**
 * Persistent learner case banner. Shows only data the case already has:
 * room and status from the assignment (classification only for completed reviews) and, once ChatInterface has linked
 * the EMR patient, name, age/sex, MRN, code status, allergies and weight. Code status and weight are always shown
 * once the patient is linked; missing values use an explicit placeholder ("Not documented" / "Not recorded").
 */
export function CasePatientBanner({ roomNumber, statusBadge, caseContext, patient, weight, onRetryWeight, onBack, compact = false }: CasePatientBannerProps) {
  const age = ageFromDateOfBirth(patient?.dateOfBirth);
  const ageSex = [age !== null ? `${age}y` : null, patient?.gender ?? null].filter(Boolean).join(' ');
  const allergies = patient?.allergies?.filter((item) => item.trim()) ?? [];
  const code = codeStatusDisplay(patient?.codeStatus);
  const weightLoading = weight === 'loading';
  const resolvedWeight =
    weight && weight !== 'loading' ? weight : patient ? resolvePatientWeight({ patientWeightKg: patient.weightKg }) : null;

  return (
    <header
      data-testid="case-patient-banner"
      aria-label="Case patient details"
      tabIndex={0}
      className="sticky top-0 z-20 max-h-[42%] shrink-0 overflow-y-auto overscroll-contain focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-white border-b border-slate-950/40 bg-[hsl(var(--banner))] text-white shadow-md"
    >
      <div className={`mx-auto flex max-w-7xl items-start gap-2 px-3 sm:gap-3 sm:px-6 lg:px-8 ${compact ? 'py-1' : 'py-2 sm:py-3'}`}>
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to assignments"
          className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-slate-200 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
        >
          <ArrowLeft aria-hidden="true" className="h-5 w-5" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="min-w-0 [overflow-wrap:anywhere] text-lg font-bold leading-tight sm:text-xl">
              {patient ? `${patient.lastName}, ${patient.firstName}` : `Room ${roomNumber}`}
            </h1>
            {patient && <span className="text-sm font-medium text-slate-200">Room {roomNumber}</span>}
            {statusBadge}
          </div>
          {/* Compact (keyboard open) trims routine facts but always keeps allergies visible. */}
          <dl className={`${compact ? 'mt-0' : 'mt-1'} flex flex-wrap items-center gap-x-4 gap-y-0.5`}>
            {ageSex && (
              <Fact label="Age/Sex" hideWhenCompact compact={compact}>
                {ageSex}
              </Fact>
            )}
            {patient?.mrn && (
              <Fact label="MRN" hideWhenCompact compact={compact}>
                {patient.mrn}
              </Fact>
            )}
            {patient && (
              <Fact label="Code" emphasis={code.emphasis} muted={!code.documented} hideWhenCompact compact={compact} valueTestId="banner-code-status">
                {code.label}
              </Fact>
            )}
            {patient && (
              <Fact label="Allergies" emphasis={allergies.length > 0}>
                {allergies.length > 0 ? allergies.join(', ') : '—'}
              </Fact>
            )}
            {patient && (
              <Fact
                label={weightLabel(weightLoading ? 'loading' : resolvedWeight)}
                muted={weightLoading || resolvedWeight?.status !== 'known'}
                hideWhenCompact
                compact={compact}
                valueTestId="banner-weight"
                after={
                  !weightLoading && resolvedWeight?.status === 'unavailable' && onRetryWeight ? (
                    <button
                      type="button"
                      data-testid="banner-weight-retry"
                      onClick={onRetryWeight}
                      aria-label="Retry loading weight"
                      className="shrink-0 rounded px-1 text-xs font-semibold text-white underline underline-offset-2 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                    >
                      Retry
                    </button>
                  ) : undefined
                }
              >
                {weightLoading ? '…' : formatResolvedWeight(resolvedWeight)}
              </Fact>
            )}
          </dl>
          {caseContext && !compact && <p className="mt-0.5 hidden truncate text-xs text-slate-300 sm:block">{caseContext}</p>}
        </div>
      </div>
    </header>
  );
}
