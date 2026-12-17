import { expect, it, vi } from 'vitest';
import { analyticsFixture } from '../test/analyticsFixture';
import { downloadAnalyticsWorkbook } from './analyticsExport';

it('does not initiate a file download if the selection changed while serializing Excel', async () => {
  const controller = new AbortController();
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    const pending = downloadAnalyticsWorkbook([analyticsFixture(0)], 'Old selection', '/admin/analytics', controller.signal);
    controller.abort();
    await pending;
    expect(click).not.toHaveBeenCalled();
  } finally {
    click.mockRestore();
  }
});
