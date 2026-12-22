import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Workspace packages ship TypeScript source. @twiggy/schemas uses NodeNext-style
  // `./x.js` specifiers for `./x.ts` files, which Turbopack can't resolve, so the
  // production build uses webpack (`next build --webpack`) with an extension alias.
  transpilePackages: ['@twiggy/agent', '@twiggy/schemas'],
  webpack: (config) => {
    config.resolve ??= {};
    config.resolve.extensionAlias = {
      ...(config.resolve.extensionAlias ?? {}),
      '.js': ['.ts', '.tsx', '.js'],
      '.mjs': ['.mts', '.mjs'],
    };
    return config;
  },
};

export default nextConfig;
