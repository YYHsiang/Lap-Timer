import { create } from 'zustand'

export type Device = {
  deviceCode: string
  comPath?: string
  serialNumber?: string
  role?: 'master' | 'slave'
  initialized?: boolean
  serialConnected: boolean
  loraConnected: boolean
  lastRssi?: number
  lastSnr?: number
  lastEvt?: string
  lastTs?: string
  lastSeenSerialMs?: number
  lastSeenLoraMs?: number
  addedAtMs: number
}

export type NdjsonEvent = Record<string, unknown>

const STALE_MS = 30_000

export function deriveLoraConnected(d: Device, now = Date.now()): boolean {
  if (d.lastSeenLoraMs == null) {
    return false
  }
  return now - d.lastSeenLoraMs < STALE_MS
}

export function deriveSerialConnected(d: Device, connectedPaths: string[]): boolean {
  return Boolean(d.comPath && connectedPaths.includes(d.comPath))
}

export function shortDeviceCode(deviceCode: string): string {
  return deviceCode.slice(0, 8)
}

type AppState = {
  view: 'devices' | 'logs'
  devices: Device[]
  events: NdjsonEvent[]
  selectedDeviceCode: string | null
  showAddFlow: boolean
  connectedPaths: string[]
  masterDeviceCode: string | null
  setView: (v: 'devices' | 'logs') => void
  setSelectedDeviceCode: (deviceCode: string | null) => void
  setShowAddFlow: (show: boolean) => void
  setPortStatus: (status: { connected: boolean; path: string; serialNumber?: string }) => void
  upsertDevice: (partial: Partial<Device> & { deviceCode: string }) => void
  removeDevice: (deviceCode: string) => void
  removeDevicesByComPath: (comPath: string) => void
  ingestEvent: (evt: NdjsonEvent) => void
  persistDevices: () => Promise<void>
  loadDevices: () => Promise<void>
}

function numField(obj: NdjsonEvent, key: string): number | undefined {
  const v = obj[key]
  if (typeof v === 'number') {
    return v
  }
  return undefined
}

function strField(obj: NdjsonEvent, key: string): string | undefined {
  const v = obj[key]
  return typeof v === 'string' ? v : undefined
}

function boolField(obj: NdjsonEvent, key: string): boolean | undefined {
  const v = obj[key]
  return typeof v === 'boolean' ? v : undefined
}

function deriveMasterDeviceCode(devices: Device[]): string | null {
  return devices.find((device) => device.role === 'master')?.deviceCode ?? null
}

export const useAppStore = create<AppState>((set, get) => ({
  view: 'devices',
  devices: [],
  events: [],
  selectedDeviceCode: null,
  showAddFlow: false,
  connectedPaths: [],
  masterDeviceCode: null,

  setView: (view) => set({ view }),
  setSelectedDeviceCode: (selectedDeviceCode) => set({ selectedDeviceCode }),
  setShowAddFlow: (showAddFlow) => set({ showAddFlow }),

  setPortStatus: ({ connected, path, serialNumber }) => {
    const connectedPaths = connected
      ? Array.from(new Set([...get().connectedPaths, path]))
      : get().connectedPaths.filter((p) => p !== path)

    const devices = get().devices.map((device) => {
      if (device.comPath !== path) {
        return device
      }
      return {
        ...device,
        serialNumber: serialNumber ?? device.serialNumber,
        serialConnected: connected,
        lastSeenSerialMs: connected ? Date.now() : device.lastSeenSerialMs
      }
    })

    set({ connectedPaths, devices })
  },

  upsertDevice: (partial) => {
    const devices = [...get().devices]
    const idx = devices.findIndex((d) => d.deviceCode === partial.deviceCode)
    const now = Date.now()
    const serialConnected =
      partial.serialConnected ??
      Boolean(partial.comPath && get().connectedPaths.includes(partial.comPath))

    if (idx >= 0) {
      devices[idx] = {
        ...devices[idx],
        ...partial,
        serialConnected
      }
    } else {
      devices.push({
        deviceCode: partial.deviceCode,
        comPath: partial.comPath,
        serialNumber: partial.serialNumber,
        role: partial.role,
        initialized: partial.initialized,
        serialConnected,
        loraConnected: partial.loraConnected ?? false,
        lastRssi: partial.lastRssi,
        lastSnr: partial.lastSnr,
        lastEvt: partial.lastEvt,
        lastTs: partial.lastTs,
        lastSeenSerialMs: partial.lastSeenSerialMs,
        lastSeenLoraMs: partial.lastSeenLoraMs,
        addedAtMs: partial.addedAtMs ?? now
      })
    }

    const masterDeviceCode =
      partial.role === 'master' ? partial.deviceCode : get().masterDeviceCode ?? deriveMasterDeviceCode(devices)

    set({ devices, masterDeviceCode })
  },

  removeDevice: (deviceCode) => {
    const devices = get().devices.filter((device) => device.deviceCode !== deviceCode)
    const selectedDeviceCode =
      get().selectedDeviceCode === deviceCode ? null : get().selectedDeviceCode
    const masterDeviceCode =
      get().masterDeviceCode === deviceCode ? deriveMasterDeviceCode(devices) : get().masterDeviceCode
    set({ devices, selectedDeviceCode, masterDeviceCode })
  },

  removeDevicesByComPath: (comPath) => {
    const devices = get().devices.filter((device) => device.comPath !== comPath)
    const selectedDeviceCode =
      devices.some((device) => device.deviceCode === get().selectedDeviceCode)
        ? get().selectedDeviceCode
        : null
    const masterDeviceCode =
      devices.some((device) => device.deviceCode === get().masterDeviceCode)
        ? get().masterDeviceCode
        : deriveMasterDeviceCode(devices)
    set({ devices, selectedDeviceCode, masterDeviceCode })
  },

  ingestEvent: (evt) => {
    const events = [...get().events, evt].slice(-500)
    set({ events })

    const evtName = strField(evt, 'evt')
    const ts = strField(evt, 'ts')
    const now = Date.now()
    const msg = strField(evt, 'msg')
    const comPath = strField(evt, 'comPath')
    const serialNumber = strField(evt, 'serialNumber')

    let deviceCode = strField(evt, 'device_code')
    if (!deviceCode && comPath) {
      deviceCode = get().devices.find((d) => d.comPath === comPath)?.deviceCode
    }
    if (
      !deviceCode &&
      get().masterDeviceCode &&
      (evtName?.startsWith('ping_') || evtName === 'radio_init')
    ) {
      deviceCode = get().masterDeviceCode
    }
    if (!deviceCode) {
      return
    }

    const patch: Partial<Device> & { deviceCode: string } = {
      deviceCode,
      comPath,
      serialNumber,
      lastEvt: evtName,
      lastTs: ts
    }

    const initialized = boolField(evt, 'initialized')
    if (initialized != null) {
      patch.initialized = initialized
    }

    if (msg === 'master' || msg === 'slave') {
      patch.role = msg
    }
    if (typeof evt.role === 'string' && (evt.role === 'master' || evt.role === 'slave')) {
      patch.role = evt.role
    }

    const rssi = numField(evt, 'rssi')
    const snr = numField(evt, 'snr')
    if ((evtName === 'ping_ok' || evtName === 'ping_echo_rx' || evtName === 'ping_echo_tx') && rssi != null) {
      patch.lastRssi = rssi
      patch.lastSnr = snr
      patch.lastSeenLoraMs = now
      patch.loraConnected = true

      if (evtName === 'ping_ok' && get().masterDeviceCode === deviceCode) {
        const slaves = get().devices.filter((d) => d.role === 'slave')
        if (slaves.length === 1) {
          get().upsertDevice({
            deviceCode: slaves[0].deviceCode,
            lastRssi: rssi,
            lastSnr: snr,
            lastSeenLoraMs: now,
            loraConnected: true,
            lastEvt: evtName,
            lastTs: ts
          })
        }
      }
    }

    if (comPath && get().connectedPaths.includes(comPath)) {
      patch.serialConnected = true
      patch.lastSeenSerialMs = now
    }

    get().upsertDevice(patch)
    void get().persistDevices()
  },

  persistDevices: async () => {
    await window.lapTimer.devices.save(get().devices)
  },

  loadDevices: async () => {
    const raw = await window.lapTimer.devices.load()
    const devices = (raw as Device[]).filter(
      (d) => d && typeof d.deviceCode === 'string' && d.deviceCode.length > 0
    )
    const masterDeviceCode = deriveMasterDeviceCode(devices)
    set({ devices, masterDeviceCode })
  }
}))
