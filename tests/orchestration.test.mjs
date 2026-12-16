import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fetchAsset } from "../cli/lib/assets/fetch.mjs";
import { fetchProjectAssets } from "../cli/lib/assets/index.mjs";
import { writeWav } from "../cli/lib/audio/wav.mjs";
import { costLedgerPath, meteredRequest, projectCosts } from "../cli/lib/core/costs.mjs";
import { REMOTION_BIN, ffprobe } from "../cli/lib/core/ffmpeg.mjs";
import { request } from "../cli/lib/core/http.mjs";
import { buildMode, productionProfile } from "../cli/lib/core/production.mjs";
import { loadProject, readJson, writeJson } from "../cli/lib/core/project.mjs";
import { providerRegistry } from "../cli/lib/core/providers.mjs";
import { hasLocalCostPolicy } from "../cli/lib/core/worker.mjs";
import { FISH_MODEL, FISH_RELAY_PROVIDER } from "../cli/lib/voice/fish.mjs";
import { VOICE_PROVIDERS } from "../cli/lib/voice/providers.mjs";
import { QWEN3_PROVIDER } from "../cli/lib/voice/qwen3.mjs";
import { lineHash, runTts, sceneSpeech, ttsConfig } from "../cli/lib/voice/tts.mjs";
import { ROOT, skipMissingTemplate } from "./helpers.mjs";

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), "ov-orchestration-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function ov(cwd, ...args) {
  return spawnSync(process.execPath, [join(ROOT, "cli", "onevideo.mjs"), ...args], {
    cwd, encoding: "utf8", env: { ...process.env, ONEVIDEO_WORKERS: "" },
  });
}

test("build mode overrides are explicit and keep the legacy draft flag", () => {
  assert.equal(buildMode({}), "release");
  assert.equal(buildMode({ productionMode: "preview" }), "preview");
  assert.equal(buildMode({ productionMode: "preview" }, { mode: "release" }), "release");
  assert.equal(buildMode({ productionMode: "preview" }, { draft: true }), "draft");
  assert.throws(() => buildMode({}, { draft: true, mode: "release" }), /cannot be combined/);
  assert.throws(() => buildMode({}, { mode: "offline" }), /production mode/);
});

test("build plans all content pipelines without writing or dispatching", (t) => {
  const root = workspace(t);
  const config = join(root, "onevideo.json");
  const marker = join(root, "ssh-called");
  writeFileSync(join(root, "ssh"), '#!/bin/sh\ntouch "$OV_SSH_MARKER"\nexit 1\n', { mode: 0o700 });
  writeFileSync(join(root, "curl"), '#!/bin/sh\ntouch "$OV_SSH_MARKER"\nexit 1\n', { mode: 0o700 });
  const env = { ...process.env, PATH: `${root}:${process.env.PATH}`, ONEVIDEO_ON_WORKER: "", ONEVIDEO_WORKERS: "example", OV_SSH_MARKER: marker };
  for (const pipeline of ["data-explainer", "documentary", "graphics", "promo", "shorts"]) {
    writeJson(config, { pipeline, productionMode: "draft" });
    const result = spawnSync(process.execPath, [join(ROOT, "cli", "onevideo.mjs"), "build", "--plan", "--json"], { cwd: root, encoding: "utf8", env });
    assert.equal(result.status, 0, result.stderr);
    const plan = JSON.parse(result.stdout);
    assert.deepEqual([plan.version, plan.pipeline, plan.mode, plan.runtime, plan.spendPolicy], [1, pipeline, "draft", "remotion", "free-only"]);
    assert.equal(plan.stages.some((s) => s.id === "proposal"), false);
    assert.equal(plan.stages.find((s) => s.id === "voice").action, "blocked");
    assert.equal(plan.stages.find((s) => s.id === "render").action, "run");
    assert.deepEqual(readdirSync(root).sort(), ["curl", "onevideo.json", "ssh"]);
  }
  assert.equal(ov(root, "build", "--plan", "--mode", "release").stdout.includes("preview: conditional"), true);
  assert.equal(JSON.parse(ov(root, "build", "--plan", "--json", "--allow-paid").stdout).spendPolicy, "standard");
  assert.match(ov(root, "build", "--plan", "--mode", "release", "--allow-paid").stderr, /only for draft or preview/);
});

test("free-only asset preparation blocks unknown URLs and generated requests without transport", async (t) => {
  const publicDir = workspace(t);
  const opts = { publicDir, context: { mode: "preview", spendPolicy: "free-only" } };
  await assert.rejects(fetchAsset({ id: "clip", url: "http://127.0.0.1:1/clip.mp4" }, opts), /clip URL: unknown cost is blocked/);
  await assert.rejects(fetchAsset({ id: "still", generate: { prompt: "a house" } }, opts), /still generate: paid cost is blocked/);
});

test("project asset fetching retains standalone and build failure handling", async (t) => {
  const root = workspace(t);
  writeJson(join(root, "onevideo.json"), { pipeline: "promo" });
  const project = loadProject(root);
  const manifest = { items: [{ id: "broken" }, { id: "other" }] };
  writeJson(project.paths.assets, manifest);

  const result = ov(root, "assets", "fetch", "--only", "broken");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /broken: asset "broken" needs one of: url, query, generate/);
  assert.doesNotMatch(result.stderr, /other/);
  assert.match(result.stdout, /0 fetched, 1 failed/);

  await assert.rejects(fetchProjectAssets(project, { aspect: 16 / 9, context: { spendPolicy: "free-only" } },
    { log() {}, warn() {} }), /2 required asset\(s\) could not be prepared/);
  assert.deepEqual(readJson(project.paths.assets), manifest);
});

test("allow-paid parses explicit boolean values without treating false as opt-in", (t) => {
  const root = workspace(t);
  writeJson(join(root, "onevideo.json"), { pipeline: "graphics" });
  for (const [flags, policy] of [
    [["--allow-paid=false"], "free-only"],
    [["--allow-paid", "0"], "free-only"],
    [["--allow-paid=true"], "standard"],
    [["--allow-paid", "1"], "standard"],
  ]) {
    const result = ov(root, "build", "--plan", "--json", "--mode", "preview", ...flags);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).spendPolicy, policy);
  }
  assert.equal(ov(root, "build", "--plan", "--allow-paid=false").status, 0);
  const invalid = ov(root, "build", "--plan", "--mode", "draft", "--allow-paid=maybe");
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /--allow-paid expects true, false, 1, or 0/);
});

test("build fixture: draft and preview stop, release requires current approval and runs QC", { skip: skipMissingTemplate(REMOTION_BIN, "needs template dependencies") }, async (t) => {
  const root = workspace(t);
  const project = (...p) => join(root, ...p);
  const config = {
    name: "mode-fixture", title: "Mode fixture", pipeline: "graphics", style: "vector-flow", fiction: true,
    aspect: "16:9", drawn: true, width: 640, height: 360, fps: 24, music: { enabled: false }, captions: { enabled: false },
    gates: { minAssetsPerMinute: 0, goodAssetsPerMinute: 0 },
    tts: { provider: "fish-s3", model: "s3-pro", tempo: 1 }, cost: { budgetUsd: 0, ratesUsd: { "tts/s3-pro": 1 } },
    qc: { silence: { noiseDb: -1 } },
  };
  const scene = { id: "hook", beat: "hook", question: "What happens?", narration: "The hills are green." };
  const storyboard = { scenes: [{ id: scene.id, type: "tableau", duration: 2, enter: "cut", props: { elements: [
    { id: "sky", type: "sky", tone: "day" }, { id: "hills", type: "hills", y: 0.6, layers: 3 },
  ] } }] };
  storyboard.scenes[0].overlays = [{ type: "icon", icon: "star", at: 0, duration: 0.5, x: 0.8, y: 0.2 }];
  writeJson(project("onevideo.json"), config);
  writeJson(project("plan", "script.json"), { title: config.title, scenes: [scene] });
  writeJson(project("plan", "storyboard.json"), storyboard);
  const voice = ttsConfig(config);
  const raw = project("public", "audio", "lines", `${lineHash(sceneSpeech(scene, config).speak, voice)}.wav`);
  writeWav(raw, { samples: Int16Array.from({ length: 24000 }, (_, i) => 6000 * Math.sin(i / 10)), sampleRate: 24000, channels: 1 });
  const draft = project("out", "mode-fixture.draft.mp4"), main = project("out", "mode-fixture.mp4");
  const manifest = project("plan", "preview.json"), review = project("plan", "review.json");
  const run = (...args) => {
    const r = ov(root, ...args);
    assert.equal(r.status, 0, r.stdout.slice(-2600) + r.stderr);
    return r.stdout;
  };
  const build = (mode) => run("build", "--mode", mode, "--concurrency", "1");
  const dims = async (path) => {
    const v = (await ffprobe(path)).streams.find((s) => s.codec_type === "video");
    return [v.width, v.height, Number(v.nb_frames)];
  };
  build("draft");
  assert.deepEqual(await dims(draft), [320, 180, 48]);
  assert.equal(existsSync(manifest) || existsSync(review) || existsSync(main), false);
  build("preview");
  const preview = readJson(manifest);
  assert.equal(preview.scenes[0].stills.length, 2);
  for (const file of [...preview.sheets, ...preview.scenes[0].stills]) assert.ok(existsSync(project(file)));
  assert.match(build("release"), /reusing current preview/);
  assert.deepEqual(readJson(manifest), preview);
  assert.equal(existsSync(main) || existsSync(review), false);
  run("approve", "preview");
  assert.match(build("preview"), /already approved/);
  const stills = new Set(preview.scenes.flatMap((scene) => scene.stills));
  const { evidence } = readJson(project("out", "qc", "contrast.json"));
  const findings = new Set(evidence.findings.flatMap(({ evidence = [] }) => evidence.map(({ file }) => file)));
  const sample = evidence.samples.find(({ file }) => file && !stills.has(file) && !findings.has(file));
  assert.ok(sample, "the report includes a supplementary sample outside the contact sheet");
  const samplePath = project(sample.file);
  const sampleBytes = readFileSync(samplePath);
  for (const invalidate of [() => writeFileSync(samplePath, "changed sample"), () => rmSync(samplePath)]) {
    invalidate();
    const approval = ov(root, "approve", "preview");
    assert.equal(approval.status, 1, approval.stdout + approval.stderr);
    assert.match(approval.stderr, /review images/);
    writeFileSync(samplePath, sampleBytes);
  }
  storyboard.scenes[0].duration = 2.5;
  writeJson(project("plan", "storyboard.json"), storyboard);
  build("release");
  assert.notEqual(readJson(manifest).timeline, preview.timeline);
  assert.equal(existsSync(main) || existsSync(review), false);
  run("approve", "preview");
  const failedQc = ov(root, "build", "--mode", "release", "--concurrency", "1");
  assert.equal(failedQc.status, 1, failedQc.stdout.slice(-2600) + failedQc.stderr);
  assert.equal(readJson(review).verdict, "fail");
  assert.equal(readJson(review).checks.find((c) => c.id === "silence-in-mix-narration").status, "fail");
  const subject = readJson(review).subject;
  assert.match(subject.sha256, /^[a-f0-9]{64}$/);
  assert.match(subject.version, /^out\/versions\/v\d+\.mp4$/);
  assert.equal(readJson(review).evidence.timelineMatches, true);
  const timelineFile = project("plan", "timeline.json");
  const timeline = readJson(timelineFile);
  writeJson(timelineFile, { ...timeline, width: timeline.width + 1 });
  assert.match(ov(root, "qc").stderr, /report is diagnostic only/);
  assert.equal(readJson(review).evidence.timelineMatches, false);
  assert.match(ov(root, "approve", "review").stderr, /not linked to the current render timeline/);
  assert.deepEqual(await dims(main), [640, 360, 60]);
  assert.equal(existsSync(project("plan", "publish.json")), false);
  assert.equal(existsSync(costLedgerPath(root)), false);
  t.diagnostic("draft 320×180 / 48 frames; preview 2 stills and sheet; approved release 640×360 / 60 frames, expected QC failure");
});

test("blank init enables director intent, sound direction and pronunciation acceptance in every pipeline", (t) => {
  const base = workspace(t);
  for (const pipeline of ["data-explainer", "documentary", "graphics", "promo", "shorts"]) {
    const root = join(base, pipeline);
    const init = ov(base, "init", root, ...(pipeline === "data-explainer" ? [] : ["--pipeline", pipeline]));
    assert.equal(init.status, 0, init.stderr);
    const config = readJson(join(root, "onevideo.json"));
    assert.equal(config.pipeline, pipeline);
    assert.equal(config.directorIntent, true, pipeline);
    assert.equal(config.soundDirection, true, pipeline);
    assert.equal(config.tts?.acceptance, true, pipeline);
    if (pipeline === "documentary") {
      assert.deepEqual(config.music, { preset: "documentary", volume: 0.58, duckTo: 0.46 });
    }
  }
});

test("in Shorts, director intent adds an approvable proposal stage only when enabled", (t) => {
  const base = workspace(t);
  const root = join(base, "shorts");
  const init = ov(base, "init", root, "--pipeline", "shorts");
  assert.equal(init.status, 0, init.stderr);
  const status = () => {
    const result = ov(root, "status");
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const proposal = () => {
    const result = ov(root, "build", "--plan", "--json");
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout).stages.find((s) => s.id === "proposal");
  };
  assert.match(status(), /proposal\s+pending/);
  const pending = proposal();
  assert.equal(pending.action, "blocked");
  assert.match(pending.reason, /director intent needs a current approval/);
  for (const name of ["proposal.md", "intent.json", "research.json"]) {
    writeFileSync(join(root, "plan", name), readFileSync(join(ROOT, "examples", "leap-year-intent", "plan", name)));
  }
  const approval = ov(root, "approve", "proposal");
  assert.equal(approval.status, 0, approval.stderr);
  assert.match(status(), /proposal\s+approved/);
  assert.equal(proposal().action, "reuse");

  const configFile = join(root, "onevideo.json");
  const { directorIntent, ...legacy } = readJson(configFile);
  for (const config of [legacy, { ...legacy, directorIntent: false }]) {
    writeJson(configFile, config);
    assert.doesNotMatch(status(), /proposal/);
    assert.equal(proposal(), undefined);
  }
});

test("init --example preserves authored direction and TTS settings", (t) => {
  const base = workspace(t);
  for (const name of ["spacex-ipo", "leap-year-intent"]) {
    const root = join(base, name);
    const result = ov(base, "init", root, "--example", name);
    assert.equal(result.status, 0, result.stderr);
    const config = readJson(join(root, "onevideo.json"));
    const original = readJson(join(ROOT, "examples", name, "onevideo.json"));
    assert.equal(config.directorIntent, original.directorIntent, name);
    assert.equal(config.soundDirection, original.soundDirection, name);
    assert.deepEqual(config.tts, original.tts, name);
  }
});

test("fact-free fiction can approve a proposal with director intent off and sound direction on", (t) => {
  const base = workspace(t);
  const root = join(base, "fable");
  const init = ov(base, "init", root);
  assert.equal(init.status, 0, init.stderr);
  const configFile = join(root, "onevideo.json");
  writeJson(configFile, { ...readJson(configFile), fiction: true, directorIntent: false });
  writeFileSync(join(root, "plan", "proposal.md"), "# Fable\nA fox learns to share.\n");

  const approval = ov(root, "approve", "proposal");
  assert.equal(approval.status, 0, approval.stderr);
  assert.ok(readJson(join(root, "state.json")).stages.proposal?.hash);
  assert.equal(readJson(configFile).soundDirection, true);
});

test("init records mode and runtime; build/render check the lock before touching inputs", (t) => {
  const base = workspace(t);
  const root = join(base, "video");
  const cfg = join(root, "onevideo.json");
  const lock = join(root, "plan", "render-runtime.json");
  const init = ov(base, "init", root, "--mode", "preview", "--runtime", "remotion");
  assert.equal(init.status, 0, init.stderr);
  assert.equal(readJson(cfg).productionMode, "preview");
  assert.equal(readJson(cfg).renderRuntime, "remotion");
  assert.deepEqual(readJson(lock), { runtime: "remotion" });
  assert.match(ov(root, "status").stdout, /production mode preview · render runtime remotion/);
  writeJson(cfg, { ...readJson(cfg), directorIntent: false });
  assert.match(ov(root, "build", "--mode", "unsupported").stderr, /production mode/);
  const config = readJson(cfg);
  writeJson(cfg, { ...config, renderRuntime: "ffmpeg" });
  const render = ov(root, "render", "--force");
  assert.equal(render.status, 1);
  assert.match(render.stderr, /render runtime "ffmpeg" is unavailable/);
  writeJson(cfg, config);
  writeJson(lock, { runtime: "ffmpeg" });
  const build = ov(root, "build");
  assert.equal(build.status, 1);
  assert.match(build.stderr, /locked to "ffmpeg".*refusing "remotion"/);
  const invalid = join(base, "invalid");
  assert.equal(ov(base, "init", invalid, "--runtime", "ffmpeg").status, 1);
  assert.equal(existsSync(invalid), false);
});

test("capability dispatch prefers supported named providers before a fallback", () => {
  const registry = providerRegistry([
    { id: "local", capability: "tts", supports: (req) => req.hasReference },
    { id: "remote", capability: "tts", supports: (req) => !req.offline },
    { id: "visual", capability: "video", supports: () => true },
  ]);
  const order = { preferred: ["visual", "remote"], fallback: ["local"] };
  assert.deepEqual(registry.candidates("tts", { hasReference: true }, order).map((p) => p.id), ["remote", "local"]);
  assert.deepEqual(registry.candidates("tts", { offline: true, hasReference: true }, order).map((p) => p.id), ["local"]);
  assert.deepEqual(registry.candidates("tts", { offline: true }, order), []);
});

test("free-only production blocks unknown and paid Fish relay before dispatch and can reuse local narration", async (t) => {
  const relay = t.mock.method(VOICE_PROVIDERS, FISH_RELAY_PROVIDER, () => assert.fail("free-only must not call the relay"));
  const script = { scenes: [{ id: "a", narration: "开始。" }] };
  for (const [model, cost] of [[FISH_MODEL, "unknown"], ["s3-pro", "paid"]]) {
    const root = workspace(t);
    const context = productionProfile({}, { mode: "preview" });
    const config = { tts: { provider: "fish-s3", model: `relay/${model}` } };
    const project = { root, config, paths: { linesDir: join(root, "lines"), audioDir: join(root, "audio") } };
    await assert.rejects(runTts(project, script, { context }), new RegExp(`no usable narration provider: .*${cost} cost is blocked`));

    const ref = join(root, "voice.wav");
    writeWav(ref, { samples: new Int16Array(24000).fill(2000), sampleRate: 24000, channels: 1 });
    Object.assign(config.tts, { ref: "voice.wav", refText: "参考录音。" });
    const local = t.mock.method(VOICE_PROVIDERS, QWEN3_PROVIDER, async (texts) => texts.map(() => readFileSync(ref)));
    try {
      const take = await runTts(project, script, { context });
      assert.equal(take.voice.provider, QWEN3_PROVIDER);
      assert.equal(take.voice.fallbackFor.model, model);
      assert.deepEqual(await runTts(project, script, { context }), take);
      assert.equal(local.mock.callCount(), 1);
    } finally { local.mock.restore(); }
    assert.equal(existsSync(costLedgerPath(root)), false);
  }
  assert.equal(relay.mock.callCount(), 0);
});

test("a paid attempt is reserved before transport; concurrent and uncertain attempts count against the project cap", async (t) => {
  const root = workspace(t);
  const rate = { "video/slow": 0.6 };
  const config = { cost: { budgetUsd: 1, ratesUsd: rate } };
  writeJson(join(root, "onevideo.json"), config);
  assert.equal(hasLocalCostPolicy(root), true);
  const operations = () => Object.values(readJson(costLedgerPath(root)).operations);
  const costs = projectCosts({ root, config });
  await assert.rejects(costs.reserve("video/slow"), /exceeds the approval threshold/);
  await assert.rejects(costs.reserve("video/unknown"), /no cost estimate/);
  assert.equal(existsSync(costLedgerPath(root)), false);
  config.cost.approvalsUsd = rate;
  let calls = 0;
  const send = meteredRequest(costs, "video", async (_url, options) => {
    calls++;
    assert.equal(operations()[0].status, "reserved");
    assert.equal(options.retries, 0);
    assert.equal(options.followRedirects, false);
    await assert.rejects(projectCosts({ root, config }).reserve("video/slow"), /remaining project budget/);
    throw new Error("timed out");
  });
  await assert.rejects(send("https://test.invalid", { json: { model: "slow" } }), /timed out/);
  assert.equal(calls, 1);
  assert.deepEqual(operations().map(({ status, chargedUsd }) => [status, chargedUsd]), [["uncertain", 0.6]]);
  await assert.rejects(projectCosts({ root, config }).reserve("video/slow"), /remaining project budget/);
  writeJson(join(root, "onevideo.json"), {});
  assert.equal(hasLocalCostPolicy(root), true);
  const unconfigured = projectCosts({ root, config: {} });
  assert.ok(unconfigured);
  await assert.rejects(unconfigured.reserve("video/slow"), /restore the project cost policy/);
});

test("metered requests ignore curlrc but honor private CAs from the environment", async (t) => {
  const root = workspace(t);
  writeFileSync(join(root, ".curlrc"), "retry = 1\nretry-delay = 1\nlocation-trusted\nfail\n");
  const key = join(root, "key.pem");
  const cert = join(root, "cert.pem");
  const generated = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert], { encoding: "utf8" });
  assert.equal(generated.status, 0, generated.stderr ?? generated.error?.message);
  const caVariables = ["CURL_CA_BUNDLE", "SSL_CERT_FILE"];
  for (const name of ["CURL_HOME", ...caVariables]) {
    const previous = process.env[name];
    delete process.env[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  process.env.CURL_HOME = root;
  const requests = [];
  const server = createHttpsServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
    requests.push(req.url);
    req.resume();
    if (req.url === "/redirect") res.writeHead(307, { Location: "/retry" }).end();
    else res.writeHead(503).end("unavailable");
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  t.after(() => server.close());
  const costs = projectCosts({ root, config: { cost: { budgetUsd: 1, ratesUsd: { "tts/test": 0.1 } } } });
  const send = meteredRequest(costs, "tts", request);
  const base = `https://127.0.0.1:${server.address().port}`;
  const options = { method: "POST", json: { model: "test" } };
  await assert.rejects(send(`${base}/retry`, options), { notSent: true });
  assert.deepEqual(requests, []);
  for (const name of caVariables) {
    process.env[name] = cert;
    await assert.rejects(send(`${base}/retry`, options), { status: 503 });
    await assert.rejects(send(`${base}/redirect`, options), { status: 307 });
    delete process.env[name];
  }
  assert.deepEqual(requests, ["/retry", "/redirect", "/retry", "/redirect"]);
});

test("a failed connection releases the reservation for the next attempt", async (t) => {
  const root = workspace(t);
  const server = createServer();
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  const url = `http://127.0.0.1:${server.address().port}`;
  await new Promise((closed) => server.close(closed));
  const costs = projectCosts({ root, config: { cost: { budgetUsd: 0.1, ratesUsd: { "tts/test": 0.1 } } } });
  const send = meteredRequest(costs, "tts", request);
  await assert.rejects(send(url, { method: "POST", json: { model: "test" } }), { notSent: true });
  const [entry] = Object.values(readJson(costLedgerPath(root)).operations);
  assert.equal(entry.status, "released");
  assert.equal(entry.chargedUsd, 0);
  assert.ok(await costs.reserve("tts/test"));
});

test("reconciled actuals release the unused portion of a reservation", async (t) => {
  const root = workspace(t);
  const costs = projectCosts({ root, config: { cost: { budgetUsd: 0.3, ratesUsd: { "tts/test": 0.2 } } } });
  const first = await costs.reserve("tts/test");
  await costs.reconcile(first, { actualUsd: 0.1 });
  const second = await costs.reserve("tts/test");
  await costs.reconcile(second);
  const entries = readJson(costLedgerPath(root)).operations;
  assert.equal(entries[first].basis, "actual");
  assert.equal(entries[second].basis, "estimate");
  await assert.rejects(costs.reserve("tts/test"), /remaining project budget \(\$0\)/);
});
