/**
 * Fitting a zone to the game's map pages on several cores (2026-12-06).
 * A Draw that finds no fit tries every page, then every part of the zone
 * on every page: Middle Delkfutt's Tower is 6 pages and 13 parts, about two
 * minutes on one core. Each try is alignToGameMap, independent of the
 * others, so they run in workers (lib/fitWorker) and the answers are the
 * ones the one-core search gave, in the same order.
 */
import { alignToGameMap, type Alignment } from './mapAlign'
import type { ZoneMap } from './mapMaker'
import FitWorker from './fitWorker?worker&inline'

/** The parts of a ZoneMap the fit reads. */
export type FitMap = Pick<ZoneMap, 'width' | 'height' | 'bounds' | 'scale' | 'pad' | 'reach' | 'ink'>
export interface FitPage { width: number; height: number; rgba: ArrayLike<number> }
export interface FitRequest { clear?: boolean; id: number; mapKey: string; pageKey: string; map?: FitMap; page?: FitPage; opts?: { standardOnly?: boolean; piece?: boolean } }

/** One try: a map (drawn when first needed) on a page. Keys name them for the workers' caches. */
export interface FitJob { mapKey: string; map: () => ZoneMap; pageKey: string; page: FitPage; opts?: { standardOnly?: boolean; piece?: boolean } }

interface Slot { w: Worker; maps: Set<string>; pages: Set<string>; busy: boolean }
let pool: Slot[] | null | undefined
const waiting = new Map<number, (a: Alignment | null) => void>()
let nextId = 1

/** The workers, made on first use; null where they can't be (the tries then run here, one at a time). */
function slots(): Slot[] | null {
  if (pool !== undefined) return pool
  try {
    const n = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 2))
    pool = Array.from({ length: n }, () => {
      const w = new FitWorker()
      w.onmessage = (e: MessageEvent<{ id: number; align: Alignment | null; error?: string }>) => {
        if (e.data.error) console.warn(e.data.error)
        waiting.get(e.data.id)?.(e.data.align)
        waiting.delete(e.data.id)
      }
      return { w, maps: new Set<string>(), pages: new Set<string>(), busy: false }
    })
  } catch (err) {
    console.warn('fit workers unavailable; fitting on the main thread', err)
    pool = null
  }
  return pool
}

const fitMap = (m: ZoneMap): FitMap => ({ width: m.width, height: m.height, bounds: m.bounds, scale: m.scale, pad: m.pad, reach: m.reach, ink: m.ink })

function run(s: Slot, job: FitJob): Promise<Alignment | null> {
  const id = nextId++
  const q: FitRequest = { id, mapKey: job.mapKey, pageKey: job.pageKey, opts: job.opts }
  if (!s.maps.has(job.mapKey)) { q.map = fitMap(job.map()); s.maps.add(job.mapKey) }
  if (!s.pages.has(job.pageKey)) { q.page = { width: job.page.width, height: job.page.height, rgba: job.page.rgba }; s.pages.add(job.pageKey) }
  // The worker keeps the latest 48 of each; past that, the slot forgets and sends again.
  if (s.maps.size > 40) s.maps.clear()
  if (s.pages.size > 40) s.pages.clear()
  return new Promise(res => { waiting.set(id, res); s.w.postMessage(q) })
}

/**
 * Runs the jobs, in order, on the workers. With `stop`, the first job (by
 * order) whose answer passes it ends the search: later jobs aren't started,
 * earlier ones are finished (one of them may pass too), so the job picked
 * is the one a one-at-a-time search would pick. Answers come back by index;
 * jobs not run are undefined. `cancelled` stops starting new jobs.
 */
export async function fitJobs(jobs: FitJob[], opts: { stop?: (a: Alignment, i: number) => boolean; progress?: (done: number) => void; cancelled?: () => boolean } = {}): Promise<(Alignment | null | undefined)[]> {
  const out: (Alignment | null | undefined)[] = jobs.map(() => undefined)
  let limit = jobs.length, done = 0
  const s = slots()
  if (!s) {
    for (let i = 0; i < jobs.length && i < limit; i++) {
      if (opts.cancelled?.()) break
      await new Promise(r => setTimeout(r, 0))
      const j = jobs[i]
      out[i] = alignToGameMap(j.map(), j.page, j.opts)
      opts.progress?.(++done)
      if (out[i] && opts.stop?.(out[i]!, i)) limit = i
    }
    return out
  }
  let next = 0
  await new Promise<void>(resolve => {
    let running = 0
    const pump = () => {
      for (const slot of s) {
        if (slot.busy) continue
        if (next >= limit || opts.cancelled?.()) break
        const i = next++
        slot.busy = true
        running++
        run(slot, jobs[i]).then(a => {
          slot.busy = false
          running--
          out[i] = a
          opts.progress?.(++done)
          if (a && i < limit && opts.stop?.(a, i)) limit = i
          pump()
        })
      }
      if (running === 0) resolve()
    }
    pump()
  })
  // The workers let go of this search's maps and pages (keys are per Draw).
  for (const slot of s) { slot.w.postMessage({ clear: true, id: 0, mapKey: '', pageKey: '' } satisfies FitRequest); slot.maps.clear(); slot.pages.clear() }
  return out
}
