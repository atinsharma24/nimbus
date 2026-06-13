/** @type {import('next').NextConfig} */
const nextConfig = {
  // Treat DB and RAG packages as server-side externals so Next.js does not bundle
  // or statically evaluate them at build time. Without this, the build tries to
  // initialise the postgres connection pool when DATABASE_URL is absent, which throws.
  // [INTERVIEW ANCHOR] serverComponentsExternalPackages = packages that must not be bundled
  // by webpack — they are require()'d at runtime on the Node.js server instead.
  // Note: renamed to top-level `serverExternalPackages` in Next.js 15.
  experimental: {
    serverComponentsExternalPackages: ['postgres', 'pdf-parse', '@xenova/transformers'],
  },
};

export default nextConfig;
