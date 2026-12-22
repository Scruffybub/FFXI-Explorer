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

const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ffxi-test-')), 'dat.cjs')
buildSync({ entryPoints: [path.join(__dirname, '../src/renderer/src/lib/ffxi-dat/index.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'error' })
const dat = require(out)
fs.rmSync(path.dirname(out), { recursive: true })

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
process.exit(failed ? 1 : 0)
