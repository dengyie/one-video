import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chapterTime, chapterList, creditsText, buildPublishKit, posterTime } from "../cli/lib/publish/kit.mjs";
import { mkdtempSync, mkdirSync, writeFileSync, linkSync, copyFileSync, readFileSync, rmSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mainVersion, publishedVersion } from "../cli/lib/publish/renders.mjs";
import { readQcBounds, writeQcBounds } from "../cli/lib/core/qc-bounds.mjs";
import { fileSha256 } from "../cli/lib/core/content-hash.mjs";
import { srtTime, toSrt, toVtt } from "../cli/lib/captions/index.mjs";
import { compileTimeline } from "../cli/lib/timeline/index.mjs";
import { loadCatalog, entryPath } from "../cli/lib/library/catalog.mjs";
import { createSfxCuePlan } from "../cli/lib/timeline/sfx.mjs";
import { ROOT, example } from "./helpers.mjs";

test("srtTime / chapterTime formatting", () => {
  assert.equal(srtTime(3723.0456), "01:02:03,046");
  assert.equal(chapterTime(71.9), "01:11");
  assert.equal(chapterTime(3725), "1:02:05");
});

test("toSrt and toVtt", () => {
  const caps = [{ start: 0.2, end: 1.5, text: "你好" }];
  assert.equal(toSrt(caps), "1\n00:00:00,200 --> 00:00:01,500\n你好\n");
  assert.ok(toVtt(caps).startsWith("WEBVTT\n\n00:00:00.200 --> 00:00:01.500"));
});

test("chapterList adds 0:00, drops chapters under 10s and warns", () => {
  const { chapters, warnings } = chapterList([{ title: "A", start: 5 }, { title: "B", start: 30 }, { title: "C", start: 33 }], 60);
  assert.deepEqual(chapters.map((c) => c.title), ["开场", "B"]);
  assert.ok(warnings.some((w) => /≥3/.test(w)));
  assert.ok(warnings.some((w) => /shorter than 10s/.test(w)));
});

test("creditsText lists sources without URLs and the music credit", () => {
  const text = creditsText({ assets: {}, music: { credit: "OneVideo 程序化合成" } }, { facts: [{ source: { publisher: "Reuters", title: "定价", date: "2026-06-11" } }] });
  assert.equal(text, "数据来源：\n- Reuters · 定价 · 2026-06-11\n背景音乐：OneVideo 程序化合成");
  assert.equal(creditsText({ assets: {}, music: { credit: null } }, null), "");
});

test("publish credits the audible CC BY effect by actual file hash, once per effect", (t) => {
  const { root } = example({ media: [] });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const catalog = loadCatalog();
  const byId = (id) => catalog.entries.find((entry) => entry.id === id);
  const quendel = byId("crowd-07");
  assert.equal(quendel.provenance.license, "CC BY 4.0");
  mkdirSync(join(root, "public/sfx"));
  copyFileSync(entryPath(quendel), join(root, "public/sfx/crowd.wav"));
  copyFileSync(entryPath(byId("ding-01")), join(root, "public/sfx/crowd-08.wav"));
  copyFileSync(entryPath(byId("page-flip-09")), join(root, "public/sfx/page-flip-09.wav"));
  const plan = createSfxCuePlan({}, 30);
  plan.scene({ sfx: [
    { sound: "crowd" }, { sound: "crowd", at: 1 }, { sound: "crowd-08" }, { sound: "page-flip-09", volume: 0 },
  ] }, [], 2, 0, []);
  const sfx = plan.resolve([], { root, catalog, errors: [] });
  const kit = buildPublishKit({ timeline: { sfx, captions: { items: [] } }, config: {}, script: {} });
  const description = kit.files["description.txt"];
  assert.match(description, /音效来源：\n- crowd-07 · Gregor Quendel/);
  assert.match(description, /opengameart\.org\/content\/free-crowd-cheering-sounds.*creativecommons\.org\/licenses\/by\/4\.0\//);
  assert.equal(description.match(/crowd-07/g).length, 1);
  assert.doesNotMatch(description, /crowd-08|page-flip-09/);
  quendel.provenance.license = "CC-BY-4.0";
  const spdx = creditsText({ sfx: plan.resolve([], { root, catalog, errors: [] }) }, null);
  assert.match(spdx, /crowd-07 · Gregor Quendel.*CC-BY-4\.0 https:\/\/creativecommons\.org\/licenses\/by\/4\.0\//);
});

test("AI-generated assets stay out of the description; the kit notes the platform tag instead", () => {
  const tl = { assets: { pad: { credit: "Pad · NASA · PD" }, ai: { credit: null, generated: true } }, captions: { items: [] }, chapters: [], duration: 10 };
  assert.equal(creditsText(tl, null), "素材来源：\n- Pad · NASA · PD");
  const kit = buildPublishKit({ timeline: tl, research: null, config: {}, script: {} });
  assert.doesNotMatch(kit.files["description.txt"], /AI/);
  assert.ok(kit.publish.warnings.some((w) => /1 AI-generated asset\(s\) in the cut \(ai\)/.test(w)));
});

test("buildPublishKit on the SpaceX example", () => {
  const ex = example();
  const { timeline } = compileTimeline({ ...ex, assets: null });
  const kit = buildPublishKit({ timeline, research: ex.research, config: ex.config, script: ex.script });
  assert.deepEqual(Object.keys(kit.files).sort(), ["captions.srt", "captions.vtt", "chapters.txt", "description.txt"]);
  const d = kit.files["description.txt"];
  assert.match(d, /章节：\n00:00 /);
  assert.match(d, /Reuters · SpaceX IPO 定价报道 · 2026-06-11/);
  assert.match(d, /https:\/\/www\.nasdaq\.com\//);
  assert.equal(kit.files["captions.srt"].split("-->").length - 1, timeline.captions.items.length);
});

test("the poster frame: into the second chapter, else a fifth of the way, never past the end", () => {
  assert.equal(posterTime({ chapters: [{ start: 0 }, { start: 40.967 }], duration: 70 }), 44.967);
  assert.equal(posterTime({ chapters: [{ start: 0 }], duration: 50 }), 10);
  assert.equal(posterTime({ chapters: [{ start: 0 }, { start: 9 }], duration: 11 }), 10.5);
});

test("mainVersion names the version file the main cut is, linked or copied", () => {
  const root = mkdtempSync(join(tmpdir(), "ov-main-"));
  mkdirSync(join(root, "out/versions"), { recursive: true });
  for (const v of [1, 2]) writeFileSync(join(root, `out/versions/v${v}.mp4`), `video ${v}`.repeat(v));
  const renders = [1, 2].map((v) => ({ v, file: `out/versions/v${v}.mp4`, alias: "out/demo.mp4" }));
  writeFileSync(join(root, "out/renders.json"), JSON.stringify({ renders }));
  const project = { root, paths: { out: join(root, "out") }, config: { name: "demo" } };
  const main = join(root, "out/demo.mp4");
  assert.equal(mainVersion(project, main), null);
  linkSync(join(root, "out/versions/v1.mp4"), main);
  assert.equal(mainVersion(project, main), "out/versions/v1.mp4");
  copyFileSync(join(root, "out/versions/v2.mp4"), join(root, "copy.mp4"));
  writeFileSync(join(root, "out/renders.json"), JSON.stringify({ renders }));
  const m2 = join(root, "out/demo2.mp4");
  copyFileSync(join(root, "out/versions/v2.mp4"), m2);
  writeFileSync(join(root, "out/renders.json"), JSON.stringify({ renders: renders.map((r) => ({ ...r, alias: "out/demo2.mp4" })) }));
  assert.equal(mainVersion(project, m2), "out/versions/v2.mp4");
});

test("publishing a cut rendered before versioning adopts it as a version the main file points at", () => {
  const root = mkdtempSync(join(tmpdir(), "ov-legacy-"));
  mkdirSync(join(root, "out"), { recursive: true });
  const project = { root, paths: { out: join(root, "out") }, config: { name: "demo" } };
  const main = join(root, "out/demo.mp4");
  writeFileSync(main, "old cut");
  assert.equal(publishedVersion(project, main), "out/versions/v1.mp4");
  assert.equal(readFileSync(main, "utf8"), "old cut");
  assert.equal(statSync(main).ino, statSync(join(root, "out/versions/v1.mp4")).ino);
  assert.equal(publishedVersion(project, main), "out/versions/v1.mp4"); // nothing adopted twice
  const log = JSON.parse(readFileSync(join(root, "out/renders.json"), "utf8")).renders;
  assert.equal(log.length, 1);
  assert.equal(log[0].alias, "out/demo.mp4");
  assert.ok(log[0].legacy);
});

test("publishing an unlogged cut preserves the main cut's QC bounds on both paths", () => {
  const root = mkdtempSync(join(tmpdir(), "ov-legacy-bounds-"));
  const out = join(root, "out"), main = join(out, "demo.mp4");
  mkdirSync(out);
  const project = { root, paths: { out }, config: { name: "demo" } };
  const bounds = { step: 15, samples: [[[0.25, 0.8, 0.75, 0.9]]] };
  writeFileSync(main, "unlogged cut");
  writeQcBounds(main, bounds);
  const published = publishedVersion(project, main);
  assert.equal(published, "out/versions/v1.mp4");
  assert.deepEqual(readQcBounds(join(root, published)), bounds);
  assert.deepEqual(readQcBounds(main), bounds);
});

test("publish enforces per-aspect review sign-off, rejects stale/tampered variants, and binds --web-only bytes", (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-pub-gate-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "plan"), { recursive: true });
  mkdirSync(join(root, "out", "versions"), { recursive: true });
  const cli = join(ROOT, "cli", "onevideo.mjs");
  const runCli = (args) => {
    try {
      const stdout = execFileSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      return { ok: true, stdout, stderr: "" };
    } catch (e) {
      return { ok: false, stdout: e.stdout ?? "", stderr: e.stderr ?? "" };
    }
  };
  const writeJson = (rel, val) => writeFileSync(join(root, rel), JSON.stringify(val, null, 2));
  const config = { name: "demo", title: "Demo", pipeline: "documentary", aspect: "16:9", style: "paper-documentary" };
  writeJson("onevideo.json", config);
  writeJson("plan/script.json", { title: "Demo", summary: "Summary", scenes: [{ id: "s1", narration: "你好世界。" }] });
  const mainTl = { title: "Demo", aspect: "16:9", width: 1920, height: 1080, fps: 30, duration: 2, totalFrames: 60, scenes: [], chapters: [], assets: {}, captions: { items: [{ start: 0, end: 2, text: "横版字幕一整行" }] } };
  const portTl = { title: "Demo", aspect: "9:16", width: 1080, height: 1920, fps: 30, duration: 2, totalFrames: 60, scenes: [], chapters: [], assets: {}, captions: { items: [{ start: 0, end: 1, text: "竖版字幕" }, { start: 1, end: 2, text: "分两行" }] } };
  writeJson("plan/timeline.json", mainTl);
  writeJson("plan/timeline.9x16.json", portTl);
  writeFileSync(join(root, "out", "versions", "v1.mp4"), "main-cut-bytes");
  linkSync(join(root, "out", "versions", "v1.mp4"), join(root, "out", "demo.mp4"));
  writeJson("out/renders.json", { renders: [{ v: 1, file: "out/versions/v1.mp4", alias: "out/demo.mp4", at: "2026-12-08T00:00:00.000Z" }] });
  const mainSha = fileSha256(join(root, "out", "demo.mp4"));
  const mainTlSha = fileSha256(join(root, "plan", "timeline.json"));
  writeJson("plan/review.json", {
    verdict: "pass",
    subject: { video: "out/demo.mp4", version: "out/versions/v1.mp4", sha256: mainSha, timeline: mainTlSha },
    evidence: { timelineMatches: true },
  });

  // Main review unapproved -> blocked.
  let res = runCli(["publish", "--no-web", "--no-archive"]);
  assert.equal(res.ok, false);
  assert.match(res.stderr, /review stage is awaiting-approval/);

  assert.equal(runCli(["approve", "review"]).ok, true);

  // Requesting missing 9:16 -> blocked (never auto-rendered unreviewed).
  res = runCli(["publish", "--formats", "9:16", "--no-web", "--no-archive"]);
  assert.equal(res.ok, false);
  assert.match(res.stderr, /9:16 variant is missing/);

  // Present 9:16 without QC review -> blocked even without --formats.
  writeFileSync(join(root, "out", "demo.9x16.mp4"), "portrait-cut-bytes");
  res = runCli(["publish", "--no-web", "--no-archive"]);
  assert.equal(res.ok, false);
  assert.match(res.stderr, /9:16 variant cannot be published \(pending\)/);

  // Failing 9:16 QC -> blocked.
  const portSha = fileSha256(join(root, "out", "demo.9x16.mp4"));
  const portTlSha = fileSha256(join(root, "plan", "timeline.9x16.json"));
  const writePortReview = (verdict = "pass") => writeJson("plan/review.9x16.json", {
    verdict,
    subject: { aspect: "9:16", video: "out/demo.9x16.mp4", sha256: portSha, timeline: portTlSha, mainTimeline: mainTlSha },
    evidence: { timelineMatches: true },
  });
  writePortReview("fail");
  res = runCli(["publish", "--no-web", "--no-archive"]);
  assert.equal(res.ok, false);
  assert.match(res.stderr, /9:16 variant cannot be published \(failed\)/);

  // Passing 9:16 QC but unapproved -> blocked.
  writePortReview("pass");
  res = runCli(["publish", "--no-web", "--no-archive"]);
  assert.equal(res.ok, false);
  assert.match(res.stderr, /9:16 variant cannot be published \(awaiting-approval\)/);

  // Bare or empty --aspect must be rejected instead of falling through to the main cut.
  res = runCli(["approve", "review", "--aspect"]);
  assert.equal(res.ok, false);
  assert.match(res.stderr, /--aspect requires a value/);
  res = runCli(["approve", "review", "--aspect="]);
  assert.equal(res.ok, false);
  assert.match(res.stderr, /--aspect requires a value/);
  res = runCli(["qc", "--aspect"]);
  assert.equal(res.ok, false);
  assert.match(res.stderr, /--aspect requires a value/);

  // Approve 9:16 review -> publish succeeds with independent captions and hashes.
  assert.equal(runCli(["approve", "review", "--aspect", "9:16", "--note", "checked"]).ok, true);
  res = runCli(["publish", "--no-web", "--no-archive"]);
  assert.equal(res.ok, true, res.stderr);
  const pub = JSON.parse(readFileSync(join(root, "plan", "publish.json"), "utf8"));
  assert.equal(pub.videoSha256, mainSha);
  assert.equal(pub.formats.length, 1);
  assert.equal(pub.formats[0].aspect, "9:16");
  assert.equal(pub.formats[0].sha256, portSha);
  assert.equal(pub.formats[0].timelineSha256, portTlSha);
  assert.equal(pub.formats[0].review, "plan/review.9x16.json");
  assert.match(readFileSync(join(root, "out", "publish", "captions.srt"), "utf8"), /横版字幕一整行/);
  assert.match(readFileSync(join(root, "out", "publish", "captions.9x16.srt"), "utf8"), /竖版字幕[\s\S]*分两行/);

  const captionPath = (file) => join(root, "out", "publish", file);
  const assFiles = ["captions.ass", "captions.9x16.ass"];
  const legacyFiles = ["captions.srt", "captions.vtt", "captions.9x16.srt", "captions.9x16.vtt"];
  const legacyBytes = legacyFiles.map((file) => readFileSync(captionPath(file)));
  assert.ok(assFiles.every((file) => !existsSync(captionPath(file))));
  assert.equal(pub.ass, undefined);
  assert.equal(pub.formats[0].ass, undefined);
  writeJson("onevideo.json", { ...config, publish: { exportAss: true } });
  res = runCli(["publish", "--no-web", "--no-archive"]);
  assert.equal(res.ok, true, res.stderr);
  const styledPub = JSON.parse(readFileSync(join(root, "plan", "publish.json"), "utf8"));
  assert.equal(styledPub.ass.source.file, assFiles[0]);
  assert.equal(styledPub.formats[0].ass.source.file, assFiles[1]);
  assert.deepEqual(styledPub.ass.playRes, { width: 1920, height: 1080 });
  assert.deepEqual(styledPub.formats[0].ass.playRes, { width: 1080, height: 1920 });
  assert.match(readFileSync(captionPath(assFiles[0]), "utf8"), /横版字幕一整行/);
  assert.match(readFileSync(captionPath(assFiles[1]), "utf8"), /竖版字幕[\s\S]*分两行/);
  assert.deepEqual(legacyFiles.map((file) => readFileSync(captionPath(file))), legacyBytes);
  writeJson("onevideo.json", { ...config, publish: { exportAss: false } });
  res = runCli(["publish", "--no-web", "--no-archive"]);
  assert.equal(res.ok, true, res.stderr);
  assert.ok(assFiles.every((file) => !existsSync(captionPath(file))));
  assert.deepEqual(legacyFiles.map((file) => readFileSync(captionPath(file))), legacyBytes);

  // Tampering 9:16 captions/timeline -> blocked.
  writeJson("plan/timeline.9x16.json", { ...portTl, captions: { items: [{ start: 0, end: 2, text: "错切版字幕" }] } });
  res = runCli(["publish", "--no-web", "--no-archive"]);
  assert.equal(res.ok, false);
  assert.match(res.stderr, /timeline\.9x16\.json changed/);
  writeJson("plan/timeline.9x16.json", portTl);

  // Tampering 9:16 MP4 bytes -> blocked.
  writeFileSync(join(root, "out", "demo.9x16.mp4"), "portrait-tampered");
  res = runCli(["publish", "--no-web", "--no-archive"]);
  assert.equal(res.ok, false);
  assert.match(res.stderr, /bytes changed/);

  // --web-only rejects tampered main bytes and legacy publish.json without videoSha256.
  writeFileSync(join(root, "out", "versions", "v1.mp4"), "tampered-main");
  res = runCli(["publish", "--web-only", "--no-archive"]);
  assert.equal(res.ok, false);
  assert.match(res.stderr, /no longer matches the QC-approved bytes/);

  writeFileSync(join(root, "out", "versions", "v1.mp4"), "main-cut-bytes");
  const { videoSha256: _drop, ...legacyPub } = pub;
  writeJson("plan/publish.json", legacyPub);
  res = runCli(["publish", "--web-only", "--no-archive"]);
  assert.equal(res.ok, false);
  assert.match(res.stderr, /lacks a verified hash/);
});
