import { Link } from 'react-router-dom';
import { Button } from '../../features/emr/components/ui/Button';

interface EmrWorkspaceNavigationProps {
  view: 'charts' | 'patients';
}

const linkClass = (active: boolean) =>
  `inline-flex min-h-10 items-center rounded-md px-3 text-sm font-semibold focus-visible:ring-2 focus-visible:ring-blue-500 ${
    active ? 'bg-blue-100 text-blue-950' : 'text-slate-700 hover:bg-slate-100'
  }`;

export default function EmrWorkspaceNavigation({ view }: EmrWorkspaceNavigationProps) {
  return (
    <nav aria-label="EMR workspace" className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-3 py-2 sm:px-6">
      <Link to="/ehr" aria-current={view === 'charts' ? 'page' : undefined} className={linkClass(view === 'charts')}>
        Charts
      </Link>
      <Button asChild size="lg" variant={view === 'patients' ? 'secondary' : 'default'}>
        <Link to="/ehr/patients" aria-current={view === 'patients' ? 'page' : undefined}>
          Add Patient
        </Link>
      </Button>
    </nav>
  );
}
