import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import { nodePolyfills } from 'vite-plugin-node-polyfills'
import { SYMBOL_BOX, SYMBOL_PATHS } from './src/brand/logoPaths'
import { seoPages } from './deploy/build/seo-pages'

/** The first-visit splash is drawn from the app's own logo geometry, so index.html never holds a copy of it. */
function splashLogo() {
  const { x, y, w, h } = SYMBOL_BOX
  const blades = (['bar', 'stem', 'facet', 'shard'] as const).map((k) => `<path class="splash-blade splash-${k}" pathLength="1" d="${SYMBOL_PATHS[k]}"/>`).join('')
  return { name: 'tactora-splash-logo', transformIndexHtml: (html: string) => html.replace('<!--splash-logo-->', `<svg viewBox="${x} ${y} ${w} ${h}">${blades}</svg>`) }
}

export default defineConfig({
  plugins: [react(), nodePolyfills(), splashLogo(), seoPages()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
    dedupe: ['react', 'react-dom'],
  },
  optimizeDeps: {
    include: [
      'react',
      'react-dom',
      'react-dom/client',
      'react/jsx-runtime',
      '@tanstack/react-query',
      'wagmi',
      'wagmi/chains',
      'wagmi/connectors',
      'viem',
      'viem/chains',
      'framer-motion',
      'lucide-react',
      'sonner',
      'clsx',
      'tailwind-merge',
      'vite-plugin-node-polyfills/shims/buffer',
      'vite-plugin-node-polyfills/shims/global',
      'vite-plugin-node-polyfills/shims/process',
    ],
  },
  build: {
    // Lower peak memory on small build hosts (CI, Docker builds): no gzip size report, fewer parallel file reads.
    reportCompressedSize: false,
    rollupOptions: {
      maxParallelFileOps: 4,
      output: {
        // Split heavy, rarely-changing libraries so the app code stays small and browsers cache them separately.
        manualChunks(id: string) {
          if (!id.includes('node_modules')) return undefined
          if (id.includes('lightweight-charts')) return 'charts'
          if (id.includes('@circle-fin')) return 'circle'
          if (/node_modules[\/](wagmi|@wagmi|@tanstack)[\/]/.test(id)) return 'wallet-ui'
          if (/node_modules[\/](viem|abitype|ox|@noble|@scure)[\/]/.test(id)) return 'viem'
          if (/node_modules[\/](react|react-dom|scheduler|framer-motion)[\/]/.test(id)) return 'react'
          return undefined
        },
      },
    },
  },
  server: {
    // No allowedHosts or cors override: Vite's defaults answer only localhost and IP-address requests and allow only localhost origins,
    // so another website open in the same browser cannot read the dev server (or the backend it proxies to).
    proxy: {
      // Only /api/... is the backend: the API reference page lives at /api-reference and must not be proxied.
      '^/api/': {
        target: 'http://localhost:3001',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/api/, ''),
      },
    },
  },
})
