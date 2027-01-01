import fs from 'node:fs'
import path from 'node:path'
import { Resvg } from '@resvg/resvg-js'

const root = path.resolve(import.meta.dirname, '..')
const source = fs.readFileSync(path.join(root, 'public/brand/app.svg'))
const outDir = path.join(root, 'build')
fs.mkdirSync(outDir, { recursive: true })

const sizes = [16, 24, 32, 48, 64, 128, 256]
const images = sizes.map((size) => ({
  size,
  png: new Resvg(source, { fitTo: { mode: 'width', value: size } }).render().asPng(),
}))

// Windows accepts PNG-compressed ICO entries on Vista and later. Keeping the
// source vector-derived PNGs avoids platform-specific image tooling in CI.
const header = Buffer.alloc(6 + images.length * 16)
header.writeUInt16LE(0, 0)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(images.length, 4)
let offset = header.length
for (const [index, image] of images.entries()) {
  const entry = 6 + index * 16
  header.writeUInt8(image.size === 256 ? 0 : image.size, entry)
  header.writeUInt8(image.size === 256 ? 0 : image.size, entry + 1)
  header.writeUInt16LE(1, entry + 4)
  header.writeUInt16LE(32, entry + 6)
  header.writeUInt32LE(image.png.length, entry + 8)
  header.writeUInt32LE(offset, entry + 12)
  offset += image.png.length
}
fs.writeFileSync(path.join(outDir, 'icon.ico'), Buffer.concat([header, ...images.map((image) => image.png)]))
fs.writeFileSync(path.join(outDir, 'icon.png'), images.at(-1).png)
console.log('Windows icon written to build/icon.ico')
