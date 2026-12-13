// p85mon PREVIEW ONLY: N simultaneous identical Test Rooms startup calls (one new assignment UUID) through the same route the
// frontend uses (gateway /rest/v1/rpc/create_test_user_assignment_with_manual_snapshot with the test_user's session), then one
// sequential retry. Creates exactly ONE new test_user attempt; deletes nothing. Never prints credentials.
//   BASE=http://127.0.0.1:55703 ROOM=2006 N=4 node supabase/preview/emr-flow/qa-startup-burst.mjs
import fs from 'node:fs'; import crypto from 'node:crypto';
const BASE = process.env.BASE ?? 'http://127.0.0.1:55703', ROOM = Number(process.env.ROOM ?? 2006), N = Number(process.env.N ?? 4);
const cfg = JSON.parse(fs.readFileSync(`${process.env.HOME}/p85mon-backend/accounts.json`));
const u = cfg.users.find((x) => x.email.startsWith('p85mon.testuser.a@'));
const tok = await fetch(`${BASE}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: u.email, password: u.password }) }).then((r) => r.json());
if (!tok.access_token) throw new Error('login failed');
const rpc = (name, args) => fetch(`${BASE}/rest/v1/rpc/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tok.access_token}` }, body: JSON.stringify(args) })
  .then(async (r) => ({ status: r.status, body: await r.text() }));
const cv = JSON.parse((await rpc('get_mar_eligible_case_version', { p_room_id: ROOM })).body).caseVersion;
const now = new Date().toISOString();
const args = { p_assignment_id: crypto.randomUUID(), p_room_id: ROOM, p_case_version: cv, p_effective_date: now, p_window_start: now, p_window_end: null };
const burst = await Promise.all(Array.from({ length: N }, () => rpc('create_test_user_assignment_with_manual_snapshot', args)));
const retry = await rpc('create_test_user_assignment_with_manual_snapshot', args);
const norm = (b) => { try { return JSON.parse(b); } catch { return b; } };
const created = burst.filter((r) => r.status === 200 && norm(r.body).replayed === false).length;
const replays = burst.filter((r) => r.status === 200 && r.body === retry.body).length;
const errors = burst.filter((r) => r.status !== 200).map((r) => `${r.status} ${r.body.slice(0, 120)}`);
console.log(JSON.stringify({ room: ROOM, caseVersion: cv, assignmentId: args.p_assignment_id, n: N, statuses: burst.map((r) => r.status), created, replaysIdenticalToRetry: replays, errors, retry: norm(retry.body) }));
process.exit(created === 1 && replays === N - 1 && errors.length === 0 && retry.status === 200 && norm(retry.body).replayed === true ? 0 : 1);
