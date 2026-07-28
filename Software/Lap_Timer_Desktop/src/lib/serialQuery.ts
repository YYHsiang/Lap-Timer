type BoardRole = 'master' | 'slave'

export type BoardInfo = {
  deviceCode: string
  initialized: boolean
  role?: BoardRole
}

function strField(obj: Record<string, unknown>, key: string): string | undefined {
  const v = obj[key]
  return typeof v === 'string' ? v : undefined
}

function boolField(obj: Record<string, unknown>, key: string): boolean | undefined {
  const v = obj[key]
  return typeof v === 'boolean' ? v : undefined
}

export async function queryBoard(
  comPath: string,
  timeoutMs = 2500
): Promise<BoardInfo> {
  return new Promise<BoardInfo>((resolve, reject) => {
    let deviceCode: string | undefined
    let initialized = false
    let role: BoardRole | undefined
    let sawDeviceEvent = false

    const finish = () => {
      if (sawDeviceEvent && role) {
        cleanup()
        resolve({ deviceCode: deviceCode ?? '', initialized, role })
      }
    }

    const cleanup = () => {
      clearTimeout(timer)
      unsub()
    }

    const unsub = window.lapTimer.serial.onLine((evt) => {
      if (String(evt.comPath ?? '') !== comPath) {
        return
      }
      const evtName = strField(evt, 'evt')
      if (evtName === 'device') {
        sawDeviceEvent = true
        deviceCode = strField(evt, 'device_code')
        initialized = boolField(evt, 'initialized') ?? false
      }
      if (evtName === 'role') {
        const msg = strField(evt, 'msg')
        if (msg === 'master' || msg === 'slave') {
          role = msg
        }
      }
      if (evtName === 'role_set') {
        const value = strField(evt, 'role')
        if (value === 'master' || value === 'slave') {
          role = value
        }
      }
      finish()
    })

    const timer = window.setTimeout(() => {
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
