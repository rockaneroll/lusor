import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: { 'agent-device': 'src/index.ts' },
  outDir: 'dist',
  format: 'esm',
  platform: 'node',
  target: 'es2022',
  clean: true,
  minify: true,
  dts: true,
  hash: false,
  deps: {
    neverBundle: [/^node:/, /^agent-device(?:\/|$)/],
  },
  outExtensions: () => ({ js: '.mjs', dts: '.d.ts' }),
});
