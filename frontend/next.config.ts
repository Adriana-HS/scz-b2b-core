import type { NextConfig } from "next";

const config: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  experimental: { cpus: 2, serverActions: { bodySizeLimit: "16kb" } },
};
export default config;
