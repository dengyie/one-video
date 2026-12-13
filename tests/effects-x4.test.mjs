import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { readJson } from "../cli/lib/core/project.mjs";
import { schemaGate } from "../cli/lib/review/gates.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { verifyTimeline, x4Storyboard } from "../examples/effects-boundary/acceptance.mjs";
import { estimatedTimings, ROOT } from "./helpers.mjs";

const example = (name, file) => readJson(join(ROOT, "examples", name, file));
const assets = example("p0-documentary", "plan/assets.json");

for (const [cut, project] of [["p0", "p0-documentary"], ["evidence", "effects-boundary"]]) {
  test(`X4 ${cut} changes just the authored boundary in both aspects`, async () => {
    const config = example(project, "onevideo.json");
    const script = example(project, "plan/script.json");
    const storyboard = example(project, "plan/storyboard.json");
    const timings = await estimatedTimings(script, config);
    for (const aspect of ["16:9", "9:16"]) {
      const [off, on] = [false, true].map((enabled) => {
        const board = x4Storyboard(storyboard, cut, enabled);
        assert.deepEqual(schemaGate("storyboard", board), []);
        const { timeline, errors } = compileTimeline({ config: { ...config, aspect }, authoredConfig: config,
          script, storyboard: board, assets, timings });
        assert.deepEqual(errors, []);
        return timeline;
      });
      const sample = verifyTimeline(off, on, cut);
      assert.equal(sample.center, on.scenes.find((s) => s.id === sample.incoming).from);
      assert.ok(sample.before < sample.first && sample.first < sample.center && sample.center < sample.last && sample.last < sample.after);
      if (cut === "p0") {
        assert.deepEqual(x4Storyboard(storyboard, cut, false), storyboard);
        assert.ok(on.sfx.some(({ sound }) => sound === "swish"), "keep the preceding chapter sound");
      }
    }
  });
}
