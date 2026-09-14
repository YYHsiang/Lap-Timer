# Lap Timer — Hardware Datasheet

Living document for the Lap Timer PCB / power / connector stack (Altium: `Lap_Timer_Hardware`).  
Update when rails, connectors, or major parts change.

| Item | Value |
|------|-------|
| Project | `Hardware/Lap_Timer_Hardware` |
| MCU module | Teensy 4.1 |
| Radio | Seeed Wio SX1262 |
| Board sensors | BME280, MLX90614 |
| GNSS (optional) | **u-blox NEO-M8N** breakout (SMA/IPEX) via 5-pin socket — UART **Serial8** + **PPS** ([§7.5](#75-gnss-neo-m8n), [§11](#11-timing-io-sync-hub--gnss)) |
| Wired sync hub | **`J_SYNC`** Würth **61300211021** (WR-PHD angled 2P): pin 1 → Teensy **33**, pin 2 → **GND** ([§7.6](#76-wired-sync-hub-j_sync)) |
| Beam input | NPN photoeye via M8 or M12 (paralleled; `J_SENS_SEL` + 1 kΩ + `INPUT_PULLUP`) |
| USB | USB-C receptacle + PD sink (power); data via **P2** 3P to Teensy Micro-USB; `+5V` → **`VIN`** + **`VUSB`** (pin 68) |
| RTC backup | **Removed** — no CR2032 / holder; Teensy **`VBAT`** left **NC** ([§7.4](#74-rtc-coin-cell-vbat--removed)) |

---

## Table of contents

1. [System overview](#1-system-overview)
2. [Power rails](#2-power-rails)
3. [Rail topology options](#3-rail-topology-options)
4. [USB-C and PD](#4-usb-c-and-pd)
    - [Programming / CDC (P2 + VUSB)](#programming--cdc-p2--vusb)
    - [TPS25730D GPIO / I2C](#tps25730d-gpio--i2c)
5. [Photoelectric sensor (M8 / M12)](#5-photoelectric-sensor-m8--m12)
6. [Current budget](#6-current-budget)
7. [Product selection](#7-product-selection)
    - 7.1 [+3.3 V buck (Table A)](#71-33-v-buck-table-a)
    - 7.2 [+5 V buck (Table B)](#72-5-v-buck-table-b)
    - 7.2.1 [Dual TPSM33615FRDNR connections](#721-dual-tpsm33615frdnr-connections)
    - 7.3 [Photoeye (NPN)](#73-photoeye-npn)
    - 7.4 [RTC coin cell (VBAT) — removed](#74-rtc-coin-cell-vbat--removed)
    - 7.5 [GNSS (NEO-M8N)](#75-gnss-neo-m8n)
    - 7.6 [Wired sync hub (`J_SYNC`)](#76-wired-sync-hub-j_sync)
8. [5 V PD fallback](#8-5-v-pd-fallback)
9. [Status LEDs](#9-status-leds)
10. [Board I2C (BME280 / MLX90614)](#10-board-i2c-bme280--mlx90614)
11. [Timing I/O (sync hub / GNSS)](#11-timing-io-sync-hub--gnss)
12. [I/O notes](#12-io-notes)
13. [Revision history](#13-revision-history)

---

## 1. System overview

```text
USB-C ──► TPS25730D ──► PPHV (prefer 12 V, fallback 5 V)
                          │
                          ├─► TPSM33615FRDNR ──► +5V  ──► Teensy 4.1 VIN + VUSB
                          ├─► TPSM33615FRDNR ──► +3V3 ──► SX1262, BME280, MLX90614 (, GNSS if direct-3V3)
                          └─► PPHV / 12 V ──► M8 / M12 photoelectric sensor

CR2032 / VBAT holder ──► **removed** (Teensy `VBAT` NC)

USB-C D+/D− ──► P2 (3P) ──► Teensy Micro-USB (programming / CDC)
Board +5V ──► Teensy VIN (pin 55) and VUSB (pin 68)
GNSS (opt.) ──► 5P socket ──► Teensy Serial8 (34/35) + PPS (36)
J_SYNC (2P) ──► Teensy pin 33 + GND ──► external sync hub (multi-board Phase A / Test)
```

| Domain | Voltage | Loads |
|--------|---------|--------|
| **PPHV** | 5–12 V (PD) | Sensor supply; VIN of both TPSM33615FRDNR |
| **+5 V** | 5 V | Teensy **`VIN`** + Teensy **`VUSB`** (serial); GNSS breakout **VCC** if onboard LDO needs 5 V |
| **+3.3 V** | 3.3 V | Wio-SX1262, BME280, MLX90614, pullups / logic; GNSS **VCC** if breakout is direct-3.3 V |
| **GND** | 0 V | Common |

Teensy uses its **onboard 3.3 V regulator** for the MCU. Do **not** back-feed the Teensy `3.3V` pin from the board 3.3 V rail unless the module is modified for external 3.3 V.

---

## 2. Power rails

| Rail net | Nominal | Source | Consumers |
|----------|---------|--------|-----------|
| `PPHV` | 12 V prefer (5 V fallback) | TPS25730D `PPHV` | Photoelectric `SENS_V+`; both buck VIN |
| `+5V` | 5.0 V | **TPSM33615FRDNR** from `PPHV` (see §7.2) | Teensy 4.1 **`VIN`** (55) and **`VUSB`** (68); GNSS VCC if breakout LDO needs 5 V ([§7.5](#75-gnss-neo-m8n)) |
| `+3V3` | 3.3 V | **TPSM33615FRDNR** from `PPHV` (see §7.1) — **not** from `+5V` | SX1262, BME280, MLX90614, I2C pullups; GNSS if direct-3.3 V ([§7.5](#75-gnss-neo-m8n)) |
| `SENS_V+` | = `PPHV` (12 V class) | Tied to `PPHV` (fused/protected as needed) | M8 pin 1 ∥ M12 pin 1 |
| `SENS_GND` | GND | Plane | M8 pin 3 ∥ M12 pin 3 |
| `SENS_IO2` | NPN complementary / NO–NC (optional) | M8 pin 2 ∥ M12 pin 2 | `J_SENS_SEL` pin 1 |
| `SENS_OUT` | NPN main output | M8 pin 4 ∥ M12 pin 4 | `J_SENS_SEL` pin 3 |
| `SENS_MCU` | Selected NPN (after jumper) | `J_SENS_SEL` pin 2 | 1 kΩ series → Teensy GPIO (`INPUT_PULLUP`) |
| `LDO_3V3_PD` | ~3.3 V | TPS25730D `LDO_3V3` | **PD-local only** (~5 mA: ADCIN straps, PD pullups, **FAULT_IN 10 kΩ**). **Not** board `+3V3`. |
| `VBAT` | — | **NC** — no coin cell ([§7.4](#74-rtc-coin-cell-vbat--removed)) | Teensy **`VBAT`** left open; no SNVS holdover when `VIN`/`VUSB` off |

### Explicit non-goals (this revision)

- No 24 V boost rail (sensor runs from PD 12 V; **NPN** 12–24 VDC cuboid through-beam — [§7.3](#73-photoeye-npn))
- No pack / charger on `PPHV` yet (optional later footprint on the USB → `PPHV` power path)
- **No RTC coin cell** on Teensy **`VBAT`** (holder / CR2032 removed — [§7.4](#74-rtc-coin-cell-vbat--removed))
- TPS25730D `LDO_3V3` is **not** a system 3.3 V supply

---

## 3. Rail topology options

Both options keep **Teensy on +5 V** and **peripherals on +3.3 V**. **Locked: Option 1** — two **TPSM33615FRDNR** from `PPHV`. Do **not** cascade the 3.3 V module from `+5V`.

### Option 1 — Dual buck from PPHV (parallel) — **locked**

`PPHV` feeds **two independent** `TPSM33615FRDNR` modules.

```text
PPHV ──► TPSM33615FRDNR  ──► +5V  ──► Teensy VIN + VUSB
PPHV ──► TPSM33615FRDNR  ──► +3V3 ──► SX1262, BME280, MLX90614
PPHV ────────────────────────────────► SENS_V+ (photoeye)
```

| Pros | Cons |
|------|------|
| One module SKU ×2; same footprint / layout | Two 36 V modules (3.3 V is over-specified) |
| 5 V fault does not take down 3.3 V | 12→3.3 light-load η vs a 5.5 V-class 5→3.3 part |
| 3.3 V still regulates on 5 V PD (`VIN` ≈ 5 V) | — |
| Independent EN / PGOOD sequencing | — |

**Selected:** TI **TPSM33615FRDNR** ×2 — see §7.1 / §7.2 / [§7.2.1](#721-dual-tpsm33615frdnr-connections).

### Option 2 — Cascaded (PPHV → 5 V → 3.3 V) — **not selected**

`PPHV` feeds the **5 V buck**; board **3.3 V buck takes +5 V** as input.

```text
PPHV ──► 5 V buck ──► +5V ──► Teensy VIN + VUSB
                       │
                       └──► 3.3 V buck ──► +3V3 ──► SX1262, BME280, MLX90614
PPHV ─────────────────────────────────────────────► SENS_V+ (photoeye)
```

| Pros | Cons |
|------|------|
| 5→3.3 buck is efficient and common | 3.3 V loads add to 5 V buck current |
| One high-voltage (12 V) converter only | Teensy + peripherals share upstream 5 V capacity |
| Often smaller / cheaper 3.3 V stage | 5 V sag under LoRa TX affects both domains |

Was the 2026-08-06 lock (**TPSM33615RDNR** + **TPSM828511**). Superseded: BOM unification on the F-variant 33615, independent rails, 3.3 V not behind 5 V dropout.

### Option comparison (sizing)

| Quantity | Option 1 (**locked**) | Option 2 (not selected) |
|----------|----------------------|-------------------------|
| 5 V buck input | Teensy only (~0.15 A @ 5 V) | Teensy + 3.3 V stage input |
| 5 V buck design | ≥ **0.5 A** | ≥ **1 A** (Teensy + ~0.3 A_equiv from 3.3 V peak) |
| 3.3 V buck input | `PPHV` (5–12 V) | `+5V` |
| 3.3 V buck design | ≥ **0.5 A** @ 3.3 V | ≥ **0.5 A** @ 3.3 V |

---

## 4. USB-C and PD

| Part | P/N / notes |
|------|-------------|
| Receptacle | Same Sky **UJ32-C-H-G-DSMT-3-P24-TR** (USB Type-C, horizontal hybrid mount, USB 3.2 Gen 1, 5 A / 48 V) — [datasheet](https://www.sameskydevices.com/product/resource/uj32-c-h-g-dsmt-3-p24-tr.pdf) |
| PD controller | TI **TPS25730DREFR** (sink-only, integrated `PPHV` path, pin-strap config) |
| System power out | TPS25730D **`PPHV`** (not `LDO_3V3`) |
| PD strap (locked) | Min **5 V**, max **12 V**; operating **0 A**, maximum **1.5 A** — see ADCIN table below |
| USB 2.0 data | `Dp1`∥`Dp2` → `USB_D+`; `Dn1`∥`Dn2` → `USB_D−` → **P2** 3P → Teensy **Micro-USB** (not IC1 pins 50/51) |
| USB 5 V (serial) | Board **`+5V`** → Teensy **`VIN`** (pin 55) and **`VUSB`** (pin 68). Do **not** tie `VUSB` to `PPHV` or USB-C `VBUS` |
| Data pigtail | **P2** Würth **61300311121** 3P 2.54 mm: pin 1 `D−`, pin 2 `D+`, pin 3 `GND` (no `+5V` on the header) |
| CC | Connector `A5` → `CC1`; `B5` (VCONN) → `CC2` (no external 5.1 kΩ when using TPS25730) |

**USB-C receptacle notes (locked):**

- **Not drop-in** vs the previous Würth **632723300011** — use the Same Sky recommended land pattern / 3D in `Lap_Timer_Hardware`.
- This `-3-` variant datasheet targets **1.0 mm** PCB thickness; if the board is **1.6 mm**, verify hybrid peg length or pick the matching UJ32 thickness variant before fab.
- Operating temperature **−25…85 °C** (narrower than Würth −40…105 °C).
- SuperSpeed is Gen 1 (5 Gbps); this board uses USB 2.0 data via **P2** + PD on `PPHV` — acceptable.
- TPS25730D / CC / P2 wiring unchanged.

Data on **P2**; USB 5 V on Teensy **`VUSB`**. Pin 68 is **not** paired with pins 50/51.

```mermaid
flowchart LR
  USBC["USB-C"]
  PD["TPS25730 PPHV"]
  Buck["+5V buck"]
  P2["P2 3P D+ D- GND"]
  uUSB["Teensy Micro-USB"]
  VIN["IC1 pin 55 VIN"]
  VUSB["IC1 pin 68 VUSB"]
  Host["IC1 pins 50/51 D+/D- NC"]

  USBC -->|"VBUS"| PD --> Buck
  Buck --> VIN
  Buck --> VUSB
  USBC -->|"D+ D-"| P2 --> uUSB
  Host -.->|"USB host leave NC"| uUSB
```

On Teensy 4.1, Micro-USB VBUS **is** the `VUSB` net. Tying pin 68 to board `+5V` powers that net (and Micro-USB VBUS) without a VBUS wire in the P2 cable. Pins **50/51** are USB **host** — keep **NC**. Programming stays USB-C → P2 → **module Micro-USB**. Keep **GND on P2** (do not go to 2-pin).

**ADCIN pin straps** (sampled at boot; [SLVSGP9](https://www.ti.com/lit/ds/symlink/tps25730.pdf) Tables 8-1 / 8-4 / 8-5 / 8-6). Dividers use TPS25730 **`LDO_3V3`**, not board `+3V3`. E24 **1%**.

```text
LDO_3V3
   │
   ├── 160 kΩ ──┬── ADCIN2 (max 12 V, decode 3)
   │            └── 39 kΩ ── GND
   │
ADCIN1 ── GND          (min 5 V, decode 0)
ADCIN3 ── GND          (op 0 A)
ADCIN4 ── GND          (max 1.5 A)
```

| Pin | Connection | Decode | Meaning |
|-----|------------|--------|---------|
| **ADCIN1** | Tie to **GND** (no divider) | 0 | Minimum voltage **5 V** |
| **ADCIN2** | **160 kΩ** to `LDO_3V3`, **39 kΩ** to GND (DIV = 39/199 = 0.196) | 3 | Maximum voltage **12 V** |
| **ADCIN3** | Tie to **GND** | 0 | Operating current **0 A** |
| **ADCIN4** | Tie to **GND** | 0 | Maximum current **1.5 A** |

ADCIN2 window for decode 3 is DIV 0.1425–0.2372 (target 0.1899). Do **not** use 180 kΩ / 22 kΩ on ADCIN2 (that is decode 2, not a valid max-voltage code). Direct GND is TI’s official decode-0 method. Operating **0 A** means TI does not set Capability Mismatch on current.

Min **5 V** is what lets a laptop / 5 V-only charger still raise `PPHV` — see [§8](#8-5-v-pd-fallback). Do **not** strap ADCIN1 for min 12 V (decode 2); that sets Higher Capability and drops 5 V fallback.

### TPS25730D GPIO / I2C

Do **not** route PD GPIOs or I2C to Teensy. Teensy is powered from `PPHV` → `+5V`; once the MCU is running, plug/sink-path status is already true. Unused open-drain outputs may float. Unused I2C is grounded. Never pull `FAULT_IN` to board `+3V3`, `+5V`, `VBUS`, or GND. If a pull-up is ever added for an LED/probe, it must be `LDO_3V3_PD` — not board `+3V3`. Optional unconnected **test pads** on `FAULT_IN`, `SINK_EN`, `CAP_MIS` only (not nets to Teensy).

```text
LDO_3V3_PD ── 10 kΩ ── FAULT_IN (pin 18)
```

| Pin | Type | This revision | Why |
|-----|------|---------------|-----|
| **FAULT_IN** (18) | Input | **10 kΩ to `LDO_3V3_PD`**. No Teensy, no PGOOD | Must not float. Unused = held high (no fault). Not a watchdog / sensor reboot |
| **SINK_EN** (19) | OD out | **NC / float** | PWR LED is already on `+5V`. Pin means “path on”, not 5 V vs 12 V ([§8.2](#82-bypass-switch-true-50-v) already says this) |
| **PLUG_EVENT** (37) | OD out | **NC / float** | Unplug kills Teensy anyway; no always-on `VIN_3V3` |
| **PLUG_FLIP** (13) | OD out | **NC / float** | Orientation only; unused |
| **DBG_ACC** (10) | OD out | **NC / float** | Debug accessory; unused |
| **CAP_MIS** (6) | OD out | **NC / float** | Mismatch blink. Firmware can infer 5 V fallback later if needed; do not spend a pin this rev |
| **I2Ct_SDA / SCL** (8 / 9) | I2C | **Tie to GND** (TI: unused) | Not the sensor bus. BME280 + MLX90614 share Teensy **`A4`/`A5`** — [§10](#10-board-i2c-bme280--mlx90614). No PD firmware on this part |

### Programming / CDC (P2 + VUSB)

Programming / CDC use the **module Micro-USB** (Teensy USB device) via **P2**, not IC1 pins 50/51.

| IC1 pin | Name | This revision |
|---------|------|----------------|
| **50 / 51** | `D+` / `D−` | **NC.** USB **host** (USB2). Not the bootloader/CDC port. |
| **55** | `VIN` | Board **`+5V`** |
| **68** | `VUSB` | Board **`+5V`**. Same net as Micro-USB VBUS. Not data. |

| P2 pin | Net | Cable to Micro-USB |
|--------|-----|-------------------|
| 1 | `D−` | D− |
| 2 | `D+` | D+ |
| 3 | `GND` | GND |

Silk: **USB-C to Teensy Micro-USB (data)**. Altium: change P2 from **61300411121** (4P) to **61300311121** (3P); remove `+5V` from P2; on `main.SchDoc` route `+5V` to pin 68; leave 50/51 unconnected.

Stock Teensy 4.1 ties **`VIN`–`VUSB`** with a PCB jumper. Intended use (PC → board USB-C → P2 → Micro-USB only) does **not** fight: both `VIN` and `VUSB` are board `+5V`. USB-C `VBUS` never reaches P2 or `VUSB`. Leave the jumper. Cut it only if module USB and board USB-C must both be usable at once.

> **WARNING — two USB 5 V sources.**  
> Do **not** unplug P2 and plug a PC into the **module Micro-USB** while board **USB-C is still live**.  
> Stock Teensy shorts **`VIN`–`VUSB`**. In that misuse, PC 5 V on Micro-USB `VUSB` fights board `+5V` on `VIN`.  
> Intended path (PC → USB-C → P2 → Micro-USB) does **not** fight: USB-C `VBUS` never reaches P2 or `VUSB`.  
> If both ports must work at once, **cut** the Teensy `VIN`–`VUSB` jumper.

When the source only offers **5 V**, `PPHV` = 5 V. How `+5V` is made in that case is **§8**.

The board **PWR** status LED is driven from **`+5V`**, not from **`SINK_EN`** — see [§9 Status LEDs](#9-status-leds).

---

## 5. Photoelectric sensor (M8 / M12)

M8 and M12 receptacles are **wired in parallel** on pins 1–4. Plug a sensor into **one** of them, not both.

| Part | P/N / notes |
|------|-------------|
| M12 receptacle | Würth **643260100605** (M12 A-coded, 5-pin female, panel + PCB) |
| M8 receptacle | TE **T4041017041-000** (M8 A-coded, 4-pin female, panel + THT, IP67, 30 V) |
| Signal select | 3-pin 2.54 mm header **`J_SENS_SEL`** (one jumper only) |
| Sensor supply | **`SENS_V+` = PPHV** (12 V class; no 24 V boost this revision) |
| Output type | **NPN open collector only** — see warning below |
| Preferred photoeyes | 1st Autonics **BJ15M-TDT-C**; 2nd Panasonic **CX-412-Z** — [§7.3](#73-photoeye-npn) |

| Pin | Wire | M8 | M12 | Net |
|-----|------|----|-----|-----|
| 1 | Brown | yes | yes | `SENS_V+` |
| 2 | White | yes | yes | `SENS_IO2` (complementary / NO–NC) |
| 3 | Blue | yes | yes | `SENS_GND` |
| 4 | Black | yes | yes | `SENS_OUT` (main) |
| 5 | Grey | — | yes | NC |

> **WARNING — NPN sensors only.**  
> The beam input is an NPN open-collector front-end (`J_SENS_SEL` → series **1 kΩ** + Teensy **`INPUT_PULLUP`** to MCU **3.3 V**).  
> **Do not connect a PNP (or push-pull 12 V) photoeye.** PNP sources ≈ `SENS_V+` (~12 V) onto the selected output and will damage the Teensy GPIO.  
> Never order the **`-P`** / **`-P-Z`** SKUs (those are PNP).  
> Do not plug sensors into **both** M8 and M12 at once.

**`J_SENS_SEL` (NO / NC / complementary select)**

```text
M8 pin1 ──────── M12 pin1   SENS_V+
M8 pin2 ──────── M12 pin2   SENS_IO2  ── J_SENS_SEL 1
M8 pin3 ──────── M12 pin3   SENS_GND
M8 pin4 ──────── M12 pin4   SENS_OUT  ── J_SENS_SEL 3
                 M12 pin5   NC

J_SENS_SEL pin 2 ── 1 kΩ ── Teensy GPIO (INPUT_PULLUP)
                              └── SENS LED FET gate (NX138AKR)
```

| Jumper | Selects | Typical use |
|--------|---------|-------------|
| **1–2** | M8/M12 pin 2 (white, `SENS_IO2`) | Complementary NPN / NC vs NO on dual-output heads |
| **2–3** | M8/M12 pin 4 (black, `SENS_OUT`) | Main output. **Default** for BJ15M-TDT-C / CX-412-Z (pin 2 unused) |

Fit **one** jumper. Shorting 1–2 and 2–3 together ties pin 2 to pin 4.

| Item | Value |
|------|--------|
| Series R | **1 kΩ** on `J_SENS_SEL` pin 2 (limits current if miswired; **not** a pull-up to 12 V) |
| Pull-up | Teensy **`INPUT_PULLUP`** to MCU 3.3 V |
| NPN ON (sink) | GPIO ≈ 0 V |
| NPN OFF (open) | GPIO ≈ 3.3 V |
| Residual V | CX-412 ≤ 1 V @ 16 mA; here \(I_\mathrm{sink}\) ≪ 1 mA → residual negligible vs Teensy `VIL` (~1.0 V) |

Vendor drawings that show **1 kΩ to +12 V** are a PLC-load example. That 12 V node must **not** go to the Teensy.

**Output type**

| Sensor type | Allowed? |
|-------------|----------|
| **NPN** open collector (selected pin) | **Yes** |
| **PNP** / 12 V push-pull | **No** |

Set the photoeye to **Light-ON** so GPIO HIGH = beam blocked (matches silk **SENS ON = beam blocked**). Preferred cuboid heads (BJ / CX) plug into onboard **M8**. Emitter (far side of track) uses pins 1 and 3 only.

---

## 6. Current budget

### +5 V (Teensy `VIN` + `VUSB`)

| Mode | Approx |
|------|--------|
| Run @ 600 MHz | ~100–150 mA |
| USB device / CDC (`VUSB`) | included in Teensy draw (small extra) |
| Design (Option 1, **locked**) | ≥ **500 mA** |

3.3 V is **not** on this rail.

### +3.3 V (peripherals only)

| Part | Typical | Peak |
|------|---------|------|
| SX1262 RX | ~5–10 mA | — |
| SX1262 TX | — | ~28 mA @ +14 dBm / ~100–120 mA @ +22 dBm |
| BME280 | &lt; 1–3 mA | brief |
| MLX90614 | ~1.5–2.5 mA | ~2.5 mA |
| GNSS NEO-M8N (if on `+3V3`) | ~25–45 mA | acquisition peaks higher |
| Misc / pullups | ~1–5 mA | — |
| **Rail design** | ~20–40 mA listen (+ GNSS if fitted) | **≥ 500 mA** continuous rating |

### PPHV / sensor

| Load | Approx |
|------|--------|
| Photoeye (BJ / CX through-beam set) | ~20 mA emitter + ~10–20 mA receiver (confirm datasheet) |
| Bucks | Two **TPSM33615FRDNR** input currents from `PPHV` (Teensy ~0.15 A @ 5 V plus 3.3 V rail) |

No **`VBAT`** / coin-cell budget — RTC backup removed ([§7.4](#74-rtc-coin-cell-vbat--removed)).

---

## 7. Product selection

Locked (or candidate) parts for the board. Add a subsection when a new IC / connector / module is chosen.

| Subsection | Function | Selected P/N |
|------------|----------|--------------|
| [§7.1](#71-33-v-buck-table-a) | +3.3 V buck (`PPHV` → 3.3 V, Option 1) | **TPSM33615FRDNR** |
| [§7.2](#72-5-v-buck-table-b) | +5 V buck (`PPHV` → 5 V, Option 1) | **TPSM33615FRDNR** |
| [§9](#9-status-leds) | Status LED (green 0603 ×3) | Würth **150060GS75003** (WL-SMCW) |
| [§9](#9-status-leds) | Status LED FET (NET, SENS) | **NX138AKR** ×2 |
| [§9](#9-status-leds) | Status LED series R | **100 Ω** ×3 |
| [§7.3](#73-photoeye-npn) | Beam photoeye (NPN, 15 m) | **BJ15M-TDT-C** (1st) / **CX-412-Z** (2nd) |
| [§5](#5-photoelectric-sensor-m8--m12) | M12 receptacle | Würth **643260100605** |
| [§5](#5-photoelectric-sensor-m8--m12) | M8 receptacle | TE **T4041017041-000** |
| [§5](#5-photoelectric-sensor-m8--m12) | Sensor select | **`J_SENS_SEL`** 3P 2.54 mm (default jumper **2–3**) |
| [§4](#4-usb-c-and-pd) | USB data pigtail **P2** | Würth **61300311121** 3P (`D−` / `D+` / `GND`) |
| [§7.4](#74-rtc-coin-cell-vbat--removed) | RTC coin-cell holder | **Removed** (was Renata SMTU2032-C.TR + CR2032) |
| [§7.5](#75-gnss-neo-m8n) | GNSS + PPS (time sync Phase D) | **u-blox NEO-M8N** breakout with **PPS** + SMA/IPEX |
| [§7.6](#76-wired-sync-hub-j_sync) | Wired sync hub plug (`J_SYNC`) | Würth **61300211021** WR-PHD 2P angled THT |

---

### 7.1 +3.3 V buck (Table A)

**Locked:** `PPHV` → **+3V3** with the same module as §7.2 — **TPSM33615FRDNR**. Do **not** feed this VIN from `+5V`.

**+3V3 load:** SX1262 + BME280 + MLX90614 (+ optional GNSS if direct-3.3 V). Teensy on +5 V. Listen **~20–40 mA**, TX peak **~110–150 mA**. Design ≥ **0.5 A**.

Table A is the earlier **5 V → 3.3 V** (Option 2) survey. Those 5.5 V-class parts cannot take `PPHV` at 12 V.

### Table A

| Generation | Part / family | Iout | Vin | Age | Approx. 1 ku | Status |
|------------|---------------|------|-----|-----|--------------|--------|
| µSiP 5.5 V | ~~TPSM82821 / 822 / 823 (+A = FPWM)~~ | ~~1 / 2 / 3 A~~ | ~~2.4–5.5 V~~ | Mid (~2019–2021) | ~~$1.2–2.0~~ | **Rejected** — η ~**90% at ~100 mA**; best η at **&lt;1 mA** |
| Sync MagPack / µSiP | ~~TPSM82811 / 812 / 813 / 810 / 816~~ | ~~1 / 2 / 3 / 4 / 6 A~~ | ~~2.75–6 V~~ | Mid (~2020) | ~~$1.8–2.7~~ | **Rejected** — **out of stock** |
| Catalog 50x twin | ~~TPSM828510 / 511 / 512~~ | ~~0.5 / 1 / 2 A~~ | ~~2.7–6 V~~ | Newer (DS Nov 2023) | ~~$1.5–2.3~~ | **Was Option 2 lock** (`TPSM828511`) — **superseded** (VIN max 6 V; not for `PPHV`) |
| MagPack high current | ~~TPSM82864A / 866A~~ | ~~4 / 6 A~~ | ~~2.4–5.5 V~~ | Newer (DS Nov 2024) | ~~$2.5–4.0~~ | **Rejected** — price + current overkill |
| Automotive 50x | ~~TPSM828500 / 501 / 502-Q1~~ | ~~0.5 / 1 / 2 A~~ | ~~2.7–6 V~~ | Newest (DS Nov 2025) | ~~$2.0–2.8~~ | **Rejected** — don’t need **-Q1**, **price higher** |
| 36 V ZEN 1 | **TPSM33615FRDNR** | **1.5 A** | 3–36 V | Newest (DS Dec 2025) | ~$2.5–4.5 | **Selected** — same SKU as §7.2; `PPHV` → 3.3 V |

### Final decision: `TPSM33615FRDNR` (`PPHV` → 3.3 V)

| Reason | Detail |
|--------|--------|
| Topology | Option 1 — independent of `+5V`; still regulates on 5 V PD |
| BOM | **Same orderable as the 5 V buck** (×2) |
| Current fit | **1.5 A** vs ~0.15 A peak |
| FB (3.3 V) | \(V_\mathrm{FB}=1.0\,\mathrm{V}\): **RFBB = 10 kΩ**, **RFBT = 22 kΩ + 1.2 kΩ** series (E24; same as TI 23.2 kΩ → **3.32 V**) |
| \(f_\mathrm{SW}\) | F variant **fixed 1 MHz** (TI rec. 800 kHz for 3.3 V; 1 MHz still in the VIN = 5 V / 12 V range) |
| MODE/SYNC | **GND** (auto PFM) — see [§7.2.1](#721-dual-tpsm33615frdnr-connections) |

---

### 7.2 +5 V buck (Table B)

TI integrated-inductor modules for **`PPHV` (5–12 V) → +5 V** (Teensy **`VIN` + `VUSB`**). **Max duty ≥ 98%** required for 5 V PD / USB serial (see §8). Prices ≈ USD 1 ku (2026).

**+5V load:** Teensy ~100–150 mA only (Option 1). Design ≥ **0.5 A**.

### Table B

| Generation | Part / family | Iout | Vin | Duty max | Age | Approx. 1 ku | Status |
|------------|---------------|------|-----|----------|-----|--------------|--------|
| 17 V µSiP | ~~TPSM82901 / 902 / 903~~ | ~~1 / 2 / 3 A~~ | ~~3–17 V~~ | ~~100%~~ | Mid (DS 2022) | ~~$2.0–3.5~~ | **Rejected** — **OOS**; on order exp. **2027** |
| 17 V low-noise MagPack | ~~TPSM82912 / 82913~~ | ~~2 / 3 A~~ | ~~3–17 V~~ | ~~100%~~ | Mid (DS ~2023) | ~~higher~~ | **Rejected** — **price** + **extra feature** + **larger B0QFN** |
| 17 V QFN | ~~TPSM863252 / 257~~ | ~~3 A~~ | ~~3–17 V~~ | ~~95%~~ | Newer (DS Jan 2024) | ~~$1.5–2.5~~ | **Rejected** — duty **&lt; 98%** (`VUSB` at USB min) |
| 36 V ZEN 1 | ~~TPSM33615RDNR~~ | ~~1.5 A~~ | ~~3–36 V~~ | ~~98%~~ | Newest (DS Dec 2025) | ~~$2.5–4.5~~ | **Was selected** — RT pin / default PFM; **superseded by F** |
| 36 V ZEN 1 | **TPSM33615FRDNR** | **1.5 A** | 3–36 V | **98%** | Newest (DS Dec 2025) | ~$2.5–4.5 | **Selected** — fixed 1 MHz; MODE/SYNC; same SKU as §7.1 |
| 36 V ZEN 1 | ~~TPSM33625FRDNR~~ | ~~2.5 A~~ | ~~3–36 V~~ | ~~98%~~ | Newest (DS Dec 2025) | ~~$2.5–4.5~~ | **Not selected** — preferred 2.5 A but **stock 0** / chose 33615 |
| 65 V low-I | ~~TPSM365R3 / R6 / R15~~ | ~~0.3 / 0.6 / 0.15 A~~ | ~~3–65 V~~ | ~~98%~~ | Newer (DS Oct 2025) | ~~$2–3~~ | **Rejected** — **Iout too small** |
| Discrete (ext. L) | ~~TPS62933DRLR~~ | ~~3 A~~ | ~~3.8–30 V~~ | ~~98%~~ | Mid (DS 2022) | ~~$0.8–1.5 + L~~ | **Rejected** — **external inductor** (not a module) |
| 36 V older | ~~TPSM63602 / 603 / 604 / 606+~~ | ~~2 / 3 / 4 / 6+ A~~ | ~~3–36 V~~ | ~~98%~~ | Older (DS 2021) | ~~$4–7~~ | **Rejected** — **price** / current overkill |

I²C MagPack, legacy LMZ / LMZM236xx / TPS82xxx, Vin(max) ≤ 6 V (TPSM828xx) excluded.

**F vs RT:** Pin 11 is **MODE/SYNC** on `…FRDNR` (fixed **1 MHz**, PFM/FPWM selectable, optional clock sync). On `…RDNR` that pin is **RT**. Same RDN package; **do not copy an RT resistor onto an F part.**

### Final decision: `TPSM33615FRDNR`

| Reason | Detail |
|--------|--------|
| Current fit | **1.5 A** vs Opt 1 ≥0.5 A |
| Duty | **98%** — meets `VUSB` / 5 V PD rule (§8) |
| Frequency | F variant **fixed 1 MHz** — TI recommended \(f_\mathrm{SW}\) for 5.0 V |
| BOM | **Same orderable as the 3.3 V buck** (×2); P2P with 33625F if 2.5 A needed later |
| FB (5.0 V) | \(V_\mathrm{FB}=1.0\,\mathrm{V}\): **RFBB = 10 kΩ**, **RFBT = 39 kΩ + 1.2 kΩ** series (E24; same as TI 40.2 kΩ → **5.02 V**); optional CFF |
| MODE/SYNC | **GND** (auto PFM) — see [§7.2.1](#721-dual-tpsm33615frdnr-connections) |

No documented 100% pass-through — 5 V PD fallback uses §8 (bypass if hard 5.00 V required).

### 7.2.1 Dual TPSM33615FRDNR connections

Both modules: VIN = `PPHV`, [SNVSCB1](https://www.ti.com/lit/ds/symlink/tpsm33615.pdf). Do **not** cascade. **Locked** below.

```text
+3.3 V
PPHV ──┬── VIN, EN
       └── CIN GRJ31CR71H475KE11L (4.7 µF 50 V) ∥ 0.1 µF ── GND
MODE/SYNC ── GND
PGOOD ── NC
FB ── 22 kΩ + 1.2 kΩ ── +3V3
FB ── 10 kΩ ── GND
VCC ── 1 µF ── GND
VOUT ── 1× 47 µF ── GND
SW, BOOT ── NC

+5 V
PPHV ──┬── VIN, EN
       └── CIN GRJ31CR71H475KE11L (4.7 µF 50 V) ∥ 0.1 µF ── GND
MODE/SYNC ── GND
PGOOD ── NC
FB ── 39 kΩ + 1.2 kΩ ── +5V
FB ── 10 kΩ ── GND
VCC ── 1 µF ── GND
VOUT ── 1× 47 µF ── GND
SW, BOOT ── NC
```

| Item | +5 V module | +3.3 V module |
|------|-------------|---------------|
| VIN / EN | `PPHV` (tied together; always on) | `PPHV` (tied together; always on) |
| VOUT | `+5V` | `+3V3` |
| MODE/SYNC | **GND** (auto PFM) | **GND** (auto PFM) |
| RFBT / RFBB | **39 kΩ + 1.2 kΩ** / **10 kΩ** (5.02 V) | **22 kΩ + 1.2 kΩ** / **10 kΩ** (3.32 V) |
| CIN | **Murata GRJ31CR71H475KE11L** (4.7 µF ±10% **50 V** X7R soft-term **1206**) ∥ **0.1 µF** at VIN/GND | same |
| COUT | **1× 47 µF** (≥ **25 µF** effective @ 5 V) | **1× 47 µF** (≥ **40 µF** effective @ 3.3 V) |
| COUT part | 47 µF, **16 V**, **1210** X5R/X7R | 47 µF, **10 V** (or 6.3 V), **1210** X5R/X7R (or polymer) |
| CVCC | 1 µF to GND | 1 µF to GND |
| PGOOD | **NC / float** — no net, no resistor | **NC / float**; optional 10 kΩ to `+3V3` + test pad |
| SW (pins 5, 6) | **NC** — no parts, min copper | same |
| BOOT (pin 7) | **NC** — boot cap is internal; **do not** short to SW | same |

**CIN note:** bulk is **1206** soft-term (was Würth-class **1210** on C2/C5). Update `Lap_Timer_Hardware` footprint/placement. The paralleled **0.1 µF** stays a general-purpose HF ceramic (no MPN lock). **50 V** rating suits `PPHV` up to 12 V.

Place each RFBT series pair next to FB; keep the FB stub short. Parallel of RFBT∥RFBB stays in TI’s 5–10 kΩ window. Optional CFF across RFBT per DS Eq. 13.

**COUT** mins are **effective** C after DC bias, not nameplate. A 16 V 0805 47 µF often derates below 40 µF on 3.3 V — do **not** use that as the only 3.3 V output cap. Extra bulk on `PPHV` if the USB cable is long (DS §8.4).

Do **not** float MODE/SYNC or EN. Unused open-drain **`PGOOD`** may float — do **not** tie it to GND. A 10 kΩ pull-up is required only if the net is named or probed. Do **not** bring PGOOD to Teensy this revision (not to `FAULT_IN`).

| Pin | This revision |
|-----|---------------|
| +5 V module `PGOOD` | **NC / float** — no net, no resistor. Teensy dies with `+5V`; PWR LED already shows the rail. Not to Teensy, not to `FAULT_IN`. |
| +3.3 V module `PGOOD` | **NC / float**. Optional: 10 kΩ to `+3V3` + unconnected **test pad** for a probe. Wire to Teensy only later for rail-fault logging or an `EN_3V3` reboot. |

Keep Teensy **`3.3V` unconnected** to board `+3V3`. Never tie `VUSB` to `PPHV`.

---

### 7.3 Photoeye (NPN)

Cuboid through-beam (not M18 cylindrical). **NPN only.** 12–24 VDC on `SENS_V+` / `PPHV`. Plug into onboard **M8** (`T4041017041-000`). Set **`J_SENS_SEL` jumper 2–3** (main output, pin 4).

| Priority | P/N | Brand | Range | Output | Connector | Notes |
|----------|-----|-------|-------|--------|-----------|--------|
| **1st** | **BJ15M-TDT-C** | Autonics | 15 m | **NPN** | M8 4-pin | Set (emitter + receiver). Do **not** buy `BJ15M-TDT-C-P`. Pin 2 unused. |
| **2nd** | **CX-412-Z** | Panasonic | 15 m | **NPN** | M8 4-pin | Set (emitter + receiver). Do **not** buy `CX-412-P-Z`. Pin 2 unused. |

M12 Würth **643260100605** remains for 4/5-pin M12 cordsets. Do not mate M8 and M12 at the same time. Front-end: [§5](#5-photoelectric-sensor-m8--m12).

---

### 7.4 RTC coin cell (VBAT) — **removed**

**Removed from this revision.** No Renata **SMTU2032-C.TR**, no **CR2032**, and no board net to Teensy **`VBAT`**.

| Item | Status |
|------|--------|
| Holder / cell | **Do not place** |
| Teensy **`VBAT`** | **NC / float** — do **not** tie to `+3V3`, `+5V`, or `PPHV` |
| Wall-clock holdover | None when `VIN` / `VUSB` are off; soft clock (`LapTimerClock`) and GPS Phase D cover time when powered |
| Former role | Would have backed SNVS / onboard 32.768 kHz RTC only — never a system pack |

Was selected 2026-08-14; dropped 2026-09-14 to simplify the carrier.

---

### 7.5 GNSS (NEO-M8N)

**Locked (optional daughter):** **u-blox NEO-M8N** breakout with exposed **PPS / TIMEPULSE**, UART NMEA, and **SMA or IPEX** for an active antenna. Used for software Phase D absolute time / secondary slave sync (`LapTimerClock` + PPS edge). Firmware still roadmap — hardware pin lock is below ([§11](#11-timing-io-sync-hub--gnss)).

| Item | Lock |
|------|------|
| Chip / module | **NEO-M8N** (or pin-compatible NEO-M8 breakout with PPS) |
| Example SKU | TaiwanIoT NEO-M8N SMA/IPEX dual-GNSS breakout (or equivalent) |
| Connector | **5-pin 2.54 mm socket** on the carrier (pluggable lab / field module) |
| Interface | UART **Serial8** + GPIO **PPS** |
| Default UART | **9600** 8N1 NMEA-0183 (configurable via u-center) |
| Antenna | Active antenna on **SMA** (or IPEX→SMA pigtail); needs clear sky for fix / useful PPS |

**VCC / rail:** many breakouts have an onboard **3.3 V LDO** and expect **5 V on VCC** → use board **`+5V`**. Direct-3.3 V boards (no LDO, or labeled 3V3-only) → board **`+3V3`**. UART/PPS stay **3.3 V TTL** either way (Teensy is **not** 5 V tolerant). Do **not** back-feed Teensy’s `3.3V` pin from the carrier rail.

**Do not buy** GPS boards that omit a **PPS** pin/pad — NMEA-only time is ms-class and is not the Phase D edge reference.

Suggested 5P silk order (match the purchased module if different):

| Header | Net | Teensy |
|--------|-----|--------|
| 1 | `GPS_PPS` | pin **36** |
| 2 | `GPS_RX` (module RX) | pin **35** (TX8) |
| 3 | `GPS_TX` (module TX) | pin **34** (RX8) |
| 4 | `GND` | GND |
| 5 | `GPS_VCC` | `+5V` or `+3V3` per breakout |

### 7.6 Wired sync hub (`J_SYNC`)

**Locked:** Würth **WR-PHD** pin header, **THT**, **angled** (right-angle), pitch **2.54 mm**, **1 row × 2P** — orderable **61300211021**. Designator **`J_SYNC`**.

Brings Teensy pin **33** (`SyncGpioLab`) and **GND** to a board-edge plug so **Master + multiple slaves** can mate onto one external **sync hub** (all pin-1 nets paralleled, all pin-2 GNDs paralleled). Replaces flying DuPont / alligator clips for Phase A wired sync and Test edge metrology.

| Item | Lock |
|------|------|
| Part | Würth **61300211021** — WR-PHD Angled Pin Header, 2P, 2.54 mm, THT |
| Datasheet | [61300211021.pdf](https://www.we-online.com/components/products/datasheet/61300211021.pdf) |
| Designator | **`J_SYNC`** |
| Orientation | Angled — pins exit board edge for hub / ribbon mating |
| Silk | **SYNC** / **GND** (pin 1 = sync) |

| `J_SYNC` pin | Net | Teensy |
|--------------|-----|--------|
| **1** | `SYNC_GPIO` | pin **33** |
| **2** | `GND` | GND |

```text
Board A  J_SYNC.1 ──┐
Board B  J_SYNC.1 ──┼── hub SYNC bus  (Teensy 33 on every plugged board)
Board C  J_SYNC.1 ──┘
Board A  J_SYNC.2 ──┐
Board B  J_SYNC.2 ──┼── hub GND
Board C  J_SYNC.2 ──┘
```

| Do | Do not |
|----|--------|
| Plug **only** boards that should share the wired-sync edge onto the hub | Put `+3V3` / `+5V` / `PPHV` on this header |
| Keep hub wiring short; solid common GND | Leave an unplugged board “selected” in desktop Test/Wired multi-select while others fire on the hub |
| Master drives OUT; slaves INPUT_PULLUP / CHANGE (firmware) | Rely on the hub for RF Phase B sync |

Hub hardware itself is off-board (breadboard / PCB with paralleled 2P sockets). Same electrical role as the lab “pin-33 bus” in `SOFTWARE_DATASHEET` §3.7.

---

## 8. 5 V PD fallback

PD strap: **prefer 12 V**, **min 5 V** (ADCIN1 = GND, ADCIN2 = 160 kΩ / 39 kΩ — [§4](#4-usb-c-and-pd)). That min-5 V strap is what makes `PPHV` = 5 V on a laptop / non-PD / 5 V-only charger. The board still needs `+5V` for Teensy **`VIN`** and **`VUSB`** (Micro-USB serial). Photoeye stays dead until a **12 V** PD source.

| `PPHV` | +5 V buck job | +3.3 V buck job | NPN photoeye (12–24 V) |
|--------|---------------|-----------------|-------------------------|
| **12 V** | Step-down 12 → 5 | Step-down 12 → 3.3 | Works |
| **5 V** | 5 → 5 (no headroom) | Step-down 5 → 3.3 (OK) | **Does not run** |

5 V fallback is **bring-up / programming / serial** (USB-C → P2 → Micro-USB + `VUSB` pin 68), not track use (photoeye needs 12 V). Do not plug a PC into the **module** Micro-USB while USB-C is live unless the `VIN`–`VUSB` jumper is cut — [§4 Programming / CDC](#programming--cdc-p2--vusb).

TI white paper (source / sink power-path, same two architectures):  
[SLYY145A — *USB Type-C and USB Power Delivery Power Path Design Considerations*](https://www.ti.com/lit/wp/slyy145a/slyy145a.pdf)

### 8.1 Do nothing extra (recommended first)

**Buck-only** — no bypass FET.

> “This allows for a design using a buck-only power architecture if the buck controller supports a **100% duty cycle** on the external field-effect transistor (FET).”  
> — SLYY145A

At 100% duty the high-side FET stays on: `PPHV` ≈ `+5V` (minus \(I \times R_{\mathrm{DS(on)}}\)).

| Converter class | Max duty | On 5 V PD (`PPHV` ≈ 5.0 V) | Status |
|-----------------|----------|----------------------------|--------|
| True 100% (e.g. TPSM8290x — **OOS**) | 100% | `+5V` ≈ 5.0 V − dropout | Prefer, unavailable |
| TPSM336x5 / TPS62933 / TPSM365Rx | **≥ 98%** | `+5V` ≈ **≥ 4.9 V** | **Allowed** |
| TPSM86325x etc. | **&lt; 98%** (95%) | `+5V` ≈ **4.75 V** | **Rejected** — below USB `VBUS` min for serial |

**Rule:** 12 → 5 converter **max duty ≥ 98%**. `+5V` also feeds **`VUSB`**; USB 2.0 downstream `VBUS` is **4.75–5.25 V**. 95% duty sits on that floor and can make CDC flaky. Teensy `VIN` alone would still run (~3.6 V min).

The 3.3 V buck (`TPSM33615FRDNR` from `PPHV`) still has headroom at VIN ≈ 5 V (VOUT = 3.3 V). It does **not** sit behind the 5 V dropout path.

**Use §8.1** with a ≥98% duty buck. No extra FETs, no sequencing. Use **§8.2** only if serial must stay a hard 5.00 V on 5 V chargers.

### 8.2 Bypass switch (true 5.0 V)

Same paper, alternative:

> “Alternatively, adding a **bypass path in parallel** with the buck converter passes the input voltage directly to the output of the buck converter — without passing through the inductor. This method may offer superior thermal performance, but requires the addition of two extra FETs.”  
> — SLYY145A

Schematic idea (sink-side; same FET trick as the source example in SLYY145A Fig. 2 / [TIDA-050012](https://www.ti.com/tool/TIDA-050012) [TIDUEF3](https://www.ti.com/lit/ug/tiduef3/tiduef3.pdf)):

```text
PPHV ──┬── 12→5 buck (EN) ──┐
       │                    ├── +5V → Teensy VIN + VUSB
       └── back-to-back PFET ┘
              ▲
              │ ON only if PPHV ≲ 6–7 V
              │ and buck EN = OFF
```

| `PPHV` | Buck EN | Bypass |
|--------|---------|--------|
| **12 V** | ON → regulate 5 V | **OFF** (must not dump 12 V onto `+5V`) |
| **5 V** | **OFF** (do not back-feed SW / inductor) | **ON** → pass ~5 V |

- Use **back-to-back PFETs** (or a reverse-blocking load switch) so a body diode cannot leak 12 V → `+5V`.
- Gate from an analog **comparator / supervisor** on `PPHV` (threshold ~6.5–7 V). Do **not** use Teensy GPIO at cold start.
- TPS25730 **`SINK_EN`** means “sink path on”, **not** “contract is 5 V vs 12 V”. Do **not** drive the **PWR** LED from `SINK_EN` (see [§9](#9-status-leds)).
- Same GPIO/comparator edge should **disable the buck EN** when bypass is on (SLYY145A).

Do **not** diode-OR `PPHV` straight onto `+5V` — 12 V would hit the 5 V rail.

---

## 9. Status LEDs

Three user-facing **green** indicators (Würth **WL-SMCW** 0603 waterclear, e.g. **150060GS75003**). No LED driver IC. Optional DNP per-rail (`PPHV` / `+5V` / `+3V3`) debug LEDs only.

| LED | Meaning | Drive |
|-----|---------|--------|
| **PWR** | Board alive (`+5V` up) | Direct `+5V`–R (100 ohm)–LED–GND; **no `SINK_EN`, no FET** |
| **NET** | Combined join + link | Teensy GPIO → **NX138AKR** + LED + R (100 ohm) |
| **SENS** | Photoeye | Teensy-side of `J_SENS_SEL` 1 kΩ → **NX138AKR** + LED + R (100 ohm) |

```text
PWR:  +5V ── R (100 ohm) ──► LED ──► GND
NET:  +5V ── R (100 ohm) ──► LED ──► NX138AKR ── GND   (gate = Teensy GPIO)
SENS: +5V ── R (100 ohm) ──► LED ──► NX138AKR ── GND   (gate = Teensy-side of J_SENS_SEL 1 kΩ)
```

FET: **NX138AKR** ×2 (NET, SENS). SOT-23 footprint is common; pinout **1=G, 2=S, 3=D** — do not silently second-source parts with a different pin map (e.g. many BSS138).

### Lighting meaning

| Appearance | PWR | NET (slave) | NET (master) | SENS |
|------------|-----|-------------|--------------|------|
| Off | No `+5V` | Not ready | Not ready | Beam clear |
| Slow blink | — | Radio OK, not joined | Radio OK, not listening | — |
| Fast blink | — | Joined, no link | Listening, no uplink | — |
| Solid | `+5V` up | Joined + link OK | Listening + uplink | Beam blocked |

Silk: **SENS ON = beam blocked**.

---

## 10. Board I2C (BME280 / MLX90614)

**Locked:** BME280 and MLX90614 share **one** I2C bus on Teensy **`Wire` / I2C0**. Do **not** put MLX on `Wire2` (pins 24/25). That split (`I2C_0` / `I2C_2`) is superseded.

Write **Teensy `A4`/`A5`** (pins **18**/**19**) — not USB-C connector pin `A5`.

```text
Teensy Wire (I2C0)
  A4  pin 18  SDA ──┬── BME280 SDA  (pullups to +3V3 on this part only)
                    └── MLX90614 SDA  (no local pullups)
  A5  pin 19  SCL ──┬── BME280 SCL
                    └── MLX90614 SCL
```

| Signal | Teensy | IC1 pin | Net | Devices |
|--------|--------|---------|-----|---------|
| SDA | **A4** | 18 | shared `SDA` | BME280 + MLX90614 |
| SCL | **A5** | 19 | shared `SCL` | BME280 + MLX90614 |

| Item | Lock |
|------|------|
| Logic / rail | 3.3 V; sensors and pullups on board **`+3V3`** |
| Pullups | **One pair on the BME280** to `+3V3`. MLX90614 has **no** local pullups. Do **not** add a second pair, and do **not** pull up to `LDO_3V3_PD` |
| Clock | **100 kHz** (MLX90614 SMBus limit; BME280 can go faster, the slower chip sets the bus) |
| PD I2C | TPS25730D `I2Ct_SDA`/`SCL` **tied to GND** — not this bus ([§4](#tps25730d-gpio--i2c)) |

7-bit addresses do not clash:

| Device | 7-bit address | How set |
|--------|---------------|---------|
| BME280 | **`0x76`** (SDO = GND) or **`0x77`** (SDO = VDDIO) | Hardware strap on `SDO` |
| MLX90614 | **`0x5A`** (factory default) | EEPROM; stock parts are `0x5A` |

---

## 11. Timing I/O (sync hub / GNSS)

### Teensy GPIO / UART allocation (timing-related)

| Teensy pin | Role | Notes |
|------------|------|--------|
| **20** (A6) | Photoeye `SENS_MCU` | FALLING IRQ; firmware `Photoeye::kPin` |
| **33** | Wired sync (Phase A / Test) | `SyncGpioLab::kPin`; board **`J_SYNC` pin 1** ([§7.6](#76-wired-sync-hub-j_sync)) |
| **34** | GNSS UART **RX8** | `Serial8` receive ← GPS **TX** ([PJRC UART](https://www.pjrc.com/teensy/td_uart.html)) |
| **35** | GNSS UART **TX8** | `Serial8` transmit → GPS **RX** |
| **36** | GNSS **PPS** | Rising-edge IRQ (UTC second after fix) |

### Wired sync hub (`J_SYNC`)

| `J_SYNC` | Net | Teensy |
|----------|-----|--------|
| Pin **1** | `SYNC_GPIO` | **33** |
| Pin **2** | `GND` | GND |

Part: Würth **61300211021** (WR-PHD angled 2P THT). Multiple carriers plug onto one hub so Master + slaves share one edge bus for Phase A / Test — [§7.6](#76-wired-sync-hub-j_sync).

### GNSS UART / PPS

Cross UART (**TX → RX**):

```text
Teensy 34 (RX8)  ←  GPS TX
Teensy 35 (TX8)  →  GPS RX
Teensy 36        ←  GPS PPS / TIMEPULSE
GND              ──  GPS GND
+5V or +3V3      ──  GPS VCC   (see §7.5 — LDO vs direct)
```

| Port | Teensy 4.1 default (PJRC) |
|------|---------------------------|
| **Serial8** Receive | **34** (alt 48 / xbar) |
| **Serial8** Transmit | **35** |

Firmware: `Serial8.begin(9600)` for stock NMEA; stamp PPS on pin **36** into `LapTimerClock` (software Phase D — see `SOFTWARE_DATASHEET` §3.7 / §8).

---

## 12. I/O notes

- BME280 + MLX90614 share Teensy **`Wire`** on **`A4`/`A5`** (pins **18**/**19**); pullups on the **BME280 only**; 100 kHz — [§10](#10-board-i2c-bme280--mlx90614). 3.3 V logic — OK.
- **Topology locked Option 1:** two **TPSM33615FRDNR** from `PPHV` ([§3](#3-rail-topology-options), [§7.2.1](#721-dual-tpsm33615frdnr-connections)). Do not cascade 3.3 V from `+5V`.
- Both bucks: **MODE/SYNC = GND** (auto PFM); **EN = VIN = `PPHV`**; BOOT and SW **NC**.
- Both module **`PGOOD`** pins **NC / float** (no nets to Teensy). +5 V: no resistor. +3.3 V: optional 10 kΩ to `+3V3` + test pad only — [§7.2.1](#721-dual-tpsm33615frdnr-connections).
- Board **`+5V`** → Teensy **`VIN`** (pin 55) and **`VUSB`** (pin 68). Never connect `VUSB` to `PPHV` or USB-C `VBUS`. **P2** is data-only (`D+` / `D−` / `GND`) to the module Micro-USB. IC1 pins **50/51** (`D+`/`D−` host) **NC** — [§4 Programming / CDC](#programming--cdc-p2--vusb).
- TPS25730D GPIOs are **not** wired to Teensy. **`FAULT_IN`** is **10 kΩ to `LDO_3V3_PD`** only; remaining OD outputs NC/float; `I2Ct_SDA`/`SCL` tied to GND — [§4 GPIO / I2C](#tps25730d-gpio--i2c).
- LoRa TX peaks: bulk ceramics near SX1262 on `+3V3`.
- `SENS_IO2` / `SENS_OUT`: **NPN only** — `J_SENS_SEL` (one jumper) → 1 kΩ series + Teensy `INPUT_PULLUP`. Default jumper **2–3** (pin 4). No 12 V pull-up, no PNP. Do not mate M8 and M12 together. **SENS** LED taps the Teensy-side (3.3 V) node — see [§9 Status LEDs](#9-status-leds) and [§5](#5-photoelectric-sensor-m8--m12).
- Teensy **`VBAT`**: **NC** — coin cell / holder **removed** ([§7.4](#74-rtc-coin-cell-vbat--removed)). Never tie `VBAT` to `+3V3` / `+5V` / `PPHV`.
- Optional **GNSS**: 5P socket, **Serial8** pins **34/35**, **PPS** pin **36** — [§7.5](#75-gnss-neo-m8n), [§11](#11-timing-io-sync-hub--gnss). Confirm breakout VCC rail (5 V LDO vs direct 3.3 V).
- **Wired sync hub:** **`J_SYNC`** Würth **61300211021** (2P angled WR-PHD): pin **1** → Teensy **33**, pin **2** → **GND**. Multi-board plug onto external hub for Phase A / Test — [§7.6](#76-wired-sync-hub-j_sync). No power on this header.
- Future **pack** battery: insert charger / power-path between USB `VBUS` and `PPHV` consumers; both bucks stay downstream of `PPHV`.

---

## 13. Revision history

| Date | Change |
|------|--------|
| 2026-09-14 | §4 USB-C receptacle → Same Sky **UJ32-C-H-G-DSMT-3-P24-TR** (not drop-in vs Würth **632723300011**; **1.0 mm** PCB caveat for `-3-` variant); TPS25730D / P2 unchanged |
| 2026-09-14 | §7.2.1 CIN lock: **GRJ31CR71H475KE11L** (4.7 µF 50 V X7R soft-term **1206**) ∥ 0.1 µF per buck; Altium footprint C2/C5 **1210→1206** |
| 2026-09-14 | §7.4 **RTC coin cell removed:** no SMTU2032-C / CR2032; Teensy **`VBAT` NC**; drop from rails / budget / BOM |
| 2026-09-14 | §7.6 / §11 **`J_SYNC`:** Würth **61300211021** WR-PHD angled 2P THT; pin **1** → Teensy **33**, pin **2** → GND; multi-board sync hub for Phase A / Test |
| 2026-09-14 | §7.5 / §11 **GNSS lock:** NEO-M8N + 5P socket; Teensy **34=RX8 ← GPS TX**, **35=TX8 → GPS RX**, **36=PPS**; VCC `+5V` or `+3V3` per breakout; pin map with photoeye **20** / wired sync **33** |
| 2026-08-17 | §10 **Board I2C lock:** BME280 + MLX90614 share Teensy **`Wire`** on **`A4`/`A5`** (pins **18**/**19**); pullups on **BME280 only**; 100 kHz; addresses `0x76`/`0x77` and `0x5A`. Supersede split `I2C_0` / `I2C_2` |
| 2026-08-16 | §4 **P2 3P data-only** (Würth **61300311121**: `D−`/`D+`/`GND`) → Teensy Micro-USB; board `+5V` → **`VIN`** (55) and **`VUSB`** (68); IC1 50/51 NC; mermaid USB flowchart; dual-USB 5 V warning |
| 2026-08-16 | §7.2.1 **PGOOD unused:** +5 V **NC / float** (no net, no resistor); +3.3 V **NC / float** (optional 10 kΩ + test pad); not to Teensy |
| 2026-08-16 | §4 **TPS25730D GPIO / I2C lock:** `FAULT_IN` **10 kΩ** to `LDO_3V3_PD`; remaining OD NC/float; `I2Ct` SDA/SCL to GND; not to Teensy |
| 2026-08-16 | §7.2.1 **both bucks locked:** MODE=GND; EN=`PPHV`; CIN 4.7 µF∥0.1 µF **25 V**; COUT **1× 47 µF**; FB E24 **22 kΩ+1.2 kΩ / 10 kΩ** (3.32 V) and **39 kΩ+1.2 kΩ / 10 kΩ** (5.02 V); nets `PGOOD_+3V3` / `PGOOD_+5V`; BOOT/SW NC |
| 2026-08-16 | **Option 1 locked:** **TPSM33615FRDNR** ×2 from `PPHV` (`+5V` and `+3V3`); supersede **TPSM828511** / Option 2 and **TPSM33615RDNR** (RT) |
| 2026-08-14 | §4 **TPS25730DREFR** ADCIN lock: min **5 V** (ADCIN1 GND), max **12 V** (ADCIN2 160 kΩ / 39 kΩ), op **0 A** / max **1.5 A** (ADCIN3/4 GND); §8 notes min-5 V is the 5 V-fallback strap |
| 2026-08-14 | §7.4 **RTC coin cell**: Renata **SMTU2032-C.TR** + **CR2032** → Teensy **`VBAT`**; `VBAT` rail + budget; not a `PPHV` pack |
| 2026-08-14 | §5 **M8** TE **T4041017041-000** paralleled with M12 pins 1–4; **`J_SENS_SEL`** 3P NO/NC jumper → 1 kΩ + `INPUT_PULLUP`; NPN-only; lock **BJ15M-TDT-C** / **CX-412-Z** (§7.3) |
| 2026-08-13 | §9 **Status LEDs**: green WL-SMCW (**150060GS75003**); PWR on `+5V` direct (no `SINK_EN`); NET/SENS via **NX138AKR**; R **100 Ω**; lighting table |
| 2026-08-06 | BOM lock: **TPSM828511** (1 A, §7.1); **TPSM33615RDNR** (1.5 A, §7.2 full Table B); demote 33625F / was 828512 |
| 2026-08-05 | `+5V` → Teensy **`VIN` + `VUSB`** (USB1 serial); reject 12→5 duty **&lt; 98%** (e.g. TPSM86325x 95%) |
| 2026-08-05 | §8 **5 V PD fallback**: (1) buck-only / 100% duty per [SLYY145A](https://www.ti.com/lit/wp/slyy145a/slyy145a.pdf) — recommended; (2) parallel bypass PFET path for true 5.0 V; sensor dead on 5 V PD |
| 2026-08-05 | §7 renamed to **Product selection**; §7.1 Table A: 5 V→3.3 V module survey; **TPSM828511** lineage selected; reject 8282x (η @ 100 mA), 8281x (OOS), 64A/866A (price/current), 50x-Q1 (no Q1 / price); P2P note vs 50x-Q1 |
| 2026-08-04 | Initial hardware datasheet: PPHV / +5V / +3V3 split; rail **Option 1** (PPHV→5 V & PPHV→3.3 V) and **Option 2** (PPHV→5 V & 5 V→3.3 V); USB-C TPS25730D; M12 12 V sensor; no 24 V boost |
