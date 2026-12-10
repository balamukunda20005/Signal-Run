import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { viteSingleFile } from 'vite-plugin-singlefile';

// `npm run build`         → dist/: the production site (static files + offline support), talks to VITE_API_BASE
// `npm run build:preview` → dist-preview/index.html: one self-contained file with no server (compete stays on the device)
export default defineConfig(({ mode }) => {
  const preview = mode === 'preview';
  return {
    build: preview
      ? { outDir: 'dist-preview', assetsInlineLimit: 100000000, cssCodeSplit: false }
      : { outDir: 'dist', target: 'es2020', sourcemap: false },
    plugins: preview ? [viteSingleFile()] : [
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['icon.svg', 'apple-touch-icon.png'],
        manifest: {
          name: 'Signal Run by Ultrahuman',
          short_name: 'Signal Run',
          description: 'The arcade classic, reimagined by Ultrahuman. Collect all four Ultrahuman Rings.',
          theme_color: '#0B0B0B',
          background_color: '#F1F1EE',
          display: 'standalone',
          orientation: 'portrait',
          start_url: '/',
          icons: [
            { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
            { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
          navigateFallbackDenylist: [/^\/api\//],
          runtimeCaching: [],   // the API is never cached: scores always go straight to the server
        },
      }),
    ],
  };
});
