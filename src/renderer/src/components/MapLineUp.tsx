import { useEffect, useMemo, useRef, useState } from 'react'
import type { ZoneMap } from '../lib/mapMaker'
import { handAlignment, pageGrid, pieceCover } from '../lib/mapAlign'
import { lineupFor, saveLineup, type HandLineup } from '../lib/handLineups'

/** A game map page, as MapViewer reads it. */
export interface LineUpPage {
  name: string
  path: string
  width: number
  height: number
  rgba: Uint8ClampedArray
}

/** Canvas pixels per game page pixel: the page is 512 px, shown larger. */
const SHOW = 2
/** The clean style's paper: left out of the drawing laid over the page. */
const PAPER = [246, 244, 239]
/** Our outlines' colour over the page. */
const OUTLINE = [30, 90, 230]

/** Our drawing as an image to lay over the page: the paper left out (drawing), or only the ink, thickened (outlines). */
function layer(map: ZoneMap, kind: 'drawing' | 'outlines'): HTMLCanvasElement {
  const { width: W, height: H } = map
  const out = new ImageData(W, H)
  const d = out.data
  if (kind === 'drawing') {
    for (let i = 0; i < W * H; i++) {
      const o = i * 4, r = map.rgba[o], g = map.rgba[o + 1], b = map.rgba[o + 2]
      const paper = Math.abs(r - PAPER[0]) + Math.abs(g - PAPER[1]) + Math.abs(b - PAPER[2]) < 12
      d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = paper ? 0 : 255
    }
  } else {
    // A pixel's ink thickened by one each way: shrunk onto the page, a
    // one-pixel line would fade away.
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let on = false
      for (let dy = -1; dy <= 1 && !on; dy++) for (let dx = -1; dx <= 1 && !on; dx++) {
        const xx = x + dx, yy = y + dy
        if (xx >= 0 && yy >= 0 && xx < W && yy < H && map.ink[yy * W + xx]) on = true
      }
      if (!on) continue
      const o = (y * W + x) * 4
      d[o] = OUTLINE[0]; d[o + 1] = OUTLINE[1]; d[o + 2] = OUTLINE[2]; d[o + 3] = 255
    }
  }
  const c = document.createElement('canvas')
  c.width = W; c.height = H
  c.getContext('2d')!.putImageData(out, 0, 0)
  return c
}

function pageImage(p: LineUpPage): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = p.width; c.height = p.height
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(p.rgba), p.width, p.height), 0, 0)
  return c
}

/** A first guess: our reachable ground fitted into the page's grid, centred. */
function firstGuess(map: ZoneMap, page: LineUpPage): HandLineup {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
  for (let y = 0; y < map.height; y++) for (let x = 0; x < map.width; x++) {
    if (!map.reach[y * map.width + x]) continue
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y
  }
  if (x0 > x1) { x0 = 0; x1 = map.width - 1; y0 = 0; y1 = map.height - 1 }
  const wx = (x: number) => map.bounds.minX + (x - map.pad) / map.scale
  const wz = (y: number) => map.bounds.maxZ - (y - map.pad) / map.scale
  const cx = (wx(x0) + wx(x1 + 1)) / 2, cz = (wz(y0) + wz(y1 + 1)) / 2
  const span = Math.max(x1 + 1 - x0, y1 + 1 - y0) / map.scale
  const g = pageGrid(page), inner = g.cell * 15
  const s = (inner * 0.9) / Math.max(span, 1)
  return { s, ox: g.x0 + inner / 2 - s * cx, oy: g.y0 + inner / 2 + s * cz }
}

/**
 * "Line up by hand": the game's page with our drawing laid over it, moved
 * and scaled by hand until they match, and saved for that page
 * (lib/handLineups). For the pages the automatic fit can't place.
 */
export default function MapLineUp({ zoneId, zoneName, pages, startPage, map: reachMap, drawAll, current, pageLabel, onClose }: {
  zoneId: number
  zoneName: string
  pages: LineUpPage[]
  startPage: number
  /** The whole zone's reachable ground, drawn clean, unframed. */
  map: ZoneMap
  /**
   * Every floor of the zone, reached or not: for pages of floors no known
   * walkable spot lands on (the Salvage Remnants' floors past the entrance,
   * Ru'Hmet's small rooms). Drawn when first asked for.
   */
  drawAll: () => ZoneMap
  /** The line-up the drawing has now on startPage (the automatic fit's), if any. */
  current: HandLineup | null
  pageLabel: (i: number) => string
  /** Back to the map: the page to draw again on, or null when nothing changed. */
  onClose: (redrawOn: number | null) => void
}) {
  const [pageIdx, setPageIdx] = useState(startPage)
  const [t, setT] = useState<HandLineup>(() => current ?? firstGuess(reachMap, pages[startPage]))
  const [start, setStart] = useState<HandLineup>(t)
  const [saved, setSaved] = useState<{ mine: boolean } | null>(null)
  const [opacity, setOpacity] = useState(0.6)
  const [show, setShow] = useState<'drawing' | 'outlines'>('outlines')
  const [score, setScore] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [ground, setGround] = useState<'reach' | 'all'>('reach')
  const [allMap, setAllMap] = useState<ZoneMap | null>(null)
  const [drawingAll, setDrawingAll] = useState(false)
  const map = ground === 'all' && allMap ? allMap : reachMap
  const showAll = () => {
    setGround('all')
    if (allMap || drawingAll) return
    setDrawingAll(true)
    window.setTimeout(() => { try { setAllMap(drawAll()) } finally { setDrawingAll(false) } }, 30)
  }
  // Pages with a line-up (marked on their buttons), and whether any was saved or forgotten here.
  const [done, setDone] = useState<Set<number>>(new Set())
  const [changed, setChanged] = useState(false)
  const [note, setNote] = useState('')
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const drag = useRef<{ x: number; y: number } | null>(null)
  const tRef = useRef(t)
  tRef.current = t

  const page = pages[pageIdx]
  const pageCanvas = useMemo(() => pageImage(page), [page])
  const layers = useMemo(() => ({ drawing: layer(map, 'drawing'), outlines: layer(map, 'outlines') }), [map])

  useEffect(() => {
    let live = true
    void Promise.all(pages.map(p => lineupFor(zoneId, p.path))).then(got => {
      if (live) setDone(new Set(got.flatMap((g, i) => (g ? [i] : []))))
    })
    return () => { live = false }
  }, [zoneId, pages])

  // A page's own saved line-up when there is one; else the numbers carry
  // over (a dungeon's floors are usually drawn at one scale).
  useEffect(() => {
    let live = true
    void lineupFor(zoneId, page.path).then(got => {
      if (!live) return
      setSaved(got ? { mine: got.mine } : null)
      if (got) { setT(got.lineup); setStart(got.lineup) }
      else if (pageIdx === startPage && current) { setT(current); setStart(current) }
    })
    return () => { live = false }
  }, [zoneId, page, pageIdx, startPage, current])

  useEffect(() => {
    const c = canvas.current
    if (!c) return
    const ctx = c.getContext('2d')!
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, c.width, c.height)
    ctx.setTransform(SHOW, 0, 0, SHOW, 0, 0)
    ctx.imageSmoothingEnabled = true
    ctx.drawImage(pageCanvas, 0, 0)
    // Map pixel px lands on page pixel dx + px * k (toGamePage).
    const k = t.s / map.scale
    const dx = t.ox + t.s * map.bounds.minX - map.pad * k
    const dy = t.oy - t.s * map.bounds.maxZ - map.pad * k
    ctx.globalAlpha = opacity
    ctx.drawImage(layers[show], dx, dy, map.width * k, map.height * k)
    ctx.globalAlpha = 1
  }, [t, opacity, show, pageCanvas, layers, map])

  // The share of the page's drawing on our walkable ground, a moment after each move.
  useEffect(() => {
    setScore(null)
    const id = window.setTimeout(() => setScore(pieceCover(map, page, handAlignment(page, t.s, t.ox, t.oy))), 250)
    return () => window.clearTimeout(id)
  }, [t, map, page])

  /** A client point -> page pixels. */
  const toPage = (cx: number, cy: number): [number, number] => {
    const r = canvas.current!.getBoundingClientRect()
    return [((cx - r.left) / r.width) * page.width, ((cy - r.top) / r.height) * page.height]
  }
  /** Scale by f round page point (px, py), which stays put. */
  const zoom = (f: number, px: number, py: number) =>
    setT(o => ({ s: o.s * f, ox: px - (px - o.ox) * f, oy: py - (py - o.oy) * f }))

  // The wheel needs a non-passive listener to keep the page from scrolling.
  useEffect(() => {
    const c = canvas.current
    if (!c) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const step = e.shiftKey ? 1.005 : 1.05
      const [px, py] = toPage(e.clientX, e.clientY)
      zoom(e.deltaY < 0 ? step : 1 / step, px, py)
    }
    c.addEventListener('wheel', onWheel, { passive: false })
    return () => c.removeEventListener('wheel', onWheel)
  })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return
      const n = e.shiftKey ? 0.2 : 1
      const g = pageGrid(page), mid = g.x0 + g.cell * 7.5, midY = g.y0 + g.cell * 7.5
      const move = (x: number, y: number) => setT(o => ({ ...o, ox: o.ox + x, oy: o.oy + y }))
      if (e.key === 'ArrowLeft') move(-n, 0)
      else if (e.key === 'ArrowRight') move(n, 0)
      else if (e.key === 'ArrowUp') move(0, -n)
      else if (e.key === 'ArrowDown') move(0, n)
      else if (e.key === '+' || e.key === '=') zoom(e.shiftKey ? 1.002 : 1.02, mid, midY)
      else if (e.key === '-' || e.key === '_') zoom(1 / (e.shiftKey ? 1.002 : 1.02), mid, midY)
      else if (e.key === 'Escape') close()
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // Saving stays here, for the next page; Close draws the map again.
  const save = async () => {
    setBusy(true)
    try { await saveLineup(zoneId, page.path, tRef.current, zoneName) } finally { setBusy(false) }
    setSaved({ mine: true }); setStart(tRef.current); setChanged(true)
    setDone(d => new Set(d).add(pageIdx))
    setNote(`Saved page ${pageLabel(pageIdx)}.`)
  }
  const forget = async () => {
    setBusy(true)
    let got: Awaited<ReturnType<typeof lineupFor>> = null
    try { await saveLineup(zoneId, page.path, null); got = await lineupFor(zoneId, page.path) } finally { setBusy(false) }
    setSaved(got ? { mine: got.mine } : null); setChanged(true)
    setDone(d => { const n = new Set(d); if (!got) n.delete(pageIdx); return n })
    setNote(`Forgot page ${pageLabel(pageIdx)}.`)
  }
  const close = () => onClose(changed ? pageIdx : null)
  useEffect(() => { setNote('') }, [pageIdx, t])

  return (
    <div className="map-view">
      <div className="map-bar">
        <strong>{zoneName}: line up by hand</strong>
        {pages.length > 1 && (
          <span className="map-pages">
            {pages.map((p, i) => (
              <button key={p.path} className={i === pageIdx ? 'active' : ''} onClick={() => setPageIdx(i)} title={`${p.name} — ${p.path}`}>
                {pageLabel(i)}{done.has(i) ? ' ✓' : ''}
              </button>
            ))}
          </span>
        )}
        <span className="map-pages" title="Which ground to draw: what's reachable from the zone's known walkable spots, or every floor in the zone (for floors and rooms nothing known reaches).">
          <button className={ground === 'reach' ? 'active' : ''} onClick={() => setGround('reach')}>Reachable</button>
          <button className={ground === 'all' ? 'active' : ''} onClick={showAll} disabled={drawingAll}>{drawingAll ? 'Drawing…' : 'All ground'}</button>
        </span>
        <span className="map-pages" title="What of our drawing to lay over the game's page.">
          <button className={show === 'outlines' ? 'active' : ''} onClick={() => setShow('outlines')}>Outlines</button>
          <button className={show === 'drawing' ? 'active' : ''} onClick={() => setShow('drawing')}>Drawing</button>
        </span>
        <label className="lineup-opacity" title="How strongly our drawing shows over the page.">
          See-through
          <input type="range" min={10} max={100} value={Math.round(opacity * 100)} onChange={e => setOpacity(Number(e.target.value) / 100)} />
        </label>
        <button onClick={() => setT(firstGuess(map, page))} title="Fit the ground drawn (reachable or all) into the page's grid, centred: a start for lining up.">Fit to page</button>
        <button onClick={() => setT(start)} title="Back to where this page started.">Start over</button>
        {saved?.mine && <button onClick={forget} disabled={busy} title="Forget your line-up for this page; the map is fitted automatically again.">Forget mine</button>}
        <button className="active" onClick={save} disabled={busy} title="Keep this line-up for this page: drawing the map uses it from now on. Stays open, for the next page.">Save line-up</button>
        <button onClick={close} title="Back to the map, drawn again with what you saved. Moves not saved are dropped.">Close</button>
      </div>
      <div className="map-canvas-wrap fit">
        <canvas
          ref={canvas}
          className="map-canvas lineup-canvas"
          width={page.width * SHOW}
          height={page.height * SHOW}
          onPointerDown={e => { drag.current = { x: e.clientX, y: e.clientY }; try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* keeps working without */ } }}
          onPointerMove={e => {
            const d = drag.current
            if (!d) return
            const r = e.currentTarget.getBoundingClientRect()
            const fx = page.width / r.width, fy = page.height / r.height
            const mx = (e.clientX - d.x) * fx, my = (e.clientY - d.y) * fy
            drag.current = { x: e.clientX, y: e.clientY }
            setT(o => ({ ...o, ox: o.ox + mx, oy: o.oy + my }))
          }}
          onPointerUp={() => { drag.current = null }}
          onPointerCancel={() => { drag.current = null }}
        />
      </div>
      <div className="hud map-hud">
        <strong>{page.name}</strong>
        <span>
          Drag to move · mouse wheel to scale (hold Shift for fine steps) · arrow keys nudge, +/− scale (Shift: fine) · Esc cancels
          {' · '}{score === null ? 'measuring…' : `${Math.round(score * 100)}% of the page's drawing on our walkable ground`}
          {note ? ` · ${note}` : saved ? (saved.mine ? ' · your saved line-up' : ' · built-in line-up') : ''}
          {` · scale ${t.s.toFixed(4)}, offset ${t.ox.toFixed(1)}, ${t.oy.toFixed(1)}`}
        </span>
      </div>
    </div>
  )
}
