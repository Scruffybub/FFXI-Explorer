/**
 * Which zone each zone line leads to, for the map maker's exits.
 *
 *   node scripts/build-zone-lines.cjs
 *
 * Needs the app running in census mode with DevTools on port 9335:
 *   npx electron . --remote-debugging-port=9335, then open
 *   out/renderer/index.html?census=1 (window.__blockBytes).
 *
 * A zone file's "RID" blocks (type 0x36; lib/ffxi-dat parseZoneLines) give
 * each exit the id of the line it leads to, which stands in the other
 * zone's own file. Every zone file in resources/zone-seed-data.csv is read
 * for its "z" ids; each destination id is then looked up. Only ids and zone
 * numbers are kept: no positions or other game data. An id found in more
 * than one zone's file (the towns' residential doors) is left out.
 *
 * Writes resources/zone-lines.json: { lines: { "<destination id>": zoneId } }
 */
const fs = require('fs')
const path = require('path')
const root = JSON.parse(fs.readFileSync(path.join(process.env.APPDATA, 'ffxi-zone-viewer', 'settings.json'), 'utf8')).ffxiPath
const csv = fs.readFileSync(path.join(__dirname, '..', 'resources', 'zone-seed-data.csv'), 'utf8').split(/\r?\n/).slice(1).map(l => l.split(',')).filter(r => r[2])
;(async () => {
  const list = await (await fetch('http://localhost:9335/json')).json()
  const ws = new WebSocket(list.find(t => t.type === 'page').webSocketDebuggerUrl)
  await new Promise(r => { ws.onopen = r })
  let n = 0
  const wait = new Map()
  ws.onmessage = e => { const m = JSON.parse(e.data); wait.get(m.id)?.(m) }
  const ev = x => new Promise(r => { const i = ++n; wait.set(i, m => r(m.result?.result?.value ?? m)); ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression: x, awaitPromise: true, returnByValue: true } })) })
  const owner = {}, wanted = []
  for (const [id, , model] of csv) {
    const recs = await ev(`(async () => {
      const out = []
      for (const b of await window.__blockBytes(${JSON.stringify(root)}, ${JSON.stringify(model.trim())}, 0x36)) {
        const u = new Uint8Array(b.bytes), v = new DataView(u.buffer)
        if (u[8] !== 0x52 || u[9] !== 0x49 || u[10] !== 0x44) continue
        const s4 = at => String.fromCharCode(...u.subarray(at, at + 4)).replace(/[^\x21-\x7e]/g, '')
        for (let i = 0, k = v.getUint32(0x38, true); i < k && 0x80 + i * 0x40 <= u.length; i++) out.push([s4(0x6c + i * 0x40), s4(0x70 + i * 0x40)])
      }
      return out })()`)
    if (!Array.isArray(recs)) { console.warn(id, 'unreadable'); continue }
    for (const [own, to] of recs) {
      if (own[0] !== 'z') continue
      ;(owner[own] ??= new Set()).add(Number(id))
      if (to.length === 4) wanted.push(to)
    }
  }
  const lines = {}
  let missing = 0, shared = 0
  // An id in more than one zone's file (the towns' residential doors, zmr*
  // and zms*) can't say where it leads: left out.
  for (const to of new Set(wanted)) { const o = owner[to]; if (!o) missing++; else if (o.size > 1) shared++; else lines[to] = [...o][0] }
  const sorted = Object.fromEntries(Object.entries(lines).sort(([a], [b]) => (a < b ? -1 : 1)))
  fs.writeFileSync(path.join(__dirname, '..', 'resources', 'zone-lines.json'), JSON.stringify({ lines: sorted }, null, 0) + '\n')
  console.log(`${Object.keys(sorted).length} destinations, ${missing} not found, ${shared} in several zones`)
  ws.close()
})()
