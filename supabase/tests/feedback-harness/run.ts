// Runs a generate-feedback source tree against an in-process stub of PostgREST + the
// OpenAI chat API, then prints what the function did. No network to Supabase/OpenAI.
//   deno run -A supabase/tests/feedback-harness/run.ts <functions-dir> <opener|control|opener-comments|opener-scored|opener-scored-force>
import { ASSIGNMENT_ID, CONTROL, OPENER_ONLY, assignmentRow } from './fixtures.ts';

const [dir, which] = Deno.args;
if (!dir || !['opener', 'control', 'opener-comments', 'opener-scored', 'opener-scored-force'].includes(which)) { console.error('usage: run.ts <functions-dir> <opener|control|opener-comments|opener-scored|opener-scored-force>'); Deno.exit(2); }
const manifest = which.startsWith('opener') ? OPENER_ONLY : CONTROL;
const note = which.startsWith('opener') ? '' : 'Hypoglycemia (glucose 54). Treated with D50, recheck in 15 minutes.';
const log: { writes: Array<{ method: string; path: string; body: unknown }>; modelCalls: number; modelSections: string[] } = { writes: [], modelCalls: 0, modelSections: [] };
const ids = (m: typeof manifest) => m.events.filter((e) => e.event_type === 'student_message').map((e) => e.event_id);
const learnerIds = ids(manifest);
const component = (score: number | null, feedback: string, evidence: string[], reason: string | null = null) => ({ score, feedback, evidence_event_ids: evidence, not_scored_reason: reason });

const modelReply = (content: string) => ({ id: 'stub', object: 'chat.completion', created: 0, model: 'stub', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
const handleModel = (body: any) => {
  const user = String(body.messages?.at(-1)?.content ?? '');
  log.modelCalls++;
  const hasLearner = learnerIds.length > 0;
  if (user.includes('COMMUNICATION SECTION')) {
    log.modelSections.push('communication');
    return { communication_breakdown: {
      focused_information_gathering: hasLearner ? component(2, 'Asked for vitals and glucose.', [learnerIds[0]]) : component(0, 'No learner questions recorded.', []),
      closed_loop_team_communication: hasLearner ? component(2, 'Asked to be called with the recheck.', [learnerIds[1]]) : component(0, 'No learner requests recorded.', []),
      efficiency_deduction: component(0, 'No deduction.', []),
    }, learning_objectives: hasLearner ? 'Recognized and treated hypoglycemia.' : 'No learner actions were recorded.' };
  }
  if (user.includes('MEDICAL DECISION-MAKING SECTION')) {
    log.modelSections.push('mdm');
    return { clinical_reasoning_breakdown: {
      orders_monitoring_quality: hasLearner ? component(2, 'Treated and planned a recheck.', [learnerIds[1]]) : component(0, 'No orders recorded.', []),
      clinical_reasoning_documentation: hasLearner ? component(1, 'Brief note.', [learnerIds[1]]) : component(0, 'No note.', []),
      safety_deduction: component(0, 'No safety concern.', []),
    }, safety_result: { level: 'none', action: 'none', rationale: 'No unsafe action recorded.', evidence_event_ids: [] }, recommendations: ['Reassess after treatment.'] };
  }
  log.modelSections.push('commentary');
  return hasLearner
    ? { strengths: [{ text: 'Checked glucose before treating.', evidence_event_ids: [learnerIds[0]] }, { text: 'Treated promptly with dextrose.', evidence_event_ids: [learnerIds[1]] }],
        improvements: [{ text: 'State a monitoring plan explicitly.', evidence_event_ids: [learnerIds[1]] }, { text: 'Document the reassessment time.', evidence_event_ids: [learnerIds[1]] }] }
    : { status: 'insufficient_evidence', explanation: 'The learner authored no messages, orders or notes after the first page.' };
};

const server = Deno.serve({ port: 0, onListen: () => {} }, async (req) => {
  const url = new URL(req.url);
  const text = await req.text();
  let body: unknown = null; try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  const wantsObject = (req.headers.get('accept') ?? '').includes('vnd.pgrst.object');
  const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  if (url.pathname.endsWith('/chat/completions')) return json(modelReply(JSON.stringify(handleModel(body))));
  if (url.pathname === '/rest/v1/rpc/get_assignment_event_manifest') return json(manifest);
  // The guarded commit RPC (history run + assignment result in one transaction). The stub always accepts;
  // the real lock/guard logic is exercised against a real Postgres in ./real-db.
  if (url.pathname === '/rest/v1/rpc/commit_feedback_result') { log.writes.push({ method: req.method, path: 'rpc/commit_feedback_result', body }); return json({ committed: true, reason: null, run_id: `run-${log.writes.length}` }); }
  if (url.pathname === '/rest/v1/student_room_assignments' && req.method === 'GET') return json(wantsObject ? assignmentRow(note, which.startsWith('opener-scored')) : [assignmentRow(note, which.startsWith('opener-scored'))]);
  if (url.pathname === '/rest/v1/feedback_assessment_runs' && req.method === 'GET') return json(wantsObject ? null : []);
  if (req.method === 'POST' || req.method === 'PATCH') {
    log.writes.push({ method: req.method, path: url.pathname.replace('/rest/v1/', ''), body });
    if (req.method === 'POST' && url.pathname.endsWith('feedback_assessment_runs')) return json(wantsObject ? { id: `run-${log.writes.length}` } : [{ id: `run-${log.writes.length}` }], 201);
    return new Response(null, { status: 204 });
  }
  return json({ message: `stub: unhandled ${req.method} ${url.pathname}` }, 404);
});
const base = `http://127.0.0.1:${(server.addr as Deno.NetAddr).port}`;
Deno.env.set('SUPABASE_URL', base); Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'stub'); Deno.env.set('OPENAI_API_KEY', 'stub'); Deno.env.set('OPENAI_BASE_URL', `${base}/v1`);
Deno.env.set('DENO_SERVE_ADDRESS', 'tcp:127.0.0.1:8137');
await import(new URL(`${dir.replace(/\/$/, '')}/generate-feedback/index.ts`, `file://${Deno.cwd()}/`).href);
await new Promise((r) => setTimeout(r, 300));
const res = await fetch('http://127.0.0.1:8137/', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer stub' }, body: JSON.stringify({ assignmentId: ASSIGNMENT_ID, commentsOnly: which === 'opener-comments', forceRegrade: which === 'opener-scored-force' }) });
const out = await res.json();
const summarize = (w: { method: string; path: string; body: any }) => {
  const raw = w.body as any ?? {};
  const b = raw.p_patch ? { ...raw.p_patch, result: raw.p_run?.result, technical_incomplete: raw.p_patch.technical_incomplete ?? raw.p_run?.technical_incomplete } : raw;
  return { mode: raw.p_mode, op: `${w.method} ${w.path}`, technical_incomplete: b.technical_incomplete, feedback_status: b.feedback_status, feedback_error: b.feedback_error && String(b.feedback_error).slice(0, 260), scores: b.communication_score != null ? { communication: b.communication_score, mdm: b.mdm_score } : undefined, reason: b.feedback_debrief?.reason ?? b.result?.reason, run_result_keys: b.result ? Object.keys(b.result).slice(0, 6) : undefined };
};
console.log(JSON.stringify({ case: which, http_status: res.status, response: out, model_calls: log.modelCalls, model_sections: log.modelSections, writes: log.writes.map(summarize) }, null, 2));
Deno.exit(0);
