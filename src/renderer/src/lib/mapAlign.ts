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
   * land, fields), 'outline' (our outline over the game's ink, towns) or
   * 'piece' (the page's drawing placed in ours: placePiece) or 'hand'
   * (lined up by hand: handAlignment).
   */
  method: 'land' | 'outline' | 'piece' | 'hand'
  /** Whether the scale was snapped to the field maps' one (FIELD_SCALE). */
  snapped: boolean
  /** Its score, 0-1: overlap (land) or how well the outlines agree both ways (outline). */
  fit: number
  /** Share of our walkable ground on what the game's page draws (gameFootprint; outline fits only, else 1). */
  onDrawn: number
  /** Share of our walkable ground on the page's compass rose (gameDrawing). */
  onRose: number
  /** Whether the score is good enough to trust. */
  ok: boolean
  /** A piece fit's score over the next best place's, and that place (placePiece). */
  lead?: { by: number; s: number; ox: number; oy: number; fit: number; cover: number }
  /** Share of our walkable ground in a piece's box that the page draws (placePiece). */
  fill?: number
  /** Trusted only because an outpost guard stands on the page's outpost dot (confirmByOutpost). */
  byOutpost?: boolean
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
/**
 * The scales the game draws nearly all its maps at (the map sweep,
 * 2026-12-03: 108 of the 120 fits that passed): fields 0.2, dungeons 0.4,
 * towns 0.8. One of them is taken over another round scale unless that
 * scores clearly better (STANDARD_PREFER), and passes at a lower score
 * (STANDARD_OK): Selbina, Lower Jeuno, Port Jeuno and Port Windurst fit
 * at 0.8 with 0.22-0.29, their NPCs in the wiki's squares, while the
 * wrong fits (Mhaura 1.6, Kazham 1.6, Upper Jeuno 1.25) were all at
 * other scales.
 */
const STANDARD_SCALES = [0.2, 0.4, 0.8]
const STANDARD_PREFER = 0.85
const STANDARD_OK = 0.2
/** Share of our ground on the page's drawing a rescued fit needs, and any outline fit. */
const ON_DRAWN_RESCUE = 0.5
const ON_DRAWN_MIN = 0.1
/** Share of our ground on the compass rose that rejects a fit (it sits on the rose, not the place). */
const ON_ROSE_MAX = 0.05

/** How much warmer (R - B) than the paper the coast band is. */
const BAND = 22
const CELLS = 15

/**
 * standardOnly searches only near the game's standard scales: about five
 * times faster, for the many tries of a zone's separate parts (MapViewer;
 * every right part fit of the map sweep, 2026-12-04, was at one of them).
 */
export function alignToGameMap(map: ZoneMap, page: { width: number; height: number; rgba: ArrayLike<number> }, opts: { standardOnly?: boolean; piece?: boolean } = {}): Alignment | null {
  if (opts.piece) return placePiece(map, page)
  const near = opts.standardOnly ? STANDARD_SCALES : undefined
  const W = page.width, H = page.height
  const { ink, grid, land, drawing, dGame } = readPage(page)
  let fit: Fit | null = landFit(map, W, H, land, near)
  let method: Alignment['method'] = 'land'
  if (!fit || fit.v < LAND_OK) {
    const out = outlineFit(map, W, H, ink, dGame, grid, near)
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
    // The best place at each scale, by the outline score.
    const best = new Map<number, Fit>()
    for (const sc of near ?? ROUND_SCALES) {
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
        if (!best.has(sc) || at.v > best.get(sc)!.v) best.set(sc, { s: sc, ox: at.ox, oy: at.oy, v: at.v })
      }
    }
    // Scales are ranked by the score times the share of our ground on the
    // page's drawing (coverage). The outline score alone creeps up as the
    // map grows past the drawing: Yhoator Jungle and Yahse Hunting Grounds
    // scored 0.35/0.39 at 0.2 with 96%/89% on the drawing, and 0.42/0.46 at
    // 0.3 with 60%/52% (2026-12-04), and 0.3 put none of their NPCs right.
    // The map sweep after: Dynamis - Jeuno and Windurst, Eastern Adoulin,
    // Cirdas Caverns, Caedarva Mire and Yorcia Weald moved off scales that
    // spilled past the drawing; Den of Rancor's wrong fit is now rejected.
    // Ties (nothing on the drawing at any scale) go to the score.
    let pick: Fit | null = null, pickStd: Fit | null = null, pickRank = -1
    for (const f of best.values()) {
      const rank = f.v * coverage(map, drawing.foot, W, H, f.s, f.ox, f.oy)
      if (rank > pickRank || (rank === pickRank && pick && f.v > pick.v)) { pick = f; pickRank = rank }
      if (STANDARD_SCALES.includes(f.s) && (!pickStd || f.v > pickStd.v)) pickStd = f
    }
    // A standard scale rescues a fit that fails at every other.
    if (pickStd && pick && pick.v < OUTLINE_OK && pickStd.v >= pick.v * STANDARD_PREFER) pick = pickStd
    if (pick) { fit = pick; snapped = true }
  }
  const { s, ox, oy } = fit
  // How much of our walkable ground lands on what the page draws. A fit
  // that passes only by the standard scale's lower bar must be mostly on it
  // (ON_DRAWN_RESCUE): the Promyvions, Labyrinth of Onzozo and Ghoyu's
  // Reverie fit at 0.4-0.8 drawn far bigger than the page, Ruhotz
  // Silvermines, The Boyahda Tree and Riverne A01 shrank onto the compass
  // rose. Any outline fit with almost nothing on it (ON_DRAWN_MIN) is on
  // the compass or a label. Land fits are judged by the land already.
  const onDrawn = method === 'outline' ? coverage(map, drawing.foot, W, H, s, ox, oy) : 1
  const onRose = coverage(map, drawing.compass, W, H, s, ox, oy)
  const rescued = method === 'outline' && fit.v < OUTLINE_OK
  const inner = grid.cell * CELLS
  return {
    s, ox, oy, method, snapped, fit: fit.v, grid,
    onDrawn, onRose,
    ok: onRose < ON_ROSE_MAX && (method === 'land'
      ? fit.v >= LAND_OK
      : fit.v >= (STANDARD_SCALES.includes(s) ? STANDARD_OK : OUTLINE_OK) && onDrawn >= (rescued ? ON_DRAWN_RESCUE : ON_DRAWN_MIN)),
    frame: {
      minX: (grid.x0 - ox) / s, maxX: (grid.x0 + inner - ox) / s,
      maxZ: (oy - grid.y0) / s, minZ: (oy - grid.y0 - inner) / s,
    },
  }
}

/**
 * Pages that draw a piece of the zone (2026-12-06): Ruhotz Silvermines and
 * Cirdas Caverns [U] have 18 pages each, every one a few rooms of the mine
 * small in the middle of the sheet; Nyzul Isle, Ghoyu's Reverie and
 * Alzadaal likewise. The whole zone can't match such a page, so the page's
 * drawing is placed in ours instead, at the standard scales: most of it on
 * our walkable ground (PIECE_COVER), its outline agreeing with ours round
 * it (PIECE_OK, both ways as outlineFit, ours counted only near the piece),
 * and clearly better there than anywhere else (PIECE_LEAD): a mine repeats
 * its rooms.
 */
const PIECE_COVER = 0.6
const PIECE_OK = 0.35
const PIECE_LEAD = 1.15
/**
 * And most of our ground in the piece's box drawn by the page (fill): a
 * piece matched by chance in a maze of like passages has ours running all
 * through the box where the page draws none (Sea Serpent Grotto 0.39,
 * Promyvion - Dem's painted page 0.03; the right ones checked by eye on
 * overlays, 0.51-0.93; 2026-12-07).
 */
const PIECE_FILL = 0.5
/**
 * The scales a piece is placed at: the dungeons' and towns'. At the fields'
 * (0.2) a cave's passages are two page pixels wide and match nearly anywhere
 * (Cirdas Caverns [U] page 15 crossed ours); every right piece fit was at
 * 0.4 or 0.8.
 */
const PIECE_SCALES = [0.4, 0.8]
/** How near (game page pixels) the page's drawing may fall to our ground, and outline to outline. */
const PIECE_NEAR = 1.5
const PIECE_INK = 2

export function placePiece(map: ZoneMap, page: PageIn, around?: { s: number; ox: number; oy: number }): Alignment | null {
  const W = page.width, H = page.height
  const { ink, grid, drawing, dGame } = readPage(page)
  const foot = drawing.pieces
  // The page's drawing: its pixels and box.
  const fp: number[] = []
  let fx0 = W, fy0 = H, fx1 = -1, fy1 = -1
  for (let i = 0; i < foot.length; i++) {
    if (!foot[i]) continue
    const x = i % W, y = (i - x) / W
    fp.push(x, y)
    if (x < fx0) fx0 = x; if (x > fx1) fx1 = x; if (y < fy0) fy0 = y; if (y > fy1) fy1 = y
  }
  if (fp.length / 2 < 60) return null
  // Its outline: the ink round it, the grid lines left out.
  const onLine = (v: number, v0: number) => { const k = (v - v0) / grid.cell; return Math.abs(k - Math.round(k)) * grid.cell <= 2 }
  const nearFoot = distanceMap(foot, W, H, 6)
  const tp: number[] = []
  for (let y = Math.max(0, fy0 - 4); y <= Math.min(H - 1, fy1 + 4); y++) for (let x = Math.max(0, fx0 - 4); x <= Math.min(W - 1, fx1 + 4); x++) {
    const i = y * W + x
    if (ink[i] && nearFoot[i] <= 3 && !onLine(x, grid.x0) && !onLine(y, grid.y0)) tp.push(x, y)
  }
  if (tp.length / 2 < 40) return null
  // Ours: how far each pixel is from our walkable ground and from our outline.
  const dReach = distanceMap(map.reach, map.width, map.height, 60)
  const dInk = distanceMap(map.ink, map.width, map.height, 60)
  const oursInk: number[] = []
  {
    let n = 0
    for (let i = 0; i < map.ink.length; i++) if (map.ink[i]) n++
    const step = Math.max(1, Math.round(n / 40000))
    let k = 0
    for (let i = 0; i < map.ink.length; i++) {
      if (!map.ink[i] || k++ % step) continue
      const x = i % map.width, y = (i - x) / map.width
      oursInk.push(map.bounds.minX + (x + 0.5 - map.pad) / map.scale, map.bounds.maxZ - (y + 0.5 - map.pad) / map.scale)
    }
  }
  const sample = (a: number[], n: number) => {
    const total = a.length / 2, m = Math.min(n, total), out = new Float64Array(m * 2)
    for (let k = 0; k < m; k++) { const j = Math.floor((k * total) / m) * 2; out[k * 2] = a[j]; out[k * 2 + 1] = a[j + 1] }
    return out
  }
  // Our pixel under a page pixel at (s, ox, oy); -1 off our map.
  const at = (s: number, ox: number, oy: number, gx: number, gy: number) => {
    const wx = (gx + 0.5 - ox) / s, wz = (oy - gy - 0.5) / s
    const x = Math.floor((wx - map.bounds.minX) * map.scale + map.pad), y = Math.floor((map.bounds.maxZ - wz) * map.scale + map.pad)
    return x >= 0 && y >= 0 && x < map.width && y < map.height ? y * map.width + x : -1
  }
  const cover = (f: Float64Array, s: number, ox: number, oy: number) => {
    const tol = PIECE_NEAR * map.scale / s
    let on = 0
    for (let k = 0; k < f.length; k += 2) { const j = at(s, ox, oy, f[k], f[k + 1]); if (j >= 0 && dReach[j] <= tol) on++ }
    return on / (f.length / 2)
  }
  const recall = (t: Float64Array, s: number, ox: number, oy: number) => {
    const tol = PIECE_INK * map.scale / s
    let on = 0
    for (let k = 0; k < t.length; k += 2) { const j = at(s, ox, oy, t[k], t[k + 1]); if (j >= 0 && dInk[j] <= tol) on++ }
    return on / (t.length / 2)
  }
  // Our outline that falls on and round the page's drawing, near its ink.
  const precision = (s: number, ox: number, oy: number) => {
    let n = 0, on = 0
    for (let k = 0; k < oursInk.length; k += 2) {
      const gx = Math.floor(ox + s * oursInk[k]), gy = Math.floor(oy - s * oursInk[k + 1])
      if (gx < fx0 - 3 || gy < fy0 - 3 || gx > fx1 + 3 || gy > fy1 + 3 || nearFoot[gy * W + gx] > 3) continue
      n++
      if (dGame[gy * W + gx] <= PIECE_INK) on++
    }
    return n >= 20 ? on / n : 0
  }
  const f1 = (p: number, r: number) => (p + r > 0 ? (2 * p * r) / (p + r) : 0)
  const fc = sample(fp, 150), tc = sample(tp, 150), ff = sample(fp, 800), tf = sample(tp, 800)
  const b = map.bounds
  type Cand = { s: number; ox: number; oy: number; v: number; cover: number; u?: number }
  const coarse: Cand[] = []
  if (around) {
    // Checking a line-up made by hand (census, __checkHand): only round it,
    // 4% of scale (about the page drawing's middle) and 12 px each way.
    const cx = (fx0 + fx1) / 2, cy = (fy0 + fy1) / 2
    for (let k = -4; k <= 4; k++) {
      const s = around.s * (1 + k * 0.01)
      const bx = cx - (cx - around.ox) * s / around.s, by = cy - (cy - around.oy) * s / around.s
      for (let ox = bx - 12; ox <= bx + 12; ox += 1) for (let oy = by - 12; oy <= by + 12; oy += 1) {
        const c = cover(fc, s, ox, oy)
        coarse.push({ s, ox, oy, v: c * recall(tc, s, ox, oy) + 1e-9, cover: c })
      }
    }
  } else for (const s of PIECE_SCALES) {
    // The page's drawing kept within our map.
    const ox0 = fx1 - s * b.maxX, ox1 = fx0 - s * b.minX, oy0 = fy1 + s * b.minZ, oy1 = fy0 + s * b.maxZ
    if (ox1 < ox0 || oy1 < oy0) continue
    for (let ox = ox0; ox <= ox1; ox += 2) for (let oy = oy0; oy <= oy1; oy += 2) {
      const c = cover(fc, s, ox, oy)
      if (c < PIECE_COVER * 0.8) continue
      const v = c * recall(tc, s, ox, oy)
      if (v > 0) coarse.push({ s, ox, oy, v, cover: c })
    }
  }
  if (!coarse.length) return null
  // The best few places, each a cell apart (or at another scale), refined.
  const apart = (p: Cand, q: Cand) => p.s !== q.s || Math.hypot(p.ox - q.ox, p.oy - q.oy) > grid.cell
  const pickTop = (list: Cand[], n: number) => {
    const out: Cand[] = []
    for (const c of [...list].sort((p, q) => q.v - p.v)) { if (out.every(o => apart(o, c))) out.push(c); if (out.length >= n) break }
    return out
  }
  const full = (s: number, ox: number, oy: number): Cand => {
    const c = cover(ff, s, ox, oy), o = f1(precision(s, ox, oy), recall(tf, s, ox, oy))
    return { s, ox, oy, cover: c, v: c >= PIECE_COVER ? o : 0, u: c * o }
  }
  const refined: Cand[] = []
  if (around) {
    // The hand's own place scored the same way, ungated, beside the best
    // round it (lead: the best over the hand's; fit and cover: the hand's).
    const h = full(around.s, around.ox, around.oy)
    let cur = h
    for (const c0 of pickTop(coarse, 6)) { const c = full(c0.s, c0.ox, c0.oy); if (c.u! > cur.u!) cur = c }
    for (const [reach, d] of [[1, 0.25]] as const) {
      const start = cur
      for (let ox = start.ox - reach; ox <= start.ox + reach + 1e-9; ox += d) for (let oy = start.oy - reach; oy <= start.oy + reach + 1e-9; oy += d) {
        const c = full(start.s, ox, oy)
        if (c.u! > cur.u!) cur = c
      }
    }
    return {
      s: cur.s, ox: cur.ox, oy: cur.oy, method: 'piece', snapped: false, fit: cur.u!, grid, onDrawn: cur.cover, onRose: 0, ok: true,
      lead: { by: h.u! > 0 ? cur.u! / h.u! : Infinity, s: around.s, ox: around.ox, oy: around.oy, fit: h.u!, cover: h.cover },
      frame: { minX: 0, maxX: 0, minZ: 0, maxZ: 0 },
    }
  }
  for (const c0 of pickTop(coarse, 12)) {
    let cur = full(c0.s, c0.ox, c0.oy)
    for (const [reach, d] of [[2, 0.5], [0.5, 0.25]] as const) {
      const start = cur
      for (let ox = start.ox - reach; ox <= start.ox + reach + 1e-9; ox += d) for (let oy = start.oy - reach; oy <= start.oy + reach + 1e-9; oy += d) {
        const c = full(start.s, ox, oy)
        if (c.v > cur.v) cur = c
      }
    }
    refined.push(cur)
  }
  const [best] = pickTop(refined, 1)
  if (!best || best.v <= 0) return null
  // The lead over the next place, by cover times outline (ungated: the next
  // is often just under the cover bar).
  const next = refined.filter(c => apart(c, best)).sort((p, q) => q.u! - p.u!)[0]
  const lead = next && next.u! > 0 ? best.u! / next.u! : Infinity
  const inner = grid.cell * CELLS
  const { s, ox, oy } = best
  // Our ground in the piece's box, and how much of it the page draws (near).
  let inBox = 0, drawn = 0
  for (let gy = fy0; gy <= fy1; gy++) for (let gx = fx0; gx <= fx1; gx++) {
    const j = at(s, ox, oy, gx, gy)
    if (j < 0 || !map.reach[j]) continue
    inBox++
    if (nearFoot[gy * W + gx] <= 2) drawn++
  }
  const fill = inBox ? drawn / inBox : 0
  return {
    fill,
    s, ox, oy, method: 'piece', snapped: true, fit: best.v, grid,
    onDrawn: best.cover, onRose: 0,
    lead: next ? { by: lead, s: next.s, ox: next.ox, oy: next.oy, fit: next.u!, cover: next.cover } : undefined,
    ok: best.cover >= PIECE_COVER && best.v >= PIECE_OK && lead >= PIECE_LEAD && fill >= PIECE_FILL,
    frame: {
      minX: (grid.x0 - ox) / s, maxX: (grid.x0 + inner - ox) / s,
      maxZ: (oy - grid.y0) / s, minZ: (oy - grid.y0 - inner) / s,
    },
  }
}

/**
 * The share of a page's drawing on a map's walkable ground at a fit: for
 * checking a piece fit on the page as it will be drawn (framed by the fit,
 * MapViewer), where the ground under the piece must still be reached.
 * Alzadaal Undersea Ruins' piece fell on ground the framed page doesn't reach.
 */
export function pieceCover(map: ZoneMap, page: PageIn, a: Alignment): number {
  const W = page.width, foot = readPage(page).drawing.pieces
  let dReach = reachDistances.get(map)
  if (!dReach) reachDistances.set(map, dReach = distanceMap(map.reach, map.width, map.height, 60))
  const tol = PIECE_NEAR * map.scale / a.s
  let n = 0, on = 0
  for (let i = 0; i < foot.length; i += 3) {
    if (!foot[i]) continue
    const gx = i % W, gy = (i - gx) / W
    const wx = (gx + 0.5 - a.ox) / a.s, wz = (a.oy - gy - 0.5) / a.s
    const x = Math.floor((wx - map.bounds.minX) * map.scale + map.pad), y = Math.floor((map.bounds.maxZ - wz) * map.scale + map.pad)
    n++
    if (x >= 0 && y >= 0 && x < map.width && y < map.height && dReach[y * map.width + x] <= tol) on++
  }
  return n ? on / n : 0
}
export { PIECE_COVER }
/**
 * Walkable places under a page's drawing at a line-up: its drawn pixels
 * (a spread of up to n), each at the topmost floor's height there on map
 * (drawn with every floor, no seeds). For drawing the ground a page lined
 * up by hand shows when no known walkable place reaches it (MapViewer).
 */
export function pageSeeds(map: ZoneMap, page: PageIn, a: Alignment, n = 1200): [number, number, number][] {
  const W = page.width, foot = readPage(page).drawing.pieces
  const idx: number[] = []
  for (let i = 0; i < foot.length; i++) if (foot[i]) idx.push(i)
  const out: [number, number, number][] = []
  const step = Math.max(1, Math.floor(idx.length / n))
  for (let k = 0; k < idx.length; k += step) {
    const i = idx[k], gx = i % W, gy = (i - gx) / W
    const wx = (gx + 0.5 - a.ox) / a.s, wz = (a.oy - gy - 0.5) / a.s
    const x = Math.floor((wx - map.bounds.minX) * map.scale + map.pad), y = Math.floor((map.bounds.maxZ - wz) * map.scale + map.pad)
    if (x < 0 || y < 0 || x >= map.width || y >= map.height) continue
    const h = map.heights[y * map.width + x]
    if (Number.isFinite(h)) out.push([wx, h, wz])
  }
  return out
}

/** pieceCover's distances to a map's reachable ground, kept for the hand line-up's live score. */
const reachDistances = new WeakMap<ZoneMap, Float32Array>()

/**
 * A line-up made by hand (MapLineUp): scale s and offset ox, oy on the
 * page, as toGamePage reads them, with the page's grid and the frame it
 * gives. Trusted as it is: whoever lined it up looked.
 */
export function handAlignment(page: PageIn, s: number, ox: number, oy: number): Alignment {
  const grid = readPage(page).grid, inner = grid.cell * CELLS
  return {
    s, ox, oy, method: 'hand', snapped: false, fit: 1, onDrawn: 1, onRose: 0, ok: true, grid,
    frame: { minX: (grid.x0 - ox) / s, maxX: (grid.x0 + inner - ox) / s, maxZ: (oy - grid.y0) / s, minZ: (oy - grid.y0 - inner) / s },
  }
}

/** Share of our reachable ground that lands on `foot` (game page pixels) at scale s, offset ox, oy. */
function coverage(map: ZoneMap, foot: Uint8Array, W: number, H: number, s: number, ox: number, oy: number): number {
  let on = 0, all = 0
  const step = Math.max(1, Math.round(Math.sqrt(map.reach.length / 20000)))
  for (let y = 0; y < map.height; y += step) for (let x = 0; x < map.width; x += step) {
    if (!map.reach[y * map.width + x]) continue
    const wx = map.bounds.minX + (x + 0.5 - map.pad) / map.scale, wz = map.bounds.maxZ - (y + 0.5 - map.pad) / map.scale
    const gx = Math.floor(ox + s * wx), gy = Math.floor(oy - s * wz)
    all++
    if (gx >= 0 && gy >= 0 && gx < W && gy < H && foot[gy * W + gx]) on++
  }
  return all ? on / all : 0
}

type PageIn = { width: number; height: number; rgba: ArrayLike<number> }
interface PageReading { ink: Uint8Array; grid: GameGrid; land: Uint8Array; drawing: { foot: Uint8Array; compass: Uint8Array; pieces: Uint8Array }; dGame: Float32Array }
const readings = new WeakMap<PageIn, PageReading>()
/**
 * What alignToGameMap reads off a page, kept with the page: Draw tries a
 * zone's every part on every page (Middle Delkfutt's Tower: 13 parts, 6
 * pages), and the reading doesn't change.
 */
function readPage(page: PageIn): PageReading {
  let r = readings.get(page)
  if (!r) {
    const ink = gameInk(page), grid = findGrid(ink, page.width, page.height)
    r = { ink, grid, land: gameLand(page, grid), drawing: gameDrawing(page), dGame: distanceMap(ink, page.width, page.height, 12) }
    readings.set(page, r)
  }
  return r
}

/** Our walkable ground over the game's painted land, by overlap. */
function landFit(map: ZoneMap, W: number, H: number, land: Uint8Array, near?: number[]): Fit | null {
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
  if (near && !near.some(n => Math.abs(s0 / n - 1) < 0.25)) return null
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
function outlineFit(map: ZoneMap, W: number, H: number, ink: Uint8Array, dGame: Float32Array, grid: GameGrid, near?: number[]): Fit | null {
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
  // Held to a few scales (near), only those: alignToGameMap's round-scale
  // search goes over them again finely (2026-12-06: the near band of 2%
  // steps, about 18 scales, made a failing Draw take minutes).
  const scales: number[] = []
  if (near) { for (const n of near) if (n >= (0.25 * inner) / span / 1.06 && n <= (1.05 * inner) / span * 1.06) scales.push(n) }
  else for (let s = (0.25 * inner) / span; s <= (1.05 * inner) / span; s *= 1.02) scales.push(s)
  const best: Fit[] = []
  for (const s of scales) {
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
    // Near standard scales the round-scale search after does the fine work.
    if (!near) for (const [ds, dxy, reach] of [[0.005, 1, 5], [0.001, 0.25, 1.25]] as const) {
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

/**
 * What the game's page draws as the place itself (towns, 2026-12-03): the
 * ink thickened by `close` pixels to shut small gaps, then the plain paper
 * flooded from outside the grid; whatever the flood can't reach, inside
 * the grid, is drawn. Labels and the crest come out as small islands.
 */
export function gameFootprint(page: { width: number; height: number; rgba: ArrayLike<number> }, close = 2): Uint8Array {
  return gameDrawing(page, close).foot
}

/**
 * The page's drawing (gameFootprint) and its compass rose: a piece of it
 * two to three cells across, about square, in a bottom corner of the grid
 * (where every page has it). Fits that shrink onto the rose score well on
 * its ink (The Boyahda Tree, Castle Oztroja, Ru'Avitau; 2026-12-03).
 */
export function gameDrawing(page: { width: number; height: number; rgba: ArrayLike<number> }, close = 2): { foot: Uint8Array; compass: Uint8Array; pieces: Uint8Array } {
  const W = page.width, H = page.height, n = W * H
  const ink = gameInk(page)
  const grid = findGrid(ink, W, H)
  // The grid lines are ink too: left out, or the flood stops at every cell.
  const onLine = (v: number, v0: number) => { const k = (v - v0) / grid.cell; return Math.abs(k - Math.round(k)) * grid.cell <= 2 }
  const wall = new Uint8Array(n)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!ink[y * W + x] || onLine(x, grid.x0) || onLine(y, grid.y0)) continue
    for (let dy = -close; dy <= close; dy++) for (let dx = -close; dx <= close; dx++) {
      const xx = x + dx, yy = y + dy
      if (xx >= 0 && yy >= 0 && xx < W && yy < H) wall[yy * W + xx] = 1
    }
  }
  const gx0 = Math.ceil(grid.x0), gy0 = Math.ceil(grid.y0)
  const gx1 = Math.floor(grid.x0 + grid.cell * CELLS), gy1 = Math.floor(grid.y0 + grid.cell * CELLS)
  const inGrid = (x: number, y: number) => x >= gx0 && y >= gy0 && x < gx1 && y < gy1
  const out = new Uint8Array(n), queue = new Int32Array(n)
  let qn = 0
  // Start just inside the grid's edge: the frame and its letters are ink.
  for (let x = gx0; x < gx1; x++) for (const y of [gy0 + 2, gy1 - 3]) { const i = y * W + x; if (!wall[i] && !out[i]) { out[i] = 1; queue[qn++] = i } }
  for (let y = gy0; y < gy1; y++) for (const x of [gx0 + 2, gx1 - 3]) { const i = y * W + x; if (!wall[i] && !out[i]) { out[i] = 1; queue[qn++] = i } }
  for (let qi = 0; qi < qn; qi++) {
    const i = queue[qi], x = i % W, y = (i - x) / W
    for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
      if (!inGrid(nx, ny)) continue
      const j = ny * W + nx
      if (out[j] || wall[j]) continue
      out[j] = 1
      queue[qn++] = j
    }
  }
  const foot = new Uint8Array(n)
  for (let y = gy0; y < gy1; y++) for (let x = gx0; x < gx1; x++) if (!out[y * W + x]) foot[y * W + x] = 1
  // Only the big pieces: the compass rose, the banner and labels are small islands.
  const label = new Int32Array(n), sizes: number[] = [0]
  for (let i = 0; i < n; i++) {
    if (!foot[i] || label[i]) continue
    const id = sizes.length
    let size = 0, qn2 = 0
    label[i] = id; queue[qn2++] = i
    for (let qi = 0; qi < qn2; qi++) {
      const k = queue[qi], x = k % W
      size++
      for (const j of [x + 1 < W ? k + 1 : -1, x > 0 ? k - 1 : -1, k + W < n ? k + W : -1, k - W]) {
        if (j < 0 || !foot[j] || label[j]) continue
        label[j] = id; queue[qn2++] = j
      }
    }
    sizes.push(size)
  }
  // Each piece's box, to find the rose.
  const bx0 = new Int32Array(sizes.length).fill(W), by0 = new Int32Array(sizes.length).fill(H), bx1 = new Int32Array(sizes.length), by1 = new Int32Array(sizes.length)
  for (let i = 0; i < n; i++) {
    const id = label[i]; if (!id) continue
    const x = i % W, y = (i - x) / W
    if (x < bx0[id]) bx0[id] = x; if (x > bx1[id]) bx1[id] = x; if (y < by0[id]) by0[id] = y; if (y > by1[id]) by1[id] = y
  }
  const isRose = new Uint8Array(sizes.length)
  const c = grid.cell
  for (let id = 1; id < sizes.length; id++) {
    const w = bx1[id] - bx0[id] + 1, h = by1[id] - by0[id] + 1
    const cx = (bx0[id] + bx1[id]) / 2, cy = (by0[id] + by1[id]) / 2
    if (w < 1.5 * c || w > 3.5 * c || h < 1.5 * c || h > 3.5 * c || w / h < 0.6 || w / h > 1.6) continue
    if (cy < gy0 + 0.6 * (gy1 - gy0)) continue
    if (cx > gx0 + 0.3 * (gx1 - gx0) && cx < gx0 + 0.7 * (gx1 - gx0)) continue
    isRose[id] = 1
  }
  // For placing a piece (placePiece): the same without the title banner, a
  // closed scroll in the top rows whose curled ends are pieces of their own,
  // taken out before the small pieces are, as it is often the biggest: on
  // Alzadaal Undersea Ruins' pages the rooms are smaller than a quarter of it
  // and were dropped, and the scroll's ends were matched instead (2026-12-06).
  const banner = new Uint8Array(sizes.length)
  let biggestPiece = 0
  for (let id = 1; id < sizes.length; id++) {
    if (isRose[id]) continue
    if (by1[id] < gy0 + 3 * c) banner[id] = 1
    else biggestPiece = Math.max(biggestPiece, sizes[id])
  }
  const pieces = new Uint8Array(n)
  for (let i = 0; i < n; i++) { const id = label[i]; if (id && !isRose[id] && !banner[id] && sizes[id] >= biggestPiece * 0.25) pieces[i] = 1 }
  const compass = new Uint8Array(n)
  for (let i = 0; i < n; i++) if (isRose[label[i]]) { compass[i] = 1; foot[i] = 0 }
  let biggest = 0
  for (let id = 1; id < sizes.length; id++) if (!isRose[id]) biggest = Math.max(biggest, sizes[id])
  for (let i = 0; i < n; i++) if (foot[i] && sizes[label[i]] < biggest * 0.25) foot[i] = 0
  return { foot, compass, pieces }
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

/** The game page's own 15 x 15 grid, found from its ink. */
export function pageGrid(page: { width: number; height: number; rgba: ArrayLike<number> }): GameGrid {
  return findGrid(gameInk(page), page.width, page.height)
}

/**
 * The game's outpost marks (2026-12-05): a field page with a conquest
 * outpost puts a small solid red dot (3 x 3) at the end of its "Outpost"
 * pointer, where the outpost's guards stand (West Ronfaure's within 2 px of
 * Doladepaiton, R.K.). Red pixels in clumps of 6 or more, inside the grid
 * (the torn edge has stray red specks); centres in page pixels.
 */
export function outpostDots(page: { width: number; height: number; rgba: ArrayLike<number> }): [number, number][] {
  const W = page.width, H = page.height, c = page.rgba
  const g = findGrid(gameInk(page), W, H)
  const x0 = g.found ? g.x0 : 17, y0 = g.found ? g.y0 : 17, x1 = x0 + 15 * (g.found ? g.cell : 31.9), y1 = y0 + 15 * (g.found ? g.cell : 31.9)
  const clumps: { x: number; y: number; n: number }[] = []
  for (let y = Math.ceil(y0); y < Math.min(H, y1); y++) for (let x = Math.ceil(x0); x < Math.min(W, x1); x++) {
    const o = (y * W + x) * 4
    if (!(c[o] > 150 && c[o + 1] < 90 && c[o + 2] < 90 && c[o] - c[o + 1] > 90)) continue
    const k = clumps.find(q => Math.abs(q.x / q.n - x) < 5 && Math.abs(q.y / q.n - y) < 5)
    if (k) { k.x += x; k.y += y; k.n++ } else clumps.push({ x, y, n: 1 })
  }
  return clumps.filter(q => q.n >= 6).map(q => [q.x / q.n + 0.5, q.y / q.n + 0.5])
}

/**
 * A fit moved so the conquest guard nearest an outpost dot (outpostDots)
 * stands on it: the page's one exact landmark. The jungle pages draw trees
 * wider than the paths, so the outline can't pin their place (2026-12-05:
 * Yhoator 19 px left and 11 up, Yuhtunga 22 left). Only a page with one
 * red dot (towns mark other things in red, 3 to 28 of them: Port Windurst
 * has a guard 32 px from one) and a guard within one square of it (the
 * border guards stand far off); null otherwise. `guards` are world (x, z).
 */
export function snapToOutpost(a: Alignment, page: { width: number; height: number; rgba: ArrayLike<number> }, guards: [number, number][], within = a.grid.cell): { align: Alignment; shift: [number, number] } | null {
  const dots = outpostDots(page)
  if (dots.length !== 1) return null
  let best: { d: number; dx: number; dy: number } | null = null
  for (const [px, py] of dots) for (const [x, z] of guards) {
    const [gx, gy] = toGamePage(a, x, z)
    const d = Math.hypot(px - gx, py - gy)
    if (d <= within && (!best || d < best.d)) best = { d, dx: px - gx, dy: py - gy }
  }
  if (!best) return null
  const ox = a.ox + best.dx, oy = a.oy + best.dy, inner = a.grid.cell * CELLS
  return {
    align: {
      ...a, ox, oy,
      frame: { minX: (a.grid.x0 - ox) / a.s, maxX: (a.grid.x0 + inner - ox) / a.s, maxZ: (oy - a.grid.y0) / a.s, minZ: (oy - a.grid.y0 - inner) / a.s },
    },
    shift: [best.dx, best.dy],
  }
}

/**
 * A fit under the bar that puts an outpost guard on the page's one outpost
 * dot, to within an eighth of a square: by chance that's nearly impossible,
 * so it's trusted (and moved onto the dot). Cape Teriggan's outline fit
 * scored under the bar with its guard 1.3 px from the dot (the map sweep,
 * 2026-12-05). Null when there's no such dot and guard.
 */
export function confirmByOutpost(a: Alignment, page: { width: number; height: number; rgba: ArrayLike<number> }, guards: [number, number][]): Alignment | null {
  if (a.ok || a.onRose >= ON_ROSE_MAX) return null
  const snap = snapToOutpost(a, page, guards, a.grid.cell / 8)
  return snap ? { ...snap.align, ok: true, byOutpost: true } : null
}
