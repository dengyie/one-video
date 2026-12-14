import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync, utimesSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ARCHIVE, Drive, archiveFiles, archiveProject, driveConfig, forgetArchivedFiles, loadArchive, prunable, restoreProject } from "../cli/lib/archive/index.mjs";
import { readAssetLut } from "../cli/lib/assets/lut.mjs";
import { writeWav } from "../cli/lib/audio/wav.mjs";
import { importCaptions } from "../cli/lib/captions/import.mjs";
import { timingVoice } from "../cli/lib/voice/tts.mjs";
import { upstreamMaterialsIssue } from "../cli/lib/core/upstream-state.mjs";
import { fixtureMaterials } from "./helpers.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");

// An in-memory drive with the client's surface; `corrupt` flips what is read back.
function fakeDrive({ corrupt = new Set() } = {}) {
  const store = new Map();
  return {
    cfg: { root: "/onevideo" },
    store,
    async put(remote, file) { store.set(remote, readFileSync(file)); },
    async readJson(remote) { return store.has(remote) ? JSON.parse(store.get(remote)) : null; },
    async download(remote, sink) {
      if (!store.has(remote)) throw new Error(`drive /fs/get: object not found ${remote}`);
      let buf = store.get(remote);
      if (corrupt.has(remote)) buf = Buffer.concat([buf, Buffer.from("x")]);
      if (sink) await new Promise((res, rej) => sink.end(buf, (e) => (e ? rej(e) : res())));
      return { sha256: sha(buf), size: buf.length };
    },
  };
}

function project() {
  const root = mkdtempSync(join(tmpdir(), "ov-arch-"));
  const w = (rel, body) => { mkdirSync(join(root, rel, ".."), { recursive: true }); writeFileSync(join(root, rel), body); };
  w("onevideo.json", '{"name":"demo"}');
  w("plan/script.json", "{}");
  for (const v of [1, 2, 3]) w(`out/versions/v${v}.mp4`, `video ${v}`);
  w("out/demo.mp4", "video 3");
  w("out/demo.9x16.mp4", "tall");
  w("out/publish/captions.srt", "1");
  w("out/qc/sheet-01.jpg", "derived");
  w("public/assets/a.jpg", "photo");
  w("public/assets/clip.frames/0001.jpg", "frame");
  w("public/audio/hook.wav", "voice");
  w("public/sfx/boom.wav", "licensed");
  w("public/music/bed.mp3", "licensed");
  return { root, config: { name: "demo" }, w };
}

test("archive keeps the audio manifest and a variant's bound sidecar without including local sound", (t) => {
  const p = project();
  t.after(() => rmSync(p.root, { recursive: true, force: true }));
  p.w("plan/audio/main-9x16.json", "{}");
  p.w("plan/audio/snapshots/hash.json", "{}");
  p.w("out/demo.9x16.mp4.qc-bounds.json", "{}");
  p.w("out/demo.4x5.mp4.qc-bounds.json", "{}");
  p.w(`public/audio/lines/transcript-${"a".repeat(64)}.json`, "{}");
  p.w(`public/audio/lines/.asr/transcript-${"a".repeat(64)}.json`, "{}");
  p.w("public/audio/lines/narration.wav", "voice");
  const files = archiveFiles(p.root, { name: "demo" });
  assert.ok(files.includes("plan/audio/main-9x16.json"));
  assert.ok(files.includes("plan/audio/snapshots/hash.json"));
  assert.ok(files.includes("out/demo.9x16.mp4.qc-bounds.json"));
  assert.ok(!files.includes("out/demo.4x5.mp4.qc-bounds.json"));
  assert.ok(!files.some((f) => /^public\/(sfx|music)\//.test(f)));
  assert.ok(files.includes("public/audio/lines/narration.wav"));
  assert.ok(!files.some((f) => /transcript-[a-f0-9]{64}\.json$/.test(f)));
});

test("archiveFiles: lasting files only — no frames, QC, library sound, or the main link", () => {
  const p = project();
  const lib = mkdtempSync(join(tmpdir(), "ov-lib-"));
  writeFileSync(join(lib, "s.wav"), "sonniss");
  symlinkSync(join(lib, "s.wav"), join(p.root, "public/assets/s.wav"));
  assert.deepEqual(archiveFiles(p.root, { name: "demo", library: lib }), [
    "onevideo.json", "out/demo.9x16.mp4", "out/publish/captions.srt", "out/versions/v1.mp4", "out/versions/v2.mp4", "out/versions/v3.mp4",
    "plan/script.json", "public/assets/a.jpg", "public/audio/hook.wav",
  ]);
  assert.deepEqual(prunable(["out/versions/v10.mp4", "out/versions/v9.mp4", "out/versions/v2.mp4", "plan/x.json"], 2), ["out/versions/v2.mp4"]);
  assert.deepEqual(prunable(["out/versions/v1.mp4", "out/versions/v1.with-overlays.mp4", "out/versions/v2.mp4"], 1),
    ["out/versions/v1.mp4", "out/versions/v1.with-overlays.mp4"]);
  // Drafts and partial renders are counted apart from full renders.
  assert.deepEqual(prunable(["out/versions/v1.mp4", "out/versions/v2-draft.mp4", "out/versions/v3-draft.mp4", "out/versions/v4-draft.mp4", "out/versions/v5-part.mp4", "out/versions/v6.mp4"], 2), ["out/versions/v2-draft.mp4"]);
});

test("restore retains project-relative voice references but not local-only sound", async (t) => {
  const p = project();
  const outside = mkdtempSync(join(tmpdir(), "ov-voice-external-"));
  const root = mkdtempSync(join(tmpdir(), "ov-voice-restore-"));
  for (const dir of [p.root, outside, root]) t.after(() => rmSync(dir, { recursive: true, force: true }));
  p.config.tts = { provider: "qwen3-tts-local", ref: "voice.wav", refText: "参考音色",
    fallbacks: ["public/audio/backup.wav", "voices/alternate.wav", "external.wav",
      "public/music/ref.wav", "public/sfx/ref.wav", "music-alias.wav", "public/assets/music-alias.wav"].map((ref) => ({ provider: "qwen3-tts-local", ref })) };
  p.w("onevideo.json", JSON.stringify(p.config));
  const wav = { samples: new Int16Array(240), channels: 1, sampleRate: 24000 };
  mkdirSync(join(p.root, "voices"));
  for (const ref of ["voice.wav", "public/audio/backup.wav", "voices/alternate.wav", "public/music/ref.wav", "public/sfx/ref.wav"]) writeWav(join(p.root, ref), wav);
  writeWav(join(outside, "voice.wav"), wav);
  symlinkSync(join(outside, "voice.wav"), join(p.root, "external.wav"));
  symlinkSync(join(p.root, "public/music/ref.wav"), join(p.root, "music-alias.wav"));
  symlinkSync(join(p.root, "public/music/ref.wav"), join(p.root, "public/assets/music-alias.wav"));
  const before = timingVoice(p.config, null, p.root);
  const d = fakeDrive();
  const { uploaded } = await archiveProject(p, { drive: d });
  assert.deepEqual(uploaded.filter((path) => /voice\.wav|ref\.wav|alternate\.wav|backup\.wav|external\.wav|alias\.wav/.test(path)),
    ["public/audio/backup.wav", "voice.wav", "voices/alternate.wav"]);
  await restoreProject({ root, name: "demo", drive: d });
  assert.equal(timingVoice(p.config, null, root).referenceSha256, before.referenceSha256);
  assert.equal(archiveFiles(root).filter((path) => path === "public/audio/backup.wav").length, 1);
  assert.equal(existsSync(join(root, "external.wav")), false);
});

test("full restore retains the root-level external caption source", async (t) => {
  const p = project();
  const root = mkdtempSync(join(tmpdir(), "ov-captions-restore-"));
  for (const dir of [p.root, root]) t.after(() => rmSync(dir, { recursive: true, force: true }));
  const external = { file: "source.srt", offsetMs: 250 };
  p.config.captions = { external };
  p.w("onevideo.json", JSON.stringify(p.config));
  p.w(external.file, "1\n00:00:00,100 --> 00:00:01,000\nFirst line\n");
  const scenes = [{ id: "cut", from: 0, durationInFrames: 60 }];
  const before = importCaptions(external, scenes, { root: p.root, fps: 30 });
  const drive = fakeDrive();
  const { uploaded } = await archiveProject(p, { drive });
  assert.ok(uploaded.includes(external.file));
  await restoreProject({ root, name: "demo", drive });
  assert.deepEqual(importCaptions(external, scenes, { root, fps: 30 }), before);
});

test("full restore retains the material manifest without requiring unused local references", async (t) => {
  const p = project();
  const root = mkdtempSync(join(tmpdir(), "ov-materials-restore-"));
  for (const dir of [p.root, root]) t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manifest = fixtureMaterials();
  const localPath = "materials/reference.png";
  manifest.sources[0].localPath = localPath;
  p.w("plan/materials.json", JSON.stringify(manifest));
  p.w(localPath, "Local research reference only");
  assert.equal(upstreamMaterialsIssue(p), null);
  const drive = fakeDrive();
  await archiveProject(p, { drive });
  const { restored } = await restoreProject({ root, name: "demo", drive });
  assert.ok(restored.includes("plan/materials.json"));
  assert.equal(existsSync(join(root, localPath)), false);
  assert.equal(upstreamMaterialsIssue({ root }), null);
});

test("full restore makes the exact referenced LUT available for timeline recompilation", async (t) => {
  const p = project();
  const root = mkdtempSync(join(tmpdir(), "ov-lut-restore-"));
  const outside = mkdtempSync(join(tmpdir(), "ov-lut-external-"));
  for (const dir of [p.root, root, outside]) t.after(() => rmSync(dir, { recursive: true, force: true }));
  const spec = (file) => ({ file, license: "project-owned", source: "test fixture" });
  const cube = "LUT_3D_SIZE 2\n" + "0.1 0.5 0.9\n".repeat(8);
  const file = "luts/looks/shot.cube";
  p.w(`public/${file}`, cube);
  p.w("public/luts/unused.cube", cube);
  p.w("public/not-a-lut.cube", cube);
  writeFileSync(join(outside, "external.cube"), cube);
  symlinkSync(join(outside, "external.cube"), join(p.root, "public/luts/external.cube"));
  p.w("plan/assets.json", JSON.stringify({ items: [
    { id: "shot", kind: "image", file: "assets/a.jpg", lut: spec(file) },
    { id: "second", lut: spec(file) }, { id: "disabled", lut: false },
    { id: "missing", lut: spec("luts/missing.cube") }, { id: "external", lut: spec("luts/external.cube") },
    { id: "traversal", lut: spec("luts/../not-a-lut.cube") },
  ] }));
  const expected = readAssetLut(p.root, spec(file));
  const drive = fakeDrive();
  const { uploaded } = await archiveProject(p, { drive });
  const { restored } = await restoreProject({ root, name: "demo", drive });
  const { items: [asset] } = JSON.parse(readFileSync(join(root, "plan/assets.json"), "utf8"));
  assert.deepEqual(readAssetLut(root, asset.lut), expected);
  for (const paths of [uploaded, restored]) assert.deepEqual(paths.filter((f) => f.endsWith(".cube")), [`public/${file}`]);
});

test("archiveProject with settle leaves files still being written for the next run", async () => {
  const p = project();
  const old = new Date(Date.now() - 3600e3);
  for (const f of archiveFiles(p.root, { name: "demo" })) utimesSync(join(p.root, f), old, old);
  p.w("out/versions/v4.mp4", "rendering");
  const d = fakeDrive();
  const warns = [];
  const r = await archiveProject(p, { drive: d, settle: 600, warn: (m) => warns.push(m) });
  assert.ok(!r.uploaded.includes("out/versions/v4.mp4"));
  assert.equal(r.uploaded.length, 9);
  assert.match(warns.join(), /1 file\(s\) written in the last 600s/);
  assert.deepEqual((await archiveProject(p, { drive: d })).uploaded, ["out/versions/v4.mp4"]);
});

test("archiveProject uploads, verifies by read-back, skips unchanged, prunes old renders; restore brings them back", async () => {
  const p = project();
  const d = fakeDrive();
  const r1 = await archiveProject(p, { drive: d });
  assert.equal(r1.uploaded.length, 9);
  assert.equal(r1.remote, "/onevideo/demo");
  assert.ok(d.store.has("/onevideo/demo/out/versions/v1.mp4"));
  assert.ok(d.store.has(`/onevideo/demo/${ARCHIVE}`));
  assert.equal(loadArchive(p.root).files["public/audio/hook.wav"].sha256, sha(Buffer.from("voice")));

  p.w("plan/script.json", '{"changed":true}');
  const r2 = await archiveProject(p, { drive: d, prune: true, keep: 2 });
  assert.deepEqual(r2.uploaded, ["plan/script.json"]);
  assert.deepEqual(r2.pruned, ["out/versions/v1.mp4"]);
  assert.ok(!existsSync(join(p.root, "out/versions/v1.mp4")));
  assert.equal(loadArchive(p.root).files["out/versions/v1.mp4"].pruned, true);
  assert.deepEqual((await archiveProject(p, { drive: d })).uploaded, []);

  const back = await restoreProject({ root: p.root, name: "demo", drive: d });
  assert.deepEqual(back.restored, ["out/versions/v1.mp4"]);
  assert.equal(readFileSync(join(p.root, "out/versions/v1.mp4"), "utf8"), "video 1");
  assert.equal(loadArchive(p.root).files["out/versions/v1.mp4"].pruned, undefined);
  assert.deepEqual((await archiveProject(p, { drive: d })).uploaded, []);

  // A fresh machine: everything from the drive alone.
  const fresh = mkdtempSync(join(tmpdir(), "ov-fresh-"));
  const all = await restoreProject({ root: fresh, name: "demo", drive: d });
  assert.equal(all.restored.length, 9);
  assert.equal(readFileSync(join(fresh, "public/assets/a.jpg"), "utf8"), "photo");
});

test("archive pruning removes the bundle only for the pruned render", async (t) => {
  const p = project();
  t.after(() => rmSync(p.root, { recursive: true, force: true }));
  for (const v of [1, 2, 3]) p.w(`out/versions/v${v}.mp4.stems/stems.json`, "{}");
  const result = await archiveProject(p, { drive: fakeDrive(), prune: true, keep: 2 });
  assert.deepEqual(result.pruned, ["out/versions/v1.mp4"]);
  assert.equal(existsSync(join(p.root, "out/versions/v1.mp4.stems")), false);
  assert.equal(existsSync(join(p.root, "out/versions/v2.mp4.stems")), true);
  assert.equal(existsSync(join(p.root, "out/versions/v3.mp4.stems")), true);
});

test("retired optional captions stay removed on owner and fresh-machine restores", async (t) => {
  const p = project();
  const fresh = mkdtempSync(join(tmpdir(), "ov-caption-restore-"));
  t.after(() => { for (const root of [p.root, fresh]) rmSync(root, { recursive: true, force: true }); });
  const sidecar = "out/publish/captions.en.vtt";
  p.w(sidecar, "WEBVTT");
  const drive = fakeDrive();
  await archiveProject(p, { drive });
  assert.ok(loadArchive(p.root).files[sidecar]);

  forgetArchivedFiles(p.root, [sidecar]);
  rmSync(join(p.root, sidecar));
  assert.deepEqual((await restoreProject({ root: p.root, name: "demo", only: [sidecar], drive })).restored, []);
  await archiveProject(p, { drive });
  assert.ok(drive.store.has(`/onevideo/demo/${sidecar}`));
  await restoreProject({ root: fresh, name: "demo", drive });
  assert.equal(existsSync(join(fresh, sidecar)), false);
  assert.ok(existsSync(join(fresh, "out/publish/captions.srt")));
});

test("archive stems are opt-in and a stem rejected by the gateway does not stop the archive", async (t) => {
  const p = project();
  t.after(() => rmSync(p.root, { recursive: true, force: true }));
  const version = "out/versions/v1.mp4.stems";
  const variant = "out/demo.9x16.mp4.stems";
  const publish = "out/publish/stems";
  for (const bundle of [version, variant, publish]) {
    p.w(`${bundle}/voice.wav`, "voice");
    p.w(`${bundle}/stems.json`, "{}");
  }
  const d = fakeDrive();
  const put = d.put;
  d.put = async (remote, file) => {
    if (remote.endsWith(`${version}/voice.wav`)) throw Object.assign(new Error("request size cap"), { code: 413 });
    return put(remote, file);
  };
  const warnings = [];
  const normal = await archiveProject(p, { drive: d });
  assert.ok(normal.uploaded.includes("out/publish/captions.srt"));
  assert.ok(!normal.uploaded.some((f) => f.includes("stems")));
  p.w("plan/script.json", '{"changed":true}');
  const selected = await archiveProject(p, { drive: d, stems: true, prune: true, warn: (msg) => warnings.push(msg) });
  assert.deepEqual(selected.uploaded, [`${variant}/voice.wav`, `${publish}/voice.wav`, "plan/script.json",
    `${variant}/stems.json`, `${publish}/stems.json`]);
  assert.match(warnings.join("\n"), /request size cap; kept stem locally/);
  assert.equal(existsSync(join(p.root, `${version}/voice.wav`)), true);
  assert.equal(existsSync(join(p.root, "out/versions/v1.mp4")), true);
  assert.equal(loadArchive(p.root).files[`${version}/stems.json`], undefined);
});

test("restore only installs variants' stems when the recorded SHA-256 matches the restored MP4", async (t) => {
  const p = project();
  const root = mkdtempSync(join(tmpdir(), "ov-stems-restore-"));
  t.after(() => { for (const dir of [p.root, root]) rmSync(dir, { recursive: true, force: true }); });
  const variant = "out/demo.9x16.mp4";
  const other = "out/demo.4x5.mp4";
  p.w(other, "portrait");
  for (const file of [variant, other]) {
    p.w(`${file}.stems/stems.json`, JSON.stringify({ videoSha256: sha(readFileSync(join(p.root, file))) }));
    p.w(`${file}.stems/voice.wav`, "voice");
  }
  const drive = fakeDrive();
  await archiveProject(p, { drive, stems: true });
  p.w(variant, "a new video for a subsequent default archive");
  await archiveProject(p, { drive });
  const warnings = [];
  const result = await restoreProject({ root, name: "demo", drive, warn: (msg) => warnings.push(msg) });
  assert.equal(readFileSync(join(root, variant), "utf8"), "a new video for a subsequent default archive");
  assert.equal(existsSync(join(root, `${variant}.stems`)), false);
  assert.match(warnings.join("\n"), /demo\.9x16\.mp4\.stems: stems do not match the local MP4/);
  assert.ok(result.restored.includes(`${other}.stems/stems.json`));
  assert.equal(readFileSync(join(root, `${other}.stems/voice.wav`), "utf8"), "voice");
});

test("legacy alternate stems are archived and restored only when bound to the matching MP4", async (t) => {
  const p = project();
  const root = mkdtempSync(join(tmpdir(), "ov-legacy-stems-restore-"));
  t.after(() => { for (const dir of [p.root, root]) rmSync(dir, { recursive: true, force: true }); });
  const video = "out/demo.9x16.mp4";
  const stem = "out/stems.9x16/voice.wav";
  const manifest = "out/stems.9x16/stems.json";
  const warnings = [];
  const warn = (msg) => warnings.push(msg);
  p.w(stem, "legacy portrait voice");
  const drive = fakeDrive();
  assert.ok(!(await archiveProject(p, { drive })).uploaded.includes(stem));
  assert.deepEqual((await archiveProject(p, { drive, stems: true, warn })).uploaded, []);
  assert.match(warnings.pop(), /stems\.9x16: stems do not match the local MP4 or cannot be verified/);
  p.w(manifest, JSON.stringify({ videoSha256: sha("tall"), tracks: [{ role: "voice", file: "voice.wav" }] }));
  const composite = "out/demo.9x16.with-overlays.mp4";
  p.w(composite, "portrait with overlays");
  assert.deepEqual((await archiveProject(p, { drive, stems: true })).uploaded, [composite, stem, manifest]);
  rmSync(join(p.root, stem));
  assert.deepEqual((await restoreProject({ root: p.root, name: p.config.name, only: [stem], drive })).restored, [stem]);
  assert.equal(readFileSync(join(p.root, stem), "utf8"), "legacy portrait voice");
  p.w(video, "replacement alternate cut");
  p.w(stem, "changed but stale WAV");
  assert.deepEqual((await archiveProject(p, { drive, stems: true, warn })).uploaded, [video]);
  assert.match(warnings.pop(), /stems\.9x16: stems do not match the local MP4 or cannot be verified/);
  const result = await restoreProject({ root, name: p.config.name, drive, warn });
  assert.ok(result.restored.includes(video));
  assert.equal(readFileSync(join(root, video), "utf8"), "replacement alternate cut");
  assert.ok(!existsSync(join(root, "out/stems.9x16")));
  assert.match(warnings.pop(), /stems\.9x16: stems do not match the local MP4 or cannot be verified/);
});

test("forced restore keeps a newer local cost ledger", async (t) => {
  const p = project();
  t.after(() => rmSync(p.root, { recursive: true, force: true }));
  p.w("plan/costs.json", JSON.stringify({ version: 1, currency: "USD", operations: { old: { status: "completed", chargedUsd: 0.1 } } }));
  const d = fakeDrive();
  await archiveProject(p, { drive: d });
  p.w("plan/costs.json", JSON.stringify({ version: 1, currency: "USD", operations: {
    old: { status: "completed", chargedUsd: 0.1 },
    newer: { status: "uncertain", chargedUsd: 0.8 },
  } }));
  const restored = await restoreProject({ root: p.root, name: "demo", drive: d, force: true });
  assert.ok(!restored.restored.includes("plan/costs.json"));
  assert.deepEqual(JSON.parse(readFileSync(join(p.root, "plan/costs.json"), "utf8")).operations.newer.status, "uncertain");
  rmSync(join(p.root, "plan/costs.json"));
  const missing = await restoreProject({ root: p.root, name: "demo", drive: d, only: ["plan/costs.json"] });
  assert.deepEqual(missing.restored, ["plan/costs.json"]);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(p.root, "plan/costs.json"), "utf8")).operations), ["old"]);
});

test("forced restore does not replace a ledger created during its download", async (t) => {
  const p = project();
  t.after(() => rmSync(p.root, { recursive: true, force: true }));
  const ledger = "plan/costs.json";
  p.w(ledger, '{"version":1,"currency":"USD","operations":{}}');
  const d = fakeDrive();
  await archiveProject(p, { drive: d });
  rmSync(join(p.root, ledger));
  const live = '{"version":1,"currency":"USD","operations":{"new":{"status":"reserved","estimateUsd":0.8}}}';
  const download = d.download;
  d.download = async (remote, sink) => {
    if (remote.endsWith(ledger)) p.w(ledger, live);
    return download(remote, sink);
  };
  const restored = await restoreProject({ root: p.root, name: "demo", drive: d, force: true, only: [ledger] });
  assert.deepEqual(restored.restored, []);
  assert.equal(readFileSync(join(p.root, ledger), "utf8"), live);
});

test("ledger restore falls back to an exclusive copy when hard links are unsupported", async (t) => {
  const p = project();
  t.after(() => rmSync(p.root, { recursive: true, force: true }));
  const ledger = "plan/costs.json";
  const archived = '{"version":1,"currency":"USD","operations":{}}';
  const live = '{"version":1,"currency":"USD","operations":{"new":{"status":"reserved","estimateUsd":0.8}}}';
  p.w(ledger, archived);
  const d = fakeDrive();
  await archiveProject(p, { drive: d });
  const restore = () => restoreProject({ root: p.root, name: "demo", drive: d, force: true, only: [ledger] });
  let createLiveLedger = false;
  const link = t.mock.method(fs, "linkSync", (_part, dest) => {
    assert.equal(dest, join(p.root, ledger));
    if (createLiveLedger) p.w(ledger, live);
    throw Object.assign(new Error("hard links not supported"), { code: "EPERM" });
  });
  syncBuiltinESMExports();
  try {
    rmSync(join(p.root, ledger));
    assert.deepEqual((await restore()).restored, [ledger]);
    assert.equal(readFileSync(join(p.root, ledger), "utf8"), archived);

    rmSync(join(p.root, ledger));
    createLiveLedger = true;
    assert.deepEqual((await restore()).restored, []);
    assert.equal(readFileSync(join(p.root, ledger), "utf8"), live);
  } finally {
    link.mock.restore();
    syncBuiltinESMExports();
  }
});

test("restore brings back the exact generated scores referenced by the main and aspect timelines", async () => {
  const p = project();
  const main = "music/story-0123456789abcdef.wav";
  const portrait = "music/story-fedcba9876543210.wav";
  p.w("plan/timeline.json", JSON.stringify({ music: { src: main } }));
  p.w("plan/timeline.9x16.json", JSON.stringify({ music: { src: portrait } }));
  p.w("plan/timeline.4x5.json", JSON.stringify({ music: { src: "music/bed.mp3" } }));
  p.w(`public/${main}`, "main mix source");
  p.w(`public/${portrait}`, "portrait mix source");
  p.w("public/music/story-aaaaaaaaaaaaaaaa.wav", "unused");
  p.w("public/music/bgm.wav", "base");
  const d = fakeDrive();
  await archiveProject(p, { drive: d });
  const fresh = mkdtempSync(join(tmpdir(), "ov-story-restore-"));
  await restoreProject({ root: fresh, name: "demo", drive: d });
  for (const [file, expected] of [["timeline.json", "main mix source"], ["timeline.9x16.json", "portrait mix source"]]) {
    const { music } = JSON.parse(readFileSync(join(fresh, "plan", file), "utf8"));
    assert.equal(readFileSync(join(fresh, "public", music.src), "utf8"), expected);
  }
  for (const file of ["bed.mp3", "bgm.wav", "story-aaaaaaaaaaaaaaaa.wav"]) {
    assert.equal(existsSync(join(fresh, "public", "music", file)), false);
  }
});

test("a read-back that differs is not recorded", async () => {
  const p = project();
  const d = fakeDrive({ corrupt: new Set(["/onevideo/demo/onevideo.json"]) });
  await assert.rejects(archiveProject(p, { drive: d }), /onevideo.json: read-back sha256 does not match/);
  assert.equal(loadArchive(p.root).files["onevideo.json"], undefined);
});

test("driveConfig reads only the environment; Drive logs in again once on a 401", async () => {
  assert.equal(driveConfig({}), null);
  assert.throws(() => driveConfig({ ONEVIDEO_DRIVE_URL: "https://d/api" }), /ONEVIDEO_DRIVE_USER/);
  assert.deepEqual(driveConfig({ ONEVIDEO_DRIVE_URL: "https://d/api/", ONEVIDEO_DRIVE_USER: "u", ONEVIDEO_DRIVE_PASS: "p", ONEVIDEO_DRIVE_ROOT: "/x/" }), { url: "https://d/api", user: "u", pass: "p", root: "/x" });

  const calls = [];
  let logins = 0;
  const fetchFn = async (url, opts) => {
    calls.push([url.replace("https://d/api", ""), opts.headers.Authorization ?? null]);
    const body = url.endsWith("/auth/login") ? { code: 200, data: { token: `t${++logins}` } } : opts.headers.Authorization === "t1" ? { code: 401, message: "token expired" } : { code: 200, data: { content: [{ name: "a", is_dir: false, size: 1 }], total: 1 } };
    return { status: 200, ok: true, json: async () => body };
  };
  const d = new Drive({ url: "https://d/api", user: "u", pass: "p", root: "" }, fetchFn);
  assert.deepEqual(await d.list("/"), [{ name: "a", is_dir: false, size: 1 }]);
  assert.deepEqual(calls.map((c) => c.join(" ")), ["/auth/login ", "/fs/list t1", "/auth/login ", "/fs/list t2"]);

  // The public edge turns away a body over its cap with an HTML 413: say where to go instead.
  const capped = new Drive({ url: "https://d/api", user: "u", pass: "p", root: "" }, async (url) =>
    url.endsWith("/auth/login") ? { status: 200, ok: true, json: async () => ({ code: 200, data: { token: "t" } }) } : { status: 413, ok: false, json: async () => { throw new Error("html"); } });
  await assert.rejects(capped.put("/demo/out/versions/v1.mp4", new Blob([new Uint8Array(10)])), /request size cap; point ONEVIDEO_DRIVE_URL at the private-network gateway/);
});

test("one machine owns a project on the drive: a copy elsewhere is not uploaded over it", async () => {
  const p = project();
  const d = fakeDrive();
  await archiveProject(p, { drive: d, host: "render-a" });
  assert.equal(JSON.parse(d.store.get(`/onevideo/demo/${ARCHIVE}`)).host, "render-a");
  assert.deepEqual((await archiveProject(p, { drive: d, host: "render-a" })).uploaded, []);

  const copy = project();
  copy.w("plan/script.json", '{"stale":true}');
  await assert.rejects(archiveProject(copy, { drive: d, host: "web-b" }), (e) => /archived from render-a, not this machine \(web-b\).*--takeover/.test(e.message) && e.owner === "render-a");
  assert.equal(d.store.get("/onevideo/demo/plan/script.json").toString(), "{}");

  const warns = [];
  const r = await archiveProject(copy, { drive: d, host: "web-b", takeover: true, warn: (m) => warns.push(m) });
  assert.ok(r.uploaded.includes("plan/script.json"));
  assert.match(warns.join(), /taking over from render-a/);
  assert.equal(JSON.parse(d.store.get(`/onevideo/demo/${ARCHIVE}`)).host, "web-b");
});
