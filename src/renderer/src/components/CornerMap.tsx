import { useEffect, useMemo, useRef, useState } from 'react'
import type { ZoneEntry } from '../lib/zoneList'
import { composeMapPage } from '../lib/mapPage'
import { applyInkEdits, drawEditOverlay, toPage, type PageFrame } from '../lib/mapEdits'
import { toGamePage } from '../lib/mapAlign'
import { exitsOnMap, type ZoneExit } from '../lib/zoneExits'
import { CENSUS, fitZoneMap, loadMapPages, pageLabel, readZoneCollision, type FittedMap, type MapPage } from '../lib/zoneMapFit'
import { useMapEdits } from './MapEditor'
import { viewPose } from '../lib/viewPose'

/**
 * The zone's map in a corner of the 3D view, with where you are on it (map
 * maker stage 4, 2026-12-08; Ryan's "in-app navigation"). The map is the
 * one Models → Maps draws (lib/zoneMapFit: the same search and fit, shared
 * for the session), clean style, with your labels, markers, routes and the
 * zone's exits; or the game's own page, where the zone lines up with one.
 * The arrow is you: the walking body in walk mode, else the camera.
 */

type State =
  | { status: 'working'; note: string }
  | { status: 'ready'; fitted: FittedMap; image: { width: number; height: number; rgba: Uint8ClampedArray }; frame: PageFrame }
  | { status: 'error'; message: string }

/** How often the arrow is redrawn, per second: smooth enough, and cheap. */
const ARROW_HZ = 20
/** As close as the wheel goes: a few grid squares across. */
const MAX_ZOOM = 8

export default function CornerMap({ ffxiPath, zone, onClose }: { ffxiPath: string; zone: ZoneEntry; onClose: () => void }) {
  const [pages, setPages] = useState<MapPage[] | null>(null)
  // The page asked for; the search may settle on another (the one that fits).
  const [want, setWant] = useState(0)
  // Set once you step through the pages: the page you asked for may not be the one shown.
  const [picked, setPicked] = useState(false)
  const [state, setState] = useState<State>({ status: 'working', note: 'Reading the map…' })
  const [view, setView] = useState<'drawn' | 'game'>('drawn')
  const [big, setBig] = useState(false)
  const [got, setFitted] = useState<{ fitted: FittedMap; exits: ZoneExit[] } | null>(null)
  const { edits } = useMapEdits(zone.id)
  const viewRef = useRef<HTMLCanvasElement | null>(null)
  // 1 shows the whole page (wheel to zoom); a ref, as the drawing timer reads it.
  const zoom = useRef(1)
  const redraw = useRef(() => {})
  const run = useRef(0)

  useEffect(() => {
    let cancelled = false
    setPages(null)
    setFitted(null)
    setWant(0)
    setPicked(false)
    loadMapPages(ffxiPath, zone).then(got => { if (!cancelled) setPages(got.status === 'ready' ? got.pages : []) })
    return () => { cancelled = true }
  }, [ffxiPath, zone])

  // Draw and line up (the Maps tab's search; quick once either has done this page).
  useEffect(() => {
    if (!pages) return
    const token = ++run.current
    const cancelled = () => token !== run.current
    setState({ status: 'working', note: 'Drawing the map…' })
    ;(async () => {
      try {
        const cached = await readZoneCollision(ffxiPath, zone)
        // Let the note paint before the drawing holds the thread.
        await new Promise(r => setTimeout(r, 30))
        if (cancelled()) return
        const fitted = await fitZoneMap({
          ffxiPath, zoneId: zone.id, pages, want, style: 'clean', cached,
          say: note => { if (!cancelled()) setState({ status: 'working', note }) }, cancelled,
        })
        if (!fitted || cancelled()) return
        setFitted({ fitted, exits: cached.exits })
        // Census: what the corner map drew, and where you are, for the harness.
        if (CENSUS) Object.assign(window, { __viewPose: viewPose, __cornerMap: { fitted, exits: cached.exits } })
        if (!fitted.align) setView('drawn')
      } catch (err) {
        if (!cancelled()) setState({ status: 'error', message: err instanceof Error ? err.message : String(err) })
      }
    })()
    return () => { run.current++ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pages, want])

  // The page, with the labels, markers, routes and exits drawn into it.
  useEffect(() => {
    if (!got) return
    const { fitted, exits } = got
    const page = composeMapPage(applyInkEdits(fitted.map, edits), { style: 'clean', title: zone.name })
    const frame: PageFrame = { map: fitted.map, margin: page.margin }
    const c = document.createElement('canvas')
    c.width = page.width; c.height = page.height
    const ctx = c.getContext('2d')!
    const img = ctx.createImageData(page.width, page.height)
    img.data.set(page.rgba)
    ctx.putImageData(img, 0, 0)
    drawEditOverlay(ctx, frame, edits, 'clean', Math.max(page.width, page.height), {}, exitsOnMap(fitted.map, exits))
    const rgba = ctx.getImageData(0, 0, page.width, page.height).data
    setState({ status: 'ready', fitted, image: { width: page.width, height: page.height, rgba }, frame })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [got, edits])

  const ready = state.status === 'ready' ? state : null
  const pageIndex = ready && ready.fitted.gameIndex >= 0 ? ready.fitted.gameIndex : want
  const game = ready?.fitted.align && pages ? pages[ready.fitted.gameIndex] ?? null : null
  const showGame = view === 'game' && !!game
  const shown = ready ? (showGame ? game! : ready.image) : null

  // The page as a picture to draw from, made when it or the view changes.
  const source = useMemo(() => {
    if (!shown) return null
    const c = document.createElement('canvas')
    c.width = shown.width; c.height = shown.height
    const ctx = c.getContext('2d')!
    const img = ctx.createImageData(shown.width, shown.height)
    img.data.set(shown.rgba)
    ctx.putImageData(img, 0, 0)
    return c
  }, [shown])

  // The page and the arrow, redrawn on a timer when you move. At zoom 1 the
  // whole page shows; closer in, the map follows you (kept within the page).
  useEffect(() => {
    const c = viewRef.current
    if (!c || !ready || !source) return
    const ctx = c.getContext('2d')!
    const align = ready.fitted.align
    const toPx = (x: number, z: number): [number, number] =>
      showGame && align ? toGamePage(align, x, z) : toPage(ready.frame, x, z)
    let last = ''
    const draw = (force = false) => {
      const rect = c.getBoundingClientRect()
      const dpr = window.devicePixelRatio || 1
      const cw = Math.max(1, Math.round(rect.width * dpr)), ch = Math.max(1, Math.round(rect.height * dpr))
      const { x, z, dirX, dirZ, valid } = viewPose
      const key = `${cw}|${ch}|${zoom.current}|${valid ? `${x}|${z}|${dirX}|${dirZ}` : '-'}`
      if (!force && key === last) return
      last = key
      if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch }
      const W = source.width, H = source.height
      const s = Math.min(cw / W, ch / H) * zoom.current
      const [px, py] = valid ? toPx(x, z) : [W / 2, H / 2]
      let cx = W / 2, cy = H / 2
      if (zoom.current > 1) {
        const hw = cw / s / 2, hh = ch / s / 2
        if (hw * 2 < W) cx = Math.min(Math.max(px, hw), W - hw)
        if (hh * 2 < H) cy = Math.min(Math.max(py, hh), H - hh)
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, cw, ch)
      ctx.imageSmoothingQuality = 'high'
      ctx.setTransform(s, 0, 0, s, cw / 2 - cx * s, ch / 2 - cy * s)
      ctx.drawImage(source, 0, 0)
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      if (!valid) return
      // You, a constant size on screen; held at the edge, faded, when off the page shown.
      const inset = 10 * dpr
      let ax = cw / 2 + (px - cx) * s, ay = ch / 2 + (py - cy) * s
      const off = ax < 0 || ay < 0 || ax > cw || ay > ch
      ax = Math.min(cw - inset, Math.max(inset, ax)); ay = Math.min(ch - inset, Math.max(inset, ay))
      // North is up on both pages: zone +z is page up.
      ctx.save()
      ctx.translate(ax, ay)
      ctx.rotate(Math.atan2(-dirZ, dirX))
      const L = 9 * dpr, Wd = 6 * dpr
      ctx.beginPath()
      ctx.moveTo(L, 0)
      ctx.lineTo(-L * 0.7, Wd)
      ctx.lineTo(-L * 0.35, 0)
      ctx.lineTo(-L * 0.7, -Wd)
      ctx.closePath()
      ctx.globalAlpha = off ? 0.55 : 1
      ctx.fillStyle = 'rgb(220, 40, 40)'
      ctx.strokeStyle = 'white'
      ctx.lineWidth = 2 * dpr
      ctx.stroke()
      ctx.fill()
      ctx.restore()
    }
    draw(true)
    redraw.current = () => draw(true)
    const t = window.setInterval(draw, 1000 / ARROW_HZ)
    return () => window.clearInterval(t)
  }, [ready, source, showGame])

  // Scroll to zoom (not passive, so the page doesn't scroll instead).
  useEffect(() => {
    const c = viewRef.current
    if (!c) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      zoom.current = Math.min(MAX_ZOOM, Math.max(1, zoom.current * (e.deltaY < 0 ? 1.25 : 0.8)))
      if (zoom.current < 1.05) zoom.current = 1
      redraw.current()
    }
    c.addEventListener('wheel', onWheel, { passive: false })
    return () => c.removeEventListener('wheel', onWheel)
  }, [ready])

  const many = (pages?.length ?? 0) > 1
  const labelOf = (i: number) => (pages && pages[i] ? pageLabel(pages[i], i) : '')
  const label = labelOf(pageIndex)
  // The arrows step through every page, from the one asked for.
  const base = picked ? want : pageIndex
  const step = (d: number) => { setPicked(true); setWant(base + d) }
  const notice = picked && ready && ready.fitted.gameIndex !== want
    ? ready.fitted.gameIndex >= 0
      ? `Page ${labelOf(want)} doesn't line up with the zone; showing page ${label}, which does.`
      : `Page ${labelOf(want)} doesn't line up with the zone; the map is drawn on its own grid.`
    : null
  const note = state.status === 'working' ? state.note : state.status === 'error' ? state.message : ready!.fitted.alignNote

  return (
    <div className={'corner-map' + (big ? ' big' : '')} onMouseDown={e => e.stopPropagation()}>
      <div className="corner-map-head">
        <span className="corner-map-title" title={note}>{zone.name}{many ? ` · p. ${label}` : ''}</span>
        {many && (
          <>
            <button disabled={base <= 0} onClick={() => step(-1)} title="Previous page">◀</button>
            <button disabled={!pages || base >= pages.length - 1} onClick={() => step(1)} title="Next page">▶</button>
          </>
        )}
        <button
          className={showGame ? 'on' : ''}
          disabled={!game}
          onClick={() => setView(v => (v === 'game' ? 'drawn' : 'game'))}
          title={game ? "Switch between the drawn map and the game's own page" : "The game has no page this zone lines up with, so only the drawn map is shown"}
        >Game's page</button>
        <button onClick={() => setBig(b => !b)} title={big ? 'Smaller map' : 'Bigger map'}>{big ? '⤡' : '⤢'}</button>
        <button onClick={onClose} title="Hide the map (M)">×</button>
      </div>
      {notice && <div className="corner-map-notice">{notice}</div>}
      <div className="corner-map-body">
        {ready ? (
          <>
            <canvas ref={viewRef} className="corner-map-page" title="Scroll to zoom in; closer in, the map follows you" />
          </>
        ) : (
          <div className="corner-map-note">{state.status === 'working' && <div className="spinner" />}<p>{note}</p></div>
        )}
      </div>
    </div>
  )
}
