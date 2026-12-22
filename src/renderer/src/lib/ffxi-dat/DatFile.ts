import { parseEffectRoutine, startHidden, type EffectRoutine } from './EffectRoutineParser'
import { DatReader } from './DatReader'
import { parseTextureBlock } from './TextureParser'
import { parseVertexBlock } from './MeshParser'
import { parseSkeleton } from './SkeletonParser'
import { parseAnimationDat } from './AnimationParser'
import type { ParsedDatFile, ParsedMesh, ParsedTexture, ParsedSkeleton, ParsedAnimation } from './types'

/**
 * Loads an FFXI DAT file containing a 3D model — NPCs, monsters, equipment,
 * faces and hair.
 *
 * Ported from Vanalytics `lib/ffxi-dat/DatFile.ts`, the loader that was left
 * behind when the zone renderer was extracted. Everything it calls
 * (`parseVertexBlock`, `parseSkeleton`, `parseTextureBlock`) already came
 * across with that port and has been sitting unused.
 *
 * Animation blocks (0x2B) are decoded too, so NPC and monster DATs come back
 * with their clips attached.
 */

const BLOCK_ROUTINE = 0x07
const BLOCK_IMG = 0x20
const BLOCK_BONE = 0x29
const BLOCK_VERTEX = 0x2A
export const BLOCK_ANIM = 0x2B
/** Model info: movement type, movement character, shake factor, weapon type.. */
const BLOCK_INFO = 0x45

const DATHEAD_SIZE = 8
const BLOCK_PADDING = 8
/**
 * A runaway-chain guard, not a size estimate. It was 500 until 2026-09-28; a scan
 * of all 52,876 DATs in a retail install found no mesh-carrying file past 500
 * blocks (the largest model files stay well under), but 30 mesh-less files in
 * ROM/296-300 do reach 504-509 with animation blocks after the cap, and the zone
 * reader lost whole zones to the same kind of silent cap. Matches ZoneFile.ts.
 */
const BLOCK_LIMIT = 20000

interface DatBlock {
  /** The block's four-character name (a mesh's part: hh_b, wep0..). */
  name: string
  type: number
  dataOffset: number
  dataLength: number
}

function parseBlockChain(reader: DatReader): DatBlock[] {
  const blocks: DatBlock[] = []
  let offset = 0

  while (offset < reader.length - DATHEAD_SIZE) {
    reader.seek(offset)
    const name = String.fromCharCode(reader.readUint8(), reader.readUint8(), reader.readUint8(), reader.readUint8()).replace(/[\0 ].*$/, '')
    const packed = reader.readUint32()
    const type = packed & 0x7F
    const nextUnits = (packed >> 7) & 0x7FFFF
    const blockSize = nextUnits * 16

    blocks.push({
      name,
      type,
      dataOffset: offset + DATHEAD_SIZE,
      dataLength: Math.max(0, blockSize - DATHEAD_SIZE),
    })

    if (nextUnits === 0) break
    offset += blockSize
    if (blocks.length > BLOCK_LIMIT) {
      console.warn(`[DatFile] block limit ${BLOCK_LIMIT} reached — the rest of this file is not read`)
      break
    }
  }

  return blocks
}

/**
 * @param skelMatrices Bone matrices from an external skeleton DAT, for models
 *   that attach to a character (equipment, faces, hair). NPCs and monsters carry
 *   their own skeleton, which is detected and preferred when present.
 */
export function parseDatFile(
  buffer: ArrayBuffer,
  skelMatrices?: number[][] | null,
): ParsedDatFile {
  const reader = new DatReader(buffer)
  const blocks = parseBlockChain(reader)

  const textures: ParsedTexture[] = []
  const meshes: ParsedMesh[] = []
  const textureMap = new Map<string, number>()
  let embeddedSkeleton: ParsedSkeleton | null = null

  // Textures and skeleton first: the mesh pass needs both.
  for (const block of blocks) {
    if (block.type === BLOCK_IMG) {
      try {
        const result = parseTextureBlock(
          reader,
          block.dataOffset + BLOCK_PADDING,
          block.dataLength - BLOCK_PADDING,
        )
        if (result) {
          textureMap.set(result.name, textures.length)
          textures.push(result.texture)
        }
      } catch { /* a bad texture must not lose the model */ }
    }

    if (block.type === BLOCK_BONE && !embeddedSkeleton) {
      try {
        embeddedSkeleton = parseSkeleton(reader)
      } catch { /* skip */ }
    }
  }

  // Embedded skeleton wins: a monster DAT is self-contained. Otherwise use the
  // caller's character skeleton. Weapons have neither and stay untransformed.
  const matrices = embeddedSkeleton?.matrices ?? skelMatrices ?? null

  for (const block of blocks) {
    if (block.type === BLOCK_VERTEX) {
      try {
        meshes.push(
          ...parseVertexBlock(
            reader,
            block.dataOffset + BLOCK_PADDING,
            block.dataLength - BLOCK_PADDING,
            textureMap,
            matrices,
          ).map(m => ({ ...m, part: block.name })),
        )
      } catch { /* skip */ }
    }
  }

  // Animations live in the same buffer; a DAT without 0x2B blocks yields none.
  let animations: ParsedAnimation[] = []
  if (blocks.some(b => b.type === BLOCK_ANIM)) {
    try { animations = parseAnimationDat(buffer) } catch { /* keep the model */ }
  }

  // Parts it starts with hidden (a sheathed blade's drawn twin, an open lid).
  let hidden: Set<number> | undefined
  if (blocks.some(b => b.type === BLOCK_ROUTINE)) {
    try {
      const view = new DataView(buffer)
      const set = startHidden(blocks.filter(b => b.type === BLOCK_ROUTINE)
        .map(b => parseEffectRoutine(view, b.dataOffset - DATHEAD_SIZE, b.dataOffset + b.dataLength, '', b.name))
        .filter((r): r is EffectRoutine => !!r))
      if (set.size) hidden = set
    } catch { /* keep the model */ }
  }

  return { meshes, textures, skeleton: embeddedSkeleton, animations, ...(hidden && { hidden }) }
}

/** True if this DAT carries animation blocks, even though we cannot decode them yet. */
export function hasAnimations(buffer: ArrayBuffer): boolean {
  return parseBlockChain(new DatReader(buffer)).some(b => b.type === BLOCK_ANIM)
}

/**
 * The footstep sound suffix from a feet model's info block (0x45): the
 * movement character (base 36; 0xFF reads '0') then the shake factor + 1, as
 * xim's playFootEffect builds it. Surveyed over every race (2026-10-24): the
 * character is 1 for boots and shoes, 2 for sandals and the like; the shake
 * is 0 on Tarutaru, 2 on Galka, 1 on the rest. Null with no info block.
 */
export function readFootSound(buffer: ArrayBuffer): string | null {
  const reader = new DatReader(buffer)
  const block = parseBlockChain(reader).find(b => b.type === BLOCK_INFO)
  if (!block || block.dataLength < BLOCK_PADDING + 3) return null
  reader.seek(block.dataOffset + BLOCK_PADDING + 1)
  const movement = reader.readUint8()
  const shake = reader.readUint8()
  return (movement === 0xFF ? '0' : movement.toString(36)) + (shake + 1).toString(36)
}

/** Parse a standalone skeleton DAT (the per-race files in SKELETON_PATHS). */
export function parseSkeletonDat(buffer: ArrayBuffer): ParsedSkeleton | null {
  return parseSkeleton(new DatReader(buffer))
}
