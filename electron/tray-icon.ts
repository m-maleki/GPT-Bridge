import { deflateSync } from 'node:zlib'
import { nativeImage } from 'electron'

// The tray icon is drawn in code, so the app needs no image files and the bundle stays a single script.

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

function crc32(buf: Buffer) {
  let c = 0xffffffff
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Buffer) {
  const head = Buffer.alloc(4)
  head.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc32(body))
  return Buffer.concat([head, body, tail])
}

function png(size: number, pixel: (x: number, y: number) => [number, number, number, number]) {
  const raw = Buffer.alloc((size * 4 + 1) * size)
  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1)
    for (let x = 0; x < size; x++) raw.set(pixel(x + 0.5, y + 0.5), row + 1 + x * 4)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr.set([8, 6, 0, 0, 0], 8) // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const mix = (a: number[], b: number[], t: number) => a.map((v, i) => Math.round(v + (b[i] - v) * t))
const clamp = (v: number) => Math.max(0, Math.min(1, v))

/** A disc with the app's violet-to-cyan gradient (grey when the server is stopped) and a dark bridge arc. */
function draw(size: number, running: boolean) {
  const from = running ? [124, 92, 255] : [110, 116, 140]
  const to = running ? [34, 211, 238] : [150, 156, 176]
  const r = size / 2 - size / 32
  const c = size / 2
  return png(size, (x, y) => {
    const d = Math.hypot(x - c, y - c)
    const edge = clamp(r - d + 0.5) // anti-aliased rim
    if (edge <= 0) return [0, 0, 0, 0]
    // Bridge arc: a ring segment over the lower half, plus the deck line.
    const ax = (x - c) / r
    const ay = (y - c) / r
    const arc = Math.abs(Math.hypot(ax, ay - 0.55) - 0.62) < 0.11 && ay < 0.45
    const deck = Math.abs(ay - 0.45) < 0.09 && Math.abs(ax) < 0.62
    const [cr, cg, cb] = arc || deck ? [10, 10, 20] : mix(from, to, clamp((x + y) / (2 * size)))
    return [cr, cg, cb, Math.round(255 * edge)]
  })
}

export function trayIcon(running: boolean) {
  // 16 px is the tray size on Windows and macOS at 1x; the larger copies keep it sharp on HiDPI screens.
  const image = nativeImage.createFromBuffer(draw(16, running), { scaleFactor: 1 })
  for (const scale of [1.5, 2, 3]) {
    image.addRepresentation({ scaleFactor: scale, buffer: draw(Math.round(16 * scale), running) })
  }
  return image
}
