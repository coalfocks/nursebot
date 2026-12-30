import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const pg=new PGlite();
const id=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');
const p=id(1),u=id(2);
await pg.exec(`
create role authenticated; create role anon; create schema auth;
create function auth.uid() returns uuid language sql as $$select '${u}'::uuid$$;
create function emr_vitals_flowsheet_is_super_admin() returns boolean language sql as $$select current_setting('qa.admin')='yes'$$;
create table patients(id uuid primary key);insert into patients values('${p}');
create table rooms(id bigint primary key,patient_id uuid,room_number text,is_active boolean default true,school_id uuid,available_school_ids uuid[]);
insert into rooms(id,patient_id,room_number) values(41,'${p}','L&D 05 C'),(40,'${p}','L&D 05 B'),(58,'${p}','403');
create table schools(id uuid, name text);
create table profiles(id uuid,school_id uuid,role text);
create function admin_list_school_patients(uuid) returns setof patients language sql as $$select * from patients$$;
create function admin_patients_room_visible_to_school(uuid,uuid[],uuid) returns boolean language sql as $$select $3='${id(5)}'::uuid$$;
create function case_room_is_reserved_or_qa(bigint,text,text) returns boolean language sql as $$select false$$;
create table student_room_assignments(id uuid,room_id bigint,student_id uuid,case_started_at timestamptz);
insert into student_room_assignments values('${id(6)}',58,'${u}',now()),('${id(7)}',58,'${u}',null),('${id(8)}',58,'${id(99)}',now());
create table medical_orders(id uuid,patient_id uuid,assignment_id uuid,room_id bigint,deleted_at timestamptz,priority text,instructions text,category text,status text,order_name text);
insert into medical_orders values('${id(9)}','${p}',null,39,null,'Routine','IV oxytocin infusion per institution-approved labor induction protocol','General','Active','General - Oxytocin infusion for induction of labor');
create table imaging_studies(id uuid,patient_id uuid,room_id bigint,assignment_id uuid, deleted_at timestamptz,override_scope text,report text,status text);
insert into imaging_studies values('${id(10)}','${p}',58,null,null,'room','Report','Completed'),('${id(11)}','${p}',58,null,null,'room','Pending','Pending');
alter table rooms add column continues_from bigint;
alter table medical_orders add column override_scope text default 'room';
alter table imaging_studies add column order_name text, add column study_type text default 'Ultrasound';
set qa.admin='yes';`);
await pg.exec(fs.readFileSync(new URL('../migrations/20261222030000_opening_chart_history.sql',import.meta.url),'utf8'));
await pg.exec(fs.readFileSync(new URL('../migrations/20261222141617_chest_imaging_order_gate.sql',import.meta.url),'utf8'));
const call=(room,a=null,v=null,c=null,patient=p,visible=null)=>pg.query('select emr_opening_history_for_case($1,$2,$3,$4,$5,$6) result',[room,patient,a,v,c&&JSON.stringify(c),visible]).then(x=>x.rows[0].result);
const content={reports:[{title:'XR',report:'Normal study',modality:'X-ray',minutes:300}],timing:{[id(10)]:360}};
assert.equal((await call(58,null,0,content)).revision,1);
assert.deepEqual(await call(58),{...content,revision:1});
await assert.rejects(call(58,null,0,content),/reload_history/);
await assert.rejects(call(58,null,1,content,id(89)),/chart_changed/);
await assert.rejects(call(58,null,1,{...content,timing:{[id(11)]:360}}),/invalid_timing/);
await assert.rejects(call(58,null,1,{...content,reports:[{...content.reports[0],minutes:-5}]}),/invalid_report/);
await assert.rejects(call(58,id(6),1,content),/forbidden/);
assert.equal((await call(41,null,0,{stop:id(9)})).stop,id(9));
assert.equal((await call(40)).revision,0);
await assert.rejects(call(40,null,0,{stop:id(9)}),/invalid_history/);
assert.equal((await pg.query('select status from medical_orders')).rows[0].status,'Active');
await pg.exec(`insert into student_room_assignments values('${id(12)}',58,'${u}',clock_timestamp()); set qa.admin='no';set role authenticated;`);
await assert.rejects(pg.query('select * from emr_opening_history'),/permission/);
await assert.rejects(call(58),/forbidden/);
await assert.rejects(call(58,id(8)),/forbidden/);
await assert.rejects(call(40,id(6)),/forbidden/);
for(const a of [6,7]) assert.equal((await call(58,id(a))).revision,0);
assert.deepEqual((await call(58,id(12))).timing,{});
// A supplied ID is not an order. Prove the server enforces the gate on direct calls.
const scoped=()=>call(58,id(12),null,null,p,[id(10)]);
assert.deepEqual((await scoped()).timing,{});
await pg.exec(`reset role;
insert into medical_orders(id,patient_id,assignment_id,room_id,category,order_name,override_scope)
values ('${id(15)}','${p}','${id(8)}',58,'Imaging','Ultrasound','assignment'),
 ('${id(16)}','${p}',null,40,'Imaging','Ultrasound','room'),
 ('${id(17)}','${p}',null,58,'Imaging','MRI','room');
set role authenticated;`);
assert.deepEqual((await scoped()).timing,{});
await pg.exec(`reset role;update medical_orders set assignment_id='${id(12)}' where id='${id(15)}';set role authenticated;`);
assert.deepEqual((await scoped()).timing,content.timing);
assert.deepEqual((await call(58,id(12),null,null,p,[])).timing,{});
await pg.exec(`reset role; update medical_orders set deleted_at=now() where id='${id(15)}';set role authenticated;`);
assert.deepEqual((await scoped()).timing,{});
await pg.exec(`reset role;update medical_orders set order_name='RENAL ultrasound' where id='${id(17)}';set role authenticated;`);
assert.deepEqual(await call(58,id(12),null,null,p,[id(10)]),{...content,revision:1});
await pg.exec(`reset role;insert into profiles values('${u}','${id(5)}','school_admin');set role authenticated;`);
assert.equal((await call(58)).revision,1);
await assert.rejects(call(58,null,1,content),/forbidden/);
await pg.exec(`reset role;update profiles set school_id='${id(14)}';set role authenticated;`);
await assert.rejects(call(58),/forbidden/);

console.log("Passed synthetic SQL reads, writes, study validation, stage isolation, concurrency, school scoping and attempt cutoffs");

// Both the direct RPC and client gate must demand chest anatomy, not modality alone.
await pg.exec(`reset role;delete from profiles;set qa.admin='yes';update imaging_studies set order_name='Portable AP chest — line position',study_type='X-ray' where id='${id(10)}';
update medical_orders set order_name='X-ray',instructions='Left wrist pain' where category='Imaging';`);
await pg.exec("set qa.admin='no'");
assert.deepEqual((await call(58,id(12),null,null,p,[id(10)])).timing,{});
await pg.exec(`update medical_orders set instructions='Portable AP chest radiograph after central line placement' where category='Imaging'`);
assert.equal((await call(58,id(12),null,null,p,[id(10)])).timing[id(10)],360);
await pg.exec(`update medical_orders set order_name='Left femur X-ray' where category='Imaging'`);
assert.deepEqual((await call(58,id(12),null,null,p,[id(10)])).timing,{});
for (const [instructions, match] of [
  ['Left wrist for pain after fall. No chest pain.', false],
  ['Right ankle radiograph after fall. Chest exam normal.', false],
  ['Wrist pain. CXR negative yesterday.', false],
  ['No CXR indicated', false],
  ['Location: chest', true],
  ['Please obtain a CXR', true],
  ['STAT portable AP chest', true],
]) {
  await pg.query("update medical_orders set order_name='X-ray',instructions=$1 where category='Imaging'", [instructions]);
  const timing = (await call(58,id(12),null,null,p,[id(10)])).timing;
  assert.deepEqual(timing, match ? { [id(10)]: 360 } : {}, instructions);
}
console.log('Chest anatomy direct-RPC gate passed');

await pg.close();
