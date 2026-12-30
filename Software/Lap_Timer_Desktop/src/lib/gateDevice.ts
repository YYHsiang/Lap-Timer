/** Who sent an event, and which photoeye a gate edge came from. */

import { gateEdgeMatchesSlave, gateEdgeTagKey } from './skidpadRun'

type Evt = Record<string, unknown>

type SlaveIdentity = {
  deviceCode: string
  role?: string
  devEui?: string | null
  uid64?: string | null
  devAddr?: number | null
}

function str(evt: Evt, key: string): string | undefined {
  const v = evt[key]
  return typeof v === 'string' ? v : undefined
}

/** Tag key of a `gate_edge`. Null when the line has no `ts_us`. */
export function gateEdgeKeyOf(evt: Evt): string | null {
  const tsUs = str(evt, 'ts_us')
  if (!tsUs) {
    return null
  }
  return gateEdgeTagKey(
    tsUs,
    str(evt, 'dev_eui'),
    typeof evt.dev_addr === 'number' ? evt.dev_addr : undefined,
    str(evt, 'device_code')
  )
}

/** Photoeye code carried by the line itself. The master writes `gate_edge`, so its own code is not used. */
export function photoeyeCodeOf(evt: Evt): string | null {
  const name = str(evt, 'evt')
  if (name === 'gate_edge' || name === 'link_probe_ul') {
    const eui = str(evt, 'dev_eui') ?? ''
    return eui.length >= 8 ? eui.slice(-8).toUpperCase() : null
  }
  if (name === 'gate_edge_local') {
    const code = str(evt, 'device_code')
    return code ? code.slice(0, 8).toUpperCase() : null
  }
  return null
}

/** Raw data label: the slave that was hit, never the master that forwarded the edge. */
export function rawDeviceLabel(evt: Evt, devices: SlaveIdentity[]): string {
  const slave = devices.find((device) => device.role === 'slave' && gateEdgeMatchesSlave(evt, device))
  if (slave?.deviceCode) {
    return slave.deviceCode.slice(0, 8).toUpperCase()
  }
  return photoeyeCodeOf(evt) ?? '—'
}
