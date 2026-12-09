-- Rollback for 20261209_add_room202_video_to_student_course.sql. Idempotent.
-- Removes exactly the one course item that script adds (course 4e6bdaf6 v1,
-- video ef3cf2ec v1). The video row, its audience, the Test Room course,
-- enrollments and any walkthrough_progress rows are untouched.
-- Effect: standard learners lose read/playback of ef3cf2ec (Room 202) again;
-- the other six course videos are unaffected.
delete from public.walkthrough_course_items
 where course_id = '4e6bdaf6-50b6-4f2f-9a61-5efb6e0d4c71' and course_version = 1
   and video_id = 'ef3cf2ec-2091-4db7-86ac-5910aaced43c' and video_version = 1;
