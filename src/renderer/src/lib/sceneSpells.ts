import type * as THREE from 'three'
import type { ParsedAnimation } from './ffxi-dat'
import type { RoutineCommand } from './ffxi-dat/EffectRoutineParser'

/**
 * Spells, abilities and monster moves a cutscene shows (event ops 0x73 and
 * 0xC4: a caster, a target, an effect number). The script (lib/cutscene)
 * starts them here and components/SceneSpells plays each file's `main` between
 * the two actors, as the effect browser does between its two.
 */

/** One placed actor: where its joints are in the world, and what it plays. */
export interface EffectStage {
  joint(index: number, out: THREE.Vector3): THREE.Vector3
  /** How far the model is turned about the vertical, world radians. */
  readonly yaw: number
  /**
   * Plays a motion now: looping, held on its last frame until told otherwise,
   * or once and then back to idle. A scene goes by the command's own numbers
   * instead of `mode`.
   */
  play(clips: ParsedAnimation[], mode: 'loop' | 'hold' | 'once', cmd: MotionCommand): void
  /** Shows or hides a numbered part (wep4: 4). */
  part?(slot: number, show: boolean): void
}
export type MotionCommand = Extract<RoutineCommand, { kind: 'motion' }>

/** An actor as the zone draws it: its joints, and the file its own routines and motions are in (install path). */
export type SceneActor = Pick<EffectStage, 'joint' | 'yaw'> & { file: string | null }
/** The actors drawn now: an NPC by its id's low 12 bits, you by SCENE_PLAYER. NpcStations and the avatar keep it. */
export const sceneActorsDrawn = new Map<number, SceneActor>()
export const SCENE_PLAYER = -1

export interface SceneSpell { id: number; path: string; caster: number; target: number }
let spells: SceneSpell[] = []
let nextId = 0
const listeners = new Set<() => void>()
function change(next: SceneSpell[]) { spells = next; for (const f of listeners) f() }

/** How many run at once; a script looping on a spell can't pile them up. */
const MOST = 24
export const sceneSpells = {
  get: () => spells,
  subscribe: (f: () => void) => { listeners.add(f); return () => { listeners.delete(f) } },
  start(path: string, caster: number, target: number) { change([...spells, { id: ++nextId, path, caster, target }].slice(-MOST)) },
  end(id: number) { change(spells.filter(s => s.id !== id)) },
  clear() { if (spells.length) change([]) },
}

/** First file number of the spell effects (also spellList's). */
const SPELL = 0xaf0, ABILITY = 0x113c

/**
 * The effect file a scene's number means. 0x73: a spell's effect number (43
 * Protect, 57 Haste, 122 the teleporters' own). 0xC4 by its sub-code: 2 a
 * monster move's animation (all 69 used have a file with a `main`: Odin's
 * Zantetsuken in Castle Zvahl Keep 127), 0 read as a job ability's (257:120,
 * Animated Flourish), 1 unknown (two scenes).
 */
export function sceneSpellFile(op: number, sub: number, n: number): number | null {
  if (op === 0x73) return SPELL + n
  if (sub === 2) return n + (n < 0x200 ? 0x0f3c : n < 0x600 ? 0xc1ef : n < 0x800 ? 0xe739 : 0x14b07)
  return sub === 0 ? ABILITY + n : null
}
