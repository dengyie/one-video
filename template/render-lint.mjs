import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { parse } from "@babel/parser";

const NETWORK = new Set(["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "sendBeacon"]);
const NAMESPACES = new Set(["http://www.w3.org/2000/svg", "http://www.w3.org/1999/xlink", "http://www.w3.org/1999/xhtml"]);
const keyOf = (node) => node?.type === "Identifier" ? node.name : node?.value;
const isMember = (node) => node?.type === "MemberExpression" || node?.type === "OptionalMemberExpression";

export function lintRenderSource(source, filename) {
  const ast = parse(source, { sourceType: "module", plugins: ["typescript", "jsx"] });
  const issues = [];
  const add = (node, msg) => issues.push(`${filename}:${node.loc.start.line}:${node.loc.start.column + 1}: ${msg}`);
  function visit(node) {
    if (!node || typeof node !== "object") return;
    if (node.type === "CallExpression" || node.type === "OptionalCallExpression" || node.type === "NewExpression") {
      const { callee } = node;
      const method = keyOf(isMember(callee) ? callee.property : callee);
      const owner = isMember(callee) ? keyOf(isMember(callee.object) ? callee.object.property : callee.object) : undefined;
      if (NETWORK.has(method) && (!owner || ["window", "globalThis", "self", "navigator"].includes(owner))) add(node, `render-time network API: ${method}`);
      if ((owner === "Date" && method === "now") || (owner === "Math" && method === "random")) add(node, `non-deterministic render API: ${owner}.${method}`);
    }
    const value = node.type === "StringLiteral" ? node.value : node.type === "TemplateElement" ? node.value.cooked : null;
    if (value && /(?:https?:\/\/|(?:^|[("'\s])\/\/[\w.-]+\.)/i.test(value) && !NAMESPACES.has(value)) add(node, "remote URL in render source; download assets before rendering");
    for (const [key, child] of Object.entries(node)) {
      if (key === "loc" || key === "extra" || key.endsWith("Comments")) continue;
      if (Array.isArray(child)) child.forEach(visit);
      else if (child?.type) visit(child);
    }
  }
  visit(ast.program);
  return issues;
}

export function lintRenderTree(root) {
  function scan(dir) {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return scan(path);
      if (/\.(?:[jt]sx?|mjs|cjs)$/.test(entry.name)) return lintRenderSource(readFileSync(path, "utf8"), relative(root, path));
      return [];
    });
  }
  return scan(root);
}
