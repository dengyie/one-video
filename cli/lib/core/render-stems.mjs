import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

export const deliveryStemsPath = (video) => `${video}.stems`;

export function removeDeliveryStems(video) {
  const dir = deliveryStemsPath(video);
  if (existsSync(join(dir, "stems.json"))) rmSync(dir, { recursive: true });
}
