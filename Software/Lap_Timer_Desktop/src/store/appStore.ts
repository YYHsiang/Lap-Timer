import { create } from 'zustand'
import {
  applySkidpadGate,
  DEFAULT_SKIDPAD_DEBOUNCE_MS,
  normalizeSkidpadDebounceMs,
  createSkidpadSession,
  gateEdgeMatchesSlave,
  parseTsUsToEpochUs,
  pruneSkidpadTags,
  reassignSkidpadTag as reassignSkidpadTagState,
  resetSkidpadLive as resetSkidpadLiveState,
  type SkidpadGateTag,
  type SkidpadSession
} from '../lib/skidpadRun'
import {
  applyAutoxGate,
  autoxGatesAssigned,
  createAutoxSession,
  insertAutoxNode,
  normalizeAutoxSettings,
  removeAutoxNode,
  pruneAutoxTags,
  reassignAutoxTag as reassignAutoxTagState,
  resetAutoxLive as resetAutoxLiveState,
  setAutoxNodeCount,
  startAutoxSession,
  unlockAutoxCourse,
  type AutoxSession,
  type AutoxSettings
} from '../lib/autoxRun'
import { createSyncClock, noteClockEvent, noteSyncCheck, type SyncClock } from '../lib/clockSync'
import { gateEdgeKeyOf } from '../lib/gateDevice'
import {
  applyTagChanges,
  autoxTimerTag,
  skidpadTimerTag,
  type TimerMode,
  type TimerTagMap
} from '../lib/timerTags'

export type DeviceStatus = 'ready' | 'needs_init' | 'error' | 'probing'

export type DeviceActivityKind = 'serial' | 'lora' | 'error'

export type AppSettings = {
  appEui: string
  appKey: string
  /** 0 = off, 1 = on (Ch.7 auto Join retry). */
  autoJoin: 0 | 1
  /** RP002-1.0.3 §2.1 common name; only AS923 implemented. */
  region: string
  /** AS923 uplink index: 0 = 923.2 MHz, 1 = 923.4 MHz. */
  ulChannel: number
  /** RP002-1.0.3 §2.10.3 AS923 data-rate index (DR0–DR5). */
  dataRate: number
  /** RP002-1.0.3 §2.10.3 TXPower encoding index (0–7). */
  txPower: number
  /** LinkADR NbTrans (1–15). */
  nbTrans: number
  /** Slave LinkCheck probe interval ms; 0 = off. */
  linkCheckIntervalMs: number
}

export type Device = {
  deviceCode: string
  comPath?: string
  serialNumber?: string
  role?: 'master' | 'slave'
  initialized?: boolean
  status: DeviceStatus
  probeError?: string
  serialConnected: boolean
  loraConnected: boolean
  lastRssi?: number
  lastSnr?: number
  lastEdRssi?: number
  lastEdSnr?: number
  lastProbeSeq?: number
  probeLost?: number
  lastEvt?: string
  lastTs?: string
  lastSeenSerialMs?: number
  lastSeenLoraMs?: number
  /** Ephemeral UI: last traffic flash timestamp (not restored from disk). */
  lastActivityAtMs?: number
  lastActivityKind?: DeviceActivityKind
  addedAtMs: number
  uid64?: string
  appEui?: string
  appKey?: string
  devEui?: string
  devAddr?: number
  joinIntervalMs?: number
  /** 0 = off, 1 = on. Migrated from joinIntervalMs. */
  autoJoin?: 0 | 1
  joined?: boolean
  otaaConfigured?: boolean
  /** Last polled `status` step (e.g. ok). */
  boardStep?: string
  /** Last polled `status` hint. */
  boardHint?: string
  /** Last polled link_ok. */
  linkOk?: boolean
}

export type NdjsonEvent = Record<string, unknown>

const STALE_MS = 30_000

/** Coerce legacy interval or flag to 0|1. */
export function normalizeAutoJoin(v: unknown): 0 | 1 {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n) || n <= 0) {
    return 0
  }
  return 1
}

/** Last 8 hex chars of a DevEUI. That is the board `device_code`. */
export function deviceCodeFromDevEui(devEui: string): string | undefined {
  const hex = devEui.replace(/[^0-9a-fA-F]/g, '')
  if (hex.length < 8) {
    return undefined
  }
  return hex.slice(-8).toLowerCase()
}

export function sameDeviceCode(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase()
}

/**
 * Master: heard on the radio within 30 s.
 * Slave: heard within three LinkCheck periods. Interval 0 means probes are off, so silence does not clear LoRa.
 */
export function deriveLoraConnected(
  d: Device,
  now = Date.now(),
  intervalMs = 5000
): boolean {
  if (d.lastSeenLoraMs == null) {
    return false
  }
  if (d.role !== 'slave') {
    return now - d.lastSeenLoraMs < STALE_MS
  }
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    return d.loraConnected
  }
  return now - d.lastSeenLoraMs < intervalMs * 3
}

export function deriveSerialConnected(d: Device, connectedPaths: string[]): boolean {
  return Boolean(d.comPath && connectedPaths.includes(d.comPath))
}

export function isSyntheticDeviceCode(deviceCode: string): boolean {
  return (
    deviceCode.startsWith('probing:') ||
    deviceCode.startsWith('needs_init:') ||
    deviceCode.startsWith('error:')
  )
}

export function provisionalDeviceCode(
  status: Exclude<DeviceStatus, 'ready'>,
  comPath: string
): string {
  return `${status}:${comPath}`
}

export function shortDeviceCode(deviceCode: string): string {
  if (isSyntheticDeviceCode(deviceCode)) {
    return ''
  }
  return deviceCode.slice(0, 8).toUpperCase()
}

export function formatDeviceCodeForDisplay(deviceCode: string): string {
  if (isSyntheticDeviceCode(deviceCode)) {
    return deviceCode
  }
  return deviceCode.toUpperCase()
}

export function displayDeviceTitle(device: Device): string {
  if (device.status === 'needs_init' || device.status === 'probing') {
    return 'New device'
  }
  if (device.status === 'error') {
    return 'Error'
  }
  return shortDeviceCode(device.deviceCode) || device.deviceCode
}

export type SkidpadSettings = {
  startFinishDeviceCode: string | null
  startFinishDevEui: string | null
  /** Next tag only when the photoeye hit gap is greater than this many milliseconds. */
  debounceMs: number
}

export type AppView = 'devices' | 'timesync' | 'timer' | 'logs' | 'settings'

type AppState = {
  view: AppView
  timerPage: 'chooser' | TimerMode
  /** Mode opened last. Only this mode times gate edges. Null until a mode is opened. */
  recordingMode: TimerMode | null
  /** Timer tags of this launch, saved beside the log file. Kept when old rows leave the screen. */
  logTags: TimerTagMap
  /** Why the last tag save failed. Null when tags are saved. */
  logTagsError: string | null
  /** What is known about each board's clock since the app opened. */
  syncClock: SyncClock
  devices: Device[]
  events: NdjsonEvent[]
  /** Absolute path of this launch's NDJSON log. Empty until the main process answers. */
  eventLogPath: string
  /** Cumulative count of events dropped when a session file passes its ceiling. */
  eventsDroppedTotal: number
  /** True while Time Sync drift sampling countdown is active — blocks leaving the view. */
  samplingSessionActive: boolean
  setSamplingSessionActive: (active: boolean) => void
  appSettings: AppSettings
  skidpadSettings: SkidpadSettings
  autoxSettings: AutoxSettings
  selectedDeviceCode: string | null
  showAddFlow: boolean
  connectedPaths: string[]
  masterDeviceCode: string | null
  /** Timer always opens on its chooser. */
  setView: (v: AppView) => void
  /** Opens a mode and moves recording to it. A live lap in the other mode is cleared. */
  openTimerMode: (mode: TimerMode) => void
  showTimerChooser: () => void
  noteSyncCheckDone: () => void
  setSelectedDeviceCode: (deviceCode: string | null) => void
  setShowAddFlow: (show: boolean) => void
  setPortStatus: (status: { connected: boolean; path: string; serialNumber?: string }) => void
  upsertDevice: (partial: Partial<Device> & { deviceCode: string }) => void
  removeDevice: (deviceCode: string) => void
  removeDevicesByComPath: (comPath: string) => void
  ingestEvent: (evt: NdjsonEvent) => void
  /** Recompute slave LoRa from the last probe and the LinkCheck period. */
  tickLoraLinks: () => void
  loadEventLogPath: () => Promise<void>
  persistDevices: () => Promise<void>
  loadDevices: () => Promise<void>
  loadAppSettings: () => Promise<void>
  saveAppSettings: (settings: AppSettings) => Promise<void>
  loadSkidpadSettings: () => Promise<void>
  saveSkidpadSettings: (settings: SkidpadSettings) => Promise<void>
  loadAutoxSettings: () => Promise<void>
  saveAutoxSettings: (settings: AutoxSettings) => Promise<void>
  skidpadSession: SkidpadSession
  resetSkidpadLive: () => void
  reassignSkidpadTag: (edgeKey: string, tag: SkidpadGateTag | null, spanRunId: number | null) => void
  autoxSession: AutoxSession
  startAutox: () => void
  resetAutoxLive: () => void
  editAutoxCourse: () => void
  setAutoxNodes: (nodeCount: number) => void
  insertAutoxNodeAt: (insertAt: number) => void
  removeAutoxNodeAt: (gateIndex: number) => void
  reassignAutoxTag: (edgeKey: string, gateIndex: number | null, spanRunId: number | null) => void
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

function activityFields(
  kind: DeviceActivityKind,
  now = Date.now()
): Pick<Device, 'lastActivityAtMs' | 'lastActivityKind'> {
  return { lastActivityAtMs: now, lastActivityKind: kind }
}

function activityKindForEvent(
  evtName: string | undefined,
  status?: DeviceStatus
): DeviceActivityKind {
  if (status === 'error' || evtName === 'probe_error' || evtName === 'error') {
    return 'error'
  }
  if (
    evtName === 'lw_join_ok' ||
    evtName?.startsWith('link_probe_') ||
    evtName === 'gate_edge' ||
    evtName === 'ping_ok' ||
    evtName === 'ping_echo_rx' ||
    evtName === 'ping_echo_tx'
  ) {
    return 'lora'
  }
  return 'serial'
}

function deriveMasterDeviceCode(devices: Device[]): string | null {
  return (
    devices.find(
      (device) =>
        device.role === 'master' &&
        device.status === 'ready' &&
        !isSyntheticDeviceCode(device.deviceCode)
    )?.deviceCode ?? null
  )
}

function normalizeDevice(raw: Partial<Device> & { deviceCode: string }): Device | null {
  if (!raw.deviceCode || typeof raw.deviceCode !== 'string') {
    return null
  }

  const status: DeviceStatus =
    raw.status ??
    (isSyntheticDeviceCode(raw.deviceCode)
      ? raw.deviceCode.startsWith('error:')
        ? 'error'
        : raw.deviceCode.startsWith('probing:')
          ? 'probing'
          : 'needs_init'
      : raw.initialized === false
        ? 'needs_init'
        : 'ready')

  return {
    deviceCode: raw.deviceCode,
    comPath: raw.comPath,
    serialNumber: raw.serialNumber,
    role: raw.role,
    initialized: raw.initialized,
    status,
    probeError: raw.probeError,
    serialConnected: Boolean(raw.serialConnected),
    loraConnected: Boolean(raw.loraConnected),
    lastRssi: raw.lastRssi,
    lastSnr: raw.lastSnr,
    lastEdRssi: raw.lastEdRssi,
    lastEdSnr: raw.lastEdSnr,
    lastProbeSeq: raw.lastProbeSeq,
    probeLost: raw.probeLost,
    lastEvt: raw.lastEvt,
    lastTs: raw.lastTs,
    lastSeenSerialMs: raw.lastSeenSerialMs,
    lastSeenLoraMs: raw.lastSeenLoraMs,
    addedAtMs: raw.addedAtMs ?? Date.now(),
    uid64: raw.uid64,
    appEui: raw.appEui,
    appKey: raw.appKey,
    devEui: raw.devEui,
    devAddr: raw.devAddr,
    autoJoin: normalizeAutoJoin(
      raw.autoJoin ?? (raw as { joinIntervalMs?: number }).joinIntervalMs ?? 1
    ),
    joined: raw.joined,
    otaaConfigured: raw.otaaConfigured,
    boardStep: raw.boardStep,
    boardHint: raw.boardHint,
    linkOk: raw.linkOk
  }
}

/** Slaves that can be assigned to a gate. */
export function readySlaves(devices: Device[]): Device[] {
  return devices.filter(
    (device) => device.role === 'slave' && device.status === 'ready' && !isSyntheticDeviceCode(device.deviceCode)
  )
}

/** For each AutoX gate, whether its photoeye is a ready slave. */
export function autoxGateReady(settings: AutoxSettings, devices: Device[]): boolean[] {
  const ready = new Set(readySlaves(devices).map((device) => device.deviceCode))
  return settings.gates.map((gate) => gate.deviceCode != null && ready.has(gate.deviceCode))
}

/** The other mode, when it has a lap running that opening `mode` would clear. */
export function runningOtherMode(
  mode: TimerMode,
  state: Pick<AppState, 'skidpadSession' | 'autoxSession'>
): TimerMode | null {
  const other: TimerMode = mode === 'skidpad' ? 'autox' : 'skidpad'
  return isTimerRunning(other, state) ? other : null
}

export function isTimerRunning(
  mode: TimerMode,
  state: Pick<AppState, 'skidpadSession' | 'autoxSession'>
): boolean {
  return mode === 'skidpad'
    ? state.skidpadSession.live.phase.startsWith('lap')
    : state.autoxSession.live.phase === 'running'
}

type GateState = Pick<
  AppState,
  'recordingMode' | 'skidpadSession' | 'skidpadSettings' | 'autoxSession' | 'autoxSettings' | 'devices' | 'logTags'
>

/** Times one edge in the recording mode. The other mode never sees it. */
export function noteGateEdge(
  state: GateState,
  evt: NdjsonEvent,
  nowMs: number
): Partial<Pick<AppState, 'skidpadSession' | 'autoxSession' | 'logTags'>> {
  const key = gateEdgeKeyOf(evt)
  const edgeUs = parseTsUsToEpochUs(strField(evt, 'ts_us') ?? '')
  if (!state.recordingMode || !key || edgeUs == null) {
    return {}
  }
  const hits = (deviceCode: string | null) =>
    deviceCode != null &&
    gateEdgeMatchesSlave(
      evt,
      state.devices.find((device) => device.deviceCode === deviceCode && device.role === 'slave')
    )

  if (state.recordingMode === 'skidpad') {
    if (!hits(state.skidpadSettings.startFinishDeviceCode)) {
      return {}
    }
    const before = state.skidpadSession
    const skidpadSession = applySkidpadGate(before, edgeUs, nowMs, key, state.skidpadSettings.debounceMs)
    const mark = skidpadSession.tags[key]
    return mark && mark !== before.tags[key]
      ? { skidpadSession, logTags: { ...state.logTags, [key]: skidpadTimerTag(mark) } }
      : { skidpadSession }
  }

  const gateIndex = state.autoxSettings.gates.findIndex((gate) => hits(gate.deviceCode))
  if (gateIndex < 0) {
    return {}
  }
  const before = state.autoxSession
  const autoxSession = applyAutoxGate(before, gateIndex, edgeUs, nowMs, key, state.autoxSettings.debounceMs)
  const mark = autoxSession.tags[key]
  return mark && mark !== before.tags[key]
    ? { autoxSession, logTags: { ...state.logTags, [key]: autoxTimerTag(mark, autoxSession.nodeCount) } }
    : { autoxSession }
}

/** Keys of the gate edges still on screen. */
function gateKeys(events: NdjsonEvent[]): Set<string> {
  const keys = new Set<string>()
  for (const event of events) {
    const key = event.evt === 'gate_edge' ? gateEdgeKeyOf(event) : null
    if (key) {
      keys.add(key)
    }
  }
  return keys
}

/** On-screen list only. The session file is append-only and keeps every line. */
const EVENT_LOG_LIMIT = 100_000
const EVENT_LOG_KEEP = 99_000

export const useAppStore = create<AppState>((set, get) => ({
  view: 'devices',
  timerPage: 'chooser',
  recordingMode: null,
  logTags: {},
  logTagsError: null,
  syncClock: createSyncClock(),
  devices: [],
  events: [],
  eventLogPath: '',
  eventsDroppedTotal: 0,
  samplingSessionActive: false,
  setSamplingSessionActive: (samplingSessionActive) => set({ samplingSessionActive }),
  appSettings: {
    appEui: '0000000000000000',
    appKey: '2B7E151628AED2A6ABF7158809CF4F3C',
    autoJoin: 1,
    region: 'AS923',
    ulChannel: 0,
    dataRate: 5,
    txPower: 0,
    nbTrans: 1,
    linkCheckIntervalMs: 5000
  },
  skidpadSettings: {
    startFinishDeviceCode: null,
    startFinishDevEui: null,
    debounceMs: DEFAULT_SKIDPAD_DEBOUNCE_MS
  },
  autoxSettings: normalizeAutoxSettings(null),
  skidpadSession: createSkidpadSession(),
  autoxSession: createAutoxSession(0),
  startAutox: () => set({ autoxSession: startAutoxSession(get().autoxSession) }),
  resetAutoxLive: () => set({ autoxSession: resetAutoxLiveState(get().autoxSession) }),
  editAutoxCourse: () => set({ autoxSession: unlockAutoxCourse(get().autoxSession) }),
  setAutoxNodes: (nodeCount) =>
    set({
      autoxSession: setAutoxNodeCount(get().autoxSession, nodeCount),
      autoxSettings: normalizeAutoxSettings({ ...get().autoxSettings, nodeCount })
    }),
  insertAutoxNodeAt: (insertAt) => {
    const settings = get().autoxSettings
    if (settings.nodeCount >= 7) {
      return
    }
    const gates = settings.gates.map((gate) => ({ ...gate }))
    const at = Math.max(1, Math.min(insertAt, settings.nodeCount + 1))
    gates.splice(at, 0, { deviceCode: null, devEui: null })
    set({
      autoxSession: insertAutoxNode(get().autoxSession, at),
      autoxSettings: normalizeAutoxSettings({ ...settings, nodeCount: settings.nodeCount + 1, gates })
    })
  },
  removeAutoxNodeAt: (gateIndex) => {
    const settings = get().autoxSettings
    if (gateIndex < 1 || gateIndex > settings.nodeCount) {
      return
    }
    const gates = settings.gates.filter((_, index) => index !== gateIndex)
    set({
      autoxSession: removeAutoxNode(get().autoxSession, gateIndex),
      autoxSettings: normalizeAutoxSettings({ ...settings, nodeCount: settings.nodeCount - 1, gates })
    })
  },
  // An edge belongs to one mode, so tagging it here clears it in Skidpad.
  reassignAutoxTag: (edgeKey, gateIndex, spanRunId) => {
    const { autoxSession, skidpadSession, logTags } = get()
    const nextAutox = reassignAutoxTagState(autoxSession, edgeKey, gateIndex, spanRunId)
    const nextSkidpad =
      gateIndex == null ? skidpadSession : reassignSkidpadTagState(skidpadSession, edgeKey, null, null)
    set({
      autoxSession: nextAutox,
      skidpadSession: nextSkidpad,
      logTags: applyTagChanges(
        applyTagChanges(logTags, skidpadSession.tags, nextSkidpad.tags, skidpadTimerTag),
        autoxSession.tags,
        nextAutox.tags,
        (mark) => autoxTimerTag(mark, nextAutox.nodeCount)
      )
    })
    saveLogTags()
  },
  resetSkidpadLive: () => set({ skidpadSession: resetSkidpadLiveState(get().skidpadSession) }),
  reassignSkidpadTag: (edgeKey, tag, spanRunId) => {
    const { autoxSession, skidpadSession, logTags } = get()
    const nextSkidpad = reassignSkidpadTagState(skidpadSession, edgeKey, tag, spanRunId)
    const nextAutox = tag == null ? autoxSession : reassignAutoxTagState(autoxSession, edgeKey, null, null)
    set({
      skidpadSession: nextSkidpad,
      autoxSession: nextAutox,
      logTags: applyTagChanges(
        applyTagChanges(logTags, autoxSession.tags, nextAutox.tags, (mark) =>
          autoxTimerTag(mark, nextAutox.nodeCount)
        ),
        skidpadSession.tags,
        nextSkidpad.tags,
        skidpadTimerTag
      )
    })
    saveLogTags()
  },
  selectedDeviceCode: null,
  showAddFlow: false,
  connectedPaths: [],
  masterDeviceCode: null,

  setView: (view) => set(view === 'timer' ? { view, timerPage: 'chooser' } : { view }),
  openTimerMode: (mode) => {
    const other = runningOtherMode(mode, get())
    set({
      timerPage: mode,
      recordingMode: mode,
      ...(other === 'skidpad' ? { skidpadSession: resetSkidpadLiveState(get().skidpadSession) } : {}),
      ...(other === 'autox' ? { autoxSession: resetAutoxLiveState(get().autoxSession) } : {})
    })
  },
  showTimerChooser: () => set({ timerPage: 'chooser' }),
  noteSyncCheckDone: () => set({ syncClock: noteSyncCheck(get().syncClock) }),
  setSelectedDeviceCode: (selectedDeviceCode) => set({ selectedDeviceCode }),
  setShowAddFlow: (showAddFlow) => set({ showAddFlow }),

  setPortStatus: ({ connected, path, serialNumber }) => {
    const connectedPaths = connected
      ? Array.from(new Set([...get().connectedPaths, path]))
      : get().connectedPaths.filter((p) => p !== path)

    const now = Date.now()
    const devices = get().devices.map((device) => {
      if (device.comPath !== path) {
        return device
      }
      return {
        ...device,
        serialNumber: serialNumber ?? device.serialNumber,
        serialConnected: connected,
        lastSeenSerialMs: connected ? now : device.lastSeenSerialMs,
        ...(connected ? activityFields('serial', now) : {})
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
        serialConnected,
        status: partial.status ?? devices[idx].status
      }
    } else {
      devices.push({
        deviceCode: partial.deviceCode,
        comPath: partial.comPath,
        serialNumber: partial.serialNumber,
        role: partial.role,
        initialized: partial.initialized,
        status: partial.status ?? 'ready',
        probeError: partial.probeError,
        serialConnected,
        loraConnected: partial.loraConnected ?? false,
        lastRssi: partial.lastRssi,
        lastSnr: partial.lastSnr,
        lastEdRssi: partial.lastEdRssi,
        lastEdSnr: partial.lastEdSnr,
        lastProbeSeq: partial.lastProbeSeq,
        probeLost: partial.probeLost,
        lastEvt: partial.lastEvt,
        lastTs: partial.lastTs,
        lastSeenSerialMs: partial.lastSeenSerialMs,
        lastSeenLoraMs: partial.lastSeenLoraMs,
        lastActivityAtMs: partial.lastActivityAtMs,
        lastActivityKind: partial.lastActivityKind,
        addedAtMs: partial.addedAtMs ?? now,
        uid64: partial.uid64,
        appEui: partial.appEui,
        appKey: partial.appKey,
        devEui: partial.devEui,
        devAddr: partial.devAddr,
        autoJoin: partial.autoJoin,
        joined: partial.joined,
        otaaConfigured: partial.otaaConfigured,
        boardStep: partial.boardStep,
        boardHint: partial.boardHint,
        linkOk: partial.linkOk
      })
    }

    const nextStatus = partial.status ?? (idx >= 0 ? devices[idx].status : 'ready')
    const masterDeviceCode =
      partial.role === 'master' &&
      nextStatus === 'ready' &&
      !isSyntheticDeviceCode(partial.deviceCode)
        ? partial.deviceCode
        : get().masterDeviceCode ?? deriveMasterDeviceCode(devices)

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

  tickLoraLinks: () => {
    const interval = get().appSettings.linkCheckIntervalMs
    const now = Date.now()
    let changed = false
    const devices = get().devices.map((device) => {
      if (device.role !== 'slave' || device.lastSeenLoraMs == null) {
        return device
      }
      const on = deriveLoraConnected(device, now, interval)
      if (device.loraConnected === on) {
        return device
      }
      changed = true
      return { ...device, loraConnected: on }
    })
    if (changed) {
      set({ devices })
    }
  },

  ingestEvent: (evt) => {
    const evtNameEarly = strField(evt, 'evt')
    set({
      syncClock: noteClockEvent(get().syncClock, evt, get().devices, get().masterDeviceCode, Date.now())
    })
    // Polled diagnostic — keep out of event log / activity flash, but update device card fields.
    if (evtNameEarly === 'status') {
      const comPath = strField(evt, 'comPath')
      const eventDeviceCode = strField(evt, 'device_code')
      let deviceCode = eventDeviceCode
      if (!deviceCode && comPath) {
        deviceCode = get().devices.find((d) => d.comPath === comPath)?.deviceCode
      }
      if (!deviceCode) {
        return
      }
      const patch: Partial<Device> & { deviceCode: string } = {
        deviceCode,
        boardStep: strField(evt, 'step'),
        boardHint: strField(evt, 'hint'),
        linkOk: boolField(evt, 'link_ok'),
        lastSeenSerialMs: Date.now()
      }
      const joined = boolField(evt, 'joined')
      if (joined != null) {
        patch.joined = joined
      }
      const role = strField(evt, 'role')
      if (role === 'master' || role === 'slave') {
        patch.role = role
      }
      get().upsertDevice(patch)
      return
    }

    const prev = get().events
    let events = [...prev, evt]
    let dropped = 0
    if (events.length > EVENT_LOG_LIMIT) {
      dropped = events.length - EVENT_LOG_KEEP
      events = events.slice(dropped)
    }
    void window.lapTimer.events.append(evt)
    set({
      events,
      eventsDroppedTotal: get().eventsDroppedTotal + dropped
    })

    if (evtNameEarly === 'gate_edge') {
      const noted = noteGateEdge(get(), evt, Date.now())
      set(noted)
      if (noted.logTags) {
        saveLogTags()
      }
    }
    if (dropped > 0) {
      const keys = gateKeys(events)
      set({
        skidpadSession: pruneSkidpadTags(get().skidpadSession, keys),
        autoxSession: pruneAutoxTags(get().autoxSession, keys)
      })
    }
    const evtName = evtNameEarly
    const ts = strField(evt, 'ts')
    const now = Date.now()
    const msg = strField(evt, 'msg')
    const comPath = strField(evt, 'comPath')
    const serialNumber = strField(evt, 'serialNumber')
    const eventDeviceCode = strField(evt, 'device_code')

    let deviceCode = eventDeviceCode
    if (!deviceCode && comPath) {
      deviceCode = get().devices.find((d) => d.comPath === comPath)?.deviceCode
    }
    const masterCode = get().masterDeviceCode
    if (
      !deviceCode &&
      masterCode &&
      (evtName?.startsWith('ping_') ||
        evtName?.startsWith('link_probe_') ||
        evtName === 'gate_edge' ||
        evtName === 'radio_init')
    ) {
      deviceCode = masterCode
    }
    if (!deviceCode) {
      return
    }

    // Empty device_code events should only update an existing provisional row, not invent a blank ready key.
    if (!eventDeviceCode && isSyntheticDeviceCode(deviceCode)) {
      const patchProvisional: Partial<Device> & { deviceCode: string } = {
        deviceCode,
        comPath,
        serialNumber,
        lastEvt: evtName,
        lastTs: ts,
        ...activityFields(activityKindForEvent(evtName), now)
      }
      const initialized = boolField(evt, 'initialized')
      if (initialized != null) {
        patchProvisional.initialized = initialized
      }
      if (msg === 'master' || msg === 'slave') {
        patchProvisional.role = msg
      }
      if (comPath && get().connectedPaths.includes(comPath)) {
        patchProvisional.serialConnected = true
        patchProvisional.lastSeenSerialMs = now
      }
      get().upsertDevice(patchProvisional)
      void get().persistDevices()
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
      if (initialized && !isSyntheticDeviceCode(deviceCode)) {
        patch.status = 'ready'
      } else if (!initialized) {
        patch.status = 'needs_init'
        patch.otaaConfigured = false
        patch.joined = false
      }
    }

    if (evtName === 'reset_ok') {
      const uid64 = strField(evt, 'uid64')
      if (uid64) {
        patch.uid64 = uid64
        patch.devEui = uid64
      }
    }

    if (msg === 'master' || msg === 'slave') {
      patch.role = msg
    }
    if (typeof evt.role === 'string' && (evt.role === 'master' || evt.role === 'slave')) {
      patch.role = evt.role
    }

    if (evtName === 'device') {
      const uid64 = strField(evt, 'uid64')
      const joinEui = strField(evt, 'join_eui')
      const devEui = strField(evt, 'dev_eui')
      const autoJoinRaw =
        numField(evt, 'lw_auto_join') ??
        numField(evt, 'auto_join') ??
        numField(evt, 'lw_join_interval_ms')
      const joined = boolField(evt, 'joined')
      const devAddr = numField(evt, 'dev_addr')
      if (uid64) {
        patch.uid64 = uid64
        patch.devEui = devEui ?? uid64
      }
      if (joinEui) {
        patch.appEui = joinEui
      }
      if (autoJoinRaw != null) {
        patch.autoJoin = normalizeAutoJoin(autoJoinRaw)
      }
      if (joined != null) {
        patch.joined = joined
      }
      if (devAddr != null) {
        patch.devAddr = devAddr
      }
    }

    if (evtName === 'lw_join_ok') {
      const devAddr = numField(evt, 'dev_addr')
      const joinEui = strField(evt, 'join_eui')
      const devEui = strField(evt, 'dev_eui')
      patch.joined = true
      patch.otaaConfigured = true
      if (devAddr != null) {
        patch.devAddr = devAddr
      }
      if (joinEui) {
        patch.appEui = joinEui
      }
      if (devEui) {
        patch.devEui = devEui
        patch.uid64 = devEui
      }
      patch.lastSeenLoraMs = now
      patch.loraConnected = true
    }

    if (evtName === 'lw_auto_join_cfg' || evtName === 'lw_join_interval_cfg') {
      const flag =
        numField(evt, 'lw_auto_join') ??
        numField(evt, 'auto_join') ??
        numField(evt, 'interval_ms')
      if (flag != null) {
        patch.autoJoin = normalizeAutoJoin(flag)
      }
    }

    const rssi = numField(evt, 'rssi')
    const snr = numField(evt, 'snr')

    if (evtName === 'link_probe_ul') {
      const probeDevAddr = numField(evt, 'dev_addr')
      const probeDevEui = strField(evt, 'dev_eui')?.toUpperCase()
      const edRssi = numField(evt, 'ed_rssi')
      const edSnr = numField(evt, 'ed_snr')
      const seq = numField(evt, 'seq')
      const masterCode = get().masterDeviceCode
      if (masterCode && rssi != null) {
        get().upsertDevice({
          deviceCode: masterCode,
          lastRssi: rssi,
          lastSnr: snr,
          lastSeenLoraMs: now,
          loraConnected: true,
          lastEvt: evtName,
          lastTs: ts,
          ...activityFields('lora', now)
        })
      }
      const knownSlaves = get().devices.filter(
        (d) => d.role === 'slave' && !isSyntheticDeviceCode(d.deviceCode)
      )
      const codeFromEui = probeDevEui ? deviceCodeFromDevEui(probeDevEui) : undefined
      let targetSlave =
        probeDevEui != null
          ? knownSlaves.find((d) => {
              const eui = (d.devEui ?? d.uid64)?.toUpperCase()
              return eui != null && eui === probeDevEui
            })
          : undefined
      if (!targetSlave && probeDevAddr != null) {
        targetSlave = knownSlaves.find((d) => d.devAddr === probeDevAddr)
      }
      if (!targetSlave && codeFromEui) {
        targetSlave = knownSlaves.find((d) => sameDeviceCode(d.deviceCode, codeFromEui))
      }
      if (!targetSlave && !probeDevEui && knownSlaves.length === 1) {
        targetSlave = knownSlaves[0]
      }
      if (!targetSlave && probeDevEui && codeFromEui) {
        get().upsertDevice({
          deviceCode: codeFromEui,
          role: 'slave',
          status: 'ready',
          initialized: true,
          devEui: probeDevEui,
          uid64: probeDevEui,
          devAddr: probeDevAddr,
          loraConnected: true,
          lastSeenLoraMs: now,
          lastEvt: evtName,
          lastTs: ts,
          lastEdRssi: edRssi,
          lastEdSnr: edSnr,
          lastProbeSeq: seq,
          probeLost: 0,
          joined: true,
          ...activityFields('lora', now)
        })
      } else if (targetSlave) {
        const slavePatch: Partial<Device> & { deviceCode: string } = {
          deviceCode: targetSlave.deviceCode,
          lastSeenLoraMs: now,
          loraConnected: true,
          lastEvt: evtName,
          lastTs: ts,
          ...activityFields('lora', now)
        }
        if (probeDevAddr != null) {
          slavePatch.devAddr = probeDevAddr
        }
        if (probeDevEui) {
          slavePatch.devEui = probeDevEui
          if (!targetSlave.uid64) {
            slavePatch.uid64 = probeDevEui
          }
        }
        if (edRssi != null) {
          slavePatch.lastEdRssi = edRssi
        }
        if (edSnr != null) {
          slavePatch.lastEdSnr = edSnr
        }
        if (seq != null) {
          const lastSeq = targetSlave.lastProbeSeq
          let lost = targetSlave.probeLost ?? 0
          if (lastSeq != null && seq > lastSeq + 1) {
            lost += seq - lastSeq - 1
          }
          slavePatch.lastProbeSeq = seq
          slavePatch.probeLost = lost
        }
        get().upsertDevice(slavePatch)
      }
    } else if (evtName === 'gate_edge') {
      const gateDevAddr = numField(evt, 'dev_addr')
      const gateDevEui = strField(evt, 'dev_eui')?.toUpperCase()
      const masterForGate = get().masterDeviceCode
      if (masterForGate) {
        get().upsertDevice({
          deviceCode: masterForGate,
          lastSeenLoraMs: now,
          loraConnected: true,
          lastEvt: evtName,
          lastTs: ts,
          ...activityFields('lora', now)
        })
      }
      const readySlaves = get().devices.filter(
        (d) => d.role === 'slave' && d.status === 'ready' && !isSyntheticDeviceCode(d.deviceCode)
      )
      let targetSlave =
        gateDevEui != null
          ? readySlaves.find((d) => {
              const eui = (d.devEui ?? d.uid64)?.toUpperCase()
              return eui != null && eui === gateDevEui
            })
          : undefined
      if (!targetSlave && gateDevAddr != null) {
        targetSlave = readySlaves.find((d) => d.devAddr === gateDevAddr)
      }
      if (!targetSlave && readySlaves.length === 1) {
        targetSlave = readySlaves[0]
      }
      if (targetSlave) {
        const slavePatch: Partial<Device> & { deviceCode: string } = {
          deviceCode: targetSlave.deviceCode,
          lastSeenLoraMs: now,
          loraConnected: true,
          lastEvt: evtName,
          lastTs: ts,
          ...activityFields('lora', now)
        }
        if (gateDevAddr != null) {
          slavePatch.devAddr = gateDevAddr
        }
        if (gateDevEui) {
          slavePatch.devEui = gateDevEui
          if (!targetSlave.uid64) {
            slavePatch.uid64 = gateDevEui
          }
        }
        get().upsertDevice(slavePatch)
      }
    } else if (
      (evtName === 'ping_ok' ||
        evtName === 'ping_echo_rx' ||
        evtName === 'ping_echo_tx') &&
      rssi != null
    ) {
      patch.lastRssi = rssi
      patch.lastSnr = snr
      patch.lastSeenLoraMs = now
      patch.loraConnected = true
    }

    if (comPath && get().connectedPaths.includes(comPath)) {
      patch.serialConnected = true
      patch.lastSeenSerialMs = now
    }

    if (comPath && eventDeviceCode && !isSyntheticDeviceCode(deviceCode)) {
      const provisional = get().devices.find(
        (d) => d.comPath === comPath && isSyntheticDeviceCode(d.deviceCode)
      )
      if (provisional) {
        get().removeDevice(provisional.deviceCode)
        patch.status = initialized === false ? 'needs_init' : 'ready'
      }
    }

    // link_probe_ul / gate_edge already flashed master/slave above
    if (evtName !== 'link_probe_ul' && evtName !== 'gate_edge') {
      Object.assign(patch, activityFields(activityKindForEvent(evtName, patch.status), now))
    } else if (deviceCode !== get().masterDeviceCode) {
      Object.assign(patch, activityFields('lora', now))
    }

    get().upsertDevice(patch)
    void get().persistDevices()
  },

  loadEventLogPath: async () => {
    const eventLogPath = await window.lapTimer.events.path()
    set({ eventLogPath })
  },
  persistDevices: async () => {
    const devices = get().devices.map(
      ({ lastActivityAtMs: _a, lastActivityKind: _k, ...rest }) => rest
    )
    await window.lapTimer.devices.save(devices)
  },

  loadDevices: async () => {
    const raw = await window.lapTimer.devices.load()
    const devices = (raw as Partial<Device>[])
      .map((d) => (d && typeof d.deviceCode === 'string' ? normalizeDevice(d as Device) : null))
      .filter((d): d is Device => d != null)
    const masterDeviceCode = deriveMasterDeviceCode(devices)
    set({ devices, masterDeviceCode })
  },

  loadAppSettings: async () => {
    const raw = await window.lapTimer.settings.load()
    const r = raw as AppSettings & { joinIntervalMs?: number }
    set({
      appSettings: {
        appEui: r.appEui,
        appKey: r.appKey,
        autoJoin: normalizeAutoJoin(r.autoJoin ?? r.joinIntervalMs ?? 1),
        region: r.region || 'AS923',
        ulChannel: r.ulChannel ?? 0,
        dataRate: typeof r.dataRate === 'number' ? r.dataRate : 5,
        txPower: typeof r.txPower === 'number' ? r.txPower : 0,
        nbTrans: typeof r.nbTrans === 'number' ? r.nbTrans : 1,
        linkCheckIntervalMs:
          typeof r.linkCheckIntervalMs === 'number' ? r.linkCheckIntervalMs : 5000
      }
    })
  },

  saveAppSettings: async (settings) => {
    await window.lapTimer.settings.save(settings)
    set({ appSettings: settings })
  },

  loadSkidpadSettings: async () => {
    const raw = await window.lapTimer.skidpadSettings.load()
    set({
      skidpadSettings: {
        startFinishDeviceCode: raw.startFinishDeviceCode ?? null,
        startFinishDevEui: raw.startFinishDevEui ?? null,
        debounceMs: normalizeSkidpadDebounceMs(raw.debounceMs)
      }
    })
  },

  saveSkidpadSettings: async (settings) => {
    await window.lapTimer.skidpadSettings.save(settings)
    set({ skidpadSettings: settings })
  },

  loadAutoxSettings: async () => {
    const raw = await window.lapTimer.autoxSettings.load()
    const autoxSettings = normalizeAutoxSettings(raw)
    const session = setAutoxNodeCount(createAutoxSession(autoxSettings.nodeCount), autoxSettings.nodeCount)
    set({
      autoxSettings,
      autoxSession: autoxGatesAssigned(autoxSettings) ? startAutoxSession(session) : session
    })
  },

  saveAutoxSettings: async (settings) => {
    const autoxSettings = normalizeAutoxSettings(settings)
    await window.lapTimer.autoxSettings.save(autoxSettings)
    const session = get().autoxSession
    set({
      autoxSettings,
      autoxSession:
        session.nodeCount === autoxSettings.nodeCount
          ? session
          : setAutoxNodeCount(session, autoxSettings.nodeCount)
    })
  }
}))

let tagSaveBusy = false
let tagSaveAgain = false

/** One save at a time. Changes made meanwhile go out together in the next one. */
function saveLogTags(): void {
  if (tagSaveBusy) {
    tagSaveAgain = true
    return
  }
  tagSaveBusy = true
  void window.lapTimer.events
    .saveTags(useAppStore.getState().logTags)
    .then((res) => (res.ok ? null : res.error ?? 'Unknown error'))
    .catch((err: unknown) => String(err))
    .then((logTagsError) => {
      useAppStore.setState({ logTagsError })
      tagSaveBusy = false
      if (tagSaveAgain) {
        tagSaveAgain = false
        saveLogTags()
      }
    })
}
