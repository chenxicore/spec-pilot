// Invoked in the package being built. Share Desktop's pinned esbuild without
// adding dependencies. All import.meta.url subprocess siblings live in dist.
import { build } from 'esbuild';
import { chmodSync } from 'node:fs';

const cli = process.argv[2] === 'cli';
await build({
  entryPoints: cli
    ? { index: 'src/index.ts' }
    : {
        main: 'src/main.ts',
        relay: '../core-runtime/src/relay.mjs',
        'pty-host': 'src/terminal/pty-host.mjs',
        probe: 'src/probe.ts',
        'model-probe': 'src/model-probe.ts',
        'agent-supervisor': '../../src/server/process/agent-supervisor.mjs',
      },
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  external: ['node-pty'],
  minify: cli,
  minifySyntax: true,
  define: { 'import.meta.specpilotCompiled': 'true' },
  banner: {
    js: "import { createRequire as makeRequire } from 'node:module'; const require = makeRequire(import.meta.url);",
  },
});
if (cli) chmodSync('dist/index.mjs', 0o755);
