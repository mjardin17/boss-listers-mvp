/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Lets a check build write elsewhere so the running app keeps its .next folder.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Empire OS module contract: the hub calls /empire/*, served by pages/api/empire/*.
  async rewrites() {
    return [{ source: "/empire/:path*", destination: "/api/empire/:path*" }];
  },
};

module.exports = nextConfig;
