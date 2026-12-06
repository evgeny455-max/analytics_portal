import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

/**
 * Кроссплатформенный запуск @opennextjs/cloudflare.
 *
 * На Windows без Developer Mode Next.js не может создавать symlink'и
 * в .next/standalone (EPERM). Подключаем существующий shim, который
 * заменяет symlink'и junction'ами/копиями. На Linux/macOS поведение
 * не меняется.
 *
 * Использование: node scripts/opennext.mjs build|preview|deploy|upload
 */

const command = process.argv[2] ?? "build";
const appDir = process.cwd();
const repoRoot = path.resolve(appDir, "..", "..");
const cliCandidates = [
  path.join(appDir, "node_modules", "@opennextjs", "cloudflare", "dist", "cli", "index.js"),
  path.join(repoRoot, "node_modules", "@opennextjs", "cloudflare", "dist", "cli", "index.js"),
];
const cliPath = cliCandidates.find((candidate) => fs.existsSync(candidate));
if (!cliPath) {
  console.error(
    `Не найден @opennextjs/cloudflare CLI. Проверьте pnpm install.\nИскали:\n  ${cliCandidates.join("\n  ")}`,
  );
  process.exit(1);
}
const shimPath = path.join(repoRoot, "scripts", "windows-symlink-shim.cjs");
const env = {
  ...process.env,
  NEXT_TELEMETRY_DISABLED: "1",
  VERCEL_TELEMETRY_DISABLED: "1",
};

if (process.platform === "win32") {
  env.NODE_OPTIONS = [env.NODE_OPTIONS, `--require ${shimPath.replace(/\\/g, "/")}`]
    .filter(Boolean)
    .join(" ");
  if (process.env.DEBUG_OPENNEXT_SYMLINK === "1") {
    console.error(`[opennext] symlink shim: ${shimPath}`);
  }
}

const result = spawnSync(process.execPath, [cliPath, command], {
  cwd: appDir,
  env,
  stdio: "inherit",
});

process.exit(result.status ?? 1);
