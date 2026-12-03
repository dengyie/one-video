import { existsSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

export const deliveryStemsPath = (video) => `${video}.stems`;
export const legacyAspectStemsPath = (out, aspect) => join(out, `stems.${aspect}`);

export function removeDeliveryStems(video) {
  const dir = deliveryStemsPath(video);
  if (existsSync(join(dir, "stems.json"))) rmSync(dir, { recursive: true });
}

export function moveDeliveryStems(from, to) {
  const dir = deliveryStemsPath(from);
  if (existsSync(join(dir, "stems.json"))) renameSync(dir, deliveryStemsPath(to));
}
