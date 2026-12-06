import type { MapStyle, ZoneMap } from './mapMaker'
import { pageChrome } from './mapPage'

/**
 * The map maker's edit layer, stage 3 (2026-11-24): the user's own labels,
 * markers, routes and ink fixes on a drawn map (Ryan chose all four).
 *
 * Everything is kept in world positions (DAT x and z), so edits stay put
 * when the map is redrawn, restyled or (once maps are aligned) reframed.
 * Saved per zone as you edit (main process, userData/map-edits/<zone>.json)
 * and exported/imported as the same JSON. No game data goes in.
 *
 * Ink fixes change the drawn map itself (applyInkEdits, before the page is
 * composed): a drawn line becomes ink the page thickens like any wall; an
 * erased one takes the colour of the ground round it. Labels, markers and
 * routes are drawn over the page (drawEditOverlay), live while editing and
 * merged into the saved PNG.
 */

export type MarkerKind = 'note' | 'nm' | 'npc' | 'exit' | 'chest' | 'home'

export const MARKER_KINDS: { kind: MarkerKind; label: string }[] = [
  { kind: 'note', label: 'Note' },
  { kind: 'nm', label: 'NM spawn' },
  { kind: 'npc', label: 'NPC' },
  { kind: 'exit', label: 'Exit' },
  { kind: 'chest', label: 'Chest' },
  { kind: 'home', label: 'Home point' },
]

export interface MapLabel { id: string; x: number; z: number; text: string }
export interface MapMarker { id: string; x: number; z: number; kind: MarkerKind; note: string }
export interface MapRoute { id: string; points: [number, number][] }
export interface MapInk { id: string; mode: 'draw' | 'erase'; points: [number, number][] }

export interface MapEdits {
  version: 1
  zone: number
  labels: MapLabel[]
  markers: MapMarker[]
  routes: MapRoute[]
  ink: MapInk[]
}

export const emptyEdits = (zone: number): MapEdits => ({ version: 1, zone, labels: [], markers: [], routes: [], ink: [] })

export const newId = () => Math.random().toString(36).slice(2, 10)

/** Reads saved or imported edits, keeping only well-formed entries. */
export function parseEdits(text: string | null, zone: number): MapEdits {
  const out = emptyEdits(zone)
  if (!text) return out
  let raw: unknown
  try { raw = JSON.parse(text) } catch { return out }
  const o = raw as Partial<MapEdits>
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v)
  const pts = (p: unknown): [number, number][] =>
    Array.isArray(p) ? p.filter(q => Array.isArray(q) && num(q[0]) && num(q[1])).map(q => [q[0], q[1]] as [number, number]) : []
  for (const l of Array.isArray(o.labels) ? o.labels : []) {
    if (num(l?.x) && num(l?.z) && typeof l.text === 'string') out.labels.push({ id: String(l.id ?? newId()), x: l.x, z: l.z, text: l.text.slice(0, 200) })
  }
  for (const m of Array.isArray(o.markers) ? o.markers : []) {
    if (num(m?.x) && num(m?.z)) {
      const kind = MARKER_KINDS.some(k => k.kind === m.kind) ? m.kind : 'note'
      out.markers.push({ id: String(m.id ?? newId()), x: m.x, z: m.z, kind, note: typeof m.note === 'string' ? m.note.slice(0, 500) : '' })
    }
  }
  for (const r of Array.isArray(o.routes) ? o.routes : []) {
    const p = pts(r?.points)
    if (p.length >= 2) out.routes.push({ id: String(r.id ?? newId()), points: p })
  }
  for (const k of Array.isArray(o.ink) ? o.ink : []) {
    const p = pts(k?.points)
    if (p.length >= 1) out.ink.push({ id: String(k.id ?? newId()), mode: k.mode === 'erase' ? 'erase' : 'draw', points: p })
  }
  return out
}

/** World <-> page pixel for a composed page (its margin round the drawn map). */
export interface PageFrame { map: ZoneMap; margin: number }
export const toPage = (f: PageFrame, x: number, z: number): [number, number] =>
  [f.margin + f.map.pad + (x - f.map.bounds.minX) * f.map.scale, f.margin + f.map.pad + (f.map.bounds.maxZ - z) * f.map.scale]
export const toWorld = (f: PageFrame, px: number, py: number): [number, number] =>
  [f.map.bounds.minX + (px - f.margin - f.map.pad) / f.map.scale, f.map.bounds.maxZ - (py - f.margin - f.map.pad) / f.map.scale]

/** Ink-fix stroke widths in drawn-map pixels: a drawn line, an eraser. */
const DRAW_PX = 1
const ERASE_PX = 5

/**
 * The drawn map with the ink fixes applied (a copy; the original is kept for
 * redoing them). A drawn stroke sets ink along it; an erased one clears ink
 * and paints the ground colour found round the stroke.
 */
export function applyInkEdits(map: ZoneMap, edits: MapEdits): ZoneMap {
  if (!edits.ink.length) return map
  const ink = new Uint8Array(map.ink)
  const rgba = new Uint8ClampedArray(map.rgba)
  const W = map.width, H = map.height
  const at = (x: number, z: number): [number, number] => [map.pad + (x - map.bounds.minX) * map.scale, map.pad + (map.bounds.maxZ - z) * map.scale]
  for (const stroke of edits.ink) {
    const r = stroke.mode === 'erase' ? ERASE_PX : DRAW_PX
    const pts = stroke.points.map(p => at(p[0], p[1]))
    const visit = (fn: (i: number) => void) => {
      for (let k = 0; k < pts.length; k++) {
        const [x0, y0] = pts[k], [x1, y1] = pts[Math.min(k + 1, pts.length - 1)]
        const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)))
        for (let t = 0; t <= n; t++) {
          const cx = x0 + ((x1 - x0) * t) / n, cy = y0 + ((y1 - y0) * t) / n
          for (let dy = -r + 1; dy < r; dy++) for (let dx = -r + 1; dx < r; dx++) {
            const x = Math.round(cx + dx), y = Math.round(cy + dy)
            if (x >= 0 && y >= 0 && x < W && y < H && dx * dx + dy * dy < r * r) fn(y * W + x)
          }
        }
      }
    }
    if (stroke.mode === 'draw') { visit(i => { ink[i] = 1 }); continue }
    // Erase: the ground colour is the average of the un-inked pixels round the stroke.
    let sr = 0, sg = 0, sb = 0, n = 0
    const touched = new Set<number>()
    visit(i => touched.add(i))
    for (const i of touched) {
      const x = i % W
      for (const j of [i - 2 * r, i + 2 * r, i - 2 * r * W, i + 2 * r * W]) {
        const jx = j % W
        if (j < 0 || j >= W * H || Math.abs(jx - x) > 3 * r || ink[j]) continue
        sr += rgba[j * 4]; sg += rgba[j * 4 + 1]; sb += rgba[j * 4 + 2]; n++
      }
    }
    const c = n ? [sr / n, sg / n, sb / n] : null
    for (const i of touched) {
      ink[i] = 0
      if (c && map.ink[i]) {
        rgba[i * 4] = c[0]; rgba[i * 4 + 1] = c[1]; rgba[i * 4 + 2] = c[2]
      }
    }
  }
  return { ...map, ink, rgba }
}

/** In-progress work drawn with the edits: a route or ink stroke being made, and the selection. */
export interface EditDraft { route?: [number, number][]; ink?: { mode: 'draw' | 'erase'; points: [number, number][] }; selected?: string | null; hover?: [number, number] | null }

/**
 * Draws labels, routes and markers over a composed page (2D context in page
 * pixels). `s` is the page's longer side, which sizes everything.
 */
export function drawEditOverlay(ctx: CanvasRenderingContext2D, f: PageFrame, edits: MapEdits, style: MapStyle, s: number, draft: EditDraft = {}, exits: { x: number; z: number; name: string; label: boolean; dir?: [number, number] }[] = []) {
  const parch = style === 'parchment'
  const ink = parch ? 'rgb(86,52,26)' : 'rgb(40,40,48)'
  const halo = parch ? 'rgba(236,222,180,0.9)' : 'rgba(252,251,248,0.9)'
  const routeCol = parch ? 'rgb(150,40,30)' : 'rgb(200,60,40)'
  const lw = Math.max(2, s / 500)

  // Routes: dashed lines with arrowheads at each turn and the end.
  const route = (pts: [number, number][], live: boolean) => {
    if (pts.length < 1) return
    const p = pts.map(q => toPage(f, q[0], q[1]))
    ctx.save()
    ctx.strokeStyle = routeCol
    ctx.fillStyle = routeCol
    ctx.lineWidth = lw
    ctx.lineJoin = 'round'
    ctx.setLineDash([lw * 3, lw * 2])
    ctx.beginPath()
    p.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
    if (live && draft.hover) { const [hx, hy] = toPage(f, draft.hover[0], draft.hover[1]); ctx.lineTo(hx, hy) }
    ctx.stroke()
    ctx.setLineDash([])
    for (let k = 1; k < p.length; k++) {
      const [x0, y0] = p[k - 1], [x1, y1] = p[k]
      const a = Math.atan2(y1 - y0, x1 - x0), h = lw * 4
      const mx = k === p.length - 1 ? x1 : (x0 + x1) / 2, my = k === p.length - 1 ? y1 : (y0 + y1) / 2
      ctx.beginPath()
      ctx.moveTo(mx, my)
      ctx.lineTo(mx - h * Math.cos(a - 0.45), my - h * Math.sin(a - 0.45))
      ctx.lineTo(mx - h * Math.cos(a + 0.45), my - h * Math.sin(a + 0.45))
      ctx.closePath()
      ctx.fill()
    }
    ctx.beginPath(); ctx.arc(p[0][0], p[0][1], lw * 1.6, 0, Math.PI * 2); ctx.fill()
    ctx.restore()
  }
  for (const r of edits.routes) route(r.points, false)
  if (draft.route) route(draft.route, true)

  // An ink stroke being drawn.
  if (draft.ink && draft.ink.points.length) {
    ctx.save()
    ctx.strokeStyle = draft.ink.mode === 'draw' ? ink : 'rgba(220,40,40,0.5)'
    ctx.lineWidth = draft.ink.mode === 'draw' ? Math.max(1.5, s / 900) : ERASE_PX * 2
    ctx.lineCap = 'round'
    ctx.beginPath()
    draft.ink.points.forEach((q, k) => { const [x, y] = toPage(f, q[0], q[1]); k ? ctx.lineTo(x, y) : ctx.moveTo(x, y) })
    ctx.stroke()
    ctx.restore()
  }

  // The zone's own exits (lib/zoneExits): an arrow the way out, as the
  // game's pages draw them, and past its tip the zone it leads to (one of
  // each group). Under the player's own markers.
  const mr = s * 0.011
  const arrows = exits.map(e => {
    const [x, y] = toPage(f, e.x, e.z)
    const [dx, dy] = e.dir ? [e.dir[0], -e.dir[1]] : [1, 0]
    return { e, x, y, dx, dy }
  })
  for (const a of arrows) exitArrow(ctx, a.x, a.y, a.dx, a.dy, mr, style)
  // The names dodge each other, the arrows, the player's markers and the
  // page edge: the first free spot of a few round the arrow, past its tip first.
  const px = s * 0.012
  const taken: Box[] = arrows.map(a => grow(span([a.x, a.y], [a.x + a.dx * mr * 2, a.y + a.dy * mr * 2]), mr * 0.8))
  for (const m of edits.markers) { const [x, y] = toPage(f, m.x, m.z); taken.push([x - mr, y - mr, x + mr, y + mr]) }
  const chrome = pageChrome(f.map, f.margin)
  const page: Box = chrome.frame
  taken.push(...chrome.keepOff)
  ctx.save()
  ctx.font = fontFor(px, parch, false)
  arrows.forEach((a, k) => {
    if (!a.e.label) return
    const w = ctx.measureText(a.e.name).width
    const spots = nameSpots(a.x, a.y, a.dx, a.dy, mr, px, w)
    // (Its own arrow's box is left out: the spots are placed clear of the arrow itself.)
    const score = (b: Box) => (inside(b, page) ? 0 : 1e9) + taken.reduce((t, o, j) => t + (j === k ? 0 : overlap(b, o)), 0)
    let best = spots[0], bestScore = score(spots[0].box)
    for (const sp of spots.slice(1)) { if (bestScore === 0) break; const sc = score(sp.box); if (sc < bestScore) { best = sp; bestScore = sc } }
    taken.push(best.box)
    text(ctx, a.e.name, best.x, best.y, px, ink, halo, best.align, parch, false)
  })
  ctx.restore()

  // Markers, with their notes beside them.
  for (const m of edits.markers) {
    const [x, y] = toPage(f, m.x, m.z)
    markerGlyph(ctx, m.kind, x, y, mr, parch)
    if (m.note) text(ctx, m.note, x + mr * 1.6, y, s * 0.013, ink, halo, 'left', parch, false)
    if (draft.selected === m.id) selection(ctx, x, y, mr * 1.8)
  }

  // Labels.
  for (const l of edits.labels) {
    const [x, y] = toPage(f, l.x, l.z)
    text(ctx, l.text, x, y, s * 0.02, ink, halo, 'center', parch, true)
    if (draft.selected === l.id) selection(ctx, x, y, s * 0.02)
  }
  for (const r of edits.routes) {
    if (draft.selected !== r.id) continue
    for (const q of r.points) { const [x, y] = toPage(f, q[0], q[1]); selection(ctx, x, y, lw * 3) }
  }
}

const fontFor = (px: number, parch: boolean, label: boolean) =>
  `${parch ? (label ? 'italic ' : '') : label ? '600 ' : ''}${Math.round(px)}px ${parch ? 'Georgia, "Times New Roman", serif' : '"Segoe UI", Arial, sans-serif'}`

/** A page rectangle: left, top, right, bottom. */
type Box = [number, number, number, number]
const span = (a: [number, number], b: [number, number]): Box => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]
const grow = (b: Box, d: number): Box => [b[0] - d, b[1] - d, b[2] + d, b[3] + d]
const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]))
const inside = (a: Box, b: Box) => a[0] >= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] <= b[3]

/**
 * Where an exit's name may go, best first: past the arrow's tip on the side
 * it points to, then the tip's other sides, then round the arrow's foot.
 * Each with the box the text (and its halo) covers.
 */
function nameSpots(x: number, y: number, dx: number, dy: number, mr: number, px: number, w: number): { x: number; y: number; align: CanvasTextAlign; box: Box }[] {
  const h = px * 1.15, gap = mr * 0.4
  const at = (ax: number, ay: number, side: 'r' | 'l' | 'u' | 'd', v = px * 0.9) => {
    switch (side) {
      case 'r': return { x: ax + gap, y: ay, align: 'left' as const, box: [ax + gap, ay - h / 2, ax + gap + w, ay + h / 2] as Box }
      case 'l': return { x: ax - gap, y: ay, align: 'right' as const, box: [ax - gap - w, ay - h / 2, ax - gap, ay + h / 2] as Box }
      case 'u': return { x: ax, y: ay - v, align: 'center' as const, box: [ax - w / 2, ay - v - h / 2, ax + w / 2, ay - v + h / 2] as Box }
      case 'd': return { x: ax, y: ay + v, align: 'center' as const, box: [ax - w / 2, ay + v - h / 2, ax + w / 2, ay + v + h / 2] as Box }
    }
  }
  const tx = x + dx * mr * 2.1, ty = y + dy * mr * 2.1
  const ahead: 'r' | 'l' | 'u' | 'd' = Math.abs(dx) >= 0.5 ? (dx > 0 ? 'r' : 'l') : dy > 0 ? 'd' : 'u'
  const back = { r: 'l', l: 'r', u: 'd', d: 'u' } as const
  const across: ('r' | 'l' | 'u' | 'd')[] = ahead === 'r' || ahead === 'l' ? ['u', 'd'] : ['r', 'l']
  // Beside the arrow, clear of its head (half-width 0.8 mr).
  const fx = x - dx * mr * 0.6, fy = y - dy * mr * 0.6, clear = px * 0.6 + mr * 0.8
  return [at(tx, ty, ahead), ...across.map(sd => at(tx, ty, sd, clear)), ...across.map(sd => at(fx, fy, sd, clear)), at(fx, fy, back[ahead])]
}

function text(ctx: CanvasRenderingContext2D, t: string, x: number, y: number, px: number, ink: string, halo: string, align: CanvasTextAlign, parch: boolean, label: boolean) {
  ctx.save()
  ctx.font = fontFor(px, parch, label)
  ctx.textAlign = align
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'
  ctx.lineWidth = px * 0.28
  ctx.strokeStyle = halo
  ctx.strokeText(t, x, y)
  ctx.fillStyle = ink
  ctx.fillText(t, x, y)
  ctx.restore()
}

function selection(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.save()
  ctx.strokeStyle = 'rgba(40,120,255,0.9)'
  ctx.lineWidth = 2
  ctx.setLineDash([5, 4])
  ctx.strokeRect(x - r, y - r, r * 2, r * 2)
  ctx.restore()
}

/** An exit: an arrow from (x, y) along (dx, dy) (page, unit), in the exit marker's green; black on white for colouring in. */
function exitArrow(ctx: CanvasRenderingContext2D, x: number, y: number, dx: number, dy: number, r: number, style: MapStyle) {
  const parch = style === 'parchment', outline = style === 'outline'
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(Math.atan2(dy, dx))
  // Shaft from just behind the line to the head; the head past it.
  const w = r * 0.32, len = r * 2, head = r * 0.9
  ctx.beginPath()
  ctx.moveTo(-r * 0.4, -w)
  ctx.lineTo(len - head, -w)
  ctx.lineTo(len - head, -r * 0.8)
  ctx.lineTo(len, 0)
  ctx.lineTo(len - head, r * 0.8)
  ctx.lineTo(len - head, w)
  ctx.lineTo(-r * 0.4, w)
  ctx.closePath()
  ctx.fillStyle = outline ? '#fff' : parch ? 'rgb(70,120,60)' : 'rgb(50,150,80)'
  ctx.strokeStyle = outline ? '#000' : parch ? 'rgb(70,42,20)' : 'rgb(30,30,36)'
  ctx.lineWidth = Math.max(1.5, r / 5)
  ctx.lineJoin = 'round'
  ctx.fill()
  ctx.stroke()
  ctx.restore()
}

/** A marker's symbol, centred on (x, y). */
function markerGlyph(ctx: CanvasRenderingContext2D, kind: MarkerKind, x: number, y: number, r: number, parch: boolean) {
  const edge = parch ? 'rgb(70,42,20)' : 'rgb(30,30,36)'
  const fill: Record<MarkerKind, string> = {
    note: parch ? 'rgb(214,170,60)' : 'rgb(240,190,40)',
    nm: parch ? 'rgb(170,40,30)' : 'rgb(215,50,40)',
    npc: parch ? 'rgb(60,90,150)' : 'rgb(50,110,210)',
    exit: parch ? 'rgb(70,120,60)' : 'rgb(50,150,80)',
    chest: parch ? 'rgb(150,100,50)' : 'rgb(170,110,50)',
    home: parch ? 'rgb(80,150,170)' : 'rgb(60,180,210)',
  }
  ctx.save()
  ctx.translate(x, y)
  ctx.fillStyle = fill[kind]
  ctx.strokeStyle = edge
  ctx.lineWidth = Math.max(1.5, r / 5)
  ctx.beginPath()
  switch (kind) {
    case 'nm': // a diamond with "!"
      ctx.moveTo(0, -r); ctx.lineTo(r, 0); ctx.lineTo(0, r); ctx.lineTo(-r, 0); ctx.closePath(); break
    case 'home': // a crystal
      ctx.moveTo(0, -r * 1.2); ctx.lineTo(r * 0.6, 0); ctx.lineTo(0, r * 1.2); ctx.lineTo(-r * 0.6, 0); ctx.closePath(); break
    case 'chest': // a box
      ctx.rect(-r * 0.9, -r * 0.65, r * 1.8, r * 1.3); break
    case 'exit': // an arch
      ctx.moveTo(-r * 0.75, r); ctx.lineTo(-r * 0.75, -r * 0.1); ctx.arc(0, -r * 0.1, r * 0.75, Math.PI, 0); ctx.lineTo(r * 0.75, r); ctx.closePath(); break
    case 'note': // a pin
      ctx.arc(0, -r * 0.35, r * 0.65, Math.PI * 0.85, Math.PI * 0.15); ctx.lineTo(0, r); ctx.closePath(); break
    default: // npc: a disc
      ctx.arc(0, 0, r * 0.85, 0, Math.PI * 2)
  }
  ctx.fill()
  ctx.stroke()
  ctx.fillStyle = 'rgba(255,255,255,0.95)'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = `700 ${Math.round(r * 1.1)}px "Segoe UI", Arial, sans-serif`
  if (kind === 'nm') ctx.fillText('!', 0, r * 0.05)
  if (kind === 'npc') { ctx.beginPath(); ctx.arc(0, -r * 0.25, r * 0.25, 0, Math.PI * 2); ctx.fill(); ctx.fillRect(-r * 0.38, r * 0.05, r * 0.76, r * 0.4) }
  if (kind === 'chest') { ctx.fillRect(-r * 0.9, -r * 0.12, r * 1.8, r * 0.18) }
  ctx.restore()
}

/** The edit nearest a world point within `reach` world units: labels and markers by their point, routes by their lines. */
export function hitTest(edits: MapEdits, x: number, z: number, reach: number): { kind: 'label' | 'marker' | 'route'; id: string } | null {
  let best: { kind: 'label' | 'marker' | 'route'; id: string; d: number } | null = null
  const consider = (kind: 'label' | 'marker' | 'route', id: string, d: number) => { if (d <= reach && (!best || d < best.d)) best = { kind, id, d } }
  for (const m of edits.markers) consider('marker', m.id, Math.hypot(m.x - x, m.z - z))
  for (const l of edits.labels) consider('label', l.id, Math.hypot(l.x - x, l.z - z) * 0.8)
  for (const r of edits.routes) {
    for (let k = 1; k < r.points.length; k++) {
      const [ax, az] = r.points[k - 1], [bx, bz] = r.points[k]
      const vx = bx - ax, vz = bz - az, len = vx * vx + vz * vz || 1
      const t = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / len))
      consider('route', r.id, Math.hypot(ax + vx * t - x, az + vz * t - z))
    }
  }
  return best ? { kind: (best as { kind: 'label' | 'marker' | 'route' }).kind, id: (best as { id: string }).id } : null
}
