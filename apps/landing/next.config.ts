import type { NextConfig } from "next";

// The pages are prerendered at build and served by the standalone server in the image, which
// does nothing per request but the health check and the web vitals. No script-src in the CSP:
// the pages are static, so a nonce can't be used, and the stored appearance runs inline.
const SECURITY_HEADERS = [
  {
    key: "Content-Security-Policy",
    value: "base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'",
  },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
];

const nextConfig: NextConfig = {
  output: "standalone",
  // Every page's address ends in a slash (/docs/), as it did on GitHub Pages.
  trailingSlash: true,
  typedRoutes: true,
  poweredByHeader: false,
  agentRules: false,
  headers: async () => [{ source: "/:path*", headers: SECURITY_HEADERS }],
  sassOptions: {
    loadPaths: ["src/styles"],
  },
  experimental: {
    useTypeScriptCli: true,
    optimizePackageImports: ["@nuvui/icons"],
  },
};

export default nextConfig;
