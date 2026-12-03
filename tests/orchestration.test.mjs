import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fetchAsset } from "../cli/lib/assets/fetch.mjs";
import { costLedgerPath, meteredRequest, projectCosts } from "../cli/lib/core/costs.mjs";
import { request } from "../cli/lib/core/http.mjs";
import { buildMode } from "../cli/lib/core/production.mjs";
import { readJson, writeJson } from "../cli/lib/core/project.mjs";
import { providerRegistry } from "../cli/lib/core/providers.mjs";
import { hasLocalCostPolicy } from "../cli/lib/core/worker.mjs";
import { ROOT } from "./helpers.mjs";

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
