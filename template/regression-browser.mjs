import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { ensureBrowser } from "@remotion/renderer";

export const deniedHost = "onevideo-qc.invalid";
const deniedUrl = `http://${deniedHost}/onevideo-qc-fixture.png`;

export async function withRegressionBrowser(dir, run) {
  const browser = await ensureBrowser();
  if (!browser.path) throw new Error("Remotion Chromium is unavailable");
  const seen = new Set();
  const proxy = createServer((req) => {
    seen.add(req.url);
    req.socket.destroy();
  });
  proxy.on("connect", (req, socket) => {
    seen.add(req.url);
    socket.destroy();
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  try {
    const executable = join(dir, "qc-chrome");
    const flags = [`--proxy-server=http://127.0.0.1:${proxy.address().port}`, "--proxy-bypass-list=localhost;127.0.0.1;[::1]", "--disable-quic"];
    writeFileSync(executable, `#!${process.execPath}
const {spawn} = require("node:child_process");
const args = process.argv.slice(2).filter((arg) => !/^--(?:no-proxy-server|proxy-server|proxy-bypass-list)(?:=|$)/.test(arg));
const child = spawn(${JSON.stringify(browser.path)}, [...args, ...${JSON.stringify(flags)}], {stdio: "inherit"});
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => child.kill(signal));
child.on("exit", (code) => process.exit(code ?? 1));
`, { mode: 0o755 });
    const browserVersion = execFileSync(browser.path, ["--version"], { encoding: "utf8" }).trim();
    return await run({ executable, browserVersion, check({ negative = false } = {}) {
      if (negative && !seen.has(deniedUrl)) throw new Error("browser regression did not observe the expected blocked request");
      if (!negative && seen.has(deniedUrl)) throw new Error("unexpected non-local fixture request");
      const unexpected = [...seen].filter((url) => url !== (negative ? deniedUrl : null));
      if (unexpected.length) throw new Error(`unexpected browser requests: ${unexpected.join(", ")}`);
      seen.clear();
      return negative ? { blocked: deniedUrl } : { blocked: null };
    } });
  } finally {
    const closed = once(proxy, "close");
    proxy.close();
    await closed;
  }
}
