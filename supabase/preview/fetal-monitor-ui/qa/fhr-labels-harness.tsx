// PREVIEW-ONLY browser harness (never imported by src/): renders the real learner MonitoringChart with the fixed synthetic
// fixture so headless Chrome can measure the FHR scale numbers at real viewport sizes. Built by fhr-labels-qa.mjs into /tmp.
import { createRoot } from 'react-dom/client';
import { MonitoringChart } from '../../../../src/features/emr/monitoring/MonitoringChart';
import { FIXTURE_VIEW, fixtureWindow } from '../../../../src/features/emr/monitoring/chartSeriesFixture';

createRoot(document.getElementById('root')!).render(
  <div style={{ padding: 16 }}>
    <MonitoringChart window={fixtureWindow()} viewStartSec={FIXTURE_VIEW.start} viewEndSec={FIXTURE_VIEW.end} fetal oximetry fetalConnectedAtSec={0} marks={[]} hoverSec={null} onHover={() => {}} reviewing={false} />
  </div>,
);
