// Invoked in the package being built. Share Desktop's pinned esbuild without
// adding dependencies. All import.meta.url subprocess siblings live in dist.
import { build } from 'esbuild';
import { chmodSync, copyFileSync } from 'node:fs';

const cli = process.argv[2] === 'cli';
await build({
  entryPoints: cli
    ? { index: 'src/index.ts' }
    : {
        main: 'src/main.ts',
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
else {
  copyFileSync('../core-runtime/src/relay.mjs', 'dist/relay.mjs');
  copyFileSync('src/terminal/pty-host.mjs', 'dist/pty-host.mjs');
}
