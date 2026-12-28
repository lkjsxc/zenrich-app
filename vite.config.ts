import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
export default defineConfig({
  base: "./",
  plugins: [
    react(),
    VitePWA({
      registerType: "prompt",
      injectRegister: false,
      manifest: {
        name: "Zenrich · Learning workspace",
        short_name: "Zenrich",
        description: "A private workspace for university life.",
        theme_color: "#f4f3ee",
        background_color: "#fdfcf9",
        display: "standalone",
        icons: [
          {
            src: "icon.svg",
            sizes: "any",
            type: "image/svg+xml",
            purpose: "any",
          },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,mjs,css,html,svg,woff2}"],
        globIgnores: ["runtime/ocr/**"],
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        navigateFallbackDenylist: [/^\/companion/],
        cleanupOutdatedCaches: true,
        runtimeCaching: [
          {
            urlPattern: /\/runtime\/.*\.(wasm|js|gz|bcmap)$/,
            handler: "CacheFirst",
            options: {
              cacheName: "zenrich-inference-runtime",
              expiration: { maxEntries: 64 },
            },
          },
        ],
      },
    }),
  ],
  server: { port: 4173, strictPort: true },
  preview: { port: 4173, strictPort: true },
  worker: { format: "es" },
  build: {
    target: "es2022",
    chunkSizeWarningLimit: 1600,
    rollupOptions: {
      input: {
        main: "index.html",
        studyRuntime: "study-runtime.html",
        archiveRuntime: "archive-runtime.html",
      },
    },
  },
});
