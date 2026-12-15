create table patients(id uuid primary key default gen_random_uuid());
create table rooms(id integer primary key,room_number text unique,patient_id uuid not null references patients);
insert into patients select gen_random_uuid() from generate_series(1,3);
insert into rooms select v.id,v.label,p.id from (select id,row_number() over(order by id) n from patients) p join (values (53,'201',1),(3,'205',2),(212,'A-LOCAL-1',3)) v(id,label,n) using(n);
create table student_room_assignments(id uuid primary key,room_id integer references rooms);
insert into student_room_assignments values ('95e00000-0000-4000-8000-0000000000a1',53),('16160000-0000-4000-8000-0000000000a1',212);
create table medical_orders(id uuid primary key,patient_id uuid not null references patients,school_id uuid,room_id integer references rooms,assignment_id uuid references student_room_assignments,override_scope text,order_name text,status text);
-- Run this seed only in a fresh disposable DB, then the actual fixture and assertions.
\ir orders-preview.sql
do $$ begin
 if (select count(*) from medical_orders) <> 8 or exists (
 select 1 from medical_orders o join rooms r on r.id=o.room_id
 left join student_room_assignments a on a.id=o.assignment_id
 where o.patient_id is distinct from r.patient_id or (a.id is not null and a.room_id is distinct from o.room_id)
 ) then raise exception 'Synthetic order links mismatch'; end if;
end $$;
