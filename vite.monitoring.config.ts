import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

// Isolated preview build: one page, synthetic fixtures, no Supabase client, no env.
export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist-monitoring', rollupOptions: { input: { index: resolve(__dirname, 'preview-monitoring.html') } } },
});
