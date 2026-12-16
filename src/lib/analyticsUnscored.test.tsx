import { expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { DomainPerformance } from '../components/admin/AnalyticsPanels';
import { buildLearnerOverview, computeDashboardMetrics, extractRubricComponentThemes } from './analyticsMetrics';
import { analyticsFixture } from '../test/analyticsFixture';
import { unscoredOpener } from '../test/analyticsOpener';

it('keeps unscored opener feedback in coverage without counting placeholder deductions on screen', () => {
  const rows = [unscoredOpener(1), analyticsFixture(2, {
    communicationBreakdown: { efficiency_deduction: { score: -2 } },
    mdmBreakdown: { safety_deduction: { score: -1 } },
  })];
  const metrics = computeDashboardMetrics(rows, 2);
  expect(metrics.assessedAssignments).toBe(2);
  render(<DomainPerformance metrics={metrics} />);
  for (const [label, value] of [['Efficiency deduction','-2'],['Safety deduction','-1']]) {
    const tr=screen.getByText(label).closest('tr')!;
    const cells=within(tr).getAllByRole('cell');
    expect(cells[1].textContent).toBe(value);
    expect(cells[2].textContent).toBe('1 of 2');
  }
});
it('prevents default zeros from satisfying the minimum learner threshold', () => {
  const themes = extractRubricComponentThemes([unscoredOpener(1), analyticsFixture(2), analyticsFixture(3)]);
  for (const item of themes.filter(x => x.key.endsWith('_deduction'))) {
    expect(item.validLearners).toBe(2);
    expect(item.atMaxLearners).toBe(2);
    expect(item.validAttempts).toBe(2);
    expect(item.suppressed).toBe(true);
  }
});
it('keeps both deliberately unscored outcomes out of the individual component history', () => {
  for (const feedbackDebrief of [{technical_incomplete:true,reason:'no_learner_activity'},
    {technical_incomplete:true,summary:'No first nurse page was recorded.'}]) {
    const row = {...unscoredOpener(1), feedbackDebrief};
    const overview = buildLearnerOverview([row]);
    expect(overview.components.flatMap(item=>item.entries)).toEqual([]);
  }
});
