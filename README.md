**Work in progress** — the rough edges as of 0.1.14:

**Water (beta)** - Scene → Generator water draws the game's own water, waves and foam. Most zones match the game; Foret de Hennetiel's sea and rivers do not yet. It is off by default.

**Zone effects (beta)** - The game's lamps, fires, smoke and glows play, and in Dynamic lighting the nearest lamps cast shadows. In Walk mode your footsteps kick up the game's own dust, splashes and footprints, with its footstep sounds for your race and footwear. Door shimmers, Uleguerand's ice doors, La Theine's rainbow and the other effects the game places for its events play on demand (Scene → Triggered effects); effects an event puts on a character, like hit sparks, do not.

**Weather** - Zone weather draws the game's skies, clouds, rain, snow, fog and lighting. The moon shows its phase (today's in Vana'diel, or any you pick) and the pole star rises at night. Lufaise's thunderstorms throw their lightning strikes. Light snow is still very faint.

**Transparency** - A few plants, walls and ground textures still do not blend exactly as they do in game.

**Unknown textures** - Some zones have models/textures/effects hidden in out-of-bounds areas.

**Spells and skills** - Weapons, instruments and handbells are not drawn in hand, beams do not tilt up or down, and which avatar uses which Blood Pact is up to you to pick.

**NPCs and monsters** - Positions come from the LandSandBoat project, so they follow its data rather than today's retail game. Monsters wander their spawn areas rather than the set routes some walk in game, and notorious monsters are not shown. Planar Rifts and Ethereal Junctions draw a dark square pool under their swirl.

**Export** - glTF files have been checked by reading them back, not yet in Blender itself. Zone exports leave out the sky, weather, water and effects, and two-bone joints on models use the standard glTF approximation.

**Cutscenes** - In a sweep of every scene, about 21,000 of the game's 22,000 cutscenes play through without a problem the player can detect, but that is not the same as looking right: check by eye. Characters the game's server dresses when a scene starts are not shown, a few scenes wait for answers only the server gives, doors vanish while open rather than swinging, and some gestures are still missing.

**Model viewer** - Some names in the model list (it comes from a community catalogue) may still be wrong, a few models draw untextured, and motions without a known name show the game's code for them.


# FFXI Explorer

A standalone desktop viewer for **Final Fantasy XI**'s zones and models. Explore the game's areas via orbiting, flying, and walking
complete with full collision data. FFXI Explorer includes faithful lighting and shading faithful to the game's actual graphics, along with modern lighting, shading, and post processing features that you can use to customize and enhance your exploration of Vana'diel.

Everything is read straight out of your own local FFXI installation. Nothing is
uploaded, and no server or account is involved. The only network request it ever
makes is an optional check for a newer version — see [Updates](#updates).

![Version](https://img.shields.io/badge/version-0.1.14-blue) ![Platform](https://img.shields.io/badge/platform-Windows-lightgrey)

---

## What's in it

**Zone viewer** — all 285 zones, from West Ronfaure to Reisenjima, each labelled
with the expansion it shipped with. Orbit, fly, or **walk** them in first or
third person, standing on FFXI's own collision mesh.

**Lighting** — *Original* reproduces the 2002 look faithfully (baked vertex
colours, plus the game's own fixed-function sun). *Dynamic* lights the same
geometry using the per-vertex normals in the DAT files, with real shadows,
hand-placed point lights and image-based sky lighting.

**Post-processing** — ambient occlusion, bloom, SMAA, depth of field, colour
grading, vignette, and a choice of tone-mapping curves.

**Model viewer** — 2,467 NPC, monster and object models with their animations,
plus a character builder that assembles a player character from a race skeleton
and eight equipment slots, with real item names. Scrub any motion frame by
frame, and show the skeleton over the model. The character you build is the
one you walk zones as.

**Export glTF** — the model on screen (a monster, an NPC, an object or your
character) saved as a single .glb file for Blender and other 3D tools: rigged
to its own skeleton, with every motion it has as a named animation (Idle,
Walk, Attack 1 ..) and its textures inside. Zones export too (the button by
Screenshot): every building, wall, tree and patch of ground in its place, with
its textures and the game's baked lighting; the sky, weather, water and
effects stay behind. It is Square Enix's artwork from your own game, for your
own use.

**Zone music** — the game's own BGW tracks, decoded in-app. Both codecs play:
PS-ADPCM, and ATRAC3 via a from-source decoder validated against ffmpeg.

**Sounds** — every music track and sound effect in your install, in
**Models → Sounds**: tracks are named by the zones that play them, with a
waveform to click through, looping as in game. **Export** any of them as WAV,
FLAC (lossless, about half the size) or Ogg Opus (small); music can be saved
the usual way game music is ripped, the loop twice and then a fade-out.

**Cutscenes** — in **Models → Cutscenes**: **Movies** plays the game's
pre-rendered opening movie with its soundtrack, seekable to any frame.
**Events** reads every zone's scripts: each NPC's conversations and the zone's
own cutscenes, step by step, with who says what, the choices you're offered and
where each answer leads, waits, music, camera shots and actor actions.
**Play in zone** runs an event in its zone: the message windows (in your
chosen window style), your choices, the waits, and the game's own camera shots
and fades. The characters take their places, turn and walk as the scene says, you
included (in the character you built), and flashbacks go where they happen, in
their sepia tone. They talk (their mouths move as they speak, and everyone blinks), think, gesture
and bow with the game's own motions,
and the scene's music plays. The scene's own effects play (the Fenrir crystal's rays,
a Blue Mage's magic circle), doors open, and chocobos and Mamool Ja standards
take part. Quest and mission scenes carry their names
(5,541 of them, e.g. "Puppetmaster Blues · Aht Urhgan quest"), and **Only quest
and mission scenes** narrows a zone's list to them. The game's files only number
their scenes; the names come from LandSandBoat's server scripts.

**Town interiors** — the inside of the towns' shops and houses, which the game
keeps in files of their own, load with the town, so you can walk into Gwill's
shop or Malene's bedroom.

**Zone sounds** — the sounds each zone places itself: waterfalls, rivers and
canals, fountains, birds, insects, machinery. Each carries only as far as the
game lets it, so you hear what is around the point you orbit, or around you
as you walk or fly (**Sound → Zone sounds**, off by default).

**Spells and skills** — in **Models → Effects**, pick any of 900-odd spells,
or your character's weapon skills, job abilities and dances, and your
character uses it on a monster of your choice: the casting motions and circles,
the release, the effect itself and its sounds, all played from the game's own
effect files and scripts. Or turn it round: a monster uses one of its own
moves on your character, or a pet — Carbuncle, Ifrit, a wyvern, an automaton —
uses one of its abilities. (Instruments, handbells and weapons are not
drawn in hand yet.)

**NPCs** — the townsfolk at their posts: merchants behind their counters,
guards at the gates, stable hands and chocobos, each in their own clothes,
facing the way they do in game and idling (**Scene → NPCs**, off by default).
The game files never say where NPCs stand, so their places come from the
LandSandBoat project; their looks and names come from your install. Point at
one to see its name. With **Zone effects** on, NPCs carry their own effects
too: Home Point crystals, Survival Guides, gathering points' sparkles,
Waypoints and Planar Rifts.

**Monsters** — the zone's ordinary monsters wander where they live: each
appears in its own spawn area, stands a while, then ambles somewhere else in
it, on the ground. Only those out at the time of day show, so West
Ronfaure's rabbits give way to bats in the evening. Point at one for its name
(**Scene → Monsters**, off by default). Just to look at: nothing fights.
Notorious monsters, and those that appear only on events, weather or scripts,
are left out.

**Map view** — a top-down orthographic capture with no perspective distortion,
for shaping a zone into a map.

**Camera paths** — save views along a route and the camera flies through them,
sweeping smoothly from one to the next, once or on a loop; **Record video**
saves the flythrough as a WebM video of the 3D view (**Scene → Camera path**).
Views are remembered for each zone.

**Area maps** — the game's own parchment maps, in **Models → Maps**. 191 zones
have them, dungeons a page per floor, and any of them can be saved as a PNG.

**Map maker** — **Draw** a plan of any zone from the ground you can walk on,
lined up square for square with the game's own map page, in clean, parchment,
textured or outline looks, with the zone's exits marked. Add your own labels,
markers, routes and walls, export them to share, and save the page as a PNG.
**Map** (or **M**) in the 3D view shows the zone's map in the corner with an
arrow where you are, walking or flying.

**Zone weather** — the game's own skies, sun, moon, stars, clouds, rain, snow,
fog and time-of-day lighting, in any of a zone's weathers, read from its
environment data. Desert heat and fires bend the air behind them.

**Zone effects** — every zone's ambient effects: lamp and torch flames, fires,
smoke, sparkles, waterfall spray, light pools and lit windows, and the light the
game's lamps throw on the walls and floors around them.

**Generator water** — the game's own seas, rivers, ponds and fountains, with
their scrolling waves, foam and time-of-day colours.

**UI looks** — the app can wear the game's own menus: any of FFXI's eight
window styles, with its frames, menu font, capsule buttons, scroll bars and
pointing hand, all read from your installation. Or *Modern*, a sharp dark-and-gold
style. Chosen on first launch; changed any time under **Interface**.

---

## Installing

Grab a build from [Releases](../../releases):

| File | What it is |
|---|---|
| `FFXI-Explorer-<version>-setup.exe` | Installer. Lets you pick a location, adds a Start-menu entry, uninstalls cleanly |
| `FFXI-Explorer-<version>-portable.exe` | Single file, nothing installed. Just run it |

**Windows will warn you.** The build is unsigned — a code-signing certificate
costs a few hundred dollars a year — so SmartScreen shows "Windows protected
your PC". Click **More info → Run anyway**. If you would rather not, the
build-from-source instructions below produce the same application.

Windows x64 only.

### Finding your game

On first launch it locates your FFXI installation automatically from the
PlayOnline registry keys and the usual install paths. If it can't find one, it
asks you to pick the folder — the one containing `ROM`, `ROM2`–`ROM9` and
`VTABLE.DAT`. Your choice is remembered.

An installation inside `C:\Program Files (x86)` is completely fine. That path is
blocked in browsers by the File System Access sandbox, which is exactly why this
is a desktop application: it reads the files directly.

---

## Using it

### Cameras

**Orbit** drags to rotate, scrolls to zoom. **Fly** captures the mouse on click:
`WASD` to move, `E`/`Space` up, `Q`/`Shift` down, scroll to change speed, `Esc`
to release. **Walk** puts you on the ground where the camera was looking: `WASD`
to walk, `Shift` to run, `Esc` to release. Walk mode has step-up, slope limits,
wall sliding and a noclip toggle, and can follow you in third person, where your
character idles, walks and runs with its race's own animations.

### Lighting modes

*Original* reproduces the look from 2002. *Dynamic* replaces it with real lights, and the
**Keep baked shading** slider decides how much of the original art survives
underneath: at 1.0 the old shadows multiply against the new ones and everything
reads twice as dark, at 0 you get pure dynamic light and lose some character.
Around 0.25–0.4 is usually the balance.

Six presets cover the common looks: Original (2002), Midday Sun, Golden Hour,
Moonlit Night, Overcast and Clay Render.

### Point lights

The game's own lamps light the world when **Zone effects** is on; in Dynamic
mode the nearest of them become real lights (**Lamp lights** sets how many).
Extra lights can be placed by hand: open **Point lights → Place a light**, then
click a surface. Each light has colour, intensity, range, falloff and a flicker amount;
the **headlamp** is a light attached to the camera, which is the quickest way to
explore a dark interior. Lights are lost when you change zone.

### Presentation

The floating buttons at the top right of the view cover **Hide panels** (`F10`),
**Fullscreen** (`F11`) and **Screenshot** (`F12`), which saves a PNG of the 3D
view at window resolution with no UI in the frame. **Inspect** reports what a
clicked surface actually is — texture, material, blend flags, UV range.

Every setting has an ⓘ beside it explaining what it does.

### Graphics card

On a laptop with both built-in and dedicated graphics, the app draws with the
dedicated card by default. **Interface → Graphics card** switches to the
built-in chip to save battery, and shows which one is in use. The change
applies the next time the app opens; a **Restart now** button does that for
you.

**Interface → Render resolution** draws the 3D view at a share of your
screen's resolution and scales it up: on built-in graphics, 67% nearly doubles
the frame rate for a softer picture. **Post-processing → AO quality → Fast**
lightens the most demanding effect. If the app finds only built-in graphics,
it offers to set both for you, once.

**Interface → Frame rate limit** caps drawing at 30, 60 or 120 frames a
second, to save battery and heat.

---

## Updates

A couple of seconds after launch, the app asks GitHub for the latest release
number. If it is newer than the version you are running, a popup offers to
download it: an installed copy downloads the installer and runs it, a portable
copy downloads the new exe and opens its folder, since a running portable
executable cannot replace itself.

That request is the only thing this app ever sends over the network. It carries
no information about you, your machine or your game — it asks for a version
number and nothing else — and a failed check is silent rather than an error box.
Turn it off in **Scene panel → Updates → Check on startup**, which also holds a
**Check now** button and the version you are running.

---

## Building from source

Requires Node.js 20+ and a Windows machine for the packaging step.

```bash
npm install
npx electron-vite dev                             # run against the dev server
npx electron-vite build                           # compile main, preload, renderer
npx electron-builder --win --config electron-builder.yml   # installers into release/
```

**Producing a release build with the icon** takes three steps rather than one,
because embedding an icon needs `signAndEditExecutable`, and turning that on
makes electron-builder unpack a bundle containing macOS symlinks that Windows
will not create without elevated privileges:

```bash
npx electron-vite build
npx electron-builder --win dir --config electron-builder.yml
node scripts/set-icon.cjs                          # stamps build/icon.ico via rcedit
npx electron-builder --prepackaged release/win-unpacked --win portable nsis --config electron-builder.yml
```

`scripts/make-icon.cjs <source.png>` regenerates `build/icon.ico` if the artwork
changes.

The renderer can be deep-linked for testing:
`index.html?zone=<id>&preset=<index>`, and most settings can be overridden by
query parameter (`scene_cameraMode=walk`, `light_mode=lit`, `scene_anisotropy=8`).
`scripts/` holds the verification harnesses.

---

## Credits

The DAT parsing originates from
[Vanalytics](https://github.com/Soverance/Vanalytics) by Soverance (MIT), which
builds on FFXI community reverse-engineering — notably
[GalkaReeve's mapViewer](https://github.com/GalkaReeve) for the zone geometry,
mesh and animation block structures, and
[LandSandBoat](https://github.com/LandSandBoat/server) for the zone, item and
music tables. The ATRAC3 decoder is ported from FFmpeg, and the MZB collision
layout was worked out against LandSandBoat's NavMesh Builder.

## Licence

MIT, except the ATRAC3 decoder ported from FFmpeg, which stays LGPL-2.1-or-later.
See [LICENSE](LICENSE) and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

FINAL FANTASY XI is a registered trademark of Square Enix Holdings Co., Ltd.
This project is not affiliated with or endorsed by Square Enix, and distributes
no game assets — it reads the files you already own, locally.
