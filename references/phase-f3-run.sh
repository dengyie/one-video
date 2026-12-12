#!/usr/bin/env bash
set -euo pipefail

repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
root=$(realpath "${1:?usage: bash references/phase-f3-run.sh <workdir> <prepare|handoff|preview|portrait-preview|render> [off|on]}")
p0="$root/p0"
ov="$repo/cli/onevideo.mjs"
grade="${3:-off}"
case "$grade" in off|on) ;; *) exit 2 ;; esac
cut="$root/$grade"
preview="$root/$grade-preview-9x16"

approve_inputs() {
  for stage in proposal script storyboard; do
    node "$ov" approve "$stage" --note "Local F3 mechanical reproduction; not editorial approval"
  done
}

case "${2:?missing command}" in
prepare)
  for mode in off on; do
    dst="$root/$mode"
    mkdir "$dst"
    cp -a "$p0"/{onevideo.json,plan,public} "$dst/"
    jq --arg mode "$mode" '.watermark = "档案影像 · 仅供核验"
      | if $mode == "on" then .grade = {preset:"archival-warm"} else . end' \
      "$p0/onevideo.json" > "$dst/onevideo.json"
    if [[ "$mode" == on ]]; then
      jq '(.items[] | select(.id == "bootprint-photo")).grade = {preset:"archival-clean",exposure:0.05}' \
        "$p0/plan/assets.json" > "$dst/plan/assets.json"
    fi
    (cd "$dst"; approve_inputs)
  done
  ;;
handoff)
  cd "$root/off"
  node "$ov" video-handoff
  ;;
preview)
  cd "$cut"
  node "$ov" stills --at 0,0.5,1
  node "$ov" stills --aspect 9:16 --key-frames --at 0,0.5,1
  node "$ov" preview
  ;;
portrait-preview)
  cd "$cut"
  mkdir -p "$preview"
  cp -a "$cut"/{plan,public} "$preview/"
  jq '.aspect = "9:16"' "$cut/onevideo.json" > "$preview/onevideo.json"
  cp "$cut/plan/timings.9x16.json" "$preview/plan/timings.json"
  jq --slurpfile cut "$cut/plan/timeline.9x16.json" '
    .scenes |= map(.id as $id | if .overlays then
      ($cut[0].scenes[] | select(.id == $id) | .overlays) as $fitted
      | .overlays |= (to_entries | map(.value * ($fitted[.key] | {x,y})) )
    else . end)' "$cut/plan/storyboard.json" > "$preview/plan/storyboard.json"
  cd "$preview"
  approve_inputs
  node "$ov" preview
  ;;
render)
  cd "$cut"
  node "$ov" approve preview --note "Local F3 mechanical reproduction; not human viewing"
  node "$ov" render --concurrency "${ONEVIDEO_F3_CONCURRENCY:-2}"
  node "$ov" qc || wide=$?
  node "$ov" render --aspect 9:16 --concurrency "${ONEVIDEO_F3_CONCURRENCY:-2}"
  node "$ov" qc --aspect 9:16 || tall=$?
  exit "$(( ${wide:-0} || ${tall:-0} ))"
  ;;
*) exit 2 ;;
esac
