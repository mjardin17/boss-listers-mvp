/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // The phone opens the dev server through Tailscale; without this Next blocks its
  // scripts there and the page shows but nothing can be tapped.
  allowedDevOrigins: ["jardins.tailecd816.ts.net", "*.ts.net", "*.e2b.app"],
  // Hide the dev "Issues" badge: it sits over the phone screen and means nothing to a seller.
  devIndicators: false,
  // Lets a check build write elsewhere so the running app keeps its .next folder.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // The scheduled API launches this existing script as a child process; keep its
  // source and its relative lib/config files in the serverless function bundle.
  outputFileTracingIncludes: {
    "/api/cron/morning-run": ["./scripts/inventory-count-sync.js", "./config/inventory-sync.json", "./lib/**/*"],
  },
  // Empire OS module contract: the hub calls /empire/*, served by pages/api/empire/*.
  async rewrites() {
    return [{ source: "/empire/:path*", destination: "/api/empire/:path*" }];
  },
};

module.exports = nextConfig;
