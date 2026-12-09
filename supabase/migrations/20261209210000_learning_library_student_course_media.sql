-- NOT APPLIED. Requires Cole's approval before it is run against any shared DB.
-- Rollback: supabase/rollbacks/20261209210000_learning_library_student_course_media.rollback.sql
-- Apply AFTER 20261209200000_learning_library_student_practice.sql (PR #77) and
-- BEFORE the data scripts (see the PR #77 apply plan).
--
-- Blocker (B) on PR #77: the private walkthrough media policy
-- ("role-scoped walkthrough media readable" on storage.objects) lets a
-- standard student sign a file only when the VIDEO's own audience is
-- student/both, and it never matches captions_path. The Learning Library
-- course a student is granted (a published walkthrough_courses row with
-- audience student/both, the same grant "course items readable by admins"
-- and "published walkthrough courses readable by students" use) lists videos
-- whose audience is 'test_room', so their video and caption files are denied.
--
-- Purely additive:
--   * new SECURITY DEFINER helper public.walkthrough_student_course_media_readable(text, text)
--   * new SELECT policy on storage.objects "published student course walkthrough media readable"
-- Not touched: every existing storage.objects policy (including
-- "role-scoped walkthrough media readable", which keeps serving test_user,
-- school_admin and audience-based student access), every other bucket, all
-- walkthrough_* policies, video audience values and course contents.
--
-- Grant rule, exactly: a signed-in user whose profiles.role = 'student' may
-- SELECT an object iff
--   bucket_id = 'walkthrough_videos'
--   and the object name is EXACTLY (=, no LIKE/prefix) the video_path or the
--       captions_path of a walkthrough_videos row (id, version) that is
--       status = 'published'
--   and that exact (video_id, video_version) is an item of a walkthrough_courses
--       row (course_id, course_version) that is status = 'published' with
--       audience in ('student', 'both').
-- Drafts, unpublished courses, admin/test_room courses, thumbnails, other
-- paths and other buckets get nothing from this policy. anon gets nothing.

---------------------------------------------------------------------------
-- 1. Decision helper. SECURITY DEFINER so the storage policy does not depend
--    on nested RLS of walkthrough_* / profiles; it exposes only a boolean for
--    the caller's own auth.uid().
---------------------------------------------------------------------------
create or replace function public.walkthrough_student_course_media_readable(p_bucket_id text, p_object_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_bucket_id = 'walkthrough_videos'
    and p_object_name is not null
    and exists (
      select 1
      from public.profiles viewer
      cross join public.walkthrough_course_items item
      join public.walkthrough_courses course
        on course.id = item.course_id and course.version = item.course_version
      join public.walkthrough_videos video
        on video.id = item.video_id and video.version = item.video_version
      where viewer.id = (select auth.uid())
        and viewer.role = 'student'
        and course.status = 'published'
        and course.audience in ('student', 'both')
        and video.status = 'published'
        and (video.video_path = p_object_name or video.captions_path = p_object_name)
    );
$$;
comment on function public.walkthrough_student_course_media_readable(text, text) is
  'True iff the caller is a standard student and p_object_name is exactly the video or caption file of a published video listed by a published student/both Learning Library course, in the walkthrough_videos bucket. Used only by the storage.objects policy "published student course walkthrough media readable".';
revoke all on function public.walkthrough_student_course_media_readable(text, text) from public, anon;
-- The storage policy is evaluated as the signed-in user, who therefore needs EXECUTE.
grant execute on function public.walkthrough_student_course_media_readable(text, text) to authenticated;

---------------------------------------------------------------------------
-- 2. Additive storage policy (permissive policies are OR'ed with the
--    existing ones; this one can only ADD the files described above).
---------------------------------------------------------------------------
create policy "published student course walkthrough media readable"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'walkthrough_videos'
    and public.walkthrough_student_course_media_readable(bucket_id, name)
  );
