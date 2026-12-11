#!/usr/bin/env node
// Admin Analytics attempt-retrieval completeness harness (LOCAL THROWAWAY ONLY).
//
// Starts postgres:15.3-alpine + postgrest/postgrest on 127.0.0.1, seeds scripts/fixtures/analytics-fetch-completeness.sql
// (prod-shaped RLS, db-max-rows=1000, heavy created_at ties straddling page boundaries), then compares the attempt ids
// returned by the OLD offset loop (src/test/legacyAnalyticsFetch.ts) and the NEW keyset helper (src/lib/analyticsFetch.ts)
// against `select id` truth, with and without a concurrent insert mid-load, as super_admin and school_admin. Also
// computes dashboard and Excel totals from each row set. Containers/network are removed at exit unless --keep.
//
// Usage: node scripts/analytics-fetch-completeness.mjs [--runs 3] [--keep]
// Never point this at a shared or production database: it creates and drops its own containers.
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createServer } from 'vite';
import { PostgrestClient } from '@supabase/postgrest-js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const runs = Number(args[args.indexOf('--runs') + 1]) || (args.includes('--runs') ? 3 : 3);
const keep = args.includes('--keep');
const PG_PORT = Number(process.env.AFC_PG_PORT ?? 55441);
const REST_PORT = Number(process.env.AFC_REST_PORT ?? 55442);
const NAME = 'nb-analytics-fetch';
const SECRET = 'local-throwaway-jwt-secret-at-least-32-characters-long';
const SCHOOL_A = 'a0000000-0000-4000-8000-00000000000a';
const SUPER = '5a000000-0000-4000-8000-000000000001';
const SCHOOL_ADMIN = '5a000000-0000-4000-8000-000000000002';

const sh = (cmd, cmdArgs, opts = {}) => execFileSync(cmd, cmdArgs, { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'], ...opts });
const docker = (...a) => sh('docker', a);
const psql = (sql) => sh('docker', ['exec', '-i', `${NAME}-db`, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-At', '-c', sql]).trim();
const cleanup = () => {
  for (const c of [`${NAME}-rest`, `${NAME}-db`]) { try { docker('rm', '-f', '-v', c); } catch { /* absent */ } }
  try { docker('network', 'rm', `${NAME}-net`); } catch { /* absent */ }
};

const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
const jwt = (claims) => { const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ ...claims, exp: Math.floor(Date.now() / 1000) + 3600 })}`; return `${body}.${createHmac('sha256', SECRET).update(body).digest('base64url')}`; };

async function start() {
  cleanup();
  docker('network', 'create', `${NAME}-net`);
  docker('run', '-d', '--name', `${NAME}-db`, '--network', `${NAME}-net`, '-p', `127.0.0.1:${PG_PORT}:5432`, '-e', 'POSTGRES_PASSWORD=postgres', 'postgres:15.3-alpine');
  for (let i = 0; ; i += 1) { try { psql('select 1'); break; } catch (e) { if (i > 60) throw e; await sleep(500); } }
  sh('docker', ['exec', '-i', `${NAME}-db`, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q'], { input: (await import('node:fs')).readFileSync(path.join(root, 'scripts/fixtures/analytics-fetch-completeness.sql'), 'utf8') });
  docker('run', '-d', '--name', `${NAME}-rest`, '--network', `${NAME}-net`, '-p', `127.0.0.1:${REST_PORT}:3000`,
    '-e', `PGRST_DB_URI=postgres://authenticator:authenticator@${NAME}-db:5432/postgres`, '-e', 'PGRST_DB_SCHEMAS=public',
    '-e', 'PGRST_DB_ANON_ROLE=anon', '-e', `PGRST_JWT_SECRET=${SECRET}`, '-e', 'PGRST_DB_MAX_ROWS=1000', 'postgrest/postgrest:v12.2.3');
  for (let i = 0; ; i += 1) { try { const r = await fetch(`http://127.0.0.1:${REST_PORT}/`); if (r.ok) break; } catch (e) { if (i > 60) throw e; } await sleep(500); }
}

const vite = await createServer({ root, configFile: false, logLevel: 'error', server: { middlewareMode: true, hmr: false }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } });
const { fetchAnalyticsAttempts, dedupeByAssignmentId, mapAnalyticsRecord } = await vite.ssrLoadModule('/src/lib/analyticsFetch.ts');
const { legacyFetchAnalyticsAttempts } = await vite.ssrLoadModule('/src/test/legacyAnalyticsFetch.ts');
const { computeDashboardMetrics } = await vite.ssrLoadModule('/src/lib/analyticsMetrics.ts');
const { buildAnalyticsWorkbook } = await vite.ssrLoadModule('/src/lib/analyticsExport.ts');

/** PostgREST client as an admin; `afterRequest(n)` runs synchronously after the n-th response (concurrent insert). */
const clientAs = (sub, afterRequest) => {
  let n = 0;
  return new PostgrestClient(`http://127.0.0.1:${REST_PORT}`, {
    headers: { Authorization: `Bearer ${jwt({ sub, role: 'authenticated' })}` },
    fetch: async (...a) => { const res = await fetch(...a); afterRequest?.(n++); return res; },
  });
};

// Totals exactly as the page computes them: mapped rows (old: as fetched; new: de-duplicated) feed the dashboard and Excel.
const totals = (raw, dedupe) => {
  const rows = (dedupe ? dedupeByAssignmentId(raw) : raw).map((item) => mapAnalyticsRecord(item, new Map(), true));
  const metrics = computeDashboardMetrics(rows, new Set(rows.map((r) => r.studentId)).size);
  const sheets = Object.fromEntries(buildAnalyticsWorkbook(rows, 'http://local', 'harness').map((s) => [s.sheet, s.data]));
  const excelAttempts = sheets['Case performance'].slice(1).reduce((t, r) => t + Number(r[4].value), 0);
  const completedFlagged = rows.filter((r) => r.status === 'completed').length; // page-level list count (not deduped by metrics)
  return { dash: metrics.eligibleAssignments, excel: excelAttempts, excelRows: sheets['Learner attempts'].length - 1, pageCompleted: completedFlagged };
};

const scopes = [
  { name: 'super_admin · School A', sub: SUPER, schoolId: SCHOOL_A, truth: `school_id = '${SCHOOL_A}' and not is_sandbox` },
  { name: 'super_admin · All Schools', sub: SUPER, schoolId: null, truth: 'not is_sandbox' },
  { name: 'school_admin(A) · own school', sub: SCHOOL_ADMIN, schoolId: SCHOOL_A, truth: `school_id = '${SCHOOL_A}' and not is_sandbox` },
  { name: 'school_admin(A) · no school filter', sub: SCHOOL_ADMIN, schoolId: null, truth: `school_id = '${SCHOOL_A}' and not is_sandbox` },
];

const audit = (rows, truthIds) => {
  const ids = rows.map((r) => r.id); const uniq = new Set(ids);
  return { fetched: ids.length, unique: uniq.size, missing: [...truthIds].filter((id) => !uniq.has(id)).length, dup: ids.length - uniq.size };
};

const out = [];
try {
  await start();
  for (const scope of scopes) {
    const truthIds = new Set(psql(`select id from student_room_assignments where ${scope.truth}`).split('\n').filter(Boolean));
    const truthRows = JSON.parse(psql(`select coalesce(json_agg(r), '[]') from (select a.*, json_build_object('id', p.id, 'full_name', p.full_name, 'role', p.role) as student, json_build_object('id', rm.id, 'room_number', rm.room_number, 'specialty_id', rm.specialty_id, 'specialty_ids', rm.specialty_ids) as room, json_build_object('id', s.id, 'name', s.name) as school from student_room_assignments a join profiles p on p.id = a.student_id join rooms rm on rm.id = a.room_id left join schools s on s.id = a.school_id where ${scope.truth.replace(/school_id/g, 'a.school_id').replace('not is_sandbox', 'not a.is_sandbox')}) r`));
    const truthTotals = totals(truthRows, true);
    for (const concurrent of [false, true]) {
      const agg = {};
      for (const [label, impl] of [['old', legacyFetchAnalyticsAttempts], ['new', fetchAnalyticsAttempts]]) {
        let worst = null;
        for (let run = 0; run < runs; run += 1) {
          // Concurrent insert: a new attempt for School A lands right after the first page is served.
          const inserted = [];
          const after = concurrent ? (n) => { if (n === 0) inserted.push(psql(`insert into student_room_assignments (school_id, student_id, room_id, status, created_at) select '${SCHOOL_A}', id, 1, 'assigned', now() from profiles where school_id = '${SCHOOL_A}' and role = 'student' limit 1 returning id`).split('\n')[0]); } : undefined;
          let result; let error = null;
          try { result = await impl(clientAs(scope.sub, after), { schoolId: scope.schoolId, includeTest: false }); } catch (e) { error = e; }
          for (const id of inserted) psql(`delete from student_room_assignments where id = '${id}'`);
          const rows = result?.rows ?? [];
          const a = error ? { fetched: 0, unique: 0, missing: truthIds.size, dup: 0, error: String(error.message ?? error) } : audit(rows.filter((r) => !inserted.includes(r.id)), truthIds);
          a.extraNew = rows.filter((r) => inserted.includes(r.id)).length;
          a.totals = error ? null : totals(rows.filter((r) => !inserted.includes(r.id)), label === 'new');
          if (!worst || a.missing + a.dup > worst.missing + worst.dup) worst = a;
        }
        agg[label] = worst;
      }
      out.push({ scope: scope.name + (concurrent ? ' +insert' : ''), truth: truthIds.size, truthTotals, ...agg });
    }
  }
} finally {
  await vite.close();
  if (!keep) cleanup();
}

const fmt = (a) => a.error ? `ERROR(${a.error.slice(0, 40)})` : `${a.fetched}/${a.unique}/${a.missing}/${a.dup}`;
const t = (x) => x ? `${x.dash}|${x.excel}` : '—';
console.log(`runs per cell: ${runs} (worst run shown)  · old/new = fetched/unique/missing/dup  · totals = dashboard eligible | Excel Case-performance attempts`);
console.log(['scope', 'truth', 'old', 'new', 'truth tot', 'old tot', 'new tot'].join(' | '));
for (const r of out) console.log([r.scope, r.truth, fmt(r.old), fmt(r.new), t(r.truthTotals), t(r.old.totals), t(r.new.totals)].join(' | '));
