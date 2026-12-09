import type { ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';
import type { Patient } from '../features/emr/lib/types';
import { ageFromDateOfBirth } from '../lib/patientAge';

export type CasePatientBannerProps = {
  roomNumber: string | number | null;
  statusBadge?: ReactNode;
  caseContext?: string;
  /** Patient already loaded by the case chat (no extra fetch). Omitted fields are not shown. */
  patient?: Patient | null;
  onBack: () => void;
  /** Single-line banner for short viewports (on-screen keyboard open). */
  compact?: boolean;
};

function Fact({
  label,
  children,
  emphasis = false,
  hideWhenCompact = false,
  compact = false,
}: {
  label: string;
  children: ReactNode;
  emphasis?: boolean;
  /** Dropped from the one-line compact banner. Safety facts (allergies) never set this. */
  hideWhenCompact?: boolean;
  compact?: boolean;
}) {
  return (
    <div className={`${hideWhenCompact && compact ? 'hidden' : 'flex'} min-w-0 items-baseline gap-1`}>
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-300">{label}</dt>
      <dd className={`truncate text-sm ${emphasis ? 'font-semibold text-amber-200' : 'text-white'}`}>{children}</dd>
    </div>
  );
}

/**
 * Persistent learner case banner. Shows only data the case already has:
 * room/status/specialty from the assignment and, once ChatInterface has linked
 * the EMR patient, name, age/sex, MRN, code status, allergies and weight.
 */
export function CasePatientBanner({ roomNumber, statusBadge, caseContext, patient, onBack, compact = false }: CasePatientBannerProps) {
  const age = ageFromDateOfBirth(patient?.dateOfBirth);
  const ageSex = [age !== null ? `${age}y` : null, patient?.gender ?? null].filter(Boolean).join(' ');
  const allergies = patient?.allergies?.filter((item) => item.trim()) ?? [];

  return (
    <header
      data-testid="case-patient-banner"
      className="sticky top-0 z-20 border-b border-slate-950/40 bg-[hsl(var(--banner))] text-white shadow-md"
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
            <h1 className="truncate text-lg font-bold leading-tight sm:text-xl">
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
            {patient?.codeStatus && (
              <Fact label="Code" emphasis={patient.codeStatus !== 'Full Code'} hideWhenCompact compact={compact}>
                {patient.codeStatus}
              </Fact>
            )}
            {patient && (
              <Fact label="Allergies" emphasis={allergies.length > 0}>
                {allergies.length > 0 ? allergies.join(', ') : '—'}
              </Fact>
            )}
            {typeof patient?.weightKg === 'number' && (
              <Fact label="Wt" hideWhenCompact compact={compact}>
                {patient.weightKg} kg
              </Fact>
            )}
          </dl>
          {caseContext && !compact && <p className="mt-0.5 hidden truncate text-xs text-slate-300 sm:block">{caseContext}</p>}
        </div>
      </div>
    </header>
  );
}
