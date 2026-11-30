import type { NextConfig } from "next";

const isProd = process.env.NODE_ENV === "production";
// local `next start` over http (LOCAL_PREVIEW=1) must not force https upgrades
const httpsOnly = isProd && process.env.LOCAL_PREVIEW !== "1";
const media = process.env.MEDIA_PUBLIC_URL ? new URL(process.env.MEDIA_PUBLIC_URL) : null;

/**
 * Content-Security-Policy.
 * script-src keeps 'unsafe-inline' because the App Router streams inline RSC
 * payload scripts and the root layout ships a small inline navigation script;
 * nonce-based CSP would force every page to render dynamically (no static/ISR
 * catalogue pages). Everything else is locked down: no plugins, no framing,
 * same-origin forms.
 *
 * Third-party origins: ONLY Meta's Pixel, and ONLY on storefront pages
 * (the Pixel itself still loads only after the visitor's marketing consent).
 * The admin console and the API keep the strict same-origin policy.
 */
const META_PIXEL = { script: "https://connect.facebook.net", img: "https://www.facebook.com", connect: "https://www.facebook.com https://connect.facebook.net" };
const buildCsp = (meta: boolean) =>
  [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${isProd ? "" : " 'unsafe-eval'"}${meta ? ` ${META_PIXEL.script}` : ""}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob:${media ? ` ${media.origin}` : ""}${meta ? ` ${META_PIXEL.img}` : ""}`,
    "font-src 'self'",
    `media-src 'self'${media ? ` ${media.origin}` : ""}`,
    `connect-src 'self'${meta ? ` ${META_PIXEL.connect}` : ""}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(httpsOnly ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
const storeCsp = buildCsp(true);
const strictCsp = buildCsp(false);

const securityHeaders = [
  { key: "Content-Security-Policy", value: storeCsp },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  ...(httpsOnly ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" }] : []),
];

const nextConfig: NextConfig = {
  // E2E builds use their own output folder so they never clobber the regular build
  distDir: process.env.NEXT_DIST_DIR || ".next",
  poweredByHeader: false,
  // Native / WASM modules stay external to the server bundle.
  serverExternalPackages: ["@electric-sql/pglite", "@node-rs/argon2", "sharp", "pg"],
  images: {
    formats: ["image/avif", "image/webp"],
    remotePatterns: media ? [{ protocol: media.protocol.replace(":", "") as "https" | "http", hostname: media.hostname, pathname: "/**" }] : [],
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // later rules override earlier ones for the same header: admin + API keep the strict policy
      { source: "/admin", headers: [{ key: "Content-Security-Policy", value: strictCsp }] },
      { source: "/admin/:path*", headers: [{ key: "Content-Security-Policy", value: strictCsp }] },
      { source: "/api/:path*", headers: [{ key: "Content-Security-Policy", value: strictCsp }] },
      // uploaded media is immutable (content-addressed file names)
      { source: "/uploads/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }] },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
