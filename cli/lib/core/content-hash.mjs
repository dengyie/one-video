import { createHash } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";

export function fileSha256(file) {
  const fd = openSync(file, "r");
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`not a file: ${file}`);
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(256 * 1024);
    for (let n; (n = readSync(fd, buffer)) > 0;) hash.update(buffer.subarray(0, n));
    return hash.digest("hex");
  } finally { closeSync(fd); }
}
