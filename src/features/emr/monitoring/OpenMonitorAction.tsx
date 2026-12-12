import { Activity } from 'lucide-react';
import { Button } from '../components/ui/Button';

/**
 * Overview shortcut to the Monitoring tab. Rendered only when the server has said Monitoring applies to this
 * learner's assignment (the same check that shows the Monitoring tab), so rooms without monitoring look unchanged.
 */
export function OpenMonitorAction({ enabled, onOpen }: { enabled: boolean; onOpen: () => void }) {
  if (!enabled) return null;
  return (
    <Button size="sm" variant="outline" onClick={onOpen} className="flex items-center gap-2" data-testid="emr-open-monitor">
      <Activity className="h-4 w-4" />
      Open monitor
    </Button>
  );
}

export default OpenMonitorAction;
