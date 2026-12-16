import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(process.argv[2] ?? ".");
const p = (...parts) => resolve(root, ...parts);
const manifest = p("plan", "assets.json");
const { items } = JSON.parse(readFileSync(manifest, "utf8"));
const art = items.find(({ id }) => id === "light-cutout");
const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const run = (cmd, args) => {
  const result = spawnSync(cmd, args, { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${cmd} failed (${result.status})`);
};

mkdirSync(p("public", "assets", "cutouts"), { recursive: true });
for (const [id, trims] of [["intersection", [[0, 5], [35, 40], [42, 48]]], ["chiang-mai", [[0, 6]]]]) {
  const clip = items.find((item) => item.id === id);
  const source = p("public", "assets", `${id}-source${new URL(clip.url).pathname.match(/\.[^.]+$/)[0]}`);
  run("curl", ["--fail", "--silent", "--show-error", "--location", clip.url, "-o", source]);
  const filter = trims.map(([from, to], i) => `[0:v]trim=start=${from}:end=${to},setpts=PTS-STARTPTS[v${i}]`).join(";")
    + ";" + trims.map((_, i) => `[v${i}]`).join("") + `concat=n=${trims.length}:v=1:a=0,fps=30`;
  run("ffmpeg", ["-v", "error", "-y", "-i", source, "-filter_complex", filter,
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-an", p("public", clip.file)]);
}

const artPath = p("public", art.file);
copyFileSync(p("light-cutout.svg"), artPath);
const sourceHash = sha256(artPath);
const file = `assets/cutouts/${sourceHash}.png`;
run("ffmpeg", ["-v", "error", "-y", "-i", artPath, "-frames:v", "1", "-pix_fmt", "rgba", p("public", file)]);
const png = readFileSync(p("public", file));
art.cutout = { file, sourceHash, width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
writeFileSync(manifest, JSON.stringify({ items }, null, 2) + "\n");
