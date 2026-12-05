import { setupDevPlatform } from "@cloudflare/next-on-pages/next-dev";

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Транспилируем workspace-пакет с TS-исходниками
  transpilePackages: ["@analytics/shared"],
};

// В `next dev` поднимаем MiniFlare, чтобы работали bindings (DB).
if (process.env.NODE_ENV === "development") {
  await setupDevPlatform();
}

export default nextConfig;
