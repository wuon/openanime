/** @type {import('next').NextConfig} */
const nextConfig = {
  typescript: {
    ignoreBuildErrors: true,
  },
  images: {
    // Assets in public/ are already sized WebP. Leave the optimizer off so
    // requests stay on those static files.
    unoptimized: true,
  },
}

export default nextConfig
