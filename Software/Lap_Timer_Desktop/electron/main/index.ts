import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { basename, dirname, join } from 'path'
import { appendFileSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs'
import { SerialPort } from 'serialport'
import { ReadlineParser } from '@serialport/parser-readline'
import {
  DEFAULT_SKIDPAD_DEBOUNCE_MS,
  normalizeSkidpadDebounceMs
} from '../../src/lib/skidpadRun'
import {
  normalizeAutoxSettings,
  type AutoxSettings
} from '../../src/lib/autoxRun'
import type { LogFilter } from '../../src/lib/logExport'
import type { TimerTagMap } from '../../src/lib/timerTags'
import { exportCsv, listSessions, readSession, readTags, sessionPath, writeTags } from './logFiles'

let mainWindow: BrowserWindow | null = null

type PortMeta = {
  path: string
  manufacturer?: string
  serialNumber?: string
}

type SerialSession = {
  path: string
  port: SerialPort
  parser: ReadlineParser
  serialNumber?: string
}

const sessions = new Map<string, SerialSession>()
const STALE_LORA_MS = 30_000

function devicesPath(): string {
  const dir = app.getPath('userData')
  return join(dir, 'devices.json')
}

function loadDevicesFile(): unknown[] {
  const p = devicesPath()
  if (!existsSync(p)) {
    return []
  }
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as unknown[]
  } catch {
    return []
  }
}

function saveDevicesFile(devices: unknown[]): void {
  const dir = app.getPath('userData')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  writeFileSync(devicesPath(), JSON.stringify(devices, null, 2), 'utf8')
}

function appSettingsPath(): string {
  return join(app.getPath('userData'), 'appSettings.json')
}

type AppSettings = {
  appEui: string
  appKey: string
  autoJoin: 0 | 1
  region: string
  ulChannel: number
  dataRate: number
  txPower: number
  nbTrans: number
  linkCheckIntervalMs: number
}

const DEFAULT_APP_SETTINGS: AppSettings = {
  appEui: '0000000000000000',
  appKey: '2B7E151628AED2A6ABF7158809CF4F3C',
  autoJoin: 1,
  region: 'AS923',
  ulChannel: 0,
  dataRate: 5,
  txPower: 0,
  nbTrans: 1,
  linkCheckIntervalMs: 5000
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n)) {
    return fallback
  }
  const i = Math.floor(n)
  if (i < min || i > max) {
    return fallback
  }
  return i
}

function normalizeAutoJoin(v: unknown): 0 | 1 {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n) || n <= 0) {
    return 0
  }
  return 1
}

function loadAppSettingsFile(): AppSettings {
  const p = appSettingsPath()
  if (!existsSync(p)) {
    return { ...DEFAULT_APP_SETTINGS }
  }
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8')) as Partial<AppSettings> & {
      joinIntervalMs?: number
    }
    const ulChannel =
      typeof raw.ulChannel === 'number' && (raw.ulChannel === 0 || raw.ulChannel === 1)
        ? raw.ulChannel
        : DEFAULT_APP_SETTINGS.ulChannel
    return {
      appEui: raw.appEui ?? DEFAULT_APP_SETTINGS.appEui,
      appKey: raw.appKey ?? DEFAULT_APP_SETTINGS.appKey,
      autoJoin: normalizeAutoJoin(
        raw.autoJoin ?? raw.joinIntervalMs ?? DEFAULT_APP_SETTINGS.autoJoin
      ),
      region: raw.region === 'AS923' ? 'AS923' : DEFAULT_APP_SETTINGS.region,
      ulChannel,
      dataRate: clampInt(raw.dataRate, 0, 5, DEFAULT_APP_SETTINGS.dataRate),
      txPower: clampInt(raw.txPower, 0, 7, DEFAULT_APP_SETTINGS.txPower),
      nbTrans: clampInt(raw.nbTrans, 1, 15, DEFAULT_APP_SETTINGS.nbTrans),
      linkCheckIntervalMs: clampInt(
        raw.linkCheckIntervalMs,
        0,
        86400000,
        DEFAULT_APP_SETTINGS.linkCheckIntervalMs
      )
    }
  } catch {
    return { ...DEFAULT_APP_SETTINGS }
  }
}

function saveAppSettingsFile(settings: AppSettings): void {
  const dir = app.getPath('userData')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  writeFileSync(appSettingsPath(), JSON.stringify(settings, null, 2), 'utf8')
}

type SkidpadSettings = {
  startFinishDeviceCode: string | null
  startFinishDevEui: string | null
  debounceMs: number
}

const DEFAULT_SKIDPAD_SETTINGS: SkidpadSettings = {
  startFinishDeviceCode: null,
  startFinishDevEui: null,
  debounceMs: DEFAULT_SKIDPAD_DEBOUNCE_MS
}

function skidpadSettingsPath(): string {
  return join(app.getPath('userData'), 'skidpadSettings.json')
}

function loadSkidpadSettingsFile(): SkidpadSettings {
  const p = skidpadSettingsPath()
  if (!existsSync(p)) {
    return { ...DEFAULT_SKIDPAD_SETTINGS }
  }
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8')) as Partial<SkidpadSettings>
    return {
      startFinishDeviceCode:
        typeof raw.startFinishDeviceCode === 'string' ? raw.startFinishDeviceCode : null,
      startFinishDevEui: typeof raw.startFinishDevEui === 'string' ? raw.startFinishDevEui : null,
      debounceMs: normalizeSkidpadDebounceMs(raw.debounceMs)
    }
  } catch {
    return { ...DEFAULT_SKIDPAD_SETTINGS }
  }
}

function saveSkidpadSettingsFile(settings: SkidpadSettings): void {
  const dir = app.getPath('userData')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  writeFileSync(skidpadSettingsPath(), JSON.stringify(settings, null, 2), 'utf8')
}

function autoxSettingsPath(): string {
  return join(app.getPath('userData'), 'autoxSettings.json')
}

function loadAutoxSettingsFile(): AutoxSettings {
  const p = autoxSettingsPath()
  if (!existsSync(p)) {
    return normalizeAutoxSettings(null)
  }
  try {
    return normalizeAutoxSettings(JSON.parse(readFileSync(p, 'utf8')) as Partial<AutoxSettings>)
  } catch {
    return normalizeAutoxSettings(null)
  }
}

function saveAutoxSettingsFile(settings: AutoxSettings): void {
  const dir = app.getPath('userData')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  writeFileSync(autoxSettingsPath(), JSON.stringify(normalizeAutoxSettings(settings), null, 2), 'utf8')
}

/** One NDJSON file per app launch. Logs and Raw data share this session file. */
let sessionLogPath = ''
let logFileChain: Promise<void> = Promise.resolve()

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function createSessionLog(): string {
  const dir = join(app.getPath('userData'), 'logs')
  mkdirSync(dir, { recursive: true })
  const now = new Date()
  const stamp = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}_${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`
  let path = join(dir, `${stamp}.ndjson`)
  let n = 2
  while (existsSync(path)) {
    path = join(dir, `${stamp}_${n}.ndjson`)
    n += 1
  }
  writeFileSync(path, '', 'utf8')
  sessionLogPath = path
  return path
}

function enqueueLogWrite(task: () => void): Promise<void> {
  const run = logFileChain.then(() => {
    task()
  })
  logFileChain = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

function appendSessionLog(evt: unknown): Promise<void> {
  return enqueueLogWrite(() => {
    if (!sessionLogPath) {
      createSessionLog()
    }
    appendFileSync(sessionLogPath, `${JSON.stringify(evt)}\n`, 'utf8')
  })
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Tags share the log write order, so a tag is never saved before its event. */
async function saveSessionTags(tags: TimerTagMap): Promise<{ ok: boolean; error?: string }> {
  try {
    await enqueueLogWrite(() => writeTags(sessionLogPath, tags))
    return { ok: true }
  } catch (err) {
    return { ok: false, error: errorText(err) }
  }
}

/** `tags` comes from the page for this session. An earlier session uses its saved tags. */
async function exportSessionCsv(
  name: string,
  filter: LogFilter,
  tags?: TimerTagMap
): Promise<{ ok: boolean; cancelled?: boolean; path?: string; rows?: number; error?: string }> {
  try {
    const logPath = sessionPath(dirname(sessionLogPath), name)
    const options = {
      title: 'Export log as CSV',
      defaultPath: join(app.getPath('documents'), name.replace(/\.ndjson$/, '.csv')),
      filters: [{ name: 'CSV', extensions: ['csv'] }]
    }
    const picked = mainWindow
      ? await dialog.showSaveDialog(mainWindow, options)
      : await dialog.showSaveDialog(options)
    if (picked.canceled || !picked.filePath) {
      return { ok: false, cancelled: true }
    }
    await logFileChain
    const rows = await exportCsv(logPath, picked.filePath, filter, tags ?? readTags(logPath))
    return { ok: true, path: picked.filePath, rows }
  } catch (err) {
    return { ok: false, error: errorText(err) }
  }
}

function sendToRenderer(channel: string, payload: unknown): void {
  mainWindow?.webContents.send(channel, payload)
}

async function listPorts(): Promise<PortMeta[]> {
  const ports = await SerialPort.list()
  return ports.map((p) => ({
    path: p.path,
    manufacturer: p.manufacturer,
    serialNumber: p.serialNumber
  }))
}

async function openPort(path: string): Promise<{ ok: boolean; error?: string }> {
  const existing = sessions.get(path)
  if (existing?.port.isOpen) {
    sendToRenderer('serial:status', {
      connected: true,
      path,
      serialNumber: existing.serialNumber
    })
    return { ok: true }
  }

  const meta = (await listPorts()).find((p) => p.path === path)
  return new Promise<{ ok: boolean; error?: string }>((resolve) => {
    const port = new SerialPort({ path, baudRate: 115200, autoOpen: false })
    port.open((err) => {
      if (err) {
        resolve({ ok: false, error: err.message })
        return
      }

      const parser = port.pipe(new ReadlineParser({ delimiter: '\n' }))
      const session: SerialSession = {
        path,
        port,
        parser,
        serialNumber: meta?.serialNumber
      }
      sessions.set(path, session)

      parser.on('data', (line: string) => {
        const trimmed = line.trim()
        if (trimmed.length === 0) {
          return
        }
        try {
          const obj = JSON.parse(trimmed) as Record<string, unknown>
          sendToRenderer('serial:line', {
            comPath: path,
            serialNumber: session.serialNumber,
            ...obj
          })
        } catch {
          sendToRenderer('serial:raw', {
            comPath: path,
            serialNumber: session.serialNumber,
            line: trimmed
          })
        }
      })

      port.on('close', () => {
        sessions.delete(path)
        sendToRenderer('serial:status', {
          connected: false,
          path,
          serialNumber: session.serialNumber
        })
      })

      sendToRenderer('serial:status', {
        connected: true,
        path,
        serialNumber: session.serialNumber
      })
      resolve({ ok: true })
    })
  })
}

async function closePort(path?: string): Promise<{ ok: boolean }> {
  const targets = path ? [path] : [...sessions.keys()]
  await Promise.all(
    targets.map(
      (target) =>
        new Promise<void>((resolve) => {
          const session = sessions.get(target)
          if (!session) {
            resolve()
            return
          }
          session.parser.removeAllListeners()
          if (!session.port.isOpen) {
            sessions.delete(target)
            resolve()
            return
          }
          session.port.close(() => {
            sessions.delete(target)
            sendToRenderer('serial:status', {
              connected: false,
              path: target,
              serialNumber: session.serialNumber
            })
            resolve()
          })
        })
    )
  )
  return { ok: true }
}

async function writeLine(path: string, cmd: string): Promise<{ ok: boolean; error?: string }> {
  const session = sessions.get(path)
  if (!session?.port.isOpen) {
    return { ok: false, error: `Port ${path} is not connected` }
  }
  const line = cmd.endsWith('\n') ? cmd : `${cmd}\n`
  return new Promise<{ ok: boolean; error?: string }>((resolve) => {
    session.port.write(line, (err) => {
      resolve(err ? { ok: false, error: err.message } : { ok: true })
    })
  })
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#121212',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  createSessionLog()
  ipcMain.handle('serial:list', async () => listPorts())
  ipcMain.handle('serial:open', async (_e, path: string) => openPort(path))
  ipcMain.handle('serial:close', async (_e, path?: string) => closePort(path))
  ipcMain.handle('serial:writeLine', async (_e, path: string, cmd: string) =>
    writeLine(path, cmd)
  )

  ipcMain.handle('devices:load', async () => loadDevicesFile())
  ipcMain.handle('devices:save', async (_e, devices: unknown[]) => {
    saveDevicesFile(devices)
    return { ok: true }
  })

  ipcMain.handle('settings:load', async () => loadAppSettingsFile())
  ipcMain.handle('settings:save', async (_e, settings: AppSettings) => {
    saveAppSettingsFile(settings)
    return { ok: true }
  })

  ipcMain.handle('events:path', async () => sessionLogPath)
  ipcMain.handle('events:append', async (_e, evt: unknown) => {
    await appendSessionLog(evt)
    return { ok: true }
  })
  ipcMain.handle('events:saveTags', async (_e, tags: TimerTagMap) => saveSessionTags(tags))
  ipcMain.handle('events:sessions', async () =>
    listSessions(dirname(sessionLogPath)).filter((item) => item.name !== basename(sessionLogPath))
  )
  ipcMain.handle('events:readSession', async (_e, name: string) => {
    try {
      return { ok: true, ...(await readSession(sessionPath(dirname(sessionLogPath), name))) }
    } catch (err) {
      return { ok: false, error: errorText(err) }
    }
  })
  ipcMain.handle('events:exportCsv', async (_e, name: string, filter: LogFilter, tags?: TimerTagMap) =>
    exportSessionCsv(name, filter, tags)
  )

  ipcMain.handle('skidpadSettings:load', async () => loadSkidpadSettingsFile())
  ipcMain.handle('skidpadSettings:save', async (_e, settings: SkidpadSettings) => {
    saveSkidpadSettingsFile(settings)
    return { ok: true }
  })

  ipcMain.handle('autoxSettings:load', async () => loadAutoxSettingsFile())
  ipcMain.handle('autoxSettings:save', async (_e, settings: AutoxSettings) => {
    saveAutoxSettingsFile(settings)
    return { ok: true }
  })

  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  void closePort()
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

export { STALE_LORA_MS }
