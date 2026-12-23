import type { EffectRoutine, RoutineCommand } from './ffxi-dat/EffectRoutineParser'

/**
 * When an effect routine's commands run, in effect frames (60 a second). A
 * command runs, then the routine waits the command's `delay`: of 592 motions
 * played a set number of times and followed by another, 575 have a wait of
 * their own length and 17 one that would fit waiting first, which is how
 * both players read it until 2026-12-22 (spells came late). A blocking call
 * (0x3B, 0x3C) holds its caller until the called routine has ended, waits
 * and all; then the caller waits its own delay. xim runs them so too.
 */
export interface RoutineClock {
  routine: EffectRoutine
  index: number
  /** Frame the next command runs at. */
  cursor: number
  hold?: { on: RoutineClock; delay: number }
}

export const routineEnded = (s: RoutineClock, now: number) => !s.hold && s.index >= s.routine.commands.length && s.cursor <= now
/** Ends a routine now (op 0x5F), letting go whatever waits for it. */
export function stopRoutine(s: RoutineClock, now: number): void {
  s.index = s.routine.commands.length
  s.hold = undefined
  s.cursor = Math.min(s.cursor, now)
}

/** Runs every command whose time has come. `run` returns the routine a call started, if any. */
export function stepRoutine(s: RoutineClock, now: number, run: (cmd: RoutineCommand, at: number) => RoutineClock | null | void): void {
  for (;;) {
    if (s.hold) {
      if (!routineEnded(s.hold.on, now)) return
      s.cursor = Math.max(s.cursor, s.hold.on.cursor + s.hold.delay)
      s.hold = undefined
    }
    if (s.cursor > now || s.index >= s.routine.commands.length) return
    const cmd = s.routine.commands[s.index++], at = s.cursor
    s.cursor += cmd.delay
    if (cmd.kind === 'end') { s.index = s.routine.commands.length; return }
    const called = run(cmd, at)
    if (called && cmd.kind === 'routine' && cmd.blocking) s.hold = { on: called, delay: cmd.delay }
  }
}
