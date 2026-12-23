/**
 * Regression checks on the model and scene formats, against your own FFXI
 * install (read only). `npm test` runs it; it skips itself with no install.
 *
 *   node scripts/model-parts-test.cjs
 *
 * Counts were taken 2026-12-21; a game update that adds models can only raise
 * them, so they are floors, except where noted.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { buildSync } = require('esbuild')

let root
try {
  root = JSON.parse(fs.readFileSync(path.join(process.env.APPDATA, 'ffxi-zone-viewer', 'settings.json'), 'utf8')).ffxiPath
} catch { /* never run */ }
if (!root || !fs.existsSync(path.join(root, 'VTABLE.DAT'))) { console.log('skipped: no FFXI install set'); process.exit(0) }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ffxi-test-'))
const load = (file, name) => {
  const out = path.join(tmp, name + '.cjs')
  buildSync({ entryPoints: [path.join(__dirname, '../src/renderer/src/lib', file)], bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'error' })
  return require(out)
}
const dat = load('ffxi-dat/index.ts', 'dat')
const skin = load('skinning.ts', 'skin')
const clock = load('routineClock.ts', 'clock')
fs.rmSync(tmp, { recursive: true })

const read = p => { const b = fs.readFileSync(path.join(root, p)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }
let failed = 0
const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) failed++ }
const hidden = p => [...(dat.parseDatFile(read(p)).hidden ?? [])].sort().join(',')

check(hidden('ROM/7/111.DAT') === '4', 'Zeid starts with his drawn sword (wep4) hidden')
check(hidden('ROM/7/80.DAT') === '', 'the Shadow Lord\'s model itself hides nothing')

const models = [...new Set(require('../resources/npc-model-paths.json').map(m => m.path.toUpperCase()))]
let parsed = 0, meshes = 0, hiding = 0, bad = 0
for (const p of models) {
  let m
  try { m = dat.parseDatFile(read(p)) } catch { continue }
  parsed++
  meshes += m.meshes.length
  if (m.hidden && m.meshes.some(x => m.hidden.has(dat.partSlot(x.part)))) hiding++
  for (const x of m.meshes) {
    const n = x.vertices.length / 3
    if (x.indices.some(i => i >= n) || (m.textures.length && x.materialIndex >= m.textures.length)) bad++
  }
}
check(parsed >= 2466, `${parsed} NPC models read (2,466 on 2026-12-21)`)
check(meshes >= 20023, `${meshes} meshes in them (20,023)`)
check(hiding >= 166, `${hiding} models with a part to hide (166)`)
check(bad === 0, `${bad} meshes with an index or texture out of range`)

// Motion blending (lib/skinning MotionBlend), on Zeid: a change of motion must
// not jump, must arrive exactly on the new motion, and a 0 blend must cut.
{
  const m = dat.parseDatFile(read('ROM/7/111.DAT')), inv = m.skeleton.matrices.map(skin.invertRigidMatrix4)
  const stem = s => m.animations.filter(a => a.name.startsWith(s))
  const names = [...new Set(m.animations.map(a => a.name.slice(0, 3)))]
  const at = (clips, t, blend) => skin.poseSkeleton(m.skeleton, clips, inv, t, undefined, blend).worldMats
  const gap = (a, b) => Math.max(...a.map((x, i) => Math.hypot(x[12] - b[i][12], x[13] - b[i][13], x[14] - b[i][14])))
  const from = stem('idl')
  // The motion that starts furthest from the idle.
  const to = names.map(stem).sort((a, b) => gap(at(b, 0), at(from, 1)) - gap(at(a, 0), at(from, 1)))[0]
  const change = seconds => {
    const blend = new skin.MotionBlend()
    blend.play(from, 0.5, 1 / 60)
    const before = at(from, 1, blend)
    let first = null, last
    for (let f = 0; f < 40; f++) { blend.play(to, seconds, 1 / 60); last = gap(at(to, f / 60, blend), at(to, f / 60)); first ??= gap(at(to, 0, blend), before) }
    return { first, last }
  }
  const cut = change(0), eased = change(0.5)
  check(cut.first > 0.3 && cut.last === 0, `a 0 blend cuts (${cut.first.toFixed(2)} in one frame)`)
  check(eased.first < cut.first / 8, `a half-second blend moves ${eased.first.toFixed(2)} in its first frame`)
  check(eased.last === 0, 'and ends exactly on the new motion')

  // A scene fits each motion to its command's time: twice as long is half speed, and it ends on its last frame.
  const len = Math.max(...to.map(a => (a.frameCount - 1) / (30 * a.speed)))
  const fitted = t => skin.poseSkeleton(m.skeleton, [], inv, 0, undefined, undefined, [{ animations: to, time: t, fit: len * 2 }]).worldMats
  check(gap(fitted(len), at(to, len / 2)) < 1e-6, 'a motion given twice its time is halfway at its own length')
  check(gap(fitted(len * 2), at(to, len - 1e-6)) < 1e-3, 'and ends on its last frame')
}

// Effect routines: a command runs, then its wait; a blocking call holds its caller to the end of what it called.
{
  const routine = (...commands) => ({ dir: '', name: '', total: 0, commands: [...commands, { kind: 'end', delay: 0 }] })
  const go = blocking => {
    const release = routine({ kind: 'motion', ref: 'mw1?', delay: 60 }, { kind: 'motion', ref: 'mw2?', delay: 120 })
    const main = routine({ kind: 'routine', ref: 'shwh', delay: 2, blocking }, { kind: 'sound', ref: 'hit', delay: 0 })
    const seqs = [{ routine: main, index: 0, cursor: 0 }], ran = {}
    for (let now = 0; now < 400; now += 7) for (let k = 0; k < seqs.length; k++) clock.stepRoutine(seqs[k], now, (cmd, at) => {
      ran[cmd.ref] = at
      if (cmd.kind === 'routine') { const called = { routine: release, index: 0, cursor: at }; seqs.push(called); return called }
    })
    return ran
  }
  const held = go(true), free = go(false)
  check(held['mw1?'] === 0 && held['mw2?'] === 60, 'an effect command runs before its wait, not after it')
  check(held.hit === 182 && free.hit === 2, 'a blocking call holds its caller until the called routine ends')
}
process.exit(failed ? 1 : 0)
