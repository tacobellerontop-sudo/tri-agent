import { defineConfig } from 'vitest/config'

// Separate from vite.config.ts so tests don't load the Electron plugins.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
  },
})
