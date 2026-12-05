import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { captionGate } from "../cli/lib/captions/gate.mjs";
import { boundShot, dialogueDominance, scoped, spokenPronunciation } from "../cli/lib/review/benchmark-checks.mjs";
import { assetsGate, numbersGate } from "../cli/lib/review/gates-plan.mjs";
import { analyzeFrames, QC_DEFAULTS, runQc } from "../cli/lib/vision/qc.mjs";

const { cases } = JSON.parse(readFileSync(new URL("../benchmarks/known-bad.json", import.meta.url)));
const scene = { scene: "claim" };
const planFindings = (issues) => issues.map(({ gate, level, msg }) => ({ id: gate, status: level, detail: msg }));

test("every labeled hard error has its expected detection or an explicit coverage gap", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ov-benchmark-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const video = join(dir, "bad.mp4"), noAudio = join(dir, "no-audio.mp4"), noVideo = join(dir, "no-video.mp4");
  const ffmpeg = (...args) => execFileSync("ffmpeg", ["-v", "error", "-nostdin", ...args]);
  ffmpeg("-f", "lavfi", "-i", "color=c=white:s=64x36:r=8:d=4",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=4",
    "-vf", "drawbox=color=black:t=fill:enable='gte(t,1)*lt(t,2.5)'",
    "-af", "volume=0.2,volume=0:enable='gte(t,1)*lt(t,2.5)'",
    "-c:v", "libx264", "-threads", "1", "-c:a", "aac", video);
  ffmpeg("-i", video, "-c:v", "copy", "-an", noAudio);
  ffmpeg("-i", video, "-c:a", "copy", "-vn", noVideo);

  const line = { start: 1, end: 2.5 };
  const shot = { id: "claim", type: "footage", start: 0, duration: 4, from: 0, durationInFrames: 32, lines: [line] };
  const wrongTimeline = { width: 36, height: 64, fps: 10, duration: 5, scenes: [shot] };
  const bounds = { step: 4, samples: Array.from({ length: 8 }, () => []) };
  const report = await runQc({ video, timeline: wrongTimeline, bounds, outDir: join(dir, "qc") });
  const silentReport = await runQc({ video: noAudio, timeline: { width: 64, height: 36, fps: 8, duration: 4, scenes: [] },
    bounds, outDir: join(dir, "qc-no-audio") });
  const noPictureReport = await runQc({ video: noVideo, timeline: wrongTimeline, bounds, outDir: join(dir, "qc-no-video") });
  assert.ok(!noPictureReport.checks.some(({ id }) => id === "black-frames"));

  const frames = Array.from({ length: 24 }, (_, i) => {
    const picture = Buffer.alloc(64 * 36, 85);
    picture.fill(i % 3 * 100, 0, 64 * 3);
    return picture;
  });
  const overlay = frames.map(() => [[0, 0, 1, 3 / 36]]);
  const freeze = analyzeFrames(frames, 2, QC_DEFAULTS, overlay);
  assert.deepEqual(analyzeFrames(frames, 2).frozen, []);

  const facts = { facts: [{ id: "price", claim: "价格是120美元", source: { title: "Synthetic benchmark truth" } }] };
  const numberFindings = (narration) => planFindings(numbersGate({ scenes: [{ id: "claim", narration }] }, facts));
  const shotEvidence = { scope: scene, expected: "price-chart", observed: "unrelated-rocket", source: "synthetic shot observation" };
  const audioEvidence = { scope: { fromSec: 1, toSec: 2 }, voiceRmsDbfs: -30, backingRmsDbfs: -12,
    source: "synthetic post-gain window measurements" };
  const spokenEvidence = { scope: scene, expectedText: "价格是120美元", transcript: "价格是一百二十元",
    source: "synthetic delivered narration transcript" };
  const fixtures = {
    unit: { detector: "numbersGate", findings: numberFindings("价格是120元") },
    "bad-delivery": { detector: "runQc", findings: report.checks },
    "no-audio": { detector: "runQc", findings: silentReport.checks },
    "no-video": { detector: "runQc", findings: noPictureReport.checks },
    "overlay-freeze": { detector: "analyzeFrames", findings: freeze.frozen.map(([fromSec, toSec]) =>
      ({ id: "frozen", status: "detected", scope: { fromSec, toSec } })) },
    "masked-dialogue": { detector: "dialogueDominance", findings: [dialogueDominance(audioEvidence)] },
    "swapped-shot": { detector: "boundShot", findings: [boundShot(shotEvidence)] },
    "spoken-wrong-unit": { detector: "spokenPronunciation", findings: [spokenPronunciation(spokenEvidence)] },
    "wide-caption": { detector: "captionGate", findings: planFindings(captionGate({ scenes: [
      { id: "claim", lines: ["这个字幕故意超过了竖屏字幕允许的宽度"] },
    ] }, { aspect: "9:16" })) },
    unlicensed: { detector: "assetsGate", findings: planFindings(assetsGate({ items: [{ id: "shot", file: "synthetic.png" }] })) },
  };
  assert.deepEqual(numberFindings("价格是120美元"), []);
  assert.equal(boundShot({ ...shotEvidence, observed: shotEvidence.expected }).status, "pass");
  assert.equal(dialogueDominance({ ...audioEvidence, backingRmsDbfs: -34 }).status, "pass");
  const spokenPass = spokenPronunciation({ ...spokenEvidence, transcript: "价格是一百二十美元" });
  assert.equal(spokenPass.status, "pass");
  assert.deepEqual(
    spokenPass.evidence[0].notCovered.filter((a) => ["naturalness", "emotion"].includes(a.id)).map((a) => a.status),
    ["not_covered", "not_covered"],
  );
  assert.equal(new Set(cases.map(({ id }) => id)).size, cases.length);
  const exercised = new Set();
  for (const entry of cases) await t.test(`${entry.id}: ${entry.coverage === "required" ? "caught" : entry.coverage}`, () => {
    assert.ok(entry.label && scoped(entry.scope));
    if (entry.coverage === "not_covered") {
      assert.ok(entry.reason?.trim());
      assert.equal(entry.detector, undefined);
      return;
    }
    assert.equal(entry.coverage, "required");
    const fixture = fixtures[entry.fixture];
    assert.ok(fixture, "missing fixture");
    assert.equal(fixture.detector, entry.detector);
    const finding = fixture.findings.find(({ id, status }) => id === entry.finding && status === entry.severity);
    assert.ok(finding, JSON.stringify(fixture.findings));
    if (finding.scope) assert.deepEqual(finding.scope, entry.scope);
    if (entry.id === "black-frames") assert.equal(finding.detail, "1.0–2.5s");
    if (entry.id === "missing-sentence") assert.match(finding.detail, /1\.0–2\.5s/);
    if (entry.id === "wrong-unit") assert.match(finding.detail, /120元/);
    if (entry.id === "audible-wrong-unit") assert.match(finding.detail, /美元/);
    exercised.add(entry.fixture);
  });
  assert.deepEqual([...exercised].sort(), Object.keys(fixtures).sort());
});
