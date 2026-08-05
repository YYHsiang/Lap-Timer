# Lap Timer — Hardware Datasheet

Living document for the Lap Timer PCB / power / connector stack (Altium: `Lap_Timer_Hardware`).  
Update when rails, connectors, or major parts change.

| Item | Value |
|------|-------|
| Project | `Hardware/Lap_Timer_Hardware` |
| MCU module | Teensy 4.1 |
| Radio | Seeed Wio SX1262 |
| Board sensors | BME280, MLX90614 |
| Beam input | Photoelectric sensor via M12 A-coded 5-pin |
| USB | USB-C receptacle + PD sink (power; data to Teensy USB1 later) |

---

## Table of contents

1. [System overview](#1-system-overview)
2. [Power rails](#2-power-rails)
3. [Rail topology options](#3-rail-topology-options)
4. [USB-C and PD](#4-usb-c-and-pd)
5. [Photoelectric sensor (M12)](#5-photoelectric-sensor-m12)
6. [Current budget](#6-current-budget)
7. [Product selection](#7-product-selection)
    - 7.1 [+3.3 V buck (Table A)](#71-33-v-buck-table-a)
8. [I/O notes](#8-io-notes)
9. [Revision history](#9-revision-history)

---

## 1. System overview

```text
USB-C ──► TPS25730D ──► PPHV (prefer 12 V, fallback 5 V)
                          │
                          ├─► (+5 V path) ──► Teensy 4.1 VIN
                          ├─► (+3.3 V path) ──► SX1262, BME280, MLX90614
                          └─► PPHV / 12 V ──► M12 photoelectric sensor

USB-C D+/D- ──► Teensy USB1 (programming / CDC serial; optional bring-up)
```

| Domain | Voltage | Loads |
|--------|---------|--------|
| **PPHV** | 5–12 V (PD) | Sensor supply; input to buck(s) |
| **+5 V** | 5 V | **Teensy 4.1 VIN only** |
| **+3.3 V** | 3.3 V | Wio-SX1262, BME280, MLX90614, pullups / logic |
| **GND** | 0 V | Common |

Teensy uses its **onboard 3.3 V regulator** for the MCU. Do **not** back-feed the Teensy `3.3V` pin from the board 3.3 V rail unless the module is modified for external 3.3 V.

---

## 2. Power rails

| Rail net | Nominal | Source | Consumers |
|----------|---------|--------|-----------|
| `PPHV` | 12 V prefer (5 V fallback) | TPS25730D `PPHV` | Photoelectric `SENS_V+`; buck converter input(s) |
| `+5V` | 5.0 V | Buck from `PPHV` (see §3) | Teensy 4.1 `VIN` |
| `+3V3` | 3.3 V | **TPSM828512** (5 V→3.3 V, Option 2) or from `PPHV` (Option 1) — see §7.1 | SX1262, BME280, MLX90614, I2C pullups |
| `SENS_V+` | = `PPHV` (12 V class) | Tied to `PPHV` (fused/protected as needed) | M12 pin 1 |
| `SENS_GND` | GND | Plane | M12 pin 3 |
| `SENS_OUT` | Logic from sensor | M12 pin 4 | Conditioner → Teensy GPIO |
| `LDO_3V3_PD` | ~3.3 V | TPS25730D `LDO_3V3` | **PD-local only** (~5 mA: ADCIN straps, PD pullups). **Not** board `+3V3`. |

### Explicit non-goals (this revision)

- No 24 V boost rail (sensor runs from PD 12 V; use 10–30 VDC photoeyes)
- No battery charger yet (optional later footprint on `PPHV` / power path)
- TPS25730D `LDO_3V3` is **not** a system 3.3 V supply

---

## 3. Rail topology options

Both options keep **Teensy on +5 V** and **peripherals on +3.3 V**. Choose one in schematic / BOM.

### Option 1 — Dual buck from PPHV (parallel)

`PPHV` feeds **two independent bucks**.

```text
PPHV ──► 5 V buck  ──► +5V  ──► Teensy VIN
PPHV ──► 3.3 V buck ──► +3V3 ──► SX1262, BME280, MLX90614
PPHV ──────────────────────────► SENS_V+ (photoeye)
```

| Pros | Cons |
|------|------|
| 3.3 V efficiency does not depend on 5 V stage | Two converters from high step-down (12→3.3) |
| 5 V fault less likely to take down 3.3 V rail | Slightly more BOM / area |
| Clean independent enable / sequencing | — |

**Use when:** wanting isolation between Teensy and peripheral rails, or simplest mental model (“everything from PPHV”).

### Option 2 — Cascaded (PPHV → 5 V → 3.3 V)

`PPHV` feeds the **5 V buck**; board **3.3 V buck takes +5 V** as input.

```text
PPHV ──► 5 V buck ──► +5V ──► Teensy VIN
                       │
                       └──► 3.3 V buck ──► +3V3 ──► SX1262, BME280, MLX90614
PPHV ─────────────────────────────────────────────► SENS_V+ (photoeye)
```

| Pros | Cons |
|------|------|
| 5→3.3 buck is efficient and common | 3.3 V loads add to 5 V buck current |
| One high-voltage (12 V) converter only | Teensy + peripherals share upstream 5 V capacity |
| Often smaller / cheaper 3.3 V stage | 5 V sag under LoRa TX affects both domains |

**Use when:** preferring a single 12 V-input buck plus a cheap 5→3.3 regulator (LDO only if current stays low; **prefer buck** for SX1262 TX peaks).

**Selected 3.3 V module (Option 2):** TI **TPSM828512** — see §7.1 / Table A.

### Option comparison (sizing hint)

| Quantity | Option 1 | Option 2 |
|----------|----------|----------|
| 5 V buck input | Teensy only (~0.15 A @ 5 V) | Teensy + 3.3 V stage input |
| 5 V buck design | ≥ **0.5 A** | ≥ **1 A** (Teensy + ~0.3 A_equiv from 3.3 V peak) |
| 3.3 V buck input | `PPHV` (5–12 V) | `+5V` |
| 3.3 V buck design | ≥ **0.5 A** @ 3.3 V | ≥ **0.5 A** @ 3.3 V |

Pick **Option 1** or **Option 2** in the Altium Power sheet and note the choice in §8 when locked.

---

## 4. USB-C and PD

| Part | P/N / notes |
|------|-------------|
| Receptacle | Würth **632723300011** (USB 3.1 Type-C, horizontal THR/SMT) |
| PD controller | TI **TPS25730D** (sink-only, integrated `PPHV` path, pin-strap config) |
| System power out | TPS25730D **`PPHV`** (not `LDO_3V3`) |
| PD strap (target) | Min **5 V**, max **12 V**; operating/max current per ADCIN3/4 as required |
| USB 2.0 data | `Dp1`∥`Dp2` → `USB_D+`; `Dn1`∥`Dn2` → `USB_D−` → Teensy **USB1** |
| CC | Connector `A5` → `CC1`; `B5` (VCONN) → `CC2` (no external 5.1 kΩ when using TPS25730) |

Programming / CDC use Teensy **USB1** only. Teensy **USB2** (`USB2_DP`/`USB2_DN`) is host-only — not for upload.

---

## 5. Photoelectric sensor (M12)

| Part | P/N / notes |
|------|-------------|
| Receptacle | Würth **643260100605** (M12 A-coded, 5-pin female, panel + PCB) |
| Sensor supply | **`SENS_V+` = PPHV** (12 V class; no 24 V boost this revision) |
| Compatible brands | Banner / Omron / SICK DC photoeyes typically **10–30 VDC** or **12–24 VDC** |

| M12 pin | Wire | Net |
|---------|------|-----|
| 1 | Brown | `SENS_V+` |
| 2 | White | Optional / NC |
| 3 | Blue | `SENS_GND` |
| 4 | Black | `SENS_OUT` |
| 5 | Grey | NC |

**Output levels**

| Sensor type | Active | Idle | MCU interface |
|-------------|--------|------|----------------|
| **PNP** | ≈ `SENS_V+` (~12 V) | ~0 / open | Must level-shift or opto — not direct to Teensy |
| **NPN** | ≈ 0 V (sink) | open | Prefer pull-up to board **`+3V3`** |

---

## 6. Current budget

### +5 V (Teensy)

| Mode | Approx |
|------|--------|
| Run @ 600 MHz | ~100–150 mA |
| Design (Option 1) | ≥ **500 mA** |
| Design (Option 2) | ≥ **1 A** (includes 3.3 V upstream) |

### +3.3 V (peripherals only)

| Part | Typical | Peak |
|------|---------|------|
| SX1262 RX | ~5–10 mA | — |
| SX1262 TX | — | ~28 mA @ +14 dBm / ~100–120 mA @ +22 dBm |
| BME280 | &lt; 1–3 mA | brief |
| MLX90614 | ~1.5–2.5 mA | ~2.5 mA |
| Misc / pullups | ~1–5 mA | — |
| **Rail design** | ~20–40 mA listen | **≥ 500 mA** continuous rating |

### PPHV / sensor

| Load | Approx |
|------|--------|
| Photoeye | ~20–50 mA (confirm datasheet) |
| Bucks | Add converter input current from §3 |

---

## 7. Product selection

Locked (or candidate) parts for the board. Add a subsection when a new IC / connector / module is chosen.

| Subsection | Function | Selected P/N |
|------------|----------|--------------|
| [§7.1](#71-33-v-buck-table-a) | +3.3 V buck (5 V → 3.3 V, Option 2) | **TPSM828512** |

---

### 7.1 +3.3 V buck (Table A)

TI integrated-inductor modules for **5 V → 3.3 V** (no I²C). Prices are approximate USD 1 ku (2026) and change with distribution.

**+3V3 load:** SX1262 + BME280 + MLX90614 only (Teensy on +5 V). Listen **~20–40 mA**, TX peak **~110–150 mA**.

### Table A

| Generation | Part / family | Iout | Vin | Age | Approx. 1 ku | Status |
|------------|---------------|------|-----|-----|--------------|--------|
| µSiP 5.5 V | ~~TPSM82821 / 822 / 823 (+A = FPWM)~~ | ~~1 / 2 / 3 A~~ | ~~2.4–5.5 V~~ | Mid (~2019–2021) | ~~$1.2–2.0~~ | **Rejected** — η ~**90% at ~100 mA**; best η at **&lt;1 mA** |
| Sync MagPack / µSiP | ~~TPSM82811 / 812 / 813 / 810 / 816~~ | ~~1 / 2 / 3 / 4 / 6 A~~ | ~~2.75–6 V~~ | Mid (~2020) | ~~$1.8–2.7~~ | **Rejected** — **out of stock** |
| Catalog 50x twin | **TPSM828510 / 511 / 512** | 0.5 / 1 / **2 A** | 2.7–6 V | Newer (DS Nov 2023) | ~$1.5–2.3 | **Selected: TPSM82851x** (BOM **TPSM828512**) |
| MagPack high current | ~~TPSM82864A / 866A~~ | ~~4 / 6 A~~ | ~~2.4–5.5 V~~ | Newer (DS Nov 2024) | ~~$2.5–4.0~~ | **Rejected** — price + current overkill |
| Automotive 50x | ~~TPSM828500 / 501 / 502-Q1~~ | ~~0.5 / 1 / 2 A~~ | ~~2.7–6 V~~ | Newest (DS Nov 2025) | ~~$2.0–2.8~~ | **Rejected** — don’t need **-Q1**, **price higher** |

### Final decision: TPSM82851x (`TPSM828512`)

| Reason | Detail |
|--------|--------|
| Current fit | 2 A module vs ~0.15 A peak — margin without 4–6 A MagPack cost |
| Catalog vs Q1 | Same feature class (PFM/FPWM, **1.8–4 MHz sync**, SS/TR) without automotive premium |
| **P2P with TPSM82850x-Q1** | Same family footprint — Q1 remains a drop-in if ever required |
| Newer / longevity | Newer than 8281x / 8282x; **longer expected availability** vs 8281x (already OOS) |

---

## 8. I/O notes

- Board sensors on **`+3V3`**; Teensy I2C/SPI at 3.3 V logic — OK.
- LoRa TX peaks: bulk ceramics near SX1262 on `+3V3`.
- `SENS_OUT` conditioner required for PNP; recommended for noise even with NPN.
- Future battery: insert charger / power-path between USB `VBUS` and `PPHV` consumers; keep dual-rail options valid downstream of `PPHV`.

---

## 9. Revision history

| Date | Change |
|------|--------|
| 2026-08-05 | §7 renamed to **Product selection**; §7.1 Table A: 5 V→3.3 V module survey; **TPSM828512** selected; reject 8282x (η @ 100 mA), 8281x (OOS), 64A/866A (price/current), 50x-Q1 (no Q1 / price); P2P note vs 50x-Q1 |
| 2026-08-04 | Initial hardware datasheet: PPHV / +5V / +3V3 split; rail **Option 1** (PPHV→5 V & PPHV→3.3 V) and **Option 2** (PPHV→5 V & 5 V→3.3 V); USB-C TPS25730D; M12 12 V sensor; no 24 V boost |
