// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import react from '@astrojs/react';
import tailwindcss from '@tailwindcss/vite';

// https://astro.build/config
export default defineConfig({
  integrations: [react(), starlight({
    title: 'Binsight Docs',
    favicon: '/favicon.svg?v=2',
    components: { SiteTitle: './src/components/DocsTitle.astro' },
    customCss: ['./src/styles/docs.css'],
    social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/adrijshikhar/binsight' }],
  })],
  site: 'https://binsight.adrijshikhar.dev',
  output: 'static',
  build: { inlineStylesheets: 'never' },
  vite: {
    plugins: [tailwindcss()],
  },
});
