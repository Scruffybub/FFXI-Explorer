/**
 * Line-ups made by hand ("Line up by hand", MapLineUp): for a zone page the
 * automatic fit (lib/mapAlign) can't place, the scale and offset that put
 * our drawing on the game's page, as toGamePage reads them (page pixel =
 * ox + s * x, oy - s * z). Three numbers a page, no game data.
 *
 * The player's own are kept in the app's data folder (map-lineups.json, by
 * main). SHIPPED holds ones checked against the page and built in; a
 * player's own for the same page wins.
 */
export interface HandLineup {
  s: number
  ox: number
  oy: number
}

/** A page's key: zone id and the page's DAT path (its page number can repeat across a zone's files). */
export const lineupKey = (zoneId: number, pagePath: string) => `${zoneId}|${pagePath}`

/** Checked and built in (zone id | page path -> line-up). */
const SHIPPED: Record<string, HandLineup> = {
  // Throne Room: its pages are Castle Zvahl Keep's floors (the banner says
  // so) with the throne room as the square in the middle; the room's
  // collision shares the Keep's coordinates, so the Keep's own fit (page 1,
  // outlines) places it. 2026-12-08.
  ...Object.fromEntries([107, 108, 109, 110].map(n => [`165|ROM/17/${n}.DAT`, { s: 0.4, ox: 272.1, oy: 256.45 }])),
  // Lined up by hand by Ryan in the app (2026-12-07/08) for the 22 zones no
  // fit placed, each drawn and checked on its page (overlay) and, where the
  // page draws outlines, by placePiece's score round it (__checkHand: the
  // best within 12 px and 4% a few px off at most). Kept as he set them.
  // Altar Room
  '152|ROM/17/72.DAT': { s: 0.40756, ox: 370.89, oy: 273.4 },
  // Alzadaal Undersea Ruins
  '72|ROM/284/99.DAT': { s: 0.39825, ox: 488.91, oy: 80.46 },
  '72|ROM/284/100.DAT': { s: 0.39825, ox: 487.55, oy: 209.08 },
  '72|ROM/284/101.DAT': { s: 0.39825, ox: 9.67, oy: 160.81 },
  '72|ROM/284/102.DAT': { s: 0.39825, ox: 26.3, oy: 447.76 },
  '72|ROM/284/103.DAT': { s: 0.39825, ox: 248.54, oy: 281.13 },
  '72|ROM/285/0.DAT': { s: 0.39825, ox: 329.52, oy: 24.55 },
  '72|ROM/285/1.DAT': { s: 0.39825, ox: 376.9, oy: 328.91 },
  '72|ROM/285/2.DAT': { s: 0.39825, ox: 89.04, oy: 25.26 },
  '72|ROM/285/3.DAT': { s: 0.39825, ox: 136.78, oy: 504.06 },
  '72|ROM/285/4.DAT': { s: 0.39825, ox: 232.25, oy: 568.31 },
  '72|ROM/285/5.DAT': { s: 0.39825, ox: 201.38, oy: 26.34 },
  '72|ROM/285/6.DAT': { s: 0.39825, ox: 424.99, oy: 473.2 },
  // Arrapago Remnants
  '74|ROM/285/15.DAT': { s: 0.40001, ox: 104.38, oy: 103.97 },
  '74|ROM/285/16.DAT': { s: 0.40001, ox: 119.93, oy: 297.9 },
  '74|ROM/285/17.DAT': { s: 0.40001, ox: 105.15, oy: 457.67 },
  '74|ROM/285/18.DAT': { s: 0.40001, ox: 392.86, oy: 40.36 },
  '74|ROM/285/19.DAT': { s: 0.40001, ox: 392.89, oy: 217.13 },
  '74|ROM/285/20.DAT': { s: 0.40001, ox: 392.99, oy: 322.39 },
  '74|ROM/285/21.DAT': { s: 0.40001, ox: 393.23, oy: 464.64 },
  // Bhaflau Remnants
  '75|ROM/285/22.DAT': { s: 0.40299, ox: 119.56, oy: 135.43 },
  '75|ROM/285/23.DAT': { s: 0.40299, ox: 118.45, oy: 378.53 },
  '75|ROM/285/24.DAT': { s: 0.40299, ox: 394.38, oy: 88.43 },
  '75|ROM/285/25.DAT': { s: 0.40299, ox: 394.2, oy: 289.5 },
  '75|ROM/285/26.DAT': { s: 0.3838, ox: 387.24, oy: 428.07 },
  // Cirdas Caverns [U]
  '271|ROM/293/8.DAT': { s: 0.40959, ox: 345.9, oy: 387.53 },
  '271|ROM/293/9.DAT': { s: 0.40959, ox: 279.5, oy: 421.28 },
  '271|ROM/293/10.DAT': { s: 0.39009, ox: 184.91, oy: 450.84 },
  '271|ROM/293/11.DAT': { s: 0.40959, ox: 75.21, oy: 387.09 },
  '271|ROM/293/12.DAT': { s: 0.40959, ox: 346.2, oy: 231.32 },
  '271|ROM/293/13.DAT': { s: 0.40959, ox: 305.28, oy: 306.33 },
  '271|ROM/293/14.DAT': { s: 0.40959, ox: 240.32, oy: 347.25 },
  '271|ROM/293/15.DAT': { s: 0.40959, ox: 165.66, oy: 387.81 },
  '271|ROM/293/16.DAT': { s: 0.40959, ox: 107.87, oy: 370.94 },
  '271|ROM/293/17.DAT': { s: 0.40959, ox: 282.31, oy: 207.99 },
  '271|ROM/293/18.DAT': { s: 0.40959, ox: 247.49, oy: 265.06 },
  '271|ROM/293/19.DAT': { s: 0.40959, ox: 182.17, oy: 281.93 },
  '271|ROM/293/20.DAT': { s: 0.40959, ox: 100.34, oy: 257.88 },
  '271|ROM/293/21.DAT': { s: 0.40959, ox: 272.26, oy: 117.18 },
  '271|ROM/293/22.DAT': { s: 0.40959, ox: 223.81, oy: 181.43 },
  '271|ROM/293/23.DAT': { s: 0.40959, ox: 165.3, oy: 183.94 },
  '271|ROM/293/24.DAT': { s: 0.40959, ox: 68.78, oy: 207.63 },
  '271|ROM/293/25.DAT': { s: 0.40959, ox: 436.83, oy: 67.2 },
  // Dragon's Aery
  '154|ROM/283/6.DAT': { s: 0.79222, ox: 240.47, oy: 272.89 },
  // Grand Palace of Hu'Xzoi
  '34|ROM/283/119.DAT': { s: 0.39735, ox: 423.16, oy: 424.88 },
  '34|ROM/283/120.DAT': { s: 0.39735, ox: 88.83, oy: 424.77 },
  '34|ROM/283/127.DAT': { s: 0.43808, ox: 265.05, oy: 117.76 },
  // Hall of Transference
  '14|ROM/283/98.DAT': { s: 0.85252, ox: 477.86, oy: 33.06 },
  '14|ROM/283/99.DAT': { s: 0.85252, ox: 478.58, oy: 510.07 },
  '14|ROM/283/100.DAT': { s: 0.85252, ox: 17.67, oy: 205.01 },
  // Hall of the Gods
  '251|ROM/283/70.DAT': { s: 0.80114, ox: 255.74, oy: 248.34 },
  // Leafallia
  '281|ROM/307/22.DAT': { s: 0.42003, ox: 256.7, oy: 263.16 },
  // Promyvion - Dem
  '18|ROM/283/102.DAT': { s: 0.39593, ox: 264.85, oy: 272.16 },
  // Promyvion - Holla
  '16|ROM/283/101.DAT': { s: 0.39757, ox: 289.17, oy: 263.32 },
  // Promyvion - Mea
  '20|ROM/283/103.DAT': { s: 0.39398, ox: 255.89, oy: 255.7 },
  // Promyvion - Vahzl
  '22|ROM/283/104.DAT': { s: 0.39551, ox: 257.27, oy: 239.39 },
  // Qulun Dome
  '148|ROM/17/65.DAT': { s: 0.41227, ox: 190.11, oy: 240.86 },
  // Ra'Kaznar Inner Court
  '276|ROM/318/101.DAT': { s: 0.40646, ox: 481.65, oy: 230.52 },
  '276|ROM/318/102.DAT': { s: 0.40646, ox: -13.38, oy: 276.33 },
  // Sacrarium
  '28|ROM/283/112.DAT': { s: 0.80437, ox: 337.42, oy: 272.57 },
  '28|ROM/283/113.DAT': { s: 0.80437, ox: 175.27, oy: 257.15 },
  // Sea Serpent Grotto
  '176|ROM/283/30.DAT': { s: 0.80772, ox: 237.53, oy: 376.15 },
  '176|ROM/283/31.DAT': { s: 0.80772, ox: 13.51, oy: 270.92 },
  '176|ROM/283/32.DAT': { s: 0.80772, ox: 376.28, oy: 239.85 },
  '176|ROM/283/33.DAT': { s: 0.80772, ox: 369.32, oy: 79.68 },
  '176|ROM/283/34.DAT': { s: 0.80772, ox: 176.65, oy: 94.96 },
  // Sealion's Den
  '32|ROM/283/126.DAT': { s: 0.7884, ox: -231.17, oy: 807.76 },
  // Silver Sea Remnants
  '76|ROM/285/27.DAT': { s: 0.40289, ox: 119.76, oy: 119.59 },
  '76|ROM/285/28.DAT': { s: 0.40289, ox: 117.87, oy: 442.5 },
  '76|ROM/285/29.DAT': { s: 0.40289, ox: 394.2, oy: 103.46 },
  '76|ROM/285/30.DAT': { s: 0.40289, ox: 394.42, oy: 304.66 },
  '76|ROM/285/31.DAT': { s: 0.40289, ox: 394.6, oy: 514.29 },
  // The Garden of Ru'Hmet
  '35|ROM/283/121.DAT': { s: 0.40031, ox: 425.64, oy: 425.23 },
  '35|ROM/283/122.DAT': { s: 0.40031, ox: 426.05, oy: 105.76 },
  '35|ROM/283/123.DAT': { s: 0.40031, ox: 89.77, oy: 425.6 },
  '35|ROM/283/124.DAT': { s: 0.40031, ox: 88.45, oy: 104.41 },
  // Zhayolm Remnants
  '73|ROM/285/8.DAT': { s: 0.39951, ox: 104.48, oy: 103.72 },
  '73|ROM/285/9.DAT': { s: 0.39951, ox: 121.35, oy: 232.73 },
  '73|ROM/285/10.DAT': { s: 0.39951, ox: 104.84, oy: 457.05 },
  '73|ROM/285/11.DAT': { s: 0.39951, ox: 392.33, oy: 40.71 },
  '73|ROM/285/12.DAT': { s: 0.39951, ox: 393.05, oy: 217.65 },
  '73|ROM/285/13.DAT': { s: 0.39951, ox: 392.69, oy: 337.17 },
  '73|ROM/285/14.DAT': { s: 0.39951, ox: 393.05, oy: 449.16 },
}

let own: Record<string, HandLineup & { at?: string }> | null = null

const valid = (l: unknown): l is HandLineup => {
  const o = l as HandLineup
  return !!o && [o.s, o.ox, o.oy].every(v => typeof v === 'number' && Number.isFinite(v)) && o.s > 0
}

async function loadOwn(): Promise<Record<string, HandLineup & { at?: string }>> {
  if (own) return own
  own = {}
  try {
    const text = await window.ffxi.loadMapLineups()
    const parsed = text ? JSON.parse(text) : {}
    for (const [k, v] of Object.entries(parsed ?? {})) if (valid(v)) own[k] = v as HandLineup
  } catch { /* an unreadable file is left as it is until the next save */ }
  return own
}

/** The line-up for a page: the player's own, else a built-in one, else null. */
export async function lineupFor(zoneId: number, pagePath: string): Promise<{ lineup: HandLineup; mine: boolean } | null> {
  const key = lineupKey(zoneId, pagePath)
  const mine = (await loadOwn())[key]
  if (mine) return { lineup: mine, mine: true }
  return SHIPPED[key] ? { lineup: SHIPPED[key], mine: false } : null
}

/** Saves the player's line-up for a page (null forgets it). */
export async function saveLineup(zoneId: number, pagePath: string, l: HandLineup | null, zoneName = ''): Promise<void> {
  const all = await loadOwn()
  const key = lineupKey(zoneId, pagePath)
  if (l) all[key] = { s: l.s, ox: l.ox, oy: l.oy, ...(zoneName ? { zone: zoneName } : {}), at: new Date().toISOString() } as HandLineup & { at: string }
  else delete all[key]
  await window.ffxi.saveMapLineups(JSON.stringify(all, null, 2))
}
