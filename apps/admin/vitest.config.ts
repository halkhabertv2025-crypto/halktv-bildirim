import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['test/**/*.{test,spec}.{ts,tsx}'],
    exclude: ['test/e2e/**', '**/.next/**', '**/node_modules/**'],
    setupFiles: ['./test/setup.ts'],
  },
});
