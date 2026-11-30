/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  env: {
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000",
    NEXT_PUBLIC_DEV_USER: process.env.NEXT_PUBLIC_DEV_USER ?? "dev@example.com",
  },
};

export default nextConfig;
