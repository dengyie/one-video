import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { projectCosts } from "../lib/core/costs.mjs";
import { loadProject, ONEVIDEO_ROOT, UserError } from "../lib/core/project.mjs";
import { loadSchema, validate, validateNamed } from "../lib/core/schema.mjs";
import { applyUpstreamStage } from "../lib/core/state.mjs";
import {
  canonicalJson, replayUpstreamRun, sha256, upstreamBusyIssue, upstreamConfigIssue,
  upstreamFileReader, upstreamIssueText, upstreamManifestPath, withUpstreamWriteLock,
} from "../lib/core/upstream-state.mjs";
import { askForTopics, projectTopics, readTopicBrief, TOPIC_PARAMETERS, topicProvider, topicRequestSha } from "../lib/topic/index.mjs";

const STAGE = "topic";
const PRODUCT = "plan/upstream/topic.json";
const MANIFEST = upstreamManifestPath(STAGE);
const runPaths = (id) => {
  const cache = `.onevideo/upstream/runs/${id}`;
  const candidates = `plan/upstream/candidates/${id}`;
  return {
    run: `${candidates}/run.json`, inputs: `${candidates}/inputs.json`, projection: `${candidates}/candidates.json`,
    response: `${cache}/response.txt`, frozen: (path) => `${cache}/frozen/${path}`,
  };
};

const versions = () => {
  const revision = (...paths) => ({
    version: "1",
    sha256: sha256(canonicalJson(paths.map((path) => sha256(readFileSync(join(ONEVIDEO_ROOT, path)))))),
  });
  return {
    schema: revision("schemas/topic.schema.json"),
    rules: revision("cli/lib/topic/index.mjs", "cli/lib/topic/rank.mjs"),
    prompt: revision("cli/lib/prompts/topic.mjs"),
  };
};

function check(issue) {
  if (issue) throw new UserError(upstreamIssueText(issue));
}

function jsonFile(bytes, label) {
  if (bytes === null) throw new UserError(`missing ${label}`);
  try { return JSON.parse(bytes.toString()); } catch { throw new UserError(`invalid JSON in ${label}`); }
}

function briefPath(path) {
  const safe = path.split("/").every((part) => /^[\p{L}\p{N}_.-]+$/u.test(part) && part !== "." && part !== "..");
  if (!safe || path.startsWith(".") || path.startsWith("out/") || path === "state.json" ||
    (path.startsWith("plan/upstream/") && !path.startsWith("plan/upstream/evidence/"))) {
    throw new UserError("topic brief must be a tracked file inside the project, outside output and candidate directories");
  }
  return path;
}

function publishRun({ root }, read, paths, { run, manifest, path, briefBytes, response, projection }) {
  const put = (name, bytes, privateFile = false) => {
    if (read(name) !== null) throw new UserError(`upstream run file already exists: ${name}`);
    const dest = join(root, name);
    mkdirSync(dirname(dest), { recursive: true, mode: privateFile ? 0o700 : 0o755 });
    writeFileSync(dest, bytes, { flag: "wx", mode: privateFile ? 0o600 : 0o644 });
  };
  withUpstreamWriteLock(root, () => {
    put(paths.frozen(path), briefBytes, true);
    if (response !== null) put(paths.response, response, true);
    put(paths.inputs, canonicalJson(manifest));
    if (projection) put(paths.projection, canonicalJson(projection));
    if (read(paths.run) !== null) throw new UserError(`upstream run file already exists: ${paths.run}`);
    put(paths.run + ".part", canonicalJson(run));
    renameSync(join(root, paths.run + ".part"), join(root, paths.run));
  });
}

async function generateTopic(project, read, schema, args) {
  const path = briefPath(relative(project.root, resolve(args.brief)));
  const briefBytes = read(path);
  const brief = readTopicBrief(schema, briefBytes);
  const provider = topicProvider(project.config);
  const requestSha256 = topicRequestSha(brief, provider);
  const { model } = provider;
  const inputs = { [path]: sha256(briefBytes) };
  if (args.plan) {
    return {
      status: "planned", inputs, provider: provider.provider, model, requestSha256,
      costCapability: `llm/${model}`, selectionPath: PRODUCT,
    };
  }
  check(upstreamBusyIssue(project.root));
  const base = Object.fromEntries([PRODUCT, MANIFEST].map((name) => {
    const bytes = read(name);
    return [name, bytes === null ? null : sha256(bytes)];
  }));
  const runId = randomUUID();
  const paths = runPaths(runId);
  const snapshotAt = new Date().toISOString();
  const revisions = versions();
  let response = null, reason, providerOutcome;
  try {
    response = await askForTopics(brief, provider, projectCosts(project));
    providerOutcome = "used";
  } catch (error) {
    providerOutcome = error instanceof UserError ? "skipped" : "failed";
    reason = providerOutcome === "skipped" ? error.message : "topic LLM request failed or returned no usable text";
  }
  const retrievedAt = response === null ? null : new Date().toISOString();
  const projection = response === null ? null : projectTopics(schema, brief, Buffer.from(response));
  const outcome = projection?.outcome ?? { status: "blocked", reason };
  const projectionSha256 = projection === null ? null : sha256(canonicalJson(projection));
  const identity = { version: 1, stage: STAGE, projectId: project.config.upstream.projectId, runId };
  const manifest = { ...identity, inputs, base, products: { [PRODUCT]: projectionSha256 ?? sha256(canonicalJson(outcome)) } };
  const replay = projection === null
    ? { status: "incomplete", reason }
    : { status: "complete", response: { path: paths.response, sha256: sha256(response) }, projectionSha256 };
  const run = {
    ...identity, versions: revisions, operation: "generate", outcome, queries: [], retrievedAt, snapshotAt,
    providers: [{ provider: provider.provider, model, outcome: providerOutcome }],
    requestSha256, parameters: TOPIC_PARAMETERS, inputs: { path: paths.inputs, sha256: sha256(canonicalJson(manifest)) }, replay,
  };
  publishRun(project, read, paths, { run, manifest, path, briefBytes, response, projection });
  return { status: outcome.status, reason: outcome.reason, runId, runPath: paths.run, candidates: projection?.candidates ?? [] };
}

function replayTopic(project, read, schema, runId) {
  const paths = runPaths(runId);
  const run = jsonFile(read(paths.run), paths.run);
  if (validateNamed("upstream-run", run).length || run.providers.length !== 1 || !run.providers[0].model ||
    run.inputs.path !== paths.inputs || canonicalJson(run.parameters) !== canonicalJson(TOPIC_PARAMETERS)) {
    throw new UserError("invalid topic run");
  }
  const manifestBytes = read(paths.inputs);
  if (manifestBytes === null || sha256(manifestBytes) !== run.inputs.sha256) throw new UserError("upstream hash-mismatch: " + paths.inputs);
  const manifest = jsonFile(manifestBytes, paths.inputs);
  if (validateNamed("upstream-inputs", manifest).length || Object.keys(manifest.inputs).length !== 1) {
    throw new UserError("invalid topic input manifest");
  }
  const inputPath = briefPath(Object.keys(manifest.inputs)[0]);
  const frozen = read(paths.frozen(inputPath));
  if (frozen === null || sha256(frozen) !== manifest.inputs[inputPath]) throw new UserError("upstream hash-mismatch: frozen " + inputPath);
  const brief = readTopicBrief(schema, frozen);
  const result = replayUpstreamRun({
    run,
    expected: {
      projectId: project.config.upstream.projectId, stage: STAGE, runId, versions: versions(),
      requestSha256: topicRequestSha(brief, run.providers[0]),
    },
    readFrozen: (path) => path === inputPath ? frozen : path === paths.inputs ? manifestBytes : path === paths.response ? read(path) : null,
    projectResponse: ({ response }) => projectTopics(schema, brief, response),
  });
  if (result.status === "replayed" && (canonicalJson(run.outcome) !== canonicalJson(result.projection.outcome) ||
    result.manifest.products[PRODUCT] !== run.replay.projectionSha256)) throw new UserError("topic run projection metadata does not match");
  return result;
}

function applyTopic(project, schema, result, args) {
  if (result.status !== "replayed") throw new UserError(`cannot apply topic: ${result.code}`);
  const { projection, manifest } = result;
  const selected = projection.candidates.find(({ id }) => id === args.select);
  if (selected?.status !== "eligible") throw new UserError("select an eligible topic ID from this run");
  const selection = {
    version: 1, runId: args.apply, selected, reason: args.reason ?? "Explicit human selection (--select)", inputs: manifest.inputs,
  };
  if (validate(schema.$defs.selection, selection, schema).length) throw new UserError("invalid topic selection reason");
  const bytes = canonicalJson(selection);
  applyUpstreamStage(project, { ...manifest, products: { [PRODUCT]: sha256(bytes) } }, { [PRODUCT]: bytes });
  return { status: "applied", path: PRODUCT, selection };
}

function output(result, json) {
  if (json) console.log(JSON.stringify(result, null, 2));
  else if (result.status === "planned") console.log(`Plan only: topic from ${Object.keys(result.inputs)[0]} via ${result.provider} (${result.model}); requires cost rate ${result.costCapability}. No request or write.`);
  else if (result.status === "applied") console.log(`Selected ${result.selection.selected.id} → ${result.path} (not approved)`);
  else {
    const { status, runId, runPath, code, reason, candidates = result.projection?.candidates ?? [] } = result;
    console.log([`Topic ${status}`, runId, code, reason ?? result.projection?.outcome.reason].filter(Boolean).join(" · "));
    if (runPath) console.log(runPath);
    for (const { id, status, score, reasons, assessment } of candidates) {
      console.log(`${id}  ${status}  ${score}/25  ${assessment.question}${reasons.length ? ` (${reasons.join(", ")})` : ""}`);
    }
  }
  if (["blocked", "incomplete", "rejected"].includes(result.status)) process.exitCode = 1;
}

export async function upstream(args) {
  const usage = "upstream topic --brief <file> [--plan] | --replay <run-id> | --apply <run-id> --select <topic-id> [--reason <text>]; all accept --json";
  const options = ["_", "brief", "plan", "replay", "apply", "select", "reason", "json"];
  const has = (key) => Object.hasOwn(args, key);
  const value = (key) => typeof args[key] === "string" && args[key].trim().length > 0;
  const runId = (key) => value(key) && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(args[key]);
  if (args._.length !== 1 || args._[0] !== STAGE || Object.keys(args).some((key) => !options.includes(key)) ||
    ["brief", "apply", "replay"].filter(has).length !== 1 ||
    (has("brief") && !value("brief")) || (has("replay") && !runId("replay")) ||
    (has("apply") && (!runId("apply") || !value("select"))) || (has("reason") && !value("reason")) ||
    (!has("apply") && (has("select") || has("reason"))) || (has("plan") && (args.plan !== true || !has("brief"))) ||
    (has("json") && args.json !== true)) throw new UserError(usage);

  const project = loadProject();
  if (!Object.hasOwn(project.config, "upstream")) throw new UserError("upstream is not enabled in onevideo.json");
  check(upstreamConfigIssue(project.config));
  const schema = loadSchema("topic");
  const read = upstreamFileReader(project.root);
  if (args.brief) return output(await generateTopic(project, read, schema, args), args.json);
  const result = replayTopic(project, read, schema, args.replay ?? args.apply);
  output(args.apply ? applyTopic(project, schema, result, args) : result, args.json);
}
