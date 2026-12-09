import type { ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';
import type { Patient } from '../features/emr/lib/types';

export type CasePatientBannerProps = {
  roomNumber: string | number;
  statusBadge?: ReactNode;
  caseContext?: string;
  /** Patient already loaded by the case chat (no extra fetch). Omitted fields are not shown. */
  patient?: Patient | null;
  onBack: () => void;
};

export const ageFromDateOfBirth = (dateOfBirth?: string | null, today = new Date()): number | null => {
  if (!dateOfBirth) return null;
  const dob = new Date(dateOfBirth);
  if (Number.isNaN(dob.getTime())) return null;
  let age = today.getFullYear() - dob.getFullYear();
  const hadBirthday =
    today.getMonth() > dob.getMonth() || (today.getMonth() === dob.getMonth() && today.getDate() >= dob.getDate());
  if (!hadBirthday) age -= 1;
  return Math.max(age, 0);
};

function Fact({ label, children, emphasis = false }: { label: string; children: ReactNode; emphasis?: boolean }) {
  return (
    <div className="flex min-w-0 items-baseline gap-1">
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
export function CasePatientBanner({ roomNumber, statusBadge, caseContext, patient, onBack }: CasePatientBannerProps) {
  const age = ageFromDateOfBirth(patient?.dateOfBirth);
  const ageSex = [age !== null ? `${age}y` : null, patient?.gender ?? null].filter(Boolean).join(' ');
  const allergies = patient?.allergies?.filter((item) => item.trim()) ?? [];

  return (
    <header
      data-testid="case-patient-banner"
      className="sticky top-0 z-20 border-b border-slate-950/40 bg-[hsl(var(--banner))] text-white shadow-md"
    >
      <div className="mx-auto flex max-w-7xl items-start gap-2 px-3 py-2 sm:gap-3 sm:px-6 sm:py-3 lg:px-8">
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
          <dl className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-0.5">
            {ageSex && <Fact label="Age/Sex">{ageSex}</Fact>}
            {patient?.mrn && <Fact label="MRN">{patient.mrn}</Fact>}
            {patient?.codeStatus && <Fact label="Code" emphasis={patient.codeStatus !== 'Full Code'}>{patient.codeStatus}</Fact>}
            {patient && (
              <Fact label="Allergies" emphasis={allergies.length > 0}>
                {allergies.length > 0 ? allergies.join(', ') : '—'}
              </Fact>
            )}
            {typeof patient?.weightKg === 'number' && <Fact label="Wt">{patient.weightKg} kg</Fact>}
          </dl>
          {caseContext && <p className="mt-0.5 hidden truncate text-xs text-slate-300 sm:block">{caseContext}</p>}
        </div>
      </div>
    </header>
  );
}
