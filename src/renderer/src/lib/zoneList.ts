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
 * Map pages the zone table leaves out, matched to their zone by texture name
 * (the map sweep). 2026-12-02, the folders the table uses: Windurst Waters'
 * own three pages, Ve'Lugannon Palace's floors, the ships' and airships'
 * route maps, a few dungeon pages. 2026-12-03, every DAT in the install
 * (scratchpad mapscan.cjs, 52,860 files): Abyssea and Dynamis (dl_data),
 * Adoulin (ex5_datam), Escha and Reisenjima (gf_data), Whitegate's newer
 * page. Pages already listed are not repeated, and the game's placeholder
 * plates ("Dummy Map", "NO MAP": Heavens Tower, the Cloisters, the arenas
 * and twenty-odd more, all in ROM/17 and ROM/18) are left out.
 */
const seq = (folder: number, first: number, last: number) =>
  Array.from({ length: last - first + 1 }, (_, i) => `ROM/${folder}/${first + i}.DAT`)
const EXTRA_MAP_PATHS: Record<number, string[]> = {
  4: ['ROM/283/77.DAT'],
  15: ['ROM/242/60.DAT'],
  39: ['ROM/267/118.DAT'],
  40: ['ROM/267/119.DAT'],
  41: ['ROM/267/120.DAT'],
  42: ['ROM/267/121.DAT', 'ROM/267/122.DAT', 'ROM/267/123.DAT'],
  45: ['ROM/242/61.DAT'],
  46: ['ROM/284/15.DAT'],
  47: ['ROM/284/16.DAT'],
  50: ['ROM/169/9.DAT'],
  58: ['ROM/284/46.DAT'],
  59: ['ROM/284/47.DAT'],
  132: ['ROM/242/62.DAT'],
  134: ['ROM/267/116.DAT'],
  135: ['ROM/267/117.DAT'],
  140: ['ROM/17/52.DAT'],
  142: ['ROM/17/54.DAT'],
  161: ['ROM/17/101.DAT'],
  165: ['ROM/17/107.DAT', 'ROM/17/108.DAT', 'ROM/17/109.DAT', 'ROM/17/110.DAT'],
  177: seq(283, 35, 42),
  185: ['ROM/267/112.DAT'],
  186: ['ROM/267/113.DAT'],
  187: ['ROM/267/114.DAT'],
  188: ['ROM/267/115.DAT'],
  215: ['ROM/254/56.DAT'],
  216: ['ROM/254/57.DAT'],
  217: ['ROM/254/58.DAT'],
  218: ['ROM/258/125.DAT'],
  220: ['ROM/18/53.DAT'],
  221: ['ROM/18/54.DAT'],
  223: ['ROM/18/55.DAT'],
  224: ['ROM/18/56.DAT'],
  225: ['ROM/18/57.DAT'],
  226: ['ROM/283/67.DAT'],
  238: ['ROM/18/69.DAT', 'ROM/18/84.DAT', 'ROM/18/85.DAT'],
  253: ['ROM/258/126.DAT'],
  254: ['ROM/258/127.DAT'],
  262: ['ROM/293/0.DAT'],
  263: ['ROM/302/66.DAT'],
  264: seq(302, 67, 77),
  265: ['ROM/293/1.DAT'],
  266: ['ROM/302/78.DAT'],
  267: ['ROM/307/19.DAT'],
  268: ['ROM/293/2.DAT', 'ROM/293/3.DAT'],
  269: ['ROM/293/4.DAT', 'ROM/293/5.DAT'],
  270: ['ROM/293/6.DAT', 'ROM/293/7.DAT'],
  271: seq(293, 8, 25),
  272: ['ROM/302/79.DAT', 'ROM/302/80.DAT'],
  273: ['ROM/307/20.DAT', 'ROM/307/21.DAT'],
  274: ['ROM/311/108.DAT', 'ROM/311/109.DAT'],
  275: seq(311, 110, 125),
  276: ['ROM/318/101.DAT', 'ROM/318/102.DAT'],
  281: ['ROM/307/22.DAT'],
  288: ['ROM/333/8.DAT'],
  289: ['ROM/337/37.DAT'],
  291: ['ROM/342/69.DAT'],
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
