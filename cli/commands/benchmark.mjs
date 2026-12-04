import { readFileSync } from "node:fs";
import { fileSha256 } from "../lib/core/content-hash.mjs";
import { UserError } from "../lib/core/project.mjs";
import { aggregateBlindReviews, inventory, makeBlindSheets, sha256 } from "../lib/review/benchmark-ballots.mjs";
import { mergeBenchmarkEvidence } from "../lib/review/benchmark-evidence.mjs";

const samples = new URL("../../benchmarks/samples.json", import.meta.url);
const knownBad = new URL("../../benchmarks/known-bad.json", import.meta.url);
const json = (source) => JSON.parse(readFileSync(source, "utf8"));
const read = (path) => path === undefined ? undefined : json(path);

export function benchmark(args) {
  const [mode] = args._;
  let output;
  if (mode === "inventory") {
    const manifest = json(samples);
    output = { ...manifest, segments: inventory(manifest), knownBad: json(knownBad).cases };
  } else if (mode === "sheets") {
    if (!args.input) throw new UserError("Specify --input <pairs.json>.");
    const result = makeBlindSheets(json(samples), json(args.input));
    if (args.reviewer && !["R1", "R2"].includes(args.reviewer)) throw new UserError("Specify R1 or R2 as --reviewer.");
    output = args.reviewer ? result.sheets[args.reviewer] : result;
  } else if (mode === "aggregate") {
    if (!args.input) throw new UserError("Specify --input <ballots.json>.");
    const { key, submissions } = json(args.input);
    output = aggregateBlindReviews(key, submissions);
  } else if (mode === "merge") {
    const audioManifest = args.audioManifest ? readFileSync(args.audioManifest) : undefined;
    output = mergeBenchmarkEvidence({
      ...(read(args.input) ?? {}),
      timeline: read(args.timeline),
      timelineSha256: args.timeline ? fileSha256(args.timeline) : undefined,
      videoSha256: args.video ? fileSha256(args.video) : undefined,
      review: read(args.review),
      assets: read(args.assets),
      audioManifest: audioManifest && JSON.parse(audioManifest),
      audioManifestSha256: audioManifest && sha256(audioManifest),
    });
  } else {
    throw new UserError("Specify benchmark inventory, sheets, aggregate, or merge.");
  }
  console.log(JSON.stringify(output, null, 2));
}
