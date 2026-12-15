// p96tr PREVIEW ONLY. REST smoke as synthetic T1 against the local gateway (never a shared DB). Prints no secrets.
import fs from 'node:fs';
const B = process.env.B ?? `${process.env.HOME}/p96tr-backend`;
const cfg = JSON.parse(fs.readFileSync(`${B}/accounts.json`)); const anon = fs.readFileSync(`${B}/anon.key`, 'utf8').trim();
const G = process.env.GW ?? 'http://127.0.0.1:55883';
const login = async (k) => { const u = cfg.users.find((x) => x.email === `p96tr.${k}@example.test`);
  const r = await fetch(`${G}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: anon, 'content-type': 'application/json' }, body: JSON.stringify({ email: u.email, password: u.password }) });
  return (await r.json()).access_token; };
const t1 = await login('t1');
const h = { apikey: anon, authorization: `Bearer ${t1}`, 'content-type': 'application/json', prefer: 'return=representation' };
const show = async (label, r) => console.log(label, r.status, (await r.text()).slice(0, 160));
await show('card', await fetch(`${G}/rest/v1/rpc/get_learning_library_practice_card`, { method: 'POST', headers: h, body: '{}' }));
await show('list', await fetch(`${G}/rest/v1/student_room_assignments?select=id,room_id,status,is_sandbox&student_id=eq.${cfg.users[0].id}&order=created_at.desc`, { headers: h }));
await show('rooms', await fetch(`${G}/rest/v1/rooms?select=id,room_number,is_active`, { headers: h }));
await show('mar-version', await fetch(`${G}/rest/v1/rpc/get_mar_eligible_case_version`, { method: 'POST', headers: h, body: '{"p_room_id":9601}' }));
await show('mar-ready', await fetch(`${G}/rest/v1/rpc/get_manual_mar_readiness`, { method: 'POST', headers: h, body: '{}' }));
