-- Synthetic emr95-db ONLY; not a shared migration. No existing orders are changed.
begin;
alter table public.rooms add column if not exists continues_from integer references public.rooms(id) on delete set null;
-- Resolve each stage by its exact label AND the same patient, never by patient alone.
update public.rooms child set continues_from=parent.id
from public.rooms parent
where child.room_number in ('L&D 04 B','L&D 04 C','L&D 05 B','L&D 05 C')
and parent.room_number = left(child.room_number,length(child.room_number)-1) || case right(child.room_number,1) when 'B' then 'A' else 'B' end
and parent.patient_id=child.patient_id
and child.continues_from is null;
insert into public.medical_orders(id,patient_id,room_id,assignment_id,override_scope,category,order_name,status,priority,ordered_by)
select ('95ac0000-0000-4000-8000-' || lpad(r.id::text,12,'0'))::uuid,r.patient_id,r.id,null,'room','Medication','Synthetic QA marker ' || r.room_number,'Active','Routine','Synthetic QA'
from public.rooms r where r.room_number in ('201','205','L&D 04 A','L&D 04 B','L&D 04 C','L&D 05 A','L&D 05 B','L&D 05 C')
on conflict(id) do nothing;
notify pgrst,'reload schema';
commit;
