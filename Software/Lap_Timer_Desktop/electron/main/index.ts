import { app, BrowserWindow, ipcMain } from 'electron'
import { join } from 'path'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs'
import { SerialPort } from 'serialport'
import { ReadlineParser } from '@serialport/parser-readline'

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

      port.on('data', (chunk: Buffer) => {
        sendToRenderer('serial:data', {
          comPath: path,
          serialNumber: session.serialNumber,
          data: chunk.toString('utf8')
        })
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

async function writeRaw(path: string, data: string): Promise<{ ok: boolean; error?: string }> {
  const session = sessions.get(path)
  if (!session?.port.isOpen) {
    return { ok: false, error: `Port ${path} is not connected` }
  }
  return new Promise<{ ok: boolean; error?: string }>((resolve) => {
    session.port.write(data, (err) => {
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
  ipcMain.handle('serial:list', async () => listPorts())
  ipcMain.handle('serial:open', async (_e, path: string) => openPort(path))
  ipcMain.handle('serial:close', async (_e, path?: string) => closePort(path))
  ipcMain.handle('serial:writeLine', async (_e, path: string, cmd: string) =>
    writeLine(path, cmd)
  )
  ipcMain.handle('serial:write', async (_e, path: string, data: string) => writeRaw(path, data))

  ipcMain.handle('devices:load', async () => loadDevicesFile())
  ipcMain.handle('devices:save', async (_e, devices: unknown[]) => {
    saveDevicesFile(devices)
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
