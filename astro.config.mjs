import preact from '@astrojs/preact';
import sitemap from '@astrojs/sitemap';
import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://customkrillion.com',
  trailingSlash: 'always',
  build: {
    format: 'directory',
  },
  integrations: [
    preact(),
    sitemap({
      filter: (page) => !page.includes('/d/') && !page.includes('/p/') && !page.includes('/c/') && !page.includes('/404'),
    }),
  ],
});
