# FFXI Explorer — Development Handoff

Context for continuing work in a fresh session.
Written 2026-08-03; substantially revised 2026-08-08, 2026-08-15 and 2026-08-17.

---

## 0. Start here — state of play

Last worked **2026-10-22**. Everything is committed and pushed to main, and
**v0.1.11 is published** (0.1.5: zone weather, generator water, the transparency rule; 0.1.6: sky draw order; 0.1.7: Zone effects, lamp light, untextured water, batching; 0.1.8: UI looks, heat shimmer, water time-of-day colours and lighting; 0.1.9: walk-mode spawn, animated third person, model viewer motions and list fixes; 0.1.10: dedicated GPU on hybrid laptops, moon phases, pole star, lightning strikes, lamp shadows, footsteps with footprints and sounds, xim particle rules; 0.1.11: triggered effects with Play/Stop/Go to, town speed (shared textures and materials, culling), render resolution, AO quality, frame rate limit, built-in graphics offer) at
<https://github.com/Scruffybub/FFXI-Explorer/releases>. The repository is
**public** as of 2026-08-16.

**Read §2 (how to debug this) before changing anything.** Nearly every hour lost
on this project went to theorising instead of measuring.

### The single most useful thing learned, and it is new

**POLUtils is a decoder oracle, and it is Apache-2.0.**
<https://github.com/Windower/POLUtils> decodes these same DAT files, its XML
export embeds its own decode as a PNG, and its source can be read as a
specification — or ported, with attribution, since the licence is permissive.

Three long-running problems fell in one afternoon once it was used:

- Diffing against its **exported PNG** identified a palette offset bug that four
  rounds of my own hypotheses had missed.
- Reading its **source** then showed my fix was right by accident — same colours,
  wrong alpha, and the image a pixel out. Their layout is byte-exact.
- Its **DXT3 alpha rule** answered the question §4b, §5a and §4f were all
  blocked on.

When a decode looks nearly right, stop theorising and get a reference. It is
faster than any amount of squinting at screenshots.

### FFXI's lighting is data: the 0x2F environment records — found 2026-09-28

Items "zone lighting on water" and "weather" turn out to be one job. Each zone
DAT carries **0x2F chunks named by time of day (HHMM)** in `<zone>/weat/<state>/`
(West Ronfaure: `fine`, `clod`, `mist`, `suny`; `ev01/…` records are indoor
event variants). A record is 176 bytes (xim `EnvironmentSection.kt`, kuluu
`ffxi-dat/src/weather.rs`, read as format references):

| Offset | Field |
|---|---|
| 0 | u32 indoor flag (1 = indoors; moon colour then encodes a signed light direction) |
| 12–36 | **model** light: sun RGBA, moon RGBA, ambient RGBA, fog RGBA, fog end f32, fog start f32, diffuse multiplier f32 |
| 44–68 | **terrain** light, same layout |
| 76 | clear colour; 88 far clip; 108–136 sky gradient 8 RGBA; 140–168 its 8 altitudes |

Colours are R,G,B,A bytes. Ambient = byte × bias / 510, capped at 0.5 (the
shader doubles it); diffuse = byte / 255 × multiplier; bias (1.4, 1.36, 1.45)
applies only when every channel is below 0xCC. The sun direction follows the
clock: (sin a, cos a, 0) with a = seconds × (π/2)/6 h, the moon opposite. FFXI
multiplies ambient + N·L × sun into terrain AND generator meshes (kuluu
`zone_ffxi.wgsl`: `lit = irradiance × vertex colour`, then the stage chain).

West Ronfaure, terrain light at 12:00: fine amb (166,168,174) sun (198,198,164)
×1.5; clod amb (155,156,164) sun (167,166,152) ×1.61; midnight fine amb
(82,84,131), no sun. **At noon this brightens rather than darkens the pond**, so
the hand darkening (WATER_TONE) is not explained by lighting alone — the
screenshot's in-game time and weather matter. Dump tool: `env-dump.js`
pattern — walk chunks, keep a directory stack, decode type 0x2F.

**Built first, at Ryan's request: the sky dome — Weather → Zone sky (beta),
off by default.** `EnvironmentParser.ts` reads every 0x2F under
`<zone>/weat/<state>/` into `ParsedZone.environment` (`[ENV]` logs the count and
states; `ev01/…` cutscene records are skipped, and all-black sky gradients are
dropped as placeholders, as kuluu does). `sampleSkyGradient` blends the two
records either side of the time of day, wrapping midnight. The dome shader
finds a ray's ring position as asin(ray.y)/(π/2) — retail builds the dome as a
lathe at angle = altitude × π/2 (1.57075 is retail's π/2 literal) — and
interpolates the bracketing colours; below the horizon takes ring 0. Colours
are sRGB bytes, decoded to linear for the uniforms. State: the Weather panel's
choice if the zone has records for it, else `fine`, else `suny` (Lufaise has no
`fine`), else the first. Checked: West Ronfaure fine at 12:00 deep blue to pale
horizon, 06:00 golden, 18:00 orange-violet, 00:00 navy; clod at noon overcast
grey-blue; South Gustaberg and Lufaise blue at noon. Toggle off is
pixel-identical.

**Then the rest of the weather, same day — the toggle is now Weather → Zone
weather (beta)** (`scene.zoneWeather`): sky, lighting, fog and sky layers
together; lighting presets are set aside while it runs (`zoneLight` forces the
basic-material path with shader variant `'ffxi'`).

- **Lighting** (`lib/zoneLighting.ts`): FFXI's own maths — per vertex
  `L = ambient + N·Lsun·sun + N·Lmoon·moon`, then in gamma
  `out = saturate(2 × texel × saturate(vc × L))`. Colours converted per xim
  (ambient bias×byte/510 cap 0.5; diffuse byte/255×multiplier, biased when dim),
  blended between records by the hour. Sun direction from the clock (overhead at
  noon); moon opposite. Water layers get × L^2.2 (`applySpawnStages`, now in
  `lib/spawnStages.ts`). **Trap found:** ZoneViewer stores every non-water
  normal flipped (DAT normals point up; the built ones point down) and the
  double-sided three.js materials hid it — the FFXI shader negates them.
  Unflipped, the sun and moon lit nothing and midnight went black.
- **Fog:** the record's terrain fog colour and start/end as THREE.Fog, linear,
  no height falloff (FFXI has none). Map view leaves it off.
- **Sky layers** (`components/SkyLayers.tsx`) from the weat/<state> generators
  (now parsed: attach nibble at body[0], blend byte 0x1E, time-of-day curves
  0x60–0x63, spin 0x0B): cloud canopies cld1/cld2 and the star domes follow the
  camera, pushed out to the dome, faded by the fog they'd have had at retail
  distance (as opacity — colour made a pale band); their colour and alpha come
  from kcr1/kcg1/kcb1, ksta etc. sampled at the day fraction.
- **Sun and moon: stand-in discs** (3° and 5°) at the data's directions,
  coloured and faded by the generators' curves (ksr1/ksg1/ksb1, k000). The
  retail meshes (`sunsphere`/`moonsphere`, previously skipped; now parsed as
  `celestial` prefabs, appended last so nothing renumbers) are a flat disc
  (render state 0 — retail's invisible lens-flare occlusion quad) plus an
  0x8000 glow ring whose alpha falls 128→0 out to 25 units; at 70× and 900
  units that glow whitened the whole sky, so it is not drawn until a reference
  says how retail sizes or blends it. The Ronfaure sun disc proper is the
  screen-space lens flare (lf02, not built); the moon's phase sprite is a 0x21
  sheet — drawn since 2026-10-17, see "Moon phases and the pole star".
- The Weather list shows the zone's recorded states while Zone weather is on
  ("star"/"effect" mesh groups fell back to clear skies and looked identical).

**Weather by zone, 2026-09-29.** Twenty states in the client's order (0 none/
fair, 1 sunshine, 2 clouds, 3 fog, then fire/water/earth/wind/ice/lightning/
light/dark as single then double) with their weat/ dirs — `lib/weatherTypes.ts`
(a few zones use `1`-suffixed twins: sun1, clo1…). Each day of a zone's
2160-day cycle has a normal/common/rare weather rolled 50/35/15%
(LandSandBoat zone.cpp); fog replaces none/sunshine/clouds 02:00–07:00 outside
cities. `scripts/build-zone-weather.cjs <LSB checkout>` writes
`resources/zone-weather.json`: per zone the native weather ids, most typical
first, **no frequencies** (Ryan's call), fog added where the zone is not a city
and ships weat/mist. Cross-check: of all server weathers, only 18 lack art in
their zone's DAT (the game shows sunshine for those).
UI: with Zone weather on the list shows all twenty by name and element, native
ones first and tagged "(native)", others with art selectable, the rest disabled
("no art in this zone"). Each zone opens in its most typical weather
(`typicalWeather`), once per zone and on turning Zone weather on; a
`scene_weatherState` URL param wins. Turning Zone weather off clears the state,
and the older unplaced weather meshes are hidden while it is on.
Sky-layer fixes found on the way: subtractive blend (nibble 1/2 — Lufaise's wind
`clh2`), particle-life alpha curves (the wind streaks `kat1/kat2`), and a rim
fade measured across all of a generator's pieces (a canopy is an inner 0x0 disc
plus a 0x8000 ring; drawing the disc opaque per the zone rule made hard slabs
and overcast sunny skies — reverted). **Known:** a faint seam in Lufaise's wind
canopy; overview cameras sit far outside retail's short fog, so bad-weather
zones read as solid fog from above. `?skyonly=gen1,gen2` isolates sky layers.
**Sun, per Ryan's retail screenshots:** bright core with a starburst, a large
soft glow, and a lens-flare chain of rings and discs across the screen.
**Built 2026-10-03 (`LensFlare.tsx`).** The sun *is* the lens flare: a
generator linking type 0x39 to a 0x21 sheet (`lf01` sunshine, `lf02` fair,
`lf03` clouds/fog in West Ronfaure). The sheet layout was misread for the rain
(xim SpriteSheetSection is the reference): u16 flag, u16 mesh count, u8 lens
flag, …, then per mesh u16 1, u8 quad count, u8, and for a flare an f32 offset +
3 floats before the vertices. Mesh 0 (offset 0, ±4 = a quarter of the screen)
is the white core, starburst and wide soft orange halo — the "large soft
glow"; the rest lie on the line sun → centre → mirror at their offsets, sized
in 32nds of the screen per axis (xim ZoneDrawer.drawLensFlare). The sheets'
alpha is solid; additive SRC_ALPHA/ONE, stage 0 texel × vertex colour, stage 1
× generator colour. Placed in `onBeforeRender` against the drawing camera, so
it cannot lag. Strength: retail scales by the share of a screen quad at the sun
passing the depth test; here 9 rays toward the sun against the collision BVH
(trees don't count), zero below the horizon, fading over the last tenth of the
screen beyond the edge. The moon's `molf` flare is its rainbow halo (`kasa`).
The stand-in sun disc steps aside where a sun flare exists.
The `sunsphere` bowl (0x8000 ring, 70×) stays undrawn: drawn, it floods the sky
from 18° out around a clear hole; every face the camera sees is a back face, and
the screenshots show nothing like it — retail presumably culls it.
"Game sun and moon" (`scene.gameSunMoon`, default on, shown with Zone weather)
switches the flare sun and moon halo back to the plain stand-in discs.

**Sky stitches, 2026-10-03 (Ryan's screenshot).** Thin dark zigzag lines across
the clouds in South Gustaberg and La Theine sunshine. The canopy is an inner
0x0 disc (rim radius 74) plus a 0x8000 ring (47–126) sharing 40 edges exactly
— positions, alpha and edges identical; uv differs by exactly 1 at some shared
vertices, harmless under repeat wrap. The bug was ours: the push-out factor was
measured per piece, so the disc went out 1.7× as far as the ring and its edge
cut across it. Now measured over all of a generator's pieces. Ruled out on the
way: post-processing, mipmaps, the double-sided two-pass draw, D3D-style
shortest-path uv wrapping. This likely was also Lufaise wind's "faint seam".
Note West Ronfaure's `fine` canopy is a ring with a real jagged hole inside
radius 15 — no inner piece ships for it.

**Other weathers' particles, 2026-10-04.** A census of every zone: sprite
generators under weat/ by state — snow 290 in 17 zones, rain 348, sand, dust,
wind (`gras`), heat/dry (`hit8`), plus the pole star (`hit6`) and moon phase
(`moon`), which stand still (life 0) and are not drawn. Most weather sprites
(`hit1`..`hit9`, `eisy`) are not in the zone at all: they live in the shared
effects file ROM/0/0.DAT (xim's GlobalDirectory). `parseSystemEffects` reads it
once per install; sprite and flare links that miss their own directories now
fall back to anywhere in the zone, then to it (mesh links keep the scoped
lookup). Also: `hit3` is a 16-frame flipbook (all sixteen were being stacked —
sixteen times too bright); render state 0x0400 places a particle at birth at a
base offset turned with the view (xim), so the snow falls in front of you;
generator updater 0x0A culls emission beyond a range. Light snow is now faint
specks (8 cm flakes, additive, alpha ≤ 0.44) — ask Ryan for a retail snow shot.
Re-read 2026-10-21 in Uleguerand Range (`f_xa/weat/snow/snow`):
- **The flakes:** `hit3` (a 2-unit quad x 0.03 = 6 cm, flipbook frame 32 px of
  a 128 sheet), tint 98,128,128, additive.
- **Life and fade:** each flake lives 60 frames, **one second**, with an alpha
  curve peaking at 0.36 at 22% of its life.
- **Movement:** velocity 0.03/0.02 per frame, born 10 ahead in a 2-12 unit
  ball.
- **Emission:** 249 every 10±8 frames before the 0.3 thinning, about 440
  alive.
- **Flurries:** the 19 placed `~1xx` flurries emit only within 30 units.

We draw what the data says. White additive specks vanish against snow ground
and show only against rock. Still needs a retail reference before any change.
Not yet read: 0x08/0x41 relative velocity, 0x2C dampening, 0x90/0x91/0x69
daylight colour (snow dims at night), sec3 0x2E draw distance, sec3 0x60
screen flash (Thunder — likely the full-screen lightning flash), 0x54/0x34
point lists (sand). Known: faint polygon outlines in Lufaise wind canopies
(pre-existing; inner discs read differently from their rings).

**Thunder screen flash, 2026-10-04.** Section-3 opcode 0x60 (xim
ScreenFlashApplier): while a particle lives it adds its colour, doubled, over
the whole screen (SRC_ALPHA + ONE), falling off from `near` to `far` units and
as it leaves the centre of view (xim's measure: (fov°·10/z · x)² + (… · y)²,
falloff `nearAngle`..`farAngle`). Only four zones ship it, all under a
sub-folder of thdr: Riverne #B01/#A01 and Monarch Linn (`limg/nul1`, every
145–1015 frames, born at the camera, 360 up and 600–700 out; near/far 1000,
angle 4096–65536 ≈ full within 7°, gone past 27°) and Tavnazian Safehold
(`wez4/frsh`, every 2800–3800 frames, at the town centre, near 50 far 150).
Colour from life curves `frs0..2`: white (0x80) fading through a cold blue to
nothing by 40% of a 25-frame life. Its alpha is 0 with no curve in every case,
so taken literally it never shows; the viewer applies the colour without it.
The overlay is a camera-space quad in WeatherParticles. Weather sub-folders'
auto-run generators (emission flag 0x10) are now included; spawned-only ones
(Lufaise's scheduled strikes `kmi1/kmi2`, flag clear) are not. Lufaise has no
screen flash in its data. Not drawn: Tavnazian Safehold's thunder sky domes
(`wez1..3`, world-placed meshes in the same folder).

**Riverne, 2026-10-04 (Ryan: no lightning in Site #A01, a bundle of weather
textures mid-zone).** Riverne #A01/#B01 keep nearly their whole sky one or two
folders down: weat/thdr/tdr0/tdr1..3 (camera canopies, incl. the cloud sea the
islands float on, 100 below the camera), tdr4 (world-placed shafts), limg
(lightning). Fixes:
- **The bundle**: unplaced MMBs under weat/ with blank texture names escaped
  the name-based weather test and sat at the origin. ZoneFile now tags every
  prefab with the weather folder it lives in (`weatherState`); the viewer hides
  those like any weather mesh.
- **Sub-folders**: SkyLayers and WeatherParticles take generators in deeper
  weather folders when they auto-run (emission flag 0x10).
- **World-placed weather meshes** (kind 'world': not camera, no sun/moon):
  drawn where the generator stands, single-sided (three's back face — the
  side D3D keeps) unless render state 0x2000, only while the camera is below
  them (sky seen from beneath; Tavnazian Safehold's cloud lids read as a pale
  sheet from an overview above), and faded by section-3 0x2E draw distance.
- **Canopy groups**: generators sharing a mesh in one folder push out by one
  factor (the widest): Riverne's four map1..3/mapf layers, pushed separately,
  crossed as a pale band.
- **One sort centre per generator**: th05 is a cap patch (render state 0x0)
  plus the dome around it (0x8000), sharing their border exactly. three sorts
  transparent meshes by each geometry's bounding-sphere centre, so map2 (normal)
  and map3 (subtractive) — different sizes, so their seams don't line up —
  swapped order between patch and dome, and the strip between the two seams
  drew as pale zigzag lines (Ryan's screenshot, Thunder). Every piece of a
  generator now carries the union's sphere. Lufaise thunder and wind unchanged.
- **Lightning bolts are child generators**: the timekeepers start them at birth
  (section-1 0x3C) and on expiry (section-4 0x01, xim EmitChildHandler).
  `weatherEvents.ts` carries the start (name, folder, frame, world position)
  from WeatherParticles to SkyLayers, whose kind 'child' layers play once there
  with their own life, alpha curve, spin and growth (0x12 + section-3 0x08).
  `thd1`/`thd2` are the bolt meshes, `fit1..3` the glow; `fit3` (`ei30`) does not
  resolve. Bolts live 18 frames: probes must set `backgroundThrottling: false`
  on their window — the hidden window runs at ~1 fps and steps over them.
A01 and B01 carry identical lightning; A01 drew none of its sky before.

**Zone effects, stage 1 of 3, 2026-10-10.** Scene → Zone effects (beta, off
by default, `scene.zoneEffects`) runs the zone's own ambient effect
generators. An inventory over all 285 zones (sweep + `fxinv` eval, scratch):
~80,000 generator pieces have no placement of their own; ~19,000 are not
auto-run and only fire when triggered (fser/fses hit sparks and footsteps in
every zone, door/*, some effe/*) — those stay hidden; ~61,000 in 281 zones are
auto-run: lamps/torches (effe/ligh, ligt, ramp, hi), fire, smoke, crystals,
water spray and foam, fog, rings and spheres. Mostly additive, mostly
billboarded, most with a life and alpha curve; ~14,000 are 0x21 sprites, the
rest MMB/D3M meshes. Busiest: Newton Movalpolos and Outer Ra'Kaznar ~1,150.
Stage 1 = the sprites: WeatherParticles.tsx is now a shared `ParticleField`
with two pickers — `weatherPick(state)` (×0.3 emission, mist 20%) and
`zonePick` (auto-run, attach 0, not followCamera, not under weat/; ×1
emission). Placed emitters cull by section-0 0x0A emit range from the
"player": the orbit target when orbiting (R3F `controls.target`), else the
camera. Idle systems are hidden (`visible = drawn > 0`): Castle Zvahl Keep,
380 systems, 145 fps off / 154 on. **Effect distance** (`scene.effectRange`:
1/2/5/10, 0 = Everywhere, the default) multiplies the emit range *and* the
section-3 0x2E draw distance — 98-100% of town effects carry one, far 20-50
from the camera, so stretching the emit range alone changed nothing (Ryan).
From the overview, Everywhere draws ~1,520 particles in Castle Zvahl Keep
(158 -> 72 fps) and ~300 in Bastok Markets (68 -> 59): stage 3 should batch. Seen working: Bastok Markets' fountain lamp
posts, Castle Zvahl Keep's wall torches. Census: `window.__zfx`. Stage 2 =
the mesh effects (glows, cones, rings, foam — today hidden by `misplaced`);
stage 3 = speed and a sweep.
Fixed: Zone effects drew only when Generator water or Zone weather was on —
they sit on the gamma-blend layer and PostStack enabled that pass only for
those; `generatorLayer` now includes `scene.zoneEffects`.

**Zone effects, stage 2: mesh effects (2026-10-10).** Auto-run generators that
link a mesh, outside the water —
lamp light pools, window glows, light cones, crystals. Water stays with
Generator water: any folder holding a scrolling mesh (seas, rivers, falls, lava)
and everything else in it — the sea's flat colour layer, foam, bubbles
(`zoneMeshPicker`). The first rule ("does not scroll") drew Port Bastok's
colour layer esea/col1 (x100, depth write) over the sea in brown (Ryan,
2026-10-10). Folder names alone do not separate water from lights. Generator water tags its copy of a
picked spawn `userData.zoneFx` and hides it while Zone effects is on. Mesh
effects run in the same ParticleField: each submesh one material (geometry
groups); life 0 = a singleton born once (xim maxLifeSpan 0), never emit-culled,
faded by draw distance only; spin 0x0B; setup flag 0x1000 = depth write (meshes
only), 0x4000 = xim's XZ billboard (turned about the vertical); scrolling u/v
and life curves via `aUvOffset`. Seen: Bastok Markets' arcade lamps fill their
archways with warm light (auc*, 902-vertex light volumes) and window glows
(wind/ch*). The wind/ccL* meshes carry tint 0,0,0 additive — they add nothing.
**Untextured generator meshes (2026-10-10).** An MMB with a blank texture name
(16 spaces) took the zone's most-used texture in ZoneFile — right or not for
placed terrain, wrong for generator meshes: their UVs are all zero, so a
scrolling one sampled one texel of that texture at a time and Bastok Markets'
canals and fountain flashed through its colours, with a floor-tile pattern on
the far sea (lowcol, u 0..8) (Ryan). Now `ParsedZoneMesh.untextured`; generator
meshes draw it untextured on a texel chosen by `untexturedTexel` (spawnStages):
grey 0x80 for glows (Bastok's arcade lamp comes out amber, as before), black
for water. Water = a folder with a scrolling mesh, or a flat untextured sheet
(`colourSheet`: vertical extent < 5% of horizontal). A census of all zones
(213) found every flat untextured mesh is water, a floor decal or a shadow
(Hall of the Gods' kage) and every lamp glow a volume; Norg's lamp_suimen
(lamp reflections on water, additive) and Chamber of Oracles' warp_dis fall on
the water side and now draw faint or not at all. White was tried for all:
milk over every canal. Zone effects never takes a colour sheet (Windurst
Waters' wt01..10 sit in effe/mizu with nothing scrolling; drawn additive they
whitened the canals). Generator water also honours the blend byte now:
low nibble 8 additive, 1/2 subtractive, else (and no byte) alpha — Bastok's
rvcr (0x48, blue 248) blended had painted the canals lavender. Untextured
layers draw under the textured sheets (renderOrder 1.5). Diagnostic
`?untex=grey|white|black`.

**Effects sweep, stage 3 (2026-10-11).** `scripts/effects-sweep.cjs <outDir>
[k/n] [ids]`: every zone at night, Effect distance Everywhere, two views (the
default overview; 22 across and 12 up from the busiest cluster of effects),
five captures each — water and effects off (W), Generator water on (A, and A2
0.7 s later), Zone effects on too (B, and C a second later). Scores: wBright
(W->A brightened > 60 levels), wFlicker (A->A2), changed / bright (A->B),
flicker (B->C), fps. `?untex=white` reproduces the old milky canal: wBright
0.27 against 0. Turning Generator water on rebuilds the zone (over 4 s in
Dynamis - Valkurm); the sweep waits for the mesh count to settle — a fixed
wait made a dozen false flags. Four windows at once depress fps; read fps from
a single-window run. A PC asleep overnight left zones on the loading screen.
285 zones, no errors. Fixed from it:
- **Scenery models** (`sceneryModel`): a mode/ folder, not additive — Beaucedine
  Glacier's entrance walls and windows (mode/entr, 0x44, render state 0x1801:
  lit, texture alpha ignored), Bastok's windmill, Metalworks' water wheel —
  stay with Generator water; as particles they faded out.
- **Continuous emission** (flag 0x04): one alive at a time, the next born when
  the last expires. Provenance's 209 crystal generators emit every frame and
  live 6000: 714 giant crystals stacked into white blobs. Read from the data
  (no other reading fits every-frame emission with a 6000-frame life); xim's
  local files do not cover it.
- **Haze** (render state 0x10, xim hazeEffect — the screen behind, bent): left
  out; drawn plain, Lufaise's fire shimmer (fd01..03) was a grey blob.
Judged correct, not faults: Hall of the Gods' light shafts, Empyreal
Paradox's hex barrier, the airships' and Cloister of Gales' and Mount Kamihr's
cloud seas, Lufaise's and Misareaux's surf (wave foam on 400-600 frame alpha
curves — flicker is the surf), the Feretory / Abdhaljs Isle shore waves.
Left: Beaucedine Glacier's entrance draws a flat grey slab with Generator
water on (with or without Zone effects) — Generator water's own.

**Heat shimmer (2026-10-11).** Two things bend the picture in FFXI (xim, format
and behaviour reference only): render state **0x10** (hazeEffect) on any
effect, and generators linked to type **0x22** (Distortion), which the parser
used to drop — now `link: 'distortion'`, no model, kept like lights. A census
of 285 zones: 0x22 is in nearly every zone as fser/fses (footsteps and hits,
not auto-run — ignored); weather heat in ~25 zones (both Altepas, Rabao,
Valley of Sorrows, Yhoator, Yuhtunga, Selbina, Valkurm, Rolanberry, Ifrit's
Cauldron, Chocobo Circuit…: `ka01`, a D3M dome on the camera with haze, and
`dis1`, a distortion thrown off every 3-7 frames 15 units round the camera);
zone haze in Dynamis (magic circles), Chamber of Oracles (warps), Carpenters'
Landing, Empyreal Paradox, Lufaise's fires. `lib/HazePass.ts`: after
GammaBlendPass the frame is copied aside and the haze layer (HAZE_LAYER 6)
drawn into it, each pixel showing the copy shifted by two crossing waves times
the effect's alpha (HAZE_FRAGMENT; our own maths — xim's shader is not in the
local reference files). Drawn into the frame, it keeps the depth buffer.
Distortions have no mesh: each is a soft round patch (`hazePatch`), full in the
middle, none at the rim. `ka01` lacks a texture; haze meshes are let through
without one. SkyLayers no longer draws ka01 (it was a faint colour veil); the
weather's ParticleField takes haze meshes. The rain-mist rule (big billboards
at 20%) is sprites only, or the heat would be cut to a fifth. Strength:
Scene -> Heat shimmer (`scene.hazeStrength`, pixels at full alpha, 0-10, default 2 — Ryan's pick from the slider after 8 and 4 read too strong) (`?hazepx=` overrides; `?hazedebug=1` paints the
strength red; `?nohaze=1` skips the pass). Altepa's live values: dis1 alpha
0.1-0.46, ka01 0.1-0.23, before the x2 stage. Needs post-processing on, like
Generator water's blend; without it haze is not drawn.

**Water sweep (2026-10-11 to 10-17), toward Generator water out of beta.**
`scripts/water-sweep.cjs` aims at each zone's four widest water folders,
captures them with Generator water off then on (W|A side by side) and flags
brightening, new violet, and flicker. `SWEEP_EXTRA` is appended last to the
query (the last repeated key wins: `&scene_zoneWeather=true` for the lit look);
`SWEEP_BODIES` is a file of page JS returning `[{dir, kind, size, at, from?}]`
for close-ups. All 285 zones, unlit and lit, run clean. Two fixes came out of it:
- **Time-of-day curves** (0x60-0x63) now drive Generator water too
  (SpawnAnimator): colour set from 2 x the curve, alpha multiplied. Bibiki Bay
  and Feretory's channels went purple -> turquoise, Phanauet Channel's lake
  milk-white -> teal.
- **Lighting**: only generators with render-state bit **0x0001** are lit (xim
  `lightingEnabled`; D3D passes the colour through when lighting is off), and a
  lit mesh takes the light along its own DAT normal. ZoneViewer flips every
  prefab's normals except those `isWaterPrefab` keeps raw; FFXI_LIGHT_VERTEX
  negates to undo the flip, so raw ones (`geometry.userData.rawNormals`) must
  not be negated. Negated, Foret de Hennetiel's river sheets faced down and got
  ambient only, about a third of their light. Only matters with Zone weather on.
  `__ffxiLight` (census) exposes the light uniforms.
Ryan judged correct: Dangruf Wadi's steaming pools, Beaucedine's cloud sea
(the "grey slab" — a little pixelated, a filtering question). Still open:
Foret de Hennetiel. Its river is now bright enough but more violet than
Ryan's in-game shot, which is redder (river tint 75,0,197 over a dark red
`nam4` texture; xim applies the tint after the light, as here). Its open sea
shows hard-edged pink, teal and navy blocks: the `bs#` sheets (white texel,
vertex colours magenta 180,0,84 / teal 42,119,174 per section, time-of-day
colour 0.03-0.1, alpha 40). Needs an in-game shot of the sea. The game's lily
pads on the river do not show in ours either — not looked into.

**UI look (2026-10-17), stage 1 of 3.** Interface -> UI look: Classic Window
1-8 (the game's own window styles) or Modern, and Interface -> Text (Classic
windows with the game font or Modern's Noto Serif, `ffxi-explorer.uiText`,
`data-look-font="modern"`; Ryan asked for it); a picker on the very first
launch (no `ffxi-explorer.uiLook` in localStorage). `lib/uiLook.ts` reads the
art from the install at startup, never shipped: window style n is file id
13 + n (ROM/0/14-21), group `menu    win00` over `newtex` (128x128
background), `corner` (24px corners at uv 1,1 / 7,1 / 1,7 / 7,7), `hfr1`/`vfr1`
(5px edges). The frame pieces are opaque silver or gold on black — the game
blends black away — so brightness becomes alpha. They are drawn into one 58px
9-slice for CSS `border-image` (`--win-frame`), the tile darkened to 0.62
(`--win-bg`). ROM/119/51 is the shared menu kit: `font    moji` (16px cells,
64 per row, ASCII from cell 0), `buttonto` (capsule buttons), `colorbal`
(orbs, Prev/Next), `hnf999` (scroll bar), `keytop`, `gauge`, `yubi` (the hand
cursor). `lib/bitmapFont.ts` turns `font moji` into a real TrueType font at
runtime (`FFXI Menu`): the glyphs are white inside a baked black outline, so
only pixels with brightness >= 112 are ink (counting the outline drew every
letter a pixel bold); a CSS shadow puts the outline back. It must be drawn at
16px. `<html data-look="classic|modern">` drives styles.css; help text (info
popups, notes, release notes) stays in Segoe UI in every look (Ryan). Modern
is our own CSS after finalfantasyxi.com's look (dark panels, gold hairlines),
with Noto Serif bundled (`@fontsource/noto-serif`, OFL). The site's own images
are Square Enix artwork and would have to ship, so none are used. Scan scripts
for the UI files were scratch work; the facts are above.

Stage 2 (controls): Classic buttons are the game's menu-row capsule. Every menu
entry in `menu    framesus` / `windowps` is `buttonto` uv 16,0 (48x16, left
end) plus uv 0,16 (40x16, right end), drawn black at 112/128 and then again
tinted 96,96,127; here they are joined into one 88x16 bar (`--ui-capsule`,
`--ui-capsule-lit`) used as a `border-image`, so the ends stay whole while the
middle stretches. Checkboxes are the round bullet (`buttonto` 0,0 15x15, lit
when on), slider knobs the blue orb (`colorbal` 0,0). One rule styles every
plain button in the panels, sidebar, popups and view tools (not section heads,
info icons, list rows or look cards). Modern: gold switch checkboxes,
gold-outlined buttons. The Models view's three-tab row is 14px in Classic to
fit the sidebar.

Stage 3: Classic scroll bars are `menu    scroll` — `hnf999` track uv 56,0
(8x64, at 30%), gem caps uv 48,0 / 48,4 (8x4) and crystal fill uv 58,0 (4x64),
as `::-webkit-scrollbar` backgrounds. Everything clickable gets the game's
pointing hand (`menu    yubi`, uv 6,0 26x32, mirrored as the menus draw it,
hotspot at the fingertip 5,1) as `--ui-hand`. Modern: a slim gold thumb.

**Walk mode (2026-10-17).** Spawn: the old rule dropped from above the zone's
bounding-box centre onto the first surface — in 149 of 285 zones there was no
surface there, and with no "last grounded" yet the fall never ended.
`CollisionWorld.findStandingSpot` now starts from where the camera looks
(collision under the view centre, else the zone centre), searches every layer
of the column and then rings around it, and accepts a floor within the slope
limit, with headroom, and with ground a body's width out all round (Bibiki Bay,
both Rala Waterways, Woh Gates and Zhayolm Remnants first picked ledges the
walker slid off). The spawn seeds `lastGrounded`. A sweep entering every zone
in Walk mode (`__camPos`, census) found a floor in all 285 and no falls.
Third person: `loadMovementClips` loads the race's `def_` set (ROM/71/99-106;
Tarutaru 103 male, 104 female) and the Avatar plays idl*, wlk* or run* (Shift)
— the parsed clips now keep their 4-character block names, whose last digit is
the body part. Player models look along their own +X once flipped, so the
avatar turns `yaw - PI/2`; the body's yaw is the direction of travel, camera
yaw + PI. Headless tests need `&walkdebug=1` (keys without pointer lock).

**Moon phases and the pole star (2026-10-17).** The weather's moon folder
holds a `moon` sprite (attach 0xF, additive 0x48, scale 20) whose sheet
"moon    moonshap" is 12 frames in cycle order: 0 new, 1-5 waxing, 6 full,
7-11 waning. The moon stand-in disc now shows one frame (SkyLayers
phaseSheet/showPhase; v runs down the image, hence the negative repeat).
Scene -> Moon phase: "Today in Vana'diel" (lib/vanaTime.ts — Earth time x25
from Unix 1009810800 = year 886; d = (days + 26) % 84, full at 0, new at 42;
rule from LandSandBoat vana_time.h, reference only) or any frame. The pole star
is the star folder's `pole`: a standing sprite (hit6 -> "hit3    hit31",
tint 148,148,54, 300 out and 110 up, ksta fades it in at night) let through
SkyLayers as a camera layer: moved out to the dome along its own direction and
scaled to match (the canopy rim push-out made it 8,550x), no canopy rim fade
(its quad corners are all "rim" — the fade took them to alpha 0), additive as
sprites without a blend byte are. West Ronfaure's fog (200-568) dims it by a
third at its retail distance of 319, as retail would.

**Lufaise's scheduled strikes (2026-10-17).** weat/thdr/kmi1 and kmi2 hold
whole strike sequences — bolts (kmi2/kmi3 meshes, additive), cloud flashes
(lih0/lih1, some subtractive 0x42), each generator starting the next through
its birth children (kk*1 -> km*1 -> kh*1, 1a01 -> 1a02 -> 1a03) — all riding
the camera 400-500 out, none auto-run and none any parent's child: the game's
zone schedule fires a folder whole, and the data does not say when. SkyLayers
now takes such folders' first generators as child-kind layers (`scheduled`),
fires one folder at the camera every 20-45 s (the viewer's choice), and posts
its own layers' birth children so the chain plays (it used to play only
children WeatherParticles posted). kh*1 are not in Lufaise; their posts expire
unheard. A census of every zone's weather: the same kmi1/kmi2 pair in 14 zones
(Lufaise, Misareaux, the [S] zones, Arrapago/Silver Sea Remnants, both Silver
Sea routes) and Marjami Ravine's kam1(/kam2); also Mount Zhayolm's clod/set1, a
cloudy-weather event, so the rule is limited to thunder weathers (thdr, thd1,
bolt).

**Model viewer motions (2026-10-17).** The panel's default was "All together":
every clip in the file at once, and an NPC file is a whole repertoire
(Amoeban's 18: idle, battle stance, walk, run, three attacks, three spells,
death, guard…), so the default pose was a jumble. `lib/motions.ts` groups clips
by the first three characters of their block name (the last is the body part),
names the known ones (idl, wlk, run, btl, ded, at#, ma#, some emotes; the rest
show their code) and the panel's **Motion** list plays one, Idle first. The
viewer also frames the *posed* model, measured once per motion: Aern 1's idle
hovers it well above its rest pose and the head was cut off; Amoeban was out of
view entirely. Bone translations are bind + animation, as xim's SkeletonInstance
does — that part was right.

**Model list sweep (2026-10-17).** Every entry drawn in the viewer (census
`__loadModel(i)` / `__modelStatus()`; a 2,473-thumbnail contact sheet was made
for Ryan, scratch only — game art, not published). Fixed in
`resources/npc-model-paths.json` (details in modelList.ts): 21 Trolls filed as
"Lamia" (the "duplicate" Lamia names) renamed Troll 1-3 by bone count, five
mesh-less files and a "Table" that was Laire Reive 5's file dropped, Twitherym
renumbered. The list shows all entries (it stopped at 400) and sorts numbers
naturally. Still open: "Mamool Ja 3" and "Mamool Ja 5 3" share ROM4/2/56;
Galka 1-3 (ROM/3/3-5, one untextured base body three times), Opo-opo 2 and the
Ifrit Statues draw untextured. Elvaan M 12 framed as a speck: its idle parks
bones 73-74 about 80,000 units away (the game hides parts that way), so the
posed framing now ignores points beyond 10x the rest radius; a few thin streaks
remain where a triangle joins a hidden point. Gargouille Statues, Cloud of
Darkness 5 and the Barricades pose at normal size — they are just dark.

**package.json had lost its build tools** at v0.1.0 (176fb06 dropped
`scripts` and `devDependencies`; only the lockfile still had them). Any
`npm install` then pruned electron, electron-vite, typescript and
electron-builder. Restored 2026-10-17 from the lockfile's own record; the
versions are unchanged.

**Batching**: Zone effects draws every generator sharing link, model, blend,
flags and tint as one InstancedMesh, with an emitter per generator (own clock,
own run of slots, `owner` per slot). Everywhere, fps off / unbatched / batched:
Castle Zvahl Keep 157/72/148 (380 systems -> 4), Outer Ra'Kaznar 133/43/117
(797 -> 14), The Shrouded Maw 173/48/152, Bastok Markets 64/50/61. Weather
systems stay one per generator. Diagnostics: `?nomeshfx=1` sprites only,
`?onlymeshfx=1` meshes only, `?nobatch=1`. Census hook
`window.__camTo(from, to)` places the camera (world units) for close-ups;
`SWEEP_FULL=1` keeps the sweep's overview at full size.

**Lamp light on terrain is in the game data** (Ryan asked, 2026-10-10; read
from xim as format reference only — ParticleGeneratorParser, ParticleInitializers,
Particle.getPointLightParams, ZoneDefParser, ZoneDrawer, ShaderConstants):
- A generator whose linked data type (setup +29) is **0x47** is a point light.
- Section-1 opcode **0x58**: f32 range, f32 theta, f32 rangeMul, f32 thetaMul;
  each multiplier maps x >= 0 -> 2^x, -1 <= x < 0 -> 1 + x, else 0. Range =
  range x rangeMul; quadratic attenuation = 1 / (theta x thetaMul); colour =
  the particle's colour (tint and life curves) x 2.
- Section-1 opcode **0x88**: a DatId, then a zero u32 — attaches a light to
  a particle (particles lit by it).
- The zone definition (MZB) header carries a point-light table offset (after
  the culling-tables offset) listing light generator DatIds, and each placed
  object has **four** 1-based point-light indices (0 = none) after its
  environment link and file id: the game says which lights touch which mesh.
- Shading per light: 0 beyond range, else colour x vertex colour x N.L /
  (quad x d^2), clamped — added to the terrain lighting.

**Lamp light, built 2026-10-10** (with Zone effects; `lib/zoneLamps.ts`).
GeneratorParser reads link 0x47 as `'light'` with `pointLight {range, quad}`;
ZoneFile keeps light spawns though they have no model; MzbParser reads each
block's light table and every record's four slots into `instance.lights`
(names). ZoneViewer builds a float texture (two texels per light: world
position + range, colour (tint/255 x 2) + quad) and an instanced `aLamps`
(four 1-based indices) on every zone geometry — zeros by default, since a
missing attribute reads (0,0,0,1) and would name light 0. LAMP_VERTEX
(per vertex, world space, outward normal = the negated attribute as for
FFXI_LIGHT_VERTEX) sums clamp(N.L x colour / (quad d^2)). It joins: the
game's own light in the 'ffxi' variant (vColor x (vFfxiL + vLampL));
emissive in Dynamic and the game-sun Lambert (so it lights at night); and in
plain Original it is added as texel x vColor x 2 x lamp, using
`sampledDiffuseColor` — the material colour is darkened for night first, and
both a multiply and the darkened texel left the lamps invisible. Measured:
Castle Zvahl Keep 156 lights, 2,610 placements naming them; Bastok Markets'
fountain has **no** lights (its lamps glow by sprite only — the first test
spot showed nothing for that reason). Diagnostics: `?lampdebug=1` paints the
lamp light alone, `?nolamps=1` keeps the effects without their light.
**Dynamic gets real lamp lights** (Ryan: in Dynamic the per-vertex lamp light
"looks the same as Original"). `components/LampLights.tsx`: a fixed pool of
12 three.js PointLights (fixed so lit shaders never recompile) re-aimed every
6 frames at the lamps nearest the player (orbit target, else camera), within
160 units, fading over the last third; colour = tint/255 x 2 split into hue
and strength; distance = game range x 2.5, decay 2; intensity 40 cd per unit
x Scene -> Lamp brightness (0-3, Dynamic only). The per-vertex lamp term is
skipped for MeshStandardMaterial (`lit`) so lamps are not counted twice; the
game-sun Lambert and Original keep it. Cost, Castle Zvahl Keep, Moonlit Night,
effects at Game range: 110 -> 84 fps with the 12 lights (`?nolamplights=1`
times without them; `?lampint=<k>` overrides the intensity).
**Lamp shadows (2026-10-21; the viewer's own, the game's lamps cast none).**
Scene -> Lamp shadows (Off/1/2/4, `lampShadows`, default 2; Dynamic, Zone
effects and Shadows on). The first N lights of the LampLights pool cast cube
shadows (512 per face, bias -0.005). They take the nearest lamps and keep a lamp
while it stays among the nearest. `shadow.autoUpdate = false`, with
`needsUpdate` set only when a light moves to another lamp: the zone is static,
so a map drawn once stays right. `shadow.camera.near` = 1.5 (`?lampnear=`) so a
lantern's own housing is left out; Whitegate's wall lanterns keep their glow.
Castle Zvahl Keep, Moonlit Night, vsync off: 118 fps without, 105/102/106 with
1/2/4. Re-aiming between two lamp clusters every 0.9 s gives worst frames of
about 30 ms against a 35 ms worst frame with shadows off, so no visible hitch.
Moving models (the walk-mode avatar) are not re-shadowed until the lamp changes.

**Graphics card choice (2026-10-21).** Chromium on a hybrid laptop renders on
the power-saving chip unless asked. Measured on Ryan's laptop: the packaged app
ran on the Intel Arc, not the RTX 4090. West Ronfaure gave 103 fps against 191
on the RTX; every benchmark in §6 had passed `--force_high_performance_gpu`.
How the fix works:
- main `applyGpuPreference()` reads `gpuPreference` from settings.json
  synchronously before `app.whenReady`, and appends `force_high_performance_gpu`
  (the default) or `force_low_power_gpu`.
- IPC `gpu:get` returns `{atLaunch, saved}`, `gpu:set` saves the choice, and
  `app:relaunch` restarts the app.
- `writeSettings` now merges, so saving the FFXI path cannot erase the GPU
  choice.
- Interface → Graphics card (ControlPanel `GraphicsCardField`) shows "Drawing
  with: <card>" from WEBGL_debug_renderer_info, and "Restart now" after a
  change.

Verified in the packaged app: default → RTX; Power saving + relaunch → Intel;
back → RTX. `powerPreference` on the WebGL context does nothing here, because
one GPU process serves every context.

**Event (triggered) effects, research 2026-10-21; stage 1 built.** Effects
without auto-run, surveyed in 8 zones:
- Mostly **footsteps**, in every zone:
  - `fses/fefs` is the walking set. `fser/fefr` matches it, plus 0x19 curves.
    Both have attach 1, actor.
  - `fses` also holds 0x3D footstep **sounds** (`0111`..`0a33`).
- **Doors**: Castle Zvahl's `door/_4i*` warp shimmer (`cntr` sprite plus
  `dis2` distortion). Uleguerand Range's `f_xa/door/_05*` (first written
  here as Bastok's): `toke`/`tobi`/`tome` meshes `sit1`, `tam1`, `kabe`.
- **One-offs**: La Theine's rainbow (`effe/niji`), Misareaux `effe/umi1`, and
  Whitegate `effe/funs` and `effe/1pba`.
- **How the game picks a footstep** (xim ZoneDrawer.emitFootSteps, format
  reference only):
  - The foot touching the ground on the walking movement set fires
    `fses/fefs/0T00`, where T is the ground type in hex.
  - Ground type = the top bit of each of a collision triangle's four uint16s
    (vertex 0, 1, 2, then the normal index), lowest first: 1 path, 2 grass,
    3 sand, 4 snow, 5 stone, 6 metal, 7 wood, 8 shallow water, 9 deep water.
  - Sand and snow also leave a footprint: the shared `fmrk` effect.
- **Stage 1 (built):**
  - `ParsedCollision.terrain` (CollisionParser, merged in ZoneFile).
  - CollisionWorld's BVH is now `indirect: true`, so a hit's faceIndex is the
    parser's triangle; BVH build is still ~0.8 s for Uleguerand's 534k tris.
  - `groundBelow()` returns `terrain`.
  - Census (`?walkdebug=1`, `__collision.terrain`):

    | Zone | Ground types |
    |---|---|
    | Uleguerand Range | snow 44%, stone 52% |
    | La Theine Plateau | grass 37%, stone 47%, path 5% |
    | Tavnazian Safehold | stone 59%, wood 16%, metal 6% |
    | Bibiki Bay | sand 5%, deep water 8% |
- **Blocker for stage 2:** half the footstep generators link *meshes* in the
  shared effects file ROM/0/0.DAT `syst/effe`: `asi1`/`asi2` (footprints and
  rings), `hit7`, `ei31`. Examples are `0300` sand, `0800`/`0900` water and
  `0100` path. `parseSystemEffects` loads only sprites, and mesh links never
  fall back to it, so these are dropped as unresolved (38 of Uleguerand's 46
  unresolved spawns).
  - Same cause elsewhere: Bastok Markets' door meshes, and Whitegate's
    **auto-run** `effe/setr/1fir/lt05..lt16` (mesh `ei30`). Those lamp
    flames probably never draw today.
  - A universal shared-mesh fallback would therefore change what existing
    zones show: sweep before turning it on everywhere.
- **Stage 2 built (2026-10-22): footsteps in walk mode, with Zone effects on.**
  - **Shared meshes:** `parseSystemEffects` now also returns the
    `syst/effe` D3Ms. parseZoneFile appends them under `<system>`, their
    textures joining the pool like the shared sprites. A mesh link that
    misses its own folders falls back to them **only for non-auto-run
    generators**, so nothing already drawn changes.
  - **Triggered mode:** `TriggeredEffects` (WeatherParticles) builds the
    fses/fefs and fser/fefr generators with room for 6 bursts each. Its
    ParticleField runs `triggered`: no clock, and each `childEvents` post
    naming a generator fires one emission there, left in the world, plus the
    generator's birth children.
  - **Relays:** starters that draw nothing (no alpha, no curve, so
    buildSystems drops them) relay their birth children. Sand `0300` →
    `a301` puff; shallow water `0800` → `a802` + `a804`; deep `0900` →
    `a902` + `a904`.
  - **When a foot lands:** Avatar picks the lowest bind-pose bone on each
    side (±z). On Hume male these are 37 and 87, not a matched pair: one sits
    4 cm lower, so comparing foot to foot failed (2 footfalls in 4 s). Each
    foot is now measured against its own lowest point in the clip, which
    resets on idle/walk/run and creeps up 0.5% of height a second. A foot
    lands when its height drops from over 3% to under 0.8% of the model's
    height.
  - **What fires:** `0T00` (T = `body.terrain`, published by WalkCamera with
    `grounded`) is posted at the foot, on the ground. Walking uses fefs,
    running uses fefr.
  - **No character model:** FootstepCadence steps every 1/2 s walking or
    1/3 s running, alternating ±0.15.
  - **Measured** in Western Altepa (`?census=1` → `__steps`): walking 7
    footfalls in 4 s, running 10, each from its own set. Placement checked by
    boosting the puff colour x12 in a still: the two puffs sit where the feet
    came down, behind the walker.
  - **At the data's own strength the puffs barely show.** Sand `a301`: tint
    38,38,28, alpha 16 (0.125), blend 0x48 additive, 0.4 units across.
    Snow's `0400` (alpha 58) is white on white. Same question as light snow:
    a retail reference is needed before any boost.
- **Stage 3 built (2026-10-22): footprints and footstep sounds.**
  - **Footprint.**
    - The data: `syst/effe/fbib/fmrk` in ROM/0/0.DAT, with its keyframe
      `fmrk`. Sprite `fmk1`, a soft round 32 px blob; blend 0x44 (alpha, not
      additive); tint 20,20,20,78; life 180 frames; scale 0.15 x 0.19.
    - Loading: parseSystemEffects reads only SYSTEM_GENERATORS (this one)
      plus its folder's curves. parseZoneFile adds it under `<system>/fbib`
      (SYSTEM_SPAWN_DIR), and zonePick ignores `<system>` so it never
      auto-runs.
    - Firing: Avatar posts it at walking pace only, on sand and snow (xim
      `hasFootMark`), 0.06 above the collision floor (`?printlift=`). The
      drawn ground is a few centimetres off the collision surface, and a
      print at floor height was hidden.
    - Turning: the post carries the walker's yaw; `System.heading` turns the
      particle about the vertical, +π/2 (`?headoff=`).
  - **Two xim rules found here, applied to triggered effects only so far.**
    Both would change effects Ryan has already judged:
    - **Curve start:** colour/alpha curves start from the particle's own
      value, not the curve's first point (`ProgressValueUpdater
      initialValueFn`; `sampleKeyFrames(…, first)`). fmrk's curve is 0 → 0
      and only shows this way. A census of 8 zones found the first point
      differs from tint alpha in 15-205 curves per zone: Castle Zvahl's 190
      `effe/ligt` lamps, Bastok's smoke, Jugner's rain ripples, the thunder
      `lig1`/`thd1`.
    - **Rotation order:** setup flag 0x0200 rotates Z-Y-X, otherwise X-Y-Z
      (`StandardParticleConfiguration.rotationOrder`). We use Z-Y-X for all,
      which stood fmrk on edge.
    - **Next step:** a sweep with both rules applied everywhere, for Ryan to
      judge.
    - **Before/after, 2026-10-22.** `?ximrules=1` (lib/ximRules.ts) applies
      both rules everywhere: particle fields, SkyLayers, Generator water's
      SpawnAnimator, and spawnMatrix. Time-of-day curves are untouched (xim's
      clock updater has no start rule).
      - **Census of affected spawns**, auto-run or weather (scratch
        affected.js):

        | Zone | Changed | What |
        |---|---|---|
        | Castle Zvahl Keep | 190 | `effe/ligt`, fade rule |
        | Bastok Markets | 77 | 53 rotation (`effe/wind` glows), 24 smoke |
        | Lower Jeuno | 57 | `effe/ligh`, rotation |
        | South Gustaberg | 60 | `effe/sibu` 52, `effe/ligh` 8 |
        | Windurst Waters | 41 | `effe/ligh`, `hasu` |
        | Jugner Forest | 41 | weather 23, ponds |
        | Southern San d'Oria | 25 | smoke |
        | Misareaux Coast | 37 | mostly thunder strikes |
        | Lufaise Meadows | 29 | mostly thunder strikes |
        | Whitegate, Beaucedine | 0 | — |
        | La Theine Plateau | 6 | `effe/z_wa` crag circle |
      - **Visible in stills (scratch cmp/):**
        - Castle Zvahl's torches lose most of their big soft halo, and the
          flame shows inside it; consistent over three captures each.
        - Bastok Markets' window glows (`effe/wind`) move: more slits light
          along the wall.
        - La Theine's crag circle (`z_wa/li01`) glows bright pink instead of
          a dark print.
        - No visible change in the framed views of Windurst's lotuses,
          Gustaberg's shore or San d'Oria's smoke.
        - Jeuno's and Jugner's views did not frame the affected effects.
      - **Decided 2026-10-22: Ryan turned both rules on everywhere.**
        `XIM_RULES` is now the default; `?ximrules=0` restores the old
        behaviour, for comparisons.
      - **Regression check:** whole-zone overviews with the rules off and on
        are indistinguishable for South Gustaberg (Generator water with and
        without weather) and Lufaise Thunder.
  - **Footstep sounds.**
    - Sound pointers are 0x3D blocks: `SeSep`, then a u32 id.
      `ParsedZone.sounds` keeps them all, about 900 per zone. The file is
      `sound*/win/se/se{id/1000:03}/se{id:06}.spw`; the sound folders overlay
      like the ROM folders.
    - `.spw` is `SeWave` (vgmstream meta/bgw.c init_vgmstream_spw): fields at
      the BGW offsets minus 4, but channels at 0x2A and block align at
      **0x2C** (0x2B is unknown, 0x10 for ADPCM). Codec 0 is the music's
      PSX_cfg ADPCM; codec 1 PCM16LE; codec 3 ATRAC3 (not handled).
      `lib/bgw.ts decodeSpw`.
    - The name is `0` + ground type (hex) + two digits from the feet
      equipment's info block (movement char, shake factor + 1; xim
      `playFootEffect`). **Read since 2026-10-24** (DatFile
      `readFootSound`, block **0x45** "info": byte 1 movement character, byte
      2 shake factor; characterModel `footSound`). Surveyed over every race's
      feet models: movement 1 for boots and shoes, 2 for sandals and the
      like; shake 0 Tarutaru, 2 Galka, 1 the rest (a few exceptions). Bare
      feet take the race's first feet model; with no character, `12`.
      Verified in Western Altepa (`?census=1&walkdebug=1`, `__setChar`): Hume
      boots 0312 se101008, sandals 0322 se107008; Galka 0313/0323; Tarutaru
      0311/0321.
    - **Foot finder fixed the same day.** It took the lowest bone on each
      side, which found helper bones parked on the ground plane and Galka's
      off-centre bone 105: only Tarutaru and Elvaan males stepped with both
      feet (Hume female never; Mithra, Galka, Elvaan female one foot). Now
      the lowest mirrored pair (same x and height, opposite z), skipping the
      ground plane: the toes on all eight races, which now alternate walking
      and running. `__footScan()` (census) lists every bone's walk range.
      Key events need `walkdebug=1` without pointer lock, and the race's
      motions take ~20 s to load: a harness missing either sees no steps.
    - `lib/footstepSounds.ts` decodes once, caches, and plays through its own
      AudioContext at Scene → Footstep volume (`footstepVolume`, default
      0.6). App passes the install path (`setSoundRoot`).
    - Measured (`?census=1` → `__sfx`): Western Altepa sand `0311` = se100008,
      0.60 s, peak 0.073. Castle Zvahl stone `0511` = se100005, 0.82 s, peak
      0.144. Same decoder as the music, which peaks near full scale, so these
      levels are the recordings'.
- **Stage 4 built (2026-10-22): Scene → Triggered effects (Play / Stop /
  Go to).**
  - **What's listed:** the zone's placed triggered effects, `placedTrigger`:
    not auto-run, and not fses/fser/weat/`<system>`. One entry per folder,
    and only when a root generator sits more than 15 units from the zone
    origin (`PLACED_MIN`). Whitegate's `effe/funs` (0,-10,0) and La Theine's
    `effe/rott` (0,-2,0) are offsets from whatever event starts them; at
    the origin they played inside a building, so they are left out.
  - **The store:** `lib/triggeredEffects.ts`, read by the panel through
    useSyncExternalStore. TriggeredEffects publishes the groups (centroid of
    the root positions, size = the furthest model vertex x generator scale).
  - **Play:** the folder's **roots** (generators no other in the folder
    names as a birth/expire child) run on their own clock, as Zone effects
    runs auto-run ones. ParticleField `running`/`roots` let them fall
    through the triggered branch; children still start by events.
  - **Stop:** clears the folder's particles; Play again restarts from the
    first emission.
  - **Go to:** stands back `max(14, size x 1.3)`, aims at `y + size x 0.4`,
    and tries 8 directions for a clear line of sight. It raycasts **both
    ways**: walls are one-sided, and the outward ray from Whitegate's
    enclosed `effe/1pba` slipped through a wall's back face. With every
    direction blocked, it looks down from high above.
  - **Seen:**
    - La Theine's rainbow (`effe/niji`): a 440 x 240 billboard arc, anchored
      68 units below the ground. `nij1` fades in over 3000 frames, then
      hands over to `nij2` (life 0, stays); `nij3` flashes. Additive 0x48,
      tint 195. With Zone weather's sky the colour bands show; over the
      default pale sky the top burns to white.
    - Castle Zvahl's eight door shimmers (`door/_4i*`): `dis2` distortion
      every 4 frames plus an invisible `cntr`. Only a heat-shimmer warp, so
      it barely shows in stills.
    - Misareaux `effe/umi1`: bright white smoke puffs (`kem1`).
    - Whitegate `effe/1pba`: inside a closed building.
  - **Uleguerand Range's ice doors (2026-10-24).** These were misfiled as
    Bastok's: `f_xa` is the Xarcabard family's folder, and the doors
    (`f_xa/door/_05*`) are in Uleguerand Range (ROM3/0/4.DAT; also Abyssea -
    Uleguerand and Xarcabard [S]). Bastok Markets has no door effects. Their
    meshes are siblings, not ancestors: `sit1`/`tam1`/`tome` D3Ms and the
    zone mesh (0x2E) `kabe` in `f_xa/effe`. Retail looks for a mesh in the
    generator's folders, then anywhere in the zone file (D3M before zone
    mesh), then the shared file (xim resolveStaticMeshLink); ZoneFile now
    does the middle step too, for triggered generators only. `_058/tobi`
    raises an ice wall (`kabe`) across a cave mouth, `_058/toke` drips;
    `_051`/`_055` sit at the origin and are not listed. The wall reads flat
    and bright beside the cave ice: Ryan to judge. Also newly listed: La
    Theine `door/_2u0/niji` (a second rainbow), Xarcabard's `effe/orla`
    (aurora curtains standing on the snow; unjudged) and Bearclaw
    Pinnacle's `effe/kira`.
  - **Go to, same day.** Stands inside the group's nearest draw-distance
    fade (x Effect distance x 0.6): at 39 units the door had faded out.
    Tries rings at 60% and 35% before looking down from above (inside the
    cave every full-distance spot hit rock). Aims 40% up only for
    billboards. A mesh group aims at its vertices' middle, with their
    half-diagonal as size: `kabe` sits 22-27 units off its point, so Go to
    framed bare canyon.
- **Footwear sounds: done 2026-10-24** (above).
- **Stage 2 plan (as written before building):**
  1. Load the system D3Ms too.
  2. Resolve triggered mesh links against them.
  3. Detect foot contact from the avatar's foot bones: a local minimum of
     height on the walk/run motions.
  4. Post `0T00` at the foot as a child event into a ParticleField of the
     fses/fser generators (with their birth children).
  5. Optionally play the 0x3D sounds.
  6. Then a "Triggered effects" list (doors, rainbow) with a Play button, as
     Xim does.
Scene -> Lamp lights (4/8/12/16/24/32, setting `lampCount`, default 12) sets
the pool size; a change rebuilds the pool and recompiles the lit shaders (a
brief pause). Measured 2026-10-10, same view: off 99, 4 = 92, 12 = 75,
24 = 60, 32 = 52 fps.

**Weather sweep, 2026-10-04.** `scripts/weather-sweep.cjs <outDir> [k/n] [ids]`
loads every zone with Zone weather on, steps each weather in place
(`__setScene`, census only), and records per weather: sky layers by kind and
name, particle systems, sky textures missing or swapped for terrain, generator
meshes drawn at the zone origin though every generator places them elsewhere,
renderer errors, look-alike weathers (96px overview diff < 0.6), and straight
seams in two sky-only captures (zone meshes hidden, camera at the zone centre,
pitch 45, yaw 0/180). The seam finder is Sobel on a 3x3 blur, a Hough vote
along each pixel's gradient, then the longest well-filled run, kept only when
**sharp** (change within ±1px ÷ change within ±7px ≥ 0.5, step ≥ 2 levels):
Riverne's seams scored 0.8–1.1, cloud edges ~0.2. Rain streaks and flare quads
still pass; read the saved JPEGs. Two sweeps side by side need `SWEEP_PROFILE`
(own userData) or the newcomer never draws. Diagnostics: `SWEEP_STATES`,
`SWEEP_EXTRA` (query, e.g. `&skyonly=cld2`), `SWEEP_SAVEALL`, `SWEEP_EVAL` /
`SWEEP_EVAL_SKY` (page JS file), `SWEEP_LOG` (console regex). ~40 s a zone with
weather; two shards take ~1.5 h for 286 zones. Fixed from it:
- **Subtractive blend did nothing defined.** three's SubtractiveBlending needs
  premultiplied alpha; without it three logs an error and sets *no* blend
  function, so the mesh inherited the previous draw's. Now `setSubtractive()`
  (spawnStages.ts): ReverseSubtract, src·α, screen alpha kept — D3D's. Riverne's
  Thunder goes from pinkish grey to near-black; Lufaise's wind unchanged.
  (This also made yesterday's Riverne zigzag order-dependent.)
- **Fine-weather hairline in most zones** (Bastok, Batallia, Balga's Dais,
  Gustaberg…): `cld2` (additive ring, v 0..1, texture `fine_a01` 256x128)
  drew its inner rim as a bright hairline — RepeatWrapping blended the
  texture's far edge in. Sky textures now wrap only on an axis the mesh tiles
  or scrolls (UVs outside 0..1, or uvScroll). The ring's soft inner edge still
  scores ~0.75 sharp, step ~3.5 — real, faint, left.
- **Generator meshes at the origin**: with Generator water off every generator
  target was drawn at identity — warp glows, window lights, Al'Taieu's walls,
  ~1,000 meshes in 60 of the first 112 zones. `misplaced` in ZoneViewer skips
  one when every generator using it sits away from the origin (position > 1,
  attached, or following the camera); weather-tagged ones keep their own rule.
  `?keepgenunref=1` restores the old draw. Visible change is small (bits buried
  near 0,0,0).
- **Ceizak Battlegrounds drew as black slabs**: three tree instances parked
  9.9 million units out made the zone 10M across, the far plane 60M and depth
  precision useless. The framing box now ignores placements beyond 100,000.
- **Eastern Altepa's heat sky was a sand dune**: `cld1` asks for `heat
  fine_a01`, which the zone lacks; ZoneFile resolves unknown names to the
  zone's most-used texture (terrain). Sky layers now check the resolved name
  and otherwise take the same leaf from another folder (`fine    fine_a01`),
  or, when no folder has it, leave the piece out (Nyzul Isle drew flat teal
  blocks; Chocobo Circuit's storm loses its dust canopy). Inferred, not
  checked against retail.
- **Sky draw order flipped with the camera** (Ryan, 2026-10-09: Riverne's
  Thunder dark when level, light when looking up). three sorts transparent
  meshes by distance; for camera-riding layers that is meaningless and it
  reversed map1..map3 between pitch 0 and 10. Camera, star, sun and moon
  layers now take a fractional renderOrder in file order (`si / (n+1) * 0.5`
  within their tier); world and child layers still sort by distance. Order
  logged at seven pitches: constant. Six zones' overviews unchanged.
- **Jugner's rain whited out the overview** (2026-10-09). `rai2` is the rain
  mist: render state 0x400, born "10 up, 10 ahead" of the camera, sprite
  `rain_b01` bottom-left quadrant (a soft white puff — the sheet is read the
  right way up: `~1ra` uses the streaks in the top half, `~1h*` the rings),
  scale 5, additive, alpha curve peak 0.1, ~30 alive. The 0x400 base was turned
  with the camera's full basis, so an overview looking down put the puffs
  mid-picture; it now uses the heading only (world up, level ahead). Same
  data in La Theine looked fine only because of its camera angle. The mist
  (billboarded, scale >= 2: `rai*`, `~1r*`) then read too strong at the
  data's alpha; Ryan chose **20%** (35% first, too strong in the app) (`MIST_STRENGTH`, `?wxmist=` overrides)
  from 100/60/35/20% renders — by eye, no retail reference. Snow unaffected.
Not fixed: Altepa's `ka01` (heat, blank texture, alpha curve, fast spin) is
probably a screen-grab shimmer; it draws as a faint colour veil. Altepa's heat
sky is mint green from its own records — not judged.

**Overview fog, 2026-10-04.** Zone weather's fog now starts at the orbit target
in orbit view (the camera distance to it is added to fog start and end;
`zoneFogShift`, which the sky layers subtract), so the point being looked at
reads as the game would show it. "Fog distance" (`scene.weatherFogScale`, 1–10,
default 1 = the game's) stretches the fog for storms that end it ~100 out.

**Dynamic lighting with Zone weather, 2026-10-03.** Zone weather used to force
the Original pipeline. Now `lit` is just `lighting.mode === 'lit'`: Dynamic keeps
its materials, shadows and point lights; the weather still draws sky, fog,
canopies, rain and flare, and `SunLight` takes its colours from the records —
the sun's colour and the game's sun direction by day, the moon's by night,
hemisphere = ambient × 2 (the records' 2x scale), ground half that. Sliders
still scale intensity. Sky IBL is off with weather (it samples the viewer's
own sky). The zone shader's 'ffxi' variant is only used in Original. 2026-10-09:
Dynamic with weather kept the viewer's own height fog (smoothstep, ×0.06 above
its base), so hills stood clear of a storm Original buried; `patchZoneShader`
now takes `gameFog` (= zoneLight) and uses the game's plain linear fog in any
variant. Measured: Dynamic+weather now matches Original+weather's fog, and its
shading matches Dynamic without weather. Ryan: "It looks like it works."

**Emission clocks, lightning and rain, 2026-09-30.** Generators emit on a clock
in their header (body 0x64: u16 variance, u16 frames−1, 9-bit count, flags 0x04
continuous / 0x10 auto-run, 0x20 batched — `Emission` in GeneratorParser). The
sky layers ignored it and looped each particle's life back to back, so Thunder
strobed: Lufaise's `lig1` flash is 30 frames every 2041–2281 (34–38 s), `lig2`
every 201–241 (~3.75 s), the bolt `thd1` 20 frames every 400. Measured after the
fix over 67 s: means 2163 / 225 / 400 frames. A life-0 layer still stands for
good; a layer with a life gets `ceil(life / every)` copies (Lufaise's wind
streaks: four, staggered — they used to pulse on and off). Flashes are born on a
spread (`Spread`: random azimuth, 300 units out, 130 up — xim PositionVariance)
and pushed out with it; they draw after the canopies (drawn first, the clouds
hid them) and skip fog (render state 0x0200). They are dim by design: tint
(60,58,66) — a soft glow in the cloud layer. The bolt has no blend byte, so it
adds (kuluu's default), and retail's 604-unit storm fog mostly swallows it. Not
drawn: the bright strikes in `thdr/kmi1`, `kmi2`, which are scheduler (0x07)
effects, and `lig1`'s child `thd2`, not in the zone DAT.
Rain is a particle system: generators linking type 0x0E draw a 0x21 sprite quad
(`SpriteParser.ts`; Jugner's `rain`, `smok`, `hamo` are cut from `rain_b01`).
`WeatherParticles.tsx` runs them: count × 0.3 for weat/ (kuluu, from
CYyGenerator), spread, velocity, gravity (section-3 0x03), scale growth, life
alpha. The curtain `~1ra` is 299 streaks every 20 frames in a 12-unit ball 30
above the camera, falling 27 units in its 60-frame life — both references put
it there, so it is overhead: look up to see it. Mipmaps off — the sheet is
hairline streaks and averaging erased them. Ripples on the ponds are authored
0.1–0.2 units, too small to see from any distance. Sprite prefabs/spawns are
excluded from the world draw (`sprite`, `link`), so the default view is
pixel-identical (100, 107, 24, 104). Diagnostics: `?census=1` exposes
`__sky`, `__skyEmitters`, `__wxp`; `?skyphi=deg` pins spread azimuths.

### FFXI's zone transparency rule — found 2026-09-27, behind a toggle

**The answer to §4b, §4f and §5a, from kuluu-ffxi** (`dat_mmb.rs submesh_alpha_mode`,
`zone_ffxi.wgsl`; kuluu verifies against FFXiMain.dll). For a zone mesh:

| Condition | Treatment |
|---|---|
| mesh **name** (`SMMBHeader.imgID`, now `ParsedZoneMesh.meshName`) starts with `_` | cutout: alpha test **0.375** on vertex alpha (/128) × texel alpha |
| render-state word has **`0x8000`** | **blended**, no depth write, z-biased over its base ("water/glass") |
| anything else | **opaque — alpha ignored entirely** |

The u16 this codebase calls `blending` is FFXI's **render-state word**. `0x8000`
means blend, and `0x2000` means two-sided (back-face culling when clear). We had
been alpha-*testing* `0x8000` — the opposite of what the game does.

**The signal is the mesh name, never the texture.** That is why all seven
texture-alpha attempts failed. Measured: Ronfaure's `_` meshes are `ron_w01c`/`w03c`
vegetation and `ro_hata`/`hata1` flags; the Gustaberg arch is `gus_to`,
`gus_dai01`… — no underscore, so **opaque**, which is why it is solid stone
in game despite a 98%-clear sheet. Almost every model is a **pair**: an opaque
`0x0000` part and a `0x8000` part on the same texture — `yama_1_m`, `kabe_1_m`,
`san_tower`. Those `0x8000` parts are §4c's terrain overlays.

**Now the default (2026-09-28, Ryan's call after flying both Gustabergs):
Scene → FFXI transparency**, on, with the older Blend terrain overlays toggle
removed. The new default is pixel-identical to the rule-on renders and
`scene_zoneTransparency=false` to the old default (zones 100, 107). As first
built it was a beta toggle, off by default. It implements the rule (it
forces vertex alpha to the /128 scale and supersedes the overlay heuristic).
Measured in West Ronfaure: 9.9% of the view changes, dark pixels 0.78% → 0.26%,
no holes. **Unchecked in motion** — §4c's last blended-overlay attempt made
geometry pop while flying, and this also blends without depth writes.

**Back faces — 2026-11-09 (Scene → Hide back faces, beta, off).** The
rule's third part, never built: without render state 0x2000 the game culls
back faces. Everything had been DoubleSide. Measured: the DAT's front is
three's **back** (in West Ronfaure culling BackSide-only changes 19 pixels
of the default view, FrontSide-only 305,000; 99% of triangles wind against
their stored normals in zones 100, 230, 238). So the setting draws one-sided
meshes as THREE.BackSide; 0x2000 meshes and town interiors (zoneRooms marks
them `room`: merged, their inward walls stand in for the buildings from
outside, and culled they opened holes into Bastok's shops) stay two-sided.
Seen: a camera behind or inside a wall (San d'Oria, Castle Zvahl Keep) now
sees through it to the street or hall beyond; Ronfaure's grass and trees
(`_ron_k01`, `_ron_w04_m`: cutouts without 0x2000) are unchanged from four
sides, so they're built double-faced. **Why it is off:** about 1% of
triangles wind with their normals, inside otherwise normal meshes, and they
vanish: Windurst Waters' bridge-awning chevrons are cut in half and its far
framework goes (backfaces-windurst-awning.png in the repo root, untracked).
Half-chevrons would have been noticed, so the game probably draws them; how
it decides is unknown (a per-triangle flag? a cull mode elsewhere?). Whole
meshes wound backwards are rare (6 of 5,934 placements in West Ronfaure:
san_tower, kake_2; none mirrored). Pixel-identical to before when off.
`?cull=front|back` forces it for comparisons.

**What it does not change:** the Gustaberg arch's two black boxes (0.008
difference) — under the rule they are ordinary opaque meshes, so the game
draws them solid too. They may be real geometry (lantern housings?). Check in
game before hunting further.

**West Ronfaure's pond** is `izu_1_m`–`izu_3_m` (*izumi*, spring): ground parts on
`ron_wf` and pond-bed parts on `ron_riv`, each with a small `0x8000` part that
turns out to be **bank and mud edging**, not a water surface. The rule barely
changes it (0.013). Its water is generator-placed after all — see below.

### Ponds and rivers, 2026-09-27: the water is in the collision data

Ryan's in-game screenshot settled the pond: flat, neutral grey water (65, 66,
68, lighter streaks) about 1.4 units under the grass. Ours was a **dry rocky
ditch** 6.5 units deep. The MMBs are only the bed. (I then claimed no generator
places water there — wrong; Generator water was simply off. See Ryan's verdict.)

**Two traps on the way, both worth remembering:**

- **Isolation captures lie about colour.** The first pond capture (`?pickprefab`)
  showed a pale grey centre. That was our *height fog*: `fogHeightBase/Range`
  and fog density are computed from the framed bounds, so isolating a 7-unit-deep
  object makes its low centre maximally fogged. With fog off the bed is dark,
  darkest where deepest (vertex colour 0.48 at the rim → 0.045 at depth).
  **Judge looks from a full-zone view** — new `?campos=x,y,z` (world units) with
  `?yaw=&pitch=` puts the camera anywhere.
- `ron_riv`'s large clear regions are rock underneath (RGB with alpha forced
  opaque): the texture is not a water sheet.

**The surface height is in the MZB collision objects.** Each collision object
record (the visEntry the grid points at) is a 4x4, its inverse, a 3x3 normal
matrix, then a flags dword at +164 whose **bits 4–25 are a signed water height
/1024**, raw DAT space, 0 = none; only in MZB format version > 0x19 (header byte
3). From kuluu-ffxi `mzb.rs` (`CollisionObjectData::flags`), as a format
reference. `CollisionParser` now returns `waterHeight` per triangle (NaN when
none) and the `[Collision] water` log line lists levels and footprint:

| Zone | Water levels (DAT y) |
|---|---|
| West Ronfaure 100 | -8.60 × 2631 tris — exactly the pond (x −440…−280) |
| East Ronfaure 101 | seven, −58 … −7: the stepped river |
| South Gustaberg 107 | 20.00 (the sea) + 41.6 / 43 / 44.5 |
| Lufaise 24 | 2, 24, 32 |

A collision-water sheet was built on this (`StillWater.tsx`: water triangles
flattened onto their height, rasterised to a 1-unit grid, skipped under
generator sheets, look matched to the screenshot) and **removed the same day at
Ryan's request** — see his verdict below. The parser field and the
`[Collision] water` log stay: cheap, and they confirmed the pond's height.

**Ryan's verdict, same day: Generator water looks much more correct than this
in both Ronfaures** — "the color just needs adjusting". I had missed that the
pond *has* generator water: `f_ro/effe/miz1` holds five generators, `ike1-3`
(*ike*, pond) and `ikm1-2`, all spawning layers textured `kaw1` at DAT y
-8.7/-8.5 (the collision height is -8.6, so the two sources agree). With
Generator water on, StillWater defers 2,600 of the pond's 2,631 triangles to
them. **So collision water is only a fallback** for zones without generator
water, and Ryan had the toggle removed.

**Why the generator pond is too pale: we blend in linear light, FFXI (DX8)
blends in gamma space.** `kaw1` is pure white (RGB 255); the ripples live in its
alpha (mean 64). Each layer's colour is therefore just its tint on the /128
scale — ike1 58 → 0.45, ike2 0.375, ike3 0.53, ikm1 0.84, ikm2 0.77 — a set of
mid-grey veils over a near-black bed. Blending a light veil over black in linear
light comes out far brighter than doing it on gamma values (white at 30% over
black: ~150/255 linear vs ~85/255 gamma). Measured at the pond, full zone:

| Blending | Pond water (mean RGB) |
|---|---|
| Post-processing on (linear HalfFloat target — the default) | 66–92 |
| Post-processing off (three encodes to sRGB before blending — gamma, like DX8) | 56–76 |
| Game, Ryan's screenshot | 65 |

The Gustaberg sea was approved under linear blending: its main sheet is nearly
opaque, where the two methods agree. Its surf is the translucent part, and
under gamma blending it is subtler and the sea darker. **Ryan: "Gustaberg's
water actually looks much better"** that way.

Dead ends, so they are not retried:
- A per-layer alpha exponent (a^2.2, exact only over black) matched the pond's
  brightness but all but erased Gustaberg's surf. Reverted.
- Scene lighting on generator meshes (FFXI does apply it — kuluu
  `zone_ffxi.wgsl` generator chain) cannot explain water-vs-grass: it scales
  both alike, and our default sun brightens rather than darkens (≈1.07 at noon).
- `0x63` + section-3 `0x3F` on these generators is a **time-of-day alpha
  multiplier** (KeyFrame `tika`: 1.28 at midnight → 1.69 → 1.66 → 1.28). It
  makes the pond *more* opaque; not yet applied. `0x2E` in section 3 carries two
  floats (60/120, 80/150, 100/200) — plausibly a distance fade; unread.
- Our Ronfaure grass is itself darker than the game's (lum 40 vs 78), so
  matching water to grass as a ratio misleads. Compare absolute values.

**Built: `GammaBlendPass`** (`lib/GammaBlendPass.ts`). Generator meshes live on
layer 5 (`GAMMA_BLEND_LAYER`). With the composer running, the camera skips that
layer and the pass — the composer's first child, straight after its RenderPass —
encodes the frame to sRGB into a temp target, copies it back over the input
(leaving the input's depth buffer intact, so terrain still hides water), draws
layer 5 with the spawn shaders writing sRGB (`uGammaOut`, set only during the
pass), and decodes to linear for SMAA/AO/bloom. Without the composer (post off,
or no effects) the layer is simply enabled and three's canvas output blends in
gamma natively. The pass is disabled when Generator water is off; that path is
byte-identical to before (max single-pixel 0).

Result: Gustaberg with post on now matches the post-off look Ryan preferred;
West Ronfaure's pond measured 56–76 → still "too light" to Ryan.

**Ronfaure's water is darkened by hand** — `WATER_TONE` in ZoneViewer: tint RGB
×0.65 for generators under `f_ro/effe/` whose texture is `kaw*` (both
Ronfaures' ponds and rivers; waterfalls `tak1`, lamps and flags untouched).
Not decoded — Ryan's eye. Pond now 34–46. The likely real cause is FFXI's zone
lighting, which the game multiplies into generator meshes (kuluu generator
chain) and we do not; if that is ever modelled, remove this entry and re-check.

### Water, 2026-09-27: the placement was never missing — it was unread

**Read this before §0b, §4a or anything about weather.** Three findings, each
measured against retail DATs, and together they overturn "FFXI ships no
placement for its water and weather".

#### 1. Generator chunks place the water, the sky and the lamp glows

DAT block type `0x05` is a **Generator** — an effect emitter. A generator
can spawn a whole MMB and give it a position, rotation, **scale**, colour **tint**
and per-frame **UV scroll**. None of it is in the MZB, which is why the sea
sheets and cloud layers sat unplaced at the origin: they are small tiles the
generator blows up (the Gustaberg sea ×17, the Lufaise sea 140×120) and scrolls.

South Gustaberg's sea is three stacked layers at (476, 24.6, −562): an opaque
dark base and two translucent layers scrolling in **opposite directions** — the
classic FFXI shimmer. **Water gets its translucency from the generator tint
alpha (below 0x80), not from the texture** — consistent with §5a's finding
that the renderer never reads texture alpha as opacity.

Format, from [kuluu-ffxi](https://github.com/jondwillis/kuluu-ffxi) — a faithful
FFXI client in Rust that verifies against `FFXiMain.dll`. It is **GPL-3.0 and
this repo is MIT**, so `GeneratorParser.ts` is an independent implementation
from the documented layout; no code was copied. Credit it in
`THIRD-PARTY-NOTICES.md` before release. Layout is in the file header.

#### 2. A DAT is a directory tree, and chunk names are only unique inside one

Type `0x01` opens a named directory, `0x00` closes it. South Gustaberg has an
`umi3` **terrain** piece in `f_gu/mode` and an `umi3` **water sheet** in
`f_gu/effe`; the wave generators live in `f_gu/effe/nami`. Resolving by name
alone stamped coastline terrain ×17 across the ocean. Generators now resolve
from their own directory outward, nearest match wins. `DatBlock.dir` carries
the path.

**Weather is the same mechanism.** Every sky generator sits under
`<zone>/weat/<state>` — `suny`, `clod`, `mist`, `thdr`, `wind`,
`fogd`. Each weather state carries its own sky layers, with scales and UV
scrolls. That is §0b's missing placement. Not built yet — these are positioned
relative to the sky, not the world.

#### Checked against the game by Ryan, 2026-09-27 — colour, then foam

Ryan's in-game screenshot of the Gustaberg coast: **near-black charcoal water
with faint whiter foam on top**. Stage 1 drew mid-navy with no foam. Three
corrections followed; Ryan confirmed the colour as right after the first.

**Colour.** FFXI multiplies texture × vertex colour × tint, each on the 0x80
scale, in gamma space. Stage 1 dropped the vertex colour (~84 on the sea) and
applied the tint as a linear multiplier. Each factor is now gamma-decoded
separately (multiplication survives the decode). The fringe meshes paired with
each sea sheet carry vertex alpha 0.35–0.59, which is how the sea edge fades.

**Foam is D3M, a second mesh type.** 34 more generators — `effe/umaw` (21
thin surf strips along the coast, tint 188 so they *brighten*) and `effe/uma2`
(13 broad whitecap patches) — spawn the D3M (block `0x1F`) `umw1`, textured
with the foam sheet `umw1` that no zone mesh uses. `D3mParser.ts` reads the
format (independent implementation from kuluu-ffxi's description). D3M meshes
join the prefab list flagged `d3m`: the scoped resolver finds them, the
draw-unplaced-at-origin path skips them, and they are excluded from the
fallback-texture usage count so no default view can shift. Verified 0.000 on
South Gustaberg, Lufaise and West Ronfaure with the toggle off.

**FFXI's texture-stage math, which applies to every generator-drawn mesh.**
Stage 0 is texture × vertex colour (MODULATE2X — folded into the 0x80-scale
vertex colour); stage 1 is × tint with **MODULATE2X on colour and MODULATE4X
on alpha**, each stage saturating. So alpha carries one more doubling than
colour. `applySpawnStages()` patches the material shader to do exactly this. From
kuluu `particle_sim.rs` (CMoD3m ZeroOneTSS). All Gustaberg sea and foam
generators carry blend byte `0x44` (opcode `0x1E`, BlendFuncInitializer:
low nibble 8 additive, 1/2 subtract, 4/6 alpha blend, bit 0x10 opaque), so every
generator mesh is now blended without depth writes, sorted — coplanar sea
layers stack in order instead of z-fighting. Moved the approved sea colour by
0.82/255.

**The foam is faint by design.** The D3M carries vertex alpha 19/128 and the
tints 28–65/128, so even with the MODULATE4X doubling it lands at 6–9% of the
foam texture's own alpha. Isolated from above it draws a clear pattern — surf
lines tracing the coast and soft whitecap patches offshore. Over the sea it is
subtle; Ryan to judge up close. Four of the patches start at alpha 0 and are
not drawn; whatever fades them in (keyframes) is unparsed, and the surf may be
meant to animate the same way.
#### Rolling surf: particle lifetimes and KeyFrame curves

Ryan: "the game does have rolling surf." It animates, and the data says how.

**Emission and life.** Generator body `0x64`: u16 emission variance, u16
frames-per-emission (+1), u8 particles per emission, u8 flags (`0x10` auto-run,
`0x04` continuous singleton). Setup record (section 2 opcode `0x01`) payload
`+30`: u16 **max life in frames**, `+32` variance; **0 = forever** (xim: "singleton
particles, like the sea"). Gustaberg: the sea, and 9 whitecaps, live forever; the
21 surf strips live **1000 frames and re-emit every 998** — one wave per strip,
looping every ~16.7 s at 60 fps; 4 whitecaps live 2300–10000 frames.

**Sections, by body offset** — `0x70` section 1, `0x74` section 2 (initializers:
setup, rotation, scale, tint, blend, KeyFrame bindings), `0x78` section 3
(per-frame updaters: UV velocity `0x27/0x28`, curve samplers), `0x7C` section 4 (on
death: `0x05` relife). Offsets in the header count the 16-byte chunk header.

**KeyFrame bindings.** Section-2 opcodes `0x21–0x2F` bind a KeyFrame chunk (4-char
id at payload+4) to a channel: position XYZ, rotation XYZ, scale XYZ, colour
RGBA (`0x2D` = alpha), **`0x2E` = texture U**, `0x2F` = texture V. Each has a
section-3 sampler `0x12` lower (`0x1B` alpha, `0x1C` U). kuluu stops at `0x2D`;
the U/V entries are from xim — `ParticleGeneratorParser.kt` in
[Heyrio/FFXI-BROWSER-GAME](https://github.com/Heyrio/FFXI-BROWSER-GAME), also
GPL-3.0, read as a format reference only.

**KeyFrame chunks** (block `0x19`): (time, value) f32 pairs, time 0 → 1 over the
particle's life, ending at 1; padding after. Both Gustaberg curves are bells:
`ngpu` (surf U) 0 → 0.36 → 0, `naa1` (whitecap alpha) 0 → 0.16 → 0. Alpha curve
values are tint alpha on the byte/255 scale.

**What the surf is:** the foam texture sliding 0.36 of a tile across each strip
and back, once per 16.7 s, while the four fading whitecaps breathe in and out on
their own periods. `SpawnAnimator` samples alpha/U/V by `frames % life`. Only
those three channels are wired; the rest of the table is parsed into
`tracks` and waiting. Verified: foam differs by 3.85% of pixels between t = 11 s
and t = 21 s; default view still 0.000. **Effect frames are 1/60 s** — first built
at kuluu's 30, and Ryan saw the surf at half the game's speed. xim's
`Fps.internalFps = 60.0` is the reference. Doubled at Ryan's request, and he confirmed the speed looks right.
#### 3. The block cap was silently truncating 36 zones — fixed

`ZoneFile.parseBlockChain` stopped at 2000 blocks. **97 of 285 zone files are
longer** (Pso'Xja: 4195). In 36 the cut fell before real content: Northern San
d'Oria lost 84 meshes, Sealion's Den 63 textures and 63 meshes, Yuhtunga Jungle
33 meshes, Newton Movalpolos 27 and 27. A lost texture also sends every mesh
that names it to the fallback sheet, so some "wrong texture" reports may be
this. Lufaise lost 117 generators including the one that places its sea.

Cap raised to 20000 with a warning. **This changes the default render for those
36 zones**, for the better: Northern San d'Oria goes from 2,202 placed objects
to 3,917 and gains Château d'Oraguille's spires and the long bridge (44% of the
view changed). West Ronfaure and South Gustaberg, under the cap, re-verified
byte-identical.

`DatFile.ts` had its own cap of **500** for model and animation DATs. **Checked
2026-09-28 and cleared as a suspect**: a header-only walk of all 52,876 DATs in
the retail install found 373 past 500 blocks — 237 zone files (ZoneFile's reader,
cap 20000), 30 mesh-less files in ROM/296–300 with two animation blocks after
block 500, and 4 with only textures after it. **No mesh-carrying file exceeds
500**, and the model browser refuses mesh-less files, so nothing loadable ever
lost data to this cap; it does not explain the wrong-animation reports. Raised to
20000 with a warning anyway, matching ZoneFile. To re-run the census, walk each
file's headers only (name 4 bytes, then a u32: type = low 7 bits, size = bits
7–25 × 16) — the whole install takes a couple of minutes.

#### `?genspawn=1` — stage 1, off by default

Draws generator-placed meshes at their transform, tinted (0x80 identity),
translucent below alpha 0x80 with depth write off, UV-scrolled at 30 frames a
second. `drawsInWorld()` excludes the `weat/` tree, camera-following
generators, and alpha-0 tints. Every drawn mesh logs `[GENSPAWN]` with its
prefab index, so `?pickprefab=` can isolate it; `?pick=` frames generator
placements too.

| Zone | Result |
|---|---|
| South Gustaberg | **A sea where there was void**, meeting the cliff bases. 8 meshes, 15.8% of the view |
| Lufaise Meadows | Sea covers the east horizon; 34 meshes. First pass stood the sun sheet 80 units tall mid-zone — fixed by excluding `weat/` |
| West Ronfaure | No generator water. **Its pond is MZB geometry** (`ron_riv`) — a separate problem |

**Open, in order:**

1. **Lufaise: a bright white patchy shape, top centre of the default view, new
   with `?genspawn=1` and unidentified.** Find its `[GENSPAWN]` line before
   trusting the stage.
2. **Alpha-0 spawns are left out** — 123 in Lufaise. They start invisible and
   something fades them in, presumably a keyframe track (section 2/3 opcodes,
   not parsed). Some water layers are among them (`umi2`/`umi3` in Lufaise and
   Misareaux).
3. **Scroll unverified in motion.** Stills cannot see it; check by hand.
4. No fog on spawned meshes — kept out of `patchZoneShader`, which assumes vertex
   colours; a failed compile drops draws silently.
5. Euler order `ZYX` is borrowed from the MZB convention. Every water spawn so
   far rotates about one axis only, so it has not been tested.
6. Build the sky stage from `weat/<state>` — that is weather.
### What is live and worth picking up

| | Status |
|---|---|
| **Materials from the alpha profile** | **Built and measured 2026-08-18. The classification ships; the material change does not.** Every texture now carries an `alphaProfile` and the census is one harness run away, but driving materials from it fails in both directions — read "What the alpha profile actually settled" below before touching this again |
| **4c — pale ground squares** | **Fixed** — vertex alpha never reached the GPU (see §4c). Fixed by the FFXI transparency rule, confirmed by Ryan and the default since 2026-09-28 |
| **4e — white screen with bloom** | Not reproduced. Needs Ryan to say *where* it happens |
| **Weather placement** | Textures are now correct; **placement is still absent from the zone files**. Do not confuse the two — §0b |
| **Model viewer animations** | On Ryan's own known-issues list. POLUtils' TetraViewer is the obvious reference, and unexamined |
| **Diorama** | Still the only unstarted roadmap item that builds rather than debugs |

### What the alpha profile actually settled — measured 2026-08-18

The plan agreed on 2026-08-17 was to classify every texture from its alpha and
let the renderer pick materials from the class instead of `prefab.blending > 0`.
**The classification was built and it is right. Using it to pick materials is
wrong, in both directions, and both are now measured.**

**What shipped, and is worth keeping:**

- `ParsedTexture.alphaProfile` — `cls` plus the raw `clear` / `partial` /
  `opaque` shares, computed in `TextureParser.computeAlphaProfile` where the
  pixels already are. Every decode path in `TextureParser` and `MinimapParser`
  goes through `makeTexture`, so no path can omit it.
- `ParsedZone.textureNames` — the DAT's own name per texture index. Prefab
  `textureName` only names sheets some mesh uses, which is why the first
  census reported half its rows as `#28`.
- `[ALPHAPROFILE]` under `?census=1`, `scripts/alpha-profile.cjs` for the
  census across zones, and `scripts/img-diff.cjs` for the numeric comparison
  that has been rewritten ad hoc a dozen times.

The numbers reproduce the ad-hoc census exactly — `gateston` 98.2% clear,
`gus_04` 87.3%, `gu_to01c` 84.2%, `kabe` 56.6%, `effect mwr1` 95.1%
partial, `umsb` 97.5%. The decode and the measurement are not in question.

**Watch the opaque threshold.** A texel counts as opaque at **224, not 250**:
nibbles 7 and 8 are FFXI's dithered opaque pair and 7 decodes to 224. Counting
only >=250 puts ~70% of every terrain sheet in the partial bucket and calls the
whole world translucent. That is the same misreading §5a chased for months, one
layer down.

**Why the census population changed.** The old ad-hoc pass counted 47 DXT3
textures in South Gustaberg; the harness reports 90 textures, 81 of them DXT3.
The extra ones are the effect, weather and sky sheets merged from companion
DATs, most of them used by no mesh in the zone. Same textures, wider net.

#### Direction 1: cutout -> alpha test shoots terrain full of holes

`?matprofile=1` implements the agreed plan — cutout alpha-tests, translucent
blends, solid does neither. In West Ronfaure, same view, preset 0:

> **mean abs difference 3.167 of 255, 9.02% of viewport pixels changed** — and
> the screenshot shows sky and water through the ground across the whole zone.

The cause was predictable from data already in this file, and was predicted
before the run: **`ron_kab0` measures 94.4% clear and is used by 56 meshes**,
and §5a records that exact sheet rendering as solid ground, sampled over its
full UV range. It classifies `cutout` under any clear-share threshold. South
Gustaberg's ground atlases say the same thing more quietly — `gus_01` 23.2%,
`gus_03` 22.3%, `gus_07` 34.5%, all terrain, all used by dozens of meshes.

**This is the sixth failure of clear share as a cutout signal**, after the five
in §4b, and the first that was predicted rather than discovered. Clear share
does not separate cutouts from terrain, and nothing derived from it will. Do
not propose a different threshold; `ron_kab0` defeats every one of them.

#### Direction 2: translucent -> real blending changes nothing visible

`?matprofile=2` applies only the translucent half, the class no reading of
the data disputes. Measured against baseline:

| Zone | mean abs difference | pixels changed |
|---|---|---|
| West Ronfaure (100) | **0.000** | 0.00% |
| Lufaise Meadows (24) | **0.000** | 0.00% |

Not a subtle change — no change at all. `[CENSUS]` says why: in Lufaise every
translucent sheet that any mesh uses sits on **unreferenced, `skip: true`
geometry parked at the origin** — all 8 `effect kaw1` prefabs, `strm`,
`shir`, `uturo6`, `nam1`. That is the weather and effect set of §0b,
which FFXI ships no placement for. The one class that is unambiguously correct
lands almost entirely on geometry the zone never draws.

#### Second round: the flag, the conjunction, and where the class actually lands

Three more things were tried the same day, after the two above. None of them
rescues the plan, and together they close it off properly.

**1. `?blendexp` was re-run on the corrected alpha, because §4f said to.**
§4f measured blending as worse and concluded "alpha first, blending second" —
but that measurement was taken while an opaque texel still decoded to 119 of
255. The alpha is right now, so the experiment was repeated. West Ronfaure,
same view, against baseline:

| | mean abs difference | dark px |
|---|---|---|
| baseline | — | 0.78% |
| `?blendexp=1` | 1.023 | **1.39%** |
| `?blendexp=2` | 1.606 | **1.35%** |

Still darkens, in the same direction and for the same reason. **§4f no longer
has an open action item** — fixing the alpha did not change its verdict.

**2. The conjunction — flag AND profile — is a no-op.** `?matprofile=3` lets
the flag decide *whether* a mesh is special and the profile decide *how*, which
is the one combination neither §4f nor mode 1 tested: it never touches a mesh at
flag 0, so `ron_kab0` ground can never be alpha-tested. It measures **0.000**
in West Ronfaure and Lufaise. That is real, not a broken switch — mode 1
reproduces its 3.167 / 9.02% exactly under the same build. Mode 3 is a no-op by
construction: flagged cutouts already alpha-test today, flagged solids have no
clear texels for the test to discard, and flagged translucents are the case
below.

**3. The translucent class has almost nothing drawn to act on.** The harness now
separates *used by a mesh* from *drawn* — referenced by an MZB instance rather
than parked. Across six zones (100, 107, 24, 25, 103, 130):

> **126 translucent textures, and exactly 2 of them are drawn** —
> `model hyousiki` in West Ronfaure (a signpost, 2 meshes, 92.1% partial)
> and `model ten` in Misareaux (3 meshes, 100% partial, flag 0x0 so even
> mode 3 would not touch it).

Every other translucent sheet in all six zones is weather and effect geometry
that FFXI ships no placement for. **The one class the data is unambiguous about
is a §0b problem, not a materials problem.** That is the finding worth keeping
from the whole exercise.

**POLUtils cannot answer this one.** Its source was checked for render state:
TetraViewer is a thin data-file viewer, and there is no zone mesh renderer,
no D3D render state, nothing about alpha test or blend mode anywhere in the
repository. It is an oracle for *decoding*, which is what it already settled.
Do not go looking there again for how to *draw* this geometry.

#### The Ashita private-server tools — read 2026-08-18, and worth knowing about

Ryan supplied two more references, both about eight years old:
<https://git.ashitaxi.com/PrivateServerTools/MapLib> and
<https://git.ashitaxi.com/PrivateServerTools/MapViewer>. They are small C++ /
Direct3D 9 projects. What they gave, and did not give:

**They independently confirm the MMB layout this codebase parses.** MapLib's
`ParseObject` walks exactly the structure `MmbParser` walks — name at 0x20, a
flag deciding a 0x20 / 0x40 / flag*4 skip, then per strip a 16-byte texture name,
`short vertexCount` at +16, vertices at +20 with a **36-byte stride**, then
an index count and 16-bit indices. Our stride, offsets and triangle-strip
handling all match a second implementation. That is reassuring and it is the
first outside confirmation the geometry path has ever had.

**Neither tool reads the blending field.** Both step over the two shorts at +16
as a single 4-byte skip. Whatever `blending` means, it was not needed to draw
a zone recognisably, and no outside source explains it yet.

**MapViewer alpha-tests everything, globally, at `ALPHAREF 0x80` with
`D3DCMP_GREATER`.** That is FFXI's 0x80 convention again, this time as a
render state rather than a decode rule. Its commented-out texture path also
shows the intended stage setup: `MODULATE2X` for colour and **`MODULATE4X`
for alpha** — effective alpha is vertex alpha times texture alpha, scaled back
up — with `SRCALPHA/INVSRCALPHA` blending for DXT1 sheets.

**It does not resolve the contradiction, and here is why it cannot.** Under any
of those rules a texel at nibble 0 fails the test, and multiplying by vertex
alpha cannot rescue a zero. `ron_kab0` is 94.4% nibble 0 and **56 drawn
meshes name it explicitly** — that was checked directly, because the obvious
suspicion was that they were untextured meshes inheriting the zone fallback
sheet. They are not: West Ronfaure has 17 blank-name meshes in total and they
all resolve to `ron_wf`, not `ron_kab0`. So the file really does put a
94%-clear sheet on 56 drawn meshes, and a viewer that alpha-tested them at 0x80
would put 56 holes in West Ronfaure.

The conclusion that survives: **FFXI must be deciding per mesh, and `blending`
is the only per-mesh field there is.** Today's rule already alpha-tests every
flagged mesh, so mode 1's new holes came specifically from the *unflagged*
`ron_kab0` meshes. Whatever the flag means, "alpha test when set" is closer
to right than anything measured since.

#### The pick framing was broken, and fixing it identified the geometry

**`?pick=` framed prefab-space bounds.** That is correct for the weather and
effect prefabs it was written for — they are unreferenced and draw at identity —
and wrong for everything else. A referenced prefab is drawn once per MZB
instance through `inst.transform`, so the camera was aimed at wherever the
untransformed copy would sit, usually empty space. `?pick=ron_kab0` reported
sensible bounds and rendered a blank viewport while 93 placements were on screen
somewhere else entirely.

Fixed: bounds now come from the eight corners of each picked prefab through each
of its instance matrices, falling back to identity for unreferenced picks. The
log says which case it took — `93 instance placements, 0 drawn at identity`.
**Any earlier conclusion drawn from `?pick=` on referenced geometry is
suspect**, including the weather work if it ever picked a placed prefab.

#### What the sheets actually are, and a threshold that looked right for an hour

With framing fixed, two identifications:

- **`ron_wf` is the entire West Ronfaure floor** — 81 prefabs, **1098
  placements**, the whole landmass with its paths and river. It is 27.4% clear
  and classifies `cutout`. It is also the sheet every blank-name mesh in the
  zone falls back to. **This is the sheet that mode 1 shot full of holes**, not
  `ron_kab0`.
- **`ron_kab0` is a stone wall** along the ridge — 56 prefabs, 93 placements,
  94.4% clear.

**A 50% threshold was tried on the strength of that, and it is wrong.** From
directly overhead the wall reads as a line of posts with gaps between them, and
the split looked clean: holes-in-the-middle objects above 50%, terrain below
40%. Alpha-testing at 0.5 keeps the terrain intact (3.02% of pixels changed, no
speckling) — and punches **rectangular holes clean through the wall**, which the
baseline draws as solid stone. The overhead ticks are buttresses, not gaps.

So a sheet that is **94% clear and drawn as solid stone** sits in the same band
as gates and foliage. That is the seventh failure of clear share, and the first
with the geometry identified by eye rather than inferred. §5a's `ron_kab0`
observation was right in substance — a 94%-clear sheet on solid surfaces — and
only wrong in calling it ground.

**The threshold is back at 0.05**, where the census in this file was taken. It
labels a diagnostic and must not pick materials.

#### What the 98%-clear sheets actually are — and why the class is dead

With `?pickinst=N` added (frame a single placement; the whole set renders as
specks when a sheet has 81 of them), the two extreme cutout candidates were
isolated:

- **`gateston` (98.2% clear, South Gustaberg) is a stone archway** with hanging
  banners — the Bastok-side gate. It draws as **solid stone**, correctly, and it
  carries **two black rectangles floating above the pillars**. That is §4b's
  black-box artifact, isolated and photographed for the first time.
- **`guard_b` (98.8% clear, West Ronfaure) is a wooden watchtower** — a tapered
  frame with cross-bracing. Its open panels **already render see-through and
  correct** under today's rule.

So in the 94-99% band sit three objects needing three different treatments: a
wall that must stay solid (`ron_kab0`), an arch that must stay solid but has
invisible quads that must go (`gateston`), and a tower that must be open
(`guard_b`). **The cutout class is not empty — membership in it simply does
not determine treatment.** That is the end of the texture-wide idea, and it is
now shown with pictures rather than percentages.

#### Per-mesh alpha: two estimators, and a discrepancy left open

`?matprofile=4` asks what each mesh samples through its **UV bounding rect**,
and `?matprofile=5` asks the same at **triangle centroids** (`?meshclear=` sets
the threshold, default 0.95; `?vflip=1` flips the sampler's v axis). The
motivation is sound — an atlas carries the arch and its black boxes in one
sheet, so only a per-mesh question can separate them.

Result: **both delete the black boxes, and both pinhole the arch.** West
Ronfaure at mode 5, centroids, 0.95: 3.02% of pixels changed and dark pixels
rise 0.78% to 1.62%.

**The discrepancy is resolved, and the sampler was right.**
`scripts/uv-alpha-dump.cjs` dumps a mesh triangle by triangle with the RGBA it
reads. Prefab #116, the arch body, 356 triangles, blend 0x0000:

> **alpha 0 at 100% of centroids, and 100% of those texels carry a non-black
> colour** — rgba(156,150,140,0), rgba(161,153,148,0), stone grey throughout.

There was never a disagreement between sampler and GPU. The sheet keeps its art
in **RGB** and something else in **alpha**, and the arch draws as solid stone
because the default material never consults alpha at all. This is §5a's thesis
shown directly on identified geometry, which it never was before.

It also explains the speckling. An alpha test compares the GPU's *filtered*
sample: mipmapping averages in the ~1.8% of texels that are not zero, so most
pixels survive the test and only the deepest-zero patches are cut. A point
sample sees one texel; the GPU sees a neighbourhood. **Every clear-share
measure in this file — mine and §5a's — has been measuring a channel the
renderer does not read.**

#### Mode 6: safe, and not yet sufficient

If the black boxes are meshes sitting in genuinely dead sheet space, the measure
that separates them from art is not *how clear* the footprint is but whether it
holds **any live texel at all**. `?matprofile=6` alpha-tests a mesh only when the
maximum alpha over its UV rect is zero.

| | result |
|---|---|
| West Ronfaure, whole view | **0.000** mean difference, 12 meshes tested — art untouched, by construction |
| Gustaberg arch, isolated | **no speckling** — the arch is clean where modes 4 and 5 pinholed it |
| The two black boxes | **still there** |

So mode 6 is the first rule that cannot damage anything, and it does not yet fix
the thing it was built for: the black-box meshes have a live texel somewhere in
their UV *bounding rect*, which is far coarser than their triangles.

**Next step, and it is one flag away.** `uv-alpha-dump.cjs` picks the largest
drawn prefab; teach it to take a prefab index and dump **#128** — 8 triangles,
blend 0x8000, uv[0.00,0.50]x[0.50,1.00], the shape and size of a black box. Two
outcomes, both decisive: if it samples alpha 0 over *black* RGB then the boxes
are dead quads and a per-triangle max fixes them; if it samples real colour then
they are art being drawn where FFXI hides it some other way, and no alpha rule
will ever remove them.

**Note the profiling cost.** Scanning every texel of every prefab rect stalled
the zone build long enough that the harness captured an unrendered frame — 99.8%
black, a measurement of nothing. The scan is now subsampled on a 128 grid. If a
per-triangle version follows, watch this again.
#### Hunting the black boxes: three causes ruled out on the exact geometry

The dump was pointed at the suspects. All nine `gateston` prefabs in South
Gustaberg, sampled at their triangle centroids:

| | tris | blend | mean RGB | vertex colour | vertex alpha |
|---|---|---|---|---|---|
| #27 | 44 | 0x0000 | 98 | 0.502 | 0.502 |
| #95 | 32 | 0x0000 | 124 | 0.502 | 0.502 |
| #97 | 32 | 0x0000 | 126 | 0.502 | 0.502 |
| #99 | 64 | 0x0000 | 126 | 0.502 | 0.502 |
| #112 | 40 | 0x0000 | 109 | 0.502 | 0.502 |
| #116 | 356 | 0x0000 | 138 | 0.394 | 0.998 |
| #128 | 8 | 0x8000 | 142 | 0.451 | 0.480 |
| #156 | 78 | 0x0000 | **58** | 0.502 | 1.000 |
| #278 | 64 | 0x0000 | 143 | 0.716 | 0.502 |

**Not the alpha.** Every prefab reads mean alpha 0. The channel says the same
thing about the arch, the banners and the boxes alike.

**Not the vertex colour.** The obvious second suspect — this project has seen
0.07 vertex colours on the pond bed — is flat 0.4-0.7 across all nine. Nothing
is being multiplied to black.

**Not the blend flag.** Eight of nine are 0x0000; the one 0x8000 (#128) samples
the brightest stone of the set.

**And not #156, the one that looked guilty.** At mean RGB 58 it is half as
bright as anything else, so it was isolated with the new `?pickprefab=` switch:
it is a small dark brazier or post, not a rectangle. **The black-box prefab is
still unidentified among the nine** — but it is now a bounded question, with
`?pickprefab=N` and `?pickinst=N` to walk them one at a time, and three
mechanisms already eliminated on the exact geometry rather than in the abstract.

Whatever hides those quads in the real game, it is not in the texture alpha, not
in the vertex colour and not in the blend flag — which is every per-mesh channel
this parser currently reads.

#### Where that leaves it

The profile is right, the renderer's use of it is not, and the two halves fail
for unrelated reasons. Options, none of them started:

1. **Accept it as data, not as a material selector.** Alpha-testing at 0.1 is
   "ignore the channel", which is what terrain needs; the profile stays a
   diagnostic. After five experiments this is the honest reading, and it costs
   nothing — the classification is already built and useful for hunting.
2. **Find a per-mesh signal.** Every attempt so far has measured the *texture*.
   `lat_wf` (§4b, pale slabs) is 49.6% clear across 220 meshes in Lufaise, so
   that sheet is shared between the waterfall and things that are not it — the
   discriminator, if one exists, is on the mesh or its geometry, not the sheet.
3. **Chase water through placement, not materials.** The translucent class is
   correct and its geometry is unplaced — 2 drawn sheets in six zones. Every
   material scheme downstream of it is blocked on §0b, not on the alpha. If
   the water and spray of §4a are ever to look right, the missing half is
   *where FFXI puts this geometry*, and no amount of material work substitutes
   for it.

`?matprofile=1|2|3` stays in the tree so none of the three is retried blind.

### Finished 2026-08-17, do not redo

- **Area maps** — Models → Maps, 191 zones, a page per floor, Save PNG. Decodes
  **byte-exact against POLUtils**. §3.
- **Map view fixed scale** — captures of different zones share one scale, so they
  stitch without rescaling. §3.
- **Update check** — GitHub releases, silent on failure, verified delivering
  0.1.2 → 0.1.3 → 0.1.4 against the live API. §3.
- **0xB1 palette decoding** — shared by `TextureParser` and `MinimapParser`;
  fixed the weather and effect textures. §3.
- **DXT3 alpha on FFXI's 0x80 scale** — and the census of what the channel
  actually holds. §3.
- Info icons on every setting, expansion labels in the zone list, anisotropic
  filtering, licence and notices, the app icon and its three-step build. §3.

### Releasing

Version lives in `package.json` and drives the artifact names. The build is
three steps because the icon cannot be embedded the normal way (§3):

```
npx electron-vite build
npx electron-builder --win dir --config electron-builder.yml
node scripts/set-icon.cjs          # never pipe this — its exit code matters
npx electron-builder --prepackaged release/win-unpacked --win portable nsis --config electron-builder.yml
gh release create v0.1.N --target main --title "FFXI Explorer 0.1.N" --notes-file <notes> release/FFXI-Explorer-0.1.N-setup.exe release/FFXI-Explorer-0.1.N-portable.exe
```

Name the two files: `release/` keeps every earlier version's installers, and
a `release/*.exe` glob would upload them all to the new release. Push main
first (`--target main` tags what GitHub has).

**Close the app first** — a running instance locks the exe and `rcedit` fails.
Verify afterwards by extracting the icon from both artifacts, launching the
packaged build, and checking the release anonymously (an unauthenticated fetch
of `releases/latest`, not `gh`, which authenticates as Ryan and always succeeds).

### Diagnostics available

All are query params on the built app; `scripts/smoke.cjs` passes them through
`EXTRA_QUERY` and its console filter already includes every tag below.

| Switch | What it gives |
|---|---|
| `?census=1` | `[CENSUS]`, `[BLENDHIST]`, `[ALPHAHIST]`, `[ALPHAPROFILE]`, `[CUTOUT]`, `[UVALPHA]`, `[UVSTRADDLE]`, and exposes **`window.__zoneData`** — the whole parsed zone, for any harness |
| `?matprofile=1..6` | Pick materials from alpha: `1` full, `2` translucent only, `3` conjunction with the blend flag, `4` per-mesh over the UV rect, `5` per-mesh at triangle centroids, `6` per-mesh footprint maximum. **1-5 measured and rejected; 6 is safe but does not yet fix the black boxes** — see §0 |
| `?meshclear=<0..1>` `?vflip=1` | Mode 5 threshold, and a v-axis flip for its sampler |
| `?pickinst=N` | With `?pick=`, frame a single placement instead of all of them. Wraps, so a harness can walk them |
| `?pickprefab=N[,N]` | Isolate prefabs by **index** rather than texture name — the handle you want once a dump has narrowed nine prefabs on one sheet to one suspect. Takes precedence over `?pick=` |
| `?pick=<substr>` `?pickaxis=` | Draw only matching prefabs, framed. How the weather geometry was identified |
| `?valpha=off\|direct\|double` | Override the terrain-overlay alpha reading |
| `?uvfix=1` | Tested and rejected for 4c; kept so it is not retried |
| `?blendexp=1\|2` | Global blend-flag experiment; made things worse, see §4f |
| `?music=1` | Start music at launch; every state change logs `[MUSIC]` |
| `?updatetest=1` | Show the update popup against a fabricated release |
| `?nowater=1` `?nounref=1` `?walkdebug=1` `?modeldebug=1` | Older switches, still good |

Two renderer hooks exist for harnesses: **`window.__parseTextures(buf)`** and
**`window.__parseMinimap(buf)`**, both live whenever an install path is set.

---

## 0b. Weather — identified, built, and deliberately parked

**The census is done and the geometry is identified. What remains is deciding
how to present it — and that is blocked, see below.**

Steps 1–3 of the old plan were carried out on 2026-08-09. The findings below
replace the guesswork; read them before touching anything.

### What the census established

New tooling, all of it kept:

| Switch | Effect |
|---|---|
| `?census=1` | Logs `[CENSUS]` — every unreferenced prefab with its full texture string, material index, whether that material resolves, texture size, bbox and centre |
| `?pick=<substr>` | Draws **only** prefabs whose texture string contains the substring, terrain included, and frames the camera on them. Bypasses `isSkyWeatherMesh`, so it can look at hidden geometry |
| `?pickaxis=x\|y\|z` | Overrides the view axis the pick chooses |
| `scripts/weather-census.cjs <out.json> [N \| zone names…]` | Runs the census over many zones and writes the raw JSON so the analysis can be redone without another sweep |

**1. Every texture resolves. The parser is not at fault.** Abdhaljs
Isle-Purgonorgo, Misareaux Coast and Riverne - Site #A01 report **0 prefabs with
no usable texture** between them. The old note's leading worry — that these draw
with the fallback texture — is dead. Whatever the first investigation saw as a
yellow-and-black checkered patch, it was not a texture resolution failure.
**Do not spend time on the parser.**

**2. The state/element grid holds, and it is much larger than the word list.**
Confirmed vocabulary, from the census plus visual isolation:

| Token | Meaning | Token | Meaning |
|---|---|---|---|
| `suny` | sunny | `kumo` / `kumori` | 雲 cloud / 曇り cloudy |
| `clod` | cloud | `niji` | 虹 **rainbow** |
| `thdr` / `kaminari` | thunder / 雷 | `yuh1` `yuh2` `yuhi` | 夕日 **sunset** |
| `fogd` | fog | `even` | evening |
| `mist` | mist | `taki` / `kawa` / `umi` | 滝 waterfall / 川 river / 海 sea |
| `wind` | wind | `strm` / `stomsy` | storm / storm sky |
| `fine` | fine | `tenkyu` | 天球 celestial sphere |
| `dark` | dark | `cldsea` | cloud sea |
| `star` | stars | `skywll` | sky wall |
| `warp` | warp light pillars | `baha` | Bahamut (Misareaux/Riverne only) |

**3. All of it is a parked prefab library, not placed scenery.** This is the
single most important thing on this page and it was established last, by
measuring centres rather than reading names.

Every unreferenced group in every zone measured sits **at the zone origin**.
Misareaux Coast spans x[-560,840] z[-563,760]; its unreferenced groups centre
at: `effect` (4,-5,1), `clod`/`wind` (2,-17,-3), `bahakumo` (0,0,0),
`kaminari` (0,3,1), `niji` (0,-17,-12). Riverne's spread out to at most 23 units
from origin against a zone spanning x[-884,966].

That is the "area where the dome used to be" Ryan described: a storage yard at
the origin holding everything the client instantiates at runtime — weather
states, effects, cutscene geometry. **Their placement is not in the MZB instance
list**, so drawing any of them at identity piles them at the origin. That is
exactly the artifact in Ryan's rainbow screenshot.

**A correction, because it shaped a code decision.** An earlier revision of this
file claimed Riverne's 142 unreferenced `model  …` prefabs (`ba_wal01`,
`lat_wf`, `jug_wk*`) *are* the floating islands, and that a filter catching
`model` would delete the zone. **That was wrong.** They cluster at the origin
like everything else; the islands come from the 18,053-entry instance list.
Rendering Riverne with `?nounref=1` — every unreferenced prefab dropped —
changes the frame by a mean absolute difference of **0.256 out of 255**.

`NEVER_WEATHER` still excludes `model`, but for the modest reason that it names
a geometry template rather than a weather state, not because the zone depends
on it.

**4. The two-field theory is proven by a duplicate.** Misareaux holds the same
rainbow mesh twice — `effect  niji` (#581, caught by the filter) and
`niji  niji` (#502, missed). Same size, same 88 vertices, same 32×32 texture.
The identity really can sit in either field, and the current word list only
catches it in one.

### What each thing turned out to be

Verified by isolating it with `?pick=` and looking:

- **Misareaux's rainbow** is `niji  niji` — a flat card, 0 units thick in X,
  90×95. It renders correctly and beautifully. This is what Ryan photographed;
  it is visible in the zone today because `niji` is not in the word list.
- **Purgonorgo's "lava"** is not lava. It is `even  yuh1` / `even  yuh2` /
  `even  kuro` — **evening/sunset sky glow**, built as flat concentric annular
  sectors lying horizontally (height 0–1). Orange with red streaks, plus brown
  and mottled bands. Seen from below in a zone it reads as sunset colour across
  the sky; seen from above in isolation it is obviously a set of rings.
- **Riverne's `kumo  skywll`** (50 prefabs) is the **cloud sea floor** the
  floating islands sit above.
- **`cldsea  rond`** is a shallow cloud **basin**, not a funnel — checked from
  the side with `pickaxis=x`. `cldsea  stomsy` is a storm cloud disc,
  `cldsea  rfrecsn` a layered cloud sheet.

**The tornado Ryan reports in Riverne - Site #A01 has not been found yet.**
Ruled out by looking: `stomsy`, `rond`, `kumo`, `rfrecsn`. Still unexamined
there: `1clod`, `ligthdr  limg` / `ligthdr  light`, `cldsea  fine_a01`,
`cldsea  skywll`, and the **unnamed** prefabs. Note an unnamed prefab of exactly
162×49×260 with 387 vertices appears in *all three* zones with identical
geometry but a different material each time — it is shared, not zone scenery,
and `?pick=` cannot select it because an empty name matches everything. Give the
pick an index form (`pick=#448`) before chasing it.

### The leak is fixed; the feature is not

The filter was widened on 2026-08-09 using the 8-column split, adding the
confirmed weather-state words (`niji`, `even`, `yuh`, `yuhi`, `yuhiumi`,
`kaminari`, `katn`, `smoke`, `thunder`, `bahakumo`) plus a `NEVER_WEATHER` guard
that can never match `model`. Measured against the same three zones:

| Zone | Newly hidden | Notes |
|---|---|---|
| Abdhaljs Isle-Purgonorgo | 14 | the sunset glow planes Ryan photographed |
| Misareaux Coast | 55 | the rainbow, 20 lightning, 30 Bahamut cloud, thunder, smoke |
| Riverne - Site #A01 | **0** | deliberately untouched |
| `model` prefabs hidden | **0 of 158** | across all three; no regression |

Riverne is left alone on purpose. Its `cldsea` and `kumo  skywll` meshes are the
sea of clouds the floating islands sit above — the zone's defining feature, and
almost certainly meant to be visible. Verified by screenshot after the change:
islands and cloud sea both intact.

### Water lives in this set too — relevant to 4a

Answering Ryan's question directly: **yes, there is water geometry parked with
the weather.** Misareaux Coast alone carries, all currently *hidden* because
their first field is `effect`:

| Name | Count | Size | Reading |
|---|---|---|---|
| `effect  taki` | 9 | up to 27×76×49 | 滝 waterfall — tall, clearly a falls |
| `effect  kawa` | 8 | ~50×0×34 | 川 river — flat cards |
| `effect  umi2` / `umi3` | 5 | ~69×0×33 | 海 sea |
| `yuhiumi yuh1` | 2 | 11×0×22 | sunset over sea |

Purgonorgo adds `effect  umi1`. **This is a live lead for open problem 4a**
("water does not look like the game"). If FFXI's rivers and waterfalls get their
look from these effect overlays rather than from the base surface, then every
attempt so far has been tuning the wrong mesh.

**`?pick=taki` was run, 2026-08-09. The waterfall is real.** Nine tall vertical
ribbons of varying length, the longest falling 120 units, arranged down a cliff
face — unmistakably a waterfall, correctly shaped and positioned, textured from
a 256×256 sheet that resolves fine.

It renders as **dark grey cloth**, and the reason is a genuine gap in the
renderer rather than anything to do with this geometry:

> **There is no blending mode anywhere in the zone renderer.** The only thing
> the blend flag does is `const useAlpha = prefab.blending > 0`, which turns on
> `alphaTest: 0.1` — a *cutout*. `transparent` is never set and
> `THREE.AdditiveBlending` is never used. So every one of FFXI's three observed
> modes (`0x0` opaque, `0x2000` translucent, `0x8000`) collapses to
> "alpha-tested opaque".

A greyscale streak texture drawn as alpha-tested opaque geometry is exactly dark
cloth. Drawn additively — which is what a `0x8000` greyscale streak sheet is for
— it would brighten what is behind it and read as falling water.

**That first reading was wrong, and the correction is the useful part.**
`WATER_NAME_RE` contains `taki` and `kawa`, and `isWaterPrefab` tests **the name
only** — not the blend flag, not whether the prefab is referenced. So all nine
waterfall meshes were already going down the custom water shader, and the dark
cloth was *that shader's output*, not a missing blend mode. Proven rather than
argued: a `[BLEND]` counter reported the override applying to **0 materials**
until `?nowater=1` moved them off the water path, whereupon it applied to 9.

Two things follow, and the second is the prize.

**1. §4a's description of water selection is stale.** It says "only unreferenced
prefabs carrying blend flag `0x2000` are treated as water". The code does not do
that; `isWaterPrefab` is a name-regex test and ignores both the flag and the
instance list. Trust the code.

**2. Off the water path and drawn additively, the waterfall looks right.**
`?pick=taki&nowater=1&blend=additive&novcolor=1` renders bright translucent
wispy ribbons that read unmistakably as falling water and spray — a
transformation from the dark cloth of the default path. Measured mean abs
difference over the viewport: 2.78 against the water-shader render, where the
earlier no-op attempts sat at 1.09.

The recipe that worked, all three parts needed:

- `AdditiveBlending` with `transparent: true` — the sheet is authored to be
  added to what is behind it
- `depthWrite: false` — otherwise the ribbons occlude each other
- `alphaTest: 0` — the cutout was eating the soft edges that make it read as spray
- vertex colours dropped — FFXI stores very dark values here and they multiply
  an additive layer down to nothing

**A caution that cost a round of debugging:** `alphaTest` and `vertexColors` are
shader *defines* (`USE_ALPHATEST`, `USE_COLOR`). Changing them after the
material is constructed does nothing at all without `material.needsUpdate =
true`. Three renders came back numerically identical before that was added.

**Not yet made global, deliberately.** `0x8000` is carried by the weather domes,
the cloud layers and the rainbow as well, and `taki`/`kawa` currently divert to
the water shader before any of this is reached. Deciding what the flag means for
all of them is the next call, and it is Ryan's.

### Should any of this be visible? Not yet — placement is the missing half

Ryan asked directly whether the waterfall is supposed to show in the app. As
things stand, **no**, and the centre measurements above are why: it is parked at
the origin, not standing on a cliff. Drawing it in an ordinary zone view puts a
waterfall in a heap at the zone centre.

So the work splits cleanly in two, and only one half is done:

| | Status |
|---|---|
| **Appearance** — make a prefab look like what it is | Solved for the waterfall: additive, no depth write, no alpha test, no vertex colour |
| **Placement** — know where each one goes | **Not started, and not in the MZB instance list** |

Until placement is answered, everything here belongs behind `?pick=`, which is
why the blend overrides are gated that way. The honest summary is that the
weather geometry is fully identified and can be made to look right, and that
what is missing is the data saying where and when the client puts it.

**Looked for, 2026-08-09. The zone file does not contain it.**

Two diagnostics were added to `ZoneFile.ts`, both permanent:

| Log | Reports |
|---|---|
| `[MZBMATCH]` | how many MZB entries matched an MMB name, and which names were dropped |
| `[MMBNAMES]` | MMB blocks that **no** MZB entry ever names |
| `[ORPHANSRC]` | unreferenced prefabs grouped by the MMB block they came from |

The MZB instance list is the only placement data in a zone file, and it never
names the weather geometry. Misareaux Coast: **60 of 274 MMB block names are
never referenced**, and they are exactly the set in question — `niji`,
`clod_a01`, `suny_a01`, `yuhi`, `kum0/1/2`, `thunder1`, `smoke01`, `star`,
`kmi1/2/3`, `hamo`. Riverne: 131 of 266.

`[ORPHANSRC]` closes the loop: every unreferenced prefab traces back to one of
those blocks. It also reveals what the MMB block name actually is — **the second
column of the texture string**. Texture `niji    niji` comes from MMB block
`niji`; `clod    clod_a01` from block `clod_a01`. So field 2 names the *element*
mesh and field 1 is the *state* it belongs to, which is the two-column reading
confirmed from the other direction.

The MZB entries that go the other way — naming blocks we have no MMB for — are
collision proxies, not visuals: `hit_32c_coi1`, `col_kabe`,
`kabe-atariyou` (壁 = wall, "for wall collision"), and `x`-prefixed names.
Dropping them is correct.

**Conclusion: FFXI does not ship placement for this geometry in the zone file.**
It is a library the client instantiates at runtime — weather by state, effects
by trigger. Anything that places it here is our invention, and that is a design
decision rather than a parsing one.

**A separate population hides in the same set.** Riverne's never-named list is
full of `_h`/`_l` suffixed names — `_rat_w04_h`, `_tab_sugi1_h`, `bah_iwa2_l` —
which read as high/low **LOD variants** rather than weather. If the client picks
a detail level at runtime from a base name, those are unreferenced for an
entirely different reason and should not be swept up with the weather.
Unconfirmed; the `_h`/`_l` pairing is the only evidence so far.

**A caution about the diagnostics themselves.** The first run of `[MMBNAMES]`
reported `never named: 0`, which would have meant the opposite conclusion. That
was a bug in the diagnostic — a `String.replace` that silently failed to apply,
leaving a set-difference computed against the wrong collection. It was caught
only because the number contradicted `[ORPHANSRC]`. When two diagnostics
disagree, suspect the diagnostic before the data.

### The weather state selector — built 2026-08-09

**Scene panel → Weather → State.** A per-zone dropdown listing the states that
zone actually carries geometry for, plus a "Follow camera" toggle. Misareaux
Coast offers 12: `bahakumo`, `clod`, `effect`, `fogd`, `kaminari`, `mist`,
`niji`, `star`, `suny`, `thdr`, `wind`, `yuhiumi`. `WEATHER_LABELS` in
`ControlPanel.tsx` gives readable names and **falls back to the raw token**
rather than hiding anything the vocabulary does not cover yet.

How it works, and why:

- Weather geometry is now **built** rather than skipped, tagged with
  `userData.weatherState`, and starts hidden. Switching state flips
  `mesh.visible` — no rebuild, because a rebuild takes seconds and makes
  flicking between states unusable.
- Default is None, and the default frame is **byte-identical** to before the
  change (mean absolute difference 0.000). Nothing draws until you choose.
- One state at a time, which is the whole point. The old `showWeather` drew
  every state at once and that is why it looked like nonsense.

**Follow camera only applies in walk mode, and that was measured, not assumed.**
Centring a 241-unit dome on the camera in orbit or fly parks it behind you and
it disappears entirely — mean absolute difference **0.000** against the
no-weather frame, where leaving it at the origin gives 0.274. Orbit and fly put
the camera outside the zone looking in; walk is the one mode where the camera is
a person standing in the world.

In walk mode it works: Misareaux with `thdr` drops mean frame brightness from
94.8 to 22.0, a difference of **75.8**, and reads as a dark churning storm sky
overhead. `suny` gives 67.1.

**What is still wrong with it — Ryan's verdict, 2026-08-09: "none of them seem
to work properly."** Treat that as the status. The selector is mechanically
correct and the geometry is the right geometry, but no state yet reads as
convincing weather. Known contributors:

- The layers are flat sheets, not a closed dome, so a hard-edged polygon cuts
  across the sky at their boundary.
- Height is left at the authored value; nothing knows how far overhead a layer
  should sit.
- Scale is untouched. A 241-unit sheet may want scaling to the draw distance.
- Placement is our invention throughout, flagged in the toggle's own hint.

**`effect` is not a weather state and should probably not be in this list.**
Ryan found the Misareaux waterfall rendering under "Effects (mixed)", which is
correct behaviour but confusing framing: `effect` is the catch-all *category*
holding waterfalls, rivers, sea and the rainbow, not a weather condition the
client picks between. It earns its place for now only because it is a
convenient way to see that geometry. If the weather list is ever cleaned up,
split `effect` into its own control rather than deleting it.

**Do not tune this further without new information.** Everything remaining is
guesswork about intent, and the project's own history is that guesswork costs
more than it returns. The unblocking fact would be placement or scale data, and
§0 records that the zone file does not contain it.

### What is left to decide

The geometry is reachable, textured and identified. The open question is
presentation, and it is a design question as much as a technical one:

1. **Widen the filter** so the leaked effects (`niji`, `even`, `cldsea`, `warp`,
   `kaminari*`, `baha*`, `yuhiumi`) stop drawing in ordinary zone views —
   without catching `model`. Ryan's screenshots are that bug.
2. **Add a weather-state selector** that draws one state's geometry deliberately.
   The vocabulary above makes the states enumerable.

Do not restore the old `showWeather` toggle as-is. It drew every state at once
and was removed for good reason.

---

## 1. What this is

A standalone Electron desktop viewer for Final Fantasy XI, with modern lighting
the game never had. It reads DAT files directly from a local FFXI installation —
no server, no account, nothing uploaded.

**Location:** `C:\Users\ryans\ffxi-zone-viewer`
**Repo:** `Scruffybub/FFXI-Explorer` on GitHub — **private, deliberately.** FFXI
tooling is a grey area with Square Enix. Do not make it public without asking.

It has grown past its name. Three things live here now:

- **Zone viewer** — 285 zones, orbit / fly / **walk** cameras. Walking stands on
  FFXI's own MZB collision mesh, in first or third person.
- **Model viewer** — 2,473 NPC, monster and object models, animated; plus a
  **character builder** that assembles a player character from a race skeleton
  and equipment DATs, with item names and ~300 animation sets per race.
- **Shared character** — the character you build is the one you walk around
  zones as. `charSpec` lives in `App.tsx` for exactly that reason.

Roadmap status: walking (1a and 1b) done, model viewer done, **diorama not
started** — place a posed, equipped character in a zone for stills. It shares
most of its machinery with third-person walking.

Built by porting the DAT parsers and zone renderer out of
[Vanalytics](https://github.com/Soverance/Vanalytics) (MIT, author invited
outside contributions), then fixing a long list of rendering bugs and adding
dynamic lighting, point lights, post-processing and a surface inspector.

Why desktop rather than web: a native app has no File System Access API sandbox,
so it reads the install inside `C:\Program Files (x86)` directly. It auto-detects
the install from the PlayOnline registry key.

### Stack

Electron 33 · React 19 · three.js 0.183 · @react-three/fiber + drei +
postprocessing · electron-vite · TypeScript.

### Key files

| Path | Role |
|---|---|
| `src/main/index.ts` | Electron main: window, native dialogs, file IPC, registry auto-detect |
| `src/preload/index.ts` | contextBridge API (`window.ffxi.*`) |
| `src/renderer/src/App.tsx` | Shell: view switch, zone list, settings state, **the shared character** |
| `src/renderer/src/components/ZoneViewer.tsx` | **The zone renderer.** Walk controller and `Avatar` live here |
| `src/renderer/src/components/ControlPanel.tsx` | Zone settings panel |
| `src/renderer/src/components/ModelBrowser.tsx` | Model viewer half: sidebar, viewport, Browse/Character modes |
| `src/renderer/src/components/ModelViewer.tsx` | Single-model canvas and `Animator` |
| `src/renderer/src/components/ModelPanel.tsx` | Model settings panel (clip, studio lighting) |
| `src/renderer/src/components/CharacterBuilder.tsx` | Race, face, eight equipment slots, animation set |
| `src/renderer/src/lib/settings.ts` | Settings types, defaults, presets |
| `src/renderer/src/lib/zoneExpansion.ts` | Which expansion a zone shipped with, derived from its ROM archive |
| `src/renderer/src/lib/modelBuild.ts` | DAT → three.js meshes. **Shared** by model viewer and zone avatar |
| `src/renderer/src/lib/skinning.ts` | CPU skinning maths, split from React so it can be tested |
| `src/renderer/src/lib/characterModel.ts` | Assembles a player character; equipment, face and animation tables |
| `src/renderer/src/lib/CollisionWorld.ts` | Collision BVH: ground, wall rays, sphere depenetration |
| `src/renderer/src/lib/ffxi-dat/` | DAT parsers, ported from Vanalytics |
| `resources/zone-seed-data.csv` | 285-zone table (id, name, model path, map paths) |
| `resources/model-dat-paths.json` | Equipment models keyed `"race:slot"` → index → path |
| `resources/item-names.json` | Model index → item names, built by `scripts/build-item-names.cjs` |
| `resources/animation-paths.json` | ~300 animation sets per race |
| `resources/npc-model-paths.json` | 2,467 named NPC/monster models (corrected 2026-10-17; see modelList.ts) |

### Build and package

```bash
npm run build                                                  # compile
npx electron-builder --win portable --config electron-builder.yml
```

Output: `release/FFXI-Zone-Viewer-1.0.0-portable.exe` (~80 MB).

Two gotchas:
- `signAndEditExecutable: false` is required in `electron-builder.yml`, otherwise
  electron-builder unpacks its winCodeSign bundle and fails without symlink
  privileges.
- **Kill any running instance before packaging.** It holds files in
  `release/win-unpacked` and the build fails with a confusing
  `ERR_ELECTRON_BUILDER_CANNOT_EXECUTE`.

---

## 2. How to debug this codebase

This is the most important section. Nearly every hour lost on this project went
to theorising instead of measuring. Every real fix came from instrumentation.

### The surface inspector

Click **Inspect** in the viewport toolbar, then click any surface. Reports
texture name, material index, material type, blending flag, whether it is
treated as water, texture size, average RGB, average alpha, **% opaque / %
clear**, UV range, vertex colour, vertex count, distance.

This is the single most valuable tool here. Several bugs were solved from one
screenshot of this panel. Ask the user for it early.

### Deep-link query parameters

The renderer reads these from `window.location.search`, so headless scripts can
drive it:

| Param | Effect |
|---|---|
| `zone=<id>` | Load a zone on startup |
| `preset=<n>` | Apply preset by index |
| `yaw=`, `pitch=` | Set camera orientation (degrees); disables the controls |
| `gotowater=1` | Park camera above the first water surface, log what is under the crosshair |
| `nowater=1` | Render water meshes with the ordinary opaque material |
| `nounref=1` | Skip prefabs the instance list never references |
| `waterdebug=1` | Force water to solid magenta — proves whether planes reach the screen |
| `walkdebug=1` | Log body state twice a second, and accept keys **without pointer lock** (a synthetic click cannot engage lock headlessly) |
| `modeldebug=1` | Log what the model builder produced, and expose `window.__modelScene`, `__modelCam`, `__modelGl` |
| `post_<key>=<v>` | Override any `PostSettings` field |
| `light_<key>=<v>` | Override any `LightingSettings` field |
| `scene_<key>=<v>` | Override any `SceneSettings` field |

Values are coerced: `true`/`false` become booleans, clean numbers become numbers,
**and anything else stays a string**. That last part was a bug — a bare `Number()`
turned `scene_cameraMode=walk`, tone-mapping names and colours like
`light_sunColor=#fff4e0` all into `NaN`, silently.

### Test harnesses (`scripts/`)

All launch the built app headless via Electron and capture PNGs.

| Script | Purpose |
|---|---|
| `smoke.cjs <zone> <preset> <out> [waitMs]` | Load, screenshot, report page state and filtered console output |
| `sweep.cjs <zone> <preset> <outDir>` | Sweep camera angles, report mean brightness, flag blown-out frames |
| `preset-test.cjs <zone> <outDir>` | Click through presets, measure colourfulness — catches settings leaking between presets |
| `dof-test.cjs <zone> <outDir>` | Capture near vs far focus, measure sharpness difference |
| `pointlight-test.cjs <zone> <out>` | Drive real click-to-place with synthetic input events |
| `walk-test.cjs <zone> <out> [holdMs]` | Enter walk mode, hold W, report where the body ended up. **Must run with `show: true`** |
| `orphan-sweep.cjs [count] [waitMs]` | Load many zones, report the largest unreferenced prefab still drawn in each — how stray domes are found |
| `model-test.cjs <name> <out>` | Load a model, dump the three.js scene graph, screenshot |
| `character-test.cjs <raceIdx> <out>` | Build a player character with equipment, report what loaded |
| `character-anim-test.cjs <animIdx> <out>` | Equip and animate a character, measure vertex motion |
| `build-item-names.cjs <item_equipment.sql>` | Regenerate `resources/item-names.json` (not a test; a data build step) |
| `expansion-check.cjs` | Read the expansion tag the sidebar renders for all 285 zones and cross-check it against the CSV's archive and the name rules |
| `panel-inventory.cjs` | List every control the settings panel renders, with whether it has an info icon. `EXTRA_QUERY` reveals the conditional ones |
| `version-test.cjs` | 15 cases for the update check's version comparison. Runs without Electron: `node scripts/version-test.cjs` |
| `alpha-profile.cjs [zones] [waitMs]` | Census of `alphaProfile` per texture, with the DAT name, decode format, blend flags, and how many meshes *use* it against how many are actually *drawn*. That last column is the one that mattered. Reads `window.__zoneData`, so it measures what the renderer sees rather than a copy of it |
| `uv-alpha-dump.cjs <zone> <texSubstring> [tris]` | Dumps every matching prefab with its blend flag and UV bounds, then one prefab triangle by triangle: UVs, and the **RGBA** each vertex and centroid reads. RGB sits next to alpha deliberately — stone-coloured RGB under alpha 0 is what proves the channel is a mask rather than opacity |
| `img-diff.cjs a.png b.png [--full]` | Mean absolute difference and changed-pixel share over the viewport region, plus dark and blown counts. The comparison §2 describes, finally written down |
| `palette-dump.cjs` | Walk a map DAT's blocks and dump its palette bytes. This is what showed byte 0 is alpha, not blue |
| `make-icon.cjs` / `set-icon.cjs` | Build the multi-size .ico, and stamp it onto the packaged exe with rcedit |

**`walk-test.cjs` and the other movement harnesses need `show: true`.** Chromium
throttles `requestAnimationFrame` in a hidden window regardless of
`backgroundThrottling`, which starves the controller to a few frames a second
and makes correct physics look broken. That cost a round of false debugging.

`smoke.cjs` filters console output through a regex near the bottom — edit it to
surface whatever you are hunting. **Include shader errors in that filter.** A
silent `useProgram: program not valid` hid a broken water shader for days.

Set `EXTRA_QUERY` to append query params, e.g.
`EXTRA_QUERY="&gotowater=1&post_bloom=false" npx electron scripts/smoke.cjs 100 0 out.png`.

Console output contains ANSI escapes that can break `grep`; pipe through
`tr -cd '\11\12\15\40-\176'` first.

### Comparing screenshots numerically

Several conclusions came from measuring image differences rather than eyeballing
them. A small Electron script using `nativeImage.createFromPath(...).getBitmap()`
and averaging channel differences over the viewport region (x from 30% to 78% of
width, to skip the side panels) is enough. Eyes are unreliable for "did this
change anything?" — twice I reported a difference that measurement showed was
under 8%.

---

## 3. Solved problems and why the fixes work

Do not undo these without reading the reasoning. Several look arbitrary.

### FFXI stores normals with the opposite handedness from positions

The `rotation={[Math.PI,0,0]}` that puts a zone the right way up leaves normals
pointing *into* surfaces. All three components are negated for non-water meshes.
Without this, every upward-facing surface renders black under any lit material.
Water keeps raw normals — its fresnel was tuned against them.

This never mattered upstream because Vanalytics uses unlit `MeshBasicMaterial`,
which ignores the normal attribute entirely.

### Some meshes carry zero-length normals

Normalising a zero vector yields NaN. One NaN fragment poisons the bloom pass,
whose mipmap downsampling smears it until **the entire frame renders white**.
Symptoms were: white viewport at certain camera angles, only in lit mode,
unaffected by light intensity (NaN × 0 is NaN) or bloom threshold, and cured by
disabling bloom. Normals are sanitised at geometry build.

**Suspect NaN whenever bloom whites out a whole frame.**

### Unreferenced prefabs must be rendered

FFXI parks water planes, sky and weather domes in the file with **no MZB
instance record**. We only build meshes from the instance list, so these were
never drawn — that is why the pond had a hole in the ground. They render at
identity because their vertices are already in world space. This is what
Noesis's `-ff11renderunref` flag exists for.

### The texture string is two fixed 8-character columns

**Established 2026-08-09, and it retires a heuristic.** The two fields are not
whitespace-separated words — they are fixed-width columns, field 1 at offsets
0–7 and field 2 from offset 8. Checked against all 83 distinct names in the
census: **83 of 83 split cleanly at index 8.**

Splitting on whitespace only works while field 1 is short enough to leave
padding. When it fills the column the two fields run together and the old
splitter saw one long nonsense word — which is precisely the set of names that
kept slipping through the filter:

| Raw string | Actually | Not |
|---|---|---|
| `kaminarikumori` | `kaminari` + `kumori` | one 14-char word |
| `bahakumokum0` | `bahakumo` + `kum0` | one 12-char word |
| `star_rivstar01` | `star_riv` + `star01` | `star_rivstar01` |
| `niji    niji` | `niji` + `niji` | (whitespace worked here by luck) |

`isSkyWeatherMesh` now slices at 8, then splits each field on underscores, so
`star_riv` still yields `star` and `riv`. Do not go back to a whitespace split.

### Sky and weather meshes are skipped by name, in either field

The texture string packs two fields, roughly `category  name`, and **the weather
identity can be in either**. The original filter only tested the category, which
left domes in a lot of zones: `fogd  clod_a01`, `dark  clod_b01`, `thdr  kumori`,
`ukfi  strm`, `squl  tenkyu01` — all weather, under categories that mean nothing
to the word list. `star_rivstar01` missed too, because the pattern required
whitespace and that name uses an underscore.

`isSkyWeatherMesh` now splits on whitespace *and* underscores and tests every
part. Matching is whole-token with only a numeric variant suffix allowed
(`clod_a01` → `clod`, `tenkyu01` → `tenkyu`), deliberately **not** a prefix
match — a prefix test would swallow anything named "windmill" or "starboard".
`tenkyu` is 天球, a celestial sphere; `strm` is storm.

**Do not fix this by eye, one zone at a time.** `scripts/orphan-sweep.cjs` loads
many zones and reports the largest unreferenced prefab still being drawn in each,
which is the shape a stray dome takes. Across 18 zones it went from 8 flagged to
3, and the 3 survivors are flat (`unk3`, height 1 — water) or thin (`spclr`), and
render correctly. Verified visually before and after in Abdhaljs
Isle-Purgonorgo, plus Bearclaw Pinnacle and Misareaux Coast (previously 6
flags) for over-removal.

An unnamed prefab of exactly 162×49×260 shows up in two unrelated zones and is
still drawn. It is not a dome in either — both render correctly — but if a dome
with no texture name ever turns up, that is the thing to look at first; no
vocabulary can catch it.

### Custom shaders must write logarithmic depth

The renderer uses `logarithmicDepthBuffer` (needed for zones tens of thousands of
units across). Every three.js built-in material writes log-encoded depth. The
hand-written water shader did not, so it tested conventional depth against
log-encoded depth and failed almost everywhere — water was invisible from every
angle.

Fixed by including `<logdepthbuf_pars_vertex>`, `<logdepthbuf_vertex>`,
`<logdepthbuf_pars_fragment>`, `<logdepthbuf_fragment>` — **and
`#include <common>` first**, because `logdepthbuf_vertex` calls
`isPerspectiveMatrix()` which lives there. Without `common` the program fails
`VALIDATE_STATUS` and every draw is silently dropped.

### Depth-based post-processing needs a linear depth buffer

Depth of field and ambient occlusion both reconstruct position from depth and
cannot read a logarithmic buffer. `needsLinearDepth` switches the renderer when
either is enabled, which remounts the Canvas — so `CameraPersistence` saves and
restores the camera pose across that remount, otherwise toggling DoF threw the
view back to the zone default.

### Ambient occlusion was gated off entirely

It was `instanceCount < 2000`. West Ronfaure has 13,115 instances, so AO was
silently disabled in every real zone and its controls did nothing. Gate removed;
N8AO's cost is screen-space and barely depends on scene complexity.

### Depth of field focus was in the wrong units

`focusDistance` is normalised depth across near..far, meaningless to dial in on a
zone with a 10,000-unit far plane. Now uses `worldFocusDistance` /
`worldFocusRange` (real world units), with autofocus on view centre by default.
The effect is built inside a memo, so its React `key` includes the focus values
to force a rebuild — otherwise the sliders move and nothing changes.

### Presets must apply over defaults, not current state

Presets list only what they change. Merging onto current state leaked the
previous preset's values — picking Clay Render then Original left the view
greyscale, because Original never mentions saturation. They now apply over
`DEFAULT_*`, with camera mode and wireframe deliberately preserved.

### Fly camera direction jumps

Three causes, all fixed: pitch was clamped to *exactly* ±90° (the YXZ gimbal
singularity, where yaw becomes undefined); angles were round-tripped through the
camera quaternion each event, reading that ambiguity back as a yaw flip; and
Chromium reports huge `movementX/Y` spikes on the first event after pointer lock.
Yaw and pitch are now the source of truth, clamped just short of vertical, with
deltas over 200 px ignored.

### Original mode's terrain shading

FFXI's DX8 fixed-function pipeline lit zone vertices with one directional sun
plus ambient against the DAT normals, with baked vertex colours multiplied on
top. `MeshLambertMaterial` is the closest three.js analogue. This is why the
files carry per-vertex normals at all — a purely baked renderer would have no
use for them. Defaults `gameSunIntensity: 0.68`, `gameAmbient: 0.42` were tuned
against in-game screenshots.

### Collision geometry is in the MZB block, not the render geometry

FFXI ships real collision data — what the game actually walks and bumps
against, including invisible walls and excluding decoration. It lives in the
**same MZB block** `MzbParser.ts` already decrypts, behind header fields that
parser ignores. `CollisionParser.ts` reads it.

Reference: `Common/dat/Types/MZB.cs` in LandSandBoat/FFXI-NavMesh-Builder, which
descends from Vulture's dat.cs. Its zone loader skips MMB entirely — *"dont need
mmb for collision mesh"*.

Three deliberate deviations from that reference, all documented at length in the
file header. Do not "fix" them back:

- **Y is not negated.** The reference negates it to emit a Y-up OBJ; we live
  under `rotation={[Math.PI,0,0]}`, so negating would double-flip.
- **Every vertex is kept.** The reference's `> -99329` cull skips vertices while
  still numbering indices as though all were kept — it desynchronises topology
  whenever it fires.
- **(visEntry, geometry) pairs are deduplicated.** The reference over-scans the
  grid 10× per axis; without dedup the same mesh is emitted many times over.

Its `ParseMesh()` is dead code — it advances a cursor and discards what it reads.
All geometry comes from the grid entries.

Verified across four zones, including the two the reference's comments flag as
problem cases: West Ronfaure 429,001 tris, North Gustaberg 587,475, Port Jeuno
96,491, Chateau d'Oraguille 34,112. Bounds stay inside plausible zone extents,
which is the cheap check that the grid over-scan is not reading junk offsets.

**Turn on "Show collision" in the Scene section** (or `scene_showCollision=true`)
to draw it as a green wireframe. Correct collision hugs the rendered ground;
anything mirrored or offset floats visibly away from the art.

### Walking mode stands on the collision mesh

`WalkCamera` in `ZoneViewer.tsx`, with queries served by `lib/CollisionWorld.ts`
(collision converted to world space once, wrapped in a three-mesh-bvh BVH —
~160ms for West Ronfaure's 429k triangles).

Things that are the way they are on purpose:

- **Time-based, not frame-based.** FlyCamera adds a per-*frame* constant, so its
  speed depends on refresh rate. Gravity and step-up integrated that way fall
  through floors on fast machines. `dt` is clamped to 0.1s so a long frame
  cannot teleport you through a wall.
- **Physics runs without pointer lock; only input needs it.** Otherwise you hang
  in mid-air until you click, and the mode cannot be driven headlessly.
- **Spawn snaps to the ground by raycast**, rather than spawning high and
  falling. A zone's bounding-box centre is often underground, and "fall until you
  land" never terminates from there.
- **The wall probe ignores floor-like normals.** A horizontal probe on rising
  ground hits the slope ahead; treating that as a wall cancels most of the
  movement, and walking uphill crawled at half speed until this check existed.
- **The overlay draws the same geometry the controller raycasts**, so what you
  see is exactly what you collide with.

`?walkdebug=1` logs body state twice a second and accepts keys without pointer
lock (a synthetic click cannot engage lock headlessly).

**`scripts/walk-test.cjs` must run with `show: true`.** Chromium throttles rAF in
a hidden window regardless of `backgroundThrottling`, which starves the
controller to a few frames a second and makes correct physics look broken — that
cost a round of false debugging. Verified in Chateau d'Oraguille: spawns at
y=11, walks off a ledge, lands at y=1.50 with `grounded=true`, and moves 1.56
units per 0.5s against a configured 3.0/sec.

**The wall probe must not give up on a floor-like hit.** The first version cast
one ray at feet+0.7 and `break`-ed out entirely when the hit looked like floor.
On rocky ground that ray hits the walkable slope rising ahead, so the wall behind
it was never tested — you walked through walls and then fell, because inside the
rock there is no floor under you. Measured in South Gustaberg: every direction
from the zone centre returns `|normal.y|` between 0.64 and 0.88, all above
cos(50°) = 0.643, so *every* probe bailed out.

Now it probes three heights and a floor-like hit disqualifies only that ray.
Against 200 steep faces, the old rule detected 172, the new one 198 — and that
understates it, because the synthetic test approaches head-on through clear air
and cannot reproduce the ground-in-the-way case that actually broke it.

**Rays alone cannot hold you out of a wall — the body needs volume.** With only
the ray probe, walking head-on into a wall worked, but approaching at an angle
you could wedge through: once sliding leaves you travelling nearly parallel to
the face, the zero-thickness ray stops hitting it while the body still overlaps,
and you creep sideways through a little each frame.

`CollisionWorld.depenetrate()` sweeps a sphere via `shapecast` and pushes it back
out, whatever direction it arrived from. Run at two heights and iterated up to
three times, because escaping one face in a corner can leave you touching
another. Floor-like faces are excluded or standing on the ground would shove you
around. Measured against 300 penetrating samples in South Gustaberg: 300 detected,
256 fully cleared after iteration (up from 166 with a single push). The remaining
44 are samples the test itself buried inside solid rock — collision normals are
unoriented, so half the probes push inward. No measurable frame-rate cost.

Collision normals are not reliably oriented, so the slide turns the normal
against travel before projecting. Skipping that can push you *into* the wall.

Falling out of the world now restores your last grounded position rather than
dropping forever.

**The body owns its position; the camera is an output.** `feetRef` is the source
of truth. The controller originally read `camera.position` back each frame and
subtracted eye height — a stable loop only while the camera sits exactly on the
head. Third person puts it metres behind, so the body teleported to where the
camera had been, the camera moved back again, and the pair marched across the
zone at the camera distance per frame: measured 370 units per half-second with
no input at all, falling the whole way. Never derive the body from the camera.

Third person orbits the head using the same yaw/pitch, and the avatar faces its
direction of travel rather than the camera, so turning the view swings the
camera around a character that keeps walking where it was walking.

`Avatar` draws whatever character the model viewer built — `charSpec` lives in
`App` precisely so both halves share one character. Its feet sit on the ground
via `-bounds.max.y`, not the bounding-sphere radius: that radius is a diagonal
and floats the model. The animation only advances while moving, because no idle
clip has been identified yet and a walk cycle playing on the spot looks worse
than a held pose.

**No animation in `animation-paths.json` is named "walk" or "idle".** The
categories label *sets*, not individual motions, and the base movement clips sit
unlabelled inside the Battle/Motion sets. Identifying them needs someone to look
at them; a script cannot tell a walk cycle from a bow.

Not yet done: no head/ceiling collision and no jump (deliberately out of scope).

### Query-param overrides were number-only

`coerce()` in `App.tsx` ran every value through `Number()`, so any string-valued
setting became `NaN` and silently did nothing — `scene_cameraMode=walk`, tone
mapping names, and colours like `light_sunColor=#fff4e0` were all affected. It
now keeps non-numeric values as strings.

### The model viewer, and the all-zero index buffer

`Models` in the top-left switch replaces the whole window: `ModelBrowser` owns
its own sidebar and viewport, sharing only the FFXI install path with the zone
side. 2,473 NPC/monster/object models from `resources/npc-model-paths.json`.

`DatFile.ts` is the loader Vanalytics had and the original port left behind —
block `0x20` textures, `0x29` bone, `0x2A` vertex, `0x2B` animation. Everything
it calls was already here and unused. Animations are detected but not decoded;
`AnimationParser.ts` is still to port, which is why models sit in bind pose.

**`MeshParser` allocated its index buffers and never filled them.** Every model
rendered nothing, in the most misleading way possible: meshes present in the
scene, camera aimed correctly, materials fine, and `renderer.info` reporting
7 draw calls and 2,358 triangles. All indices were 0, so every triangle was
degenerate and covered no pixels. three.js does not warn about this, and the
triangle counter counts *submitted* geometry, not surviving fragments.

Vanalytics never hit it because it draws these meshes non-indexed. `expandFaces`
emits one vertex per face corner already in draw order, so the indices are just
0..n-1 — now filled by `sequentialIndices()`, in a Uint32Array because expanded
character meshes can pass 65,535 corners.

Time was lost ruling out plausible-but-wrong causes here — alpha, normals,
StrictMode disposal, group transforms. What actually found it was dumping the
live scene graph and the index range. **`?modeldebug=1`** exposes
`window.__modelScene`, `__modelCam` and `__modelGl`; `scripts/model-test.cjs`
prints geometry, bounds, index ranges, canvas rects and `renderer.info`. When a
model does not appear, start there, and check `idxRange` first.

**Dithered alpha is not a cutout mask.** FFXI inherits the PS2 trick of faking
translucency with a stipple pattern — Gigas skin measures 50.0% of texels below
the alpha threshold with **100% alternation** between horizontal neighbours.
Alpha-testing that shreds the model into netting. `isDitheredAlpha()` treats
above 15% transparent *and* above 60% alternation as solid.

Alternation is the signal alpha coverage alone cannot give, and it is worth
remembering for open problem 4b: five attempts failed there because they all
measured *how much* was transparent, and genuine cutouts and terrain sit in the
same band. A cutout has contiguous transparent regions and rarely alternates.

### Player characters are assembled, not loaded

`lib/characterModel.ts` builds a PC from a race skeleton plus one DAT per
visible piece. Unlike an NPC or monster — one self-contained file with its own
skeleton — a character's skeleton is a separate file and every piece is
transformed into place by its bind-pose matrices. That is what
`parseDatFile`'s `skelMatrices` argument exists for.

Tables: `resources/model-dat-paths.json` keyed `"race:slot"` → model index →
path, and `face-paths.json` keyed by race. Both from Vanalytics.

**Slot numbering is inferred, not documented.** Slots 2–9 are the eight visible
slots the game's 20-byte "look" struct carries. The counts settle it: slot 7 has
675 models (main weapons, the largest set) and slot 9 has 129 (ranged, the
smallest). Race 1's skeleton is `ROM/27/82.dat` and its slot-2 models start at
`ROM/27/103.dat`, the same ROM directory. Order taken as head, body, hands,
legs, feet, main, sub, ranged.

**Model index 0 is "nothing equipped"** — it parses with no mesh blocks, so the
Head slot reports as failed when you select it. That is correct game behaviour,
not a bug.

Texture indices are per-file and get rebased as pools are concatenated, or every
piece would sample the first one's textures. A piece that fails to load is
reported rather than thrown: a missing glove should not cost the character.

**Player animations come from separate files.** Equipment DATs carry none, so a
composed character needs its own animation source: `animation-paths.json`, keyed
by race, ~300 sets across 24 categories. A set can span ten DATs ("Battle" does)
and each can hold several blocks, so a set yields many clips.

Because of that, selecting a character animation defaults the clip picker to the
*first* clip rather than "all together". Composing is right inside one NPC DAT —
there the blocks are an upper/lower body split of a single pose — and meaningless
across a set of separate animations.

Race 6 (Tarutaru Female) has no animation table and falls back to race 5, the
same sharing `SKELETON_PATHS` already does for the skeleton.

**Item names** come from LandSandBoat's `item_equipment` table, which carries an
`MId` and a slot bitfield per item. `scripts/build-item-names.cjs` turns that SQL
into `resources/item-names.json` (170 KB); the SQL itself is not vendored. Slot
bits map 1→main, 2→sub, 4→ranged, 16→head, 32→body, 64→hands, 128→legs,
256→feet, which independently confirms the inferred slot numbering above: body
model 5 resolves to Chainmail / Hexed Haubert, and the source row for
`hexed_haubert` is indeed `MId 5, slot 32`.

Many items share one model, so the label shows the shortest name plus
`(N more)` — **not** `+N`, because FFXI's own item names end in +1/+2/+3 and that
suffix reads as a rank.

### Animation playback

`AnimationParser.ts` reads 0x2B blocks; `lib/skinning.ts` holds the maths, split
from React so it can be tested alone. Skinning runs on the **CPU** because
`parseVertexBlock` hands back vertices already in world space plus per-vertex
bone-local positions — rebuilding that into a three.js SkinnedMesh would mean
undoing work the parser already did.

Details that matter:

- Keyframe indices count floats from the start of the descriptor array, so the
  pool is interleaved after it, not a separate section.
- An index of 0 means constant, and takes the descriptor's stored default. Not a
  hardcoded 0 or 1 — a constant quaternion component of each is a wildly
  different pose.
- Composition order is `animQ * bindQ`, because R(A)*R(B) = R(B*A).
- Dual-bone vertices weight the *translation* too (the homogeneous coordinate
  carries the weight). Treating it as a plain lerp pulls joints inward.
- **Frustum culling is off for skinned meshes.** The bounding sphere describes
  the bind pose, so a raised arm can leave it and blink out at the screen edge.

Verified by sampling vertex positions 0.9s apart: Goblin 1 moves a maximum of
0.108 units against a model radius of 1.05, with no non-finite values.

One real bug found on the way: creating three.js resources in `useMemo` and
disposing them in a `useEffect` cleanup is broken under StrictMode — React runs
the cleanup on its simulated unmount, disposing everything, then remounts and
renders the disposed resources. Build and dispose in the *same* effect.

### Weather: the geometry is there, the presentation is not

**Answered by census, not speculation.** Every zone carries a small, consistent
set of sky/weather prefabs, all of them *unreferenced* (zero instances):

| Zone | Prefabs | Categories |
|---|---|---|
| West Ronfaure | 19 | effect 8, star 4, clod 2, mist 2, suny 2, fine 1 |
| South Gustaberg | 17 | effect 6, star 4, suny 2, mist 2, clod 2, fine 1 |
| Port Jeuno | 15 | star 4, effect 4, suny 2, mist 2, clod 2, fine 1 |

The same six categories in the same rough proportions everywhere, which reads as
a per-zone set of weather *states* — sunny, fine, cloud, mist, stars — that the
game swaps between, rather than geometry meant to be drawn all at once.

A toggle to render them was built, measured and then **removed at the user's
request** — the investigation is the part worth keeping, not the feature.

It did render: unreferenced prefabs went from 36 to 55 in West Ronfaure, exactly
the 19 the census counts, so nothing was being silently dropped. But what drew
was a small yellow-and-black checkered patch on the terrain — the fallback-
texture look — not a dome. **The data is reachable; presenting it as weather is
an unsolved and separate problem.**

If this is picked up again, do not start by rewriting the parser. Render those
prefabs, Inspect one, and establish first whether the texture genuinely fails to
resolve or whether they need a transform the instance list would normally have
supplied. Those are different fixes. The removed implementation was a one-line
escape in the prefab loop (`if (isSkyWeatherMesh(prefab)) continue`) plus a
census of the skipped categories; see the commit that removed it.

### FFXI's DXT3 alpha is binary, and it was being read at half scale

**This is the answer to 4b, 5a and 4f.** POLUtils decodes DXT3 alpha as
`nibble >= 8 ? 255 : nibble << 5` — with the comment *"Seems to be 8 maximum; so
treat 8 as 255"*. That is FFXI's `0x80 = opaque` convention expressed in four
bits, the same one the palette uses.

The parser had been expanding the nibble straight (`a4 << 4 | a4`), so an opaque
texel read as **119 or 136 of 255** — half transparent. Census of the raw
nibbles across two zone files:

| Nibble | South Gustaberg | West Ronfaure |
|---|---|---|
| 0, fully clear | 23.0% | 24.0% |
| 1-6, genuinely partial | 4.2% | 3.7% |
| **7 and 8, the dithered opaque pair** | **71.2%** | **69.8%** |
| 9-15 | 1.7% | 2.5% |

So the alpha is effectively binary: about 73% opaque, 23% cut out, 4% partial.
**"Terrain textures average ~120 alpha" in 5a was measuring the 7/8 dither**, not
a half-transparent texture — which is why five attempts at 4b failed while
measuring *how much* was transparent.

With the correct rule the classification falls out per texture. South Gustaberg,
47 DXT3 textures:

- **21 are cutouts** — `model gateston` 98.2% clear, `gus_04` 87.3%,
  `gu_to01c` 84.2%, `kabe` 56.6%, `moonshap` 68.3%. Gates, fences, walls,
  foliage, the moon. Alpha testing is right for these.
- **25 have essentially no clear texels** — terrain. Alpha testing them is
  pointless, which is why it only ever caused trouble.
- **A few are almost entirely partial** — `effect mwr1` 95.1%, `umsb` 97.5%,
  `umw1` 94.9%: water and spray, which want real blending rather than a cutout.

**What this does not do:** the renderer still chooses its materials the old way
(`useAlpha = prefab.blending > 0` turning on `alphaTest: 0.1`). Correcting the
decode changed the zone view only slightly — 2.1% of pixels in West Ronfaure,
0.0% in South Gustaberg — because the material logic never trusted the alpha
anyway. The data is now right; deciding materials from it is the next step, and
4f said blending could not be fixed until the alpha was. It now is.
### The in-game area maps — Models → Maps

**Where they live was never a mystery; the answer was already in the repo.**
`resources/zone-seed-data.csv` has a `MAP_PATHS` column, `lib/zoneList.ts` has
always parsed it into `ZoneEntry.mapPaths`, and nothing had ever read it. **191
of the 285 zones carry map pages.**

Each listed DAT holds one 512×512 texture whose id names it:
`menumap m_<zone>_<page>`, or `ex4_datam_<zone>_<page>` for the expansion maps.
Zones with floors get a page each — Castle Oztroja's are 1-6 plus 15.

Three things that cost a measurement each:

- **A row lists its counterpart's maps too.** North Gustaberg's entry carries
  both `m_106_00` and `ex4_datam_088_00`, and 88 is North Gustaberg [S], which
  has its own row listing the same pair. `MapViewer` filters pages by the zone
  id in the name, falling back to showing everything if none match.
- **Palette-indexed plates are stored bottom-up; DXT ones are not.** Castle
  Oztroja's floor 1 is `indexed` and came out mirrored-looking until all four
  orientations were rendered and read: only the vertical flip puts the banner at
  the top, the grid letters A-O left to right and the compass at bottom right.
  North Gustaberg's is `dxt3` and is correct untouched.
- **`parseMinimapDat` already existed and already handled both**, exported from
  `lib/ffxi-dat/index.ts` and used by nothing. An earlier session built the
  parser and never wired a UI to it. Use it rather than `parseTexturesFromDat`,
  which does *not* flip.

**The palette is ARGB, and reading it as BGRA is what made every map pink.**
One little-endian word per entry: alpha, then blue, green, red. Read as BGRA,
the *constant* alpha byte lands in blue — pinning it at 128 — and the real red
lands in alpha, so the parchment came out pink, the red "Valkurm Dunes" label
purple, and the torn edges' opacity tracked their redness.

Measured in Selbina's `m_248_00` rather than guessed, and the measurement is
worth repeating if this is ever doubted:

- byte 0 holds `0x80` in **all 256 entries**. A colour channel does not do that;
  FFXI's fully-opaque alpha does.
- the parchment entry is `80 9e ca d6`. As A,B,G,R that is **(214, 202, 158)**,
  the warm tan the game shows. As BGRA it is a light blue nobody has ever seen
  on a Vana'diel map.

Alpha doubles on the way out, since `0x80` is the opaque end.

**The same 0x80 convention explains the checkerboard, and it is not in the
palette path at all.** DXT3 holds alpha in 4 bits, and `0x80` is 7.53 of 15 —
not representable — so the encoder dithered it. Measured in North Gustaberg's
`m_106_00`: the alpha channel holds exactly **two values, 119 and 136, at 50%
each**, and nothing else. That is a checkerboard standing in for a constant, not
transparency.

Untreated, every DXT plate drew at about half opacity. Over the viewer's dark
background that dimmed the parchment into something muddy — read as
"saturation turned up" — with the 119/136 alternation showing through as a
checkerboard. `normaliseAlpha` reads anything at or above nibble 7 as the opaque
it was meant to be; genuinely lower values still double. After it, all three
sampled plates report 100% opaque and a single alpha value of 255.

Worth knowing for the 3D side: **19 of 24 sampled map plates are DXT3 and every
one of them carried this dither.** If FFXI dithers `0x80` this way in menu
textures, it may well do the same elsewhere, which would look like faint
checkerboarding on anything alpha-blended.

**The palette starts at 0x3C, not 0x40 — and that was the last map bug.**

Read four bytes late, every index landed on the *next* entry's colour. The
parchment ramp is smooth so it barely showed there, but the spot colours were
visibly wrong: icons near-black instead of blue, grid letters red instead of
dark, and index 0 picking up header bytes.

**Settled against POLUtils.** Its XML export embeds its own decode as a PNG, and
comparing index-by-index against it is conclusive: at 0x40, **0 of 256** indices
matched; at 0x3C, **183 match exactly** and the rest differ by a unit or two on
sparse indices where the sampling itself is noisy. Pixels then follow the
palette at 0x3C + 1024, which scores better than any other combination in a
sweep of palette and pixel offsets (mean 8.9 against 13.6). Bastok Markets now
renders with blue icons, a red "South Gustaberg" and dark grid letters, exactly
like POLUtils and the game.

A residual mean difference of about 9/255 remains against POLUtils' PNG, with
the images visually identical; it is most likely their BMP→PNG conversion
rather than the decode. Worth remembering before chasing it.

**Then POLUtils' source settled it exactly, and the earlier fix was right by
accident.** POLUtils reads these blocks as flag(1) + id(16) + 4 + a standard
40-byte `BITMAPINFOHEADER`, so the palette sits at **61** with entries stored
**B, G, R, A**, and the pixels follow at 61 + 1024 = **1085**.

Reading at 60 as A,B,G,R lands on the *same three colour bytes*, one position
over — so the colours came out right — but alpha came from the **previous**
entry and the pixel data started **one byte early**, shifting the whole image
sideways by a pixel. That was the unexplained mean difference of 8.9 against
POLUtils, which had been written off as their PNG conversion. It was ours.
Decoding their way scores **0.0000, every pixel identical**.

POLUtils also reads the fourth byte as `SemiAlpha` and discards it, forcing
opacity — independent confirmation of the `0x80 = opaque` reading. The parser
doubles it instead, which reaches the same 255 for an ordinary entry while
keeping genuinely partial edges.

### 0xB1 decoding is shared, and it fixed the weather textures

`decodeB1Indexed` lives in `TextureParser` and `MinimapParser` calls it, so the
layout above is written down once. `parseB1Texture` had carried all three bugs.

**The palette-indexed textures in zone files are the weather and effect
sheets** — 15 of 168 sampled across four zones, and every one of them is
`suny_a01`, `fine_a01`, `effect fir1/2/3`, `effect lt_a` or a lens flare. They
were being decoded upside down with blue pinned at 128 and every index off by
one, which is worth remembering next to the "weather does not render properly"
entry in the README. After the fix `suny_a01` decodes as a soft cloud sheet at
99.9% partial alpha and `lf01` as a recognisable lens-flare sprite sheet —
rainbow arc, ghost discs, starburst.

Ordinary zone rendering is untouched by this: everything else in those files is
DXT, and the indexed sheets are weather geometry, which is hidden unless a state
is chosen.

`ParsedTexture.format` is now declared. The parser had always set it and
ZoneViewer had always read it, so `tex.format` was a type error in three places
— that is five of the fourteen pre-existing `tsc` errors gone.

### The update check is hand-rolled, and deliberately

`src/main/updates.ts` asks the GitHub releases API for the latest tag a couple
of seconds after launch, and the renderer shows `UpdateNotice` only if it is
newer. **electron-updater was rejected for two concrete reasons**: the packaged
app ships `out/**` and `package.json` only — `node_modules` is not packaged — so
a main-process dependency has to end up bundled into the main chunk to exist at
runtime; and electron-updater cannot install a **portable** build at all, which
is the artifact most people will run.

How each artifact updates: an installed build downloads the `-setup.exe`, spawns
it detached and quits so the installer can replace files it was holding open. A
portable build downloads the `-portable.exe` and opens its folder, because a
running portable exe cannot overwrite itself — `process.env.PORTABLE_EXECUTABLE_FILE`
is how it tells which it is.

Things worth keeping:

- **Every failure is silent.** GitHub unreachable, offline, rate-limited, repo
  private — all log `[UPDATE]` and show nothing. Verified against the private
  repo, which answers 404: `[UPDATE] check failed: HTTP 404` and no popup. It
  will start working the moment the repo goes public, with no code change.
- **Downloads are size-checked** against what the release advertised, and only
  `github.com` / `objects.githubusercontent.com` hosts are accepted, on the
  original request and on every redirect.
- **The preference lives in `localStorage`, not `SceneSettings`** — presets
  apply over `DEFAULT_SCENE`, so a preset click would otherwise silently
  re-enable a check the user turned off.
- **`isNewer` is split into `src/main/version.ts`** so it can be tested without
  Electron: `node scripts/version-test.cjs`, 15 cases, all passing. It is the
  one function that decides whether every user gets nagged, and a mistake there
  is invisible in a screenshot.
- **`?updatetest=1`** shows the popup against a fabricated release, so the UI
  can be exercised without publishing one. Its asset is null, so nothing
  downloads.

**The README's "no internet connection is involved" claim was true and is not
any more.** It now says the version check is the only request the app makes, and
points at the toggle. Keep that honest if this ever grows.

### The app icon needs a three-step build, and a plain repackage loses it

**If you rebuild with `electron-builder --win` alone, the icon silently reverts
to Electron's default atom.** The release build is:

```
npx electron-vite build
npx electron-builder --win dir --config electron-builder.yml
node scripts/set-icon.cjs
npx electron-builder --prepackaged release/win-unpacked --win portable nsis --config electron-builder.yml
```

Why it cannot be one step: embedding an icon requires
`signAndEditExecutable: true`, which makes electron-builder unpack its
winCodeSign bundle, and that bundle holds two macOS symlinks
(`darwin/10.12/lib/libcrypto.dylib` and `libssl.dylib`) that Windows refuses to
create without `SeCreateSymbolicLinkPrivilege` — administrator, or Developer
Mode. 7-Zip exits non-zero, electron-builder retries into a **fresh random temp
directory** each time and never promotes one to a usable cache, so the build
dies. The dated leftovers under
`%LOCALAPPDATA%\electron-builder\Cache\winCodeSign\` are every attempt since
2026-07-27. `signAndEditExecutable: false` in the config is what makes packaging
work at all, at the cost of the icon and the exe's version metadata.

The workaround takes the one step that was actually wanted. `rcedit` lives
*inside* that same bundle, and a copy is already extracted, so
`scripts/set-icon.cjs` finds it and stamps the icon directly;
`scripts/make-icon.cjs` builds the 7-frame `.ico` (16–256) from a PNG using
Electron's own `nativeImage` resizing, so there is no image dependency. The
`--prepackaged` step then wraps the directory as it stands rather than
rebuilding it.

Verified for 0.1.0 by extracting the icon back out of all three executables —
the app, the installer and the portable — and by **launching the packaged
portable build**, which reported a window titled "FFXI Explorer". That last
check matters: `rcedit` rewrites the resource section *after* electron-builder
writes the asar integrity resource, and a launch is the only thing that proves
it did not break startup.

If Developer Mode is ever switched on, the whole workaround can be deleted and
`signAndEditExecutable` set back to true.

### Every setting explains itself, through an info icon

`components/Info.tsx` — a lowercase "i" in a circle beside a control's name,
opening a hover popup with a sentence or two. Both panels use it: the zone
panel's 67 controls and the model panel's 12 all carry one, and the long
explanatory paragraphs that used to sit under a handful of settings are gone
into the icons. Only genuinely non-setting prose is still printed: the fly/walk
key help, the third-person animation caveat, the map-view tip, the live music
status and "this zone carries no weather geometry".

Details that are the way they are on purpose:

- **The popup is portalled to `document.body` and positioned `fixed`.** The
  panels scroll, and `overflow-y: auto` clips anything leaving the box, so a
  popup parented to the control is cut off near the panel edges.
- **It opens to the left of the whole panel, not of the icon.** Anchoring to the
  icon put the card over the control it was explaining. `Info` reads
  `closest('.panel')` for that edge.
- **`pointer-events: none`,** or moving the pointer toward the popup would
  dismiss it.
- **The icon's click handler calls `preventDefault()`.** Every icon sits inside
  a `<label>`, and clicking a label activates its control — without it, reaching
  for an explanation would toggle the setting.

**A verification trap, and the second time this project has hit it.** The popup
measured perfectly in the DOM — right rect, `visibility: visible`, parented to
body — and was **absent from the screenshot**. A hidden Electron window does not
composite newly created layers into `capturePage`. `walk-test.cjs` already needs
`show: true` for rAF; anything that appears only on interaction needs it too.

`scripts/panel-inventory.cjs` lists every control the panel renders, in order,
with whether it has an icon. Running it before and after the refactor is what
proved no control was lost: 66 labels before, the same 66 after plus the weather
**State** dropdown, which had never had a label at all.

### Anisotropic filtering

**Scene → Anisotropic filtering**, a power-of-two slider from Off to 16×,
defaulting to **16**. Stored as the sample count, so `?scene_anisotropy=8`
reads naturally. FFXI's own renderer had none of this, so Off is the authentic
setting — the presets do not override the default, which means even
Original (2002) currently renders with 16×.

Two things worth keeping:

- **Anisotropy is a sampler parameter, so three only sends it to the GPU while
  uploading a texture.** Setting `texture.anisotropy` alone changes nothing on
  screen; `texture.needsUpdate = true` is what makes it take. This is the same
  shape of trap as `alphaTest`/`vertexColors` needing `material.needsUpdate`.
- It is applied by an effect over the textures the build memo returns, **not by
  a memo dependency** — a zone rebuild costs seconds, re-uploading 53 textures
  costs milliseconds. `ZoneViewer` sits outside the Canvas and has no renderer
  to ask for `getMaxAnisotropy()`, which does not matter: three clamps the value
  to the GPU limit on upload.

Measured in West Ronfaure at eye level, Off against 16×: mean difference
1.195/255 with **14.4% of viewport pixels moving** and a peak of 238. Crops of
the distant ground confirm the direction — grass keeps its grain into the
distance instead of smearing to a flat wash.

### The expansion tag comes from the ROM archive, not a hand-written list

The sidebar shows each zone's expansion beside its DAT path. The classification
is **derived from the install**: FFXI shipped each expansion in its own archive
and the zone table's model path names it — ROM2 Zilart, ROM3 Promathia, ROM4
Aht Urhgan, ROM5 Wings, ROM9 Adoulin, plain ROM the base game.

The split is exact. ROM2 holds precisely the Zilart set (Sky, the jungles,
Altepa, Norg, Kazham, Dynamis), ROM3 the Promathia set, ROM4 ids 46-79, ROM5
every `[S]` past zone. `scripts/expansion-check.cjs` reads the tag the sidebar
actually renders for all 285 rows and cross-checks it against the archive plus
two name rules (`[S]` must be Wings, `Abyssea - ` must be Abyssea); it reports
0 disagreements.

**What the archive cannot answer.** Content from later version updates has no
archive of its own — it was appended to the base ROM under high directory
numbers (ROM/240 upward), so the archive rule alone calls it base game. Those
25 zones are listed by id in `lib/zoneExpansion.ts`. Ten are Abyssea and three
are Adoulin; the remaining thirteen (Provenance, Legion, Feretory, Escha,
Reisenjima, Desuetia, Dynamis Divergence) each came from a different year's
update and belong to no expansion, so they carry a deliberately coarse
**Update** tag. Sharpening those needs Ryan, not a guess.

Two zones read as Promathia because that is where their data sits, though their
*use* is much later: Diorama Abdhaljs-Ghelsba and Abdhaljs Isle-Purgonorgo,
both in ROM3.

**A false pass worth remembering.** The first run of the check reported "no
problems" over **zero rows** — the harness returned null from `ffxi:autoDetect`,
so the app showed its setup screen and the list never rendered, and every rule
passed vacuously. It now fails unless the rendered row count matches the CSV.

### The grid collapsed the viewport when the panels were hidden

`.app` is a three-column grid that relied on **auto-placement**, and
`.app.ui-hidden` sets `display: none` on the sidebar and panel. That removes
them from the grid entirely, so the viewport — now the first in-flow child —
auto-placed into **column 1**, which `ui-hidden` sizes to `0`.

Measured: after Hide panels the grid read `0px 1386px 0px` while `.viewport`
measured **0×837**. The canvas kept its old backing buffer and still showed a
stale image, so it looked fine until something forced a re-measure. Going
fullscreen did exactly that, which is why it took *both* buttons for the view to
vanish — and why it looked like a fullscreen bug when it was not.

Fixed by pinning columns explicitly: `.sidebar { grid-column: 1 }`,
`.viewport { grid-column: 2 }`, `.panel { grid-column: 3 }`. Verified — the
viewport now goes 826 → 1386 → 1707 across the same sequence.

### Map view: orthographic top-down capture

**Scene panel → Map view.** A toggle, a zoom slider (1.00 frames the whole
zone) and a rotation slider. `MapCamera` in `ZoneViewer.tsx` installs an
`OrthographicCamera` and takes the camera over completely — no controls run in
this mode, since anything that re-aims the camera stops the projection being a
plan view.

Why orthographic: a perspective camera has a vanishing point, so a bird's-eye
shot splays walls outward and only the centre of frame is true. Orthographic has
no vanishing point at all — parallel lines stay parallel and everything draws at
true relative size, which is what makes the capture usable as a map.

Two details worth keeping. The frustum is sized in **world units** rather than
drei's pixel default, so coverage does not change with the window size and a map
captured at one size matches one captured at another; aspect comes from the
canvas so the ground is never stretched. And `up` is set before `lookAt`, or the
view spins when the camera direction is parallel to the default up vector.

Fog is **suppressed** while map view is on, and the Scene panel says so. Fog shades by distance from the camera, which would darken one edge of what should be a flat, evenly-lit plate. It is overridden at the render rather than written into the setting, so the fog value survives and returns when map view is switched off — no save-and-restore bookkeeping to get wrong. Verified: map view with fog 4 and fog 0 produce identical frames (mean 74.8 both), while a normal view at fog 4 reads 186.4.

Pairs with the existing **Screenshot** button. Turning off Show sky and picking
a flat background gives a cleaner plate to trace over.

**Fixed scale, for stitching zones together.** `mapZoom` is a fraction of each
zone's **bounding diagonal**, so one zoom value means a different scale in every
zone — and that diagonal includes height, so even equal ground footprints differ.
Measured at zoom 1.00: Chateau d'Oraguille covers 208 units, Windurst Waters
869, Misareaux Coast 2,901 — a **14x** spread. Captures taken that way cannot be
assembled into an atlas without per-zone rescaling, and the zoom slider's 2.00
ceiling makes correcting it from the UI impossible anyway.

`scene.mapFixedScale` + `scene.mapUnits` frame a set number of world units
instead. Verified by `[MAPVIEW]`, which every map-view render now logs: those
three zones at 2,000 units all report **2.3885 units/px**, against 0.2481,
1.0378 and 3.4650 unfixed. A small zone then sits as a small object in a large
empty frame, which is what sharing a scale with Misareaux Coast actually means.

`MapCamera` reports the scale up through `onMapScale` so the panel can print
"covers W × H units at N units/px". Units per pixel is the number that decides
whether two captures stitch, and it needs the canvas size — which only exists
inside the Canvas, hence the report upward rather than a sum in the panel.

### A query param that defaulted to "prefab 0" and broke every default view

Added 2026-08-18 with `?pickprefab=`, caught by the standing image diff before
it went anywhere:

```
(params.get('pickprefab') ?? '').split(',').map(Number).filter(n => n >= 0)
```

With the parameter absent this is not empty. `''.split(',')` is `['']`, and
`Number('')` is **0** — a finite number, >= 0, so the filter keeps it. Every
zone then drew prefab 0 and nothing else: West Ronfaure rendered as a single
cloud plate seen from above, 95% of pixels changed.

**Filter empty tokens before `Number()`, not after.** And the general point:
this was caught only because the default render is diffed against a pre-change
baseline after every change. A diagnostic switch is still shipped code.

### Smaller ones

- `vColor` is declared `vec4` in this three.js version even without
  `USE_COLOR_ALPHA` — swizzle `.rgb` when patching `color_fragment`.
- `customProgramCacheKey` must differ per shader variant, or three reuses the
  wrong compiled program and meshes vanish.
- The shadow-camera effect's deps must include `lighting.mode` and
  `lighting.shadows`; the light only exists in lit mode, so switching to it
  changed no shadow setting and the camera kept three's tiny default bounds —
  shadows only appeared after nudging a slider.
- `bakedInfluence` uses a power curve, not a linear blend toward white. Same
  endpoints, but lerping crushes dark detail: the pond bed's 0.07 lifts to 0.675
  at the default 0.35 and its depth shading vanishes, versus 0.394 on the curve.

---

## 4. Open problems

### 4f. Blending cannot be fixed before the alpha channel is — measured 2026-08-11

Attempted the blend-mode work and got a **negative result worth more than the
change would have been.** Two new diagnostics, both permanent:

- `[BLENDHIST]` — blend flags split by referenced vs unreferenced. **0x8000 sits
  on 27–40% of the *visible* geometry of every zone measured** (West Ronfaure 79
  of 294 referenced, zone 103 203 of 512), 0x2000 on 4–22%. A global change here
  touches a third of the world.
- `[ALPHAHIST]` — the alpha distribution across a zone's textures.

`?blendexp=N` runs the experiment globally: `1` makes 0x2000 a real alpha blend,
`2` also makes 0x8000 additive. Swept over zones 100, 103, 25, 130 from orbit
and West Ronfaure at ground level:

| View | Baseline dark px | exp1 | exp2 |
|---|---|---|---|
| West Ronfaure, walk | 10.19% | **13.35%** | **12.93%** |
| Zone 103, orbit | 0.12% | 0.19% | 0.14% (+0.08% blown) |

**Both make it worse.** Turning on transparency darkens the scene rather than
revealing anything, and additive introduces blown highlights.

**`[ALPHAHIST]` says why, and it confirms §5's standing suspicion:**

| Zone | texels ≥250 | texels ≤5 | mid-range | median per-texture mean |
|---|---|---|---|---|
| West Ronfaure | **11.19%** | 29.27% | 59.54% | 128 |
| Zone 103 | 12.02% | 44.39% | 43.59% | 92 |
| Misareaux | 12.35% | 31.01% | 56.65% | 89 |

Only about **an eighth of all texels are opaque**, and over half sit in the
mid-range. Terrain art should be overwhelmingly alpha 255 with cutouts at a hard
0. Enabling real blending against alpha of ~100/255 makes solid ground
half-transparent, which is exactly the darkening measured.

**So the order of work is fixed: alpha first, blending second.** Alpha-testing
everything — today's behaviour — survives only because a 0.1 threshold ignores
the mid-range entirely. It is the least-bad response to bad data, not a correct
choice, and no blending experiment can succeed until the data is right.

This also reframes 4a and 4b: both are downstream of the same cause, which is
why five attempts at 4b that measured *transparent share* all failed. §5 already
narrowed the suspects — not the DXT3 nibble decode, which was checked, but
**which bytes reach it**: the A1/81/B1 header offsets and the
`guessCompressedLayout` fallback that infers the pixel offset backwards from the
end of the block. Start by breaking `[ALPHAHIST]` down per texture *format* to
see whether one path produces all the mid-range alpha.

### 4a. Water does not look like the game

**Status:** parked at the user's request pending their own research.

Confirmed by inspector: West Ronfaure's pond surface is `ron_riv`, material 25,
blending 0, referenced. But routing it through the water shader renders pale
stacked planes nothing like the game, so it is left as ordinary geometry.

Currently only **unreferenced prefabs carrying blend flag `0x2000`** are treated
as water — 10 surfaces in West Ronfaure (`ron_w01c`, `ron_w03c`). They render,
but subtly.

Ruled out, do not retry:
- Texture names describe the shared *texture*, not the surface. `ron_riv` is
  presumably East Ronfaure's river texture reused. `ron_w01c` reads like water
  but is terrain — routing it through the water material turned the whole zone
  into overlapping ghosts.
- A broad specular lobe on water: flat surfaces saturate across the entire plane
  at once and the river becomes a sheet of white.
- Multiplying by the texture's own alpha: `ron_riv` decodes to 0% opaque, 57%
  clear, so the surface disappeared entirely.

The **Water tint** slider (Scene section) controls how much baked vertex colour
tints water; FFXI stores very dark values there (0.07), so a low setting keeps
rivers from going black.

### 4b. Cutout alpha — black boxes and pale slabs

**Re-checked 2026-09-28 under Scene → FFXI transparency, full-zone views
(`?campos=`), rule off vs on:**

- **Foliage:** fixed by the rule. Lufaise's cedars (`_tab_sugi*`, 0x2000,
  underscore-named) draw as solid dark slabs with the rule off and as fine,
  lacy needles with it on (alpha test 0.375 on real texel × vertex alpha).
  West Ronfaure's canopy likewise gets airier, with no holes; dark pixels 35.8% → 31.4%.
- **Lufaise `lat_wf` is not a waterfall** — it is the cliff-face sheet on every
  `be_*_cl_*` cliff, each paired as a 0x0 solid part and a 0x8000 part (like
  Gustaberg's ground). Under the rule the pale sand (`tab_suna`) lake bed below
  the cliffs blends softly into the grass instead of ending in a hard edge.
  The pale bed itself is covered by the generator sea when Generator water is on.
- **Gustaberg arch "black boxes":** not present in a full-zone view, rule off
  or on — an artefact of the isolated capture (its fog and framing). The rule
  also softens the hard-edged pale path in front of the gate (the §4c bug).

So the table below is history: the signal was the mesh name and render-state
word all along, and the rule's cutout/blend paths were only usable once
`patchZoneShader` stopped discarding alpha (§4c).

Cutout art whose blending flag is `0` draws its transparent regions as solid
colour: black rectangles behind foliage sprites, pale slabs across Lufaise's
`lat_wf` waterfall.

**Five approaches have failed.** All are recorded in a comment at the `useAlpha`
line. Do not repeat them:

| Approach | Result |
|---|---|
| Alpha test every mesh | Holes through terrain |
| Gate on whole-sheet clear % (≥25%) | Holes through terrain |
| Gate on per-mesh zero-alpha share ≥0.3 | Holes through terrain |
| Same at ≥0.02 | Holes through terrain |
| Noesis blendhack guard (force opaque ≥0.9) | Cutout sprites became black boxes |
| Alpha-test the measured `cutout` class (`?matprofile=1`, 2026-08-18) | Holes through terrain. `ron_kab0` is 94.4% clear and is ground; 9.02% of West Ronfaure changed |

The measurement does not separate the cases: West Ronfaure's terrain `ron_w01c`
measures 0.50 transparent, the same band as genuine cutouts (`lat_wf` 0.42–0.67).
West Ronfaure's per-mesh share histogram across 349 meshes is
`161,1,9,23,35,40,21,7,15,37` (tenths) — a large opaque cluster and a long
spread, not two clean clusters.

### 4c. MOSTLY FIXED, STILL OPEN — pale tiles are overlay layers drawn opaque

**2026-09-27 — the real cause, and why the 2026-08-15 fix only looked like one.**
Probed at a South Gustaberg sea cliff (`?census=1` + `window.__probeAt(x, y)`,
which lists the whole stack of meshes under a point): every surviving square is
an `umigake*_m` pair — the opaque `gus_02` ground and a `0x8000` overlay on
`gus_07` (pale sand, texel alpha solid) whose vertex alpha is only ever 0 or 128.
Hiding the `0x8000` layer removes every square. Two bugs in `patchZoneShader`
meant **no vertex alpha had ever reached the screen**:

1. It **replaces** three's `color_fragment` with its own baked-colour curve, which
   multiplies `vColor.rgb` and silently drops `vColor.a`.
2. Its old "DXT3 alpha fix" forces every texel brighter than 0.05 to alpha 1
   unless `keepAlpha` is passed — and **no call site ever passed it**, including
   the isOverlay path the comment says it exists for.

So the overlays drew at full strength under every setting. The 08-15 "fix"
changed sorting and depth writes, which moved pixels, not the fade. Fixed for
the FFXI rule only (`zoneRuleAlpha`: `_` cutouts and `0x8000` blends keep their
alpha, and vertex alpha is multiplied in). With the rule on, the cliff's squares
become soft sandy blends. (2026-09-28: the rule is now the default and that
toggle is gone; `?valpha=` still forces a mode.) Default and the older **Blend terrain overlays**
toggle are byte-identical to before — that toggle's `direct` reading was only
tolerable because alpha was discarded; given real alpha it turns base ground
translucent. It should be retired in favour of the rule once Ryan confirms.


**Largely fixed 2026-08-15, but NOT closed.** Ryan, after the fix: *"there are still some squares in Gustaberg, although much less than before."* The mechanism below is right and the bulk of the artifact is gone; some remainder has a cause not yet identified. **Start here if picking 4c up: find what the surviving squares have in common that the fixed ones did not.** The obvious next cut is to dump the per-mesh vertex-alpha shape (flat vs ramp, min, max) for the meshes still showing pale, using `window.__zoneData` under `?census=1`, and compare against the ones that came good.

 Scene → **Blend terrain overlays**, **off by default as of 2026-08-15 at Ryan's request** — the fix is real but incomplete, so the shipped default is the known-good old render and the blend is opt-in until the surviving squares are understood. `?valpha=off|direct|double` overrides the toggle for testing. Verified after the flip: South Gustaberg at the default is byte-identical to `?valpha=off` (mean abs difference 0.000) and differs from `?valpha=direct` (0.101), and `[VALPHA]` no longer logs unless the toggle or the param turns it on.

**A regression followed and was fixed — read this before touching the overlay path.** Ryan reported models and texture squares popping in and out while flying around Misareaux Coast. Two causes, both mine:

1. **The overlay test was too broad.** It blended anything below full opacity, which in Misareaux is 595 of 608 meshes — 376 of them sitting at a *flat* 0.50. A constant alpha is not a fade whatever its level; only a **varying** one is. The test is now `(rawMax - rawMin) > 0.02`, which drops Misareaux to 165 of 608, South Gustaberg to 166 of 397 and West Ronfaure to 75 of 349, and the squares stay fixed.
2. **depthWrite was off.** That is the textbook setting for transparency and it is wrong here: these are terrain and foliage, not glass. Once they stop writing depth they stop occluding each other, so whatever the transparent queue draws last wins — which is exactly geometry popping in and out. It stays on; coplanar overlays do not need the ordering freedom, and polygonOffset already keeps them off their base.

Note that **motion artefacts cannot be caught by the still-frame harness**. Both of these rendered perfectly in every screenshot taken. If the overlay path is changed again, it needs checking in motion by hand.

The surprise was which reading of the alpha won. The code warned that 128 is *neutral* for the RGB channels, so `double` (opacity = min(1, a×2)) was the reasoned default — and it changed almost nothing (0.02% of pixels). **`direct` is correct**: the value is opacity as stored, so alpha is NOT on the same convention as RGB here. It removes the pale squares and moves 3.5% of the frame. Swept across West Ronfaure, zone 103, Misareaux and North Gustaberg — differences of 0.2 to 1.5 mean, no sorting artefacts, nothing broken.

The atlas hypothesis was right about the textures and wrong about the cause.

**1. `gus_02` really is an atlas.** Dumped to PNG and looked at: a 512×512 sheet
with green grass top-left and bottom-left, brown dirt through the middle, grey
rock down the right edge, and a black unused block at bottom-centre. Emphatically
not seamless. `scripts/`-adjacent dumper lives in the scratchpad; `?census=1` now
exposes `window.__zoneData` so any harness can pull textures, UVs and geometry
without a new log format each time.

**2. UV straddling is real but is NOT the cause.** `[UVSTRADDLE]` splits meshes
into inside / straddling / tiling. South Gustaberg 270/22/105, North Gustaberg
443/48/172, West Ronfaure 308/2/39 — the Gustaberg zones straddle far more, which
looked damning. `?uvfix=1` slides those rects back inside 0..1, and it fires on
exactly the 22 meshes. **The pale patches survive it unchanged.** Measured 0.41
mean difference over the frame; the artifact is untouched. Hypothesis tested and
rejected — do not re-run it.

**3. The pale tiles are FFXI's terrain overlay layer, drawn at full strength.**
Prefabs come in **pairs sharing a texture and an instance count**, one opaque and
one partial:

| prefab | texture | vertex alpha | instances |
|---|---|---|---|
| 67 | `gu_w01c` | 1.00 | 134 |
| 68 | `gu_w01c` | 0.00–0.50 | **134** |
| 12 | `gu_w11c` | 1.00 | 129 |
| 13 | `gu_w11c` | 0.50–1.00 | **129** |
| 14 | `gus_03` | 0.00–0.50 | 129 |

Across the zone: 92 prefabs at a flat 1.00, **127 at a flat 0.50**, 97 ramping
0.00–0.50. That is a base layer plus an overlay whose per-vertex alpha is the
blend weight — the standard way terrain variation was done, and exactly what the
comment at the vertex-colour code already suspected.

**4. The blend weight never reaches the GPU.**
`geometry.setAttribute('color', …, 3)` — **three components**. Alpha is parsed,
counted, and dropped. So every overlay tile draws at full strength over its base,
which is precisely a hard-edged pale square.

That also explains why the earlier attempt failed. It tried to identify bad
meshes by "alpha below 1" and found 288 of 397 — because *most* terrain carries
an overlay. The discriminator was never the point; the missing channel was.

**The fix, for whoever picks this up:** carry vertex colour as **four**
components, make overlay meshes `transparent` with opacity driven by vertex
alpha, and keep them drawing after their base (the `polygonOffset` already
applied to `useAlpha` meshes is there for exactly this z-fighting). Note
`vColor` is already declared `vec4` in this three.js version even without
`USE_COLOR_ALPHA`, so the shader patch swizzles `.rgb` — see the note in
"Smaller ones". Blast radius is wide (127 prefabs in one zone alone), so sweep
several zones before and after and compare numerically.

### 4c. South Gustaberg mismatched ground tiles (original notes)

Pale angular patches of the wrong ground texture. Inspector on an affected tile:
`gus_02`, material 9, blending 0, UV v to 1.13, vertex colour 0.50 — identical to
its correct neighbours in every field the panel reports **except the UV range**.

Ruled out: unreferenced geometry, the blend flag, and UV wrapping. 125 of 397
meshes have UVs past 0..1, but clamping them smeared cliff faces into long
streaks, so that overflow is genuine tiling and `RepeatWrapping` is correct.

Best remaining hypothesis: these are **atlas sub-tiles** — several ground
variants packed into one 512×512 sheet, selected by UV offset — and the parser
lands on the wrong cell. Test by dumping raw UVs for a good tile versus a bad one
and looking for a consistent fractional offset.

### 4e. White screen with bloom, in some places — NOT reproduced

Ryan reports that with post-processing on, the view sometimes goes pure white in
some places in a zone; screenshot supplied for Riverne - Site #A01.

The obvious suspect is the documented one — a NaN fragment smeared white by
bloom's mipmap downsampling (§3, "Some meshes carry zero-length normals").
**A NaN was looked for and not found**, so do not assume that is the cause:

- `[NANSCAN]` (new) sanitises and counts non-finite **positions, UVs and vertex
  colours** at geometry build, alongside the normals that were already handled.
  It reports **nothing** in Riverne, Misareaux, Purgonorgo or zone 100 — those
  attributes are entirely finite. The guard is kept as cheap insurance, but it
  did not fire.
- Census bounds confirm it independently: 0 non-finite of 479 unreferenced
  prefabs.
- `sweep.cjs` over Riverne peaks at mean brightness **193**, under the 200
  blow-out threshold, so an in-place angle sweep from spawn does not reproduce
  it. It is **position**-dependent, not angle-dependent, and the sweep only
  rotates where it stands.
- Suppressing every unreferenced prefab (`?nounref=1`) moves the peak from 193
  to 189, so the stray cloud geometry is not driving it either.

What has **not** been tested, and is now the strongest remaining candidate: the
**hand-written water shader**. It computes in GLSL, so a NaN born there is
invisible to `[NANSCAN]`, which only checks attributes. Riverne carries water
prefabs (blend `0x2000`: `jug_wk01/02/03/07`, `rat_w02c`), and that shader has
form — it silently dropped every draw for days over the log-depth bug.

**The decisive test needs a reproduction, which needs Ryan.** When it next
happens, the bisect is two switches: `?nowater=1` (water drawn with the ordinary
opaque material — if the white goes, it is the water shader) and toggling Bloom
off (confirms bloom is the amplifier rather than the source).

### 4d. Shadow strength

User reports shadows looking weaker than before; cause unconfirmed. Two
candidates, neither verified:
- `shadowRadius` default was raised 260 → 500 at the user's request. The same
  shadow map now covers ~4× the ground area, so shadows read softer. Raising
  `shadowMapSize` to 4096 offsets it.
- AO forcing a linear depth buffer. Shouldn't touch shadow mapping, which uses
  its own depth targets, but it is the other recent rendering change.

---

## 5a. The alpha theory is wrong — the decode is fine, the *meaning* is not

**Measured 2026-08-11, and it retires the hypothesis §5 has carried for months.**
`[ALPHAHIST]` now groups by decode path (`ParsedTexture.format`), and the two
paths behave completely differently:

| Zone | path | textures | opaque | mid-range | distinct alpha levels |
|---|---|---|---|---|---|
| West Ronfaure | indexed | 14 | **100%** | 0% | **2** |
| West Ronfaure | dxt3 | 39 | **0.8%** | 66.5% | **16** |
| Zone 103 | indexed | 10 | 100% | 0% | 2 |
| Zone 103 | dxt3 | 53 | 1.9% | 48.6% | 10 |
| Misareaux | indexed | 13 | 99.5% | 0% | 2 |
| Misareaux | dxt3 | 106 | 0.8% | 64.1% | 16 |

Read that carefully, because it says the opposite of what was assumed:

- The **indexed** path is perfect — a clean 0/255 split, exactly two levels.
- The **DXT3** path yields **all 16** nibble values, which is what a *correct*
  4-bit expansion produces. Not a truncated or misaligned range.
- The **colours from those same blocks decode correctly** — zones look right. A
  wrong block layout or a mistaken format would corrupt colour first and most
  visibly, and it does not.

So the bytes reaching `decompressDXT3` are the right bytes, the nibble order is
right, and the expansion is right. **The decode is not broken.** What is broken
is the assumption that this channel means opacity.

FFXI's DXT3 alpha for terrain is **not an opacity channel**. The comment already
sitting at the `rgba[d+3]` line said as much from a different direction —
"terrain textures average ~120 alpha but carry ~6% texels at zero… the PS2
data-mask use of the alpha channel, not transparency" — and this measurement is
that observation generalised across three zones and 198 textures.

**Consequences, and they are large:**

1. **§5 below should not be pursued as written.** Re-checking A1/81/B1 header
   offsets or `guessCompressedLayout` is chasing a bug that the evidence says is
   not there. Do not spend a session on it.
2. **No blending scheme driven by this alpha can work** — see 4f. Alpha-testing
   at 0.1 is effectively "ignore the channel", which is why it is the least-bad
   behaviour rather than a correct one.
### The spatial discriminator was tried and does NOT separate — 2026-08-11

`[CUTOUT]` (in the census block) reports, per DXT3 texture, the share of texels
at alpha ≤ 16, the rate at which horizontal neighbours cross that threshold, and
`altNorm` — that rate divided by `2p(1-p)`, which is what random scatter would
give at the same share. **~1 means noise, well below 1 means contiguous blobs.**

The prediction was that terrain's data-mask alpha would be scattered (~1) and
genuine cutouts contiguous (<<1). West Ronfaure says otherwise:

| Texture | clear | altNorm |
|---|---|---|
| `ron_kab0` | 94% | **0.02** |
| `ron_riv` | 57% | 0.07 |
| `ron_ro` | 38% | 0.06 |
| `ron_w01c` (terrain) | 17% | 0.18 |
| `ron_k01c` | 87% | 0.43 |
| `hata1` | 22% | 0.08 |

**Every DXT3 texture is contiguous — 0.02 to 0.60, nothing near 1.** The metric
does not separate cutouts from terrain because there is nothing to separate:
none of this alpha is dithered. **Do not try alternation again.**

What the numbers suggest instead, and it is a hypothesis rather than a result:
several textures are **86-94% "clear"**. A sheet that is nine-tenths transparent
is not a translucent surface, it is an **atlas with a small used region and empty
space around it** — contiguous by construction. If so, alpha marks *unused sheet
area* rather than opacity, UVs address only the used part, and alpha-testing at
0.1 works precisely because it punches out regions nothing samples.

That would also join up with **4c**, whose best remaining hypothesis is already
that South Gustaberg's ground textures are atlas sub-tiles selected by UV offset.

**Tested the same day, and the atlas reading is wrong.** `[UVALPHA]` overlays
each mesh's UV bounding box on its texture and compares the clear share inside
that rectangle against the whole sheet. Over West Ronfaure's 192 non-tiling
dxt3 meshes (39 tile and cannot answer):

> **mean sheet clear 51.8% → mean sampled clear 55.7%**

Meshes do **not** avoid the clear regions; if anything they sample slightly more
of them. The decisive single case is `ron_kab0`: a sheet that is **94% clear**,
sampled over the full `uv[0,1]x[0,1]`, on geometry that renders as solid ground.
A mesh covering a 94%-transparent sheet end to end and looking correct in game
proves the game is **not treating this channel as opacity at all**.

So alpha is neither opacity nor a marker of unused sheet area. For terrain it is
data the renderer must simply ignore — which is exactly what alpha-testing at
0.1 accidentally achieves, and why nothing better has ever been found.

**One thing worth keeping from the same run**, because it supports 4c even
though it sank 4b's version: the sheets *are* internally structured. The same
`ron_w01c` texture reads **0% clear** over `uv[0.25,0.93]x[0.00,0.50]` and
**65% clear** over `uv[0.01,0.49]x[0.51,0.99]`. Sub-regions differ enormously
and different meshes address different ones. That is atlas-shaped, and 4c's
sub-tile hypothesis survives — it is *tile selection* that is suspect, not the
alpha channel.

3. **4b needs a different discriminator.** The next measurement is to split
   `[ALPHAHIST]` by *what the texture is used for* rather than how it was
   decoded: if genuine cutout sprites (foliage) show large contiguous zero
   regions while terrain shows noise-like scatter, that spatial difference is
   the separator five share-based attempts all missed. That is also exactly what
   the alternation-rate idea from the model work predicts.

## 5. The strongest open lead (superseded — read 5a first)

> **Partly resolved, 2026-08-08.** The DXT3 alpha *decode itself was checked and
> is correct*: nibble order and the `(a << 4) | a` expansion in
> `decompressDXT3` both match the reference. If alpha is still wrong it is about
> *which bytes reach that function* — the A1/81/B1 header offsets, or the
> `guessCompressedLayout` fallback that infers the pixel offset by working
> backwards from the end of the block. That fallback is the shakier code. Do not
> re-check the nibbles.
>
> **A better lead for 4b now exists.** Model textures turned out to use PS2-style
> *dithered* alpha — a literal checkerboard, measured at 50.0% of texels below
> threshold with **100% alternation** between horizontal neighbours. The fix was
> `isDitheredAlpha` in `lib/modelBuild.ts`, which separates a stipple from a
> cutout by *alternation rate* rather than transparent share.
>
> That is exactly the signal 4b has been missing. All five failed attempts there
> measured **how much** was transparent, and genuine cutouts and terrain sit in
> the same band. A cutout has contiguous transparent regions and rarely
> alternates. **Try the alternation metric on terrain textures.** It cost one
> measurement to find and it works on model art.

The original note follows.

**The DXT3 alpha decode is probably wrong.**

Reference tools and community write-ups describe FFXI terrain textures as having
alpha uniformly `0x00` — that is why enabling blending globally made GalkaReeve's
terrain vanish, and why Noesis's blendhack works by forcing near-fully-transparent
meshes opaque.

Our parsed textures do not look like that. `gus_02` averages alpha 120/255 with
only 6% fully clear; `lat_wf` averages 60 with 50% clear. Only 37 of 349 West
Ronfaure meshes fall in the ≥0.9 transparent band the hack targets.

If our decoder produces smooth mid-range alpha where the reference produces hard
0/255, then **every alpha-driven decision in the renderer is working from wrong
data**. That would plausibly explain 4a, 4b and possibly 4c at once.

Check `decompressDXT3` in `src/renderer/src/lib/ffxi-dat/TextureParser.ts`
against a reference implementation, paying attention to the 4-bit explicit alpha
block: nibble order, and whether values are expanded `a * 17` (0–15 → 0–255) or
by some other scale. Note the **DXT1 path already contains a deliberate hack**
forcing alpha to 255 to stop terrain holes — a sign this area was papered over
rather than solved.

---

## 6. Feature ideas not started

- **Ryan's roadmap additions, 2026-10-21.**
  - **Survey every similar FFXI project, then beat them.** An exhaustive
    search for anything like this app: zone or model viewers, DAT tools,
    browser renderers (xim, kuluu-ffxi), POLUtils, the Ashita/Windower map
    tools, Vanalytics, and whatever else turns up. For each, note what it does
    that we don't. Then build our own version of every feature that fits this
    app's style. Goals: the best and most fully-featured option, and faster
    than the rest. Measure performance against them rather than assuming it.
    Not started. The GPL rule still applies: format facts only, no code.
  - **Ryan chose both directions, 2026-10-21, as two long-term features:**
    - **Map maker.** Build a parchment map from a zone's geometry, in the style
      of the game's own maps. The result must be *editable*, so the user can
      fix whatever the auto-generation gets wrong.
    - **Zone maker.** The diorama idea grown into an editor:
      - Place, move, alter and delete models.
      - Create, edit and remove terrain, possibly from terrain templates.
      - Texture placement and/or a texture painter.
      - Add weather.
  - **Map maker and zone maker: decisions, 2026-11-24 (Ryan).**
    - **Map maker first.** Uses: image to share, print/poster, in-app
      navigation and annotated guide maps (all four). Looks: **both**
      parchment and clean, switchable. Tested first on an open field and a
      town (West Ronfaure, Bastok Markets: both have game maps to compare).
    - **Zone maker:** starts by editing existing zones (a layout saved on
      top of the original). Ryan wants game-loadable files **eventually**:
      fine for his own use, but such files contain Square Enix's assets, so
      they can never go in the public repo or a release. Treat as a late,
      private stage.
    - **Map maker stages (proposed):** 1 a draft plan traced from the
      collision data, PNG out; 2 the looks (paper, ink, grid letters,
      compass, banner); 3 an edit layer saved beside the map (walls,
      labels, markers, routes), so regenerating never loses edits; 4 the map
      beside the 3D view with your position, click to jump; 5 print sizes.
    - **Stage 1 built 2026-11-24 (uncommitted):** Models -> Maps -> **Draw:
      clean / Draw: parchment** (also offered for zones with no game map).
      `lib/mapMaker.ts` `drawZoneMap`, from `parseZoneCollision` (new in
      ZoneFile.ts: the MZB collision alone, no meshes). CollisionParser now
      keeps each triangle's own normal Y (`normalY`, through the object's
      3x3), which tells floors (< -0.5, DAT Y down) from ceilings.
      - Per pixel: the topmost floor's height, ground type (terrain: path,
        grass, sand, snow, stone, metal, wood, shallow/deep water) and
        steepness (normal Y > -0.8 = too steep to walk).
      - Walls (|normal Y| <= 0.35) traced along their edges' footprint,
        keeping the highest top and lowest bottom over each pixel; a wall
        blocks where it stands across a body (feet to 2 units up). Tree
        trunks are walls, so trees come out as dots.
      - **Reachable ground** grows from NPC posts and monster spawn
        regions/spots (raw DAT x, y, z, the same space as collision),
        between neighbours within max(1, 1.2/scale) units, never onto steep
        ground or through a wall. Without the wall and steepness rules it
        crossed Ronfaure's ridges into the out-of-bounds ground behind them.
        West Ronfaure 61% of its floor reachable, Bastok Markets 27%.
      - The page frames the reachable ground plus 30 units (a 768-pixel
        trace finds it, then a 2048-pixel trace of that area); unreachable
        ground fades into the paper over those 30 units.
      - Ink: the edge of the reachable ground, drops over 4 units inside it
        (1.5 scribbled every rock slope), and walls in it. Hill shading
        from the north-west.
      - **North is up** (DAT +z): checked by eye against the game's maps of
        both test zones (Knightwell pond, the San d'Oria gate, East Ronfaure
        exits; Firewater Circle, the West Gate street, the Mines passage).
      - Known: one page per zone (stacked floors: the top one hides the
        lower); parchment paths barely show (stage 2); edges are one pixel.
      - Samples (untracked, *.png is gitignored): mapmaker-bastok-markets-
        clean.png, mapmaker-west-ronfaure-clean.png, -parchment.png in the
        repo root.
    - **Stage 2 built 2026-11-24 (uncommitted):** `lib/mapPage.ts` `composeMapPage`
      sets the trace on a finished page. Parchment: mottled paper (3-octave
      value noise) darkening to a ragged edge, brown ink thickened (one pixel
      per ~900 of page), a ribbon banner with the name, an eight-point compass
      rose, darker tan roads. Clean: white page, frame, plain title, north
      arrow, scale bar in yalms. Both: a 15 x 15 grid, A-O across and 1-15
      down in the margin. The grid is the page's own, not the game's (its
      per-zone map scale and offset aren't read yet). Banner and compass go
      in the two corners holding the least map. `drawZoneMap` now returns its
      ink mask (`ink`).
    - **Tree symbols tried and dropped, 2026-11-24.** The game's own tree
      (cut at runtime from West Ronfaure's map, 11 x 13 at (244, 227)),
      stamped at each trunk on grass, worked, but Ryan found it took too much
      space; maps keep the trunks as the collision traces them (small rings).
    - **Grid alignment, 2026-11-24 (uncommitted; Ryan: match the game's grid).**
      `lib/mapAlign.ts`: world -> game page is gx = ox + s x, gy = oy - s z
      (north up, no rotation), fitted per zone against the game's first map
      page, then the drawer frames exactly the game grid's footprint
      (mapMaker `frame`, no padding), so the page's 15 x 15 grid is the
      game's. Not read from the game: where it keeps those numbers is still
      unknown (it shows your position on its maps, so it has them).
      - Grid: long straight ink runs give the game grid's corner and cell
        (16.9, 16.9, 31.88 on West/East Ronfaure; when not found, 15.5,
        15.8, 32.2 as measured, which matched Bastok and La Theine by eye).
      - Fields ('land'): an orange hatched band (R - B > paper + 22) rings
        every coast; flood from the grid frame, the rest is land; our
        walkable ground over it by intersection over union, starting from
        equal areas and centroids. First try matched edges to ink: the
        land's hatching let a shrunken copy fit anywhere (s 0.066).
      - Towns ('outline'): no band, and street/paper/shading colours
        overlap. Our outline vs the game's ink both ways (harmonic mean of
        the two shares within 2 pixels). Free scale wandered (1.34).
      - **Scales are round:** free land fits gave 0.2024, 0.2018, 0.2010
        (West/East Ronfaure, South Gustaberg): one game pixel per five
        yalms. A fit within 15% snaps to 0.2 and refits the offset.
        Outline fits that don't snap try ROUND_SCALES and keep the best:
        Bastok Markets lands at 0.8.
      - Seen by eye on overlays (our outline on the game page): West
        Ronfaure (IoU 0.67), East Ronfaure (0.60), South Gustaberg (0.56;
        both North Gustaberg exits on the game's arrows), La Theine (outline
        0.45 after snapping; the three exits on their arrows), Bastok
        Markets (0.34 at 0.8: shops, Gold Street, West Gate street). Bastok
        page: Firewater Circle F-G 8, Gold Street J-K 9, as in game.
      - Thresholds: land 0.5, outline 0.3; below them the page keeps its
        own grid and says so. The viewer's note says which method fitted.
      - Not covered: dungeons (one game page per floor; drawn maps are one
        page), zones without a game map (own grid). Census:
        window.__mapAlign {align, map, game, land}, __mapAlignRaw.
    - **Stage 3, the edit layer, 2026-11-24 (uncommitted).** Ryan chose all
      four tools, auto-save plus export, drawn maps only (not over the
      game's pages, though alignment would allow it later).
      - `lib/mapEdits.ts`: labels {x, z, text}, markers {x, z, kind, note}
        (note, NM spawn, NPC, exit, chest, home point), routes {points},
        ink {mode draw/erase, points}, all in world units (DAT x, z) so
        they survive redraws, restyles and reframing. `applyInkEdits` changes
        the drawn map before composing (draw sets ink; erase clears it and
        paints the average un-inked colour round the stroke);
        `drawEditOverlay` draws labels (italic serif / semibold sans with a
        paper halo), markers (vector glyphs, note beside), routes (dashed,
        arrowheads per leg and at the end), the selection and drafts.
      - `components/MapEditor.tsx`: `useMapEdits` (load per zone, save 400 ms
        after a change, undo stack of 200; a drag is one step via
        update(fn, record=false) after the first move), `MapEditToolbar`,
        `MapEditOverlay` (a canvas over the map canvas in page pixels; the
        ink stroke lives in a ref so fast moves all count; a floating input
        for labels and notes). Keys: Delete/Backspace removes the
        selection, Ctrl+Z undoes, Enter finishes a route, Esc cancels.
      - Saving: main process `mapEdits:load/save/import`,
        userData/map-edits/<zone>.json (no game data). Export through the
        existing saveFile; Save PNG merges the overlay into the image.
      - MapViewer composes the page in an effect on [drawn, edits.ink], so
        only ink fixes re-compose (parchment noise is the slow part).
      - Tested in the app with synthetic mouse/keyboard events: label,
        NM marker with note, three-point route, wall stroke, erase stroke,
        reload (edits came back from disk), drag a label, Undo (the drag
        reverted in one step). Not tested: Export/Import and Save PNG (they
        open file dialogs). Test cleanup: remove userData/map-edits (it did
        not exist before).
    - **Trees and bushes left out, 2026-12-01 (uncommitted; Ryan).** Before
      tracing, `leaveOutPlants` drops whole collision objects (CollisionParser
      now records `objectId` per triangle: each visEntry+geometry is one
      object) that are at most PLANT = 8 world units across, mostly upright
      (wall area > floor area: the ground itself is partly made of small
      pieces, and without this test West Ronfaure lost 22,121 pieces of
      ground), and stand where grass is the commonest ground type in the
      3 x 3 block of 8-unit cells round them. Counts: West Ronfaure 10,032,
      La Theine 15,567, Bastok Markets 0 (pixel-identical page). PLANT 4
      left half the trunks; 8 also removes some short fence sections in
      Ronfaure's fields. The viewer's note shows the count. Also: map edits
      now save only after a change by the user (opening a map no longer
      writes an empty file).
    - **Height and canyons, 2026-12-02 (788effb; Ryan: La Theine's
      canyons read flat and the narrow paths down didn't show).** Measured
      first: the pixel walk already reached ~80% of the deepest ground, and
      loosening the slope limit (0.6) or doubling resolution added a few
      percent. So mostly presentation:
      - Depth: walkable ground darkens toward the style's deep tone (clean
        [70,90,70], parchment [150,112,64]; multiplying tan went olive) by
        DEPTH 0.4 over the walkable heights' 2nd-98th percentile.
      - Contours every `contour` units (round step, about 15 lines), mixed
        28% ink (`ZoneMap.contour`). La Theine: 4.
      - Hatching (horizontal, every ~3 px, `pal.hatch`) on canyon sides:
        slope triangles (kind 3: upward, steeper than floor), walls taller
        than LEDGE (trace `cliff`), steep floor, unreached ground with a
        steep local gradient, and unreached ground lower than the nearest
        walkable ground by LEDGE (`nearH`, carried by the distance pass) —
        rooftops and spires sit above, so stay plain.
      - Water out of reach (ground 8/9) drawn as fading water, not hatched
        (La Theine's ponds; Bastok's Blackash River under the bridges).
      - Narrow paths: `meshReach` joins floor triangles through shared edges
        (vertices matched to 0.05 units across pieces; steep and plants
        left out), seeds as before; ground reached that way seeds the pixel
        walk, so paths a yalm or two wide count. The outer edge is now inked
        on the first pixel *outside* walkable ground, and mapPage's ink
        thickening stays off walkable ground (`map.reach`), so a 1-pixel
        path stays visible. Inside, ink only for walls and drops on the
        higher side.
      - Census: window.__mapTest {steep, size} overrides the slope limit
        and page size (for experiments); __mapAlign adds col and seeds;
        ZoneMap now carries heights and steep.
      - Not done: separate pages for floors stacked over each other; the
        game's own path markings; checking the paths in game.
    - **Every-zone sweep, 2026-12-02 (f7f18ae).** A census hook
      (`?census`: `window.__mapSweep(root, zoneId, thumb, npcs)`, MapViewer)
      draws a zone and fits it to each of its game pages without the UI;
      the harness (scratchpad sweep.cjs, analyze.cjs, npccheck.cjs,
      sheet.cjs) ran all 285 zones in about 30 minutes.
      - All 285 draw without an error. 192 have a game map; page 1 is
        accepted on 105, some page on 122.
      - Grid check against BG Wiki's NPC squares (136 NPCs, 10 zones):
        where the fit is accepted 77 of 85 land in the wiki's square, the
        other 8 one square off (NPCs near a grid line, it seems). Where it
        was rejected, 17 of 45: the bar is doing its job (Lower Jeuno and
        Mhaura are a square out), though Selbina is right and rejected.
      - The zone table missed map pages (zoneList `EXTRA_MAP_PATHS`, found
        by reading every map folder): Windurst Waters' own three (it had
        only its [S] twin's, so no map at all), Ve'Lugannon Palace's
        floors, ship and airship route maps, a few dungeon pages. The
        game's placeholder plates ("Dummy Map", "NO MAP") are left out.
      - Why the rest don't fit: (1) no real map (placeholder plates in the
        arenas and Cloisters; ships show a route map); (2) right but under
        the bar (Selbina, Port San d'Oria, Port Jeuno, Onzozo, Qufim);
        (3) wrong: walkable ground the game map doesn't draw (Mhaura's
        big blocks, probably sea floor), wrong scale (Jeuno, Kazham, Port
        Windurst, the Promyvions, Beaucedine's free scale); (4) 17 dungeons
        fit a later page but not page 1, which is the only one tried.
    - **Sweep fixes, 2026-12-02.**
      - Every page: Draw fits the page being viewed; if it fails, the
        zone's other pages one at a time (window kept responsive, progress
        shown), and switches the page view to the one that fits. Gustav
        Tunnel now lines up with its page 2.
      - Deep water (ground 9) is never walkable on the page drawn
        (Mhaura's harbour sheet, Windurst Walls' moat, Carpenters'
        Landing's river), but the fitting draw counts it
        (`drawZoneMap({ deepWater: true })`): the game's plates paint
        rivers and harbours as land, and four zones only fit that way.
        Ground 9 is walkable in the Cloister of Tides, so it can't be
        left out of the fit everywhere.
      - Faster fitting: the round-scale search scores with a few hundred
        points first and refines the best 8 places per scale with the
        full set. A coarse-to-fine wide search halved the time again but
        lost fits by a few points on the full sweep, so it was reverted.
      - A failing land fit no longer beats an outline fit that clears
        its own bar; 0.2 added to the round scales.
      - Full sweep after (before the last tweak): 120 of 122 kept, NPC
        check unchanged (77 of 85 exact). The last tweak (8 candidates,
        not 3) brought back Windurst Waters [S] and Ru'Avitau on a
        rerun of the changed zones; Ghoyu's Reverie is at 0.296 against
        the 0.3 bar.
      - Still open (fix 3): towns. Selbina and Lower Jeuno can be right
        (14 and 12 of 15 NPCs) and still score under the bar, and Mhaura
        is wrong (2 of 15) at a similar score, so the score alone can't
        tell them apart. Placeholder plates should say "no game map".
    - **Towns, 2026-12-03 (98c9041).** 138 zones fit (120 before, none
      lost); NPC check 192 of 249 in the wiki's square, 29 one off.
      - The game draws nearly every map at 0.2 (fields), 0.4 (dungeons) or
        0.8 (towns): 108 of the 120 passing fits. When no round scale
        passes, the best of those three rescues the fit if it scores
        within 85% (STANDARD_PREFER) and clears 0.2 (STANDARD_OK). It
        never overrides a fit that passes: Yhoator, Yuhtunga and Yahse
        were pulled to 0.4 that way, none of their NPCs right.
      - What the page draws (mapAlign `gameDrawing`): the ink less the
        grid lines, thickened 2 px, the plain paper flooded from the
        grid's edge; what's left, in pieces at least a quarter of the
        biggest. A rescued fit needs half our ground on it, any outline
        fit a tenth (`onDrawn`): the Promyvions, Onzozo and Ghoyu's
        Reverie fit at 0.4-0.8 drawn far bigger than the page.
      - The compass rose (a piece 1.5-3.5 cells, about square, in a
        bottom corner): a fit with over 5% of our ground on it is
        rejected (`onRose`; good fits are all at 0). The Boyahda Tree,
        Ruhotz, Ifrit's Cauldron, Castle Oztroja and Ru'Avitau had shrunk
        onto it.
      - All twelve towns that failed now fit, NPC-checked: Mhaura 15/15,
        Port Jeuno 12/12, Ru'Lude 12/12, Selbina 14/15, Lower Jeuno 12/15,
        Port Windurst 11/12, Port San d'Oria 10/12, Upper Jeuno 9/12,
        Kazham 8/10, Norg 8/9; Chateau d'Oraguille by eye. Also Qufim,
        Lufaise, Behemoth's Dominion, Valley of Sorrows, Bhaflau,
        Abdhaljs Isle, Riverne B01.
      - Wrong and still accepted (from before): Yahse Hunting Grounds
        (0/12 at 0.3, drawn bigger than the page) and Yhoator Jungle
        (1/4). Scale fixed 2026-12-04 (see "Scale by coverage" below);
        position still a square out. Wiki NPC squares for 22 zones: scratchpad
        sweep/wiki-npcs.txt (not in the repo).
    - **Zones with no game map, 2026-12-03 (86f28d4).**
      - The placeholder plates were never shown: no zone lists one (they
        were kept out of EXTRA_MAP_PATHS). What was wrong instead: Maps
        listed only zones with pages, so 89 zones couldn't be drawn at all
        (arenas, Cloisters, Abyssea, Dynamis, most of Adoulin and the
        Rhapsodies areas). Maps now lists all 285; those say "no game map"
        and open on "Draw one from the zone".
      - Boats and airships (MapViewer `ROUTE_MAP_ZONES`: 1, 3, 46, 47,
        58, 59, 220-228): the page is the route, not the deck, so no fit
        is tried; the note says so.
      - Deep water counts as ground when it's the floor: if leaving it out
        reaches under 1% of the coarse trace and counting it reaches 10x
        more (`drawZoneMap`, `ZoneMap.deepWater`). Only the Cloister of
        Tides (0% before, 85% now) on a sweep of all 285
        (census `__mapReach`).
      - Open: many of the 89 may have game maps the zone table doesn't
        list (Adoulin, Rhapsodies, Abyssea fields); the folder scan only
        read the eight ROM folders the table uses. 56 zones reach nothing
        from their NPC and monster spots (arenas, Ceizak, Ruhotz, Mount
        Kamihr...), so the page shows every floor.
    - **Every map page in the install, 2026-12-03 (ba29383).** A scan of
      all 52,860 DATs for a map header (`m_` at 0, the texture name at
      0x31; scratchpad mapscan.cjs) found 1,369 pages. New: 90 pages for 39
      zones, added to `EXTRA_MAP_PATHS`: Abyssea (9) and Dynamis (10,
      `dl_data`, ROM/242-267), Adoulin (`ex5_datam`, ROM/293-318),
      Escha and Reisenjima (`gf_data`, ROM/333-342), Whitegate's newer
      page with icons (ROM/169/9). Abyssea - Grauberg and Dynamis -
      Xarcabard had only their twin's page; now their own.
      - Fit (sweep of the 39): 30 fit. The Abyssea and Dynamis fields at
        0.2, the Dynamis cities at 0.8, Adoulin's fields at 0.2-0.4,
        Escha, Reisenjima. Dynamis - Jeuno fits at 1.5 on a page of
        Ru'Lude Gardens only (looks right, not NPC-checked). Don't fit: the
        four Gates, Outer Ra'Kaznar and its [U], Inner Court, Cirdas
        Caverns [U], Leafallia.
      - Every ROM/17 and ROM/18 page the table doesn't list is a
        placeholder plate or a duplicate; zone 286 has a page but no row.
      - 53 zones still have no page: the arenas, Cloisters and Heavens
        Tower (placeholders only), Apollyon, Temenos, the Spires, Mog
        Garden, the Dynamis [D] cities, Mount Kamihr, Reisenjima Henge and
        Sanctorium, other instanced areas.
    - **Textured style, 2026-12-03 (d57c9d6).** Ryan asked for the
      ground's real art as an option: "Draw: textured" (MapStyle
      'textured': the clean page and palette, then lib/mapTexture).
      - `renderZoneTopDown`: the zone's visible model (parseZoneFile, with
        the companion texture DAT as App reads it) drawn by an orthographic
        camera over exactly the map's frame, one pixel per map pixel, in
        DAT space (the collision's; ZoneViewer turns both over at the root).
        Sky, weather, D3M, sprite and celestial meshes left out (their
        filters moved to lib/zoneMeshKinds, shared with ZoneViewer).
        Unlit, texel x vertex colour x 2 (the parser reads 128 as 0.5).
        Transparency by the game's rules: `_` cut-out at 0.375, 0x8000
        blended, else opaque.
      - Roofs, ceilings and canopies: a float texture of `ZoneMap.heights`
        (topmost floor per pixel) and the fragment shader drops anything
        more than 2.5 units above it (KEEP_ABOVE).
      - `texturedGround`: the art on floor pixels; walkable at full with
        hill shading (0.3) and contour lines at 30% of the ink; out of reach
        (roofs, ledges) at 45% over the drawn map; ink on top.
      - Checked: Port Jeuno (streets, docks; the gatehouse passages read
        nearly black, their baked indoor light), Gustav Tunnel (pale
        limestone; 99.9% of the floor drawn), East Ronfaure (paths and the
        stream through the forest floor), Riverne A01 (18k placements, about
        2 s more than clean). The model is read once a zone (MapViewer
        `model` ref). Census `__mapArt` holds the raw render.
      - Not done: no option to brighten dark interiors; town room
        interiors (lib/zoneRooms) aren't merged, so shop floors under a
        roof show the roof faded.
    - **Textured polish, 2026-12-04 (3aa5c31).**
      - Town interiors merged into the model as the Zones tab does
        (roomFileIds, fileIdPath, mergeRooms; `?norooms=1` leaves them
        out). Bastok Markets' shops show their wooden floors; Port Jeuno's
        gatehouses their tiles.
      - Dark ground lifted (`lift`): luminance l -> l + (1 - l)^3 x 0.45,
        colour scaled to match; light ground nearly unchanged. Port Jeuno's
        black passages read; East Ronfaure's forest floor a lighter green.
      - Out-of-reach art follows the drawn map's own fade into the paper
        (weight 0.45 x distance from the paper colour / 90). It had laid
        flat grey blocks over the sea floor round Bastok Markets.
    - **Outline style, 2026-12-04 (85b2116).** Ryan: black and white,
      "purely a sort of outline of the collision info", so a user can colour
      it in. "Draw: outline" (MapStyle 'outline').
      - mapMaker `outlineOnly`, after the normal drawing: the ink mask the
        other styles use (walkable edge, walls, ledges) plus a line where two
        reachable ground types meet (grass/road, stone/sand; deep water
        counts as water). Everything else white. No fill, no shading,
        no texture.
      - mapPage: white page, black ink, no grid lines across the map (the
        frame, letters/numbers, title, north arrow and scale bar stay).
      - Checked: Bastok Markets (closed wall and building outlines, fountain
        rings) and East Ronfaure (zone edge, roads as double lines, a few
        small tick marks where grass patches meet the forest floor).
    - **Scale by coverage, 2026-12-04 (87a1c21).** The jungle pages
      (Yhoator, Yuhtunga, Yahse) draw trees, not painted land, so they fit
      by outline, and the outline score kept rising past the right scale:
      Yhoator 0.35 at 0.2 with 96% of our ground on the page's drawing,
      0.42 at 0.3 with 60%. mapAlign now ranks the round scales by score x
      coverage (`coverage`, the share of our reachable ground on
      `gameDrawing`'s footprint). All three jungles now 0.2.
      - Full sweep (scratchpad sweep/results7.jsonl): 148 -> 146 fits.
        Lost Den of Rancor (wrong before: our ground in a corner, off the
        drawing) and Mamool Ja Training Grounds (wrong at both scales by
        eye). Moved, all better by eye: Dynamis - Windurst 0.8 -> 0.5,
        Dynamis - Jeuno 1.5 -> 0.8, Eastern Adoulin 1.25 -> 0.8, Cirdas
        Caverns 0.4 -> 0.3, Caedarva Mire 0.25 -> 0.2, Yorcia Weald 0.3 ->
        0.25.
      - NPC check (22 zones): 190 of 250 in the wiki's square (192 before),
        39 one off (29), the rest further (29 -> 21). Castle Oztroja's
        Antiqix 7 off -> exact. Yahse total error 19 -> 13 squares,
        Yhoator 5 -> 4, Yuhtunga 1 -> 3.
      - Still open: the jungles' position. At 0.2 their NPCs are one square
        out, the same way within a zone (Yahse one left, Yhoator one right
        and down). The tree art is wider than the paths, so neither the
        outline nor coverage pins the place; ranking positions by score x
        coverage too (tried) changed nothing.
    - **Zones in parts, 2026-12-05 (6bd9a2d).** Of the 53 zones no page
      fit (sweep/results7), many are separate pieces of floor that the game
      draws one page each: the Gates (one page per half), Delkfutt's floors,
      Bibiki Bay's isle, Horutoto's towers. When no page fits the whole zone,
      Draw now splits the zone's seeds by the floor island they stand on
      (mapMaker `seedIslands`, sharing `seedRoots` with `meshReach`), and tries
      the biggest parts (up to 10, each at least 3% of the floor) alone, page
      by page, the viewed page first. The first part that fits is drawn alone,
      framed to its page; the note says to view another page and draw again
      for another part.
      - 13 zones gain a fit, all checked by eye (scratchpad sweep/img13):
        Bibiki Bay, Crawlers' Nest [S], Dho/Moh/Sih/Woh Gates, Middle and
        Upper Delkfutt's Tower, Outer Horutoto Ruins, Phomiuna Aqueducts,
        Quicksand Caves, Riverne - Site #A01, Temple of Uggalepih.
      - One wrong part fit, Den of Rancor (drawn twice too big, at 0.8),
        is kept out by `PART_ON_DRAWN` = 0.3: it has 0.27 of its ground on
        the page's drawing, the right ones 0.33 (Temple, whose rooms are
        hollow outlines) to 1. A thin margin; filled footprints, distance to
        the drawing and the part's share of the zone (tried) separate it no
        better.
      - Speed: each try was ~7 s a page (the outline search over ~70 scales).
        `alignToGameMap(..., { standardOnly: true })` searches only near 0.2,
        0.4 and 0.8 and skips the fine refine the round-scale search redoes:
        ~1.4 s, same results on all 53 zones (every right part fit was at a
        standard scale). Worst case, a zone where nothing fits: Den of Rancor
        150 s for Draw (whole zone ~70 s of it, as before). Dho Gates 45 s.
      - The other floors of a stacked zone still show as faint unreachable
        hatching inside the part's frame (Delkfutt). Levels (below) fix
        that where the level is the part that fits.
    - **Levels, 2026-12-05 (1f2d355).** A dungeon whose levels stand
      over each other and join by ramps is one island, so the parts above
      can't split it, but the game still gives each level a page. The seeds'
      heights show the levels (Crawlers' Nest -35/-10/0, Castle Zvahl Keep
      [S] -70/-50/-15/0, the Shrine of Ru'Avitau -100/-15/0/100). mapMaker
      `seedLevels` splits the seeds where 2.5-unit height bands hold almost
      none (0.4% of them; a plain 10-unit gap only split the Shrine, ramps
      fill the rest), and `drawZoneMap`'s new `band` drops the floors outside
      a level's heights (+-4 units). MapViewer `zoneParts` = the islands,
      then the levels; Draw and the census sweep both use it.
      - Sweep of the 53 (scratchpad sweep/all17.jsonl, pictures img17): 20
        zones fit now, 7 more than islands alone: Castle Zvahl Keep [S]
        (3 pages), Chocobo Circuit, Crawlers' Nest, Ifrit's Cauldron, Mamook
        (2 pages), Outer Ra'Kaznar, the Shrine of Ru'Avitau (2 pages). Middle
        Delkfutt's Tower fits 6 of its pages (3 before), Upper Delkfutt's 2.
        All checked by eye; Chocobo Circuit has same-height buildings off the
        page's drawing, and the Shrine's page 4 (its main level) is the
        loosest: our corridors sit in its rooms, and a piece of that level
        lies off the page.
      - Tried and dropped: parts from the floor itself for zones with too
        few NPCs to seed from (Ruhotz, the Salvage remnants, Nyzul, the [U]
        instances). Their collision is thousands of loose pieces, by mesh or
        by pixel, and only Cirdas Caverns [U] gained a right fit (Ruhotz a
        wrong one).
      - Draw is slower where nothing fits: Den of Rancor 195 s (8 parts x 9
        pages after the ~70 s whole-zone try). Castle Zvahl Keep [S] 78 s.
    - **The game's parchment, 2026-12-05 (eb568aa).** Ryan sent a blank
      copy of the game's map sheet (2000 px) for "Draw: parchment". It is
      the game's art and the repo is public, so it isn't shipped; instead
      `lib/mapParchment` rebuilds the same sheet from the player's own
      install: every area map is drawn on it, so over the first page of each
      zone (196 pages; the 115-odd whose grid is found at the usual place,
      x0 16.9, y0 17.1, cell 31.87 of 512) each pixel's 80th percentile by
      brightness, with each page's drawing, land and (grown 14 px) compass
      rose left out, is the blank sheet. A median left the banners' and
      roses' thin edges in; the bright-leaning pick drops them, and the
      sheet's own grid and letters, on every page, stay. ~18 s, once a
      session (MapViewer `gameSheet`, kept in memory: no cache file).
      - `composeMapPage(..., { sheet })` stretches the sheet so its grid is
        the map's (exact for a map framed to a game page) and leaves out its
        own frame and labels; banner and compass rose are still ours. A map
        on its own grid is redrawn square for parchment, round its middle,
        so the sheet isn't stretched (Cloister of Flames was 1422 x 2294).
      - The sheet is 512 px, so it is soft at 2200 px. Ryan's 2000 px copy is
        sharper: see the next entry.
      - `pageGrid` (mapAlign) is the grid finder, exported.
    - **A parchment picture of the player's own, 2026-12-05 (2b7577d).**
      "Parchment image…" beside "Draw: parchment" picks a picture (main
      `parchment:pick`, a file dialog); only its path is kept, as
      `parchmentImage` in settings.json, and only the main process reads it
      (`parchment:get`), so the renderer never names a file. The chip
      "Parchment: name ✕" forgets it (`parchment:clear`, deletes the key) and
      shows the game's sheet again; "(can't read)" when the file has moved.
      - `parchmentFromImage` (mapParchment) finds the picture's grid on a
        512 x 512 copy, so a copy of the game's sheet at any size lines up
        (Ryan's 2000 px one: crisp letters and torn edge). A picture with no
        grid, or not square, is plain paper under the page's own frame and
        letters (`Parchment.grid` null).
      - On a sheet our faint grid is drawn only over the map's ground (masked
        by it): the picture's grid, found at 512 and scaled up, sits a pixel
        or two off, and the two read double on bare paper.
      - Tested through the remembered path (the file dialog can't be driven
        from the harness): Ryan's picture, a gridless gradient, a path that
        doesn't exist, and the ✕ (settings.json back to its two keys).
    - **Fit cache, 2026-12-05 (32c00d9).** The page match (which game
      page, which part, the fit) doesn't depend on the style, so draw()
      remembers it per install + zone + page for the session (`fitCache`,
      MapViewer), stored under both the viewed page and the page it matched.
      A style switch on the same zone skips the whole search.
      - The search always draws in 'clean' now (it already did for parts);
        the chosen style is drawn once afterwards with the cached fit.
      - Castle Zvahl Keep [S]: clean 58 s first, then outline 1 s, textured
        3 s, parchment 24 s (that one is the session's first sheet build,
        about 18 s); each still "matches the game's map page 1 for the part".
      - Not cached across restarts, and a failed search is cached too, so a
        zone that doesn't fit only pays the long search once a session.
    - **Outpost marks place the jungles, 2026-12-05 (3ee5616).** The
      jungle pages draw trees wider than the paths, so the outline fit found
      their scale (87a1c21) but not their place: every NPC a square out.
      A field page with a conquest outpost puts a small solid red dot (3 x 3)
      at the end of its "Outpost" pointer, where the outpost's guards stand.
      Draw now finds it (mapAlign `outpostDots`: red clumps of 6+ pixels
      inside the grid) and moves a whole-zone fit so the nearest guard
      (", R.K." / ", I.M." / ", W.W.") stands on it (`snapToOutpost`); the
      HUD adds "placed by its outpost mark".
      - Only a page with exactly one red dot and a guard within one square
        of it: towns mark other things in red (3 to 28 marks), and Port
        Windurst has a guard 32 px from one.
      - Sweep of all 232 zones with pages (`window.__outpost`, scratchpad
        outsweep.cjs / outan.cjs): 13 snap. 11 already fit and move 3 px or
        less (West Ronfaure 2.1, Valkurm 1.9, Pashhow 1.8...), a check of
        the fit as much as a fix. Yhoator moves 19 px left and 11 up,
        Yuhtunga 22 left and 2 down. Wiki NPC squares: Yhoator 0 -> 3 of 4,
        Yuhtunga 0 -> 3 of 3.
      - Many outpost zones' pages have no dot this finds (Beaucedine, Qufim,
        Xarcabard, the [S] fields, Lufaise): they keep the outline fit.
      - Yahse Hunting Grounds (no outposts in Adoulin) is still out. Its
        NPCs want about 15 right and 30 up, but there its trails stop well
        short of the three southern exits, which the unshifted fit reaches.
        Left as is.
      - Tried and dropped: scoring our ground on the page's light paper
        (the jungle paths are light between tree clumps). It points the
        right way on the jungles but moves West Ronfaure 24 px, Valkurm and
        Port Jeuno too. The game's own world-to-map table is in
        FFXiMain.dll (ximap's TECHNICAL.md, MIT: 14-byte records, zone, map,
        scale, offsets), but that file is packed in this install (.text has
        no raw bytes), and unpacking it is off the table.
      - **Found on the way, for later: zone lines.** Zone DAT blocks of type
        0x36 begin "RID": a count at +0x38, then 0x40-byte records from
        +0x40 with a position (+8, +12, +16), box size (+0x20..+0x28), a
        4-character id (+0x2C) and, on the bigger box of each pair, the
        destination's id (+0x30). Yhoator's `f_yu` block: 24 records,
        z3g0..z3gn, the west four leading to Yuhtunga's z3f5..z3fb (and
        Yuhtunga's lead back), z5p* the Cauldron, z4f* the Temple. Another
        RID block (`fs_1`, ids f3g*) has big boxes by water: likely fishing
        areas. The page's exit arrows are drawn loosely (Yahse's three are
        spaced the wrong way round), so they don't place a map, but exits
        could be drawn on ours. Census: `window.__blocks`,
        `window.__blockBytes(root, path, type)`. Drawn since: next entry.
    - **Exits on drawn maps, 2026-12-05 (9b1fc96).** Every drawn map
      marks the zone's exits with the edit layer's exit mark (the arch) and
      the name of the zone each leads to; "Exits (n)" beside Save PNG turns
      them off. They draw on the overlay and into Save PNG but aren't edits:
      not saved, not selectable.
      - `parseZoneLines` (ffxi-dat/ZoneFile) reads the RID blocks: lines with
        a "z" id and a destination id. 198 zones have them, 845 lines with a
        destination.
      - Where each leads: the destination id stands in the other zone's
        file, so `scripts/build-zone-lines.cjs` (with a census app on 9335)
        reads every zone file once and writes resources/zone-lines.json,
        `{ lines: { "<destination id>": zoneId } }`: 841 ids, 1 not found
        (zone 267's z7f2 -> z7t1). Only ids and zone numbers; positions are
        read from the player's install at draw time.
      - Lines back into the same zone are left out (61: the towns'
        residential doors, zmr*/zms*, each town with its own letters).
      - `lib/zoneExits`: `zoneExits` names them; `exitsOnMap` keeps those
        with floor at about their height within 15 units (`map.heights`),
        so a part or a level drawn alone shows only its own. One name per
        group of exits to the same zone within 300 units of each other, on
        its easternmost exit so the name reads clear of the rest.
      - **Exits are also seeds** for the reachable ground (`walkableSeeds`
        takes the zone lines): quiet paths no NPC or monster stands on now
        draw. Yhoator 76% -> 78% reachable, its trails to Den of Rancor and
        the south-west Yuhtunga exit appear; Bastok Markets 23% -> 26%. NPC
        check (22 zones): 189 in the wiki's square, 190 before (one Upper
        Jeuno NPC over a line).
      - Checked by eye: Yhoator (12 exits; Cauldron, Temple, Den of Rancor,
        Yuhtunga), Bastok Markets (Port Bastok, Metalworks, South Gustaberg,
        Mines), Dho Gates page 1 (Cirdas Caverns, Foret de Hennetiel x2,
        Marjami Ravine).
      - Not done: names that dodge each other.
    - **Exit arrows, 2026-12-05 (1d3fb2a).** Exits are drawn as arrows
      the way out, as the game's pages draw them, with the name past the
      tip (left of a west arrow, below a south one); green with dark edges,
      white with black on the outline style.
      - The way out: each exit is a pair of boxes, the big one with the
        destination and a small one 3-6 units inside it, so small -> big
        points out. Checked against Bastok Markets' four (Mines south, South
        Gustaberg south-west, Port Bastok north, Metalworks west), San
        d'Oria's three and Yhoator's twelve. 804 of 845 exits have a small
        box within 12 units. `parseZoneLines` now returns every "z" line
        (`to` empty on the small ones), and `walkableSeeds` takes them all.
      - The other 41: the box is thin across the way through (thin in z at
        yaw 0; yaw at +0x18, turning local z to (sin, cos)), and of its two
        senses the one with less floor at the line's height over 60 units
        is out; failing that, away from the middle of the reachable ground
        (`wayOut`). The floor test alone was wrong on 3 of Yhoator's 12
        (doors in the Temple's gatehouses), hence the pair first.
    - **Exit names dodge, 2026-12-05 (cc29b97).** Each name takes the
      first free spot of six round its arrow (past the tip first, then the
      tip's two other sides, then beside the arrow's foot); free means off
      the other arrows, the names already placed, the player's markers, the
      title banner and compass (`pageChrome` in mapPage.ts, shared with
      `composeMapPage`), and inside the map's frame. With none free, the
      least covered. Checked on Bhaflau Thickets (two Aydeewa arrows facing
      each other: one name now above, one below), Western Altepa, Lower
      Jeuno and Tavnazian Safehold (unchanged, nothing in the way).
      - Dead end, the town "m" boxes: small boxes over town buildings
        (Southern San d'Oria 31, Port Jeuno 26, Metalworks 23; 34 zones)
        with indices 0x105-0x27c running on across towns. Likely the town
        map's facility markers, but no name table for them is in the DATs:
        "Auction House", "Guild Salesroom" and "Chocobo Stables" only turn
        up in the chat auto-translate dictionaries (ROM/76/23, ROM/168/25),
        NPC name lists (ROM/27/*), dialog and quest logs. The table is
        presumably in the packed FFXiMain.dll, which stays unopened.
    - **Outpost confirms a fit, 2026-12-05 (28dc4f8).** A fit under
      the bar is trusted when the page has one outpost dot and a conquest
      guard lands within an eighth of a square of it (`confirmByOutpost`,
      then moved onto the dot); the HUD says so. Of the 86 zones without
      a fit in the outpost sweep, only Cape Teriggan qualifies: its page
      (ROM/282/121; ROM/17/37 is a "Dummy Map" draft) is a loose
      illustration with no paths, so the outline scored 0.27 at the field
      scale 0.2, yet its guard stood 1.3 px from the dot. Overlaid on the
      page, the map sits in the cape's land with the guard on "Outpost".
    - **Draw fits on several cores, 2026-12-06 (c7ee2fe).** The page
      and part tries (alignToGameMap) run in up to 8 workers
      (`lib/fitPool.ts`, `lib/fitWorker.ts`, Vite `?worker&inline`); the
      answers are picked in the one-core order: every page at once, the
      viewed one taken if it fits, else the best other; then parts page by
      page, the first that fits (later tries aren't started once one has).
      While the pages are tried, the zone's parts are drawn on the main
      thread, for zones with more than one page. With no workers the same
      code runs on the main thread.
      - The CSP needed `worker-src 'self' blob:` (index.html): the inline
        worker is a blob URL, refused under `script-src 'self'` alone,
        which silently fell back to the main thread.
      - Times, fresh page load, Draw: clean (before -> after): Upper
        Delkfutt's Tower 47 -> 15 s, Middle Delkfutt's 49 -> 27, Den of
        Rancor (no fit) 134 -> 33, Crawlers' Nest 71 -> 24, Castle Zvahl
        Keep [S] 53 -> 26, The Boyahda Tree (no fit) 81 -> 21, Gustav
        Tunnel 16 -> 10, Bastok Markets 13 -> 10, West Ronfaure 7.5 ->
        5.5, Yhoator 14 -> 9.5, Cape Teriggan 11 -> 8.5. Same page and fit
        in every one; the packaged build too (Gustav 10.5 s).
      - mapAlign: a page's reading (ink, grid, land, drawing, distance
        map) is kept with the page (`readPage`), and the outline search
        held to the standard scales searches only those three (it went
        over ~18 near them, then the round-scale search did them again).
        Results identical on a 9-zone sweep; on its own no faster: the
        time was the free-scale whole-zone searches and the land fit.
    - **Workers let go after each Draw, 2026-12-06 (16a02bf).** Each
      fit worker kept the last 48 maps and pages it was sent (a zone map
      is ~10 MB), so 8 workers could hold several GB across a session.
      Now fitJobs ends by telling every worker to clear (`clear: true`)
      and forgets what each was sent; keys are per Draw, so nothing was
      reused across Draws anyway.
      - **Every-zone Draw sweep** (Draw: clean, or "Draw one from the
        zone", on all 285 zones in one session of the dev build): no
        errors. 164 fit a whole page (13 of them placed by the outpost
        mark), 21 fit by a part, 14 boats/airships keep their own grid
        (route maps), 53 zones have no game map (arenas, Cloisters,
        Dynamis [D], etc.; 1-3 s each), and 33 found no fit (Den of
        Rancor, Sea Serpent Grotto, Onzozo, Monastic Cavern, Boyahda
        Tree, the Promyvions, the Remnants, Pso'Xja, Hu'Xzoi, Ru'Hmet,
        Ceizak, Cirdas [U], Outer Ra'Kaznar [U], ...). Median 10.6 s,
        slowest Shrine of Ru'Avitau 37 s; 44 min for the 232 with pages.
        Main heap held at 177-304 MB; the app's processes were 1.5 GB
        after the 232 and 0.9 GB after the 53 more (GC, no growth).
      - The zone list has two "Ship bound for Mhaura" (221, and 228 the
        pirates' crossing) and two "Ship bound for Selbina" (220, 227):
        same names, so they can't be told apart in the list.
    - **Pirate ships named, 2026-12-06 (a653d5d).** zone-seed-data.csv
      rows 227 and 228 are now "Ship bound for Selbina (Pirates)" and
      "Ship bound for Mhaura (Pirates)" (LandSandBoat's names for those
      ids, zone-music.json). Nothing looks a zone up by name (music,
      weather, scenes, exits all go by id); no other names repeat apart
      from 11 rows with no name.
    - **Zones with no reachable ground, 2026-12-06 (9263b5a).** 23
      zones drew with 0% reachable (the sweep above). Two causes:
      - **Ceizak Battlegrounds:** 234 collision triangles ten million
        units out (z -9.9e6; the zone spans +-600), 21 of them floor,
        framed the page round them: a 263-pixel sliver at 0.00 px/unit.
        mapMaker now leaves out any triangle past 50,000 units (`FAR`,
        `stray()`) in drawZoneMap and seedIslands. A probe of every
        zone's collision found none past 20,000 elsewhere. Ceizak now
        fits the game's map (outlines, 44%) and matches it by eye: the
        three paths to Yahse at F/H/J 5, Western Adoulin at K7, the sea.
      - **No seeds:** no NPC posts, spawns or exits in the data
        (Ruhotz Silvermines, Hall of Transference, Cirdas Caverns [U],
        the Assault areas, Dynamis [D], ...), so every floor counted as
        reachable. walkableSeeds (MapViewer) now falls back to the
        zone's positioned marks (doors, event points: npc-marks.json)
        and cutscene actors, kept only if their islands cover at least
        20% of the floor by area (`MARKS_SHARE`, `seedShare()` in
        mapMaker). Below that they sit on a corner (Rala Waterways [U]
        1.4%, Mamool Ja Training Grounds 9.9%, Monarch Linn 3.9%, Mount
        Kamihr 2.2%), and the page framed the corner: Rala and Mamool Ja
        lost their fit at 25% before the threshold.
      - Redrawn, all 23: 12 now reach 38-80% of their ground; every one
        that fit before fits the same page at the same scale (fit a few
        points lower, the frame being tighter); the rest unchanged.
      - Still no fit: Ruhotz Silvermines and Cirdas Caverns [U] have 18
        pages, each a small piece of the mine (a mission area), and the
        whole-zone drawing matches none; Hall of Transference is three
        separate halls on 3 pages; Outer Ra'Kaznar [U] has no marks.
    - **Ground tiles aren't plants, 2026-12-06 (a8a875c).**
      leaveOutPlants took small, mostly-upright objects on grass for
      trunks. Some caves and jungles are built of such tiles: Monastic
      Cavern lost 3,679 and drew in fragments (no fit), Mamook 12,906
      (part fit only), Dragon's Aery 436. Now an object whose floor
      shares an edge with another object's floor (vertices to 0.05) is
      ground and stays; a trunk's top joins nothing. `__mapTest.noPlants`
      turns the filter off, for comparing.
      - Tried and dropped: keeping only such objects' floor and leaving
        out their sides (Crawlers' Nest's reach fell 76% -> 49%); a
        zone-wide share of small objects (Mamook, a jungle, scores as
        high as the caves that already fit).
      - Every-zone sweep against the one before: none worse, no page
        changed, no errors; fits move by 2 points at most. Better:
        Monastic Cavern (fits, 38%), Mamook (whole page 1, 34%),
        Crawlers' Nest (whole zone drawn, its second floor on page 16),
        Riverne - Site #A01 (whole, same page and fit). West Ronfaure,
        Yhoator and Aydeewa unchanged. Median Draw 10.6 -> 8.1 s.
      - Now: 169 whole, 18 part, 53 no game map, 14 route maps, 31 no
        fit (the pieces-per-page instances, the multi-page dungeons, and
        single pages: Promyvions, Qulun Dome, Dragon's Aery, Hall of the
        Gods, Leafallia, Sealion's Den, Altar Room, Onzozo).
    - **What's left, looked at 2026-12-06 (not changed):**
      - Dragon's Aery: the game's page draws only the arena and a short
        path; our reachable ground runs far along winding paths it leaves
        out. Leafallia, Qulun Dome, Altar Room, Sealion's Den: the page
        draws a small or partial plan of what we reach.
      - Salvage Remnants: one seed each (an exit), so one floor (Zhayolm
        17%) and no parts to try. Adding the marks there as for zones
        with no seeds was tried and dropped: by seedShare they reach
        0.2% of the floor, because the floor's pieces don't share
        vertices (the mesh islands are tiny; the raster trace joins
        them). A raster share would be the way, and their pages still
        show one floor each.
      - The pieces-per-page zones (Ruhotz, Cirdas [U], Nyzul, Ghoyu's,
        Alzadaal) need a fit that places a page inside the drawing
        (page ink covered by our ground), not one that matches the
        drawing to the page as alignToGameMap does.
    - **Pages that draw a piece of the zone, 2026-12-07 (75dfa8d).**
      When no page fits the whole zone or a part, each page is now placed
      inside the whole drawing (mapAlign `placePiece`, `opts.piece`
      through fitPool; method `'piece'`). The HUD says the grid matches
      the page "for the piece of the zone it draws"; another piece needs
      its page viewed and Draw again.
      - The page's ink is read as `gameDrawing().pieces`: the drawn rooms,
        without the banner and top labels (Alzadaal's scroll ends were
        matched and its rooms dropped by the 25%-of-biggest rule).
      - Score: cover (page rooms on our reachable ground), recall (page
        outline near our outline) and precision (our outline in the
        page's box near its ink), as F1. Scales 0.4 and 0.8 only (0.2 put
        Cirdas [U] page 15 in the wrong place). Accepted when cover >=
        0.6, F1 >= 0.35, the best beats the next place apart by 1.15x,
        and fill >= 0.5 (share of our ground in the page's box that the
        page draws; wrong ones were 0.03-0.39, right 0.51-0.93). Then
        drawn on that frame and checked again (pieceCover >= 0.48).
      - Placed, each checked by eye on the page: Den of Rancor p1 (77%),
        Ghoyu's Reverie p3 (79%), Labyrinth of Onzozo (76%), Nyzul Isle
        p8 (61%), Outer Ra'Kaznar [U] p1 (90%), Pso'Xja p6 (84%),
        Ruhotz Silvermines p2 (81%), The Boyahda Tree p2 (41%). Draw
        takes 10-40 s for these zones (the pass runs only after the
        others fail). Rejected as unsure: Hu'Xzoi, Alzadaal p2.
      - The 31 no-fit zones rerun; the every-zone sweep was not rerun
        (nothing changes for a zone that fit before). Census builds log
        each try to `window.__pieceLog`.
      - Now: 169 whole, 18 part, 8 piece, 53 no game map, 14 route maps,
        23 no fit.
    - **Line up by hand, 2026-12-07 (8ac5e86; Ryan's idea).** A "Line
      up by hand" button on a drawn map (not route maps) opens MapLineUp:
      the game's page (shown 2x) with the whole zone, drawn clean and
      unframed, laid over it as blue outlines or the drawing, with a
      see-through slider. Drag moves; the wheel scales round the pointer
      (Shift: fine); arrows nudge 1 px (Shift 0.2), +/- scale round the
      grid's middle; Esc cancels. The HUD shows the share of the page's
      drawing on our ground (pieceCover, re-measured 250 ms after a move)
      and the numbers. It starts from the current fit, the page's saved
      line-up, or our ground fitted into the grid; page buttons carry the
      numbers over to a page with none.
      - Saved as three numbers a page (s, ox, oy as toGamePage) in the
        app's data folder, `map-lineups.json`, keyed `zoneId|page path`
        (lib/handLineups; IPC mapLineups:load/save). Method `'hand'`
        (mapAlign `handAlignment`: the page's grid and its frame).
      - Draw: the viewed page's hand line-up first (no search); else the
        usual fits; else another page's hand line-up. The automatic result
        is cached before that fallback, so a second Draw is quick (Cirdas
        [U] 4 s). "Forget mine" removes it and the map is fitted again.
      - To build Ryan's in: read his map-lineups.json, Draw each zone page
        in the census build and check with the page overlay (scratchpad
        overlay3), then copy the good ones into `SHIPPED` in
        lib/handLineups.ts (a player's own for the same page wins).
      - Tested in the dev app (Qulun Dome, Cirdas [U]): open, drag, wheel,
        keys, save, the redraw, reopen as saved, forget, the other-page
        fallback. The test file was deleted.
      - For the many-page zones (Ryan, after doing the one-page ones):
        Save now stays open for the next page, page buttons tick the pages
        with a line-up, and Close (or Esc) draws the map again if anything
        was saved or forgotten (667c846). Tested with `--user-data-dir`
        on a scratch folder, since Ryan's app was open with his file.
      - Ryan's report after the one-page zones (2026-12-08), and what was
        done (667c846):
        - Salvage Remnants were "one large square": one seed (the entrance)
          so only its floor was drawn, at 21 px a unit. The line-up now has
          Ground: Reachable / All ground (drawZoneMap with no seeds: every
          floor) and Fit to page (ground fitted into the grid). All ground
          shows each Remnants floor with its walls, Ru'Hmet's page 4 rooms
          (five small square rooms) and Cirdas [U] page 18's cave (the
          separate piece south-west). A hand line-up drawn on a frame where
          nothing is reached draws all ground there (anyReach false).
        - Throne Room's pages (m_165_01-04) are the game's own, banner
          "Castle Zvahl Keep": the Keep's floors with the throne room as the
          middle square. Its collision shares the Keep's coordinates; the
          Keep's fit (s 0.4, ox 272.1, oy 256.45) puts the room in that
          square (overlay checked). Built in (SHIPPED) for all four pages.
    - **Ryan's hand line-ups built in, 2026-12-08 (51cb366).** He lined
      up all 22 remaining zones (83 pages). Each was checked two ways:
      - Drawn in the app on its line-up and laid on the game page (scratchpad
        checkall.sh + overlay3, zoomed sheets with ntile.cjs, a PNG tiler
        that needs no app). All sit on the page's rooms.
      - Census `__checkHand(ffxiPath, zoneId)`: placePiece with `around`
        (only within 12 px and 4% of the hand's place, on every floor)
        scores the hand's place and the best near it. Outline pages: the
        best is a few px off and 1-10% better (the noise); on the Remnants
        it leans to +4% scale because the page's walls are inked outside
        ours, so the hand's numbers were kept, not the score's. Pages drawn
        as shaded land or forest (Promyvions, Leafallia, Sealion's Den) the
        score can't read; the overlays judged those.
      - Copied as he set them into SHIPPED (lib/handLineups.ts), by zone.
      - Drawing: a hand-lined page whose drawing lies mostly (under 40%) on
        unreached ground gets walkable places from the page's own drawn
        rooms (mapAlign `pageSeeds`: up to 1200 points at the topmost
        floor's height, drawn with every floor) added to the zone's, kept
        when that puts 20 points more of the page on ground. 19 pages:
        Ru'Hmet 3-4, Cirdas [U] 18, Hall of the Gods, Ra'Kaznar 2, the
        Alzadaal buildings, the Remnants' first two floors (73-74% now).
        Every floor in the frame was tried first: it drew the Remnants'
        neighbouring floors and a flat box round Hall of the Gods' hall.
      - The status line no longer gives the share of the page on our ground
        for hand line-ups (the line-up view does): meaningless on shaded
        pages (Promyvion - Holla read 5%).
      - Now: 169 whole, 18 part, 8 piece, 23 by hand (with Throne Room), 53
        no game map, 14 route maps, none without a fit.
    - **Map maker stage 4a: the corner map, 2026-12-08 (00919a8).** 0.1.15
      shipped first (2354141). Ryan asked for "the map with my position".
      - Zones view: **Map** in the top-right tools, or **M**, opens the
        zone's map bottom-right with a red arrow for you: the walking body in
        walk mode (facing where it goes; in first person, where you look once
        stopped), else the camera. Not in Map view. **Game's page** switches
        to the game's own page where the zone lines up with one; ◀ ▶ step
        through the pages; wheel zooms (1-8x; past 1x the map follows you,
        kept within the page); ⤢ doubles its size. Off the page shown, the
        arrow waits faded at the edge. Session only (not remembered).
      - The map is the Maps tab's own: its search moved out of MapViewer
        into **lib/zoneMapFit.ts** (`loadMapPages`, `readZoneCollision`,
        `fitZoneMap`, `walkableSeeds`, `zoneParts`, `fitCache`...), so both
        find the same fit and either's search serves the other for the
        session. A pure move: Draw: clean on seven test zones (West
        Ronfaure, Bastok Markets, Castle Oztroja, Silver Sea Remnants,
        Ruhotz Silvermines, Bibiki Bay, Garlaige Citadel [S]) gave
        identical notes before and after. The corner map draws clean, with
        your labels, markers, routes, ink fixes and the exits.
      - Where you are: `lib/viewPose.ts`, written every frame by
        ZoneViewer's `PoseReporter`, read by the map at 20 Hz (redrawn only
        when it changed). Zone (DAT) coordinates: zone (x, z) = scene (x, -z).
        Checked: the camera put on West Ronfaure's Southern San d'Oria exit
        reads that exit's x/z exactly and draws on its marker, on both the
        drawn map and the game's page (the gate in the city wall), facing
        north when looking north; walking back 10 units moves it 10 south.
        Census exposes `__viewPose` and `__cornerMap`; `?walkdebug=1` lets a
        harness walk without pointer lock.
      - Time to show: 2-12 s the first time a zone is opened in a session
        (the fit search), then quick. The drawing holds the main thread for
        about a second, so the 3D view stutters once.
      - **Limits:** the page is the one the fit search settles on. A dungeon
        whose whole collision fits one page (Castle Oztroja: page 2) shows
        that page for every floor; its other pages say "Page N doesn't line
        up with the zone; showing page 2". Following you from floor to floor
        needs a fit per floor page: a later stage, with click to jump (4b)
        and print sizes (5).
    - **Shadow Lord scene, and what it uncovered, 2026-12-17..21 (committed 40a4614).**
      Ryan played Throne Room, NPC 279, event 6 (5-2, Zeid and the Shadow
      Lord) and saw "animation looping, texture issues, weapon models present
      that shouldn't exist". The first pass (12-17) guessed at two of the
      three from how things looked; the audit on 12-21 replaced both guesses
      with what the files say. All three faults were app-wide.
      - **A texture per triangle list (MeshParser).** A mesh block can
        change texture between its lists (0x8000); every face of the block
        took the block's last texture. Faces now keep the texture named
        before them and the block comes back as one mesh per texture.
        Measured over all 2,466 NPC models, old parser against new: **570
        models (171 families) had faces on the wrong sheet, half of them
        45% or more of the model** (Goobbue, Colibri, Khimaira, Leviathan,
        Mamool Ja, Cavernous Maw..); no face lost. About 1 in 200 armour
        pieces (body and leg slots) too. Eight models photographed both ways.
        Bastok Markets with NPCs on: 61 fps before, 63 after.
      - **How often a motion plays (cutscene.ts, op 0x05 u8 at +22).** It is
        a count, 0 = over and over; it had been read backwards since stage
        3b (1 = loops). Over 21,400 uses in the scene motion files: 0 ends
        where it began in 95% and is the action's last motion in all but
        three; 1 does in 10%; 2, 3, 16, 23 all do. So thk1 = raise the hand
        (1), think (0); thk2 = lower it (1). Before, stances fell back to
        idle after one round and one-off moves restarted.
        A played-out last motion holds its last frame (wu10 ends exactly
        where wu20 begins), unless it ends near the idle (no shared bone
        more than ~36 degrees off, `STANDING`): then idle. That threshold
        is a judgement, not data; since 2026-12-22 the command's own out
        time decides first (motion blending entry, below).
      - **Numbered parts (0x75, 0xA3).** u32 0 = show, 1 = hide; u16 part
        number, the 4 of wep4. Settled by the files' own names (Zeid's
        won4/wof4, Alexander's show/hide). A model's `init` routine leaves
        some hidden: `startHidden` (EffectRoutineParser) ->
        `ParsedDatFile.hidden`; 445 models hide something, 166 have the
        mesh (Ulmia's harp lay at her feet; chest lids, Omega, Aerns, Orc and
        Yagudo second weapons). Applied in the model viewer (Display ->
        Show hidden parts brings them back), NPCs, monsters, glTF export and
        scenes. In a scene, actions switch them; a part whose first switch is
        "show" was hidden from the start (`CutsceneRun.foresee`, over
        `sceneScripts`: his smas is in an event that actor 259 is started
        on). Replayed: no sword until line 17, Zeid's back sword throughout.
        **Not yet:** the effect browser ignores the switches (the `long` and
        `ssso` routines show a bow or instrument for a shot or song), and
        ini1-ini3 (a monster's other states, by the server) are unused.
      - **Corrections to what was written here on 12-17:** the piece behind
        Zeid is his tail, not a tabard flap; the crescent at the Shadow
        Lord's waist was his sword; Bastok's NPCs had not been compared.
      - Census tools: `__traceEvent(root, zone, actor, event)` runs an event
        headless and returns every instruction, action and wait;
        `__lookPath`, `__parseLook`; `?splitparts=1` keeps each NPC part a
        mesh named for it.
      - Still open here: 0x28 in Zeid's kam1. Event op 0x73 casts magic on
        an actor: shown since 2026-12-22 (below); 0x76 only waits.
    - **Health check, 2026-12-21 (committed 40a4614).** Ryan asked for a full look.
      - **Fixed:** `npm test` (typecheck, version cases,
        `scripts/model-parts-test.cjs` over every NPC model) and
        `npm run typecheck`, clean for the first time (two old errors had been
        filtered out of every check). Crash screen (`CrashScreen`): an error
        while drawing, or a lost WebGL picture, left a blank window; now a
        message, Reload and Copy details; the main process does the same for
        a dead renderer. Settings, map edits and line-ups are written beside
        and renamed over, so a crash mid-save can't cut one short. Links open
        only https; `fileExists` refuses "..".
      - **Scene sweep rerun:** 293 zones, 207,944 events; 4,972 of 5,249
        quest and mission scenes raise nothing (ignored ops aside).
      - **Released as 0.1.16** on 2026-12-21 (with the corner map), still on
        Electron 33.
      - **Electron 33.4.11 -> 45.8.2, 2026-12-21, after 0.1.16
        (committed d7607b7).** No code changes needed. Its npm package no longer
        downloads the program on install: after `npm install`, run
        `npx install-electron`. Side by side with 33: same picture (South
        Gustaberg, West Ronfaure), corner map, movie, video and audio
        encoders; Bastok Markets with NPCs 63 -> 68 fps, West Ronfaure
        185 -> 218 (one launch each: within the noise found 2026-12-22, so
        no speed gain is shown). The unpacked app grows 407 -> 497 MB.
      - **Motion blending, 2026-12-22 (committed 49a0ff2).** `MotionBlend`
        (lib/skinning): the pose last shown stands still and is mixed evenly
        into the new motion, under the jaw and eyelids. Used by NPCs,
        monsters, your character in scenes and in walk mode.
        - **Times are the game's:** op 0x05 u16 +16 = in (0 = a cut, common:
          30, 10, 20 frames), u16 +20 = out, back to standing. Names from xim
          (transitionInTime/OutTime), checked over 27,348 uses in the motion
          files. Where there is none (idle to walk and back): 0.25 s, xim's
          default.
        - **An out time means "then stand":** set on 172 of the player races'
          355 play-once endings; 160 of them end within STANDING of the idle.
          The 12 others used to hold wrongly. Kneels, bows and falls have 0.
          With 0, the STANDING test still decides.
        - A new motion with a different action on the same clips blends too:
          the key is the segment, not the clips. Out of view, hidden, or the
          scene over: no blend.
        - **Also fixed:** scene actors past 60 yalms froze (ANIMATE_RANGE)
          and jumped when the camera cut close; body parts shorter than the
          rest started over (about 120 of 5,800 played-once motions; now they
          wait at their end, a judgement: xim stretches each part instead).
        - **Measured** (biggest move of any vertex in one frame, over 0.12;
          old and new side by side): Bastok Markets 243 16 -> 0, 439 44 -> 9
          (small), walking and stopping 49 -> 0, footfalls unchanged. The
          Throne Room fight's remaining big ones are the cuts it asks for
          (lnd0, as10, pow0: 0) and sword swings. A pose costs about
          the same (60-75 microseconds either way). `npm test` checks the
          blend itself.
        - **Frame rates on this laptop are not comparable run to run.** The
          same build in Bastok Markets with NPCs gave 145-150 fps some
          launches and 73-78 others, old and new alike, steady within a
          launch; plugged in, Balanced. Cause not found (the time is in
          three's render calls, so the processor). Compare by timing the code
          itself, or over several launches each.
      - **Motion length and body parts, 2026-12-22 (committed 1db9828).** In
        `cutsceneMotion` (lib/cutscene) and `poseSkeleton`'s `layers`:
        - **One play takes the command's duration** (+6), whatever the
          clip's own speed; every part of it is stretched to that. Of about
          26,000 uses 93% agree with the clip anyway. Proof it is a stretch
          and not a cut: 81 motions given less than their length are
          followed by one that starts exactly at their end pose or at the
          cut's; 80 the end. Duration 0: its own length.
        - **Body parts are the clip name's digit** (0 legs, 1 upper body, 2
          up loose parts). A motion takes over only the parts it has; the
          others go on with the earlier motion, or the idle. Finished, a
          part holds or goes back as before; one the idle lacks, whose
          motion has otherwise been taken over, is let go (our judgement,
          near xim's, which clears such slots).
        - **`wz21` names one clip, `wz2?` all its parts.** We used to play
          wz20 with it.
        - **Checked:** scene sweep of all 293 zones: clean counts per zone
          unchanged (ten affected zones again on the final code). Jumps old
          and new side by side: Bastok Markets 243 2 -> 0, 439 0; the whole
          Throne Room fight the same big moments, 426 -> 344 readings. By eye
          Tavnazian Safehold 172 (a gesture given 0.6 of its length),
          Aht Urhgan Whitegate 592 (a 0/1 motion over a 0/1/2 one).
      - **Spells in scenes, and effect timing, 2026-12-22 (committed 179361c).**
        - **Event op 0x73 and 0xC4** (caster at 3, target at 7, number at 1;
          0xC4 one byte later, its sub-code first): 3,746 uses in 1,142
          events, not the 334 noted before. 0x73's number is a spell's effect
          number (file 0xAF0 + n: 43 Protect, 57 Haste, 122 and 497 the
          teleporters' and Signet's). 0xC4 sub 2 is a monster move's
          animation (all 69 used have a file with a `main`), sub 0 read as a
          job ability's (plausible by scene, not proven), sub 1 unknown (its
          number is 0 but once): left out, noted by the sweep.
        - **Route:** `CutsceneRun.cast` -> lib/sceneSpells (a store) ->
          components/SceneSpells, which runs the effect browser's
          `EffectRunner` between the two actors. NpcStations and the avatar
          publish where their joints are (`sceneActorsDrawn`); motions come
          back as scene motions (`castPlay`), so they blend and return to
          standing by the command's own numbers. As in the game nothing plays
          if either actor is hidden. The script does not wait for it.
        - Casting puts weapons away (shared `hwmg`) and no file brings them
          back: a spell's part switches are undone as its script ends (ours).
        - **Timing fault, fixed everywhere (lib/routineClock).** A command
          runs and *then* waits its delay; the effect browser and scenes'
          zone effects waited first, so effects came late and the release
          motion a second late. Of 592 played-out motions followed by
          another, 575 have a wait of their own length, 17 the other way;
          xim agrees. 0x3B/0x3C hold the caller until the called routine
          ends (the release, 60 frames, then the effect).
        - By eye: Lower Jeuno 195:10088, Fort Karugo-Narugo [S] 753:111,
          Port Jeuno 152:348 (Frypan), Eastern Adoulin 279:133; in the
          browser Protect, Fire IV, Fast Blade, Goblin Rush; zone effect
          Whitegate Runic Portal 120. Sweep: all 293 zones as before.
        - **Next gap it shows:** op 0xB6 dresses actors that LandSandBoat
          has no look for (Adoulin 133's two fighters are invisible while
          their blows show): 9,130 events, 1,119 of them cinematic.
        - Test script trap: the event list's buttons run number and line
          count together ("Event 100883 lines").
      - **What names a scene, looked into 2026-12-22.** Event files only
        number them. Quest and mission titles, clients and summaries are in
        the client (d_msg, bytes inverted: ROM/176/61-72 at least), but
        nothing found ties one to an event number; ours come from LSB's
        scripts. Of 30,318 events with lines, 5,251 have such a title; of
        the other 25,067 a character is known (the owner or a speaker) for
        23,415, so "who speaks" would label nearly all. LSB's name list
        would name only 39 of the 4,263 unnamed event owners.
      - **Known, not done:** the remaining npm audit warnings are build
        tools (electron-builder 25, electron-vite 2, vite 5). ZoneViewer.tsx is 5,100 lines. The renderer bundle is 22 MB,
        mostly the resources JSON.
      - **Testing with the window covered:** Chromium stops drawing (rAF
        stalls, visibilityState hidden). Launch with
        `--disable-features=CalculateNativeWinOcclusion
        --disable-backgrounding-occluded-windows
        --disable-renderer-backgrounding`.
  - **Kept for the future, not now:** diorama, HQ still renders, reflections,
    light shafts, lit fog, softer shadows, saved point lights. Foret de
    Hennetiel water and the bloom white screen stay paused.
  - **Next up, in order:** competitor survey, then lamp shadows, light snow,
    event-triggered effects, and the remaining transparency faults.
  - **Competitor survey, first pass 2026-10-21** (from web pages; nothing
    downloaded or run yet):
    - **XI Model Viewer** (vekien/xi-model-viewer; GPL-3.0; Tauri + WebGL2;
      Windows and Linux; 1.0.1 on 2026-08-06 to 1.12.0 on 2026-09-29;
      AI-assisted). The serious rival. It has:
      - Zones with weather and time cross-fades, ambient sound effects, an
        object browser with per-object visibility, click-select and a move
        gizmo with undo, LOD, and NPC placement from CatsEyeXI's npc_list.
      - Models: a Motion picker with a frame scrubber and speed, a skeleton
        overlay, weapons and weapon-skill motions, gear grouped by set, and
        character-creation models.
      - A spell and ability effect browser that plays effects on actors.
      - A camera keyframe sequencer, and "Scenes" (actors, gizmo, lights).
      - DAT inspector, record database, image and sound browsers.
      - glTF/FBX and batch export.
      - Overlays: wireframe, unlit, skeleton, collision, navmesh, grid.
      - HD/XIPivot roots; FOV, FPS-limit and resolution settings.
      Users praise its speed. Reported faults include missing objects in
      Heavens Tower, a stray building in Mhaura and off water; its audio needs
      vgmstream on the PATH. No post-processing; its changelog says little
      about water.
    - **XI Tools / XI Zone Editor** (same author): a zone editor that writes
      DATs back. Gizmo placement, GLB import, collision authoring, navmesh,
      sound emitters, cutscene sequencer, zones from templates. No texture
      painting. The author warns against using it on retail.
    - **Xim** (xim.pages.dev; GPL-3.0; Kotlin/JS + WebGL): assets are hosted,
      June 2024 data. Zone routines can be triggered by hand, plus spell
      effects, lens flare and a copy-link-to-position button. It is mostly a
      single-player game now, and the viewer is no longer developed.
    - **Vanalytics** (our parent; MIT; browser): adds a minimap overlay and NPC
      spawn points.
    - **lotus-engine / lotus-ffxi** (Vulkan, Codeberg): rendering demo with
      full ray tracing and a denoiser. Loads maps, NPCs, some
      generators/particles and collision.
    - **Project Kuluu**: GPL client emulator prototype, macOS/iOS only.
    - **FFXI Mission Toolkit** (sarthax; MIT; Python): private-server
      workbench with a 3D zone viewer. Out of scope.
    - **Older or archived**: AltanaViewer/Listener (archived 2026-08-27 in
      favour of XI Model Viewer), Noesis, POLUtils, RZN MapLib/MapViewer,
      GalkaReeve MapViewer, AreaDemo, FFXI Tool.
    - **Maps**: FFXI Atlas (Electron; Remapster maps plus live position via
      Ashita), Mappy (vector maps from 3D lines), Remapster (hand-drawn HD
      maps), xurion/ffxi-map-dats.
    - **Where we lead**:
      - The game's own lighting from the 0x2F records, generator water, sky
        layers and the transparency rule.
      - Post-processing.
      - ATRAC3 decoded in-app.
      - Walk mode on collision, with an animated third person.
      - Area maps and UI looks.
    - **Performance against XI Model Viewer 1.12.0, measured 2026-10-21.**
      Setup:
      - Both packaged apps, each zone's default view, warm load, RTX 4090
        laptop.
      - Both launched with `--disable-gpu-vsync --disable-frame-rate-limit`:
        WebView2 via `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`, ours via argv.
      - Measured through `--remote-debugging-port`, with a script injected
        before page load that counts draws and triangles and times the rAF
        callbacks. Scratch harness: bench.cjs / instrument.js.
      - XMV's "Pause when unfocused" was switched off (localStorage
        `pauseUnfocused=0`), or it stops drawing.
      - Each app restarted per zone. Ours with panels hidden (F10): 2379x1370
        canvas against XMV's 2250x1350.

      | Zone | fps ours / XMV | draws ours / XMV | load s | memory GB |
      |---|---|---|---|---|
      | West Ronfaure 100 | **191** / 48 | 683 / 9,659 | 1.5 / 2.6 | 2.4 / 2.9 |
      | Bastok Markets 235 | 74 / **127** | 1,770 / 3,038 | 1.7 / 1.4 | 2.1 / 1.2 |
      | Aht Urhgan Whitegate 50 | **81** / 54 | 1,814 / 8,191 | 1.6 / 1.7 | 2.4 / 1.8 |
      | Castle Zvahl Keep 162 | **222** / 137 | 665 / 2,916 | 1.2 / 1.1 | 1.7 / 1.4 |
      | Reisenjima 291 | **73** / 43 | 1,864 / 8,996 | 1.6 / 1.7 | 1.9 / 1.7 |
      | Outer Ra'Kaznar 274 | **225** / 23 | 720 / 19,549 | 1.8 / 3.4 | 1.8 / 2.4 |
      | Tavnazian Safehold 26 | 118 / **228** | 1,141 / 1,772 | 1.2 / 0.7 | 2.3 / 0.9 |
      | Lower Jeuno 245 | **179** / 150 | 788 / 2,593 | 1.1 / 1.3 | 1.6 / 1.2 |

      - Intel Arc integrated GPU (`--force_low_power_gpu`), fps ours / XMV:
        Ronfaure 91/27, Bastok Markets 69/102, Ra'Kaznar 109/22, Lower Jeuno
        133/113.
      - Ours with weather, water and effects all on: Ronfaure 146, Bastok 69,
        Whitegate 60, Zvahl 209, Reisenjima 66, Ra'Kaznar 76, Safehold 78,
        Jeuno 149.
      - Both apps are CPU-bound: JS time per frame is about the whole frame.
        XMV issues one draw per object, about 2.4 us each. Ours batches into
        few draws, but each costs about 8 us. That is why we win big zones and
        lose small towns.
      - **Our three leads.**
        1. A CPU profile in Bastok Markets puts about 22% of frame time in
           three.js `setProgram` / `getProgram` / `getProgramCacheKey`.
           Programs are being re-resolved per draw every frame: suspect a
           material whose version, tone mapping or colour space differs
           between our render passes.
        2. Ours sits at 1.6–2.4 GB even in small zones; XMV uses 0.9 GB in
           Safehold. Look for what is resident before any zone loads.
        3. Effects, water and weather together cost Ra'Kaznar 225 → 76 fps.
      - **Lead 1 done, 2026-10-23: town speed, stage 1.**
        - **Measuring it.** `?census=1` now exposes `window.__gl` /
          `__scene`. Wrapping every material's `customProgramCacheKey`
          counts program re-resolves; Bastok Markets had **588 a frame**.
          Two causes. (A snapshot of `gl.properties.get(mat)` across calls
          shows `__version` rising each frame. Checking
          `material.version !== p.__version` at the key call misses it,
          because setProgram has already copied the version.)
        - **Cause 1: N8AO's transparency mode.** It turns itself on when any
          material is transparent (every zone's 0x8000 overlays). Each frame
          it then walks the scene four times and renders the transparent
          objects twice more (`renderTransparency`). Off via a ref on
          `<N8AO>` (`n8aoOpaqueOnly`: `autoDetectTransparency = false`,
          `configuration.transparencyAware = false`). Not needed: overlays
          lie on their own ground, and effects/water draw in GammaBlendPass.
        - **Cause 2: three's two-pass transparency.** A transparent
          DoubleSide material is drawn back faces then front, with
          `needsUpdate = true` before each half (WebGLRenderer.renderObject),
          so two re-resolves and two draws per transparent object.
          `RenderTuning` sets `forceSinglePass` on every material once a
          second; FFXI draws them once with culling off.
        - **Also in RenderTuning:** lights go on all layers, so
          GammaBlendPass and HazePass see the same light setup.
        - **Image diffs before/after** (`?norendertune=1` turns both off),
          full frame: Bastok 0.002 of 255, against 0.000 noise between two
          captures of the same view; Gustaberg 0.143 (noise 0.110); Windurst
          with effects 0.013 (0.012); Lufaise 0.007 (0.084). Draws fell
          683 → 390 in West Ronfaure.
        - **Packaged, same 8-zone run, fps** (old → new, XMV):

          | Zone | Old | New | XMV |
          |---|---|---|---|
          | West Ronfaure | 191 | 424 | 48 |
          | Bastok Markets | 74 | 91 | 127 |
          | Whitegate | 81 | 105 | 54 |
          | Castle Zvahl Keep | 222 | 343 | 137 |
          | Reisenjima | 73 | 131 | 43 |
          | Outer Ra'Kaznar | 225 | 223 | 23 |
          | Tavnazian Safehold | 118 | 182 | 228 |
          | Lower Jeuno | 179 | 277 | 150 |
        - **Still behind in Bastok and Safehold.** The profile now has no
          getProgram at all. setProgram 14%, renderBufferDirect,
          refreshUniformsCommon, bindTexture and bindVertexArray dominate:
          the per-draw cost of ~1,200 materials over ~1,300 draws.
        - **Stage 2 done, 2026-10-23: shared textures and materials.**
          - **Textures:** every prefab used to build its own DataTexture, so
            Bastok uploaded ~1,200 copies of its sheets. Now one per zone
            texture (`textureCache`).
          - **Materials:** prefabs whose material would be identical share one
            (`SHARE_MATERIALS`). The key is texture, `blending > 0`, isOverlay,
            and the rule kind (cut/blend/solid); everything else that shapes
            the material is zone-wide. Off under ?matprofile, ?blendexp,
            ?pick+?blend (per-mesh experiments), and with `?noshare=1`.
            Bastok Markets: 1,165 of its prefabs reuse one of 142 materials
            over 113 textures (`[SHARE]` log). No code mutates a prefab's
            material after the build (checked); generator water builds its
            own scrolling textures.
          - **Image diffs** against `?noshare=1`, full frame: Bastok 0.000 of
            255 (a few dozen single pixels where coplanar draw order
            changed), Gustaberg 0.136 (noise 0.128), Windurst with effects
            0.009 (0.012), Lufaise 0.012 (0.012), West Ronfaure in Dynamic
            0.000.
          - **Packaged, same 8 zones,** fps stage 1 → stage 2 (XMV):

            | Zone | Stage 1 | Stage 2 | XMV |
            |---|---|---|---|
            | West Ronfaure | 424 | 350-369 | 48 |
            | Bastok Markets | 91 | 145 | 127 |
            | Whitegate | 105 | 177 | 54 |
            | Castle Zvahl Keep | 343 | 429 | 137 |
            | Reisenjima | 131 | 164 | 43 |
            | Outer Ra'Kaznar | 223 | 299 | 23 |
            | Tavnazian Safehold | 182 | 291 | 228 |
            | Lower Jeuno | 277 | 316 | 150 |

            West Ronfaure's ~1.4 ms frames vary run to run; its CPU per
            frame fell 1.6 → 1.1 ms.
          - **Ahead of XMV in all 8.** Memory per zone fell from 1.6-2.5 GB
            to 1.1-1.25 GB (lead 2 above, largely).
        - **Stage 3, 2026-10-23: culling and render resolution.**
          - **Frustum culling for placed zone meshes** (`cullPlaced`). They
            were all `frustumCulled = false`, for no recorded reason; three
            now computes instance-covering bounds (`computeBoundingSphere`).
            Sky, weather and generator meshes, which move later, still always
            draw. `?nocull=1` turns it off.
          - Walk view, RTX:

            | Zone | Draws | fps |
            |---|---|---|
            | Bastok Markets | 1,337 → 386 | 126 → 337 |
            | Whitegate | 1,462 → 869 | 118 → 171 |
            | West Ronfaure | 400 → 321 | 313 → 336 |
          - Image diffs culled vs not: overview, Castle Zvahl and map view
            0.000. Walk views differ only on the avatar's outline (idle
            animation; `diffmap.cjs` box).
          - **Interface → Render resolution** (`lib/renderScale.ts`,
            localStorage `ffxi-explorer.renderScale`): 100/85/75/67/50% of
            the screen's pixel ratio, through `<Canvas dpr>`. `?dpr=<n>`
            overrides it for tests.
          - **What costs what on the Intel Arc** (West Ronfaure, vsync on;
            vsync off gave 1.5 s stalls on the iGPU, so measure with it on):

            | Setting | fps | p95 |
            |---|---|---|
            | Shipped | 103 | 20.7 ms |
            | All post off | 237 | 4.3 ms |
            | AO off | 133 | — |
            | SMAA off | 121 | — |
            | dpr 1 | 170 | — |

            In Bastok the Intel chip is CPU-bound: post off only gave
            136 → 155.
          - **No measurable effect:** logarithmic depth (`?nologdepth=1`),
            preserveDrawingBuffer (`?nopreserve=1`).
        - **Stage 4, 2026-10-23: settings for slower machines (0.1.11).**
          - **Post-processing → AO quality** (Standard / Fast,
            `PostSettings.aoQuality`): N8AO `quality` `medium` or
            `performance`, still half resolution. Kept across presets and
            Reset, and remembered in localStorage `ffxi-explorer.aoQuality`
            (App.tsx). The `key` on N8AO remounts it on change.
          - **Interface → Frame rate limit** (`lib/frameCap.ts`, localStorage
            `ffxi-explorer.frameCap`; off/30/60/120). ZoneViewer `FrameCap`
            sets R3F's frameloop to `never` and calls `advance` on a
            requestAnimationFrame beat. Keep the beat (`last += interval`):
            snapping `last = t` made 120 draw 88. Verified 120/60/30 →
            120/60/30 on a 178 Hz screen.
          - **Built-in graphics offer** (`components/GpuSuggestion.tsx`). Once
            (localStorage `ffxi-explorer.igpuOffered`), when the app asked for
            the high-performance card and WebGL still reports a built-in chip
            (`isBuiltInGpu` on the ANGLE string), so the machine has no other.
            "Use faster settings" sets 67% resolution and Fast AO. Tested by
            faking the renderer string with CDP
            `Page.addScriptToEvaluateOnNewDocument` (scratch `igpu-sim.cjs`);
            hidden on the RTX as it should be.
          - **Effects trimming:** particle buffers upload only live particles
            (`addUpdateRange`), particle and static zone meshes skip per-frame
            matrix updates (`matrixAutoUpdate = false`). The upload cost left
            the CPU profile; fps unchanged (~145 in Outer Ra'Kaznar, partly
            GPU-bound).
          - **Fixed 2026-10-24: Outer Ra'Kaznar's purple overview.** Zone
            weather starts its fog at the orbit target, and SmartOrbitControls
            put the target 200 units straight ahead, in mid-air; the zone's
            fog is opaque ~130 units in, so everything was purple. The target
            is now the first collision hit along the view. The default view
            looks level over the collision, so a miss takes the point on the
            line of sight nearest the zone centre; only looking away from the
            zone keeps the 200-unit guess. Fog start 200 -> 1090 there, -> 754
            in West Ronfaure (was mostly grey), -> 1105 in South Gustaberg (was
            half fogged). The framing is unchanged; orbiting now circles the
            ground looked at.
        - **Not done, if more is wanted:** merge single-instance prefabs that
          share a material into one static mesh. Watch the per-instance
          `aLamps` and the overlay order.
  - **Roadmap additions, 2026-10-24 (Ryan).**
    - **NPCs at their stations:** XI Model Viewer places NPCs from
      CatsEyeXI's `npc_list` (a LandSandBoat fork). LandSandBoat's
      `npc_list.sql` has each NPC's zone position, facing and look (the
      appearance bytes: race and gear, or a model id). Needs the
      look → model mapping and a download Ryan approves. **Stage 1 built
      2026-10-25** (see "NPCs at their stations" below).
    - **Roaming enemies, visual only (not a game):** LandSandBoat's
      `mob_spawn_points.sql` (positions per spawn group) → `mob_groups` →
      `mob_pools` (model). Most mobs roam at random near their spawn; some
      follow scripted paths in the zone Lua. Plan: walk them on our collision
      around their spawn points, with their own walk motions. Same download
      question.
    - **Renaming the app:** feasible. Keep `package.json` name
      (`ffxi-zone-viewer`, which names the settings folder) and `appId`
      (installer upgrades); change `productName`, artifact names, window
      title, README; renaming the GitHub repo is redirected for old copies'
      update check, but update `src/main/updates.ts` REPO and App.tsx's
      releases link. Test an install over 0.1.11 before release.
      **Decided 2026-10-24: keep "FFXI Explorer" for now** ("Vana'diel
      Tools" was considered; it would be Vanadiel-Tools for the repo and
      files, since GitHub names cannot hold an apostrophe).
  - **Map maker research, 2026-10-21.** A quick search found no tool
    that builds new FFXI zones. The developers once planned a player dungeon
    maker and never shipped it. What does exist is map *drawing*: Remapster
    (remapster.com) hand-makes HD versions of the in-game area maps, which the
    wikis and HorizonXI use, and xurion/ffxi-map-dats edits the stock maps to
    add exits and NM spawns. That leaves two possible directions; Ryan to choose:
    1. **Map maker as in maps.** Generate a clean, high-resolution area map
       from a zone's own geometry and collision: floors separated, walls
       traced, styled like the parchment maps. Builds on Map view and Models →
       Maps. Realistic.
    2. **Map maker as in zones.** Compose new scenes from the game's own pieces:
       place prefabs, models, effects, lights and weather, then save and reload
       the layout. A natural extension of the unstarted diorama item. Writing
       real game-loadable DATs is a much larger and riskier step. Saved layouts
       must never contain game assets, only references to the user's install.

- **Spell effect browser — stage 1 built 2026-10-24.** Models → **Effects**:
  pick a spell, your Character-tab character casts it on a target monster
  (picker; default Goblin 1).
  - **Ryan's choices:** spell names from LandSandBoat (downloaded with his OK;
    `scripts/build-spell-effects.cjs` → `resources/spell-effects.json`, ids,
    names, effect numbers, skill, element, targets; credited); in the Models
    tab first, in zones later; a monster target.
  - **Where effects are:** file number **0xAF0 + effect** (lib/fileTable
    `fileIdPath`, VTABLE + FTABLE; moved out of uiLook). All 928 spells
    resolve; 717 distinct files, each one folder (`care` Cure, `fai0` Fire)
    holding generators, D3Ms, textures, keyframes, sound pointers and 1-4
    routines.
  - **Routines** (block 0x07, `EffectRoutineParser.ts`; xim
    EffectRoutineParser): section 2 commands `op, words, delay, duration,
    args`, delays sequential, 60 frames a second. Kept: 0x02 start generator
    for `duration`, 0x03/0x09 call routine (0x09 swaps caster and target),
    0x0A (6 args)/0x0B sound, 0x00 end. ~80 other ops counted for timing only.
    A cast runs `main` (xim EffectDisplayer). ParsedZone.routines now holds
    every file's routines (zones too: doors' open/clos).
  - **Placement:** generator header u16 0: attach type (low 4 bits; 1
    caster, 2 target, 3/6 caster-to-target beams, ...) and two 6-bit joint
    numbers. Joints index the skeleton's **joint reference table** after the
    bones (SkeletonParser `jointRefs`: count, word, then 26 bytes — bone,
    unused vec3, offset). Hume male: 0 ground, 1 waist, 2 above head, 3 chest,
    8/9 toes, 21 body centre, 126/127 hands.
  - **Played by** `EffectViewer.tsx` (stage, `Actor`, `EffectRunner`) and
    `EffectParticles` (WeatherParticles): a started generator posts one
    childEvent per its emission interval until its duration ends, at the
    actor's joint (bind pose); relays as TriggeredEffects. Particles need
    GAMMA_BLEND_LAYER on the camera. Caster and target both yawed π (player
    and monster models face opposite ways as authored).
  - **Coverage** (all 717 files, 11,487 generators): 81% D3M meshes and 8%
    sprites (drawn), 5% null timekeepers; not drawn: ring meshes 0x24 (83, in
    58 files — Cure's rings), distortion 0x22 (318), weighted meshes 0x1D
    (105). Attach: 84% target, 12% caster, ~3% beams (placed at the target).
  - **Checked** (`?census=1`: `__playSpell(name)`, `__fxrun`, `__efx`,
    `__fxCamera`): Fire, Cure, Blizzard, Stone, Thunder, Banish, Poison,
    Protect, Haste, Bio, Katon Ichi, Foe Requiem, Firaga, Drain, Sleep, Raise
    all run with no errors. Skipped in most: the shared routines `mdam`
    (damage reaction) and `proc`, and `vib0`/`fls0` (screen shake and flash).
  - **Stage 2, first part (2026-10-24):**
    - **Rings** (link 0x24): initializer 0x3A — four radii (floats), four RGBA
      (0x80 = full), u8 segments, u8 layers − 2. GeneratorParser `ring`,
      ZoneFile builds an untextured coloured mesh. Triggered generators only:
      an auto-run ring would start drawing in zones (none ever did) — sweep
      first. Cure's rings now rise round the target, faint blue.
    - **Casting motions.** The race's skeleton file (SKELETON_PATHS) is its
      race config too: 67 routines, 130 motions. Its cast routines: `cawh`
      plays `mw0?` (93 frames), `cabk` `mb0?`, `casm` `ms0?`, `canj` `mn0?`,
      `cabl` `ma0?`; `caso`/`cage` use op 0x76 (instrument / geo, not read).
      Each family has 0 start, 1 loop, 2 release (`ma2?`, which 118 spell
      routines call, is blue magic's release). Release routines (`shwh`:
      `stwh`, `eis4`, `sswh`) and the cast routines' `hwmg`/`ner?` live in
      another file — not found yet. The LSB spell `group` column is kept
      now (1 song, 2 black, 3 blue, 4 ninjutsu, 5 summoning, 6 white, 7
      geomancy, 8 trust; spellList `castMotion`).
    - **Trap:** a `mot_` animation set holding `ma0..2` is the goblins' file
      (ROM/6/…) — the first try played kicks.
    - **Played:** start motion, loop for 1.2 s (`CAST_SECONDS`), release as
      the script starts, then `def_` idle. Joints read from the live pose
      (EffectViewer `Actor`). Checked: Fire (black), Cure (white), Katon:
      Ichi (ninjutsu).
    - **Harness trap:** a hidden or minimised test window stops drawing and
      `Page.captureScreenshot` hangs; launch the test copy with
      `--disable-renderer-backgrounding --disable-background-timer-throttling
      --disable-backgrounding-occluded-windows`, and put `timeout` on shots.
  - **Stage 2, second part (2026-10-24): the whole cast chain.**
    - **Shared routines are in ROM/0/0.DAT** (xim GlobalDirectory = that
      file): 132 routines — casting circles `ner1`..`ner5`, release starts
      `stwh`/`stbk`.., bursts `eis1`..`eis6`, `mdam` (the target's flinch,
      op 0x2B only), `proc`, `hwmg`, `wash`.
    - **The runner now looks names up across three files**, the asking
      routine's own first: the spell's, the caster race's (cast/release
      routines and motions), the shared file. Each is parsed as a zone and
      drawn by its own EffectParticles.
    - **Ops added:** 0x3B/0x3C calls (blocking in the game, alongside here),
      0x2D stop generator, 0x1E fade generator (treated as stop), 0x5F stop
      routine.
    - **A cast now runs as the game's:** Play starts the race's `ca<type>`
      (spellList `castRoutine`: wh bk bl nj sm so ge) → chant motion and
      `ner?` circle; after `CAST_SECONDS` (2.5) the spell's `main` → its
      `sh<type>` call → `st<type>` stops the circle, `eis?` bursts at the
      hand, `ss<type>` plays the release motions. Cure's log: cawh, hwmg,
      ner2, main, shwh, hwmg, stwh, eis4, sswh, wash, tgt0.
    - **Motions are the routines' own** (op 0x05 names from the race file):
      stage 0 loops (chant), 2 plays once then idle, others hold. White
      magic: `sswh` plays `mw1?` (raised hand) at +60, `mw2?` at +180 — my
      first guess (1 = loop) was wrong.
    - **Not confirmed on screen:** the casting circle `gn20` (shared mesh
      `hit3`, green, scale 0.1 x 0) emits at the caster's feet but I could
      not see it; check scale curves and whether a y-scale of 0 flattens a
      mesh drawn in XY.
  - **Stage 2, third part (2026-10-24): circle, beams, facing.**
    - **The casting circle was invisible for want of scale curves.** Its
      streaks (`gn20`, D3M `hit3`: a quad 0.5 x 1) are born 0.1 x 0 and grow
      by keyframes `kn20`/`kn21` (tracks scaleX/scaleY; xim
      ProgressValueUpdater 0x15-0x17: the value is the scale, from the
      particle's own). ZoneFile now keeps scaleX/Y/Z curves; ParticleField
      applies them to **triggered** systems only (zone effects never had
      them: sweep first). The chant's rising streaks, the release columns and
      Fire's burst are much fuller for it.
    - **Beams:** attach 3 (caster → target) and 6 (target → caster) post a
      `basis` (ChildEvent): DAT yaw toward the other actor's joint and the
      distance. Offsets and velocities are stretched along X and turned; the
      mesh is too (Sx · then Ry, before the flip). Drain's energy crosses to
      the caster; Cursed Sphere's dark ball crosses to the target.
    - **Facing:** attach 1/4/5/9 take the caster's turn as a basis of length
      1 (xim updateAssociatedFacing).
    - **The caster faced away since stage 1.** Models face their own +X
      once upright (joint 23, "in front", is 1.2 out along +X; the walking
      Avatar says the same); a half turn judged by eye in stage 1 turned the
      caster round. Caster yaw is 0, the target's π. Cursed Sphere's vortex
      exposed it (it formed "behind").
    - Checked: Cure, Fire, Drain, Cursed Sphere.
  - **Songs and geomancy (2026-10-24).** Their cast routines (`caso`,
    `cage`) and releases (`shso`, `shge`) use **0x76/0x77** start/finish
    ranged animation, by subtype (1 songs, 2 geomancy, 0 throwing; xim
    resolveRangedEffectId): a player's equipped ranged item picks the
    race-file routine `lc<type>`/`ls<type>`; with none, songs sing (`lc00`
    plays `sk1?`, `ls00` stops it and plays `sk2?`), geomancy always rings
    the handbell (`lc11`: `negc` circle and `gc0?`; `ls11`: `eigc` burst and
    `gc2?`), else throwing (`05`). Motion rule: stage 1 loops when its
    family has no stage 0 (singing). Checked: Foe Requiem (music notes,
    rings on both), Indi-Regen (orb, red pillars). No instrument or bell is
    drawn: held items are not.
  - **Stage 2, still to do:** pitch in beams (yaw only now), accelerations in
    a beam's frame; instruments and bells in hand.
  - **Stage 3, first part (2026-10-24): weapon skills, abilities, dances.**
    Models → Effects has **Magic | Skills**. Skills come from the caster
    race's animation list (`lib/skillList.ts`: weapon categories, Ability,
    Dancer — 200-odd for a Hume male), no outside table: each file is the
    whole package — `main`, generators, and the caster's own motions for it
    (Fast Blade ROM/76/30: `b00?`, `b02?`; Savage Blade: `ws1?`). The bundle
    now carries the effect file's motions; the runner looks there before the
    race file. No cast phase for skills. (The game's own route — xim
    AbilityTable — is a per-race base read from FFXiMain.dll plus a
    LandSandBoat id; the list spares both.)
    - Checked: Fast Blade (lunge, dust, sparks), Savage Blade (leap, ring of
      fire, blue burst), Steal (dash, white flash). Curing Waltz runs its
      script (dance `dc1?`, `dc10` at frame 199, `cst0`, `tgt0`, sound) but
      its effect pieces were hard to see — unjudged.
    - Census: `__playSkill(name)`.
  - **Stage 3, second part (2026-10-24): job abilities and monster moves.**
    LandSandBoat's `abilities.sql` and `mob_skills.sql` downloaded with
    Ryan's OK; `scripts/build-skill-effects.cjs` keeps ids, names and
    animation numbers (`resources/ability-effects.json`: 406 job abilities,
    actionType 6; `mob-skill-effects.json`: 4,039 moves); credited.
    - **Job abilities:** file 0x113C + animation (Mighty Strikes → `mats`,
      Hundred Fists → `hyak`); all 406 resolve. Skills lists them by job
      after the race's weapon skills (names already there are not doubled).
    - **Monster moves:** file = animation + 0xF3C (<0x200), 0xC1EF (<0x600),
      0xE739 (<0x800), 0x14B07 (above) (xim MobSkillInfoTable); 3,389 of
      4,039 resolve here — the rest point at empty file-table slots, and the
      Monster list leaves them out (checked when the list opens).
    - **Roles swap:** the picked creature ("User") uses the move on your
      character. Its model file is the second source (its routines: `stnm`
      etc.) and its motions are the pool. EffectViewer now takes each actor's
      idle and motions from the browser.
    - **Trap: light catalogue models.** "Goblin 1" (ROM/3/59) holds only
      `wlk0`/`idl0`; the full goblins are ROM/6/0.. ("Goblin 12" = ROM/6/1:
      20-odd motions, 40-odd routines). Default creature is Goblin 12; the
      HUD says so when a user has no fighting motions.
    - Checked: Mighty Strikes (fire aura, glowing fists), Goblin Rush (lunge,
      burst on the target), Bomb Toss (throw, explosion). Census:
      `__playMove(name)`.
    - **Which monster has which move (2026-10-24):** LandSandBoat
      `mob_skill_lists.sql` downloaded with Ryan's OK → `resources/
      mob-skill-lists.json` (1,003 lists by name, same-named merged).
      skillList `movesForCreature`: catalogue name without its number and
      "(S)", then its last word ("Lesser Bird" → Bird), then the longest list
      name it starts with ("Antican" → Antica). Monster tab: "Only <family>'s
      moves" (default on). Goblin → its six (Goblin Rush, Bomb Toss, Bomb
      Toss Suicide, Smokebomb, Crispy Candle, Paralysis Shower); Behemoth 7,
      Orc 6, Antica 8. Elementals have no list in LandSandBoat (they cast):
      all moves, said so.
    - **Spacing by size:** `modelReach` (98th-percentile forward reach and
      height from the vertices) sets the gap (reach + reach + 2.5, at least
      4.5) and `FrameStage` the camera. A behemoth stood on the caster.
    - **Pet abilities were mislisted (fixed 2026-10-24):** in abilities.sql
      the 241 pet abilities (ids 512 up: Healing Ruby, Poison Nails..; and
      353-355) carry animation 94 — the master's "command your pet" gesture
      (xim: 0x113C + 94) — so each played the same thing. Dropped from the job
      list (294 remain; Fight/Heel/Deploy.. sharing 83 and the eight
      Maneuvers sharing 333 are genuine). The pet's own effect is file
      0xC0EF + an animation from LandSandBoat's pet_skills.sql (xim
      PetSkillTable / PetSkillInfoTable) — a download not yet made.
    - **Pet abilities (2026-10-25):** LandSandBoat `pet_skills.sql` downloaded
      with Ryan's OK → `resources/pet-skill-effects.json` (255; job from
      abilities.sql, "Pet" where none). File 0xC0EF + pet_anim_id (xim
      PetSkillTable): 220 resolve (Healing Ruby ROM/118/21 `ban_`, Flaming
      Crush ROM/118/42 `if_h`); the rest are mostly BST Ready moves on empty
      slots, left out. **Pet** tab: grouped by job; picking a job puts its
      usual pet in the User picker (SMN Carbuncle (Summon), DRG Wyvern (Pet)
      1, PUP Automaton 1, BST Rabbit 1; no luopan in the catalogue for GEO).
      The User picker now includes Avatars and the automatons (Misc). Pets
      use their abilities on your character, like monsters. Which avatar has
      which Blood Pact is not in the data: pick it.
    - **Ground from the 98th percentile too** (`modelReach` ground): a stray
      parked vertex lifted Carbuncle out of the frame.
    - Checked: Healing Ruby (Carbuncle leaps, rays, healing sphere), Flaming
      Crush (Ifrit leaps across, fire blast). Census: `__playPet(name)`.
    - **Not yet:** dances by number (actionType 13/14);
      a long monster's back can still leave the frame (front reach only). Stage 3:
    abilities, weapon skills, monster moves. Later: cast in zones; the
    scale-curve and ring sweep for zone effects.

- **NPCs at their stations — stage 1 built 2026-10-25.** Scene → **NPCs**
  (off by default, kept across presets like the camera mode).
  - **Data.** The client has no NPC positions. LandSandBoat moved them out of
    `sql/npc_list.sql` into per-zone `data/zones/<zone>/npcs.yaml` on
    2026-08-12 (the SQL now holds only ~4,700 instanced-content rows). The 294
    YAML files (10 MB) were downloaded with Ryan's OK into the scratchpad;
    `scripts/build-npc-stations.cjs <data/zones>` (js-yaml) →
    `resources/npc-stations.json` (278 KB, 6,490 NPCs in 233 zones):
    `{zone: [[index, x, y, z, facing, look]]}`. The zone id is the NPC id's
    bits 12-23. Kept: a position, status `normal`/`update`, look `standard`
    (model number) or `equipped` ([race, face, 8 gear values & 0xFFF]).
    Dropped: no status (LandSandBoat's default, hidden: the Mog House moogle
    at 0,0,1.5, debug NPCs), `cutscene_only`, `invisible`, `status_*`; doors,
    lifts, ships; models 50 and 52 (the invisible "???" markers, one mesh
    named `toum`). Chocobo (21) and automaton looks dropped for now.
  - **Model number → file** (xim NpcTable): < 0x5DC: 0x514 + m; < 0xBB8:
    0xC477 + m; < 0xC79: 0x17A8B + m; else 0x180F2 + m (xim's guess). Checked
    against npc-model-paths.json names (Bastok's merchants → Hume Merchant
    files, Moogle → Moogle 1).
  - **Gear and faces from the game's own table** (`lib/equipTable.ts`):
    FFXiMain.dll holds 16 body types × 0x1B0 bytes, 9 slots × 0x30 (face 0,
    head 1 .. ranged 8), up to six runs of (first file u32, count u32). Found
    by content (the Hume male's first face, count 32, with the Hume female's
    0x1B0 later): 0x34C88 in this install. Faces: 32 per race, the 16
    player faces (all match face-paths.json) and 16 NPC faces. Agrees with
    model-dat-paths.json where both have an entry except where that table
    drifts (Hume male bodies 177-191 five places off; Elvaan male body 101,
    a San d'Oria stable hand, missing: he stood without a torso). Body types
    9-11 are the children, 12-16 chocobos. **The Character builder uses it
    too since 2026-10-25** (composeCharacter resolves face and gear through
    `appearancePath`, model-dat-paths.json only as the fallback). Its lists
    offer every number model-dat-paths.json or item-names.json knows, below
    the table's size for that slot (`appearanceCount`; it dropped a bogus
    body 8782); most higher numbers point at a placeholder. Body 187 (Orange
    Race Silks) now loads ROM/181/60, not ROM/184/71; Elvaan male body 101
    loads at all. The Face list adds the game's NPC faces that are their own
    (`npcFaces`: of numbers 16-31, those not pointing back at a player face
    and carrying a texture; Hume male 5, Elvaan male 5).
    `composeCharacter` takes `paths` (exact files) for this.
  - **Facing:** 0-255 is a full turn clockwise from east (+X; LandSandBoat
    +Z is north: Port Bastok's zone line is north of Gustaberg's), so the
    NPC group (inside the zone's upright-turned group, raw Y-down space)
    turns +facing/256·2π. Measured, not guessed: a collision ray from each
    NPC's chest along its facing finds open space (median 23.6 / 18.1 / 13.2
    units in Bastok Markets / S. San d'Oria / Windurst Woods, walls within
    1.5 for 0 / 8 / 8 NPCs); turned round, 11 / 18 / 31 face a wall.
  - **Drawing** (`components/NpcStations.tsx`): one build per look, its
    meshes merged by texture (one draw per texture, not per mesh; each
    source mesh still skins into its own slice of the merged vertices),
    materials and textures shared by every NPC wearing that look, vertices
    copied per NPC for CPU skinning. Idle = the file's first motion (`idl`)
    or the race's `def_` idle, random start phase. Drawn within 100 units
    (frustum-tested by a sphere); animated within 60 (`?npcanim=`
    overrides): every frame within 20, beyond that 30 times a second (the
    game's motion rate), staggered. Matrices worked out once
    (`matrixAutoUpdate` off): NPCs never move. Looks cleared with the zone.
  - **Cost and the speed-up (2026-10-25, this PC, street level by the
    busiest cluster, Zone effects on; ~178 fps is this PC's frame cap):**
    | | Bastok Markets | S. San d'Oria | Windurst Woods |
    |---|---|---|---|
    | NPCs off | 148-154 | 178-180 | 179-180 |
    | stage 1 (a draw per mesh, posed every frame) | 101 | 136 | 149 |
    | merged by texture | 108 | 170 | 177 |
    | + 30-a-second poses beyond 20 units, frozen matrices | 121-128 | 177 | 176 |
    Bastok: 18 NPCs on screen were 214 draws, now 99. The draws were the
    cost, not the shading: a plain material instead of the lit one changed
    nothing (123.5 vs 124 fps); hiding the meshes gave back 30 fps. What is
    left there is ~13 microseconds a draw (about 20 fps) and the idles (~7).
    The overview costs nothing (no NPC within 100 units; 177 on and off).
    **Further, if wanted:** one draw per NPC needs its textures in one
    texture: an atlas breaks FFXI's repeating UVs, a texture array per size
    keeps them (custom material); or GPU skinning, which would also let NPCs
    sharing a look be instanced.
  - Census (`?census=1`): `__npcs()` (counts, `failedLooks`), `__npcView(i,
    dist, height)` puts the camera in front of NPC i (needs `campos=` so the
    controls do not take the camera back). Facing test: scratchpad
    `facetest.js` with `walkdebug=1`.
  - **Children, names, effects (2026-10-25).**
    - **Children** (races 29-31): FFXiMain.dll also holds a u16 file number
      per race 0-40, found by content (entries 1, 2, 3, 7, 8 = SKELETON_PATHS):
      29 Mithra child ROM/61/110, 30 Hume girl ROM/61/58, 31 Hume boy
      ROM/61/85, each a skeleton ("kids") and idl0/wlk0/run0; 32-36 chocobos
      ROM/169/11 (`equipTable.ts raceFilePath`). Gear and faces from body
      types 9-11 of the appearance table. Bastok Markets, S. San d'Oria and
      Windurst Woods now load every NPC (0 failures).
    - **Names** (`npcNames`): file 0x1A40 + zone (above 0xFF: 0x151DB +
      zone - 0x100), 32-byte entries, a 28-byte name and the full NPC id (xim
      ZoneNpcTableProvider); matches LandSandBoat's numbering exactly.
      Hovering an NPC (nearest mesh under the pointer, tested every third
      frame) shows its name over its head (drei Html, `.npc-name`); a
      collision ray stops it naming NPCs behind walls.
    - **Effects** (with Zone effects on): standard-look files are also read
      with parseZoneFile. The idle generators are the self-running ones the
      spawn routines reach (`init`, `aper`, `efon`, `pop0`, `@scd`,
      following calls and op 0x57 links, now read as `link`); a file with
      none of those routines runs all its self-running ones. Self-running
      alone was wrong: a Synergy furnace's eight elemental streams are all
      flagged so but started by its feeding routines, and the dark one drew
      a black blade. Copies per NPC are moved to the zone, turned with it and
      placed on their joint as the idle's first frame poses it (a Waypoint's
      ring is lifted by its idle), then run by ZoneEffects with `npc`: every
      self-running mesh, since the zone's water test took a Home Point's
      scrolling rings for water and drew 1 of its 8 generators.
      Checked: Home Point crystals (Bastok), Survival Guide, Synergy furnace
      (now plain), Waypoint (W. Adoulin), Planar Rift, Ethereal Junction,
      Excavation Point (Attohwa Chasm).
      **For Ryan to judge:** the Rift and Junction draw a dark, nearly square
      pool under their vortex: `pou0`, a black glow with blend 0x44 (normal
      alpha, xim BlendFunc), whose soft texture alpha saturates under the
      game's 4x alpha stage. Dropping it (`?npcfxdrop=pou0`) leaves a clean
      swirl; kept because the data says so. The Waypoint's ground glow clips
      into the paving at one edge.
      Diagnostics: `__npcFx`, `__npcFxZones`, `?npcfx=<n>` (one set),
      `?npcfxdrop=a,b`.
    - Cost: Bastok street ~105-122 fps on vs ~148-154 off (runs vary ±7).
  - **Not yet:** chocobo and automaton looks of their own (21 and 116 rows,
    dropped by the build script), effects NPCs start on events (routines with
    variables: the furnace's feeding), sitting and other poses
    (`animation`/`animation_sub`).

- **Roaming monsters — built 2026-10-25.** Scene → **Monsters** (off by
  default, kept across presets). Visual only.
  - **Data.** LandSandBoat moved monsters out of SQL too (mob_spawn_points,
    mob_groups, mob_pools now hold only instanced content). Downloaded with
    Ryan's OK: per-zone `mobs.yaml` (248 files, 17 MB: templates with look,
    type, spawn type, speed; spawns by id with `region` or `at`; `slots`
    of spawns taking turns) and `regions.yaml` (173 files, 55 MB: polygon
    outlines with heights). 51,220 spawns name a region, 14,898 give a
    position, the rest neither (scripted). `scripts/build-mob-spawns.cjs` →
    `resources/mob-spawns.json` (3.1 MB, 47,381 monsters in 161 zones):
    `{zone: {r: [[x, y, z, ..]], m: [[index, look, where, time, slot,
    speed?]]}}`; every outline point keeps its height. Outlines Douglas-Peucker'd to 2 units (896k → 194k points).
    Left out: types notorious/fished/battlefield/called/event/unused, spawn
    types scripted/lottery/weather/fog, automaton and misc looks, 1,1,1
    placeholders. Time: at_evening 18-6, at_night 20-4 (`mobSpawns outAt`).
    A slot shows one member: a timed one whose time it is, else an untimed
    one. Names: the install's NPC name file has the monsters too (index =
    id & 0xFFF; West Ronfaure 6 = Wild Rabbit).
  - **Roaming** (`NpcStations` Roam, same templates/merging/posing/hover as
    NPCs): placed at a random point of its region, on the collision floor nearest
    the region's own height there (its outline heights weighted by
    nearness; `CollisionWorld.floorsAt` lists every floor in the column).
    **Fixed 2026-10-25 (Ryan):** taking the first floor down from above put
    King Ranperre's Tomb's monsters on the hill over the caves; now 0 of
    its monsters are 8+ units off their region's height (1 over 3). Retries
    other points where there is no floor (5-10% of first spots; then 0
    unplaced in six zones). Walk targets and re-reads take the floor nearest
    the monster's own height, so a low ceiling cannot catch it. Rests 4-16 s,
    walks 4-14 units to a point of its region (fixed spawns: within 6 of
    home) whose floor is within 4 of its own, at 1.8 u/s x speed/40, turning
    at 5 rad/s, ground re-read every 0.25 s; plays the file's `wlk` motion
    (the race's walk for dressed ones) or glides in its idle. Only within
    150 units of the camera wander. Monster effects are not run (Zone effects
    places generators once).
  - Checked: West Ronfaure noon (326 out of 445: worms, hares, sheep,
    funguars, beetles, orcs, goblins) and 19:00 (360, Ding Bats and Mouse
    Bats added), King Ranperre's Tomb (bats, Nachzehrer on the cave floor).
    Cost: West Ronfaure at the frame cap with and without (177-179).
  - Census: `__npcs()` (monsters, out, walking), `__mobGround()` (grounds
    all now, counts none found and those 3/8+ units off their region's height), `__npcView(i)` now reports name and out.
  - **Not yet:** scripted paths (some monsters walk set routes in the zone
    Lua), notorious monsters, effects monsters carry (bombs' flames),
    aggro/fights (not wanted).

- **glTF export — built 2026-10-25.** Models (catalogue and Character) →
  **Export glTF**, top right of the view → a Save dialog (`window:saveFile`,
  Documents) → one .glb. `lib/gltfExport.ts` (three's GLTFExporter):
  - Bones `bone_<i>` from `skinning.localPose` (poseSkeleton's local half,
    split out: the same transforms the viewer poses; its 4x4 layout is
    three's, so `Matrix4.fromArray().decompose()`). A root node turns FFXI's
    Y-down upright (rotation x = π); models face +X.
  - Vertices posed into the bind pose first (two-bone vertices are
    bone-local until posed), then skinIndex/skinWeight: bone 1 with weight
    w1, bone 2 with w2, normalised. FFXI blends a two-bone vertex from a
    separate local point per bone; glTF's one bind position with the same
    weights is the usual stand-in.
  - Every motion (motionsOf) one animation, named as the Motion list names it
    (unnamed: its code), every driven bone's position and rotation per frame
    at 30 x speed fps, quaternions kept on one hemisphere. Scale keys are not
    written (the viewer does not play them).
  - Materials: MeshStandardMaterial with its DataTexture → embedded PNG,
    alphaTest → MASK, DoubleSide. Texture rows go out as stored, matching
    glTF's (0,0) = top-left, so UVs need no flip.
  - **Checked** (`?census=1` `__gltfCheck(motion?, t)`: exports, reads back
    with GLTFLoader, compares every bone's world position in a motion with
    poseSkeleton's, and renders the file): Goblin 12 (2.1 MB, 9 skinned
    meshes, 56 bones, 24 motions; Walk, Attack 1, Death, Idle at frame and
    between frames: 0 offset), a dressed Hume female with Battle (7.3 MB, 97
    bones, 51 motions), Decorative Chair, Archaic Mirror. Rendered textured
    and posed. The page's CSP stops GLTFLoader decoding embedded images
    (blob: under connect-src 'self'); the check decodes them itself. Blender
    itself not tried here: no Blender on this PC.
  - **Not yet:** NPC/monster effects, the character's other motion sets in
    one file (only the chosen set goes).
  - **Zones (2026-10-26).** Zone view → **Export glTF** (by Screenshot).
    `lib/zoneExport.ts` takes the meshes the view built (ZoneViewer calls
    `setZoneMeshes`), only placed geometry (`userData.prefabIdx`, not
    `unrefPrefab`/`generator`/`weatherState`): no sky, weather, generator
    water or effects. One glTF mesh per prefab (and per prefab mirrored),
    one node per placement (plain glTF, no instancing extension, so every
    tool reads it); a placement that is not move-turn-scale is baked into its
    own copy (none in Bastok Markets, West Ronfaure, Whitegate). Mirrored
    placements go out with the prefab's own triangles (the view flips them;
    glTF flips a mirrored node itself). Materials: base colour texture x
    COLOR_0 (vec4, alpha already x2 as the view uses it), MASK at 0.375 for
    `_` cutouts, BLEND for 0x8000 overlays, else OPAQUE.
    **Canvas trap:** GLTFExporter writes images through a 2D canvas, which
    premultiplies, so a pixel with alpha 0 loses its colour. FFXI sheets keep
    art in colour and a mask in alpha that opaque surfaces ignore: Bastok's
    walls came out in black squares. Opaque materials now get a copy with
    alpha 255 (`gltfExport opaqueTexture`; model export too, for solid-drawn
    dithered sheets).
    Sizes and times: Bastok Markets 8.6 MB / 1.2 s (2,280 placements, 1,169
    meshes), West Ronfaure 10.9 MB / 0.4 s (13,115 placements, 340 meshes),
    Aht Urhgan Whitegate 7.1 MB / 1.2 s (7,077). Checked by reading back and
    rendering (`?census=1` `__zoneExport()`, `__zoneExportView(eye, at,
    strip?)` with strip 'colors'/'maps' to isolate a fault).
    **Not yet:** collision as a separate mesh, generator water, NPCs and
    monsters in the file, the lamps as glTF lights.

- **Motion scrubber and skeleton overlay — built 2026-10-26.** Models panel →
  Animation: **Frame** slider (n / total, the motion's first clip, 30 x speed
  fps), ◀ / ▶ step one frame; dragging or stepping pauses, Play resumes from
  there (Animator `seek` sets its clock). The frame readout updates ten
  times a second (ModelBrowser `onFrame` throttle). Display → **Show
  skeleton** (`ModelSettings.showSkeleton`): `SkeletonOverlay` in
  ModelViewer, lines child→parent and joint dots from the Animator's live
  world matrices (`poseOut`), depth test off; bones over 10x the radius from
  the centre left out (the game parks hidden parts' bones far away). Checked
  on Goblin 12 Attack 1 (frames 4 and 22) and a Galka in Battle.
- **Sound browser — built 2026-10-26.** Models → **Sounds** (5th tab; the
  mode switch now wraps). `lib/soundLibrary.ts` lists via the new
  `ffxi:listDir` IPC (read-only, never outside the install): 222 music
  tracks (`<sound dir>/win/music/data/musicNNN.bgw`, first dir wins), 10,842
  effects in 425 folders (`win/se/seFFF/seNNNNNN.spw`; listing them all takes
  ~0.4 s). Tracks are named by zone-music.json's zones (day, night, battle,
  party battle). Decoding shared with zone music (`zoneMusic decodeTrack`,
  split out). `SoundBrowser.tsx`: waveform (min/max per pixel), click to
  seek, loop (from the header's loop point), volume. **Export**
  (`lib/audioExport.ts`): WAV 16-bit; FLAC written here (fixed predictors
  0-4, Rice partitions, each parameter chosen by exact bit count; no MD5);
  Ogg Opus via WebCodecs AudioEncoder at 48 kHz (OfflineAudioContext
  resample) in Ogg pages written here (pre-skip 312, last granule trims).
  Music option: intro + loop x2 + 10 s fade (`arrange`). **Checked** (Music
  152, 2:28): WAV 26.2 MB, FLAC 16.2 MB in 1.3 s and identical to the WAV
  over all 13,087,520 samples when Chromium decodes both, loop-twice FLAC
  5:07, Opus 3.2 MB at the right length; a sound effect (12034) too. MP3 not
  offered: it needs a bundled third-party encoder. Census: `__soundChoose`,
  `__soundExport(format, twice)`.
- **Roadmap additions 2026-10-26 (Ryan):**
  - **Sound browser with export:** done the same day (above). list and play the game's sound
    effects and music, and export them to common audio formats (WAV at least;
    MP3/OGG/FLAC need an encoder, check licences before bundling one).
  - **Cutscene player — research done 2026-10-26.**
    - **Pre-rendered movie: solved.** `mov/mov999.pmv` = "PMUS" (4 bytes,
      plain) + an **MPEG-1 video elementary stream XOR'd with the 8-byte key
      c2 ee 9c d9 bd 6c 4d 72** (key position = file offset mod 8; found from
      runs of encrypted zeros). After it: sequence header 00 00 01 B3, no
      0xB5 extensions (MPEG-1, not 2). 512x336, square pixels, 29.97 fps,
      6 Mbit/s, 848 GOPs, 12,620 pictures (848 I, 3,391 P, 8,381 B) = 7:01.
      Its sound is `mov/music999.bgw`, a plain RIFF WAVE, 48 kHz stereo
      16-bit, 7:00. The original opening movie.
    - **Movie player — built 2026-10-26.** Models → **Cutscenes** → Movies.
      `lib/moviePlayer.ts` + `components/CutsceneBrowser.tsx`; main's
      `ffxi:readRange` reads byte ranges so the 320 MB file is never held
      whole. Opening the movie scans it once (about 4 s) for each GOP's
      offset and its keyframe's display number (GOP's first coded picture
      number + the I's temporal reference). The WAV is the clock; the video
      decodes up to it each frame. Seeking restarts the decoder at the GOP
      and decodes to the exact frame (~0.1 s). Frames are counted as they're
      shown (the decoder's render callback), not as decoded.
      - **Decoder:** jsmpeg, vendored and modified, built from its readable
        sources by `scripts/build-jsmpeg.cjs` (vendor/jsmpeg/README.md). Two
        fixes this movie needed: (1) jsmpeg ended a slice only on a
        byte-aligned 00 00 01; this encoder zero-pads before start codes, so
        slices ran on into garbage; now "next 23 bits zero", the spec's rule.
        (2) jsmpeg skipped B-pictures (8,381 of 12,620); added backward and
        averaged prediction, a third reference buffer, display reordering,
        and skipping the open GOP's leading Bs after a seek.
      - **Verified** against ffmpeg: 90 frames at the start and 90 halfway
        within rounding (mean diff < 0.25/255); four seeks in the app
        side by side with ffmpeg's frames, identical; 6 s of playback stays
        within one frame of the sound.
      - **ffmpeg** (9.0.2 essentials, 115 MB) sits at
        `%TEMP%/ffm-dl` as a dev-only oracle; never shipped. To compare:
        decrypt the .pmv (XOR from offset 4), then
        `ffmpeg -i full.m1v -vf select='eq(n\,N)' ...`.
    - **In-game cutscenes: feasible, staged.** Facts from atom0s XiEvents
      (AGPL-3.0: format facts only, never its code): each zone's event file
      (zone-seed-data.csv EVENTS column; Bastok Markets ROM/21/44) = u32
      block count, u32 sizes, then blocks: u32 actor (NPC server id; zone
      scenes on 0x7FFFFFF0), u32 event count, u16 offsets, u16 event ids,
      u32 immediate count + u32 immediates (string ids, item ids..), u32 code
      size, byte code (4-aligned). Bastok Markets: 211 blocks, 1,626 events,
      431 KB of byte code, parsed to the exact end (scratch evdat.cjs). The
      zone's dialogue (DIALOG column; ROM/25/44): u32 size ^ 0x10000000, u32
      offsets ^ 0x80808080, text bytes ^ 0x80 with inline codes; 15,444 lines.
      NPC names: NPCs column (the name file NpcStations already reads).
      The VM: ~100 opcodes documented (OpCodes/0x0000-0x0063 and more);
      cutscenes also use "schedulers" (pre-authored camera, motion and fade
      tracks; GordianXI #165/#166 list 0x45 camera route, 0x53/0x55 waits,
      0x1E/0x79/0x7B talking and head-look). Others already play them:
      kuluu-ffxi (GPL), GordianXI, and vekien/xi-tools decompiles all 293
      zones' events to JSON (XI Model Viewer's author: the rival is heading
      here too). Server-driven parts (choices, player name, mission state)
      would take defaults.
    - **Event reader (stage 1) — built 2026-10-26.** Models → Cutscenes →
      **Events**: pick a zone; its sources (Zone scenes first, then NPCs by
      name from `npcNames`) and their events; the chosen event as steps.
      `lib/eventScript.ts` (parse, opcode sizes, describe, readEvent),
      `components/EventReader.tsx`; zone-seed EVENTS/DIALOG now on ZoneEntry.
      - **Sizes:** FIXED[] (0x00-0xD9) generated from XiEvents' tables;
        VARIABLE{} per sub-code, read off each handler's `ExecPointer +=`.
        0x5B/0x66 are 15 (17 only via 0x5F). **Checked on all 293 zones:**
        208,360 events, 7.08 M reachable instructions, 90 unknown (data
        reached through branches: ff ff, f0 ff..). A straight sweep stops
        on sub-code 0x80 in ~1.2k places: unreachable data, not code.
      - **readEvent** follows every branch both ways (outcome = server
        state) and lists the reachable steps in address order; jump targets
        get address labels. Calls (0x1A) are listed, not inlined.
      - **Operands:** u16 with 0x8000 = reference (constant), else a work
        variable (local<80, zone 4096+, saved 4352+, 0x7F00 npc/0x7F80 player
        fields). Actors are u32: 0x7FFFFFF0/C0/F9 = you, F8 = the event's
        own entity, else NPC id (low 12 bits = name index).
      - **Text codes** (found by surveying three zones): 07 newline, 00 or
        7F 31 end of window, 08 player, 18/1C n a name, 0A n number, 01 L ..
        (L+2 bytes) a table value, 0C n / 7F 92 n / 7F 85 pick from the
        [a/b] after, 0B choices follow, 1E/1F n colour, EF n element icon,
        SJIS pairs. Rendered with {player}/{name}/{#}/{…} placeholders.
      - **Action tags** are 4-char: fdo/fdi fade, tlk/thk gestures, z000..
        and s0xx on the player = camera shots (to confirm in stage 2).
      **Proposed stages:** (1) Event reader: per zone, each NPC's events and
      the zone scenes, the script decoded into readable steps with the
      dialogue lines and speakers: reading a cutscene. (2) Play the text and
      timing in the zone: message windows, waits, fades, the camera opcodes.
      (3) Actors: NPCs and your character moving, turning, playing motions,
      effects. (4) Schedulers for the big scripted scenes.
    - **Play in zone (stage 2) — built 2026-10-28.** Events → **Play in
      zone** opens the zone (NPCs on, panels hidden, both restored after) and
      runs the script: `lib/cutscene.ts` (store + `CutsceneRun` VM),
      `components/CutscenePlayer.tsx` (`CutscenePlayer` in the Canvas drives
      the camera; `CutsceneOverlay` = fade, message window in the Classic
      look's window art, choices; Enter/Space, 1-9, Esc). ZoneViewer drops
      its controls while `cutscene.request` is set; `handover` remounts them.
      - **VM:** real control flow (if kinds 0-9 jump on their test, kind 0
        falls through on equal; 0x3E bit test; 0x1A/0x1B call stack; 0x00
        and 0x21 end). Work vars in a Map, unset = 0, so server-state
        branches take the first path. Choice answer -> zone var 0 (4096),
        as the game's 0x25/0x7F. 0x44 "actor here?" = yes. Waits 0x1C in
        frames/60. Backward jumps > 20,000 = a loop on server state: ends
        with a note. Clock = frame time capped at 0.1 s/frame.
      - **Schedulers (found this stage):** 0x45 loads file 30704 + n
        (n >= 600: +39643, >= 300: +25937); kin 0x62 5012, 0x9F 51183,
        0xBB 56685, 0xC5 67355, 0xCD 70435, 0xD0 70691, 0xD5 102449 (no
        adjustment). Those files: an `evte` folder of type 6 **cameras** and
        type 7 **schedulers**. Scheduler commands (same layout as effect
        routines) **start, then hold for their delay**: the delays sum to
        the header's length (1dkn: 0+0+30+20+0+30 = 80), so delay is the
        gap *after* a command. (EffectViewer applies delay *before*; worth
        checking against spells.) Op 0x04 = run camera <name> for duration;
        0x0F = screen fade to RGBA over duration (0x80 = 1.0: fdo1 0,0,0,80
        black; fdi1 80,80,80,0 clear). 0x0E (blon/1dkn) and 0x10 (ovl*)
        not used yet. 0x2C/0x2D/0x5B/0x66 start a loaded scheduler by name;
        0x50-0x55 and the 15-byte kin (tag at 11) stop / wait for it.
      - **Camera block:** 16 bytes, u32 key count, 12 bytes, then 48-byte
        keys: eye xyz + lens, target xyz + 0, time 0-1. Zone coords (Y
        down) -> scene (x, -y, -z). Catmull-Rom between keys; lens -> FOV
        = 2 atan(224 / lens) (350 -> 65 deg, 868 -> 29): **an estimate**,
        not checked against the game.
      - **NPC conversations** have no cameras: the camera frames the NPC's
        face from 3.2 out along its facing, swung up to 80 deg either way or
        behind until a ray finds 2.5 clear (`clearView`).
      - **Verified:** Bastok Markets 243 (Gwill's shop, game camera shots,
        fades), 439 (60+ lines, choice 2 took its own branch), Malene 330.
      - **Not yet (stage 3):** actors don't move/turn/animate (0x37 places,
        0x4A/0x4B/0x79 turn, 0x1F/0x31/0x5A walk, 0x5B motions), the player
        isn't there, 0x5C music isn't played.
    - **Actors (stage 3a) — built 2026-10-29.** `CutsceneRun` is now
      threaded: one `Thread` per requested event, each with its own pc,
      call stack, locals (<80), waits and walk speed; zone vars, messages,
      camera and fades shared. 0x27 = ReqSet (start actor's event `tag` =
      its index in the actor's event list, priority = byte 1), 0x28/0x29
      start and wait for it. One thread per actor runs at a time: lowest
      priority number, then oldest (the game's ReqStack; the event itself
      is 16). The requested actor's script is its own block (`blocks` now
      in the request); the player's is the zone block.
      - **Poses** (`ActorPose`, zone space): 0x36/0x37 place (x, z, y in
        thousandths; facing 4096ths) snapped to the collision floor nearest
        (the game's VCalibrate); 0x39/0x4B facing; 0x1E/0x4A/0x79 face
        another (atan2(-dz, dx)); 0x1F/0x31/0x5A walk (sub 0 goal, sub 1
        waits), speed 0x32 x 0.1 (default 4); 0x3A/0x3B read back; live
        values 0x7F00../0x7F80... Facing angle a looks along (cos a, -sin a)
        in zone x/z, the same as the stations' 0-255 facing.
      - **Who:** 0x7FFFFFF8 = the thread's own actor; F0/C0/F9 = you
        (PLAYER). NpcStations follows `cutsceneNpcPose(index)` (walk clips
        while moving, home after); ZoneViewer's `CutsceneAvatar` draws your
        built character from `cutscenePlayerPose()` (yaw = PI/2 - a).
      - **Hide flag** 0x22 (own actor) / 0x4E (named), bit 17: a flashback
        hides you. **Scene-only NPCs:** `resources/npc-actors.json` (built
        by build-npc-stations.cjs from the same LSB YAML: the NPCs left out
        for their status, 5,297) load only while a scene plays there,
        hidden until the scene shows (0x4E 0), places or walks them.
      - **Other zones:** 0x34/0x35 open zone n for the scene (439's
        flashback is in Aht Urhgan Whitegate, back with 0x35 235): store
        `sceneZone`, App loads it, the thread waits until CutscenePlayer
        mounts there (`zoneReady`). The clock now lives in the run
        (`tick(dt)`). In the other zone only the event zone's NPCs/actors
        are placed (the game deletes all actors on 0x34), no monsters.
        0x77 sets the hour (App restores it after), 0x78 clears it.
      - **Screen colour = a multiplier:** 0x0F's RGBA multiplies the
        picture (0x80 = x1; alpha = strength): fade-out x0, fade-in x1,
        "sepi" (the flashback) x(1.28, 1.03, 0.78). Done as an SVG
        feColorMatrix on the zone canvas (CSS filter) while not x1.
      - **NPC conversations:** you stand 1.8 in front of the NPC, the first
        direction round it clear by a ray; framings tried in order: over
        your shoulder, side-on two-shots; first with a clear line wins.
        Tests use the **drawn zone meshes both ways**, not the collision:
        rooms' furniture isn't in the zone's collision, and walls are
        one-sided. The scene waits for the meshes to be drawn once
        (their world matrices) before framing.
      - **Verified:** 243 (Gwill turns to you; Michea and Dalzakk walk in
        and about, 26 lines), 439 (you hidden in the flashback, the kids
        and young Shamarhaan in Whitegate at 18:00 in sepia, back to
        Bastok, ends), Malene 330 (over-the-shoulder in her bedroom).
      - **Not yet (3b):** motions (0x5B event motions, 0x63, 0x6E emotes,
        talking mouths, tlk/thk gestures), 0x5C music, weather from 0x77.
    - **Motions, emotes, music (stage 3b) — built 2026-10-29.**
      - **Actions** (`CutsceneRun.act`): XiActor::SetAction(tag) = the
        scheduler `tag` from the actor's motion files (else any loaded
        file); its op 0x05 commands play motions `abc?` = every clip named
        abc + a body-part digit in that file, each starting and holding for
        its delay (frames). 0x05 args: name, 0, f32 1.0 (speed), f32 1.0,
        u16 at +16: blend in, u16 at +20: blend out (frames, 60 a second),
        u8 at +22: times it plays, 0 = over and
        over (read backwards here until 2026-12-21, see that entry). Verified: Gwill's thk1 = thk0 (hand to chin) then th10 (ease
        back) over ~3 s, as scheduled. `cutsceneMotion(pose)` gives clips +
        time; NpcStations and the avatar (`override`) play them.
      - **Motion files:** 0x5B n -> n < 512: +32104, < 1024: +49135,
        < 2048: +56345, < 3072: +59739, else +66339 (XiEvents). 0x66 n
        ("TPC" = the player-race motions; files `mot_` with pc../tlk..):
        **32712 + n** (found by scanning all 4,024 `mot_` files and testing
        193 observed race|n|tags cases: n already holds the race, Hume M
        0-9, Hume F 10-19, Elvaan M 20-29, Elvaan F 30-39, Taru 40-49,
        Mithra 50-59, Galka 60-69; 109 fully, 43 partly explained). Old
        table 32360 + 2n (+1) loaded too as a fallback. Not found: n >= 70
        (those files are empty placeholders; other 210-file runs at 61241,
        87825, 102239 don't fill them). The server fills many n (locals
        < 8 = event params), so they read 0 here: Hume male sets.
      - **0x2C** actor action by tag (else a scene scheduler); 0x45 family
        schedulers with motions act on the actor at 3; 0x50-0x52 and kin
        stop an action.
      - **Emotes 0x6E** (actor, n): the race's "Emote" files in
        animation-paths.json, eight each (em00-em07: bow, point, salute x3,
        kneel, laugh, cry / no, yes, wave, wave, welcome, glare, cheer,
        clap / ...), **index = n - 1** (scripts use 1 most; Gulzapo's
        "Greetings and well met" is a bow). NPC race from a player-race
        look (look[0]); yours from the builder (`setCutscenePlayerRace`).
      - **Music:** 0x5C sub 0/1 (the idle day/night slots) = the scene's
        song -> `ZoneMusicPlayer.playTrack`, played even with zone music
        off; 0x5D volume /127; the zone's music (or silence) after. 243
        plays track 124.
      - **Not yet:** talking mouths (`mou` motions / NpcSpeechFrame),
        0x63 (event entity animation by number), weather from 0x77,
        0x5D's fade time, music slots 2-7.
    - **Talking mouths — built 2026-10-29.** Every model carries `mou4`
      (one bone, the jaw: 31 frames at speed 0.5, a two-second open and
      close) and `eye3` (two eyelid bones, a blink): standard NPC models in
      their own file, player races in the race file (SKELETON_PATHS;
      `raceMouth`). The speaker of a line (0x1D: the thread's actor; 0x2B
      at 1; 0xB0 the listener at 6, which the game makes MouthIndex) talks
      from the line's start for text length / 15 s (1-6 s) or until it's
      read. `skinning.localPose/poseSkeleton` take an optional
      `PoseOverlay` (clips on their own clock, applied after the pose,
      overwriting only their bones): NpcStations and the avatar (`jaw`)
      lay the jaw over idle, walk or action. Checked on Malene in close-up:
      the mouth opens and closes while she speaks; silent, the bind pose is
      the rest (the mouth is painted on the face).
    - **Blinks — built 2026-10-29.** `eye3` (the eyelids, ~0.2-0.3 s) every
      2-6 s at random (`skinning.blinkOverlay`, a `Blinker` per character):
      every NPC within ANIMATE_RANGE, in town as in scenes, and the avatar
      in walk mode and in scenes (your race's clips via `raceFace`, which
      replaced raceMouth). Overlays are now a list (jaw and eyelids
      together). Checked: Malene caught mid-blink in 2 of 40 frames, eyes
      open between.
    - **Scene sweep and scene names — 2026-10-30..11-02.** Real counts:
      208,360 event entries are ~33,000 numbered events (zone, id; the same
      id sits in several actors' blocks); the Events list's "scene" test
      gives ~22,000 with lines. **Names:** `scripts/build-scene-names.cjs
      <LSB checkout>` (quests/, missions/, zones/, globals/quests.lua and
      missions.lua; facts only, credited) -> `resources/scene-names.json`,
      5,541 (zone:event) -> title, quest|mission, log, NPC; missions over
      quests over zone-script guesses (an event started within 12 lines of
      a quest/mission test). `lib/sceneNames.ts`; EventReader shows them
      and filters to them; the overlay title leads with the name.
      **Sweep:** `scripts/cutscene-sweep.cjs <port> <outDir>` drives
      `window.__sweep(root, zoneId)` (?census=1; `lib/cutsceneSweep.ts`):
      every event headless (`CutsceneRun(request, probe)` keeps its zone,
      hour and music to itself), messages read, first choice taken, 15
      scene-minute cap; ~5 min for all 293 zones. rows.jsonl + report.json
      (notes by kind, with named examples). Scored per scene (a one-off
      scratch script over rows.jsonl, notes other than "ignored op"): 18,677 of 21,998 scenes with lines raise
      nothing; quest/mission 3,379 of 4,545. Base-game logs 85-95% clean;
      Wings of the Goddess 13/132, RoV 11/49, ToAU missions 32/75.
      **Fixed through it:** `fileTable` read only VTABLE.DAT; each
      expansion's ROMn/VTABLEn.DAT + FTABLEn.DAT holds its own (3,234 files,
      no overlaps) — app-wide: NPC names in expansion zones, CoP cutscene
      and motion files. Unplaced cutscene-only NPCs (LSB has a look, no
      position: 11,608) are in npc-actors.json at 0,0,0 facing -1; a scene
      loads only its cast (`sceneCast`: ids in the code of the event and
      the events it starts, transitively; Whitegate has 288). Gestures:
      an actor's own files (`ownLib`: a model NPC's model file holds
      tlk0/hap0/dead..; a race NPC's race file holds corp/res0/cast..; plus
      the motion files its own block loads, since an earlier event loads
      them in game). Opcodes from XiEvents' notes: 0x0F-0x17 maths and
      sin/cos, 0x3C/0x3D/0x40/0x41 bit words, 0x3F, 0x64, 0x6F short pause,
      0x2A wait for an actor's priority, 0x47 moves you, 0x5E/0x6B back to
      idle, 0x7B stops talking, 0x6C actor fade (waits; faded out = hidden);
      `UNSEEN` lists the ones with nothing to show (not reported).
      Missing gestures 44k -> 6k notes, missing actors 62k -> 12.8k.
      **Cast staging — 2026-11-03.** "Shown, not placed" (7,308 notes,
      1,626 scenes) looked like server-placed actors LSB had no position
      for. It wasn't: the positions are in the event files. Three causes.
      (1) 0xBA sets any actor on its mark (x, z, y, facing), usually a long
      run of them at a scene's start; it was in `UNSEEN` as "recalibrate".
      (2) Every actor with an event of the scene's number starts it with
      the scene (XiEvents, InitEvent2/NowEventChar; `alongside` in
      cutscene.ts, and sceneCast follows them). That is why one id sits in
      several blocks: the others are the cast's own scripts, mostly lineless
      placing and walking. The 0xFFFE fallback is empty in every file.
      (3) An unplaced actor's first walk goal now places it. Result: 187
      notes, 74 scenes. Prelude to a Storm now shows its 28-strong army.
      `resources/npc-marks.json` (14,193) holds actors with no body:
      invisible markers, doors, lifts, ships. Scenes face them and read
      their positions; they were most of the "missing actor" notes (6,955
      -> 915 cinematic), so the old people score was inflated.
      **The wait bug:** op 0x1C read its length after moving pc, so it got
      the next instruction's operand. Every timed wait in every scene was
      wrong since stage 2; one scene sat black 36 s. Cinematic timeouts
      fell from 599 to 241, the rest mostly battlefield entry scripts on
      server variables (only 29:32001 read by hand).
      **Unknown zones:** 0x34 to a zone we have no files for used to wait
      forever on black. It now notes it and the scene goes on where it is.
      **Scene-only zones — 2026-11-06.** Ids past 500 are places only scenes
      open (the Adoulin council chamber 584, the Empress's throne room 559).
      Their model file is 100 + the id, the rule of the first 256 zones:
      `SCENE_ZONE_FILES` / `zoneById` in zoneList.ts, off the zone list,
      named "Scene area N"; `?zone=N` opens one. 12 ids: 516, 517, 519,
      540, 541, 543-546, 559, 584, 593. Test: the script's cast must land on
      floors. 584 11/11, 593 3/3, 541 5/5, 559 10/10, 540 9/9, 516 30/31.
      543-546 load but only appear in lineless 65535 events, unchecked. 517
      and 519 load; their scene stayed dark when sampled, unconfirmed.
      **Rejected:** 725-740 = 83891 + id are 16 r_2t rooms of one town, but
      Leafallia, a library, Paradox and San d'Oria ask for them and the
      coordinates miss (735's stage is 780,20,0, the rooms -470,150), so
      that was coincidence. 542 (`opd_`) has an MZB but no drawable mesh and
      opening it replaces the scene with the load error. **A failed zone
      load strands a scene; every id in the table must be load-tested.**
      Open: 700-745 and 594 (138 scenes with 0; 700 and 701 are 65 of those:
      op 0x35, mostly no lines after, files bp_m/bp_d with no MZB, so
      possibly a blank stage). Zone id 0 (21) is a server variable.
      **Open, actors left over:** 0x34 deletes every actor in the game
      (ObjectDelete); we keep their poses, so one can stand in the wrong
      area (Monarch Linn 15 in 540).
      Scores now: 19,859 of 21,998 raise nothing; quest/mission 3,878 of
      4,545 (scripts roll random numbers, so runs differ by a few).
      WotG 53/132, Crystal War 282/395, CoP 234/279, Adoulin 95/192.
      Checked by eye: Metalworks 857, Xarcabard [S] 21, North Gustaberg [S]
      77, Nyzul Isle 306, Eastern Adoulin 1535, Western Adoulin 5019,
      Whitegate 504.
      **Open, by size:** gestures (1,321 scenes; WotG sta1-4, atp0/1, at00,
      eca0/1). 0xB6 looks/gear, 0x59, 0x73/0xC4 spells, 0x4C/0x4D doors,
      0x7A, 0x80/0x70/0x76 yields. Automaton and chocobo NPCs (267 notes)
      aren't drawn; 90 notes are ids LSB lacks. ~150 "missing actor" ids are
      garbage (Pso'Xja, Shrouded Maw), so some script misreads there.
      **Gestures and leftovers — 2026-11-07.** Leftover actors: on a real
      zone change (0x34/0x35, both ObjectDelete every actor) `poses` is
      cleared, so each is back at its post or unseen until placed again.
      The sweep now clears "shown, not placed" by `run.placed` (every actor
      ever placed), else zone changes inflate it. Race motion files (0x66,
      ReadTpcEventMotionRes): 70 numbers a table, seven races of ten (Hume
      m, Hume f, Elvaan m, Elvaan f, Taru, Mithra, Galka; found by which
      block each race's scripts load), at 32712 + n (n < 70, plus the old
      pair 32360 + 2n), 61171 + n (70-139), 87685 + n (140-209), 102029 + n
      (210-279); checked against every 0x66 in the game whose gesture it
      then plays. Each block's first file is the race's talk set (tlk0,
      thk0, pas0..), which scripts load in some earlier event, so every race
      actor (you too) starts with it (`talkSet`). Motion files given to an
      actor anywhere in the zone's scripts count, not only its own block
      (`motionFilesIn`, cached per zone). Emotes: 0x6E's value is low byte
      emote, high byte a variant (258 = emote 2); Tarutaru have only "Emote
      Set" (its first five files are the others' "Emote"); race 0 is a
      stand-in dressed as you. Actions of doors and markers are noted as
      "zone model action" (doors aren't animated). Gesture scenes 1,320 ->
      365; 90 more scenes ask for gestures no file in the game holds
      (dae3 for the Al Zahbi dancers, whose model has dan0-dan3: the game's
      own typo), scored as "game data" by the scratch health script against
      a scheduler index of every file. Seen by eye: Zazarg (Galka) thk1 and
      pas0 in Bastok Markets [S] 359, a Taru emote in Whitegate 2.
      Scores now: 20,464 of 21,998 raise nothing; quest/mission 4,089 of
      4,545. Left in gestures: "you" loading motions by a server variable
      (mab0, orz0, atp0: the number depends on your race), emote numbers
      past the known files (Taru 40+), model NPCs' missing tags.
      **Scene effects — 2026-11-07.** Two causes of "missing scheduler":
      (1) 0x45's file number has a fourth range the 2022 XiEvents notes
      lack: n >= 900 is file 30704 + n + 77797 (found by matching every
      0x45's scheduler names against the scheduler index; s000.. of
      Ru'Lude/Pso'Xja missions). (2) Zone scene actions (0x2D) name effect
      routines in the zone's own model file (Whitegate 1pb1 in
      t_gu/effe/1pba starts g0c1/g0b1; Promyvion sta1 starts pik1). The run
      reads the scene zone's model file for its schedulers (`zoneLibs`,
      clips skipped; the scene waits for it at start and on each zone
      change; 0x35 keeps the zone before's, noted "(earlier zone)" since
      the viewer shows one zone) and queues the name in
      `sceneEffects` (lib/triggeredEffects). TriggeredEffects runs it like
      the spell runner: delays in order, generators posted to childEvents
      at the origin (their placed position is added), calls joined, stops
      honoured; every routine of the name runs (Pso'Xja's kill spans two
      folders). TriggeredEffects now mounts during any cutscene, zone
      effects on or off (it only plays what is started). Only 0x2D/loader
      names use the zone file: a door's "open" is per door folder, and by
      name the first door in the zone would have played (tried; doors
      went 143 -> 109 falsely, reverted). Camera/fx scenes 389 -> 131;
      20,631 of 21,998 clean; quest/mission 4,148. **Why they first drew
      nothing (2026-11-09):** with post-processing on, the generator layer
      (GAMMA_BLEND_LAYER) is drawn only by GammaBlendPass, and PostStack
      enabled that pass only when zone effects were on; mounted for a
      cutscene, TriggeredEffects drew into a layer nothing rendered (40x
      brightness and depthTest off changed 0 pixels). generatorLayer now
      follows the mount rule (zone effects or a cutscene). Seen by eye:
      Whitegate 69 leaves a blue magic circle on the platform
      (t_gu/effe/1pba g0b1/g0c1, an Empty Vessel = BLU unlock); Pso'Xja 5
      (Three Paths) lights the Fenrir door crystal with rays (fnst). Census:
      window.__sceneFx (log, posted), __sceneEffects, __triggerCommands,
      __playTrigger; scratch abnow.sh/fxab.sh diff a shot with and
      without a folder's particle materials.
      Left: 0pop/4k23 (San d'Oria 30042/3, not in the loaded file),
      1pb1 in other zones (0x35 from Whitegate).
      **People — 2026-11-09.** (1) Chocobos (106 scenes: Chocobo Circuit,
      stables, [S] war birds): LandSandBoat's chocobo look puts the race
      (32-36) in "face"; build-npc-stations writes [race, 0, parts..] and
      bodyType maps 32-36 to the table's 12-16, so they go through the
      children's path (race file ROM/169/11 for skeleton and idle). Parts 1
      are barding (an armoured war bird). Seen in Chocobo Circuit 212. A
      dark grey patch under the tail is a dithered-alpha texture drawn solid
      (modelBuild's rule for every model); compare with the game. (2)
      "automaton" looks are model numbers (Al Zahbi 8: Mamool Ja standards).
      Both also join npc-stations.json, so town chocobos show with Scene ->
      NPCs. (3) The loaders (0x45 etc.) read their actor after moving pc,
      i.e. from the next instruction: values like 0xf0801552 ("52 15 80 f0",
      a Stop action) noted as missing actors, and those schedulers' motions
      went nowhere. The sweep now notes "odd actor operand" (op @ offset) for
      any actor operand that isn't 0x01zzziii or 0x7FFFFFxx: 4 left. People
      scenes 370 -> 160; 20,788 of 21,998 clean; quest/mission 4,216. Left:
      73 shown, never placed (e.g. the [S] zones' event 260 pairs, shown by
      their own 0x22 and placed by nothing in the files: the server's), 76
      with actors LandSandBoat doesn't list (no look to draw).
      **Stops — 2026-11-09.** (1) Deadlock: one script runs per actor, and
      a script waiting on another (0x28/0x29) kept its actor's turn; zone
      scenes ask the zone block's own event (the player's 0x7FFFFFF0 maps to
      it, Riverne B01 32001 asks 51) and waited for a script that could
      never run (115 scenes). A thread waiting on a thread now gives up the
      turn. (2) 0xC4 is 12 bytes, not XiEvents' 11: it runs 0x73's helper
      with param 1 (ExecPointer += 11 + 1); its last byte (7F) was read as
      "wait for the choice" and scripts drifted off their ends (Misareaux
      17). The Events panel's reader shares the table. (3) A whole last
      instruction then the code's end is End (zero padding follows). The
      sweep now notes "ran off after" (op, offset, actor) when a script
      leaves its code. Stops 253 -> 90; 20,920 of 22,002 clean (4 scenes
      readable now); quest/mission 4,231. Two scenes ended before only
      because a misread script crashed (La Theine 102:225,
      Castle Zvahl Keep 162:125: now they loop on timers). Left: 35 "server loop" (the
      script polls for the server's answer), timer loops.
      **Doors — 2026-11-09 (Ryan chose: hide while open).** A door actor
      links to its zone model by a 4-character id: MZB record +0x34 holds it
      (Castle Zvahl Keep door2 at -18.75,0,70 has "_4i5"), the same as
      LandSandBoat's door script name and door_id (896087135 = 0x3569345F,
      "_4i5" little-endian). Record +0x38..+0x40 hold 10, 100, 1000
      (floats), then 1 and two small ids (0x84, 0x85): meaning unknown.
      0x4C/0x4D only set the door entity's status to 8 (open) / 9 (close);
      the engine moves it, and how (swing, slide, rise) is not in anything
      decoded so far. "open"/"clos" (55 scenes) are those motions; the
      rest of the "zone model action" notes (tlk0, dead, hap0..) are
      gestures asked of invisible-marker actors the server dresses.
      Built: MzbParser reads the id (an underscore and three printable
      bytes) onto each placement; npc-marks.json carries each door's id
      (6th element, from door_id; 3,601 doors); the run keeps `openDoors`
      (0x4C/0x4D on the event's own actor, or an "open"/"clos" action on a
      door; cleared on a zone change and at the end), and ZoneViewer sets
      those placements' instance matrices to zero scale until closed.
      Seen: Meeting of the Minds (Eastern Adoulin 1500, in scene area 584)
      opens _gi2, the council chamber's double door, and the council walks
      in through the open doorway. Door scenes 149 -> 118 (the rest are the
      stand-ins' gestures). Real motion: still unknown.
      **Names — 2026-11-09.** Of 428 unnamed speakers (249 scenes), 379
      are LandSandBoat "blank" invisible markers (model 52) the server
      dresses and names: nothing to recover. The rest are cutscene-only NPCs
      the game's name list leaves out (Beaucedine [S] Cait Sith, Rosulatia,
      Kupofried): resources/npc-names-lsb.json (build-npc-stations, 8,009
      names) is the fallback in CutsceneRun.name(). Name scenes 249 -> 229;
      20,933 of 22,002 clean; quest/mission 4,236. Zones (137): unchanged
      since the 2026-11-06 notes above (701 41 scenes, 735 24, 700 23, 0 20,
      737 11).
      **Race gestures — 2026-11-09.** "You" (and NPCs dressed as a race)
      load motions with 0x66 by a number the server sets, so mab0, atp0,
      orz0, run0.. were missing. They are in the race's own block of the
      four tables (mab0: 87825 + block x 10; atp0: 61241 + block x 10). A
      race actor's action missing from its loaded files is now searched in
      its race block's 40 files (32712, 61241, 87825, 102239 + block x 10 +
      0..9), read one at a time until one has the tag (raceMotionLib, cached
      per block and tag; cleared with the file cache). Gesture scenes
      366 -> 214; 21,018 of 22,002 clean; quest/mission 4,268. Seen:
      Batallia Downs [S] 701, you play atp1 under the Cavernous Maw (small
      in frame: found and playing, pose not judged).
      **Scene effects left (134 scenes), 2026-11-09:** 1pb1 22 (Whitegate's,
      played after 0x35 into another zone: noted "(earlier zone)"); 0pop
      and 4k23 20 each (the mog tablet scene 30042/3 in every town: after
      0x34 to zone 735, the scene's actor is an LSB model-52 stand-in the
      server dresses; 0pop lives in NPC model files 100018/100019, iro_/npc_
      folders, so it's the dressed model's own effect); then 1-7 scenes
      each. Nothing left here that the files alone can fix in bulk.
      **A clean sweep row is not a correct-looking scene:** check by eye.
    - **Town interiors — added 2026-10-28** (found through stage 2: scenes
      in shops were black). Shop and house insides are separate files the
      game opens as you walk in (0x75 = XiZone::OpenIndoor(100 + n)). Each
      is zone geometry named r_<n><town> in zone coordinates. `lib/zoneRooms.ts`:
      a file-id table per town (scan of the install for MZB files named
      r_*, each group matched to the zone whose NPC posts fall in its rooms:
      every group matched one zone; Selbina's rooms are named r_1s like
      Southern San d'Oria's, hence ids not names). App.loadZone merges them
      (placed meshes only, indices shifted; rooms' lamps/lights not
      merged) and drops the outdoor `room*` stand-ins (room_a.. black boxes
      in Bastok Markets, room01.. Mines, room-hanyou Mhaura), which
      otherwise cut black shapes across the rooms. Bastok Markets: 14
      rooms, 2,280 -> 3,885 placements, loads in ~2 s. `?norooms=1` skips
      them to compare. **Known:** rooms that reach past the outdoor walls
      show from outside (a wooden room under Southern San d'Oria's south
      wall); the game draws a room only while you're in it. Next: per-room
      visibility by camera position (rooms are batched with the zone now).
- **Camera path — built 2026-10-26.** Panel → **Camera path** (closed by
  default). `lib/cameraPath.ts` (store, views, curve), `CameraPathPlayer`
  (in the zone Canvas: flies the camera, records), `CameraPathPanel`.
  - A view is camera position + quaternion + seconds to the next. Position
    and rotation both follow a centripetal Catmull-Rom through the views
    (quaternions aligned to one hemisphere, then renormalised); first leg
    eases in, last eases out. Checked in Bastok Markets: passes view 2 at
    exactly 2.0 s, settles on view 3 at 4.0 s.
  - While playing, ZoneViewer renders no camera controls; stopping bumps
    `handover`, which re-keys SmartOrbitControls (it re-aims at what the
    camera faces, so no jump) and FlyCamera (`keepPose`: no reset to the
    default view). Walk mode returns to the body. `hasCameraOverride`
    (campos/yaw) only applies before the first handover.
  - Record video: `canvas.captureStream(60)` → MediaRecorder (VP9 WebM,
    16 Mbit/s), saved via `window:saveFile`. The 3D view only, no panels.
    A 4 s Bastok flight: 2.9 MB, EBML header.
  - Views persist per zone in localStorage `ffxi-explorer.cameraPath.<zoneId>`
    (per-computer convenience). Test cleanup must remove these keys too.
  - Census: `__cameraPath` {goTo, play, stop, captureView, state, camera};
    `__testVideo = 1` keeps a recording in memory (`__lastVideo`) instead of
    opening the save dialog.
  - **Not yet:** looking at a fixed point while moving, per-view easing, a
    timeline scrubber, NPCs/monsters moving in sync with a recording (they
    already animate live), exporting the path.

- **Zone sounds — built 2026-10-24.** Panel → **Sound** (was Music) →
  *Zone sounds* (off by default, like the music) and *Sound volume*
  (`MusicSettings.sounds` / `soundsVolume`; `?sounds=1` turns it on).
  - **The data** (format from xim: PGS LinkedDataType.Audio, PI
    AudioRangeSetup / PathReferenceSetup, PathSection, AudioEmitter):
    a generator with linked type **0x3D** plays the sound pointer its model
    field names (looked up in its folder and parents, then anywhere in the
    zone). Initializer **0x4C**: far, near (floats). Life 0: loops; otherwise
    one play per emission, `every` frames apart, one at a time. Initializer
    **0x6B**: a path name at the record's start (not after a word, unlike the
    child links) — block **0x4A** "RAB": offsets at +16 (points: count, 3
    words, then xyz + radius + 4 words each) and +20 (segments: count, 3
    words, then two u24 indices). Heard from the path's nearest point.
  - **Parsed** into `ParsedZone.ambient` (`ZoneSound`, GeneratorParser
    `parseSoundSpawn`, ZoneFile `parsePath`).
  - **Played** by `lib/ambientSounds.ts` through footstepSounds' decoder and
    AudioContext: the 24 loudest in range, linear fade near → far (no range:
    25), gains gliding 0.15 s, loops from the header's loop point (every loop
    measured has a lead-in, 0.05-7.3 s; `loopEnd` must be set or Web Audio
    ignores `loopStart`). Exact duplicate generators (same sound and spot)
    play once. ZoneViewer `AmbientSoundPlayer` re-levels 10x a second; the
    listener is the orbit target, else the camera.
  - **Measured** (`?census=1` → `__amb`, `__loadSound`): West Ronfaure 212
    (8 waterfall loops, se2024, far 30; the rest bird and insect one-shots,
    far 10-20), La Theine 190, Bastok Markets 12 loops (3 on canal paths: full
    at both ends of a 370-unit path, 0.8 between, silent away). Every ambient
    sound in 11 zones decodes (codec 0 and 1; no ATRAC3 met).
  - **Left out:** auto-run only, no weather folders. Weather-folder sounds
    are rare (Lower Jeuno's `weat/*/kamo` gulls, triggered); rain and wind
    are not in the zone files. Not done: the volume keyframe (updater 0x43),
    stereo panning.

- **Zone music — PLAYING IN THE APP as of 2026-08-10.** Panel → **Music** →
  *Zone music* (off by default) plus a volume slider and a line of status.
  `lib/bgw.ts` decodes, `lib/zoneMusic.ts` resolves and plays, `App.tsx` starts
  a track per zone. `?music=1` enables it at startup for harnesses, and every
  status change logs as `[MUSIC]`.

  Verified in the built app, not just compiled:

  | Zone | Result |
  |---|---|
  | West Ronfaure (100) | track 109, playing, 263.1s, looping |
  | Misareaux Coast (25) | track 230, playing, 232.6s, looping |
  | Riverne - Site #A01 (30) | silent — correct, the zone has no ambient track |
  | Aht Urhgan Whitegate (50) | `unsupported`, codec 3 — degrades, does not error |

  **84 zones play, 64 are codec 3 and stay silent**, the rest have no track at
  all. The status line says which of those three a quiet zone is, because they
  look identical otherwise.

  Details worth keeping: volume rides the gain node so dragging the slider does
  not restart the track; loading is generation-guarded because a zone switch can
  outrun a 23M-sample decode; music is deliberately **not** in `SceneSettings`,
  since presets apply over `DEFAULT_SCENE` and clicking a preset would otherwise
  stop the music as a side effect.

  The remaining note below is the research that got here.

- **Zone music research.** Ryan's request, 2026-08-09. **The mapping is solved;
  ATRAC3 is not.**

  The music is **not** in the ROM DAT archives — it is ordinary files at
  `<install>/sound<N>/win/music/data/musicNNN.bgw`, **223 of them** spread over
  `sound`, `sound2`…`sound9`, plus `mov/music999.bgw` (80 MB, the opening
  movie). They open with the ASCII magic `BGMStream`. The ~11,800 `.spw`
  alongside them are sound effects, not music. Electron reads them through the
  existing `ffxi:readDat` IPC, which takes a root and a relative path and does
  not care that the file is not a DAT.

  **`resources/zone-music.json`** now maps zone id → `{day, night, solo, multi}`,
  built by `scripts/build-zone-music.cjs` from LandSandBoat's
  `zone_settings.sql` (fetched from GitHub, not vendored — same arrangement as
  the item names). Its columns are `music_day` / `music_night` for ambient and
  `battlesolo` / `battlemulti` for combat; **0 means silent and is not an
  error**.

  Three independent checks say the mapping is right: 283 of our 298 zone ids
  carry a name matching LandSandBoat's exactly (the 15 that differ are rows
  where our CSV has no name); **every** music id referenced by any zone resolves
  to a real file, 0 missing; and each BGW stores its own track number at offset
  **0x14** (`0x17` in music023, `0x65` in music101), so the file self-identifies.

  What the 223 files are, by role:

  | Role | Count |
  |---|---|
  | Ambient (zone) only | 42 |
  | Battle only | 23 |
  | Both ambient and battle | 32 |
  | **Referenced by no zone at all** | **126** |

  That last row is the menus, cutscenes, mog house, events and the movie —
  Ryan's point that much of the music is not zone music, quantified. Of the 298
  zones the viewer lists, **148 have an ambient track and 151 are silent**;
  Riverne - Site #A01 is one of the silent ones, carrying battle music only.
  Only **74 distinct** ambient tracks cover those 148 zones.

  Two cautions for whoever writes the loader:

  - **`musicNNN` is not unique across directories.** `music068` exists in both
    `sound` and `sound9`, `music181` in both `sound2` and `sound5`. The sound
    dirs overlay like the ROM dirs, so pick deliberately rather than taking the
    first hit; the resource stores numbers, not paths, so the app resolves them.
  - **`music_day` and `music_night` are never different in this dump.** Every
    zone with music has the same id in both. That is a property of
    LandSandBoat's data, not proof the game never varies music by time of day.
    Do not build a day/night crossfade on the strength of it.

  **The container format is solved for 143 of 222 files.**
  `scripts/bgw-decode.cjs` decodes a BGW to WAV, and `--survey` reports the
  codec census. Layout, following vgmstream's `meta/bgw.c`:

  | Offset | Field |
  |---|---|
  | 0x00 | `"BGMStream"` |
  | 0x0C | **codec** — `0` PS-ADPCM, `3` ATRAC3 (encrypted) |
  | 0x10 | file size (matches disk; cheap integrity check) |
  | 0x14 | track id |
  | 0x18 | block size = frames per channel |
  | 0x1C | loop start in frames, `<= 0` for none |
  | 0x20 | sample rate, obfuscated: `(u32@0x20 + u32@0x24) & 0x7FFFFFFF` |
  | 0x28 | data offset — `0x30` in every real file |
  | 0x2E / 0x2F | channels / block align (= samples per frame) |

  **Codec 0 (PS-ADPCM) — done. 143 files, 43 of the 74 ambient zone tracks.**
  Frames are `blockAlign / 2 + 1` bytes: **one** header byte (filter index in
  the high nibble, shift in the low), then nibbles, two samples per byte, low
  nibble first. This is *not* standard 16-byte PS-ADPCM — there is no flag byte
  and the frame size varies per file (4, 8, 16, 32, 64, 128 all seen). Channels
  interleave one frame at a time.

  **The one trap, and it decodes cleanly while being wrong.** vgmstream's
  *standard* `decode_psx` sets `shift_factor = 20 - shift_factor`;
  `decode_psx_configurable` has no such line and uses the shift directly.
  Borrowing it produces perfectly clean, correctly-shaped audio at roughly a
  twelfth of the right amplitude — peak 2603 of 32767 instead of 31260. Nothing
  errors. **Always check peak and RMS**, not just that a decode ran.

  Verified across five tracks: peaks 30953–31740 against a 32767 ceiling, no
  clipping, durations 111–302s, crest factor about 7.5 (noise sits near 3).
  Track 23 uses blockAlign 128 where the others use 16, so the variable frame
  size is exercised.

  **Codec 3 (ATRAC3) — DONE, 2026-08-10.** `src/renderer/src/lib/atrac3.ts` is a
  full port of FFmpeg's `atrac3.c` + `atrac.c`: bitstream reader, canonical
  Huffman from lengths (symbol offset **-31**), tonal components, gain
  compensation, a 512-point IMDCT and the 3-band QMF. All 74 ambient tracks now
  play; nothing is left silent for codec reasons.

  **Validated bit-exactly, not by ear.** `scripts/at3-oracle.cjs` decrypts, wraps
  the stream as a RIFF `.at3` and decodes it with a real ffmpeg;
  `scripts/atrac3.cjs` is the same algorithm as the shipped port with a
  `--selftest`. Against ffmpeg over music178, music051 and music147 the port
  agrees at **106-107 dB SNR with a maximum difference of 1 LSB**. ffmpeg is a
  development tool only — not shipped, not a dependency.

  Two traps, both of which produce plausible output rather than an error:

  - **The IMDCT sign.** FFmpeg's `AV_TX_FLOAT_MDCT` inverse carries the opposite
    sign from the textbook IMDCT, so `MDCT_SCALE` is **negative**. Uncorrected,
    the decode measured -6.0 dB SNR against the reference while having an
    identical RMS — the diff was exactly 2x the signal, which is the signature
    of a pure inversion. The internal selftest compares fast against direct and
    cannot see this; only the external oracle can.
  - **The DCT-IV.** The first attempt used half-remembered twiddles and scored
    3e-3 relative error — small enough to sound almost right. Replaced with a
    derivation that folds the half-bin shift into the input and uses one
    2N-point FFT, which now matches the direct transform to 5e-14.

  Coding mode is **0 (SINGLE), not joint stereo** — ffmpeg rejects mode 1 on
  these files with "JS mono Sound Unit id != 3" — so matrixing and channel
  weighting are absent by construction. Decode costs about 2.7s for a
  four-minute track.

  The historical note follows.

  **Codec 3 (ATRAC3) — was not done. 79 files, 31 of the 74 ambient tracks.** The
  *encryption is trivial*: XOR each byte with `key[(offset + i) % keySize]`,
  where the key is the file's own first `frameSize * channels` bytes with the
  first 4 bytes of each channel's frame XORed by `0xA0024E9F`
  (vgmstream `meta/bgw_streamfile.h`, credited to Moogle Toolbox). The hard part
  is ATRAC3 itself — a Sony MDCT codec with no browser support. Options are
  bundling FFmpeg (adds tens of MB and an LGPL question to an 80 MB app), an
  ATRAC3 decoder in WASM, or leaving those 31 zones silent. **This is a real
  decision, not a small task.**

- **Path-traced stills.** `three-gpu-pathtracer` renders progressively in WebGL —
  far too slow to fly around in, but viable as a "render high-quality still"
  button. Progressive accumulation keeps each GPU submission small, so the
  failure mode on weak hardware is slowness, not a crash; guard against WebGL
  context loss and fall back.
- **Screen-space reflections.** Not in `@react-three/postprocessing` (checked the
  exports); needs another dependency or a custom pass.
- **Volumetric light shafts.** `GodRays` is available and would suit the low-sun
  presets.
- **Lit fog.** three's fog is a flat colour blend with no concept of light;
  making point lights illuminate it means raymarched volumetrics, not a setting.
- **Contact-hardening shadows (PCSS).** Attempted and reverted: drei's
  `SoftShadows` swaps the global shadow shader chunk and collides with the custom
  shader patches, making all zone geometry vanish. Scoping the program cache key
  per shadow variant did not fix it. Needs the patching reworked.
- **Saving placed point lights per zone.** They are lost on zone switch and exit.

---

## 7. Working agreement that mattered

The user is a designer who leans on Claude for code, has played FFXI for years,
and is an excellent source of ground truth — several root causes came directly
from their observations (the two ground textures sliding in opposite directions;
the pond being in a different place than assumed; shadows existing in-game that
"baked lighting" could not explain).

What worked:
- **Measure, then change.** Every durable fix came from instrumentation. Every
  regression came from acting on a plausible theory without checking.
- **Ask for an Inspect screenshot** when something looks wrong in a specific
  place. It is faster than any amount of code reading.
- **Verify with a screenshot before claiming success**, and say plainly when
  something was not fixed.
- **Record failed approaches in the code**, with their measurements. This file
  and those comments exist because the same wrong ideas kept resurfacing.
