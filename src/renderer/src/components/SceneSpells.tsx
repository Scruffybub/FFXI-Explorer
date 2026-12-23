import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { parseAnimationDat, parseDatFile, type ParsedAnimation, type ParsedZone } from '../lib/ffxi-dat'
import { parseSystemEffects, parseZoneFile, type SystemEffects } from '../lib/ffxi-dat/ZoneFile'
import { cutsceneActorAt, cutsceneCastOver, cutsceneCastPart, cutsceneCastPlay } from '../lib/cutscene'
import { sceneActorsDrawn, sceneSpells, type EffectStage, type SceneSpell } from '../lib/sceneSpells'
import { EffectRunner } from './EffectViewer'
import { EffectParticles } from './WeatherParticles'

/**
 * The spells a cutscene casts (lib/sceneSpells), each played by the effect
 * browser's runner between the scene's actors where they stand. A file two
 * spells share is drawn once: its generators are started by name.
 */

interface EffectFile { zone: ParsedZone; motions: ParsedAnimation[] }
const EMPTY: ParsedZone = { prefabs: [], instances: [], textures: [], textureNames: [], collision: null, environment: [], spawns: [] }
const NONE: EffectFile = { zone: EMPTY, motions: [] }
const SHARED = 'ROM/0/0.DAT'

const files = new Map<string, Promise<EffectFile>>()
let system: Promise<SystemEffects | undefined> | null = null
/** An effect file, or an actor's own (its routines, and motions a spell asks of it), read once. */
function effectFile(root: string, path: string): Promise<EffectFile> {
  const key = root + '|' + path
  let p = files.get(key)
  if (!p) {
    system ??= window.ffxi.readDat(root, SHARED).then(parseSystemEffects).catch(() => undefined)
    p = Promise.all([window.ffxi.readDat(root, path), system]).then(([buffer, sys]) => {
      const zone = path === SHARED ? parseZoneFile(buffer) : parseZoneFile(buffer, undefined, undefined, sys)
      let motions: ParsedAnimation[] = []
      try { motions = parseAnimationDat(buffer) } catch { /* none */ }
      if (!motions.length) try { motions = parseDatFile(buffer).animations } catch { /* none */ }
      return { zone, motions }
    }).catch(() => NONE)
    files.set(key, p)
  }
  return p
}

/** An actor of the scene as the runner wants it; one not drawn (a marker) is a point where the scene has it. */
function stageOf(actor: number, spell: number): EffectStage {
  return {
    get yaw() { return sceneActorsDrawn.get(actor)?.yaw ?? -(cutsceneActorAt(actor)?.yaw ?? 0) },
    joint(index, out) {
      const drawn = sceneActorsDrawn.get(actor)
      if (drawn) return drawn.joint(index, out)
      const p = cutsceneActorAt(actor)
      return p ? out.set(p.x, -p.y, -p.z) : out.set(0, -1e4, 0)
    },
    play: (clips, _mode, cmd) => cutsceneCastPlay(actor, clips, cmd),
    part: (slot, show) => cutsceneCastPart(actor, slot, show, spell),
  }
}

interface Loaded { effect: EffectFile; own: EffectFile; shared: EffectFile }

function Spell({ spell, loaded, volume }: { spell: SceneSpell; loaded: Loaded; volume: number }) {
  const [caster, target] = useMemo(() => [stageOf(spell.caster, spell.id), stageOf(spell.target, spell.id)], [spell])
  const sources = useMemo(() => [loaded.effect.zone, loaded.own.zone, loaded.shared.zone], [loaded])
  // Its last particles live on after the script: up to ten seconds.
  const tail = useMemo(() => Math.min(10, 0.5 + Math.max(0, ...sources.flatMap(z => (z.spawns ?? []).map(sp => sp.life))) / 60), [sources])
  const ending = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (ending.current) clearTimeout(ending.current) }, [])
  return (
    <EffectRunner
      sources={sources} castRoutine={null} ownMotions={loaded.effect.motions} casterMotions={loaded.own.motions}
      caster={caster} target={target} playId={1} volume={volume}
      onDone={() => {
        if (ending.current) return
        cutsceneCastOver(spell.id)
        ending.current = setTimeout(() => sceneSpells.end(spell.id), tail * 1000)
      }}
    />
  )
}

export function SceneSpells({ root, volume }: { root: string; volume: number }) {
  const spells = useSyncExternalStore(sceneSpells.subscribe, sceneSpells.get)
  const [loaded, setLoaded] = useState<Map<number, Loaded>>(() => new Map())
  const asked = useRef(new Set<number>())
  useEffect(() => {
    for (const s of spells) {
      if (asked.current.has(s.id)) continue
      asked.current.add(s.id)
      const own = sceneActorsDrawn.get(s.caster)?.file
      void Promise.all([effectFile(root, s.path), own ? effectFile(root, own) : NONE, effectFile(root, SHARED)]).then(([effect, mine, shared]) => {
        setLoaded(m => new Map([...m].filter(([id]) => sceneSpells.get().some(x => x.id === id))).set(s.id, { effect, own: mine, shared }))
      })
    }
  }, [spells, root])
  useEffect(() => () => sceneSpells.clear(), [])
  const playing = spells.filter(s => loaded.has(s.id))
  const zones = new Set(playing.flatMap(s => { const l = loaded.get(s.id)!; return [l.effect.zone, l.own.zone, l.shared.zone] }))
  zones.delete(EMPTY)
  return (
    <>
      {[...zones].map(z => <EffectParticles key={zoneKey(z)} effect={z} />)}
      {playing.map(s => <Spell key={s.id} spell={s} loaded={loaded.get(s.id)!} volume={volume} />)}
    </>
  )
}

const keys = new WeakMap<ParsedZone, number>()
let lastKey = 0
function zoneKey(z: ParsedZone): number {
  let k = keys.get(z)
  if (!k) keys.set(z, k = ++lastKey)
  return k
}
