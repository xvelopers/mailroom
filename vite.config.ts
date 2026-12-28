import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dashboardDocs } from './scripts/build-docs';
import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [tailwindcss(), dashboardDocs(), {
    name: 'local-api-docs',
    buildStart() {
      const resolve = createRequire(import.meta.url).resolve;
      for (const asset of ['swagger-ui-bundle.js', 'swagger-ui.css', 'LICENSE']) {
        this.emitFile({ type: 'asset', fileName: 'assets/api-docs/' + asset, source: readFileSync(resolve('swagger-ui-dist/' + asset)) });
      }
    },
  }],
  build: {
    cssCodeSplit: false,
    rollupOptions: {
      input: { dashboard: 'src/dashboard/client.tsx' },
      onLog(level, log, handler) {
        if (log.code !== 'MODULE_LEVEL_DIRECTIVE') handler(level, log);
      },
      output: {
        entryFileNames: 'assets/[name].js',
        assetFileNames: (asset) => asset.names.some((name) => name.endsWith('.css')) ? 'assets/dashboard.css' : 'assets/[name]-[hash][extname]',
      },
    },
  },
});
