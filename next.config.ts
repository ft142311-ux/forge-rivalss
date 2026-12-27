import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Standalone output keeps the OCI runtime image small and self-contained.
  output: 'standalone',
  // Keep Firebase Admin's CommonJS/ESM auth dependency chain in Node's native loader.
  // This avoids Next/Vercel bundling jwks-rsa's require(jose) edge into the server chunk.
  serverExternalPackages: ['firebase-admin', 'jwks-rsa', 'jose'],
  // Firebase Admin's auth dependency graph uses lazy CommonJS loading. Include
  // the exact runtime packages so Vercel's file tracer does not omit them.
  outputFileTracingIncludes: {
    '/*': [
      './node_modules/jwks-rsa/**',
      './node_modules/lru-memoizer/**',
      './node_modules/lru-cache/**',
    ],
  },
  images: {
    unoptimized: true,
    remotePatterns: [
      { protocol: 'https', hostname: 'placehold.co' },
      { protocol: 'https', hostname: 'images.unsplash.com' },
      { protocol: 'https', hostname: 'picsum.photos' },
      { protocol: 'https', hostname: 'i.postimg.cc' },
      { protocol: 'https', hostname: 'i.imgur.com' },
      { protocol: 'https', hostname: 'res.cloudinary.com' },
      { protocol: 'https', hostname: 'i.ibb.co' },
      { protocol: 'https', hostname: 'iili.io' },
    ],
  },
};

export default nextConfig;
