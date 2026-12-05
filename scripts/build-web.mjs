import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

/**
 * Кроссплатформенная сборка Cloudflare Pages для Next.js.
 *
 * Почему не просто `next-on-pages`:
 *  - адаптер вызывает Vercel CLI, а на Windows без Developer Mode нельзя
 *    создавать symlink'и (EPERM). Shim заменяет их junction'ами/копиями;
 *  - адаптер через `pnpm dlx` тянет несовместимый Vercel 68.x, поэтому
 *    используем локально закрепленный vercel@47 и флаг --skip-build.
 */

const appDir = process.cwd();
const isWindows = process.platform === "win32";
const env = { ...process.env };

env.NEXT_TELEMETRY_DISABLED = "1";
env.VERCEL_TELEMETRY_DISABLED = "1";

if (isWindows) {
  const candidates = [
    "C:\\Program Files\\Git\\bin",
    "C:\\Program Files\\Git\\usr\\bin",
    process.env.APPDATA ? path.join(process.env.APPDATA, "npm", "node_modules", "pnpm") : "",
    process.env.APPDATA ? path.join(process.env.APPDATA, "npm") : "",
  ].filter((candidate) => candidate && fs.existsSync(candidate));

  env.PATH = [...candidates, env.PATH ?? ""].join(path.delimiter);

  const shim = path.resolve(appDir, "..", "..", "scripts", "vercel-symlink-shim.cjs");
  env.NODE_OPTIONS = [
    env.NODE_OPTIONS,
    `--require ${fs.existsSync(shim) ? shim.replace(/\\/g, "/") : ""}`,
  ]
    .filter(Boolean)
    .join(" ");
}

function runNode(scriptPath, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: appDir,
      env,
      stdio: "inherit",
    });
    child.on("error", (error) => {
      console.error(error);
      resolve(1);
    });
    child.on("exit", (code, signal) => resolve(signal ? 1 : (code ?? 1)));
  });
}

const vercelPackagePath = path.join(appDir, "node_modules", "vercel", "package.json");
if (!fs.existsSync(vercelPackagePath)) {
  console.error("Не найден локальный vercel. Выполните: pnpm install");
  process.exit(1);
}
const vercelPackage = JSON.parse(fs.readFileSync(vercelPackagePath, "utf8"));
const vercelBinRelative =
  typeof vercelPackage.bin === "string"
    ? vercelPackage.bin
    : (vercelPackage.bin?.vercel ?? vercelPackage.bin?.vc);
const vercelEntry = path.join(path.dirname(vercelPackagePath), vercelBinRelative);

const vercelDir = path.join(appDir, ".vercel");
fs.mkdirSync(vercelDir, { recursive: true });

const projectJsonPath = path.join(vercelDir, "project.json");
if (!fs.existsSync(projectJsonPath)) {
  fs.writeFileSync(
    projectJsonPath,
    JSON.stringify({ projectId: "_", orgId: "_", settings: { framework: "nextjs" } }),
  );
}

const localConfigPath = path.join(vercelDir, "temp-nop-config.json");
fs.writeFileSync(
  localConfigPath,
  JSON.stringify({
    framework: "nextjs",
    // зависимости уже установлены pnpm — не даем Vercel запускать npm install
    installCommand: "echo dependencies-already-installed",
  }),
);

fs.rmSync(path.join(vercelDir, "output"), { recursive: true, force: true });

console.log("▸ Шаг 1/2: vercel build (локальный vercel@47)");
const vercelCode = await runNode(vercelEntry, [
  "build",
  "--yes",
  "--local-config",
  localConfigPath,
]);
if (vercelCode !== 0) {
  console.error(`vercel build завершился с кодом ${vercelCode}`);
  process.exit(vercelCode);
}

const nextOnPagesBin = path.join(
  appDir,
  "node_modules",
  "@cloudflare",
  "next-on-pages",
  "bin",
  "index.js",
);
console.log("▸ Шаг 2/2: next-on-pages --skip-build");
const nopCode = await runNode(nextOnPagesBin, ["--skip-build"]);
process.exit(nopCode);
