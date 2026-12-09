-- Fixture EXTENSION for the Learning Library media suite. Runs right after
-- supabase/tests/fixtures/learning-library-practice-schema.sql (and before
-- learning-library-practice.pre.sql, so the PR #77 digest includes it).
-- Not a production schema. Mirrors, as read (read-only, Management API) from
-- the shared project on 2026-12-09:
--   * walkthrough_videos.video_path / captions_path, the course-item unique keys
--   * is_walkthrough_admin(), is_walkthrough_super_admin() (pg_get_functiondef)
--   * walkthrough_courses / walkthrough_course_items SELECT policies and the
--     admin/super-admin walkthrough_videos policies (verbatim pg_policies),
--     replacing the fixture's permissive "readable" stand-ins
--   * storage.buckets/objects (only the columns policies read), the three buckets
--     (walkthrough_videos private; room_pdfs, imaging_studies public), grants
--     (anon/authenticated hold SELECT on storage.objects), and every
--     storage.objects policy VERBATIM, EXCEPT the prod-only drift policy
--     "Enable read access for all users" (SELECT, PUBLIC, USING true), which is
--     not in any migration. The media suite re-creates it inside a rolled-back
--     transaction to document its effect (section 7).
-- Never run this against a shared or production database.
\set ON_ERROR_STOP on

alter table public.walkthrough_videos add column video_path text, add column captions_path text;
alter table public.walkthrough_course_items
  add constraint walkthrough_course_items_course_id_course_version_position_key unique (course_id, course_version, position),
  add constraint walkthrough_course_items_course_id_course_version_video_id_key unique (course_id, course_version, video_id);

CREATE OR REPLACE FUNCTION public.is_walkthrough_admin()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists(select 1 from public.profiles where id = auth.uid() and role in ('school_admin', 'super_admin'));
$function$;
CREATE OR REPLACE FUNCTION public.is_walkthrough_super_admin()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists(select 1 from public.profiles where id = auth.uid() and role = 'super_admin');
$function$;

drop policy "fixture courses readable" on public.walkthrough_courses;
drop policy "fixture course items readable" on public.walkthrough_course_items;
create policy "course items readable by admins" on public.walkthrough_course_items for select to authenticated
  using ((is_walkthrough_admin() OR (EXISTS ( SELECT 1 FROM (walkthrough_courses course JOIN profiles viewer ON ((viewer.id = ( SELECT auth.uid() AS uid)))) WHERE ((course.id = walkthrough_course_items.course_id) AND (course.version = walkthrough_course_items.course_version) AND (course.status = 'published'::text) AND (((viewer.role = 'student'::text) AND (course.audience = ANY (ARRAY['student'::text, 'both'::text]))) OR ((viewer.role = 'test_user'::text) AND (course.audience = 'test_room'::text))))))));
create policy "super admins manage course items" on public.walkthrough_course_items for all to public
  using (is_walkthrough_super_admin());
create policy "published walkthrough courses readable by admins" on public.walkthrough_courses for select to public
  using ((is_walkthrough_admin() AND ((status = 'published'::text) OR is_walkthrough_super_admin())));
create policy "published walkthrough courses readable by students" on public.walkthrough_courses for select to authenticated
  using (((EXISTS ( SELECT 1 FROM profiles p WHERE ((p.id = ( SELECT auth.uid() AS uid)) AND (p.role = 'student'::text)))) AND (status = 'published'::text) AND (audience = ANY (ARRAY['student'::text, 'both'::text]))));
create policy "published walkthrough courses readable by test users" on public.walkthrough_courses for select to authenticated
  using (((EXISTS ( SELECT 1 FROM profiles p WHERE ((p.id = ( SELECT auth.uid() AS uid)) AND (p.role = 'test_user'::text)))) AND (status = 'published'::text) AND (audience = 'test_room'::text)));
create policy "super admins manage walkthrough courses" on public.walkthrough_courses for all to public
  using (is_walkthrough_super_admin());
create policy "published walkthrough videos readable by admins" on public.walkthrough_videos for select to public
  using ((is_walkthrough_admin() AND ((status = 'published'::text) OR is_walkthrough_super_admin()) AND ((audience = ANY (ARRAY['admin'::text, 'both'::text])) OR is_walkthrough_super_admin())));
create policy "super admins manage walkthrough videos" on public.walkthrough_videos for all to public
  using (is_walkthrough_super_admin());

-- Storage.
create schema storage;
create table storage.buckets (id text primary key, name text not null, public boolean default false);
create table storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets(id),
  name text,
  owner uuid,
  metadata jsonb,
  created_at timestamptz default now(),
  unique (bucket_id, name)
);
alter table storage.buckets enable row level security;
alter table storage.objects enable row level security;
grant usage on schema storage to anon, authenticated, service_role;
grant all on storage.objects, storage.buckets to anon, authenticated, service_role;
insert into storage.buckets(id, name, public) values
  ('walkthrough_videos', 'walkthrough_videos', false),
  ('room_pdfs', 'room_pdfs', true),
  ('imaging_studies', 'imaging_studies', true),
  ('fixture_private', 'fixture_private', false);   -- probe: a private bucket with no read policy

-- storage.objects policies (verbatim from pg_policies), minus the drift policy.
create policy "Authenticated uploads to imaging_studies" on storage.objects for insert to authenticated
  with check ((bucket_id = 'imaging_studies'::text));
create policy "Authenticated users can delete their own PDFs" on storage.objects for delete to authenticated
  using (((bucket_id = 'room_pdfs'::text) AND (owner = auth.uid())));
create policy "Authenticated users can update their own PDFs" on storage.objects for update to authenticated
  using (((bucket_id = 'room_pdfs'::text) AND (owner = auth.uid())));
create policy "Authenticated users can upload PDFs" on storage.objects for insert to authenticated
  with check ((bucket_id = 'room_pdfs'::text));
create policy "Public Access" on storage.objects for select to public
  using ((bucket_id = 'room_pdfs'::text));
create policy "role-scoped walkthrough media readable" on storage.objects for select to authenticated
  using (((bucket_id = 'walkthrough_videos'::text) AND (is_walkthrough_super_admin() OR (EXISTS ( SELECT 1 FROM (walkthrough_videos video JOIN profiles viewer ON ((viewer.id = ( SELECT auth.uid() AS uid)))) WHERE ((video.video_path = objects.name) AND (video.status = 'published'::text) AND (((viewer.role = 'school_admin'::text) AND (video.audience = ANY (ARRAY['admin'::text, 'both'::text]))) OR ((viewer.role = 'student'::text) AND (video.audience = ANY (ARRAY['student'::text, 'both'::text]))) OR ((viewer.role = 'test_user'::text) AND (video.audience = 'test_room'::text)))))))));
create policy "super admins upload walkthrough media" on storage.objects for insert to public
  with check (((bucket_id = 'walkthrough_videos'::text) AND is_walkthrough_super_admin()));
