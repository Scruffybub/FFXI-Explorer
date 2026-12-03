import csvText from '../../../../resources/zone-seed-data.csv?raw'

export interface ZoneEntry {
  id: number
  name: string
  /** ROM-relative path to the zone geometry DAT, e.g. "ROM3/0/0.DAT". */
  modelPath: string
  /** Semicolon-separated ROM paths for the minimap tiles. */
  mapPaths: string[]
  /** The zone's event scripts and their dialogue (Cutscenes -> Events), when it has them. */
  events?: string
  dialog?: string
}

/**
 * Splits a CSV line, honouring double-quoted fields (zone names contain commas).
 */
function splitCsvLine(line: string): string[] {
  const fields: string[] = []
  let current = ''
  let inQuotes = false

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"'
        i++
      } else {
        inQuotes = !inQuotes
      }
    } else if (ch === ',' && !inQuotes) {
      fields.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  fields.push(current)
  return fields
}

/**
 * Map pages the zone table leaves out (found by the map sweep, 2026-12-02:
 * every map-holding folder read and each page matched to its zone by its
 * texture name). Windurst Waters' own three pages, Ve'Lugannon Palace's
 * floors, the ships' and airships' route maps, and a few dungeon pages.
 * Pages already listed are not repeated, and the game's placeholder plates
 * ("Dummy Map", "NO MAP": Heavens Tower, the Cloisters, the arenas and
 * twenty-odd more) are left out.
 */
const EXTRA_MAP_PATHS: Record<number, string[]> = {
  4: ['ROM/283/77.DAT'],
  46: ['ROM/284/15.DAT'],
  47: ['ROM/284/16.DAT'],
  58: ['ROM/284/46.DAT'],
  59: ['ROM/284/47.DAT'],
  140: ['ROM/17/52.DAT'],
  142: ['ROM/17/54.DAT'],
  161: ['ROM/17/101.DAT'],
  165: ['ROM/17/107.DAT', 'ROM/17/108.DAT', 'ROM/17/109.DAT', 'ROM/17/110.DAT'],
  177: ['ROM/283/35.DAT', 'ROM/283/36.DAT', 'ROM/283/37.DAT', 'ROM/283/38.DAT', 'ROM/283/39.DAT', 'ROM/283/40.DAT', 'ROM/283/41.DAT', 'ROM/283/42.DAT'],
  220: ['ROM/18/53.DAT'],
  221: ['ROM/18/54.DAT'],
  223: ['ROM/18/55.DAT'],
  224: ['ROM/18/56.DAT'],
  225: ['ROM/18/57.DAT'],
  226: ['ROM/283/67.DAT'],
  238: ['ROM/18/69.DAT', 'ROM/18/84.DAT', 'ROM/18/85.DAT'],
}

/**
 * The zone table shipped with the app. This is the same data the web version
 * fetches from its API, bundled here so the viewer needs no server at all.
 */
export const ZONES: ZoneEntry[] = (() => {
  const lines = csvText.split(/\r?\n/).filter(l => l.trim().length > 0)
  const header = splitCsvLine(lines[0])
  const idx = {
    id: header.indexOf('ID'),
    name: header.indexOf('NAME'),
    model: header.indexOf('MODEL'),
    maps: header.indexOf('MAP_PATHS'),
    events: header.indexOf('EVENTS'),
    dialog: header.indexOf('DIALOG'),
  }

  const zones: ZoneEntry[] = []
  for (let i = 1; i < lines.length; i++) {
    const f = splitCsvLine(lines[i])
    const id = Number(f[idx.id])
    const name = (f[idx.name] ?? '').trim()
    const modelPath = (f[idx.model] ?? '').trim()

    // Zones with no geometry path can't be rendered; "unknown" is a placeholder row.
    if (!Number.isFinite(id) || !modelPath || !name || name === 'unknown') continue

    zones.push({
      id,
      name,
      modelPath,
      mapPaths: [...(f[idx.maps] ?? '').split(';').map(s => s.trim()).filter(Boolean), ...(EXTRA_MAP_PATHS[id] ?? [])],
      events: f[idx.events]?.trim() || undefined,
      dialog: f[idx.dialog]?.trim() || undefined,
    })
  }

  return zones.sort((a, b) => a.name.localeCompare(b.name))
})()

/**
 * Places only scenes open (op 0x34), kept off the zone list: no zone id the
 * server knows, no NPCs of their own. Their file numbers are 100 + the id, the
 * rule of the first 256 zones. Scenes also ask for ids 542, 594 and 700-745,
 * which have no drawable geometry there; those scenes stay where they are.
 */
const SCENE_ZONE_FILES: Record<number, string> = {
  516: 'ROM2/15/122', 517: 'ROM2/15/123', 519: 'ROM2/16/2',
  540: 'ROM3/0/47', 541: 'ROM3/0/48', 543: 'ROM3/0/50', 544: 'ROM3/0/51', 545: 'ROM3/0/52', 546: 'ROM3/3/83',
  559: 'ROM4/5/7', 584: 'ROM9/5/48', 593: 'ROM9/6/116',
}
/** A zone by id, the scene-only places too. */
export function zoneById(id: number): ZoneEntry | undefined {
  const path = SCENE_ZONE_FILES[id]
  return ZONES.find(z => z.id === id) ?? (path ? { id, name: 'Scene area ' + id, modelPath: path + '.DAT', mapPaths: [] } : undefined)
}
