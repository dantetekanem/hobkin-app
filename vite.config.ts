import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VERSION_FILES, versionOf } from './ui/build-info.ts'
import { devUpdates } from './ui/dev-updates.ts'
import { cssScale } from './ui/css-scale.ts'

// The UI lives in ui/. Tauri loads this dev server, so the port is fixed.
// 5187, not Vite's usual 5173, so it never collides with another project's dev server.
export const DEV_PORT = 5187

export default defineConfig({
  root: 'ui',
  plugins: [react(), tailwindcss(), devUpdates()],
  // Most text, corners and lines use fixed px, including Tailwind's text-[15px] and rounded-[18px] utilities. Scale
  // those, not the whole window, so the Text size setting and a theme's sizes, corners and lines reach them all.
  css: {
    postcss: { plugins: [cssScale] },
  },
  define: {
    __HOBKIN_VERSION__: JSON.stringify(versionOf(VERSION_FILES.app)),
    __HOBKIN_CORE_VERSION__: JSON.stringify(versionOf(VERSION_FILES.core)),
  },
  resolve: {
    alias: { '@': path.resolve(import.meta.dirname, 'ui/src') },
  },
  clearScreen: false,
  server: {
    host: '127.0.0.1',
    port: DEV_PORT,
    strictPort: true,
    // No hot replacement or full reload behind a live microphone. The window applies the latest revision when safe.
    hmr: false,
    watch: { ignored: ['**/src-tauri/**', '**/.dev-home/**'] },
  },
  build: {
    outDir: '../dist/ui',
    emptyOutDir: true,
  },
})
