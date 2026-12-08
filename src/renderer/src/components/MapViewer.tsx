import { useEffect, useMemo, useRef, useState } from 'react'
import { blockBytes, blockList, parseMinimapDat, parseZoneLines, type ZoneLine, parseTexturesFromDat, parseZoneCollision, parseZoneFile, type ParsedCollision, type ParsedZone } from '../lib/ffxi-dat'
import { renderZoneTopDown, texturedGround } from '../lib/mapTexture'
import { mergeRooms, roomFileIds } from '../lib/zoneRooms'
import { fileIdPath } from '../lib/fileTable'
import { drawZoneMap, seedIslands, seedLevels, seedShare, type MapStyle, type Seed, type ZoneMap } from '../lib/mapMaker'
import { composeMapPage, type MapPage as DrawnPage } from '../lib/mapPage'
import { blankParchment, parchmentFromImage, type Parchment } from '../lib/mapParchment'
import { fitJobs, type FitJob } from '../lib/fitPool'
import { alignToGameMap, confirmByOutpost, gameFootprint, gameLandMask, handAlignment, outpostDots, pageSeeds, placePiece, snapToOutpost, toGamePage, pieceCover, PIECE_COVER, type Alignment } from '../lib/mapAlign'
import { lineupFor } from '../lib/handLineups'
import MapLineUp from './MapLineUp'
import { applyInkEdits, drawEditOverlay, emptyEdits, parseEdits, type MarkerKind, type PageFrame } from '../lib/mapEdits'
import { MapEditOverlay, MapEditToolbar, useMapEdits, type EditTool } from './MapEditor'
import { npcMarks, npcNames, npcStations, sceneActors } from '../lib/npcStations'
import { exitsOnMap, zoneExits, type ZoneExit } from '../lib/zoneExits'
import { mobSpawns } from '../lib/mobSpawns'

/**
 * Places known to be walkable, for the map maker's reachable ground: NPC
 * posts, monster spawn areas and the zone's own exits (raw DAT x, y, z);
 * failing those, its doors and event points.
 * Exits reach the quiet paths no one stands on (Yhoator's way to Den of
 * Rancor, 2026-12-05).
 */
/** The least share of the floor stand-in seeds must reach (walkableSeeds). */
const MARKS_SHARE = 0.2
function walkableSeeds(zoneId: number, lines: { x: number; y: number; z: number }[], col: ParsedCollision): [number, number, number][] {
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
import { ZONES, type ZoneEntry } from '../lib/zoneList'

/**
 * The in-game area maps — the parchment plates the game shows when you open the
 * map, not the 3D geometry.
 *
 * Where they live was an open question; the answer was already in the zone
 * table. `zone-seed-data.csv` carries a `MAP_PATHS` column that nothing had ever
 * read, listing one DAT per page. Each holds a single 512x512 DXT3 texture
 * named `menumap m_<zone>_<page>` (or `ex4_datam_<zone>_<page>` for the
 * expansion maps), which the existing texture parser reads without changes.
 *
 * Zones with floors carry a page each: Castle Oztroja [S] lists thirteen.
 */

interface MapPage {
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
function describePage(name: string): { zoneId: number | null; pageNo: number | null } {
  const m = name.match(/_(\d+)_(\d+)\s*$/)
  if (!m) return { zoneId: null, pageNo: null }
  return { zoneId: Number(m[1]), pageNo: Number(m[2]) }
}

type LoadState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; pages: MapPage[] }
  | { status: 'error'; message: string }
  | { status: 'nomap' }

/**
 * Boats, barges and airships: the zone is the deck, and the game's page is
 * the route it sails (a sea chart or the airship's line across the map), so
 * there's no plan to line up with (the map sweep, 2026-12-03: these never fit).
 */
const ROUTE_MAP_ZONES = new Set([1, 3, 46, 47, 58, 59, 220, 221, 223, 224, 225, 226, 227, 228])

const CENSUS = new URLSearchParams(window.location.search).has('census')

/** The parts of a zone tried alone when no page fits it whole: the biggest few,
 * each at least this share of the zone's floor. */
const PART_MIN_AREA = 0.03
const PART_MAX = 10
/** A part's fit must also lie partly on the page's drawn shapes. The map
 * sweep (2026-12-04): the one wrong part fit (Den of Rancor, drawn twice too
 * big) had 0.27 of it there; the right ones 0.33 (Temple of Uggalepih, whose
 * rooms are drawn as hollow outlines) to 1. A thin margin. */
const PART_ON_DRAWN = 0.3

/**
 * The parts of a zone to try alone when no page fits it whole: its separate
 * floor islands (the biggest few), then, for a dungeon whose levels stand
 * over each other, each level (mapMaker seedLevels).
 */
function zoneParts(col: ParsedCollision, seeds: Seed[]): { seeds: Seed[]; band?: [number, number] }[] {
  const groups = seedIslands(col, seeds, true)
  const total = groups.reduce((s, g) => s + g.area, 0)
  const islands = groups.length < 2 ? [] : groups.filter(g => g.area >= total * PART_MIN_AREA).slice(0, PART_MAX)
  const levels = seedLevels(seeds)
  return [...islands.map(g => ({ seeds: g.seeds })), ...(levels.length > 1 ? levels : [])]
}

/**
 * The map sweep (census only, 2026-12-02): one zone drawn and lined up with
 * each of its game pages, without the UI, and the numbers that say whether it
 * worked. With thumb, a picture of the chosen page with our walkable ground
 * laid over it (red), for looking at the doubtful ones.
 */
/** Census: a game page with a drawn map's walkable ground laid over it (red). */
function overlay(map: ZoneMap, page: { width: number; height: number; rgba: Uint8ClampedArray }, a: Alignment, foot: Uint8Array, seeds: [number, number, number][]) {
  const W = page.width, H = page.height
  const at = (x: number, z: number) => {
    const px = Math.floor(map.pad + (x - map.bounds.minX) * map.scale), py = Math.floor(map.pad + (map.bounds.maxZ - z) * map.scale)
    return px < 0 || py < 0 || px >= map.width || py >= map.height ? -1 : py * map.width + px
  }
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H
  const g = cv.getContext('2d')!
  const img = g.createImageData(W, H)
  for (let gy = 0; gy < H; gy++) for (let gx = 0; gx < W; gx++) {
    const o = (gy * W + gx) * 4
    const x = (gx + 0.5 - a.ox) / a.s, z = (a.oy - gy - 0.5) / a.s
    const i = at(x, z)
    const r = page.rgba[o], gg = page.rgba[o + 1], b = page.rgba[o + 2]
    if (i >= 0 && map.reach[i]) { img.data[o] = r * 0.45 + 140; img.data[o + 1] = gg * 0.45; img.data[o + 2] = b * 0.45 }
    else if (foot[gy * W + gx]) { img.data[o] = r * 0.7; img.data[o + 1] = gg * 0.8; img.data[o + 2] = b * 0.7 + 70 }
    else { img.data[o] = r; img.data[o + 1] = gg; img.data[o + 2] = b }
    img.data[o + 3] = 255
  }
  g.putImageData(img, 0, 0)
  g.fillStyle = '#0c0'
  for (const [x, , z] of seeds) { const [px, py] = toGamePage(a, x, z); g.fillRect(px - 1, py - 1, 2, 2) }
  return cv.toDataURL('image/png')
}

async function mapSweep(ffxiPath: string, zoneId: number, thumb = false, npcs: [string, string][] = []) {
  const zone = ZONES.find(z => z.id === zoneId)
  if (!zone) return { id: zoneId, status: 'nozone' }
  const t0 = performance.now()
  let col: ParsedCollision | null = null
  let lines: ZoneLine[] = []
  try {
    const buf = await window.ffxi.readDat(ffxiPath, zone.modelPath)
    col = parseZoneCollision(buf)
    try { lines = parseZoneLines(buf) } catch { /* no exits */ }
  } catch (e) { return { id: zoneId, name: zone.name, status: 'readerror', error: String(e) } }
  if (!col) return { id: zoneId, name: zone.name, status: 'nocol' }
  const seeds = walkableSeeds(zone.id, lines, col)
  let map: ZoneMap
  try { map = drawZoneMap(col, { style: 'clean', seeds, deepWater: true }) } catch (e) { return { id: zoneId, name: zone.name, status: 'drawerror', error: String(e) } }
  const tDraw = performance.now() - t0
  const at = (x: number, z: number) => {
    const px = Math.floor(map.pad + (x - map.bounds.minX) * map.scale), py = Math.floor(map.pad + (map.bounds.maxZ - z) * map.scale)
    return px < 0 || py < 0 || px >= map.width || py >= map.height ? -1 : py * map.width + px
  }
  let seedsIn = 0, seedsOn = 0
  for (const [x, , z] of seeds) { const i = at(x, z); if (i >= 0) { seedsIn++; if (map.reach[i]) seedsOn++ } }
  let reachPx = 0
  for (let i = 0; i < map.reach.length; i++) reachPx += map.reach[i]
  const pages: { name: string; pageNo: number | null; width: number; height: number; rgba: Uint8ClampedArray }[] = []
  const pageErrors: string[] = []
  const otherPages: string[] = []
  for (const path of zone.mapPaths) {
    try {
      const parsed = parseMinimapDat(await window.ffxi.readDat(ffxiPath, path))
      if (!parsed) { pageErrors.push(path + ': no map block'); continue }
      const d = describePage(parsed.name)
      if (d.zoneId !== null && d.zoneId !== zone.id) { otherPages.push(parsed.name); continue }
      pages.push({ name: parsed.name, pageNo: d.pageNo, width: parsed.texture.width, height: parsed.texture.height, rgba: new Uint8ClampedArray(parsed.texture.rgba) })
    } catch (e) { pageErrors.push(path + ': ' + String(e)) }
  }
  pages.sort((a, b) => (a.pageNo ?? 0) - (b.pageNo ?? 0))
  const used = pages.find(p => p.pageNo === 0) ?? pages[0] ?? null
  const fits = pages.slice(0, 24).map(p => {
    const a = alignToGameMap(map, p)
    // NPCs and monster spots on the game's painted land (an independent check of the fit).
    let onLand = 0, inPage = 0, inFoot = 0
    const foot = gameFootprint(p)
    if (a) {
      const land = gameLandMask(p)
      for (const [x, , z] of seeds) {
        const [gx, gy] = toGamePage(a, x, z)
        const ix = Math.floor(gx), iy = Math.floor(gy)
        if (ix < 0 || iy < 0 || ix >= p.width || iy >= p.height) continue
        inPage++
        if (land[iy * p.width + ix]) onLand++
        if (foot[iy * p.width + ix]) inFoot++
      }
    }
    return { page: p.name, pageNo: p.pageNo, ok: a?.ok ?? false, fit: a ? +a.fit.toFixed(3) : 0, method: a?.method ?? null, s: a ? +a.s.toFixed(4) : 0, snapped: a?.snapped ?? false, onDrawn: a ? +a.onDrawn.toFixed(2) : 0, onRose: a ? +a.onRose.toFixed(2) : 0, gridFound: a?.grid.found ?? false, seedsInPage: inPage, seedsOnLand: onLand, seedsInFoot: inFoot, a, foot }
  })
  // When no page fits the whole zone, each of its parts (zoneParts) on its own
  // against each page, judged as Draw judges them.
  let islands: { seeds: number; band?: [number, number]; image?: string; fits: { page: string; ok: boolean; fit: number; s: number; onDrawn: number; onRose: number }[] }[] | undefined
  if (!fits.some(f => f.ok) && pages.length) {
    islands = []
    for (const g of zoneParts(col, seeds)) {
      let m: ZoneMap
      try { m = drawZoneMap(col, { style: 'clean', seeds: g.seeds, band: g.band, deepWater: true }) } catch { continue }
      const tries = pages.slice(0, 24).map(p => ({ p, a: alignToGameMap(m, p, { standardOnly: true }) }))
      const okBest = tries.filter(t => t.a?.ok && t.a.onDrawn >= PART_ON_DRAWN).sort((x, y) => y.a!.fit - x.a!.fit)[0]
      islands.push({
        seeds: g.seeds.length, band: g.band,
        fits: tries.map(({ p, a }) => ({ page: p.name, ok: (a?.ok ?? false) && a!.onDrawn >= PART_ON_DRAWN, fit: a ? +a.fit.toFixed(3) : 0, s: a ? +a.s.toFixed(3) : 0, onDrawn: a ? +a.onDrawn.toFixed(2) : 0, onRose: a ? +a.onRose.toFixed(2) : 0 })),
        image: thumb && okBest ? overlay(m, okBest.p, okBest.a!, gameFootprint(okBest.p), g.seeds) : undefined,
      })
      await new Promise(r => setTimeout(r, 0))
    }
  }
  const usedFit = used ? fits.find(f => f.page === used.name) ?? null : null
  // Grid squares of named NPCs against the ones a wiki gives ([name, "G-8"]).
  let npcCheck: { name: string; wiki: string; ours: string | null; off: number | null; at?: number[] }[] | undefined
  if (npcs.length && usedFit?.a) {
    const a = usedFit.a
    const names = await npcNames(ffxiPath, zone.id)
    const key = (n: string) => n.toLowerCase().replace(/[^a-z]/g, '')
    const byName = new Map<string, [number, number]>()
    for (const st of npcStations(zone.id)) { const n = names.get(st[0]); if (n && !byName.has(key(n))) byName.set(key(n), [st[1], st[3]]) }
    npcCheck = npcs.map(([name, wiki]) => {
      const p = byName.get(key(name))
      if (!p) return { name, wiki, ours: null, off: null }
      const [gx, gy] = toGamePage(a, p[0], p[1])
      const c = Math.floor((gx - a.grid.x0) / a.grid.cell), r = Math.floor((gy - a.grid.y0) / a.grid.cell)
      const ours = String.fromCharCode(65 + c) + '-' + (r + 1)
      const m = wiki.match(/([A-O])-(\d+)/)
      const off = m ? Math.max(Math.abs(m[1].charCodeAt(0) - 65 - c), Math.abs(Number(m[2]) - 1 - r)) : null
      return { name, wiki, ours, off, at: [+gx.toFixed(1), +gy.toFixed(1)] }
    })
  }
  // Census (window.__outpost): the page's outpost dots and the conquest guards at the fit.
  let outpost: unknown
  if ((window as unknown as { __outpost?: boolean }).__outpost && usedFit?.a && used) {
    const a = usedFit.a, names = await npcNames(ffxiPath, zone.id)
    const guards = npcStations(zone.id).map(st => ({ n: names.get(st[0]) ?? '', p: toGamePage(a, st[1], st[3]) })).filter(q => GUARD.test(q.n)).map(q => [q.n, +q.p[0].toFixed(1), +q.p[1].toFixed(1)])
    outpost = { method: usedFit.method, ok: usedFit.ok, dots: outpostDots(used).map(d => d.map(v => +v.toFixed(1))), guards }
  }
  let image: string | undefined
  // The picture shows the page that fits best (page 1 when none has a fit).
  const shownFit = fits.filter(f => f.a).reduce<typeof fits[number] | null>((p, q) => (!p || q.fit > p.fit ? q : p), null)
  const shown = shownFit ? pages.find(p => p.name === shownFit.page) ?? null : null
  if (thumb && shown && shownFit?.a) image = overlay(map, shown, shownFit.a, shownFit.foot, seeds)
  return {
    id: zone.id, name: zone.name, status: 'ok', ms: Math.round(performance.now() - t0), drawMs: Math.round(tDraw),
    triangles: map.triangles, floors: map.floors, plants: map.plants, size: [map.width, map.height], scale: +map.scale.toFixed(3),
    reachable: +map.reachable.toFixed(3), reachPx, seeds: seeds.length, seedsIn, seedsOn,
    pageCount: pages.length, mapPaths: zone.mapPaths.length, pageErrors, otherPages, routeMap: ROUTE_MAP_ZONES.has(zone.id),
    used: usedFit ? { ...usedFit, a: undefined, foot: undefined } : null,
    best: fits.length ? (({ a: _a, foot: _f, ...f }) => f)(fits.reduce((p, q) => (q.fit > p.fit ? q : p))) : null,
    fits: fits.map(({ a: _a, foot: _f, ...f }) => f),
    image, npcCheck, islands, outpost,
  }
}
/** Census: a zone drawn as the page is (deep water left out unless it's the floor). */
async function mapReach(ffxiPath: string, zoneId: number) {
  const zone = ZONES.find(z => z.id === zoneId)
  if (!zone) return null
  const col = parseZoneCollision(await window.ffxi.readDat(ffxiPath, zone.modelPath))
  if (!col) return { id: zoneId, name: zone.name, nocol: true }
  const m = drawZoneMap(col, { style: 'clean', seeds: walkableSeeds(zone.id, [], col), maxSize: 768 })
  return { id: zoneId, name: zone.name, reachable: +m.reachable.toFixed(3), deepWater: m.deepWater }
}
/**
 * Census: the hand line-ups of a zone (lib/handLineups) checked against
 * their pages, on every floor of the zone: placePiece's score at the hand's
 * place and the best within 12 px and 4% round it.
 */
async function checkHand(ffxiPath: string, zoneId: number) {
  const zone = ZONES.find(z => z.id === zoneId)
  if (!zone) return []
  const col = parseZoneCollision(await window.ffxi.readDat(ffxiPath, zone.modelPath))
  if (!col) return []
  const all = drawZoneMap(col, { style: 'clean' })
  const rows: unknown[] = []
  for (const path of zone.mapPaths) {
    const got = await lineupFor(zone.id, path)
    if (!got) continue
    const parsed = parseMinimapDat(await window.ffxi.readDat(ffxiPath, path))
    if (!parsed) continue
    const page = { width: parsed.texture.width, height: parsed.texture.height, rgba: new Uint8ClampedArray(parsed.texture.rgba) }
    const l = got.lineup
    const a = placePiece(all, page, l)
    const pc = pieceCover(all, page, handAlignment(page, l.s, l.ox, l.oy))
    rows.push(a ? {
      path, cover: +pc.toFixed(2), hand: +(a.lead!.fit).toFixed(3), best: +a.fit.toFixed(3), gain: +a.lead!.by.toFixed(2),
      dx: +(a.ox - l.ox).toFixed(1), dy: +(a.oy - l.oy).toFixed(1), ds: +(a.s / l.s).toFixed(3), to: { s: a.s, ox: a.ox, oy: a.oy },
    } : { path, cover: +pc.toFixed(2), none: true })
    await new Promise(r => setTimeout(r, 0))
  }
  return rows
}

if (CENSUS) Object.assign(window, { __checkHand: checkHand, __blockBytes: async (root: string, path: string, t: number) => blockBytes(await window.ffxi.readDat(root, path), t), __blocks: async (root: string, path: string) => blockList(await window.ffxi.readDat(root, path)), __mapReach: mapReach, __mapSweep: mapSweep, __mapZones: () => ZONES.map(z => [z.id, z.name, z.mapPaths.length, z.mapPaths]) })

/**
 * The game's blank parchment for "Draw: parchment" (lib/mapParchment), built
 * once a session from the first page of every zone in the player's install.
 */
let sheetCache: { ffxiPath: string; sheet: Parchment | null } | null = null
async function gameSheet(ffxiPath: string): Promise<Parchment | null> {
  if (sheetCache?.ffxiPath === ffxiPath) return sheetCache.sheet
  const pages: { width: number; height: number; rgba: Uint8ClampedArray }[] = []
  const seen = new Set<string>()
  for (const z of ZONES) {
    const path = z.mapPaths[0]
    if (!path || seen.has(path)) continue
    seen.add(path)
    try {
      const p = parseMinimapDat(await window.ffxi.readDat(ffxiPath, path))
      if (p) pages.push({ width: p.texture.width, height: p.texture.height, rgba: new Uint8ClampedArray(p.texture.rgba) })
    } catch { /* a page that won't read is left out */ }
  }
  await new Promise(r => setTimeout(r, 30))
  const sheet = blankParchment(pages)
  sheetCache = { ffxiPath, sheet }
  return sheet
}

/**
 * The player's own parchment picture, if they chose one (main process
 * parchment:*; 2026-12-05, Ryan): read once a session. sheet is null when
 * the remembered file can't be read; undefined until asked.
 */
let ownSheetCache: { name: string; sheet: Parchment | null } | null | undefined
async function ownSheet(): Promise<{ name: string; sheet: Parchment | null } | null> {
  if (ownSheetCache !== undefined) return ownSheetCache
  const got = await window.ffxi.getParchment()
  let sheet: Parchment | null = null
  if (got?.bytes) { try { sheet = await parchmentFromImage(got.bytes) } catch { /* not a picture */ } }
  ownSheetCache = got ? { name: got.name, sheet } : null
  return ownSheetCache
}

/**
 * What lining a zone up with its game pages found, kept for the session by
 * zone and the page viewed when Draw was pressed (and the page it moved to):
 * drawing the zone again, in another style or after a look elsewhere, skips
 * the search (over a minute for some zones). The fit is found on the clean
 * style's draw, so it is the same for every style.
 */
type FitFound = { align: Alignment | null; gameIndex: number; part: { seeds: Seed[]; band?: [number, number] } | null; bestFit: number; outpost: [number, number] | null }
/** The conquest guards' names (", R.K." San d'Oria, ", I.M." Bastok, ", W.W." Windurst). */
const GUARD = /, (R\.K|I\.M|W\.W)\.$/

/** Where a zone's conquest guards stand, world (x, z); none if its NPC names won't read. */
async function guardSpots(ffxiPath: string, zoneId: number): Promise<[number, number][]> {
  let names: Map<number, string>
  try { names = await npcNames(ffxiPath, zoneId) } catch { return [] }
  return npcStations(zoneId).filter(st => GUARD.test(names.get(st[0]) ?? '')).map(st => [st[1], st[3]] as [number, number])
}

/** A whole-zone fit moved onto the page's outpost dot by the guards there (snapToOutpost); the fit as it was when there's none. */
async function outpostFit(ffxiPath: string, zoneId: number, a: Alignment, page: MapPage): Promise<{ align: Alignment; shift: [number, number] | null }> {
  const guards = await guardSpots(ffxiPath, zoneId)
  const snap = guards.length ? snapToOutpost(a, page, guards) : null
  return snap ?? { align: a, shift: null }
}
const fitCache = new Map<string, FitFound>()
const NO_EXITS: ZoneExit[] = []

/** Fit scales to the viewport; the fixed steps are for reading fine labels. */
type Zoom = 'fit' | 1 | 2

/** The map maker's plan of the zone (lib/mapMaker), drawn on request. */
type Drawn =
  | { status: 'idle' }
  | { status: 'drawing'; note?: string }
  | { status: 'ready'; map: ZoneMap; style: MapStyle; align: Alignment | null; alignNote: string; sheet?: Parchment | null; exits: ZoneExit[] }
  | { status: 'error'; message: string }

export default function MapViewer({
  ffxiPath, zone, uiHidden,
}: {
  ffxiPath: string
  zone: ZoneEntry | null
  uiHidden: boolean
}) {
  const [load, setLoad] = useState<LoadState>({ status: 'idle' })
  const [page, setPage] = useState(0)
  const [zoom, setZoom] = useState<Zoom>('fit')
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [canvasEl, setCanvasEl] = useState<HTMLCanvasElement | null>(null)
  // The edit layer (stage 3): the zone's own labels, markers, routes and ink.
  const { edits, update, undo } = useMapEdits(zone?.id ?? null)
  const [tool, setTool] = useState<EditTool>('select')
  const [kind, setKind] = useState<MarkerKind>('note')
  const [selected, setSelected] = useState<string | null>(null)
  const [composed, setComposed] = useState<DrawnPage | null>(null)
  const [drawn, setDrawn] = useState<Drawn>({ status: 'idle' })
  const [showDrawn, setShowDrawn] = useState(false)
  const [style, setStyle] = useState<MapStyle>('clean')
  const [showExits, setShowExits] = useState(true)
  // "Line up by hand" (MapLineUp): the whole zone drawn clean for it, while open.
  const [lining, setLining] = useState<{ map: ZoneMap; start: number; current: { s: number; ox: number; oy: number } | null } | 'preparing' | null>(null)
  // The zone's collision, read once a zone: restyling redraws from it.
  const collision = useRef<{ zoneId: number; col: ParsedCollision | null; lines: ZoneLine[]; exits: ZoneExit[] } | null>(null)
  // The zone's visible model, read once a zone for the textured style.
  const model = useRef<{ zoneId: number; zone: ParsedZone } | null>(null)
  // Bumped by each draw and zone change: a draw still trying pages stops when it's stale.
  const drawToken = useRef(0)
  // The player's own parchment picture: its file name, and whether it reads.
  const [own, setOwn] = useState<{ name: string; ok: boolean } | null>(null)
  // Set while the game's sheet is rebuilt for a page on show (it takes a while once a session).
  const [sheetBusy, setSheetBusy] = useState(false)
  useEffect(() => { ownSheet().then(o => setOwn(o ? { name: o.name, ok: !!o.sheet } : null)) }, [])
  /** A parchment page on show takes the new sheet without drawing again. */
  const resheet = (sheet: Parchment | null) =>
    setDrawn(d => (d.status === 'ready' && d.style === 'parchment' ? { ...d, sheet } : d))
  const pickOwnSheet = async () => {
    const got = await window.ffxi.pickParchment()
    if (!got) return
    let sheet: Parchment | null = null
    if (got.bytes) { try { sheet = await parchmentFromImage(got.bytes) } catch { /* not a picture */ } }
    if (!sheet) { setOwn({ name: got.name, ok: false }); return }
    ownSheetCache = { name: got.name, sheet }
    setOwn({ name: got.name, ok: true })
    resheet(sheet)
  }
  const clearOwnSheet = async () => {
    await window.ffxi.clearParchment()
    ownSheetCache = null
    setOwn(null)
    if (drawn.status === 'ready' && drawn.style === 'parchment') {
      setSheetBusy(true)
      try { resheet(await gameSheet(ffxiPath)) } finally { setSheetBusy(false) }
    }
  }

  useEffect(() => {
    drawToken.current++
    setDrawn({ status: 'idle' })
    setShowDrawn(false)
    setLining(null)
  }, [zone])

  /** Draws the plan from the zone's collision (lib/mapMaker). */
  const draw = async (st: MapStyle, want?: number) => {
    if (!zone) return
    const token = ++drawToken.current
    setStyle(st)
    setShowDrawn(true)
    setDrawn({ status: 'drawing' })
    try {
      let cached = collision.current?.zoneId === zone.id ? collision.current : undefined
      if (!cached) {
        const buf = await window.ffxi.readDat(ffxiPath, zone.modelPath)
        let lines: ZoneLine[] = []
        try { lines = parseZoneLines(buf) } catch { /* a map without exits still draws */ }
        cached = { zoneId: zone.id, col: parseZoneCollision(buf), lines, exits: zoneExits(zone.id, lines) }
        collision.current = cached
      }
      const col = cached.col
      if (!col) throw new Error('This zone has no collision data to draw from.')
      // Let the "Drawing" state paint before the work blocks the thread.
      await new Promise(r => setTimeout(r, 30))
      const seeds = walkableSeeds(zone.id, cached.lines, col)
      const route = ROUTE_MAP_ZONES.has(zone.id)
      const all = load.status === 'ready' && !route ? load.pages : []
      // The draw the fit is found from counts deep water as ground (the
      // game's plates paint rivers and harbours as land; mapMaker deepWater);
      // the page shown is drawn again without it.
      const fitKey = (i: number) => `${ffxiPath}|${zone.id}|${i}`
      // Line the grid up with the game's own map when the shapes fit
      // (lib/mapAlign); else the page keeps its own grid. The page being
      // viewed is tried first; if it doesn't fit, the zone's other pages, one
      // at a time with the window kept responsive (the map sweep, 2026-12-02:
      // 17 dungeons fit a later floor's page but not the first).
      let align: Alignment | null = null
      let alignNote = route ? "own grid (the game's map here is the route, not the deck)" : 'own grid (the game has no map for this zone)'
      const viewed = Math.min(want ?? page, Math.max(0, all.length - 1))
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
        const got = await lineupFor(zone.id, all[i].path)
        if (!got) continue
        const f: FitFound = { align: handAlignment(all[i], got.lineup.s, got.lineup.ox, got.lineup.oy), gameIndex: i, part: null, bestFit: 1, outpost: null }
        if (i === viewed) { hand = f; handMine = got.mine; break }
        if (!handOther) { handOther = f; otherMine = got.mine }
      }
      if (token !== drawToken.current) return
      const known = hand ?? (all.length ? fitCache.get(fitKey(viewed)) : undefined)
      // Drawn once to find the fit (clean: the fit is the same for every
      // style); a zone without a game page is drawn once, in its style.
      let map = known ? null : drawZoneMap(col, { style: all.length ? 'clean' : st, seeds, deepWater: all.length > 0 })
      if (known) {
        ({ align, gameIndex, part, bestFit, outpost } = known)
        game = gameIndex >= 0 ? all[gameIndex] : null
      }
      // The tries run on several cores (lib/fitPool), the answers taken in
      // the order a one-at-a-time search would: the viewed page, then the
      // best of the others.
      const cancelled = () => token !== drawToken.current
      const pageKey = (i: number) => `${token}|page${i}`
      const whole = map
      const consider = async (a: Alignment | null | undefined, i: number) => {
        if (!a) return
        bestFit = Math.max(bestFit, a.fit)
        // Under the bar, but with a guard on the page's outpost dot: trusted.
        if (!a.ok) a = confirmByOutpost(a, all[i], guards ??= await guardSpots(ffxiPath, zone.id)) ?? a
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
        if (order.length > 1) setDrawn({ status: 'drawing', note: `Fitting the zone to its ${order.length} map pages…` })
        let finished = false
        const pass = fitJobs(order.map(job), {
          cancelled,
          progress: n => { if (order.length > 1) setDrawn({ status: 'drawing', note: `Fitting the zone to its ${order.length} map pages (${n} done)…` }) },
        }).then(r => { finished = true; return r })
        // Meanwhile, here, the parts are drawn, for if no page fits the whole
        // (with one page the fit is quick, and a part half drawn would hold it up).
        if (order.length > 1) parts = zoneParts(col, seeds)
        for (let k = 0; parts && k < parts.length && !finished && !cancelled(); k++) {
          await new Promise(r => setTimeout(r, 0))
          if (!finished) partMap(k)
        }
        const got = await pass
        if (cancelled()) return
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
        const note = (d: number) => setDrawn({ status: 'drawing', note: `No page fits the whole zone; trying its ${n} separate parts on each page (${d} of ${jobs.length} done)…` })
        note(0)
        await new Promise(r => setTimeout(r, 30))
        const fits = (a: Alignment) => a.ok && a.onDrawn >= PART_ON_DRAWN
        const got = await fitJobs(jobs, { cancelled, progress: note, stop: fits })
        if (cancelled()) return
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
        const note = (d: number) => setDrawn({ status: 'drawing', note: `No page fits the whole zone or a part; looking for the piece each page draws (${d} of ${jobs.length} done)…` })
        note(0)
        await new Promise(r => setTimeout(r, 30))
        const got = await fitJobs(jobs, { cancelled, progress: note })
        if (cancelled()) return
        if (CENSUS) got.forEach((a, k) => a && ((window as unknown as { __pieceLog?: unknown[] }).__pieceLog ??= []).push({ zone: zone.id, page: all[order[k]].name, ok: a.ok, s: a.s, fit: +a.fit.toFixed(3), cover: +a.onDrawn.toFixed(2), lead: a.lead ? +a.lead.by.toFixed(2) : null, fill: a.fill !== undefined ? +a.fill.toFixed(2) : null }))
        // Each placed piece checked on the page as it will be drawn (pieceCover):
        // its ground must still be there (a little less is the finer drawing).
        for (let k = 0; k < got.length && !align; k++) {
          const a = got[k]
          if (!a?.ok) continue
          const framed = drawZoneMap(col, { style: 'clean', seeds, frame: a.frame })
          const pc = pieceCover(framed, all[order[k]], a)
          if (CENSUS) ((window as unknown as { __pieceLog?: unknown[] }).__pieceLog ??= []).push({ zone: zone.id, page: all[order[k]].name, s: a.s, fit: +a.fit.toFixed(3), cover: +a.onDrawn.toFixed(2), framed: +pc.toFixed(2), lead: a.lead ? +a.lead.by.toFixed(2) : null })
          if (pc >= PIECE_COVER * 0.8) { align = a; game = all[order[k]]; gameIndex = order[k] }
          await new Promise(r => setTimeout(r, 0))
        }
      }
      // Where the page marks an outpost, the guards there set the place
      // exactly: the outline only finds it to a square on the jungle pages.
      if (!known && align && game && !part && (align as Alignment).method !== 'piece') ({ align, shift: outpost } = await outpostFit(ffxiPath, zone.id, align, game))
      if (token !== drawToken.current) return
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
        map = drawZoneMap(col, { style: st, seeds: part?.seeds ?? seeds, band: part?.band, frame: align.frame })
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
              const more = drawZoneMap(col, { style: st, seeds: [...seeds, ...ps], frame: align.frame })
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
        if (gameIndex !== viewed) setPage(gameIndex)
      } else if (all.length) {
        map = drawZoneMap(col, { style: st, seeds })
        alignNote = `own grid (the game's map didn't fit${all.length > 1 ? ` any of its ${all.length} pages` : ''}: ${Math.round(bestFit * 100)}% at best)`
      }
      // (Always set by here; this keeps the type honest.)
      if (!map) map = drawZoneMap(col, { style: st, seeds })
      let sheet: Parchment | null = null
      if (st === 'parchment') {
        // The game's sheet is square: a map on its own grid is drawn square
        // too, round its middle, so the sheet isn't stretched.
        if (!align && map.width !== map.height) {
          const b = map.bounds, pad = map.pad / map.scale
          const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2
          const half = Math.max(b.maxX - b.minX, b.maxZ - b.minZ) / 2 + pad
          map = drawZoneMap(col, { style: st, seeds, frame: { minX: cx - half, maxX: cx + half, minZ: cz - half, maxZ: cz + half } })
        }
        sheet = (await ownSheet())?.sheet ?? null
        if (!sheet && sheetCache?.ffxiPath !== ffxiPath) {
          setDrawn({ status: 'drawing', note: "Rebuilding the game's blank parchment from your map pages (once a session)…" })
          await new Promise(r => setTimeout(r, 30))
          if (token !== drawToken.current) return
        }
        sheet ??= await gameSheet(ffxiPath)
      }
      if (st === 'textured') {
        // The zone's own ground art from above (lib/mapTexture). Its model is
        // read once a zone, with the companion texture file some zones keep.
        setDrawn({ status: 'drawing', note: "Painting the ground from the zone's textures…" })
        await new Promise(r => setTimeout(r, 30))
        if (token !== drawToken.current) return
        if (model.current?.zoneId !== zone.id) {
          let extra: ReturnType<typeof parseTexturesFromDat> | undefined
          const texPath = zone.modelPath.replace(/(\d+)\.DAT$/i, (_m, n) => `${Number(n) + 1}.DAT`)
          if (texPath !== zone.modelPath && await window.ffxi.fileExists(ffxiPath, texPath)) {
            try { extra = parseTexturesFromDat(await window.ffxi.readDat(ffxiPath, texPath)) } catch { /* optional */ }
          }
          const parsed = parseZoneFile(await window.ffxi.readDat(ffxiPath, zone.modelPath), undefined, extra)
          // A town's shop and house interiors are files of their own (lib/zoneRooms),
          // merged as the Zones tab does; ?norooms=1 leaves them out, to compare.
          const roomIds = new URLSearchParams(window.location.search).has('norooms') ? [] : roomFileIds(zone.id)
          const rooms: ParsedZone[] = []
          for (const id of roomIds) {
            try {
              const rel = await fileIdPath(ffxiPath, id)
              if (rel) rooms.push(parseZoneFile(await window.ffxi.readDat(ffxiPath, rel)))
            } catch { /* a room that won't read is left out */ }
          }
          if (rooms.length) mergeRooms(parsed, rooms)
          model.current = { zoneId: zone.id, zone: parsed }
        }
        const art = renderZoneTopDown(model.current.zone, map)
        if (CENSUS) Object.assign(window, { __mapArt: art })
        map = texturedGround(map, art)
      }
      if (token !== drawToken.current) return
      if (CENSUS) Object.assign(window, { __mapAlign: { align, map, game, land: game ? gameLandMask(game) : null, col, seeds } })
      setDrawn({ status: 'ready', map, style: st, align, alignNote, sheet, exits: exitsOnMap(map, cached.exits) })
    } catch (err) {
      setDrawn({ status: 'error', message: err instanceof Error ? err.message : String(err) })
    }
  }

  /** Opens "Line up by hand" on the page shown: the whole zone drawn clean, unframed, to move over it. */
  const startLining = async () => {
    const cached = collision.current
    if (!zone || drawn.status !== 'ready' || !cached?.col || cached.zoneId !== zone.id) return
    setLining('preparing')
    await new Promise(r => setTimeout(r, 30))
    const map = drawZoneMap(cached.col, { style: 'clean', seeds: walkableSeeds(zone.id, cached.lines, cached.col) })
    const a = drawn.align
    setLining({ map, start: page, current: a ? { s: a.s, ox: a.ox, oy: a.oy } : null })
  }

  useEffect(() => {
    if (!zone) { setLoad({ status: 'idle' }); return }
    let cancelled = false
    setPage(0)
    // Arenas, Cloisters, Abyssea, Dynamis, most of Adoulin: no page listed
    // (the few the game has are "Dummy Map" / "NO MAP" plates, left out).
    if (zone.mapPaths.length === 0) { setLoad({ status: 'nomap' }); return }
    setLoad({ status: 'loading' })

    ;(async () => {
      const pages: MapPage[] = []
      const failures: string[] = []
      for (const path of zone.mapPaths) {
        try {
          const buf = await window.ffxi.readDat(ffxiPath, path)
          const parsed = parseMinimapDat(buf)
          if (!parsed) {
            failures.push(`${path}: no map block`)
            continue
          }
          const { name, texture } = parsed
          pages.push({
            name,
            path,
            width: texture.width,
            height: texture.height,
            format: texture.format,
            rgba: new Uint8ClampedArray(texture.rgba),
            ...describePage(name),
          })
        } catch (err) {
          // One unreadable page should not cost the rest of the zone's maps.
          failures.push(`${path}: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
      if (cancelled) return
      if (pages.length === 0) {
        setLoad({
          status: 'error',
          message: failures.length
            ? failures.join('\n')
            : 'The listed map files hold no readable image.',
        })
        return
      }
      // Keep only this zone's own pages. A row lists its counterpart's maps too,
      // and that zone has its own row — so without this, every [S] zone and its
      // present-day twin would each show both sets. Falls back to everything if
      // nothing matches, rather than showing an empty viewer.
      const mine = pages.filter(p => p.zoneId === zone.id)
      const shown = mine.length > 0 ? mine : pages
      // Real map numbers, in order: Castle Oztroja runs 1, 2, 4, 15.
      shown.sort((a, b) => (a.pageNo ?? 0) - (b.pageNo ?? 0) || a.name.localeCompare(b.name))
      setLoad({ status: 'ready', pages: shown })
    })()

    return () => { cancelled = true }
  }, [ffxiPath, zone])

  // The page: the drawn map with its ink fixes, composed again when they change.
  useEffect(() => {
    if (drawn.status !== 'ready' || !zone) { setComposed(null); return }
    const t = window.setTimeout(() => setComposed(composeMapPage(applyInkEdits(drawn.map, edits), { style: drawn.style, title: zone.name, sheet: drawn.sheet })), 0)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawn, edits.ink, zone])

  const gamePage = load.status === 'ready' ? load.pages[Math.min(page, load.pages.length - 1)] : null
  const drawnMap = showDrawn && drawn.status === 'ready' ? drawn.map : null
  // What the canvas shows: the drawn plan, or the game's page.
  const drawnPage = showDrawn && drawn.status === 'ready' ? composed : null
  const frame: PageFrame | null = useMemo(() => (drawnMap && drawnPage ? { map: drawnMap, margin: drawnPage.margin } : null), [drawnMap, drawnPage])

  // Delete removes the selection, Ctrl+Z undoes (not while typing).
  useEffect(() => {
    if (!frame) return
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement | null)?.tagName === 'INPUT'
      if (typing) return
      if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
        const id = selected
        update(ed => ({ ...ed, labels: ed.labels.filter(l => l.id !== id), markers: ed.markers.filter(m => m.id !== id), routes: ed.routes.filter(r => r.id !== id) }))
        setSelected(null)
      }
      if (e.key.toLowerCase() === 'z' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); undo() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [frame, selected, update, undo])
  const current = drawnMap && drawnPage
    ? { name: 'Drawn from zone data (' + style + ')', path: zone?.modelPath ?? '', width: drawnPage.width, height: drawnPage.height, rgba: drawnPage.rgba }
    : showDrawn ? null : gamePage

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !current) return
    canvas.width = current.width
    canvas.height = current.height
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    // Built through createImageData rather than `new ImageData(rgba, …)`: the
    // parser's array is typed over ArrayBufferLike, which that constructor's
    // signature rejects.
    const image = ctx.createImageData(current.width, current.height)
    image.data.set(current.rgba)
    ctx.putImageData(image, 0, 0)
  }, [current?.rgba, current?.width, current?.height])

  const savePng = async () => {
    const canvas = canvasRef.current
    if (!canvas || !current || !zone) return
    const safe = `${zone.name.replace(/[^\w-]+/g, '-')}-${current.name.replace(/[^\w-]+/g, '-')}.png`
    let out = canvas
    // A drawn map is saved with its labels, markers and routes on it.
    if (frame && drawn.status === 'ready') {
      out = document.createElement('canvas')
      out.width = canvas.width
      out.height = canvas.height
      const ctx = out.getContext('2d')!
      ctx.drawImage(canvas, 0, 0)
      drawEditOverlay(ctx, frame, edits, drawn.style, Math.max(canvas.width, canvas.height), {}, showExits ? drawn.exits : NO_EXITS)
    }
    await window.ffxi.saveScreenshot(out.toDataURL('image/png'), safe)
  }

  const exportEdits = async () => {
    if (!zone) return
    const bytes = new TextEncoder().encode(JSON.stringify(edits, null, 1))
    await window.ffxi.saveFile(bytes.buffer as ArrayBuffer, `${zone.name.replace(/[^\w-]+/g, '-')}-map-edits.json`, 'Map edits', 'json')
  }
  const importEdits = async () => {
    if (!zone) return
    const text = await window.ffxi.importMapEdits()
    if (!text) return
    const parsed = parseEdits(text, zone.id)
    update(() => ({ ...parsed, zone: zone.id }))
  }
  const clearEdits = () => {
    if (!zone) return
    if (window.confirm(`Remove every label, marker, route and ink fix on ${zone.name}?`)) update(() => emptyEdits(zone.id))
  }

  /**
   * The game's own page number, not a sequence: Castle Oztroja's floors are
   * stored as 01-06 plus 15, and renumbering them 1-7 would lose that. Zones
   * with a single page are stored as 00 and never show these buttons at all.
   */
  const pageLabel = useMemo(() => (p: MapPage, i: number) =>
    p.pageNo === null ? String(i + 1) : String(p.pageNo), [])

  if (!zone) {
    return (
      <div className="placeholder">
        <h2>Select a zone</h2>
        <p>The game's own area maps, read from your installation.</p>
      </div>
    )
  }

  if (load.status === 'loading') {
    return <div className="placeholder"><div className="spinner" /><p>Reading {zone.name}…</p></div>
  }

  if (load.status === 'nomap' && !showDrawn) {
    return (
      <div className="placeholder">
        <h2>{zone.name} has no game map</h2>
        <p>The game doesn't ship a map page for this zone. The map maker can draw one from its walkable ground.</p>
        <button onClick={() => draw(style)}>Draw one from the zone</button>
      </div>
    )
  }

  if (load.status === 'error' && !showDrawn) {
    return (
      <div className="placeholder">
        <h2>No map for {zone.name}</h2>
        <p className="error-text">{load.message}</p>
        <button onClick={() => draw(style)}>Draw one from the zone</button>
      </div>
    )
  }

  if (showDrawn && drawn.status === 'drawing') {
    return <div className="placeholder"><div className="spinner" /><p>Drawing {zone.name} from its collision data…</p>{drawn.note && <p>{drawn.note}</p>}</div>
  }

  if (showDrawn && drawn.status === 'error') {
    return (
      <div className="placeholder">
        <h2>Could not draw {zone.name}</h2>
        <p className="error-text">{drawn.message}</p>
        <button onClick={() => setShowDrawn(false)}>Back</button>
      </div>
    )
  }

  if (lining === 'preparing') {
    return <div className="placeholder"><div className="spinner" /><p>Drawing the whole of {zone.name} to line up by hand…</p></div>
  }

  if (lining && load.status === 'ready') {
    const lp = load.pages
    return (
      <MapLineUp
        zoneId={zone.id} zoneName={zone.name} pages={lp} startPage={Math.min(lining.start, lp.length - 1)}
        map={lining.map} current={lining.current} pageLabel={i => pageLabel(lp[i], i)}
        drawAll={() => drawZoneMap(collision.current!.col!, { style: 'clean' })}
        onClose={on => { setLining(null); if (on !== null) { setPage(on); void draw(style, on) } }}
      />
    )
  }

  if (!current) {
    return <div className="placeholder"><h2>Select a zone</h2></div>
  }
  const pages = load.status === 'ready' ? load.pages : []

  return (
    <div className="map-view">
      {!uiHidden && (
        <div className="map-bar">
          <strong>{zone.name}</strong>
          {(pages.length > 1 || showDrawn) && (
            <span className="map-pages">
              {pages.map((p, i) => (
                <button
                  key={p.name}
                  className={i === page && !showDrawn ? 'active' : ''}
                  onClick={() => { setPage(i); setShowDrawn(false) }}
                  title={`${p.name} — ${p.path}`}
                >
                  {pageLabel(p, i)}
                </button>
              ))}
            </span>
          )}
          <span className="map-zoom">
            {(['fit', 1, 2] as Zoom[]).map(z => (
              <button key={String(z)} className={zoom === z ? 'active' : ''} onClick={() => setZoom(z)}>
                {z === 'fit' ? 'Fit' : `${z * 100}%`}
              </button>
            ))}
          </span>
          <span className="map-pages" title="Draw a plan of the zone from its collision data: the ground you can walk on, coloured by ground type, with walls, cliffs and ledges inked.">
            <button className={showDrawn && style === 'clean' ? 'active' : ''} onClick={() => draw('clean')}>Draw: clean</button>
            <button className={showDrawn && style === 'parchment' ? 'active' : ''} onClick={() => draw('parchment')}>Draw: parchment</button>
            {sheetBusy
              ? <button disabled>Rebuilding the game's parchment…</button>
              : own
              ? <button onClick={clearOwnSheet} title={own.ok ? "Parchment pages use this picture of yours. Click to go back to the game's own sheet." : "This picture couldn't be read (moved, deleted, or not an image), so the game's own sheet is used. Click to forget it."}>Parchment: {own.name}{own.ok ? "" : " (can't read)"} ✕</button>
              : <button onClick={pickOwnSheet} title="Use a picture of your own as the parchment: a blank copy of the game's map sheet lines up with its grid, any other picture is used as plain paper. Only its location is remembered.">Parchment image…</button>}
            <button className={showDrawn && style === 'textured' ? 'active' : ''} onClick={() => draw('textured')}>Draw: textured</button>
            <button className={showDrawn && style === 'outline' ? 'active' : ''} onClick={() => draw('outline')}>Draw: outline</button>
          </span>
          {showDrawn && drawn.status === 'ready' && (
            <button className={showExits ? 'active' : ''} onClick={() => setShowExits(v => !v)} title="Show the zone's exits, each named for the zone it leads to (from the zone file's own zone lines).">
              Exits{drawn.exits.length ? ` (${drawn.exits.length})` : ''}
            </button>
          )}
          {showDrawn && drawn.status === 'ready' && pages.length > 0 && !ROUTE_MAP_ZONES.has(zone.id) && (
            <button onClick={() => void startLining()} title="Move and scale the drawing over the game's own page by hand, for a page the automatic fit gets wrong or can't place. Saved for that page.">
              Line up by hand
            </button>
          )}
          <button className="map-save" onClick={savePng}>Save PNG</button>
        </div>
      )}

      {!uiHidden && frame && (
        <MapEditToolbar
          tool={tool} setTool={setTool} kind={kind} setKind={setKind} selected={selected}
          onDelete={() => {
            const id = selected
            if (!id) return
            update(ed => ({ ...ed, labels: ed.labels.filter(l => l.id !== id), markers: ed.markers.filter(m => m.id !== id), routes: ed.routes.filter(r => r.id !== id) }))
            setSelected(null)
          }}
          onUndo={undo} onExport={exportEdits} onImport={importEdits} onClear={clearEdits}
          counts={`${edits.labels.length} labels · ${edits.markers.length} markers · ${edits.routes.length} routes · ${edits.ink.length} ink fixes`}
        />
      )}

      <div className={`map-canvas-wrap ${zoom === 'fit' ? 'fit' : 'scroll'}`}>
        {frame && drawn.status === 'ready' && (
          <MapEditOverlay
            base={canvasEl} frame={frame} edits={edits} update={update} style={drawn.style} exits={showExits ? drawn.exits : NO_EXITS}
            tool={tool} kind={kind} selected={selected} setSelected={setSelected}
          />
        )}
        <canvas
          ref={el => { canvasRef.current = el; if (el !== canvasEl) setCanvasEl(el) }}
          className="map-canvas"
          style={zoom === 'fit'
            ? undefined
            : { width: current.width * zoom, height: current.height * zoom }}
        />
      </div>

      {!uiHidden && (
        <div className="hud map-hud">
          <strong>{current.name}</strong>
          <span>
            {current.width}×{current.height} · {current.path}
            {drawnMap && drawn.status === 'ready' ? ` · ${drawn.alignNote} · ${Math.round(drawnMap.reachable * 100)}% of the ground reachable · ${drawnMap.plants.toLocaleString()} trees and bushes left out · ${drawnMap.scale.toFixed(2)} px per unit` : ''}
            {!showDrawn && pages.length > 1 ? ` · page ${page + 1} of ${pages.length}` : ''}
          </span>
        </div>
      )}
    </div>
  )
}
