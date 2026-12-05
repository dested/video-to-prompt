import { JPEG_QUALITY, keeperRegion } from '../keeper.js'
import type { Pick } from '../select.js'
import { drawSheet, GRID_QUALITY, sheetBatches, sheetLayout, type SheetTile } from '../sheet.js'
import { SIG_COLS, sigRows, signatureFromRgba, type Signature } from '../signature.js'
import type { GridFrame, GridOptions } from '../grids.js'
import { blobOf } from './bytes.js'
import { MissingDependencyError } from './errors.js'

/**
 * The node entry's pixels: @napi-rs/canvas (Skia, prebuilt, no system
 * libraries) drawing the same sheets and cutting the same keyframes as the
 * browser does, through the same layout code. Loaded on first use, so a run
 * with no frames (audio, `--no-frames`) never needs it.
 */

type CanvasModule = typeof import('@napi-rs/canvas')
let loaded: Promise<CanvasModule> | null = null

/** Resolves when @napi-rs/canvas loads; rejects with a MissingDependencyError saying how to install it. */
export async function canvasReady(): Promise<void> {
  await loadCanvas()
}

function loadCanvas(): Promise<CanvasModule> {
  loaded ??= import('@napi-rs/canvas').catch((error: unknown) => {
    loaded = null
    throw new MissingDependencyError(
      `@napi-rs/canvas isn't installed (${error instanceof Error ? error.message : String(error)})`,
      'install it next to this package (`bun add @napi-rs/canvas` or `npm i @napi-rs/canvas`), or run with --no-frames'
    )
  })
  return loaded
}

/** A frame held at full size: RGBA, as ffmpeg handed it over. */
export interface RgbaFrame {
  width: number
  height: number
  data: Uint8Array
}

/** Cuts and encodes keyframes from held frames, as the browser's Keeper does. */
export class NodeKeeper {
  private constructor(private readonly cv: CanvasModule) {}

  static async create(): Promise<NodeKeeper> {
    return new NodeKeeper(await loadCanvas())
  }

  /** The JPEG for `pick` (the whole screen or its detail region) out of `frame`. */
  async encode(pick: { detail?: Pick['detail'] }, frame: RgbaFrame): Promise<Uint8Array> {
    const src = this.cv.createCanvas(frame.width, frame.height)
    const pixels = new Uint8ClampedArray(
      frame.data.buffer,
      frame.data.byteOffset,
      frame.data.byteLength
    )
    src
      .getContext('2d')
      .putImageData(new this.cv.ImageData(pixels, frame.width, frame.height), 0, 0)
    const { sx, sy, sw, sh, width, height } = keeperRegion(pick, frame.width, frame.height)
    const out = this.cv.createCanvas(width, height)
    const ctx = out.getContext('2d')
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(src, sx, sy, sw, sh, 0, 0, width, height)
    return out.encode('jpeg', Math.round(JPEG_QUALITY * 100))
  }
}

/** Contact sheets from keyframe JPEGs, nine per sheet: grids.ts's sheets, drawn by Skia. */
export async function makeGridsNode(frames: GridFrame[], opts: GridOptions = {}): Promise<Blob[]> {
  if (!frames.length) return []
  const cv = await loadCanvas()
  const decode = async (blob: Blob) => cv.loadImage(new Uint8Array(await blob.arrayBuffer()))
  const sheets: Blob[] = []
  for (const batch of sheetBatches(frames)) {
    const images = await Promise.all(batch.map((f) => decode(f.detail?.base ?? f.blob)))
    const overlays = await Promise.all(batch.map((f) => (f.detail ? decode(f.blob) : null)))
    const first = images[0]
    if (!first) continue
    const layout = sheetLayout(batch.length, first.width / first.height, opts.width)
    const canvas = cv.createCanvas(layout.width, layout.height)
    const tiles: SheetTile<InstanceType<CanvasModule['Image']>>[] = batch.map((frame, i) => {
      const overlay = overlays[i]
      const box = frame.detail?.box
      return {
        image: images[i] ?? first,
        label: frame.label,
        ...(frame.change ? { change: frame.change } : {}),
        ...(overlay && box ? { overlay: { image: overlay, box } } : {}),
      }
    })
    drawSheet(canvas.getContext('2d'), tiles, layout)
    const jpeg = await canvas.encode('jpeg', Math.round(GRID_QUALITY * 100))
    sheets.push(blobOf(jpeg, 'image/jpeg'))
  }
  return sheets
}

/** A keyframe JPEG read back to the Selector's luma grid, to compare two keyframes cut from different files (1.7+). */
export async function jpegSignature(jpeg: Uint8Array): Promise<Signature> {
  const cv = await loadCanvas()
  const image = await cv.loadImage(jpeg)
  const rows = sigRows(image.width, image.height)
  const canvas = cv.createCanvas(SIG_COLS, rows)
  const ctx = canvas.getContext('2d')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(image, 0, 0, SIG_COLS, rows)
  return signatureFromRgba(ctx.getImageData(0, 0, SIG_COLS, rows).data, SIG_COLS, rows)
}
