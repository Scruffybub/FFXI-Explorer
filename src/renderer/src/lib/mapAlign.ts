import type { Bounds, ZoneMap } from './mapMaker'

/**
 * Lines a drawn map up with the game's own area map (Ryan, 2026-11-24), so
 * the page's A-O / 1-15 grid names the same squares the game's does.
 *
 * The game's map is a 512 x 512 page whose grid is 15 square cells inside a
 * frame. Both maps face north and look straight down, so world -> game page
 * is a scale and an offset: gx = ox + s * x, gy = oy - s * z (DAT x, z).
 * Found by fitting shapes, not read from the game (where it keeps those
 * numbers is not known yet):
 *
 *  1. The game page's ink: pixels clearly darker than the paper round them.
 *     Long straight runs are the grid and the frame: they give the grid's
 *     origin and cell size, and are taken out of the ink.
 *  2. The game's land: an orange hatched band runs round every coast, so
 *     what the grid's frame can't reach without crossing it is land. (A
 *     first try matched our edges to the ink instead; the hatching inside
 *     the land let a shrunken copy fit anywhere in it.)
 *  3. Our walkable ground (mapMaker `reach`) against that land, scored by
 *     overlap (intersection over union), so shrinking and growing both
 *     cost. It starts at the scale that makes the two areas equal with the
 *     centroids together, then searches scale and offset coarse to fine.
 *  4. Towns have no coast band: streets are lighter paint outlined in ink
 *     over grey shading, and the colours overlap too much to separate. If
 *     the land fit is poor, our outline (mapMaker `ink`) is matched to the
 *     game's ink both ways: the share of our outline within 2 game pixels of
 *     its ink, and the share of its ink within 2 pixels of ours. Their
 *     harmonic mean is the score; a shrunken copy scores on the first but
 *     not the second.
 *
 * The grid's footprint in world units is then the frame the drawer draws
 * (mapMaker `frame`), so the page's own 15 x 15 grid lands on the game's.
 */

export interface GameGrid {
  /** The grid's top-left corner and cell size, in game page pixels. */
  x0: number
  y0: number
  cell: number
  /** Whether the grid lines were found on the page (else the usual layout is assumed). */
  found: boolean
}

export interface Alignment {
  /** Game page pixels per world unit, and the page position of world (0, 0). */
  s: number
  ox: number
  oy: number
  /**
   * How it was found: 'land' (our walkable ground over the game's painted
   * land, fields) or 'outline' (our outline over the game's ink, towns).
   */
  method: 'land' | 'outline'
  /** Whether the scale was snapped to the field maps' one (FIELD_SCALE). */
  snapped: boolean
  /** Its score, 0-1: overlap (land) or how well the outlines agree both ways (outline). */
  fit: number
  /** Whether the score is good enough to trust. */
  ok: boolean
  grid: GameGrid
  /** The game grid's footprint in world units: what the drawer should frame. */
  frame: Bounds
}

/** Scores to trust: land overlap, and outline agreement (Bastok Markets, 2026-11-24). */
const LAND_OK = 0.5
const OUTLINE_OK = 0.3
interface Fit {
  s: number; ox: number; oy: number; v: number
  score?: (s: number, ox: number, oy: number) => number
  /** The same score from a few hundred points: for wide searches, refined with score after. */
  coarse?: (s: number, ox: number, oy: number) => number
}
/**
 * The game draws its field maps at one scale: West Ronfaure, East Ronfaure
 * and South Gustaberg fitted freely at 0.2024, 0.2018 and 0.2010 game pixels
 * per yalm (2026-11-24), i.e. one pixel per five yalms. A fit within 15% of
 * it snaps to it and only the offset is fitted again.
 */
const FIELD_SCALE = 0.2
/**
 * Round scales tried for the outline fit when it doesn't land near the field
 * scale: towns are drawn larger (Bastok Markets, by its two exits, about one
 * pixel per yalm), and a free scale search on outlines wandered (1.34).
 */
const ROUND_SCALES = [0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.75, 0.8, 1, 1.2, 1.25, 1.5, 1.6, 2]

/** How much warmer (R - B) than the paper the coast band is. */
const BAND = 22
const CELLS = 15

export function alignToGameMap(map: ZoneMap, page: { width: number; height: number; rgba: ArrayLike<number> }): Alignment | null {
  const W = page.width, H = page.height
  const ink = gameInk(page)
  const grid = findGrid(ink, W, H)
  const land = gameLand(page, grid)
  let fit: Fit | null = landFit(map, W, H, land)
  let method: Alignment['method'] = 'land'
  if (!fit || fit.v < LAND_OK) {
    const out = outlineFit(map, W, H, ink, grid)
    // The outline fit when the land one fails: if it scores near it, or clears its own bar.
    if (out && (!fit || out.v > fit.v * 0.6 || out.v >= OUTLINE_OK)) { fit = out; method = 'outline' }
  }
  if (!fit) return null
  let snapped = false
  if (fit.score && Math.abs(fit.s / FIELD_SCALE - 1) < 0.15) {
    // Keep the map's middle where the free fit put it, then search the offset.
    const s0 = FIELD_SCALE
    const wx = (map.bounds.minX + map.bounds.maxX) / 2, wz = (map.bounds.minZ + map.bounds.maxZ) / 2
    let at = { ox: fit.ox + (fit.s - s0) * wx, oy: fit.oy - (fit.s - s0) * wz, v: -1 }
    for (const [reach, d] of [[24, 1], [1.5, 0.25]] as const) {
      const start = at
      for (let ox = start.ox - reach; ox <= start.ox + reach + 1e-9; ox += d) {
        for (let oy = start.oy - reach; oy <= start.oy + reach + 1e-9; oy += d) {
          const v = fit.score(s0, ox, oy)
          if (v > at.v) at = { ox, oy, v }
        }
      }
    }
    if (at.v >= fit.v * 0.9) { fit = { s: s0, ox: at.ox, oy: at.oy, v: at.v }; snapped = true }
  }
  // An outline fit that didn't snap: the best of the round scales instead.
  // Searched with the coarse score (a few hundred points), the best few
  // places of each scale then refined with the full one (2026-12-02: the
  // full score everywhere took up to ten seconds a page).
  if (!snapped && method === 'outline' && fit.score) {
    const full = fit.score, coarse = fit.coarse ?? fit.score
    const inner = grid.cell * CELLS, b = map.bounds
    let pick: Fit | null = null
    for (const sc of ROUND_SCALES) {
      const ox0 = grid.x0 - sc * b.minX - 20, ox1 = grid.x0 + inner - sc * b.maxX + 20
      const oy0 = grid.y0 + sc * b.maxZ - 20, oy1 = grid.y0 + inner + sc * b.minZ + 20
      if (ox1 < ox0 || oy1 < oy0) continue
      const cands: { ox: number; oy: number; v: number }[] = []
      for (let ox = ox0; ox <= ox1; ox += 3) for (let oy = oy0; oy <= oy1; oy += 3) {
        const v = coarse(sc, ox, oy)
        if (cands.length < 8 || v > cands[cands.length - 1].v) {
          cands.push({ ox, oy, v }); cands.sort((p, q) => q.v - p.v); if (cands.length > 8) cands.pop()
        }
      }
      for (const c of cands) {
        let at = { ox: c.ox, oy: c.oy, v: full(sc, c.ox, c.oy) }
        for (const [reach, d] of [[3, 1], [1, 0.25]] as const) {
          const start = at
          for (let ox = start.ox - reach; ox <= start.ox + reach + 1e-9; ox += d) for (let oy = start.oy - reach; oy <= start.oy + reach + 1e-9; oy += d) {
            const v = full(sc, ox, oy)
            if (v > at.v) at = { ox, oy, v }
          }
        }
        if (!pick || at.v > pick.v) pick = { s: sc, ox: at.ox, oy: at.oy, v: at.v }
      }
    }
    if (pick) { fit = pick; snapped = true }
  }
  const { s, ox, oy } = fit
  const inner = grid.cell * CELLS
  return {
    s, ox, oy, method, snapped, fit: fit.v, ok: fit.v >= (method === 'land' ? LAND_OK : OUTLINE_OK), grid,
    frame: {
      minX: (grid.x0 - ox) / s, maxX: (grid.x0 + inner - ox) / s,
      maxZ: (oy - grid.y0) / s, minZ: (oy - grid.y0 - inner) / s,
    },
  }
}

/** Our walkable ground over the game's painted land, by overlap. */
function landFit(map: ZoneMap, W: number, H: number, land: Uint8Array): Fit | null {
  let landArea = 0
  for (let i = 0; i < land.length; i++) landArea += land[i]
  if (landArea < 200) return null

  // Our walkable ground in world units: a regular sample, and its area.
  let ours = 0
  for (let i = 0; i < map.reach.length; i++) if (map.reach[i]) ours++
  if (ours < 100) return null
  const pts: number[] = []
  const step = Math.max(1, Math.round(Math.sqrt(ours / 6000)))
  for (let y = 0; y < map.height; y += step) for (let x = 0; x < map.width; x += step) {
    if (!map.reach[y * map.width + x]) continue
    pts.push(map.bounds.minX + (x + 0.5 - map.pad) / map.scale, map.bounds.maxZ - (y + 0.5 - map.pad) / map.scale)
  }
  const oursArea = ours / (map.scale * map.scale) // world units squared
  let cx = 0, cz = 0
  for (let k = 0; k < pts.length; k += 2) { cx += pts[k]; cz += pts[k + 1] }
  cx /= pts.length / 2; cz /= pts.length / 2
  let gx0 = 0, gy0 = 0
  for (let i = 0; i < land.length; i++) if (land[i]) { gx0 += i % W; gy0 += Math.floor(i / W) }
  gx0 /= landArea; gy0 /= landArea

  /**
   * Overlap of our ground with the game's land, as intersection over union:
   * the share of our sample that lands on the game's land, times our area
   * at that scale, against the two areas. Shrinking or growing both cost.
   */
  const score = (s: number, ox: number, oy: number, every: number) => {
    let inside = 0, n = 0
    for (let k = 0; k < pts.length; k += 2 * every) {
      n++
      const gx = Math.round(ox + s * pts[k]), gy = Math.round(oy - s * pts[k + 1])
      if (gx >= 0 && gy >= 0 && gx < W && gy < H && land[gy * W + gx]) inside++
    }
    const area = oursArea * s * s, overlap = (inside / n) * area
    return overlap / (area + landArea - overlap)
  }

  // Start: the scale that makes the areas equal, centroids together.
  const s0 = Math.sqrt(landArea / oursArea)
  let best = { s: s0, ox: gx0 - s0 * cx, oy: gy0 + s0 * cz, v: 0 }
  best.v = score(best.s, best.ox, best.oy, 1)
  for (const [ds, dxy, reach, every] of [[0.02, 3, 45, 4], [0.006, 1, 8, 2], [0.002, 0.33, 2, 1]] as const) {
    const start = best
    for (let s = start.s * (1 - ds * 8); s <= start.s * (1 + ds * 8) + 1e-12; s *= 1 + ds) {
      // Keep the centroid where the start had it as the scale changes, then search round it.
      const bx = start.ox + (start.s - s) * cx, by = start.oy - (start.s - s) * cz
      for (let ox = bx - reach; ox <= bx + reach + 1e-9; ox += dxy) {
        for (let oy = by - reach; oy <= by + reach + 1e-9; oy += dxy) {
          const v = score(s, ox, oy, every)
          if (v > best.v) best = { s, ox, oy, v }
        }
      }
    }
    best.v = score(best.s, best.ox, best.oy, 1)
  }

  return { ...best, score: (sc, ox, oy) => score(sc, ox, oy, 1) }
}

/** Our outline over the game's ink, scored both ways (see the header). */
function outlineFit(map: ZoneMap, W: number, H: number, ink: Uint8Array, grid: GameGrid): Fit | null {
  const dGame = distanceMap(ink, W, H, 12)
  const dOurs = distanceMap(map.ink, map.width, map.height, 120)
  // Our outline in world units; the game's ink inside its grid in page pixels.
  const ours: number[] = []
  for (let i = 0; i < map.ink.length; i++) {
    if (!map.ink[i]) continue
    const x = i % map.width, y = (i - x) / map.width
    ours.push(map.bounds.minX + (x + 0.5 - map.pad) / map.scale, map.bounds.maxZ - (y + 0.5 - map.pad) / map.scale)
  }
  const theirs: number[] = []
  const gx0 = Math.ceil(grid.x0), gy0 = Math.ceil(grid.y0), gx1 = Math.floor(grid.x0 + grid.cell * CELLS), gy1 = Math.floor(grid.y0 + grid.cell * CELLS)
  for (let y = gy0; y < gy1; y++) for (let x = gx0; x < gx1; x++) if (ink[y * W + x]) theirs.push(x, y)
  if (ours.length < 80 || theirs.length < 80) return null
  const sample = (a: number[], n: number) => {
    const total = a.length / 2, m = Math.min(n, total), out = new Float64Array(m * 2)
    for (let k = 0; k < m; k++) { const j = Math.floor((k * total) / m) * 2; out[k * 2] = a[j]; out[k * 2 + 1] = a[j + 1] }
    return out
  }
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
  for (let k = 0; k < ours.length; k += 2) {
    minX = Math.min(minX, ours[k]); maxX = Math.max(maxX, ours[k]); minZ = Math.min(minZ, ours[k + 1]); maxZ = Math.max(maxZ, ours[k + 1])
  }
  const span = Math.max(maxX - minX, maxZ - minZ, 1), inner = grid.cell * CELLS
  const score = (o: Float64Array, t: Float64Array, s: number, ox: number, oy: number) => {
    let p = 0, r = 0
    for (let k = 0; k < o.length; k += 2) {
      const gx = Math.round(ox + s * o[k]), gy = Math.round(oy - s * o[k + 1])
      if (gx >= 0 && gy >= 0 && gx < W && gy < H && dGame[gy * W + gx] <= 2) p++
    }
    const k2 = s / map.scale // game pixels per our pixel
    for (let k = 0; k < t.length; k += 2) {
      const wx = (t[k] - ox) / s, wz = (oy - t[k + 1]) / s
      const x = Math.floor((wx - map.bounds.minX) * map.scale + map.pad), y = Math.floor((map.bounds.maxZ - wz) * map.scale + map.pad)
      if (x >= 0 && y >= 0 && x < map.width && y < map.height && dOurs[y * map.width + x] * k2 <= 2) r++
    }
    p /= o.length / 2; r /= t.length / 2
    return p + r > 0 ? (2 * p * r) / (p + r) : 0
  }
  const oc = sample(ours, 300), tc = sample(theirs, 300)
  // Every 4 pixels at every 2%. A coarse-to-fine version (every 6-8 pixels
  // with a looser tolerance first) halved the time but lost fits by a few
  // points on the full sweep (Batallia Downs [S], Misareaux Coast, two
  // dungeons; 2026-12-02), so the wide search stays exhaustive.
  const best: Fit[] = []
  for (let s = (0.25 * inner) / span; s <= (1.05 * inner) / span; s *= 1.02) {
    const ox0 = grid.x0 - s * minX - 10, ox1 = grid.x0 + inner - s * maxX + 10
    const oy0 = grid.y0 + s * maxZ - 10, oy1 = grid.y0 + inner + s * minZ + 10
    for (let ox = ox0; ox <= ox1; ox += 4) for (let oy = oy0; oy <= oy1; oy += 4) {
      const v = score(oc, tc, s, ox, oy)
      if (best.length < 8 || v > best[best.length - 1].v) {
        best.push({ s, ox, oy, v }); best.sort((a, b) => b.v - a.v); if (best.length > 8) best.pop()
      }
    }
  }
  if (!best.length) return null
  const of = sample(ours, 2000), tf = sample(theirs, 2000)
  let top: Fit = { s: 0, ox: 0, oy: 0, v: -1 }
  for (const b of best) {
    let cur = { ...b, v: score(of, tf, b.s, b.ox, b.oy) }
    for (const [ds, dxy, reach] of [[0.005, 1, 5], [0.001, 0.25, 1.25]] as const) {
      const start = cur
      for (let s = start.s * (1 - ds * 4); s <= start.s * (1 + ds * 4) + 1e-12; s *= 1 + ds) {
        for (let ox = start.ox - reach; ox <= start.ox + reach + 1e-9; ox += dxy) for (let oy = start.oy - reach; oy <= start.oy + reach + 1e-9; oy += dxy) {
          const v = score(of, tf, s, ox, oy)
          if (v > cur.v) cur = { s, ox, oy, v }
        }
      }
    }
    if (cur.v > top.v) top = cur
  }
  return { ...top, score: (sc, ox, oy) => score(of, tf, sc, ox, oy), coarse: (sc, ox, oy) => score(oc, tc, sc, ox, oy) }
}

/** Distance (pixels, chamfer 1 / 1.4) to the nearest set pixel, capped. */
function distanceMap(mask: Uint8Array, W: number, H: number, cap: number): Float32Array {
  const d = new Float32Array(W * H)
  for (let i = 0; i < d.length; i++) d[i] = mask[i] ? 0 : cap
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x
    let v = d[i]
    if (x > 0) v = Math.min(v, d[i - 1] + 1)
    if (y > 0) {
      v = Math.min(v, d[i - W] + 1)
      if (x > 0) v = Math.min(v, d[i - W - 1] + 1.4)
      if (x < W - 1) v = Math.min(v, d[i - W + 1] + 1.4)
    }
    d[i] = v
  }
  for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) {
    const i = y * W + x
    let v = d[i]
    if (x < W - 1) v = Math.min(v, d[i + 1] + 1)
    if (y < H - 1) {
      v = Math.min(v, d[i + W] + 1)
      if (x < W - 1) v = Math.min(v, d[i + W + 1] + 1.4)
      if (x > 0) v = Math.min(v, d[i + W - 1] + 1.4)
    }
    d[i] = Math.min(v, cap)
  }
  return d
}

/** The game's land mask, for overlays (census). */
export function gameLandMask(page: { width: number; height: number; rgba: ArrayLike<number> }): Uint8Array {
  return gameLand(page, findGrid(gameInk(page), page.width, page.height))
}

/**
 * The game's land: inside the land the paint is close to the paper, but an
 * orange hatched band runs round every coast (R - B well above the paper's).
 * Everything the grid's frame reaches without crossing the band is outside;
 * what is left inside the grid, in pieces big enough to be land rather than
 * a label or the crest, is the land (its band included).
 */
function gameLand(page: { width: number; height: number; rgba: ArrayLike<number> }, grid: GameGrid): Uint8Array {
  const W = page.width, H = page.height, n = W * H
  const warm = new Float32Array(n)
  for (let i = 0; i < n; i++) warm[i] = page.rgba[i * 4] - page.rgba[i * 4 + 2]
  // The paper's warmth: the median over the grid.
  const x0 = Math.ceil(grid.x0), y0 = Math.ceil(grid.y0)
  const x1 = Math.floor(grid.x0 + grid.cell * CELLS), y1 = Math.floor(grid.y0 + grid.cell * CELLS)
  const vals: number[] = []
  for (let y = y0; y < y1; y += 3) for (let x = x0; x < x1; x += 3) vals.push(warm[y * W + x])
  vals.sort((p, q) => p - q)
  const paper = vals[Math.floor(vals.length / 2)]
  const band = new Uint8Array(n)
  for (let i = 0; i < n; i++) band[i] = warm[i] > paper + BAND ? 1 : 0
  // Close one-pixel gaps in the band.
  const closed = new Uint8Array(n)
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x
    closed[i] = band[i] || (band[i - 1] && band[i + 1]) || (band[i - W] && band[i + W]) ? 1 : 0
  }
  // Outside: flood from the grid's frame over non-band pixels.
  const out = new Uint8Array(n), queue = new Int32Array(n)
  let qn = 0
  const push = (x: number, y: number) => {
    if (x < x0 || y < y0 || x >= x1 || y >= y1) return
    const i = y * W + x
    if (out[i] || closed[i]) return
    out[i] = 1; queue[qn++] = i
  }
  for (let x = x0; x < x1; x++) { push(x, y0); push(x, y1 - 1) }
  for (let y = y0; y < y1; y++) { push(x0, y); push(x1 - 1, y) }
  for (let q = 0; q < qn; q++) {
    const i = queue[q], x = i % W, y = (i - x) / W
    push(x + 1, y); push(x - 1, y); push(x, y + 1); push(x, y - 1)
  }
  // Inside the grid and not outside; keep only the big pieces.
  const land = new Uint8Array(n)
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = y * W + x; if (!out[i]) land[i] = 1 }
  const label = new Int32Array(n).fill(-1), sizes: number[] = []
  for (let i = 0; i < n; i++) {
    if (!land[i] || label[i] >= 0) continue
    const id = sizes.length
    let size = 0
    qn = 0; queue[qn++] = i; label[i] = id
    for (let q = 0; q < qn; q++) {
      const j = queue[q], x = j % W
      size++
      for (const k of [x + 1 < W ? j + 1 : -1, x > 0 ? j - 1 : -1, j + W < n ? j + W : -1, j - W]) {
        if (k >= 0 && land[k] && label[k] < 0) { label[k] = id; queue[qn++] = k }
      }
    }
    sizes.push(size)
  }
  const biggest = Math.max(0, ...sizes)
  for (let i = 0; i < n; i++) if (land[i] && sizes[label[i]] < biggest * 0.05) land[i] = 0
  return land
}

/** World point -> game page pixel, for overlays. */
export function toGamePage(a: Alignment, x: number, z: number): [number, number] {
  return [a.ox + a.s * x, a.oy - a.s * z]
}

/** Ink: pixels clearly darker than the paper round them (a box mean, radius 6). */
function gameInk(page: { width: number; height: number; rgba: ArrayLike<number> }): Uint8Array {
  const W = page.width, H = page.height, n = W * H
  const lum = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const o = i * 4
    lum[i] = page.rgba[o + 3] < 128 ? 255 : 0.3 * page.rgba[o] + 0.59 * page.rgba[o + 1] + 0.11 * page.rgba[o + 2]
  }
  const sat = new Float64Array((W + 1) * (H + 1))
  for (let y = 0; y < H; y++) {
    let row = 0
    for (let x = 0; x < W; x++) {
      row += lum[y * W + x]
      sat[(y + 1) * (W + 1) + x + 1] = sat[y * (W + 1) + x + 1] + row
    }
  }
  const r = 6, ink = new Uint8Array(n)
  for (let y = 0; y < H; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1)
    for (let x = 0; x < W; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1)
      const mean = (sat[y1 * (W + 1) + x1] - sat[y0 * (W + 1) + x1] - sat[y1 * (W + 1) + x0] + sat[y0 * (W + 1) + x0]) / ((x1 - x0) * (y1 - y0))
      if (lum[y * W + x] < mean - 14) ink[y * W + x] = 1
    }
  }
  return ink
}

/**
 * The grid: columns and rows holding long straight runs of ink (gaps of a
 * pixel or two allowed) are its lines and the frame. A regular spacing
 * fitted through them gives the corner and the cell. Those runs are then
 * taken out of the ink, so the fit follows the drawing, not the grid.
 */
function findGrid(ink: Uint8Array, W: number, H: number): GameGrid {
  const lines = (along: 'x' | 'y') => {
    const n = along === 'x' ? W : H, len = along === 'x' ? H : W
    const at: number[] = []
    for (let a = 0; a < n; a++) {
      let run = 0, gap = 0, longest = 0
      for (let b = 0; b < len; b++) {
        const on = along === 'x' ? ink[b * W + a] : ink[a * W + b]
        if (on) { run += gap + 1; gap = 0 } else if (run && ++gap > 2) { run = 0; gap = 0 }
        longest = Math.max(longest, run)
      }
      if (longest > len * 0.25) at.push(a)
    }
    return at
  }
  const xs = lines('x'), ys = lines('y')
  // Take the long runs out of the ink.
  for (const x of xs) for (let y = 0; y < H; y++) ink[y * W + x] = 0
  for (const y of ys) for (let x = 0; x < W; x++) ink[y * W + x] = 0

  const fit = (at: number[]) => {
    let best = { start: 15.5, cell: 32.2, hits: 0 }
    for (let cell = 30; cell <= 34.5; cell += 0.02) {
      for (let start = 6; start <= 26; start += 0.1) {
        let hits = 0
        for (let k = 0; k <= CELLS; k++) {
          const p = start + k * cell
          if (at.some(a => Math.abs(a - p) <= 1)) hits++
        }
        if (hits > best.hits) best = { start, cell, hits }
      }
    }
    return best
  }
  const fx = fit(xs), fy = fit(ys)
  const found = fx.hits >= 8 && fy.hits >= 8
  // The usual layout (West Ronfaure's, measured), if the lines can't be found.
  if (!found) return { x0: 15.5, y0: 15.8, cell: 32.2, found }
  return { x0: fx.start, y0: fy.start, cell: (fx.cell + fy.cell) / 2, found }
}
