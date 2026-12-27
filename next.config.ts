import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  redirects() {
    return [
      {
        source: "/contractors/cr-fochs-electrical-contractors-fox-crossing-wi",
        destination: "/contractors/cr-fochs-electrical",
        permanent: true,
      },
    ];
  },
  // pg is a Node-native dependency — keep it external to the Server Components bundle.
  serverExternalPackages: ["pg"],
};

export default nextConfig;
