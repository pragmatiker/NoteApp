import { svelte } from '@sveltejs/vite-plugin-svelte';
import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    svelte(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      injectRegister: false,
      // A forward auth proxy refuses the manifest without the login cookie.
      useCredentials: true,
      injectManifest: { globPatterns: ['**/*.{js,css,html,svg,png}'] },
      manifest: {
        id: '/',
        name: 'Notes',
        short_name: 'Notes',
        description: 'Notes and checklists that work offline',
        start_url: '/',
        display: 'standalone',
        background_color: '#eef2f1',
        theme_color: '#eef2f1',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
    }),
  ],
  build: { outDir: '../server/web/dist', emptyOutDir: true },
  server: { proxy: { '/api': 'http://localhost:8080' } },
  test: { include: ['test/**/*.test.ts'], globalSetup: 'test/build-server.ts' },
});
