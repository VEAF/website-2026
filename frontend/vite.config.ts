import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'path'
import { versionPlugin } from './vite-plugin-version'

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
      },
      '/tiles/olympus': {
        target: 'https://maps.dcsolympus.com',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/tiles\/olympus/, '/maps'),
      },
    },
  },
})
