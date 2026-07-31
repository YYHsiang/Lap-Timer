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
        write: (path: string, data: string) => Promise<{ ok: boolean; error?: string }>
        onLine: (cb: (obj: Record<string, unknown>) => void) => () => void
        onRaw: (
          cb: (raw: { comPath: string; serialNumber?: string; line: string }) => void
        ) => () => void
        onData: (
          cb: (chunk: { comPath: string; serialNumber?: string; data: string }) => void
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
          joinIntervalMs: number
          region: string
          ulChannel: number
        }>
        save: (settings: {
          appEui: string
          appKey: string
          joinIntervalMs: number
          region: string
          ulChannel: number
        }) => Promise<{ ok: boolean }>
      }
    }
  }
}
