#!/bin/bash
# Usage: supabase/tests/feedback-harness/check.sh <functions-dir>   (e.g. supabase/functions)
# Runs the stub harness for both cases and asserts the expected behavior.
set -euo pipefail
cd "$(dirname "$0")/../../.."
DIR="${1:?functions dir}"
opener=$(deno run -A supabase/tests/feedback-harness/run.ts "$DIR" opener 2>/dev/null)
control=$(deno run -A supabase/tests/feedback-harness/run.ts "$DIR" control 2>/dev/null)
j() { jq -r "$2" <<<"$1"; }
[ "$(j "$opener" .http_status)" = 200 ] && [ "$(j "$opener" .model_calls)" = 0 ] \
  && [ "$(j "$opener" '.response.noLearnerActivity')" = true ] \
  && [ "$(j "$opener" '.writes|map(select(.op=="POST rpc/commit_feedback_result" and .mode!="pending"))[0]|[.feedback_status,.technical_incomplete,(.scores==null),.reason]|join(",")')" = "completed,true,true,no_learner_activity" ] \
  || { echo "FAIL opener-only: $opener" >&2; exit 1; }
echo "opener-only: 200, 0 model calls, completed + technical_incomplete + no scores + reason=no_learner_activity: ok"
[ "$(j "$control" .http_status)" = 200 ] && [ "$(j "$control" .model_calls)" = 3 ] \
  && [ "$(j "$control" '.writes|map(select(.op=="POST rpc/commit_feedback_result" and .mode!="pending"))[0]|[.feedback_status,.technical_incomplete,.scores.communication,.scores.mdm]|join(",")')" = "completed,false,4,3" ] \
  || { echo "FAIL control: $control" >&2; exit 1; }
echo "normal control: 200, 3 model calls, scored 4/3, technical_incomplete=false: ok"
# Comments-only on an opener-only attempt is refused: 409, no model call, and ZERO writes of any kind.
out=$(deno run -A supabase/tests/feedback-harness/run.ts "$DIR" opener-comments 2>/dev/null)
[ "$(j "$out" .http_status)" = 409 ] && [ "$(j "$out" .model_calls)" = 0 ] && [ "$(j "$out" '.writes|length')" = 0 ] \
  && grep -q "prior saved result was kept" <<<"$out" || { echo "FAIL opener-comments: $out" >&2; exit 1; }
echo "opener-comments: refuses with 409, 0 model calls, 0 writes: ok"
# Ordinary retry on a saved 3/5 + 2/5 row: 200 "kept", 0 model calls, ZERO writes (saved row untouched).
out=$(deno run -A supabase/tests/feedback-harness/run.ts "$DIR" opener-scored 2>/dev/null)
[ "$(j "$out" .http_status)" = 200 ] && [ "$(j "$out" .response.kept)" = true ] && [ "$(j "$out" .model_calls)" = 0 ] && [ "$(j "$out" '.writes|length')" = 0 ] \
  || { echo "FAIL opener-scored (ordinary): $out" >&2; exit 1; }
echo "opener-scored (ordinary retry): 200 kept, 0 model calls, 0 writes (saved row untouched): ok"
# Explicit admin regrade on the same row: refused with 409 and zero writes.
out=$(deno run -A supabase/tests/feedback-harness/run.ts "$DIR" opener-scored-force 2>/dev/null)
[ "$(j "$out" .http_status)" = 409 ] && [ "$(j "$out" .model_calls)" = 0 ] && [ "$(j "$out" '.writes|length')" = 0 ] \
  && grep -q "prior saved result was kept" <<<"$out" || { echo "FAIL opener-scored-force: $out" >&2; exit 1; }
echo "opener-scored (explicit regrade): refuses with 409, 0 writes: ok"
