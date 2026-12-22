import { useState, useEffect, useMemo, useCallback, useRef, useSyncExternalStore } from 'react'
import { ZONES, zoneById, type ZoneEntry } from './lib/zoneList'
import { expansionFor } from './lib/zoneExpansion'
import { typicalWeather } from './lib/weatherTypes'
import { parseZoneFile, parseTexturesFromDat, parseMinimapDat, parseSystemEffects, type ParsedZone, type SystemEffects } from './lib/ffxi-dat'
import ZoneViewer, { type MapScale } from './components/ZoneViewer'
import UpdateNotice from './components/UpdateNotice'
import ControlPanel from './components/ControlPanel'
import ModelBrowser from './components/ModelBrowser'
import LookPicker from './components/LookPicker'
import { applyLook, loadClassicKit, saveLook, savedLook, saveText, savedText, type ClassicKit, type UiLook, type UiText } from './lib/uiLook'
import { exportZoneGlb, hasZoneMeshes } from './lib/zoneExport'
import * as THREE from 'three'
import { composeCharacter, loadMovementClips, type CharacterSpec, type ComposedCharacter, type MovementClips } from './lib/characterModel'
import {
  DEFAULT_LIGHTING, DEFAULT_POST, DEFAULT_SCENE, DEFAULT_POINT_LIGHTS,
  NEW_POINT_LIGHT, PRESETS,
  type LightingSettings, type PointLightSettings, type PointLightSpec,
  type PostSettings, type SceneSettings, type SurfaceInfo,
  DEFAULT_MUSIC, type MusicSettings,
} from './lib/settings'
import { ZoneMusicPlayer, type MusicStatus } from './lib/zoneMusic'
import { setSoundRoot } from './lib/footstepSounds'
import { GpuSuggestion } from './components/GpuSuggestion'
import { setRenderScale } from './lib/renderScale'
import { cutsceneStore, setCutscenePlayerRace } from './lib/cutscene'
import { mergeRooms, roomFileIds } from './lib/zoneRooms'
import { fileIdPath } from './lib/fileTable'
import { CutsceneOverlay } from './components/CutscenePlayer'
import CornerMap from './components/CornerMap'

const AO_QUALITY_KEY = 'ffxi-explorer.aoQuality'
function savedAoQuality(): PostSettings['aoQuality'] {
  try { return localStorage.getItem(AO_QUALITY_KEY) === 'fast' ? 'fast' : 'standard' } catch { return 'standard' }
}
import type { UpdateInfo } from '../../preload/index'

/** Where the 'check for updates on startup' preference is remembered. */
const UPDATE_PREF_KEY = 'ffxi-explorer.checkUpdates'

type LoadState =
  | { status: 'idle' }
  | { status: 'loading'; message: string }
  | { status: 'ready'; zone: ParsedZone }
  | { status: 'error'; message: string }

export default function App() {
  const [ffxiPath, setFfxiPath] = useState<string | null>(null)
  // Sound effects (footsteps) read from the same install.
  useEffect(() => { setSoundRoot(ffxiPath) }, [ffxiPath])
  const [detecting, setDetecting] = useState(true)
  const [pickError, setPickError] = useState<string | null>(null)

  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<ZoneEntry | null>(null)
  const [load, setLoad] = useState<LoadState>({ status: 'idle' })

  const [lighting, setLighting] = useState<LightingSettings>(DEFAULT_LIGHTING)
  // AO quality is a performance choice, like render resolution: remembered per
  // viewer, and kept when a preset or a reset changes the rest of the look.
  const [post, setPost] = useState<PostSettings>(() => ({ ...DEFAULT_POST, aoQuality: savedAoQuality() }))
  useEffect(() => { try { localStorage.setItem(AO_QUALITY_KEY, post.aoQuality) } catch { /* not remembered */ } }, [post.aoQuality])
  const [scene, setScene] = useState<SceneSettings>(DEFAULT_SCENE)
  // Weather states the loaded zone carries geometry for. Reported by
  // ZoneViewer once the zone is parsed, because it is a property of the zone
  // file rather than a setting — every zone stores a different set.
  const [weatherStates, setWeatherStates] = useState<string[]>([])
  const [mapScale, setMapScale] = useState<MapScale | null>(null)
  // ?music=1 turns it on at startup so harnesses can exercise the path; a
  // headless run hears nothing, but the status says whether it got there.
  const [music, setMusic] = useState<MusicSettings>(() => ({
    ...DEFAULT_MUSIC,
    enabled: typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('music') === '1',
    sounds: typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('sounds') === '1',
  }))
  const [musicStatus, setMusicStatusRaw] = useState<MusicStatus>({ state: 'silent' })
  const setMusicStatus = useCallback((s: MusicStatus) => {
    console.log('[MUSIC] ' + JSON.stringify(s))
    setMusicStatusRaw(s)
  }, [])
  const musicPlayer = useRef<ZoneMusicPlayer | null>(null)
  // A cutscene's own music (op 0x5C) and its volume (0x5D), while one runs.
  const sceneMusic = useSyncExternalStore(cutsceneStore.subscribe, () => cutsceneStore.get().sceneMusic)
  const sceneVolume = useSyncExternalStore(cutsceneStore.subscribe, () => cutsceneStore.get().sceneVolume)
  // Volume rides the gain node directly, so dragging the slider does not
  // reload or restart the track.
  useEffect(() => {
    musicPlayer.current?.setVolume(sceneMusic !== null ? music.volume * sceneVolume : music.enabled ? music.volume : 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [music.enabled, music.volume, sceneVolume])

  // One track per zone. Keyed on the zone id rather than the parsed data, so
  // re-parsing the same zone does not restart the music from the top. A
  // cutscene's own music (op 0x5C) plays while it runs, zone music on or off.
  useEffect(() => {
    if (!ffxiPath || !selected) return
    if (!musicPlayer.current) musicPlayer.current = new ZoneMusicPlayer()
    const player = musicPlayer.current
    if (sceneMusic !== null) {
      player.setVolume(music.volume * sceneVolume)
      void player.playTrack(ffxiPath, sceneMusic, setMusicStatus)
      return
    }
    if (!music.enabled) {
      player.stop()
      setMusicStatus({ state: 'silent' })
      return
    }
    player.setVolume(music.volume)
    void player.playZone(ffxiPath, selected.id, setMusicStatus)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ffxiPath, selected?.id, music.enabled, sceneMusic])

  useEffect(() => () => { musicPlayer.current?.dispose() }, [])

  const [pointLights, setPointLights] = useState<PointLightSettings>(DEFAULT_POINT_LIGHTS)
  const [selectedLightId, setSelectedLightId] = useState<number | null>(null)
  const [placingLight, setPlacingLight] = useState(false)
  const nextLightId = useRef(1)

  const [inspecting, setInspecting] = useState(false)
  const [surfaceInfo, setSurfaceInfo] = useState<SurfaceInfo | null>(null)

  /** Which half of the app is showing. The two views share only the install path. */
  const [view, setView] = useState<'zones' | 'models'>('zones')

  // The character lives here, not in the model browser, so the one you build is
  // the one you walk around as in the zone viewer.
  // Dressed by default. An undressed character is just a floating head, since
  // the face model carries the head and hair and nothing else.
  const [charSpec, setCharSpec] = useState<CharacterSpec>({
    race: 1, face: 0, animation: null,
    equipment: { 3: 0, 4: 0, 5: 0, 6: 0 },
  })
  const [character, setCharacter] = useState<ComposedCharacter | null>(null)
  const [charMotion, setCharMotion] = useState<string | null>(null)

  useEffect(() => {
    if (!ffxiPath) return
    let cancelled = false
    composeCharacter(ffxiPath, charSpec)
      .then(c => { if (!cancelled) setCharacter(c) })
      .catch(() => { if (!cancelled) setCharacter(null) })
    return () => { cancelled = true }
  }, [ffxiPath, charSpec])

  // Cutscenes: your emotes come from your race's files.
  useEffect(() => { setCutscenePlayerRace(charSpec.race) }, [charSpec.race])

  // ?census=1: set the character (__setSpec) and read which files it loaded (__character).
  useEffect(() => {
    if (!new URLSearchParams(window.location.search).has('census')) return
    const w = window as unknown as Record<string, unknown>
    w.__character = character ? { loaded: character.loaded, failed: character.failed } : null
    w.__setSpec = (patch: Partial<CharacterSpec>) => setCharSpec(s => ({ ...s, ...patch }))
    // The scene sweep (scripts/cutscene-sweep.cjs): a zone's events run headless.
    w.__lookPath = (root: string, look: number) => Promise.all([import('./lib/fileTable'), import('./lib/npcStations')]).then(([f, n]) => f.fileIdPath(root, n.npcModelFileId(look)))
    w.__parseLook = (root: string, path: string) => Promise.all([import('./lib/ffxi-dat')]).then(async ([d]) => d.parseDatFile(await window.ffxi.readDat(root, path)))
    w.__sweep = (root: string, zoneId: number) => import('./lib/cutsceneSweep').then(m => m.sweepZone(root, zoneId))
    w.__traceEvent = (root: string, zoneId: number, actor: number, id: number) => import('./lib/cutsceneSweep').then(m => m.traceEvent(root, zoneId, actor, id))
  }, [character])

  // Walk mode's idle, walk and run, for the character's race.
  const [charMoves, setCharMoves] = useState<MovementClips | null>(null)
  useEffect(() => {
    if (!ffxiPath) return
    let cancelled = false
    loadMovementClips(ffxiPath, charSpec.race)
      .then(m => { if (!cancelled) setCharMoves(m) })
      .catch(() => { if (!cancelled) setCharMoves(null) })
    return () => { cancelled = true }
  }, [ffxiPath, charSpec.race])

  useEffect(() => {
    setCharMotion(null)
  }, [charSpec.animation])

  // ── Update check ────────────────────────────────────────────────────────
  // The preference lives in localStorage rather than the scene settings,
  // because presets apply over DEFAULT_SCENE and clicking one would otherwise
  // silently re-enable a check the user had turned off.
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null)
  const [checkUpdates, setCheckUpdates] = useState(
    () => localStorage.getItem(UPDATE_PREF_KEY) !== 'off',
  )
  const [appVersion, setAppVersion] = useState('')
  const [checkState, setCheckState] = useState<'idle' | 'checking' | 'current' | 'failed'>('idle')

  useEffect(() => { window.ffxi.version?.().then(setAppVersion).catch(() => {}) }, [])

  const runUpdateCheck = useCallback(async (manual: boolean) => {
    setCheckState('checking')
    try {
      const info = await window.updates.check()
      setUpdateInfo(info)
      setCheckState(info ? 'idle' : 'current')
    } catch {
      setCheckState('failed')
    }
    if (manual) return
  }, [])

  useEffect(() => {
    // ?updatetest=1 shows the popup against a fabricated release, so the UI can
    // be exercised without publishing one. It never downloads: the asset is
    // null, so the popup offers the download page instead.
    if (new URLSearchParams(window.location.search).get('updatetest') === '1') {
      setUpdateInfo({
        version: '9.9.9',
        name: 'FFXI Explorer 9.9.9',
        notes: 'Test release used by the update harness. Nothing is downloaded.',
        pageUrl: 'https://github.com/Scruffybub/FFXI-Explorer/releases/latest',
        asset: null,
        portable: false,
      })
      return
    }
    if (!checkUpdates) return
    // Startup is busy enough; let the window paint and the zone list settle
    // before touching the network.
    const timer = setTimeout(() => { void runUpdateCheck(false) }, 2500)
    return () => clearTimeout(timer)
    // Deliberately runs once: re-checking whenever the preference is toggled
    // back on would fire a request mid-click.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const setUpdatePref = useCallback((on: boolean) => {
    setCheckUpdates(on)
    localStorage.setItem(UPDATE_PREF_KEY, on ? 'on' : 'off')
  }, [])

  // ── UI look (lib/uiLook.ts) ─────────────────────────────────────────────
  // Null until the player picks one: the first launch shows the picker. The
  // Classic kit (window art and menu font) is read from the install once.
  const [uiLook, setUiLook] = useState<UiLook | null>(() => savedLook())
  const [lookKit, setLookKit] = useState<ClassicKit | null>(null)
  const [lookKitFailed, setLookKitFailed] = useState(false)
  useEffect(() => {
    if (!ffxiPath) return
    let cancelled = false
    loadClassicKit(ffxiPath)
      .then(kit => { if (!cancelled) setLookKit(kit) })
      .catch(e => { console.warn('[uiLook] classic kit not read:', e); if (!cancelled) setLookKitFailed(true) })
    return () => { cancelled = true }
  }, [ffxiPath])
  const [uiText, setUiText] = useState<UiText>(() => savedText())
  useEffect(() => { applyLook(uiLook ?? 'modern', lookKit, uiText) }, [uiLook, lookKit, uiText])
  const chooseLook = useCallback((look: UiLook) => { saveLook(look); setUiLook(look) }, [])
  const chooseText = useCallback((text: UiText) => { saveText(text); setUiText(text) }, [])
  const lookPicker = ffxiPath && uiLook === null
    ? <LookPicker kit={lookKit} kitFailed={lookKitFailed} onPick={chooseLook} />
    : null

  const [uiHidden, setUiHidden] = useState(false)
  // The zone's map in a corner of the 3D view, with where you are (M).
  const [cornerMap, setCornerMap] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [toast, setToast] = useState<string | null>(null)

  // Find a remembered or auto-detected install on first launch.
  useEffect(() => {
    let cancelled = false
    window.ffxi.autoDetect()
      .then(path => { if (!cancelled) { setFfxiPath(path); setDetecting(false) } })
      .catch(() => { if (!cancelled) setDetecting(false) })
    return () => { cancelled = true }
  }, [])

  const handlePick = useCallback(async () => {
    setPickError(null)
    const result = await window.ffxi.pickDirectory()
    if (result.status === 'ok') {
      setFfxiPath(result.path)
    } else if (result.status === 'invalid') {
      setPickError(
        `That folder doesn't look like an FFXI installation. Expected to find ROM, ROM2 and VTABLE.DAT inside it.`
      )
    }
  }, [])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return ZONES
    return ZONES.filter(z => z.name.toLowerCase().includes(q))
  }, [search])

  // Zone weather opens each zone in its most typical weather: once per zone,
  // when its weather list arrives, and again whenever Zone weather is turned
  // on. Choosing another weather afterwards is left alone.
  const weatherDefaultFor = useRef<number | null>(null)
  /** ROM/0/0.DAT's sprites: undefined until read, null if unreadable. */
  const systemEffects = useRef<SystemEffects | null | undefined>(undefined)
  useEffect(() => {
    if (!scene.zoneWeather) {
      // Leaving Zone weather: drop the state it chose, so the older weather
      // meshes (which the same setting switches) go back to none.
      if (weatherDefaultFor.current !== null) setScene(s => ({ ...s, weatherState: '' }))
      weatherDefaultFor.current = null
      return
    }
    if (!selected || weatherStates.length === 0) return
    if (weatherDefaultFor.current === selected.id) return
    weatherDefaultFor.current = selected.id
    const typical = typicalWeather(selected.id, weatherStates)
    if (typical) setScene(s => ({ ...s, weatherState: typical }))
  }, [scene.zoneWeather, selected, weatherStates])

  const loadZone = useCallback(async (zone: ZoneEntry) => {
    if (!ffxiPath) return
    setSelected(zone)
    // The previous zone's weather list must not seed this zone's default.
    setWeatherStates([])
    setLoad({ status: 'loading', message: `Reading ${zone.modelPath}...` })

    try {
      const buffer = await window.ffxi.readDat(ffxiPath, zone.modelPath)

      // Some zones keep textures in a companion DAT beside the geometry.
      let supplemental: Map<string, import('./lib/ffxi-dat').ParsedTexture> | undefined
      const texturePath = zone.modelPath.replace(/(\d+)\.DAT$/i, (_m, n) => `${Number(n) + 1}.DAT`)
      if (texturePath !== zone.modelPath && await window.ffxi.fileExists(ffxiPath, texturePath)) {
        try {
          const texBuf = await window.ffxi.readDat(ffxiPath, texturePath)
          supplemental = parseTexturesFromDat(texBuf)
        } catch { /* optional */ }
      }

      // The shared effects file (ROM/0/0.DAT): weather sprites no zone ships,
      // such as the snow. Read once per install.
      if (systemEffects.current === undefined) {
        systemEffects.current = null
        try { systemEffects.current = parseSystemEffects(await window.ffxi.readDat(ffxiPath, 'ROM/0/0.DAT')) } catch { /* optional */ }
      }

      setLoad({ status: 'loading', message: 'Parsing geometry...' })
      // Yield so the loading message paints before the parse blocks the thread.
      await new Promise(r => setTimeout(r, 16))

      const parsed = parseZoneFile(buffer, msg => {
        setLoad({ status: 'loading', message: msg })
      }, supplemental, systemEffects.current ?? undefined)

      if (parsed.prefabs.length === 0 || parsed.instances.length === 0) {
        setLoad({ status: 'error', message: 'This zone file contains no renderable geometry.' })
        return
      }

      // A town's shop and house interiors are files of their own (lib/zoneRooms).
      // ?census=1&norooms=1 leaves them out, to compare.
      const roomIds = new URLSearchParams(window.location.search).has('norooms') ? [] : roomFileIds(zone.id)
      if (roomIds.length) {
        setLoad({ status: 'loading', message: `Reading ${roomIds.length} interiors...` })
        const rooms: ParsedZone[] = []
        for (const id of roomIds) {
          try {
            const rel = await fileIdPath(ffxiPath, id)
            if (rel) rooms.push(parseZoneFile(await window.ffxi.readDat(ffxiPath, rel)))
          } catch { /* a room that won't read is left out */ }
        }
        mergeRooms(parsed, rooms)
      }

      setLoad({ status: 'ready', zone: parsed })
    } catch (err) {
      setLoad({
        status: 'error',
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }, [ffxiPath])

  // Cutscenes -> Events -> Play in zone: open the event's zone with its NPCs standing.
  const cutscene = useSyncExternalStore(cutsceneStore.subscribe, cutsceneStore.get)
  useEffect(() => {
    const r = cutscene.request
    if (!r) return
    setView('zones')
    setScene(s => (s.npcs ? s : { ...s, npcs: true }))
    if (selected?.id !== r.zone.id) void loadZone(r.zone)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cutscene.request])
  // A scene that moves to another zone (a flashback) opens it, and its own again on the way back.
  useEffect(() => {
    const id = cutscene.sceneZone
    if (id === null || !cutscene.request || id === selected?.id) return
    const zone = zoneById(id)
    if (zone) void loadZone(zone)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cutscene.sceneZone])
  // The hour a scene sets (op 0x77), and the zone's own back after.
  const hourBefore = useRef<number | null>(null)
  useEffect(() => {
    const h = cutscene.sceneHour
    if (h !== null) {
      if (hourBefore.current === null) hourBefore.current = scene.timeOfDay
      setScene(s => ({ ...s, timeOfDay: h }))
    } else if (hourBefore.current !== null) {
      const back = hourBefore.current
      hourBefore.current = null
      setScene(s => ({ ...s, timeOfDay: back }))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cutscene.sceneHour])
  // The panels step aside while a scene plays and come back as they were.
  const panelsBefore = useRef<boolean | null>(null)
  useEffect(() => {
    if (cutscene.request && panelsBefore.current === null) { panelsBefore.current = uiHidden; setUiHidden(true) }
    if (!cutscene.request && panelsBefore.current !== null) { setUiHidden(panelsBefore.current); panelsBefore.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cutscene.request])

  // Deep link: index.html?zone=<id>[&preset=<n>] opens straight into a zone.
  useEffect(() => {
    if (!ffxiPath || selected) return
    const params = new URLSearchParams(window.location.search)
    const zoneId = params.get('zone')
    if (!zoneId) return
    const zone = zoneById(Number(zoneId))
    if (zone) void loadZone(zone)
  }, [ffxiPath, selected, loadZone])

  // Diagnostic hook: parse an arbitrary DAT and report what it holds, so
  // adjacent zone files can be checked for geometry the model DAT lacks.
  useEffect(() => {
    if (!ffxiPath) return
    // Hands a DAT's textures to a harness as {name → {width, height, rgba}},
    // so decoded pixels can be written out and looked at rather than described.
    ;(window as unknown as Record<string, unknown>).__parseTextures =
      (buf: ArrayBuffer) => parseTexturesFromDat(buf)
    ;(window as unknown as Record<string, unknown>).__parseMinimap =
      (buf: ArrayBuffer) => parseMinimapDat(buf)
    // Switches scene settings in place (the weather sweep changes weather
    // without re-parsing the zone).
    if (new URLSearchParams(window.location.search).has('census')) {
      ;(window as unknown as Record<string, unknown>).__setScene =
        (patch: Partial<SceneSettings>) => setScene(s => ({ ...s, ...patch }))
      // Redresses the walking character in place (footwear sounds by race and feet).
      ;(window as unknown as Record<string, unknown>).__setChar =
        (patch: Partial<CharacterSpec>) => setCharSpec(s => ({ ...s, ...patch }))
    }
    ;(window as unknown as Record<string, unknown>).__probeDat = async (rel: string) => {
      try {
        if (!(await window.ffxi.fileExists(ffxiPath, rel))) return { rel, exists: false }
        const buf = await window.ffxi.readDat(ffxiPath, rel)
        let zone: ParsedZone | null = null
        try { zone = parseZoneFile(buf) } catch { /* not a zone file */ }
        let texNames: string[] = []
        try { texNames = Array.from(parseTexturesFromDat(buf).keys()) } catch { /* none */ }
        return {
          rel,
          exists: true,
          bytes: buf.byteLength,
          prefabs: zone?.prefabs.length ?? 0,
          instances: zone?.instances.length ?? 0,
          zoneTextures: zone?.textures.length ?? 0,
          prefabTexNames: Array.from(new Set((zone?.prefabs ?? []).map(p => p.textureName).filter(Boolean))),
          standaloneTexNames: texNames,
        }
      } catch (e) {
        return { rel, error: e instanceof Error ? e.message : String(e) }
      }
    }
  }, [ffxiPath])

  const applyPreset = useCallback((index: number) => {
    const preset = PRESETS[index]
    if (!preset) return
    // Apply over the defaults rather than the current settings. Presets only
    // list what they change, so merging onto whatever was already set would
    // leak the previous preset's values through — picking Clay Render and then
    // Original used to leave the view desaturated, because Original never
    // mentions saturation.
    setLighting({ ...DEFAULT_LIGHTING, ...preset.lighting })
    setPost(p => ({ ...DEFAULT_POST, ...preset.post, aoQuality: p.aoQuality }))
    // Camera mode and wireframe are navigation choices rather than part of the
    // preset's look, so they survive a preset change.
    setScene(s => ({
      ...DEFAULT_SCENE,
      ...preset.scene,
      cameraMode: s.cameraMode,
      wireframe: s.wireframe,
      npcs: s.npcs,
      monsters: s.monsters,
    }))
  }, [])

  const resetAll = useCallback(() => {
    setLighting(DEFAULT_LIGHTING)
    setPost(p => ({ ...DEFAULT_POST, aoQuality: p.aoQuality }))
    setScene(DEFAULT_SCENE)
    setPointLights(DEFAULT_POINT_LIGHTS)
    setSelectedLightId(null)
    setPlacingLight(false)
  }, [])

  const placeLight = useCallback((position: [number, number, number]) => {
    const id = nextLightId.current++
    setPointLights(s => ({ ...s, lights: [...s.lights, { ...NEW_POINT_LIGHT, id, position }] }))
    setSelectedLightId(id)
    setPlacingLight(false)
  }, [])

  const updateLight = useCallback((id: number, patch: Partial<PointLightSpec>) => {
    setPointLights(s => ({
      ...s,
      lights: s.lights.map(l => (l.id === id ? { ...l, ...patch } : l)),
    }))
  }, [])

  const removeLight = useCallback((id: number) => {
    setPointLights(s => ({ ...s, lights: s.lights.filter(l => l.id !== id) }))
    setSelectedLightId(cur => (cur === id ? null : cur))
  }, [])

  // ── Presentation: hide the panels, go fullscreen, grab a screenshot ────
  const toggleFullscreen = useCallback(async () => {
    const next = !(await window.ffxi.isFullscreen())
    await window.ffxi.setFullscreen(next)
    setFullscreen(next)
    // Fullscreen is for looking at the render, so clear the panels with it.
    setUiHidden(next)
  }, [])

  // Export glTF: the zone's placed geometry as one .glb (lib/zoneExport).
  const [exportingZone, setExportingZone] = useState(false)
  const exportZone = useCallback(async () => {
    if (!hasZoneMeshes()) return
    setExportingZone(true)
    setToast('Exporting the zone…')
    try {
      const name = selected?.name ?? 'Zone'
      const { glb } = await exportZoneGlb(name, setToast)
      setToast(null)
      const saved = await window.ffxi.saveFile(glb, name.replace(/[^\w' -]+/g, '').trim().replace(/\s+/g, '-') + '.glb', 'glTF model', 'glb')
      if (saved) setToast(`Saved to ${saved}`)
    } catch (err) {
      setToast('Export failed: ' + String(err))
    } finally {
      setExportingZone(false)
      setTimeout(() => setToast(null), 4000)
    }
  }, [selected])

  // ?census=1: export the zone without the save dialog and report what went in.
  useEffect(() => {
    if (!new URLSearchParams(window.location.search).has('census')) return
    ;(window as unknown as Record<string, unknown>).__zoneExport = async () => {
      const t = performance.now()
      const r = await exportZoneGlb(selected?.name ?? 'Zone')
      return { bytes: r.glb.byteLength, placements: r.placements, prefabs: r.prefabs, baked: r.baked, ms: Math.round(performance.now() - t) }
    }
    // Reads the export back and draws it from `eye` looking at `at` (world, upright), as a PNG data URL.
    ;(window as unknown as Record<string, unknown>).__zoneExportView = async (eye: number[], at: number[], strip = '') => {
      const r = await exportZoneGlb(selected?.name ?? 'Zone')
      const glb = r.glb
      const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js')
      const gltf = await new GLTFLoader().parseAsync(glb, '')
      // The page's security policy stops the loader decoding embedded images; decode them here.
      const jsonLength = new DataView(glb).getUint32(12, true)
      const doc = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, jsonLength)))
      const bin = new Uint8Array(glb, 20 + jsonLength + 8)
      const images = await Promise.all((doc.images ?? []).map(async (im: { bufferView: number }) => {
        const bv = doc.bufferViews[im.bufferView]
        const tex = new THREE.Texture(await createImageBitmap(new Blob([bin.slice(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength)]), { premultiplyAlpha: "none" }))
        tex.flipY = false; tex.colorSpace = THREE.SRGBColorSpace; tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.needsUpdate = true
        return tex
      }))
      gltf.scene.traverse(o => {
        const mesh = o as THREE.Mesh
        if (!mesh.isMesh) return
        const mat = mesh.material as THREE.MeshStandardMaterial
        const index = gltf.parser.associations.get(mat)?.materials
        const t = index !== undefined ? doc.materials[index]?.pbrMetallicRoughness?.baseColorTexture?.index : undefined
        if (t !== undefined) { mat.map = images[doc.textures[t].source]; mat.needsUpdate = true }
        if (strip === 'colors') { mat.vertexColors = false; mat.needsUpdate = true }
        if (strip === 'maps') { mat.map = null; mat.needsUpdate = true }
      })
      const canvas = document.createElement('canvas')
      canvas.width = 960; canvas.height = 540
      const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true })
      const view = new THREE.Scene()
      view.background = new THREE.Color('#9fb4cc')
      view.add(new THREE.AmbientLight(0xffffff, 3), gltf.scene)
      const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.5, 5000)
      cam.position.fromArray(eye); cam.lookAt(new THREE.Vector3().fromArray(at))
      renderer.render(view, cam)
      const image = canvas.toDataURL('image/png')
      renderer.dispose()
      return image
    }
  }, [selected])

  const takeScreenshot = useCallback(async () => {
    const canvas = document.querySelector('canvas')
    if (!canvas) return
    const name = `${(selected?.name ?? 'zone').replace(/[^\w-]+/g, '-')}.png`
    const saved = await window.ffxi.saveScreenshot(canvas.toDataURL('image/png'), name)
    if (saved) {
      setToast(`Saved to ${saved}`)
      setTimeout(() => setToast(null), 4000)
    }
  }, [selected])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F11') { e.preventDefault(); void toggleFullscreen() }
      else if (e.key === 'F10') { e.preventDefault(); setUiHidden(h => !h) }
      else if (e.key === 'F12') { e.preventDefault(); void takeScreenshot() }
      else if (e.code === 'KeyM' && !e.ctrlKey && !e.altKey && !e.metaKey && !/^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement | null)?.tagName ?? '')) { setCornerMap(v => !v) }
      else if (e.key === 'Escape' && inspecting) { setInspecting(false) }
      else if (e.key === 'Escape' && fullscreen) { void toggleFullscreen() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [toggleFullscreen, takeScreenshot, fullscreen, inspecting])

  // Placement uses plain clicks, which would otherwise also orbit the camera.
  // Escape is the way out if the user changes their mind.
  useEffect(() => {
    if (!placingLight) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPlacingLight(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [placingLight])

  // Apply a preset named in the deep link once a zone has finished loading.
  // Individual settings can then be overridden with post_<key>/light_<key>
  // query params, which is how the diagnostic harness isolates one effect.
  useEffect(() => {
    if (load.status !== 'ready') return
    const params = new URLSearchParams(window.location.search)
    const presetIdx = params.get('preset')
    if (presetIdx !== null) applyPreset(Number(presetIdx))

    // Anything that is not a boolean or a clean number stays a string. This used
    // to be a bare Number(), which turned every string-valued setting into NaN:
    // scene_cameraMode=walk, a tone mapping name, or a colour like #fff4e0 all
    // silently became NaN and the setting appeared to do nothing.
    const coerce = (v: string): boolean | number | string => {
      if (v === 'true') return true
      if (v === 'false') return false
      const n = Number(v)
      return v.trim() !== '' && Number.isFinite(n) ? n : v
    }
    const postPatch: Record<string, boolean | number | string> = {}
    const lightPatch: Record<string, boolean | number | string> = {}
    const scenePatch: Record<string, boolean | number | string> = {}
    params.forEach((value, key) => {
      if (key.startsWith('post_')) postPatch[key.slice(5)] = coerce(value)
      if (key.startsWith('light_')) lightPatch[key.slice(6)] = coerce(value)
      if (key.startsWith('scene_')) scenePatch[key.slice(6)] = coerce(value)
    })
    if (Object.keys(postPatch).length) setPost(p => ({ ...p, ...postPatch }))
    if (Object.keys(lightPatch).length) setLighting(l => ({ ...l, ...lightPatch }))
    if (Object.keys(scenePatch).length) setScene(sc => ({ ...sc, ...scenePatch }))
    // A weather named in the URL wins over the zone's typical one.
    if ('weatherState' in scenePatch && selected) weatherDefaultFor.current = selected.id
    // Only run on the first successful load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load.status])

  // ── First run: no install located ──────────────────────────────────────
  if (detecting) {
    return (
      <div className="setup">
        <div className="setup-card">
          <h1>FFXI Zone Viewer</h1>
          <p>Looking for your Final Fantasy XI installation...</p>
        </div>
      </div>
    )
  }

  if (!ffxiPath) {
    return (
      <div className="setup">
        <div className="setup-card">
          <h1>FFXI Zone Viewer</h1>
          <p>
            Point the viewer at your Final Fantasy XI folder — the one containing
            <code>ROM</code>, <code>ROM2</code>–<code>ROM9</code> and <code>VTABLE.DAT</code>.
          </p>
          <p className="muted">
            Game files are read directly from disk and never leave your computer.
            Installing inside <code>Program Files</code> is fine here.
          </p>
          {pickError && <div className="error-box">{pickError}</div>}
          <button className="primary" onClick={handlePick}>Choose FFXI folder</button>
        </div>
      </div>
    )
  }

  // ── Main UI ────────────────────────────────────────────────────────────
  const viewSwitch = (
    <div className="view-switch">
      <button
        className={view === 'zones' ? 'active' : ''}
        onClick={() => setView('zones')}
      >
        Zones
      </button>
      <button
        className={view === 'models' ? 'active' : ''}
        onClick={() => setView('models')}
      >
        Models
      </button>
    </div>
  )

  if (view === 'models') {
    return (
      <div className={`app ${uiHidden ? 'ui-hidden' : ''}`}>
        <ModelBrowser
          ffxiPath={ffxiPath}
          viewSwitch={viewSwitch}
          uiHidden={uiHidden}
          spec={charSpec}
          onSpec={setCharSpec}
          character={character}
          motion={charMotion}
          onMotion={setCharMotion}
        />
        {lookPicker}
      </div>
    )
  }

  return (
    <div className={`app ${uiHidden ? 'ui-hidden' : ''}`}>
      <aside className="sidebar">
        <div className="sidebar-head">
          {viewSwitch}
          <input
            className="search"
            placeholder="Search zones..."
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
          <div className="path" title={ffxiPath}>
            <span>{ffxiPath}</span>
            <button onClick={handlePick} title="Choose a different folder">Change</button>
          </div>
        </div>
        <ul className="zone-list">
          {filtered.map(zone => {
            const expansion = expansionFor(zone)
            return (
              <li key={zone.id}>
                <button
                  className={selected?.id === zone.id ? 'active' : ''}
                  onClick={() => loadZone(zone)}
                >
                  <span className="zone-name">{zone.name}</span>
                  <span className="zone-meta">
                    <span className="zone-path">{zone.modelPath}</span>
                    <span className="zone-expansion" title={expansion.label}>{expansion.tag}</span>
                  </span>
                </button>
              </li>
            )
          })}
          {filtered.length === 0 && <li className="empty">No zones match “{search}”.</li>}
        </ul>
      </aside>

      <main className="viewport">
        {load.status === 'idle' && (
          <div className="placeholder">
            <h2>Select a zone</h2>
            <p>{ZONES.length} zones available. Pick one from the list to render it.</p>
          </div>
        )}
        {load.status === 'loading' && (
          <div className="placeholder">
            <div className="spinner" />
            <p>{load.message}</p>
          </div>
        )}
        {load.status === 'error' && (
          <div className="placeholder">
            <h2>Could not load {selected?.name}</h2>
            <p className="error-text">{load.message}</p>
          </div>
        )}
        {load.status === 'ready' && (
          <ZoneViewer
            key={selected?.id}
            zoneData={load.zone}
            lighting={lighting}
            post={post}
            scene={scene}
            pointLights={pointLights}
            selectedLightId={selectedLightId}
            placingLight={placingLight}
            onPlaceLight={placeLight}
            inspecting={inspecting}
            onInspectResult={setSurfaceInfo}
            character={character}
            characterMotion={charMotion}
            characterMoves={charMoves}
            onWeatherStates={setWeatherStates}
            onMapScale={setMapScale}
            soundVolume={music.sounds ? music.soundsVolume : 0}
            npcZone={ffxiPath && selected ? { root: ffxiPath, id: selected.id } : null}
            zoneName={selected?.name}
          />
        )}
        {load.status === 'ready' && <CutsceneOverlay />}
        {load.status === 'ready' && cornerMap && ffxiPath && selected && (
          <CornerMap ffxiPath={ffxiPath} zone={selected} onClose={() => setCornerMap(false)} />
        )}

        {load.status === 'ready' && (
          <div className="view-tools">
            <button className={cornerMap ? 'on' : ''} onClick={() => setCornerMap(v => !v)} title="The zone's map in the corner, with an arrow where you are and the way you face (M)">
              Map
            </button>
            <button onClick={() => setUiHidden(h => !h)} title="Hide the panels (F10)">
              {uiHidden ? 'Show panels' : 'Hide panels'}
            </button>
            <button onClick={toggleFullscreen} title="Fullscreen (F11, Esc to exit)">
              {fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            </button>
            <button onClick={takeScreenshot} title="Save a PNG of the view (F12)">
              Screenshot
            </button>
            <button
              onClick={() => void exportZone()}
              disabled={exportingZone}
              title="Save the zone as a .glb file (glTF) for Blender and other 3D tools: every building, wall, tree and patch of ground in its place, with its textures and the game's baked lighting. The sky, weather, water and effects are left out. It is Square Enix's artwork from your own game, for your own use; big zones take a few seconds."
            >
              {exportingZone ? 'Exporting…' : 'Export glTF'}
            </button>
            <button
              className={inspecting ? 'on' : ''}
              onClick={() => { setInspecting(v => !v); setSurfaceInfo(null) }}
              title="Click a surface to see its texture and material"
            >
              {inspecting ? 'Inspecting…' : 'Inspect'}
            </button>
          </div>
        )}

        {toast && <div className="toast">{toast}</div>}

        {inspecting && load.status === 'ready' && !surfaceInfo && (
          <div className="placing-hint">Click any surface to inspect it — Esc to stop</div>
        )}

        {surfaceInfo && (
          <div className="inspector">
            <div className="inspector-head">
              <strong>Surface</strong>
              <button onClick={() => setSurfaceInfo(null)}>×</button>
            </div>
            {surfaceInfo.empty ? (
              <p className="note small">Nothing under the cursor there.</p>
            ) : (
              <dl>
                <dt>Texture name</dt><dd>{surfaceInfo.textureName}</dd>
                <dt>Material index</dt><dd>{surfaceInfo.materialIndex}</dd>
                <dt>Renders as</dt>
                <dd>{surfaceInfo.materialType}{surfaceInfo.hasMap ? ' + map' : ' — NO MAP'}</dd>
                <dt>Blending flag</dt><dd>{surfaceInfo.blending}</dd>
                <dt>Treated as water</dt><dd>{surfaceInfo.classifiedAsWater ? 'yes' : 'no'}</dd>
                {surfaceInfo.texture ? (
                  <>
                    <dt>Texture size</dt><dd>{surfaceInfo.texture.size}</dd>
                    <dt>Average RGB</dt><dd>{surfaceInfo.texture.avg}</dd>
                    <dt>Average alpha</dt><dd>{surfaceInfo.texture.avgAlpha} / 255</dd>
                    <dt>Opaque / clear</dt>
                    <dd>{surfaceInfo.texture.pctOpaque}% / {surfaceInfo.texture.pctTransparent}%</dd>
                  </>
                ) : (
                  <><dt>Texture</dt><dd className="warn">none resolved</dd></>
                )}
                <dt>UV range</dt><dd>{surfaceInfo.uvRange ?? '—'}</dd>
                <dt>Vertex colour</dt><dd>{surfaceInfo.vertexColour ?? '—'}</dd>
                <dt>Vertices</dt><dd>{surfaceInfo.vertexCount}</dd>
                <dt>Distance</dt><dd>{surfaceInfo.distance}</dd>
              </dl>
            )}
          </div>
        )}

        {placingLight && load.status === 'ready' && (
          <div className="placing-hint">
            Click a surface to place a light — Esc to cancel
          </div>
        )}

        {load.status === 'ready' && selected && (
          <div className="hud">
            <strong>{selected.name}</strong>
            <span>
              {load.zone.instances.length.toLocaleString()} objects ·{' '}
              {(load.zone.prefabs.length - (load.zone.shared?.prefabs ?? 0)).toLocaleString()} meshes ·{' '}
              {(load.zone.textures.length - (load.zone.shared?.textures ?? 0)).toLocaleString()} textures
            </span>
          </div>
        )}
      </main>

      <ControlPanel
        lighting={lighting}
        post={post}
        scene={scene}
        pointLights={pointLights}
        selectedLightId={selectedLightId}
        placingLight={placingLight}
        weatherStates={weatherStates}
        zoneId={selected?.id}
        mapScale={mapScale}
        music={music}
        musicStatus={musicStatus}
        onMusic={patch => setMusic(m => ({ ...m, ...patch }))}
        onLighting={patch => setLighting(l => ({ ...l, ...patch }))}
        onPost={patch => setPost(p => ({ ...p, ...patch }))}
        onScene={patch => setScene(s => ({ ...s, ...patch }))}
        onPointLights={patch => setPointLights(s => ({ ...s, ...patch }))}
        onUpdateLight={updateLight}
        onRemoveLight={removeLight}
        onSelectLight={setSelectedLightId}
        onTogglePlacing={() => setPlacingLight(p => !p)}
        onPreset={applyPreset}
        onReset={resetAll}
        appVersion={appVersion}
        checkUpdates={checkUpdates}
        updateCheckState={checkState}
        onCheckUpdatesChange={setUpdatePref}
        onCheckNow={() => runUpdateCheck(true)}
        uiLook={uiLook ?? 'modern'}
        classicReady={!!lookKit}
        onUiLook={chooseLook}
        uiText={uiText}
        onUiText={chooseText}
      />

      {lookPicker}
      {ffxiPath && !lookPicker && !updateInfo && (
        <GpuSuggestion onApply={() => { setRenderScale(0.67); setPost(p => ({ ...p, aoQuality: 'fast' })) }} />
      )}
      {updateInfo && !lookPicker && (
        <UpdateNotice
          info={updateInfo}
          onDismiss={() => setUpdateInfo(null)}
          onDisableChecks={() => { setUpdatePref(false); setUpdateInfo(null) }}
        />
      )}
    </div>
  )
}
