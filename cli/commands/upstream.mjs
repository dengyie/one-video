import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { projectCosts } from "../lib/core/costs.mjs";
import { loadProject, ONEVIDEO_ROOT, UserError } from "../lib/core/project.mjs";
import { loadSchema, validate, validateNamed } from "../lib/core/schema.mjs";
import { applyUpstreamStage, upstreamPrerequisiteIssue } from "../lib/core/state.mjs";
import {
  canonicalJson, replayUpstreamRun, sha256, upstreamBusyIssue, upstreamConfigIssue,
  upstreamAppliedDependencies, upstreamFileReader, upstreamIssueText, upstreamManifestPath, withUpstreamWriteLock,
  upstreamResearchEvidencePath as evidencePath,
} from "../lib/core/upstream-state.mjs";
import { collectSources, draftProposal, projectResearch, researchWorksheet, SOURCE_LIMITS } from "../lib/research/index.mjs";
import { checkProject } from "../lib/review/check.mjs";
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

const revision = (...paths) => ({
  version: "1",
  sha256: sha256(canonicalJson(paths.map((path) => sha256(readFileSync(join(ONEVIDEO_ROOT, path)))))),
});
const versions = () => ({
    schema: revision("schemas/topic.schema.json"),
    rules: revision("cli/lib/topic/index.mjs", "cli/lib/topic/rank.mjs"),
    prompt: revision("cli/lib/prompts/topic.mjs"),
});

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

function publishRun({ root }, read, paths, { run, manifest, frozen, response, projection, evidence }) {
  const put = (name, bytes, privateFile = false) => {
    if (read(name) !== null) throw new UserError(`upstream run file already exists: ${name}`);
    const dest = join(root, name);
    mkdirSync(dirname(dest), { recursive: true, mode: privateFile ? 0o700 : 0o755 });
    writeFileSync(dest, bytes, { flag: "wx", mode: privateFile ? 0o600 : 0o644 });
  };
  withUpstreamWriteLock(root, () => {
    for (const [path, bytes] of Object.entries(frozen)) put(paths.frozen(path), bytes, true);
    if (response !== null) put(paths.response, response, true);
    put(paths.inputs, canonicalJson(manifest));
    if (projection) put(paths.projection, canonicalJson(projection));
    if (evidence) put(evidencePath(run.runId), evidence);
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
  publishRun(project, read, paths, { run, manifest, frozen: { [path]: briefBytes }, response, projection });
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

const RESEARCH = "plan/research.json";
const PROPOSAL = "plan/proposal.md";
const INTENT = "plan/intent.json";
const DEFAULT_SOURCES = "plan/upstream/evidence/sources.json";
const PRODUCTS = { topic: [PRODUCT], research: [RESEARCH], proposal: [PROPOSAL, INTENT] };
const hashes = (files) => Object.fromEntries(Object.entries(files).map(([path, bytes]) => [path, sha256(bytes)]));
const requiredInput = (read, path) => {
  const bytes = read(path);
  if (bytes === null) throw new UserError(`missing ${path}`);
  return bytes;
};
const u2Versions = (stage) => ({
  schema: revision("schemas/research.schema.json", "schemas/source-evidence.schema.json",
    stage === "research" ? "schemas/research-sources.schema.json" : "schemas/intent.schema.json"),
  rules: revision("cli/commands/upstream.mjs", "cli/lib/research/index.mjs",
    ...(stage === "research" ? ["cli/lib/research/sources.mjs", "cli/lib/research/verify.mjs"] : ["cli/lib/research/proposal.mjs"])),
  prompt: revision(`cli/lib/prompts/${stage}.mjs`),
});
const u2RequestSha = (stage, sourcePath, inputs, runId) => sha256(canonicalJson({
  stage, sourcePath, inputs: Object.fromEntries(Object.entries(inputs).filter(([path]) =>
    stage !== "research" || (path !== evidencePath(runId) && !path.startsWith(".onevideo/")))),
  ...(stage === "research" && { limits: SOURCE_LIMITS }),
}));

function researchTopic(read) {
  const topic = jsonFile(read(PRODUCT), PRODUCT);
  const schema = loadSchema("topic");
  if (validate(schema.$defs.selection, topic, schema).length || topic.selected.status !== "eligible") {
    throw new UserError("research requires an eligible applied topic selection");
  }
  return topic.selected.assessment;
}

function proposalInputs(read) {
  const selected = jsonFile(read(upstreamManifestPath("research")), "selected research inputs");
  const path = evidencePath(selected.runId);
  if (!Object.hasOwn(selected.inputs, path)) throw new UserError("proposal requires an applied U2 source evidence index");
  const evidence = jsonFile(read(path), path);
  const research = jsonFile(read(RESEARCH), RESEARCH);
  if (validateNamed("research", research).length || validateNamed("source-evidence", evidence).length) {
    throw new UserError("invalid applied research or evidence index");
  }
  return { research, evidence, path };
}

function u2Files(stage, projection) {
  return stage === "research" ? { [RESEARCH]: canonicalJson(projection.research) }
    : { [PROPOSAL]: projection.proposal, [INTENT]: projection.intentBytes ?? canonicalJson(projection.intent) };
}

function proposalProjection(read, inputPath) {
  const { research, evidence } = proposalInputs(read);
  const draft = inputPath ? readProposalDraft(read(inputPath)) : draftProposal(research, evidence);
  return { ...draft, outcome: { status: "awaiting-selection", reason: "human-selection-required" } };
}

function readProposalDraft(bytes) {
  if (!bytes || bytes.length > 128 * 1024) throw new UserError("proposal import is missing or exceeds 128 KiB");
  const draft = jsonFile(bytes, "proposal import");
  const intentBytes = typeof draft?.intent === "string" ? draft.intent : null;
  const intent = intentBytes === null ? draft?.intent : jsonFile(Buffer.from(intentBytes), "imported intent");
  if (!draft || Object.keys(draft).length !== 2 || typeof draft.proposal !== "string" || !draft.proposal.trim() ||
      validateNamed("intent", intent).length) throw new UserError("proposal import needs proposal Markdown and a valid intent object");
  return { proposal: draft.proposal, intent, ...(intentBytes !== null && { intentBytes }) };
}

function validateU2Projection(project, stage, projection, read) {
  if (stage === "research" && validateNamed("source-evidence", projection.evidence).length) {
    throw new UserError("invalid generated source evidence");
  }
  if (projection.outcome.status !== "awaiting-selection") return;
  const plan = stage === "research" ? { research: projection.research } : {
    research: jsonFile(read(RESEARCH), RESEARCH), intent: projection.intent,
  };
  const relevant = stage === "research" ? ["schema:research"] : ["schema:research", "schema:intent", "claim-source"];
  const error = checkProject(project, { plan }).errors.find(({ gate }) => relevant.includes(gate));
  if (error) throw new UserError(error.msg);
}

async function generateU2(project, stage, read, args) {
  check(upstreamBusyIssue(project.root));
  check(upstreamPrerequisiteIssue(project, stage));
  const dependencyPaths = upstreamAppliedDependencies(stage).flatMap((dep) => [...PRODUCTS[dep], upstreamManifestPath(dep)]);
  const frozen = Object.fromEntries(dependencyPaths.map((path) => [path, requiredInput(read, path)]));
  const inputPath = stage === "research" ? (args.sources ? briefPath(relative(project.root, resolve(args.sources))) : DEFAULT_SOURCES)
    : args.import ? briefPath(relative(project.root, resolve(args.import))) : null;
  const frozenRead = (path) => frozen[path] ?? null;
  if (inputPath) {
    if (inputPath.startsWith("plan/") && !inputPath.startsWith("plan/upstream/evidence/")) {
      throw new UserError("upstream inputs under plan/ must be in plan/upstream/evidence/");
    }
    frozen[inputPath] = requiredInput(read, inputPath);
  }
  const worksheet = stage === "research" ? researchWorksheet(frozen[inputPath]) : null;
  const topic = worksheet ? researchTopic(frozenRead) : null;
  if (!worksheet) {
    const path = evidencePath(jsonFile(frozenRead(upstreamManifestPath("research")), "selected research inputs").runId);
    frozen[path] = requiredInput(read, path);
    proposalInputs(frozenRead);
    if (inputPath) readProposalDraft(frozenRead(inputPath));
  }
  const queries = worksheet?.sources.map(({ url }) => url) ?? [];
  const providerFor = (source) => source.snapshot ? "local-snapshot" : "public-http";
  const providers = worksheet ? [...new Set(worksheet.sources.map(providerFor))]
    : [inputPath ? "author-import" : "deterministic-proposal"];
  const targets = [...PRODUCTS[stage], upstreamManifestPath(stage)];
  if (args.plan) return {
    status: "planned", stage, inputs: hashes(frozen), targets, queries, providers,
    localSnapshots: worksheet?.sources.flatMap(({ snapshot }) => snapshot ? [snapshot] : []) ?? [],
  };
  const base = Object.fromEntries(targets.map((path) => {
    const bytes = read(path);
    return [path, bytes === null ? null : sha256(bytes)];
  }));
  const runId = randomUUID();
  const paths = runPaths(runId);
  const versions = u2Versions(stage);
  const result = worksheet ? await collectSources(worksheet.sources, { read }) : null;
  const snapshots = result?.snapshots ?? [];
  const projection = worksheet ? projectResearch(topic, worksheet, snapshots) : proposalProjection(frozenRead, inputPath);
  validateU2Projection(project, stage, projection, frozenRead);
  const incomplete = projection.incomplete === true;
  const evidence = worksheet && projection.outcome.status === "awaiting-selection" ? canonicalJson(projection.evidence) : null;
  if (evidence !== null) frozen[evidencePath(runId)] = evidence;
  const inputs = hashes(frozen);
  for (const [path, bytes] of result?.localInputs ?? []) {
    inputs[path] = sha256(bytes);
    if (!incomplete) frozen[path] = bytes;
  }
  const identity = { version: 1, stage, runId, projectId: project.config.upstream.projectId };
  const manifest = { ...identity, inputs, base, products: hashes(u2Files(stage, projection)) };
  const response = incomplete ? null : canonicalJson({ inputPath, snapshots });
  const run = {
    ...identity, versions, operation: inputPath && stage === "proposal" ? "import" : "generate",
    outcome: projection.outcome, queries, snapshotAt: new Date().toISOString(), retrievedAt: snapshots.at(-1)?.retrievedAt ?? null,
    providers: providers.map((provider) => {
      const sources = worksheet?.sources.filter((source) => providerFor(source) === provider);
      const successful = sources?.some((source) => snapshots.some(({ id }) => id === source.id));
      const attempted = sources?.some((source) => source.license.excerpt && (source.snapshot || source.access));
      return { provider, model: null, outcome: !worksheet || successful ? "used" : attempted ? "failed" : "skipped" };
    }),
    requestSha256: u2RequestSha(stage, inputPath, inputs, runId), parameters: {},
    inputs: { path: paths.inputs, sha256: sha256(canonicalJson(manifest)) },
    replay: incomplete ? { status: "incomplete", reason: "licensed original snapshots unavailable; review sources manually" } : {
      status: "complete", response: { path: paths.response, sha256: sha256(response) },
      projectionSha256: sha256(canonicalJson(projection)),
    },
  };
  publishRun(project, read, paths, { run, manifest, frozen, response, projection, evidence });
  return { status: projection.outcome.status, stage, runId, runPath: paths.run, projection };
}

function replayU2(project, stage, read, runId) {
  const paths = runPaths(runId);
  const run = jsonFile(read(paths.run), paths.run);
  if (validateNamed("upstream-run", run).length || run.inputs.path !== paths.inputs) throw new UserError("invalid upstream run");
  const manifestBytes = requiredInput(read, paths.inputs);
  if (sha256(manifestBytes) !== run.inputs.sha256) throw new UserError("upstream hash-mismatch: " + paths.inputs);
  const manifest = jsonFile(manifestBytes, paths.inputs);
  if (validateNamed("upstream-inputs", manifest).length) throw new UserError("invalid upstream inputs");
  const response = run.replay.status === "complete" ? requiredInput(read, paths.response) : null;
  if (response && (run.replay.response.path !== paths.response || sha256(response) !== run.replay.response.sha256)) {
    throw new UserError("upstream hash-mismatch: " + paths.response);
  }
  const { inputPath, snapshots } = response ? jsonFile(response, paths.response) : {};
  const result = replayUpstreamRun({
    run,
    expected: {
      projectId: project.config.upstream.projectId, stage, runId, versions: u2Versions(stage),
      requestSha256: response ? u2RequestSha(stage, inputPath, manifest.inputs, runId) : run.requestSha256,
    },
    readFrozen: (path) => path === paths.inputs ? manifestBytes : path === paths.response ? response : read(paths.frozen(path)),
    projectResponse: ({ inputs }) => {
      const frozenRead = (path) => Object.hasOwn(inputs, path) ? inputs[path] : null;
      const projection = stage === "research"
        ? projectResearch(researchTopic(frozenRead), researchWorksheet(frozenRead(inputPath)), snapshots)
        : proposalProjection(frozenRead, inputPath);
      const index = frozenRead(evidencePath(runId));
      if (stage === "research" && projection.outcome.status === "awaiting-selection" &&
          canonicalJson(projection.evidence) !== index?.toString()) throw new UserError("evidence index does not match");
      validateU2Projection(project, stage, projection, frozenRead);
      return projection;
    },
  });
  if (result.status === "replayed" && (canonicalJson(run.outcome) !== canonicalJson(result.projection.outcome) ||
      canonicalJson(manifest.products) !== canonicalJson(hashes(u2Files(stage, result.projection))))) {
    throw new UserError("upstream run projection metadata does not match");
  }
  return { ...result, stage, runId };
}

function applyU2(project, result) {
  const { stage, status, projection, manifest } = result;
  if (status !== "replayed" || projection.outcome.status !== "awaiting-selection") {
    throw new UserError(`cannot apply ${stage}: ${result.code ?? projection?.outcome.reason ?? status}`);
  }
  const files = u2Files(stage, projection);
  applyUpstreamStage(project, manifest, files);
  return { status: "applied", stage, runId: result.runId, paths: Object.keys(files), approved: false };
}

function outputU2(result, json) {
  if (json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log([`Upstream ${result.stage}: ${result.status}`, result.runId, result.code, result.reason ?? result.projection?.outcome.reason]
      .filter(Boolean).join(" · "));
    if (result.status === "planned") console.log("No request or write. Targets: " + result.targets.join(", "));
    if (result.runPath) console.log(result.runPath);
    if (result.status === "applied") console.log(`${result.paths.join(", ")} (not approved)`);
    for (const question of result.projection?.research?.openQuestions ?? []) console.log(`未决：${question}`);
  }
  if (["blocked", "incomplete", "rejected"].includes(result.status)) process.exitCode = 1;
}

async function upstreamU2(args) {
  const stage = args._[0];
  const option = stage === "research" ? "sources" : "import";
  const has = (key) => Object.hasOwn(args, key);
  const value = (key) => typeof args[key] === "string" && args[key].trim().length > 0;
  const operation = ["plan", "replay", "apply"].filter(has);
  if (args._.length !== 1 || Object.keys(args).some((key) => !["_", option, "plan", "replay", "apply", "json"].includes(key)) ||
      operation.length > 1 || (has("json") && args.json !== true) || (has("plan") && args.plan !== true) ||
      (has(option) && (!value(option) || has("replay") || has("apply"))) ||
      ["apply", "replay"].some((key) => has(key) && (!value(key) || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(args[key])))) {
    throw new UserError(`usage: upstream ${stage} [--${option} <file>] [--plan | --replay <run-id> | --apply <run-id>] [--json]`);
  }
  try {
    const project = loadProject();
    if (!Object.hasOwn(project.config, "upstream")) throw new UserError("upstream is not enabled in onevideo.json");
    check(upstreamConfigIssue(project.config));
    const read = upstreamFileReader(project.root);
    const id = args.replay ?? args.apply;
    const result = id ? replayU2(project, stage, read, id) : await generateU2(project, stage, read, args);
    outputU2(args.apply ? applyU2(project, result) : result, args.json);
  } catch (error) {
    if (!args.json || !(error instanceof UserError)) throw error;
    outputU2({ stage, status: "blocked", reason: error.message }, true);
  }
}

export async function upstream(args) {
  if (["research", "proposal"].includes(args._[0])) return upstreamU2(args);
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
