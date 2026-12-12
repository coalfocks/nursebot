// Interactive preview for PR #83: pick a synthetic starting review, an attempt, a request and a mid-flight event,
// run it against the real generate-feedback source on a THROWAWAY Postgres (see up.sh), and see the database rows
// before/after. Can run the fixed function and the pre-fix function (PR head 87b8c49) side by side.
// Synthetic data only: stubbed model, no Supabase/OpenAI, no secrets, nothing persistent.
//   deno run -A supabase/tests/feedback-harness/real-db/lab.ts <fixed-functions-dir> <before-functions-dir> [port]
import { CONTROL, OPENER_ONLY } from '../fixtures.ts';

const [afterDir, beforeDir, portArg] = Deno.args;
if (!afterDir || !beforeDir) { console.error('usage: lab.ts <fixed-functions-dir> <before-functions-dir> [port]'); Deno.exit(2); }
const PORT = Number(portArg ?? 55613);

const b64 = (b: Uint8Array | string) => btoa(typeof b === 'string' ? b : String.fromCharCode(...b)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const secret = (await Deno.readTextFile('/tmp/pgg-jwt-secret')).trim();
const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
const signingInput = `${b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64(JSON.stringify({ role: 'service_role', exp: 4102444800 }))}`;
const serviceJwt = `${signingInput}.${b64(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signingInput))))}`;

const psql = async (sql: string): Promise<string> => {
  const p = new Deno.Command('docker', { args: ['exec', '-i', 'pgg-db', 'psql', '-X', '-At', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres'], stdin: 'piped', stdout: 'piped', stderr: 'piped' }).spawn();
  const w = p.stdin.getWriter(); await w.write(new TextEncoder().encode(sql)); await w.close();
  const r = await p.output();
  if (!r.success) throw new Error(new TextDecoder().decode(r.stderr));
  return new TextDecoder().decode(r.stdout).trim();
};

const model = { calls: 0, delayMs: 0, fail: false };
const learnerIds = CONTROL.events.filter((e) => e.event_type === 'student_message').map((e) => e.event_id);
const component = (score: number | null, feedback: string, evidence: string[]) => ({ score, feedback, evidence_event_ids: evidence, not_scored_reason: null });
const modelContent = (user: string) => {
  if (user.includes('COMMUNICATION SECTION')) return { communication_breakdown: { focused_information_gathering: component(2, 'Asked for vitals and glucose.', [learnerIds[0]]), closed_loop_team_communication: component(2, 'Asked to be called with the recheck.', [learnerIds[1]]), efficiency_deduction: component(0, 'No deduction.', []) }, learning_objectives: 'Recognized and treated hypoglycemia.' };
  if (user.includes('MEDICAL DECISION-MAKING SECTION')) return { clinical_reasoning_breakdown: { orders_monitoring_quality: component(2, 'Treated and planned a recheck.', [learnerIds[1]]), clinical_reasoning_documentation: component(1, 'Brief note.', [learnerIds[1]]), safety_deduction: component(0, 'No safety concern.', []) }, safety_result: { level: 'none', action: 'none', rationale: 'No unsafe action recorded.', evidence_event_ids: [] }, recommendations: ['Reassess after treatment.'] };
  return { strengths: [{ text: 'Checked glucose before treating.', evidence_event_ids: [learnerIds[0]] }, { text: 'Treated promptly with dextrose.', evidence_event_ids: [learnerIds[1]] }], improvements: [{ text: 'State a monitoring plan explicitly.', evidence_event_ids: [learnerIds[1]] }, { text: 'Document the reassessment time.', evidence_event_ids: [learnerIds[1]] }] };
};

const html = await Deno.readTextFile(new URL('./lab.html', import.meta.url));
const lock = { busy: false };

const handler = async (req: Request): Promise<Response> => {
  const url = new URL(req.url);
  const json = (d: unknown, status = 200) => new Response(JSON.stringify(d, null, 2), { status, headers: { 'content-type': 'application/json' } });
  // function-under-test traffic
  if (url.pathname.endsWith('/chat/completions')) {
    model.calls++;
    const body = await req.json();
    if (model.delayMs) await new Promise((r) => setTimeout(r, model.delayMs));
    if (model.fail) return json({ error: { message: 'stub model failure' } }, 500);
    return json({ id: 'stub', object: 'chat.completion', created: 0, model: 'stub', choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(modelContent(String(body.messages?.at(-1)?.content ?? ''))) }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
  }
  if (url.pathname.startsWith('/rest/v1/')) {
    const headers = new Headers(req.headers); headers.delete('apikey'); headers.delete('host'); headers.set('authorization', `Bearer ${serviceJwt}`);
    const res = await fetch(`http://127.0.0.1:55612/${url.pathname.slice('/rest/v1/'.length)}${url.search}`, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : await req.text() });
    return new Response(res.body, { status: res.status, headers: res.headers });
  }
  // lab UI
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  if (req.method === 'POST' && url.pathname === '/api/run') {
    if (lock.busy) return json({ error: 'another run is in progress, try again in a few seconds' }, 429);
    lock.busy = true;
    try { return json(await runScenario(await req.json())); } catch (e) { return json({ error: String(e) }, 500); } finally { lock.busy = false; }
  }
  return new Response('not found', { status: 404 });
};

// One server for both the lab UI and the stub backend so SUPABASE_URL / OPENAI_BASE_URL point at it.
const server = Deno.serve({ hostname: '127.0.0.1', port: PORT, onListen: () => console.log(`lab on http://127.0.0.1:${PORT}`) }, handler);
const base = `http://127.0.0.1:${(server.addr as Deno.NetAddr).port}`;
Deno.env.set('SUPABASE_URL', base); Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', serviceJwt); Deno.env.set('OPENAI_API_KEY', 'stub'); Deno.env.set('OPENAI_BASE_URL', `${base}/v1`);
// Load each function build in-process and keep its request handler (no extra ports are opened).
type Handler = (req: Request) => Response | Promise<Response>;
const realServe = Deno.serve;
const load = async (dir: string): Promise<Handler> => {
  let captured: Handler | null = null;
  (Deno as unknown as { serve: unknown }).serve = (...args: unknown[]) => { captured = args.find((a) => typeof a === 'function') as Handler; return { addr: { port: 0 }, finished: Promise.resolve(), shutdown: () => Promise.resolve() }; };
  try { await import(new URL(`${dir.replace(/\/$/, '')}/generate-feedback/index.ts`, `file://${Deno.cwd()}/`).href); } finally { (Deno as unknown as { serve: unknown }).serve = realServe; }
  if (!captured) throw new Error(`no handler registered by ${dir}`);
  return captured;
};
const handlers = { fixed: await load(afterDir), before: await load(beforeDir) };

type Params = { which: 'fixed' | 'before'; start: 'saved' | 'unscored' | 'failed' | 'no_activity'; attempt: 'activity' | 'opener'; request: 'ordinary' | 'admin_regrade' | 'admin_comments'; midflight: 'none' | 'other_result' | 'second_request'; model: 'ok' | 'fails' };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function runScenario(p: Params) {
  model.calls = 0; model.fail = p.model === 'fails'; model.delayMs = p.attempt === 'activity' ? 700 : 0;
  const manifestDelay = p.attempt === 'opener' && p.midflight !== 'none' ? 1 : 0;
  const saved = p.start === 'saved';
  const id = (await psql(`insert into student_room_assignments (room_id, status, student_progress_note, rubric_version, assessment_case_key_version, assessment_version, feedback_status, feedback_error, communication_score, mdm_score, technical_incomplete, feedback_debrief)
    values (80, 'completed', '', 'seed-rubric', 'seed-key', 'seed-assessment', '${saved || p.start === 'no_activity' ? 'completed' : p.start === 'failed' ? 'failed' : 'pending'}', ${p.start === 'failed' ? `'old error'` : 'null'},
    ${saved ? 3 : 'null'}, ${saved ? 2 : 'null'}, ${p.start === 'no_activity' ? 'true' : 'false'}, ${saved ? `'{"approach_summary":"saved summary"}'::jsonb` : p.start === 'no_activity' ? `'{"technical_incomplete":true,"reason":"no_learner_activity"}'::jsonb` : 'null'}) returning id;`)).split('\n')[0];
  await psql(`insert into fixture_manifest values ('${id}', $j$${JSON.stringify(p.attempt === 'opener' ? OPENER_ONLY : CONTROL)}$j$::jsonb, ${manifestDelay});`);
  if (p.start === 'no_activity') await psql(`insert into feedback_assessment_runs (assignment_id, attempt_id, rubric_version, case_key_version, assessment_version, technical_incomplete, result) values ('${id}','${id}','v','v','v',true,'{"reason":"no_learner_activity"}');`);
  const snap = async () => JSON.parse(await psql(`select row_to_json(t) from (select feedback_status as status, feedback_error as error, communication_score::float as communication, mdm_score::float as mdm, technical_incomplete, feedback_debrief->>'reason' as reason, (select count(*)::int from feedback_assessment_runs r where r.assignment_id = a.id) as history_runs from student_room_assignments a where id = '${id}') t;`));
  const before = await snap();
  const body = { assignmentId: id, ...(p.request === 'admin_regrade' ? { forceRegrade: true, adminRerun: true } : {}), ...(p.request === 'admin_comments' ? { commentsOnly: true, adminRerun: true } : {}) };
  const send = () => Promise.resolve(handlers[p.which](new Request('http://function.local/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))).then(async (r) => ({ http: r.status, body: await r.json() }));
  const reqs: Promise<{ http: number; body: Record<string, unknown> }>[] = [send()];
  let midNote = 'none';
  if (p.midflight === 'second_request') { reqs.push(send()); midNote = 'a second identical request started at the same moment'; }
  if (p.midflight === 'other_result') {
    await sleep(p.attempt === 'opener' ? 400 : 350);
    await psql(`update student_room_assignments set feedback_status='completed', communication_score=3, mdm_score=2 where id='${id}';`);
    midNote = 'another request saved scores 3/5 + 2/5 while this one was running';
  }
  const responses = await Promise.all(reqs);
  const after = await snap();
  const notes: string[] = [];
  const lostScores = (before.communication != null || p.midflight === 'other_result') && after.communication == null;
  if (lostScores) notes.push('Saved scores were cleared.');
  if ((saved || p.midflight === 'other_result') && after.communication != null && (after.communication !== 3 || after.mdm !== 2) && p.request === 'ordinary') notes.push('Saved scores 3/5 + 2/5 were replaced by a new result.');
  if ((saved || p.midflight === 'other_result') && after.status === 'failed' && p.request === 'ordinary') notes.push('A saved review was marked failed.');
  if (!notes.length) notes.push(p.request === 'ordinary' && (saved || p.midflight === 'other_result') ? 'Saved review untouched.' : 'No protection issue; see the rows below.');
  return { id, which: p.which, midflight: midNote, before, after, responses, model_calls: model.calls, verdict: notes };
}
