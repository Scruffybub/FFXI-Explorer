import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { basename, join } from 'path'
import { promises as fs, readFileSync } from 'fs'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { checkForUpdate, downloadUpdate, installUpdate, RELEASES_PAGE } from './updates'

const execFileAsync = promisify(execFile)

/** Files/folders that must exist for a directory to be a valid FFXI install. */
const VALIDATION_ENTRIES = ['ROM', 'ROM2', 'VTABLE.DAT']

let mainWindow: BrowserWindow | null = null

/** Path of the settings file holding the remembered FFXI directory. */
function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

/**
 * Writes a small file whole or not at all: beside it first, then renamed over
 * it, so a crash mid-save can't leave half of someone's map edits.
 */
async function writeWhole(path: string, text: string): Promise<void> {
  const part = path + '.part'
  await fs.writeFile(part, text, 'utf-8')
  await fs.rename(part, path)
}

/** Which graphics card Chromium renders on; see applyGpuPreference. */
type GpuPreference = 'high-performance' | 'low-power'

interface Settings { ffxiPath?: string; gpuPreference?: GpuPreference; parchmentImage?: string }

async function readSettings(): Promise<Settings> {
  try {
    return JSON.parse(await fs.readFile(settingsPath(), 'utf-8'))
  } catch {
    return {}
  }
}

/** Merges into what is saved, so one setting never erases another. */
async function writeSettings(settings: Settings): Promise<void> {
  try {
    const merged = { ...(await readSettings()), ...settings }
    await writeWhole(settingsPath(), JSON.stringify(merged, null, 2))
  } catch {
    /* non-fatal */
  }
}

/**
 * On a laptop with two graphics chips, Windows and Chromium hand the app the
 * power-saving one unless it asks: measured 2026-10-21, this app ran on the
 * Intel Arc beside an RTX 4090 (West Ronfaure 103 fps, 191 on the RTX). The
 * choice is a Chromium switch, read before the GPU process starts, so it takes
 * effect on the next launch. Machines with one GPU are unaffected.
 */
function applyGpuPreference(): GpuPreference {
  let pref: GpuPreference = 'high-performance'
  try {
    const saved = JSON.parse(readFileSync(settingsPath(), 'utf-8')) as Settings
    if (saved.gpuPreference === 'low-power') pref = 'low-power'
  } catch { /* no settings yet: the default */ }
  app.commandLine.appendSwitch(pref === 'low-power' ? 'force_low_power_gpu' : 'force_high_performance_gpu')
  return pref
}
const gpuAtLaunch = applyGpuPreference()

/** True when the directory looks like an FFXI installation root. */
async function isValidFfxiDir(dir: string): Promise<boolean> {
  for (const entry of VALIDATION_ENTRIES) {
    try {
      await fs.stat(join(dir, entry))
    } catch {
      return false
    }
  }
  return true
}

/**
 * Look for an FFXI install without asking the user. Reads the PlayOnline
 * registry keys first, then falls back to the usual install locations.
 * Unlike the browser, we can read straight out of Program Files.
 */
async function autoDetectFfxiPath(): Promise<string | null> {
  const registryKeys = [
    'HKLM\\SOFTWARE\\WOW6432Node\\PlayOnlineUS\\InstallFolder',
    'HKLM\\SOFTWARE\\WOW6432Node\\PlayOnlineEU\\InstallFolder',
    'HKLM\\SOFTWARE\\WOW6432Node\\PlayOnline\\InstallFolder',
    'HKLM\\SOFTWARE\\PlayOnlineUS\\InstallFolder',
    'HKLM\\SOFTWARE\\PlayOnlineEU\\InstallFolder',
    'HKLM\\SOFTWARE\\PlayOnline\\InstallFolder',
  ]

  for (const key of registryKeys) {
    try {
      const { stdout } = await execFileAsync('reg', ['query', key, '/v', '0001'])
      // Output looks like:  0001    REG_SZ    C:\...\FINAL FANTASY XI\
      const match = stdout.match(/REG_SZ\s+(.+)/)
      if (match) {
        const dir = match[1].trim().replace(/[\\/]+$/, '')
        if (await isValidFfxiDir(dir)) return dir
      }
    } catch {
      /* key absent — try the next one */
    }
  }

  const commonPaths = [
    'C:\\Program Files (x86)\\PlayOnline\\SquareEnix\\FINAL FANTASY XI',
    'C:\\Program Files\\PlayOnline\\SquareEnix\\FINAL FANTASY XI',
    'C:\\PlayOnline\\SquareEnix\\FINAL FANTASY XI',
    'C:\\FFXI-Data',
    'D:\\PlayOnline\\SquareEnix\\FINAL FANTASY XI',
  ]
  for (const dir of commonPaths) {
    if (await isValidFfxiDir(dir)) return dir
  }

  return null
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 950,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#0b0d12',
    show: false,
    autoHideMenuBar: true,
    title: 'FFXI Explorer',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  mainWindow.on('ready-to-show', () => mainWindow?.show())

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // Links out are web pages only: nothing else should reach the system's handlers.
    if (/^https:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  // The page's process died (out of memory, a driver fault): say so, not a blank window.
  mainWindow.webContents.on('render-process-gone', (_evt, details) => {
    if (details.reason === 'clean-exit' || !mainWindow) return
    void dialog.showMessageBox(mainWindow, {
      type: 'error', title: 'FFXI Explorer', message: 'The viewer stopped unexpectedly.',
      detail: `Reason: ${details.reason}. Your settings and map edits are saved.`,
      buttons: ['Reload', 'Close'], defaultId: 0, cancelId: 1,
    }).then(({ response }) => { if (response === 0) mainWindow?.webContents.reload(); else app.quit() })
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  // ── FFXI directory handling ────────────────────────────────────────────
  ipcMain.handle('ffxi:autoDetect', async () => {
    const saved = (await readSettings()).ffxiPath
    if (saved && (await isValidFfxiDir(saved))) return saved

    const detected = await autoDetectFfxiPath()
    if (detected) await writeSettings({ ffxiPath: detected })
    return detected
  })

  ipcMain.handle('ffxi:pickDirectory', async () => {
    if (!mainWindow) return { status: 'cancelled' as const }

    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Select your FINAL FANTASY XI folder',
      properties: ['openDirectory'],
    })

    if (result.canceled || result.filePaths.length === 0) {
      return { status: 'cancelled' as const }
    }

    const dir = result.filePaths[0]
    if (!(await isValidFfxiDir(dir))) {
      return { status: 'invalid' as const, path: dir }
    }

    await writeSettings({ ffxiPath: dir })
    return { status: 'ok' as const, path: dir }
  })

  // ── Game file reads ────────────────────────────────────────────────────
  ipcMain.handle('ffxi:readDat', async (_evt, rootPath: string, relativePath: string) => {
    const normalized = relativePath.replace(/\\/g, '/')
    // Refuse anything trying to climb out of the game directory.
    if (normalized.split('/').some(seg => seg === '..')) {
      throw new Error(`Invalid path: ${relativePath}`)
    }
    const full = join(rootPath, ...normalized.split('/'))
    const buffer = await fs.readFile(full)
    // Return the raw bytes; the renderer turns this back into an ArrayBuffer.
    return buffer
  })

  // Part of a large file (the 316 MB opening movie is read a few MB at a time).
  ipcMain.handle('ffxi:readRange', async (_evt, rootPath: string, relativePath: string, offset: number, length: number) => {
    const normalized = relativePath.replace(/\\/g, '/')
    if (normalized.split('/').some(seg => seg === '..')) {
      throw new Error(`Invalid path: ${relativePath}`)
    }
    const handle = await fs.open(join(rootPath, ...normalized.split('/')), 'r')
    try {
      const size = (await handle.stat()).size
      const n = Math.max(0, Math.min(length, size - offset))
      const buffer = Buffer.alloc(n)
      await handle.read(buffer, 0, n, offset)
      return { bytes: buffer, size }
    } finally {
      await handle.close()
    }
  })

  // The sound browser lists the game's music and sound-effect folders. Read
  // only, names only, and like readDat never outside the game directory.
  ipcMain.handle('ffxi:listDir', async (_evt, rootPath: string, relativePath: string) => {
    const normalized = relativePath.replace(/\\/g, '/')
    if (normalized.split('/').some(seg => seg === '..')) {
      throw new Error(`Invalid path: ${relativePath}`)
    }
    try {
      const entries = await fs.readdir(join(rootPath, ...normalized.split('/').filter(Boolean)), { withFileTypes: true })
      return entries.map(e => (e.isDirectory() ? e.name + '/' : e.name))
    } catch {
      return []
    }
  })

  ipcMain.handle('ffxi:fileExists', async (_evt, rootPath: string, relativePath: string) => {
    if (relativePath.replace(/\\/g, '/').split('/').includes('..')) return false
    try {
      await fs.stat(join(rootPath, ...relativePath.replace(/\\/g, '/').split('/')))
      return true
    } catch {
      return false
    }
  })

  // ── Window / capture ───────────────────────────────────────────────────
  ipcMain.handle('window:setFullscreen', (_evt, on: boolean) => {
    mainWindow?.setFullScreen(on)
    return mainWindow?.isFullScreen() ?? false
  })

  ipcMain.handle('window:isFullscreen', () => mainWindow?.isFullScreen() ?? false)

  /** Writes a PNG the renderer captured. Returns the saved path, or null if cancelled. */
  ipcMain.handle('window:saveScreenshot', async (_evt, dataUrl: string, suggestedName: string) => {
    if (!mainWindow) return null

    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Save screenshot',
      defaultPath: join(app.getPath('pictures'), suggestedName),
      filters: [{ name: 'PNG image', extensions: ['png'] }],
    })
    if (result.canceled || !result.filePath) return null

    const base64 = dataUrl.replace(/^data:image\/png;base64,/, '')
    await fs.writeFile(result.filePath, Buffer.from(base64, 'base64'))
    return result.filePath
  })

  ipcMain.handle('window:saveFile', async (_evt, bytes: Uint8Array, suggestedName: string, kind: string, extension: string) => {
    if (!mainWindow) return null
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Save ' + kind,
      defaultPath: join(app.getPath('documents'), suggestedName),
      filters: [{ name: kind, extensions: [extension] }],
    })
    if (result.canceled || !result.filePath) return null
    await fs.writeFile(result.filePath, Buffer.from(bytes))
    return result.filePath
  })

  // ── Map edits (Models -> Maps, the edit layer) ──────────────────────────
  // One JSON file per zone in the app's data folder, saved as you edit. Only
  // the user's own labels, markers, routes and ink in world positions: no
  // game data. Import reads a file the user picks (an export).
  const editsPath = (zoneId: number) => join(app.getPath('userData'), 'map-edits', `${Math.trunc(Number(zoneId)) || 0}.json`)
  ipcMain.handle('mapEdits:load', async (_evt, zoneId: number) => {
    try { return await fs.readFile(editsPath(zoneId), 'utf-8') } catch { return null }
  })
  ipcMain.handle('mapEdits:save', async (_evt, zoneId: number, text: string) => {
    const path = editsPath(zoneId)
    await fs.mkdir(join(path, '..'), { recursive: true })
    await writeWhole(path, String(text))
    return true
  })
  ipcMain.handle('mapEdits:import', async () => {
    if (!mainWindow) return null
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Import map edits',
      defaultPath: app.getPath('documents'),
      filters: [{ name: 'Map edits', extensions: ['json'] }],
      properties: ['openFile'],
    })
    if (result.canceled || !result.filePaths[0]) return null
    const stat = await fs.stat(result.filePaths[0])
    if (stat.size > 5_000_000) return null
    return fs.readFile(result.filePaths[0], 'utf-8')
  })

  // ── Hand line-ups (Maps, "Line up by hand") ───────────────────────────
  // One JSON file in the app's data folder: for each zone page lined up by
  // hand, its scale and offset (three numbers). No game data.
  const lineupsPath = () => join(app.getPath('userData'), 'map-lineups.json')
  ipcMain.handle('mapLineups:load', async () => {
    try { return await fs.readFile(lineupsPath(), 'utf-8') } catch { return null }
  })
  ipcMain.handle('mapLineups:save', async (_evt, text: string) => {
    const t = String(text)
    if (t.length > 2_000_000) return false
    await writeWhole(lineupsPath(), t)
    return true
  })

  // ── The map maker's parchment image ───────────────────────────────────
  // A picture of the player's own for "Draw: parchment" (2026-12-05, Ryan):
  // only its path is kept, in the settings, and only the main process reads
  // it, so the renderer never names a file.
  const readParchment = async (path: string): Promise<{ name: string; bytes: Uint8Array | null }> => {
    try {
      const stat = await fs.stat(path)
      if (stat.size > 60_000_000) return { name: basename(path), bytes: null }
      return { name: basename(path), bytes: new Uint8Array(await fs.readFile(path)) }
    } catch {
      return { name: basename(path), bytes: null }
    }
  }
  ipcMain.handle('parchment:pick', async () => {
    if (!mainWindow) return null
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose a parchment image',
      defaultPath: app.getPath('pictures'),
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }],
      properties: ['openFile'],
    })
    if (result.canceled || !result.filePaths[0]) return null
    const got = await readParchment(result.filePaths[0])
    if (got.bytes) await writeSettings({ parchmentImage: result.filePaths[0] })
    return got
  })
  ipcMain.handle('parchment:get', async () => {
    const path = (await readSettings()).parchmentImage
    return path ? readParchment(path) : null
  })
  ipcMain.handle('parchment:clear', async () => {
    try {
      const saved = await readSettings()
      delete saved.parchmentImage
      await writeWhole(settingsPath(), JSON.stringify(saved, null, 2))
    } catch { /* non-fatal */ }
  })

  // ── Updates ────────────────────────────────────────────────────────────
  // The renderer decides *whether* to check — the preference lives with the
  // rest of its settings — and the main process does the network work.
  ipcMain.handle('update:check', () => checkForUpdate())

  ipcMain.handle('update:download', async (evt, url: string, name: string, size: number) => {
    try {
      let lastSent = 0
      const path = await downloadUpdate(url, name, size, (received, total) => {
        // Throttled: a progress event per chunk floods the IPC channel and the
        // renderer only ever draws one bar.
        const now = Date.now()
        if (now - lastSent < 100 && received < total) return
        lastSent = now
        evt.sender.send('update:progress', { received, total })
      })
      return { status: 'ok' as const, path }
    } catch (err) {
      console.log('[UPDATE] download failed: ' + (err as Error).message)
      return { status: 'error' as const, message: (err as Error).message }
    }
  })

  ipcMain.handle('update:install', (_evt, path: string) => installUpdate(path))

  ipcMain.handle('update:openPage', (_evt, url?: string) => {
    shell.openExternal(url && url.startsWith('https://github.com/') ? url : RELEASES_PAGE)
  })

  ipcMain.handle('app:version', () => app.getVersion())

  // The preference this launch started with, and the saved one (they differ
  // after a change until the app is reopened).
  ipcMain.handle('gpu:get', async () => ({
    atLaunch: gpuAtLaunch,
    saved: (await readSettings()).gpuPreference ?? 'high-performance',
  }))
  ipcMain.handle('gpu:set', (_evt, pref: GpuPreference) =>
    writeSettings({ gpuPreference: pref === 'low-power' ? 'low-power' : 'high-performance' }))
  ipcMain.handle('app:relaunch', () => { app.relaunch(); app.exit(0) })

  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
