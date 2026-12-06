import raw from '../../../../resources/zone-lines.json'
import type { ZoneLine } from './ffxi-dat'
import type { ZoneMap } from './mapMaker'
import { ZONES } from './zoneList'

/**
 * Exits for the map maker (2026-12-05): each zone line (ffxi-dat
 * parseZoneLines) with the zone it leads to. The zone file names only the
 * line it leads to; which zone's file holds that line is in
 * resources/zone-lines.json (scripts/build-zone-lines.cjs, from the install:
 * 844 of 845 lines found), our own index, no game data.
 */
const LEADS_TO = (raw as { lines: Record<string, number> }).lines

export interface ZoneExit {
  /** DAT x, y (height, down), z. */
  x: number
  y: number
  z: number
  to: number
  name: string
  /** The way out (world x, z, unit; DAT z up the page): from the line's small box to its big one. */
  out: [number, number] | null
  /** Else the way across the line, from its box (either sense). */
  across: [number, number] | null
  /** The way out, as drawn: `across` pointed away from the zone's floor (exitsOnMap). */
  dir?: [number, number]
  /** Whether this one carries the name: one per group of exits to the same zone (within LABEL_GAP). */
  label: boolean
}

/** Exits to the same zone closer than this (world units) share one name (Yhoator's four to Yuhtunga: two names, its five Temple doors two). */
const LABEL_GAP = 300

export function zoneExits(zoneId: number, lines: ZoneLine[]): ZoneExit[] {
  const out: ZoneExit[] = []
  const inner = lines.filter(l => l.to.length !== 4)
  for (const l of lines) {
    if (l.to.length !== 4) continue
    const to = LEADS_TO[l.to]
    // Lines back into the same zone (the towns' residential doors) and lines
    // to a zone we don't list are left out.
    if (to === undefined || to === zoneId) continue
    const name = ZONES.find(z => z.id === to)?.name
    if (!name) continue
    // The thin side of the box is the one walked through; turned by the yaw
    // (Bastok Markets' gate to South Gustaberg: 0.785, thin in z, out to
    // the south-west).
    const [bx, , bz] = l.box
    const across: [number, number] | null = !(bx > 0 && bz > 0) || Math.abs(bx - bz) < 0.5 ? null
      : bz < bx ? [Math.sin(l.yaw), Math.cos(l.yaw)] : [Math.cos(l.yaw), -Math.sin(l.yaw)]
    // Its small box, the step before it: the way out is from it to this one.
    let pair: ZoneLine | null = null, best = 12
    for (const q of inner) { const d = Math.hypot(q.x - l.x, q.z - l.z); if (d < best && d > 0.5) { best = d; pair = q } }
    const way: [number, number] | null = pair ? [(l.x - pair.x) / best, (l.z - pair.z) / best] : null
    out.push({ x: l.x, y: l.y, z: l.z, to, name, label: false, out: way, across })
  }
  nameGroups(out)
  return out
}

/**
 * One name per group of exits to the same zone (exits within LABEL_GAP of
 * any other in it), on its easternmost exit: the name reads to the right,
 * clear of the rest.
 */
function nameGroups(exits: ZoneExit[]) {
  const group = exits.map((_, i) => i)
  const root = (i: number): number => (group[i] === i ? i : (group[i] = root(group[i])))
  for (let i = 0; i < exits.length; i++) for (let j = i + 1; j < exits.length; j++) {
    if (exits[i].to === exits[j].to && Math.hypot(exits[i].x - exits[j].x, exits[i].z - exits[j].z) < LABEL_GAP) group[root(i)] = root(j)
  }
  const east = new Map<number, number>()
  exits.forEach((e, i) => { const r = root(i), k = east.get(r); if (k === undefined || e.x > exits[k].x) east.set(r, i) })
  exits.forEach((e, i) => { e.label = east.get(root(i)) === i })
}

/**
 * Which way is out: from the line's small box to its big one; else, of the two ways across the line, the one with less floor
 * at about the line's height over the next 60 units. Without a box to go by,
 * or with floor alike both ways, away from the middle of the reachable ground.
 */
function wayOut(map: ZoneMap, e: ZoneExit): [number, number] {
  if (e.out) return e.out
  const floorAlong = (dx: number, dz: number) => {
    let n = 0
    for (let d = 4; d <= 60; d += 2) {
      const px = Math.round(map.pad + (e.x + dx * d - map.bounds.minX) * map.scale), py = Math.round(map.pad + (map.bounds.maxZ - (e.z + dz * d)) * map.scale)
      if (px >= 0 && py >= 0 && px < map.width && py < map.height && Math.abs(map.heights[py * map.width + px] - e.y) < 15) n++
    }
    return n
  }
  if (e.across) {
    const [ax, az] = e.across, f = floorAlong(ax, az), b = floorAlong(-ax, -az)
    if (Math.abs(f - b) >= 4) return f < b ? [ax, az] : [-ax, -az]
  }
  // The middle of the reachable ground, in world units.
  let sx = 0, sz = 0, n = 0
  const step = Math.max(1, Math.round(Math.sqrt(map.reach.length / 40000)))
  for (let y = 0; y < map.height; y += step) for (let x = 0; x < map.width; x += step) {
    if (!map.reach[y * map.width + x]) continue
    sx += map.bounds.minX + (x - map.pad) / map.scale; sz += map.bounds.maxZ - (y - map.pad) / map.scale; n++
  }
  let vx = n ? e.x - sx / n : 1, vz = n ? e.z - sz / n : 0
  if (e.across) { const k = vx * e.across[0] + vz * e.across[1]; vx = e.across[0] * Math.sign(k || 1); vz = e.across[1] * Math.sign(k || 1) }
  const len = Math.hypot(vx, vz) || 1
  return [vx / len, vz / len]
}

/**
 * The exits on this drawn map: floor at about their height within `near`
 * world units, so a part or a level drawn alone leaves the others out. Not
 * the reachable ground: the reach misses some quiet paths (Yhoator's way to
 * Den of Rancor, 111 units off it), and an exit is still an exit.
 */
export function exitsOnMap(map: ZoneMap, exits: ZoneExit[], near = 15): ZoneExit[] {
  const r = Math.max(1, Math.round(near * map.scale))
  const on = exits.filter(e => {
    const cx = Math.round(map.pad + (e.x - map.bounds.minX) * map.scale), cy = Math.round(map.pad + (map.bounds.maxZ - e.z) * map.scale)
    for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) {
      if (x >= 0 && y >= 0 && x < map.width && y < map.height && Math.abs(map.heights[y * map.width + x] - e.y) < near) return true
    }
    return false
  }).map(e => ({ ...e, label: false, dir: wayOut(map, e) }))
  // Names again, among the ones kept.
  nameGroups(on)
  return on
}
