/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Транспилируем workspace-пакет с TS-исходниками
  transpilePackages: ["@analytics/shared"],
};

export default nextConfig;

// В `next dev` поднимаем локальные Cloudflare bindings (D1) и читаем .dev.vars.
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";
initOpenNextCloudflareForDev();
