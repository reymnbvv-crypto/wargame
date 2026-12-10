import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  // 使用相對路徑建置，確保部署至 GitHub Pages 子路徑（如 /wargame/）時素材與腳本路徑皆正常
  base: './',
  plugins: [react(), tailwindcss()],
  worker: {
    format: 'es'
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    globals: false
  }
});
