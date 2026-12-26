import { crc32, deflateSync } from 'node:zlib'
import { encode } from 'uqr'

function chunk(type: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const out = Buffer.alloc(body.length + 8)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), body.length + 4)
  return out
}

export function qrPng(text: string, scale = 8, margin = 4) {
  const { data, size } = encode(text, { ecc: 'M', border: 0 })
  const width = (size + margin * 2) * scale
  const stride = Math.ceil(width / 8) + 1
  const pixels = Buffer.alloc(stride * width, 0xff)
  for (let y = 0; y < width; y++) {
    pixels[y * stride] = 0
    const row = data[Math.floor(y / scale) - margin]
    if (!row) continue
    for (let x = 0; x < width; x++) {
      if (row[Math.floor(x / scale) - margin]) pixels[y * stride + 1 + (x >> 3)]! &= ~(0x80 >> (x & 7))
    }
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(width, 4)
  header[8] = 1
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
