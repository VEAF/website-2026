import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import type { IncomingMessage } from 'http'
import { resolve } from 'path'
import { versionPlugin } from './vite-plugin-version'

// a preload is only served from the site's tile cache, which Vite alone does not have: never sent to a provider
const noPreload = (req: IncomingMessage) => (req.headers['x-tile-preload'] ? false : undefined)

export default defineConfig({
  plugins: [vue(), versionPlugin()],
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
    },
  },
  server: {
    port: 5173,
    hmr: {
      host: process.env.VIRTUAL_HOST || 'localhost',
      clientPort: 80,
    },
    watch: {
      usePolling: true,
    },
    proxy: {
      '/api': {
        target: 'http://localhost:8000',
        changeOrigin: true,
      },
      // the map tiles, straight to the providers when Vite runs without the site's nginx (which caches them)
      '/tiles/osm': {
        target: 'https://tile.openstreetmap.org',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/tiles\/osm/, ''),
      },
      '/tiles/otm': {
        target: 'https://tile.opentopomap.org',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/tiles\/otm/, ''),
        bypass: noPreload,
      },
      '/tiles/olympus': {
        target: 'https://maps.dcsolympus.com',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/tiles\/olympus/, '/maps'),
        bypass: noPreload,
      },
    },
  },
})
