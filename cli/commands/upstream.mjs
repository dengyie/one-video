import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { search } from "../lib/assets/sources.mjs";
import { costPermission, projectCosts } from "../lib/core/costs.mjs";
import { MATERIALS, materialSources, materialUrl, parseMaterials, searchMaterials } from "../lib/core/materials.mjs";
import { loadProject, ONEVIDEO_ROOT, pipelineDef, UserError } from "../lib/core/project.mjs";
import { loadSchema, validate, validateNamed } from "../lib/core/schema.mjs";
import { applyUpstreamStage, approvedUpstreamMedia, loadState, upstreamPrerequisiteIssue, upstreamStageApproval, upstreamStoryboardMediaIssue } from "../lib/core/state.mjs";
import {
  canonicalJson, inspectUpstreamSelection, replayUpstreamRun, sha256, upstreamBusyIssue, upstreamCandidateIds,
  upstreamCandidateIssue, upstreamConfigIssue, upstreamRequiredApprovals, upstreamStages,
  upstreamAppliedDependencies, upstreamDirectInputs, upstreamFileReader, upstreamIssueText, upstreamManifestPath, upstreamMaterialsIssue,
  validateMaterialFiles, withUpstreamWriteLock,
  upstreamAssetPath, upstreamMediaHash,
  upstreamResearchEvidencePath as evidencePath,
} from "../lib/core/upstream-state.mjs";
import { collectSources, draftProposal, projectResearch, researchWorksheet, SOURCE_LIMITS } from "../lib/research/index.mjs";
import { checkProject } from "../lib/review/check.mjs";
import { claimEvidenceGate } from "../lib/review/gates-intent.mjs";
import { densityGate } from "../lib/review/gates-layout.mjs";
import { assetsGate, schemaGate, storyboardGate } from "../lib/review/gates-plan.mjs";
import { askForShots, parseCandidate, shotProvider, shotRequestSha, SHOT_PARAMETERS, validateShotPlan } from "../lib/shotplan/index.mjs";
import { materializeStoryboard } from "../lib/shotplan/materialize.mjs";
import { askForScript, projectScript, scriptFacts, scriptProvider, scriptRequestSha, SCRIPT_PARAMETERS } from "../lib/script/index.mjs";
import { scriptReview } from "../lib/script/review.mjs";
import { askForTopics, projectTopics, readTopicBrief, topicParameters, topicProvider, topicRequestSha } from "../lib/topic/index.mjs";

const STAGE = "topic";
const PRODUCT = "plan/upstream/topic.json";
const MANIFEST = upstreamManifestPath(STAGE);
const runPaths = (id, projectionFile = "candidates.json") => {
  const cache = `.onevideo/upstream/runs/${id}`;
  const candidates = `plan/upstream/candidates/${id}`;
  return {
    run: `${candidates}/run.json`, inputs: `${candidates}/inputs.json`, projection: `${candidates}/${projectionFile}`,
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
const LEGACY_TOPIC_RULES = "b0c650235af4b1f53eb73bafa3e1d2d738d8a60be67b06843dd0dc120a90ed9f";
const TOPIC_LIMITS_RULES = "76cba0d04ca094f5ccd50b6194dffc09d65ca27b52ea0e571074fd20b6c83554";

function topicReplayVersions(run) {
  const current = versions();
  if (current.rules.sha256 === TOPIC_LIMITS_RULES && run.versions.rules.sha256 === LEGACY_TOPIC_RULES &&
      canonicalJson(run.parameters) === canonicalJson(topicParameters())) {
    return { ...current, rules: { ...current.rules, sha256: LEGACY_TOPIC_RULES } };
  }
  return current;
}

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
  check(upstreamMaterialsIssue(project));
  const path = briefPath(relative(project.root, resolve(args.brief)));
  const briefBytes = read(path);
  const brief = readTopicBrief(schema, briefBytes);
  const provider = topicProvider(project.config);
  const { model, parameters } = provider;
  const requestSha256 = topicRequestSha(brief, provider, parameters);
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
    requestSha256, parameters, inputs: { path: paths.inputs, sha256: sha256(canonicalJson(manifest)) }, replay,
  };
  publishRun(project, read, paths, { run, manifest, frozen: { [path]: briefBytes }, response, projection });
  return { status: outcome.status, reason: outcome.reason, runId, runPath: paths.run, candidates: projection?.candidates ?? [] };
}

function replayTopic(project, read, schema, runId) {
  const paths = runPaths(runId);
  const run = jsonFile(read(paths.run), paths.run);
  if (validateNamed("upstream-run", run).length || run.providers.length !== 1 || !run.providers[0].model ||
    run.inputs.path !== paths.inputs || canonicalJson(run.parameters) !== canonicalJson(topicParameters(run.parameters))) {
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
      projectId: project.config.upstream.projectId, stage: STAGE, runId, versions: topicReplayVersions(run),
      requestSha256: topicRequestSha(brief, run.providers[0], run.parameters),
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
// Pre-U3 used the digest of the entire command module in the U2 rules revision.
const LEGACY_U2_COMMAND = "6f758712b476ce88e87cf2a0cee408fe51a5575dfb585f85ecfa24ea917c12aa";
// Compatible command revisions with unchanged frozen projection rules.
const U2_COMPATIBLE_V2_COMMANDS = {
  research: ["fa746df48f37b28fd7ca03fd08a31281bc51639933b86db6f8ffc3297c84e561",
    "2727a5d474125e454ad8816be75ec7085a163e5df5e1ba2f57a0abc3971ac5d4"],
  proposal: ["69be6ecb421af6b880abd690d58df07aa4d30935b58202c6fcfecdb08cfad9db",
    "70d6470d3c07613189e3770c5aff0119c97f9daa005a836dbf3bd06c3f70e5eb",
    "8f4e2fa13861c4ed1cc9a9a6e960f176978bca3581d4041d4d89f56cdcbe0e7a"],
};
const u2Versions = (stage, legacy = false, commandFingerprint) => ({
  schema: revision("schemas/research.schema.json", "schemas/source-evidence.schema.json",
    stage === "research" ? "schemas/research-sources.schema.json" : "schemas/intent.schema.json"),
  rules: {
    version: legacy ? "1" : "2",
    sha256: sha256(canonicalJson([
      legacy ? LEGACY_U2_COMMAND : commandFingerprint ?? sha256(canonicalJson([
        { stage, products: PRODUCTS[stage], sources: DEFAULT_SOURCES },
        ...[u2RequestSha, generateU2, replayU2, u2Files, validateU2Projection,
          ...(stage === "research" ? [researchTopic] : [proposalProjection, researchInputs, readProposalDraft])]
          .map((rule) => rule.toString()),
      ])),
      ...["index", ...(stage === "research" ? ["sources", "verify"] : ["proposal"])]
        .map((name) => sha256(readFileSync(join(ONEVIDEO_ROOT, "cli/lib/research", name + ".mjs")))),
    ])),
  },
  prompt: revision(`cli/lib/prompts/${stage}.mjs`),
});

function u2ReplayVersions(stage, rules) {
  const current = u2Versions(stage, rules.version === "1");
  if (rules.version !== "2" || rules.sha256 === current.rules.sha256) return current;
  return U2_COMPATIBLE_V2_COMMANDS[stage].map((fingerprint) => u2Versions(stage, false, fingerprint))
    .find(({ rules: historical }) => historical.sha256 === rules.sha256) ?? current;
}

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

function researchInputs(read) {
  const selected = jsonFile(read(upstreamManifestPath("research")), "selected research inputs");
  const path = evidencePath(selected.runId);
  if (!Object.hasOwn(selected.inputs, path)) throw new UserError("requires an applied U2 source evidence index");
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
  const { research, evidence } = researchInputs(read);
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
  const dependencyPaths = [...upstreamDirectInputs(stage),
    ...upstreamAppliedDependencies(stage).flatMap((dep) => [...PRODUCTS[dep], upstreamManifestPath(dep)])];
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
  if (worksheet) materialSources(parseMaterials(frozen[MATERIALS]), worksheet.sources);
  const topic = worksheet ? researchTopic(frozenRead) : null;
  if (!worksheet) {
    const path = evidencePath(jsonFile(frozenRead(upstreamManifestPath("research")), "selected research inputs").runId);
    frozen[path] = requiredInput(read, path);
    researchInputs(frozenRead);
    if (inputPath) readProposalDraft(frozenRead(inputPath));
  }
  const queries = worksheet?.sources.map(({ url }) => url) ?? [];
  const providerFor = (source) => source.snapshot ? "local-snapshot" : "public-http";
  const providers = worksheet ? [...new Set(worksheet.sources.map(providerFor))]
    : [inputPath ? "author-import" : "deterministic-proposal"];
  const external = worksheet?.sources.some((source) => source.license.excerpt && source.access === "public-free") ?? false;
  const targets = [...PRODUCTS[stage], upstreamManifestPath(stage)];
  if (args.plan) return {
    status: "planned", stage, inputs: hashes(frozen), targets, queries, providers, external,
    localSnapshots: worksheet?.sources.flatMap(({ snapshot }) => snapshot ? [snapshot] : []) ?? [],
  };
  if (args.offline && external) throw new UserError("public retrieval requires --allow-network; provide local licensed snapshots for offline research");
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
      projectId: project.config.upstream.projectId, stage, runId, versions: u2ReplayVersions(stage, run.versions.rules),
      requestSha256: response ? u2RequestSha(stage, inputPath, manifest.inputs, runId) : run.requestSha256,
    },
    readFrozen: (path) => path === paths.inputs ? manifestBytes : path === paths.response ? response : read(paths.frozen(path)),
    projectResponse: ({ inputs }) => {
      const frozenRead = (path) => Object.hasOwn(inputs, path) ? inputs[path] : null;
      const worksheet = stage === "research" ? researchWorksheet(frozenRead(inputPath)) : null;
      if (worksheet) materialSources(parseMaterials(frozenRead(MATERIALS)), worksheet.sources);
      const projection = worksheet
        ? projectResearch(researchTopic(frozenRead), worksheet, snapshots)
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

const SCRIPT = "plan/script.json";
const SCRIPT_MANIFEST = upstreamManifestPath("script");
const SCRIPT_CONFIG = "onevideo.json";
const scriptVersions = () => ({
  schema: revision("schemas/script-draft.schema.json", "schemas/script.schema.json", "schemas/research.schema.json",
    "schemas/source-evidence.schema.json", "schemas/intent.schema.json", "schemas/project.schema.json", "schemas/materials.schema.json"),
  rules: revision("cli/lib/script/index.mjs", "cli/lib/script/claims.mjs", "cli/lib/core/text.mjs",
    "cli/lib/review/gates-plan.mjs", "cli/lib/review/gates-intent.mjs", "cli/lib/review/gates-pacing.mjs",
    "cli/lib/captions/lines.mjs", "cli/lib/captions/gate.mjs"),
  prompt: revision("cli/lib/prompts/script.mjs"),
});

function scriptContext(read) {
  const { research, evidence, path } = researchInputs(read);
  const intent = jsonFile(read(INTENT), INTENT);
  const config = jsonFile(read(SCRIPT_CONFIG), SCRIPT_CONFIG);
  const proposal = requiredInput(read, PROPOSAL).toString();
  check(upstreamConfigIssue(config));
  if (validateNamed("intent", intent).length || !proposal.trim()) throw new UserError("script requires a valid reviewed proposal and intent");
  const facts = scriptFacts(research, evidence, intent);
  const materials = parseMaterials(read(MATERIALS));
  const bySource = materialSources(materials, evidence.sources.map(({ id, canonicalUrl }) => ({ id, url: canonicalUrl })));
  return { research, intent, config, proposal, facts, materials, bySource, evidencePath: path };
}

function scriptDiff(before, after) {
  let previous;
  try { previous = JSON.parse(before?.toString()); canonicalJson(previous); }
  catch { previous = null; }
  const change = (left, right) => canonicalJson(left) === canonicalJson(right) ? [] : [{ before: left, after: right }];
  const byId = new Map((Array.isArray(previous?.scenes) ? previous.scenes : []).filter((scene) => scene?.id).map((scene) => [scene.id, scene]));
  const next = new Map(after.scenes.map((scene) => [scene.id, scene]));
  return {
    baseline: before === null ? "missing" : validateNamed("script", previous).length ? "invalid" : "script",
    metadata: change({ title: previous?.title ?? null, summary: previous?.summary ?? null, lexicon: previous?.lexicon ?? null },
      { title: after.title, summary: after.summary ?? null, lexicon: after.lexicon ?? null }),
    order: change([...byId.keys()], [...next.keys()]),
    scenes: [...new Set([...byId.keys(), ...next.keys()])].flatMap((id) =>
      change(byId.get(id) ?? null, next.get(id) ?? null).map((entry) => ({ id, ...entry }))),
  };
}

function scriptCandidate(context, bytes, previous) {
  const projection = projectScript(context, bytes);
  if (!projection.script) return projection;
  const { script, warnings } = projection;
  const plan = { research: context.research, intent: context.intent, script };
  const relevant = new Set(["schema:project", "schema:script", "schema:research", "schema:intent",
    "claim-source", "facts", "budget", "captions", "question"]);
  const issues = checkProject({ config: context.config }, { plan }).issues.filter(({ gate }) => relevant.has(gate));
  const error = issues.find(({ level }) => level === "error");
  if (error) return { version: 1, outcome: { status: "rejected", reason: error.msg }, issues };
  return { ...projection, warnings: [...warnings, ...issues], diff: scriptDiff(previous, script) };
}

function scriptFiles(projection, previous) {
  if (!projection.script) return { [SCRIPT]: canonicalJson(projection.outcome) };
  const bytes = canonicalJson(projection.script);
  try { if (canonicalJson(JSON.parse(previous?.toString())) === bytes) return { [SCRIPT]: previous }; }
  catch { /* Keep the canonical projection. */ }
  return { [SCRIPT]: bytes };
}

async function generateScript(project, read, args) {
  check(upstreamBusyIssue(project.root));
  check(upstreamPrerequisiteIssue(project, "script"));
  const researchManifest = upstreamManifestPath("research");
  const proposalManifest = upstreamManifestPath("proposal");
  const selectedEvidence = evidencePath(jsonFile(read(researchManifest), researchManifest).runId);
  const input = args.import ? briefPath(relative(project.root, resolve(args.import))) : null;
  if (input?.startsWith("plan/") || input === SCRIPT_CONFIG) throw new UserError("script draft import must be outside plan/ and onevideo.json");
  const frozen = Object.fromEntries([MATERIALS, SCRIPT_CONFIG, PROPOSAL, INTENT, RESEARCH, researchManifest, proposalManifest, selectedEvidence,
    ...(input ? [input] : [])].map((path) => [path, requiredInput(read, path)]));
  const context = scriptContext((path) => frozen[path] ?? null);
  const provider = input ? { provider: "author-import", model: null } : scriptProvider(context.config);
  const requestSha256 = scriptRequestSha(context, provider);
  const inputs = hashes(frozen);
  const targets = [SCRIPT, SCRIPT_MANIFEST];
  if (args.plan) return {
    status: "planned", stage: "script", inputs, targets, requestSha256, provider: provider.provider, model: provider.model,
    ...(input ? {} : { costCapability: `llm/${provider.model}` }),
  };
  const previous = read(SCRIPT);
  const selected = read(SCRIPT_MANIFEST);
  const base = { [SCRIPT]: previous === null ? null : sha256(previous), [SCRIPT_MANIFEST]: selected === null ? null : sha256(selected) };
  const runId = randomUUID(), paths = runPaths(runId, "script-draft.json"), snapshotAt = new Date().toISOString();
  const versions = scriptVersions();
  let response = null, reason, providerOutcome;
  try {
    response = input ? frozen[input] : await askForScript(context, provider, projectCosts(project));
    providerOutcome = "used";
  } catch (error) {
    providerOutcome = error instanceof UserError ? "skipped" : "failed";
    reason = providerOutcome === "skipped" ? error.message : "script LLM request failed or returned no usable text";
  }
  const retrievedAt = response === null || input ? null : new Date().toISOString();
  const projection = response === null ? null : scriptCandidate(context, response, previous);
  const outcome = projection?.outcome ?? { status: "blocked", reason };
  const identity = { version: 1, stage: "script", runId, projectId: project.config.upstream.projectId };
  const manifest = { ...identity, inputs, base, products: hashes(scriptFiles(projection ?? { outcome }, previous)) };
  const run = {
    ...identity, versions, operation: input ? "import" : "generate", outcome, queries: [], snapshotAt, retrievedAt,
    providers: [{ provider: provider.provider, model: provider.model, outcome: providerOutcome }],
    requestSha256, parameters: input ? {} : SCRIPT_PARAMETERS,
    inputs: { path: paths.inputs, sha256: sha256(canonicalJson(manifest)) },
    replay: projection === null ? { status: "incomplete", reason } : {
      status: "complete", response: { path: paths.response, sha256: sha256(response) }, projectionSha256: sha256(canonicalJson(projection)),
    },
  };
  publishRun(project, read, paths, { run, manifest, frozen: { ...frozen, ...(previous === null ? {} : { [SCRIPT]: previous }) }, response, projection });
  return { status: outcome.status, stage: "script", reason: outcome.reason, runId, runPath: paths.run, projection };
}

function replayScript(project, read, runId) {
  const paths = runPaths(runId);
  const run = jsonFile(read(paths.run), paths.run);
  if (validateNamed("upstream-run", run).length || run.providers.length !== 1 || run.inputs.path !== paths.inputs ||
      (run.replay.status === "complete" && run.replay.response.path !== paths.response)) throw new UserError("invalid script run");
  const imported = run.operation === "import";
  const provider = run.providers[0];
  if (imported !== (provider.model === null) || (imported && provider.provider !== "author-import") ||
      canonicalJson(run.parameters) !== canonicalJson(imported ? {} : SCRIPT_PARAMETERS)) throw new UserError("invalid script run provider");
  const manifestBytes = requiredInput(read, paths.inputs);
  if (sha256(manifestBytes) !== run.inputs.sha256) throw new UserError("upstream hash-mismatch: " + paths.inputs);
  const manifest = jsonFile(manifestBytes, paths.inputs);
  if (validateNamed("upstream-inputs", manifest).length) throw new UserError("invalid script input manifest");
  const frozen = new Map();
  const readFrozen = (path) => {
    if (!frozen.has(path)) frozen.set(path, read(paths.frozen(path)));
    return frozen.get(path);
  };
  const verifiedInput = (path) => {
    if (!Object.hasOwn(manifest.inputs, path)) return null;
    const bytes = readFrozen(path);
    if (bytes === null || sha256(bytes) !== manifest.inputs[path]) throw new UserError("upstream hash-mismatch: frozen " + path);
    return bytes;
  };
  const context = scriptContext(verifiedInput);
  const expectedPaths = [MATERIALS, SCRIPT_CONFIG, PROPOSAL, INTENT, RESEARCH, upstreamManifestPath("research"),
    upstreamManifestPath("proposal"), context.evidencePath];
  const extra = Object.keys(manifest.inputs).filter((path) => !expectedPaths.includes(path));
  if (extra.length !== Number(imported) || (imported && sha256(verifiedInput(extra[0])) !== run.replay.response?.sha256)) {
    throw new UserError("script run has unexpected frozen inputs");
  }
  const previous = manifest.base[SCRIPT] === null ? null : readFrozen(SCRIPT);
  if ((previous === null ? null : sha256(previous)) !== manifest.base[SCRIPT]) throw new UserError("upstream hash-mismatch: frozen " + SCRIPT);
  const result = replayUpstreamRun({
    run,
    expected: { projectId: project.config.upstream.projectId, stage: "script", runId, versions: scriptVersions(),
      requestSha256: scriptRequestSha(context, provider) },
    readFrozen: (path) => path === paths.inputs ? manifestBytes : path === paths.response ? read(path) : verifiedInput(path),
    projectResponse: ({ response }) => scriptCandidate(context, response, previous),
  });
  if (result.status === "replayed" && (canonicalJson(run.outcome) !== canonicalJson(result.projection.outcome) ||
      canonicalJson(manifest.products) !== canonicalJson(hashes(scriptFiles(result.projection, previous))))) {
    throw new UserError("script run projection metadata does not match");
  }
  return { ...result, stage: "script", runId };
}

function applyScript(project, read, result) {
  if (result.status !== "replayed" || result.projection.outcome.status !== "awaiting-selection") {
    throw new UserError(`cannot apply script: ${result.code ?? result.projection?.outcome.reason ?? result.status}`);
  }
  const files = scriptFiles(result.projection, read(SCRIPT));
  applyUpstreamStage(project, result.manifest, files);
  return { status: "applied", stage: "script", runId: result.runId, paths: Object.keys(files), approved: false };
}

const SHOTS = "plan/upstream/shots.json", BOARD = "plan/storyboard.json", ASSETS = "plan/assets.json";
const isBoard = (stage) => stage === "storyboard";
const shotProduct = (stage) => isBoard(stage) ? BOARD : SHOTS;
const shotVersions = (stage) => ({
  schema: revision("schemas/shot-plan.schema.json", "schemas/script.schema.json", "schemas/intent.schema.json",
    "schemas/research.schema.json", ...(isBoard(stage) ?
      ["schemas/storyboard-selection.schema.json", "schemas/storyboard.schema.json", "schemas/assets.schema.json"] : [])),
  rules: revision("cli/lib/shotplan/index.mjs", "cli/lib/core/text.mjs", ...(isBoard(stage) ?
    ["cli/lib/shotplan/materialize.mjs", "cli/lib/review/gates-plan.mjs", "cli/lib/review/gates-intent.mjs", "cli/lib/review/gates-layout.mjs"] : [])),
  prompt: revision(...(isBoard(stage) ? [] : ["cli/lib/prompts/shotplan.mjs"])),
});
const shotInputs = (stage, input) => [
  SCRIPT_CONFIG, SCRIPT, INTENT, RESEARCH,
  ...(isBoard(stage) ? [SHOTS, upstreamManifestPath("shots"), ASSETS] : [SCRIPT_MANIFEST]),
  ...(input ? [input] : []),
];

function shotContext(stage, read) {
  const validated = (schema, path) => parseCandidate(schema, requiredInput(read, path));
  const config = validated("project", SCRIPT_CONFIG);
  check(upstreamConfigIssue(config));
  const context = { config, script: validated("script", SCRIPT), intent: validated("intent", INTENT), research: validated("research", RESEARCH) };
  if (!isBoard(stage)) return context;
  if ((config.aspect ?? "16:9") !== "16:9" ||
      ((config.width || config.height) && config.width * 9 !== config.height * 16)) {
    throw new UserError("upstream storyboard requires a 16:9 main frame; portrait intent does not replace the main frame");
  }
  const shotBytes = requiredInput(read, SHOTS);
  return { ...context, shots: validateShotPlan(context, shotBytes), shotPlanSha256: sha256(shotBytes), assets: validated("assets", ASSETS) };
}

function shotDiff(previous, product) {
  let scenes;
  try { scenes = JSON.parse(previous?.toString())?.scenes; } catch { /* no valid baseline */ }
  const before = new Map((Array.isArray(scenes) ? scenes : []).filter((scene) => typeof scene?.id === "string").map((scene) => [scene.id, scene]));
  const after = new Map(product.scenes.map((scene) => [scene.id, scene]));
  return {
    order: { before: [...before.keys()], after: [...after.keys()] },
    scenes: [...new Set([...before.keys(), ...after.keys()])].flatMap((id) => {
      const left = before.get(id) ?? null, right = after.get(id) ?? null;
      return canonicalJson(left) === canonicalJson(right) ? [] : [{ id, before: left, after: right }];
    }),
  };
}

function shotCandidate(stage, context, response, previous, media) {
  try {
    if (!isBoard(stage)) {
      const shots = validateShotPlan(context, response);
      return { version: 1, outcome: { status: "awaiting-selection", reason: "human-shot-plan-review-required" }, shots,
        diff: shotDiff(previous, shots) };
    }
    const storyboard = materializeStoryboard(context, response, media);
    const usedAssets = new Set(storyboard.scenes.filter(({ type }) => type === "media").map(({ props }) => props.asset));
    const issues = [
      ...schemaGate("storyboard", storyboard),
      ...claimEvidenceGate(context.intent, context.script, storyboard),
      ...densityGate(storyboard, context.assets, context.config),
      ...storyboardGate(storyboard, context.script, context.config, context.assets).map((entry) =>
        entry.gate === "slideshow" ? { ...entry, level: "warn" } : entry),
      ...assetsGate({ items: context.assets.items.filter(({ id }) => usedAssets.has(id)) }, context.config),
    ];
    const error = issues.find(({ level }) => level === "error");
    if (error) return { version: 1, outcome: { status: "rejected", reason: error.msg }, issues };
    return { version: 1, outcome: { status: "awaiting-selection", reason: "human-storyboard-review-required" }, storyboard,
      diff: shotDiff(previous, storyboard), warnings: issues };
  } catch (error) {
    if (!(error instanceof UserError)) throw error;
    return { version: 1, outcome: { status: "rejected", reason: error.message } };
  }
}

function shotFiles(stage, projection, previous) {
  const product = projection[stage] ?? projection.outcome;
  const bytes = canonicalJson(product);
  if (projection[stage]) {
    try { if (canonicalJson(JSON.parse(previous?.toString())) === bytes) return { [shotProduct(stage)]: previous }; }
    catch { /* Keep the canonical projection. */ }
  }
  return { [shotProduct(stage)]: bytes };
}

function availableMediaHash(project, path) {
  try { return upstreamMediaHash(project.root, path); }
  catch { return null; }
}

function selectedMedia(project, context, response) {
  let selection;
  try { selection = parseCandidate("storyboard-selection", response); } catch { return { media: {} }; }
  const approved = approvedUpstreamMedia(project);
  const ids = new Set(selection.scenes.filter(({ type }) => type === "media").map(({ assetId }) => assetId));
  const paths = new Set(context.assets.items.filter(({ id }) => ids.has(id)).map(({ file }) => upstreamAssetPath(file)));
  const media = {};
  let unavailable;
  for (const path of paths) {
    if (!path || !Object.hasOwn(approved, path)) continue;
    const current = availableMediaHash(project, path);
    if (current === approved[path]) media[path] = approved[path];
    else unavailable ??= { path, current };
  }
  return { media, unavailable };
}

async function generateShots(project, stage, read, args) {
  check(upstreamBusyIssue(project.root));
  check(upstreamPrerequisiteIssue(project, stage));
  const input = args.import ? briefPath(relative(project.root, resolve(args.import))) : null;
  if (input?.startsWith("plan/") || input === SCRIPT_CONFIG) throw new UserError(`${stage} import must be outside plan/ and onevideo.json`);
  const targets = [shotProduct(stage), upstreamManifestPath(stage)];
  const frozen = Object.fromEntries(shotInputs(stage, input).map((path) => [path, requiredInput(read, path)]));
  const context = shotContext(stage, (path) => frozen[path] ?? null);
  const provider = input || isBoard(stage) ? { provider: "author-import", model: null } : shotProvider(context.config);
  const inputs = hashes(frozen);
  const { media, unavailable } = isBoard(stage) && input ? selectedMedia(project, context, frozen[input]) : { media: {} };
  const requestSha256 = shotRequestSha(context, provider, { inputs, media }, stage);
  if (args.plan && isBoard(stage) && input) {
    const projection = shotCandidate(stage, context, frozen[input], null, media);
    if (projection.outcome.status === "rejected") {
      const recovery = unavailable && (unavailable.current
        ? "; review the changed media and run onevideo approve assets"
        : "; restore the selected media or choose another approved asset");
      return { stage, ...projection.outcome, reason: projection.outcome.reason + (recovery || ""), projection };
    }
  }
  if (args.plan) return {
    status: "planned", stage, inputs, targets, requestSha256, provider: provider.provider, model: provider.model,
    ...(isBoard(stage) && { shotPlanSha256: context.shotPlanSha256, selectionRequired: !input, media }),
    ...(provider.model !== null && { costCapability: `llm/${provider.model}` }),
  };
  if (isBoard(stage) && !input) throw new UserError("storyboard requires --import <selection.json> with human asset or code choices");
  const previous = read(targets[0]), selected = read(targets[1]);
  const base = { [targets[0]]: previous === null ? null : sha256(previous), [targets[1]]: selected === null ? null : sha256(selected) };
  const runId = randomUUID(), paths = runPaths(runId, `${stage}-draft.json`), snapshotAt = new Date().toISOString();
  let response = null, reason, providerOutcome;
  try {
    response = input ? frozen[input] : await askForShots(context, provider, projectCosts(project));
    providerOutcome = "used";
  } catch (error) {
    providerOutcome = error instanceof UserError ? "skipped" : "failed";
    reason = providerOutcome === "skipped" ? error.message : "shots LLM request failed or returned no usable text";
  }
  const retrievedAt = response === null || input ? null : new Date().toISOString();
  const projection = response === null ? null : shotCandidate(stage, context, response, previous, media);
  const outcome = projection?.outcome ?? { status: "blocked", reason };
  const identity = { version: 1, stage, runId, projectId: project.config.upstream.projectId };
  const manifest = { ...identity, inputs, base, products: hashes(shotFiles(stage, projection ?? { outcome }, previous)),
    ...(isBoard(stage) && { media }) };
  const run = {
    ...identity, versions: shotVersions(stage), operation: input ? "import" : "generate", outcome, queries: [],
    snapshotAt, retrievedAt, providers: [{ provider: provider.provider, model: provider.model, outcome: providerOutcome }],
    requestSha256, parameters: input ? {} : SHOT_PARAMETERS,
    inputs: { path: paths.inputs, sha256: sha256(canonicalJson(manifest)) },
    replay: projection === null ? { status: "incomplete", reason } : {
      status: "complete", response: { path: paths.response, sha256: sha256(response) }, projectionSha256: sha256(canonicalJson(projection)),
    },
  };
  publishRun(project, read, paths, { run, manifest, frozen: { ...frozen, ...(previous === null ? {} : { [targets[0]]: previous }) },
    response, projection });
  return { status: outcome.status, stage, reason: outcome.reason, runId, runPath: paths.run, projection };
}

function replayShots(project, stage, read, runId) {
  const paths = runPaths(runId, `${stage}-draft.json`);
  const run = parseCandidate("upstream-run", requiredInput(read, paths.run));
  if (run.inputs.path !== paths.inputs || run.providers.length !== 1 ||
      (run.replay.status === "complete" && run.replay.response.path !== paths.response)) throw new UserError("invalid shots/storyboard run");
  const manifestBytes = requiredInput(read, paths.inputs);
  if (sha256(manifestBytes) !== run.inputs.sha256) throw new UserError("upstream hash-mismatch: " + paths.inputs);
  const manifest = parseCandidate("upstream-inputs", manifestBytes);
  const required = shotInputs(stage, null);
  const imports = Object.keys(manifest.inputs).filter((path) => !required.includes(path));
  const input = imports[0];
  if (imports.length !== (run.operation === "import" ? 1 : 0) || (isBoard(stage) && !input) ||
      required.some((path) => !Object.hasOwn(manifest.inputs, path)) ||
      (input && (briefPath(input).startsWith("plan/") || input === SCRIPT_CONFIG))) throw new UserError("invalid shots/storyboard inputs");
  const frozen = (path) => {
    const bytes = read(paths.frozen(path));
    if (bytes === null || sha256(bytes) !== manifest.inputs[path]) throw new UserError("upstream hash-mismatch: frozen " + path);
    return bytes;
  };
  const context = shotContext(stage, frozen);
  const provider = input ? { provider: "author-import", model: null } : shotProvider(context.config);
  if (run.providers[0].provider !== provider.provider || run.providers[0].model !== provider.model ||
      canonicalJson(run.parameters) !== canonicalJson(input ? {} : SHOT_PARAMETERS) ||
      (input && run.replay.response?.sha256 !== manifest.inputs[input])) throw new UserError("shots/storyboard provider metadata does not match");
  const productPath = shotProduct(stage), media = manifest.media ?? {};
  const previous = read(paths.frozen(productPath));
  if ((previous === null ? null : sha256(previous)) !== manifest.base[productPath]) {
    throw new UserError("upstream hash-mismatch: frozen " + productPath);
  }
  const result = replayUpstreamRun({
    run,
    expected: { projectId: project.config.upstream.projectId, stage, runId, versions: shotVersions(stage),
      requestSha256: shotRequestSha(context, provider, { inputs: manifest.inputs, media }, stage) },
    readFrozen: (path) => path === paths.inputs ? manifestBytes : path === paths.response ? read(path) : frozen(path),
    projectResponse: ({ response }) => shotCandidate(stage, context, response, previous, media),
  });
  if (result.status === "replayed" && (canonicalJson(run.outcome) !== canonicalJson(result.projection.outcome) ||
      canonicalJson(manifest.products) !== canonicalJson(hashes(shotFiles(stage, result.projection, previous))))) {
    throw new UserError("shots/storyboard run projection metadata does not match");
  }
  return { ...result, stage, runId };
}

function applyShots(project, read, result) {
  const { stage, runId } = result;
  if (result.status !== "replayed" || result.projection.outcome.status !== "awaiting-selection") {
    throw new UserError(`cannot apply ${stage}: ${result.code ?? result.projection?.outcome.reason ?? result.status}`);
  }
  const files = shotFiles(stage, result.projection, read(shotProduct(stage)));
  applyUpstreamStage(project, result.manifest, files);
  return { status: "applied", stage, runId, paths: Object.keys(files), approved: false };
}

function outputUpstream(result, json) {
  if (json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log([`Upstream ${result.stage}: ${result.status}`, result.runId, result.code, result.reason ?? result.projection?.outcome.reason]
      .filter(Boolean).join(" · "));
    if (result.status === "planned") console.log("No request or write. Targets: " + result.targets.join(", "));
    if (result.costCapability) console.log(`Requires cost rate ${result.costCapability} via ${result.provider}`);
    if (result.runPath) console.log(result.runPath);
    if (["script", "shots", "storyboard"].includes(result.stage) && result.runPath && result.projection) {
      console.log(result.runPath.replace(/run\.json$/, `${result.stage}-draft.json`));
    }
    if (result.shotPlanSha256) console.log("Shot plan SHA-256: " + result.shotPlanSha256);
    if (result.selectionRequired) console.log("Review assets or code visuals and supply --import <selection.json>.");
    if (result.status === "applied") console.log(`${result.paths.join(", ")} (not approved)`);
    for (const question of result.projection?.research?.openQuestions ?? []) console.log(`未决：${question}`);
  }
  if (["blocked", "incomplete", "rejected"].includes(result.status)) process.exitCode = 1;
}

function replayStage(project, stage, read, id) {
  if (stage === STAGE) return replayTopic(project, read, loadSchema("topic"), id);
  if (stage === "script") return replayScript(project, read, id);
  if (["shots", "storyboard"].includes(stage)) return replayShots(project, stage, read, id);
  return replayU2(project, stage, read, id);
}

function generateStage(project, stage, read, args) {
  if (stage === STAGE) return generateTopic(project, read, loadSchema("topic"), args);
  if (stage === "script") return generateScript(project, read, args);
  if (["shots", "storyboard"].includes(stage)) return generateShots(project, stage, read, args);
  return generateU2(project, stage, read, args);
}

const generationCommands = {
  topic: ["upstream", "next", "--execute", "topic", "--brief", "<brief.json>", "--allow-network"],
  research: ["upstream", "next", "--execute", "research", "--sources", "<sources.json>"],
  proposal: ["upstream", "next", "--execute", "proposal"],
  script: ["upstream", "next", "--execute", "script", "--import", "<script-draft.json>"],
  shots: ["upstream", "next", "--execute", "shots", "--import", "<shot-plan.json>"],
  storyboard: ["upstream", "next", "--execute", "storyboard", "--import", "<selection.json>"],
};

function candidateReason(run, projection) {
  if (run.stage === "research") {
    const sources = projection?.evidence?.sources ?? [];
    if (sources.some(({ status }) => status === "unavailable")) return "retrieval-missing";
    if (sources.some(({ status, license }) => status === "unlicensed" || !license?.snapshot) ||
        run.replay.status === "incomplete") return "license-restricted";
    return "evidence-unresolved";
  }
  if (run.outcome.status === "rejected") return "rejected";
  if (run.providers.some(({ outcome }) => outcome === "failed")) return "model-error";
  return "provider-blocked";
}

function inspectCandidates(project, read, selections, busy, state, storyboardReviewStops) {
  return upstreamCandidateIds(project.root).map((runId) => {
    const paths = runPaths(runId);
    const result = { runId, path: paths.run, stage: null, status: "blocked" };
    try {
      const bytes = read(paths.run);
      if (bytes === null) return { ...result, code: "interrupted-candidate", reason: "No committed run record; preserve it for inspection and generate a separate candidate" };
      const run = jsonFile(bytes, paths.run);
      if (validateNamed("upstream-run", run).length || run.runId !== runId || run.projectId !== project.config.upstream.projectId) {
        return { ...result, code: "invalid-run", reason: "Run metadata or project identity does not match" };
      }
      Object.assign(result, { stage: run.stage, snapshotAt: run.snapshotAt, versions: run.versions });
      if (selections[run.stage].runId === runId) return { ...result, status: "applied" };
      if (busy) return { ...result, code: busy.code, reason: upstreamIssueText(busy) };
      const replay = replayStage(project, run.stage, read, runId);
      if (replay.status === "blocked") return { ...result, code: replay.code, reason: replay.reason ?? replay.path };
      const projectionPath = ["script", "shots", "storyboard"].includes(run.stage) ? runPaths(runId, `${run.stage}-draft.json`).projection : paths.projection;
      if (replay.status === "replayed") {
        const displayed = read(projectionPath);
        if (displayed === null || sha256(displayed) !== run.replay.projectionSha256) {
          return { ...result, code: displayed === null ? "missing-file" : "hash-mismatch", reason: projectionPath };
        }
      }
      if (run.outcome.status !== "awaiting-selection") {
        const projection = replay.projection ?? (run.stage === "research" && read(paths.projection)
          ? jsonFile(read(paths.projection), paths.projection) : null);
        return { ...result, status: run.outcome.status, code: candidateReason(run, projection), reason: run.outcome.reason };
      }
      if (replay.status !== "replayed") return { ...result, code: replay.code, reason: replay.reason };
      const problem = upstreamCandidateIssue(project.root, replay.manifest);
      const mediaProblem = run.stage === "storyboard" && (!problem || Object.hasOwn(replay.manifest.media ?? {}, problem.path))
        ? upstreamStoryboardMediaIssue(project, state, replay.manifest.media) : null;
      if (mediaProblem?.code === "asset-approval-required") {
        storyboardReviewStops.set(runId, mediaProblem);
      }
      const stale = problem ?? mediaProblem;
      if (stale) return { ...result, status: "stale", code: stale.code, reason: upstreamIssueText(stale) };
      return { ...result, status: "awaiting-selection", ...(run.stage === STAGE && {
        choices: replay.projection.candidates.filter(({ status }) => status === "eligible").map(({ id }) => id),
      }) };
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      const code = error.message.startsWith("upstream hash-mismatch:") ? "hash-mismatch" : "invalid-run";
      return { ...result, code, reason: error.message };
    }
  }).sort((a, b) => (b.snapshotAt ?? "").localeCompare(a.snapshotAt ?? "") || a.runId.localeCompare(b.runId));
}

function inspectCost(project, providerFor) {
  try {
    return costPermission(project, `llm/${providerFor(project.config).model}`);
  } catch (error) {
    if (!(error instanceof UserError)) throw error;
    return { capability: null, status: "blocked", reason: error.message };
  }
}

function handoffInfo(project, read, stages, candidates) {
  const byId = new Map(candidates.map((candidate) => [candidate.runId, candidate]));
  const readProduct = (path) => jsonFile(read(path), path);
  const evidence = readProduct(evidencePath(stages.find(({ stage }) => stage === "research").runId));
  const assets = readProduct(ASSETS);
  const files = new Map(stages.flatMap(({ files }) => files).filter(({ current }) => current !== null)
    .map(({ path, current }) => [path, { path, sha256: current, private: path.startsWith(".onevideo/") }]));
  const media = stages.find(({ stage }) => stage === "storyboard").files.map(({ path }) => path);
  return {
    projectId: project.config.upstream.projectId,
    revisions: stages.filter(({ runId }) => runId).map(({ stage, runId }) => ({
      stage, runId, versions: byId.get(runId)?.versions ?? null,
    })),
    approvals: stages.flatMap(({ stage, approval }) => approval?.current ? [{ stage, ...approval.record }] : []),
    evidence: evidence.sources.map(({ id, url, license }) => ({ id, url, license })),
    media: assets.items.filter(({ file }) => media.includes(upstreamAssetPath(file)))
      .map(({ id, file, source, license }) => ({ id, file, source: source ?? null, license: license ?? null })),
    files: [...files.values()].sort((a, b) => a.path.localeCompare(b.path)),
    commands: [["build", "--plan"], ["build", "--mode", "preview"], ["approve", "preview"], ["render"], ["qc"]],
  };
}

function inspectFlow(project) {
  const read = upstreamFileReader(project.root);
  const busy = upstreamBusyIssue(project.root);
  const materials = upstreamMaterialsIssue(project);
  const pipeline = pipelineDef(project.config.pipeline, project.config);
  const state = loadState(project);
  const selections = Object.fromEntries(upstreamStages.map((stage) => [stage, inspectUpstreamSelection(project, stage)]));
  const storyboardReviewStops = new Map();
  const candidates = inspectCandidates(project, read, selections, busy, state, storyboardReviewStops);
  const pendingStoryboard = candidates.find(({ stage, status }) => stage === "storyboard" && status === "awaiting-selection") ??
    candidates.find(({ runId }) => storyboardReviewStops.has(runId));
  const cost = {
    topic: inspectCost(project, topicProvider),
    research: { status: "local-snapshots-or-explicit-public-free" },
    proposal: { status: "offline" },
    script: inspectCost(project, scriptProvider),
    shots: inspectCost(project, shotProvider),
    storyboard: { status: "offline-import" },
  };
  const order = [...upstreamStages.slice(0, -1), "assets", "storyboard"];
  let next = busy && { action: "recover", stage: null, code: busy.code, reason: upstreamIssueText(busy),
    command: ["upstream", "plan"], recovery: "Follow references/upstream-production.md before clearing any interrupted apply or lock" };
  const materialFile = !materials && read(MATERIALS);
  const materialRow = { stage: "materials", status: materials ? "awaiting-generation" : "reused", dependencies: [],
    requiresApprovals: [], runId: null, approval: null, problem: materials,
    files: [{ path: MATERIALS, expected: null, current: materialFile ? sha256(materialFile) : null }] };
  if (!next && materials) next = { action: "collect-materials", stage: "materials", code: materials.code,
    command: ["upstream", "materials", "run", "--import", "<manifest.json>"], reason: upstreamIssueText(materials) };
  const stages = order.map((stage) => {
    const selection = selections[stage];
    let approval = pipeline.stages.some(({ id, approval }) => id === stage && approval)
      ? upstreamStageApproval(project, stage, pipeline, state) : null;
    const dependency = selection ? upstreamPrerequisiteIssue(project, stage)
      : upstreamStageApproval(project, "script", pipeline, state).problem;
    const stageCandidates = candidates.filter((candidate) => candidate.stage === stage);
    const latest = stageCandidates.find((candidate) => candidate.status === "awaiting-selection");
    const failed = stageCandidates.find(({ status }) => ["blocked", "rejected"].includes(status));
    const applied = selection && !selection.problem;
    const missingSelection = selection?.problem?.code === "missing-file" && selection.problem.path === upstreamManifestPath(stage);
    const editedTopic = stage === STAGE && selection.files.some(({ path, expected, current }) =>
      path === PRODUCT && expected !== null && current !== null && expected !== current);
    if (stage === "assets" && approval?.current) {
      const locked = approval.record.media ?? {};
      const storyboard = selections.storyboard;
      const problem = storyboard.runId
        ? upstreamStoryboardMediaIssue(project, state, Object.fromEntries(storyboard.files
          .filter(({ path }) => Object.hasOwn(locked, path)).map(({ path, expected }) => [path, expected])))
        : storyboardReviewStops.get(pendingStoryboard?.runId);
      if (problem?.code === "asset-approval-required") approval = { ...approval, current: false, problem };
    }
    let status, action;
    if (busy || dependency) {
      status = "blocked";
      action = { action: "recover", code: (busy ?? dependency).code, command: ["upstream", "plan"],
        recovery: "Restore missing or changed inputs or finish the prerequisite review, then inspect again" };
    } else if (editedTopic) {
      status = "stale";
      action = { action: "recover", code: "edited-product", command: ["upstream", "plan"],
        recovery: "Restore the exact selected topic from a trusted copy before generating or selecting a replacement" };
    } else if (stage === "assets" || applied) {
      status = !approval || approval.current ? "reused" :
        approval.record ? "stale" : approval.hash ? "awaiting-approval" : "awaiting-generation";
      if (status !== "reused") {
        action = approval.hash ? { action: "approve", code: "human-review-required",
          command: stage === "script" ? ["upstream", "script", "--review"] : ["approve", stage] }
          : { action: "prepare-assets", code: "missing-assets", command: ["assets", "suggest", "--no-llm"] };
      }
    } else if (latest) {
      status = "awaiting-selection";
      action = { action: "select", code: "human-selection-required", runId: latest.runId,
        command: ["upstream", stage, "--apply", latest.runId, ...(stage === STAGE ? ["--select", "<topic-id>"] : [])] };
    } else {
      status = missingSelection ? failed ? "blocked" : "awaiting-generation" : "stale";
      action = { action: "generate", code: failed?.code ?? (missingSelection ? "no-current-candidate" : selection.problem?.code),
        ...(failed && { recovery: failed.reason }),
        command: generationCommands[stage] };
    }
    const problem = busy ?? dependency ?? selection?.problem ?? approval?.problem ?? null;
    if (!next && action) next = { stage, ...action, ...(problem && { reason: upstreamIssueText(problem) }) };
    return {
      stage, status, dependencies: selection ? upstreamAppliedDependencies(stage) : [],
      requiresApprovals: selection ? upstreamRequiredApprovals(stage) : ["script"],
      runId: selection?.runId ?? null,
      approval,
      files: selection?.files ?? [{ path: ASSETS, expected: null, current: approval?.hash ? sha256(read(ASSETS)) : null }], problem,
    };
  });
  next ??= { action: "handoff", stage: null, code: "upstream-reviewed", command: ["build", "--plan"] };
  const handoff = next.action === "handoff" ? handoffInfo(project, read, stages, candidates) : null;
  return { version: 1, status: next.action === "recover" ? "blocked" : handoff ? "ready" : "waiting",
    projectId: project.config.upstream.projectId, stages: [materialRow, ...stages], candidates, cost, next, handoff };
}

function outputFlow(flow, json) {
  if (json) console.log(JSON.stringify(flow, null, 2));
  else {
    for (const row of flow.stages ?? []) console.log(`${row.stage}: ${row.status}${row.problem ? " — " + upstreamIssueText(row.problem) : ""}`);
    for (const row of flow.candidates ?? []) console.log(`${row.stage ?? "candidate"} ${row.runId}: ${row.status}${row.code ? " — " + row.code : ""}`);
    if (flow.next) console.log(`Next (${flow.next.action}): onevideo ${flow.next.command.join(" ")}`);
    for (const [stage, policy] of Object.entries(flow.cost ?? {})) console.log(`Cost ${stage}: ${policy.status}${policy.reason ? " — " + policy.reason : ""}`);
    if (flow.next?.recovery) console.log(flow.next.recovery);
    if (flow.handoff) console.log("Upstream reviewed only; run downstream commands manually. Use --json for the handoff inventory.");
    if (flow.reason) console.log(flow.reason);
  }
  if (flow.status === "blocked") process.exitCode = 1;
}

async function upstreamFlow(args) {
  const command = args._[0];
  const stage = args.execute;
  const option = stage === STAGE ? "brief" : stage === "research" ? "sources" : "import";
  const value = (key) => typeof args[key] === "string" && args[key].trim().length > 0;
  const allowed = ["_", "json", ...(command === "next" ? ["execute", option, "allowNetwork"] : [])];
  if (args._.length !== 1 || Object.keys(args).some((key) => !allowed.includes(key)) ||
      ("json" in args && args.json !== true) || ("execute" in args && !upstreamStages.includes(stage)) ||
      (option in args && (!stage || !value(option))) || ("allowNetwork" in args && (!stage || args.allowNetwork !== true))) {
    throw new UserError("usage: upstream plan [--json] | upstream next [--execute <stage> [--brief|--sources|--import <file>] [--allow-network]] [--json]");
  }
  try {
    const project = loadProject();
    if (!Object.hasOwn(project.config, "upstream")) throw new UserError("upstream is not enabled in onevideo.json");
    check(upstreamConfigIssue(project.config, project.root));
    const flow = inspectFlow(project);
    if (!stage) return outputFlow(flow, args.json);
    if (flow.next.stage !== stage || flow.next.action !== "generate") {
      throw new UserError(`cannot execute ${stage}; the current stop is ${flow.next.action}: onevideo ${flow.next.command.join(" ")}`);
    }
    if (stage === STAGE && !value("brief")) throw new UserError("topic requires --brief <file>");
    if (stage === "storyboard" && !value("import")) throw new UserError("storyboard requires a human-reviewed --import <selection.json>");
    const read = upstreamFileReader(project.root);
    const options = { [option]: args[option], offline: !args.allowNetwork };
    const preflight = await generateStage(project, stage, read, { ...options, plan: true });
    if (preflight.status !== "planned") return outputUpstream(preflight, args.json);
    if (options.offline && (preflight.costCapability || preflight.external)) {
      throw new UserError("external requests require --allow-network; use an offline import or licensed local snapshots where supported");
    }
    if (preflight.costCapability) {
      const permission = costPermission(project, preflight.costCapability);
      if (permission.status === "blocked") throw new UserError(permission.reason);
    }
    const result = await generateStage(project, stage, read, options);
    outputUpstream({ ...result, stage, reason: result.reason ?? result.projection?.outcome.reason }, args.json);
  } catch (error) {
    if (!(error instanceof UserError)) throw error;
    outputFlow({ version: 1, status: "blocked", reason: error.message }, args.json);
  }
}

async function upstreamFormal(args) {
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
    check(upstreamConfigIssue(project.config, project.root));
    const read = upstreamFileReader(project.root);
    const id = args.replay ?? args.apply;
    const result = id ? replayStage(project, stage, read, id) : await generateStage(project, stage, read, args);
    const apply = () => stage === "script" ? applyScript(project, read, result) :
      ["shots", "storyboard"].includes(stage) ? applyShots(project, read, result) : applyU2(project, result);
    outputUpstream(args.apply ? apply() : result, args.json);
  } catch (error) {
    if (!args.json || !(error instanceof UserError)) throw error;
    outputUpstream({ stage, status: "blocked", reason: error.message, ...(["shots", "storyboard"].includes(stage) &&
      (args.apply || args.replay) && { runId: args.apply ?? args.replay }) }, true);
  }
}

async function materialsCommand(args) {
  const usage = "upstream materials run [--import <manifest.json>] [--query <topic> --allow-network] | add --import <source.json> | list";
  const [, command] = args._;
  const value = (key) => typeof args[key] === "string" && args[key].trim();
  const allowed = command === "run" ? ["import", "query", "allowNetwork"] : command === "add" ? ["import"] : [];
  if (args._.length !== 2 || !["run", "add", "list"].includes(command) ||
      Object.keys(args).some((key) => !["_", ...allowed].includes(key)) ||
      ("import" in args && !value("import")) || (command === "add" && !value("import")) ||
      (command === "run" && !value("import") && !value("query")) ||
      ("query" in args && (!value("query") || args.allowNetwork !== true)) || ("allowNetwork" in args && !value("query"))) {
    throw new UserError(usage);
  }
  const project = loadProject();
  if (!Object.hasOwn(project.config, "upstream")) throw new UserError("upstream is not enabled in onevideo.json");
  check(upstreamConfigIssue(project.config, project.root));
  check(upstreamBusyIssue(project.root));
  const read = upstreamFileReader(project.root);
  if (command === "list") {
    const manifest = parseMaterials(read(MATERIALS));
    console.log(JSON.stringify(manifest, null, 2));
    return;
  }
  const importedBytes = args.import && read(briefPath(relative(project.root, resolve(args.import))));
  const imported = args.import
    ? parseMaterials(command === "add" ? Buffer.from(JSON.stringify({
      version: 1, sources: [jsonFile(importedBytes, args.import)],
    })) : importedBytes) : null;
  const found = args.query ? await searchMaterials(args.query, search) : { sources: [], errors: [] };
  for (const error of found.errors) console.error(error);
  if (args.query && !found.sources.length && !imported) throw new UserError("no image candidates found; import curated materials instead");
  withUpstreamWriteLock(project.root, () => {
    const priorBytes = read(MATERIALS);
    const prior = !priorBytes || (command === "run" && imported) ? [] : parseMaterials(priorBytes).sources;
    const sources = [...prior, ...(imported?.sources ?? [])];
    const urls = new Set(sources.map(({ url }) => materialUrl(url)));
    for (const candidate of found.sources) {
      const url = materialUrl(candidate.url);
      if (urls.has(url)) continue;
      sources.push(candidate);
      urls.add(url);
    }
    const bytes = Buffer.from(JSON.stringify({ version: 1, sources }, null, 2) + "\n");
    const manifest = parseMaterials(bytes);
    validateMaterialFiles(project.root, manifest, { allowMissing: true });
    if (imported) validateMaterialFiles(project.root, imported);
    const dest = join(project.root, MATERIALS);
    const tmp = `${dest}.tmp-${process.pid}`;
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(tmp, bytes);
    renameSync(tmp, dest);
    console.log(`${MATERIALS}: ${sources.length} collected source(s)`);
  });
}

export async function upstream(args) {
  if (args._[0] === "materials") return materialsCommand(args);
  if (args._[0] === "script" && "review" in args) {
    if (args._.length !== 1 || args.review !== true || Object.keys(args).some((key) => !["_", "review"].includes(key))) {
      throw new UserError("usage: upstream script --review");
    }
    const project = loadProject();
    if (!Object.hasOwn(project.config, "upstream")) throw new UserError("upstream is not enabled in onevideo.json");
    const read = upstreamFileReader(project.root);
    const approval = upstreamStageApproval(project, "script");
    if (approval.problem && approval.problem.code !== "approval-required") check(approval.problem);
    check(upstreamPrerequisiteIssue(project, "script"));
    if (!approval.hash) throw new UserError("no applied script to review");
    const script = jsonFile(read(SCRIPT), SCRIPT);
    if (validateNamed("script", script).length) throw new UserError("invalid applied script");
    const markdown = scriptReview(script, scriptContext(read), approval.hash);
    if (upstreamStageApproval(project, "script").hash !== approval.hash) throw new UserError("script changed while preparing its review");
    console.log(markdown);
    return;
  }
  if (["plan", "next"].includes(args._[0])) return upstreamFlow(args);
  if (["research", "proposal", "script", "shots", "storyboard"].includes(args._[0])) return upstreamFormal(args);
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
  check(upstreamConfigIssue(project.config, project.root));
  const schema = loadSchema("topic");
  const read = upstreamFileReader(project.root);
  if (args.brief) return output(await generateStage(project, STAGE, read, args), args.json);
  const result = replayStage(project, STAGE, read, args.replay ?? args.apply);
  output(args.apply ? applyTopic(project, schema, result, args) : result, args.json);
}
