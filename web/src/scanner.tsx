import { useEffect, useRef, useState } from 'react'

type Detect = (canvas: HTMLCanvasElement) => Promise<string | null>

interface NativeDetector {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>
}
interface NativeDetectorClass {
  new (options: { formats: string[] }): NativeDetector
  getSupportedFormats(): Promise<string[]>
}

async function createDetector(): Promise<Detect> {
  const Native = (globalThis as { BarcodeDetector?: NativeDetectorClass }).BarcodeDetector
  if (Native && (await Native.getSupportedFormats().catch((): string[] => [])).includes('qr_code')) {
    const detector = new Native({ formats: ['qr_code'] })
    return async (canvas) => (await detector.detect(canvas))[0]?.rawValue ?? null
  }
  const { default: jsQR } = await import('jsqr')
  return async (canvas) => {
    const { data, width, height } = canvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, canvas.width, canvas.height)
    return jsQR(data, width, height, { inversionAttempts: 'dontInvert' })?.data ?? null
  }
}

function cameraProblem(error: unknown) {
  const name = (error as { name?: string }).name
  if (!window.isSecureContext) return 'The camera only works on a secure (https) address. You can search by name below.'
  if (name === 'NotAllowedError') return 'The camera is blocked. Allow it in the browser settings for this page, then reload. You can also search by name below.'
  if (name === 'NotFoundError') return 'No camera was found. You can search by name below.'
  return 'The camera did not start. Close other apps that use it and reload, or search by name below.'
}

export function Scanner({ paused, onCode }: { paused: boolean; onCode: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const [problem, setProblem] = useState('')
  const [ready, setReady] = useState(false)
  const state = useRef({ paused, onCode })
  state.current = { paused, onCode }

  useEffect(() => {
    let stream: MediaStream | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    const canvas = document.createElement('canvas')

    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('no camera')
      const [detect, media] = await Promise.all([
        createDetector(),
        navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false }),
      ])
      stream = media
      if (stopped) return media.getTracks().forEach((track) => track.stop())
      const view = video.current!
      view.srcObject = media
      await view.play()
      setReady(true)
      const look = async () => {
        if (stopped) return
        if (!state.current.paused && view.videoWidth) {
          const scale = Math.min(1, 800 / Math.max(view.videoWidth, view.videoHeight))
          canvas.width = Math.round(view.videoWidth * scale)
          canvas.height = Math.round(view.videoHeight * scale)
          canvas.getContext('2d', { willReadFrequently: true })!.drawImage(view, 0, 0, canvas.width, canvas.height)
          const code = await detect(canvas).catch(() => null)
          if (code && !stopped && !state.current.paused) state.current.onCode(code)
        }
        timer = setTimeout(look, 120)
      }
      void look()
    }
    start().catch((error) => !stopped && setProblem(cameraProblem(error)))
    return () => {
      stopped = true
      clearTimeout(timer)
      stream?.getTracks().forEach((track) => track.stop())
    }
  }, [])

  if (problem) return <p className="notice" role="alert">{problem}</p>
  return (
    <div className={ready ? 'camera on' : 'camera'}>
      <video ref={video} playsInline muted aria-label="Camera" />
      <span className="aim" aria-hidden="true" />
      {!ready && <p role="status">Starting the camera…</p>}
    </div>
  )
}
