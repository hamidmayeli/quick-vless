import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      manifest: {
        name: 'Easy Xray',
        short_name: 'EasyXray',
        description: 'Xray-Core user management',
        theme_color: '#07111c',
        background_color: '#07111c',
        display: 'standalone',
        icons: [
          { src: 'icon-192.png', sizes: '192x192 512x512', type: 'image/png' },
          { src: 'icon-192.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg}'],
      },
    }),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    // "localhost" can mean IPv6 only, which VS Code's port forwarding from a dev container doesn't reach.
    host: '127.0.0.1',
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
})
