# bash run.sh: rebuild the C3 acceptance copies from ~/work/p0 and regenerate the evidence (fails on any step).
set -eo pipefail
source ~/.nvm/nvm.sh >/dev/null
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
OV="$HERE/../../../cli/onevideo.mjs"; W=~/work/c3
rm -rf $W/v $W/frames $W/logs; mkdir -p $W/logs
node "$HERE/build.mjs"
for v in split noenter intents precedence; do
  (cd $W/v/$v && for s in proposal script storyboard; do node "$OV" approve $s >/dev/null 2>&1 || true; done
   node "$OV" timeline --force > $W/logs/$v.timeline.log 2>&1 || { tail -5 $W/logs/$v.timeline.log; exit 1; })
done
node "$HERE/analyze.mjs" > $W/results.json
for v in intents precedence split; do node "$HERE/stills.mjs" $W/v/$v $W/frames/$v $W/frames/$v.json | tail -1; done
for v in split intents; do
  (cd $W/v/$v && status=0; node "$OV" preview > $W/logs/$v.preview.log 2>&1 || status=$?
   cp out/qc/contrast.json $W/frames/$v/contrast.json
   if [ $status -ne 0 ]; then tail -5 $W/logs/$v.preview.log; exit 1; fi)
done
echo ALLDONE
