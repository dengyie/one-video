import { UserError } from "../core/project.mjs";
import { assetRefs } from "./gates-plan.mjs";
import { dimensions, hardGates, hasCredit, isSha256, present, sha256 } from "./benchmark-ballots.mjs";
import { boundShot, dialogueDominance, interval, scoped, spokenPronunciation, uncovered } from "./benchmark-checks.mjs";

const qcChecks = ["video-stream", "video-codec", "resolution", "fps", "audio-stream", "audio-codec", "duration",
  "loudness", "true-peak", "dead-air", "silence-in-mix-narration", "silence-in-narration", "black-frames",
  "frozen-segments", "static-ratio"];
const sampled = new Set(["black-frames", "frozen-segments", "static-ratio"]);
const qcStatus = new Set(["pass", "fail", "warn"]);

function qcLedger(review, timeline, scope) {
  const checks = new Map((review.checks ?? []).map((check) => [check.id, check]));
  const hasSpeech = timeline.scenes?.some((scene) => scene.lines?.length);
  return [...new Set([...qcChecks, ...checks.keys()])].map((id) => {
    const check = checks.get(id);
    if (id.endsWith("-stream") && !check && review.probe?.[id === "audio-stream" ? "audioCodec" : "videoCodec"]) {
      return { id, status: "pass", scope, coverage: "probe", evidence: [{ probe: review.probe }] };
    }
    if (id === "loudness" && review.loudness == null) return uncovered(id, scope, "QC reported no loudness measurement.");
    if ((id === "silence-in-narration" || id === "silence-in-mix-narration") && !hasSpeech) {
      return uncovered(id, scope, "No speech windows are scheduled; nothing was tested for dropped speech.");
    }
    if (!qcStatus.has(check?.status) || !present(check.detail)) return uncovered(id, scope, "No matching QC result.");
    const evidence = review.evidence?.findings?.filter((finding) => finding.id === id) ?? [];
    return { id, status: check.status, scope, coverage: sampled.has(id) ? "sampled" : "measured",
      evidence: [{ detail: check.detail }],
      ...(evidence.length && { intervals: evidence.map(({ scene, fromFrame, toFrameExclusive, ...rest }) => ({
        scope: { ...(scene && { scene }), ...(Number.isFinite(fromFrame) && Number.isFinite(toFrameExclusive) && {
          fromSec: fromFrame / timeline.fps, toSec: toFrameExclusive / timeline.fps,
        }) },
        ...rest,
      })) }),
    };
  });
}

function usedVisuals(timeline, assets, scope) {
  return Object.entries(timeline?.assets ?? {}).map(([id, used]) => {
    const authored = assets?.items?.find((record) => record.id === id && record.file === used.src);
    const scenes = (timeline.scenes ?? []).filter((scene) => assetRefs(scene).has(id));
    return { id, role: "visual", path: used.src, license: authored?.license ?? null,
      attribution: authored?.author ?? used.credit ?? null, source: authored?.source ?? null,
      scopes: id !== timeline.watermark?.logo && scenes.length ? scenes.map(({ id }) => ({ scene: id })) : [scope] };
  });
}

function usedAudio(manifest, scope) {
  return (manifest?.tracks ?? []).flatMap(({ role, assets, placements }) => assets.flatMap((asset) => {
    const windows = placements.filter(({ sourceId, gain }) => sourceId === asset.assetId && gain > 0);
    if (!windows.length) return [];
    return [{ id: asset.assetId, role, path: asset.path, sha256: asset.sha256,
      license: asset.license ?? null, attribution: asset.credit ?? null, source: asset.provenance ?? null,
      scopes: windows.map(({ startSample, endSample }) => {
        const placement = { fromSec: startSample / manifest.sampleRate, toSec: endSample / manifest.sampleRate };
        return interval(placement) ? placement : scope;
      }) }];
  }));
}

export function mergeBenchmarkEvidence({
  timeline, timelineSha256, videoSha256, review, assets, audioManifest, audioManifestSha256,
  speechWindows = [], shotBindings = [], spokenPronunciations = [], observations = [],
} = {}) {
  const scope = timeline?.duration > 0 ? { fromSec: 0, toSec: timeline.duration } : null;
  const subjectMatches = Boolean(scope && isSha256(timelineSha256) && isSha256(videoSha256) &&
    review?.subject?.sha256 === videoSha256 && review?.subject?.timeline === timelineSha256 &&
    review?.evidence?.timelineMatches === true);
  const hasTrace = Boolean(timeline && audioManifest?.cutHash === sha256(JSON.stringify(timeline)));
  const matchesAudioSnapshot = subjectMatches && hasTrace && isSha256(audioManifestSha256) &&
    review.audio?.sha256 === audioManifestSha256;
  const inventory = [...usedVisuals(timeline, assets, scope), ...usedAudio(matchesAudioSnapshot ? audioManifest : null, scope)];
  const compatibleScope = (entry) => Boolean(scope && scoped(entry) &&
    (!entry.scene || timeline.scenes?.some(({ id }) => id === entry.scene)) &&
    (!(entry.fromSec !== undefined || entry.toSec !== undefined) || (interval(entry) && entry.toSec <= scope.toSec)));
  const technical = subjectMatches ? qcLedger(review, timeline, scope) :
    qcChecks.map((id) => uncovered(id, scope, "Need QC bound to the exact supplied timeline and delivery media."));
  technical.push(...inventory.flatMap((asset) => asset.scopes.map((scope) => hasCredit(asset) ?
    { id: "asset-rights", status: "recorded", coverage: "metadata-only", scope, evidence: [asset] } :
    { ...uncovered("asset-rights", scope, "No license and attribution recorded for this used asset."), evidence: [asset] })));
  technical.push(uncovered("rights-verification", scope, "Asset metadata is not authorization; independently verify use, audio rights and inventory completeness."));
  technical.push(uncovered("caption-overflow", scope, "The delivery QC input has no rendered-caption bounds measurement."));
  if (!matchesAudioSnapshot) technical.push(uncovered("audio-asset-inventory", scope,
    "Need the exact audio manifest snapshot recorded by QC for this delivery and timeline."));
  for (const { id, type, props } of timeline?.scenes ?? []) {
    const asset = timeline.assets?.[props?.asset];
    if (type === "media" && props?.muted === false && asset?.kind === "video" && !(asset.seq && asset.frames)) {
      technical.push({ ...uncovered("audio-asset-inventory", { scene: id },
        "Unmuted embedded media audio is not tracked in the audio manifest."),
      evidence: [{ assetId: props.asset, path: asset.src }] });
    }
  }
  for (const [id, inputs, detector] of [
    ["dialogue-dominance", speechWindows, dialogueDominance],
    ["shot-reference", shotBindings, boundShot],
    ["spoken-pronunciation", spokenPronunciations, spokenPronunciation],
  ]) {
    if (!inputs.length) technical.push(detector({ scope }));
    else for (const input of inputs) {
      technical.push(subjectMatches && compatibleScope(input.scope) ? detector(input) :
        uncovered(id, scope, "Need a verified delivery and evidence scoped to that cut."));
    }
  }
  technical.push(uncovered("narration-naturalness", scope, "Pronunciation transcription cannot judge vocal naturalness; verify by listening or blind review."));
  technical.push(uncovered("narration-emotion", scope, "Pronunciation transcription cannot judge emotional tone or expressiveness; verify by listening or blind review."));

  const topics = [...Object.keys(dimensions), ...hardGates.map((id) => `hard:${id}`), "dialogue-intelligibility", "shot-claim-support"];
  const human = [];
  for (const { id, reviewer, scope: at, evidence, status = "observed" } of observations) {
    if (!topics.includes(id) || !present(reviewer) || !compatibleScope(at) || !present(evidence) ||
        (id.startsWith("hard:") ? !["pass", "fail"].includes(status) : status !== "observed")) {
      throw new UserError("A human observation needs a known topic, reviewer, valid scope, evidence and applicable status.");
    }
    human.push({ id, reviewer, scope: at, evidence: [{ note: evidence }], status, coverage: "viewer-reported" });
  }
  for (const id of topics) if (!human.some((entry) => entry.id === id)) human.push(uncovered(id, scope, "No viewer observation supplied."));
  return { schemaVersion: 1, scope, subject: { videoSha256: videoSha256 ?? null, timelineSha256: timelineSha256 ?? null, matches: subjectMatches },
    timeline: timeline ? { fps: timeline.fps, width: timeline.width, height: timeline.height, scenes: (timeline.scenes ?? []).map(
      ({ id, start, duration, from, durationInFrames }) => ({ id, start, duration, from, durationInFrames })) } : null,
    probe: subjectMatches ? review.probe ?? null : null,
    audio: { measurements: subjectMatches ? review.loudness ?? null : null, manifestMatchesTimeline: hasTrace,
      manifestMatchesDelivery: matchesAudioSnapshot },
    usedAssets: inventory, technical, human };
}
