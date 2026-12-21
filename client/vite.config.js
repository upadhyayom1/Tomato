import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    proxy: { '/api': process.env.TOMATO_API_URL || 'http://localhost:3000' },
  },
});
