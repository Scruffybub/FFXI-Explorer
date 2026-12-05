import * as THREE from 'three'
import type { ParsedZone } from './ffxi-dat'
import type { ZoneMap } from './mapMaker'
import { isSkyWeatherMesh } from './zoneMeshKinds'

/**
 * The map maker's textured style (Ryan, 2026-12-03): the zone's own ground
 * art, seen from straight above, in place of the palette's flat colours.
 *
 * The zone's visible model is drawn with an orthographic camera over exactly
 * the map's frame, one render pixel per map pixel, in the DAT's own space
 * (the same space as the collision the map is traced from; ZoneViewer turns
 * both over together). Everything more than KEEP_ABOVE units above the
 * floor at that spot is left out (`ZoneMap.heights`, the topmost floor per
 * pixel), so roofs, ceilings and tree canopies don't hide the ground. Unlit:
 * texel x vertex colour x 2 (128 is neutral), the game's own baked shading.
 * Transparency by the game's rules (ZoneViewer, from kuluu): a mesh named
 * `_...` is a cut-out at 0.375, render state 0x8000 blends over its base,
 * everything else is opaque.
 */

/** Units above the floor still drawn: rugs, steps, fences, low walls; not roofs or ceilings. */
const KEEP_ABOVE = 2.5

const VERT = /* glsl */ `
  attribute vec4 aColor;
  varying vec2 vUv;
  varying vec4 vCol;
  varying vec3 vWorld;
  void main() {
    vUv = uv;
    vCol = aColor;
    #ifdef USE_INSTANCING
      vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
    #else
      vec4 w = modelMatrix * vec4(position, 1.0);
    #endif
    vWorld = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`

const FRAG = /* glsl */ `
  uniform sampler2D map;
  uniform float uHasMap;
  uniform sampler2D uHeight;
  uniform vec4 uFrame;
  uniform float uKeep;
  uniform float uMode;
  varying vec2 vUv;
  varying vec4 vCol;
  varying vec3 vWorld;
  void main() {
    // The floor under this spot (DAT y is down: smaller is higher).
    float h = texture2D(uHeight, vec2((vWorld.x - uFrame.x) / uFrame.z, (uFrame.y - vWorld.z) / uFrame.w)).r;
    if (h < 1.0e8 && vWorld.y < h - uKeep) discard;
    vec4 t = uHasMap > 0.5 ? texture2D(map, vUv) : vec4(1.0);
    float a = t.a * min(1.0, vCol.a * 2.0);
    if (uMode > 0.5 && uMode < 1.5 && a < 0.375) discard;
    gl_FragColor = vec4(min(t.rgb * vCol.rgb * 2.0, vec3(1.0)), uMode > 1.5 ? a : 1.0);
  }
`

/**
 * The zone from straight above over the map's frame: RGBA, map.width x
 * map.height, alpha 0 where nothing was drawn.
 */
export function renderZoneTopDown(zone: ParsedZone, map: ZoneMap): Uint8ClampedArray {
  const W = map.width, H = map.height, s = map.scale
  const left = map.bounds.minX - map.pad / s, top = map.bounds.maxZ + map.pad / s
  const spanX = W / s, spanZ = H / s

  // The floor height per pixel; no floor is a huge value (nothing clipped there).
  const hData = new Float32Array(W * H)
  for (let i = 0; i < hData.length; i++) hData[i] = map.heights[i] === Infinity ? 1e9 : map.heights[i]
  const heightTex = new THREE.DataTexture(hData, W, H, THREE.RedFormat, THREE.FloatType)
  heightTex.magFilter = heightTex.minFilter = THREE.NearestFilter
  heightTex.needsUpdate = true

  const disposables: { dispose(): void }[] = [heightTex]
  const scene = new THREE.Scene()

  // The zone's most-used texture stands in for one that doesn't resolve (as ZoneViewer).
  const usage = new Map<number, number>()
  for (const p of zone.prefabs) if (!p.d3m && !p.celestial && !p.sprite && zone.textures[p.materialIndex]) usage.set(p.materialIndex, (usage.get(p.materialIndex) ?? 0) + 1)
  let fallback = -1, most = 0
  for (const [k, n] of usage) if (n > most) { most = n; fallback = k }

  const texCache = new Map<object, THREE.DataTexture>()
  const placed = new Map<number, THREE.Matrix4[]>()
  for (const inst of zone.instances) {
    let arr = placed.get(inst.meshIndex)
    if (!arr) placed.set(inst.meshIndex, (arr = []))
    arr.push(new THREE.Matrix4().fromArray(inst.transform))
  }
  let minY = Infinity
  const box = new THREE.Box3()

  for (const [idx, matrices] of placed) {
    const p = zone.prefabs[idx]
    if (!p || p.d3m || p.celestial || p.sprite || p.weatherState || isSkyWeatherMesh(p) || !p.indices.length) continue
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(p.vertices.map(v => (Number.isFinite(v) ? v : 0)), 3))
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(p.uvs.map(v => (Number.isFinite(v) ? v : 0)), 2))
    geo.setAttribute('aColor', new THREE.Float32BufferAttribute(p.colors.map(v => (Number.isFinite(v) ? v : 1)), 4))
    let maxIndex = 0
    for (const k of p.indices) if (k > maxIndex) maxIndex = k
    geo.setIndex(new THREE.BufferAttribute(maxIndex > 65535 ? new Uint32Array(p.indices) : new Uint16Array(p.indices), 1))
    geo.computeBoundingBox()
    disposables.push(geo)

    const src = p.untextured ? null : (zone.textures[p.materialIndex] ?? zone.textures[fallback])
    let tex: THREE.DataTexture | null = src ? texCache.get(src) ?? null : null
    if (src && !tex) {
      tex = new THREE.DataTexture(new Uint8Array(src.rgba), src.width, src.height, THREE.RGBAFormat)
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping
      tex.magFilter = THREE.LinearFilter
      tex.minFilter = THREE.LinearMipmapLinearFilter
      tex.generateMipmaps = true
      tex.flipY = false
      tex.needsUpdate = true
      texCache.set(src, tex)
      disposables.push(tex)
    }
    const cutout = (p.meshName ?? '').startsWith('_')
    const blend = !cutout && ((p.blending >>> 0) & 0x8000) !== 0
    const mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        map: { value: tex },
        uHasMap: { value: tex ? 1 : 0 },
        uHeight: { value: heightTex },
        uFrame: { value: new THREE.Vector4(left, top, spanX, spanZ) },
        uKeep: { value: KEEP_ABOVE },
        uMode: { value: cutout ? 1 : blend ? 2 : 0 },
      },
      side: THREE.DoubleSide,
      transparent: blend,
      depthWrite: !blend,
      ...(blend && { polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 }),
    })
    disposables.push(mat)
    const mesh = new THREE.InstancedMesh(geo, mat, matrices.length)
    for (let i = 0; i < matrices.length; i++) {
      mesh.setMatrixAt(i, matrices[i])
      box.copy(geo.boundingBox!).applyMatrix4(matrices[i])
      if (box.min.y < minY) minY = box.min.y
    }
    mesh.instanceMatrix.needsUpdate = true
    mesh.frustumCulled = false
    scene.add(mesh)
  }

  // Straight down: DAT y is down, so the camera sits at the smallest y and
  // looks toward +y; up on the page is +z (north), right is +x (as the map).
  const cx = left + spanX / 2, cz = top - spanZ / 2
  const camera = new THREE.OrthographicCamera(-spanX / 2, spanX / 2, spanZ / 2, -spanZ / 2, 0.1, 20000)
  camera.up.set(0, 0, 1)
  camera.position.set(cx, (Number.isFinite(minY) ? minY : 0) - 50, cz)
  camera.lookAt(cx, camera.position.y + 1000, cz)
  camera.updateMatrixWorld()

  const canvas = document.createElement('canvas')
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: true })
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace
  const target = new THREE.WebGLRenderTarget(W, H, { depthBuffer: true })
  const out = new Uint8Array(W * H * 4)
  try {
    renderer.setClearColor(0x000000, 0)
    renderer.setRenderTarget(target)
    renderer.clear()
    renderer.render(scene, camera)
    renderer.readRenderTargetPixels(target, 0, 0, W, H, out)
  } finally {
    renderer.setRenderTarget(null)
    target.dispose()
    for (const d of disposables) d.dispose()
    renderer.dispose()
    renderer.forceContextLoss()
  }
  // GL rows run bottom up; the map's run top down.
  const rgba = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y++) rgba.set(out.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4)
  return rgba
}

/**
 * The drawn map with the zone's ground art in place of its colours: full on
 * walkable ground, faded on ground out of reach (roofs, ledges), the ink
 * (outlines, walls) kept on top. Where nothing was drawn the map stays as it was.
 */
export function texturedGround(map: ZoneMap, art: Uint8ClampedArray): ZoneMap {
  const W = map.width, H = map.height, top = map.heights
  const rgba = new Uint8ClampedArray(map.rgba)
  const upx = 1 / map.scale
  const band = (h: number) => Math.floor(h / map.contour)
  const walk = (j: number) => top[j] !== Infinity && map.reach[j] === 1
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x, o = i * 4, h = top[i]
      if (h === Infinity || map.ink[i] || art[o + 3] === 0) continue
      let c = lift(art[o], art[o + 1], art[o + 2])
      if (map.reach[i]) {
        // The relief the flat art hides: light from the north-west on the
        // slope (DAT y down) and the drawn map's contour lines, fainter.
        const hx = x + 1 < W && top[i + 1] !== Infinity ? top[i + 1] : h
        const hy = y + 1 < H && top[i + W] !== Infinity ? top[i + W] : h
        const lit = Math.max(-1, Math.min(1, ((hx - h) + (hy - h)) / upx * 0.5))
        c = c.map(v => v * (1 + lit * RELIEF))
        if ((x + 1 < W && walk(i + 1) && band(top[i + 1]) !== band(h)) || (y + 1 < H && walk(i + W) && band(top[i + W]) !== band(h))) {
          c = c.map((v, k) => v * (1 - CONTOUR) + CONTOUR_INK[k] * CONTOUR)
        }
        for (let k = 0; k < 3; k++) rgba[o + k] = c[k]
      } else {
        // As much art as the drawn map has ground here: it fades out of reach
        // into the paper (mapMaker fadePx), and so does the art, rather than
        // laying flat grey blocks over the sea floor round a town.
        const away = Math.abs(map.rgba[o] - PAPER[0]) + Math.abs(map.rgba[o + 1] - PAPER[1]) + Math.abs(map.rgba[o + 2] - PAPER[2])
        const f = FADED * Math.min(1, away / 90)
        for (let k = 0; k < 3; k++) rgba[o + k] = c[k] * f + map.rgba[o + k] * (1 - f)
      }
    }
  }
  return { ...map, rgba }
}

/**
 * Dark ground lifted, light ground left nearly alone: indoor floors carry
 * the game's dim baked light (Port Jeuno's gatehouse passages read black).
 * Luminance l goes to l + (1 - l)^3 x LIFT, the colour scaled to match.
 */
function lift(r: number, g: number, b: number): number[] {
  const l = (0.299 * r + 0.587 * g + 0.114 * b) / 255
  const u = 1 - l, to = l + u * u * u * LIFT
  if (l < 0.02) return [to * 255, to * 255, to * 255]
  const k = to / l
  return [Math.min(255, r * k), Math.min(255, g * k), Math.min(255, b * k)]
}
const LIFT = 0.45

/** Hill shading on the art (the drawn styles use 0.4-0.45 on flat colour). */
const RELIEF = 0.3
/** Contour lines over the art: a share of the ink colour. */
const CONTOUR = 0.3
const CONTOUR_INK = [44, 44, 50]
/** Ground out of reach (roofs, ledges): the art at this share over the drawn map. */
const FADED = 0.45
/** The clean palette's paper (mapMaker PALETTES.clean.paper), which the textured style draws on. */
const PAPER = [246, 244, 239]
