import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { schemaGate } from "../cli/lib/review/gates.mjs";
import { compileTimeline } from "../cli/lib/timeline/index.mjs";
import { ROOT, skipMissingTemplate } from "./helpers.mjs";

const template = join(ROOT, "template");
const skip = skipMissingTemplate(join(template, "node_modules", "@remotion", "bundler"), "run npm run setup to load the renderer");

async function loadCanvas() {
  const require = createRequire(join(template, "package.json"));
  const { build } = createRequire(require.resolve("@remotion/bundler"))("esbuild");
  const { outputFiles: [output] } = await build({
    stdin: { resolveDir: template, contents: `
      export { CanvasScene } from "./src/scenes/Canvas";
      export { SceneContext, TimelineContext } from "./src/engine/context";
    ` },
    bundle: true, platform: "node", format: "cjs", external: ["react"], write: false,
    plugins: [{ name: "test-frames", setup(build) {
      build.onResolve({ filter: /^remotion$/ }, () => ({ path: "remotion", namespace: "fake" }));
      build.onLoad({ filter: /.*/, namespace: "fake" }, () => ({ contents: `
        export const useCurrentFrame = () => 102;
        export const useVideoConfig = () => ({ width: 1920, height: 1080, fps: 30 });
        export const AbsoluteFill = ({ children }) => children;
        export const Img = () => null;
        export const staticFile = (file) => file;
      ` }));
    } }],
  });
  const { createElement: h } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const mod = { exports: {} };
  new Function("require", "module", output.text)(require, mod);
  const { CanvasScene, SceneContext, TimelineContext } = mod.exports;
  return (timeline, scene, props) => renderToStaticMarkup(h(TimelineContext.Provider, { value: timeline },
    h(SceneContext.Provider, { value: scene }, h(CanvasScene, props))));
}

test("a four-row comment feed stays revealed during a title-only morph", { skip }, async () => {
  const render = await loadCanvas();
  const item = { id: "chat", type: "comment-feed", x: 960, y: 540, label: "Comments",
    entries: ["First", "Second", "Third", "Fourth"], morph: [{ t: 3, dur: 0.8, label: "New title" }] };
  const theme = { colors: { bg: "#fffaf0", accent: "#ca5578" }, fonts: { body: "sans-serif" } };
  for (const settled of [false, true]) {
    const html = render({ theme }, { id: "hud" }, { items: [{ ...item, settled }], floor: false });
    const fourthRows = [...html.matchAll(/<div style="opacity:([^;]+);[^"]*"><span[^>]*><\/span><span[^>]*>Fourth<\/span>/g)];
    assert.deepEqual(fourthRows.map(([, opacity]) => opacity), ["1", "1"]);
  }
});

test("schema-valid canvas bars retain and render authored rings and sublabels", { skip }, async () => {
  const id = "score";
  const item = { id: "bar", type: "bar", x: 960, y: 540, w: 450, h: 75, label: "Score", value: 8, max: 10 };
  const render = await loadCanvas();
  const config = { style: "bright-coral", music: { enabled: false } };
  for (const annotations of [{ ring: true, sublabel: "Points earned" }, { ring: false, sublabel: "" }]) {
    const storyboard = { scenes: [{ id, type: "canvas", duration: 4, props: { items: [{ ...item, ...annotations }], floor: false } }] };
    assert.deepEqual(schemaGate("storyboard", storyboard), []);
    const { timeline, errors } = compileTimeline({ config, storyboard, script: { scenes: [{ id }] } });
    assert.deepEqual(errors, []);
    const [scene] = timeline.scenes;
    const [{ ring, sublabel }] = scene.props.items;
    assert.deepEqual({ ring, sublabel }, annotations);
    const html = render(timeline, scene, scene.props);
    assert.equal(/<span aria-hidden="true" style="position:absolute;inset:-/.test(html), ring);
    assert.equal(html.includes(">Points earned</div>"), Boolean(sublabel));
    const trackHeight = sublabel ? 16.25 : 26;
    assert.ok(html.includes(`height:${trackHeight}px;flex-shrink:0;`), "the compact track keeps its height");
  }
});
