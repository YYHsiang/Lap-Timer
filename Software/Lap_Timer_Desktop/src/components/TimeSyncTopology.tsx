export type SyncDiagramMethod = 'test' | 'wired' | 'pc'

type Props = {
  method: SyncDiagramMethod
}

type Box = { x: number; y: number; w: number; h: number }
type Pt = { x: number; y: number }

const VB_W = 420
const VB_H = 108

const PC: Box = { x: 2, y: 34, w: 84, h: 36 }
const MASTER: Box = { x: 168, y: 34, w: 84, h: 36 }
const SLAVE: Box = { x: 334, y: 34, w: 84, h: 36 }

const GPIO_Y = MASTER.y + 11
const LORA_Y = MASTER.y + 25
const USB_Y = MASTER.y + MASTER.h / 2

function rightAt(box: Box, y: number): Pt {
  return { x: box.x + box.w, y }
}

function leftAt(box: Box, y: number): Pt {
  return { x: box.x, y }
}

function hLine(a: Pt, b: Pt): string {
  return `M ${a.x} ${a.y} H ${b.x}`
}

const USB_BUS_Y = 16

/** USB from the PC up and across, then down into the slave. */
function usbOverhead(pc: Box, slave: Box): string {
  const x1 = pc.x + pc.w / 2
  const x2 = slave.x + slave.w / 2
  return `M ${x1} ${pc.y} V ${USB_BUS_Y} H ${x2} V ${slave.y}`
}

function overheadLabelX(pc: Box, slave: Box): number {
  return (pc.x + pc.w / 2 + slave.x + slave.w / 2) / 2
}

function ariaLabel(method: SyncDiagramMethod): string {
  if (method === 'pc') return 'PC sync. USB from the PC to the master.'
  if (method === 'wired') {
    return 'Wired sync. USB from the PC to the master and the slave. GPIO 33 from the master to the slave. LoRa optional between the master and the slave.'
  }
  return 'Test sync. USB from the PC to the master and the slave. GPIO 33 from the master to the slave.'
}

function NodeCard({ box, title }: { box: Box; title: string }) {
  return (
    <g className="time-sync-node">
      <rect x={box.x} y={box.y} width={box.w} height={box.h} rx={8} className="time-sync-node-shape" />
      <text
        x={box.x + box.w / 2}
        y={box.y + box.h / 2}
        textAnchor="middle"
        dominantBaseline="central"
        className="time-sync-node-title"
      >
        {title}
      </text>
    </g>
  )
}

function WireLabel(props: { x: number; y: number; text: string; sub?: string }) {
  const { x, y, text, sub } = props
  const w = Math.max(sub ? 52 : 28, text.length * 5.6 + 12)
  const h = sub ? 24 : 14
  return (
    <g transform={`translate(${x} ${y})`} className="time-sync-wire-label">
      <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={7} className="time-sync-wire-label-bg" />
      <text y={sub ? -2 : 3.5} textAnchor="middle" className="time-sync-wire-label-text">
        {text}
      </text>
      {sub ? (
        <text y={8} textAnchor="middle" className="time-sync-wire-label-sub">
          {sub}
        </text>
      ) : null}
    </g>
  )
}

export function TimeSyncTopology({ method }: Props) {
  const linkSlave = method !== 'pc'
  const showGpio = method !== 'pc'
  const showLora = method === 'wired'

  const usbMasterA = rightAt(PC, USB_Y)
  const usbMasterB = leftAt(MASTER, USB_Y)
  const gpioA = rightAt(MASTER, GPIO_Y)
  const gpioB = leftAt(SLAVE, GPIO_Y)
  const loraA = rightAt(MASTER, LORA_Y)
  const loraB = leftAt(SLAVE, LORA_Y)

  return (
    <svg
      className="time-sync-topology-svg"
      viewBox={`0 0 ${VB_W} ${VB_H}`}
      role="img"
      aria-label={ariaLabel(method)}
    >
      <path d={hLine(usbMasterA, usbMasterB)} className="time-sync-wire" />
      {linkSlave ? <path d={usbOverhead(PC, SLAVE)} className="time-sync-wire" /> : null}
      {showGpio ? <path d={hLine(gpioA, gpioB)} className="time-sync-wire" /> : null}
      {showLora ? <path d={hLine(loraA, loraB)} className="time-sync-wire is-dashed" /> : null}

      <NodeCard box={PC} title="PC" />
      <NodeCard box={MASTER} title="Master" />
      <NodeCard box={SLAVE} title="Slave" />

      <WireLabel x={(usbMasterA.x + usbMasterB.x) / 2} y={USB_Y} text="USB" />
      {linkSlave ? (
        <WireLabel x={overheadLabelX(PC, SLAVE)} y={USB_BUS_Y} text="USB" />
      ) : null}
      {showGpio ? <WireLabel x={(gpioA.x + gpioB.x) / 2} y={GPIO_Y} text="GPIO 33" /> : null}
      {showLora ? (
        <WireLabel x={(loraA.x + loraB.x) / 2} y={LORA_Y + 16} text="LoRa" sub="optional" />
      ) : null}
    </svg>
  )
}
