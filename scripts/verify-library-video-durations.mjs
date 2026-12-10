#!/usr/bin/env node
// Read-only check: saved walkthrough_videos.duration_seconds vs. the real media
// length of every video in the CURRENT published student and test_room Library
// courses (same course pick as the playback gate: newest published by
// updated_at desc, id desc, version desc).
//
//   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node scripts/verify-library-video-durations.mjs
//   node scripts/verify-library-video-durations.mjs --self-test   # offline, no network
//
// Needs ffprobe on PATH. Downloads each media file into a fresh temp dir
// (deleted afterwards), never writes to the database, never prints keys or
// URLs. Exit 0 = every video has a saved duration within +/-1.5 s of the file;
// 1 = any null/mismatch/missing file/missing course item; 2 = bad config.
import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';

export const TOLERANCE_SECONDS = 1.5;
export const BUCKET = 'walkthrough_videos';
const AUDIENCES = { student: ['student', 'both'], test_room: ['test_room'] };

/** Newest published course for the audience set (mirrors learning_library_playback_videos). */
export function pickCourse(courses, audiences) {
  return courses
    .filter((c) => c.status === 'published' && audiences.includes(c.audience))
    .sort((a, b) => cmpDesc(a.updated_at, b.updated_at) || cmpDesc(a.id, b.id) || b.version - a.version)[0] ?? null;
}
function cmpDesc(a, b) {
  const x = String(a ?? '');
  const y = String(b ?? '');
  return x === y ? 0 : x < y ? 1 : -1;
}

/** Rows to check for one course: one per item, with problems for missing/unpublished videos. */
export function courseRows(label, course, items, videos) {
  if (!course) return [{ course: label, problem: 'no published course' }];
  const own = items
    .filter((i) => i.course_id === course.id && i.course_version === course.version)
    .sort((a, b) => a.position - b.position);
  if (own.length === 0) return [{ course: label, problem: 'course has no items' }];
  return own.map((item) => {
    const video = videos.find((v) => v.id === item.video_id && v.version === item.video_version);
    const base = { course: label, position: item.position, videoId: item.video_id, version: item.video_version };
    if (!video || video.status !== 'published') return { ...base, problem: 'course item video missing/unpublished' };
    if (label === 'test_room' && video.audience !== 'test_room') return { ...base, title: video.title, problem: 'video audience is not test_room' };
    return { ...base, title: video.title, saved: video.duration_seconds, path: video.video_path };
  });
}

/** Problem text for a row once measured (null = ok). */
export function judge(row) {
  if (row.problem) return row.problem;
  if (!row.path) return 'no media file (video_path empty)';
  if (row.measured == null || !Number.isFinite(row.measured)) return row.fetchProblem ?? 'could not measure media';
  if (row.saved == null) return 'saved duration is NULL';
  if (Math.abs(row.saved - row.measured) > TOLERANCE_SECONDS) return `mismatch > ${TOLERANCE_SECONDS}s`;
  return null;
}

export function parseFfprobe(stdout) {
  const value = Number(JSON.parse(stdout)?.format?.duration);
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function formatTable(rows) {
  const head = ['course', 'pos', 'video', 'v', 'title', 'saved', 'measured', 'diff', 'result'];
  const body = rows.map((r) => [
    r.course, r.position ?? '', r.videoId ? r.videoId.slice(0, 8) : '', r.version ?? '', (r.title ?? '').slice(0, 32),
    r.saved ?? (r.problem ? '' : 'NULL'), r.measured != null ? r.measured.toFixed(3) : '',
    r.saved != null && r.measured != null ? (r.saved - r.measured).toFixed(3) : '', r.result ?? 'ok',
  ].map(String));
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)));
  return [head, ...body].map((cols) => cols.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd()).join('\n');
}

function realProbe(file) {
  return new Promise((resolve, reject) => {
    execFile('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', file], { timeout: 60_000 }, (err, stdout) => {
      if (err) reject(new Error(`ffprobe failed (${err.code ?? 'error'})`));
      else resolve(parseFfprobe(stdout));
    });
  });
}

/** Full check. deps are injectable for the offline self-test. */
export async function run({ env = process.env, fetchImpl = globalThis.fetch, probe = realProbe, log = console.log } = {}) {
  const base = (env.SUPABASE_URL ?? env.VITE_SUPABASE_URL ?? '').replace(/\/+$/, '');
  const key = env.SUPABASE_SERVICE_ROLE_KEY ?? env.SERVICE_ROLE_KEY ?? '';
  if (!/^https?:\/\//.test(base) || !key) {
    log('config: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (values are never printed)');
    return 2;
  }
  const headers = { apikey: key, Authorization: `Bearer ${key}` };
  const rest = async (what, path) => {
    const res = await fetchImpl(`${base}/rest/v1/${path}`, { headers });
    if (!res.ok) throw new Error(`${what}: HTTP ${res.status}`);
    return res.json();
  };

  const dir = await mkdtemp(join(tmpdir(), 'library-durations-'));
  try {
    const courses = await rest('courses', 'walkthrough_courses?status=eq.published&select=id,version,status,audience,updated_at');
    const picked = Object.entries(AUDIENCES).map(([label, aud]) => [label, pickCourse(courses, aud)]);
    const items = [];
    for (const [, c] of picked) {
      if (c) items.push(...await rest('course items', `walkthrough_course_items?course_id=eq.${encodeURIComponent(c.id)}&course_version=eq.${c.version}&select=course_id,course_version,video_id,video_version,position,required`));
    }
    const ids = [...new Set(items.map((i) => i.video_id))];
    const videos = ids.length
      ? await rest('videos', `walkthrough_videos?id=in.(${ids.map(encodeURIComponent).join(',')})&select=id,version,title,status,audience,duration_seconds,video_path`)
      : [];
    const rows = picked.flatMap(([label, c]) => courseRows(label, c, items, videos));

    const measured = new Map(); // `${id}:${version}` -> {measured, fetchProblem}
    let n = 0;
    for (const row of rows) {
      if (row.problem || !row.path) continue;
      const k = `${row.videoId}:${row.version}`;
      if (!measured.has(k)) {
        let m = { measured: null, fetchProblem: null };
        try {
          const objectPath = row.path.split('/').map(encodeURIComponent).join('/');
          const sign = await fetchImpl(`${base}/storage/v1/object/sign/${BUCKET}/${objectPath}`, {
            method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ expiresIn: 600 }),
          });
          if (!sign.ok) throw new Error(`media file missing (sign HTTP ${sign.status})`);
          const signed = (await sign.json())?.signedURL;
          if (!signed) throw new Error('media file missing (no signed URL)');
          const file = await fetchImpl(`${base}/storage/v1${signed.startsWith('/') ? '' : '/'}${signed}`);
          if (!file.ok || !file.body) throw new Error(`media file missing (download HTTP ${file.status})`);
          const local = join(dir, `video-${n++}`);
          await pipeline(Readable.fromWeb(file.body), createWriteStream(local));
          m.measured = await probe(local);
          await rm(local, { force: true });
        } catch (err) {
          m = { measured: null, fetchProblem: String(err?.message ?? err).replace(/https?:\/\/\S+/g, '<url>') };
        }
        measured.set(k, m);
      }
      Object.assign(row, measured.get(k));
    }
    let failures = 0;
    for (const row of rows) {
      const problem = judge(row);
      row.result = problem ?? 'ok';
      if (problem) failures++;
    }
    log(formatTable(rows));
    log(failures ? `FAIL: ${failures} problem(s)` : `OK: ${rows.length} course item(s) within ±${TOLERANCE_SECONDS}s`);
    return failures ? 1 : 0;
  } catch (err) {
    log(`FAIL: ${String(err?.message ?? err).replace(/https?:\/\/\S+/g, '<url>')}`);
    return 1;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Offline self-test: fake REST/storage + fake ffprobe, asserts results, no network. */
export async function selfTest() {
  const assert = (await import('node:assert/strict')).default;
  const { existsSync, readdirSync } = await import('node:fs');
  assert.equal(parseFfprobe('{"format":{"duration":"116.373000"}}'), 116.373);
  assert.equal(parseFfprobe('{"format":{}}'), null);
  assert.equal(judge({ path: 'p', saved: 116, measured: 116.373 }), null);
  assert.equal(judge({ path: 'p', saved: 86, measured: 85.61 }), null);
  assert.match(judge({ path: 'p', saved: 120, measured: 116.373 }), /mismatch/);
  assert.match(judge({ path: 'p', saved: null, measured: 64.768 }), /NULL/);
  assert.match(judge({ path: null, saved: 65 }), /no media/);
  const c = [
    { id: 'old', version: 1, status: 'published', audience: 'student', updated_at: '2026-01-01' },
    { id: 'new', version: 1, status: 'published', audience: 'both', updated_at: '2026-12-01' },
    { id: 'draft', version: 1, status: 'draft', audience: 'student', updated_at: '2027-01-01' },
    { id: 'tr', version: 2, status: 'published', audience: 'test_room', updated_at: '2026-12-01' },
  ];
  assert.equal(pickCourse(c, AUDIENCES.student).id, 'new');
  assert.equal(pickCourse(c, AUDIENCES.test_room).id, 'tr');

  const db = {
    courses: c,
    items: [
      { course_id: 'new', course_version: 1, video_id: 'aaaa1111', video_version: 1, position: 1 },
      { course_id: 'new', course_version: 1, video_id: 'bbbb2222', video_version: 1, position: 2 },
      { course_id: 'tr', course_version: 2, video_id: 'aaaa1111', video_version: 1, position: 1 },
      { course_id: 'tr', course_version: 2, video_id: 'cccc3333', video_version: 1, position: 2 },
    ],
    videos: [
      { id: 'aaaa1111', version: 1, title: 'ok', status: 'published', audience: 'test_room', duration_seconds: 116, video_path: 'a/a.mp4' },
      { id: 'bbbb2222', version: 1, title: 'null', status: 'published', audience: 'test_room', duration_seconds: null, video_path: 'b.mp4' },
      { id: 'cccc3333', version: 1, title: 'gone', status: 'published', audience: 'test_room', duration_seconds: 85, video_path: 'c.mp4' },
    ],
    lengths: { 'a/a.mp4': 116.373, 'b.mp4': 64.768 },
  };
  const secret = 'sk-SECRET-never-print';
  let downloads = 0;
  const fakeFetch = async (url, init = {}) => {
    assert.equal(init.headers?.apikey ?? secret, secret);
    const u = new URL(url);
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
    if (u.pathname.endsWith('/walkthrough_courses')) return json(db.courses);
    if (u.pathname.endsWith('/walkthrough_course_items')) {
      const id = u.searchParams.get('course_id').slice(3);
      return json(db.items.filter((i) => i.course_id === id));
    }
    if (u.pathname.endsWith('/walkthrough_videos')) return json(db.videos);
    const sign = u.pathname.match(/\/object\/sign\/walkthrough_videos\/(.+)$/);
    if (sign && init.method === 'POST') {
      const path = decodeURIComponent(sign[1]);
      return path in db.lengths ? json({ signedURL: `/object/sign/walkthrough_videos/${sign[1]}?token=t` }) : json({ error: 'not found' }, 400);
    }
    if (sign) { downloads++; return new Response(decodeURIComponent(sign[1])); }
    return json({}, 404);
  };
  const { readFile } = await import('node:fs/promises');
  const probed = [];
  const fakeProbe = async (file) => { probed.push(file); return db.lengths[await readFile(file, 'utf8')] ?? null; };
  const out = [];
  const before = new Set(readdirSync(tmpdir()).filter((f) => f.startsWith('library-durations-')));
  const env = { SUPABASE_URL: 'https://example.invalid', SUPABASE_SERVICE_ROLE_KEY: secret };
  const code = await run({ env, fetchImpl: fakeFetch, probe: fakeProbe, log: (l) => out.push(l) });
  const text = out.join('\n');
  assert.equal(code, 1, text);
  assert.equal(downloads, 2, 'shared video downloaded once, missing file not downloaded');
  assert.match(text, /student\s+1\s+aaaa1111\s+1\s+ok\s+116\s+116\.373\s+-0\.373\s+ok/);
  assert.match(text, /saved duration is NULL/);
  assert.match(text, /media file missing \(sign HTTP 400\)/);
  assert.match(text, /FAIL: 2 problem\(s\)/);
  assert.ok(!text.includes(secret) && !text.includes('example.invalid') && !text.includes('token='), 'leaked key/url');
  assert.ok(probed.every((f) => !existsSync(f)), 'temp files left behind');
  const after = readdirSync(tmpdir()).filter((f) => f.startsWith('library-durations-') && !before.has(f));
  assert.deepEqual(after, [], 'temp dir left behind');

  // All good -> exit 0; missing course -> 1; no config -> 2.
  db.videos[1].duration_seconds = 65;
  db.lengths['c.mp4'] = 85.312;
  out.length = 0;
  assert.equal(await run({ env, fetchImpl: fakeFetch, probe: fakeProbe, log: (l) => out.push(l) }), 0, out.join('\n'));
  db.courses = db.courses.filter((x) => x.audience !== 'test_room');
  out.length = 0;
  assert.equal(await run({ env, fetchImpl: fakeFetch, probe: fakeProbe, log: (l) => out.push(l) }), 1);
  assert.match(out.join('\n'), /test_room.*no published course/);
  assert.equal(await run({ env: {}, fetchImpl: fakeFetch, probe: fakeProbe, log: () => {} }), 2);
  console.log('verify-library-video-durations self-test: ok');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  if (process.argv.includes('--self-test')) {
    selfTest().catch((err) => { console.error(err); process.exit(1); });
  } else {
    run().then((code) => process.exit(code));
  }
}
