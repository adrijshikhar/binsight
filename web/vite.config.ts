/// <reference types="vitest/config" />
import path from 'path'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  server: {
    proxy: {
      '/api': loadEnv(mode, process.cwd()).VITE_API_TARGET || `http://127.0.0.1:${process.env.BINSIGHT_PORT || '8080'}`,
    },
  },
  build: { outDir: 'dist' },
  test: {
    setupFiles: ['./src/testSetup.ts'],
    environment: 'jsdom',
    globals: true,
  },
}))
