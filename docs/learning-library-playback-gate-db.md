# Learning Library playback gate: DB contract

Migration `supabase/migrations/20261210200000_learning_library_playback_gate.sql` (rollback in `supabase/rollbacks/`). All RPCs are `SECURITY DEFINER` with `search_path = ''`, use `auth.uid()`, and are granted to `authenticated` only. `anon` gets nothing.

**Current videos** for the caller: take the newest `published` `walkthrough_courses` row (`updated_at desc, id, version desc`) whose audience is `student`/`both` (role `student`) or `test_room` (role `test_user`). Use its items at `course_version`, joined to the `published` `walkthrough_videos` row with the same `(video_id, video_version)`. For `test_user`, the video's audience must also be `test_room`, which mirrors `StudentWalkthroughVideos.tsx`. Required and optional items both count. `walkthrough_progress` (acknowledgment) is **never** read.

## `record_walkthrough_playback(p_video_id uuid, p_video_version integer, p_start numeric, p_end numeric) → jsonb`
Report one interval of the video that the learner actually played, in seconds. Send only contiguous played ranges. When the learner seeks, end the current range and start a new one at the new position.
- Clamped to `[0, duration]`. Each call credits at most **30 s**, and at most `2 × (wall-clock seconds since the last accepted report)` (allows up to 2x playback rate). The first report for a video credits at most **10 s** (no previous report to measure time from). Any excess is **truncated**, not raised. Continue from `acceptedEnd`.
- Overlaps are merged. `covered` turns true only when BOTH hold: merged coverage reaches **95 %** of `duration_seconds`, **and** playback reached the end (some accepted report had `acceptedEnd >= duration - 2 s`, stored once as `reached_end_at`). Seeking to the last seconds without 95 % stays uncovered; 95 % without ever reaching the end stays uncovered. Once true it never turns false again (neither does `reachedEnd`).
- Client: always send the final range on `ended` (e.g. `[lastPos, duration]`), otherwise the lesson cannot reach the end.
- Suggested client cadence: report `[lastPos, currentTime]` every ~5–10 s of playback and on pause/ended.

Returns:
```json
{"videoId":"uuid","videoVersion":1,"accepted":true,"acceptedStart":0,"acceptedEnd":10,
 "coveredSeconds":10,"durationSeconds":120,"reachedEnd":false,"covered":false}
```
`accepted:false` (with `acceptedStart`/`acceptedEnd` null) means nothing new was credited, for example because the report came too fast. In that case, retry later from the same start.

Errors (`raise`; read `error.message`):
| code | message | when |
|---|---|---|
| 42501 | `PLAYBACK_AUTH_REQUIRED` | no session |
| 22023 | `PLAYBACK_REQUEST_INVALID` | null/negative/non-finite args, `p_end <= p_start` |
| 42501 | `PLAYBACK_VIDEO_NOT_AVAILABLE` | video+version is not a current video for the caller (or the role is not student/test_user) |
| P0001 | `PLAYBACK_DURATION_UNKNOWN` | video `duration_seconds` is null or ≤ 0 (fail closed; the video can never be covered) |

## `get_walkthrough_playback_progress() → jsonb`
```json
{"courseId":"uuid|null","courseVersion":1,"covered":6,"total":7,"complete":false,
 "videos":[{"videoId":"uuid","videoVersion":1,"title":"…","position":1,"required":true,
            "covered":true,"reachedEnd":true,"coveredSeconds":118.5,"durationSeconds":120}]}
```
Ordered by `position`. If there is no course or the role is not eligible, it returns `total:0, complete:false, videos:[]`. Raises `PLAYBACK_AUTH_REQUIRED` when there is no session.

## `get_learning_library_practice_card()` (changed, additive)
Every existing key and value stays the same, with one exception. When the room is otherwise eligible, the coverage is incomplete, **and** there is no open attempt to resume, the response becomes:
```json
{"role":"student","available":false,"locked":true,"roomId":101,"roomNumber":"101",
 "completedAttempts":0,"playback":{"covered":6,"total":7},"earlierAttempts":[]}
```
- For `test_user`: `{"role":"test_user","available":false,"locked":true,"roomId":…,"roomNumber":…,"openAttemptId":null,"playback":{…}}`. Here an open attempt means any unfinished `is_sandbox` assignment of the caller in that room (newest one is returned as `openAttemptId`, also when unlocked; `null` when none). This is exactly the attempt `start_learning_library_test_room_practice` resumes.
- When the room is eligible and either an open attempt exists or coverage is complete, the existing shape is returned with `"locked":false` and `"playback":{covered,total}` added.
- `total = 0` (no course, or no current videos) counts as **locked**, which fails closed.
- Older clients read `available:false` as "unavailable". That also fails closed.

## `start_learning_library_practice_card(p_attempt_id uuid)` (changed, student only)
The order is unchanged: replay (same id) → resume (open attempt; **no gate**) → **gate** → create. When the gate fails, it raises **42501 `PRACTICE_PLAYBACK_INCOMPLETE`** and writes nothing. Two sessions starting after unlock still produce exactly one attempt: the second call returns `resumed:true` with the same `assignmentId`. All other errors and return shapes are unchanged.

## `start_learning_library_test_room_practice(p_attempt_id uuid) → jsonb` (new, test_user only)
Test Room learners start/resume the Library card **only** through this RPC (do not call `create_test_user_assignment_with_manual_snapshot` from the Library card any more; Test Rooms keep using it unchanged). Generate `p_attempt_id` once per click and reuse it on retry. Known limit (accepted, out of scope): a test user can still create a Test Room attempt in the same room through the regular Test Rooms page, which stays ungated; the Library then resumes that attempt.

Order (per-user advisory xact lock taken before the resume check):
1. **replay**: `p_attempt_id` was already created by this RPC for the caller → `replayed:true`, same attempt (even if finished since).
2. **resume**: the caller has any unfinished `is_sandbox` assignment in the card room → `resumed:true`, that attempt (newest). **No gate.**
3. **gate**: every current `test_room`-course video covered, else **42501 `PRACTICE_PLAYBACK_INCOMPLETE`**, nothing written.
4. **create** through the unchanged `create_test_user_assignment_with_manual_snapshot(p_attempt_id, room, caseVersion, now(), now(), null)` with `caseVersion` from `get_mar_eligible_case_version(room)` (same snapshot semantics as Test Rooms) → `created:true`.

Two tabs starting at once get exactly one attempt: the second returns the first's `assignmentId` with `resumed:true`.

Returns (same keys as the student start, plus `roomNumber`):
```json
{"assignmentId":"uuid","roomId":101,"roomNumber":"101","created":true,"resumed":false,"replayed":false,
 "caseVersion":"v1","packetRevision":3}
```
`caseVersion`/`packetRevision` only when `created:true`. Open the attempt the same way Test Rooms open a sandbox assignment.

Errors (`error.message`):
| code | message | when |
|---|---|---|
| 42501 | `PRACTICE_AUTH_REQUIRED` | no session |
| 22023 | `PRACTICE_REQUEST_INVALID` | `p_attempt_id` null |
| 42501 | `PRACTICE_TEST_USER_REQUIRED` | caller role is not `test_user` (students use `start_learning_library_practice_card`) |
| 42501 | `PRACTICE_ATTEMPT_MISMATCH` | `p_attempt_id` already exists but is not this caller's Library Test Room attempt |
| 42501 | `PRACTICE_NOT_AVAILABLE` | no enabled card room for the caller (same rules as the card's test_user branch) |
| 42501 | `PRACTICE_PLAYBACK_INCOMPLETE` | gate failed (only for a new attempt) |
| P0001 | `MAR_*` | passed through from the unchanged create chain (e.g. packet not published) |

Tests: `supabase/tests/run-learning-library-playback-gate.sh` (scratch PG) covers the locked refusal (nothing written), two-session race (one attempt), ungated resume, replay, mismatch, the unchanged regular chain, reached-end rules, the durations script (refusals, idempotency, down) and grants.

Card attempts are recorded in a new server-only table `learning_library_test_room_attempts` (no client grants) so replay is exact; the `/practice/:id` marker table is not used for test users.

## Video durations (data script, apply WITH the migration)
Production `walkthrough_videos.duration_seconds` is NULL for all seven Library videos, so without data the gate can never unlock (fails closed: `PLAYBACK_DURATION_UNKNOWN`, locked card). Apply `supabase/scripts/20261210_set_library_video_durations.sql` in the same release as the migration (down: `.down.sql`). It sets ffprobe-measured lengths rounded to whole seconds and refuses (commits nothing) if any of the 7 `(id, version 1)` rows is missing, unpublished, or already holds a different non-null duration; re-running is a no-op. Verify afterwards (read-only) with `node scripts/verify-library-video-durations.mjs` (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`; downloads each current course video, ffprobes it, ±1.5 s; non-zero exit on any null/mismatch/missing file/item; `--self-test` runs offline checks).
