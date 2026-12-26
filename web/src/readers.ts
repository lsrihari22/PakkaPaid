import worker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import type { Readers } from '../../shared/engine/files.ts'

export const readers: Readers = {
  async pdf() {
    const pdf = await import('pdfjs-dist/legacy/build/pdf.mjs')
    pdf.GlobalWorkerOptions.workerSrc = worker
    return pdf as never
  },
  sheet: () => import('xlsx'),
}
