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
  && [ "$(j "$opener" '.writes|map(select(.op=="PATCH student_room_assignments"))[0]|[.feedback_status,.technical_incomplete,(.scores==null),.reason]|join(",")')" = "completed,true,true,no_learner_activity" ] \
  || { echo "FAIL opener-only: $opener" >&2; exit 1; }
echo "opener-only: 200, 0 model calls, completed + technical_incomplete + no scores + reason=no_learner_activity: ok"
[ "$(j "$control" .http_status)" = 200 ] && [ "$(j "$control" .model_calls)" = 3 ] \
  && [ "$(j "$control" '.writes|map(select(.op=="PATCH student_room_assignments"))[0]|[.feedback_status,.technical_incomplete,.scores.communication,.scores.mdm]|join(",")')" = "completed,false,4,3" ] \
  || { echo "FAIL control: $control" >&2; exit 1; }
echo "normal control: 200, 3 model calls, scored 4/3, technical_incomplete=false: ok"
for c in opener-comments opener-scored; do
  out=$(deno run -A supabase/tests/feedback-harness/run.ts "$DIR" $c 2>/dev/null)
  [ "$(j "$out" .http_status)" = 500 ] && [ "$(j "$out" .model_calls)" = 0 ] \
    && [ "$(j "$out" '.writes|map(select(.op=="POST feedback_assessment_runs"))|length')" = 0 ] \
    && [ "$(j "$out" '.writes|map(select(.scores!=null or .technical_incomplete==true))|length')" = 0 ] \
    && grep -q "prior saved result was kept" <<<"$out" || { echo "FAIL $c: $out" >&2; exit 1; }
  echo "$c: refuses (500), 0 model calls, no result written, prior result kept: ok"
done
