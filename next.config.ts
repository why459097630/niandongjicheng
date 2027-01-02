import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["@resvg/resvg-js"],
  outputFileTracingIncludes: {
    "/api/download-pwa-package": [
      "./assets/fonts/*.ttf",
      "./node_modules/@expo-google-fonts/noto-sans-sc/700Bold/NotoSansSC_700Bold.ttf",
      "./node_modules/@expo-google-fonts/noto-sans-sc/LICENSE_FONT",
    ],
    "/api/dev-preview-qr-poster": [
      "./assets/fonts/*.ttf",
      "./node_modules/@expo-google-fonts/noto-sans-sc/700Bold/NotoSansSC_700Bold.ttf",
      "./node_modules/@expo-google-fonts/noto-sans-sc/LICENSE_FONT",
    ],
  },
};

export default nextConfig;