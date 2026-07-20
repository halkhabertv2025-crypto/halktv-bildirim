import type { NextConfig } from 'next';

const apiOrigin = new URL(process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:3001/api/v1')
  .origin;
const scriptSource =
  process.env.NODE_ENV === 'development'
    ? "'self' 'unsafe-inline' 'unsafe-eval'"
    : "'self' 'unsafe-inline'";
const standaloneOutput: Pick<NextConfig, 'output'> =
  process.env.NEXT_OUTPUT === 'standalone' ? { output: 'standalone' } : {};

const nextConfig: NextConfig = {
  // Standalone output is enabled in the container build. Keeping local builds
  // on Next's default output avoids platform-specific symlink restrictions on
  // Windows while preserving the minimal production runtime image.
  ...standaloneOutput,
  reactStrictMode: true,
  transpilePackages: ['@pulse/ui'],
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: `default-src 'self'; script-src ${scriptSource}; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' ${apiOrigin}; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`,
          },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ];
  },
};

export default nextConfig;
