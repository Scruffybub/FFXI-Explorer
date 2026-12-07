/**
 * Runs alignToGameMap off the main thread (lib/fitPool). Keeps the maps and
 * pages it is sent under their keys, so a zone's parts and pages go over
 * once per worker, and mapAlign's page readings are reused between tries.
 */
import { alignToGameMap } from './mapAlign'
import type { ZoneMap } from './mapMaker'
import type { FitMap, FitPage, FitRequest } from './fitPool'

const maps = new Map<string, FitMap>()
const pages = new Map<string, FitPage>()
const KEEP = 48

function keep<T>(m: Map<string, T>, key: string, v: T) {
  // Re-sent keys go to the back, as the pool (lib/fitPool) counts them.
  m.delete(key)
  m.set(key, v)
  while (m.size > KEEP) m.delete(m.keys().next().value as string)
}

self.onmessage = (e: MessageEvent<FitRequest>) => {
  const q = e.data
  // A search over: what it sent is let go (a zone map is ~10 MB).
  if (q.clear) { maps.clear(); pages.clear(); return }
  try {
    if (q.map) keep(maps, q.mapKey, q.map)
    if (q.page) keep(pages, q.pageKey, q.page)
    const map = maps.get(q.mapKey), page = pages.get(q.pageKey)
    if (!map || !page) throw new Error('fit worker: map or page missing')
    // Only what the fit reads of a ZoneMap is sent (FitMap).
    const align = alignToGameMap(map as ZoneMap, page, q.opts)
    postMessage({ id: q.id, align })
  } catch (err) {
    postMessage({ id: q.id, align: null, error: String(err) })
  }
}
