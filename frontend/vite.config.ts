import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export default defineConfig(({ mode }) => {
  const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const env = loadEnv(mode, repositoryRoot, '');
  return {
    envDir: repositoryRoot,
    plugins: [react()],
    server: {
      host: '0.0.0.0',
      proxy: {
        '/api': {
          target: process.env.API_PROXY_TARGET || env.API_PROXY_TARGET || `http://localhost:${env.PORT || '3000'}`,
          changeOrigin: true,
        },
      },
    },
  };
});
