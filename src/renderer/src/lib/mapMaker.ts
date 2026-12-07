import type { ParsedCollision } from './ffxi-dat'

/**
 * The map maker, stage 1 (2026-11-24): a plan of a zone drawn from its own
 * collision data, the surfaces you can stand on, rather than from the
 * models. Collision is what the game walks on, so it is the honest outline:
 * no roofs or treetops in the way, and every ledge where the ground drops.
 *
 *  - Floors are the triangles whose normal points up (raw DAT space is Y
 *    down, so normalY < -FLOOR). Each pixel keeps the topmost floor over it,
 *    with its height, ground type (path, grass, sand, stone, water...) and
 *    whether it is too steep to walk. One page per zone for now: where
 *    floors stack (bridges over streets, dungeon levels) the upper one hides
 *    the lower. Pages per floor are a later stage.
 *  - Walls are the near-vertical triangles, traced along their footprint.
 *    Trees' trunks are walls too, so they show as dots.
 *  - Reachable ground: from places known to be walkable (NPC posts and
 *    monster spawn areas), spread over neighbours a step apart, never onto
 *    steep ground or through a wall. The rest (ridges, out-of-bounds slabs,
 *    roofs) is high ground, drawn plain and faded out with distance.
 *  - The page frames the reachable ground plus a margin: a first, coarse
 *    trace finds it, a second traces that area at full size.
 *  - Ink: the edge of the reachable ground, drops bigger than LEDGE inside
 *    it, and walls standing in it.
 *
 * Two looks from the same trace (Ryan, 2026-11-24): `clean`, flat colours
 * for reading and printing, and `parchment`, after the game's own maps.
 * North is up: checked against the game's maps of West Ronfaure and Bastok
 * Markets (the pond, the gate to San d'Oria, Firewater Circle, the passage
 * to Bastok Mines all fall where the game draws them).
 */

/**
 * textured: the clean page with the zone's own ground art (lib/mapTexture).
 * outline: black lines on white to colour in (Ryan, 2026-12-04): the
 * walkable ground's edge, walls and ledges, and borders between ground types.
 */
export type MapStyle = 'clean' | 'parchment' | 'textured' | 'outline'

export interface ZoneMap {
  width: number
  height: number
  rgba: Uint8ClampedArray
  /** The zone area drawn, DAT x and z. */
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number }
  /** Pixels per world unit. */
  scale: number
  /** Floor triangles, of all collision triangles. */
  floors: number
  triangles: number
  /** Units between contour lines. */
  contour: number
  /** Small collision objects left out as plants (trees, bushes; leaveOutPlants). */
  plants: number
  /** The topmost floor's height per pixel (DAT y, Y down: smaller is higher; Infinity where none). */
  heights: Float32Array
  /** 1 where that floor is too steep to walk. */
  steep: Uint8Array
  /** 1 where the ground is reachable (every floor pixel when no seeds landed). */
  reach: Uint8Array
  /** Pixels of padding round the drawn area (0 when framed). */
  pad: number
  /** Share of the drawn ground that is reachable (0 when no seeds landed). */
  reachable: number
  /** Deep water counted as ground: asked for, or the zone stands on it. */
  deepWater: boolean
  /** 1 where ink was drawn: the page step (mapPage) thickens and colours it. */
  ink: Uint8Array
}

/** The collision's ground code for deep water: drawn as water, never walkable. */
const DEEP_WATER = 9
/** How upright a triangle must be to count as floor: about 60 degrees of slope at most. */
const FLOOR = 0.5
/**
 * A drop between neighbouring pixels bigger than this (world units) is a ledge,
 * inked. 1.5 inked every step of Ronfaure's rock slopes into a scribble; 4 keeps
 * walls, cliffs and real ledges.
 */
const LEDGE = 4
/** Ground steeper than this (normal Y, about 37 degrees) can't be walked: rock. */
const STEEP = 0.8
/** Census experiments (window.__mapTest): steepness limit and page size. */
const TESTF = () => (typeof window !== "undefined" ? (window as unknown as { __mapTest?: { steep?: number; size?: number; noPlants?: boolean } }).__mapTest : undefined)
/** Collision this upright (normal Y under it) is wall: it blocks the reachable fill and is inked. */
const WALL = 0.35

/**
 * World units past which a triangle is a stray, not part of the zone: Ceizak
 * Battlegrounds has 234 triangles ten million units out (the rest spans
 * +-600; no other zone has any past 20,000), which framed the page round
 * them and left the zone a sliver (2026-12-06). Strays are neither floor nor wall.
 */
const FAR = 50000
function stray(v: Float32Array, ix: Uint32Array, t: number): boolean {
  for (let k = 0; k < 3; k++) {
    const p = ix[t * 3 + k] * 3
    if (Math.abs(v[p]) > FAR || Math.abs(v[p + 1]) > FAR || Math.abs(v[p + 2]) > FAR) return true
  }
  return false
}
/** Objects no wider than this (world units) standing in grass are plants, left out. */
const PLANT = 8
/** The cell size (world units) the ground round an object is judged over. */
const PLANT_CELL = 8
/** How much darker the lowest walkable ground is than the highest. */
const DEPTH = 0.4
/** How strongly contour lines are inked (0-1, mixed into the ground colour). */
const CONTOUR_INK = 0.28
/** World units of margin round the reachable ground, and how far high ground fades out over. */
const MARGIN = 30

type RGB = [number, number, number]

/** Ground types (CollisionParser `terrain`): 1 path, 2 grass, 3 sand, 4 snow, 5 stone, 6 metal, 7 wood, 8 shallow water, 9 deep water. */
const PALETTES: Record<'clean' | 'parchment', { paper: RGB; ink: RGB; high: RGB; hatch: RGB; deep: RGB; ground: RGB[]; shade: number }> = {
  clean: {
    paper: [246, 244, 239],
    ink: [52, 52, 56],
    high: [222, 218, 208],
    hatch: [150, 146, 140],
    deep: [70, 90, 70],
    ground: [
      [214, 208, 196], // 0 none
      [222, 205, 168], // 1 path
      [176, 202, 150], // 2 grass
      [232, 216, 172], // 3 sand
      [236, 240, 246], // 4 snow
      [200, 198, 192], // 5 stone
      [186, 190, 196], // 6 metal
      [204, 176, 136], // 7 wood
      [160, 198, 226], // 8 shallow water
      [112, 158, 204], // 9 deep water
    ],
    shade: 0.45,
  },
  parchment: {
    paper: [214, 202, 158],
    ink: [92, 62, 34],
    high: [200, 184, 140],
    hatch: [150, 108, 62],
    deep: [150, 112, 64],
    ground: [
      [232, 220, 180], // 0 none
      [206, 178, 124], // 1 path (darker than the ground, so roads read)
      [228, 220, 176], // 2 grass
      [240, 226, 186], // 3 sand
      [242, 236, 210], // 4 snow
      [232, 220, 180], // 5 stone
      [228, 216, 178], // 6 metal
      [232, 216, 174], // 7 wood
      [190, 200, 180], // 8 shallow water
      [164, 182, 170], // 9 deep water
    ],
    shade: 0.4,
  },
}

export type Seed = [number, number, number]
export interface Bounds { minX: number; maxX: number; minZ: number; maxZ: number }

/** One trace of an area of the zone at a size: floors, walls and the reachable ground. */
interface Trace {
  width: number
  height: number
  scale: number
  bounds: Bounds
  px: (x: number) => number
  py: (z: number) => number
  top: Float32Array
  ground: Uint8Array
  steep: Uint8Array
  reach: Uint8Array
  walled: (i: number, h: number) => boolean
  /** 1 where a wall or a slope too steep for floor stands: drawn hatched as cliff. */
  cliff: Uint8Array
}

/**
 * The plan of one zone. `maxSize` caps the longer side in pixels; `seeds`
 * are walkable places (raw DAT x, y, z) the reachable ground grows from.
 */
export function drawZoneMap(col: ParsedCollision, opts: {
  style?: MapStyle; maxSize?: number; seeds?: Seed[]; frame?: Bounds
  /**
   * Count deep water as ground, for fitting to the game's map only: its
   * plates paint rivers, canals and harbours as part of the land
   * (Carpenters' Landing, Windurst Waters [S], Misareaux Coast fit only
   * that way; the map sweep, 2026-12-02). The page drawn leaves it out.
   */
  deepWater?: boolean
  /**
   * Only the floors between these heights (DAT y): one level of a dungeon
   * whose levels stand over each other, as the game gives each its own page.
   */
  band?: [number, number]
} = {}): ZoneMap {
  const style = opts.style ?? 'clean'
  const maxSize = TESTF()?.size ?? opts.maxSize ?? 2048
  const seeds = opts.seeds ?? []
  const v = col.vertices, ix = col.indices
  const triangles = ix.length / 3

  // Floors and walls by their normals, and the area the floors cover.
  const kind = new Uint8Array(triangles) // 1 floor, 2 wall, 3 slope too steep to be floor (a canyon side)
  const all: Bounds = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity }
  let floors = 0
  for (let t = 0; t < triangles; t++) {
    if (stray(v, ix, t)) continue
    const ny = col.normalY ? col.normalY[t] : geometricNormalY(v, ix, t)
    if (ny < -FLOOR) {
      kind[t] = 1
      floors++
      for (let k = 0; k < 3; k++) {
        const p = ix[t * 3 + k] * 3
        grow(all, v[p], v[p + 2])
      }
    } else if (Math.abs(ny) <= WALL) kind[t] = 2
    else if (ny < 0) kind[t] = 3
  }
  if (!floors) throw new Error('This zone has no walkable ground in its collision data.')
  const plants = leaveOutPlants(col, kind)
  if (opts.band) {
    const [lo, hi] = opts.band
    for (let t = 0; t < triangles; t++) {
      if (kind[t] !== 1 && kind[t] !== 3) continue
      const y = (v[ix[t * 3] * 3 + 1] + v[ix[t * 3 + 1] * 3 + 1] + v[ix[t * 3 + 2] * 3 + 1]) / 3
      if (y < lo || y > hi) kind[t] = 0
    }
  }
  let deepWater = !!opts.deepWater
  let meshReached = meshReach(col, kind, seeds, deepWater)

  // A coarse first trace finds the reachable ground; the page frames it.
  let coarse: Trace | null = seeds.length ? trace(col, kind, all, 768, seeds, PAD, meshReached, deepWater) : null
  // Deep water is the floor itself in a few places (the Cloister of Tides
  // stands on it, 2026-12-03): when leaving it out reaches almost nothing and
  // counting it reaches far more, it counts.
  if (coarse && !deepWater) {
    const got = countSet(coarse.reach)
    if (got < coarse.reach.length * 0.01) {
      const mesh2 = meshReach(col, kind, seeds, true)
      const wet = trace(col, kind, all, 768, seeds, PAD, mesh2, true)
      if (countSet(wet.reach) > Math.max(50, got * 10)) { deepWater = true; meshReached = mesh2; coarse = wet }
    }
  }

  // Or a given world rectangle, edge to edge with no padding (mapAlign: the
  // game's own grid, so the page's 15 x 15 grid falls where the game's does).
  let area = all
  const pad = opts.frame ? 0 : PAD
  if (opts.frame) area = opts.frame
  else if (coarse) {
    const r: Bounds = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity }
    for (let i = 0; i < coarse.reach.length; i++) {
      if (!coarse.reach[i]) continue
      const x = i % coarse.width, y = Math.floor(i / coarse.width)
      grow(r, all.minX + (x - PAD) / coarse.scale, all.maxZ - (y - PAD) / coarse.scale)
    }
    if (r.minX < Infinity) {
      area = {
        minX: Math.max(all.minX, r.minX - MARGIN), maxX: Math.min(all.maxX, r.maxX + MARGIN),
        minZ: Math.max(all.minZ, r.minZ - MARGIN), maxZ: Math.min(all.maxZ, r.maxZ + MARGIN),
      }
    }
  }
  const tr = trace(col, kind, area, maxSize, seeds, pad, meshReached, deepWater)
  const { width, height, top, ground, reach, walled, cliff, steep } = tr
  const unitsPerPx = 1 / tr.scale

  // Distance (pixels) from the reachable ground, for fading the high ground out.
  const fadePx = Math.max(4, Math.round(MARGIN * tr.scale))
  const dist = new Uint16Array(width * height).fill(65535)
  // The height of the walkable ground each pixel is nearest to: ground below it is a canyon side.
  const nearH = new Float32Array(width * height).fill(Infinity)
  {
    const queue = new Int32Array(width * height)
    let qn = 0
    for (let i = 0; i < reach.length; i++) if (reach[i]) { dist[i] = 0; nearH[i] = top[i]; queue[qn++] = i }
    for (let qi = 0; qi < qn; qi++) {
      const i = queue[qi], d = dist[i] + 1
      if (d > fadePx) continue
      const x = i % width
      for (const j of [x + 1 < width ? i + 1 : -1, x > 0 ? i - 1 : -1, i + width < dist.length ? i + width : -1, i - width]) {
        if (j < 0 || dist[j] <= d) continue
        dist[j] = d
        nearH[j] = nearH[i]
        queue[qn++] = j
      }
    }
  }
  const anyReach = seeds.length > 0 && reach.some(r => r === 1)
  const isReached = (i: number) => (anyReach ? reach[i] === 1 : true)

  // Height (Ryan, 2026-12-02: La Theine's canyons read flat). The walkable
  // ground's own range, 2nd to 98th percentile, so one deep pit doesn't
  // wash everything else out: lower ground is drawn darker, and contour
  // lines every `contour` units (a round step giving about 15 lines) show
  // slopes and the paths down into canyons.
  const hs: number[] = []
  for (let i = 0; i < top.length; i += 7) if (top[i] !== Infinity && isReached(i)) hs.push(top[i])
  hs.sort((a, b) => a - b)
  const hHigh = hs.length ? hs[Math.floor(hs.length * 0.02)] : 0, hLow = hs.length ? hs[Math.floor(hs.length * 0.98)] : 1
  const span = Math.max(1, hLow - hHigh)
  const contour = [2, 4, 5, 10, 20, 25, 50].find(c => span / c <= 18) ?? 100
  const band = (h: number) => Math.floor(h / contour)

  const pal = PALETTES[style === 'parchment' ? 'parchment' : 'clean']
  const rgba = new Uint8ClampedArray(width * height * 4)
  const ink = new Uint8Array(width * height)
  // Hatching: lines across the page every HATCH pixels or so (the game hatches its cliffs).
  const hatch = Math.max(3, Math.round(Math.max(width, height) / 700))
  let drawnGround = 0, reachedGround = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x, o = i * 4
      const h = top[i]
      let c: RGB = pal.paper
      if (h !== Infinity) {
        drawnGround++
        // Light from the north-west, on the height's slope (DAT y down, so a smaller y is higher).
        const hx = top[i + 1] !== Infinity && x + 1 < width ? top[i + 1] : h
        const hy = top[i + width] !== Infinity ? top[i + width] : h
        const lit = Math.max(-1, Math.min(1, ((hx - h) + (hy - h)) / unitsPerPx * 0.5))
        if (isReached(i)) {
          reachedGround++
          // Ink inside walkable ground: a wall standing in it, or a drop to a
          // walkable neighbour (on the higher side). Its outer edge is inked
          // just outside it (below), so a path a pixel wide stays visible.
          let edge = walled(i, h) || x === 0 || y === 0 || x === width - 1 || y === height - 1
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            if (edge) break
            const j = (y + dy) * width + x + dx, hn = top[j]
            if (hn !== Infinity && isReached(j) && hn - h > LEDGE + unitsPerPx) edge = true
          }
          if (edge) { c = pal.ink; ink[i] = 1 }
          else {
            const base = pal.ground[ground[i]] ?? pal.ground[0]
            const depth = Math.max(0, Math.min(1, (h - hHigh) / span))
            // Lower ground darker, toward the style's own deep tone (multiplying
            // parchment's tan turned it olive grey).
            const k = 1 + lit * pal.shade, d = DEPTH * depth
            c = [0, 1, 2].map(n => base[n] * k * (1 - d) + pal.deep[n] * d) as RGB
            // A contour line where the height crosses a step to the right or below.
            const hr = x + 1 < width && isReached(i + 1) ? top[i + 1] : Infinity
            const hd = i + width < top.length && isReached(i + width) ? top[i + width] : Infinity
            if ((hr !== Infinity && band(hr) !== band(h)) || (hd !== Infinity && band(hd) !== band(h))) {
              c = [0, 1, 2].map(n => c[n] * (1 - CONTOUR_INK) + pal.ink[n] * CONTOUR_INK) as RGB
            }
          }
        } else if ((ground[i] === 8 || ground[i] === 9) && dist[i] <= fadePx * 2) {
          // Water out of reach (a pond, a river) is still water, not a drop.
          const w = pal.ground[ground[i]], f = Math.min(1, dist[i] / (fadePx * 2)) * 0.8 + 0.2
          c = [0, 1, 2].map(n => w[n] * (1 - f) + pal.paper[n] * f) as RGB
        } else if ((cliff[i] || steep[i] || Math.abs(hx - h) + Math.abs(hy - h) > unitsPerPx * 0.6 || h > nearH[i] + LEDGE) && dist[i] <= fadePx * 2) {
          // A canyon side or slope too steep to walk: hatched.
          const k = 1 + lit * pal.shade * 0.4
          const on = (y % hatch) === 0
          c = on ? pal.hatch : [pal.high[0] * k, pal.high[1] * k, pal.high[2] * k]
        } else if (dist[i] <= fadePx) {
          // High ground: plain, lightly shaded, fading into the paper away from the walkable area.
          const k = 1 + lit * pal.shade * 0.4
          const f = dist[i] / fadePx
          c = [0, 1, 2].map(n => pal.high[n] * k * (1 - f) + pal.paper[n] * f) as RGB
        }
      }
      // The outer edge of the walkable ground, inked just outside it.
      if (!(h !== Infinity && isReached(i))) {
        let next = false
        if (x + 1 < width && top[i + 1] !== Infinity && isReached(i + 1)) next = true
        else if (x > 0 && top[i - 1] !== Infinity && isReached(i - 1)) next = true
        else if (y + 1 < height && top[i + width] !== Infinity && isReached(i + width)) next = true
        else if (y > 0 && top[i - width] !== Infinity && isReached(i - width)) next = true
        if (next) {
          rgba[o] = pal.ink[0]; rgba[o + 1] = pal.ink[1]; rgba[o + 2] = pal.ink[2]; rgba[o + 3] = 255
          ink[i] = 1
          continue
        }
      }
      // Walls and canyon sides with no floor under them at all, beside walkable ground: hatched too.
      if (h === Infinity && cliff[i] && dist[i] <= fadePx * 2) {
        c = (y % hatch) === 0 ? pal.hatch : pal.high
      }
      rgba[o] = c[0]; rgba[o + 1] = c[1]; rgba[o + 2] = c[2]; rgba[o + 3] = 255
    }
  }
  if (style === 'outline') outlineOnly(rgba, ink, width, height, top, ground, isReached)
  return {
    width, height, rgba, bounds: tr.bounds, scale: tr.scale, floors, triangles, pad, plants, heights: top, steep: tr.steep,
    reachable: anyReach && drawnGround ? reachedGround / drawnGround : 0, deepWater,
    ink, contour,
    reach: anyReach ? reach : Uint8Array.from(top, h => (h === Infinity ? 0 : 1)),
  }
}

const PAD = 8

/**
 * The outline style: the ink alone, black on white, so every area is a
 * closed shape a fill can colour. Adds a line where walkable ground changes
 * type (path to grass, sand to water; deep and shallow water count as one),
 * on the pixel before the change, so paths and ponds are shapes of their own.
 */
function outlineOnly(rgba: Uint8ClampedArray, ink: Uint8Array, width: number, height: number, top: Float32Array, ground: Uint8Array, isReached: (i: number) => boolean) {
  const kind = (g: number) => (g === 9 ? 8 : g)
  const walk = (j: number) => top[j] !== Infinity && isReached(j)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x
      if (ink[i] || !walk(i)) continue
      const g = kind(ground[i])
      if ((x + 1 < width && walk(i + 1) && !ink[i + 1] && kind(ground[i + 1]) !== g) ||
          (y + 1 < height && walk(i + width) && !ink[i + width] && kind(ground[i + width]) !== g)) ink[i] = 1
    }
  }
  for (let i = 0; i < width * height; i++) {
    const v = ink[i] ? 0 : 255, o = i * 4
    rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = v; rgba[o + 3] = 255
  }
}

/** Rasterises the floors and walls over `b` at up to `maxSize` pixels, and grows the reachable ground from `seeds`. */
function countSet(a: Uint8Array): number {
  let n = 0
  for (let i = 0; i < a.length; i++) if (a[i]) n++
  return n
}

function trace(col: ParsedCollision, kind: Uint8Array, b: Bounds, maxSize: number, seeds: Seed[], PAD = 8, meshReached?: Uint8Array, deepWater = false): Trace {
  // The ground code the walk won't step on (none when deep water counts).
  const deep = deepWater ? -1 : DEEP_WATER
  const v = col.vertices, ix = col.indices
  const triangles = kind.length
  const spanX = b.maxX - b.minX, spanZ = b.maxZ - b.minZ
  const scale = (maxSize - PAD * 2) / Math.max(spanX, spanZ, 1)
  const width = Math.ceil(spanX * scale) + PAD * 2
  const height = Math.ceil(spanZ * scale) + PAD * 2
  const px = (x: number) => (x - b.minX) * scale + PAD
  const py = (z: number) => (b.maxZ - z) * scale + PAD // north (DAT +z) up
  const n = width * height

  // Topmost floor per pixel: its height (DAT y, Y down: smaller is higher), ground type and steepness.
  const top = new Float32Array(n).fill(Infinity)
  const ground = new Uint8Array(n)
  const steep = new Uint8Array(n)
  // Whether the topmost floor is reached through the triangles (meshReach).
  const viaMesh = new Uint8Array(n)
  // Walls: the highest top and lowest bottom standing over each pixel.
  const wallLo = new Float32Array(n).fill(Infinity)
  const wallHi = new Float32Array(n).fill(-Infinity)
  const cliff = new Uint8Array(n)

  for (let t = 0; t < triangles; t++) {
    if (!kind[t]) continue
    const a = ix[t * 3] * 3, bb = ix[t * 3 + 1] * 3, c = ix[t * 3 + 2] * 3
    if (kind[t] === 3) {
      // A canyon side: its footprint is cliff.
      const ax = px(v[a]), ay = py(v[a + 2]), bx = px(v[bb]), by = py(v[bb + 2]), cx = px(v[c]), cy = py(v[c + 2])
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(width - 1, Math.ceil(Math.max(ax, bx, cx)))
      const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(height - 1, Math.ceil(Math.max(ay, by, cy)))
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        if (Math.abs(area) > 1e-9) {
          const sx = x + 0.5, sy = y + 0.5
          const w0 = ((bx - sx) * (cy - sy) - (by - sy) * (cx - sx)) / area
          const w1 = ((cx - sx) * (ay - sy) - (cy - sy) * (ax - sx)) / area
          if (w0 < -0.1 || w1 < -0.1 || 1 - w0 - w1 < -0.1) continue
        }
        cliff[y * width + x] = 1
      }
      continue
    }
    if (kind[t] === 2) {
      const lo = Math.min(v[a + 1], v[bb + 1], v[c + 1]), hi = Math.max(v[a + 1], v[bb + 1], v[c + 1])
      for (const [p, q] of [[a, bb], [bb, c], [c, a]]) {
        const x0 = px(v[p]), y0 = py(v[p + 2]), x1 = px(v[q]), y1 = py(v[q + 2])
        const steps = Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))) + 1
        for (let k = 0; k <= steps; k++) {
          const x = Math.floor(x0 + ((x1 - x0) * k) / steps), y = Math.floor(y0 + ((y1 - y0) * k) / steps)
          if (x < 0 || y < 0 || x >= width || y >= height) continue
          const i = y * width + x
          if (lo < wallLo[i]) wallLo[i] = lo
          if (hi > wallHi[i]) wallHi[i] = hi
          // A wall taller than a ledge is cliff (a fence or a trunk isn't).
          if (hi - lo > LEDGE) cliff[i] = 1
        }
      }
      continue
    }
    const ax = px(v[a]), ay = py(v[a + 2]), bx = px(v[bb]), by = py(v[bb + 2]), cx = px(v[c]), cy = py(v[c + 2])
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    if (Math.abs(area) < 1e-9) continue
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(width - 1, Math.ceil(Math.max(ax, bx, cx)))
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(height - 1, Math.ceil(Math.max(ay, by, cy)))
    if (x0 > x1 || y0 > y1) continue
    const ha = v[a + 1], hb = v[bb + 1], hc = v[c + 1]
    const g = col.terrain[t] ?? 0
    const st = (col.normalY ? -col.normalY[t] : 1) < (TESTF()?.steep ?? STEEP) ? 1 : 0
    const mr = meshReached ? meshReached[t] : 0
    for (let y = y0; y <= y1; y++) {
      const sy = y + 0.5
      for (let x = x0; x <= x1; x++) {
        const sx = x + 0.5
        // Barycentric weights; inside when all are non-negative (a little slack closes seams).
        const w0 = ((bx - sx) * (cy - sy) - (by - sy) * (cx - sx)) / area
        const w1 = ((cx - sx) * (ay - sy) - (cy - sy) * (ax - sx)) / area
        const w2 = 1 - w0 - w1
        if (w0 < -0.02 || w1 < -0.02 || w2 < -0.02) continue
        const h = w0 * ha + w1 * hb + w2 * hc
        const i = y * width + x
        if (h < top[i]) { top[i] = h; ground[i] = g; steep[i] = st; viaMesh[i] = mr }
      }
    }
  }

  /** A wall at pixel i standing across a body (feet to 2 units up) on ground at height h. */
  const walled = (i: number, h: number) => wallLo[i] < h - 0.5 && wallHi[i] > h - 2

  // Reachable ground: from the seeds, to neighbours no more than a step apart,
  // never onto steep ground, deep water or through a wall. Deep water (ground
  // DEEP_WATER) can't be walked: Mhaura's harbour is a flat sheet of it two
  // units below the pier, and the walk spread over all of it (the map sweep,
  // 2026-12-02), drawing blocks the game's map doesn't have.
  const reach = new Uint8Array(n)
  const climb = Math.max(1, 1.2 / scale)
  const queue = new Int32Array(n)
  let qn = 0
  for (const [sx, sy, sz] of seeds) {
    const x = Math.floor(px(sx)), y = Math.floor(py(sz))
    if (x < 0 || y < 0 || x >= width || y >= height) continue
    const i = y * width + x
    // Only a seed standing on the top floor there (within a few units of it).
    if (reach[i] || top[i] === Infinity || Math.abs(top[i] - sy) > 6 || ground[i] === deep) continue
    reach[i] = 1
    queue[qn++] = i
  }
  // Ground reached through the triangles counts too: a path one or two
  // pixels wide that the pixel walk can't squeeze through (La Theine's ways
  // down into its canyons, 2026-12-02).
  for (let i = 0; i < n; i++) if (viaMesh[i] && !reach[i] && top[i] !== Infinity && ground[i] !== deep) { reach[i] = 1; queue[qn++] = i }
  for (let qi = 0; qi < qn; qi++) {
    const i = queue[qi], x = i % width, h = top[i]
    for (const j of [x + 1 < width ? i + 1 : -1, x > 0 ? i - 1 : -1, i + width < n ? i + width : -1, i - width]) {
      if (j < 0 || reach[j] || top[j] === Infinity || Math.abs(top[j] - h) > climb || steep[j] || ground[j] === deep || walled(j, top[j])) continue
      reach[j] = 1
      queue[qn++] = j
    }
  }
  return { width, height, scale, bounds: b, px, py, top, ground, steep, reach, walled, cliff }
}

/**
 * Trees and bushes out of the map (Ryan, 2026-12-01): each placed collision
 * object is one piece (objectId); one no wider than PLANT world units across
 * that stands in grass is left out entirely, its trunk and any cap on top,
 * before anything is traced. Grass is the most common ground type of the
 * floors round it (a 3 x 3 block of PLANT_CELL cells, the small objects
 * themselves not counted), so town posts and pillars on stone stay. Fences,
 * walls and buildings are longer than a trunk and stay too. Returns how many
 * objects were left out.
 */
function leaveOutPlants(col: ParsedCollision, kind: Uint8Array): number {
  const ids = col.objectId
  if (!ids || TESTF()?.noPlants) return 0
  const v = col.vertices, ix = col.indices, n = kind.length
  // Each object's footprint, and its upright (wall) and floor area: the
  // ground itself is partly made of small pieces, so only objects that are
  // mostly upright count (a trunk, maybe a cap on top). Without that, West
  // Ronfaure lost 22,121 pieces of its ground.
  const box = new Map<number, Bounds>()
  const upright = new Map<number, number>(), flat = new Map<number, number>()
  for (let t = 0; t < n; t++) {
    let b = box.get(ids[t])
    if (!b) { b = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity }; box.set(ids[t], b) }
    const p0 = ix[t * 3] * 3, p1 = ix[t * 3 + 1] * 3, p2 = ix[t * 3 + 2] * 3
    for (const p of [p0, p1, p2]) grow(b, v[p], v[p + 2])
    const ux = v[p1] - v[p0], uy = v[p1 + 1] - v[p0 + 1], uz = v[p1 + 2] - v[p0 + 2]
    const wx = v[p2] - v[p0], wy = v[p2 + 1] - v[p0 + 1], wz = v[p2 + 2] - v[p0 + 2]
    const ar = Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx) / 2
    const m = kind[t] === 1 ? flat : upright
    m.set(ids[t], (m.get(ids[t]) ?? 0) + ar)
  }
  const small = new Set<number>()
  for (const [id, b] of box) {
    if (b.maxX - b.minX > PLANT || b.maxZ - b.minZ > PLANT) continue
    if ((upright.get(id) ?? 0) > (flat.get(id) ?? 0)) small.add(id)
  }
  if (!small.size) return 0
  // The ground round them: floor area per cell and ground type, small objects left out.
  const cellOf = (x: number, z: number) => Math.floor(x / PLANT_CELL) + ',' + Math.floor(z / PLANT_CELL)
  const area = new Map<string, Float64Array>()
  for (let t = 0; t < n; t++) {
    if (kind[t] !== 1 || small.has(ids[t])) continue
    const a = ix[t * 3] * 3, b = ix[t * 3 + 1] * 3, c = ix[t * 3 + 2] * 3
    const ar = Math.abs((v[b] - v[a]) * (v[c + 2] - v[a + 2]) - (v[b + 2] - v[a + 2]) * (v[c] - v[a])) / 2
    const key = cellOf((v[a] + v[b] + v[c]) / 3, (v[a + 2] + v[b + 2] + v[c + 2]) / 3)
    let w = area.get(key)
    if (!w) { w = new Float64Array(10); area.set(key, w) }
    w[col.terrain[t] ?? 0] += ar
  }
  const plants = new Set<number>()
  for (const id of small) {
    const b = box.get(id)!
    const cx = Math.floor((b.minX + b.maxX) / 2 / PLANT_CELL), cz = Math.floor((b.minZ + b.maxZ) / 2 / PLANT_CELL)
    const sum = new Float64Array(10)
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const w = area.get(cx + dx + ',' + (cz + dz))
      if (w) for (let k = 0; k < 10; k++) sum[k] += w[k]
    }
    let best = 0
    for (let k = 1; k < 10; k++) if (sum[k] > sum[best]) best = k
    if (best === 2) plants.add(id)
  }
  // An object whose floor joins another object's floor edge to edge is a
  // tile of the ground, not a plant: caves and some jungles are built of
  // small tiles with upright sides on grass (Monastic Cavern lost 3,679 and
  // drew in fragments, Mamook and Dragon's Aery too, 2026-12-06). A trunk's
  // top joins nothing. Forests keep their fits (West Ronfaure, Yhoator).
  const q = 0.05, vk = new Map<string, number>(), vid = new Int32Array(v.length / 3).fill(-1)
  const idOf = (i: number) => {
    if (vid[i] >= 0) return vid[i]
    const k = Math.round(v[i * 3] / q) + ',' + Math.round(v[i * 3 + 1] / q) + ',' + Math.round(v[i * 3 + 2] / q)
    let r = vk.get(k); if (r === undefined) { r = vk.size; vk.set(k, r) }
    return (vid[i] = r)
  }
  const edgeOwner = new Map<number, number>(), joined = new Set<number>()
  for (let t = 0; t < n; t++) {
    if (kind[t] !== 1) continue
    for (let e = 0; e < 3; e++) {
      const a = idOf(ix[t * 3 + e]), b = idOf(ix[t * 3 + (e + 1) % 3])
      const key = a < b ? a * 4194304 + b : b * 4194304 + a
      const o = edgeOwner.get(key)
      if (o === undefined) edgeOwner.set(key, ids[t])
      else if (o !== ids[t]) { if (plants.has(o)) joined.add(o); if (plants.has(ids[t])) joined.add(ids[t]) }
    }
  }
  let left = 0
  for (const id of plants) if (!joined.has(id)) left++
  for (let t = 0; t < n; t++) if (plants.has(ids[t]) && !joined.has(ids[t])) kind[t] = 0
  return left
}

/**
 * Which floor triangles connect to a seed through shared edges (vertices
 * matched to 0.05 units, so separate collision pieces join where they
 * meet), steep ones (normal Y over -STEEP) and plants left out. A path a
 * yalm or two wide counts however few pixels it takes on the page.
 */
function meshReach(col: ParsedCollision, kind: Uint8Array, seeds: Seed[], deepWater = false): Uint8Array {
  const out = new Uint8Array(kind.length)
  if (!seeds.length || !col.normalY) return out
  const { roots, rootOf, floor } = seedRoots(col, kind, seeds, deepWater)
  const set = new Set(roots.filter(r => r >= 0))
  for (let t = 0; t < kind.length; t++) if (floor(t) && set.has(rootOf(t))) out[t] = 1
  return out
}

/**
 * The floor's islands (triangles joined through shared edges, as meshReach
 * joins them) and the island each seed stands on (-1: no floor under it).
 */
function seedRoots(col: ParsedCollision, kind: Uint8Array, seeds: Seed[], deepWater: boolean) {
  const v = col.vertices, ix = col.indices, T = kind.length
  const steepLim = TESTF()?.steep ?? STEEP
  const floor = (t: number) => kind[t] === 1 && -col.normalY![t] >= steepLim && (deepWater || col.terrain[t] !== DEEP_WATER)
  const q = 0.05
  const ids = new Map<string, number>()
  const vid = new Int32Array(v.length / 3)
  for (let i = 0; i < vid.length; i++) {
    const k = Math.round(v[i * 3] / q) + ',' + Math.round(v[i * 3 + 1] / q) + ',' + Math.round(v[i * 3 + 2] / q)
    let id = ids.get(k)
    if (id === undefined) { id = ids.size; ids.set(k, id) }
    vid[i] = id
  }
  const parent = new Int32Array(T)
  for (let t = 0; t < T; t++) parent[t] = t
  const find = (x: number) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x] } return x }
  const edges = new Map<number, number>()
  for (let t = 0; t < T; t++) {
    if (!floor(t)) continue
    for (let k = 0; k < 3; k++) {
      const a = vid[ix[t * 3 + k]], b = vid[ix[t * 3 + ((k + 1) % 3)]]
      const key = a < b ? a * 4194304 + b : b * 4194304 + a
      const other = edges.get(key)
      if (other === undefined) edges.set(key, t)
      else { const ra = find(other), rb = find(t); if (ra !== rb) parent[ra] = rb }
    }
  }
  // Each seed's floor triangle: under it, within 6 units of its height (a 16-unit grid to find them).
  const G = 16
  const grid = new Map<string, number[]>()
  for (let t = 0; t < T; t++) {
    if (!floor(t)) continue
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
    for (let k = 0; k < 3; k++) { const p = ix[t * 3 + k] * 3; x0 = Math.min(x0, v[p]); x1 = Math.max(x1, v[p]); z0 = Math.min(z0, v[p + 2]); z1 = Math.max(z1, v[p + 2]) }
    for (let gx = Math.floor(x0 / G); gx <= Math.floor(x1 / G); gx++) for (let gz = Math.floor(z0 / G); gz <= Math.floor(z1 / G); gz++) {
      const k = gx + ',' + gz
      const l = grid.get(k)
      if (l) l.push(t); else grid.set(k, [t])
    }
  }
  const heightIn = (t: number, x: number, z: number) => {
    const a = ix[t * 3] * 3, b = ix[t * 3 + 1] * 3, c = ix[t * 3 + 2] * 3
    const d = (v[b + 2] - v[c + 2]) * (v[a] - v[c]) + (v[c] - v[b]) * (v[a + 2] - v[c + 2])
    if (Math.abs(d) < 1e-9) return null
    const l1 = ((v[b + 2] - v[c + 2]) * (x - v[c]) + (v[c] - v[b]) * (z - v[c + 2])) / d
    const l2 = ((v[c + 2] - v[a + 2]) * (x - v[c]) + (v[a] - v[c]) * (z - v[c + 2])) / d
    const l3 = 1 - l1 - l2
    if (l1 < -0.01 || l2 < -0.01 || l3 < -0.01) return null
    return l1 * v[a + 1] + l2 * v[b + 1] + l3 * v[c + 1]
  }
  const roots = seeds.map(([sx, sy, sz]) => {
    let best = -1, bd = 6
    for (const t of grid.get(Math.floor(sx / G) + ',' + Math.floor(sz / G)) ?? []) {
      const y = heightIn(t, sx, sz)
      if (y !== null && Math.abs(y - sy) < bd) { bd = Math.abs(y - sy); best = t }
    }
    return best >= 0 ? find(best) : -1
  })
  return { roots, rootOf: find, floor }
}

/**
 * The seeds grouped by the floor island they stand on, biggest island
 * (floor area, square units) first. A dungeon whose parts join only by zone
 * lines, doors or lifts has one island per part, and the game gives each part
 * its own page (the map sweep, 2026-12-04).
 */
export function seedIslands(col: ParsedCollision, seeds: Seed[], deepWater = false): { seeds: Seed[]; area: number }[] {
  return islandsOf(col, seeds, deepWater).islands
}

/**
 * The share of the zone's floor (by area) the seeds' islands cover: 0 with
 * no seeds. For seeds that only stand in (MapViewer walkableSeeds: doors and
 * event points), which in some zones sit on a corner of it.
 */
export function seedShare(col: ParsedCollision, seeds: Seed[], deepWater = false): number {
  const { islands, total } = islandsOf(col, seeds, deepWater)
  return total ? islands.reduce((n, g) => n + g.area, 0) / total : 0
}

function islandsOf(col: ParsedCollision, seeds: Seed[], deepWater: boolean): { islands: { seeds: Seed[]; area: number }[]; total: number } {
  if (!seeds.length || !col.normalY) return { islands: [], total: 0 }
  const v = col.vertices, ix = col.indices, T = ix.length / 3
  const kind = new Uint8Array(T)
  for (let t = 0; t < T; t++) {
    if (stray(v, ix, t)) continue
    const ny = col.normalY[t]
    kind[t] = ny < -FLOOR ? 1 : Math.abs(ny) <= WALL ? 2 : ny < 0 ? 3 : 0
  }
  leaveOutPlants(col, kind)
  const { roots, rootOf, floor } = seedRoots(col, kind, seeds, deepWater)
  const groups = new Map<number, { seeds: Seed[]; area: number }>()
  roots.forEach((r, k) => { if (r < 0) return; let g = groups.get(r); if (!g) { g = { seeds: [], area: 0 }; groups.set(r, g) } g.seeds.push(seeds[k]) })
  let total = 0
  for (let t = 0; t < T; t++) {
    if (!floor(t)) continue
    const a = ix[t * 3] * 3, b = ix[t * 3 + 1] * 3, c = ix[t * 3 + 2] * 3
    const area = Math.abs((v[b] - v[a]) * (v[c + 2] - v[a + 2]) - (v[b + 2] - v[a + 2]) * (v[c] - v[a])) / 2
    total += area
    const g = groups.get(rootOf(t))
    if (g) g.area += area
  }
  return { islands: [...groups.values()].sort((p, q) => q.area - p.area), total }
}

/**
 * The seeds' levels, for a dungeon whose levels stand over each other and join
 * by ramps and stairs (one island, so seedIslands can't part them): heights
 * split where 2.5-unit bands hold almost no seeds, each level at least
 * minShare of them, with its height band for drawZoneMap's band. Crawlers'
 * Nest, Castle Zvahl Keep [S], Ifrit's Cauldron, Mamook and the Shrine of
 * Ru'Avitau fit a page a level this way (the map sweep, 2026-12-05).
 */
export function seedLevels(seeds: Seed[], minShare = 0.03): { seeds: Seed[]; band: [number, number] }[] {
  const B = 2.5, EMPTY = 0.004
  const s = [...seeds].sort((a, b) => a[1] - b[1])
  const bin = (y: number) => Math.floor(y / B)
  const count = new Map<number, number>()
  for (const p of s) count.set(bin(p[1]), (count.get(bin(p[1])) ?? 0) + 1)
  const few = (c: number) => (count.get(c) ?? 0) <= seeds.length * EMPTY
  const out: Seed[][] = []
  let cur: Seed[] = []
  for (let k = 0; k < s.length; k++) {
    cur.push(s[k])
    const next = s[k + 1]
    if (!next) break
    const a = bin(s[k][1]), b = bin(next[1])
    // A boundary: a near-empty band between this seed and the next, or the next's own.
    let split = b !== a && few(b)
    for (let c = a + 1; c < b && !split; c++) if (few(c)) split = true
    if (split) { out.push(cur); cur = [] }
  }
  if (cur.length) out.push(cur)
  return out.filter(g => g.length >= seeds.length * minShare).map(g => ({ seeds: g, band: [g[0][1] - 4, g[g.length - 1][1] + 4] as [number, number] }))
}

function grow(b: Bounds, x: number, z: number) {
  if (x < b.minX) b.minX = x
  if (x > b.maxX) b.maxX = x
  if (z < b.minZ) b.minZ = z
  if (z > b.maxZ) b.maxZ = z
}

/** A triangle's normal Y from its winding, for collision read without normals. */
function geometricNormalY(v: Float32Array, ix: Uint32Array, t: number): number {
  const a = ix[t * 3] * 3, b = ix[t * 3 + 1] * 3, c = ix[t * 3 + 2] * 3
  const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2]
  const wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2]
  const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx
  const len = Math.hypot(nx, ny, nz)
  return len > 0 ? ny / len : 0
}
