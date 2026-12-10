# Learning Library playback gate: DB contract

Migration `supabase/migrations/20261210200000_learning_library_playback_gate.sql` (rollback in `supabase/rollbacks/`). All RPCs are `SECURITY DEFINER` with `search_path = ''`, use `auth.uid()`, and are granted to `authenticated` only. `anon` gets nothing.

**Current videos** for the caller: take the newest `published` `walkthrough_courses` row (`updated_at desc, id, version desc`) whose audience is `student`/`both` (role `student`) or `test_room` (role `test_user`). Use its items at `course_version`, joined to the `published` `walkthrough_videos` row with the same `(video_id, video_version)`. For `test_user`, the video's audience must also be `test_room`, which mirrors `StudentWalkthroughVideos.tsx`. Required and optional items both count. `walkthrough_progress` (acknowledgment) is **never** read.

## `record_walkthrough_playback(p_video_id uuid, p_video_version integer, p_start numeric, p_end numeric) → jsonb`
Report one interval of the video that the learner actually played, in seconds. Send only contiguous played ranges. When the learner seeks, end the current range and start a new one at the new position.
- Clamped to `[0, duration]`. Each call credits at most **30 s**, and at most `2 × (wall-clock seconds since the last accepted report)` (allows up to 2x playback rate). The first report for a video gets only the 30 s cap. Any excess is **truncated**, not raised. Continue from `acceptedEnd`.
- Overlaps are merged. `covered` turns true once merged coverage reaches **95 %** of `duration_seconds`, and it never turns false again.
- Suggested client cadence: report `[lastPos, currentTime]` every ~5–10 s of playback and on pause/ended.

Returns:
```json
{"videoId":"uuid","videoVersion":1,"accepted":true,"acceptedStart":0,"acceptedEnd":10,
 "coveredSeconds":10,"durationSeconds":120,"covered":false}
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
            "covered":true,"coveredSeconds":118.5,"durationSeconds":120}]}
```
Ordered by `position`. If there is no course or the role is not eligible, it returns `total:0, complete:false, videos:[]`. Raises `PLAYBACK_AUTH_REQUIRED` when there is no session.

## `get_learning_library_practice_card()` (changed, additive)
Every existing key and value stays the same, with one exception. When the room is otherwise eligible, the coverage is incomplete, **and** there is no open attempt to resume, the response becomes:
```json
{"role":"student","available":false,"locked":true,"roomId":101,"roomNumber":"101",
 "completedAttempts":0,"playback":{"covered":6,"total":7},"earlierAttempts":[]}
```
- For `test_user`: `{"role":"test_user","available":false,"locked":true,"roomId":…,"roomNumber":…,"playback":{…}}`. Here an open attempt means any unfinished `is_sandbox` assignment of the caller in that room.
- When the room is eligible and either an open attempt exists or coverage is complete, the existing shape is returned with `"locked":false` and `"playback":{covered,total}` added.
- `total = 0` (no course, or no current videos) counts as **locked**, which fails closed.
- Older clients read `available:false` as "unavailable". That also fails closed.

## `start_learning_library_practice_card(p_attempt_id uuid)` (changed, student only)
The order is unchanged: replay (same id) → resume (open attempt; **no gate**) → **gate** → create. When the gate fails, it raises **42501 `PRACTICE_PLAYBACK_INCOMPLETE`** and writes nothing. Two sessions starting after unlock still produce exactly one attempt: the second call returns `resumed:true` with the same `assignmentId`. All other errors and return shapes are unchanged.

**Test users** start through the unchanged Test Room chain (`create_test_user_assignment_with_manual_snapshot`). That function is shared by all Test Rooms, so the migration does not gate it. For test users, the gate is enforced by the card state (`locked`). The client must not offer Start while `locked` is true.
