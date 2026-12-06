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
  /** Whether this one carries the name: one per group of exits to the same zone (within LABEL_GAP). */
  label: boolean
}

/** Exits to the same zone closer than this (world units) share one name (Yhoator's four to Yuhtunga: two names, its five Temple doors two). */
const LABEL_GAP = 300

export function zoneExits(zoneId: number, lines: ZoneLine[]): ZoneExit[] {
  const out: ZoneExit[] = []
  for (const l of lines) {
    const to = LEADS_TO[l.to]
    // Lines back into the same zone (the towns' residential doors) and lines
    // to a zone we don't list are left out.
    if (to === undefined || to === zoneId) continue
    const name = ZONES.find(z => z.id === to)?.name
    if (!name) continue
    out.push({ x: l.x, y: l.y, z: l.z, to, name, label: false })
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
  }).map(e => ({ ...e, label: false }))
  // Names again, among the ones kept.
  nameGroups(on)
  return on
}
