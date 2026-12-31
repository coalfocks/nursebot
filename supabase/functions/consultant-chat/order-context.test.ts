import { assertEquals, assertStringIncludes } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { consultantOrderContext } from './order-context.ts';
import { CONSULTANT_DIRECTORY } from '../_shared/consultant-directory.ts';
Deno.test('every routed service gets the same trusted workflow rules', () => {
  for (const service of CONSULTANT_DIRECTORY) {
    const context = consultantOrderContext({ assignmentId: 'attempt-a', serviceId: service.id, serviceLabel: service.label, audience: service.audience });
    for (const text of ['not_confirmed_at_generation', 'Never volunteer', 'request a duplicate', 'promise', 'override conflicting saved/pinned', 'opening chart', 'Only if directly asked']) assertStringIncludes(context, text);
    assertEquals(context.includes('"exists":false'), false);
  }
});
Deno.test('first send and retry without confirmed link never assert absence or success', () => {
  const scope = { assignmentId: 'attempt-a', serviceId: 'adult-cardiology', serviceLabel: 'Cardiology', audience: 'adult' };
  for (const link of [undefined, null, '']) {
    const state = consultantOrderContext(scope, link);
    assertStringIncludes(state, 'not_confirmed_at_generation');
    assertEquals(state.includes('"confirmation":"confirmed_link"'), false);
  }
});
Deno.test('follow-up confirms only supplied scoped link, not another attempt or service', () => {
  const a = consultantOrderContext({ assignmentId: 'attempt-a', serviceId: 'adult-cardiology', serviceLabel: 'Cardiology', audience: 'adult' }, 'order-a');
  const b = consultantOrderContext({ assignmentId: 'attempt-b', serviceId: 'pediatric-neurology', serviceLabel: 'Neurology', audience: 'pediatric' });
  assertStringIncludes(a, '"confirmation":"confirmed_link","id":"order-a"');
  assertEquals(b.includes('order-a'), false);
  assertEquals(b.includes('attempt-a'), false);
  assertEquals(b.includes('adult-cardiology'), false);
});

Deno.test('unasked workflow and internal scope wording are explicitly forbidden', () => {
  const context = consultantOrderContext({ assignmentId: 'attempt-a', serviceId: 'adult-cardiology', serviceLabel: 'Cardiology', audience: 'adult' });
  assertStringIncludes(context, 'omit ALL order-status and portal-workflow commentary');
  assertStringIncludes(context, 'Never expose internal scope wording');
  assertStringIncludes(context, 'Only within that direct-question branch');
});
