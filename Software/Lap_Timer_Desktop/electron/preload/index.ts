import { contextBridge, ipcRenderer } from 'electron'
import type { LogFilter } from '../../src/lib/logExport'
import type { TimerTagMap } from '../../src/lib/timerTags'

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

contextBridge.exposeInMainWorld('lapTimer', {
  serial: {
    list: (): Promise<SerialPortInfo[]> => ipcRenderer.invoke('serial:list'),
    open: (path: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('serial:open', path),
    close: (path?: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('serial:close', path),
    writeLine: (path: string, cmd: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('serial:writeLine', path, cmd),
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
    append: (evt: NdjsonEvent): Promise<{ ok: boolean }> => ipcRenderer.invoke('events:append', evt),
    saveTags: (tags: TimerTagMap): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('events:saveTags', tags),
    sessions: (): Promise<{ name: string; sizeBytes: number }[]> => ipcRenderer.invoke('events:sessions'),
    readSession: (name: string): Promise<{
      ok: boolean
      error?: string
      events?: NdjsonEvent[]
      total?: number
      tags?: TimerTagMap
    }> => ipcRenderer.invoke('events:readSession', name),
    exportCsv: (
      name: string,
      filter: LogFilter,
      tags?: TimerTagMap
    ): Promise<{ ok: boolean; cancelled?: boolean; path?: string; rows?: number; error?: string }> =>
      ipcRenderer.invoke('events:exportCsv', name, filter, tags)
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
