import { DatReader } from './DatReader'
import { parseTextureBlock } from './TextureParser'
import { parseModelSpawn, parseKeyFrames, parseSoundSpawn } from './GeneratorParser'
import { parseEffectRoutine, type EffectRoutine } from './EffectRoutineParser'
import { parseD3m, type ParsedD3m } from './D3mParser'
import { parseSprite, type ParsedSprite } from './SpriteParser'
import { parseEnvironmentRecord } from './EnvironmentParser'
import { decodeMzb, decodeMmb } from './ZoneDecrypt'
import { parseMzbBlock } from './MzbParser'
import { parseMzbCollision, type ParsedCollision } from './CollisionParser'
import { parseMmbBlock } from './MmbParser'
import type { GeneratorSpawn, ParsedZone, ParsedZoneMesh, ParsedTexture, ZoneEnvRecord, ZoneMeshInstance, ZoneSound } from './types'

const DATHEAD_SIZE = 8
const BLOCK_PADDING = 8
/**
 * A runaway-loop guard only — the chain already ends on a zero-length block.
 *
 * It was 2000, and that silently truncated 97 of the 285 zone files. Pso'Xja
 * runs to 4195 blocks. In 36 zones the cut fell before real content:
 * Northern San d'Oria lost 84 meshes, Sealion's Den 63 textures and 63
 * meshes, Yuhtunga Jungle 33 meshes — and a lost texture also sends every mesh
 * that names it to the zone's fallback sheet. Lufaise lost 117 generators,
 * including the one that places its sea. Found 2026-09-27.
 */
const BLOCK_LIMIT = 20000

const BLOCK_IMG = 0x20
const BLOCK_MZB = 0x1C
const BLOCK_MMB = 0x2E
/** Effect emitters. They place the water, sky layers and lamp glows. */
const BLOCK_GENERATOR = 0x05
/** A line a sound runs along: "RAB", points with a radius, segments (xim PathSection). */
const BLOCK_PATH = 0x4A
/** An effect routine: a timed script of generators, sounds and calls (EffectRoutineParser). */
const BLOCK_ROUTINE = 0x07
/** Effect meshes, spawned by generators — the sea foam is one. */
const BLOCK_D3M = 0x1F
/** Sprite quads, spawned by particle generators — the rain is one. */
const BLOCK_SPRITE = 0x21
/** Animation curves generators sample over a particle's life. */
const BLOCK_KEYFRAME = 0x19
/** Environment records: sky gradient, lighting and fog, per weather and hour. */
const BLOCK_ENVIRONMENT = 0x2F
/** A sound pointer: "SeSep", then a u32 sound effect number. */
const BLOCK_SOUND = 0x3D

interface DatBlock {
  name: string
  type: number
  /**
   * The directory this block sits in, e.g. "f_gu/effe/nami". A DAT is a tree:
   * type 0x01 opens a named directory and type 0x00 closes it. Chunk names are
   * only unique within a directory — South Gustaberg has an `umi3` terrain
   * piece in f_gu/mode and an `umi3` water sheet in f_gu/effe.
   */
  dir: string
  nextUnits: number
  dataOffset: number
  dataLength: number
}

function parseBlockChain(reader: DatReader): DatBlock[] {
  const blocks: DatBlock[] = []
  const dirStack: string[] = []
  let offset = 0
  while (offset < reader.length - DATHEAD_SIZE) {
    reader.seek(offset)
    const name = reader.readString(4)
    const packed = reader.readUint32()
    const type = packed & 0x7F
    const nextUnits = (packed >> 7) & 0x7FFFF
    const blockSize = nextUnits * 16
    blocks.push({
      name, type, nextUnits,
      dir: dirStack.join('/'),
      dataOffset: offset + DATHEAD_SIZE,
      dataLength: Math.max(0, blockSize - DATHEAD_SIZE),
    })
    if (type === 0x01) dirStack.push(name.replace(/\0/g, '').trim())
    else if (type === 0x00) dirStack.pop()
    if (nextUnits === 0) break
    offset += blockSize
    if (blocks.length > BLOCK_LIMIT) {
      console.warn(`[ZoneFile] block limit ${BLOCK_LIMIT} reached — the rest of this file is not read`)
      break
    }
  }
  return blocks
}

/**
 * Read the SMMBHeader.imgID (16 chars at offset 16 after SMMBHEAD)
 * from decrypted MMB block data. This is the name used by MZB entries
 * to reference this MMB prefab.
 */
function readMmbName(decryptedData: Uint8Array): string {
  // SMMBHEAD is 16 bytes, then SMMBHeader starts with imgID[16]
  if (decryptedData.length < 32) return ''
  const bytes = decryptedData.slice(16, 32)
  let end = bytes.indexOf(0)
  if (end === -1) end = 16
  return new TextDecoder('utf-8').decode(bytes.subarray(0, end)).trim()
}

/**
 * Extract named textures from a DAT file (companion texture DATs).
 * Returns a map of texture name → ParsedTexture for merging into the zone's texture pool.
 */
export function parseTexturesFromDat(
  buffer: ArrayBuffer,
): Map<string, ParsedTexture> {
  const reader = new DatReader(buffer)
  const blocks = parseBlockChain(reader)
  const result = new Map<string, ParsedTexture>()
  const imgBlocks = blocks.filter(b => b.type === BLOCK_IMG)
  for (const block of imgBlocks) {
    try {
      const parsed = parseTextureBlock(reader, block.dataOffset + BLOCK_PADDING, block.dataLength - BLOCK_PADDING)
      if (parsed && !result.has(parsed.name)) {
        result.set(parsed.name, parsed.texture)
      }
    } catch { /* skip */ }
  }
  return result
}

/**
 * The client's shared effects file, ROM/0/0.DAT (xim loads it as its global
 * directory, `syst/effe`). Weather generators link sprites from it that no zone
 * ships: the snow and blizzard flakes, the sandstorm and dust (`hit1`..`hit9`,
 * `eisy`). Uleguerand Range's 21 snow generators all link `hit3`.
 */
export interface SystemEffects {
  textures: Map<string, ParsedTexture>
  sprites: { name: string; sprite: ParsedSprite }[]
  /**
   * Its D3M meshes (syst/effe): the footprints and rings footsteps place
   * (`asi1`, `asi2`), splashes (`hit7`). Only triggered generators look here
   * — see the mesh fallback in parseZoneFile.
   */
  meshes: { name: string; mesh: ParsedD3m }[]
  /**
   * The few shared generators the viewer starts itself (SYSTEM_GENERATORS),
   * raw, with their folder's KeyFrame curves by name. Only these: the file
   * holds hundreds, and an auto-run one joined to a zone would start drawing.
   */
  generators: { name: string; dir: string; body: Uint8Array }[]
  keyframes: Map<string, number[]>
}

/**
 * Shared generators read from ROM/0/0.DAT, by folder/name: the footprint
 * sand and snow leave (xim emitFootSteps: `fmrk`, walking only).
 */
const SYSTEM_GENERATORS = new Set(['syst/effe/fbib/fmrk'])
/** The directory shared generators are filed under in a zone's spawns. */
export const SYSTEM_SPAWN_DIR = '<system>/fbib'

export function parseSystemEffects(buffer: ArrayBuffer): SystemEffects {
  const reader = new DatReader(buffer)
  const blocks = parseBlockChain(reader)
  const sprites: SystemEffects['sprites'] = []
  for (const block of blocks.filter(b => b.type === BLOCK_SPRITE)) {
    const len = block.dataLength - BLOCK_PADDING
    if (len <= 0) continue
    const s = parseSprite(new Uint8Array(buffer, block.dataOffset + BLOCK_PADDING, len))
    if (s) sprites.push({ name: block.name.trim(), sprite: s })
  }
  const meshes: SystemEffects['meshes'] = []
  for (const block of blocks.filter(b => b.type === BLOCK_D3M)) {
    const len = block.dataLength - BLOCK_PADDING
    if (len <= 0) continue
    const d = parseD3m(new Uint8Array(buffer, block.dataOffset + BLOCK_PADDING, len))
    if (d) meshes.push({ name: block.name.trim(), mesh: d })
  }
  const generators: SystemEffects['generators'] = []
  const keyframes = new Map<string, number[]>()
  const wanted = new Set([...SYSTEM_GENERATORS].map(k => k.slice(0, k.lastIndexOf('/'))))
  for (const block of blocks) {
    if (!wanted.has(block.dir)) continue
    const len = block.dataLength - BLOCK_PADDING
    if (len <= 0) continue
    const body = new Uint8Array(buffer, block.dataOffset + BLOCK_PADDING, len)
    if (block.type === BLOCK_GENERATOR && SYSTEM_GENERATORS.has(block.dir + '/' + block.name.trim())) {
      generators.push({ name: block.name.trim(), dir: block.dir, body: body.slice() })
    } else if (block.type === BLOCK_KEYFRAME) {
      const curve = parseKeyFrames(body)
      if (curve) keyframes.set(block.name.trim(), curve)
    }
  }
  return { textures: parseTexturesFromDat(buffer), sprites, meshes, generators, keyframes }
}

/** The directory system sprites are filed under, apart from any zone's. */
const SYSTEM_DIR = '<system>'

export function parseZoneFile(
  buffer: ArrayBuffer,
  onProgress?: (message: string) => void,
  supplementalTextures?: Map<string, ParsedTexture>,
  system?: SystemEffects,
): ParsedZone {
  const reader = new DatReader(buffer)
  const blocks = parseBlockChain(reader)

  onProgress?.(`Block chain: ${blocks.length} blocks`)

  const textures: ParsedTexture[] = []
  const prefabs: ParsedZoneMesh[] = []
  const instances: ZoneMeshInstance[] = []

  // ── Pass 1: Textures (with name→index map) ──
  const imgBlocks = blocks.filter(b => b.type === BLOCK_IMG)
  onProgress?.(`Parsing ${imgBlocks.length} textures...`)
  const textureNameMap = new Map<string, number>()
  const duplicateNames: string[] = []
  for (const block of imgBlocks) {
    try {
      const result = parseTextureBlock(reader, block.dataOffset + BLOCK_PADDING, block.dataLength - BLOCK_PADDING)
      if (result) {
        if (textureNameMap.has(result.name)) {
          duplicateNames.push(`"${result.name}" (first=${textureNameMap.get(result.name)}, dup=${textures.length}, ${result.texture.width}×${result.texture.height})`)
          // Keep first occurrence — skip duplicate to avoid unreferenced entries in textures[]
        } else {
          textureNameMap.set(result.name, textures.length)
          textures.push(result.texture)
        }
      }
    } catch { /* skip */ }
  }
  onProgress?.(`Textures: ${textures.length} parsed (${textureNameMap.size} named)`)
  console.log('[ZoneFile] textureNameMap entries:', Array.from(textureNameMap.keys()).sort())
  if (duplicateNames.length > 0) {
    console.warn(`[ZoneFile] ${duplicateNames.length} duplicate texture names (last wins):`, duplicateNames)
  }
  // Log first 10 textures with dimensions and first pixel to verify data integrity
  console.log('[ZoneFile] First textures:', textures.slice(0, 10).map((t, i) => {
    const r = t.rgba[0], g = t.rgba[1], b = t.rgba[2], a = t.rgba[3]
    return `[${i}] ${t.width}×${t.height} px0=(${r},${g},${b},${a})`
  }))

  // Merge supplemental textures from companion DATs (only add names not already present)
  if (supplementalTextures) {
    let added = 0
    for (const [name, tex] of supplementalTextures) {
      if (!textureNameMap.has(name)) {
        textureNameMap.set(name, textures.length)
        textures.push(tex)
        added++
      }
    }
    if (added > 0) {
      onProgress?.(`Supplemental textures: ${added} added from companion DATs`)
      console.log(`[ZoneFile] ${added} supplemental textures merged, total now ${textures.length}`)
    }
  }

  // ── Pass 2: MMB prefabs (with name tracking) ──
  const mmbBlocks = blocks.filter(b => b.type === BLOCK_MMB)
  onProgress?.(`Parsing ${mmbBlocks.length} MMB blocks...`)

  // Map: MMB name → array of { startIdx, count } in the flat prefabs array.
  // Multiple MMB blocks can share a name (different pieces of the same area).
  const mmbNameMap = new Map<string, { startIdx: number; count: number }[]>()
  // prefab index -> the MMB block name it came from, for diagnosing orphans
  const prefabSource: string[] = []
  // prefab index -> the 4-char DAT chunk name of its MMB block. Generators name
  // the mesh they spawn by this, not by the 16-char name the MZB uses.
  const prefabChunk: string[] = []
  // prefab index -> the DAT directory of its MMB block, for scoped lookups
  const prefabDir: string[] = []

  // MMB block names of the sun and moon meshes, which only sky generators place
  const skyObjectNames = new Set(['sunsphere', 'moonsphere'])
  const celestial: { name: string; chunk: string; dir: string; meshes: ParsedZoneMesh[] }[] = []

  for (let i = 0; i < mmbBlocks.length; i++) {
    const block = mmbBlocks[i]
    const start = block.dataOffset + BLOCK_PADDING
    const len = block.dataLength - BLOCK_PADDING
    if (len <= 0) continue
    try {
      const blockData = new Uint8Array(buffer, start, len)
      const decryptedData = decodeMmb(blockData)
      const name = readMmbName(decryptedData)

      const meshes = parseMmbBlock(decryptedData)

      // Resolve texture names to material indices
      for (const mesh of meshes) {
        if (!mesh.textureName) {
          // Blank texture name — resolved after all MMB blocks are parsed
          mesh.materialIndex = -1
          mesh.untextured = true
          continue
        }
        const texIdx = textureNameMap.get(mesh.textureName)
        if (texIdx !== undefined) {
          mesh.materialIndex = texIdx
        } else {
          mesh.materialIndex = -1
        }
      }

      // The sun and moon: kept aside and appended after everything else, so
      // they renumber nothing and play no part in the fallback texture. The
      // procedural sky replaced them until sky generators could place them.
      if (skyObjectNames.has(name)) {
        if (meshes.length) celestial.push({ name, chunk: block.name.trim(), dir: block.dir, meshes })
        continue
      }

      if (meshes.length > 0) {
        const startIdx = prefabs.length
        prefabs.push(...meshes)
        // Accumulate ALL blocks per name — zones have multiple blocks with the same name
        let arr = mmbNameMap.get(name)
        if (!arr) {
          arr = []
          mmbNameMap.set(name, arr)
        }
        arr.push({ startIdx, count: meshes.length })
        for (let m = 0; m < meshes.length; m++) {
          meshes[m].meshName = name
          prefabSource[startIdx + m] = name
          prefabChunk[startIdx + m] = block.name.trim()
          prefabDir[startIdx + m] = block.dir
        }
      }
    } catch { /* skip */ }
  }
  // Assign fallback texture to blank-name meshes using the zone's most-used texture.
  // These meshes have 16 ASCII spaces as their texture name (blank), meaning they
  // should use the zone's primary terrain texture. We find it by usage frequency.
  const texUsage = new Map<number, number>()
  for (const p of prefabs) {
    if (p.materialIndex >= 0) texUsage.set(p.materialIndex, (texUsage.get(p.materialIndex) || 0) + 1)
  }
  let fallbackTexIdx = -1
  let fallbackMax = 0
  for (const [idx, count] of texUsage) {
    if (count > fallbackMax) { fallbackMax = count; fallbackTexIdx = idx }
  }
  if (fallbackTexIdx >= 0) {
    let count = 0
    for (const p of prefabs) {
      if (p.materialIndex === -1) { p.materialIndex = fallbackTexIdx; count++ }
    }
    if (count > 0) console.log(`[ZoneFile] ${count} untextured meshes → fallback texture[${fallbackTexIdx}]`)
  }

  for (const c of celestial) {
    const startIdx = prefabs.length
    for (let m = 0; m < c.meshes.length; m++) {
      const mesh = c.meshes[m]
      mesh.meshName = c.name
      mesh.celestial = true
      prefabs.push(mesh)
      prefabSource[startIdx + m] = c.name
      prefabChunk[startIdx + m] = c.chunk
      prefabDir[startIdx + m] = c.dir
    }
  }

  onProgress?.(`MMB: ${prefabs.length} meshes from ${mmbBlocks.length} blocks, ${mmbNameMap.size} unique names`)

  // ── Pass 3: MZB transforms (with name-based lookup) ──
  const mzbBlocks = blocks.filter(b => b.type === BLOCK_MZB)
  onProgress?.(`Parsing ${mzbBlocks.length} MZB blocks...`)

  let mzbTotal = 0
  let mzbMatched = 0
  const unmatchedNames = new Map<string, number>()
  const matchedNames = new Set<string>()
  const collisionParts: ParsedCollision[] = []

  for (const block of mzbBlocks) {
    const start = block.dataOffset + BLOCK_PADDING
    const len = block.dataLength - BLOCK_PADDING
    if (len <= 0) continue
    try {
      const blockData = new Uint8Array(buffer, start, len)
      const decryptedData = decodeMzb(blockData)
      const rawInstances = parseMzbBlock(decryptedData)
      mzbTotal += rawInstances.length

      // Collision geometry lives further into this same decrypted block.
      // Failure here must not cost us the zone, so it is isolated.
      try {
        const part = parseMzbCollision(decryptedData)
        if (part) collisionParts.push(part)
      } catch (err) {
        onProgress?.(`Warning: collision parse failed — ${err}`)
      }

      for (const inst of rawInstances) {
        const mappings = mmbNameMap.get(inst.name)
        if (!mappings) {
          // An MZB entry naming an MMB block we do not have is placement data
          // being thrown away. That is the shape the weather geometry's missing
          // positions would take, so record what was dropped rather than
          // silently skipping it.
          unmatchedNames.set(inst.name, (unmatchedNames.get(inst.name) ?? 0) + 1)
          continue
        }
        mzbMatched++
        matchedNames.add(inst.name)

        // Create instances for ALL meshes across ALL MMB blocks with this name
        for (const mapping of mappings) {
          for (let m = 0; m < mapping.count; m++) {
            instances.push({
              meshIndex: mapping.startIdx + m,
              transform: inst.transform,
              ...(inst.lights.length && { lights: inst.lights }),
              ...(inst.door && { door: inst.door }),
            })
          }
        }
      }
    } catch (err) {
      onProgress?.(`Warning: MZB parse failed — ${err}`)
    }
  }

  const unmatchedCount = { total: mzbTotal, matched: mzbMatched }

  // Console, not onProgress: this is the question of whether FFXI ships
  // placement for the geometry we cannot place. Also list the MMB block names
  // that no MZB entry ever referenced — the other side of the same ledger.
  {
    const dropped = [...unmatchedNames.entries()].sort((a, b) => b[1] - a[1])
    console.log(
      `[MZBMATCH] ${mzbMatched}/${mzbTotal} MZB entries matched an MMB name; ` +
      `${dropped.length} distinct names unmatched` +
      (dropped.length ? `: ${JSON.stringify(dropped.slice(0, 25))}` : ''),
    )
    // The other side of the ledger: MMB blocks that exist but no MZB entry
    // names. These are the prefabs that end up drawn at identity.
    const neverNamed = [...mmbNameMap.keys()].filter(n => !matchedNames.has(n))
    console.log(
      `[MMBNAMES] ${mmbNameMap.size} MMB block names; ` +
      `never named by any MZB entry: ${neverNamed.length} ` +
      JSON.stringify(neverNamed.slice(0, 30)),
    )
  }

  {
    const referencedIdx = new Set(instances.map(i => i.meshIndex))
    const bySource = new Map<string, number>()
    for (let i = 0; i < prefabs.length; i++) {
      if (referencedIdx.has(i)) continue
      const src = prefabSource[i] ?? '(no MMB name recorded)'
      bySource.set(src, (bySource.get(src) ?? 0) + 1)
    }
    const rows = [...bySource.entries()].sort((a, b) => b[1] - a[1])
    console.log(
      `[ORPHANSRC] ${prefabs.length - referencedIdx.size} of ${prefabs.length} prefabs unreferenced, by MMB block name: ` +
      JSON.stringify(rows.slice(0, 30)),
    )
  }

  const collision = mergeCollision(collisionParts)

  // Console, not just onProgress: onProgress only paints a transient loading
  // message, and collision counts are the thing to check when walking feels
  // wrong in a zone.
  if (collision) {
    // Bounds are the cheap check for the grid over-scan reading junk offsets:
    // stray geometry lands far outside the zone and blows the box up.
    const v = collision.vertices
    let minX = Infinity, minY = Infinity, minZ = Infinity
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
    for (let i = 0; i < v.length; i += 3) {
      if (v[i] < minX) minX = v[i]; if (v[i] > maxX) maxX = v[i]
      if (v[i + 1] < minY) minY = v[i + 1]; if (v[i + 1] > maxY) maxY = v[i + 1]
      if (v[i + 2] < minZ) minZ = v[i + 2]; if (v[i + 2] > maxZ) maxZ = v[i + 2]
    }
    const r = (n: number) => Math.round(n)
    console.log(
      `[Collision] ${collision.indices.length / 3} tris, ${v.length / 3} verts, ` +
      `from ${collisionParts.length} MZB block(s), ` +
      `bounds x[${r(minX)},${r(maxX)}] y[${r(minY)},${r(maxY)}] z[${r(minZ)},${r(maxZ)}]`,
    )
    const heights = new Map<number, number>()
    const wMin = [Infinity, Infinity], wMax = [-Infinity, -Infinity]
    for (let f = 0; f < collision.waterHeight.length; f++) {
      const h = collision.waterHeight[f]
      if (Number.isNaN(h)) continue
      heights.set(h, (heights.get(h) ?? 0) + 1)
      for (let k = 0; k < 3; k++) {
        const vi = collision.indices[f * 3 + k] * 3
        wMin[0] = Math.min(wMin[0], v[vi]); wMax[0] = Math.max(wMax[0], v[vi])
        wMin[1] = Math.min(wMin[1], v[vi + 2]); wMax[1] = Math.max(wMax[1], v[vi + 2])
      }
    }
    if (heights.size > 0) {
      console.log(
        `[Collision] water on ${[...heights.values()].reduce((a, b) => a + b, 0)} tris at ` +
        [...heights].sort((a, b) => a[0] - b[0]).slice(0, 12).map(([h, n]) => `${h.toFixed(2)} x${n}`).join(', ') +
        `; footprint x[${r(wMin[0])},${r(wMax[0])}] z[${r(wMin[1])},${r(wMax[1])}]`,
      )
    }
  } else {
    console.log(`[Collision] none parsed from ${mzbBlocks.length} MZB block(s)`)
  }

  onProgress?.(`Instances: ${instances.length} (${unmatchedCount.matched}/${unmatchedCount.total} MZB entries matched MMB names)`)
  onProgress?.(
    collision
      ? `Collision: ${collision.indices.length / 3} triangles, ${collision.vertices.length / 3} vertices`
      : `Collision: none found`,
  )
  onProgress?.(`Result: ${prefabs.length} prefabs, ${instances.length} instances, ${textures.length} textures`)

  // Invert the name map into an array aligned to `textures`, so a texture
  // index alone is enough to name the sheet in any diagnostic.
  const textureNames: string[] = new Array(textures.length).fill('')
  for (const [name, idx] of textureNameMap) {
    if (idx >= 0 && idx < textureNames.length) textureNames[idx] = name
  }

  // ── Pass 3b: D3M effect meshes ──
  // Generators spawn these as well as MMBs. They join the prefab list flagged
  // `d3m`, so the resolver below finds them in scope like any other mesh, while
  // the renderer skips them on its draw-unplaced-at-origin path. Appended after
  // the MZB pass so no MZB index or fallback-texture choice can shift.
  let d3mCount = 0
  for (const block of blocks.filter(b => b.type === BLOCK_D3M)) {
    const start = block.dataOffset + BLOCK_PADDING
    const len = block.dataLength - BLOCK_PADDING
    if (len <= 0) continue
    const d = parseD3m(new Uint8Array(buffer, start, len))
    if (!d) continue
    const idx = prefabs.length
    prefabs.push({
      vertices: d.vertices, normals: d.normals, colors: d.colors, uvs: d.uvs,
      indices: d.indices,
      materialIndex: textureNameMap.get(d.textureName) ?? -1,
      blending: 0,
      textureName: d.textureName,
      d3m: true,
    })
    prefabChunk[idx] = block.name.trim()
    prefabDir[idx] = block.dir
    prefabSource[idx] = block.name.trim()
    d3mCount++
  }

  // ── Pass 3c: 0x21 sprite quads ──
  // What particle generators linking type 0x0E draw: the rain and its
  // splashes. Flagged `sprite`, appended like the D3Ms, and resolved only by
  // sprite links — Jugner's weat/rain holds both an MMB and a sprite named
  // `rain`.
  let spriteCount = 0
  const pushSprite = (s: ParsedSprite, name: string, dir: string, materialIndex: number) => {
    // The prefab's own geometry is every mesh in turn (the rain has one); a
    // lens flare also keeps them apart, since each has its own place.
    const vertices = s.meshes.flatMap(m => m.vertices)
    const idx = prefabs.length
    prefabs.push({
      vertices, normals: new Array(vertices.length).fill(0),
      colors: s.meshes.flatMap(m => m.colors), uvs: s.meshes.flatMap(m => m.uvs),
      indices: Array.from({ length: vertices.length / 3 }, (_, i) => i),
      materialIndex,
      blending: 0,
      textureName: s.textureName,
      sprite: true,
      ...(s.lensFlare && { flare: s.meshes }),
      ...(!s.lensFlare && s.meshes.length > 1 && { frames: s.meshes }),
    })
    prefabChunk[idx] = name
    prefabDir[idx] = dir
    prefabSource[idx] = name
    spriteCount++
  }
  for (const block of blocks.filter(b => b.type === BLOCK_SPRITE)) {
    const start = block.dataOffset + BLOCK_PADDING
    const len = block.dataLength - BLOCK_PADDING
    if (len <= 0) continue
    const s = parseSprite(new Uint8Array(buffer, start, len))
    if (s) pushSprite(s, block.name.trim(), block.dir, textureNameMap.get(s.textureName) ?? -1)
  }
  // The shared effects file's sprites, last, under their own directory. Their
  // textures join the pool at the end, after every index the zone already
  // uses, so no zone mesh's texture can change.
  let systemSprites = 0
  let systemTextures = 0
  for (const { name, sprite } of system?.sprites ?? []) {
    let mi = textureNameMap.get(sprite.textureName)
    const tex = mi === undefined ? system!.textures.get(sprite.textureName) : undefined
    if (tex) {
      mi = textures.length
      textures.push(tex)
      textureNames.push(sprite.textureName)
      textureNameMap.set(sprite.textureName, mi)
      systemTextures++
    }
    pushSprite(sprite, name, SYSTEM_DIR, mi ?? -1)
    systemSprites++
  }
  // And its meshes, the same way.
  for (const { name, mesh: d } of system?.meshes ?? []) {
    let mi = textureNameMap.get(d.textureName)
    const tex = mi === undefined ? system!.textures.get(d.textureName) : undefined
    if (tex) {
      mi = textures.length
      textures.push(tex)
      textureNames.push(d.textureName)
      textureNameMap.set(d.textureName, mi)
      systemTextures++
    }
    const idx = prefabs.length
    prefabs.push({
      vertices: d.vertices, normals: d.normals, colors: d.colors, uvs: d.uvs,
      indices: d.indices, materialIndex: mi ?? -1, blending: 0, textureName: d.textureName, d3m: true,
    })
    prefabChunk[idx] = name
    prefabDir[idx] = SYSTEM_DIR
    prefabSource[idx] = name
  }

  // KeyFrame curves, keyed by directory and chunk name, for scoped lookup.
  const keyframes = new Map<string, number[]>()
  for (const block of blocks.filter(b => b.type === BLOCK_KEYFRAME)) {
    const start = block.dataOffset + BLOCK_PADDING
    const len = block.dataLength - BLOCK_PADDING
    if (len <= 0) continue
    const curve = parseKeyFrames(new Uint8Array(buffer, start, len))
    if (curve) keyframes.set(block.dir + '|' + block.name.trim(), curve)
  }
  const findCurve = (dir: string, id: string): number[] | undefined => {
    const parts = dir ? dir.split('/') : []
    for (let depth = parts.length; depth >= 0; depth--) {
      const hit = keyframes.get(parts.slice(0, depth).join('/') + '|' + id)
      if (hit) return hit
    }
    return undefined
  }

  // ── Pass 4: generator model spawns ──
  // Water, sky layers and lamp glows are placed here, not in the MZB. Resolved
  // by the MMB chunk name, which matched every water spawn in the zones
  // measured (South Gustaberg, Lufaise, Misareaux).
  const spawns: GeneratorSpawn[] = []
  let unresolvedSpawns = 0
  const lightCurves = (dir: string, raw: { tracks: Partial<Record<string, string>> }) => {
    const out: GeneratorSpawn['curves'] = {}
    for (const ch of ['alpha', 'r', 'g', 'b'] as const) {
      const id = raw.tracks[ch]
      const curve = id ? findCurve(dir, id) : undefined
      if (curve) out[ch] = curve
    }
    return out
  }
  for (const block of blocks.filter(b => b.type === BLOCK_GENERATOR)) {
    const start = block.dataOffset + BLOCK_PADDING
    const len = block.dataLength - BLOCK_PADDING
    if (len <= 0) continue
    const raw = parseModelSpawn(new Uint8Array(buffer, start, len))
    if (!raw) continue
    // Look the model up in the generator's own directory first, then each
    // parent in turn, and take the nearest match. Matching by name alone
    // stamped a coastline terrain piece across the Gustaberg sea.
    // A point light has no model: it lights the zone objects naming it.
    if (raw.link === 'light') {
      if (raw.pointLight) {
        spawns.push({ generator: block.name.trim(), dir: block.dir, prefabIndices: [], ...raw, curves: lightCurves(block.dir, raw), todCurves: {} })
      }
      continue
    }
    // A distortion has no model either: it bends the screen behind it.
    if (raw.link === 'distortion') {
      spawns.push({ generator: block.name.trim(), dir: block.dir, prefabIndices: [], ...raw, curves: lightCurves(block.dir, raw), todCurves: {} })
      continue
    }
    // A ring is built, not looked up: bands between circles in the XY plane,
    // coloured per circle, untextured (xim RingMeshBuilder). Cure's rising
    // rings are these. Triggered ones only, for now: an auto-run ring would
    // start drawing in zones already judged (none were drawn before), so
    // those wait for a sweep and are left out as before.
    if (raw.ring && raw.emission.autoRun) continue
    if (raw.ring) {
      const { radii, colors, segments } = raw.ring
      const mesh: ParsedZoneMesh = { vertices: [], normals: [], colors: [], uvs: [], indices: [], materialIndex: -1, blending: 1, d3m: true, untextured: true }
      radii.forEach((r, layer) => {
        for (let j = 0; j < segments; j++) {
          const a = (2 * Math.PI * j) / segments
          mesh.vertices.push(r * Math.cos(a), -r * Math.sin(a), 0)
          mesh.normals.push(0, 0, 1)
          mesh.colors.push(...colors[layer].map(c => c / 255))
          mesh.uvs.push(0, 0)
        }
        if (layer === 0) return
        for (let j = 0; j < segments; j++) {
          const a = (layer - 1) * segments + j, b = (layer - 1) * segments + (j + 1) % segments
          const c = layer * segments + j, d = layer * segments + (j + 1) % segments
          mesh.indices.push(a, c, b, b, c, d)
        }
      })
      const idx = prefabs.length
      prefabs.push(mesh)
      prefabChunk[idx] = ''
      prefabDir[idx] = block.dir
      prefabSource[idx] = block.name.trim()
      spawns.push({ generator: block.name.trim(), dir: block.dir, prefabIndices: [idx], ...raw, curves: lightCurves(block.dir, raw), todCurves: {} })
      continue
    }
    let prefabIndices: number[] = []
    const parts = block.dir ? block.dir.split('/') : []
    for (let depth = parts.length; depth >= 0 && prefabIndices.length === 0; depth--) {
      const scope = parts.slice(0, depth).join('/')
      prefabIndices = []
      for (let p = 0; p < prefabChunk.length; p++) {
        if (prefabChunk[p] === raw.model && prefabDir[p] === scope &&
          !!prefabs[p].sprite === (raw.link !== 'mesh')) prefabIndices.push(p)
      }
    }
    // A sprite or flare the generator's own directories lack is looked for
    // anywhere in the zone, then in the shared effects file — retail's order
    // (xim ParticleLinkedDataProviders). Meshes keep the scoped lookup above.
    if (prefabIndices.length === 0 && raw.link !== 'mesh') {
      const anywhere = (inSystem: boolean) => {
        const out: number[] = []
        for (let p = 0; p < prefabChunk.length; p++) {
          if (prefabChunk[p] === raw.model && prefabs[p].sprite && (prefabDir[p] === SYSTEM_DIR) === inSystem) out.push(p)
        }
        return out.slice(0, 1)
      }
      prefabIndices = anywhere(false)
      if (prefabIndices.length === 0) prefabIndices = anywhere(true)
    }
    // Retail then looks for a mesh anywhere in the zone file, effect meshes
    // before zone meshes (xim resolveStaticMeshLink): Uleguerand Range's doors
    // (f_xa/door/_05*) link sit1, tam1 and tome in f_xa/effe, and the zone
    // mesh kabe beside them. Triggered generators only, as below.
    if (prefabIndices.length === 0 && raw.link === 'mesh' && !raw.emission.autoRun) {
      for (const d3m of [true, false]) {
        for (let p = 0; p < prefabChunk.length && !prefabIndices.length; p++) {
          if (prefabChunk[p] === raw.model && prefabDir[p] !== SYSTEM_DIR && !prefabs[p].sprite && !!prefabs[p].d3m === d3m) prefabIndices.push(p)
        }
        if (prefabIndices.length) break
      }
    }
    // A triggered generator's mesh may live in the shared effects file too
    // (footsteps' footprints and splashes). Only triggered ones: an auto-run
    // generator resolved this way would start drawing in zones already judged
    // — Whitegate's effe/setr lamps (ei30) are a lead, not yet checked.
    if (prefabIndices.length === 0 && raw.link === 'mesh' && !raw.emission.autoRun) {
      for (let p = 0; p < prefabChunk.length && !prefabIndices.length; p++) {
        if (prefabChunk[p] === raw.model && prefabDir[p] === SYSTEM_DIR && prefabs[p].d3m) prefabIndices.push(p)
      }
    }
    if (prefabIndices.length === 0) { unresolvedSpawns++; continue }
    const curves: GeneratorSpawn['curves'] = {}
    for (const ch of ['alpha', 'u', 'v', 'r', 'g', 'b', 'scaleX', 'scaleY', 'scaleZ'] as const) {
      const id = raw.tracks[ch]
      const curve = id ? findCurve(block.dir, id) : undefined
      if (curve) curves[ch] = curve
    }
    const todCurves: GeneratorSpawn['todCurves'] = {}
    for (const ch of ['r', 'g', 'b', 'alpha'] as const) {
      const id = raw.todTracks[ch]
      const curve = id ? findCurve(block.dir, id) : undefined
      if (curve) todCurves[ch] = curve
    }
    spawns.push({ generator: block.name.trim(), dir: block.dir, prefabIndices, ...raw, curves, todCurves })
  }
  // The shared generators the viewer starts itself (the footprint), resolved
  // against the shared sprites and meshes, under SYSTEM_SPAWN_DIR.
  for (const g of system?.generators ?? []) {
    const raw = parseModelSpawn(g.body)
    if (!raw || raw.link === 'light' || raw.link === 'distortion') continue
    const prefabIndices: number[] = []
    for (let p = 0; p < prefabChunk.length && !prefabIndices.length; p++) {
      if (prefabChunk[p] === raw.model && prefabDir[p] === SYSTEM_DIR && !!prefabs[p].sprite === (raw.link !== 'mesh')) prefabIndices.push(p)
    }
    if (!prefabIndices.length) { unresolvedSpawns++; continue }
    const curves: GeneratorSpawn['curves'] = {}
    for (const ch of ['alpha', 'u', 'v', 'r', 'g', 'b', 'scaleX', 'scaleY', 'scaleZ'] as const) {
      const curve = raw.tracks[ch] ? system!.keyframes.get(raw.tracks[ch]!) : undefined
      if (curve) curves[ch] = curve
    }
    spawns.push({ generator: g.name, dir: SYSTEM_SPAWN_DIR, prefabIndices, ...raw, curves, todCurves: {} })
  }
  if (spawns.length || unresolvedSpawns) {
    console.log(`[GENSPAWN] ${spawns.length} model spawns resolved, ${unresolvedSpawns} unresolved; ${d3mCount} D3M effect meshes, ${spriteCount} sprites loaded (${systemSprites} shared)`)
  }

  // ── Pass 5: environment records under <zone>/weat/<state>/ ──
  // Records elsewhere (event variants such as f_ro/ev01/fine) are cutscene
  // settings, not the zone's weather, and are left out.
  const environment: ZoneEnvRecord[] = []
  for (const block of blocks.filter(b => b.type === BLOCK_ENVIRONMENT)) {
    const parts = block.dir.split('/')
    const w = parts.indexOf('weat')
    if (w < 0 || w + 1 >= parts.length) continue
    const start = block.dataOffset + BLOCK_PADDING
    const len = block.dataLength - BLOCK_PADDING
    if (len <= 0) continue
    const rec = parseEnvironmentRecord(block.name, block.dir, parts[w + 1], new Uint8Array(buffer, start, len))
    if (rec) environment.push(rec)
  }
  if (environment.length) {
    const states = [...new Set(environment.map(r => r.state))]
    console.log(`[ENV] ${environment.length} environment records, states ${JSON.stringify(states)}`)
  }

  // Meshes filed under a weather folder are weather geometry, whatever their
  // texture is called. Riverne's sky meshes have blank texture names, slipped
  // past the name-based test and sat as a bundle at the zone origin.
  for (let p = 0; p < prefabs.length; p++) {
    const m = /(?:^|\/)weat\/([^/]+)/.exec(prefabDir[p] ?? '')
    if (m && prefabDir[p] !== SYSTEM_DIR) prefabs[p].weatherState = m[1]
  }

  const sounds: NonNullable<ParsedZone['sounds']> = []
  for (const block of blocks.filter(b => b.type === BLOCK_SOUND)) {
    const at = block.dataOffset + BLOCK_PADDING
    if (block.dataLength - BLOCK_PADDING < 12) continue
    const tag = String.fromCharCode(...new Uint8Array(buffer, at, 5))
    if (tag !== 'SeSep') continue
    sounds.push({ dir: block.dir, name: block.name.trim(), id: new DataView(buffer).getUint32(at + 8, true) })
  }

  // Effect routines (block 0x07): the scripts that time spell and ability
  // effects, and doors' open and close.
  const routines: EffectRoutine[] = []
  {
    const view = new DataView(buffer)
    for (const block of blocks.filter(b => b.type === BLOCK_ROUTINE)) {
      const start = block.dataOffset - 8
      const r = parseEffectRoutine(view, start, block.dataOffset + block.dataLength, block.dir, block.name.trim())
      if (r) routines.push(r)
    }
  }

  // Ambient sounds: generators linking a sound pointer (waterfalls, rivers,
  // birds, machinery). The pointer is looked for in the generator's folder and
  // its parents, then anywhere in the zone (xim AudioEmitter).
  const paths = new Map<string, NonNullable<ZoneSound['path']>>()
  for (const block of blocks.filter(b => b.type === BLOCK_PATH)) {
    const path = parsePath(buffer, block.dataOffset + BLOCK_PADDING, block.dataLength - BLOCK_PADDING)
    if (path) paths.set(block.dir + '|' + block.name.trim(), path)
  }
  const nearest = <T>(map: Map<string, T>, dir: string, name: string): T | undefined => {
    const parts = dir ? dir.split('/') : []
    for (let depth = parts.length; depth >= 0; depth--) {
      const hit = map.get(parts.slice(0, depth).join('/') + '|' + name)
      if (hit !== undefined) return hit
    }
    for (const [k, v] of map) if (k.endsWith('|' + name)) return v
    return undefined
  }
  const soundIds = new Map(sounds.map(s => [s.dir + '|' + s.name, s.id]))
  const ambient: ZoneSound[] = []
  for (const block of blocks.filter(b => b.type === BLOCK_GENERATOR)) {
    const len = block.dataLength - BLOCK_PADDING
    if (len <= 0) continue
    const raw = parseSoundSpawn(new Uint8Array(buffer, block.dataOffset + BLOCK_PADDING, len))
    if (!raw) continue
    const id = nearest(soundIds, block.dir, raw.sound)
    if (id === undefined) continue
    ambient.push({
      dir: block.dir, generator: block.name.trim(), id,
      position: raw.position, near: raw.near, far: raw.far, loop: raw.loop, every: raw.every, autoRun: raw.autoRun,
      path: raw.path ? nearest(paths, block.dir, raw.path) ?? null : null,
    })
  }

  return {
    prefabs, instances, textures, textureNames, collision, spawns, environment, sounds, ambient, routines,
    shared: { prefabs: systemSprites, textures: systemTextures },
  }
}

/**
 * Only the collision from a zone file (every MZB block's, merged), without
 * the meshes, textures and effects parseZoneFile builds: what the map maker
 * draws from.
 */
export function parseZoneCollision(buffer: ArrayBuffer): ParsedCollision | null {
  const reader = new DatReader(buffer)
  const parts: ParsedCollision[] = []
  for (const block of parseBlockChain(reader).filter(b => b.type === BLOCK_MZB)) {
    const len = block.dataLength - BLOCK_PADDING
    if (len <= 0) continue
    try {
      const part = parseMzbCollision(decodeMzb(new Uint8Array(buffer, block.dataOffset + BLOCK_PADDING, len)))
      if (part) parts.push(part)
    } catch { /* a block that will not parse costs only itself */ }
  }
  return mergeCollision(parts)
}

/** Concatenate collision from every MZB block in the file, rebasing indices. */
function mergeCollision(parts: ParsedCollision[]): ParsedCollision | null {
  if (parts.length === 0) return null
  if (parts.length === 1) return parts[0]

  const vertexCount = parts.reduce((n, p) => n + p.vertices.length, 0)
  const indexCount = parts.reduce((n, p) => n + p.indices.length, 0)
  const faceCount = parts.reduce((n, p) => n + p.faceFlags.length, 0)

  const vertices = new Float32Array(vertexCount)
  const indices = new Uint32Array(indexCount)
  const faceFlags = new Uint16Array(faceCount)
  const indexFlags = new Uint8Array(faceCount)
  const waterHeight = new Float32Array(faceCount)
  const terrain = new Uint8Array(faceCount)
  const normalY = new Float32Array(faceCount)
  const objectId = new Uint32Array(faceCount)
  let objBase = 0

  let vOff = 0, iOff = 0, fOff = 0
  for (const part of parts) {
    vertices.set(part.vertices, vOff)
    for (let i = 0; i < part.indices.length; i++) {
      indices[iOff + i] = part.indices[i] + vOff / 3
    }
    faceFlags.set(part.faceFlags, fOff)
    indexFlags.set(part.indexFlags, fOff)
    waterHeight.set(part.waterHeight, fOff)
    terrain.set(part.terrain, fOff)
    if (part.normalY) normalY.set(part.normalY, fOff)
    if (part.objectId) {
      let top = 0
      for (let i = 0; i < part.objectId.length; i++) {
        objectId[fOff + i] = part.objectId[i] + objBase
        if (part.objectId[i] + 1 > top) top = part.objectId[i] + 1
      }
      objBase += top
    }
    vOff += part.vertices.length
    iOff += part.indices.length
    fOff += part.faceFlags.length
  }

  return { vertices, indices, faceFlags, indexFlags, waterHeight, terrain, normalY, objectId }
}

/**
 * A path block (0x4A): "RAB", then offsets (from the data start) to the
 * points and the segments. A point is xyz, a radius and four unknown words
 * (32 bytes); a segment two point indices in the low 24 bits of a word each.
 * Layout from xim PathSection.
 */
function parsePath(buffer: ArrayBuffer, start: number, len: number): ZoneSound['path'] {
  if (len < 40) return null
  const v = new DataView(buffer, start, len)
  if (String.fromCharCode(v.getUint8(0), v.getUint8(1), v.getUint8(2)) !== 'RAB') return null
  const pointsAt = v.getUint32(16, true), pairsAt = v.getUint32(20, true)
  if (pointsAt + 16 > len || pairsAt + 16 > len) return null
  const pointCount = v.getUint32(pointsAt, true), pairCount = v.getUint32(pairsAt, true)
  if (pointsAt + 16 + pointCount * 32 > len || pairsAt + 16 + pairCount * 8 > len) return null
  const points: [number, number, number, number][] = []
  for (let i = 0; i < pointCount; i++) {
    const o = pointsAt + 16 + i * 32
    points.push([v.getFloat32(o, true), v.getFloat32(o + 4, true), v.getFloat32(o + 8, true), v.getFloat32(o + 12, true)])
  }
  const segments: [number, number][] = []
  for (let i = 0; i < pairCount; i++) {
    const o = pairsAt + 16 + i * 8
    const a = v.getUint32(o, true) & 0xFFFFFF, b = v.getUint32(o + 4, true) & 0xFFFFFF
    if (a < pointCount && b < pointCount) segments.push([a, b])
  }
  return segments.length ? { points, segments } : null
}

/** Census: the file's blocks as type, directory/name and length (diagnostic). */
export function blockList(buffer: ArrayBuffer): string[] {
  return parseBlockChain(new DatReader(buffer)).map(b => `${b.type.toString(16)} ${(b as { dir?: string }).dir ?? ''}/${String(b.name).replace(/\0/g, '').trim()} ${b.dataLength}`)
}

/** Census: the raw bytes of every block of one type (diagnostic). */
export function blockBytes(buffer: ArrayBuffer, type: number): { name: string; bytes: number[] }[] {
  return parseBlockChain(new DatReader(buffer)).filter(b => b.type === type).map(b => ({ name: String(b.name).replace(/\0/g, '').trim(), bytes: Array.from(new Uint8Array(buffer, b.dataOffset, b.dataLength)) }))
}

/**
 * A zone line: its id, the id of the line it leads to (in the other zone's
 * file), where it stands (DAT x, y, z), its turn about the vertical (yaw,
 * radians) and its box (x, y, z sizes before the turn). The box is thin
 * across the way through: thin in z at yaw 0 is crossed going north or
 * south (Bastok Markets' Port Bastok and Mines lines both).
 */
export interface ZoneLine { id: string; to: string; x: number; y: number; z: number; yaw: number; box: [number, number, number] }

/**
 * The zone's exits (2026-12-05). Blocks of type 0x36 whose data reads "RID"
 * at +8 hold regions: a count at +0x38, then 0x40-byte records from +0x40,
 * each a position (+8, +12, +16), a rotation (+0x18), a box size
 * (+0x20..+0x28) and a 4-character id (+0x2C). Zone lines' ids start with
 * "z" and come in pairs, a small box and a bigger one; the bigger carries
 * at +0x30 the id of the line it leads to, which stands in the other zone's
 * own file (Yhoator's z3g0 -> z3f5, Yuhtunga's). The small box of the pair
 * (no destination, `to` empty) stands 3-6 units inside the big one, so the
 * two give the way out (Bastok Markets' four, San d'Oria's three, all
 * Yhoator's: 804 of 845 exits have one within 12 units). Every "z" line is
 * returned.
 * Other ids: "_" doors, "f" (big boxes by water: fishing), "e", "m", "@".
 */
export function parseZoneLines(buffer: ArrayBuffer): ZoneLine[] {
  const out: ZoneLine[] = []
  const id4 = (u: Uint8Array, at: number) => { let s = ''; for (let k = 0; k < 4; k++) { const c = u[at + k]; if (c > 0x20 && c < 0x7f) s += String.fromCharCode(c) } return s }
  for (const b of parseBlockChain(new DatReader(buffer)).filter(q => q.type === 0x36)) {
    if (b.dataLength < 0x40) continue
    const u = new Uint8Array(buffer, b.dataOffset, b.dataLength), v = new DataView(buffer, b.dataOffset, b.dataLength)
    if (u[8] !== 0x52 || u[9] !== 0x49 || u[10] !== 0x44) continue
    const n = v.getUint32(0x38, true)
    for (let i = 0; i < n; i++) {
      const o = 0x40 + i * 0x40
      if (o + 0x40 > u.length) break
      const id = id4(u, o + 0x2c), to = id4(u, o + 0x30)
      if (id[0] !== 'z') continue
      out.push({
        id, to, x: v.getFloat32(o + 8, true), y: v.getFloat32(o + 12, true), z: v.getFloat32(o + 16, true),
        yaw: v.getFloat32(o + 0x18, true), box: [v.getFloat32(o + 0x20, true), v.getFloat32(o + 0x24, true), v.getFloat32(o + 0x28, true)],
      })
    }
  }
  return out
}
