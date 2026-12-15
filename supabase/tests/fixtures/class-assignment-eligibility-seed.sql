-- SYNTHETIC ONLY. Class assignment eligibility fixture (item 15). Run on a DISPOSABLE Postgres or the
-- isolated p91adm preview DB only, after admin-patients-seed.sql and rooms-readonly-schema.sql.
-- Idempotent; adds rows only (never modifies existing synthetic rows).
-- Categories already in admin-patients-seed.sql: 60 regular all-school teaching rooms (incl. staged
-- L&D 04 A/B/C and L&D 05 A/B/C sharing one chart each), Library 101, 00 (id 113), 0101, QA-LIB-1, Q-101
-- (QA school), ARCH-1 (archived), DEL-1 (deleted chart), EMPTY-1 (no chart), R-PRIM (restricted, primary
-- only), R-LIST (listed: Restricted Partner + A), B-PRIV (visible only to B), LIB-77 (QA-owned chart).
\set ON_ERROR_STOP on

-- Local case owned by school A (primary only), with its own live chart.
insert into public.patients (first_name, last_name, mrn, date_of_birth, gender, allergies, school_id)
select 'Local', 'Chart A', 'SYN-A-LOCAL', date '1985-01-01', 'Other', '{}', 'a0000000-0000-4000-8000-00000000000a'
where not exists (select 1 from public.patients where mrn = 'SYN-A-LOCAL');
insert into public.rooms (room_number, school_id, available_school_ids, is_active, patient_id)
select 'A-LOCAL-1', 'a0000000-0000-4000-8000-00000000000a', null, true, p.id
from public.patients p
where p.mrn = 'SYN-A-LOCAL' and not exists (select 1 from public.rooms where room_number = 'A-LOCAL-1');

-- Learner at school B (same id as the preview's synthetic Student B).
insert into public.profiles (id, email, full_name, role, school_id, study_year) values
  ('b9100000-0000-4000-8000-000000000007', 'p91adm.student.b@example.test', 'Student B (synthetic)', 'student', 'a0000000-0000-4000-8000-00000000000b', 1)
on conflict (id) do nothing;

-- Learning Library practice card: TABLE ONLY, mirrored from migrations/20261209230000 (no RPCs). The room
-- it names is the Library room (reached only through the gated Library path).
create table if not exists public.learning_library_practice_card (
  card_key text primary key default 'library' check (card_key = 'library'),
  room_id bigint not null references public.rooms(id) on delete cascade,
  audience text not null default 'student' check (audience = 'student'),
  enabled boolean not null default false,
  approved_by text,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.learning_library_practice_card enable row level security;
revoke all on table public.learning_library_practice_card from public, anon, authenticated;
insert into public.learning_library_practice_card (card_key, room_id, enabled, note)
select 'library', r.id, true, 'synthetic fixture'
from public.rooms r where btrim(r.room_number) = '101'
on conflict (card_key) do nothing;
