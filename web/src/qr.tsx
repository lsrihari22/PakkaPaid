import { useMemo } from 'react'
import { encode } from 'uqr'

export function Qr({ text, label, level = 'M' }: { text: string; label: string; level?: 'L' | 'M' }) {
  const { path, size } = useMemo(() => {
    const { data, size } = encode(text, { ecc: level, border: 0 })
    let path = ''
    data.forEach((row, y) => {
      let from = -1
      for (let x = 0; x <= size; x++) {
        if (row[x] && from < 0) from = x
        if (!row[x] && from >= 0) {
          path += `M${from} ${y}h${x - from}v1h${from - x}z`
          from = -1
        }
      }
    })
    return { path, size }
  }, [text, level])
  return (
    <svg className="qr" viewBox={`-3 -3 ${size + 6} ${size + 6}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect x="-3" y="-3" width={size + 6} height={size + 6} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  )
}

export async function saveQr(text: string, file: string, lines: string[]) {
  const { data, size } = encode(text, { ecc: 'M', border: 0 })
  const scale = Math.floor(720 / size)
  const side = size * scale
  const margin = 60
  const canvas = document.createElement('canvas')
  canvas.width = side + margin * 2
  canvas.height = side + margin * 2 + lines.length * 46
  const pen = canvas.getContext('2d')!
  pen.fillStyle = '#fff'
  pen.fillRect(0, 0, canvas.width, canvas.height)
  pen.fillStyle = '#000'
  data.forEach((row, y) => row.forEach((dark, x) => dark && pen.fillRect(margin + x * scale, margin + y * scale, scale, scale)))
  pen.textAlign = 'center'
  lines.forEach((line, i) => {
    pen.font = `${i ? 400 : 700} ${i ? 28 : 34}px "Anek Latin Variable", system-ui, sans-serif`
    pen.fillText(line, canvas.width / 2, margin + side + 50 + i * 46, canvas.width - 40)
  })
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('The picture could not be made. Take a screenshot instead.')
  const { saveFile } = await import('./api.ts')
  saveFile(file, blob, 'image/png')
}
