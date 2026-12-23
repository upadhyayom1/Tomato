import { existsSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwind()],
  define: {
    'import.meta.env.HAS_FOOD_IMAGES': JSON.stringify(
      existsSync(new URL('./public/images/hero_feast_banner_1797949940167.jpg', import.meta.url)),
    ),
  },
  server: {
    proxy: { '/api': process.env.TOMATO_API_URL || 'http://localhost:3000' },
  },
});
