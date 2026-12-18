import { parseMinimapDat, parseZoneCollision, parseZoneLines, type ParsedCollision, type ZoneLine } from './ffxi-dat'
import { drawZoneMap, seedIslands, seedLevels, seedShare, type MapStyle, type Seed, type ZoneMap } from './mapMaker'
import { fitJobs, type FitJob } from './fitPool'
import { confirmByOutpost, handAlignment, pageSeeds, pieceCover, PIECE_COVER, snapToOutpost, type Alignment } from './mapAlign'
import { lineupFor } from './handLineups'
import { npcMarks, npcNames, npcStations, sceneActors } from './npcStations'
import { zoneExits, type ZoneExit } from './zoneExits'
import { mobSpawns } from './mobSpawns'
import type { ZoneEntry } from './zoneList'

/**
 * A zone's map, drawn from its collision and lined up with the game's own
 * pages: the search the Maps tab's Draw runs, shared with the corner map in
 * the 3D view (2026-12-08), so both find the same fit and one's search
 * serves the other for the rest of the session (fitCache).
 */

/**
 * Places known to be walkable, for the map maker's reachable ground: NPC
 * posts, monster spawn areas and the zone's own exits (raw DAT x, y, z);
 * failing those, its doors and event points.
 * Exits reach the quiet paths no one stands on (Yhoator's way to Den of
 * Rancor, 2026-12-05).
 */
/** The least share of the floor stand-in seeds must reach (walkableSeeds). */
const MARKS_SHARE = 0.2
export function walkableSeeds(zoneId: number, lines: { x: number; y: number; z: number }[], col: ParsedCollision): [number, number, number][] {
  const out: [number, number, number][] = []
  for (const l of lines) out.push([l.x, l.y, l.z])
  for (const s of npcStations(zoneId)) out.push([s[1], s[2], s[3]])
  const mobs = mobSpawns(zoneId)
  for (const r of mobs.r) for (let i = 0; i + 2 < r.length; i += 3) out.push([r[i], r[i + 1], r[i + 2]])
  for (const m of mobs.m) if (Array.isArray(m[2])) out.push([m[2][0], m[2][1], m[2][2]])
  // With none of those (Ruhotz Silvermines, Hall of Transference, Cirdas
  // Caverns [U]: no NPC posts, spawns or exits in the data, 2026-12-06), the
  // doors, event points and cutscene actors the zone places stand in, if
  // they reach a fair share of the floor: in some zones they stand on a
  // corner of it, and the page then framed only that corner (Rala Waterways
  // [U] and Mamool Ja Training Grounds lost their fit; with no seeds, every
  // floor counts as reachable).
  if (!out.length) {
    const marks: [number, number, number][] = []
    for (const m of npcMarks(zoneId)) if (m[4] !== -1) marks.push([m[1], m[2], m[3]])
    for (const a of sceneActors(zoneId)) if (a[4] !== -1) marks.push([a[1], a[2], a[3]])
    const share = seedShare(col, marks)
    if (CENSUS) console.log(`fallback seeds ${zoneId}: ${marks.length} reach ${(share * 100).toFixed(1)}%`)
    if (share >= MARKS_SHARE) return marks
  }
  return out
}

export interface MapPage {
  /** The texture's own name, e.g. "menumap m_106_00". */
  name: string
  path: string
  width: number
  height: number
  rgba: Uint8ClampedArray
  /** Zone id embedded in the name, or null if it does not follow the scheme. */
  zoneId: number | null
  /** Page number embedded in the name. Real map numbers, not a sequence. */
  pageNo: number | null
  /** Decoder that produced it — decides whether the rows need flipping. */
  format: string
}

/**
 * Orientation is `parseMinimapDat`'s job, and it already gets it right.
 *
 * Palette-indexed plates are stored bottom-up and that parser flips them; DXT
 * ones are not and it leaves them alone. Confirmed independently here by
 * rendering all four orientations of Castle Oztroja's floor 1 (`m_151_01`,
 * indexed) — only the vertical flip puts the banner at the top with the title
 * the right way round, the grid letters A-O left to right and the compass at
 * bottom right. North Gustaberg's plate (`m_106_00`, DXT3) is correct untouched.
 *
 * The general `parseTexturesFromDat` does *not* flip, which is why this uses
 * the minimap parser: same files, different and correct handling.
 */

/**
 * Texture names follow `menumap m_<zone>_<page>` and `ex4_datam_<zone>_<page>`.
 *
 * The zone id matters because a row's MAP_PATHS lists the maps for *both* a
 * zone and its Wings of the Goddess past counterpart — North Gustaberg's entry
 * carries `m_106_00` and `ex4_datam_088_00`, and 88 is North Gustaberg [S],
 * which has its own row listing the same pair. Filtering by id gives each zone
 * its own maps instead of both.
 */
export function describePage(name: string): { zoneId: number | null; pageNo: number | null } {
  const m = name.match(/_(\d+)_(\d+)\s*$/)
  if (!m) return { zoneId: null, pageNo: null }
  return { zoneId: Number(m[1]), pageNo: Number(m[2]) }
}


/**
 * Boats, barges and airships: the zone is the deck, and the game's page is
 * the route it sails (a sea chart or the airship's line across the map), so
 * there's no plan to line up with (the map sweep, 2026-12-03: these never fit).
 */
export const ROUTE_MAP_ZONES = new Set([1, 3, 46, 47, 58, 59, 220, 221, 223, 224, 225, 226, 227, 228])

export const CENSUS = new URLSearchParams(window.location.search).has('census')

/** The parts of a zone tried alone when no page fits it whole: the biggest few,
 * each at least this share of the zone's floor. */
const PART_MIN_AREA = 0.03
const PART_MAX = 10
/** A part's fit must also lie partly on the page's drawn shapes. The map
 * sweep (2026-12-04): the one wrong part fit (Den of Rancor, drawn twice too
 * big) had 0.27 of it there; the right ones 0.33 (Temple of Uggalepih, whose
 * rooms are drawn as hollow outlines) to 1. A thin margin. */
export const PART_ON_DRAWN = 0.3

/**
 * The parts of a zone to try alone when no page fits it whole: its separate
 * floor islands (the biggest few), then, for a dungeon whose levels stand
 * over each other, each level (mapMaker seedLevels).
 */
export function zoneParts(col: ParsedCollision, seeds: Seed[]): { seeds: Seed[]; band?: [number, number] }[] {
  const groups = seedIslands(col, seeds, true)
  const total = groups.reduce((s, g) => s + g.area, 0)
  const islands = groups.length < 2 ? [] : groups.filter(g => g.area >= total * PART_MIN_AREA).slice(0, PART_MAX)
  const levels = seedLevels(seeds)
  return [...islands.map(g => ({ seeds: g.seeds })), ...(levels.length > 1 ? levels : [])]
}


/**
 * What lining a zone up with its game pages found, kept for the session by
 * zone and the page viewed when Draw was pressed (and the page it moved to):
 * drawing the zone again, in another style or after a look elsewhere, skips
 * the search (over a minute for some zones). The fit is found on the clean
 * style's draw, so it is the same for every style.
 */
export type FitFound = { align: Alignment | null; gameIndex: number; part: { seeds: Seed[]; band?: [number, number] } | null; bestFit: number; outpost: [number, number] | null }
/** The conquest guards' names (", R.K." San d'Oria, ", I.M." Bastok, ", W.W." Windurst). */
export const GUARD = /, (R\.K|I\.M|W\.W)\.$/

/** Where a zone's conquest guards stand, world (x, z); none if its NPC names won't read. */
export async function guardSpots(ffxiPath: string, zoneId: number): Promise<[number, number][]> {
  let names: Map<number, string>
  try { names = await npcNames(ffxiPath, zoneId) } catch { return [] }
  return npcStations(zoneId).filter(st => GUARD.test(names.get(st[0]) ?? '')).map(st => [st[1], st[3]] as [number, number])
}

/** A whole-zone fit moved onto the page's outpost dot by the guards there (snapToOutpost); the fit as it was when there's none. */
export async function outpostFit(ffxiPath: string, zoneId: number, a: Alignment, page: MapPage): Promise<{ align: Alignment; shift: [number, number] | null }> {
  const guards = await guardSpots(ffxiPath, zoneId)
  const snap = guards.length ? snapToOutpost(a, page, guards) : null
  return snap ?? { align: a, shift: null }
}
export const fitCache = new Map<string, FitFound>()

/** A page's own number, not a sequence: Castle Oztroja's floors run 1, 2, 4, 15. */
export const pageLabel = (p: MapPage, i: number) => (p.pageNo === null ? String(i + 1) : String(p.pageNo))

/** A zone's own game map pages, read from the install. */
export async function loadMapPages(ffxiPath: string, zone: ZoneEntry): Promise<{ status: 'ready'; pages: MapPage[] } | { status: 'error'; message: string } | { status: 'nomap' }> {
  // Arenas, Cloisters, Abyssea, Dynamis, most of Adoulin: no page listed
  // (the few the game has are "Dummy Map" / "NO MAP" plates, left out).
  if (zone.mapPaths.length === 0) return { status: 'nomap' }
  const pages: MapPage[] = []
  const failures: string[] = []
  for (const path of zone.mapPaths) {
    try {
      const parsed = parseMinimapDat(await window.ffxi.readDat(ffxiPath, path))
      if (!parsed) { failures.push(`${path}: no map block`); continue }
      const { name, texture } = parsed
      pages.push({ name, path, width: texture.width, height: texture.height, format: texture.format, rgba: new Uint8ClampedArray(texture.rgba), ...describePage(name) })
    } catch (err) {
      // One unreadable page should not cost the rest of the zone's maps.
      failures.push(`${path}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  if (pages.length === 0) return { status: 'error', message: failures.length ? failures.join('\n') : 'The listed map files hold no readable image.' }
  // Keep only this zone's own pages. A row lists its counterpart's maps too,
  // and that zone has its own row — so without this, every [S] zone and its
  // present-day twin would each show both sets. Falls back to everything if
  // nothing matches, rather than showing an empty viewer.
  const mine = pages.filter(p => p.zoneId === zone.id)
  const shown = mine.length > 0 ? mine : pages
  // Real map numbers, in order: Castle Oztroja runs 1, 2, 4, 15.
  shown.sort((a, b) => (a.pageNo ?? 0) - (b.pageNo ?? 0) || a.name.localeCompare(b.name))
  return { status: 'ready', pages: shown }
}

/** What the map maker draws from: a zone's collision, its zone lines and the exits they make. */
export interface ZoneCollision { zoneId: number; col: ParsedCollision | null; lines: ZoneLine[]; exits: ZoneExit[] }
/** The last zone's, kept: the Maps tab and the corner map often want the same one. */
let lastCollision: ZoneCollision | null = null
export async function readZoneCollision(ffxiPath: string, zone: ZoneEntry): Promise<ZoneCollision> {
  if (lastCollision?.zoneId === zone.id) return lastCollision
  const buf = await window.ffxi.readDat(ffxiPath, zone.modelPath)
  let lines: ZoneLine[] = []
  try { lines = parseZoneLines(buf) } catch { /* a map without exits still draws */ }
  lastCollision = { zoneId: zone.id, col: parseZoneCollision(buf), lines, exits: zoneExits(zone.id, lines) }
  return lastCollision
}

/** What fitZoneMap drew: the map, its line-up with a game page (if any) and a note saying how. */
export interface FittedMap { map: ZoneMap; align: Alignment | null; alignNote: string; gameIndex: number; seeds: Seed[] }

/** Each search's own keys in the fit pool. */
let fitRun = 0

/**
 * Draws a zone's map in a style and lines it up with one of its game pages
 * (`want` first; the Maps tab's Draw). pages: the zone's own (loadMapPages),
 * [] for none. say: progress notes; cancelled: true once the answer is no
 * longer wanted, and the search then stops and returns null.
 */
export async function fitZoneMap(o: {
  ffxiPath: string
  zoneId: number
  pages: MapPage[]
  want: number
  style: MapStyle
  cached: ZoneCollision
  say: (note: string) => void
  cancelled: () => boolean
}): Promise<FittedMap | null> {
  const { ffxiPath, zoneId, pages, want, style, cached, say, cancelled } = o
  const col = cached.col
  if (!col) throw new Error('This zone has no collision data to draw from.')
  const token = `fit${++fitRun}`
  const seeds = walkableSeeds(zoneId, cached.lines, col)
  const route = ROUTE_MAP_ZONES.has(zoneId)
  const all = !route ? pages : []
  // The draw the fit is found from counts deep water as ground (the
  // game's plates paint rivers and harbours as land; mapMaker deepWater);
  // the page shown is drawn again without it.
  const fitKey = (i: number) => `${ffxiPath}|${zoneId}|${i}`
  // Line the grid up with the game's own map when the shapes fit
  // (lib/mapAlign); else the page keeps its own grid. The page being
  // viewed is tried first; if it doesn't fit, the zone's other pages, one
  // at a time with the window kept responsive (the map sweep, 2026-12-02:
  // 17 dungeons fit a later floor's page but not the first).
  let align: Alignment | null = null
  let alignNote = route ? "own grid (the game's map here is the route, not the deck)" : 'own grid (the game has no map for this zone)'
  const viewed = Math.min(want, Math.max(0, all.length - 1))
  const order = all.length ? [viewed, ...all.map((_, i) => i).filter(i => i !== viewed)] : []
  let game: MapPage | null = null, gameIndex = -1, bestFit = 0
  let part: { seeds: Seed[]; band?: [number, number] } | null = null
  let outpost: [number, number] | null = null
  let guards: [number, number][] | undefined
  // Pages lined up by hand (lib/handLineups, MapLineUp): the viewed
  // page's needs no search; another page's is used only when no page
  // fits by itself (a floor that fits stays on its own page).
  let hand: FitFound | undefined, handOther: FitFound | undefined, handMine = false, otherMine = false
  for (const i of order) {
    const got = await lineupFor(zoneId, all[i].path)
    if (!got) continue
    const f: FitFound = { align: handAlignment(all[i], got.lineup.s, got.lineup.ox, got.lineup.oy), gameIndex: i, part: null, bestFit: 1, outpost: null }
    if (i === viewed) { hand = f; handMine = got.mine; break }
    if (!handOther) { handOther = f; otherMine = got.mine }
  }
  if (cancelled()) return null
  const known = hand ?? (all.length ? fitCache.get(fitKey(viewed)) : undefined)
  // Drawn once to find the fit (clean: the fit is the same for every
  // style); a zone without a game page is drawn once, in its style.
  let map = known ? null : drawZoneMap(col, { style: all.length ? 'clean' : style, seeds, deepWater: all.length > 0 })
  if (known) {
    ({ align, gameIndex, part, bestFit, outpost } = known)
    game = gameIndex >= 0 ? all[gameIndex] : null
  }
  // The tries run on several cores (lib/fitPool), the answers taken in
  // the order a one-at-a-time search would: the viewed page, then the
  // best of the others.
  const pageKey = (i: number) => `${token}|page${i}`
  const whole = map
  const consider = async (a: Alignment | null | undefined, i: number) => {
    if (!a) return
    bestFit = Math.max(bestFit, a.fit)
    // Under the bar, but with a guard on the page's outpost dot: trusted.
    if (!a.ok) a = confirmByOutpost(a, all[i], guards ??= await guardSpots(ffxiPath, zoneId)) ?? a
    if (a.ok && (!align || a.fit > align.fit)) { align = a; game = all[i]; gameIndex = i }
  }
  // The zone's separate parts (zoneParts), drawn when first needed.
  let parts: ReturnType<typeof zoneParts> | null = null
  const drawnParts: (ZoneMap | null)[] = []
  const partMap = (k: number) => (drawnParts[k] ??= drawZoneMap(col, { style: 'clean', seeds: parts![k].seeds, band: parts![k].band, deepWater: true }))
  if (!known && whole && order.length) {
    const job = (i: number): FitJob => ({ mapKey: `${token}|whole`, map: () => whole, pageKey: pageKey(i), page: all[i] })
    // Every page at once: the viewed one is taken if it fits (it's the
    // one asked for), else the best of the others.
    if (order.length > 1) say(`Fitting the zone to its ${order.length} map pages…`)
    let finished = false
    const pass = fitJobs(order.map(job), {
      cancelled,
      progress: n => { if (order.length > 1) say(`Fitting the zone to its ${order.length} map pages (${n} done)…`) },
    }).then(r => { finished = true; return r })
    // Meanwhile, here, the parts are drawn, for if no page fits the whole
    // (with one page the fit is quick, and a part half drawn would hold it up).
    if (order.length > 1) parts = zoneParts(col, seeds)
    for (let k = 0; parts && k < parts.length && !finished && !cancelled(); k++) {
      await new Promise(r => setTimeout(r, 0))
      if (!finished) partMap(k)
    }
    const got = await pass
    if (cancelled()) return null
    for (let k = 0; k < order.length && !(k === 1 && align); k++) await consider(got[k], order[k])
  }
  // No page fits the whole zone: a zone whose parts don't join (the Gates,
  // Delkfutt's floors, Bibiki Bay's isle) or whose levels stand over each
  // other has each part on a page of its own, so each part is tried alone
  // (zoneParts), the viewed page first (the map sweep, 2026-12-04/05).
  if (!known && !align && all.length) {
    parts ??= zoneParts(col, seeds)
    // Page by page, each part on it; the first that fits, in that order.
    const jobs: (FitJob & { i: number; k: number })[] = []
    for (const i of order) for (let k = 0; k < parts.length; k++) jobs.push({
      i, k, mapKey: `${token}|part${k}`, pageKey: pageKey(i), page: all[i], opts: { standardOnly: true },
      map: () => partMap(k),
    })
    const n = parts.length
    const note = (d: number) => say(`No page fits the whole zone; trying its ${n} separate parts on each page (${d} of ${jobs.length} done)…`)
    note(0)
    await new Promise(r => setTimeout(r, 30))
    const fits = (a: Alignment) => a.ok && a.onDrawn >= PART_ON_DRAWN
    const got = await fitJobs(jobs, { cancelled, progress: note, stop: fits })
    if (cancelled()) return null
    const hit = got.findIndex(a => a && fits(a))
    if (hit >= 0) { align = got[hit]!; game = all[jobs[hit].i]; gameIndex = jobs[hit].i; part = parts[jobs[hit].k] }
  }
  // Still none: pages that draw only a piece of the zone (a few rooms of
  // Ruhotz Silvermines' mine, one area of an instance) are placed in the
  // whole drawing (mapAlign placePiece), the viewed page first. Drawn
  // again without deep water forced in (the map maker decides, as for a
  // zone with no page): the pages draw rooms, not sea floor.
  if (!known && !align && whole && all.length) {
    let dry: ZoneMap | null = null
    const jobs: FitJob[] = order.map(i => ({ mapKey: `${token}|dry`, map: () => (dry ??= drawZoneMap(col, { style: 'clean', seeds })), pageKey: pageKey(i), page: all[i], opts: { piece: true } }))
    const note = (d: number) => say(`No page fits the whole zone or a part; looking for the piece each page draws (${d} of ${jobs.length} done)…`)
    note(0)
    await new Promise(r => setTimeout(r, 30))
    const got = await fitJobs(jobs, { cancelled, progress: note })
    if (cancelled()) return null
    if (CENSUS) got.forEach((a, k) => a && ((window as unknown as { __pieceLog?: unknown[] }).__pieceLog ??= []).push({ zone: zoneId, page: all[order[k]].name, ok: a.ok, s: a.s, fit: +a.fit.toFixed(3), cover: +a.onDrawn.toFixed(2), lead: a.lead ? +a.lead.by.toFixed(2) : null, fill: a.fill !== undefined ? +a.fill.toFixed(2) : null }))
    // Each placed piece checked on the page as it will be drawn (pieceCover):
    // its ground must still be there (a little less is the finer drawing).
    for (let k = 0; k < got.length && !align; k++) {
      const a = got[k]
      if (!a?.ok) continue
      const framed = drawZoneMap(col, { style: 'clean', seeds, frame: a.frame })
      const pc = pieceCover(framed, all[order[k]], a)
      if (CENSUS) ((window as unknown as { __pieceLog?: unknown[] }).__pieceLog ??= []).push({ zone: zoneId, page: all[order[k]].name, s: a.s, fit: +a.fit.toFixed(3), cover: +a.onDrawn.toFixed(2), framed: +pc.toFixed(2), lead: a.lead ? +a.lead.by.toFixed(2) : null })
      if (pc >= PIECE_COVER * 0.8) { align = a; game = all[order[k]]; gameIndex = order[k] }
      await new Promise(r => setTimeout(r, 0))
    }
  }
  // Where the page marks an outpost, the guards there set the place
  // exactly: the outline only finds it to a square on the jungle pages.
  if (!known && align && game && !part && (align as Alignment).method !== 'piece') ({ align, shift: outpost } = await outpostFit(ffxiPath, zoneId, align, game))
  if (cancelled()) return null
  if (!known && all.length) {
    const found: FitFound = { align, gameIndex, part, bestFit, outpost }
    fitCache.set(fitKey(viewed), found)
    if (gameIndex >= 0) fitCache.set(fitKey(gameIndex), found)
  }
  if (!align && handOther) {
    ({ align, gameIndex } = handOther)
    game = all[gameIndex]
    handMine = otherMine
  }
  if (CENSUS) Object.assign(window, { __mapAlignRaw: align })
  if (align && game) {
    map = drawZoneMap(col, { style, seeds: part?.seeds ?? seeds, band: part?.band, frame: align.frame })
    // A page lined up by hand whose drawing lies mostly on ground nothing
    // known reaches (Ru'Hmet's small rooms, Cirdas [U]'s south-west cave,
    // the Remnants' and Alzadaal's entrance halls): its drawn rooms
    // count as walkable places too (pageSeeds), when that puts clearly
    // more of the page on ground. Every floor in the frame drew the
    // Remnants' neighbouring floors and a flat box round Hall of the Gods.
    let handCover = 0, everyFloor = false
    if (align.method === 'hand') {
      handCover = pieceCover(map, game, align)
      if (handCover < 0.4) {
        const ps = pageSeeds(drawZoneMap(col, { style: 'clean', frame: align.frame }), game, align)
        if (ps.length) {
          const more = drawZoneMap(col, { style, seeds: [...seeds, ...ps], frame: align.frame })
          const c = pieceCover(more, game, align)
          if (c >= handCover + 0.2) { map = more; handCover = c; everyFloor = true }
        }
      }
    }
    const which = all.length > 1 ? ` page ${pageLabel(game, gameIndex)}` : ''
    alignNote = align.method === 'hand'
      ? `grid lined up by hand with the game's map${which} (${handMine ? 'yours' : 'built in'}${everyFloor ? '; its rooms drawn from the page, as nothing known reaches them' : ''})`
      : align.method === 'piece'
      ? `grid matches the game's map${which} for the piece of the zone it draws (${Math.round(align.fit * 100)}% fit); for another piece, view its page and draw again`
      : part
      ? `grid matches the game's map${which} for the part of the zone it shows (${Math.round(align.fit * 100)}% fit); for another part, view its page and draw again`
      : `grid matches the game's map${which} (${align.method === 'land' ? 'land' : 'outlines'}, ${Math.round(align.fit * 100)}% fit${align.byOutpost ? '; under the bar, but its outpost guard stands on the outpost mark' : outpost ? '; placed by its outpost mark' : ''})`
  } else if (all.length) {
    map = drawZoneMap(col, { style, seeds })
    alignNote = `own grid (the game's map didn't fit${all.length > 1 ? ` any of its ${all.length} pages` : ''}: ${Math.round(bestFit * 100)}% at best)`
  }
  // (Always set by here; this keeps the type honest.)
  if (!map) map = drawZoneMap(col, { style, seeds })
  return { map, align, alignNote, gameIndex, seeds }
}
