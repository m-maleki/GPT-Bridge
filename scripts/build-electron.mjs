import { build } from 'esbuild'

for (const entry of ['main', 'preload']) {
  await build({
    entryPoints: [`electron/${entry}.ts`],
    outfile: `dist-electron/${entry}.cjs`,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    sourcemap: true,
  })
}
