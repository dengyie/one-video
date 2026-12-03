import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { psnr } from "../cli/lib/review/psnr.mjs";
import { ROOT } from "./helpers.mjs";

const template = join(ROOT, "template");

test("render source lint catches remote dependencies and nondeterministic frame inputs", {
  skip: !existsSync(join(template, "node_modules", "@babel", "parser")) && "run npm run setup to install the render parser",
}, async () => {
  const { lintRenderSource, lintRenderTree } = await import("../template/render-lint.mjs");
  const source = `// fetch("https://example.test");
    window.fetch(path);
    globalThis["fetch"](path);
    new XMLHttpRequest();
    Math.random?.();
    Date["now"]();
    <Img src="https://example.test/a.png" />;
    const style = \`url(https://example.test/\${name})\`;
    <svg xmlns="http://www.w3.org/2000/svg" />;
    random("seed"); staticFile("image.png"); getCurrentFrame();`;
  const issues = lintRenderSource(source, "sample.tsx");
  assert.deepEqual(issues.map((s) => Number(s.split(":")[1])), [2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(lintRenderTree(join(template, "src")), []);
});

test("RGB PSNR rejects invalid buffers and distinguishes identical, near, and changed stills", () => {
  const before = Buffer.from([4, 100, 200]);
  assert.equal(psnr(before, before), Infinity);
  assert.ok(psnr(before, Buffer.from([6, 102, 202])) > 38);
  assert.ok(psnr(before, Buffer.from([4, 100, 255])) < 38);
  assert.throws(() => psnr(before, Buffer.alloc(1)), /equal/);
});

test("Postman keyframes match the checked-in PNG baselines", {
  skip: process.env.ONEVIDEO_RENDER_REGRESSION !== "1" && "requires Remotion, Chromium and Noto CJK; set ONEVIDEO_RENDER_REGRESSION=1",
}, async (t) => {
  const { postmanRegression } = await import("../template/render-regression.mjs");
  if ((await postmanRegression()).skipped) t.skip("Remotion is not installed");
});
