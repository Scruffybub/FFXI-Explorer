import type { MapStyle, ZoneMap } from './mapMaker'
import type { Parchment } from './mapParchment'

/**
 * The map maker, stage 2 (2026-11-24): the traced plan (mapMaker) set on a
 * finished page, in either look Ryan chose.
 *
 *  - parchment: aged paper (layered noise, darker toward a ragged edge),
 *    brown ink thickened to read at size, a ribbon banner with the zone's
 *    name, a compass rose, and a grid of letters across and numbers down
 *    in the margin, after the game's own area maps.
 *  - clean: white page, a thin frame, the name in a plain face, a north
 *    arrow, a scale bar in yalms (one world unit) and a light grid.
 *
 * The grid is 15 x 15 over the map, like the game's (and the game's own when
 * the map was framed to a game page, mapAlign). The compass and banner go in
 * the corners the map leaves emptiest.
 *
 * Parchment with `sheet` (2026-12-05, Ryan): the game's own blank parchment,
 * rebuilt from the player's map pages (mapParchment), stretched so its grid
 * is the map's; its frame, letters and numbers are the page's.
 */

export interface MapPage {
  width: number
  height: number
  rgba: Uint8ClampedArray
  /** Page pixels round the drawn map (the map starts at margin, margin). */
  margin: number
}

/** Grid cells across and down, as on the game's maps (A-O, 1-15). */
const CELLS = 15

export function composeMapPage(map: ZoneMap, opts: { style: MapStyle; title: string; sheet?: Parchment | null }): MapPage {
  const parch = opts.style === 'parchment'
  const picture = parch ? opts.sheet ?? null : null
  // A sheet with a grid frames the map itself; a picture without one is paper.
  const sheet = picture?.grid ? (picture as Parchment & { grid: NonNullable<Parchment['grid']> }) : null
  // Black lines on white to colour in: no grid across the map (it would cut
  // every shape into squares), only its frame and labels.
  const outline = opts.style === 'outline'
  const s = Math.max(map.width, map.height)
  // Margin for the grid labels and the paper's edge; ink lines a pixel per ~900.
  // With the sheet: its own margin round its grid, at the map's scale.
  const inner = sheet ? sheet.grid.cell * CELLS : 0
  const kx = sheet ? map.width / inner : 0, ky = sheet ? map.height / inner : 0
  const margin = sheet
    ? Math.ceil(Math.max(sheet.grid.x0 * kx, sheet.grid.y0 * ky, (sheet.width - sheet.grid.x0 - inner) * kx, (sheet.height - sheet.grid.y0 - inner) * ky))
    : Math.round(s * 0.06)
  const inkR = Math.max(1, Math.round(s / 900))
  const W = map.width + margin * 2, H = map.height + margin * 2
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')!

  // ── Paper ──
  const paper = ctx.createImageData(W, H)
  const noise = parch ? valueNoise(W, H, 7) : null
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4
      if (!parch) {
        const p = outline ? 255 : null
        paper.data[o] = p ?? 252; paper.data[o + 1] = p ?? 251; paper.data[o + 2] = p ?? 248; paper.data[o + 3] = 255
        continue
      }
      // Darker toward the edge, mottled by the noise; the edge itself ragged.
      const ex = Math.min(x, W - 1 - x) / margin, ey = Math.min(y, H - 1 - y) / margin
      const n = noise![y * W + x]
      const edge = Math.min(ex, ey) + (n - 0.5) * 0.35
      if (edge < 0.08) { paper.data[o + 3] = 0; continue }
      const burn = edge < 0.35 ? (0.35 - edge) / 0.35 : 0
      const k = (0.9 + n * 0.16) * (1 - burn * 0.45)
      paper.data[o] = 222 * k; paper.data[o + 1] = 204 * k; paper.data[o + 2] = 156 * k * (1 - burn * 0.15); paper.data[o + 3] = 255
    }
  }
  ctx.putImageData(paper, 0, 0)
  if (picture && !sheet) {
    const pc = document.createElement('canvas')
    pc.width = picture.width
    pc.height = picture.height
    const pd = pc.getContext('2d')!.createImageData(picture.width, picture.height)
    pd.data.set(picture.rgba)
    pc.getContext('2d')!.putImageData(pd, 0, 0)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(pc, 0, 0, W, H)
  }
  if (sheet) {
    const sc = document.createElement('canvas')
    sc.width = sheet.width
    sc.height = sheet.height
    const sd = sc.getContext('2d')!.createImageData(sheet.width, sheet.height)
    sd.data.set(sheet.rgba)
    sc.getContext('2d')!.putImageData(sd, 0, 0)
    ctx.fillStyle = 'rgb(0,0,0)'
    ctx.fillRect(0, 0, W, H)
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(sc, margin - sheet.grid.x0 * kx, margin - sheet.grid.y0 * ky, sheet.width * kx, sheet.height * ky)
  }

  // ── The map: its ground, then its ink thickened, mottled like the paper ──
  const body = ctx.createImageData(map.width, map.height)
  const inkCol = parch ? [86, 56, 30] : outline ? [0, 0, 0] : [44, 44, 50]
  const grown = dilate(map.ink, map.width, map.height, inkR - 1)
  const paperRGB = parch ? [214, 202, 158] : outline ? [255, 255, 255] : [246, 244, 239]
  for (let i = 0; i < map.width * map.height; i++) {
    const o = i * 4
    let r = map.rgba[o], g = map.rgba[o + 1], b = map.rgba[o + 2], a = 255
    // The trace's own paper shows the page's paper through it.
    if (r === paperRGB[0] && g === paperRGB[1] && b === paperRGB[2]) a = 0
    // Thickened ink stays off walkable ground (a path a pixel wide would vanish under it).
    if (grown[i] && (map.ink[i] || !map.reach[i])) { r = inkCol[0]; g = inkCol[1]; b = inkCol[2]; a = 255 }
    else if (parch && a) {
      const n = noise![(Math.floor(i / map.width) + margin) * W + (i % map.width) + margin]
      const k = 0.92 + n * 0.14
      r *= k; g *= k; b *= k
    }
    body.data[o] = r; body.data[o + 1] = g; body.data[o + 2] = b; body.data[o + 3] = a
  }
  const tmp = document.createElement('canvas')
  tmp.width = map.width
  tmp.height = map.height
  tmp.getContext('2d')!.putImageData(body, 0, 0)
  ctx.drawImage(tmp, margin, margin)

  // ── Grid: 15 x 15 over the map, letters across, numbers down ──
  const cw = map.width / CELLS, ch = map.height / CELLS
  // On a sheet, its own grid shows on the paper: ours only over the map's
  // ground, which hides it (a pixel or two apart, they'd read double).
  const gc = sheet ? document.createElement('canvas') : null
  const g = gc ? (gc.width = W, gc.height = H, gc.getContext('2d')!) : ctx
  g.strokeStyle = parch ? 'rgba(86,56,30,0.22)' : 'rgba(60,60,70,0.12)'
  g.lineWidth = Math.max(1, s / 1600)
  for (let k = 0; k <= CELLS && !outline; k++) {
    g.beginPath(); g.moveTo(margin + k * cw, margin); g.lineTo(margin + k * cw, margin + map.height); g.stroke()
    g.beginPath(); g.moveTo(margin, margin + k * ch); g.lineTo(margin + map.width, margin + k * ch); g.stroke()
  }
  if (gc) {
    g.globalCompositeOperation = 'destination-in'
    g.drawImage(tmp, margin, margin)
    ctx.drawImage(gc, 0, 0)
  }
  // The sheet has its own frame, letters and numbers.
  if (!sheet) {
    ctx.strokeStyle = parch ? 'rgba(86,56,30,0.8)' : 'rgba(60,60,70,0.6)'
    ctx.lineWidth = Math.max(1.5, s / 700)
    ctx.strokeRect(margin, margin, map.width, map.height)
    const labelPx = Math.round(margin * 0.36)
    ctx.fillStyle = parch ? 'rgb(86,56,30)' : 'rgb(80,80,90)'
    ctx.font = `${parch ? '' : '600 '}${labelPx}px ${parch ? 'Georgia, "Times New Roman", serif' : '"Segoe UI", Arial, sans-serif'}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    for (let k = 0; k < CELLS; k++) {
      const letter = String.fromCharCode(65 + k), num = String(k + 1)
      ctx.fillText(letter, margin + (k + 0.5) * cw, margin / 2)
      ctx.fillText(letter, margin + (k + 0.5) * cw, H - margin / 2)
      ctx.fillText(num, margin / 2, margin + (k + 0.5) * ch)
      ctx.fillText(num, W - margin / 2, margin + (k + 0.5) * ch)
    }
  }

  // ── Banner and compass in the emptiest corners ──
  const { banner: [bx, by, bw, bh], rose: [cx, cy, cr] } = chromePlaces(map, margin)
  if (parch) ribbon(ctx, bx, by, bw, bh, opts.title)
  else {
    ctx.fillStyle = outline ? 'rgb(255,255,255)' : 'rgba(252,251,248,0.92)'
    ctx.fillRect(bx, by, bw, bh)
    ctx.fillStyle = 'rgb(40,40,48)'
    ctx.textAlign = 'left'
    ctx.font = `600 ${Math.round(bh * 0.5)}px "Segoe UI", Arial, sans-serif`
    ctx.fillText(opts.title, bx + bh * 0.3, by + bh / 2, bw - bh * 0.6)
  }
  if (parch) compassRose(ctx, cx, cy, cr)
  else northArrow(ctx, cx, cy, cr)
  if (!parch) scaleBar(ctx, map, margin, s)

  const out = ctx.getImageData(0, 0, W, H)
  return { width: W, height: H, rgba: out.data, margin }
}

/** The banner (x, y, width, height) and compass (centre, radius) on a page, in its emptiest corners. */
function chromePlaces(map: ZoneMap, margin: number): { banner: [number, number, number, number]; rose: [number, number, number] } {
  const s = Math.max(map.width, map.height)
  const corners = emptiestCorners(map)
  const titleCorner = corners[0], compassCorner = corners[1]
  const bw = map.width * 0.42, bh = s * 0.07
  const bx = margin + (titleCorner[0] ? map.width - bw - s * 0.02 : s * 0.02)
  const by = margin + (titleCorner[1] ? map.height - bh - s * 0.02 : s * 0.02)
  const cr = s * 0.07
  const cx = margin + (compassCorner[0] ? map.width - cr * 1.4 : cr * 1.4)
  const cy = margin + (compassCorner[1] ? map.height - cr * 1.4 : cr * 1.4)
  return { banner: [bx, by, bw, bh], rose: [cx, cy, cr] }
}

/**
 * What text drawn over a page should stay off (left, top, right, bottom in
 * page pixels): the banner with its ribbon tails, the compass with its "N".
 * And the frame round the map, to stay inside.
 */
export function pageChrome(map: ZoneMap, margin: number): { frame: [number, number, number, number]; keepOff: [number, number, number, number][] } {
  const { banner: [bx, by, bw, bh], rose: [cx, cy, cr] } = chromePlaces(map, margin)
  return {
    frame: [margin, margin, margin + map.width, margin + map.height],
    keepOff: [[bx - bh * 0.5, by - bh * 0.1, bx + bw + bh * 0.5, by + bh * 1.4], [cx - cr * 1.2, cy - cr * 1.6, cx + cr * 1.2, cy + cr * 1.2]],
  }
}

/** Corners [right?, bottom?] in order of how little map they hold (least first). */
function emptiestCorners(map: ZoneMap): [0 | 1, 0 | 1][] {
  const qw = Math.floor(map.width * 0.45), qh = Math.floor(map.height * 0.3)
  const score = (rx: 0 | 1, ry: 0 | 1) => {
    let n = 0
    const x0 = rx ? map.width - qw : 0, y0 = ry ? map.height - qh : 0
    for (let y = y0; y < y0 + qh; y += 3) for (let x = x0; x < x0 + qw; x += 3) {
      const o = (y * map.width + x) * 4
      // Anything but the trace's paper counts as map.
      if (map.rgba[o] !== map.rgba[0] || map.rgba[o + 1] !== map.rgba[1] || map.rgba[o + 2] !== map.rgba[2]) n++
    }
    return n
  }
  const all: [0 | 1, 0 | 1][] = [[0, 0], [1, 0], [0, 1], [1, 1]]
  return all.map(c => [c, score(c[0], c[1])] as const).sort((a, b) => a[1] - b[1]).map(e => e[0])
}

/** A parchment ribbon: a scroll with folded ends, the name in it. */
function ribbon(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, title: string) {
  const fold = h * 0.6
  ctx.save()
  ctx.lineWidth = Math.max(1.5, h / 22)
  ctx.strokeStyle = 'rgb(96,64,34)'
  // Tails behind, then the band.
  ctx.fillStyle = 'rgb(206,184,132)'
  for (const side of [0, 1]) {
    const tx = side ? x + w - fold * 0.4 : x - fold * 0.6
    ctx.beginPath()
    ctx.moveTo(tx, y + h * 0.3)
    ctx.lineTo(tx + fold, y + h * 0.3)
    ctx.lineTo(tx + fold, y + h * 1.25)
    ctx.lineTo(tx, y + h * 1.25)
    ctx.lineTo(side ? tx + fold * 0.35 : tx + fold * 0.35, y + h * 0.78)
    ctx.closePath()
    ctx.fill(); ctx.stroke()
  }
  ctx.fillStyle = 'rgb(228,210,162)'
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.quadraticCurveTo(x + w / 2, y - h * 0.18, x + w, y)
  ctx.lineTo(x + w, y + h)
  ctx.quadraticCurveTo(x + w / 2, y + h - h * 0.18, x, y + h)
  ctx.closePath()
  ctx.fill(); ctx.stroke()
  ctx.fillStyle = 'rgb(86,52,26)'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = `${Math.round(h * 0.46)}px Georgia, "Times New Roman", serif`
  ctx.fillText(title.toUpperCase(), x + w / 2, y + h * 0.47, w * 0.9)
  ctx.restore()
}

/** An eight-point compass rose with N above. */
function compassRose(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  ctx.save()
  ctx.translate(cx, cy)
  ctx.lineWidth = Math.max(1, r / 40)
  ctx.strokeStyle = 'rgb(86,56,30)'
  for (let k = 0; k < 8; k++) {
    const long = k % 2 === 0, len = long ? r : r * 0.55, wid = long ? r * 0.16 : r * 0.1
    ctx.save()
    ctx.rotate((k * Math.PI) / 4)
    for (const half of [0, 1]) {
      ctx.beginPath()
      ctx.moveTo(0, 0)
      ctx.lineTo(half ? wid : -wid, -wid)
      ctx.lineTo(0, -len)
      ctx.closePath()
      ctx.fillStyle = half ? 'rgb(120,84,46)' : 'rgb(232,214,170)'
      ctx.fill(); ctx.stroke()
    }
    ctx.restore()
  }
  ctx.beginPath(); ctx.arc(0, 0, r * 0.62, 0, Math.PI * 2); ctx.stroke()
  ctx.fillStyle = 'rgb(86,52,26)'
  ctx.font = `${Math.round(r * 0.34)}px Georgia, serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'bottom'
  ctx.fillText('N', 0, -r * 1.02)
  ctx.restore()
}

/** A plain north arrow. */
function northArrow(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  ctx.save()
  ctx.translate(cx, cy)
  ctx.fillStyle = 'rgb(50,50,58)'
  ctx.beginPath()
  ctx.moveTo(0, -r * 0.8); ctx.lineTo(r * 0.3, r * 0.4); ctx.lineTo(0, r * 0.2); ctx.lineTo(-r * 0.3, r * 0.4)
  ctx.closePath(); ctx.fill()
  ctx.font = `600 ${Math.round(r * 0.4)}px "Segoe UI", Arial, sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'bottom'
  ctx.fillText('N', 0, -r * 0.85)
  ctx.restore()
}

/** A scale bar in yalms (one world unit), a round length near a fifth of the map's width. */
function scaleBar(ctx: CanvasRenderingContext2D, map: ZoneMap, margin: number, s: number) {
  const target = (map.width * 0.2) / map.scale
  const nice = [10, 20, 25, 50, 100, 200, 250, 500, 1000].reduce((a, b) => (Math.abs(b - target) < Math.abs(a - target) ? b : a))
  const len = nice * map.scale, h = s * 0.008
  const x = margin + map.width - len - s * 0.03, y = margin + map.height - s * 0.03
  ctx.save()
  ctx.fillStyle = 'rgb(50,50,58)'
  ctx.fillRect(x, y, len / 2, h)
  ctx.strokeStyle = 'rgb(50,50,58)'
  ctx.lineWidth = Math.max(1, h / 4)
  ctx.strokeRect(x, y, len, h)
  ctx.font = `${Math.round(s * 0.016)}px "Segoe UI", Arial, sans-serif`
  ctx.textAlign = 'right'
  ctx.textBaseline = 'bottom'
  ctx.fillText(`${nice} yalms`, x + len, y - h * 0.5)
  ctx.restore()
}

/** Grows a mask by r pixels (square). */
function dilate(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r <= 0) return mask
  const rows = new Uint8Array(mask.length)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let on = 0
    for (let d = -r; d <= r && !on; d++) { const xx = x + d; if (xx >= 0 && xx < w && mask[y * w + xx]) on = 1 }
    rows[y * w + x] = on
  }
  const out = new Uint8Array(mask.length)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let on = 0
    for (let d = -r; d <= r && !on; d++) { const yy = y + d; if (yy >= 0 && yy < h && rows[yy * w + x]) on = 1 }
    out[y * w + x] = on
  }
  return out
}

/** Smooth noise in [0, 1], a few octaves, for the paper's mottling. */
function valueNoise(w: number, h: number, seed: number): Float32Array {
  const out = new Float32Array(w * h)
  let amp = 0.5, total = 0
  for (const cell of [Math.max(w, h) / 6, Math.max(w, h) / 18, Math.max(w, h) / 60]) {
    const gw = Math.ceil(w / cell) + 2, gh = Math.ceil(h / cell) + 2
    const grid = new Float32Array(gw * gh)
    let r = seed * 9301 + Math.round(cell)
    for (let i = 0; i < grid.length; i++) { r = (r * 1103515245 + 12345) & 0x7fffffff; grid[i] = r / 0x7fffffff }
    for (let y = 0; y < h; y++) {
      const gy = y / cell, y0 = Math.floor(gy), fy = gy - y0, sy = fy * fy * (3 - 2 * fy)
      for (let x = 0; x < w; x++) {
        const gx = x / cell, x0 = Math.floor(gx), fx = gx - x0, sx = fx * fx * (3 - 2 * fx)
        const a = grid[y0 * gw + x0], b = grid[y0 * gw + x0 + 1], c = grid[(y0 + 1) * gw + x0], d = grid[(y0 + 1) * gw + x0 + 1]
        out[y * w + x] += amp * (a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy)
      }
    }
    total += amp
    amp /= 2
  }
  for (let i = 0; i < out.length; i++) out[i] /= total
  return out
}
