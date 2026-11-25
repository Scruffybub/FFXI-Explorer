import { useCallback, useMemo, useRef, useEffect, useState, useSyncExternalStore } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { OrbitControls } from '@react-three/drei'
import {
  EffectComposer, Bloom, SMAA, N8AO, Vignette, HueSaturation, BrightnessContrast,
  DepthOfField, Autofocus,
} from '@react-three/postprocessing'
import * as THREE from 'three'
import type { ParsedZone, ParsedDatFile, ParsedAnimation, ZoneEnvRecord } from '../lib/ffxi-dat'
import { sampleSkyGradient, SYSTEM_SPAWN_DIR } from '../lib/ffxi-dat'
import { sampleKeyFrames } from '../lib/ffxi-dat/GeneratorParser'
import { buildModel, type BuiltModel } from '../lib/modelBuild'
import { blinkOverlay, invertRigidMatrix4, newBlinker, poseSkeleton, skinMeshes, type PoseOverlay } from '../lib/skinning'
import { CollisionWorld } from '../lib/CollisionWorld'
import type { MovementClips } from '../lib/characterModel'
import { clipsForMotion } from '../lib/motions'
import { moonFrameFor } from '../lib/vanaTime'
import {
  GammaBlendPass, GAMMA_BLEND_LAYER, SRGB_GLSL,
} from '../lib/GammaBlendPass'
import { HazePass, hazeUniforms, HAZE_PX_OVERRIDE } from '../lib/HazePass'
import {
  ffxiLight, FFXI_LIGHT_PARS, FFXI_LIGHT_VERTEX, sampleTerrainLight, sunDirection, zoneFogShift,
} from '../lib/zoneLighting'
import { applySpawnStages, setSubtractive, untexturedTexel } from '../lib/spawnStages'
import { SkyLayers } from './SkyLayers'
import { WeatherParticles, ZoneEffects, TriggeredEffects, footstepDir, zoneMeshPicker, waterFolders, colourSheet } from './WeatherParticles'
import { childEvents } from '../lib/weatherEvents'
import { footstepSoundId, playSound } from '../lib/footstepSounds'
import { AmbientSounds } from '../lib/ambientSounds'
import { curveStart, rotationOrder } from '../lib/ximRules'
import { renderScaleStore } from '../lib/renderScale'
import { frameCapStore } from '../lib/frameCap'
import { LampLights } from './LampLights'
import { zoneLamps, LAMP_VERTEX_PARS, LAMP_FRAGMENT_PARS, LAMP_VERTEX, buildLampTexture, lampSlots } from '../lib/zoneLamps'
import { LensFlare } from './LensFlare'
import { NpcStations } from './NpcStations'
import { setZoneMeshes } from '../lib/zoneExport'
import { CameraPathPlayer } from './CameraPathPlayer'
import { cameraPathStore } from '../lib/cameraPath'
import { CutscenePlayer } from './CutscenePlayer'
import { cutscenePlayerMotion, cutscenePlayerPose, cutsceneStore, cutsceneTalkTime } from '../lib/cutscene'
import { raceFace, type RaceFace } from '../lib/npcStations'
import type {
  LightingSettings, PointLightSettings, PostSettings, SceneSettings, SurfaceInfo, ToneMappingMode,
} from '../lib/settings'

/**
 * What a map-view capture is worth in world units.
 *
 * `unitsPerPixel` is the number that matters for stitching captures together:
 * two captures share a scale when this matches, whatever their zones' sizes.
 */
export interface MapScale {
  unitsTall: number
  unitsWide: number
  unitsPerPixel: number
  pixelHeight: number
}

interface ZoneViewerProps {
  zoneData: ParsedZone
  lighting: LightingSettings
  post: PostSettings
  scene: SceneSettings
  pointLights: PointLightSettings
  selectedLightId?: number | null
  placingLight?: boolean
  onPlaceLight?: (position: [number, number, number]) => void
  inspecting?: boolean
  onInspectResult?: (info: SurfaceInfo) => void
  onFlySpeedChange?: (speed: number) => void
  /** Player character to walk around as, if one has been built. */
  character?: ParsedDatFile | null
  characterMotion?: string | null
  /** The race's idle, walk and run, which walk mode plays by itself. */
  characterMoves?: MovementClips | null
  /** Weather states this zone carries geometry for, once it has been parsed. */
  onWeatherStates?: (states: string[]) => void
  /** Map view's current scale, for the panel's readout. Null when it is off. */
  onMapScale?: (scale: MapScale | null) => void
  /** Sound → Zone sounds: the ambient sounds' level, 0 = off. */
  soundVolume?: number
  /** The zone's name, for a recorded flythrough's file name. */
  zoneName?: string
  /** Scene → NPCs: the install and the zone's id, whose NPC posts to show. */
  npcZone?: { root: string; id: number } | null
}

const TONE_MAPPING: Record<ToneMappingMode, THREE.ToneMapping> = {
  none: THREE.NoToneMapping,
  linear: THREE.LinearToneMapping,
  reinhard: THREE.ReinhardToneMapping,
  cineon: THREE.CineonToneMapping,
  aces: THREE.ACESFilmicToneMapping,
  agx: THREE.AgXToneMapping,
  neutral: THREE.NeutralToneMapping,
}

/** Returns sky colors, fog color, and exposure multiplier for a given hour (0-24) */
function getTimeOfDayParams(hour: number) {
  const h = ((hour % 24) + 24) % 24

  const keys = [
    { t: 0,  sky: [0.05, 0.05, 0.12], horizon: [0.08, 0.08, 0.15], zenith: [0.02, 0.02, 0.08], fog: '#1a1a2e', exposure: 0.25 },
    { t: 5,  sky: [0.08, 0.07, 0.18], horizon: [0.25, 0.15, 0.25], zenith: [0.04, 0.04, 0.12], fog: '#2a1a30', exposure: 0.4 },
    { t: 6,  sky: [0.35, 0.25, 0.35], horizon: [0.85, 0.45, 0.30], zenith: [0.15, 0.12, 0.30], fog: '#c8886a', exposure: 0.75 },
    { t: 7,  sky: [0.50, 0.55, 0.70], horizon: [0.90, 0.70, 0.50], zenith: [0.25, 0.30, 0.55], fog: '#d4a878', exposure: 0.95 },
    { t: 10, sky: [0.45, 0.58, 0.78], horizon: [0.72, 0.78, 0.85], zenith: [0.28, 0.38, 0.62], fog: '#b8c8d8', exposure: 1.1 },
    { t: 14, sky: [0.45, 0.58, 0.78], horizon: [0.72, 0.78, 0.85], zenith: [0.28, 0.38, 0.62], fog: '#b8c8d8', exposure: 1.1 },
    { t: 17, sky: [0.55, 0.45, 0.50], horizon: [0.90, 0.55, 0.30], zenith: [0.30, 0.25, 0.45], fog: '#d09060', exposure: 0.95 },
    { t: 18, sky: [0.40, 0.25, 0.40], horizon: [0.80, 0.35, 0.25], zenith: [0.18, 0.12, 0.32], fog: '#a06048', exposure: 0.6 },
    { t: 19, sky: [0.12, 0.10, 0.22], horizon: [0.30, 0.18, 0.25], zenith: [0.06, 0.05, 0.15], fog: '#2a1a30', exposure: 0.4 },
    { t: 21, sky: [0.05, 0.05, 0.12], horizon: [0.08, 0.08, 0.15], zenith: [0.02, 0.02, 0.08], fog: '#1a1a2e', exposure: 0.25 },
    { t: 24, sky: [0.05, 0.05, 0.12], horizon: [0.08, 0.08, 0.15], zenith: [0.02, 0.02, 0.08], fog: '#1a1a2e', exposure: 0.25 },
  ]

  let lo = keys[0], hi = keys[keys.length - 1]
  for (let i = 0; i < keys.length - 1; i++) {
    if (h >= keys[i].t && h <= keys[i + 1].t) { lo = keys[i]; hi = keys[i + 1]; break }
  }
  const span = hi.t - lo.t
  const f = span === 0 ? 0 : (h - lo.t) / span
  const lerp3 = (a: number[], b: number[]) => [
    a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f,
  ] as [number, number, number]

  const nightFactor = (() => {
    if (h >= 19 || h < 5) return 1
    if (h >= 5 && h < 7) return 1 - (h - 5) / 2
    if (h >= 17 && h < 19) return (h - 17) / 2
    return 0
  })()

  return {
    sky: lerp3(lo.sky, hi.sky),
    horizon: lerp3(lo.horizon, hi.horizon),
    zenith: lerp3(lo.zenith, hi.zenith),
    nightFactor,
    exposure: lo.exposure + (hi.exposure - lo.exposure) * f,
    fogColor: lo.fog === hi.fog ? lo.fog : (() => {
      const lc = new THREE.Color(lo.fog), hc = new THREE.Color(hi.fog)
      return '#' + lc.lerp(hc, f).getHexString()
    })(),
  }
}

interface ZoneUniforms {
  fogHeightBase: { value: number }
  fogHeightRange: { value: number }
  bakedInfluence: { value: number }
}

/**
 * Patches a zone material with:
 *  1. Height-based fog attenuation (thickest below fogHeightBase).
 *  2. Dark-transparent discard, so foliage sprite backgrounds vanish while
 *     low-alpha-but-coloured ground tiles survive.
 *  3. A blend factor on FFXI's baked vertex colours, so lit mode can dial them
 *     down instead of multiplying baked shadows on top of real ones.
 */
function patchZoneShader(
  material: THREE.Material,
  uniforms: ZoneUniforms,
  lit: boolean,
  variant: string,
  keepAlpha = false,
  gameFog = false,
) {
  // 'ffxi': Zone weather drives the lighting — FFXI's own vertex lighting and
  // MODULATE2X stage in place of the baked-colour curve. See lib/zoneLighting.ts.
  const ffxi = variant === 'ffxi'
  // Zone weather's fog is the game's: plain linear, no height falloff — in
  // Dynamic lighting too. Dynamic kept the viewer's own height fog, which
  // leaves anything above its base height at 6% fog, so hills and cliffs stood
  // clear of a storm that Original buried in haze (Ryan, 2026-10-04).
  const linearFog = ffxi || gameFog
  // Lamp light: in the game's own light (ffxi); as extra emitted light where
  // three lights the material (Dynamic, game-sun Lambert), so lamps still
  // light the ground at night; else added to the baked colour as the game
  // adds it to its terrain light (texel x vertex colour x 2 x lamp) — a
  // multiply could not lift a surface the night had made black.
  // Dynamic (lit) gets real point lights instead (LampLights).
  const lampEmissive = !ffxi && !lit && 'emissive' in material
  const lampAdd = !ffxi && !lit && !lampEmissive
  material.onBeforeCompile = (shader) => {
    if (ffxi) Object.assign(shader.uniforms, ffxiLight)
    Object.assign(shader.uniforms, zoneLamps)
    shader.uniforms.fogHeightBase = uniforms.fogHeightBase
    shader.uniforms.fogHeightRange = uniforms.fogHeightRange
    shader.uniforms.bakedInfluence = uniforms.bakedInfluence

    shader.vertexShader = shader.vertexShader.replace(
      '#include <fog_pars_vertex>',
      `#include <fog_pars_vertex>
      varying float vWorldY;
      ${LAMP_VERTEX_PARS}
      ${ffxi ? FFXI_LIGHT_PARS : ''}`
    )
    shader.vertexShader = shader.vertexShader.replace(
      '#include <fog_vertex>',
      `#include <fog_vertex>
      #ifdef USE_INSTANCING
        vec4 hfWorldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
      #else
        vec4 hfWorldPos = modelMatrix * vec4(position, 1.0);
      #endif
      vWorldY = hfWorldPos.y;
      ${LAMP_VERTEX}
      ${ffxi ? FFXI_LIGHT_VERTEX : ''}`
    )
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <fog_pars_fragment>',
      `#include <fog_pars_fragment>
      varying float vWorldY;
      uniform float fogHeightBase;
      uniform float fogHeightRange;
      ${LAMP_FRAGMENT_PARS}
      ${ffxi ? FFXI_LIGHT_PARS + SRGB_GLSL : ''}`
    )

    // Blend the baked vertex colour toward white so lit mode can reduce it.
    // color_fragment sits inside main(), so the uniform is declared up front
    // where it is unambiguously at global scope.
    shader.fragmentShader = `uniform float bakedInfluence;\n${shader.fragmentShader}`
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>',
      // vColor is declared vec4 in this three.js version even without
      // USE_COLOR_ALPHA, so swizzle rather than assume a component count.
      //
      // A power curve rather than a linear blend toward white. Both reach the
      // same endpoints — influence 1 keeps the baked colour, 0 removes it — but
      // lerping crushes dark detail on the way: the pond bed's 0.07 lifts to
      // 0.675 at the default 0.35 and its depth shading disappears, whereas the
      // curve holds it at 0.394.
      // Note: vertex colours recur at exactly 128/255 and never exceed it,
      // which hints the encoding range may be 0..128 rather than 0..255. Scaling
      // by 2 was tried and reverted: it brightened lit surfaces enough to look
      // glossy, and a uniform multiply cannot change shadow contrast anyway,
      // since shadowed and lit vertices scale together.
      //
      // Vertex alpha is FFXI's overlay weight and must survive this override for
      // meshes that blend (keepAlpha): three's own color_fragment multiplies it
      // in, and replacing the chunk silently dropped it, so no overlay ever faded
      // (Gustaberg's squares, 2026-09-27). Left out otherwise, so the default
      // and the older overlay toggle render exactly as they always have.
      ffxi
        // FFXI: lit = saturate(vertex colour × light), then MODULATE2X with the
        // texel, saturated — in gamma, as the game multiplies, so the texel is
        // encoded for the multiply and the result decoded back.
        ? `#if defined( USE_COLOR_ALPHA ) || defined( USE_COLOR )
            vec3 ffLit = clamp( vColor.rgb * ( vFfxiL + vLampL ), 0.0, 1.0 );
          #else
            vec3 ffLit = clamp( 0.5 * ( vFfxiL + vLampL ), 0.0, 1.0 );
          #endif
          diffuseColor.rgb = gbDecode( clamp( 2.0 * gbEncode( diffuseColor.rgb ) * ffLit, 0.0, 1.0 ) );
          #if defined( USE_COLOR_ALPHA )
            ${keepAlpha ? 'diffuseColor.a *= vColor.a;' : ''}
          #endif`
        : `// The texel itself, before the night's darkening of the material colour:
      // lamps light it at full strength, as the game adds them to its terrain light.
      #ifdef USE_MAP
        vec3 lampTexel = sampledDiffuseColor.rgb;
      #else
        vec3 lampTexel = vec3( 1.0 );
      #endif
      #if defined( USE_COLOR_ALPHA )
        diffuseColor.rgb *= pow( max( vColor.rgb, vec3( 0.0 ) ), vec3( bakedInfluence ) );
        ${keepAlpha ? 'diffuseColor.a *= vColor.a;' : ''}
      #elif defined( USE_COLOR )
        diffuseColor.rgb *= pow( max( vColor.rgb, vec3( 0.0 ) ), vec3( bakedInfluence ) );
      #endif
      ${lampAdd ? `#if defined( USE_COLOR_ALPHA ) || defined( USE_COLOR )
        diffuseColor.rgb += lampTexel * vColor.rgb * 2.0 * vLampL;
      #else
        diffuseColor.rgb += lampTexel * vLampL;
      #endif` : ''}`
    )

    if (lampEmissive) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        totalEmissiveRadiance += diffuseColor.rgb * vLampL;`
      )
    }

    // DXT3 alpha fix: boost alpha for any pixel that still has visible colour,
    // so only near-black transparent pixels get discarded. This works on
    // diffuseColor (the value alphaTest actually reads) rather than the
    // fragment output, which is not assigned yet at this point in the shader.
    // Both alpha overrides are skipped for meshes that blend via vertex alpha:
    // forcing opacity there would defeat the very weight we are honouring.
    if (!keepAlpha) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <alphatest_fragment>',
        `float _lum = dot( diffuseColor.rgb, vec3( 0.299, 0.587, 0.114 ) );
        if ( _lum > 0.05 ) diffuseColor.a = 1.0;
        #include <alphatest_fragment>`
      )

      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <premultiplied_alpha_fragment>',
        `#include <premultiplied_alpha_fragment>
        gl_FragColor.a = 1.0;`
      )
    }
    if (LAMP_DEBUG) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <dithering_fragment>',
        '#include <dithering_fragment>\n  gl_FragColor = vec4(vLampL, 1.0);'
      )
    }
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <fog_fragment>',
      `#ifdef USE_FOG
        #ifdef FOG_EXP2
          float fogFactor = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
        #else
          float fogFactor = ${linearFog ? '(vFogDepth - fogNear) / max(fogFar - fogNear, 0.0001)' : 'smoothstep(fogNear, fogFar, vFogDepth)'};
        #endif
        ${linearFog ? '' : 'float heightAtten = 1.0 - smoothstep(fogHeightBase, fogHeightBase + fogHeightRange, vWorldY); fogFactor *= max(heightAtten, 0.06);'}
        gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, clamp(fogFactor, 0.0, 1.0));
      #endif`
    )
  }
  // Distinct key per shader variant — a shared key would make three reuse the
  // wrong compiled program. This has to cover anything that rewrites the
  // shader, including PCSS, which swaps the global shadow chunk: with a fixed
  // key three would keep the stale program and the meshes vanish entirely.
  const cacheKey = `zone-shader-${lit ? 'lit' : 'basic'}-${variant}${keepAlpha ? '-va' : ''}${gameFog ? '-gf' : ''}`
  material.customProgramCacheKey = () => cacheKey
}

/** Diagnostic: skip prefabs the instance list never references. */
const SKIP_UNREFERENCED =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).has('nounref')
/** Diagnostic ?nolamplights=1: Dynamic without its lamp point lights (for timing). */
const NO_LAMP_LIGHTS =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).has('nolamplights')
/** Diagnostic ?lampdebug=1: zone meshes show only their lamp light. */
const LAMP_DEBUG =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).has('lampdebug')
/** Diagnostic: draw generator meshes at the zone origin as before (see "misplaced"). */
const KEEP_GEN_UNREF =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).has('keepgenunref')

/** Diagnostic: render water meshes with the ordinary opaque material. */
const DISABLE_WATER_SHADER =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).has('nowater')

/**
 * Diagnostic: dump every unreferenced prefab with its full texture string,
 * material index, whether that material resolves to a real texture, and its
 * bounding size.
 *
 * This is the weather investigation's measuring instrument. FFXI parks its
 * weather domes and effect geometry in the file with no MZB instance record,
 * so the unreferenced set is where all of it lives. The texture string packs
 * two fields and the raw spacing is preserved here on purpose — the whole
 * lead is that the first field reads as a weather *state* and the second as
 * an *element* ("fogd  clod_a01", "thdr  kumori").
 *
 * `texOk` matters as much as the name: the first weather attempt drew domes
 * with the fallback texture and concluded the geometry was wrong. Whether the
 * material index resolves is the difference between a parser problem and a
 * presentation problem, and they need different fixes.
 */
const CENSUS =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).has('census')

/**
 * Diagnostic: draw *only* prefabs whose texture string contains this substring,
 * and nothing else — terrain included.
 *
 * The old `showWeather` toggle drew every weather state at once on top of the
 * zone, which is why it looked like nonsense and was removed. Isolating one
 * name is the opposite approach and the only way to tell what a given prefab
 * actually is: `pick=niji` in Misareaux Coast draws the rainbow alone against
 * an empty scene.
 *
 * When set, `isSkyWeatherMesh` is bypassed entirely, so this can look at the
 * geometry that filter normally hides.
 */
const PICK =
  typeof window !== 'undefined'
    ? (new URLSearchParams(window.location.search).get('pick') ?? '').toLowerCase()
    : ''

/**
 * Diagnostic, PICK-only: how the picked meshes composite —
 * `additive`, `alpha` or `opaque`.
 *
 * The zone renderer has no blending mode at all today: the blend flag drives
 * only `useAlpha = blending > 0`, which sets `alphaTest`, so FFXI's `0x0`,
 * `0x2000` and `0x8000` all collapse to alpha-tested opaque. That is why
 * `effect  taki`, a greyscale waterfall streak sheet, renders as dark cloth.
 */
const BLEND_MODE =
  typeof window !== 'undefined'
    ? (new URLSearchParams(window.location.search).get('blend') ?? '').toLowerCase()
    : ''

/** Diagnostic, PICK-only: drop vertex colours, which are very dark here. */
/**
 * Experiment: choose materials from the texture's measured alpha profile
 * (`ParsedTexture.alphaProfile`) instead of the mesh's blend flag.
 *
 *   1  full — cutout alpha-tests, translucent blends, solid does neither
 *   2  translucent only — cutout and solid keep today's behaviour exactly
 *   6  per-mesh **maximum** alpha over the UV rect. The one measure that
 *      separates the 4b black boxes from the art they sit beside.
 *
 *      scripts/uv-alpha-dump.cjs settled why the others could not: gateston's
 *      arch reads alpha 0 at 100% of its triangle centroids, and every one of
 *      those texels carries stone-grey RGB. The sheet keeps its art in RGB and
 *      a mask in alpha, so "how clear is this mesh" answers 100% for the arch
 *      and 100% for a black box alike. The arch only survives an alpha test at
 *      all because the GPU samples filtered and mipmapped, averaging in the
 *      1.8% of texels that are not zero — which is also why it speckles.
 *      A footprint MAX sees those texels directly: 224 for the arch, 0 for a
 *      box that is genuinely in dead space.
 *   5  per-mesh, sampled at the vertices rather than over the UV rect. The
 *      rect is far too coarse on an atlas: every gateston mesh measured
 *      >50% clear because its bounding rect covers empty sheet its triangles
 *      never touch, so mode 4 pinholed the arch while correctly deleting the
 *      black boxes. Vertex UVs land where the mesh actually is.
 *   4  per-mesh — ignore the texture-wide class entirely and ask what each
 *      mesh samples through its own UVs. The sheet is an atlas: gateston
 *      carries the Gustaberg arch, its banners, AND the quads that draw as
 *      §4b black boxes, all in one 98%-clear image. A texture-wide label
 *      cannot separate them because they are the same texture; a UV
 *      footprint can.
 *   3  conjunction — the flag decides *whether* a mesh is special, the
 *      profile decides *how*. Nothing happens to a mesh whose flag is 0.
 *
 * Mode 3 exists because ?blendexp measured worse both times, before and
 * after the alpha decode was fixed: it blends every flagged mesh, and 27-40%
 * of visible geometry carries 0x8000, most of it terrain whose texture has
 * no clear texels at all. Blending solid ground is what darkened the scene.
 * The flag alone is too broad and the profile alone is too broad; this is
 * the one combination neither experiment has tried.
 *
 * Default 0, and deliberately so. Mode 1 is the plan HANDOFF §0 agreed, but
 * the same census that classifies `gateston` a cutout at 98% clear also
 * classifies West Ronfaure's `ron_kab0` a cutout at 94% clear — and §5a
 * records that sheet rendering as solid ground, sampled over its whole UV
 * range. Clear share has now failed to separate cutouts from terrain three
 * independent ways, so this ships as a measurement rather than a default.
 */
const MAT_PROFILE =
  typeof window !== 'undefined'
    ? Number(new URLSearchParams(window.location.search).get('matprofile') ?? 0) || 0
    : 0

/**
 * Diagnostic, PICK-only: frame a single instance placement instead of all of
 * them.
 *
 * A sheet used by 81 placements spread over 600 units renders as 81 specks a
 * few pixels across, which is enough to locate geometry and not enough to say
 * what it is. `?pickinst=0` frames the first placement alone; the log reports
 * how many there were to choose from.
 */
const PICK_INST =
  typeof window !== 'undefined'
    ? (() => {
        const raw = new URLSearchParams(window.location.search).get('pickinst')
        const n = raw === null ? -1 : Number(raw)
        return Number.isFinite(n) ? n : -1
      })()
    : -1

/**
 * Diagnostic: isolate prefabs by index, e.g. `?pickprefab=156` or `156,128`.
 *
 * `?pick=` matches a texture name, which is the right handle when hunting an
 * effect but useless once a dump has narrowed the suspect to one prefab out of
 * nine sharing a sheet. Takes precedence over `?pick=` when both are set.
 */
const PICK_PREFAB =
  typeof window !== 'undefined'
    ? new Set(
        (new URLSearchParams(window.location.search).get('pickprefab') ?? '')
          .split(',')
          .map(t => t.trim())
          // Empty tokens must go BEFORE Number(): an absent param splits to
          // [''], and Number('') is 0, so the whole zone rendered as prefab 0
          // alone — a single cloud plate — with every default view broken.
          .filter(t => t.length > 0)
          .map(t => Number(t))
          .filter(n => Number.isFinite(n) && n >= 0),
      )
    : new Set<number>()

/**
 * Draw the meshes FFXI places with Generator chunks — seas, rivers, lamp glows —
 * at their generator transform, tinted and UV-scrolled. Without it they sit as
 * specks at the origin, which is what the unreferenced-prefab path shows today.
 * Camera-following sky layers are deliberately left out of this first stage.
 * See GeneratorParser for the format. Off by default until checked in game.
 */
const GEN_SPAWN =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('genspawn') === '1'

/**
 * Whether stage 1 draws this spawn in the world. Excluded:
 *  - sky layers: everything under a `weat/` directory is a weather state's
 *    sky (f_ta/weat/suny, /clod, /mist, /thdr, /wind, /fogd). Positioned
 *    relative to the sky, not the world — drawn at their raw position the
 *    sun sheet stood 80 units tall in the middle of Lufaise
 *  - anything flagged to follow the camera, for the same reason
 *  - alpha 0 tints with no alpha curve: nothing would ever make them visible.
 *    With a curve they are drawn and faded in by it — four of Gustaberg's
 *    whitecap patches start at 0 and breathe in and out on `naa1`-style bells
 */
function drawsInWorld(sp: {
  dir: string; followCamera: boolean; tint: number[]; curves?: { alpha?: number[] }; link?: string; renderState?: number
}): boolean {
  if (/(^|\/)weat(\/|$)/.test(sp.dir)) return false
  // Sprite particles (rain, splashes, mist) need a particle system; only the
  // weather's are drawn, by WeatherParticles.
  if (sp.link && sp.link !== 'mesh') return false
  // Haze bends the picture behind it (HazePass); drawn as a mesh, a grey blob.
  if ((sp.renderState ?? 0) & 0x10) return false
  if (sp.followCamera) return false
  return sp.tint[3] > 0 || !!sp.curves?.alpha
}


/**
 * Per-region darkening of generator water, applied to the tint's colour.
 *
 * Not decoded from the data: Ryan's eye against the game. With gamma-space
 * blending in place (GammaBlendPass) West Ronfaure's pond measured 56-76
 * against the game's 65, and he still judged it too light, 2026-09-27. The
 * remaining gap is likely FFXI's zone lighting, which it multiplies into
 * generator meshes and this renderer does not yet (kuluu zone_ffxi.wgsl
 * generator chain). Keyed on the generator's DAT directory and the water
 * texture, so it covers every Ronfaure pond and river (f_ro/effe/miz1, kawa)
 * and leaves waterfalls (tak1), lamps and flags alone.
 */
const WATER_TONE: { dir: string; texture: RegExp; rgb: number }[] = [
  { dir: 'f_ro/effe/', texture: /^effect\s+kaw/, rgb: 0.65 },
]

function waterTone(dir: string, textureName: string | undefined): number {
  const hit = WATER_TONE.find(t => dir.startsWith(t.dir) && t.texture.test(textureName ?? ''))
  return hit ? hit.rgb : 1
}

/**
 * The transform a generator gives its mesh, in DAT space. Composed exactly like
 * the MZB placements (MzbParser: T · Rz·Ry·Rx · S), which is Euler order ZYX.
 */
function spawnMatrix(s: { position: number[]; rotation: number[]; scale: number[]; billboard?: number }): THREE.Matrix4 {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(s.position[0], s.position[1], s.position[2]),
    // The particle's own rotation order (lib/ximRules).
    new THREE.Quaternion().setFromEuler(new THREE.Euler(s.rotation[0], s.rotation[1], s.rotation[2], rotationOrder(s.billboard ?? 0x0200))),
    new THREE.Vector3(s.scale[0], s.scale[1], s.scale[2]),
  )
}

/** Experiment selector for FFXI blend-flag handling; see the use site. */
/**
 * Mode 5 threshold: how clear a mesh must be, at its own vertices, before it is
 * alpha-tested. Default 0.95, i.e. "this mesh is entirely in empty space".
 *
 * 0.5 was tried first and pinholed the Gustaberg arch. The stone regions of
 * gateston carry scattered zero-alpha texels of their own — the data-mask use
 * of the channel from 5a — so alpha-testing a mesh that is merely mostly clear
 * perforates whatever solid art it also covers. Only a mesh that is clear
 * almost everywhere is safe, and such a mesh is one FFXI meant to be invisible:
 * a 4b black box.
 */
const MESH_CLEAR =
  typeof window !== 'undefined'
    ? (() => {
        const raw = new URLSearchParams(window.location.search).get('meshclear')
        const n = raw === null ? 0.95 : Number(raw)
        return Number.isFinite(n) ? n : 0.95
      })()
    : 0.95

/** Diagnostic for the mode 5 sampler: read v upside down, as it was first written. */
const V_FLIP =
  typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search).get('vflip') === '1'
    : false

const BLEND_EXP =
  typeof window !== 'undefined'
    ? Number(new URLSearchParams(window.location.search).get('blendexp') ?? 0) || 0
    : 0

/** 4c experiment: slide straddling UV rects back inside 0..1. */
/**
 * 4c: how to read FFXI's per-vertex alpha — 'off', 'direct', or 'double'.
 * See the colour-attribute code for what each means.
 */
const VERTEX_ALPHA =
  typeof window !== 'undefined'
    ? (new URLSearchParams(window.location.search).get('valpha') ?? '').toLowerCase()
    : ''

const UV_FIX =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).has('uvfix')

const NO_VCOLOR =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).has('novcolor')

const hasCameraOverride =
  typeof window !== 'undefined' &&
  (new URLSearchParams(window.location.search).has('yaw') ||
    new URLSearchParams(window.location.search).has('pitch') ||
    new URLSearchParams(window.location.search).has('gotowater') ||
    new URLSearchParams(window.location.search).has('campos'))

/**
 * FFXI truncates texture names to eight characters, so the full words this used
 * to look for ("river", "kawa", "taki") never appear. Real examples from the
 * zone files are "ron_riv" (Ronfaure's river), "kaw1" (kawa) and "tak_w01c"
 * (taki, a waterfall) — all of which were being drawn as ordinary opaque
 * geometry because none of them matched.
 */
/**
 * Only names that unambiguously denote a water *surface*.
 *
 * Two earlier attempts to widen this both backfired, and the failures are worth
 * recording. "ron_w01c" reads like Ronfaure water but is a large terrain mesh —
 * routing it through the transparent water material turned the zone into
 * overlapping ghosts. "ron_riv" reads like the river but is the river*bed*:
 * giving it the water shader made a patch of ground scroll in two directions.
 *
 * FFXI's eight-character texture names do not reliably say what a surface is,
 * so this stays narrow. Identifying real water surfaces needs a signal from the
 * file itself rather than the name.
 */
/**
 * Deliberately narrow. Findings from repeated attempts, so they are not redone:
 *  - "ron_w01c" reads like water but is terrain; the water material turned the
 *    whole zone into overlapping ghosts.
 *  - "ron_riv" IS West Ronfaure's pond surface (confirmed by clicking it with
 *    the inspector: material 25, blending 0). But routing it through the water
 *    material renders pale stacked planes, nothing like the game, so it is left
 *    as ordinary geometry until the intended blend mode is understood. The name
 *    describes the shared texture, not the surface — it is presumably East
 *    Ronfaure's river reused here.
 *  - Classifying by texture alpha ("no opaque texels") matched 325 of 349
 *    prefabs including rails, gates and trees, so alpha does not discriminate.
 *    That most textures report near-zero opaque texels also suggests the DXT
 *    alpha decode may be wrong across the board — worth investigating.
 */
/**
 * The weather state a prefab belongs to: the first 8-character column of its
 * texture string, lowercased — "clod", "thdr", "suny", "niji".
 *
 * Field 2 names the element mesh and field 1 the state that uses it, which is
 * why `clod  clod_a01` and `thdr  clod_a01` are the same cloud sheet stored
 * twice under different states. Grouping by field 1 is therefore exactly the
 * "pick a state, draw its geometry" the client does at runtime.
 */
function weatherStateOf(prefab: { textureName?: string }): string {
  return (prefab.textureName ?? '').slice(0, 8).trim().toLowerCase()
}

const WATER_NAME_RE =
  /water|wtr|sea_|umi_|wave|aqua|suimen|mizu|_ike|kawa|taki|falls/i

function isWaterMesh(prefab: { textureName?: string; blending: number }): boolean {
  return WATER_NAME_RE.test(prefab.textureName ?? '')
}

/**
 * Category prefixes for FFXI's own sky and weather meshes, which we replace
 * with the procedural sky. These are matched on the category field, so the
 * anchor and trailing whitespace keep them from catching ordinary geometry.
 *
 * "clod" (cloud), "mist", "rain" and "snow" were missing here. It went
 * unnoticed while unreferenced prefabs were skipped, because the weather domes
 * are stored unreferenced — once those started rendering, the cloud domes
 * appeared as large grey shells sitting in the middle of zones.
 */
const SKY_WEATHER_WORDS = [
  'aura', 'fine', 'suny', 'wind', 'star', 'moon', 'effect',
  'clod', 'mist', 'rain', 'snow', 'kumo', 'kumori', 'sora',
  // Added after a sweep found domes these never caught: tenkyu is 天球, a
  // celestial sphere, and strm is storm.
  'tenkyu', 'strm',
  // Added 2026-08-09 from the census, after Ryan photographed a rainbow and a
  // sheet of sunset glow sitting in zones that should not have been drawing.
  // niji is 虹 (rainbow); even is evening and yuh/yuhi is 夕日, the evening sun;
  // kaminari is 雷 (thunder); katn and smoke and thunder are states stored under
  // clod/wind/thdr; bahakumo is Bahamut cutscene cloud.
  'niji', 'even', 'yuh', 'yuhi', 'yuhiumi', 'kaminari', 'katn', 'smoke',
  'thunder', 'bahakumo',
]

/**
 * Categories that are never weather, whatever else the name looks like.
 *
 * `model` names a geometry template, not a weather state, so a widened filter
 * must not sweep it up on the strength of a word in its second field.
 *
 * An earlier version of this comment claimed Riverne - Site #A01's 142
 * unreferenced `model` prefabs *are* the floating islands and that hiding them
 * would delete the zone. **That was wrong.** Measured afterwards: those prefabs
 * cluster within ~23 units of the zone origin, while the zone spans
 * x[-884,966]; the islands come from the 18,053-entry instance list. Rendering
 * Riverne with `?nounref=1` — every unreferenced prefab dropped — changes the
 * frame by a mean absolute difference of **0.256** out of 255. They contribute
 * essentially nothing.
 */
const NEVER_WEATHER = new Set(['model'])
const SKY_WEATHER_RE = new RegExp(
  // A word on its own, or with a variant suffix like _a01, b01 or 01.
  `^(?:${SKY_WEATHER_WORDS.join('|')}|lf\\d+)(?:[a-z]?\\d+)?$`,
  'i',
)

/**
 * True for FFXI's own sky and weather meshes, which the procedural sky replaces.
 *
 * The texture string packs two fields — roughly "category  name" — and the
 * weather identity can be in **either**. Matching only the category missed a
 * lot: `fogd  clod_a01`, `dark  clod_b01`, `thdr  kumori`, `ukfi  strm` and
 * `squl  tenkyu01` are all weather domes under categories that mean nothing to
 * this list. A sweep of 18 zones found 8 still drawing one.
 *
 * Both fields are tested, split on whitespace and underscores, so `star_rivstar01`
 * and `clod_a01` reduce to `star` and `clod`.
 *
 * Matching is whole-token with only a numeric variant suffix allowed, not a
 * prefix: a bare prefix test would swallow anything named "windmill" or
 * "starboard".
 */
function isSkyWeatherMesh(prefab: { textureName?: string }): boolean {
  const raw = prefab.textureName ?? ''
  if (!raw) return false

  // The texture string is two FIXED 8-CHARACTER COLUMNS, not two whitespace-
  // separated words. Verified against all 83 distinct names in the census:
  // every one splits cleanly at index 8. Splitting on whitespace works only
  // while the first field is short enough to leave padding, and silently fails
  // whenever it fills the column — which is exactly the case for the names that
  // kept slipping through:
  //
  //   "kaminarikumori" -> "kaminari" + "kumori"    (not one 14-char word)
  //   "bahakumokum0"   -> "bahakumo" + "kum0"
  //   "star_rivstar01" -> "star_riv" + "star01"
  //   "niji    niji"   -> "niji"     + "niji"
  //
  // Underscores are still split within a field, so "star_riv" yields star, riv.
  const fields = [raw.slice(0, 8), raw.slice(8)]
  const tokens: string[] = []
  for (const field of fields) {
    for (const part of field.trim().split(/[\s_]+/)) if (part) tokens.push(part)
  }
  if (tokens.some(t => NEVER_WEATHER.has(t.toLowerCase()))) return false
  return tokens.some(t => SKY_WEATHER_RE.test(t))
}

const WATER_VERT = /* glsl */ `
  attribute vec3 color;
  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vViewDir;
  varying vec3 vWorldNormal;
  varying vec3 vColor;

  // The renderer uses a logarithmic depth buffer for these huge zones, and
  // three's built-in materials all write log-encoded depth. Without these
  // chunks the water tested conventional depth against log-encoded values —
  // an apples-to-oranges comparison that failed nearly everywhere, so the
  // water surfaces simply never appeared.
  // <common> must come first: logdepthbuf_vertex calls its
  // isPerspectiveMatrix() helper, and without it the program fails to
  // compile — which silently killed every water draw.
  #include <common>
  #include <logdepthbuf_pars_vertex>

  void main() {
    vUv = uv;
    vColor = color;
    #ifdef USE_INSTANCING
      vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
      vWorldNormal = normalize(mat3(modelMatrix * instanceMatrix) * normal);
      vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
    #else
      vec4 worldPos = modelMatrix * vec4(position, 1.0);
      vWorldNormal = normalize(mat3(modelMatrix) * normal);
      vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    #endif
    vWorldPos = worldPos.xyz;
    vViewDir = normalize(cameraPosition - worldPos.xyz);
    gl_Position = projectionMatrix * mvPosition;
    #include <logdepthbuf_vertex>
  }
`

const WATER_FRAG = /* glsl */ `
  uniform sampler2D map;
  uniform float time;
  uniform float sunStrength;
  uniform vec3 sunDirection;
  uniform vec3 sunTint;
  uniform float vertexTint;

  #include <logdepthbuf_pars_fragment>

  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vViewDir;
  varying vec3 vWorldNormal;
  varying vec3 vColor;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
               mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }

  void main() {
    #include <logdepthbuf_fragment>
    vec2 uv1 = vUv + vec2(time * 0.012, time * 0.008);
    vec2 uv2 = vUv * 1.12 + vec2(-time * 0.008, time * 0.014);
    vec4 tex = mix(texture2D(map, uv1), texture2D(map, uv2), 0.5);

    // FFXI bakes very dark values into water vertex colours (around 0.07 in
    // West Ronfaure). Multiplying straight through renders the river almost
    // black, so the tint is dialled back toward white by vertexTint.
    vec3 color = tex.rgb * mix(vec3(1.0), vColor, vertexTint);

    float ripple = noise(vWorldPos.xz * 0.5 + time * 0.8);
    color += vec3(0.04) * smoothstep(0.55, 0.8, ripple);

    // A broad specular lobe was tried here and removed: water surfaces are flat,
    // so the half-vector term saturates across the whole plane at once and turns
    // the river into a sheet of white. Any sun response has to be far tighter
    // and modulated by the ripple noise, not a plain Blinn-Phong highlight.
    vec3 n = normalize(vWorldNormal);
    vec3 h = normalize(normalize(sunDirection) + normalize(vViewDir));
    float spec = pow(max(dot(n, h), 0.0), 220.0);
    color += sunTint * spec * smoothstep(0.6, 0.95, ripple) * sunStrength * 0.15;

    // Deliberately ignores the texture's own alpha. FFXI's river textures
    // decode to almost no opacity at all — ron_riv measures 0% opaque, 57%
    // fully transparent, average alpha 45/255 — so multiplying by it left the
    // surface invisible and whatever sat behind the river showed through as a
    // pale sheet. The original opaque path forced alpha to 1.0 and never hit
    // this. Opacity comes from view angle alone: clearer looking straight down,
    // more reflective at grazing angles.
    float fresnel = pow(1.0 - max(dot(normalize(vViewDir), n), 0.0), 3.0);
    float alpha = mix(0.55, 0.95, fresnel);

    #ifdef WATER_DEBUG
      // ?waterdebug=1 — unmissable solid magenta, to verify the water planes
      // actually reach the screen without having to aim the camera at them.
      gl_FragColor = vec4(1.0, 0.0, 1.0, 1.0);
    #else
      gl_FragColor = vec4(color, alpha);
    #endif
  }
`

const WATER_DEBUG =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).has('waterdebug')

function createWaterMaterial(texture: THREE.DataTexture | null): THREE.ShaderMaterial {
  const uniforms: Record<string, { value: unknown }> = {
    time: { value: 0 },
    sunStrength: { value: 0.6 },
    sunDirection: { value: new THREE.Vector3(0.5, 1, 0.3).normalize() },
    sunTint: { value: new THREE.Color('#fff4e0') },
    vertexTint: { value: 0.35 },
  }
  if (texture) uniforms.map = { value: texture }

  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader: WATER_VERT,
    fragmentShader: WATER_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
    ...(WATER_DEBUG && { defines: { WATER_DEBUG: '' } }),
    // FFXI stores water as two coplanar passes: an opaque plane (blending 0) and
    // a translucent one (0x2000) at identical coordinates. Without an offset the
    // opaque twin wins the depth test and the water pass is never seen, since it
    // writes no depth of its own. Pull it toward the camera so it draws on top.
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  })
}

/** FFXI's internal effect clock: frames per second of generator time. */
const EFFECT_FPS = 60

/** One generator-placed mesh the animator drives each frame. */
interface SpawnAnim {
  tex: THREE.Texture | null              // null: an untextured layer
  uv: [number, number]                   // steady scroll per frame
  tint: THREE.Vector4                    // the stage uniform; w is tint alpha on /128
  life: number                           // frames per particle; 0 = forever
  curves: { alpha?: number[]; u?: number[]; v?: number[] }
  /** The tint bytes (after waterTone), and the time-of-day curves over them. */
  base: number[]
  tone: number
  tod: { r?: number[]; g?: number[]; b?: number[]; alpha?: number[] }
}

/**
 * Animates generator-placed meshes in FFXI effect frames — 60 a second.
 *
 * 60, not 30: FFXI counts effect time in 1/60 s (xim Fps.internalFps = 60.0).
 * The first build used kuluu's RETAIL_FPS of 30 and Ryan saw the surf roll at
 * half the game's speed, 2026-09-27. Scroll, life and curves all run on this
 * clock, so the sea scroll and the whitecap fades were half-speed too.
 *
 * Steady UV scroll accumulates forever. KeyFrame curves are sampled by the
 * particle's life progress; when a particle expires the generator re-emits it
 * (Gustaberg's surf: life 1000, re-emitted every 998 frames), so progress is
 * simply the frame count modulo the life. The U/V curves add to the texture
 * offset — that slide is the rolling surf. The alpha curve is the tint alpha
 * on the byte/255 scale, converted to the /128 scale the stage patch uses.
 *
 * Time-of-day curves (0x60-0x63), as the sky layers use them: a colour curve
 * sets that channel from the hour, an alpha curve multiplies the alpha. Many
 * water layers carry them — Bibiki Bay's shallows take their colour from
 * them — and ignoring them left those layers at their raw tint (water sweep,
 * 2026-10-11).
 */
function SpawnAnimator({ anims, timeOfDayRef }: { anims: SpawnAnim[]; timeOfDayRef: React.MutableRefObject<number> }) {
  useFrame(({ clock }) => {
    const frames = clock.getElapsedTime() * EFFECT_FPS
    const day = ((((timeOfDayRef.current ?? 12) / 24) % 1) + 1) % 1
    const decode = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))
    for (const a of anims) {
      let ox = a.uv[0] * frames
      let oy = a.uv[1] * frames
      let alpha = a.base[3] / 128
      if (a.life > 0) {
        const progress = (frames % a.life) / a.life
        if (a.curves.u) ox += sampleKeyFrames(a.curves.u, progress)
        if (a.curves.v) oy += sampleKeyFrames(a.curves.v, progress)
        if (a.curves.alpha) alpha = (sampleKeyFrames(a.curves.alpha, progress, curveStart(a.base[3])) * 255) / 128
      }
      const t = a.tod
      if (t.r) a.tint.x = decode(2 * sampleKeyFrames(t.r, day) * a.tone)
      if (t.g) a.tint.y = decode(2 * sampleKeyFrames(t.g, day) * a.tone)
      if (t.b) a.tint.z = decode(2 * sampleKeyFrames(t.b, day) * a.tone)
      if (t.alpha) alpha *= sampleKeyFrames(t.alpha, day)
      a.tint.w = alpha
      a.tex?.offset.set(ox % 1, oy % 1)
    }
  })
  return null
}

function WaterAnimator({ materials, vertexTint }: { materials: THREE.ShaderMaterial[]; vertexTint: number }) {
  useFrame(({ clock }) => {
    const t = clock.getElapsedTime()
    for (const mat of materials) {
      mat.uniforms.time.value = t
      if (mat.uniforms.vertexTint) mat.uniforms.vertexTint.value = vertexTint
    }
  })
  return null
}

/** Computes the sun direction either from the clock or from the manual angles. */
function sunDirectionFor(lighting: LightingSettings, timeOfDay: number): THREE.Vector3 {
  if (lighting.sunFollowsTimeOfDay) {
    const angle = ((timeOfDay - 6) / 12) * Math.PI
    return new THREE.Vector3(Math.cos(angle), Math.max(Math.sin(angle), 0.05), -0.3).normalize()
  }
  const az = THREE.MathUtils.degToRad(lighting.sunAzimuth)
  const el = THREE.MathUtils.degToRad(lighting.sunElevation)
  return new THREE.Vector3(
    Math.cos(el) * Math.sin(az),
    Math.max(Math.sin(el), 0.02),
    Math.cos(el) * Math.cos(az),
  ).normalize()
}

/**
 * Key light. The shadow camera is orthographic and follows the view, so a
 * modest shadow map still resolves sharp shadows across a very large zone.
 */
function SunLight({
  lighting, timeOfDay, waterMaterials, weather,
}: {
  lighting: LightingSettings
  timeOfDay: number
  waterMaterials: THREE.ShaderMaterial[]
  /**
   * Zone weather's records. With them, Dynamic lighting keeps its materials,
   * shadows and point lights but takes the light itself from the weather: the
   * sun's colour and direction by day, the moon's by night, and the ambient,
   * all from the records for this hour. The intensity sliders still scale them.
   */
  weather?: ZoneEnvRecord[]
}) {
  const lightRef = useRef<THREE.DirectionalLight>(null)
  const hemiRef = useRef<THREE.HemisphereLight>(null)
  const targetRef = useRef(new THREE.Object3D())
  const { scene, camera } = useThree()

  useEffect(() => {
    const target = targetRef.current
    scene.add(target)
    return () => { scene.remove(target) }
  }, [scene])

  useEffect(() => {
    const light = lightRef.current
    if (!light) return
    const cam = light.shadow.camera
    const r = lighting.shadowRadius
    cam.left = -r; cam.right = r; cam.top = r; cam.bottom = -r
    cam.near = 1
    cam.far = r * 6
    cam.updateProjectionMatrix()
    light.shadow.bias = lighting.shadowBias
    light.shadow.normalBias = lighting.shadowNormalBias
    light.shadow.radius = lighting.shadowSoftness
    light.shadow.mapSize.set(lighting.shadowMapSize, lighting.shadowMapSize)
    // Force the shadow map to be reallocated at the new resolution.
    light.shadow.map?.dispose()
    light.shadow.map = null as unknown as THREE.WebGLRenderTarget
    // mode and shadows are dependencies because the light itself only exists in
    // lit mode: switching over creates it without changing any shadow setting,
    // so without these the camera kept three's tiny default bounds and no
    // shadows appeared until a slider was nudged.
  }, [
    lighting.mode, lighting.shadows,
    lighting.shadowRadius, lighting.shadowBias, lighting.shadowNormalBias,
    lighting.shadowSoftness, lighting.shadowMapSize,
  ])

  useFrame(() => {
    const light = lightRef.current
    if (!light) return

    let dir = sunDirectionFor(lighting, timeOfDay)
    const sample = weather?.length ? sampleTerrainLight(weather, timeOfDay * 60) : null
    if (sample) {
      // The game's own sun direction (the flare and sky use it too); after
      // dark, the moon opposite it.
      dir = sunDirection(timeOfDay * 60, new THREE.Vector3())
      const day = dir.y > 0
      if (!day) dir.negate()
      dir.y = Math.max(dir.y, 0.05)
      dir.normalize()
      const c = day ? sample.sun : sample.moon
      light.color.setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace)
      const hemi = hemiRef.current
      if (hemi) {
        // The records' ambient tops out at 0.5 on the game's 2x scale.
        const a = sample.ambient
        hemi.color.setRGB(Math.min(1, a[0] * 2), Math.min(1, a[1] * 2), Math.min(1, a[2] * 2), THREE.SRGBColorSpace)
        hemi.groundColor.copy(hemi.color).multiplyScalar(0.5)
      }
    } else {
      light.color.set(lighting.sunColor)
      hemiRef.current?.color.set(lighting.skyColor)
      hemiRef.current?.groundColor.set(lighting.groundColor)
    }

    // Anchor the shadow volume a little ahead of the camera so detail lands
    // where the user is actually looking.
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion)
    const anchor = camera.position.clone().add(forward.multiplyScalar(lighting.shadowRadius * 0.45))

    targetRef.current.position.copy(anchor)
    targetRef.current.updateMatrixWorld()
    light.position.copy(anchor).add(dir.clone().multiplyScalar(lighting.shadowRadius * 2.5))
    light.target = targetRef.current

    for (const mat of waterMaterials) {
      if (!mat.uniforms.sunDirection) continue
      ;(mat.uniforms.sunDirection.value as THREE.Vector3).copy(dir)
      ;(mat.uniforms.sunTint.value as THREE.Color).set(lighting.sunColor)
      mat.uniforms.sunStrength.value =
        lighting.mode === 'lit' ? Math.min(lighting.sunIntensity * 0.25, 1.2) : 0.35
    }
  })

  if (lighting.mode !== 'lit') return null

  return (
    <>
      <directionalLight
        ref={lightRef}
        color={lighting.sunColor}
        intensity={lighting.sunIntensity}
        castShadow={lighting.shadows}
      />
      <hemisphereLight
        ref={hemiRef}
        color={lighting.skyColor}
        groundColor={lighting.groundColor}
        intensity={lighting.ambientIntensity}
      />
    </>
  )
}

function SkyAnimator({
  skyMaterial, timeOfDayRef, exposure, zoneWeather = false,
}: {
  skyMaterial: THREE.ShaderMaterial
  timeOfDayRef: React.RefObject<number>
  exposure: number
  /** Zone weather owns the fog and the light; the clock must not rescale them. */
  zoneWeather?: boolean
}) {
  const { gl, scene } = useThree()
  useFrame(() => {
    const tod = timeOfDayRef.current
    const params = getTimeOfDayParams(tod)

    const u = skyMaterial.uniforms
    ;(u.skyColor.value as THREE.Vector3).set(...params.sky)
    ;(u.horizonColor.value as THREE.Vector3).set(...params.horizon)
    ;(u.zenithColor.value as THREE.Vector3).set(...params.zenith)
    u.nightFactor.value = params.nightFactor
    const sunAngle = ((tod - 6) / 12) * Math.PI
    ;(u.sunDir.value as THREE.Vector3).set(Math.cos(sunAngle), Math.sin(sunAngle), -0.3).normalize()

    if (zoneWeather) {
      gl.toneMappingExposure = exposure
      return
    }
    gl.toneMappingExposure = params.exposure * exposure

    if (scene.fog) (scene.fog as THREE.FogExp2).color.set(params.fogColor)
  })
  return null
}

/**
 * The backdrop shown with the sky dome switched off.
 *
 * Either a flat colour, or that colour tinted by time of day so dusk still
 * reads as dusk. Following the clock is the older behaviour and stays the
 * default; the picker exists for screenshots against a chosen background.
 */
function BackgroundUpdater({
  timeOfDayRef, color, followTime,
}: {
  timeOfDayRef: React.RefObject<number>
  color: string
  followTime: boolean
}) {
  const { scene } = useThree()

  useEffect(() => {
    scene.background = new THREE.Color(color)
    return () => { scene.background = null }
  }, [scene, color])

  useFrame(() => {
    if (!(scene.background instanceof THREE.Color)) return
    if (!followTime) {
      scene.background.set(color)
      return
    }
    // Multiply rather than replace, so the picked colour still sets the hue
    // while the clock drives how dark it gets.
    const params = getTimeOfDayParams(timeOfDayRef.current)
    scene.background.set(color)
    scene.background.multiplyScalar(
      Math.max(params.sky[0], params.sky[1], params.sky[2]) * 2.2 + 0.15,
    )
  })

  return null
}

/**
 * The zone's own sky: FFXI's eight-band gradient from its environment records.
 *
 * Retail builds the dome as a lathe of rings at angle = altitude × π/2, so a
 * view ray's position on it is asin(ray.y) / (π/2), and its colour is the blend
 * of the two rings either side (kuluu-ffxi skybox.wgsl, read as a reference;
 * XIClient XiZone.cpp builds the rings). 1.57075 is retail's own π/2 literal.
 * Rays below the horizon take the first ring: the dome has nothing beneath it.
 */
function createZoneSkyMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uSkyColors: { value: Array.from({ length: 8 }, () => new THREE.Vector3()) },
      uSkyAlt: { value: [0, 1 / 7, 2 / 7, 3 / 7, 4 / 7, 5 / 7, 6 / 7, 1] },
    },
    vertexShader: `
      varying vec3 vWorldPosition;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPosition = worldPos.xyz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uSkyColors[8];
      uniform float uSkyAlt[8];
      varying vec3 vWorldPosition;
      void main() {
        vec3 dir = normalize(vWorldPosition - cameraPosition);
        float alt = asin(clamp(dir.y, 0.0, 1.0)) / 1.57075;
        int lo = 0;
        for (int i = 1; i < 8; i++) { if (uSkyAlt[i] <= alt) lo = i; }
        int hi = min(lo + 1, 7);
        float span = max(uSkyAlt[hi] - uSkyAlt[lo], 0.0001);
        float t = clamp((alt - uSkyAlt[lo]) / span, 0.0, 1.0);
        gl_FragColor = vec4(mix(uSkyColors[lo], uSkyColors[hi], t), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  })
}

/**
 * Zone weather, once a frame: the sky gradient, the terrain and water light
 * (ffxiLight, read by every 'ffxi' zone shader and the generator stages), and
 * the fog — all blended between the records either side of the time of day.
 * The fog is FFXI's plain linear fog; `fog` false (map view) leaves it off.
 */
function ZoneWeatherAnimator({
  material, records, timeOfDayRef, fog, fogScale = 1,
}: {
  material: THREE.ShaderMaterial
  records: ZoneEnvRecord[]
  timeOfDayRef: React.RefObject<number>
  fog: boolean
  /** The panel's Fog distance: stretches the records' fog, 1 = the game's. */
  fogScale?: number
}) {
  const { scene } = useThree()
  const controls = useThree(st => st.controls) as unknown as { target?: THREE.Vector3 } | null
  const decode = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))
  useEffect(() => {
    ffxiLight.uFfxiLightOn.value = 1
    if (fog) scene.fog = new THREE.Fog(0x808080, 0, 1000)
    return () => {
      ffxiLight.uFfxiLightOn.value = 0
      if (fog) scene.fog = null
    }
  }, [scene, fog])
  useFrame(({ camera }) => {
    const minutes = (timeOfDayRef.current ?? 12) * 60
    const light = sampleTerrainLight(records, minutes)
    if (light) {
      ffxiLight.uFfxiAmb.value.fromArray(light.ambient)
      ffxiLight.uFfxiSun.value.fromArray(light.sun)
      ffxiLight.uFfxiMoon.value.fromArray(light.moon)
      sunDirection(minutes, ffxiLight.uFfxiSunDir.value)
      ffxiLight.uFfxiMoonDir.value.copy(ffxiLight.uFfxiSunDir.value).negate()
      const f = scene.fog
      if (fog && f instanceof THREE.Fog) {
        f.color.setRGB(light.fogColor[0], light.fogColor[1], light.fogColor[2], THREE.SRGBColorSpace)
        // Retail's fog starts at a camera that sits just behind the player.
        // Orbiting, the camera hangs far off the point being looked at, and
        // stormy zones read as solid fog from above (2026-09-29). So in orbit
        // the fog starts at the orbit target: that point looks as the game
        // would show it, and the fog still thickens past it. Fly and walk
        // keep the camera as the start, as in game.
        const shift = controls?.target ? camera.position.distanceTo(controls.target) : 0
        zoneFogShift.value = shift
        f.near = light.fogStart * fogScale + shift
        f.far = Math.max(light.fogEnd, light.fogStart + 1) * fogScale + shift
      }
    }
    const g = sampleSkyGradient(records, minutes)
    if (!g) return
    const colors = material.uniforms.uSkyColors.value as THREE.Vector3[]
    for (let i = 0; i < 8; i++) {
      colors[i].set(decode(g.colors[i * 3]), decode(g.colors[i * 3 + 1]), decode(g.colors[i * 3 + 2]))
    }
    material.uniforms.uSkyAlt.value = g.altitudes
  })
  return null
}

function SkyDome({ size, material }: { size: number; material: THREE.ShaderMaterial }) {
  const meshRef = useRef<THREE.Mesh>(null)
  useFrame(({ camera }) => {
    if (meshRef.current) meshRef.current.position.copy(camera.position)
  })
  return (
    <mesh ref={meshRef} renderOrder={-1}>
      <sphereGeometry args={[size, 32, 32]} />
      <primitive object={material} attach="material" />
    </mesh>
  )
}

function FogController({ size, density }: { size: number; density: number }) {
  const { scene } = useThree()
  useEffect(() => {
    scene.fog = new THREE.FogExp2('#b8c8d8', (density * 1.8) / size)
    return () => { scene.fog = null }
  }, [scene, size, density])
  return null
}

/**
 * User-placed point lights, plus the optional camera headlamp. Lights live in
 * world space, outside the group that flips the zone upright.
 */
function PointLights({
  settings, selectedId,
}: {
  settings: PointLightSettings
  selectedId: number | null
}) {
  const refs = useRef(new Map<number, THREE.PointLight>())
  const headlampRef = useRef<THREE.PointLight>(null)
  const { camera } = useThree()

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime()
    for (const light of settings.lights) {
      const obj = refs.current.get(light.id)
      if (!obj) continue
      if (light.flicker > 0) {
        // Two out-of-phase sines read as an irregular flame rather than a pulse.
        const f =
          Math.sin(t * 11.3 + light.id * 2.7) * 0.6 +
          Math.sin(t * 6.1 + light.id * 5.1) * 0.4
        obj.intensity = light.intensity * (1 + f * light.flicker * 0.5)
      } else {
        obj.intensity = light.intensity
      }
    }
    if (headlampRef.current) headlampRef.current.position.copy(camera.position)
  })

  return (
    <>
      {settings.lights.map(light => (
        <group key={light.id} position={light.position}>
          <pointLight
            ref={(o: THREE.PointLight | null) => {
              if (o) refs.current.set(light.id, o)
              else refs.current.delete(light.id)
            }}
            color={light.color}
            intensity={light.intensity}
            distance={light.distance}
            decay={light.decay}
            castShadow={light.castShadow}
            shadow-mapSize-width={1024}
            shadow-mapSize-height={1024}
            shadow-bias={-0.005}
          />
          {settings.showGizmos && (
            <mesh raycast={() => null}>
              <sphereGeometry args={[selectedId === light.id ? 1.6 : 1.1, 10, 10]} />
              <meshBasicMaterial
                color={light.color}
                wireframe={selectedId !== light.id}
                toneMapped={false}
              />
            </mesh>
          )}
        </group>
      ))}

      {settings.headlamp && (
        <pointLight
          ref={headlampRef}
          color={settings.headlampColor}
          intensity={settings.headlampIntensity}
          distance={settings.headlampDistance}
          decay={1.4}
        />
      )}
    </>
  )
}

/**
 * Click-to-place: raycasts the zone geometry and reports where the user
 * clicked, so a light can be dropped onto that surface.
 */
function LightPlacer({
  meshes, active, onPlace,
}: {
  meshes: THREE.InstancedMesh[]
  active: boolean
  onPlace: (position: [number, number, number]) => void
}) {
  const { camera, gl } = useThree()

  useEffect(() => {
    if (!active) return
    const el = gl.domElement
    let downAt: { x: number; y: number } | null = null

    const onDown = (e: PointerEvent) => { downAt = { x: e.clientX, y: e.clientY } }
    const onUp = (e: PointerEvent) => {
      if (!downAt) return
      // Ignore camera drags — only a near-stationary click places a light.
      const moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y)
      downAt = null
      if (moved > 4) return

      const rect = el.getBoundingClientRect()
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1
      )
      const raycaster = new THREE.Raycaster()
      raycaster.setFromCamera(ndc, camera)
      const hits = raycaster.intersectObjects(meshes, false)
      if (!hits.length) return

      const p = hits[0].point
      // Lift the light off the surface so it doesn't sit inside the geometry.
      const n = hits[0].face?.normal
        ? hits[0].face.normal.clone().transformDirection(hits[0].object.matrixWorld)
        : new THREE.Vector3(0, 1, 0)
      const pos = p.clone().add(n.multiplyScalar(2.5))
      onPlace([pos.x, pos.y, pos.z])
    }

    el.addEventListener('pointerdown', onDown)
    el.addEventListener('pointerup', onUp)
    return () => {
      el.removeEventListener('pointerdown', onDown)
      el.removeEventListener('pointerup', onUp)
    }
  }, [active, camera, gl, meshes, onPlace])

  return null
}

/**
 * Image-based lighting from the game's own sky. Renders the procedural sky
 * shader into a cube map, runs it through PMREM so roughness is handled
 * properly, and hands it to the scene as an environment map. Surfaces then pick
 * up sky colour from whichever direction they face — warm from a low sun, cool
 * from the opposite side — instead of the flat hemisphere term.
 *
 * Rebuilt only when the clock moves a meaningful amount; it is far too costly
 * to regenerate every frame.
 */
function SkyEnvironment({
  skyMaterial, timeOfDay, enabled, intensity,
}: {
  skyMaterial: THREE.ShaderMaterial
  timeOfDay: number
  enabled: boolean
  intensity: number
}) {
  const { gl, scene } = useThree()
  // Quarter-hour buckets keep the rebuild off the critical path while the
  // time-of-day slider is being dragged.
  const bucket = Math.round(timeOfDay * 4)

  useEffect(() => {
    if (!enabled) {
      scene.environment = null
      return
    }

    const target = new THREE.WebGLCubeRenderTarget(256)
    const cubeCamera = new THREE.CubeCamera(1, 2000, target)
    const captureScene = new THREE.Scene()
    const geometry = new THREE.SphereGeometry(800, 32, 32)
    const dome = new THREE.Mesh(geometry, skyMaterial)
    captureScene.add(dome)
    cubeCamera.update(gl, captureScene)

    const pmrem = new THREE.PMREMGenerator(gl)
    const envRT = pmrem.fromCubemap(target.texture)
    scene.environment = envRT.texture

    return () => {
      scene.environment = null
      envRT.dispose()
      pmrem.dispose()
      geometry.dispose()
      target.dispose()
    }
  }, [enabled, bucket, gl, scene, skyMaterial])

  useEffect(() => {
    scene.environmentIntensity = enabled ? intensity : 1
  }, [scene, enabled, intensity])

  return null
}

/** Diagnostic: hover the camera above a point, looking straight down at it. */
function CameraGoTo({ target }: { target: THREE.Vector3 }) {
  const { camera } = useThree()
  const done = useRef(false)
  if (!done.current) {
    done.current = true
    camera.position.set(target.x, target.y + 30, target.z + 0.01)
    camera.lookAt(target)
    camera.updateMatrixWorld()
  }
  return null
}

/**
 * Click a surface and report everything known about it: which mesh it is, the
 * texture bound to it, how that texture actually decoded, its UV range, the
 * blending flag from the DAT, and the material it ended up rendering with.
 */
function SurfaceInspector({
  meshes, zoneData, active, onResult,
}: {
  meshes: THREE.InstancedMesh[]
  zoneData: ParsedZone
  active: boolean
  onResult: (info: SurfaceInfo) => void
}) {
  const { camera, gl } = useThree()

  useEffect(() => {
    if (!active) return
    const el = gl.domElement
    let downAt: { x: number; y: number } | null = null

    const onDown = (e: PointerEvent) => { downAt = { x: e.clientX, y: e.clientY } }
    const onUp = (e: PointerEvent) => {
      if (!downAt) return
      const moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y)
      downAt = null
      if (moved > 4) return

      const rect = el.getBoundingClientRect()
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1
      )
      const raycaster = new THREE.Raycaster()
      raycaster.setFromCamera(ndc, camera)
      const hit = raycaster.intersectObjects(meshes, false)[0]
      if (!hit) { onResult({ empty: true }); return }

      const prefabIdx = hit.object.userData.prefabIdx as number
      const prefab = zoneData.prefabs[prefabIdx]
      const matIdx = prefab?.materialIndex ?? -1
      const tex = zoneData.textures[matIdx]

      // How the texture actually decoded — a blank or fully opaque decode is
      // the difference between "wrong texture" and "texture failed to parse".
      let texInfo: SurfaceInfo['texture'] = null
      if (tex) {
        let r = 0, g = 0, b = 0, a = 0, opaque = 0, clear = 0
        const n = tex.rgba.length / 4
        for (let i = 0; i < tex.rgba.length; i += 4) {
          r += tex.rgba[i]; g += tex.rgba[i + 1]; b += tex.rgba[i + 2]; a += tex.rgba[i + 3]
          if (tex.rgba[i + 3] > 250) opaque++
          else if (tex.rgba[i + 3] < 8) clear++
        }
        texInfo = {
          size: `${tex.width}×${tex.height}`,
          avg: `${Math.round(r / n)}, ${Math.round(g / n)}, ${Math.round(b / n)}`,
          avgAlpha: Math.round(a / n),
          pctOpaque: Math.round((opaque / n) * 100),
          pctTransparent: Math.round((clear / n) * 100),
        }
      }

      // UVs outside 0..1 are normal (tiling); a collapsed range means broken UVs.
      let uvRange: string | null = null
      if (prefab?.uvs?.length) {
        let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity
        for (let i = 0; i < prefab.uvs.length; i += 2) {
          minU = Math.min(minU, prefab.uvs[i]); maxU = Math.max(maxU, prefab.uvs[i])
          minV = Math.min(minV, prefab.uvs[i + 1]); maxV = Math.max(maxV, prefab.uvs[i + 1])
        }
        uvRange = `u ${minU.toFixed(2)}…${maxU.toFixed(2)}  v ${minV.toFixed(2)}…${maxV.toFixed(2)}`
      }

      let vertexColour: string | null = null
      if (prefab?.colors?.length >= 4) {
        const c = prefab.colors
        vertexColour = `${c[0].toFixed(2)}, ${c[1].toFixed(2)}, ${c[2].toFixed(2)} (a ${c[3].toFixed(2)})`
      }

      const material = (hit.object as THREE.Mesh).material as THREE.Material
      const info: SurfaceInfo = {
        textureName: prefab?.textureName || '(blank)',
        materialIndex: matIdx,
        materialType: material.constructor.name,
        // ShaderMaterial keeps its textures in uniforms, not a .map property —
        // checking only .map reported "NO MAP" for every water surface.
        hasMap: material instanceof THREE.ShaderMaterial
          ? !!material.uniforms.map?.value
          : !!(material as THREE.MeshBasicMaterial).map,
        blending: prefab ? `${prefab.blending} (0x${prefab.blending.toString(16)})` : '?',
        classifiedAsWater: prefab ? isWaterMesh(prefab) : false,
        texture: texInfo,
        uvRange,
        vertexColour,
        distance: Math.round(hit.distance),
        vertexCount: prefab ? prefab.vertices.length / 3 : 0,
      }
      console.log('[INSPECT] ' + JSON.stringify(info))
      onResult(info)
    }

    el.addEventListener('pointerdown', onDown)
    el.addEventListener('pointerup', onUp)
    return () => {
      el.removeEventListener('pointerdown', onDown)
      el.removeEventListener('pointerup', onUp)
    }
  }, [active, camera, gl, meshes, zoneData, onResult])

  return null
}

/**
 * Original mode's light rig — the game's own fixed-function model: one
 * directional sun evaluated per vertex against the DAT normals, plus flat
 * ambient. No shadow maps; the terrain "shadows" seen in-game are this N·L
 * term (cliff faces turned away from the sun go dark), not projected shadows.
 */
function GameSun({
  intensity, ambient, timeOfDay,
}: {
  intensity: number
  ambient: number
  timeOfDay: number
}) {
  const angle = ((timeOfDay - 6) / 12) * Math.PI
  const dir = new THREE.Vector3(
    Math.cos(angle),
    Math.max(Math.sin(angle), 0.08),
    -0.3
  ).normalize()
  // Dim the key light outside daylight hours, as the game's light table does.
  const daylight = 0.2 + 0.8 * Math.max(Math.sin(angle), 0)
  return (
    <>
      {/* Three's physical light units divide Lambert diffuse by π; the π factor
          restores the DX8 fixed-function response the sliders are scaled for. */}
      <directionalLight
        position={[dir.x * 1000, dir.y * 1000, dir.z * 1000]}
        intensity={intensity * daylight * Math.PI}
        color="#fff6e4"
      />
      <ambientLight intensity={ambient * Math.PI} color="#ffffff" />
    </>
  )
}

interface CameraPose { pos: THREE.Vector3; quat: THREE.Quaternion }

/**
 * Carries the camera across a Canvas remount. Switching depth of field on or
 * off has to rebuild the renderer (it needs a different depth buffer), and
 * without this the view would snap back to the zone's default framing.
 */
function CameraPersistence({ store }: { store: React.MutableRefObject<CameraPose | null> }) {
  const { camera } = useThree()
  const restored = useRef(false)

  // Restored during render rather than in an effect so the controls, which read
  // the camera while they render, see the restored pose rather than the default.
  if (!restored.current) {
    restored.current = true
    if (store.current) {
      camera.position.copy(store.current.pos)
      camera.quaternion.copy(store.current.quat)
      camera.updateMatrixWorld()
    }
  }

  useEffect(() => () => {
    store.current = { pos: camera.position.clone(), quat: camera.quaternion.clone() }
  }, [camera, store])

  return null
}

/**
 * Deep-link camera orientation (?yaw=&pitch= in degrees). Used to reproduce
 * view-dependent rendering issues at a known angle.
 */
function CameraOrientation() {
  const { camera } = useThree()
  useEffect(() => {
    const aim = (yaw: number, pitch: number) => {
      camera.quaternion.setFromEuler(
        new THREE.Euler(
          THREE.MathUtils.degToRad(pitch),
          THREE.MathUtils.degToRad(yaw),
          0,
          'YXZ'
        )
      )
    }
    const p = new URLSearchParams(window.location.search)
    aim(Number(p.get('yaw') ?? 0), Number(p.get('pitch') ?? 0))
    // Lets the sweep harness re-aim without reloading (and re-parsing) the zone.
    ;(window as unknown as { __aimCamera?: typeof aim }).__aimCamera = aim
    return () => {
      delete (window as unknown as { __aimCamera?: typeof aim }).__aimCamera
    }
  }, [camera])
  return null
}

/**
 * Diagnostic (?census=1): window.__probeAt(x, y), in 0..1 viewport fractions,
 * lists every zone mesh under that point within a unit of the nearest — the
 * whole stack of coplanar base and overlay layers, which the inspector's single
 * nearest hit cannot tell apart. Per hit: prefab, names, render-state word, and
 * the vertex alpha and UV interpolated at the hit. window.__zoneMeshes exposes the
 * meshes themselves, so a harness can hide a class of them.
 */
function ProbeHook({ meshes, zoneData }: { meshes: THREE.Object3D[]; zoneData: ParsedZone }) {
  const { camera, controls, gl, scene } = useThree()
  // window.__gl / __scene: the renderer and scene, for profiling harnesses.
  useEffect(() => {
    const g = window as unknown as { __gl?: THREE.WebGLRenderer; __scene?: THREE.Scene }
    g.__gl = gl
    g.__scene = scene
    return () => { delete g.__gl; delete g.__scene }
  }, [gl, scene])
  useEffect(() => {
    const w = window as unknown as { __probeAt?: (x: number, y: number) => unknown }
    w.__probeAt = (x: number, y: number) => {
      const raycaster = new THREE.Raycaster()
      raycaster.setFromCamera(new THREE.Vector2(x * 2 - 1, -(y * 2 - 1)), camera)
      const hits = raycaster.intersectObjects(meshes.filter(m => m.visible), false)
      if (!hits.length) return []
      const near = hits[0].distance
      return hits.filter(h => h.distance - near < 1).map(h => {
        const idx = h.object.userData.prefabIdx as number
        const p = zoneData.prefabs[idx]
        const f = h.face
        const bc = h.barycoord
        const lerp = (arr: number[], stride: number, k: number) =>
          f && bc ? arr[f.a * stride + k] * bc.x + arr[f.b * stride + k] * bc.y + arr[f.c * stride + k] * bc.z : NaN
        return {
          prefab: idx, d: +h.distance.toFixed(2), inst: h.instanceId, at: h.point.toArray().map(v => +v.toFixed(1)),
          name: p?.meshName, tex: (p?.textureName ?? '').trim(), rs: '0x' + ((p?.blending ?? 0) >>> 0).toString(16),
          va: p ? +lerp(p.colors, 4, 3).toFixed(3) : null,
          vc: p ? +lerp(p.colors, 4, 0).toFixed(3) : null,
          uv: p ? [+lerp(p.uvs, 2, 0).toFixed(3), +lerp(p.uvs, 2, 1).toFixed(3)] : null,
          renderOrder: h.object.renderOrder,
        }
      })
    }
    ;(window as unknown as { __zoneMeshes?: THREE.Object3D[] }).__zoneMeshes = meshes
    // window.__camTo(from, to), world units: a close-up of something placed by the data.
    const c = window as unknown as { __camTo?: (from: number[], to: number[]) => void }
    c.__camTo = (from, to) => {
      camera.position.set(from[0], from[1], from[2])
      const orbit = controls as unknown as { target?: THREE.Vector3; update?: () => void } | null
      orbit?.target?.set(to[0], to[1], to[2])
      camera.lookAt(to[0], to[1], to[2])
      orbit?.update?.()
    }
    // window.__camPos(): where the camera is now (the walk sweep checks the walker stays up).
    const p = window as unknown as { __camPos?: () => number[] }
    p.__camPos = () => camera.position.toArray()
    return () => { delete w.__probeAt; delete c.__camTo; delete p.__camPos }
  }, [camera, controls, meshes, zoneData])
  return null
}

/**
 * Two things that made three re-resolve shader programs every frame
 * (setProgram → getProgram → getProgramCacheKey) — about a fifth of the
 * frame's CPU in Bastok Markets, where we lost to XI Model Viewer
 * (benchmark, 2026-10-21). Checked once a second, so anything added later —
 * a rebuilt zone, Lamp lights, effects — is caught too.
 *
 * 1. Single-pass transparency. three draws a transparent double-sided
 *    material twice, back faces then front, setting `needsUpdate` before each
 *    half (WebGLRenderer.renderObject) — so every terrain overlay, water layer
 *    and effect re-resolved its program twice a draw. FFXI draws them once
 *    with culling off; the two-pass trick is for closed glass shapes, which
 *    the zones do not have. `forceSinglePass` turns it off.
 * 2. Lights on every layer. three counts a light only when it shares a layer
 *    with the camera; GammaBlendPass and HazePass draw their own layer alone,
 *    so they saw a different light setup, and a changed setup re-resolves
 *    every lit material too.
 */
function RenderTuning() {
  const scene = useThree(s => s.scene)
  const tick = useRef(0)
  useFrame(() => {
    if (NO_RENDER_TUNE || tick.current++ % 60 !== 0) return
    scene.traverse(o => {
      if ((o as THREE.Light).isLight && o.layers.mask !== ALL_LAYERS) o.layers.mask = ALL_LAYERS
      const mat = (o as THREE.Mesh).material
      if (mat) for (const m of Array.isArray(mat) ? mat : [mat]) m.forceSinglePass = true
    })
  })
  return null
}
const ALL_LAYERS = 0xffffffff | 0
/**
 * Prefabs whose materials would come out identical share one: same texture,
 * blend flag, overlay test and transparency-rule kind (cutout, blend, solid);
 * everything else that shapes the material is zone-wide. three draws sorted by
 * material, so a town's ~1,200 materials collapsing to a few hundred means far
 * fewer uniform refreshes and texture binds per frame. Off under the per-mesh
 * experiments (?matprofile, ?blendexp, ?pick with ?blend), which adjust each
 * prefab's material, and with ?noshare=1 for comparisons.
 */
const SHARE_MATERIALS = typeof window !== 'undefined' &&
  !new URLSearchParams(window.location.search).has('noshare') && !MAT_PROFILE && !BLEND_EXP && !(PICK && BLEND_MODE)
/** Diagnostics for GPU cost tests: ?nologdepth=1, ?nopreserve=1, ?dpr=<n>. */
const CULL = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('cull') : null
const PERF_DIAG = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '')
/** Diagnostic: ?norendertune=1 leaves RenderTuning and n8aoOpaqueOnly off, for before/after comparisons. */
const NO_RENDER_TUNE = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('norendertune')

/**
 * Interface → Frame rate limit (lib/frameCap). With a limit, three's own loop
 * is paused and advanced on a timer instead; the effects run on elapsed time,
 * so they keep their speed at a lower rate.
 */
function FrameCap() {
  const cap = useSyncExternalStore(frameCapStore.subscribe, frameCapStore.get)
  const setFrameloop = useThree(s => s.setFrameloop)
  const advance = useThree(s => s.advance)
  useEffect(() => {
    if (!cap) return
    setFrameloop('never')
    const interval = 1000 / cap
    let raf = 0
    let last = -Infinity
    const loop = (t: number) => {
      raf = requestAnimationFrame(loop)
      // A millisecond's slack, so a 60 limit on a 60 Hz screen skips nothing.
      if (t - last < interval - 1) return
      // Keep the beat rather than restarting it at each frame drawn, so the
      // rate averages out to the limit (restarting gave 88 for a 120 limit);
      // after a stall, start afresh instead of drawing a burst to catch up.
      last = t - last > interval * 2 ? t : last + interval
      advance(t)
    }
    raf = requestAnimationFrame(loop)
    return () => { cancelAnimationFrame(raf); setFrameloop('always') }
  }, [cap, setFrameloop, advance])
  return null
}

/** A ref callback for a group that never moves: compute its matrix once, then stop. */
function freezeMatrix(g: THREE.Object3D | null) {
  if (!g) return
  g.updateMatrix()
  g.matrixAutoUpdate = false
}

/** Applies renderer-level settings that R3F does not expose declaratively. */
function RendererSettings({ post, shadows }: { post: PostSettings; shadows: boolean }) {
  const { gl } = useThree()
  useEffect(() => {
    gl.toneMapping = TONE_MAPPING[post.toneMapping]
    gl.shadowMap.enabled = shadows
    gl.shadowMap.type = THREE.PCFSoftShadowMap
    gl.shadowMap.needsUpdate = true
  }, [gl, post.toneMapping, shadows])
  return null
}

/**
 * Draws the MZB collision mesh as a wireframe over the zone.
 *
 * Diagnostic, and the acceptance test for the collision parser: correct
 * collision hugs the rendered ground. Anything mirrored, offset or inside-out
 * shows up immediately as wireframe that floats away from the art it should be
 * tracing.
 *
 * It draws the *same* geometry CollisionWorld raycasts against — already in
 * world space, so it sits outside the zone's PI-rotated group. That sharing is
 * deliberate: what you see is exactly what you collide with, and the two cannot
 * drift apart.
 *
 * Collision has no vertex colours or UVs, so a flat unlit material is all it
 * can take. depthTest stays on so terrain in front occludes it.
 */
function CollisionOverlay({ world }: { world: CollisionWorld | null }) {
  if (!world) return null

  return (
    <mesh geometry={world.geometry} renderOrder={999}>
      <meshBasicMaterial
        color="#00ff88"
        wireframe
        transparent
        opacity={0.55}
        side={THREE.DoubleSide}
      />
    </mesh>
  )
}

/**
 * Keeps the weather geometry centred on the viewer.
 *
 * The meshes are children of the group carrying `rotation={[Math.PI,0,0]}`, so
 * a local z maps to world -z. Height is left alone: the authored y is where
 * FFXI put the layer relative to the ground, and overriding it would be a
 * second guess stacked on the first.
 */
function WeatherFollow({
  meshes, enabled, cameraMode,
}: {
  meshes: THREE.InstancedMesh[]
  enabled: boolean
  cameraMode: SceneSettings['cameraMode']
}) {
  // Only in walk mode. Orbit and fly put the camera outside the zone looking
  // in, so centring a 241-unit dome on it parks the dome behind you and it
  // vanishes — measured as a mean absolute difference of exactly 0.000 against
  // the no-weather frame, where leaving it at the origin gives 0.274. Walk is
  // the one mode where the camera is a person standing in the world, which is
  // the case a viewer-centred dome is actually for.
  const follow = enabled && cameraMode === 'walk'
  useFrame(({ camera }) => {
    for (const mesh of meshes) {
      if (!mesh.userData.weatherState) continue
      if (!mesh.visible) continue
      if (follow) mesh.position.set(camera.position.x, 0, -camera.position.z)
      else if (mesh.position.lengthSq() > 0) mesh.position.set(0, 0, 0)
    }
  })
  return null
}

/**
 * Top-down orthographic camera, for capturing a zone as a flat map.
 *
 * A perspective camera has a vanishing point, so a bird's-eye shot splays walls
 * outward from the centre of frame and only the very centre of the image is
 * true to plan. An orthographic projection has no vanishing point: parallel
 * lines stay parallel and everything is drawn at true relative size, which is
 * what makes the capture usable as a map.
 *
 * The frustum is sized in world units rather than by drei's pixel default, so
 * the coverage does not change when the window resizes — a map captured at one
 * window size matches one captured at another. Aspect is taken from the canvas
 * so the ground is never stretched.
 */
function MapCamera({
  center, extent, zoom, rotationDeg, far, fixedUnits, onScale,
}: {
  center: THREE.Vector3
  extent: number
  zoom: number
  rotationDeg: number
  far: number
  /**
   * World units to cover vertically, overriding `extent * zoom`. This is what
   * makes captures of different zones share one scale: `zoom` is a fraction of
   * each zone's own diagonal, so it means something different in every zone.
   */
  fixedUnits?: number
  /** Reports the scale back to the panel, so a capture can be documented. */
  onScale?: (info: MapScale | null) => void
}) {
  const { size, set, camera } = useThree()
  const camRef = useRef<THREE.OrthographicCamera | null>(null)

  useEffect(() => {
    const cam = new THREE.OrthographicCamera()
    camRef.current = cam
    const prev = camera
    set({ camera: cam })
    return () => { set({ camera: prev }) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [set])

  useEffect(() => {
    const cam = camRef.current
    if (!cam) return
    const aspect = size.height > 0 ? size.width / size.height : 1
    const halfH = Math.max(1, (fixedUnits && fixedUnits > 0 ? fixedUnits : extent * zoom) / 2)
    const halfW = halfH * aspect
    cam.left = -halfW; cam.right = halfW
    cam.top = halfH; cam.bottom = -halfH
    cam.near = 0.1
    cam.far = far
    // Directly overhead, looking straight down. `up` is set before lookAt or
    // the view spins when the camera direction is parallel to the default up.
    cam.position.set(center.x, center.y + far * 0.45, center.z)
    const r = (rotationDeg * Math.PI) / 180
    cam.up.set(Math.sin(r), 0, -Math.cos(r))
    cam.lookAt(center.x, center.y, center.z)
    cam.updateProjectionMatrix()

    // The scale that matters for stitching is world units per pixel, and it
    // needs the canvas size — which only exists inside the Canvas, hence the
    // report upward rather than a calculation in the panel.
    const scale: MapScale = {
      unitsTall: halfH * 2,
      unitsWide: halfW * 2,
      unitsPerPixel: size.height > 0 ? (halfH * 2) / size.height : 0,
      pixelHeight: size.height,
    }
    onScale?.(scale)
    console.log(`[MAPVIEW] covers ${scale.unitsWide.toFixed(1)} x ${scale.unitsTall.toFixed(1)} units ` +
      `over ${size.width}x${size.height}px — ${scale.unitsPerPixel.toFixed(4)} units/px` +
      (fixedUnits ? ' (fixed scale)' : ` (zoom ${zoom} of extent ${extent.toFixed(1)})`))
  }, [size.width, size.height, center, extent, zoom, rotationDeg, far, fixedUnits, onScale])

  // Clear the readout when map view is switched off, or the panel keeps showing
  // a scale for a capture that can no longer be taken.
  useEffect(() => () => onScale?.(null), [onScale])

  return null
}

function SmartOrbitControls({ size, lookAt, world, center }: {
  size: number
  lookAt?: THREE.Vector3
  world?: CollisionWorld | null
  center?: THREE.Vector3
}) {
  const { camera } = useThree()
  const target = useMemo(() => {
    // Isolation mode aims at the picked geometry directly. The usual guess —
    // project forward along the camera's own facing — assumes the camera was
    // already pointed at something, which is only true for the default view.
    if (lookAt) {
      camera.lookAt(lookAt)
      return lookAt.clone()
    }
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion)
    // Orbit the ground being looked at. Zone weather starts its fog at the
    // orbit target, so a target in mid-air left the zone itself deep in the
    // fog: Outer Ra'Kaznar, whose fog is opaque ~130 units in, opened as a
    // flat purple screen (2026-10-24). The default view looks level, over the
    // collision, so a miss falls back to the point on the line of sight
    // nearest the zone centre; looking away from the zone, a guess ahead.
    const hit = world?.castRay(camera.position, dir, size * 5)
    const along = center ? center.clone().sub(camera.position).dot(dir) : 0
    const dist = hit ? hit.distance : along > 0 ? along : Math.min(size * 0.5, 200)
    return camera.position.clone().add(dir.multiplyScalar(dist))
  }, [camera, size, lookAt, world, center])
  return <OrbitControls target={target} maxDistance={size * 5} makeDefault />
}

function FlyCamera({
  center, size, onSpeedChange, keepPose = false,
}: {
  center: THREE.Vector3
  size: number
  onSpeedChange?: (speed: number) => void
  /** Start from where the camera is (after a camera path), not the default view. */
  keepPose?: boolean
}) {
  const { camera, gl } = useThree()
  const moveState = useRef({ forward: false, backward: false, left: false, right: false, up: false, down: false })
  const speed = useRef(size * 0.003)
  const locked = useRef(false)
  const initialized = useRef(false)
  // Yaw and pitch are the source of truth. Decomposing them back out of the
  // camera quaternion each event is ambiguous at ±90° pitch (the YXZ gimbal
  // singularity) and read back as a sudden yaw flip.
  const yaw = useRef(0)
  const pitch = useRef(0)

  useEffect(() => {
    if (!initialized.current) {
      if (!keepPose) {
        camera.position.set(center.x, center.y + size * 0.15, center.z + size * 0.4)
        camera.lookAt(center)
      }
      initialized.current = true
    }
    onSpeedChange?.(speed.current)

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'KeyW') moveState.current.forward = true
      if (e.code === 'KeyS') moveState.current.backward = true
      if (e.code === 'KeyA') moveState.current.left = true
      if (e.code === 'KeyD') moveState.current.right = true
      if (e.code === 'Space' || e.code === 'KeyE') moveState.current.up = true
      if (e.code === 'ShiftLeft' || e.code === 'KeyQ') moveState.current.down = true
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'KeyW') moveState.current.forward = false
      if (e.code === 'KeyS') moveState.current.backward = false
      if (e.code === 'KeyA') moveState.current.left = false
      if (e.code === 'KeyD') moveState.current.right = false
      if (e.code === 'Space' || e.code === 'KeyE') moveState.current.up = false
      if (e.code === 'ShiftLeft' || e.code === 'KeyQ') moveState.current.down = false
    }
    const onWheel = (e: WheelEvent) => {
      speed.current = Math.max(0.05, speed.current * (e.deltaY > 0 ? 1.25 : 0.8))
      onSpeedChange?.(speed.current)
    }
    const onClick = () => { gl.domElement.requestPointerLock() }
    const onPointerLockChange = () => {
      const nowLocked = !!document.pointerLockElement
      // Seed yaw/pitch from wherever the camera is currently facing, so taking
      // control never snaps the view.
      if (nowLocked && !locked.current) {
        const e = new THREE.Euler(0, 0, 0, 'YXZ').setFromQuaternion(camera.quaternion)
        yaw.current = e.y
        pitch.current = e.x
      }
      locked.current = nowLocked
    }
    const onMouseMove = (e: MouseEvent) => {
      if (!locked.current) return
      // Chromium can report a huge movement delta on the first event after
      // pointer lock engages, and again if the OS pointer wraps a screen edge.
      // Those spikes are what threw the view off with no input from the user.
      if (Math.abs(e.movementX) > 200 || Math.abs(e.movementY) > 200) return

      yaw.current -= e.movementX * 0.002
      pitch.current -= e.movementY * 0.002
      // Stop just short of vertical: at exactly ±90° the YXZ decomposition is
      // degenerate and yaw becomes undefined.
      const limit = Math.PI / 2 - 0.001
      pitch.current = Math.max(-limit, Math.min(limit, pitch.current))
      camera.quaternion.setFromEuler(new THREE.Euler(pitch.current, yaw.current, 0, 'YXZ'))
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    gl.domElement.addEventListener('wheel', onWheel)
    gl.domElement.addEventListener('click', onClick)
    document.addEventListener('pointerlockchange', onPointerLockChange)
    document.addEventListener('mousemove', onMouseMove)

    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      gl.domElement.removeEventListener('wheel', onWheel)
      gl.domElement.removeEventListener('click', onClick)
      document.removeEventListener('pointerlockchange', onPointerLockChange)
      document.removeEventListener('mousemove', onMouseMove)
      if (document.pointerLockElement) document.exitPointerLock()
    }
  }, [camera, gl, center, size, onSpeedChange])

  useFrame(() => {
    if (!locked.current) return
    const dir = new THREE.Vector3()
    const s = speed.current
    if (moveState.current.forward) dir.z -= s
    if (moveState.current.backward) dir.z += s
    if (moveState.current.left) dir.x -= s
    if (moveState.current.right) dir.x += s
    if (moveState.current.up) dir.y += s
    if (moveState.current.down) dir.y -= s
    dir.applyQuaternion(camera.quaternion)
    camera.position.add(dir)
  })

  return null
}

/**
 * Where the walking body is right now, shared between the controller and the
 * avatar that draws it.
 *
 * A ref rather than state: this changes every frame, and re-rendering React at
 * 60fps to move a character would be absurd. The controller writes, the avatar
 * reads, and three.js does the rest.
 */
export interface WalkBodyState {
  /** Feet position in world space. */
  x: number
  y: number
  z: number
  /**
   * Facing, radians: the body looks along (sin yaw, 0, cos yaw), the same
   * convention as atan2 of the direction of travel. A camera with yaw y looks
   * along (-sin y, -cos y), so facing where the camera looks is y + PI.
   */
  yaw: number
  moving: boolean
  /** Moving at run speed (Shift). */
  running: boolean
  /** On the ground: not falling, not noclip. Footsteps fall only then. */
  grounded: boolean
  /** Ground type underfoot (ParsedCollision.terrain), 0 for none. */
  terrain: number
}

/** Body radius for wall collision. Not exposed — it is a shape, not a taste. */
const WALK_RADIUS = 0.5
/** Downward acceleration, world units per second squared. */
const WALK_GRAVITY = 20

/**
 * First-person walking. Stands on the MZB collision mesh, not the art.
 *
 * Mouse and key handling deliberately mirrors FlyCamera, including the three
 * fixes recorded in the handoff: yaw/pitch are the source of truth rather than
 * being decomposed from the camera quaternion each event, pitch is clamped just
 * short of vertical to dodge the YXZ gimbal singularity, and movement deltas
 * over 200px are dropped because Chromium spikes them after pointer lock.
 *
 * Unlike FlyCamera this is time-based, not frame-based. Gravity and step-up
 * behave differently at 30 and 144fps if you integrate per frame, and the bug
 * that produces — falling through floors only on fast machines — is miserable
 * to track down.
 */
function WalkCamera({
  world, center, size, scene, body,
}: {
  world: CollisionWorld | null
  center: THREE.Vector3
  size: number
  scene: SceneSettings
  body?: React.RefObject<WalkBodyState>
}) {
  const { camera, gl } = useThree()
  const move = useRef({ forward: false, backward: false, left: false, right: false, run: false, ascend: false })
  const locked = useRef(false)
  const placed = useRef(false)
  const yaw = useRef(0)
  const pitch = useRef(0)
  const velocityY = useRef(0)
  const grounded = useRef(false)
  /** Authoritative feet position. The camera is derived from this, not vice versa. */
  const feetRef = useRef(new THREE.Vector3())
  const debugAccum = useRef(0)
  const wallProbeLog = useRef(0)
  /** Last place we were solidly on the ground, for fall recovery. */
  const lastGrounded = useRef<THREE.Vector3 | null>(null)
  /** Below this height you have left the world; derived from collision bounds. */
  const floorLimit = useRef(-Infinity)
  const debugWalk = useMemo(
    () => new URLSearchParams(window.location.search).get('walkdebug') === '1',
    [],
  )

  // Read tuning through a ref so changing a slider does not tear down the
  // pointer-lock listeners and drop the user out of the view mid-walk.
  const tuning = useRef(scene)
  tuning.current = scene

  useEffect(() => {
    // Start where the camera is looking: the collision under the centre of the
    // view, or failing that the nearest standable floor around it (see
    // CollisionWorld.findStandingSpot). The old rule dropped from above the
    // zone's bounding-box centre onto the first surface, which in open zones
    // could be a gap between islands — no floor, and a fall with no end.
    if (!placed.current) {
      const t = tuning.current
      let feet = new THREE.Vector3(center.x, center.y + size * 0.05 - t.walkEyeHeight, center.z)
      if (world) {
        const look = new THREE.Vector3()
        camera.getWorldDirection(look)
        const sight = world.castRay(camera.position, look, size * 4)
        const preferred = sight ? camera.position.clone().addScaledVector(look, sight.distance) : center.clone()
        const spot = world.findStandingSpot(preferred, {
          slopeCos: Math.cos((t.walkSlopeLimit * Math.PI) / 180),
          headroom: t.walkEyeHeight + 0.3,
          footing: WALK_RADIUS * 2,
          stepHeight: Math.max(t.walkStepHeight, 0.3),
          step: 6,
          maxRadius: size * 1.5,
        })
        if (spot) {
          feet = spot
          // The start is safe footing, so a fall before the first step lands
          // here rather than going on for ever.
          lastGrounded.current = spot.clone()
        }
        const old = world.groundBelow(new THREE.Vector3(center.x, center.y + size, center.z), size * 2.5)
        console.log(
          `[Walk] spawn ${spot ? `at (${spot.x.toFixed(1)}, ${spot.y.toFixed(1)}, ${spot.z.toFixed(1)})` : 'none'} ` +
          `${sight ? 'looked-at' : 'centre'} ${preferred.distanceTo(feet).toFixed(1)} from it; ` +
          `old rule ${old ? `hit ${old.y.toFixed(1)}` : 'none'}`,
        )
      }
      camera.position.set(feet.x, feet.y + t.walkEyeHeight, feet.z)
      feetRef.current.copy(feet)
      // A generous margin below the collision's own lowest point: anything
      // further down is unambiguously outside the world.
      if (world) {
        const bs = world.geometry.boundingSphere
        floorLimit.current = bs ? bs.center.y - bs.radius - 50 : -Infinity
      }
      const e = new THREE.Euler(0, 0, 0, 'YXZ').setFromQuaternion(camera.quaternion)
      yaw.current = e.y
      pitch.current = 0
      camera.quaternion.setFromEuler(new THREE.Euler(0, yaw.current, 0, 'YXZ'))
      // Start facing away from the camera, not side-on to it.
      if (body) body.current.yaw = yaw.current + Math.PI
      placed.current = true
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'KeyW') move.current.forward = true
      if (e.code === 'KeyS') move.current.backward = true
      if (e.code === 'KeyA') move.current.left = true
      if (e.code === 'KeyD') move.current.right = true
      if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') move.current.run = true
      if (e.code === 'Space') move.current.ascend = true
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'KeyW') move.current.forward = false
      if (e.code === 'KeyS') move.current.backward = false
      if (e.code === 'KeyA') move.current.left = false
      if (e.code === 'KeyD') move.current.right = false
      if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') move.current.run = false
      if (e.code === 'Space') move.current.ascend = false
    }
    const onClick = () => { gl.domElement.requestPointerLock() }
    const onPointerLockChange = () => {
      const nowLocked = !!document.pointerLockElement
      if (nowLocked && !locked.current) {
        const e = new THREE.Euler(0, 0, 0, 'YXZ').setFromQuaternion(camera.quaternion)
        yaw.current = e.y
        pitch.current = e.x
      }
      locked.current = nowLocked
    }
    const onMouseMove = (e: MouseEvent) => {
      if (!locked.current) return
      if (Math.abs(e.movementX) > 200 || Math.abs(e.movementY) > 200) return
      yaw.current -= e.movementX * 0.002
      pitch.current -= e.movementY * 0.002
      const limit = Math.PI / 2 - 0.001
      pitch.current = Math.max(-limit, Math.min(limit, pitch.current))
      camera.quaternion.setFromEuler(new THREE.Euler(pitch.current, yaw.current, 0, 'YXZ'))
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    gl.domElement.addEventListener('click', onClick)
    document.addEventListener('pointerlockchange', onPointerLockChange)
    document.addEventListener('mousemove', onMouseMove)

    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      gl.domElement.removeEventListener('click', onClick)
      document.removeEventListener('pointerlockchange', onPointerLockChange)
      document.removeEventListener('mousemove', onMouseMove)
      if (document.pointerLockElement) document.exitPointerLock()
    }
  }, [camera, gl, center, size, world])

  useFrame((_, rawDelta) => {
    // Physics runs whether or not the mouse is captured — only *input* needs
    // the lock. Otherwise you hang in mid-air until you click, and the mode
    // cannot be exercised headlessly.
    //
    // walkdebug also accepts keys without pointer lock: a synthetic click in a
    // headless window does not engage lock, so the movement path would be
    // untestable otherwise. Pointer lock itself is unchanged in normal use.
    const active = locked.current || debugWalk
    // A long frame (alt-tab, a zone load) must not teleport you through a wall.
    const dt = Math.min(rawDelta, 0.1)
    const t = tuning.current

    // ── Intent, flattened to the ground plane ──
    // Using the full camera quaternion would make looking up fly you upward.
    const speed = t.walkSpeed * (move.current.run ? t.walkRunMultiplier : 1)
    const forward = new THREE.Vector3(-Math.sin(yaw.current), 0, -Math.cos(yaw.current))
    const right = new THREE.Vector3(Math.cos(yaw.current), 0, -Math.sin(yaw.current))
    const wish = new THREE.Vector3()
    if (active) {
      if (move.current.forward) wish.add(forward)
      if (move.current.backward) wish.sub(forward)
      if (move.current.right) wish.add(right)
      if (move.current.left) wish.sub(right)
    }
    if (wish.lengthSq() > 0) wish.normalize().multiplyScalar(speed * dt)

    if (t.walkNoclip || !world) {
      // Noclip flies along the true view direction, including pitch, and Space
      // rises — otherwise you cannot get out of a pit you clipped into.
      const free = new THREE.Vector3()
      const viewFwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion)
      const viewRight = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion)
      if (active) {
      if (move.current.forward) free.add(viewFwd)
      if (move.current.backward) free.sub(viewFwd)
      if (move.current.right) free.add(viewRight)
      if (move.current.left) free.sub(viewRight)
      if (move.current.ascend) free.y += 1
      }
      if (free.lengthSq() > 0) free.normalize().multiplyScalar(speed * dt)
      feetRef.current.add(free)
      camera.position.copy(feetRef.current).setY(feetRef.current.y + t.walkEyeHeight)
      velocityY.current = 0
      if (body) body.current.grounded = false
      return
    }

    // The body owns its position; the camera is an output, never the source.
    //
    // This used to read `camera.position` back each frame, which is a stable
    // loop only while the camera sits exactly on the head. In third person the
    // camera is metres behind the body, so the body teleported to where the
    // camera was, the camera moved back again, and the pair marched off across
    // the zone at the camera distance per frame.
    const feet = feetRef.current.clone()

    // ── Horizontal move, sliding along walls ──
    // Two passes: the first stops the move at a wall, the second lets the
    // remainder slide along it. Without the second pass you stick on contact
    // and inside corners feel like glue.
    // Probe at several heights up the body, not one.
    //
    // A floor-like hit disqualifies only *that ray*; the next height up still
    // gets to see the wall behind it. Skipping the whole probe on the first
    // floor-like hit is what let you walk through walls: on rocky ground the
    // low ray hits the walkable slope directly ahead, so the real wall was
    // never tested. Measured in South Gustaberg, every direction returned
    // |normal.y| between 0.64 and 0.88 — all above cos(50°) = 0.643, so every
    // probe bailed out. Walking through the wall then dropped you, because
    // inside the rock there is no floor underneath.
    //
    // Walkable ground belongs to the step-up and gravity code. This only blocks
    // on surfaces too steep to climb.
    const slopeCos = Math.cos((t.walkSlopeLimit * Math.PI) / 180)
    const probeHeights = [
      Math.max(t.walkStepHeight, 0.1) + 0.1,
      t.walkEyeHeight * 0.5,
      t.walkEyeHeight * 0.9,
    ]
    for (let pass = 0; pass < 2 && wish.lengthSq() > 1e-10; pass++) {
      const dist = wish.length()
      const dir = wish.clone().normalize()

      let wallNormal: THREE.Vector3 | null = null
      let nearest = Infinity
      for (const h of probeHeights) {
        const origin = new THREE.Vector3(feet.x, feet.y + h, feet.z)
        const hit = world.castRay(origin, dir, dist + WALK_RADIUS)
        if (!hit) continue
        if (Math.abs(hit.normal.y) >= slopeCos) continue // walkable, not a wall
        if (hit.distance < nearest) {
          nearest = hit.distance
          wallNormal = hit.normal.clone()
        }
      }

      if (debugWalk && wallProbeLog.current < 30) {
        wallProbeLog.current++
        console.log(
          `[Walk] probe pass=${pass} reach=${(dist + WALK_RADIUS).toFixed(2)} ` +
          `wall=${wallNormal ? `d=${nearest.toFixed(2)} ny=${wallNormal.y.toFixed(2)}` : 'none'}`,
        )
      }

      if (!wallNormal) break

      // Collision normals are not reliably oriented, so turn it against travel
      // before projecting — otherwise the slide can shove you into the wall.
      const n = wallNormal
      n.y = 0
      if (n.lengthSq() < 1e-8) break
      n.normalize()
      if (wish.dot(n) > 0) n.negate()
      const into = wish.dot(n)
      if (into >= 0) break
      wish.addScaledVector(n, -into)
    }
    feet.x += wish.x
    feet.z += wish.z

    // ── Depenetration ──
    // The ray probe above stops you walking *into* a wall head-on, but it
    // cannot stop you sliding into one at an angle: once the slide leaves you
    // travelling nearly parallel, the ray no longer hits and the body creeps
    // sideways through the geometry. This gives the body volume and pushes it
    // back out, whatever direction it arrived from.
    //
    // Two heights, because a single sphere at mid-body can slip under a low
    // lip or over a high one.
    // Iterated: one push resolves a simple wall, but in a corner or a crevice
    // escaping one face can leave you touching another, so it repeats until
    // clear. Three passes is plenty for shallow contact and bounds the cost.
    const pushProbe = new THREE.Vector3()
    for (const h of [t.walkEyeHeight * 0.45, t.walkEyeHeight * 0.85]) {
      for (let iter = 0; iter < 3; iter++) {
        pushProbe.set(feet.x, feet.y + h, feet.z)
        const push = world.depenetrate(pushProbe, WALK_RADIUS, slopeCos)
        if (!push) break
        feet.x += push.x
        feet.z += push.z
        if (debugWalk && wallProbeLog.current < 30) {
          wallProbeLog.current++
          console.log(
            `[Walk] depenetrate h=${h.toFixed(2)} iter=${iter} ` +
            `push=(${push.x.toFixed(3)}, ${push.z.toFixed(3)})`,
          )
        }
      }
    }

    // ── Ground ──
    // Search from step height above the feet so small ledges are climbed, and
    // far enough below to catch the floor after a drop.
    const searchTop = new THREE.Vector3(feet.x, feet.y + t.walkStepHeight + 0.05, feet.z)
    const fallReach = Math.max(2, Math.abs(velocityY.current) * dt + 2)
    const ground = world.groundBelow(searchTop, t.walkStepHeight + 0.05 + fallReach)

    if (ground) {
      const slopeOk =
        ground.normal.y >= Math.cos((t.walkSlopeLimit * Math.PI) / 180)
      const rise = ground.y - feet.y

      if (rise <= t.walkStepHeight + 0.05 && slopeOk) {
        // Standing, or stepping up onto something low.
        feet.y = ground.y
        velocityY.current = 0
        grounded.current = true
      } else {
        // Falling, or the surface is too steep to accept as footing.
        velocityY.current -= WALK_GRAVITY * dt
        feet.y += velocityY.current * dt
        if (feet.y < ground.y && slopeOk) {
          feet.y = ground.y
          velocityY.current = 0
          grounded.current = true
        } else {
          grounded.current = false
        }
      }
    } else {
      // Nothing underneath — a hole in the collision, or off the edge.
      velocityY.current -= WALK_GRAVITY * dt
      feet.y += velocityY.current * dt
      grounded.current = false
    }

    // Falling out of the world is recoverable rather than terminal. Collision
    // has gaps, and without this the only way back is toggling noclip.
    if (feet.y < floorLimit.current && lastGrounded.current) {
      feet.copy(lastGrounded.current)
      velocityY.current = 0
      grounded.current = true
      if (debugWalk) console.log('[Walk] fell out of the world — restored last footing')
    } else if (grounded.current) {
      if (!lastGrounded.current) lastGrounded.current = new THREE.Vector3()
      lastGrounded.current.copy(feet)
    }

    feetRef.current.copy(feet)

    // Publish the body before moving the camera, so the avatar and the camera
    // agree on where "here" is within a single frame.
    if (body) {
      body.current.x = feet.x
      body.current.y = feet.y
      body.current.z = feet.z
      body.current.moving = wish.lengthSq() > 1e-10
      body.current.running = move.current.run
      body.current.grounded = grounded.current
      body.current.terrain = grounded.current && ground ? ground.terrain : 0
      // The avatar faces where it is going, not where the camera looks, so
      // turning the camera in third person orbits rather than spinning the body.
      if (body.current.moving) {
        body.current.yaw = Math.atan2(wish.x, wish.z)
      } else if (!t.walkThirdPerson) {
        body.current.yaw = yaw.current + Math.PI
      }
    }

    if (t.walkThirdPerson) {
      // Orbit the head: yaw and pitch aim the camera at the body from behind
      // rather than out of its eyes.
      const pivotY = feet.y + t.walkEyeHeight
      const cp = Math.cos(pitch.current)
      const dir = new THREE.Vector3(
        -Math.sin(yaw.current) * cp,
        Math.sin(pitch.current),
        -Math.cos(yaw.current) * cp,
      )
      camera.position.set(
        feet.x - dir.x * t.walkCameraDistance,
        pivotY - dir.y * t.walkCameraDistance + t.walkCameraHeight,
        feet.z - dir.z * t.walkCameraDistance,
      )
      camera.lookAt(feet.x, pivotY, feet.z)
    } else {
      camera.position.set(feet.x, feet.y + t.walkEyeHeight, feet.z)
    }

    // ?walkdebug=1 reports the body state once a second. There is no other way
    // to see what the controller is doing from a headless run.
    if (debugWalk) {
      debugAccum.current += dt
      if (debugAccum.current >= 0.5) {
        debugAccum.current = 0
        console.log(
          `[Walk] pos(${feet.x.toFixed(1)}, ${feet.y.toFixed(2)}, ${feet.z.toFixed(1)}) ` +
          `grounded=${grounded.current} vy=${velocityY.current.toFixed(2)} ` +
          `locked=${locked.current} moving=${wish.lengthSq() > 0}`,
        )
      }
    }
  })

  return null
}

/**
 * Sound → Zone sounds: the zone's ambient sounds (lib/ambientSounds), heard
 * from the orbit target when orbiting (the ranges are 10-60 units, made for a
 * camera behind the player, so from an orbit camera nothing carries), and
 * from the camera walking or flying. Re-levelled ten times a second. The
 * weather folders' sounds wait on the weather state; triggered ones on events.
 */
function AmbientSoundPlayer({ zone, volume }: { zone: ParsedZone; volume: number }) {
  const player = useMemo(() => new AmbientSounds(
    (zone.ambient ?? []).filter(s => s.autoRun && !/(^|\/)weat(\/|$)/.test(s.dir)),
  ), [zone])
  useEffect(() => () => player.dispose(), [player])
  useEffect(() => { player.setVolume(volume) }, [player, volume])
  const last = useRef(-1)
  useFrame(({ camera, controls, clock }) => {
    const t = clock.getElapsedTime()
    if (t - last.current < 0.1) return
    last.current = t
    const orbit = (controls as unknown as { target?: THREE.Vector3 } | null)?.target
    const at = orbit ?? camera.position
    // World to DAT space: x, -y, -z.
    player.update([at.x, -at.y, -at.z])
  })
  return null
}

/** A zone's footstep effect folders: walking (fses/fefs) and running (fser/fefr). */
interface FootstepDirs {
  walk: string | null
  run: string | null
  /** The zone's sound pointers, and the volume to play footsteps at. */
  sounds?: ParsedZone['sounds']
  volume: number
}
/** Foot lift and plant thresholds, as a share of the model's height. */
const FOOT_LIFT = 0.03
const FOOT_PLANT = 0.008
/** How fast a foot's remembered lowest point creeps up, share of height per second. */
const FOOT_BASE_DRIFT = 0.005
/** The effects' clock: 60 frames a second (WeatherParticles EFFECT_FPS). */
const EFFECT_CLOCK = 60
/**
 * The footstep effect for a ground type: `0T00`, T in hex (xim
 * TerrainType.toFootEffectId). Stone, metal and wood have none.
 */
const footstepEffect = (terrain: number) => `0${terrain.toString(16)}00`
/** Ground that keeps a footprint: sand and snow (xim TerrainType.hasFootMark). */
const FOOTPRINT_TERRAIN = new Set([3, 4])
/** How far above the collision floor a footprint is laid, world units. */
const FOOTPRINT_LIFT = Number(new URLSearchParams(window.location.search).get('printlift')) || 0.06

/**
 * Footsteps without a character model to watch: a step every half second
 * walking, every third running, alternately a little left and right of the
 * body. With a character, Avatar fires them as its feet touch down.
 */
function FootstepCadence({ body, footsteps }: { body: React.RefObject<WalkBodyState>; footsteps: FootstepDirs }) {
  const t = useRef({ wait: 0, side: 1 })
  const at = useMemo(() => new THREE.Vector3(), [])
  useFrame(({ clock }, delta) => {
    const b = body.current
    const dir = b.running ? footsteps.run : footsteps.walk
    if (!b.moving || !b.grounded || b.terrain <= 0 || !dir) { t.current.wait = 0; return }
    t.current.wait -= delta
    if (t.current.wait > 0) return
    t.current.wait = b.running ? 1 / 3 : 1 / 2
    t.current.side = -t.current.side
    // Sideways from the facing (sin yaw, 0, cos yaw).
    at.set(b.x + Math.cos(b.yaw) * 0.15 * t.current.side, b.y, b.z - Math.sin(b.yaw) * 0.15 * t.current.side)
    childEvents.push({ name: footstepEffect(b.terrain), dir, frame: clock.getElapsedTime() * EFFECT_CLOCK, at: at.clone() })
    const sound = footstepSoundId(footsteps.sounds, b.terrain)
    if (sound !== null) playSound(sound, footsteps.volume)
  })
  return null
}

/**
 * The player character, drawn at the walking body's position.
 *
 * Reads the body ref every frame rather than taking props, so moving does not
 * re-render React. Skinning is the same CPU path the model viewer uses — see
 * `lib/skinning.ts` — which is why the character looks identical in both.
 *
 * Model space is metres and the zone is thousands of units across, but they
 * share a scale: a 2-unit-tall character is right for a 2-unit eye height.
 */
/**
 * Cutscenes -> Play in zone: your character, where the scene puts you
 * (lib/cutscene's player pose), walking when you walk. Hidden until the
 * script has placed you. Zone space (Y down, facing angle a looking along
 * cos a, -sin a) to the avatar's (world feet, facing along sin yaw, cos yaw).
 */
/** Your race's face clips (jaw and eyelids), for the avatar: the race the Character builder chose. */
function useRaceFace(root: string | null): RaceFace {
  const race = useSyncExternalStore(cutsceneStore.subscribe, () => cutsceneStore.get().playerRace)
  const [face, setFace] = useState<RaceFace>({ mouth: [], blink: [] })
  useEffect(() => { if (root) void raceFace(root, race).then(setFace) }, [root, race])
  return face
}

function CutsceneAvatar({ character, moves, root }: { character: ParsedDatFile & { footSound?: string | null }; moves: MovementClips | null; root: string | null }) {
  const body = useRef<WalkBodyState>({ x: 0, y: 0, z: 0, yaw: 0, moving: false, running: false, grounded: true, terrain: 0 })
  // Your jaw while you speak a line: your race's mou4.
  const face = useRaceFace(root)
  const jaw = useCallback(() => {
    const p = cutscenePlayerPose()
    const t = p && face.mouth.length ? cutsceneTalkTime(p) : null
    return t !== null ? { animations: face.mouth, time: t } : null
  }, [face])
  const holder = useRef<THREE.Group>(null)
  useFrame(() => {
    const p = cutscenePlayerPose()
    if (holder.current) holder.current.visible = !!p && !p.hidden
    if (!p) return
    const b = body.current
    b.x = p.x; b.y = -p.y; b.z = -p.z
    b.yaw = Math.PI / 2 - p.yaw
    b.moving = p.moving
  }, -1)
  return (
    <group ref={holder} visible={false}>
      <Avatar character={character} body={body} playing speed={1} motion={null} moves={moves} override={cutscenePlayerMotion} jaw={jaw} blink={face.blink} />
    </group>
  )
}

function Avatar({
  character, body, playing, speed, motion, moves, footsteps, override, jaw, blink,
}: {
  /** Cutscenes: a motion to play instead of the idle (clips and time), when standing. */
  override?: () => { clips: ParsedAnimation[]; time: number } | null
  /** Cutscenes: the jaw laid over the pose while you speak. */
  jaw?: () => PoseOverlay | null
  /** Your race's eyelids (eye3): a blink every few seconds. */
  blink?: ParsedAnimation[]
  /** footSound: the feet's footstep sound suffix (characterModel). */
  character: ParsedDatFile & { footSound?: string | null }
  body: React.RefObject<WalkBodyState>
  playing: boolean
  speed: number
  motion: string | null
  moves: MovementClips | null
  /** The zone's footstep folders (TriggeredEffects); null when effects are off. */
  footsteps?: FootstepDirs | null
}) {
  const group = useRef<THREE.Group>(null)
  const inner = useRef<THREE.Group>(null)
  const time = useRef(0)
  const blinker = useRef(newBlinker())
  const [built, setBuilt] = useState<BuiltModel | null>(null)

  // Build and dispose in one effect — the StrictMode trap documented in
  // ModelViewer applies here identically.
  useEffect(() => {
    const next = buildModel(character)
    setBuilt(next)
    return () => {
      for (const mesh of next.meshes) {
        mesh.geometry.dispose()
        const mat = mesh.material as THREE.MeshStandardMaterial
        mat.map?.dispose()
        mat.dispose()
      }
    }
  }, [character])

  const inverseBind = useMemo(
    () => character.skeleton?.matrices.map(invertRigidMatrix4) ?? null,
    [character.skeleton],
  )
  const clips = useMemo(() => clipsForMotion(character.animations, motion), [character.animations, motion])

  const state = useRef<'idle' | 'walk' | 'run' | null>(null)

  // Footsteps: the game fires one as a foot touches down (xim
  // emitFootSteps). The feet are the lowest mirrored pair of bones in the bind
  // pose (model space is Y down, so the largest y; the model faces +X, so
  // the sides are ±z). A foot lands when its height above its own lowest
  // point in the clip drops from over FOOT_LIFT to under FOOT_PLANT of the
  // model's height.
  const feet = useMemo(() => {
    if (!character.skeleton || !inverseBind || !built) return null
    const rest = poseSkeleton(character.skeleton, [], inverseBind, 0).worldMats
    const height = built.bounds.max.y - built.bounds.min.y
    // The lowest mirrored pair: same x and height, opposite sides. Taking the
    // lowest bone per side picked helper bones parked on the ground plane at
    // the origin, and Galka's off-centre bone 105, so only Tarutaru and Elvaan
    // males stepped with both feet (2026-10-24). The pairs found are the toes
    // on every race, lifting 8-17% of the height through the walk.
    const tol = 0.01 * Math.max(height, 0.5)
    let left = -1, right = -1
    rest.forEach((a, i) => {
      if (a[14] <= tol || a[13] > -0.2 * tol) return
      rest.forEach((b, j) => {
        if (b[14] >= -tol || Math.abs(a[12] - b[12]) > tol || Math.abs(a[13] - b[13]) > tol || Math.abs(a[14] + b[14]) > tol) return
        if (left < 0 || a[13] > rest[left][13]) { left = i; right = j }
      })
    })
    return left >= 0
      ? { bones: [left, right] as const, height, lifted: [false, false], base: [-Infinity, -Infinity], clip: null as string | null }
      : null
  }, [character.skeleton, inverseBind, built])
  // ?census=1: each bone's rest side and height range over the walk cycle,
  // for checking which bones the foot finder should take.
  useEffect(() => {
    if (!CENSUS || !moves?.walk.length || !character.skeleton || !inverseBind) return
    const skeleton = character.skeleton
    const walk = moves.walk
    ;(window as unknown as Record<string, unknown>).__footScan = () => {
      const rest = poseSkeleton(skeleton, [], inverseBind, 0).worldMats
      const a = walk[0]
      const period = Math.max(a.frameCount - 1, 1) / (a.speed * 30)
      const ys: number[][] = rest.map(() => [])
      for (let s = 0; s < 48; s++) {
        poseSkeleton(skeleton, walk, inverseBind, (s / 48) * period).worldMats.forEach((m, i) => ys[i].push(m[13]))
      }
      return {
        chosen: feet?.bones, height: feet?.height, period,
        bones: rest.map((m, i) => ({ i, z: +m[14].toFixed(3), x: +m[12].toFixed(3), y: +m[13].toFixed(3), lo: +Math.max(...ys[i]).toFixed(3), hi: +Math.min(...ys[i]).toFixed(3) })),
      }
    }
  }, [moves, character.skeleton, inverseBind, feet])
  const footAt = useMemo(() => new THREE.Vector3(), [])

  useFrame(({ clock }, delta) => {
    if (!group.current) return
    const b = body.current

    group.current.position.set(b.x, b.y, b.z)
    // Player models look along their own +X once flipped upright, so a
    // quarter turn back lines them up with the body's facing. Without it the
    // character walked side-on, a quarter turn off its direction of travel
    // (README "Third-person walking mode", 2026-10-17).
    group.current.rotation.y = b.yaw - Math.PI / 2

    if (!built || !character.skeleton || !inverseBind) return
    // The race's own idle, walk and run when they loaded; otherwise whatever
    // the Character builder chose, frozen while standing still.
    let play = clips
    if (moves) {
      const next = !b.moving ? 'idle' : b.running && moves.run.length ? 'run' : 'walk'
      if (next !== state.current) { state.current = next; time.current = 0 }
      play = moves[next].length ? moves[next] : moves.idle
      if (playing) time.current += delta * speed
    } else if (playing && b.moving) {
      time.current += delta * speed
    }
    let at = time.current
    const scene = !b.moving && override ? override() : null
    if (scene?.clips.length) { play = scene.clips; at = scene.time }
    if (play.length === 0) return

    const face: PoseOverlay[] = []
    const talking = jaw?.()
    if (talking) face.push(talking)
    const eyes = blink ? blinkOverlay(blinker.current, clock.elapsedTime, blink) : null
    if (eyes) face.push(eyes)
    const pose = poseSkeleton(character.skeleton, play, inverseBind, at, face)
    skinMeshes(built.skinTargets, pose)

    if (feet && footsteps && inner.current && state.current !== 'idle') {
      if (feet.clip !== state.current) { feet.clip = state.current; feet.base = [-Infinity, -Infinity]; feet.lifted = [false, false] }
      for (let k = 0; k < 2; k++) {
        // Height above this foot's own lowest point in the clip (model y grows
        // downward). Each foot against itself: the two bones found are not a
        // matched pair (Hume male: one sits 4 cm lower), and the animation
        // moves them relative to the body, so a slope does not matter.
        const y = pose.worldMats[feet.bones[k]][13]
        feet.base[k] = Math.max(feet.base[k] - FOOT_BASE_DRIFT * feet.height * delta, y)
        const h = (feet.base[k] - y) / feet.height
        if (h > FOOT_LIFT) feet.lifted[k] = true
        else if (h < FOOT_PLANT && feet.lifted[k]) {
          feet.lifted[k] = false
          const dir = b.running ? footsteps.run : footsteps.walk
          if (b.moving && b.grounded && b.terrain > 0 && dir) {
            group.current.updateMatrixWorld(true)
            const m = pose.worldMats[feet.bones[k]]
            footAt.set(m[12], m[13], m[14]).applyMatrix4(inner.current.matrixWorld)
            footAt.y = b.y
            const frame = clock.getElapsedTime() * EFFECT_CLOCK
            const sound = footstepSoundId(footsteps.sounds, b.terrain, character.footSound ?? null)
            if (sound !== null) playSound(sound, footsteps.volume)
            childEvents.push({ name: footstepEffect(b.terrain), dir, frame, at: footAt.clone() })
            // Sand and snow keep a footprint too, walking only (xim
            // emitFootSteps; the shared fbib/fmrk), turned to the facing.
            if (!b.running && FOOTPRINT_TERRAIN.has(b.terrain)) {
              // Lifted a little: the collision floor and the drawn ground
              // differ by centimetres, and a print laid on the collision
              // height was hidden under the art.
              const at = footAt.clone()
              at.y += FOOTPRINT_LIFT
              childEvents.push({ name: 'fmrk', dir: SYSTEM_SPAWN_DIR, frame, at, yaw: b.yaw })
            }
            // Census: every footfall, for the footstep harness.
            if (CENSUS) ((window as unknown as { __steps?: string[] }).__steps ??= []).push(`${state.current} ${k} ${dir}/${footstepEffect(b.terrain)}`)
          }
        }
      }
    }
    for (const mesh of built.meshes) {
      mesh.geometry.getAttribute('position').needsUpdate = true
    }
  })

  if (!built) return null

  return (
    <group ref={group}>
      {/* Same two-group arrangement as the model viewer: centre horizontally,
          then flip. The vertical offset puts the model's feet on the ground
          rather than its centre. */}
      <group rotation={[Math.PI, 0, 0]}>
        {/* Feet on the ground, not the centre. Under the PI flip a model-space
            Y becomes world -Y, so the lowest world point sits at zero when the
            offset is -bounds.max.y. Using the bounding-sphere radius instead
            floated the character, since that radius is a diagonal. */}
        <group ref={inner} position={[-built.center.x, -built.bounds.max.y, -built.center.z]}>
          {built.meshes.map((mesh, i) => (
            <primitive key={i} object={mesh} />
          ))}
        </group>
      </group>
    </group>
  )
}

/**
 * N8AO without its transparency mode. It switches the mode on by itself
 * whenever any material is transparent — every zone, for the blended terrain
 * overlays — and then each frame walks the scene four times and renders its
 * transparent objects twice more. Bastok Markets, measured 2026-10-23: 588
 * lit-program re-resolves a frame came from those extra renders, about a
 * fifth of the frame. Not needed here: the overlays lie on their own ground,
 * and effects and water draw in GammaBlendPass after AO.
 */
function n8aoOpaqueOnly(pass: { autoDetectTransparency?: boolean; configuration?: { transparencyAware?: boolean } } | null) {
  if (!pass || NO_RENDER_TUNE) return
  pass.autoDetectTransparency = false
  if (pass.configuration) pass.configuration.transparencyAware = false
}

/** Post-processing stack. Rebuilt when the set of enabled effects changes. */
function PostStack({ post, generatorLayer }: { post: PostSettings; generatorLayer: boolean }) {
  const { scene: world, camera } = useThree()
  // N8AO is expensive; skip it on very large zones regardless of the setting.
  // No instance-count gate. This used to be `instanceCount < 2000`, which meant
  // AO was silently off in every real zone — West Ronfaure alone has 13,115
  // instances — so the control did nothing. N8AO's cost is screen-space and
  // largely independent of scene complexity, so the gate bought little anyway.
  const aoAllowed = post.ao
  const effects: React.ReactElement[] = []

  if (post.smaa) effects.push(<SMAA key="smaa" />)
  if (aoAllowed) {
    effects.push(
      <N8AO key={'ao-' + post.aoQuality} ref={n8aoOpaqueOnly} aoRadius={post.aoRadius} intensity={post.aoIntensity} distanceFalloff={0.5} halfRes
        quality={post.aoQuality === 'fast' ? 'performance' : 'medium'} />
    )
  }
  if (post.bloom) {
    effects.push(
      <Bloom key="bloom" luminanceThreshold={post.bloomThreshold} luminanceSmoothing={0.4}
        intensity={post.bloomIntensity} mipmapBlur />
    )
  }
  if (post.depthOfField) {
    // worldFocusDistance/worldFocusRange take plain world units, unlike the
    // normalised focusDistance/focalLength pair. The key forces the effect to
    // be rebuilt when they change — the wrapper builds the effect in a memo,
    // so without this the sliders move but the render never updates.
    const dofKey =
      `dof-${post.dofAutofocus ? 'auto' : Math.round(post.dofFocusDistance)}` +
      `-${Math.round(post.dofFocalLength)}-${post.dofBokehScale}`

    effects.push(
      post.dofAutofocus ? (
        // Reads the depth buffer at the centre of the view and focuses there,
        // which is the only practical way to focus in a zone whose geometry
        // sits thousands of units from the camera.
        <Autofocus
          key={dofKey}
          mouse={false}
          smoothTime={0.35}
          bokehScale={post.dofBokehScale}
          worldFocusRange={post.dofFocalLength}
        />
      ) : (
        <DepthOfField
          key={dofKey}
          worldFocusDistance={post.dofFocusDistance}
          worldFocusRange={post.dofFocalLength}
          bokehScale={post.dofBokehScale}
        />
      )
    )
  }
  if (post.colorGrade) {
    effects.push(<HueSaturation key="hs" saturation={post.saturation} />)
    effects.push(<BrightnessContrast key="bc" contrast={post.contrast} brightness={post.brightness} />)
  }
  if (post.vignette) {
    effects.push(<Vignette key="vig" offset={0.3} darkness={post.vignetteDarkness} />)
  }

  const composerActive = post.enabled && effects.length > 0

  // Generator meshes sit on their own layer. With the composer running they are
  // drawn by GammaBlendPass, so the main render pass must not see them; without
  // it three draws them to the canvas, which already blends in gamma.
  useEffect(() => {
    if (composerActive) camera.layers.disable(GAMMA_BLEND_LAYER)
    else camera.layers.enable(GAMMA_BLEND_LAYER)
  }, [camera, composerActive])

  // One pass per composer: the composer is rebuilt when its effect set changes.
  const effectSet = effects.map(e => e.key).join('-')
  const gammaPass = useMemo(
    () => (composerActive ? new GammaBlendPass(world, camera) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [world, camera, composerActive, effectSet],
  )
  useEffect(() => () => gammaPass?.dispose(), [gammaPass])
  // Heat shimmer, after the generator layer (HazePass). Without the composer
  // there is no frame to bend, and haze is not drawn.
  const hazePass = useMemo(
    () => (composerActive ? new HazePass(world, camera) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [world, camera, composerActive, effectSet],
  )
  useEffect(() => () => hazePass?.dispose(), [hazePass])
  // Nothing on the layer, nothing to blend: skip the pass's three blits.
  useEffect(() => {
    if (gammaPass) gammaPass.enabled = generatorLayer
    // Diagnostic ?nohaze=1: the frame unbent, for comparison.
    if (hazePass) hazePass.enabled = generatorLayer && !new URLSearchParams(window.location.search).has('nohaze')
  }, [gammaPass, hazePass, generatorLayer])

  if (!composerActive) return null

  // Keyed on which effects are enabled, not on their settings — otherwise
  // dragging a slider would tear down and rebuild the whole composer.
  const composerKey = [
    post.smaa && 'smaa', aoAllowed && 'ao', post.bloom && 'bloom',
    post.depthOfField && 'dof', post.colorGrade && 'grade', post.vignette && 'vignette',
  ].filter(Boolean).join('-')

  return (
    <EffectComposer key={composerKey} multisampling={0}>
      {gammaPass && hazePass
        ? [<primitive key="gamma" object={gammaPass} />, <primitive key="haze" object={hazePass} />, ...effects]
        : effects}
    </EffectComposer>
  )
}

export default function ZoneViewer({
  zoneData, lighting, post, scene, pointLights,
  selectedLightId = null, placingLight = false, onPlaceLight,
  inspecting = false, onInspectResult, onFlySpeedChange,
  character = null, characterMotion = null, characterMoves = null, onWeatherStates, onMapScale,
  soundVolume = 0, npcZone = null, zoneName = 'Zone',
}: ZoneViewerProps) {
  // Scene → Camera path: while a path plays its player owns the camera and the
  // controls step aside; each handover restarts them from where it left off.
  const cameraPath = useSyncExternalStore(cameraPathStore.subscribe, cameraPathStore.get)
  // Cutscenes -> Play in zone owns the camera while it runs; handover remounts the controls after.
  const cutscene = useSyncExternalStore(cutsceneStore.subscribe, cutsceneStore.get)
  const handover = cameraPath.handover + cutscene.handover
  // Your race's eyelids, for the walking avatar's blinks.
  const walkFace = useRaceFace(npcZone?.root ?? null)
  // Where the walking body is. Written by WalkCamera, read by Avatar.
  const walkBody = useRef<WalkBodyState>({ x: 0, y: 0, z: 0, yaw: 0, moving: false, running: false, grounded: false, terrain: 0 })
  const zoneUniforms = useRef<ZoneUniforms>({
    fogHeightBase: { value: 0 },
    fogHeightRange: { value: 100 },
    bakedInfluence: { value: 1 },
  })

  const timeOfDayRef = useRef(scene.timeOfDay)

  // Zone weather (Weather → Zone weather): the zone's environment records for the
  // chosen weather state, or clear weather (fine, else suny — Lufaise has no
  // fine) when none is chosen or the zone lacks it, or whatever state the zone
  // has first. Empty means the procedural sky stays.
  const zoneSkyMaterial = useMemo(() => createZoneSkyMaterial(), [])
  useEffect(() => () => zoneSkyMaterial.dispose(), [zoneSkyMaterial])
  const zoneSkyRecords = useMemo(() => {
    if (!scene.zoneWeather) return []
    const env = zoneData.environment ?? []
    const pick = (state: string) => env.filter(r => r.state === state)
    const chosen = pick(scene.weatherState)
    if (chosen.length) return chosen
    for (const clear of ['fine', 'suny']) {
      const hit = pick(clear)
      if (hit.length) return hit
    }
    return env.length ? pick(env[0].state) : []
  }, [scene.zoneWeather, scene.weatherState, zoneData])
  const domeMaterial = zoneSkyRecords.length ? zoneSkyMaterial : null
  timeOfDayRef.current = scene.timeOfDay

  // Lives outside the Canvas so it survives the remount that a depth-of-field
  // toggle forces. Cleared naturally when the zone changes, since App keys
  // this component on the zone id.
  const cameraPose = useRef<CameraPose | null>(null)

  // Baked colour blend is a live uniform — no material rebuild needed.
  zoneUniforms.current.bakedInfluence.value =
    lighting.mode === 'lit' ? lighting.bakedInfluence : 1

  const skyMaterial = useMemo(() => {
    const initParams = getTimeOfDayParams(12)
    return new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        skyColor: { value: new THREE.Vector3(...initParams.sky) },
        horizonColor: { value: new THREE.Vector3(...initParams.horizon) },
        zenithColor: { value: new THREE.Vector3(...initParams.zenith) },
        nightFactor: { value: initParams.nightFactor },
        sunDir: { value: new THREE.Vector3(0, 1, -0.3).normalize() },
      },
      vertexShader: `
        varying vec3 vWorldPosition;
        void main() {
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vWorldPosition = worldPos.xyz;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 skyColor;
        uniform vec3 horizonColor;
        uniform vec3 zenithColor;
        uniform float nightFactor;
        uniform vec3 sunDir;
        varying vec3 vWorldPosition;

        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
                     mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
        }
        float fbm(vec2 p) {
          float v = 0.0;
          v += 0.5 * noise(p); p *= 2.01;
          v += 0.25 * noise(p); p *= 2.02;
          v += 0.125 * noise(p);
          return v;
        }

        void main() {
          vec3 dir = normalize(vWorldPosition);
          float y = dir.y;
          vec3 groundColor = zenithColor * 0.3;
          vec3 color;
          if (y < 0.0) {
            float t = smoothstep(-0.4, 0.0, y);
            color = mix(groundColor, horizonColor, t);
          } else {
            float t = smoothstep(0.0, 0.4, y);
            float t2 = smoothstep(0.4, 1.0, y);
            color = mix(horizonColor, skyColor, t);
            color = mix(color, zenithColor, t2);

            if (y > 0.05) {
              vec2 uv = dir.xz / (y + 0.1) * 0.3;
              float clouds = fbm(uv * 3.0);
              clouds = smoothstep(0.35, 0.65, clouds);
              float cloudFade = smoothstep(0.05, 0.25, y) * (1.0 - smoothstep(0.6, 0.9, y));
              vec3 cloudColor = mix(vec3(0.9, 0.92, 0.95), horizonColor * 1.2, nightFactor);
              color = mix(color, cloudColor, clouds * cloudFade * 0.5 * (1.0 - nightFactor * 0.6));
            }

            if (nightFactor > 0.0 && y > 0.1) {
              float phi = atan(dir.x, dir.z);
              float theta = asin(clamp(dir.y, -1.0, 1.0));
              for (int layer = 0; layer < 2; layer++) {
                float scale = layer == 0 ? 80.0 : 140.0;
                float threshold = layer == 0 ? 0.985 : 0.99;
                vec2 sv = vec2(phi, theta) * scale + float(layer) * vec2(37.0, 13.0);
                vec2 cell = floor(sv);
                vec2 f = fract(sv) - 0.5;
                float h = hash(cell);
                if (h > threshold) {
                  float d = length(f);
                  float point = smoothstep(0.25, 0.0, d);
                  float brightness = 0.4 + 0.6 * hash(cell + vec2(7.0, 13.0));
                  color += vec3(point * brightness * nightFactor * 0.6 * smoothstep(0.1, 0.35, y));
                }
              }
            }

            float sunDot = max(dot(dir, sunDir), 0.0);
            if (sunDir.y > -0.1) {
              float sunGlow = pow(sunDot, 64.0) * 0.8;
              float sunHalo = pow(sunDot, 8.0) * 0.15;
              vec3 sunColor = mix(vec3(1.0, 0.95, 0.8), vec3(1.0, 0.5, 0.2), smoothstep(0.1, -0.05, sunDir.y));
              color += sunColor * (sunGlow + sunHalo) * (1.0 - nightFactor);
            }
            if (nightFactor > 0.3) {
              float moonDot = max(dot(dir, -sunDir), 0.0);
              float moonGlow = pow(moonDot, 128.0) * 0.6;
              float moonHalo = pow(moonDot, 16.0) * 0.08;
              color += vec3(0.7, 0.75, 0.9) * (moonGlow + moonHalo) * nightFactor;
            }
          }
          gl_FragColor = vec4(color, 1.0);
        }
      `,
    })
  }, [])

  // Zone weather lights the zone from its own records, so it sets aside the
  // lighting presets — both lit mode and the Original sun — while it runs.
  const zoneLight = zoneSkyRecords.length > 0
  // Dynamic lighting runs with zone weather too: the weather draws the sky,
  // fog, clouds, rain and sun, and colours Dynamic's lights (SunLight).
  const lit = lighting.mode === 'lit'
  const renderScale = useSyncExternalStore(renderScaleStore.subscribe, renderScaleStore.get)

  // A shadow-casting point light needs the shadow map enabled even when the
  // sun's own shadows are switched off.
  // Footsteps (Zone effects, walk mode): the zone's footstep effect folders.
  const footstepDirs = useMemo<FootstepDirs>(
    () => ({ walk: footstepDir(zoneData, false), run: footstepDir(zoneData, true), sounds: zoneData.sounds, volume: scene.footstepVolume }),
    [zoneData, scene.footstepVolume])
  const footsteps = scene.zoneEffects && !scene.mapView && scene.cameraMode === 'walk' &&
    (footstepDirs.walk || footstepDirs.run) ? footstepDirs : null

  // Lamp shadows ride on Dynamic's shadows switch, like the sun's.
  const lampShadowsOn = lit && lighting.shadows && scene.zoneEffects && !scene.mapView &&
    !NO_LAMP_LIGHTS && scene.lampShadows > 0 && scene.lampBrightness > 0
  const shadowsActive =
    lit && (lighting.shadows || pointLights.lights.some(l => l.castShadow))

  // Depth of field and ambient occlusion both reconstruct world position from
  // the depth buffer, and postprocessing cannot read a logarithmic one — the
  // effect comes out weak or missing entirely. Standard depth costs precision
  // on huge zones, so it is only used when one of those effects is actually on.
  const needsLinearDepth = post.enabled && (post.depthOfField || post.ao)

  // Original mode's terrain shading: the game's DX8 fixed-function pipeline
  // lit vertices with a directional sun against the DAT normals, multiplied
  // over the baked colours. Lambert is the closest three.js analogue —
  // ambient + N·L diffuse, no specular. This is why the files carry
  // per-vertex normals at all; a purely baked renderer would have no use
  // for them.
  const gameSunActive = !lit && lighting.gameSun && !zoneLight
  const shaderVariant = zoneLight && !lit ? 'ffxi' : gameSunActive ? 'lambert' : 'std'

  // The panel toggle, or ?genspawn=1 for harnesses — the packaged app has no
  // address bar, so a URL switch alone is invisible to anyone using it.
  const genSpawn = GEN_SPAWN || scene.generatorWater
  const { instancedMeshes, waterMaterials, litMaterials, textures, weatherStates, spawnAnims, disposeAll } = useMemo(() => {
    const geometries: THREE.BufferGeometry[] = []
    const materials: THREE.Material[] = []
    const waterMaterials: THREE.ShaderMaterial[] = []
    const litMaterials: THREE.MeshStandardMaterial[] = []

    const geoMap = new Map<number, THREE.BufferGeometry>()
    const matMap = new Map<number, THREE.Material>()
    /** Every texture built here, so anisotropy can be re-applied without a rebuild. */
    const textures: THREE.DataTexture[] = []
    const waterNames: string[] = []
    let degenerateNormals = 0
    let nonFiniteColors = 0
    let nonFiniteUvs = 0
    let nonFinitePositions = 0
    let blendApplied = 0
    let uvFixed = 0
    let overlayMeshes = 0
    // The query param overrides; otherwise the Scene toggle decides.
    // FFXI transparency rules need vertex alpha on the /128 scale ('double'):
    // FFXI's zone alpha is vertex alpha x texel alpha with 128 as identity.
    const zoneRule = scene.zoneTransparency
    // ?valpha= still forces a mode for testing; the older overlay toggle that
    // chose 'direct' was retired 2026-09-28 in favour of the rule (HANDOFF §4c).
    const alphaMode = VERTEX_ALPHA || (zoneRule ? 'double' : 'off')
    /** Every weather state this zone carries geometry for. */
    const weatherStates = new Set<string>()
    /** prefab index -> its weather state, for tagging the meshes below. */
    const prefabWeatherState = new Map<number, string>()
    let unresolvedTextures = 0
    let meshCutouts = 0
    let vertexAlphaMeshes = 0
    let uvOverflowMeshes = 0

    /**
     * Water classification is deliberately name-only while the water work is
     * parked. Every structural signal tried so far over-matches:
     *  - unreferenced + 0x2000 translucency flag: correct in West Ronfaure, but
     *    in South Gustaberg it caught 22 meshes including "gus_03", ordinary
     *    terrain, which then rendered as pale washed-out quads across the ground.
     *  - "no opaque texels" in the texture: matched 325 of 349 prefabs, and so
     *    hints the DXT alpha decode is wrong rather than that they are water.
     *
     * Naming alone also misfires ("ron_w01c" is terrain, "ron_riv" is shared
     * between zones), so this stays narrow and errs toward drawing a surface as
     * ordinary geometry. A wrong opaque surface is far less damaging than a
     * wrong translucent one.
     */
    const isWaterPrefab = (
      prefab: { textureName?: string; blending: number; materialIndex: number },
      _idx: number,
    ) => isWaterMesh(prefab)

    // Most-used texture in the zone, used when a prefab's own one is missing.
    const usage = new Map<number, number>()
    for (const p of zoneData.prefabs) {
      // D3M effect meshes are not zone geometry; counting them could move the
      // fallback sheet in an effects-heavy zone and change the default view.
      if (p.d3m || p.celestial || p.sprite) continue
      if (zoneData.textures[p.materialIndex]) {
        usage.set(p.materialIndex, (usage.get(p.materialIndex) ?? 0) + 1)
      }
    }
    let fallbackTextureIndex = -1
    let bestUsage = 0
    for (const [idx, count] of usage) {
      if (count > bestUsage) { bestUsage = count; fallbackTextureIndex = idx }
    }

    const textureCache = new Map<object, THREE.DataTexture>()
    const sharedMaterials = new Map<string, THREE.Material>()
    const textureIds = new Map<object, number>()
    const textureId = (t: object) => {
      let id = textureIds.get(t)
      if (id === undefined) { id = textureIds.size; textureIds.set(t, id) }
      return id
    }
    let sharedHits = 0
    for (let prefabIdx = 0; prefabIdx < zoneData.prefabs.length; prefabIdx++) {
      const prefab = zoneData.prefabs[prefabIdx]
      // Weather geometry is now *built* rather than skipped, and tagged with
      // the state it belongs to. Visibility is decided later and can then be
      // switched without rebuilding the zone — a rebuild takes seconds and
      // makes flicking between states unusable.
      let prefabWeather = ''
      if (PICK_PREFAB.size > 0) {
        if (!PICK_PREFAB.has(prefabIdx)) continue
      } else if (PICK) {
        // Isolation mode: the pick replaces the sky/weather filter rather than
        // stacking with it, so hidden geometry can be examined.
        if (!(prefab.textureName ?? '').toLowerCase().includes(PICK)) continue
      } else if (isSkyWeatherMesh(prefab)) {
        prefabWeather = weatherStateOf(prefab) || '(unnamed)'
        weatherStates.add(prefabWeather)
        prefabWeatherState.set(prefabIdx, prefabWeather)
      } else if (prefab.weatherState) {
        // Filed under a weather folder (ZoneFile): weather geometry even when
        // its texture name says nothing, as Riverne's sky meshes don't.
        prefabWeather = prefab.weatherState
        weatherStates.add(prefabWeather)
        prefabWeatherState.set(prefabIdx, prefabWeather)
      }

      const isWater = isWaterPrefab(prefab, prefabIdx) && !DISABLE_WATER_SHADER

      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(prefab.vertices), 3))

      // FFXI's stored normals use the opposite handedness from its vertex
      // positions, so the Math.PI flip that puts the zone the right way up
      // leaves them pointing into surfaces instead of out of them. Without
      // this negation, lit mode renders every upward face in shadow.
      // Water keeps the raw normals — its fresnel term was tuned against them.
      //
      // Some zone meshes also carry zero-length or non-finite normals. Unlit
      // materials ignore the normal attribute entirely, so these are harmless
      // in Original mode, but any lit shader normalizes it — and normalizing a
      // zero vector yields NaN. A single NaN fragment poisons the bloom pass,
      // whose mipmap downsampling smears it across the whole frame as white.
      const normalArray = new Float32Array(prefab.normals)
      for (let i = 0; i < normalArray.length; i += 3) {
        let nx = normalArray[i], ny = normalArray[i + 1], nz = normalArray[i + 2]
        const lenSq = nx * nx + ny * ny + nz * nz
        if (!Number.isFinite(lenSq) || lenSq < 1e-12) {
          // Degenerate — substitute a valid up-facing normal.
          nx = 0; ny = 1; nz = 0
          degenerateNormals++
        } else if (!isWater) {
          nx = -nx; ny = -ny; nz = -nz
        }
        normalArray[i] = nx; normalArray[i + 1] = ny; normalArray[i + 2] = nz
      }
      geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normalArray, 3))
      // Generator lighting needs to know which way these went (applySpawnStages).
      geometry.userData.rawNormals = isWater

      // The fourth vertex-colour channel is a blend weight, not padding. FFXI
      // lays overlay tiles over base terrain and fades them in with it: a patch
      // whose vertices carry alpha 0.5 is meant to sit at half strength over
      // what is beneath. Discarding it drew those tiles fully opaque, which is
      // what produced the hard-edged squares. Confirmed with the inspector —
      // anomalous and correct ground share texture gus_02 and blending 0, and
      // differ only in vertex alpha (0.50 against 1.00).
      let minVertexAlpha = 1
      const vertexColors: number[] = []
      for (let i = 0; i < prefab.colors.length; i += 4) {
        const a = prefab.colors[i + 3]
        if (a < minVertexAlpha) minVertexAlpha = a
        vertexColors.push(prefab.colors[i], prefab.colors[i + 1], prefab.colors[i + 2], a)
      }
      // Only meshes that actually carry a partial weight need the blended path;
      // everything else stays opaque so terrain sorting is unaffected.
      // Kept only as a diagnostic. Treating vertex alpha as a blend weight and
      // making those meshes transparent was tried for South Gustaberg's pale
      // tiles and abandoned: 288 of 397 meshes in that zone carry alpha below
      // 1, so it does not distinguish the bad tiles from ordinary ground. As
      // with the RGB channels, 128 looks like the neutral value here rather
      // than a half-strength weight.
      if (minVertexAlpha < 0.99) vertexAlphaMeshes++

      // Normals are sanitised above because a NaN there whites out the entire
      // frame through bloom's mipmap downsampling. Positions, UVs and vertex
      // colours reach the shader too and were never checked, and any one of
      // them produces the same failure: a NaN fragment, smeared by bloom, until
      // the whole viewport renders white. This is the "white screen in some
      // places with bloom on" report — a symptom that only shows from the
      // camera angles where the offending triangle is on screen, which is why
      // an in-place angle sweep can miss it entirely.
      /*
       * 4c. FFXI lays an overlay layer over base terrain and fades it in with
       * per-vertex alpha — prefabs come in pairs sharing a texture and an
       * instance count, one opaque and one partial. That weight was being
       * dropped here (a three-component colour attribute), so every overlay drew
       * at full strength over its base: the hard-edged pale squares.
       *
       * Two readings of the value, chosen by `?valpha=`:
       *   double  (default) 128 is neutral, as it is for the RGB channels, so
       *           opacity is min(1, a*2). The 127 prefabs sitting at a flat 0.50
       *           stay fully opaque and only the ramps fade.
       *   direct  the value is opacity as-is, which makes every flat-0.50 mesh
       *           half-transparent.
       * `off` keeps the old three-component behaviour for comparison.
       */
      let minScaledAlpha = 1
      const useVertexAlpha = alphaMode !== 'off'
      const colorArray = useVertexAlpha
        ? new Float32Array(vertexColors.length)
        : new Float32Array(vertexColors.filter((_, i) => i % 4 !== 3))
      // A *varying* alpha is a fade. A constant one is not, whatever its level —
      // and constants dominate: 376 of Misareaux's 608 meshes sit at a flat
      // 0.50, 127 of South Gustaberg's 397 likewise. Blending those put most of
      // a zone into the depth-sorted transparent queue, where the order flips as
      // the camera moves and geometry visibly pops. Only the ramps blend.
      let rawMin = 1, rawMax = 0
      if (useVertexAlpha) {
        for (let i = 3; i < vertexColors.length; i += 4) {
          const raw = vertexColors[i]
          if (raw < rawMin) rawMin = raw
          if (raw > rawMax) rawMax = raw
        }
        for (let i = 0, o = 0; i < vertexColors.length; i += 4, o += 4) {
          const raw = vertexColors[i + 3]
          // 128 is neutral, as it is for the RGB channels, so a ramp that tops
          // out at 0.50 reaches full opacity rather than half.
          const a = alphaMode === 'direct' ? raw : Math.min(1, raw * 2)
          if (a < minScaledAlpha) minScaledAlpha = a
          colorArray[o] = vertexColors[i]
          colorArray[o + 1] = vertexColors[i + 1]
          colorArray[o + 2] = vertexColors[i + 2]
          colorArray[o + 3] = a
        }
      }
      for (let i = 0; i < colorArray.length; i++) {
        if (!Number.isFinite(colorArray[i])) { colorArray[i] = 1; nonFiniteColors++ }
      }
      // Blend only meshes whose alpha actually varies AND ends up partial.
      // Everything else stays opaque: no sorting cost, no popping.
      const isOverlay = !zoneRule && useVertexAlpha && (rawMax - rawMin) > 0.02 && minScaledAlpha < 0.99
      if (isOverlay) overlayMeshes++
      const uvArray = new Float32Array(prefab.uvs)
      for (let i = 0; i < uvArray.length; i++) {
        if (!Number.isFinite(uvArray[i])) { uvArray[i] = 0; nonFiniteUvs++ }
      }
      const posAttr = geometry.getAttribute('position') as THREE.BufferAttribute
      const posArray = posAttr.array as Float32Array
      for (let i = 0; i < posArray.length; i++) {
        if (!Number.isFinite(posArray[i])) { posArray[i] = 0; nonFinitePositions++ }
      }

      geometry.setAttribute('color',
        new THREE.Float32BufferAttribute(colorArray, useVertexAlpha ? 4 : 3))
      // 4c experiment: ?uvfix=1 slides a mesh whose UV rect straddles the 0..1
      // edge back inside it.
      //
      // Ground sheets like gus_02 are atlases — grass in one corner, dirt
      // through the middle, rock down the side — and emphatically not seamless.
      // A mesh spanning one tile but sitting across the edge (v 0.13..1.12) has
      // its overhang wrapped to the opposite side of the sheet by
      // RepeatWrapping, so part of it samples grass while the rest samples dirt.
      //
      // Only meshes spanning at most one tile are touched; anything larger
      // genuinely tiles and must keep wrapping. Clamping those was tried before
      // and smeared cliff faces into streaks.
      //
      // TESTED AND REJECTED, 2026-08-15: this fires on exactly the 22 straddling
      // meshes in South Gustaberg and the pale patches survive it unchanged. The
      // artifact is the terrain OVERLAY layer drawn at full strength, not a UV
      // wrap — see HANDOFF 4c. Kept only so the hypothesis is not retried.
      //
      // This must run on `uvArray`, before the attribute is built — mutating
      // `prefab.uvs` afterwards changed nothing at all, since the attribute
      // already holds a copy.
      if (UV_FIX) {
        let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity
        for (let i = 0; i < uvArray.length; i += 2) {
          const u = uvArray[i], v = uvArray[i + 1]
          if (u < u0) u0 = u; if (u > u1) u1 = u
          if (v < v0) v0 = v; if (v > v1) v1 = v
        }
        if (u1 - u0 <= 1.001 && v1 - v0 <= 1.001) {
          const du = u1 > 1.001 ? -(u1 - 1) : u0 < -0.001 ? -u0 : 0
          const dv = v1 > 1.001 ? -(v1 - 1) : v0 < -0.001 ? -v0 : 0
          if (du !== 0 || dv !== 0) {
            for (let i = 0; i < uvArray.length; i += 2) {
              uvArray[i] += du
              uvArray[i + 1] += dv
            }
            uvFixed++
          }
        }
      }

      geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvArray, 2))

      // FFXI quantises these UVs to eighths and keeps a 1/8 margin at the
      // edges, so a mesh reaching past 1.0 is reaching into a neighbouring
      // region rather than asking for a genuine tile. Under RepeatWrapping that
      // wraps to the far edge and samples the wrong part of the sheet, which is
      // what South Gustaberg's mismatched ground tiles are.
      // 4c experiment: ?uvfix=1 slides a mesh whose UV rect straddles the 0..1
      // edge back inside it.
      //
      // Ground sheets like gus_02 are atlases — grass in one corner, dirt
      // through the middle, rock down the side — and emphatically not seamless.
      // A mesh spanning one tile but sitting across the edge (v 0.13..1.12) has
      // its overhang wrapped to the opposite side of the sheet by
      // RepeatWrapping, so part of it samples grass while the rest samples dirt.
      // That is the pale mismatched patch.
      //
      // Only meshes that span at most one tile are touched. Anything spanning
      // more genuinely tiles and must keep wrapping — clamping those was tried
      // before and smeared cliff faces into streaks.
      let uvOutOfRange = false
      for (let i = 0; i < prefab.uvs.length; i++) {
        const t = prefab.uvs[i]
        if (t < -0.001 || t > 1.001) { uvOutOfRange = true; break }
      }
      if (uvOutOfRange) uvOverflowMeshes++

      let maxIndex = 0
      for (let i = 0; i < prefab.indices.length; i++) {
        if (prefab.indices[i] > maxIndex) maxIndex = prefab.indices[i]
      }
      geometry.setIndex(
        maxIndex > 65535
          ? new THREE.BufferAttribute(new Uint32Array(prefab.indices), 1)
          : new THREE.BufferAttribute(new Uint16Array(prefab.indices), 1)
      )
      geometry.computeBoundingBox()
      geometry.computeBoundingSphere()
      geometries.push(geometry)
      geoMap.set(prefabIdx, geometry)

      // A prefab whose material index does not resolve to a real texture would
      // otherwise get a material with no map at all, and MeshBasicMaterial's
      // default colour is white — which is why untextured surfaces rendered as
      // flat white sheets. Fall back to the zone's most-used texture instead.
      let tex = zoneData.textures[prefab.materialIndex]
      if (!tex) {
        unresolvedTextures++
        tex = zoneData.textures[fallbackTextureIndex]
      }
      // One GPU texture per zone texture. Each prefab used to build its own
      // copy — Bastok Markets uploaded ~1,200 for its 85 sheets.
      let texture: THREE.DataTexture | null = (tex && textureCache.get(tex)) ?? null
      if (tex && !texture) {
        texture = new THREE.DataTexture(new Uint8Array(tex.rgba), tex.width, tex.height, THREE.RGBAFormat)
        textureCache.set(tex, texture)
        // Repeat is correct. Clamping meshes whose UVs run past 0..1 was tried
        // for South Gustaberg's mismatched ground tiles and made things worse:
        // cliff faces smeared into long streaks, so that overflow is genuine
        // tiling. The tiles are not a UV sampling problem.
        texture.wrapS = THREE.RepeatWrapping
        texture.wrapT = THREE.RepeatWrapping
        texture.needsUpdate = true
        texture.magFilter = THREE.LinearFilter
        texture.minFilter = THREE.LinearMipmapLinearFilter
        texture.generateMipmaps = true
        // Anisotropy itself is applied by the live effect below, so moving the
        // slider does not rebuild the zone.
        textures.push(texture)
        texture.flipY = false
        texture.colorSpace = THREE.SRGBColorSpace
      }

      if (isWater) {
        if (prefab.textureName) waterNames.push(prefab.textureName)
        const waterMat = createWaterMaterial(texture)
        waterMaterials.push(waterMat)
        materials.push(waterMat)
        matMap.set(prefabIdx, waterMat)
      } else {
        // Alpha testing stays gated on the blending flag alone.
        //
        // Two attempts to widen it have both punched holes through terrain.
        // Enabling it for every mesh failed first. Then the share of fully
        // transparent texels looked like a clean discriminator — Lufaise's
        // waterfall "lat_wf" is 50% clear against South Gustaberg's ground
        // "gus_02" at 6% — but applying it at a 25% cutoff shot West Ronfaure's
        // grass full of holes, so its ground textures are high-clear too and
        // the measure does not separate the cases.
        //
        // The consequence is that cutouts whose blending flag is 0 still draw
        // their transparent regions as solid colour: pale slabs across Lufaise's
        // waterfall, black rectangles behind foliage. Fixing it needs a signal
        // that actually distinguishes them, and neither the blending flag nor
        // texture alpha statistics do.
        // Noesis's blendhack, applied the way it actually works: alpha test
        // broadly, but force opaque any mesh whose surface is almost entirely
        // zero-alpha. Such a mesh cannot intend transparency — it would be
        // invisible — so its alpha channel is carrying PS2 mask data instead.
        // Those are the meshes that vanish when blending is enabled globally.
        // Alpha testing is gated on the blending flag alone.
        //
        // Widening it has been attempted five ways and every one damaged the
        // zones: alpha testing everything, gating on whole-sheet clear
        // percentage, gating on a per-mesh zero-alpha share at 0.3 and 0.02,
        // and Noesis's blendhack guard forcing near-fully-transparent meshes
        // opaque. The first four shot terrain full of holes; the guard turned
        // cutout sprites into black boxes. Per-mesh measurement does not
        // separate the cases here — West Ronfaure's terrain ron_w01c measures
        // 0.50 transparent, the same as Lufaise's lat_wf waterfall.
        //
        // So cutouts whose blending flag is 0 still draw their transparent
        // regions as solid colour. Fixing that needs a signal none of the
        // alpha statistics provide.
        //
        // Sixth attempt, 2026-08-18: the DXT3 decode was suspected, was fixed
        // (POLUtils rule), and the per-texture classification built on top of
        // it fails the same way. Alpha-testing the measured cutout class shot
        // 9.02% of West Ronfaure full of holes, because ron_kab0 measures
        // 94.4% clear over 56 meshes and is solid ground. Clear share is not
        // the signal, at any threshold. See ?matprofile below and HANDOFF §0.
        const useAlpha = prefab.blending > 0
        const common = {
          ...(texture && { map: texture }),
          vertexColors: true,
          side: THREE.DoubleSide,
          wireframe: scene.wireframe,
          ...(useAlpha && {
            alphaTest: 0.1,
            polygonOffset: true,
            polygonOffsetFactor: -1,
            polygonOffsetUnits: -1,
          }),
          // 4c. An overlay blends over the base rather than cutting out of it.
          // alphaTest must go: with a four-component colour attribute the vertex
          // weight feeds diffuseColor.a, so a 0.1 cutout would punch holes
          // through exactly the faded edge the overlay exists to produce.
          // depthWrite off keeps the overlay from occluding its own base, and
          // the polygonOffset above is already there to stop the two z-fighting.
          // depthWrite STAYS ON. Turning it off is the textbook choice for
          // transparency, and here it caused geometry to pop in and out as the
          // camera moved: these meshes are terrain and foliage, not glass, and
          // once they stop writing depth they stop occluding each other, so
          // whatever the transparent queue happens to draw last wins. Coplanar
          // overlays do not need the ordering freedom, and the polygonOffset
          // below already keeps them off their base.
          ...(isOverlay && {
            transparent: true,
            alphaTest: 0,
            polygonOffset: true,
            polygonOffsetFactor: -1,
            polygonOffsetUnits: -1,
          }),
        }

        // Unlit reproduces the game exactly; lit uses the DAT's per-vertex
        // normals so real lights and shadows have something to work with.
        const mat = lit
          ? new THREE.MeshStandardMaterial({
              ...common,
              roughness: lighting.roughness,
              metalness: lighting.metalness,
            })
          : gameSunActive
            ? new THREE.MeshLambertMaterial(common)
            : new THREE.MeshBasicMaterial(common)

        // FFXI transparency rules (Scene → FFXI transparency). From kuluu-ffxi,
        // which verifies against FFXiMain.dll — dat_mmb.rs submesh_alpha_mode:
        //
        //   name starts with `_`  cutout: alpha test 0.375 on vertex x texel
        //                          alpha (foliage, flags — Ronfaure's `_` meshes
        //                          are ron_w01c/w03c vegetation and ro_hata flags)
        //   render state 0x8000   blended, no depth write, z-biased over the
        //                          base (zone_ffxi.wgsl: "water/glass"; also every
        //                          terrain overlay — models come in pairs, an
        //                          opaque 0x0000 part and a 0x8000 part)
        //   anything else         opaque; alpha is ignored entirely
        //
        // The signal is the mesh NAME and the render-state word, never the
        // texture — seven attempts to read transparency from texture alpha
        // failed because of that (HANDOFF §0). This renderer had been treating
        // 0x8000 as an alpha test, the opposite of what FFXI does with it.
        if (zoneRule && !isWater) {
          const m = mat as THREE.MeshBasicMaterial
          if ((prefab.meshName ?? '').startsWith('_')) {
            m.transparent = false
            m.alphaTest = 0.375
            m.depthWrite = true
          } else if ((prefab.blending >>> 0) & 0x8000) {
            m.transparent = true
            m.alphaTest = 0
            m.depthWrite = false
            m.polygonOffset = true
            m.polygonOffsetFactor = -1
            m.polygonOffsetUnits = -4
          } else {
            m.transparent = false
            m.alphaTest = 0
            m.depthWrite = true
          }
          // Hide back faces (scene.backFaces, beta): render state 0x2000 is
          // two-sided; without it the game culls back faces. The DAT's front
          // is three's back (99% of triangles wind against their normals,
          // 2026-11-09). Town interiors stay two-sided: merged, their inward
          // walls stand in for the buildings from outside. ?cull=front|back
          // overrides, for comparing.
          const cull = CULL ?? (scene.backFaces ? 'back' : null)
          if (cull && !prefab.room && !((prefab.blending >>> 0) & 0x2000)) m.side = cull === 'back' ? THREE.BackSide : THREE.FrontSide
          m.needsUpdate = true
        }

        // Experiment: ?matprofile=N picks the material from what the texture's
        // alpha channel measurably *is* rather than from the mesh's blend flag.
        // The two answer different questions — the profile describes the sheet,
        // the flag describes the mesh — so this replaces only the alpha decision
        // and leaves water, overlays and the flag experiments untouched.
        //
        // Solid loses its alpha test entirely: alpha-testing terrain that does
        // not need it is the failure mode four earlier attempts hit.
        // Mode 4: alpha-test a mesh when the region of the sheet *it actually
        // samples* is mostly clear. A ground or wall face samples opaque
        // texels and keeps its test off; a quad whose whole UV rect is
        // transparent is meant to be invisible, and today draws as a black
        // box. Per mesh, so two meshes on one atlas can differ.
        //
        // §5a measured this as a zone-wide *average* and found no separation
        // (51.8% sheet vs 55.7% sampled over 192 meshes). An average over the
        // zone cannot answer a per-mesh question, and the ron_kab0 case that
        // sank it was a wall misread as ground.
        // Mode 5: the same question as mode 4, asked at the vertices. A quad
        // meant to be invisible has every corner in clear space; an arch face
        // has its corners on stone even when the sheet around it is empty.
        // Mode 6: alpha-test only a mesh whose whole UV footprint is dead —
        // max alpha zero. That is a quad FFXI meant to be invisible, and today
        // it draws as a 4b black box. Anything with a single live texel in
        // range keeps todays behaviour, so art is untouched by construction.
        if (MAT_PROFILE === 6 && !isWater && !isOverlay && tex) {
          let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity
          for (let i = 0; i + 1 < prefab.uvs.length; i += 2) {
            const u = prefab.uvs[i], v = prefab.uvs[i + 1]
            if (u < u0) u0 = u; if (u > u1) u1 = u
            if (v < v0) v0 = v; if (v > v1) v1 = v
          }
          if (Number.isFinite(u0)) {
            const cu0 = Math.max(0, Math.min(1, u0)), cu1 = Math.max(0, Math.min(1, u1))
            const cv0 = Math.max(0, Math.min(1, v0)), cv1 = Math.max(0, Math.min(1, v1))
            const x0 = Math.floor(cu0 * (tex.width - 1)), x1 = Math.ceil(cu1 * (tex.width - 1))
            const y0 = Math.floor(cv0 * (tex.height - 1)), y1 = Math.ceil(cv1 * (tex.height - 1))
            // Subsampled on a fixed grid. Scanning every texel of every rect
            // stalled the zone build long enough that the harness captured an
            // unrendered frame — 99.8% black, which is a measurement of nothing.
            // A live texel in FFXI mask art comes in runs, not single pixels, so
            // a 128-step grid still finds one; the risk is a false "dead" on art
            // thinner than the step, which is why this stays behind a switch.
            const stepX = Math.max(1, Math.floor((x1 - x0 + 1) / 128))
            const stepY = Math.max(1, Math.floor((y1 - y0 + 1) / 128))
            let maxA = 0
            for (let y = y0; y <= y1 && maxA === 0; y += stepY) {
              for (let x = x0; x <= x1; x += stepX) {
                const av = tex.rgba[(y * tex.width + x) * 4 + 3]
                if (av > maxA) { maxA = av; break }
              }
            }
            const m = mat as THREE.MeshBasicMaterial
            if (maxA === 0) {
              m.transparent = false
              m.alphaTest = 0.1
              m.needsUpdate = true
              meshCutouts++
            }
          }
        } else if (MAT_PROFILE === 5 && !isWater && !isOverlay && tex) {
          // Sampled at triangle centroids, not at vertices. Vertex UVs sit on
          // tile borders, which on an atlas are exactly the clear margin — so
          // corner sampling called 7 of the 9 gateston meshes clear, arch
          // included, and pinholed the stone. A centroid lands in the middle of
          // the art the triangle actually shows.
          let clear = 0, n = 0
          const idx = prefab.indices
          for (let t = 0; t + 2 < idx.length; t += 3) {
            let cu = 0, cv = 0
            for (let k = 0; k < 3; k++) {
              cu += prefab.uvs[idx[t + k] * 2]
              cv += prefab.uvs[idx[t + k] * 2 + 1]
            }
            cu /= 3; cv /= 3
            cu -= Math.floor(cu); cv -= Math.floor(cv)
            const x = Math.min(tex.width - 1, Math.max(0, Math.round(cu * (tex.width - 1))))
            // The DataTexture is built with flipY = false, so a UV v of 0 is the
            // TOP row of tex.rgba. Sampling it as the bottom mirrors every
            // lookup into a different tile of the atlas, which is what made
            // almost every triangle read as clear while the surface renders as
            // solid stone. ?vflip=1 restores the old reading for comparison.
            const yv = V_FLIP ? 1 - cv : cv
            const y = Math.min(tex.height - 1, Math.max(0, Math.round(yv * (tex.height - 1))))
            if (tex.rgba[(y * tex.width + x) * 4 + 3] === 0) clear++
            n++
          }
          const vertClear = n ? clear / n : 0
          const m = mat as THREE.MeshBasicMaterial
          m.transparent = false
          m.alphaTest = vertClear > MESH_CLEAR ? 0.1 : 0
          m.needsUpdate = true
          if (vertClear > MESH_CLEAR) meshCutouts++
        } else if (MAT_PROFILE === 4 && !isWater && !isOverlay && tex) {
          let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity
          for (let i = 0; i + 1 < prefab.uvs.length; i += 2) {
            const u = prefab.uvs[i], v = prefab.uvs[i + 1]
            if (u < u0) u0 = u; if (u > u1) u1 = u
            if (v < v0) v0 = v; if (v > v1) v1 = v
          }
          if (Number.isFinite(u0)) {
            // A mesh that tiles samples the whole sheet, so clamp rather than
            // skip: the question is still what it lands on.
            const cu0 = Math.max(0, Math.min(1, u0)), cu1 = Math.max(0, Math.min(1, u1))
            const cv0 = Math.max(0, Math.min(1, v0)), cv1 = Math.max(0, Math.min(1, v1))
            const x0 = Math.floor(cu0 * (tex.width - 1)), x1 = Math.ceil(cu1 * (tex.width - 1))
            const y0 = Math.floor(cv0 * (tex.height - 1)), y1 = Math.ceil(cv1 * (tex.height - 1))
            // Cap the sample count so a 512x512 rect costs the same as a small one.
            const stepX = Math.max(1, Math.floor((x1 - x0 + 1) / 64))
            const stepY = Math.max(1, Math.floor((y1 - y0 + 1) / 64))
            let clear = 0, n = 0
            for (let y = y0; y <= y1; y += stepY) {
              for (let x = x0; x <= x1; x += stepX) {
                if (tex.rgba[(y * tex.width + x) * 4 + 3] === 0) clear++
                n++
              }
            }
            const sampledClear = n ? clear / n : 0
            const m = mat as THREE.MeshBasicMaterial
            m.transparent = false
            m.alphaTest = sampledClear > 0.5 ? 0.1 : 0
            m.needsUpdate = true
            if (sampledClear > 0.5) meshCutouts++
          }
        } else if (MAT_PROFILE === 3 && !isWater && !isOverlay) {
          // The flag says FFXI marked this mesh as needing something other
          // than plain opaque; the profile says which. A mesh at flag 0 is
          // left exactly as it is today, which is what keeps terrain safe:
          // ron_kab0 ground meshes at flag 0 never reach the alpha test that
          // mode 1 shot them with.
          const cls = tex?.alphaProfile?.cls
          const m = mat as THREE.MeshBasicMaterial
          const flagged = (prefab.blending >>> 0) !== 0
          if (flagged && cls === 'translucent') {
            m.transparent = true
            m.blending = THREE.NormalBlending
            m.depthWrite = false
            m.alphaTest = 0
            m.needsUpdate = true
          } else if (flagged && cls === 'cutout') {
            m.transparent = false
            m.alphaTest = 0.1
            m.needsUpdate = true
          } else if (flagged) {
            // Solid texture on a flagged mesh: the flag means nothing the
            // renderer can act on, so drop the alpha test it used to get.
            m.transparent = false
            m.alphaTest = 0
            m.needsUpdate = true
          }
        } else if (MAT_PROFILE > 0 && !isWater && !isOverlay) {
          const cls = tex?.alphaProfile?.cls
          const m = mat as THREE.MeshBasicMaterial
          if (cls === 'translucent') {
            // Water, spray and the effect sheets: 95% of their texels are
            // genuinely partial, which is the one class no reading of the data
            // disputes. depthWrite goes off here and only here — these are the
            // glass case, unlike the coplanar terrain overlays of 4c that
            // popped in and out when they stopped writing depth.
            m.transparent = true
            m.blending = THREE.NormalBlending
            m.depthWrite = false
            m.alphaTest = 0
            m.needsUpdate = true
          } else if (MAT_PROFILE === 1 && cls === 'cutout') {
            m.transparent = false
            m.alphaTest = 0.1
            m.needsUpdate = true
          } else if (MAT_PROFILE === 1) {
            m.transparent = false
            m.alphaTest = 0
            m.needsUpdate = true
          }
        }

        // Experiment: ?blendexp=N changes how FFXI's blend flags composite,
        // globally. Gated behind a param because 0x8000 sits on 27-40% of the
        // *visible* geometry in every zone measured (West Ronfaure 79 of 294
        // referenced prefabs, zone 103 203 of 512), so this is not a change to
        // make blind.
        //
        //   0/absent  every non-zero flag becomes alphaTest 0.1 — the behaviour
        //             since the beginning, and what the sweep compares against
        //   1         0x2000 becomes a real alpha blend; 0x8000 unchanged
        //   2         as 1, and 0x8000 becomes additive
        if (BLEND_EXP > 0 && !isWater) {
          const m = mat as THREE.MeshBasicMaterial
          const flag = prefab.blending >>> 0
          if (flag & 0x2000) {
            m.transparent = true
            m.blending = THREE.NormalBlending
            m.depthWrite = false
            m.alphaTest = 0
            m.needsUpdate = true
          } else if (BLEND_EXP >= 2 && (flag & 0x8000)) {
            m.transparent = true
            m.blending = THREE.AdditiveBlending
            m.depthWrite = false
            m.alphaTest = 0
            m.needsUpdate = true
          }
        }

        // Diagnostic: ?blend= overrides how the picked meshes composite.
        //
        // Deliberately gated behind PICK. The blend flag 0x8000 is carried by
        // the weather domes, the cloud layers and the rainbow as well as the
        // waterfall, so changing its handling globally changes many zones at
        // once — this exists to find out what the flag means before anything
        // global is decided.
        if (PICK && BLEND_MODE) {
          const m = mat as THREE.MeshBasicMaterial
          if (BLEND_MODE === 'additive') {
            // A greyscale streak sheet is authored to be added to what is
            // behind it. Depth writing goes off or the ribbons occlude each
            // other, and alphaTest goes off or the cutout eats the soft edges
            // that make it read as spray.
            m.transparent = true
            m.blending = THREE.AdditiveBlending
            m.depthWrite = false
            m.alphaTest = 0
          } else if (BLEND_MODE === 'alpha') {
            m.transparent = true
            m.blending = THREE.NormalBlending
            m.depthWrite = false
            m.alphaTest = 0
          } else if (BLEND_MODE === 'opaque') {
            m.transparent = false
            m.blending = THREE.NormalBlending
            m.alphaTest = 0
          }
          // FFXI stores very dark vertex colours on this geometry (the pond bed
          // measures 0.07), which multiplies an additive layer down to nothing.
          if (NO_VCOLOR) m.vertexColors = false
          // alphaTest and vertexColors are shader defines (USE_ALPHATEST,
          // USE_COLOR). Changing them after construction does nothing at all
          // unless the program is rebuilt.
          m.needsUpdate = true
          blendApplied++
        }

        // Shared: a prefab whose material would come out identical to one
        // already built takes that one (see SHARE_MATERIALS). The new one has
        // not been compiled yet, so dropping it costs nothing.
        const ruleKind = !zoneRule ? '-' : (prefab.meshName ?? '').startsWith('_') ? 'cut'
          : ((prefab.blending >>> 0) & 0x8000) ? 'blend' : 'solid'
        const shareKey = SHARE_MATERIALS && tex
          ? [textureId(tex), prefab.blending > 0, isOverlay, ruleKind, mat.side].join('|') : ''
        const shared = shareKey ? sharedMaterials.get(shareKey) : undefined
        if (shared) {
          mat.dispose()
          matMap.set(prefabIdx, shared)
          sharedHits++
          continue
        }
        if (shareKey) sharedMaterials.set(shareKey, mat)
        if (lit) litMaterials.push(mat as THREE.MeshStandardMaterial)
        // Under the FFXI rule, meshes whose alpha is real must keep it.
        // patchZoneShader otherwise forces every texel that is not near-black to
        // full opacity (its old DXT3 workaround), and nothing passed this flag —
        // not even the older overlay toggle, whose isOverlay path therefore never
        // blended by vertex alpha. It stays that way so that toggle is unchanged;
        // the rule supersedes it. Without this:
        // Gustaberg's pale sand overlays (gus_07, 0x8000, vertex alpha 0 or 128)
        // drew as solid hard-edged squares under every setting, 2026-09-27.
        const zoneRuleAlpha = zoneRule && !isWater &&
          (((prefab.meshName ?? '').startsWith('_')) || ((prefab.blending >>> 0) & 0x8000) !== 0)
        patchZoneShader(mat, zoneUniforms.current, lit, shaderVariant, zoneRuleAlpha, zoneLight)
        materials.push(mat)
        matMap.set(prefabIdx, mat)
      }
    }

    // The zone's point lights, and which of them each placement names.
    const lamps = buildLampTexture(zoneData)
    zoneLamps.uLampTex.value = lamps.tex
    if (lamps.count) console.log(`[LAMPS] ${lamps.count} point lights`)
    const normalGroups = new Map<number, THREE.Matrix4[]>()
    const mirroredGroups = new Map<number, THREE.Matrix4[]>()
    const groupLamps = new Map<THREE.Matrix4[], number[]>()
    // Each placement's door id (MzbParser), for cutscenes that open doors.
    const groupDoors = new Map<THREE.Matrix4[], (string | undefined)[]>()
    for (const inst of zoneData.instances) {
      if (!geoMap.has(inst.meshIndex)) continue
      const matrix = new THREE.Matrix4().fromArray(inst.transform)
      const target = matrix.determinant() < 0 ? mirroredGroups : normalGroups
      let arr = target.get(inst.meshIndex)
      if (!arr) { arr = []; target.set(inst.meshIndex, arr); groupLamps.set(arr, []); groupDoors.set(arr, []) }
      arr.push(matrix)
      groupDoors.get(arr)!.push(inst.door)
      groupLamps.get(arr)!.push(...lampSlots(inst.lights, lamps.index))
    }
    // Every zone geometry carries aLamps, zeros unless a group sets its own:
    // a missing attribute reads (0, 0, 0, 1), which would name light 0.
    for (const g of geoMap.values()) {
      g.setAttribute('aLamps', new THREE.InstancedBufferAttribute(new Float32Array(4), 4))
    }
    const lampAttr = (matrices: THREE.Matrix4[]) =>
      new THREE.InstancedBufferAttribute(new Float32Array(groupLamps.get(matrices) ?? new Array(matrices.length * 4).fill(0)), 4)

    function cloneWithFlippedWinding(src: THREE.BufferGeometry): THREE.BufferGeometry {
      const clone = src.clone()
      const index = clone.index
      if (index) {
        const arr = index.array as Uint16Array | Uint32Array
        for (let i = 0; i < arr.length; i += 3) {
          const tmp = arr[i + 1]; arr[i + 1] = arr[i + 2]; arr[i + 2] = tmp
        }
        index.needsUpdate = true
      }
      return clone
    }

    const instancedMeshes: THREE.InstancedMesh[] = []
    // Placed pieces never move after this, so three can skip the ones off
    // screen: their bounds cover every instance (computeBoundingSphere).
    // Always-drawn since the start; culling took Bastok Markets' walk view from
    // 1,337 draws and 126 fps to 386 and 337 (2026-10-23). Sky, weather and
    // generator meshes, which are moved about later, keep drawing. ?nocull=1
    // turns it off for comparisons.
    const cullPlaced = (mesh: THREE.InstancedMesh) => {
      mesh.frustumCulled = !PERF_DIAG.has('nocull')
      if (mesh.frustumCulled) mesh.computeBoundingSphere()
      // Never moved: skip recomputing its matrix every frame.
      mesh.matrixAutoUpdate = false
      mesh.updateMatrix()
    }

    for (const [meshIdx, matrices] of normalGroups) {
      const geo = geoMap.get(meshIdx); const mat = matMap.get(meshIdx)
      if (!geo || !mat) continue
      geo.setAttribute('aLamps', lampAttr(matrices))
      const mesh = new THREE.InstancedMesh(geo, mat, matrices.length)
      mesh.userData.prefabIdx = meshIdx
      for (let i = 0; i < matrices.length; i++) mesh.setMatrixAt(i, matrices[i])
      mesh.instanceMatrix.needsUpdate = true
      const doors = groupDoors.get(matrices)
      if (doors?.some(Boolean)) { mesh.userData.doors = doors; mesh.userData.placed = matrices }
      cullPlaced(mesh)
      instancedMeshes.push(mesh)
    }

    for (const [meshIdx, matrices] of mirroredGroups) {
      const geo = geoMap.get(meshIdx); const mat = matMap.get(meshIdx)
      if (!geo || !mat) continue
      const flippedGeo = cloneWithFlippedWinding(geo)
      flippedGeo.setAttribute('aLamps', lampAttr(matrices))
      geometries.push(flippedGeo)
      const mesh = new THREE.InstancedMesh(flippedGeo, mat, matrices.length)
      mesh.userData.prefabIdx = meshIdx
      for (let i = 0; i < matrices.length; i++) mesh.setMatrixAt(i, matrices[i])
      mesh.instanceMatrix.needsUpdate = true
      const doors = groupDoors.get(matrices)
      if (doors?.some(Boolean)) { mesh.userData.doors = doors; mesh.userData.placed = matrices }
      cullPlaced(mesh)
      instancedMeshes.push(mesh)
    }

    console.log(`[SHARE] ${textureCache.size} textures, ${sharedMaterials.size} shared materials, ${sharedHits} prefabs reused one`)
    if (alphaMode !== 'off') console.log('[VALPHA] mode=' + alphaMode + ' overlay meshes ' + overlayMeshes + ' of ' + zoneData.prefabs.length)
    if (UV_FIX) console.log('[UVFIX] slid ' + uvFixed + ' straddling meshes back inside 0..1')
    if (degenerateNormals > 0) {
      console.log(`[ZoneViewer] replaced ${degenerateNormals} degenerate normals`)
    }
    if (PICK && BLEND_MODE) {
      console.log(`[BLEND] mode=${BLEND_MODE} novcolor=${NO_VCOLOR} applied to ${blendApplied} materials`)
    }
    if (nonFinitePositions + nonFiniteUvs + nonFiniteColors > 0) {
      console.log(
        `[NANSCAN] replaced non-finite values — positions ${nonFinitePositions}, ` +
        `uvs ${nonFiniteUvs}, colors ${nonFiniteColors}`
      )
    }
    if (CENSUS) {
      // Hand the whole parsed zone to the page so harnesses can dump textures,
      // UVs and geometry without another log format being invented each time.
      ;(window as unknown as { __zoneData?: unknown }).__zoneData = zoneData

      // [ALPHAPROFILE] — what each texture's alpha channel is actually for,
      // measured in the parser (`computeAlphaProfile`) and now the input to
      // the material choice below.
      //
      // Read the shares against the classes: a cutout is mostly opaque with a
      // hard-clear region, terrain is opaque with essentially nothing clear,
      // and water and spray sit almost entirely in the partial band. The
      // percentages are printed so a surprising class can be checked rather
      // than argued about.
      {
        const tally: Record<string, number> = { solid: 0, cutout: 0, translucent: 0 }
        const rows: string[] = []
        for (let ti = 0; ti < zoneData.textures.length; ti++) {
          const t = zoneData.textures[ti]
          const ap = t.alphaProfile
          if (!ap) continue
          tally[ap.cls] = (tally[ap.cls] ?? 0) + 1
          const pct = (v: number) => (100 * v).toFixed(1).padStart(5)
          rows.push(
            `${(zoneData.textureNames?.[ti] || '#' + ti).padEnd(12)} ${(t.format ?? '?').padEnd(9)} ` +
            `${ap.cls.padEnd(11)} clear ${pct(ap.clear)}%  partial ${pct(ap.partial)}%  opaque ${pct(ap.opaque)}%`)
        }
        rows.sort()
        console.log(
          `[ALPHAPROFILE] ${zoneData.textures.length} textures: ` +
          `${tally.solid} solid, ${tally.cutout} cutout, ${tally.translucent} translucent\n  ` +
          rows.join('\n  '))
      }

      // Every unreferenced prefab, in full. This is deliberately not filtered
      // by isSkyWeatherMesh: the point is to see what that filter catches and
      // what it misses, so it has to report the skipped ones too.
      const referenced = new Set(zoneData.instances.map(i => i.meshIndex))
      const census = zoneData.prefabs
        .map((pf, i) => {
          let minX = Infinity, minY = Infinity, minZ = Infinity
          let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
          for (let v = 0; v < pf.vertices.length; v += 3) {
            const x = pf.vertices[v], y = pf.vertices[v + 1], z = pf.vertices[v + 2]
            if (x < minX) minX = x; if (x > maxX) maxX = x
            if (y < minY) minY = y; if (y > maxY) maxY = y
            if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
          }
          const tex = zoneData.textures[pf.materialIndex]
          return {
            i,
            // Raw, with its internal spacing intact — the two-field split is
            // the entire lead and collapsing whitespace would destroy it.
            name: pf.textureName ?? '',
            mat: pf.materialIndex,
            texOk: !!tex,
            tw: tex ? tex.width : 0,
            th: tex ? tex.height : 0,
            blend: pf.blending,
            w: Math.round(maxX - minX),
            h: Math.round(maxY - minY),
            d: Math.round(maxZ - minZ),
            // Where it is parked, in raw prefab space. Two prefabs sharing a
            // centre are the same effect in two states; a dome centred on the
            // zone origin is scenery, one parked off to the side is stored.
            cx: Math.round((minX + maxX) / 2),
            cy: Math.round((minY + maxY) / 2),
            cz: Math.round((minZ + maxZ) / 2),
            verts: pf.vertices.length / 3,
            skip: isSkyWeatherMesh(pf),
          }
        })
        .filter(o => !referenced.has(o.i))
        .sort((a, b) => (b.w + b.d) - (a.w + a.d))
      console.log(
        `[ALPHAHIST] ` + JSON.stringify((() => {
          // Blending can only be as good as the alpha channel. If FFXI's
          // textures decode to mid-range alpha where they should be a hard
          // 0/255, every alpha-driven decision in the renderer is working from
          // wrong data — the standing suspicion in §5. Buckets are the share of
          // texels at each alpha level, over every texture in the zone.
          // Grouped by decode path, because the question is which one is
          // producing the mid-range alpha.
          const byFmt: Record<string, { tex: number; opaque: number; clear: number; mid: number; total: number; levels: Set<number> }> = {}
          for (const t of zoneData.textures) {
            const f = t.format ?? '?'
            const g = byFmt[f] ??= { tex: 0, opaque: 0, clear: 0, mid: 0, total: 0, levels: new Set() }
            g.tex++
            for (let i = 3; i < t.rgba.length; i += 4) {
              const a = t.rgba[i]
              if (a >= 250) g.opaque++
              else if (a <= 5) g.clear++
              else g.mid++
              g.total++
              if (g.levels.size < 40) g.levels.add(a)
            }
          }
          const out: Record<string, unknown> = {}
          for (const [f, g] of Object.entries(byFmt)) {
            const pct = (v: number) => g.total ? +(100 * v / g.total).toFixed(1) : 0
            out[f] = {
              tex: g.tex, opaque: pct(g.opaque), clear: pct(g.clear), mid: pct(g.mid),
              distinctAlpha: g.levels.size,
            }
          }

          // The spatial discriminator for 4b. A genuine cutout has *contiguous*
          // transparent regions; FFXI's data-mask alpha is scattered. Share
          // alone cannot tell them apart — five attempts proved that — but the
          // rate at which horizontal neighbours change class can.
          //
          //   clear      share of texels at alpha <= 16 (nibble 0)
          //   alt        share of adjacent horizontal pairs that straddle it
          //   altNorm    alt divided by 2p(1-p), the value random scatter would
          //              give at that share. ~1 means noise, well under 1 means
          //              contiguous blobs — a real cutout.
          const nameOf = new Map<number, string>()
          for (const p of zoneData.prefabs) {
            if (p.materialIndex >= 0 && !nameOf.has(p.materialIndex)) {
              nameOf.set(p.materialIndex, (p.textureName ?? '').trim())
            }
          }
          const rows: string[] = []
          for (let ti = 0; ti < zoneData.textures.length; ti++) {
            const t = zoneData.textures[ti]
            if ((t.format ?? '') !== 'dxt3') continue
            const w = t.width, h = t.height
            let clear = 0, pairs = 0, alt = 0
            for (let y = 0; y < h; y++) {
              for (let x = 0; x < w; x++) {
                const a = t.rgba[(y * w + x) * 4 + 3]
                const isClear = a <= 16
                if (isClear) clear++
                if (x + 1 < w) {
                  const b = t.rgba[(y * w + x + 1) * 4 + 3]
                  if (isClear !== (b <= 16)) alt++
                  pairs++
                }
              }
            }
            const n = w * h
            const p = clear / n
            if (p < 0.02 || p > 0.98) continue      // nothing to separate
            const altRate = pairs ? alt / pairs : 0
            const expected = 2 * p * (1 - p)
            rows.push(`${(nameOf.get(ti) ?? '#' + ti).padEnd(10)} ` +
              `clear ${(100 * p).toFixed(0).padStart(3)}%  ` +
              `alt ${(100 * altRate).toFixed(0).padStart(3)}%  ` +
              `altNorm ${(expected ? altRate / expected : 0).toFixed(2)}`)
          }
          rows.sort()
          console.log('[CUTOUT]\n  ' + rows.join('\n  '))

          // 4c. A mesh whose UVs run 0..6 is genuinely tiling and wants
          // RepeatWrapping. A mesh whose UVs span less than one tile but sit
          // *across* the 0..1 boundary — v from 0.13 to 1.13, say — is not
          // tiling at all: it is one tile that has slipped past the edge, and
          // repeat wraps the overhanging part back to the opposite side of the
          // sheet. On an atlas that lands in a different cell, which is what
          // "the wrong ground texture" looks like.
          //
          // Clamping was tried before and smeared cliff faces into streaks,
          // because it punished the genuinely-tiling meshes too. Span is what
          // separates the two cases.
          {
            let inside = 0, straddle = 0, tiling = 0
            const examples: string[] = []
            for (const p of zoneData.prefabs) {
              if (p.uvs.length < 2) continue
              let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity
              for (let i = 0; i < p.uvs.length; i += 2) {
                const u = p.uvs[i], v = p.uvs[i + 1]
                if (u < u0) u0 = u; if (u > u1) u1 = u
                if (v < v0) v0 = v; if (v > v1) v1 = v
              }
              const spanU = u1 - u0, spanV = v1 - v0
              if (spanU > 1.001 || spanV > 1.001) { tiling++; continue }
              if (u0 < -0.001 || v0 < -0.001 || u1 > 1.001 || v1 > 1.001) {
                straddle++
                if (examples.length < 10) {
                  examples.push(`${(p.textureName ?? '').trim().padEnd(18)} ` +
                    `u[${u0.toFixed(2)},${u1.toFixed(2)}] v[${v0.toFixed(2)},${v1.toFixed(2)}] ` +
                    `span ${spanU.toFixed(2)}x${spanV.toFixed(2)}`)
                }
              } else inside++
            }
            console.log(`[UVSTRADDLE] inside ${inside}  straddling ${straddle}  tiling ${tiling}` +
              (examples.length ? '\n  ' + examples.join('\n  ') : ''))
          }

          // The atlas test. If alpha marks unused sheet area rather than
          // opacity, then the rectangle a mesh's UVs actually sample should be
          // far cleaner than the sheet as a whole. Meshes that tile (UV span > 1)
          // sample everything and cannot answer the question, so they are
          // counted separately rather than averaged in.
          {
            const clearShareOf = (t: { width: number; height: number; rgba: Uint8Array },
              u0: number, v0: number, u1: number, v1: number) => {
              const x0 = Math.max(0, Math.floor(u0 * t.width))
              const x1 = Math.min(t.width, Math.ceil(u1 * t.width))
              const y0 = Math.max(0, Math.floor(v0 * t.height))
              const y1 = Math.min(t.height, Math.ceil(v1 * t.height))
              let clear = 0, n = 0
              for (let y = y0; y < y1; y++) {
                for (let x = x0; x < x1; x++) {
                  if (t.rgba[(y * t.width + x) * 4 + 3] <= 16) clear++
                  n++
                }
              }
              return n ? clear / n : -1
            }
            let tiling = 0
            const cmp: string[] = []
            let sumWhole = 0, sumSampled = 0, counted = 0
            for (let pi = 0; pi < zoneData.prefabs.length; pi++) {
              const p = zoneData.prefabs[pi]
              const t = zoneData.textures[p.materialIndex]
              if (!t || (t.format ?? '') !== 'dxt3' || p.uvs.length < 2) continue
              let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity
              for (let i = 0; i < p.uvs.length; i += 2) {
                const u = p.uvs[i], v = p.uvs[i + 1]
                if (u < u0) u0 = u; if (u > u1) u1 = u
                if (v < v0) v0 = v; if (v > v1) v1 = v
              }
              if (u1 - u0 > 1.001 || v1 - v0 > 1.001) { tiling++; continue }
              const whole = clearShareOf(t, 0, 0, 1, 1)
              const sampled = clearShareOf(t, Math.max(0, u0), Math.max(0, v0),
                Math.min(1, u1), Math.min(1, v1))
              if (whole < 0.02 || sampled < 0) continue
              sumWhole += whole; sumSampled += sampled; counted++
              if (cmp.length < 12) {
                cmp.push(`${(p.textureName ?? '').trim().padEnd(18)} ` +
                  `sheet ${(100 * whole).toFixed(0).padStart(3)}% clear -> ` +
                  `sampled ${(100 * sampled).toFixed(0).padStart(3)}%  ` +
                  `uv[${u0.toFixed(2)},${u1.toFixed(2)}]x[${v0.toFixed(2)},${v1.toFixed(2)}]`)
              }
            }
            console.log(`[UVALPHA] ${counted} non-tiling meshes on dxt3 (${tiling} tile and were skipped)  ` +
              `mean sheet clear ${(100 * sumWhole / Math.max(1, counted)).toFixed(1)}%  ` +
              `mean sampled clear ${(100 * sumSampled / Math.max(1, counted)).toFixed(1)}%\n  ` +
              cmp.join('\n  '))
          }
          return out
        })()) + ' ' +
        `[BLENDHIST] ` + JSON.stringify((() => {
          // What blend flags actually reach the screen. Unreferenced prefabs are
          // mostly parked at the origin and hidden, so the referenced set is the
          // one that matters for any change to blending.
          const ref = { total: 0 } as Record<string, number>
          const unref = { total: 0 } as Record<string, number>
          for (let i = 0; i < zoneData.prefabs.length; i++) {
            const p = zoneData.prefabs[i]
            const bucket = referenced.has(i) ? ref : unref
            const key = '0x' + (p.blending >>> 0).toString(16)
            bucket[key] = (bucket[key] ?? 0) + 1
            bucket.total++
          }
          return { referenced: ref, unreferenced: unref }
        })()) + ' ' +
        `[CENSUS] ${census.length} unreferenced of ${zoneData.prefabs.length} prefabs: ` +
        JSON.stringify(census)
      )
    }
    // Noesis needs a -ff11renderunref flag to show FFXI water, which suggests
    // water planes may sit in the file without the instance list referencing
    // them. We only build geometry from instances, so those would never render.
    {
      const referenced = new Set(zoneData.instances.map(i => i.meshIndex))
      // Size matters as much as the name here: sky and weather domes are
      // unreferenced prefabs that span the whole zone, and identifying them by
      // extent is more robust than collecting texture prefixes forever.
      const orphans = zoneData.prefabs
        .map((pf, i) => {
          let minX = Infinity, minY = Infinity, minZ = Infinity
          let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
          for (let v = 0; v < pf.vertices.length; v += 3) {
            const x = pf.vertices[v], y = pf.vertices[v + 1], z = pf.vertices[v + 2]
            if (x < minX) minX = x; if (x > maxX) maxX = x
            if (y < minY) minY = y; if (y > maxY) maxY = y
            if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
          }
          return {
            i,
            name: pf.textureName ?? '',
            blend: pf.blending,
            w: Math.round(maxX - minX),
            h: Math.round(maxY - minY),
            d: Math.round(maxZ - minZ),
            verts: pf.vertices.length / 3,
            skipped: isSkyWeatherMesh(pf),
          }
        })
        .filter(o => !referenced.has(o.i) && !o.skipped)
        .sort((a, b) => (b.w + b.d) - (a.w + a.d))
      console.log(
        `[ORPHANS] ${orphans.length} unreferenced and still drawn, largest first: ` +
        JSON.stringify(orphans.slice(0, 6))
      )
    }

    if (uvOverflowMeshes > 0) {
      console.log(`[ZoneViewer] ${uvOverflowMeshes} of ${zoneData.prefabs.length} meshes have UVs outside 0..1`)
    }
    if (vertexAlphaMeshes > 0) {
      console.log(`[ZoneViewer] ${vertexAlphaMeshes} meshes blend via vertex alpha`)
    }
    if (MAT_PROFILE >= 4) {
      console.log(`[MESHCUTOUT] ${meshCutouts} meshes alpha-tested by mode ${MAT_PROFILE}`)
    }
    if (unresolvedTextures > 0) {
      console.log(`[ZoneViewer] ${unresolvedTextures} prefabs had no usable texture → fallback[${fallbackTextureIndex}]`)
    }
    if (waterMaterials.length > 0) {
      console.log(`[ZoneViewer] ${waterMaterials.length} water surfaces: ${waterNames.join(', ')}`)
    }

    // Unreferenced prefabs. FFXI parks its water planes in the file without an
    // entry in the instance list, which is why Noesis needs -ff11renderunref to
    // show them and why they never appeared here. Their vertices are already in
    // world space, so they render at identity.
    {
      const referenced = new Set(zoneData.instances.map(i => i.meshIndex))
      const spawnTargets = new Set<number>()
      if (genSpawn) {
        for (const sp of zoneData.spawns ?? []) {
          if (drawsInWorld(sp)) for (const i of sp.prefabIndices) spawnTargets.add(i)
        }
      }
      // Effect meshes are built around their own centre and placed by their
      // generator. One that every generator puts somewhere other than the zone
      // origin is in the wrong place when drawn here: Riverne's warp glows,
      // Bastok's window lights and Al'Taieu's walls sat in a heap at 0,0,0 —
      // about 1,000 meshes in 60 of the first 112 zones, found by the weather
      // sweep, 2026-10-04. One whose generator stands at the origin (Dynamis'
      // entrance pieces) is where it belongs, and stays. ?keepgenunref=1 draws
      // them all, as before.
      const misplaced = new Set<number>()
      if (!KEEP_GEN_UNREF) {
        const users = new Map<number, boolean>()
        for (const sp of zoneData.spawns ?? []) {
          const away = Math.hypot(...sp.position) > 1 || sp.attach !== 0 || sp.followCamera
          for (const i of sp.prefabIndices) users.set(i, (users.get(i) ?? true) && away)
        }
        // Weather meshes keep their own rule (tagged and hidden until picked).
        for (const [i, away] of users) if (away && !prefabWeatherState.has(i)) misplaced.add(i)
      }
      let added = 0
      for (const [prefabIdx, geo] of geoMap) {
        if (SKIP_UNREFERENCED) continue
        if (referenced.has(prefabIdx)) continue
        if (spawnTargets.has(prefabIdx)) continue
        if (misplaced.has(prefabIdx)) continue
        if (zoneData.prefabs[prefabIdx]?.d3m || zoneData.prefabs[prefabIdx]?.celestial || zoneData.prefabs[prefabIdx]?.sprite) continue
        const mat = matMap.get(prefabIdx)
        if (!mat) continue
        const mesh = new THREE.InstancedMesh(geo, mat, 1)
        mesh.userData.textureName = zoneData.prefabs[prefabIdx]?.textureName ?? ''
        mesh.userData.matIdx = zoneData.prefabs[prefabIdx]?.materialIndex ?? -1
        // Drawn at the zone origin; the weather sweep checks these.
        mesh.userData.unrefPrefab = prefabIdx
        // Weather meshes start hidden. Nothing draws until a state is picked,
        // which keeps the default view exactly as it was.
        const state = prefabWeatherState.get(prefabIdx)
        if (state) {
          mesh.userData.weatherState = state
          mesh.visible = false
        }
        mesh.frustumCulled = false
        mesh.setMatrixAt(0, new THREE.Matrix4())
        mesh.instanceMatrix.needsUpdate = true
        instancedMeshes.push(mesh)
        if (!state) added++
      }
      if (added > 0) console.log(`[ZoneViewer] rendered ${added} unreferenced prefabs`)
    }

    // Generator-placed meshes (?genspawn=1). Each spawn draws its MMB at the
    // generator transform with the generator tint: 0x80 is identity, and an
    // alpha below 0x80 makes the layer translucent — which is where water gets
    // its transparency, not from the texture alpha that §5a showed the renderer
    // never reads. Opaque base layers write depth; translucent ones stack over
    // them without it, drawn later.
    //
    // Deliberately unlit and outside patchZoneShader: that patch assumes vertex
    // colours, and these sheets carry near-black ones that the tint replaces.
    // A shader that fails to compile drops its draws silently, which is how the
    // water shader hid for days. The cost is no fog on these meshes for now.
    const spawnAnims: SpawnAnim[] = []
    const zoneFxPick = zoneMeshPicker(zoneData)
    const waterDirs = waterFolders(zoneData)
    if (genSpawn) {
      let built = 0
      let startHidden = 0
      for (const sp of zoneData.spawns ?? []) {
        if (!drawsInWorld(sp)) {
          if (sp.tint[3] === 0) startHidden++
          continue
        }
        const matrix = spawnMatrix(sp)
        for (const prefabIdx of sp.prefabIndices) {
          const baseGeo = geoMap.get(prefabIdx)
          const prefab = zoneData.prefabs[prefabIdx]
          // A blank texture name draws colour only (see ParsedZoneMesh.untextured).
          const tex = prefab && !prefab.untextured ? zoneData.textures[prefab.materialIndex] : undefined
          if (!baseGeo || !prefab || (!tex && !prefab.untextured)) continue

          // FFXI multiplies three things in gamma space, each on its 0x80 =
          // identity scale: texture × vertex colour × generator tint. The first
          // pass dropped the vertex colour and applied the tint as a *linear*
          // multiplier, which drew Gustaberg's sea mid-navy where the game is
          // near-black charcoal — Ryan's in-game screenshot, 2026-09-27. The sea
          // meshes carry vertex colour ~84 (0.66 of identity) and a 48 tint
          // (0.375): about a quarter brightness in gamma terms.
          //
          // Multiplication survives gamma decoding — (ab)^γ = a^γ·b^γ — so each
          // factor is decoded to linear on its own and three multiplies them.
          // Vertex alpha is not gamma-encoded and is only rescaled. It matters:
          // each sea chunk pairs its main sheet with a 0x8000 fringe mesh whose
          // vertex alpha runs 0.35-0.59, which is how the sea edge fades out.
          const vCount = prefab.vertices.length / 3
          const colours = new Float32Array(vCount * 4)
          let minAlpha = 1
          for (let v = 0; v < vCount; v++) {
            for (let ch = 0; ch < 3; ch++) {
              // No clamp here: FFXI saturates after multiplying by the texel, so a
              // vertex colour above identity still brightens (kuluu ffxi_particle.wgsl).
              const c = (prefab.colors[v * 4 + ch] ?? 0.5) * 2
              colours[v * 4 + ch] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
            }
            const a = Math.min(1, (prefab.colors[v * 4 + 3] ?? 0.5) * 2)
            colours[v * 4 + 3] = a
            if (a < minAlpha) minAlpha = a
          }
          const geo = baseGeo.clone()
          geo.setAttribute('color', new THREE.Float32BufferAttribute(colours, 4))
          geometries.push(geo)
          // Effective alpha before the texel: tint x2 (MODULATE4X) x vertex alpha.
          const translucent = (sp.tint[3] / 128) * 2 * minAlpha < 0.99
          let map: THREE.DataTexture | null = null
          if (tex) {
            map = new THREE.DataTexture(new Uint8Array(tex.rgba), tex.width, tex.height, THREE.RGBAFormat)
            map.wrapS = THREE.RepeatWrapping
            map.wrapT = THREE.RepeatWrapping
            map.flipY = false
            map.colorSpace = THREE.SRGBColorSpace
            map.magFilter = THREE.LinearFilter
            map.minFilter = THREE.LinearMipmapLinearFilter
            map.generateMipmaps = true
            map.needsUpdate = true
            textures.push(map)
          }
          // The blend byte's low nibble: 8 adds, 1 or 2 subtracts, anything
          // else (0x44, or no byte at all) is an alpha blend. Bastok Markets'
          // rvcr (0x48, tint blue 248) is meant to add a blue cast; blended,
          // it painted the canals solid lavender (Ryan, 2026-10-10). No byte
          // stays an alpha blend here: the seas were judged against the game
          // that way. Every layer is sorted and none writes depth, as in game;
          // the tint is applied by the stage patch.
          const nib = sp.blend >= 0 ? sp.blend & 0x0f : 4
          const mat = new THREE.MeshBasicMaterial({
            map,
            vertexColors: true,
            transparent: true,
            depthWrite: false,
            side: THREE.DoubleSide,
            blending: nib === 8 ? THREE.AdditiveBlending : THREE.NormalBlending,
          })
          if (nib === 1 || nib === 2) setSubtractive(mat)
          // Bastok Markets' rvcr adds blue 248 over its canal; drawn as a glow
          // it turned the canal white. Water's untextured layers all darken.
          if (!map) untexturedTexel(mat, nib === 8 && !waterDirs.has(sp.dir) && !colourSheet(zoneData, prefabIdx))
          const tone = waterTone(sp.dir, prefab.textureName)
          const tint = tone === 1 ? sp.tint : [sp.tint[0] * tone, sp.tint[1] * tone, sp.tint[2] * tone, sp.tint[3]]
          // Render-state bit 0x0001: lit by the zone's light (see applySpawnStages).
          const tintUniform = applySpawnStages(mat, tint, (sp.renderState & 0x0001) !== 0, !!baseGeo.userData.rawNormals)
          materials.push(mat)
          const mesh = new THREE.InstancedMesh(geo, mat, 1)
          mesh.userData.textureName = prefab.textureName ?? ''
          mesh.userData.generator = sp.generator
          // Zone effects draws this one as a particle while it is on.
          if (zoneFxPick(sp)) mesh.userData.zoneFx = true
          mesh.frustumCulled = false
          // Drawn by GammaBlendPass when post-processing is on; see PostStack.
          mesh.layers.set(GAMMA_BLEND_LAYER)
          // All blended; this orders them. An untextured colour layer goes
          // under the textured sheets, so the water's texture shows on top.
          mesh.renderOrder = prefab.d3m ? 3 : translucent ? (map ? 2 : 1.5) : 1
          mesh.setMatrixAt(0, matrix)
          mesh.instanceMatrix.needsUpdate = true
          instancedMeshes.push(mesh)
          const animated = sp.life > 0 && !!(sp.curves.alpha || sp.curves.u || sp.curves.v)
          const tod = sp.todCurves ?? {}
          if (sp.uvScroll[0] || sp.uvScroll[1] || animated || Object.keys(tod).length) {
            spawnAnims.push({ tex: map, uv: sp.uvScroll, tint: tintUniform, life: sp.life, curves: sp.curves, base: tint, tone, tod })
          }
          // One line per drawn mesh, so a harness can find the prefab index to
          // isolate with ?pickprefab= — the chunk name a generator uses is not
          // the texture name ?pick= matches (Gustaberg's umi1 sea is not an umi
          // texture).
          console.log(`[GENSPAWN] ${sp.generator} -> ${sp.model} prefab ${prefabIdx} tex "${(prefab.textureName ?? '').trim()}" ` +
            `pos(${sp.position.map(v => v.toFixed(1)).join(',')}) scale(${sp.scale.map(v => v.toFixed(1)).join(',')}) ` +
            `tint(${sp.tint.join(',')}) uv(${sp.uvScroll.map(v => v.toFixed(4)).join(',')})` +
            (sp.life ? ` life ${sp.life}` : '') +
            (Object.keys(sp.curves).length ? ` curves[${Object.keys(sp.curves).join(',')}]` : ''))
          built++
        }
      }
      console.log(`[GENSPAWN] drew ${built} generator-placed meshes; ${startHidden} spawns start at alpha 0 and were left out`)
    }

    const disposeAll = () => {
      geometries.forEach(g => g.dispose())
      materials.forEach(m => {
        const withMap = m as THREE.MeshBasicMaterial
        if ('map' in m && withMap.map) withMap.map.dispose()
        m.dispose()
      })
      instancedMeshes.forEach(m => m.dispose())
    }

    if (weatherStates.size > 0) {
      console.log(`[WEATHER] ${weatherStates.size} states available: ` +
        JSON.stringify([...weatherStates].sort()))
    }

    // Only weather meshes move once built (WeatherFollow rides them on the
    // camera); every other zone and generator mesh keeps its matrix as built,
    // so three need not recompose it every frame — Outer Ra'Kaznar's ~800
    // generator meshes did (updateMatrixWorld, ~7% of the frame).
    for (const m of instancedMeshes) {
      if (m.userData.weatherState) continue
      m.updateMatrix()
      m.matrixAutoUpdate = false
    }

    return {
      instancedMeshes, waterMaterials, litMaterials, textures, spawnAnims,
      weatherStates: [...weatherStates].sort(),
      totalInstances: zoneData.instances.length, disposeAll,
    }
    // Rebuild materials when PCSS is toggled so they compile against the
    // shadow chunk that is actually installed.
  }, [zoneData, lit, scene.wireframe, shaderVariant, scene.zoneTransparency, scene.backFaces, genSpawn, zoneLight])

  /**
   * Anisotropy, applied to the zone's textures in place.
   *
   * It is a sampler parameter, so three only sends it to the GPU while
   * uploading — setting the field alone changes nothing on screen and
   * `needsUpdate` is what makes it take. That re-uploads the texture, which is
   * why this is an effect over the built textures rather than a memo
   * dependency: a rebuild costs seconds, this costs a few milliseconds.
   *
   * The value is clamped inside three to `capabilities.getMaxAnisotropy()`, so
   * there is no need to read the GPU limit here — which matters because this
   * component sits outside the Canvas and has no renderer to ask.
   */
  useEffect(() => {
    for (const texture of textures) {
      texture.anisotropy = scene.anisotropy
      texture.needsUpdate = true
    }
  }, [textures, scene.anisotropy])

  // Live material tweaks that do not require rebuilding geometry.
  useEffect(() => {
    for (const mat of litMaterials) {
      mat.roughness = lighting.roughness
      mat.metalness = lighting.metalness
      mat.needsUpdate = true
    }
  }, [litMaterials, lighting.roughness, lighting.metalness])

  // Scene -> Heat shimmer: a uniform, so no rebuild.
  useEffect(() => {
    hazeUniforms.uHazePx.value = HAZE_PX_OVERRIDE ?? scene.hazeStrength
    if (CENSUS) (window as unknown as { __haze?: typeof hazeUniforms }).__haze = hazeUniforms
    if (CENSUS) (window as unknown as { __ffxiLight?: typeof ffxiLight }).__ffxiLight = ffxiLight
  }, [scene.hazeStrength])

  // Lamp light follows Scene -> Zone effects: a uniform, so no rebuild.
  useEffect(() => {
    // Diagnostic ?nolamps=1: the effects without their light.
    const off = new URLSearchParams(window.location.search).has('nolamps')
    zoneLamps.uLampOn.value = scene.zoneEffects && !scene.mapView && !off ? 1 : 0
  }, [scene.zoneEffects, scene.mapView])

  // Generator water's static copies of the mesh effects Zone effects draws.
  useEffect(() => {
    const fx = scene.zoneEffects && !scene.mapView
    for (const m of instancedMeshes) if (m.userData.zoneFx) m.visible = !fx
  }, [instancedMeshes, scene.zoneEffects, scene.mapView])

  // Doors a cutscene has open: hidden until it closes them (how the game
  // moves each door isn't known yet; Ryan chose hiding, 2026-11-09).
  const openDoors = cutscene.openDoors
  useEffect(() => {
    const gone = new THREE.Matrix4().makeScale(0, 0, 0)
    for (const m of instancedMeshes) {
      const doors = m.userData.doors as (string | undefined)[] | undefined
      if (!doors) continue
      const placed = m.userData.placed as THREE.Matrix4[]
      doors.forEach((d, i) => m.setMatrixAt(i, d && openDoors.has(d) ? gone : placed[i]))
      m.instanceMatrix.needsUpdate = true
    }
  }, [instancedMeshes, openDoors])

  // Exactly one weather state is visible at a time, switched by a per-mesh flag
  // so changing it costs nothing. Meshes with no weatherState tag are ordinary
  // zone geometry and are left alone.
  useEffect(() => {
    for (const mesh of instancedMeshes) {
      const state = mesh.userData.weatherState as string | undefined
      if (!state) continue
      // Zone weather draws the sky from the generators (SkyLayers); these
      // unplaced weather meshes would double up with it.
      mesh.visible = !zoneLight && state === scene.weatherState
    }
  }, [instancedMeshes, scene.weatherState, zoneLight])

  // Report which states this zone actually carries, so the panel can list them.
  // With Zone weather on, the list is the states the zone has records for —
  // mesh groups such as 'star' or 'effect' are not weather and would silently
  // fall back to clear skies, which read as 'several states look the same'.
  const envStates = useMemo(
    () => [...new Set((zoneData.environment ?? []).map(r => r.state))].sort(),
    [zoneData],
  )
  const offeredStates = scene.zoneWeather && envStates.length ? envStates : weatherStates
  useEffect(() => {
    onWeatherStates?.(offeredStates)
  }, [offeredStates, onWeatherStates])

  // Shadow casting is a per-mesh flag, toggled without a rebuild.
  useEffect(() => {
    for (const mesh of instancedMeshes) {
      mesh.castShadow = shadowsActive
      mesh.receiveShadow = shadowsActive
    }
  }, [instancedMeshes, shadowsActive])

  // Built once per zone: converts collision to world space and builds its BVH.
  // Costs a few hundred ms on a large zone, so it must not be inside a memo
  // that re-runs on settings changes.
  const collisionWorld = useMemo(() => {
    if (!zoneData.collision) return null
    const t0 = performance.now()
    const built = new CollisionWorld(zoneData.collision)
    console.log(`[Collision] BVH built in ${Math.round(performance.now() - t0)}ms`)
    return built
  }, [zoneData.collision])

  useEffect(() => {
    return () => { collisionWorld?.dispose() }
  }, [collisionWorld])

  // ?walkdebug=1 exposes the collision world so harnesses can probe it directly,
  // rather than trying to steer the player into a wall by luck.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('walkdebug') !== '1') return
    ;(window as unknown as { __collision?: CollisionWorld | null }).__collision = collisionWorld
  }, [collisionWorld])

  const { center, size, camPos, farPlane } = useMemo(() => {
    const bbox = new THREE.Box3()
    if (PICK || PICK_PREFAB.size > 0) {
      // Isolation mode frames the picked geometry instead of the zone. The
      // bounds are otherwise built from the instance list, and everything worth
      // picking — every weather dome and effect — is unreferenced, so the
      // camera framed the whole empty zone and the subject sat off-screen.
      //
      // Prefab vertices are only in world space for the *unreferenced* prefabs,
      // which draw at identity. A referenced prefab is drawn once per MZB
      // instance, through `inst.transform`, and framing its raw vertices aims
      // the camera at wherever the untransformed copy would sit — usually empty
      // space. That is why ?pick=ron_kab0 rendered a blank viewport while
      // reporting perfectly sensible bounds: 56 meshes were drawn, none of them
      // anywhere near where the camera was looking.
      //
      // Bounds come from the eight corners of each prefab through each of its
      // instance matrices, which is exact for a box and avoids walking every
      // vertex of every copy.
      const picked: number[] = []
      for (let i = 0; i < zoneData.prefabs.length; i++) {
        const hit = PICK_PREFAB.size > 0
          ? PICK_PREFAB.has(i)
          : (zoneData.prefabs[i].textureName ?? '').toLowerCase().includes(PICK)
        if (hit) picked.push(i)
      }
      const pickedSet = new Set(picked)
      const localBox = new Map<number, THREE.Box3>()
      for (const i of picked) {
        const p = zoneData.prefabs[i]
        const box = new THREE.Box3()
        for (let v = 0; v + 2 < p.vertices.length; v += 3) {
          box.expandByPoint(new THREE.Vector3(p.vertices[v], p.vertices[v + 1], p.vertices[v + 2]))
        }
        localBox.set(i, box)
      }
      // The same Y/Z flip the zone group applies, after placement.
      const addFlipped = (v: THREE.Vector3) =>
        bbox.expandByPoint(new THREE.Vector3(v.x, -v.y, -v.z))
      const corners = (box: THREE.Box3) => [
        new THREE.Vector3(box.min.x, box.min.y, box.min.z),
        new THREE.Vector3(box.min.x, box.min.y, box.max.z),
        new THREE.Vector3(box.min.x, box.max.y, box.min.z),
        new THREE.Vector3(box.min.x, box.max.y, box.max.z),
        new THREE.Vector3(box.max.x, box.min.y, box.min.z),
        new THREE.Vector3(box.max.x, box.min.y, box.max.z),
        new THREE.Vector3(box.max.x, box.max.y, box.min.z),
        new THREE.Vector3(box.max.x, box.max.y, box.max.z),
      ]
      let placed = 0
      const instanced = new Set<number>()
      const hits = zoneData.instances.filter(i => pickedSet.has(i.meshIndex))
      // ?pickinst=N frames one placement. Out-of-range wraps, so a harness can
      // walk them without knowing the count in advance.
      const chosen = PICK_INST >= 0 && hits.length
        ? [hits[PICK_INST % hits.length]]
        : hits
      for (const inst of chosen) {
        const box = localBox.get(inst.meshIndex)
        if (!box || box.isEmpty()) continue
        const m = new THREE.Matrix4().fromArray(inst.transform)
        for (const c of corners(box)) addFlipped(c.applyMatrix4(m))
        instanced.add(inst.meshIndex)
        placed++
      }
      // Unreferenced picks draw at identity, so their own vertices are already
      // in place. This is the weather and effect case the switch was built for.
      // Only prefabs with no placement at all draw at identity. Keying this on
      // the ones actually framed would drag every other placed prefab back in
      // whenever ?pickinst= narrows to one.
      const hasInstance = new Set(hits.map(i => i.meshIndex))
      let generatorPlaced = 0
      if (GEN_SPAWN) {
        for (const sp of zoneData.spawns ?? []) {
          if (!drawsInWorld(sp)) continue
          const m = spawnMatrix(sp)
          for (const i of sp.prefabIndices) {
            if (!pickedSet.has(i)) continue
            const box = localBox.get(i)
            if (!box || box.isEmpty()) continue
            for (const c of corners(box)) addFlipped(c.applyMatrix4(m))
            hasInstance.add(i)
            generatorPlaced++
          }
        }
      }
      let identity = 0
      for (const i of picked) {
        if (hasInstance.has(i)) continue
        const box = localBox.get(i)
        if (!box || box.isEmpty()) continue
        for (const c of corners(box)) addFlipped(c)
        identity++
      }
      console.log(`[PICK] "${PICK}" matched ${picked.length} prefabs: ` +
        `${placed} instance placements` +
        (PICK_INST >= 0 ? ` (instance ${PICK_INST % Math.max(1, hits.length)} of ${hits.length})` : '') +
        `, ${generatorPlaced} generator-placed, ${identity} drawn at identity`)
    }
    if (PICK || PICK_PREFAB.size > 0) {
      console.log(`[PICK] "${PICK}" bounds ${bbox.isEmpty() ? 'EMPTY — falling back to zone' :
        `min(${bbox.min.x.toFixed(1)},${bbox.min.y.toFixed(1)},${bbox.min.z.toFixed(1)}) ` +
        `max(${bbox.max.x.toFixed(1)},${bbox.max.y.toFixed(1)},${bbox.max.z.toFixed(1)})`}`)
    }
    if (bbox.isEmpty()) {
      for (const inst of zoneData.instances) {
        const prefab = zoneData.prefabs[inst.meshIndex]
        if (!prefab) continue
        // Placements parked far outside the zone, which the game never shows:
        // Ceizak Battlegrounds keeps three trees 9.9 million units out, which
        // made its far plane 60 million, wrecked depth precision and drew the
        // zone as black slabs. Zones span a few thousand units. Found by the
        // weather sweep, 2026-10-04.
        if (Math.max(Math.abs(inst.transform[12]), Math.abs(inst.transform[13]), Math.abs(inst.transform[14])) > 100000) continue
        bbox.expandByPoint(new THREE.Vector3(inst.transform[12], -inst.transform[13], -inst.transform[14]))
      }
    }
    const center = new THREE.Vector3()
    const sizeVec = new THREE.Vector3()
    bbox.getCenter(center)
    bbox.getSize(sizeVec)
    const diagonalSize = Math.sqrt(sizeVec.x ** 2 + sizeVec.y ** 2 + sizeVec.z ** 2) || 100

    const verticalSize = sizeVec.y || 100
    zoneUniforms.current.fogHeightBase.value = center.y - verticalSize * 0.3
    zoneUniforms.current.fogHeightRange.value = verticalSize * 0.7

    // Isolation mode looks down the *thinnest* axis. Most of this geometry is a
    // flat card — the Misareaux rainbow measures 0 units across X — so the
    // default view from +Z catches it exactly edge-on and renders a scene that
    // looks empty but is not. Viewing along the degenerate axis is the only
    // angle that shows a card at all.
    let camPos: [number, number, number] = [
      center.x, center.y + diagonalSize * 0.15, center.z + diagonalSize * 0.4,
    ]
    if (PICK || PICK_PREFAB.size > 0) {
      // One placement is often only a few units across, where the 0.9 factor and
      // the near plane leave it a dot. Frame it tighter.
      const dist = Math.max(diagonalSize * (PICK_INST >= 0 ? 0.7 : 0.9), 3)
      // `pickaxis` overrides the thin-axis guess. A stack of rings reads as a
      // flat annulus from above and as a funnel from the side, so which axis
      // you look down decides what the thing appears to be.
      const forced = typeof window !== 'undefined'
        ? new URLSearchParams(window.location.search).get('pickaxis')
        : null
      const thin = Math.min(sizeVec.x, sizeVec.y, sizeVec.z)
      const axis = forced ?? (thin === sizeVec.x ? 'x' : thin === sizeVec.z ? 'z' : 'y')
      if (axis === 'x') camPos = [center.x + dist, center.y, center.z]
      else if (axis === 'z') camPos = [center.x, center.y, center.z + dist]
      else camPos = [center.x, center.y + dist, center.z]
      console.log(`[PICK] camera ${camPos.map(n => n.toFixed(1)).join(',')} ` +
        `looking at ${center.toArray().map(n => n.toFixed(1)).join(',')} size ${diagonalSize.toFixed(1)}`)
    }

    // Diagnostic: ?campos=x,y,z (world units) puts the camera at a known spot,
    // with ?yaw=&pitch= to aim it — for matching an in-game screenshot's view.
    const forcedPos = typeof window !== 'undefined'
      ? (new URLSearchParams(window.location.search).get('campos') ?? '').split(',').filter(t => t.trim() !== '').map(Number)
      : []
    if (forcedPos.length === 3 && forcedPos.every(Number.isFinite)) {
      camPos = forcedPos as [number, number, number]
    }
    // Diagnostic (?census=1): the default framing, for the weather sweep.
    if (CENSUS) {
      (window as unknown as { __view?: unknown }).__view = { center: center.toArray(), size: diagonalSize, camPos }
    }

    return { center, size: diagonalSize, camPos, farPlane: Math.max(10000, diagonalSize * 3) }
  }, [zoneData])

  useEffect(() => () => { disposeAll() }, [disposeAll])

  // Export glTF (lib/zoneExport) takes the meshes as drawn.
  useEffect(() => {
    setZoneMeshes(instancedMeshes)
    return () => setZoneMeshes([])
  }, [instancedMeshes])

  // Diagnostic: ?gotowater=1 parks the camera beside the first water surface.
  // Real water planes are unreferenced prefabs carrying blend 0x2000, so the
  // centroid of their own vertices is the target — they have no instances.
  const waterFocus = useMemo(() => {
    if (typeof window === 'undefined') return null
    if (!new URLSearchParams(window.location.search).has('gotowater')) return null
    const referenced = new Set(zoneData.instances.map(i => i.meshIndex))
    for (let i = 0; i < zoneData.prefabs.length; i++) {
      const p = zoneData.prefabs[i]
      if (referenced.has(i) || (p.blending & 0x2000) === 0) continue
      const v = p.vertices
      if (v.length < 3) continue
      // First vertex rather than the centroid: one prefab can hold several
      // disjoint river segments, whose centroid lands on dry land between them.
      // Same world conversion the zone group applies: Y and Z are flipped.
      return new THREE.Vector3(v[0], -v[1], -v[2])
    }
    for (const inst of zoneData.instances) {
      const prefab = zoneData.prefabs[inst.meshIndex]
      if (!prefab || !isWaterMesh(prefab)) continue
      return new THREE.Vector3(inst.transform[12], -inst.transform[13], -inst.transform[14])
    }
    return null
  }, [zoneData])

  if (zoneData.prefabs.length === 0 || zoneData.instances.length === 0) return null

  /*
   * Map view suppresses fog rather than zeroing the setting.
   *
   * Distance fog defeats the point of an orthographic capture: the projection
   * is there to make everything true to plan, and fog then shades the result by
   * distance from the camera, so the far edge of a zone reads darker than the
   * near edge on what should be a flat, evenly-lit plate.
   *
   * Overriding here rather than writing 0 into `scene.fogDensity` means the
   * value survives — turn map view off and the fog you had is back, with no
   * save-and-restore bookkeeping to get wrong.
   */
  const effectiveFog = scene.mapView ? 0 : scene.fogDensity

  const cx = center.x, cy = center.y, cz = center.z

  return (
    <Canvas
      camera={{ position: camPos, fov: 60, near: 1, far: farPlane }}
      // Depth of field reads the depth buffer, and postprocessing cannot
      // interpret a logarithmic one — every pixel comes back at the same
      // apparent depth, so the whole frame blurs no matter where you focus.
      // Standard depth costs some precision on huge zones, so it is only used
      // while depth of field is switched on.
      key={`canvas-${needsLinearDepth ? 'standard-depth' : 'log-depth'}`}
      gl={{
        antialias: false,
        logarithmicDepthBuffer: !needsLinearDepth && !PERF_DIAG.has('nologdepth'),
        toneMappingExposure: post.exposure,
        // Keeps the rendered frame readable after the draw call so the
        // screenshot button can pull a PNG straight off the canvas.
        preserveDrawingBuffer: !PERF_DIAG.has('nopreserve'),
      }}
      // Interface -> Render resolution scales the screen's own pixel ratio;
      // ?dpr=<n> sets the ratio outright for tests.
      dpr={PERF_DIAG.get('dpr') ? Number(PERF_DIAG.get('dpr')) : window.devicePixelRatio * renderScale}
      shadows={shadowsActive}
      className="viewer-canvas"
    >
      <CameraPersistence store={cameraPose} />
      <RendererSettings post={post} shadows={shadowsActive} />
      <RenderTuning />
      <FrameCap />
      <SkyAnimator skyMaterial={skyMaterial} timeOfDayRef={timeOfDayRef} exposure={post.exposure} zoneWeather={zoneLight} />
      {zoneLight && (
        <SkyLayers
          zone={zoneData} state={zoneSkyRecords[0].state} timeOfDayRef={timeOfDayRef} radius={farPlane * 0.9}
          gameSunMoon={scene.gameSunMoon} moonFrame={moonFrameFor(scene.moonPhase)}
        />
      )}
      {zoneLight && <WeatherParticles zone={zoneData} state={zoneSkyRecords[0].state} />}
      {scene.zoneEffects && !scene.mapView && <ZoneEffects zone={zoneData} range={scene.effectRange} />}
      {zoneLight && scene.gameSunMoon && (
        <LensFlare zone={zoneData} state={zoneSkyRecords[0].state} timeOfDayRef={timeOfDayRef} collision={collisionWorld} />
      )}
      {zoneLight && (
        <ZoneWeatherAnimator
          material={zoneSkyMaterial} records={zoneSkyRecords} timeOfDayRef={timeOfDayRef} fog={!scene.mapView}
          fogScale={scene.weatherFogScale}
        />
      )}
      {spawnAnims.length > 0 && <SpawnAnimator anims={spawnAnims} timeOfDayRef={timeOfDayRef} />}
      {waterMaterials.length > 0 && (
        <WaterAnimator materials={waterMaterials} vertexTint={scene.waterTint} />
      )}

      <SkyEnvironment
        skyMaterial={skyMaterial}
        timeOfDay={scene.timeOfDay}
        // The image light comes from the viewer's own sky, which zone weather
        // replaces, so it would light a storm like a clear noon.
        enabled={lit && lighting.skyIBL && !zoneLight}
        intensity={lighting.iblIntensity}
      />

      <SunLight
        lighting={lighting} timeOfDay={scene.timeOfDay} waterMaterials={waterMaterials}
        weather={zoneLight ? zoneSkyRecords : undefined}
      />

      {gameSunActive && (
        <GameSun
          intensity={lighting.gameSunIntensity}
          ambient={lighting.gameAmbient}
          timeOfDay={scene.timeOfDay}
        />
      )}

      {/* Point lights only affect lit materials — the unlit ones ignore them. */}
      {lit && <PointLights settings={pointLights} selectedId={selectedLightId} />}
      {lit && scene.zoneEffects && !scene.mapView && !NO_LAMP_LIGHTS && <LampLights zone={zoneData} brightness={scene.lampBrightness} count={scene.lampCount} shadows={lampShadowsOn ? scene.lampShadows : 0} />}
      <WeatherFollow meshes={instancedMeshes} enabled={scene.weatherFollowsCamera} cameraMode={scene.cameraMode} />
      {lit && onPlaceLight && (
        <LightPlacer meshes={instancedMeshes} active={placingLight} onPlace={onPlaceLight} />
      )}

      {scene.showSky && effectiveFog > 0 ? (
        <>
          <SkyDome size={farPlane * 0.9} material={domeMaterial ?? skyMaterial} />
          {!zoneLight && <FogController size={size} density={effectiveFog} />}
        </>
      ) : scene.showSky ? (
        <SkyDome size={farPlane * 0.9} material={domeMaterial ?? skyMaterial} />
      ) : (
        <BackgroundUpdater
          timeOfDayRef={timeOfDayRef}
          color={scene.backgroundColor}
          followTime={scene.backgroundFollowsTime}
        />
      )}

      {/* A deep-linked orientation takes over from the controls, which would
          otherwise re-aim the camera on their next update. */}
      {scene.mapView ? (
        // Map view owns the camera outright — no controls, or they would
        // re-aim it and the projection would stop being a plan view.
        <MapCamera
          center={center}
          extent={size}
          zoom={scene.mapZoom}
          rotationDeg={scene.mapRotation}
          far={farPlane}
          fixedUnits={scene.mapFixedScale ? scene.mapUnits : undefined}
          onScale={onMapScale}
        />
      ) : cameraPath.playing || cutscene.request ? null : hasCameraOverride && handover === 0 ? (
        <CameraOrientation />
      ) : scene.cameraMode === 'orbit' ? (
        <SmartOrbitControls key={handover} size={size} lookAt={(PICK || PICK_PREFAB.size > 0) && handover === 0 ? center : undefined} world={collisionWorld} center={center} />
      ) : scene.cameraMode === 'walk' ? (
        <WalkCamera world={collisionWorld} center={center} size={size} scene={scene} body={walkBody} />
      ) : (
        <FlyCamera key={handover} center={center} size={size} onSpeedChange={onFlySpeedChange} keepPose={handover > 0} />
      )}
      {!scene.mapView && <CameraPathPlayer name={zoneName} />}
      {!scene.mapView && <CutscenePlayer zoneId={npcZone?.id ?? null} world={collisionWorld ?? null} />}

      {waterFocus && <CameraGoTo target={waterFocus} />}
      {CENSUS && <ProbeHook meshes={instancedMeshes} zoneData={zoneData} />}
      {onInspectResult && (
        <SurfaceInspector
          meshes={instancedMeshes}
          zoneData={zoneData}
          active={inspecting}
          onResult={onInspectResult}
        />
      )}

      {/* FFXI stores Y inverted — the PI rotation puts the zone the right way up.
          Frozen once placed: recomputed each frame it forced every zone mesh
          under it to recompute its world matrix too (~7% of a busy frame). */}
      <group rotation={[Math.PI, 0, 0]} ref={freezeMatrix}>
        {instancedMeshes.map((mesh, i) => (
          <primitive key={i} object={mesh} />
        ))}
      </group>

      {character && cutscene.request && <CutsceneAvatar character={character} moves={characterMoves} root={npcZone?.root ?? null} />}
      {character && scene.cameraMode === 'walk' && !cutscene.request && (
        <Avatar
          character={character}
          body={walkBody}
          playing
          speed={1}
          motion={characterMotion}
          moves={characterMoves}
          footsteps={footsteps}
          blink={walkFace.blink}
        />
      )}
      {(scene.npcs || scene.monsters) && !scene.mapView && npcZone && (
        <NpcStations
          root={npcZone.root} zoneId={npcZone.id} world={collisionWorld}
          npcs={scene.npcs}
          monsters={scene.monsters ? { hour: scene.timeOfDay } : null}
          effectRange={scene.zoneEffects ? scene.effectRange : null}
        />
      )}
      {/* A cutscene's zone effects play with zone effects off, too: they only run when the scene starts them. */}
      {(scene.zoneEffects || !!cutscene.request) && !scene.mapView && <TriggeredEffects zone={zoneData} range={scene.effectRange} />}
      {footsteps && !character && <FootstepCadence body={walkBody} footsteps={footsteps} />}
      {!scene.mapView && soundVolume > 0 && <AmbientSoundPlayer zone={zoneData} volume={soundVolume} />}

      {/* Already world space — deliberately outside the rotated group. */}
      {scene.showCollision && <CollisionOverlay world={collisionWorld} />}

      {/* Zone effects draw on the gamma layer too: without them here, they showed
          only when Generator water or Zone weather happened to switch it on. */}
      {/* The generator layer's pass must run whenever TriggeredEffects is mounted (a cutscene's effects too), or they draw to nothing. */}
      <PostStack post={post} generatorLayer={genSpawn || zoneLight || ((scene.zoneEffects || !!cutscene.request) && !scene.mapView)} />
    </Canvas>
  )
}
