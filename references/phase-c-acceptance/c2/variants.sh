set -eo pipefail
source ~/.nvm/nvm.sh >/dev/null
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
OV="$HERE/../../../cli/onevideo.mjs"; W=~/work/c2
ON='{"preset":"archival-warm"}'; ASSET='{"preset":"archival-clean","exposure":0.05}'; LOOK='{"grain":0.3,"vignette":0.4}'
mk(){ # name style grade(json|absent) assetGrade(json|absent) look(json|absent)
  d=$W/v/$1; rm -rf $d; mkdir -p $W/v; cp -a ~/work/p0 $d; rm -rf $d/out/qc $d/out/preview $d/out/stills
  jq --arg w "${6:-}" --arg s "$2" --arg g "$3" --arg l "$5" '.style=$s | (if $g=="absent" then del(.grade) else .grade=($g|fromjson) end) | (if $l=="absent" then del(.look) else .look=($l|fromjson) end) | (if $w=="" then . else .watermark=$w end)' ~/work/p0/onevideo.json > $d/onevideo.json
  if [ "$4" != absent ]; then jq --argjson a "$4" '.items |= map(if .id=="bootprint-photo" then .grade=$a else . end)' ~/work/p0/plan/assets.json > $d/plan/assets.json; fi
}
mk paper-absent paper-documentary absent absent absent
mk paper-false paper-documentary false absent absent
mk print-absent print-archive absent absent absent
mk paper-look-off paper-documentary absent absent "$LOOK"
mk paper-none paper-documentary '{"preset":"none"}' "$ASSET" absent
mk paper-on paper-documentary "$ON" "$ASSET" absent
mk print-on print-archive "$ON" "$ASSET" absent
mk paper-look-on paper-documentary "$ON" "$ASSET" "$LOOK"
mk paper-wm-off paper-documentary absent absent absent "档案影像 · 仅供核验"
mk paper-wm-on paper-documentary "$ON" "$ASSET" absent "档案影像 · 仅供核验"
rm -rf $W/frames
for v in $(ls $W/v); do
  (cd $W/v/$v && for s in proposal script storyboard; do node "$OV" approve $s >/dev/null 2>&1 || true; done
   node "$HERE/frames.mjs" . $W/frames/$v 2>&1 | tail -1
   status=0; node "$OV" preview > $W/frames/$v/preview.log 2>&1 || status=$?
   cp out/qc/contrast.json $W/frames/$v/ 2>/dev/null || true; cp out/qc/preview-*.jpg $W/frames/$v/ 2>/dev/null || true
   if [ $status -ne 0 ]; then echo "$v preview failed ($status)"; tail -5 $W/frames/$v/preview.log; exit 1; fi
   test -f $W/frames/$v/contrast.json)
done
echo ALLDONE
