import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  base: './',
  build: {
    outDir: mode === 'demo' ? 'dist-sandbox' : 'dist',
    emptyOutDir: true,
    ...(mode === 'demo'
      ? {
          assetsInlineLimit: 100000,
          cssCodeSplit: false,
          modulePreload: false,
          rollupOptions: { output: { inlineDynamicImports: true } },
        }
      : {}),
  },
}));
