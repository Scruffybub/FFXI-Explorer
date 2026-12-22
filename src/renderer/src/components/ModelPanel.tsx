import { Label } from './Info'
import { motionsOf } from '../lib/motions'
import type { ModelSettings, ToneMappingMode } from '../lib/settings'
import type { ParsedAnimation } from '../lib/ffxi-dat'

/**
 * The model viewer's right-hand panel: playback and studio lighting.
 *
 * Mirrors the zone panel's layout and controls so the two feel like one app,
 * but carries only settings that mean something for a single model on a
 * backdrop.
 */

const TONE_OPTIONS: { value: ToneMappingMode; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'linear', label: 'Linear' },
  { value: 'reinhard', label: 'Reinhard' },
  { value: 'cineon', label: 'Cineon' },
  { value: 'aces', label: 'ACES Filmic' },
  { value: 'agx', label: 'AgX' },
  { value: 'neutral', label: 'Neutral' },
]

function Slider({
  label, value, min, max, step, onChange, info, format,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  onChange: (v: number) => void
  info?: string
  /** The readout; two decimals when not given. */
  format?: (v: number) => string
}) {
  return (
    <label className="control">
      <span className="control-row">
        <Label text={label} info={info} />
        <span className="value">{format ? format(value) : value.toFixed(2)}</span>
      </span>
      <input
        type="range" min={min} max={max} step={step} value={value}
        onChange={e => onChange(Number(e.target.value))}
      />
    </label>
  )
}

export default function ModelPanel({
  settings, onChange,
  animations, motion, onMotionChange,
  playing, onPlayingChange, speed, onSpeedChange, frame, onSeek,
}: {
  settings: ModelSettings
  onChange: (patch: Partial<ModelSettings>) => void
  animations: ParsedAnimation[]
  motion: string | null
  onMotionChange: (key: string | null) => void
  playing: boolean
  onPlayingChange: (v: boolean) => void
  speed: number
  onSpeedChange: (v: number) => void
  /** Where the motion is, frame of total (0-based); null before it plays. */
  frame?: { frame: number; total: number } | null
  /** Pause and jump to a frame. */
  onSeek?: (frame: number) => void
}) {
  const motions = motionsOf(animations)
  return (
    <div className="panel">
      {animations.length > 0 && (
        <div className="section">
          <div className="section-head static">ANIMATION</div>
          <div className="section-body">
            <label className="control">
              <Label
                text="Motion"
                info="Each motion in the model's file: idle, walk, run, attacks, spells and the rest. The game splits one motion across several clips (upper body, lower body), and they play together. Motions without a known name show their code from the file."
              />
              <select
                value={motion ?? motions[0]?.key ?? ''}
                onChange={e => onMotionChange(e.target.value)}
              >
                {motions.map(m => (
                  <option key={m.key} value={m.key}>
                    {m.label} ({m.key}){m.clips.length > 1 ? ` — ${m.clips.length} parts` : ''}
                  </option>
                ))}
              </select>
            </label>

            <div className="anim-buttons">
              {frame && onSeek && (
                <button onClick={() => onSeek(Math.max(0, Math.floor(frame.frame) - 1))} title="Back one frame (pauses)">◀</button>
              )}
              <button onClick={() => onPlayingChange(!playing)}>
                {playing ? 'Pause' : 'Play'}
              </button>
              {frame && onSeek && (
                <button onClick={() => onSeek(Math.min(frame.total, Math.floor(frame.frame) + 1))} title="Forward one frame (pauses)">▶</button>
              )}
            </div>

            {frame && onSeek && (
              <Slider
                label="Frame" value={Math.floor(frame.frame)} min={0} max={frame.total} step={1}
                format={v => `${v} / ${frame.total}`}
                onChange={onSeek}
                info="Where the motion is, in the game's frames (30 a second at normal speed). Drag to scrub through it; dragging or stepping pauses it, Play carries on from there."
              />
            )}

            <Slider
              label="Speed" value={speed} min={0.1} max={3} step={0.1}
              onChange={onSpeedChange}
              info="Playback rate for the clip. FFXI's stored frame rate is not always what the game plays back at, so this is worth nudging when a motion looks hurried."
            />
          </div>
        </div>
      )}

      <div className="section">
        <div className="section-head static">LIGHTING</div>
        <div className="section-body">
          <Slider
            label="Ambient" value={settings.ambientIntensity} min={0} max={3} step={0.05}
            onChange={v => onChange({ ambientIntensity: v })}
            info="Even light from every direction, so nothing goes fully black. FFXI's textures already contain most of their shading, so these models take more ambient and less key light than a modern asset would."
          />
          <Slider
            label="Key light" value={settings.keyIntensity} min={0} max={5} step={0.05}
            onChange={v => onChange({ keyIntensity: v })}
            info="The main directional light, which gives the model its form and its shadow side. Heavy key light doubles up with the shading already painted into the texture."
          />
          <Slider
            label="Fill light" value={settings.fillIntensity} min={0} max={3} step={0.05}
            onChange={v => onChange({ fillIntensity: v })}
            info="A softer light from the opposite side, lifting the shadows the key light leaves behind."
          />
          <Slider
            label="Key angle" value={settings.keyAzimuth} min={-180} max={180} step={1}
            onChange={v => onChange({ keyAzimuth: v })}
            info="Swings the key light around the model, in degrees. Useful for finding an angle that shows off a piece of armour rather than flattening it."
          />
          <Slider
            label="Roughness" value={settings.roughness} min={0} max={1} step={0.01}
            onChange={v => onChange({ roughness: v })}
            info="Surface finish: 1 is cloth-matte, 0 is polished metal. FFXI stores no material data, so this applies to the whole model at once."
          />
        </div>
      </div>

      <div className="section">
        <div className="section-head static">DISPLAY</div>
        <div className="section-body">
          <label className="control">
            <Label
              text="Tone mapping"
              info="How high dynamic range is squeezed into a displayable image. ACES is filmic and contrasty, AgX gentler on bright colour, Neutral closest to the raw texture values."
            />
            <select
              value={settings.toneMapping}
              onChange={e => onChange({ toneMapping: e.target.value as ToneMappingMode })}
            >
              {TONE_OPTIONS.map(o => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </label>
          <Slider
            label="Exposure" value={settings.exposure} min={0.1} max={3} step={0.05}
            onChange={v => onChange({ exposure: v })}
            info="Overall brightness going into tone mapping, like a camera's exposure. Raising it lifts the darks rather than clipping the brights."
          />
          <label className="control color">
            <Label
              text="Background"
              info="The backdrop behind the model. A mid grey judges colour most honestly; black and white both flatter it."
            />
            <input
              type="color" value={settings.background}
              onChange={e => onChange({ background: e.target.value })}
            />
          </label>
          <label className="control toggle">
            <input
              type="checkbox" checked={settings.showGround}
              onChange={e => onChange({ showGround: e.target.checked })}
            />
            <Label
              text="Ground plane"
              info="A floor under the model, which gives its feet somewhere to sit and catches its shadow. Off leaves it floating against the background."
            />
          </label>
          <label className="control toggle">
            <input
              type="checkbox" checked={settings.wireframe}
              onChange={e => onChange({ wireframe: e.target.checked })}
            />
            <Label
              text="Wireframe"
              info="Draw the model as edges only, which is the quickest way to see how its mesh is built and where the seams between equipment pieces fall."
            />
          </label>
          <label className="control toggle">
            <input
              type="checkbox" checked={settings.showHidden}
              onChange={e => onChange({ showHidden: e.target.checked })}
            />
            <Label
              text="Show hidden parts"
              info="Draw the pieces the game starts hidden as well: an Orc's or Yagudo's second weapon, a chest's other lid, a drawn copy of a sheathed sword. The game swaps them in during fights and scenes. Most models have none."
            />
          </label>
          <label className="control toggle">
            <input
              type="checkbox" checked={settings.showSkeleton}
              onChange={e => onChange({ showSkeleton: e.target.checked })}
            />
            <Label
              text="Show skeleton"
              info="Draw the model's bones over it, a line from each bone to the one it hangs from, moving with the motion. It shows how the model is rigged, which is what an exported glTF file carries."
            />
          </label>
        </div>
      </div>
    </div>
  )
}
