import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { UserError } from "../core/project.mjs";

export const SOURCE_LIMITS = { bytes: 256 * 1024, redirects: 2, timeoutMs: 6000, totalMs: 20000 };
const blocked = new BlockList();
for (const [address, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
]) blocked.addSubnet(address, bits, "ipv4");
for (const [address, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]) {
  blocked.addSubnet(address, bits, "ipv6");
}
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const publicAddress = (ip) => isIP(ip) === 4 ? !blocked.check(ip, "ipv4")
  : isIP(ip) === 6 && globalV6.check(ip, "ipv6") && !blocked.check(ip, "ipv6");

export function sourceUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new UserError("invalid source URL"); }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (value.length > 2048 || !/^https?:\/\//.test(value) || !["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      /[?#@\\\s\u0000-\u001f]/u.test(value) || url.port || /\.$/.test(host) ||
      (isIP(host) ? !publicAddress(host) : !host.includes(".") || /\.(?:localhost|local|internal|onion|test|invalid|example)$/i.test(host))) {
    throw new UserError("source URL must be public HTTP(S) without credentials, query, fragment or nonstandard port");
  }
  return url;
}

function openSource(url, { address, family, signal }) {
  const request = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = request(url, {
      agent: false, signal, headers: { Accept: "text/plain", "Accept-Encoding": "identity", "User-Agent": "OneVideoResearch/1.0" },
      lookup: (_host, options, done) => options.all ? done(null, [{ address, family }]) : done(null, address, family),
    }, resolve);
    req.on("error", reject);
    req.end();
  });
}

async function resolveWithin(lookup, host, signal) {
  signal.throwIfAborted();
  let timer;
  const abort = () => timer(signal.reason);
  try {
    return await Promise.race([
      lookup(host, { all: true, verbatim: true }),
      new Promise((_, reject) => { timer = reject; signal.addEventListener("abort", abort, { once: true }); }),
    ]);
  } finally { signal.removeEventListener("abort", abort); }
}

export async function fetchSource(raw, { lookup = dnsLookup, open = openSource, deadline, limits = SOURCE_LIMITS } = {}) {
  const initial = sourceUrl(raw);
  let url = initial;
  const timeout = AbortSignal.timeout(limits.timeoutMs);
  const signal = deadline ? AbortSignal.any([timeout, deadline]) : timeout;
  for (let redirects = 0; ; redirects++) {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await resolveWithin(lookup, host, signal);
    if (!addresses.length || addresses.some(({ address, family }) => isIP(address) !== family || !publicAddress(address))) {
      throw new UserError("source did not resolve exclusively to public addresses");
    }
    signal.throwIfAborted();
    const response = await open(url, { ...addresses[0], signal });
    try {
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        if (redirects >= limits.redirects || !response.headers.location) throw new UserError("source redirect limit exceeded");
        const next = sourceUrl(new URL(response.headers.location, url).href);
        if (next.hostname !== initial.hostname || (url.protocol === "https:" && next.protocol !== "https:")) {
          throw new UserError("source redirect left the approved origin");
        }
        url = next;
        continue;
      }
      if (response.statusCode !== 200 || !/^text\/plain(?:\s*;|$)/i.test(response.headers["content-type"] ?? "") ||
          ![undefined, "identity"].includes(response.headers["content-encoding"])) {
        throw new UserError("source requires a public UTF-8 text original or a licensed local text extraction");
      }
      if (Number(response.headers["content-length"]) > limits.bytes) throw new UserError("source exceeds response byte limit");
      const chunks = [];
      let length = 0;
      for await (const chunk of response) {
        length += chunk.length;
        if (length > limits.bytes) throw new UserError("source exceeds response byte limit");
        chunks.push(chunk);
      }
      return { finalUrl: url.href, bytes: Buffer.concat(chunks) };
    } finally { response.destroy(); }
  }
}

export function sourceText(bytes) {
  if (!bytes?.length || bytes.length > SOURCE_LIMITS.bytes) throw new UserError("missing or oversized source body");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text)) throw new UserError("source body is not plain text");
  return text;
}

export async function collectSources(sources, { read, fetch = fetchSource, now = () => new Date().toISOString() }) {
  const deadline = AbortSignal.timeout(SOURCE_LIMITS.totalMs);
  const snapshots = [];
  const localInputs = new Map();
  for (const source of sources) {
    if (!source.license.excerpt) continue;
    const canonical = sourceUrl(source.url).href;
    try {
      const result = source.snapshot
        ? { finalUrl: canonical, bytes: read(source.snapshot) }
        : source.access === "public-free" ? await fetch(source.url, { deadline }) : null;
      if (!result) continue;
      sourceText(result.bytes);
      if (source.snapshot) localInputs.set(source.snapshot, result.bytes);
      snapshots.push({ id: source.id, finalUrl: result.finalUrl, retrievedAt: now(), body: result.bytes.toString("base64") });
    } catch {
      // Missing or changed originals never fall back to a search result.
    }
  }
  return { snapshots, localInputs };
}
