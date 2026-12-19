import { contextBridge, ipcRenderer } from 'electron'

export type SerialPortInfo = {
  path: string
  manufacturer?: string
  serialNumber?: string
}

export type NdjsonEvent = Record<string, unknown>
export type SerialStatus = {
  connected: boolean
  path: string
  serialNumber?: string
}
export type SerialRaw = {
  comPath: string
  serialNumber?: string
  line: string
}

export type SerialData = {
  comPath: string
  serialNumber?: string
  data: string
}

contextBridge.exposeInMainWorld('lapTimer', {
  serial: {
    list: (): Promise<SerialPortInfo[]> => ipcRenderer.invoke('serial:list'),
    open: (path: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('serial:open', path),
    close: (path?: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('serial:close', path),
    writeLine: (path: string, cmd: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('serial:writeLine', path, cmd),
    write: (path: string, data: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('serial:write', path, data),
    onLine: (cb: (obj: NdjsonEvent) => void): (() => void) => {
      const handler = (_: unknown, obj: NdjsonEvent) => cb(obj)
      ipcRenderer.on('serial:line', handler)
      return () => ipcRenderer.removeListener('serial:line', handler)
    },
    onRaw: (cb: (raw: SerialRaw) => void): (() => void) => {
      const handler = (_: unknown, raw: SerialRaw) => cb(raw)
      ipcRenderer.on('serial:raw', handler)
      return () => ipcRenderer.removeListener('serial:raw', handler)
    },
    onData: (cb: (chunk: SerialData) => void): (() => void) => {
      const handler = (_: unknown, chunk: SerialData) => cb(chunk)
      ipcRenderer.on('serial:data', handler)
      return () => ipcRenderer.removeListener('serial:data', handler)
    },
    onStatus: (cb: (s: SerialStatus) => void): (() => void) => {
      const handler = (_: unknown, s: SerialStatus) => cb(s)
      ipcRenderer.on('serial:status', handler)
      return () => ipcRenderer.removeListener('serial:status', handler)
    }
  },
  devices: {
    load: (): Promise<unknown[]> => ipcRenderer.invoke('devices:load'),
    save: (devices: unknown[]): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('devices:save', devices)
  },
  settings: {
    load: (): Promise<{
      appEui: string
      appKey: string
      autoJoin: 0 | 1
      region: string
      ulChannel: number
      dataRate: number
      txPower: number
      nbTrans: number
      linkCheckIntervalMs: number
    }> => ipcRenderer.invoke('settings:load'),
    save: (settings: {
      appEui: string
      appKey: string
      autoJoin: 0 | 1
      region: string
      ulChannel: number
      dataRate: number
      txPower: number
      nbTrans: number
      linkCheckIntervalMs: number
    }): Promise<{ ok: boolean }> => ipcRenderer.invoke('settings:save', settings)
  },
  events: {
    path: (): Promise<string> => ipcRenderer.invoke('events:path'),
    append: (evt: NdjsonEvent): Promise<{ ok: boolean }> => ipcRenderer.invoke('events:append', evt)
  },
  skidpadSettings: {
    load: (): Promise<{
      startFinishDeviceCode: string | null
      startFinishDevEui: string | null
      debounceMs: number
    }> => ipcRenderer.invoke('skidpadSettings:load'),
    save: (settings: {
      startFinishDeviceCode: string | null
      startFinishDevEui: string | null
      debounceMs: number
    }): Promise<{ ok: boolean }> => ipcRenderer.invoke('skidpadSettings:save', settings)
  },
  autoxSettings: {
    load: (): Promise<{
      nodeCount: number
      gates: { deviceCode: string | null; devEui: string | null }[]
      debounceMs: number
    }> => ipcRenderer.invoke('autoxSettings:load'),
    save: (settings: {
      nodeCount: number
      gates: { deviceCode: string | null; devEui: string | null }[]
      debounceMs: number
    }): Promise<{ ok: boolean }> => ipcRenderer.invoke('autoxSettings:save', settings)
  }
})
