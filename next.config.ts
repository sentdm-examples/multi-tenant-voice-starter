import type { NextConfig } from 'next';

const config: NextConfig = {
  output: 'standalone',
  // The browser SDK is only ever run in the browser, but the server render of a client component also resolves its imports, and
  // pubnub's Node entry pulls in superagent and formidable, which cannot be bundled. Its browser build is what runs on the page.
  turbopack: { root: process.cwd(), resolveAlias: { pubnub: 'pubnub/dist/web/pubnub.min.js' } },
  serverExternalPackages: ['pg'],
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          // The operator pages place calls from the browser, so the microphone is allowed for this site only. Camera and location stay off.
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(self), geolocation=()' },
        ],
      },
    ];
  },
};

export default config;
