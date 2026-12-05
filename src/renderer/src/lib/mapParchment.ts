import { gameDrawing, gameLandMask, pageGrid, type GameGrid } from './mapAlign'

/**
 * The game's blank parchment, rebuilt from the player's own map pages
 * (2026-12-05): every area map is drawn on the same sheet (its torn edge,
 * frame, letters and numbers, and 15 x 15 grid), so each pixel's usual value
 * over many pages, the drawn parts of each left out, is the sheet itself.
 * Nothing of the game's is shipped: it is made from the install it reads.
 */
export interface Parchment {
  width: number
  height: number
  rgba: Uint8ClampedArray
  /** Its 15 x 15 grid in its own pixels; null for a picture with none (plain paper). */
  grid: GameGrid | null
}

/** The usual sheet's grid (found on 115 of 196 first pages, 2026-12-05; most of the rest draw over too much of it to find). */
const SHEET = { x0: 16.9, y0: 17.1, cell: 31.87 }

type Page = { width: number; height: number; rgba: ArrayLike<number> }

export function blankParchment(pages: Page[]): Parchment | null {
  // Only pages on the usual sheet: its size, and its grid where the usual one is.
  const usable: { page: Page; skip: Uint8Array }[] = []
  let W = 0, H = 0
  for (const p of pages) {
    if (!W) { W = p.width; H = p.height }
    if (p.width !== W || p.height !== H) continue
    const g = pageGrid(p)
    if (!g.found || Math.abs(g.x0 - SHEET.x0) > 0.6 || Math.abs(g.y0 - SHEET.y0) > 0.6 || Math.abs(g.cell - SHEET.cell) > 0.15) continue
    // Left out: what the page draws (shapes, banner, labels), its compass rose and painted land.
    const d = gameDrawing(p), land = gameLandMask(p)
    // The rose's outer points slip past its mask, so it is grown further.
    const skip = grow(d.foot.map((f, i) => f || land[i]) as Uint8Array, W, H, 3), rose = grow(d.compass, W, H, 14)
    for (let i = 0; i < skip.length; i++) if (rose[i]) skip[i] = 1
    usable.push({ page: p, skip })
  }
  if (usable.length < 8) return null
  const rgba = new Uint8ClampedArray(W * H * 4)
  const lum: number[] = [], who: number[] = []
  for (let i = 0; i < W * H; i++) {
    lum.length = 0; who.length = 0
    for (let k = 0; k < usable.length; k++) {
      if (usable[k].skip[i]) continue
      const o = i * 4, c = usable[k].page.rgba
      lum.push(c[o] * 3 + c[o + 1] * 4 + c[o + 2]); who.push(k)
    }
    // Too few clean samples here: every page left it out, so take them all.
    if (lum.length < 3) for (let k = 0; k < usable.length; k++) { const o = i * 4, c = usable[k].page.rgba; lum.push(c[o] * 3 + c[o + 1] * 4 + c[o + 2]); who.push(k) }
    // A bright-leaning middle (the 80th percentile by brightness), its colour
    // taken whole from that page: the banners' and compass roses' thin lines
    // that slip past the masks are darker than the paper, and fewer than 20%
    // of pages have one at any pixel; the sheet's own lines are on them all.
    const order = lum.map((_, j) => j).sort((a, b) => lum[a] - lum[b])
    const k = who[order[Math.floor((order.length - 1) * 0.8)]], o = i * 4, c = usable[k].page.rgba
    rgba[o] = c[o]; rgba[o + 1] = c[o + 1]; rgba[o + 2] = c[o + 2]; rgba[o + 3] = c[o + 3]
  }
  const grid = pageGrid({ width: W, height: H, rgba })
  return { width: W, height: H, rgba, grid: grid.found ? grid : { ...SHEET, found: true } }
}

/** Grows a mask by r pixels (square). */
function grow(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const out = new Uint8Array(mask.length)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!mask[y * w + x]) continue
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const X = x + dx, Y = y + dy
      if (X >= 0 && Y >= 0 && X < w && Y < h) out[Y * w + X] = 1
    }
  }
  return out
}

/**
 * The player's own parchment picture (2026-12-05, Ryan: a sharper copy of
 * the game's sheet). Its grid is looked for at the game page's size, so a
 * copy of the game's sheet at any size lines up the same; a picture without
 * one is plain paper, with the page's own frame and letters.
 */
export async function parchmentFromImage(bytes: Uint8Array): Promise<Parchment> {
  const bmp = await createImageBitmap(new Blob([new Uint8Array(bytes)]))
  const W = bmp.width, H = bmp.height
  const full = document.createElement('canvas')
  full.width = W
  full.height = H
  const fc = full.getContext('2d')!
  fc.drawImage(bmp, 0, 0)
  const rgba = fc.getImageData(0, 0, W, H).data
  // The grid, found on a 512 x 512 copy (the game page's size).
  const small = document.createElement('canvas')
  small.width = 512
  small.height = 512
  const sc = small.getContext('2d')!
  sc.imageSmoothingQuality = 'high'
  sc.drawImage(bmp, 0, 0, 512, 512)
  bmp.close()
  const g = Math.abs(W / H - 1) < 0.02 ? pageGrid({ width: 512, height: 512, rgba: sc.getImageData(0, 0, 512, 512).data }) : null
  const k = W / 512
  return { width: W, height: H, rgba, grid: g && g.found ? { x0: g.x0 * k, y0: g.y0 * (H / 512), cell: g.cell * k, found: true } : null }
}
