import { createHash } from "node:crypto";
import { UserError } from "../core/project.mjs";
import { interval } from "./benchmark-checks.mjs";

export const dimensions = {
  script: "After one viewing, restate the question and conclusion; note whether claims show their limits.",
  pacing: "Do beats add information, with reveals and pauses landing at a meaningful moment?",
  narration: "Check names, numbers, units and negation; judge emphasis, voice consistency and natural delivery.",
  image: "Do the shots support the claims and distinguish archive, reconstruction and illustration? Check chart readability.",
  captions: "Check wording, speech sync, readability at target aspect and competing information.",
  sound: "Can you hear the dialogue? Do music, pauses and effects help the story?",
  delivery: "Judge observable sync and playback defects; this score does not certify technical gates.",
};
export const hardGates = ["facts", "rights", "identity", "legibility", "delivery"];
const sides = ["A", "B"];
const reviewers = ["R1", "R2"];
const preferences = [...sides, "no_preference", "not_covered"];
export const present = (value) => typeof value === "string" && !!value.trim();
const blank = (value) => value == null || (typeof value === "string" && !value.trim());
export const sha256 = (value) => createHash("sha256").update(value).digest("hex");
export const isSha256 = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export const hasCredit = (record) => present(record?.license) &&
  !/^(?:unknown|unlicensed|unclear|pending|n\/a|not.recorded)$/i.test(record.license.trim()) &&
  present(record.attribution ?? record.credit ?? record.author);

export function inventory(manifest) {
  return manifest.sources.flatMap(({ ranges, ...source }) => ranges.map(([fromSec, toSec], i) => ({
    ...source, id: `${source.id}:${i + 1}`, scope: { fromSec, toSec },
  })));
}

function validClearance(clearance, hash) {
  return clearance?.sha256 === hash && clearance.inventoryComplete === true && present(clearance.evidence) &&
    Array.isArray(clearance.assets) && clearance.assets.length > 0 &&
    clearance.assets.every((asset) => present(asset.id) && hasCredit(asset)) &&
    new Set(clearance.assets.map(({ id }) => id)).size === clearance.assets.length;
}

export function makeBlindSheets(manifest, { split, seed, pairs, clearances = [] }) {
  if (!["dev", "held-out"].includes(split) || !present(seed) || !Array.isArray(pairs)) {
    throw new UserError("Need split (dev or held-out), a nonempty seed, and pairs.");
  }
  const samples = new Map(inventory(manifest).filter((s) => s.split === split).map((s) => [s.id, s]));
  const lookup = new Map();
  const excluded = [];
  const assigned = new Set();
  for (const { sampleId, candidate } of pairs) {
    const sample = samples.get(sampleId);
    if (!sample) throw new UserError(`Sample ${sampleId} is not in the requested split.`);
    if (assigned.has(sampleId)) throw new UserError(`Duplicate comparison for ${sampleId}.`);
    assigned.add(sampleId);
    if (!isSha256(candidate?.sha256) || candidate.sha256 === sample.sha256 || !interval(candidate.scope)) {
      throw new UserError(`Candidate for ${sampleId} needs a different SHA-256 and an explicit media interval.`);
    }
    const baselineRights = clearances.find((entry) => validClearance(entry, sample.sha256));
    const baselineCatalogued = sample.eligibility === "eligible" && sample.rights?.length && sample.rights.every(hasCredit);
    if (!(baselineRights || baselineCatalogued) || !validClearance(candidate.clearance, candidate.sha256)) {
      excluded.push({ sampleId, scope: sample.scope, status: "not_covered",
        reason: "Need documented personal-use clearance and complete attributed asset inventory for both cuts." });
      continue;
    }
    const mediaIdentity = ({ sha256, scope: { fromSec, toSec } }) => [sha256, fromSec, toSec];
    const id = sha256(JSON.stringify([seed, split, sampleId, mediaIdentity(sample), mediaIdentity(candidate)])).slice(0, 20);
    lookup.set(id, { sampleId, aspect: sample.aspect, baseline: { sha256: sample.sha256, scope: sample.scope }, candidate });
  }
  const sheets = {}, key = {};
  for (const reviewer of reviewers) {
    const order = [...lookup.keys()].sort((a, b) =>
      sha256(JSON.stringify([seed, reviewer, "order", a])).localeCompare(sha256(JSON.stringify([seed, reviewer, "order", b]))));
    key[reviewer] = {};
    sheets[reviewer] = { reviewer, dimensions, scoreScale: "1 = poor; 3 = adequate; 5 = excellent", hardGates,
      preferenceOptions: preferences, trials: order.map((id) => {
        const { baseline, candidate, sampleId, aspect } = lookup.get(id);
        const first = parseInt(sha256(JSON.stringify([seed, id, "side"]))[0], 16) % 2;
        const candidateFirst = Boolean(first) !== (reviewer === "R2");
        const assignments = candidateFirst ? { A: "candidate", B: "baseline" } : { A: "baseline", B: "candidate" };
        const variants = { baseline, candidate };
        key[reviewer][id] = { sampleId, assignments, media: Object.fromEntries(sides.map((side) =>
          [side, { sha256: variants[assignments[side]].sha256, scope: variants[assignments[side]].scope }])) };
        return { id, aspect, preference: "not_covered", preferenceEvidence: "",
          sides: Object.fromEntries(sides.map((side) => [side, {
            media: `${id}-${side}.mp4`,
            scores: Object.fromEntries(Object.keys(dimensions).map((d) => [d, { score: null, evidence: "" }])),
            hard: Object.fromEntries(hardGates.map((gate) => [gate, { status: "not_covered", evidence: "" }])),
          }])) };
      }) };
  }
  for (const sample of samples.values()) if (!assigned.has(sample.id)) {
    excluded.push({ sampleId: sample.id, scope: sample.scope, status: "not_covered", reason: "No comparison supplied." });
  }
  return { schemaVersion: 1, sheets, key, excluded };
}

function evidenceEntry(entry, valid, isMissing) {
  if (blank(entry)) return { status: "not_covered" };
  if (typeof entry === "object" && !Array.isArray(entry)) {
    if (isMissing(entry)) return { status: "not_covered" };
    if (valid(entry) && present(entry.evidence)) return entry;
  }
  throw new UserError("A ballot observation needs a valid rating/status and evidence.");
}

function ballots(trials, key) {
  if (!Array.isArray(trials)) throw new UserError("Each ballot must have a trials array.");
  const byId = new Map();
  for (const trial of trials) {
    if (!Object.hasOwn(key, trial.id) || byId.has(trial.id)) throw new UserError("Unknown or duplicate review trial.");
    byId.set(trial.id, trial);
  }
  return byId;
}

const compare = (values, value) => ({ values,
  status: values.some((entry) => entry.status === "not_covered") ? "not_covered" :
    value(values[0]) === value(values[1]) ? "agreement" : "disagreement" });

export function aggregateBlindReviews(key, submissions) {
  const [one, two] = reviewers;
  if (!key?.[one] || !key?.[two] || !submissions) throw new UserError("Need an organizer key and submissions.");
  for (const reviewer of reviewers) if (submissions[reviewer] && submissions[reviewer].reviewer !== reviewer) {
    throw new UserError(`Ballot does not belong to ${reviewer}.`);
  }
  const entries = Object.fromEntries(reviewers.map((reviewer) => [reviewer, ballots(
    submissions[reviewer] === undefined ? [] : submissions[reviewer].trials, key[reviewer])]));
  return Object.keys(key[one]).map((id) => {
    const votes = reviewers.map((reviewer) => {
      const trial = entries[reviewer].get(id);
      const { assignments, media } = key[reviewer][id];
      const preference = trial?.preference ?? "not_covered";
      const pick = evidenceEntry({ status: assignments[preference] ?? preference, evidence: trial?.preferenceEvidence },
        () => preferences.includes(preference), ({ status }) => blank(status) || status === "not_covered");
      const byVariant = Object.fromEntries(sides.map((side) => {
        const ballot = trial?.sides?.[side];
        return [assignments[side], { media: media[side], dimensions: Object.fromEntries(Object.keys(dimensions).map((d) => [d,
          evidenceEntry(ballot?.scores?.[d], ({ score }) => Number.isInteger(score) && score >= 1 && score <= 5, ({ score }) => blank(score))])),
        hard: Object.fromEntries(hardGates.map((gate) => [gate, evidenceEntry(ballot?.hard?.[gate],
          ({ status }) => ["pass", "fail"].includes(status), ({ status }) => blank(status) || status === "not_covered")])) }];
      }));
      return { reviewer, pick, byVariant };
    });
    return { id, sampleId: key[two][id].sampleId,
      preference: compare(votes.map((v) => v.pick), (entry) => entry.status),
      variants: Object.fromEntries(["baseline", "candidate"].map((variant) => {
        const [r1, r2] = votes.map((v) => v.byVariant[variant]);
        return [variant, { media: r1.media,
          dimensions: Object.fromEntries(Object.keys(dimensions).map((d) => [d, compare([r1.dimensions[d], r2.dimensions[d]], (entry) => entry.score)])),
          hard: Object.fromEntries(hardGates.map((gate) => [gate, compare([r1.hard[gate], r2.hard[gate]], (entry) => entry.status)])) }];
      })) };
  });
}
