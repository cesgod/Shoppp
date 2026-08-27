import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Product imagery comes from CJ's CDN and Shopify's CDN. Remote patterns are
  // intentionally narrow: we never proxy arbitrary user-supplied hosts.
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "cbu01.alicdn.com" },
      { protocol: "https", hostname: "cc-west-usa.oss-us-west-1.aliyuncs.com" },
      { protocol: "https", hostname: "cf.cjdropshipping.com" },
      { protocol: "https", hostname: "oss-cf.cjdropshipping.com" },
      { protocol: "https", hostname: "cdn.shopify.com" },
    ],
  },
};

export default nextConfig;
