#!/bin/bash
# Usage: supabase/tests/feedback-prompts-harness/check.sh <functions-dir> [baseline-functions-dir]
# The baseline is the same function WITHOUT editable prompts; fingerprints must match it while no prompt is edited.
set -euo pipefail
cd "$(dirname "$0")/../../.."
DIR="${1:?functions dir}"; BASE="${2:-}"
run() { deno run -A supabase/tests/feedback-prompts-harness/run.ts "$DIR" "$1" 2>/dev/null; }
j() { jq -r "$2" <<<"$1"; }
fail() { echo "FAIL $1" >&2; exit 1; }
basefp=""
if [ -n "$BASE" ]; then basefp=$(deno run -A supabase/tests/feedback-prompts-harness/run.ts "$BASE" defaults 2>/dev/null | jq -r '.fingerprints[0]'); fi

d=$(run defaults)
[ "$(j "$d" '[.runs[0].status,.runs[0].modelCalls]|join(",")')" = "200,3" ] && [ "$(j "$d" '.modelSawDefaults|[.shared,.communication,.mdm,.written]|all')" = true ] \
  && [ "$(j "$d" '.promptRevisions|[.[]]|unique|join(",")')" = "code-default" ] || fail "defaults: $d"
[ -z "$basefp" ] || [ "$(j "$d" '.fingerprints[0]')" = "$basefp" ] || fail "defaults fingerprint differs from baseline"
echo "no saved revisions: code text reaches the model for all four prompts, provenance=code-default${BASE:+, fingerprint identical to the unedited function}: ok"

s=$(run seeded)
[ "$(j "$s" '.runs[0].status')" = 200 ] && [ "$(j "$s" '.modelSawDefaults|[.shared,.communication,.mdm,.written]|all')" = true ] \
  && [ "$(j "$s" '.promptRevisions|[.[]]|unique|join(",")')" = "saved r1" ] || fail "seeded: $s"
[ -z "$basefp" ] || [ "$(j "$s" '.fingerprints[0]')" = "$basefp" ] || fail "seeded fingerprint differs from baseline"
echo "seeded revision 1 (text identical to code): same text, provenance=saved r1${BASE:+, fingerprint unchanged so saved scores still reuse}: ok"

c=$(run custom)
[ "$(j "$c" '.runs[0].status')" = 200 ] && [ "$(j "$c" '.modelSawCustom|[.shared,.communication,.mdm,.written]|all')" = true ] \
  && [ "$(j "$c" '.modelSawDefaults|[.shared,.communication,.mdm,.written]|any')" = false ] \
  && [ "$(j "$c" '.promptRevisions|[.[]]|unique|join(",")')" = "saved r2" ] || fail "custom: $c"
[ -z "$basefp" ] || [ "$(j "$c" '.fingerprints[0]')" != "$basefp" ] || fail "custom fingerprint equals baseline"
echo "edited revisions: the four custom texts (system + both sections + written feedback) reach the model, provenance=saved r2, new fingerprint: ok"

r=$(run reuse-same)
[ "$(j "$r" '[.runs[1].status,.runs[1].modelCalls,.runs[1].reused]|join(",")')" = "200,0,true" ] || fail "reuse-same: $r"
echo "same inputs, same prompts: saved score is reused (0 model calls): ok"
r=$(run reuse-after-edit)
[ "$(j "$r" '[.runs[1].status,.runs[1].modelCalls]|join(",")')" = "200,3" ] && [ "$(j "$r" '.fingerprints|unique|length')" = 2 ] || fail "reuse-after-edit: $r"
echo "same inputs after a prompt edit: no reuse, re-scored under the new text: ok"

m=$(run rpc-missing)
[ "$(j "$m" '[.runs[0].status,.runs[0].modelCalls]|join(",")')" = "200,3" ] && [ "$(j "$m" '.promptRevisions|[.[]]|unique|join(",")')" = "code-default" ] || fail "rpc-missing: $m"
echo "migration not applied (function missing): falls back to the code text: ok"
e=$(run rpc-error)
[ "$(j "$e" '.runs[0].status')" = 500 ] && [ "$(j "$e" '.runs[0].modelCalls')" = 0 ] && grep -q "Feedback prompts could not be loaded" <<<"$e" || fail "rpc-error: $e"
echo "prompt read fails for another reason: run stops before any model call (never scores under unknown instructions): ok"
