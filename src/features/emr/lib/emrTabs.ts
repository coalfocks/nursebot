export type EmrMonitoringAvailability = 'available' | 'loading' | 'unavailable';

const KNOWN_TABS = ['overview', 'vitals', 'notes', 'labs', 'imaging', 'orders', 'mar', 'monitoring'];

/**
 * Which chart tab is showing. A tab the learner clicked always wins (if it exists). Otherwise the link's ?tab= is used,
 * except that Monitoring only counts once the server has said it applies: while that is being checked, and whenever it
 * does not apply, the chart opens on Overview, so there is never a selected tab with no panel behind it. If Monitoring
 * turns out to be available and the learner has not picked anything, a Monitoring link lands on Monitoring.
 */
export function resolveEmrTab(input: { userTab: string | null; requestedTab: string | null; monitoring: EmrMonitoringAvailability }): string {
  const exists = (tab: string) => KNOWN_TABS.includes(tab) && (tab !== 'monitoring' || input.monitoring === 'available');
  if (input.userTab && exists(input.userTab)) return input.userTab;
  if (input.requestedTab && exists(input.requestedTab)) return input.requestedTab;
  return 'overview';
}
