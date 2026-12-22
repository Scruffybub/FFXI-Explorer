import { Component, useEffect, useState, type ReactNode } from 'react'

/**
 * What shows when the app can't go on: an error while drawing its screens, or
 * the graphics card dropping the picture (a driver reset or update, or no
 * graphics memory left). Before this, either left a blank window with nothing
 * said (2026-12-21).
 */
function Notice({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="crash-screen" role="alert">
      <h1>{title}</h1>
      <p>Your settings and map edits are saved. Reload to carry on.</p>
      <pre>{detail}</pre>
      <div>
        <button onClick={() => window.location.reload()}>Reload</button>
        <button onClick={() => void navigator.clipboard.writeText(detail)}>Copy details</button>
      </div>
    </div>
  )
}

class ErrorCatcher extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) { return { error } }
  render() {
    const { error } = this.state
    if (!error) return this.props.children
    return <Notice title="Something went wrong" detail={error.stack ?? String(error)} />
  }
}

/** How long a lost picture has to come back, or its view to close, before we say so. */
const GRACE_MS = 1500

export default function CrashScreen({ children }: { children: ReactNode }) {
  const [lost, setLost] = useState(false)
  useEffect(() => {
    // Leaving a 3D view gives its context up on purpose, which fires this
    // too: only a canvas still on the page afterwards has really lost it.
    const onLost = (e: Event) => {
      const canvas = e.target
      if (!(canvas instanceof HTMLCanvasElement)) return
      setTimeout(() => {
        const gl = canvas.isConnected ? canvas.getContext('webgl2') : null
        if (gl?.isContextLost()) setLost(true)
      }, GRACE_MS)
    }
    window.addEventListener('webglcontextlost', onLost, true)
    return () => window.removeEventListener('webglcontextlost', onLost, true)
  }, [])
  return (
    <>
      <ErrorCatcher>{children}</ErrorCatcher>
      {lost && <Notice title="The graphics card stopped drawing" detail="WebGL context lost. This usually means the graphics driver restarted or ran out of memory. If it keeps happening, try a lower Render resolution." />}
    </>
  )
}
