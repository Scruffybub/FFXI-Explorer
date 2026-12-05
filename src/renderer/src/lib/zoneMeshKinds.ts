/**
 * What a zone mesh is, by its texture name: weather and sky geometry, water.
 * Moved out of ZoneViewer (2026-12-03) so the map maker's textured style
 * leaves out the same sky domes and weather sheets the 3D view does.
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
export function weatherStateOf(prefab: { textureName?: string }): string {
  return (prefab.textureName ?? '').slice(0, 8).trim().toLowerCase()
}

const WATER_NAME_RE =
  /water|wtr|sea_|umi_|wave|aqua|suimen|mizu|_ike|kawa|taki|falls/i

export function isWaterMesh(prefab: { textureName?: string; blending: number }): boolean {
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
export function isSkyWeatherMesh(prefab: { textureName?: string }): boolean {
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
