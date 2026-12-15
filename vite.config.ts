/// <reference types="vitest/config" />
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig(({ mode }) => {
  // To develop against a running Notes server: NOTES_SERVER=http://localhost:8787 npm run dev
  const syncServer = loadEnv(mode, '.', 'NOTES_').NOTES_SERVER

  return {
    // Relative base so the built app works from any URL or sub-folder.
    base: './',
    server: {
      proxy: syncServer ? { '/api': syncServer, '/auth': syncServer } : undefined,
    },
    // The server tests run on node:test (npm run test:server), not vitest.
    test: { exclude: ['node_modules/**', 'dist/**', 'server/**'] },
    build: {
      // The editor is one large bundle by nature; it is cached for offline use after the first visit.
      // Tiptap 3 took it from about 830 kB to 920 kB.
      chunkSizeWarningLimit: 1000,
    },
    plugins: [
      react(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['favicon.svg', 'apple-touch-icon.png', 'theme.js'],
        manifest: {
          name: 'Notes',
          short_name: 'Notes',
          description: 'A clean, free word processor for organised notes.',
          display: 'standalone',
          start_url: '.',
          scope: '.',
          theme_color: '#ffffff',
          background_color: '#f2f1ee',
          icons: [
            { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
            { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        },
        workbox: {
          // .mjs is the PDF reader's worker. Its fonts and decoders (pdfjs/) are fetched only when a PDF needs them.
          globPatterns: ['**/*.{js,mjs,css,html,svg,png,woff2}'],
          globIgnores: ['pdfjs/**'],
          maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
          // Requests to the sync server and the sign-in pages must always reach the network.
          navigateFallbackDenylist: [/\/api\//, /\/auth\//],
        },
      }),
    ],
  }
})
