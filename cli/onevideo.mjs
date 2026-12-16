#!/usr/bin/env node
// OneVideo CLI — a staged, gated pipeline for narrated data/documentary videos on Remotion.
import { parseArgs } from "./lib/core/args.mjs";
import { loadProject, UserError } from "./lib/core/project.mjs";
import { productionProfile } from "./lib/core/production.mjs";
import { requireDirectorIntentApproval, requireUpstreamCommand, upstreamCommandStage } from "./lib/core/state.mjs";
import * as plan from "./commands/plan.mjs";
import * as media from "./commands/media.mjs";
import { bgm } from "./commands/bgm.mjs";
import { benchmark } from "./commands/benchmark.mjs";
import { mix } from "./commands/mix.mjs";
import { narration } from "./commands/narration.mjs";
import { sfx } from "./commands/sfx.mjs";
import * as render from "./commands/render.mjs";
import * as library from "./commands/library.mjs";
import * as director from "./commands/director.mjs";
import * as archive from "./commands/archive.mjs";
import { upstream } from "./commands/upstream.mjs";
import { videoHandoff } from "./commands/video-handoff.mjs";
import { fragment } from "./commands/fragment.mjs";
import { dispatch } from "./lib/core/worker.mjs";
import { workerMusicEnv } from "./lib/library/music.mjs";

const COMMANDS = {
  init: [plan.init, "init <dir> [--pipeline data-explainer] [--mode draft|preview|release] [--runtime remotion] [--style midnight-data] [--aspect 16:9] [--title …] [--example spacex-motion|spacex-ipo|promo-demo]"],
  status: [plan.status, "status                       stage table + next director doc"],
  validate: [plan.validate, "validate [--strict] [--json] [--aspect 9:16] schemas + pre-compose gates"],
  fix: [plan.fix, "fix [--apply]                the gates' own fixes (sticker positions, a late opening cue), re-checked; --apply writes plan/storyboard.json"],
  approve: [plan.approve, "approve <stage> [--aspect 9:16] [--note …] [--reviewer …] [--reviewed <hash> (upstream script)]   human sign-off (hash-locked)"],
  tts: [media.tts, "tts [--sample] [--audition \"描述1|描述2\"] [--dry] [--force] [--verify] [--only s1,s2]   sentence-level narration → plan/timings.json; --verify: check spoken pronunciation and align captions"],
  narration: [narration, "narration [--aspect 9:16]   record an existing measured narration take without synthesizing"],
  mix: [mix, "mix [--aspect 9:16] [--compare [MP4]]   render shadow PCM stems and master; optionally compare with rendered AAC"],
  music: [media.music, "music [--preset ambient|pulse|documentary|bright] [--sfx name,…] [--force]   BGM + legacy SFX preparation"],
  bgm: [bgm, "bgm [--preset ambient|pulse|documentary|bright|story] [--duration SEC] [--aspect 9:16] [--force]   prepare background music without preparing sound effects"],
  sfx: [sfx, "sfx [name,…] [--aspect 9:16] [--force]   prepare sound effects without preparing BGM"],
  timeline: [media.timeline, "timeline [--force]           compile plan/timeline.json"],
  assets: [media.assets, "assets search <query> [--provider …] [--kind video] | assets suggest [--scene id,…] [--per 3] [--kind both|image|video] [--write [--no-generate]] [--no-llm] | assets fetch [--only id] [--force] [--jobs 3] | assets shot-sources | assets cutout <asset-id> [--model local-u2net.onnx] [--tolerance 24] [--force]"],
  capture: [media.capture, "capture <url> --id <asset> [--device phone|tablet|desktop] [--wait ms] [--click sel,…] [--rects name=sel,…] [--full] [--dark]   real UI screenshot → public/assets/<id>.png (+ named rects)"],
  screen: [media.screen, "screen <asset> [--at s] [--threshold 40]   corners of a dark device screen in footage → footage.props.screen"],
  depth: [media.depth, "depth [asset ids] [--step N] [--force]   depth maps for parallax / text-behind-subject (VM python + ONNX)"],
  decide: [media.decide, "decide <category> <subject> --selected X [--options a,b] [--reason …]"],
  render: [render.render, "render [--with-overlays] [--legacy-audio] [--draft] [--fragment id | --scenes a,b | --from s --to s | --frames 0-90] [--aspect 9:16] [--note …] [--concurrency N] [--force]   clean MP4 → out/versions/vN (with overlays: extra .with-overlays.mp4; --aspect: out/<name>.9x16.mp4)"],
  fragment: [(args) => fragment(args, { render: render.render, stills: render.stills }), "fragment pipelines | list [--json] | validate [<id>] [--json] | preview <id> [--at 0.3,0.8] | render <id> [--draft] [--with-overlays] [--force]   multi-fragment blueprint inspection, per-fragment stills & range render"],
  versions: [render.versions, "versions [--json]            render log (out/renders.json): v, kind, range, timeline hash, note"],
  stills: [render.stills, "stills [--scene id,id] [--at 0.7|0.3,0.9] [--aspect 9:16 [--key-frames]]   JPEG per scene (and fraction) → out/stills/"],
  "video-handoff": [videoHandoff, "video-handoff                export hashed 16:9 + 9:16 timelines, shot sources and sampling PNGs → out/video-handoff/"],
  preview: [render.preview, "preview [--at 0.3,0.8] [--force]   stills of every scene → out/qc/preview-NN.jpg + plan/preview.json; the user approves it before the full render"],
  sheet: [director.sheet, "sheet [--fps 1] [--from s] [--to s] [--cols 6] [--video v3|prev|file] [--vs v2|prev]   contact sheets → out/qc/sheet-NN.jpg (compare-NN.jpg with --vs)"],
  look: [director.look, "look [--focus …] [--models a,b] [--passes 2] [--jobs 3] [--fps N] [--from s] [--to s] [--video v3|prev|file]   vision-model review of the render → out/qc/look.json"],
  studio: [render.studio, "studio [--port 3000]         Remotion Studio on this project"],
  qc: [render.qc, "qc [--video v3|prev|file | --aspect 9:16]    post-render review → plan/review.json (or plan/review.<aspect>.json)"],
  "fragment-quality": [render.fragmentQuality, "fragment-quality --profile pure-code|code-plus-footage [--config FILE] [--aspect 9:16] [--with-overlays] [--concurrency N]   render, score and locally redo low-scoring scenes → out/fragment-quality/"],
  benchmark: [benchmark, "benchmark inventory | sheets --input JSON [--reviewer R1|R2] | aggregate --input JSON | merge [--timeline JSON] [--video MP4] [--review JSON] [--assets JSON] [--audio-manifest JSON] [--input JSON]"],
  publish: [render.publish, "publish [--stems] [--formats 9:16,1:1] [--no-web | --web-only] [--no-archive]  SRT/VTT, chapters, description, web renditions 1080p/720p/480p for the player site (+ stems, + other sizes with their captions) → out/publish/ (needs approved review); then archive when ONEVIDEO_DRIVE_URL is set; --web-only only encodes the renditions of the verified cut already published"],
  stems: [render.stems, "stems [--video v3|file] [--aspect 9:16] [--only voice,music,sfx,master]  locate the render's PCM stems"],
  build: [render.build, "build [--mode draft|preview|release | --draft] [--with-overlays] [--allow-paid] [--plan [--json]] [--concurrency N]   prepare inputs, then clean draft render, preview, or approved clean release render → qc"],
  lib: [library.lib, "lib list [--kind sfx|lottie|music] [--category c] | search <words> | import <listing.json> | verify (add --kind music for BGM) | audition <query> [--out preview.wav] | fetch <music-track-id> | generate <music-track-id> | merge <catalog.json> | recipe [<name> --id x --set k=v]"],
  archive: [archive.archive, "archive [--dry] [--stems] [--prune [--keep 2]] [--settle s] [--takeover] | archive --all [--in dir]   renders, publish kit, plan, voice, source media → MangoDrive (sha256 read-back) + plan/archive.json; --prune drops older renders here; --all: every project under dir (skips files written in the last 600s); a project archived from another machine is skipped unless --takeover"],
  restore: [archive.restore, "restore [paths…] [--force] | restore <project> [--into dir]   bring archived files back from MangoDrive"],
  handoff: [director.handoff, "handoff [--lock …] [--next …]   where the project stands → plan/handoff.md (read it when taking over)"],
  doctor: [render.doctor, "doctor                       environment check"],
  upstream: [upstream, "upstream materials run [--import <manifest.json>] [--query <topic> --allow-network] | add --import <source.json> | list\n"
    + "  upstream topic --brief <file> [--plan] | --replay <run-id> | --apply <run-id> --select <topic-id> [--reason <text>]  [--json]\n"
    + "  upstream research [--sources <file>] [--plan | --replay <run-id> | --apply <run-id>] [--json]\n"
    + "  upstream proposal [--import <file>] [--plan | --replay <run-id> | --apply <run-id>] [--json]\n"
    + "  upstream script [--import <file>] [--plan | --replay <run-id> | --apply <run-id>] [--json] | --review\n"
    + "  upstream shots [--import <file>] [--plan | --replay <run-id> | --apply <run-id>] [--json]\n"
    + "  upstream storyboard [--import <selection.json>] [--plan | --replay <run-id> | --apply <run-id>] [--json]\n"
    + "  upstream plan [--json]\n"
    + "  upstream next [--execute <stage> [--brief <file> | --sources <file> | --import <file>] [--allow-network]] [--json]"],
};

function help() {
  console.log("onevideo <command> [options]\n");
  for (const [, usage] of Object.values(COMMANDS)) console.log(`  ${usage}`);
  console.log("\nDocs: SKILL.md · stages/*.md · references/*.md");
}

const [cmd, ...rest] = process.argv.slice(2);
const wantsHelp = (a) => a === "--help" || a === "-h";
if (!cmd || cmd === "help" || wantsHelp(cmd)) help();
// `<command> --help` prints its usage; it must never run the command (render, publish …).
else if (COMMANDS[cmd] && rest.some(wantsHelp)) console.log(`onevideo ${COMMANDS[cmd][1]}`);
else if (!COMMANDS[cmd]) {
  console.error(`unknown command "${cmd}"\n`);
  help();
  process.exitCode = 2;
} else {
  try {
    // render / build / depth / stills / preview / publish --formats go to a worker when ONEVIDEO_WORKERS is set (--local: run here).
    const args = parseArgs(rest, { booleans: ["force", "dry", "sample", "draft", "strict", "json", "stems", "full", "dark", "local", "write", "noLlm", "prune", "noArchive", "noWeb", "webOnly", "all", "noGenerate", "legacyAudio", "plan", "acceptVariant", "verify", "allowNetwork", "keyFrames", "withOverlays"] });
    const needsIntent = ["timeline", "preview", "render", "stills", "video-handoff"].includes(cmd)
      || (cmd === "fragment" && ["preview", "render"].includes(args._[0]))
      || (cmd === "build" && !args.plan)
      || (cmd === "tts" && (!args.dry || args.sample || args.audition))
      || (cmd === "assets" && ["suggest", "fetch", "cutout"].includes(args._[0]));
    if (!(cmd === "build" && args.plan) && upstreamCommandStage(cmd, args)) requireUpstreamCommand(loadProject(), cmd, args);
    if (needsIntent) requireDirectorIntentApproval(loadProject());
    const localBuild = cmd === "build" && (args.plan || productionProfile(loadProject().config, args).spendPolicy === "free-only");
    if (localBuild || !(await dispatch(cmd, rest, { jobEnv: (config, root) => workerMusicEnv(config, undefined, root) }))) await COMMANDS[cmd][0](args);
  } catch (e) {
    console.error(`✗ ${e instanceof UserError ? e.message : e.stack ?? e.message}`);
    process.exitCode = 1;
  }
}
