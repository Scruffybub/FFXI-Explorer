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
const SHIPPED: Record<string, HandLineup> = {}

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
