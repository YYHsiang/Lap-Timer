type BoardRole = 'master' | 'slave'

export type BoardInfo = {
  deviceCode: string
  initialized: boolean
  role?: BoardRole
  uid64?: string
  devEui?: string
  appEui?: string
  autoJoin?: 0 | 1
  joined?: boolean
  devAddr?: number
}

function strField(obj: Record<string, unknown>, key: string): string | undefined {
  const v = obj[key]
  return typeof v === 'string' ? v : undefined
}

function boolField(obj: Record<string, unknown>, key: string): boolean | undefined {
  const v = obj[key]
  return typeof v === 'boolean' ? v : undefined
}

function numField(obj: Record<string, unknown>, key: string): number | undefined {
  const v = obj[key]
  return typeof v === 'number' ? v : undefined
}

function normalizeAutoJoin(v: number | undefined): 0 | 1 | undefined {
  if (v == null) {
    return undefined
  }
  return v > 0 ? 1 : 0
}

export async function queryBoard(
  comPath: string,
  timeoutMs = 2500
): Promise<BoardInfo> {
  return new Promise<BoardInfo>((resolve, reject) => {
    let deviceCode: string | undefined
    let initialized = false
    let role: BoardRole | undefined
    let uid64: string | undefined
    let devEui: string | undefined
    let appEui: string | undefined
    let autoJoin: 0 | 1 | undefined
    let joined: boolean | undefined
    let devAddr: number | undefined
    let sawDeviceEvent = false

    const finish = () => {
      if (sawDeviceEvent && role) {
        cleanup()
        resolve({
          deviceCode: deviceCode ?? '',
          initialized,
          role,
          uid64,
          devEui,
          appEui,
          autoJoin,
          joined,
          devAddr
        })
      }
    }

    let unsub: () => void
    let timer: number

    const cleanup = () => {
      clearTimeout(timer)
      unsub()
    }

    unsub = window.lapTimer.serial.onLine((evt) => {
      if (String(evt.comPath ?? '') !== comPath) {
        return
      }
      const evtName = strField(evt, 'evt')
      if (evtName === 'device') {
        sawDeviceEvent = true
        deviceCode = strField(evt, 'device_code')
        initialized = boolField(evt, 'initialized') ?? false
        uid64 = strField(evt, 'uid64')
        devEui = strField(evt, 'dev_eui')
        appEui = strField(evt, 'join_eui')
        autoJoin = normalizeAutoJoin(
          numField(evt, 'lw_auto_join') ?? numField(evt, 'lw_join_interval_ms')
        )
        joined = boolField(evt, 'joined')
        devAddr = numField(evt, 'dev_addr')
      }
      if (evtName === 'role') {
        const msg = strField(evt, 'msg')
        if (msg === 'master' || msg === 'slave') {
          role = msg
          const dc = strField(evt, 'device_code')
          if (dc !== undefined) {
            deviceCode = dc
          }
          const init = boolField(evt, 'initialized')
          if (init !== undefined) {
            initialized = init
          }
          sawDeviceEvent = true
        }
      }
      if (evtName === 'role_set') {
        const value = strField(evt, 'role')
        if (value === 'master' || value === 'slave') {
          role = value
          const dc = strField(evt, 'device_code')
          if (dc !== undefined) {
            deviceCode = dc
          }
          const init = boolField(evt, 'initialized')
          if (init !== undefined) {
            initialized = init
          }
          sawDeviceEvent = true
        }
      }
      finish()
    })

    timer = window.setTimeout(() => {
      cleanup()
      reject(new Error('Timed out waiting for device identity'))
    }, timeoutMs)

    void (async () => {
      const deviceRes = await window.lapTimer.serial.writeLine(comPath, 'device')
      if (!deviceRes.ok) {
        cleanup()
        reject(new Error(deviceRes.error ?? 'device query failed'))
        return
      }
      const roleRes = await window.lapTimer.serial.writeLine(comPath, 'role')
      if (!roleRes.ok) {
        cleanup()
        reject(new Error(roleRes.error ?? 'role query failed'))
      }
    })()
  })
}

export type BoardStatus = {
  sdOk: boolean
  initialized: boolean
  radioOk: boolean
  lwReady: boolean
  role?: BoardRole
  joined?: boolean
  listening?: boolean
  autoJoin?: 0 | 1
  linkOk?: boolean
  band?: string
  devAddr?: number
  /** Drift compensation present on SD / loaded into soft clock. */
  driftValid?: boolean
  driftRate1000?: number
  step: string
  hint: string
}

export async function queryStatus(comPath: string, timeoutMs = 2500): Promise<BoardStatus> {
  return new Promise<BoardStatus>((resolve, reject) => {
    let unsub: () => void
    let timer: number

    const cleanup = () => {
      clearTimeout(timer)
      unsub()
    }

    unsub = window.lapTimer.serial.onLine((evt) => {
      if (String(evt.comPath ?? '') !== comPath) {
        return
      }
      if (strField(evt, 'evt') !== 'status') {
        return
      }
      const role = strField(evt, 'role')
      cleanup()
      resolve({
        sdOk: boolField(evt, 'sd_ok') ?? false,
        initialized: boolField(evt, 'initialized') ?? false,
        radioOk: boolField(evt, 'radio_ok') ?? false,
        lwReady: boolField(evt, 'lw_ready') ?? false,
        role: role === 'master' || role === 'slave' ? role : undefined,
        joined: boolField(evt, 'joined'),
        listening: boolField(evt, 'listening'),
        autoJoin: normalizeAutoJoin(numField(evt, 'auto_join')),
        linkOk: boolField(evt, 'link_ok'),
        band: strField(evt, 'band'),
        devAddr: numField(evt, 'dev_addr'),
        driftValid: boolField(evt, 'drift_valid'),
        driftRate1000: numField(evt, 'drift_rate_1000'),
        step: strField(evt, 'step') ?? 'ok',
        hint: strField(evt, 'hint') ?? 'ready'
      })
    })

    timer = window.setTimeout(() => {
      cleanup()
      reject(new Error('Timed out waiting for status'))
    }, timeoutMs)

    void (async () => {
      const res = await window.lapTimer.serial.writeLine(comPath, 'status')
      if (!res.ok) {
        cleanup()
        reject(new Error(res.error ?? 'status query failed'))
      }
    })()
  })
}
