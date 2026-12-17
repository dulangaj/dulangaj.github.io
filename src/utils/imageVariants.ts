/* ─── Image variants ─────────────────────────────────────────────────────── */
/* WebP and AVIF copies of srcset images at fixed widths (capped at source), */
/* written to public/assets/img/w/ by vite-plugin-exif at build time.        */

import { imageWidths } from '../data/generatedImageWidths'

export const IMAGE_WIDTHS = [480, 960, 1440]
export const AVATAR = { file: 'profile.jpeg', width: 192 }

export type VariantFormat = 'webp' | 'avif'

export function variantUrl(file: string, width: number, format: VariantFormat = 'webp') {
  return `/assets/img/w/${file.replace(/\.[^.]+$/, '')}-${width}.${format}`
}

function filenameFor(src?: string) {
  return src?.match(/^\/assets\/img\/([^/]+)$/)?.[1]
}

/* srcset for a top-level /assets/img/ photo; undefined for anything else */
export function srcSetFor(src?: string, format: VariantFormat = 'webp') {
  const file = filenameFor(src)
  return file && imageWidths[file]?.widths.map((w) => `${variantUrl(file, w, format)} ${w}w`).join(', ')
}

export function avifSrcSetFor(src?: string) {
  return srcSetFor(src, 'avif')
}

/* Auto-oriented source dimensions for a top-level /assets/img/ photo */
export function dimensionsFor(src?: string): { width: number; height: number } | undefined {
  const file = filenameFor(src)
  const meta = file ? imageWidths[file] : undefined
  return meta ? { width: meta.width, height: meta.height } : undefined
}
