// @ts-check

import { copyFileSync, createReadStream, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import mdx from '@astrojs/mdx';
import sitemap from '@astrojs/sitemap';
import { defineConfig } from 'astro/config';

const DOOM_WASM_SRC = resolve('node_modules/wasm-doom/wasm/doom.wasm');

/** Serves `/doom/doom.wasm` in dev and copies it to `dist/doom/doom.wasm` on build.
 * @returns {import('astro').AstroIntegration}
 */
function doomWasm() {
  return {
    name: 'dotfile-doom-wasm',
    hooks: {
      'astro:config:setup': ({ updateConfig }) => {
        updateConfig({
          vite: {
            plugins: [
              {
                name: 'serve-doom-wasm',
                configureServer(server) {
                  server.middlewares.use('/doom/doom.wasm', (_req, res, next) => {
                    if (!existsSync(DOOM_WASM_SRC)) return next();
                    res.setHeader('Content-Type', 'application/wasm');
                    createReadStream(DOOM_WASM_SRC).pipe(res);
                  });
                },
              },
            ],
          },
        });
      },
      'astro:build:done': ({ dir }) => {
        if (!existsSync(DOOM_WASM_SRC)) return;
        const outFile = fileURLToPath(new URL('doom/doom.wasm', dir));
        mkdirSync(dirname(outFile), { recursive: true });
        copyFileSync(DOOM_WASM_SRC, outFile);
      },
    },
  };
}

// https://astro.build/config
export default defineConfig({
  site: 'https://thedotfile.com',
  integrations: [mdx(), sitemap(), doomWasm()],

  markdown: {
    shikiConfig: {
      themes: {
        light: 'github-light',
        dark: 'github-dark',
      },
      defaultColor: false,
    },
  },
});
