import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { ROOT, skipMissingTemplate } from "./helpers.mjs";

const template = join(ROOT, "template");

test("a four-row comment feed stays revealed during a title-only morph", {
  skip: skipMissingTemplate(join(template, "node_modules", "@remotion", "bundler"), "run npm run setup to load the renderer"),
}, async () => {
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
  const item = { id: "chat", type: "comment-feed", x: 960, y: 540, label: "Comments",
    entries: ["First", "Second", "Third", "Fourth"], morph: [{ t: 3, dur: 0.8, label: "New title" }] };
  const theme = { colors: { bg: "#fffaf0", accent: "#ca5578" }, fonts: { body: "sans-serif" } };
  for (const settled of [false, true]) {
    const html = renderToStaticMarkup(h(TimelineContext.Provider, { value: { theme } },
      h(SceneContext.Provider, { value: { id: "hud" } }, h(CanvasScene, { items: [{ ...item, settled }], floor: false }))));
    const fourthRows = [...html.matchAll(/<div style="opacity:([^;]+);[^"]*"><span[^>]*><\/span><span[^>]*>Fourth<\/span>/g)];
    assert.deepEqual(fourthRows.map(([, opacity]) => opacity), ["1", "1"]);
  }
});
