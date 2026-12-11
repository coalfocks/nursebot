// Runs a generate-feedback source tree against an in-process stub of PostgREST + the model API and
// checks which prompt text reaches the model. No network to Supabase/OpenAI.
//   deno run -A supabase/tests/feedback-prompts-harness/run.ts <functions-dir> <scenario>
// scenarios: defaults | seeded | custom | reuse-same | reuse-after-edit | rpc-missing | rpc-error
import { ASSIGNMENT_ID, CONTROL, assignmentRow } from './fixtures.ts';
import { FEEDBACK_PROMPT_DEFAULTS } from '../../functions/_shared/feedback-prompt-defaults.ts';

const [dir, scenario] = Deno.args;
const SCENARIOS = ['defaults', 'seeded', 'custom', 'reuse-same', 'reuse-after-edit', 'rpc-missing', 'rpc-error'];
if (!dir || !SCENARIOS.includes(scenario)) { console.error(`usage: run.ts <functions-dir> <${SCENARIOS.join('|')}>`); Deno.exit(2); }

const sha = async (t: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))).map((b) => b.toString(16).padStart(2, '0')).join('');
const customBody = (key: string) => `CUSTOM ${key.toUpperCase()} INSTRUCTIONS v2: ` + (FEEDBACK_PROMPT_DEFAULTS as Record<string, string>)[key].slice(0, 40);
const active: Record<string, { revision: number; body: string; content_hash: string }> = {};
const setActive = async (mode: 'none' | 'seeded' | 'custom') => {
  for (const k of Object.keys(active)) delete active[k];
  if (mode === 'none') return;
  for (const [key, body] of Object.entries(FEEDBACK_PROMPT_DEFAULTS)) {
    const text = mode === 'seeded' ? body : customBody(key);
    active[key] = { revision: mode === 'seeded' ? 1 : 2, body: text, content_hash: await sha(text) };
  }
};
await setActive(scenario === 'seeded' || scenario === 'reuse-same' ? 'seeded' : scenario === 'custom' || scenario === 'reuse-after-edit' ? 'custom' : 'none');
if (scenario === 'reuse-after-edit') await setActive('seeded'); // first request runs on the seeded text; the edit happens before the second

const learnerIds = CONTROL.events.filter((e) => e.event_type === 'student_message').map((e) => e.event_id);
const component = (score: number, feedback: string, evidence: string[]) => ({ score, feedback, evidence_event_ids: evidence, not_scored_reason: null });
const modelRequests: Array<{ system: string; user: string; kind: string }> = [];
const savedRuns: Array<{ input_fingerprint?: string; technical_incomplete?: boolean; result?: unknown; id: string }> = [];
const writes: Array<{ method: string; path: string; body: any }> = [];
let rpcMode: 'ok' | 'missing' | 'error' = scenario === 'rpc-missing' ? 'missing' : scenario === 'rpc-error' ? 'error' : 'ok';

const answer = (kind: string) => {
  if (kind === 'communication') return { communication_breakdown: { focused_information_gathering: component(2, 'Asked for vitals and glucose.', [learnerIds[0]]), closed_loop_team_communication: component(2, 'Asked to be called.', [learnerIds[1]]), efficiency_deduction: component(0, 'No deduction.', []) }, learning_objectives: 'Recognized and treated hypoglycemia.' };
  if (kind === 'mdm') return { clinical_reasoning_breakdown: { orders_monitoring_quality: component(2, 'Treated and planned a recheck.', [learnerIds[1]]), clinical_reasoning_documentation: component(1, 'Brief note.', [learnerIds[1]]), safety_deduction: component(0, 'No concern.', []) }, safety_result: { level: 'none', action: 'none', rationale: 'No unsafe action.', evidence_event_ids: [] }, recommendations: ['Reassess after treatment.'] };
  return { strengths: [{ text: 'Checked glucose before treating.', evidence_event_ids: [learnerIds[0]] }, { text: 'Treated promptly with dextrose.', evidence_event_ids: [learnerIds[1]] }], improvements: [{ text: 'State a monitoring plan explicitly.', evidence_event_ids: [learnerIds[1]] }, { text: 'Document the reassessment time.', evidence_event_ids: [learnerIds[1]] }] };
};
const classify = (user: string) => user.includes('COMMUNICATION SECTION') || user.includes('communication_breakdown containing') || user.includes('CUSTOM COMMUNICATION') ? 'communication'
  : user.includes('MEDICAL DECISION-MAKING SECTION') || user.includes('CUSTOM MEDICAL_DECISION_MAKING') ? 'mdm' : 'commentary';

const server = Deno.serve({ port: 0, onListen: () => {} }, async (req) => {
  const url = new URL(req.url);
  const text = await req.text();
  let body: any = null; try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  const obj = (req.headers.get('accept') ?? '').includes('vnd.pgrst.object');
  const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  if (url.pathname.endsWith('/chat/completions')) {
    const system = String(body.messages?.[0]?.content ?? ''); const user = String(body.messages?.at(-1)?.content ?? '');
    const kind = classify(user); modelRequests.push({ system, user, kind });
    return json({ id: 's', object: 'chat.completion', created: 0, model: 'stub', choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(answer(kind)) }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
  }
  if (url.pathname === '/rest/v1/rpc/get_active_feedback_prompts') {
    if (rpcMode === 'missing') return json({ code: 'PGRST202', message: 'Could not find the function public.get_active_feedback_prompts without parameters in the schema cache' }, 404);
    if (rpcMode === 'error') return json({ code: 'XX000', message: 'connection reset' }, 500);
    return json(active);
  }
  if (url.pathname === '/rest/v1/rpc/get_assignment_event_manifest') return json(CONTROL);
  if (url.pathname === '/rest/v1/student_room_assignments' && req.method === 'GET') return json(obj ? assignmentRow('Hypoglycemia treated.') : [assignmentRow('Hypoglycemia treated.')]);
  if (url.pathname === '/rest/v1/feedback_assessment_runs' && req.method === 'GET') {
    const fp = url.searchParams.get('input_fingerprint')?.replace(/^eq\./, '');
    const hits = fp ? savedRuns.filter((r) => r.input_fingerprint === fp && r.technical_incomplete === false) : [];
    return json(obj ? (hits[0] ?? null) : hits.map((r) => ({ id: r.id, result: r.result })));
  }
  if (req.method === 'POST' || req.method === 'PATCH') {
    writes.push({ method: req.method, path: url.pathname.replace('/rest/v1/', ''), body });
    if (req.method === 'POST' && url.pathname.endsWith('feedback_assessment_runs')) {
      const id = `run-${savedRuns.length + 1}`; savedRuns.push({ id, input_fingerprint: body.input_fingerprint, technical_incomplete: body.technical_incomplete, result: body.result });
      return json(obj ? { id } : [{ id }], 201);
    }
    return new Response(null, { status: 204 });
  }
  return json({ message: `stub: unhandled ${req.method} ${url.pathname}` }, 404);
});
const base = `http://127.0.0.1:${(server.addr as Deno.NetAddr).port}`;
Deno.env.set('SUPABASE_URL', base); Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'stub'); Deno.env.set('OPENAI_API_KEY', 'stub'); Deno.env.set('OPENAI_BASE_URL', `${base}/v1`);
Deno.env.set('DENO_SERVE_ADDRESS', 'tcp:127.0.0.1:8139');
await import(new URL(`${dir.replace(/\/$/, '')}/generate-feedback/index.ts`, `file://${Deno.cwd()}/`).href);
await new Promise((r) => setTimeout(r, 300));
const call = async () => { const before = modelRequests.length; const res = await fetch('http://127.0.0.1:8139/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ assignmentId: ASSIGNMENT_ID }) }); const out = await res.json(); return { status: res.status, out, modelCalls: modelRequests.length - before }; };

const runs: any[] = [];
runs.push(await call());
if (scenario === 'reuse-same') runs.push(await call());
if (scenario === 'reuse-after-edit') { await setActive('custom'); runs.push(await call()); }

const sections = (n: number) => modelRequests.slice(n);
const has = (kind: string, needle: string, field: 'system' | 'user' = 'user') => modelRequests.filter((r) => r.kind === kind).every((r) => r[field].includes(needle)) && modelRequests.some((r) => r.kind === kind);
const fingerprints = savedRuns.map((r) => r.input_fingerprint);
const lastRunResult = savedRuns.at(-1)?.result as any;
const out = {
  scenario, runs: runs.map((r) => ({ status: r.status, modelCalls: r.modelCalls, error: r.out?.error, reused: r.out?.reused })),
  fingerprints,
  promptRevisions: lastRunResult?.debrief?.prompt_revisions ? Object.fromEntries(Object.entries(lastRunResult.debrief.prompt_revisions as Record<string, any>).map(([k, v]) => [k, `${v.source}${v.revision != null ? ' r' + v.revision : ''}`])) : null,
  modelSawDefaults: {
    shared: modelRequests.filter((r) => r.kind !== 'commentary').every((r) => r.system === FEEDBACK_PROMPT_DEFAULTS.shared_evaluation),
    communication: has('communication', FEEDBACK_PROMPT_DEFAULTS.communication), mdm: has('mdm', FEEDBACK_PROMPT_DEFAULTS.medical_decision_making), written: has('commentary', FEEDBACK_PROMPT_DEFAULTS.written_feedback),
  },
  modelSawCustom: {
    shared: modelRequests.filter((r) => r.kind !== 'commentary').every((r) => r.system.startsWith('CUSTOM SHARED_EVALUATION')),
    communication: has('communication', 'CUSTOM COMMUNICATION'), mdm: has('mdm', 'CUSTOM MEDICAL_DECISION_MAKING'), written: has('commentary', 'CUSTOM WRITTEN_FEEDBACK'),
  },
  writes: writes.length,
  _unused: sections(0).length,
};
console.log(JSON.stringify(out, null, 2));
Deno.exit(0);
