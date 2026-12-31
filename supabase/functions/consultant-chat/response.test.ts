import { assertEquals, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { CONSULTANT_RESPONSE_CONTRACT, ConsultantResponseUnavailable, generateConsultantReply, parseConsultantReply } from './response.ts';
const completion = (content: string | null, finish_reason = 'stop') => ({ choices: [{ finish_reason, message: { content } }] });
const valid = JSON.stringify({ message: 'Please assess now.', disposition: 'routine_review' });
Deno.test('rejects truncated, empty, missing and invalid clinical envelopes', () => {
  for (const value of [completion('', 'length'), completion('{"message":'), completion(null), completion('{}'), completion('[]'), completion('{"message":"hi","disposition":"bad"}'), completion(valid, 'length'), { choices: [] }]) {
    assertEquals(parseConsultantReply(value), null);
  }
  assertEquals(parseConsultantReply(completion(valid)), { message: 'Please assess now.', disposition: 'routine_review' });
});
Deno.test('regenerates incomplete output once with bounded increased budget', async () => {
  const budgets: number[] = [];
  const reply = await generateConsultantReply((budget) => {
    budgets.push(budget);
    return Promise.resolve(budgets.length === 1 ? completion('', 'length') : completion(valid));
  });
  assertEquals(budgets, [2048, 4096]);
  assertEquals(reply.message, 'Please assess now.');
});
Deno.test('two invalid responses return retryable failure without inventing a reply', async () => {
  let count = 0;
  await assertRejects(() => generateConsultantReply(() => { count++; return Promise.resolve(completion('')); }), ConsultantResponseUnavailable);
  assertEquals(count, 2);
});
Deno.test('transport failures do not trigger another generation', async () => {
  let count = 0;
  await assertRejects(() => generateConsultantReply(() => { count++; throw new Error('rate limit'); }), Error, 'rate limit');
  assertEquals(count, 1);
});

Deno.test('trusted contract supplies JSON for both legacy and current saved prompts', () => {
  for (const behavior of ['Respond as the selected consultant.', 'Return JSON for this consultant.']) {
    const messages = [{ role: 'system', content: behavior }, { role: 'system', content: CONSULTANT_RESPONSE_CONTRACT }];
    assertEquals(messages.some(message => message.content.includes('JSON')), true);
    assertEquals(messages[1].content.includes('Default to routine_review'), true);
    assertEquals(messages[1].content.includes('supporting clinical evidence'), true);
  }
});
