/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  experimental: {
    // lucide-react 含数百图标，按需导入可显著加速 dev 首次编译与 HMR
    optimizePackageImports: ['lucide-react']
  }
};

export default nextConfig;
