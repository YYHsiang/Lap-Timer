import type { LogFilter } from './lib/logExport'
import type { TimerTagMap } from './lib/timerTags'

export {}

declare global {
  interface Window {
    lapTimer: {
      serial: {
        list: () => Promise<
          { path: string; manufacturer?: string; serialNumber?: string }[]
        >
        open: (path: string) => Promise<{ ok: boolean; error?: string }>
        close: (path?: string) => Promise<{ ok: boolean }>
        writeLine: (path: string, cmd: string) => Promise<{ ok: boolean; error?: string }>
        onLine: (cb: (obj: Record<string, unknown>) => void) => () => void
        onRaw: (
          cb: (raw: { comPath: string; serialNumber?: string; line: string }) => void
        ) => () => void
        onStatus: (
          cb: (s: { connected: boolean; path: string; serialNumber?: string }) => void
        ) => () => void
      }
      devices: {
        load: () => Promise<unknown[]>
        save: (devices: unknown[]) => Promise<{ ok: boolean }>
      }
      settings: {
        load: () => Promise<{
          appEui: string
          appKey: string
          autoJoin: 0 | 1
          region: string
          ulChannel: number
          dataRate: number
          txPower: number
          nbTrans: number
          linkCheckIntervalMs: number
        }>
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
        }) => Promise<{ ok: boolean }>
      }
      events: {
        path: () => Promise<string>
        append: (evt: Record<string, unknown>) => Promise<{ ok: boolean }>
        saveTags: (tags: TimerTagMap) => Promise<{ ok: boolean; error?: string }>
        sessions: () => Promise<{ name: string; sizeBytes: number }[]>
        readSession: (name: string) => Promise<{
          ok: boolean
          error?: string
          events?: Record<string, unknown>[]
          total?: number
          tags?: TimerTagMap
        }>
        exportCsv: (
          name: string,
          filter: LogFilter,
          tags?: TimerTagMap
        ) => Promise<{ ok: boolean; cancelled?: boolean; path?: string; rows?: number; error?: string }>
      }
      skidpadSettings: {
        load: () => Promise<{
          startFinishDeviceCode: string | null
          startFinishDevEui: string | null
          debounceMs: number
        }>
        save: (settings: {
          startFinishDeviceCode: string | null
          startFinishDevEui: string | null
          debounceMs: number
        }) => Promise<{ ok: boolean }>
      }
      autoxSettings: {
        load: () => Promise<{
          nodeCount: number
          gates: { deviceCode: string | null; devEui: string | null }[]
          debounceMs: number
        }>
        save: (settings: {
          nodeCount: number
          gates: { deviceCode: string | null; devEui: string | null }[]
          debounceMs: number
        }) => Promise<{ ok: boolean }>
      }
    }
  }
}
