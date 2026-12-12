// Shared infrastructure for run.ts (checks) and lab.ts (interactive preview): a stub backend in front of a REAL
// throwaway Postgres + PostgREST (see up.sh), a stubbed model, stub auth, and the real generate-feedback and
// rerun-assessments source loaded in-process. Synthetic data only.
import { CONTROL, OPENER_ONLY } from '../fixtures.ts';

export const PEOPLE = {
  learner: { id: '00000000-0000-4000-8000-0000000000b1', token: 'tok-learner' },
  super: { id: '00000000-0000-4000-8000-0000000000c1', token: 'tok-super' },
  adminA: { id: '00000000-0000-4000-8000-0000000000d1', token: 'tok-admin-a' },
  adminB: { id: '00000000-0000-4000-8000-0000000000d2', token: 'tok-admin-b' },
  otherLearner: { id: '00000000-0000-4000-8000-0000000000b2', token: 'tok-learner-b' },
} as const;
export const SCHOOL = { A: '00000000-0000-4000-8000-00000000005a', B: '00000000-0000-4000-8000-00000000005b' } as const;
/** `user:<profile id>` signs in as that exact profile (e.g. a freshly created learner who owns an assignment). */
export type Who = keyof typeof PEOPLE | 'service' | 'anonymous' | `user:${string}`;
const SERVICE_KEY_LABEL = 'stub-service-role-key';

const b64 = (b: Uint8Array | string) => btoa(typeof b === 'string' ? b : String.fromCharCode(...b)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
export const psql = async (sql: string): Promise<string> => {
  const p = new Deno.Command('docker', { args: ['exec', '-i', 'pgg-db', 'psql', '-X', '-At', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres'], stdin: 'piped', stdout: 'piped', stderr: 'piped' }).spawn();
  const w = p.stdin.getWriter(); await w.write(new TextEncoder().encode(sql)); await w.close();
  const r = await p.output();
  if (!r.success) throw new Error(new TextDecoder().decode(r.stderr));
  return new TextDecoder().decode(r.stdout).trim();
};

export const model = { calls: 0, delayMs: 0, fail: false, badEvidence: false, mdmMaxTokens: [] as number[], followPacket: false, zeros: false, allZeros: false };
const learnerIds = CONTROL.events.filter((e) => e.event_type === 'student_message').map((e) => e.event_id);
const component = (score: number | null, feedback: string, evidence: string[]) => model.zeros && (model.allZeros || !feedback.startsWith('Brief')) && score !== null
  ? { score: 0, feedback: 'No learner action is recorded for this component.', evidence_event_ids: [], not_scored_reason: null }
  : { score, feedback, evidence_event_ids: evidence, not_scored_reason: null };
const modelContent = (user: string) => {
  // followPacket: cite events that are really in the packet the function sent (QA of what reaches the scorer), instead of the fixed CONTROL ids.
  const ids = model.followPacket ? [...user.matchAll(/^((?:chat|note|order|action|assignment-note|pm|lab|vital):?[^\s|]*) \| /gm)].map((m) => m[1]) : [];
  const ev = ids.length ? [ids[0], ids[ids.length - 1]] : learnerIds;
  if (user.includes('COMMUNICATION SECTION')) return { communication_breakdown: { focused_information_gathering: component(2, 'Asked for vitals and glucose.', [ev[0]]), closed_loop_team_communication: component(2, 'Asked to be called with the recheck.', [ev[1]]), efficiency_deduction: component(0, 'No deduction.', []) }, learning_objectives: 'Recognized and treated hypoglycemia.' };
  if (user.includes('MEDICAL DECISION-MAKING SECTION')) return { clinical_reasoning_breakdown: { orders_monitoring_quality: component(2, 'Treated and planned a recheck.', [ev[1]]), clinical_reasoning_documentation: component(1, 'Brief note.', [ev[1]]), safety_deduction: component(0, 'No safety concern.', []) }, safety_result: { level: 'none', action: 'none', rationale: 'No unsafe action recorded.', evidence_event_ids: [] }, recommendations: ['Reassess after treatment.'] };
  if (model.badEvidence) return { strengths: [{ text: 'Checked glucose before treating.', evidence_event_ids: ['chat:does-not-exist'] }, { text: 'Treated promptly with dextrose.', evidence_event_ids: ['chat:does-not-exist'] }], improvements: [{ text: 'State a monitoring plan explicitly.', evidence_event_ids: ['chat:does-not-exist'] }, { text: 'Document the reassessment time.', evidence_event_ids: ['chat:does-not-exist'] }] };
  return { strengths: [{ text: 'Checked glucose before treating.', evidence_event_ids: [ev[0]] }, { text: 'Treated promptly with dextrose.', evidence_event_ids: [ev[1]] }], improvements: [{ text: 'State a monitoring plan explicitly.', evidence_event_ids: [ev[1]] }, { text: 'Document the reassessment time.', evidence_event_ids: [ev[1]] }] };
};

type Handler = (req: Request) => Response | Promise<Response>;
export type Build = { gen: Handler; rerun: Handler };

// Loads a functions tree in-process and keeps the request handlers its modules register (no ports are opened).
const realServe = Deno.serve;
const loadHandler = async (dir: string, fn: string): Promise<Handler> => {
  let captured: Handler | null = null;
  (Deno as unknown as { serve: unknown }).serve = (...args: unknown[]) => { captured = args.find((a) => typeof a === 'function') as Handler; return { addr: { port: 0 }, finished: Promise.resolve(), shutdown: () => Promise.resolve() }; };
  try { await import(new URL(`${dir.replace(/\/$/, '')}/${fn}/index.ts`, `file://${Deno.cwd()}/`).href); } finally { (Deno as unknown as { serve: unknown }).serve = realServe; }
  if (!captured) throw new Error(`no handler registered by ${dir}/${fn}`);
  return captured;
};

export async function startHarness(opts: {
  dirs: Record<string, string>; port?: number; extra?: (req: Request) => Promise<Response | null>;
  /** Preview mode: another PostgREST, its JWT secret, and a resolver that validates real (gateway-signed) user tokens. */
  restUrl?: string; jwtSecret?: string; resolveUser?: (token: string) => { id: string } | null;
}) {
  const secret = opts.jwtSecret ?? (await Deno.readTextFile('/tmp/pgg-jwt-secret')).trim();
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signingInput = `${b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64(JSON.stringify({ role: 'service_role', exp: 4102444800 }))}`;
  const postgrestJwt = `${signingInput}.${b64(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signingInput))))}`;
  const builds: Record<string, Build> = {};
  const state = { active: Object.keys(opts.dirs)[0] };
  const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json' } });

  const server = Deno.serve({ hostname: '127.0.0.1', port: opts.port ?? 0, onListen: () => {} }, async (req) => {
    const url = new URL(req.url);
    if (url.pathname.endsWith('/chat/completions')) {
      model.calls++;
      const body = await req.json();
      if (String(body.messages?.at(-1)?.content ?? '').includes('MEDICAL DECISION-MAKING SECTION')) model.mdmMaxTokens.push(Number(body.max_completion_tokens ?? 0));
      if (model.delayMs) await new Promise((r) => setTimeout(r, model.delayMs));
      if (model.fail) return json({ error: { message: 'stub model failure' } }, 500);
      return json({ id: 'stub', object: 'chat.completion', created: 0, model: 'stub', choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(modelContent(String(body.messages?.at(-1)?.content ?? ''))) }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
    }
    // Stub GoTrue: a bearer token maps to a synthetic user, anything else is invalid.
    if (url.pathname === '/auth/v1/user') {
      const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
      const person = opts.resolveUser ? (opts.resolveUser(token) ? { ...opts.resolveUser(token)!, token } : undefined) : token.startsWith('tok-user-') ? { id: token.slice('tok-user-'.length), token } : Object.values(PEOPLE).find((p) => p.token === token);
      return person ? json({ id: person.id, aud: 'authenticated', role: 'authenticated', email: `${person.token}@example.test`, app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' }) : json({ message: 'invalid JWT' }, 401);
    }
    // rerun-assessments -> generate-feedback (same build) with whatever bearer it sent.
    if (url.pathname === '/functions/v1/generate-feedback') return builds[state.active].gen(req);
    if (url.pathname.startsWith('/rest/v1/')) {
      const headers = new Headers(req.headers); headers.delete('apikey'); headers.delete('host'); headers.set('authorization', `Bearer ${postgrestJwt}`);
      const res = await fetch(`${opts.restUrl ?? 'http://127.0.0.1:55612'}/${url.pathname.slice('/rest/v1/'.length)}${url.search}`, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : await req.text() });
      return new Response(res.body, { status: res.status, headers: res.headers });
    }
    const extra = opts.extra ? await opts.extra(req) : null;
    return extra ?? new Response('not found', { status: 404 });
  });
  const base = `http://127.0.0.1:${(server.addr as Deno.NetAddr).port}`;
  Deno.env.set('SUPABASE_URL', base); Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', SERVICE_KEY_LABEL); Deno.env.set('OPENAI_API_KEY', 'stub'); Deno.env.set('OPENAI_BASE_URL', `${base}/v1`);
  for (const [name, dir] of Object.entries(opts.dirs)) builds[name] = { gen: await loadHandler(dir, 'generate-feedback'), rerun: await loadHandler(dir, 'rerun-assessments') };

  const authHeader = (who: Who): Record<string, string> => who === 'anonymous' ? {} : { authorization: `Bearer ${who === 'service' ? SERVICE_KEY_LABEL : who.startsWith('user:') ? `tok-user-${who.slice(5)}` : PEOPLE[who as keyof typeof PEOPLE].token}` };
  const post = async (h: Handler, body: unknown, who: Who) => {
    const res = await h(new Request('http://function.local/', { method: 'POST', headers: { 'content-type': 'application/json', ...authHeader(who) }, body: JSON.stringify(body) }));
    return { http: res.status, body: await res.json() as Record<string, any> };
  };
  return {
    base,
    // A learner (their own JWT) is the default caller, as with the real client.
    call: (build: string, assignmentId: string, body: Record<string, unknown> = {}, who: Who = 'learner') => { state.active = build; return post(builds[build].gen, { assignmentId, ...body }, who); },
    rerun: (build: string, body: Record<string, unknown>, who: Who) => { state.active = build; return post(builds[build].rerun, body, who); },
    server,
  };
}

// ---- seeding / snapshots --------------------------------------------------------------------
export type Seed = {
  scores?: [number, number];
  grade?: number;                         // legacy grade-only row (0 allowed)
  status?: 'pending' | 'failed' | 'completed';
  debrief?: Record<string, unknown>;
  nurseFeedback?: Record<string, unknown>;
  noActivity?: boolean;                   // a saved no-learner-activity record (+ one history row)
  manifest?: unknown; manifestDelayS?: number;
  student?: 'learner' | 'otherLearner';
  id?: string;                            // force the assignment id (manifest provenance must name the real row)
  studentId?: string;                     // a specific profile (see newLearner); overrides `student`
  schoolId?: string | null;               // the ASSIGNMENT's school (default: school A)
};
// A fresh synthetic learner profile (e.g. to model a school transfer or repeat attempts without touching shared people).
export const newLearner = async (school: string | null): Promise<string> =>
  (await psql(`insert into profiles (id, role, school_id, full_name, email) values (gen_random_uuid(), 'student', ${school ? `'${school}'` : 'null'}, 'Lena Learner', 'lena.learner@example.test') returning id;`)).split('\n')[0];
export const moveLearner = (id: string, school: string | null) => psql(`update profiles set school_id = ${school ? `'${school}'` : 'null'} where id = '${id}';`);
export const seed = async (s: Seed = {}): Promise<string> => {
  const hasSaved = Boolean(s.scores);
  const status = s.status ?? (hasSaved || s.noActivity ? 'completed' : 'pending');
  const debrief = s.debrief ?? (s.noActivity ? { technical_incomplete: true, reason: 'no_learner_activity' } : null);
  const lit = (v: unknown) => v == null ? 'null' : `$j$${JSON.stringify(v)}$j$::jsonb`;
  const id = (await psql(`insert into student_room_assignments (id, student_id, school_id, room_id, status, student_progress_note, rubric_version, case_key_version, assessment_case_key_version, assessment_version, feedback_status, feedback_error, communication_score, mdm_score, grade, technical_incomplete, feedback_debrief, nurse_feedback)
    values ('${s.id ?? crypto.randomUUID()}', '${s.studentId ?? PEOPLE[s.student ?? 'learner'].id}', ${s.schoolId === null ? 'null' : `'${s.schoolId ?? SCHOOL.A}'`}, 80, 'completed', '', 'seed-rubric', 'room-80-mar-v1', 'seed-key', 'seed-assessment', '${status}', ${status === 'failed' ? `'old error'` : 'null'},
    ${s.scores?.[0] ?? 'null'}, ${s.scores?.[1] ?? 'null'}, ${s.grade ?? 'null'}, ${s.noActivity ? 'true' : 'false'}, ${lit(debrief)}, ${lit(s.nurseFeedback)}) returning id;`)).split('\n')[0];
  await psql(`insert into fixture_manifest values ('${id}', $j$${JSON.stringify(s.manifest ?? CONTROL)}$j$::jsonb, ${s.manifestDelayS ?? 0});`);
  if (s.noActivity) await psql(`insert into feedback_assessment_runs (assignment_id, attempt_id, rubric_version, case_key_version, assessment_version, technical_incomplete, result) values ('${id}','${id}','v','v','v',true,'{"reason":"no_learner_activity"}');`);
  return id;
};
export const snap = async (id: string) => JSON.parse(await psql(`select row_to_json(t) from (select feedback_status as status, feedback_error as error, communication_score::float as c, mdm_score::float as m, grade::float as grade, technical_incomplete as ti, feedback_debrief->>'reason' as reason, feedback_debrief as debrief, nurse_feedback, case_key_version as mar_version, assessment_case_key_version as grading_key, (select count(*)::int from feedback_assessment_runs r where r.assignment_id = a.id) as runs from student_room_assignments a where id = '${id}') t;`));
export const OPENER = OPENER_ONLY;
export const ACTIVITY = CONTROL;
