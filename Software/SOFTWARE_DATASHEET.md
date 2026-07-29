# Lap Timer — Software Datasheet

Living document for the Lap Timer software stack (Teensy 4.1 firmware + desktop app).  
Add new features here as chapters; keep payload / message-type tables up to date when the RF protocol changes.

| Item | Value |
|------|-------|
| Firmware | `Lap_Timer_Teensy_4_1` (Arduino / PlatformIO, RadioLib SX1262) |
| Desktop | `Lap_Timer_Desktop` (Electron) |
| Radio | Seeed Wio SX1262 (RadioLib) |
| Serial | USB CDC, 115200 baud, line-oriented commands; JSON log events |

---

## Table of contents

1. [System overview](#1-system-overview)
2. [RF payload format](#2-rf-payload-format)
3. [Defined message types (`msgType`)](#3-defined-message-types-msgtype)
4. [Ping function](#4-ping-function)
5. [Defined inputs](#5-defined-inputs)
6. [Future functions](#6-future-functions)

---

## 1. System overview

Nodes share one firmware image. Role is stored on SD (`/settings.json`):

- **Master** — USB-connected base station; initiates ping (and future session control).
- **Slave** — trackside / gate nodes; arms LoRa RX echo for ping when radio is ready.

Threads (firmware):

| Thread | Work |
|--------|------|
| Radio | Auto-retry radio init, slave echo arming, `RadioCommands` drain, `PingLoop` |
| Serial | Flush JSON logs, parse console commands |
| SD log | Flush SD log queue |

DIO1 ISR only sets a flag (`PingSetFlag`); work runs in the radio thread.

---

## 2. RF payload format

All current LoRa application packets are built by `fillPingPayload()` in `LapTimer.cpp`.  
Total on-air length = `dataLength` bytes (clamped to at least **2**).

### 2.1 Common layout

```text
Offset   Size    Field
──────   ────    ─────
0        1       msgType
1        1       seq
2 … N-1  …       body (optional timestamp + padding)
```

### 2.2 Body without timestamp stamp

Used when stamp is off, or when `dataLength < 25` (stamp cannot fit).

| Offset | Size | Content |
|--------|------|---------|
| 0 | 1 | `msgType` (`0x10` req / `0x11` rsp) |
| 1 | 1 | `seq` |
| 2 … `dataLength-1` | … | Padding byte `0x5A` |

**Example** — 16-byte ping request, `seq = 3`:

```text
10 03 5A 5A 5A 5A 5A 5A 5A 5A 5A 5A 5A 5A 5A 5A
│  │  └────────────── padding ────────────────┘
│  └─ seq
└─ msgType = ping_req
```

### 2.3 Body with timestamp stamp

Used when stamp is enabled **and** `dataLength ≥ 2 + 23 = 25`.

| Offset | Size | Content |
|--------|------|---------|
| 0 | 1 | `msgType` |
| 1 | 1 | `seq` |
| 2–24 | 23 | ASCII wall time `"YYYY-MM-DD HH:MM:SS.mmm"` (no NUL) |
| 25 … `dataLength-1` | … | Padding `0x5A` |

Timestamp field width is fixed (`LapTimerClock::kTimestampFieldBytes = 23`).

### 2.4 What master vs slave put on the air

| Side | TX packet | `msgType` | `seq` | Stamp / padding |
|------|-----------|-----------|-------|-----------------|
| **Master** | Ping **request** | `0x10` | Current round `0 … repeat-1` | Optional master wall-time stamp; rest `0x5A` |
| **Slave** | Ping **response** | `0x11` | Copied from request byte `[1]` | If `dataLength ≥ 25`, slave writes **its own** timestamp (not a raw copy of request body); rest `0x5A` |

Slave does not originate pings; it only echoes valid requests.

### 2.5 Validation (what is actually checked)

| Receiver | Accepts if |
|----------|------------|
| Slave | `len ≥ 2` and `buf[0] == 0x10` |
| Master | `len ≥ 2` and `buf[0] == 0x11` and `buf[1] == expected seq` |

Padding and timestamp bytes are **not** verified. Soft clocks on master and slave may differ.

### 2.6 Limitations (current protocol)

- No `srcId` / `dstId` / gate ID — any listening slave may answer a request.
- No app-layer CRC beyond LoRa PHY CRC.
- Payload body after type+seq is filler (and optional debug timestamp only).

---

## 3. Defined message types (`msgType`)

Byte 0 of every RF application packet.

| Value | Symbol | Direction | Meaning |
|-------|--------|-----------|---------|
| `0x10` | `kPingTypeReq` | Master → Slave | Ping request |
| `0x11` | `kPingTypeRsp` | Slave → Master | Ping response (echo) |

No other types are allocated yet. Reserve new ranges here when adding functions (e.g. lap events).

---

## 4. Ping function

LoRa link robustness test (packet-loss / range), analogous to ICMP ping.

### 4.1 API

```cpp
void PingInit(void* Dio1Callback, uint8_t dataLength, uint8_t repeat,
              bool stampTimestampHeader = false);
void PingLoop(void);
void PingSetFlag(void);   // call from DIO1 ISR
bool pingMasterIdle(void) const;
```

| Parameter | Role |
|-----------|------|
| `Dio1Callback` | ISR hook; typically calls `PingSetFlag()` |
| `dataLength` | TX/RX buffer length in bytes (min 2) |
| `repeat` | Number of master rounds (min 1 if 0 passed) |
| `stampTimestampHeader` | Master: put ASCII time in `[2..24]` when length ≥ 25 |

### 4.2 Master behavior

1. `PingInit` resets counters, optionally enables stamp, transmits first `0x10` with `seq = 0`.
2. On TX complete → enter RX (~300 ms radio timeout + ~100 ms software watchdog).
3. Valid `0x11` with matching `seq` → `okCount++`, next round (or summary if done).
4. TX fail / RX fail / timeout / wrong packet → `lostCount++`, next round (or summary).
5. Summary JSON event `ping_summary`; radio standby; `pingComplete = true`.

Constants:

| Name | Value | Meaning |
|------|-------|---------|
| `kPingRxTimeoutMs` | 300 | SX1262 RX timeout parameter (ms basis) |
| `kPingRxWatchdogMarginMs` | 100 | Extra software wait after RX arm |

### 4.3 Slave behavior

- On role = slave and radio ready, firmware calls `PingInit` with default length/repeat and stays in continuous RX.
- Valid `0x10` → extract `seq`, TX `0x11` with same `seq`, then return to RX.
- Invalid / RX error → log and re-arm RX.
- Slave does not use `repeat` as a stop counter; it echoes until role changes.

### 4.4 Successful round-trip

```text
Master                              Slave
  │                                   │
  │──── 0x10, seq=k ─────────────────►│
  │                                   │ accept req
  │◄─── 0x11, seq=k ──────────────────│
  │ accept rsp                        │
  │ okCount++                         │
```

### 4.5 Defaults

| Parameter | Default |
|-----------|---------|
| Payload length | 16 bytes (`LapTimerConsole::kDefaultPingPayloadBytes`) |
| Rounds | 20 (`kDefaultPingRepeat`) |
| Stamp | off |

### 4.6 Serial trigger

Ping is started from USB serial on the **master** only (see [§5](#5-defined-inputs)). Commands are queued through `RadioCommands::pushPing` and drained on the radio thread before `PingLoop`.

### 4.7 Related serial log events (selection)

| `evt` | When |
|-------|------|
| `ping_master_start` | Master session config |
| `ping_echo_slave` | Slave echo armed |
| `ping_ok` / `ping_lost` | Per-round result |
| `ping_summary` | Session end |
| `ping_echo_rx` / `ping_echo_tx` | Slave saw req / finished rsp TX |
| `serial_ping_busy` | Master already running a session |
| `serial_ping_starting` | Serial accepted a new ping |

---

## 5. Defined inputs

Inputs that operators or higher layers can supply today.

### 5.1 USB serial console (`LapTimerConsole`)

Line-oriented, CRLF or LF terminated. Baud **115200**.

| Command | Arguments | Constraints / defaults | Effect |
|---------|-----------|------------------------|--------|
| `help` / `?` | — | — | List commands (JSON `help`) |
| `ping` | — | len=16, n=20, stamp=off | Start ping (master only) |
| `ping stamp` | optional `<len> <n>` after `stamp` | same ranges as below | Start ping with timestamp header if len ≥ 25 |
| `ping <len> <n>` | `len`, `n` | `len` ∈ **[2, 255]**; `n` ∈ **[1, 255]**; omitted → defaults | Start ping with custom size/rounds |
| `time` | — | — | Print current software clock |
| `time set Y M D h m s` | year, month, day, hour, min, sec | Valid calendar fields via `LapTimerClock::setDateTime` | Set wall clock |
| `radio` / `radio init` | — | — | Queue radio re-init |
| `role` | — | — | Print current role |
| `role master` | — | Blocked if master→slave while ping busy | Save role = master |
| `role slave` | — | Blocked if ping busy when leaving master | Save role = slave |
| `device` | — | — | Emit device info event |
| `init master` `[force]` | optional `force` | Fails if already initialized unless `force` | First-time init + save as master |
| `init slave` `[force]` | optional `force` | Same | First-time init + save as slave |

**Ping serial notes**

- Slave rejecting `ping` logs `serial_ping_slave` (“ping is master-only”).
- Radio not ready → `serial_radio_not_ready`.
- Session already active → `serial_ping_busy`.
- Command queue full → `radio_cmd_dropped` (name may vary; push failed).

### 5.2 `PingInit` / `RadioCommands::pushPing` parameters

| Input | Type | Valid range / rule | Default when omitted |
|-------|------|--------------------|----------------------|
| `payloadLen` / `dataLength` | `uint8_t` | Force ≥ 2 inside `PingInit` | Serial: 16 |
| `rounds` / `repeat` | `uint8_t` | Force ≥ 1 if 0 | Serial: 20 |
| `stamp` / `stampTimestampHeader` | `bool` | Master: needs `dataLength ≥ 25` else auto-disabled | `false` |
| `Dio1Callback` | function pointer | Non-null ISR that sets ping done flag | Wired in `main.cpp` |

### 5.3 Role / device settings (`SettingsStore`)

| Input | Values | Persistence |
|-------|--------|-------------|
| Role | `master` \| `slave` | `/settings.json` on SD |
| Initialize | `init master\|slave [force]` | Sets initialized flag + role |

Runtime getters: `isMaster()`, `isSlave()`, `uid64()`, `deviceCode()`, `initialized()`.

### 5.4 Clock inputs (`LapTimerClock`)

| Input | Format | Used for |
|-------|--------|----------|
| Soft wall time | `time set Y M D h m s` | Serial logs; optional RF stamp bytes `[2..24]` |
| Default anchor | 2026-01-01 00:00:00 until set | Boot if user never set time |

### 5.5 Legacy (not the production ping path)

`PingPongInit` / `PingPongLoop` still exist and exchange the string `"Hello World!"`. Prefer the Ping API (§4) for link tests.

---

## 6. Future functions

Use this section for new RF / serial features. Suggested template:

```markdown
### F.N <Feature name>

**msgType allocation:** …

**Payload:** …

**Inputs:** …

**Behavior:** …
```

Reserved ideas (not implemented):

| Idea | Suggested msgType range | Notes |
|------|-------------------------|-------|
| Lap / split event | `0x20`… | Needs `srcId`, `gateId`, binary time |
| Event ACK | `0x21`… | Confirm delivery to master |
| Addressable ping / unicast | extend header | Avoid multi-slave collisions |

When implementing, update:

1. [§2 RF payload format](#2-rf-payload-format)
2. [§3 message types](#3-defined-message-types-msgtype)
3. [§5 defined inputs](#5-defined-inputs)
4. This future-functions section (move into a full chapter when shipped)

---

## Document history

| Date | Change |
|------|--------|
| 2026-07-29 | Initial datasheet: payload layout, msgTypes, Ping, serial/API inputs |
