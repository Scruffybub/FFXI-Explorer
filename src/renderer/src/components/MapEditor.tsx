import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MapStyle } from '../lib/mapMaker'
import type { ZoneExit } from '../lib/zoneExits'
import {
  drawEditOverlay, emptyEdits, hitTest, MARKER_KINDS, newId, parseEdits, toPage, toWorld,
  type EditDraft, type MapEdits, type MarkerKind, type PageFrame,
} from '../lib/mapEdits'

const NO_EXITS: ZoneExit[] = []

/**
 * The map maker's edit layer (stage 3, lib/mapEdits): tools for labels,
 * markers, routes and ink fixes over a drawn map, saved per zone as you go.
 */

export type EditTool = 'select' | 'label' | 'marker' | 'route' | 'ink' | 'erase'

const TOOLS: { tool: EditTool; label: string; tip: string }[] = [
  { tool: 'select', label: 'Select', tip: 'Pick a label, marker or route: drag to move, double-click to edit, Delete to remove.' },
  { tool: 'label', label: 'Label', tip: 'Click where a name should go, type it, press Enter.' },
  { tool: 'marker', label: 'Marker', tip: 'Click to place a marker of the chosen kind, then type an optional note.' },
  { tool: 'route', label: 'Route', tip: 'Click point by point; double-click or Enter to finish, Esc to cancel.' },
  { tool: 'ink', label: 'Draw wall', tip: 'Drag to draw a wall or ledge line the map missed.' },
  { tool: 'erase', label: 'Erase', tip: 'Drag over a line the map drew wrongly to remove it.' },
]

/** The zone's edits: loaded once a zone, saved (debounced) as they change, with undo. */
export function useMapEdits(zoneId: number | null) {
  const [edits, setEdits] = useState<MapEdits>(() => emptyEdits(zoneId ?? 0))
  const history = useRef<MapEdits[]>([])
  const loadedFor = useRef<number | null>(null)
  const saveTimer = useRef<number | null>(null)
  // Saved only after a change the user made: opening a zone writes nothing.
  const dirty = useRef(false)

  useEffect(() => {
    if (zoneId === null) return
    let cancelled = false
    loadedFor.current = null
    history.current = []
    dirty.current = false
    void window.ffxi.loadMapEdits(zoneId).then(text => {
      if (cancelled) return
      setEdits(parseEdits(text, zoneId))
      loadedFor.current = zoneId
    })
    return () => { cancelled = true }
  }, [zoneId])

  useEffect(() => {
    if (zoneId === null || loadedFor.current !== zoneId || !dirty.current) return
    if (saveTimer.current) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => { void window.ffxi.saveMapEdits(zoneId, JSON.stringify(edits)) }, 400)
  }, [edits, zoneId])

  /** Applies a change; `record` false joins it to the last undo step (a drag). */
  const update = useCallback((fn: (e: MapEdits) => MapEdits, record = true) => {
    dirty.current = true
    setEdits(prev => {
      if (record) {
        history.current.push(prev)
        if (history.current.length > 200) history.current.shift()
      }
      return fn(prev)
    })
  }, [])
  const undo = useCallback(() => {
    const prev = history.current.pop()
    if (prev) { dirty.current = true; setEdits(prev) }
  }, [])
  return { edits, update, undo }
}

export function MapEditToolbar({ tool, setTool, kind, setKind, selected, onDelete, onUndo, onExport, onImport, onClear, counts }: {
  tool: EditTool
  setTool: (t: EditTool) => void
  kind: MarkerKind
  setKind: (k: MarkerKind) => void
  selected: string | null
  onDelete: () => void
  onUndo: () => void
  onExport: () => void
  onImport: () => void
  onClear: () => void
  counts: string
}) {
  return (
    <div className="map-bar map-edit-bar">
      <span className="map-pages">
        {TOOLS.map(t => (
          <button key={t.tool} className={tool === t.tool ? 'active' : ''} title={t.tip} onClick={() => setTool(t.tool)}>{t.label}</button>
        ))}
      </span>
      {tool === 'marker' && (
        <select className="map-edit-kind" value={kind} onChange={e => setKind(e.target.value as MarkerKind)} title="Which kind of marker to place">
          {MARKER_KINDS.map(k => <option key={k.kind} value={k.kind}>{k.label}</option>)}
        </select>
      )}
      <span className="map-pages">
        <button onClick={onDelete} disabled={!selected} title="Remove the selected label, marker or route (Delete)">Delete</button>
        <button onClick={onUndo} title="Undo the last change (Ctrl+Z)">Undo</button>
      </span>
      <span className="map-edit-counts">{counts}</span>
      <span className="map-pages">
        <button onClick={onExport} title="Save these edits as a file to share (no game data in it)">Export edits</button>
        <button onClick={onImport} title="Load edits from a file someone exported">Import edits</button>
        <button onClick={onClear} title="Remove every edit on this zone">Clear all</button>
      </span>
    </div>
  )
}

/**
 * The overlay canvas, laid exactly over the map canvas, in page pixels. It
 * draws the edits and takes the mouse for the current tool.
 */
export function MapEditOverlay({ base, frame, edits, update, style, tool, kind, selected, setSelected, exits = NO_EXITS }: {
  base: HTMLCanvasElement | null
  frame: PageFrame
  edits: MapEdits
  update: (fn: (e: MapEdits) => MapEdits, record?: boolean) => void
  style: MapStyle
  tool: EditTool
  kind: MarkerKind
  selected: string | null
  /** The zone's own exits, drawn under the edits (not editable). */
  exits?: ZoneExit[]
  setSelected: (id: string | null) => void
}) {
  const ref = useRef<HTMLCanvasElement | null>(null)
  const [box, setBox] = useState({ left: 0, top: 0, width: 0, height: 0 })
  const [draft, setDraft] = useState<EditDraft>({})
  const [input, setInput] = useState<{ x: number; z: number; mode: 'label' | 'note' | 'edit-label'; id?: string; value: string } | null>(null)
  const drag = useRef<{ id: string; kind: 'label' | 'marker'; dx: number; dz: number; moved: boolean } | null>(null)
  // The ink stroke being drawn, kept outside React state so fast moves all count.
  const stroke = useRef<{ mode: 'draw' | 'erase'; points: [number, number][] } | null>(null)
  const W = base?.width ?? 0, H = base?.height ?? 0
  const s = Math.max(W, H)

  // Follow the map canvas's place and size on screen.
  useLayoutEffect(() => {
    if (!base) return
    const sync = () => setBox({ left: base.offsetLeft, top: base.offsetTop, width: base.clientWidth, height: base.clientHeight })
    sync()
    const ro = new ResizeObserver(sync)
    ro.observe(base)
    window.addEventListener('resize', sync)
    return () => { ro.disconnect(); window.removeEventListener('resize', sync) }
  }, [base, W, H])

  // Redraw on every change.
  useEffect(() => {
    const c = ref.current
    if (!c || !W) return
    c.width = W
    c.height = H
    const ctx = c.getContext('2d')!
    ctx.clearRect(0, 0, W, H)
    drawEditOverlay(ctx, frame, edits, style, s, { ...draft, selected }, exits)
  }, [frame, edits, style, draft, selected, W, H, s, exits])

  // Leaving a tool drops what was half done.
  useEffect(() => { setDraft({}); setInput(null) }, [tool])

  const pagePoint = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = ref.current!.getBoundingClientRect()
    return [((e.clientX - r.left) * W) / r.width, ((e.clientY - r.top) * H) / r.height]
  }
  const worldPoint = (e: { clientX: number; clientY: number }) => toWorld(frame, ...pagePoint(e))
  /** How far a click may miss, in world units (14 screen pixels). */
  const reach = () => (14 * W) / Math.max(1, box.width) / frame.map.scale

  const finishRoute = () => {
    const pts = draft.route
    if (pts && pts.length >= 2) update(e => ({ ...e, routes: [...e.routes, { id: newId(), points: pts }] }))
    setDraft({})
  }

  const onMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || input) return
    const [x, z] = worldPoint(e)
    if (tool === 'select') {
      const hit = hitTest(edits, x, z, reach())
      setSelected(hit?.id ?? null)
      if (hit && hit.kind !== 'route') {
        const item = hit.kind === 'label' ? edits.labels.find(l => l.id === hit.id) : edits.markers.find(m => m.id === hit.id)
        if (item) drag.current = { id: hit.id, kind: hit.kind, dx: item.x - x, dz: item.z - z, moved: false }
      }
    } else if (tool === 'ink' || tool === 'erase') {
      stroke.current = { mode: tool === 'ink' ? 'draw' : 'erase', points: [[x, z]] }
      setDraft({ ink: { ...stroke.current } })
    }
  }
  const onMouseMove = (e: React.MouseEvent) => {
    const [x, z] = worldPoint(e)
    if (drag.current) {
      const d = drag.current
      const nx = x + d.dx, nz = z + d.dz
      // One undo step for the whole drag: the first move records it.
      const first = !d.moved
      d.moved = true
      update(ed => d.kind === 'label'
        ? { ...ed, labels: ed.labels.map(l => (l.id === d.id ? { ...l, x: nx, z: nz } : l)) }
        : { ...ed, markers: ed.markers.map(m => (m.id === d.id ? { ...m, x: nx, z: nz } : m)) }, first)
    } else if (stroke.current) {
      const st = stroke.current, last = st.points[st.points.length - 1]
      if (Math.hypot(last[0] - x, last[1] - z) * frame.map.scale > 2) {
        st.points = [...st.points, [x, z]]
        setDraft({ ink: { ...st } })
      }
    } else if (tool === 'route' && draft.route) {
      setDraft({ ...draft, hover: [x, z] })
    }
  }
  const onMouseUp = () => {
    drag.current = null
    const st = stroke.current
    if (st) {
      stroke.current = null
      update(e => ({ ...e, ink: [...e.ink, { id: newId(), mode: st.mode, points: st.points }] }))
      setDraft({})
    }
  }
  const onClick = (e: React.MouseEvent) => {
    if (input) return
    const [x, z] = worldPoint(e)
    if (tool === 'label') setInput({ x, z, mode: 'label', value: '' })
    else if (tool === 'marker') {
      const id = newId()
      update(ed => ({ ...ed, markers: [...ed.markers, { id, x, z, kind, note: '' }] }))
      setSelected(id)
      setInput({ x, z, mode: 'note', id, value: '' })
    } else if (tool === 'route') {
      setDraft({ route: [...(draft.route ?? []), [x, z]], hover: [x, z] })
    }
  }
  const onDoubleClick = (e: React.MouseEvent) => {
    if (tool === 'route') { finishRoute(); return }
    if (tool !== 'select') return
    const [x, z] = worldPoint(e)
    const hit = hitTest(edits, x, z, reach())
    if (hit?.kind === 'label') {
      const l = edits.labels.find(q => q.id === hit.id)!
      setInput({ x: l.x, z: l.z, mode: 'edit-label', id: l.id, value: l.text })
    } else if (hit?.kind === 'marker') {
      const m = edits.markers.find(q => q.id === hit.id)!
      setInput({ x: m.x, z: m.z, mode: 'note', id: m.id, value: m.note })
    }
  }

  // Route keys: Enter finishes, Escape cancels.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (input) return
      if (tool === 'route' && e.key === 'Enter') finishRoute()
      if (e.key === 'Escape') { setDraft({}); setSelected(null) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const commitInput = () => {
    if (!input) return
    const v = input.value.trim()
    if (input.mode === 'label' && v) update(ed => ({ ...ed, labels: [...ed.labels, { id: newId(), x: input.x, z: input.z, text: v }] }))
    if (input.mode === 'edit-label' && input.id) {
      const id = input.id
      update(ed => (v ? { ...ed, labels: ed.labels.map(l => (l.id === id ? { ...l, text: v } : l)) } : { ...ed, labels: ed.labels.filter(l => l.id !== id) }))
    }
    if (input.mode === 'note' && input.id) {
      const id = input.id
      update(ed => ({ ...ed, markers: ed.markers.map(m => (m.id === id ? { ...m, note: v } : m)) }))
    }
    setInput(null)
  }

  const inputAt = input ? toPage(frame, input.x, input.z) : null
  return (
    <>
      <canvas
        ref={ref}
        className={`map-edit-overlay tool-${tool}`}
        style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
        onMouseLeave={onMouseUp}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
      />
      {input && inputAt && (
        <input
          className="map-edit-input"
          autoFocus
          placeholder={input.mode === 'note' ? 'Note (optional), Enter' : 'Label, Enter'}
          value={input.value}
          style={{ left: box.left + (inputAt[0] * box.width) / W, top: box.top + (inputAt[1] * box.height) / H }}
          onChange={e => setInput({ ...input, value: e.target.value })}
          onKeyDown={e => {
            if (e.key === 'Enter') commitInput()
            if (e.key === 'Escape') setInput(null)
            e.stopPropagation()
          }}
          onBlur={commitInput}
        />
      )}
    </>
  )
}
