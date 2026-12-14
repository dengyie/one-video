import { UserError } from "../core/project.mjs";

const plain = (value) => String(value).replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/[\\`*_{}[\]<>#|]/g, "\\$&");
const credit = ({ id, title, url, type, attribution, license, notes, localPath }) =>
  `[${id}] ${plain(title)} — ${type} · ${plain(attribution)} · ${plain(license)} · ${url}${localPath ? ` · \`${localPath}\`` : ""}\n  - 采集备注：${plain(notes)}`;

export function scriptReview(script, { facts, materials, bySource }, hash) {
  const lines = [`# 文案审阅：${plain(script.title)}`, "", `审阅版本：\`${hash}\``, ""];
  for (const [index, scene] of script.scenes.entries()) {
    lines.push(`## ${index + 1}. ${scene.id} · ${scene.beat ?? "—"}`, "");
    if (scene.question) lines.push(`观众问题：${plain(scene.question)}`, "");
    for (const line of scene.lines ?? [scene.narration ?? ""]) lines.push(plain(typeof line === "string" ? line : line.text), "");
    for (const id of scene.claims ?? []) {
      const fact = facts.get(id);
      if (!fact) throw new UserError(`script review cannot resolve claim "${id}"`);
      lines.push(`- **${id}**：${plain(fact.claim)}`);
      for (const source of fact.sources) {
        const material = bySource.get(source.id);
        if (!material) throw new UserError(`script review cannot resolve source "${source.id}"`);
        lines.push(`  - ${material.id} · ${plain(source.title)} · ${source.url} · ${plain(source.locator.label)}`);
        if (source.quote) lines.push(`    - 原文：${plain(source.quote)}`);
      }
    }
    lines.push("");
  }
  lines.push("## 采集素材与署名", "", "候选素材不等于已获使用许可；论坛与社区资料也不等于已核事实。", "");
  for (const source of materials.sources) lines.push(`- ${credit(source)}`);
  lines.push("", "请核对事实、素材可用性与叙事节奏（钩子、转折、收尾）。仅在人确认后执行：", "",
    `\`onevideo approve script --reviewed ${hash}\``, "");
  return lines.join("\n");
}
