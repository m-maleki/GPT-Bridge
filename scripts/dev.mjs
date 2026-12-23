import { spawn } from 'node:child_process'
import { createServer } from 'vite'

await import('./build-electron.mjs')
const vite = await createServer()
await vite.listen()
const url = vite.resolvedUrls.local[0]
const electron = (await import('electron')).default
const child = spawn(electron, ['.'], { stdio: 'inherit', env: { ...process.env, VITE_DEV_URL: url } })
child.on('exit', async () => {
  await vite.close()
  process.exit(0)
})
