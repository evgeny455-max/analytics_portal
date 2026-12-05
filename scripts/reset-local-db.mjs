import fs from "node:fs";
import path from "node:path";

// Удаляет локальное состояние miniflare/D1, чтобы пересоздать базу с нуля.
const stateDirs = [
  path.resolve("apps/web/.wrangler"),
  path.resolve("packages/db/.wrangler"),
];

for (const stateDir of stateDirs) {
  fs.rmSync(stateDir, { recursive: true, force: true });
  console.log(`Локальное состояние удалено: ${stateDir}`);
}
