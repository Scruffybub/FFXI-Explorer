/**
 * Render settings for the zone viewer.
 *
 * FFXI baked all of its lighting into per-vertex colours back in 2002, so the
 * game's own look is "unlit": no light sources, just painted-on shading. The
 * viewer keeps that as the default, and can switch to a physically lit mode
 * that uses the per-vertex normals stored in the DAT files.
 */

/** What the surface inspector reports for a clicked mesh. */
export interface SurfaceInfo {
  empty?: boolean
  textureName?: string
  materialIndex?: number
  materialType?: string
  hasMap?: boolean
  blending?: string
  classifiedAsWater?: boolean
  texture?: {
    size: string
    avg: string
    avgAlpha: number
    pctOpaque: number
    pctTransparent: number
  } | null
  uvRange?: string | null
  vertexColour?: string | null
  distance?: number
  vertexCount?: number
}

export type LightingMode = 'baked' | 'lit'

export type ToneMappingMode = 'none' | 'linear' | 'reinhard' | 'cineon' | 'aces' | 'agx' | 'neutral'

export interface LightingSettings {
  mode: LightingMode

  /**
   * How much of FFXI's baked vertex colour survives in lit mode.
   * 1 = keep it all (rich, but shadows read twice), 0 = pure dynamic light.
   * Around 0.35 usually keeps the art's character without muddying new shadows.
   */
  bakedInfluence: number

  /**
   * Original mode's light rig: the game's own fixed-function model. FFXI's
   * DX8 pipeline lit zone vertices with one directional sun plus ambient,
   * using the normals stored in the DATs — the baked vertex colours are
   * multiplied on top. This is the terrain shading visible in-game.
   */
  gameSun: boolean
  gameSunIntensity: number
  gameAmbient: number

  sunIntensity: number
  sunColor: string
  /** Tie the sun's position to the time-of-day slider instead of the manual angles. */
  sunFollowsTimeOfDay: boolean
  sunAzimuth: number
  sunElevation: number

  ambientIntensity: number
  skyColor: string
  groundColor: string

  roughness: number
  metalness: number

  /**
   * Light the scene with the procedural sky itself, so surfaces pick up colour
   * from the direction they face instead of a flat two-tone ambient term.
   */
  skyIBL: boolean
  iblIntensity: number

  /** Contact-hardening shadows: sharp where objects meet, softer further away. */
  softShadows: boolean
  softShadowSize: number
  softShadowSamples: number

  shadows: boolean
  shadowMapSize: number
  /** World-space radius the shadow camera covers. Smaller = sharper shadows. */
  shadowRadius: number
  shadowBias: number
  shadowNormalBias: number
  /** Soften shadow edges (only affects the VSM/PCF-soft shadow map types). */
  shadowSoftness: number
}

/**
 * A user-placed point light. FFXI's zone files carry no light data at all, so
 * these are placed by hand — click a surface in the view to drop one where a
 * torch or brazier sits.
 */
export interface PointLightSpec {
  id: number
  position: [number, number, number]
  color: string
  intensity: number
  /** Falloff radius in world units. 0 means no limit. */
  distance: number
  decay: number
  castShadow: boolean
  /** Gentle flicker, for torches and braziers. 0 = steady. */
  flicker: number
}

export interface PointLightSettings {
  lights: PointLightSpec[]
  /** Point light that follows the camera — handy for exploring dark interiors. */
  headlamp: boolean
  headlampIntensity: number
  headlampColor: string
  headlampDistance: number
  /** Show a small marker at each light so it can be found and selected. */
  showGizmos: boolean
}

export const DEFAULT_POINT_LIGHTS: PointLightSettings = {
  lights: [],
  headlamp: false,
  headlampIntensity: 12,
  headlampColor: '#ffe9c4',
  headlampDistance: 140,
  showGizmos: true,
}

/** Sensible starting values for a newly placed light. */
export const NEW_POINT_LIGHT: Omit<PointLightSpec, 'id' | 'position'> = {
  color: '#ffb257',
  intensity: 30,
  distance: 90,
  decay: 1.6,
  castShadow: false,
  flicker: 0.25,
}

export interface PostSettings {
  enabled: boolean
  toneMapping: ToneMappingMode
  exposure: number

  smaa: boolean

  ao: boolean
  aoIntensity: number
  aoRadius: number
  /**
   * N8AO's sample budget: standard is its default ('medium', 16 samples);
   * fast is its 'performance' level (8), for built-in graphics, where AO is
   * the costliest effect (West Ronfaure on an Intel Arc: 103 fps with it, 133
   * without, 2026-10-23).
   */
  aoQuality: 'standard' | 'fast'

  bloom: boolean
  bloomIntensity: number
  bloomThreshold: number

  colorGrade: boolean
  saturation: number
  contrast: number
  brightness: number

  vignette: boolean
  vignetteDarkness: number

  depthOfField: boolean
  /** Focus on whatever sits at the centre of the view. */
  dofAutofocus: boolean
  /** Distance to the focal plane, in world units. Used when autofocus is off. */
  dofFocusDistance: number
  /** How quickly things fall out of focus either side of that plane. */
  dofFocalLength: number
  dofBokehScale: number
}

/**
 * Zone music. Kept out of SceneSettings on purpose: presets apply over
 * DEFAULT_SCENE, so a preset click would otherwise stop the music or reset the
 * volume as a side effect of changing the lighting.
 */
export interface MusicSettings {
  enabled: boolean
  /** 0..1, applied to the output gain. */
  volume: number
  /** The zone's ambient sounds (lib/ambientSounds): waterfalls, rivers, birds. */
  sounds: boolean
  soundsVolume: number
}

export const DEFAULT_MUSIC: MusicSettings = {
  // Off by default. A viewer that starts playing audio the moment it opens a
  // zone is startling, and 151 of 298 zones are silent anyway.
  enabled: false,
  volume: 0.5,
  sounds: false,
  soundsVolume: 0.6,
}

export interface SceneSettings {
  timeOfDay: number
  fogDensity: number
  cameraMode: 'orbit' | 'fly' | 'walk'
  showSky: boolean
  /** Backdrop colour used when the sky dome is off. */
  backgroundColor: string
  /** Tint that backdrop by time of day instead of holding the picked colour. */
  backgroundFollowsTime: boolean

  /** Camera height above the ground you are standing on, in world units. */
  walkEyeHeight: number
  /** Horizontal walking speed, world units per second. */
  walkSpeed: number
  /** Speed multiplier while the run key is held. */
  walkRunMultiplier: number
  /** Ledges up to this height are climbed without a jump. */
  walkStepHeight: number
  /** Steepest ground you can stand on, degrees from horizontal. */
  walkSlopeLimit: number
  /** Detach from the ground and move freely, ignoring collision. */
  walkNoclip: boolean
  /** Show the character from behind instead of through its eyes. */
  walkThirdPerson: boolean
  /** How far behind the character the third-person camera sits. */
  walkCameraDistance: number
  /** How far above the head it sits. */
  walkCameraHeight: number
  /** How much of FFXI's baked vertex colour tints water surfaces. */
  waterTint: number
  wireframe: boolean
  /** Draw the MZB collision mesh over the zone — what walking actually stands on. */
  showCollision: boolean

  /**
   * Which weather state to draw, as the raw first column of the texture string
   * ("clod", "thdr", "suny"…), or '' for none.
   *
   * FFXI parks one set of geometry per weather state in the zone file and never
   * places any of it — no MZB instance names these blocks, so the client picks
   * a state at runtime. Drawing them all at once is what the old showWeather
   * toggle did and why it looked like nonsense. Exactly one state at a time is
   * the whole idea.
   */
  weatherState: string

  /**
   * Move the weather geometry with the camera instead of leaving it at the
   * zone origin.
   *
   * **This part is our invention.** FFXI ships no placement for these meshes,
   * so something has to decide where they go. Centring on the viewer is the
   * reading the sizes support: the domes are ~241 units across while Misareaux
   * Coast spans ~1400, and left at the origin a dome is a small patch lying on
   * the terrain — which is exactly what the first weather investigation saw and
   * described as a yellow checkered patch. At 241 units centred on the viewer
   * it covers the sky out to about FFXI's draw distance, which is what a
   * weather dome is for.
   */
  weatherFollowsCamera: boolean

  /**
   * Top-down orthographic view, for capturing a zone as a flat map.
   *
   * A perspective camera splays walls outward from the centre of frame, so a
   * bird's-eye screenshot cannot be used as a map — only the very centre is
   * true. An orthographic projection has no vanishing point at all: parallel
   * lines stay parallel and everything is drawn at true relative size, which is
   * what makes the capture usable as a plan.
   */
  /**
   * Draw the water FFXI places with generator chunks — seas and river sheets,
   * tinted and scrolling. The meshes were always in the zone files; nothing
   * read the generators that position and scale them. Beta: off by default
   * until it has been checked against the game. Same as `?genspawn=1`.
   */
  generatorWater: boolean

  /**
   * Weather from the zone's own environment records (block 0x2F): the game's
   * sky gradient, its terrain and water lighting (ambient, sun and moon, in
   * its own vertex-lighting maths) and its fog, for the chosen weather state
   * and time of day, blended between the hourly records as the game does.
   * In Dynamic lighting the weather colours Dynamic's own lights instead. Beta,
   * off by default.
   */
  zoneWeather: boolean

  /**
   * The zone's own ambient effects — lamp and torch flames, fires, sparkles,
   * smoke, spray — run from its effect generators. Stage 1 draws the sprite
   * particles; beta, off by default.
   */
  zoneEffects: boolean

  /**
   * The zone's NPCs at their posts (lib/npcStations), each playing its idle.
   * Off by default; kept across presets, like the camera mode.
   */
  npcs: boolean

  /**
   * The zone's ordinary monsters wandering their spawn areas (lib/mobSpawns),
   * visual only. Off by default; kept across presets.
   */
  monsters: boolean

  /**
   * How far away zone effects play: the game's own emit range (from the
   * player — in orbit, the point circled) and draw distance (from the camera)
   * times 1, 2, 5 or 10, or 0 = everywhere.
   */
  effectRange: number

  /**
   * Dynamic lighting: brightness of the zone's lamps, which Dynamic lights as
   * real point lights (the nearest lampCount). 1 = the default, 0 = off.
   */
  lampBrightness: number

  /** Dynamic lighting: how many of the nearest lamps are real lights. */
  lampCount: number

  /**
   * Dynamic lighting: how many of the nearest lamps cast shadows (0 = none).
   * The game's lamps cast none; this is the viewer's own.
   */
  lampShadows: number

  /** Walk mode, Zone effects: footstep sound volume, 0 = silent. */
  footstepVolume: number

  /**
   * Heat shimmer: how far, in pixels, the picture behind a haze effect shifts
   * at full strength (lib/HazePass). 0 = off; 2 is Ryan's pick (8, then 4,
   * were too strong in the app, 2026-10-11).
   */
  hazeStrength: number

  /**
   * With Zone weather: draw the sun and moon the game's way — the sun as the
   * weather's lens-flare sheet (core, starburst, halo and the flare chain),
   * the moon with its rainbow halo — or, off, as the viewer's plain discs.
   */
  gameSunMoon: boolean
  /**
   * Which of the moon phase sheet's 12 frames to show (lib/vanaTime.ts):
   * 0 new, 6 full; -1 is today's moon in Vana'diel.
   */
  moonPhase: number

  /**
   * With Zone weather: stretches the weather's fog, 1 = the game's. Storms and
   * sandstorms end their fog some 100 units out, which buries a whole-zone
   * view; raising this lets the zone show through.
   */
  weatherFogScale: number

  /**
   * Decide each zone mesh's transparency the way FFXI does: a mesh whose name
   * starts with `_` is a cutout (alpha test 0.375 on vertex x texture alpha);
   * a mesh whose render-state word has 0x8000 is blended, without depth
   * writes; everything else is opaque. The texture's alpha is never the
   * signal — that is why every attempt to read transparency from it failed.
   * On by default since 2026-09-28, after Ryan flew both Gustabergs with it:
   * it fixes the pale ground squares (HANDOFF §4c) and foliage cutouts (§4b).
   * It replaced the older "Blend terrain overlays" toggle, whose reading of
   * vertex alpha only held while the shader discarded alpha. Rule from
   * kuluu-ffxi dat_mmb.rs submesh_alpha_mode and zone_ffxi.wgsl.
   */
  zoneTransparency: boolean
  /**
   * Hide the backs of one-sided surfaces, as FFXI does (beta, off by
   * default). Render-state 0x2000 marks a two-sided mesh; without it the
   * game culls back faces (kuluu-ffxi). The DAT's front is three's back:
   * 99% of triangles wind against their stored normals. Town interiors
   * (zoneRooms) stay two-sided. Unconfirmed in game: about 1% of triangles
   * wind the other way (Windurst Waters' awning chevrons), and culled they
   * vanish (HANDOFF, 2026-11-09).
   */
  backFaces: boolean

  /**
   * Anisotropic filtering, as a sample count: 1 is off, up to 16.
   *
   * Mipmapping picks one level for the whole fragment, so ground seen at a
   * grazing angle — most of a zone view — is filtered as though it were being
   * viewed head-on and blurs into mush a few metres out. Anisotropic filtering
   * takes several samples along the direction the texture is compressed in and
   * keeps that ground legible into the distance.
   *
   * The value is passed to three.js as-is and clamped there to whatever the GPU
   * reports, so asking for 16 on hardware that offers 8 is safe rather than an
   * error. FFXI's own DX8 renderer had none of this, so `1` is the authentic
   * setting and anything above it is deliberately not what the game looked like.
   */
  anisotropy: number

  mapView: boolean
  /** Fraction of the zone's own extent to frame. 1 fits the whole zone. */
  mapZoom: number
  /** Rotate the map about the vertical axis, in degrees. */
  mapRotation: number

  /**
   * Frame a fixed number of world units instead of a fraction of the zone.
   *
   * `mapZoom` is relative to each zone's own bounding diagonal, so one zoom
   * value means a different scale in every zone — Chateau d'Oraguille's extent
   * is 208 units against Misareaux Coast's 2,901, a 14x spread. That is what
   * you want for framing a single zone and exactly what you do not want for
   * capturing many and stitching them together.
   *
   * With this on, every zone is captured at the same world scale, so the
   * captures differ only by where they sit. Note that the *height* of the zone
   * feeds that diagonal too, so even two zones with equal ground footprints
   * come out at different scales under `mapZoom`.
   */
  mapFixedScale: boolean
  /** World units covered vertically when `mapFixedScale` is on. */
  mapUnits: number
}

/**
 * The model viewer's own settings.
 *
 * Deliberately separate from the zone settings rather than reusing them: almost
 * nothing carries over. There is no sun, no time of day, no fog, no water, and
 * the subject is two metres across instead of twelve hundred. What a model needs
 * is studio lighting and a backdrop.
 */
export interface ModelSettings {
  background: string
  ambientIntensity: number
  keyIntensity: number
  fillIntensity: number
  /** Rotates the key light around the model, in degrees. */
  keyAzimuth: number
  toneMapping: ToneMappingMode
  exposure: number
  roughness: number
  wireframe: boolean
  /** Draw a ground plane and grid, for a sense of scale and footing. */
  showGround: boolean
  /** Draw the bones over the model, following its motion. */
  showSkeleton: boolean
  /** Also draw the parts the game starts hidden (a second weapon, an open lid). */
  showHidden: boolean
}

export const DEFAULT_MODEL: ModelSettings = {
  background: '#1b1f27',
  ambientIntensity: 0.75,
  keyIntensity: 1.5,
  fillIntensity: 0.5,
  keyAzimuth: 35,
  toneMapping: 'aces',
  exposure: 1.0,
  roughness: 0.85,
  wireframe: false,
  showGround: false,
  showSkeleton: false,
  showHidden: false,
}

export const DEFAULT_LIGHTING: LightingSettings = {
  mode: 'baked',
  bakedInfluence: 0.35,

  gameSun: true,
  gameSunIntensity: 0.68,
  gameAmbient: 0.42,

  sunIntensity: 2.2,
  sunColor: '#fff4e0',
  sunFollowsTimeOfDay: true,
  sunAzimuth: 135,
  sunElevation: 45,

  ambientIntensity: 0.6,
  skyColor: '#9dc4ff',
  groundColor: '#4a4032',

  roughness: 0.85,
  metalness: 0.0,

  skyIBL: false,
  iblIntensity: 0.8,

  softShadows: false,
  softShadowSize: 18,
  softShadowSamples: 12,

  shadows: true,
  shadowMapSize: 2048,
  shadowRadius: 500,
  shadowBias: -0.0005,
  shadowNormalBias: 0.6,
  shadowSoftness: 4,
}

export const DEFAULT_POST: PostSettings = {
  enabled: true,
  toneMapping: 'aces',
  exposure: 1.1,

  smaa: true,

  ao: true,
  aoIntensity: 1.5,
  aoRadius: 2,
  aoQuality: 'standard',

  bloom: true,
  bloomIntensity: 0.3,
  bloomThreshold: 0.8,

  colorGrade: true,
  saturation: 0.2,
  contrast: 0.08,
  brightness: 0.0,

  vignette: true,
  vignetteDarkness: 0.4,

  depthOfField: false,
  dofAutofocus: true,
  dofFocusDistance: 800,
  dofFocalLength: 900,
  dofBokehScale: 4,
}

export const DEFAULT_SCENE: SceneSettings = {
  timeOfDay: 12,
  fogDensity: 0.35,
  cameraMode: 'orbit',
  showSky: true,
  backgroundColor: '#10141f',
  backgroundFollowsTime: true,
  waterTint: 0.35,
  wireframe: false,
  showCollision: false,
  weatherState: '',
  weatherFollowsCamera: true,
  generatorWater: false,
  zoneWeather: false,
  zoneEffects: false,
  npcs: false,
  monsters: false,
  effectRange: 0,
  lampBrightness: 1,
  lampCount: 12,
  lampShadows: 2,
  footstepVolume: 0.6,
  hazeStrength: 2,
  gameSunMoon: true,
  moonPhase: -1,
  weatherFogScale: 1,
  zoneTransparency: true,
  backFaces: false,
  anisotropy: 16,
  mapView: false,
  mapZoom: 1,
  mapRotation: 0,
  mapFixedScale: false,
  // 2,000 units tall frames all but the largest zones measured (Misareaux
  // Coast's diagonal is 2,901) and is a round number to divide by.
  mapUnits: 2000,

  // FFXI's world unit reads as roughly a metre: Chateau d'Oraguille's collision
  // spans 28 units across its floors, West Ronfaure ~1200 corner to corner. So
  // 2.0 is about the asked-for 6ft eye height. Adjust here if that reads wrong
  // in a zone you know well — it is one constant, not a calibration exercise.
  walkEyeHeight: 2.0,
  // Tuned by eye against the game. Started at 3.0 (the fly camera's slowest
  // speed, 0.05 per *frame* at 60fps) and raised to 5.0, which reads as FFXI's
  // pace. Walking is time-based, so this does not drift with refresh rate.
  walkSpeed: 5.0,
  walkRunMultiplier: 2.5,
  walkStepHeight: 0.6,
  walkSlopeLimit: 50,
  walkNoclip: false,
  walkThirdPerson: false,
  walkCameraDistance: 4.5,
  walkCameraHeight: 0.8,
}

/** Presets that show off what the lighting controls can do. */
export interface Preset {
  name: string
  description: string
  lighting: Partial<LightingSettings>
  post: Partial<PostSettings>
  scene: Partial<SceneSettings>
}

export const PRESETS: Preset[] = [
  {
    name: 'Original (2002)',
    description: "FFXI's baked vertex lighting, exactly as the game renders it",
    lighting: { mode: 'baked' },
    post: { enabled: true, ao: true, bloom: true, colorGrade: true, vignette: true, depthOfField: false, toneMapping: 'aces', exposure: 1.1 },
    scene: { timeOfDay: 12, fogDensity: 0.35 },
  },
  {
    name: 'Midday Sun',
    description: 'Hard dynamic sunlight with crisp shadows',
    lighting: {
      mode: 'lit', bakedInfluence: 0.3, sunIntensity: 3.0, sunColor: '#fff6e6',
      sunFollowsTimeOfDay: false, sunElevation: 62, sunAzimuth: 140,
      ambientIntensity: 0.5, shadows: true, shadowMapSize: 2048, shadowRadius: 500,
      roughness: 0.85,
    },
    post: { enabled: true, ao: true, aoIntensity: 1.2, bloom: true, bloomIntensity: 0.25, exposure: 1.0 },
    scene: { timeOfDay: 12, fogDensity: 0.25 },
  },
  {
    name: 'Golden Hour',
    description: 'Low warm sun, long shadows, heavy bloom',
    lighting: {
      mode: 'lit', bakedInfluence: 0.25, sunIntensity: 3.4, sunColor: '#ffb066',
      sunFollowsTimeOfDay: false, sunElevation: 11, sunAzimuth: 95,
      ambientIntensity: 0.42, skyColor: '#ffc48a', groundColor: '#3a2a1e',
      shadows: true, shadowMapSize: 4096, shadowRadius: 500, roughness: 0.8,
    },
    post: { enabled: true, ao: true, aoIntensity: 1.6, bloom: true, bloomIntensity: 0.55, bloomThreshold: 0.62, saturation: 0.28, exposure: 1.15 },
    scene: { timeOfDay: 17.2, fogDensity: 0.5 },
  },
  {
    name: 'Moonlit Night',
    description: 'Cool dim key light with deep ambient shadow',
    lighting: {
      mode: 'lit', bakedInfluence: 0.4, sunIntensity: 0.9, sunColor: '#9fb6ff',
      sunFollowsTimeOfDay: false, sunElevation: 34, sunAzimuth: 250,
      ambientIntensity: 0.28, skyColor: '#2a3a6b', groundColor: '#12161f',
      shadows: true, shadowMapSize: 2048, shadowRadius: 500, roughness: 0.9,
    },
    post: { enabled: true, ao: true, aoIntensity: 2.0, bloom: true, bloomIntensity: 0.45, bloomThreshold: 0.7, saturation: -0.1, exposure: 1.35 },
    scene: { timeOfDay: 0.5, fogDensity: 0.6 },
  },
  {
    name: 'Overcast',
    description: 'Soft shadowless sky light, good for reading geometry',
    lighting: {
      mode: 'lit', bakedInfluence: 0.2, sunIntensity: 0.7, sunColor: '#e8eef5',
      sunFollowsTimeOfDay: false, sunElevation: 70, sunAzimuth: 180,
      ambientIntensity: 1.5, skyColor: '#cdd8e6', groundColor: '#6b6a66',
      shadows: false, roughness: 0.95,
    },
    post: { enabled: true, ao: true, aoIntensity: 2.2, bloom: false, saturation: -0.05, contrast: 0.05, exposure: 1.0 },
    scene: { timeOfDay: 12, fogDensity: 0.3 },
  },
  {
    name: 'Clay Render',
    description: 'Untextured neutral shading to inspect pure geometry',
    lighting: {
      mode: 'lit', bakedInfluence: 0, sunIntensity: 2.6, sunColor: '#ffffff',
      sunFollowsTimeOfDay: false, sunElevation: 50, sunAzimuth: 130,
      ambientIntensity: 0.75, skyColor: '#ffffff', groundColor: '#808080',
      shadows: true, shadowMapSize: 2048, roughness: 1.0, metalness: 0,
    },
    post: { enabled: true, ao: true, aoIntensity: 2.5, bloom: false, saturation: -1, contrast: 0.1, vignette: true, exposure: 1.0 },
    scene: { fogDensity: 0 },
  },
]
