# Lap Timer — Software Datasheet

Living document for the Lap Timer software stack (Teensy 4.1 firmware + desktop app).  
Add new features here as chapters; keep protocol / serial tables up to date when RF behavior changes.

| Item | Value |
|------|-------|
| Firmware | `Lap_Timer_Teensy_4_1` (Arduino / PlatformIO, RadioLib SX1262) |
| Desktop | `Lap_Timer_Desktop` (Electron) |
| Radio | Seeed Wio SX1262 (RadioLib PHY) |
| Air protocol | Custom LoRaWAN **1.0.3 Class A** stack under `src/lorawan/` (not RadioLib `LoRaWANNode`) |
| Serial | USB CDC, 115200 baud, line-oriented commands; NDJSON log events |

---

## Table of contents

1. [System overview](#1-system-overview)
   - [1.1 Firmware boot](#11-firmware-boot)
2. [Implementation map](#2-implementation-map)
3. [PHY](#3-phy)
4. [Data link](#4-data-link)
5. [Application](#5-application)
6. [Defined inputs](#6-defined-inputs)
7. [Serial log events](#7-serial-log-events)
8. [Desktop app](#8-desktop-app)
9. [Future functions](#9-future-functions)

---

## 1. System overview

Nodes share one firmware image. Role is stored on SD (`/settings.json`):

| Role | LoRaWAN mapping | Behavior |
|------|-----------------|----------|
| **Master** | Single-channel **gateway + Network Server** | Continuous listen on **operating channel**; Join Accept; Class A downlinks (RX1/RX2); post-join **LinkADRReq** pins ED ChMask |
| **Slave** | **Class A end-device** | OTAA/ABP; uplinks among enabled `chMask` channels; opens RX1/RX2 after TX |

**Private single-radio mode (current):** One SX1262 Master is half-duplex and listens on **one** AS923 frequency selected by Settings / `lw_ul_channel` (**923.2** or **923.4** MHz). RX2 is overridden to that same frequency (not strict AS923 RX2=923.2-only). After join, Master sends **LinkADRReq** with a single-bit ChMask plus configured DataRate / TXPower / NbTrans so the ED TX stays on that channel. This intentionally may disable one AS923 default channel — lab/track use, not public-network compliance.

**Multi-slave:** NS tracks EDs in a **heap-grown linked list** of device slots (no fixed count; join fails only on OOM → `lw_ns_oom`). All slaves share the same single-channel, half-duplex radio (one TX at a time). Class A RX1/RX2 timing is **per device**; Join-Accept has priority over data downlinks (LinkCheckAns / LinkADR). Missed RX1 advances to RX2. Join retries use DevEUI-seeded Ch.7 jitter (1–3 s). Practical scale is limited by **airtime**, not table size.

**Time sync:** Master and ED share a soft wall clock (`LapTimerClock`, µs fold-on-read). **Test** is measure-only GPIO metrology ([§5.1.2](#512-test-time-sync)). **Wired** is what runs today: GPIO pin 33 plus drift compensation ([§5.1.3](#513-wired-time-sync)). **PC** sets the master clock from the desktop local time ([§5.1.5](#515-pc-time-sync)). **RF** time sync was **removed** from firmware and Desktop ([§5.1.1](#511-rf-removed)): lab residual about **60 ms**. **GNSS PPS** on every device is the intended sync ([§5.1.4](#514-gnss-pps)). The desktop **Time Sync** page runs these as three steps: **Set master clock** (PC), **Sync photoeyes** (Wired, one slave at a time) and **Check** (Test, several slaves). It also shows whether each photoeye is still in sync ([§5.1.6](#516-sync-status-on-the-desktop)). See [§5.1](#51-time-sync).

**Desktop → Master only** for region/frequency/DR/TX/NbTrans. ED radio params after join are set over LoRa via LinkADR, not by pushing those commands to every slave. LinkCheck interval is pushed to connected slaves (and stored on Master SD as the network default).

### 1.1 Firmware boot

`setup()` is **InitHw**: USB serial and the three threads. It does not mount the card, set role pins, or start LoRaWAN. The radio thread then runs `BootFsm::poll` (`src/BootFsm.cpp`).

```text
                              InitHw
                                 |
                          threads started
                                 v
                           +----------+
            +------------->|  LoadSd  |----------------+ initialized
            ^              +----------+                |
            |                   |                      v
            | not initialized   |                +------------+
            |                   v                | StartRadio |--+ radio retry
            |             +-----------+          +------------+  |
            |             | WaitSetup |                |         |
            |             +-----------+                | radio ready
            |                   |                      v
            | init saved        |                 +--------+
            +-------------------+                 |  Run   |
                                                  +--------+
                                                       |
                                                       | factory reset
                                                       +--> LoadSd
                                                       |
                                                       | role or radio fault
                                                       +--> StartRadio
```

| State | What it does | `status` step |
|-------|----------------|---------------|
| **InitHw** | `setup()` only: USB serial and the three threads. No SD mount, no role pins, no LoRaWAN. Nothing returns here. | — |
| **LoadSd** | `SD.begin` every 500 ms. A timeout logs `sd_error` / `mount_failed` once. It does not clear `initialized` and does not skip a later read of `/settings.json`. | `sd` |
| **WaitSetup** | The card answered, but the file is missing, `initialized` is false, `device_code` is empty, or JSON still fails after 3 reads. A torn file is rewritten as a clean uninitialized `/settings.json`. USB `init master\|slave` only. `initialized` is set after `save_()` succeeds. The init reply is sent, then the FSM reloads the card. It does not reload just because the flag became true. | `initialized` |
| **StartRadio** | Apply drift, open the SD log, set sync GPIO and photoeye from the loaded role, then bounded `initRadioWithRetries` and the 10 s retry. Does not return to the card or to WaitSetup. Hands off to the SPI-health probe ([§3.2](#32-post-init-sx1262-spi-health)). | `radio` while the SX1262 is down |
| **Run** | `LwStack::poll`. A role change or a radio fault returns to StartRadio without rereading the card. Factory reset returns to LoadSd. Removing the card does not leave Run. | (stack health; not a boot state) |

Slave join after Run is the auto-join diagram ([§4.3](#43-auto-join-slave)). Class A window states (`Idle`, `JoiningTx`, `JoiningWindows`, `Ready`, `UplinkTx`, `UplinkWindows`) and the `status` fields `joined`, `link`, and `listening` are not boot states.

Threads (firmware):

| Thread | Work |
|--------|------|
| Radio | `BootFsm::poll` ([§1.1](#11-firmware-boot)); once **Run**, `RadioCommands` drain, `LwStack::poll()` (ED/NS + LinkCheck + idle SPI probe), `pollRadioHealth()` |
| Serial | Flush NDJSON logs, parse console commands |
| SD log | Flush SD log queue |

DIO1 ISR calls `LwStack::onRadioIrq()` only; MAC/PHY work runs in the radio thread.

---

## 2. Implementation map

Application code (editable) lives under `src/lorawan/`. Layers: [§3 PHY](#3-phy), [§4 Data link](#4-data-link), [§5 Application](#5-application). Boot state lives in `src/BootFsm.cpp`, outside `src/lorawan/` ([§1.1](#11-firmware-boot)).

```text
src/lorawan/
  phy/     LwPhy, LwRegion, LwPhyConfig     — SX1262 TX/RX, DR, channels, delays
  mac/     LwCrypto, LwFrame, LwSession,    — MIC, FRMPayload encrypt, Join/Data
           LwMacCommands, LwClassA,         — LinkADR ChMask apply
           LwEndDevice, LwNetworkServer,    — ED TX among chMask; NS LinkADR push
           LwLinkProbe, LwJoinRetry,        — LinkCheck probe; auto-join Ch.7 back-off
           LwRetransmitBackoff, LwTimeSync  — Master↔ED time sync (FPort 3)
  LwStack  Role facade (Master NS vs Slave ED)
```

Public APIs cite **LoRaWAN TS001-1.0.3** / **RP002** rule references in comments.

| Layer | Responsibility |
|-------|----------------|
| PHY ([§3](#3-phy)) | Frequency / SF / BW, sync word, timed RX windows, airtime helper, post-init SPI probe |
| Data link ([§4](#4-data-link)) | MHDR/FHDR/MIC, AppKey join, NwkSKey/AppSKey session, Class A RX1/RX2, LinkADR, FPort 0 |
| Application ([§5](#5-application)) | Time sync (FPort 3), LinkCheck probe (FPort 2), photoeye gate edge (FPort 1) |

Vendored `lib/RadioLib-master/.../LoRaWAN/` is **not** used by the app path (AES/CMAC helpers from RadioLib cryptography are used).

---

## 3. PHY

### 3.1 Air interface

Seeed Wio SX1262, driven by RadioLib. Public LoRaWAN sync word `0x34`. Default regional plan: **AS923** (firmware also has `EU868`). Desktop Settings list all RP002-1.0.3 §2.1 common names; only **AS923** is selectable. Which AS923 uplink the Master listens on is chosen in the data link ([§4.5](#45-channel--linkadr-policy-private-single-radio)).

### 3.2 Post-init SX1262 SPI health

Boot `radio_init` / `findChip` only proves wiring once. After that, firmware keeps a **lightweight SPI presence probe** (`LwPhy::probeSpi` → SX1262 `GetStatus` via `Module::SPIreadStream`). Status `0x00`/`0xFF` → `RADIOLIB_ERR_CHIP_NOT_FOUND` (same rule as RadioLib). The probe does **not** reset the chip (`findChip` is not used as a ping).

| Trigger | When | On SPI fail |
|---------|------|-------------|
| **MAC watchdog** | After `lw_tx_watchdog` / `lw_rx_watchdog` recovery | Latch fault → `radio_spi_lost` (`trigger=watchdog`) → `LapTimer::pollRadioHealth` → `initRadioWithRetries` |
| **Idle ping** | ~every **10 s** if `!txPending && !awaitingRx` (ED) / `!txPending` (NS) | Same path with `trigger=idle_ping` |

```mermaid
flowchart TD
  boot[radio_init proves the chip once]
  boot --> run[Radio thread]
  run --> trig{Trigger}
  trig -->|tx or rx watchdog| probe[GetStatus probeSpi]
  trig -->|idle 10 s and radio not busy| probe
  probe --> ok{status 00 or FF}
  ok -->|no| mac[MAC recovery only]
  ok -->|yes| lost[radio_spi_lost]
  lost --> reinit[initRadioWithRetries]
  reinit --> boot
```

Watchdog paths are ED TX, ED RX, and NS TX. A passing probe after a watchdog does not reinit. A failing probe latches `radio_spi_lost` (`watchdog` or `idle_ping`); `pollRadioHealth` clears `radioOk` and re-runs init, including DIO1. The idle probe is skipped while TX or RX is busy.

If the probe **passes** after a MAC watchdog, behavior stays MAC-only recovery (RF miss or DIO1 glitch — **no** radio reinit). Continuous SPI polling during TX/RX is intentionally avoided.

Reinit on SPI fault re-runs `LwStack::reinitRadio()` / `radio_init` attempts and re-attaches DIO1 via `LapTimer::setDio1Action`.

---

## 4. Data link

### 4.1 Credentials (`/settings.json`)

| Key | Meaning | Default |
|-----|---------|---------|
| `role` | `master` \| `slave` | `master` |
| `lw_band` | `AS923` \| `EU868` | `AS923` |
| `lw_join_eui` | JoinEUI hex (16 chars) | `0000000000000000` |
| `lw_dev_eui` | DevEUI hex (runtime = Teensy UID64) | UID64 |
| `lw_app_key` | OTAA AppKey hex | lab default `2B7E…4F3C` |
| `lw_nwk_skey` / `lw_app_skey` | ABP session keys | same lab default |
| `lw_dev_addr` | ABP DevAddr (0 = ABP unused) | `0` |
| `lw_fcnt_up` / `lw_fcnt_down` | Persisted counters | `0` |
| `lw_linkcheck_interval_ms` | Slave probe period; `0` = off | `5000` |
| `lw_link_lost_ms` | Slave: ms without LinkCheckAns → leave network + clear session + re-OTAA; `0` = disable | `20000` |
| `lw_auto_join` | Slave auto OTAA when not joined: `0` = off, `1` = on (not a period) | `1` |
| `lw_ul_hop` | Legacy SD key; **not** used for ED TX selection anymore | `false` |
| `lw_ul_channel` | **Master:** operating listen / LinkADR channel index. **Slave:** Join/pre-ADR seed if that bit is in default `chMask` | `0` |
| `lw_tx_dr` | Default / LinkADR data-rate index (AS923 DR0–DR5) | `5` |
| `lw_tx_power` | AS923 TXPower encoding 0–7 (`EIRP = MaxEIRP − 2×n`, MaxEIRP=16) | `0` |
| `lw_nb_trans` | LinkADR NbTrans (1–15) | `1` |

Legacy SD key `lw_join_interval_ms` (if present) is coerced to `lw_auto_join` (`0` → off, any non-zero → on). Settings are a flat `/settings.json` (no separate schema version field).

**Identity:** UID64 and DevEUI are **16 contiguous lowercase hex chars** from the Teensy UID byte API (`DeviceIdentity`), not the dashed `teensyUID64()` string. `device_code` = last 4 UID bytes as **8 hex chars** (bytes `[4…7]`). On SD load, `uid64` is always refreshed from the chip; invalid `device_code` is repaired from UID bytes. AppEUI (`lw_join_eui`) is shared across Master and all Slaves (desktop global setting).

### 4.2 Activation

| Mode | Slave | Master |
|------|-------|--------|
| **OTAA** | `lw join` → JoinRequest; waits JoinAccept (DELAY1/2) | Validates MIC with AppKey; may auto-provision DevEUI for matching JoinEUI+AppKey; TX JoinAccept; sets `needLinkAdr` |
| **ABP** | `lw abp` if `lw_dev_addr` ≠ 0 | `provisionAbp` with same DevAddr/keys |

After join/ABP, session keys: **NwkSKey** (MIC + FPort 0), **AppSKey** (FPort 1…223 FRMPayload). Ref: TS001 §4.3.3 / §4.4 / §6.2.5.

```mermaid
sequenceDiagram
  participant UI as Desktop
  participant M as MasterSD
  participant S as SlaveSD

  Note over UI,S: Root keys written before any join
  UI->>M: JoinEUI and AppKey
  UI->>S: same JoinEUI and AppKey
  Note over S: DevEUI is Teensy UID64 at boot

  Note over S,M: OTAA lw join or auto-join
  S->>M: JoinRequest MIC with AppKey
  Note over M: derive NwkSKey and AppSKey into RAM slot
  M->>S: JoinAccept encrypted with AppKey
  Note over S: derive same keys and save DevAddr plus keys

  Note over S: Next boot if DevAddr nonzero restores those keys
```

**JoinEUI and AppKey** are written to both `/settings.json` files by desktop OTAA settings or `lw set appeui` / `lw set appkey`. Lab default AppKey is `2B7E…4F3C` until overwritten. **DevEUI** is the chip UID, not a stored secret.

**OTAA.** Slave increments DevNonce and sends JoinRequest (MIC under AppKey). Master uses the DevEUI slot, or auto-provisions one when JoinEUI matches a template slot and the MIC matches that slot’s AppKey. OOM rejects the join (`lw_ns_oom`).

Master builds JoinAccept with AppKey: JoinNonce incremented, NetID `0x000013`, new DevAddr, RxDelay 1, no CFList. It derives session keys **immediately** into the RAM slot: NwkSKey = AES-128(AppKey, `0x01 | JoinNonce | NetID | DevNonce`), AppSKey = same with `0x02` (TS001 §6.2.5). Those Master copies are not written to SD and are derived again on the next join after a Master reboot.

Slave derives the same two keys only after it decrypts JoinAccept, then `setSessionAndSave` writes DevAddr, NwkSKey, AppSKey, and frame counters. NwkSKey is MIC and FPort 0; AppSKey is FPort 1…223.

**Next slave boot.** If `lw_dev_addr` ≠ 0, boot calls `activateAbp` with the saved keys. No new derivation. **Link-lost** sets DevAddr to 0 so the saved keys are not loaded; the next OTAA overwrites them.

**ABP** (`lw abp`) does not derive. It loads DevAddr + NwkSKey + AppSKey already on the slave SD. Master must already have that DevAddr provisioned.

### 4.3 Auto-join (Slave)

When `lw_auto_join` = `1` and ED is **not joined**, `LwJoinRetry` schedules JoinRequests with **LoRaWAN Ch.7** back-off (`LwRetransmitBackoff`): DevEUI-seeded random delay **1000–3000 ms**, plus aggregate airtime caps (36 s in the first hour, 36 s over the next 10 h, 8.7 s per rolling 24 h). Emits `lw_join_ch7_defer` when deferred for duty-cycle. When `lw_auto_join` = `0`, join only on demand (`lw join`).

```mermaid
stateDiagram-v2
  [*] --> NotJoined
  NotJoined --> Off: auto_join off
  Off --> TxJoin: lw join
  NotJoined --> Wait: auto_join on
  Wait --> Defer: Ch7 airtime cap
  Defer --> Wait: budget opens
  Wait --> TxJoin: delay 1 to 3 s and airtime ok
  TxJoin --> Joined: JoinAccept
  TxJoin --> Wait: no Accept and auto_join on
  TxJoin --> Off: no Accept and auto_join off
  Joined --> NotJoined: link-lost
```

`LwJoinRetry` polls only in `Ready` or `Idle`. The delay is DevEUI-seeded 1000–3000 ms. `lw_join_ch7_defer` is the Defer state. The timer is reset on slave start, on `lw auto join`, and on link-lost. `lw join` still sends immediately when auto-join is off; a failed manual join does not retry.

### 4.4 Class A timing (defaults)

| Parameter | Typical value | Spec |
|-----------|---------------|------|
| RECEIVE_DELAY1 | 1 s (or `RxDelay` from JoinAccept) | TS001 §3.3.1 |
| RECEIVE_DELAY2 | DELAY1 + 1 s | TS001 §3.3.1 |
| JOIN_ACCEPT_DELAY1 / 2 | 5 s / 6 s | TS001 §6.2.5 |
| SX1262 Class A RX window | 100 ms timed `SetRx` | datasheet Table 13-9 |
| Soft WDT (ED/NS) | Past RX2 end + 100 ms, or TX ToA + 200 ms | Missed DIO1 recovery |
| Idle SPI probe | Every **10 s** when not TX/RX busy | Post-init SX1262 presence ([§3.2](#32-post-init-sx1262-spi-health)) |

If DIO1 Timeout/TxDone is missed, ED forces `Ready`/`Idle` (`lw_rx_watchdog` / `lw_tx_watchdog`) and NS forces re-listen (`lw_tx_watchdog` / `ns`). RX soft deadline tracks RECEIVE_DELAY / JOIN_ACCEPT_DELAY via `LwClassA::hardDeadlineMs()`.

### 4.5 Channel / LinkADR policy (private single-radio)

Desktop pushes region and radio settings to the Master only.

```mermaid
sequenceDiagram
  participant UI as Desktop
  participant M as Master
  participant S as Slave

  UI->>M: band channel DR TX NbTrans
  Note over M: listen and private RX2 on uplink N
  S->>M: JoinRequest on seed channel
  M->>S: JoinAccept no CFList
  Note over S: chMask stays both AS923 defaults
  S->>M: first DataUp
  M->>S: LinkADRReq ChMask 1 shifted N
  Note over S: one bit fixes TX and RX2 on N
  S->>M: LinkADRAns on next uplink
```

Master listens on `plan.uplink[lw_ul_channel % uplinkCount]` at `lw_tx_dr`. Private RX2 is that same frequency.

Join uses the seed channel when that bit is in the default mask. JoinAccept has no CFList, so the slave keeps the regional mask (AS923 `0x0003`, both defaults) until LinkADR.

While more than one mask bit is set, the slave does not hop. It stays on the seed so the single-radio Master can hear the join and the first uplink.

`needLinkAdr` is set when the join is accepted, and the request is queued on the Class A downlink that answers the first DataUp. Payload is ChMask `1 << N`, DataRate/TXPower `(DR << 4) | P`, NbTrans. ChMaskCntl is 0.

One enabled bit: slave TX stays on that channel, and `session.rx2FreqHz` becomes that channel too. LinkADRAns goes out in FOpts on the next uplink.

A later Master change of channel, DR, TX, or NbTrans calls `requestLinkAdrAll` for every active session. Same downlink.

| Piece | Behavior |
|-------|----------|
| Session `chMask` | Bit *i* → `plan.uplink[i]` enabled. AS923 defaults after join: `0x0003` (ch0+ch1) until LinkADR |
| Master listen | `plan.uplink[lw_ul_channel % uplinkCount]` at `lw_tx_dr` |
| Private RX2 | Same as operating listen freq (Master TX and ED RX2) |
| LinkADRReq | Queued after join (and again when Master DR/TX/NbTrans/channel settings change); ChMask + DR + TXPower + NbTrans from SettingsStore |
| ED TX | Among enabled `chMask` bits. One bit → fixed. Multiple bits pre-ADR → stay on seed (`lw_ul_channel`) for Join reliability with single-radio Master. Power via `setOutputPower(session.txPowerDbm)` |
| Join-accept | No CFList (17-byte form) |

Ref: TS001 §5.2 LinkADRReq / LinkADRAns; RP002-1.0.3 §2.10.3 AS923 Data Rate / End-point Output Power; §6.2.5 Join-accept (CFList optional, unused here).

### 4.6 Multi-slave Network Server

| Piece | Behavior |
|-------|----------|
| Capacity | Heap linked list of `DeviceSlot` (`new` / `delete`); no compile-time max. OOM → reject join (`lw_ns_oom`) |
| Provision | OTAA auto-provision allocates a **new** slot when JoinEUI+AppKey MIC matches a template; or `lw provision otaa <deveui>` |
| Join-accept TX | Per-slot DELAY1/DELAY2; late DELAY1 (radio busy) → DELAY2; skipped while `txPending_` |
| Class A DL | **Per-device** arm (`dlArmed` / window on each slot). Earliest due window TX’d; Join-Accept due soon blocks data DL |
| LinkCheck under load | Multiple armed Ans windows coexist; still one SX1262 TX — contention delayed, not overwritten |

Operational tip: bring Master up first; keep LinkCheck interval ≥ 5 s unless testing range.

**Time sync** (wired, GNSS PPS; RF removed) is [§5.1](#51-time-sync).

---

### 4.7 MAC commands (FPort 0)

These travel in FOpts, or in FRMPayload when FPort is 0. NwkSKey protects them.

| CID | Name | Direction | Use |
|-----|------|-----------|-----|
| `0x02` | LinkCheckReq | ED → NS | Empty CID in FOpts on each probe uplink |
| `0x02` | LinkCheckAns | NS → ED | Margin + GwCnt (Margin ≈ UL SNR, GwCnt=1 on this single-channel GW) |
| `0x03` | LinkADRReq | NS → ED | After join / settings change: ChMask + DR + TXPower + NbTrans |
| `0x03` | LinkADRAns | ED → NS | PowerACK \| DataRateACK \| ChannelMaskACK bits |

Ref: LoRaWAN TS001-1.0.3 §5.1 / §5.2.

---

## 5. Application

FPort 0 uses NwkSKey. FPort 1…223 uses AppSKey. Payload bytes stay in the section that uses them.

| FPort | Use | Where |
|-------|-----|--------|
| 0 | MAC commands in FOpts, or FRMPayload when the port is 0 | [§4.7](#47-mac-commands-fport-0) |
| 1 | Photoeye / gate edge, confirmed uplink | [§5.3](#53-photoeye--gate-edge-skidpad-autox) |
| 2 | Link probe, unconfirmed uplink | [§5.2](#52-linkcheck-probe-replaces-ping) |
| 3 | Time sync | [§5.1](#51-time-sync) |

### 5.1 Time sync

Master and ED share a soft wall clock (`LapTimerClock`, µs, fold-on-read). LoRa after a sync carries `gate_edge` timestamps; it is not the sync edge.

| Method | What it is | Status |
|--------|------------|--------|
| **RF** | Proprietary SF5 trigger + FPort-3 `SYNC_TIME` | **Removed** from firmware and Desktop ([§5.1.1](#511-rf-removed)) |
| **Wired** | GPIO pin 33 burst + drift compensation | **Implemented.** What runs today ([§5.1.3](#513-wired-time-sync)) |
| **PC** | USB `time set` of the desktop local time onto the master | **Implemented.** Master only; slaves follow on the next Wired sync ([§5.1.5](#515-pc-time-sync)) |
| **GNSS PPS** | Each device aligns `LapTimerClock` to its own PPS | **Intended** for every device. Firmware not implemented ([§5.1.4](#514-gnss-pps)) |
| **CAD** | Wake on CAD, then stamp RxDone | Roadmap ([§9](#9-future-functions)) |

**Desktop steps.** The Time Sync page has three numbered steps and one optional panel. Each step shows a tick when it is done. The page opens on the first step that is not done, and any step can be opened at any time.

| Step on the page | Method | Section |
|------------------|--------|---------|
| **1. Set master clock** | PC | [§5.1.5](#515-pc-time-sync) |
| **2. Sync photoeyes** | Wired, **Sync clocks only** | [§5.1.3](#513-wired-time-sync) |
| **3. Check** | Test, measure only | [§5.1.2](#512-test-time-sync) |
| **Drift compensation (optional)** | Wired, **Drift compensate** | [§5.1.3](#513-wired-time-sync) |

The page calls a slave a **photoeye**. The method names Test, Wired and PC are kept in this document.

**Slave selection:** Every step shares one photoeye card. It lists every slave from the Devices page, including a slave with neither USB nor LoRa. The second line is the sync status ([§5.1.6](#516-sync-status-on-the-desktop)). Each chip always shows a **USB** capsule and a **LoRa** capsule: colored when that link is up, gray when it is not. The USB capsule includes the COM port while it is open. The desktop marks LoRa down after three missed LinkCheck periods (`3 × linkCheckIntervalMs`). A later probe marks it up again. Interval `0` does not clear LoRa. On **Check**, the card is **multi-select** and starts with the photoeyes that are on USB. Only selected slaves with an open COM port are armed. On **Sync photoeyes** and **Drift compensation**, the card is **single-select**. Sync photoeyes starts with a photoeye that is not synced. After a successful sync it selects the next one and does not start it, because the pin 33 wire has to be moved first. A selection with no open COM port syncs over LoRa when that link is up. On **Set master clock** the chips are not selectable.

### 5.1.1 RF (removed)

**Status:** RF OTA sync is **gone** from the tree — no Desktop RF tab, no `sync arm` / `trigger` / `cancel`, no `LwPhy::configureSyncPulse`, no listen/arm FSM. Wired sync (GPIO + FPort-3 `SYNC_TIME`) remains.

**Why it was removed.** A lab check after RF sync, compared with GPIO metrology, left a time difference of **~60 ms**. The frame that produced that residual was **13 bytes** stamped TX-start vs RX-done on AS923 **DR5 (SF7)**; calculated airtime ≈ **46.336 ms**, so the gap was mostly packet airtime plus stamp mismatch. Wired GPIO is microseconds-class, so RF is not the timing path. GNSS PPS ([§5.1.4](#514-gnss-pps)) remains the intended long-term sync.

### 5.1.2 Test time sync

Measure-only lab check, step **3. Check** on the desktop. It never writes an offset (`applyOffsetUs`) or a drift rate. Repeated pulses sample slave − master Δ so you can see whether drift is stable and estimate **drift rate** (µs/s) before or after a wired sync, or while the clocks free-run.

Wired sync ([§5.1.3](#513-wired-time-sync)) applies a **one-time** offset via `applyOffsetUs` and does **not** lock oscillators. Each board’s `LapTimerClock` still runs on its own crystal, so Δ grows slowly over time (typically ppm-scale).

Measuring the drift still needs the slave plugged into the PC. The desktop builds the slope from the slave’s own edge logs (`sync_gpio_edge`) compared with the master. LoRa does not carry those samples, so a slave that is only on the GPIO wire and the radio cannot be measured. Once `sync drift pending` has stored the correction, delivering it with T0 does not need the slave port: a closed port receives it inside the 15-byte `SYNC_TIME`, and an open port receives it in `sync time`.

**Single pulse:** One-click **Send pulse** USB-arms the **selected** slaves and the Master, then fires pin 33 once. Each board logs `sync_gpio_edge` with **`ts_us`** (LapTimerClock at the edge). Slaves emit `sync_gpio_arm_ack` / `sync_gpio_disarm_ack` (`edge` | `timeout` | `master_done`). Slave **3 s edge timeout** after arm (safe with one-button arm+fire). Desktop horizontal stepper: Idle → Arming → Waiting → Complete. Signed duration Δ = slave `ts_us` − master `ts_us`. The Δ table and chart series follow the **selected** set ([§5.1](#51-time-sync)).

```mermaid
sequenceDiagram
  participant UI as Desktop
  participant M as Master
  participant S as Slave

  UI->>S: sync gpio arm test
  S-->>UI: sync_gpio_arm_ack slave
  UI->>M: sync gpio arm test
  M-->>UI: sync_gpio_arm_ack master
  UI->>M: sync gpio fire once
  M->>M: edge ts_us
  M-->>UI: sync_gpio_edge master
  M-->>UI: sync_gpio_disarm_ack master_done
  M->>S: pin33 edge
  S->>S: edge ts_us
  S-->>UI: sync_gpio_edge slave
  S-->>UI: sync_gpio_disarm_ack edge

  Note over S: If no edge within 3s of arm
  S-->>UI: sync_gpio_disarm_ack timeout
```

CLI split `arm` / `fire` still exists. The Check step uses the one-button sequence only. The step gets its tick when a pulse completes. It does not judge the size of Δ, so read the table. A later sync, clock set or restart removes the tick.

**Continuous:** **Continuous** switch beside **Send pulse**. When ON, the desktop auto-fires Test pulses every **interval** seconds (default **3**; editable on Test for ad-hoc metrology). Free-running: no countdown modal and no navigation lock. It stops when you leave the Check step. Wired drift compensate ([§5.1.3](#513-wired-time-sync)) uses a countdown and blocks navigation. Same selection rules as a single **Send pulse**. Measure-only.

**Drift chart:** After each successful pulse, the desktop appends one point per **selected** slave: **x** = elapsed time since Continuous was enabled (**t**, seconds); **y** = signed duration Δ = slave `ts_us` − master `ts_us` (µs). Selected slaves plot on one chart (up to **500** points per series; **Clear series** resets). Legend click toggles a slave’s scatter + fit line. Wired drift compensate reuses this chart. The series is cleared when the drift panel opens or closes, because Check plots compensated time and drift plots raw time.

**RANSAC fit:** Per-slave **RANSAC linear regression** (`ransacLinear.ts` / `driftFitStats.ts`) on (t, Δ) — robust to occasional bad samples (GPIO/IRQ jitter, USB serial backlog). Random two-point hypotheses (≤100 iterations); inlier if |residual| ≤ **50 µs**; best inlier set refit by least squares. Reported KPI: **slope** = drift **µs/s** at **3 decimals** (e.g. `+1.500 µs/s`), **n**, and approximate **SE(slope)**.

**Time difference table:** Columns include Slave / COM / Slave at edge / Δ / **Compensation** — the stored slave drift rate from SD (`drift_rate_1000`), shown as `±X.XXX µs/s` or `—`. Rows are the **selected** slaves for that run. The Compensation column is read-only.

**Why 3 decimal places (`1.500` µs/s, step 0.001):**

- Over a **12 h** event day (`T = 43 200 s`), half-LSB rate error (`0.0005` µs/s) leaves at most **~21.6 µs** residual — enough for lap-timer metrology without over-fitting pulse noise.
- **5 decimals** (`0.00001` µs/s) would need ~45–90 min of continuous sampling for a trustworthy RANSAC slope; too long for pit-lane workflow.
- **2 decimals** (`0.01` µs/s) → half-LSB residual **~216 µs** over 12 h — too loose once Wired offset is already µs-class.
- On-device storage: `drift_rate_1000` = µs/s × 10³ (int32) in `/settings.json`; soft clock applies `corr_us = rate1000 × (now − anchor) / 10⁹` in `LapTimerClock::nowUs()`.

**Why 3 s sample interval:**

- For fixed wall time W, `SE(slope) ∝ √Δt` — shorter Δt helps slightly (more points), but **sub-3 s** (e.g. 1 s) triples USB/GPIO traffic and pulse-failure risk for little SE gain.
- Longer intervals (5–10 s) need more wall time for the same SE; **3 s** balances Quick (~60 points / 3 min) and Precise (~300 points / 15 min) in the drift panel.
- The Check step leaves the interval editable. Wired drift compensate locks **3 s** ([§5.1.3](#513-wired-time-sync)).

### 5.1.3 Wired time sync

One slave on pin 33 per fire. The operator connects that wire. The desktop does not disarm other boards. GPIO carries the 16 timing edges only. T0 and any pending drift travel together, on serial if that slave’s USB port is open, otherwise on FPort 3. This does **not** lock the crystal.

**Modes:**

| Mode | Behavior |
|------|----------|
| **Sync clocks only** | GPIO burst, then T0. USB open: PC sends `sync time <T0_us>` and waits for `sync_commit`. USB closed: slave sends `SYNC_TIME_REQ`, master answers with **11 bytes**. Existing drift on SD is left unchanged. |
| **Drift compensate** | **Measure drift**: clear stale drift on selected slaves → timed sampling (Quick/Precise) with countdown + chart. **Cancel** discards points. When the timer ends, modal **review**: **Apply compensation** (per-selected-slave rate → USB `sync drift set` ACK → success) or **Discard**. Measuring still needs each slave’s COM port. A rate already stored with `sync drift pending` rides with the next T0. |

**Sampling presets** (drift compensate only). Interval is locked at **3 s**. Chart and RANSAC are the same fit as [§5.1.2](#512-test-time-sync).

| Preset | Duration | Interval | Quality |
|--------|----------|----------|---------|
| **Quick** (default) | **3 min** auto-stop | **3 s** fixed | Best-effort (~1–2 dp effective); **Low confidence** if SE > 0.0005 |
| **Precise** | **10 / 15 / 20 min** (default 15) | **3 s** fixed | **Precise ready** when SE(slope) ≤ **0.0005** µs/s |

Timed presets open a **countdown modal** that embeds the live **DriftChart** (same series as the page). The page tabs and the Time Sync steps are blocked until Cancel or completion so the session is not lost.

**Payload and commands (FPort 3):**

| Cmd | Name | Direction | Payload |
|-----|------|-----------|---------|
| `0x03` | SYNC_TIME_REQ | UL | `sync_id` u16. Sent only when the slave USB port is closed. A new burst sends **1**, which means “current pending T0”. The slave does not know the master’s new id yet |
| `0x04` | SYNC_TIME | DL | **11 bytes:** `cmd` \| `sync_id` u16 LE \| `T_master_us` u64 LE. **15 bytes:** above + `drift_rate_1000` i32 LE |
| `0x05` | SYNC_ACK | UL | After every applied `SYNC_TIME`. **11 bytes:** `cmd` \| `sync_id` u16 LE \| `offset_us` i64 LE. **15 bytes:** above + `drift_rate_1000` i32 LE. One shot. Master logs `sync_ack` with `dev_addr` |

**USB, port open:** the slave does not send `0x03` or `0x05`. The PC writes `sync time <T0_us> [drift_rate_1000]`. `T0_us` is the master’s raw epoch of edge 0 (`epoch_us` on `sync_gpio_edge` idx 0, same number as `T_master_us`). `drift_rate_1000`, when present, is the correction already stored by `sync drift pending` (apply as-is). The ACK is `sync_commit` (`T_master_us`, `offset_us`, and `drift_rate_1000` when a rate was sent). A rate also emits `sync_drift_applied`. If `sync time` does not arrive within 3 s, the slave drops the stamps and does not fall back to LoRa.

**Console:** `sync pathdelay`, `sync time <T0_us> [drift_rate_1000]` (slave), `sync drift` (query), `sync drift pending <rate_1000>` (Master), `sync drift set <rate_1000> [anchor_us]` (Slave), `sync drift clear`, `sync gpio arm|fire|disarm`. `sync gpio arm` on a slave still works and is not required: the slave listens from boot and re-arms after a burst, timeout, or test edge. Events: `sync_commit` may include `drift_rate_1000` / `drift_anchor_us`; `sync_drift_applied` for USB set/clear/query and for a `sync time` that carried a rate; `sync_ack` for the LoRa `0x05` uplink; `sync_time_tx` includes `dev_addr`.

**Sequence:**

1. Slave pin 33 is already a CHANGE IRQ (`INPUT_PULLUP`). While it is idle (no edge latched), it refreshes the raw-clock anchors used to turn `micros()` into an epoch. Anchors frozen at boot, or across a later `time set` / `applyOffsetUs`, make `S_i` short by whole `micros()` wraps (about 71.6 min each) and the applied offset then jumps by that gap. Master `sync gpio fire`: non-blocking `IntervalTimer` train (`digitalWriteFast`, immediate first edge, then 10 ms gaps). Watchdog **500 ms** after first edge → `sync_gpio_timeout` if fewer than 16 edges (bad wiring).
2. Master keeps `T0` (raw wall epoch µs of edge 0) and draws a new `sync_id` (`(millis() ^ micros())` masked to 16 bits, never 0). Implied schedule: `T_i = T0 + i × 10000`. Pending drift is kept until the next burst replaces T0. It is not cleared after the first downlink. LinkCheck keeps piggybacking that pending `SYNC_TIME`. When the next burst starts, the master stops sending the previous T0 and drops any queued `SYNC_TIME` until the new burst’s T0 is ready, so a slave cannot pair an old T0 with the new burst’s stamps. If the burst times out, the previous T0 can be sent again.
3. **USB open:** desktop waits for the master’s idx-0 `epoch_us` and the slave’s `sync_gpio_burst_done`, then sends `sync time`. Slave applies the mean of `(T0 + i×gap − S_i) − path_delay_us` and ACKs with `sync_commit`. A stored COM path whose port is closed is not this path.
4. **USB closed:** slave sends FPort-3 `SYNC_TIME_REQ` (`0x03`) with `sync_id` **1** when the radio is free. The master queues `SYNC_TIME` (`0x04`) when a T0 is pending and the request id is that pending id, **0**, or **1**. Payload is 11 bytes, or 15 bytes when `sync drift pending` is set. The downlink carries the real `sync_id` and `T_master_us`. The slave applies the same mean, then rejects a later copy of the id it just applied so a piggybacked repeat is not paired with the next burst. It sends one unconfirmed `0x05` ACK. A missed ACK does not undo the offset or the rate. The desktop marks the run complete when that `sync_ack` `dev_addr` matches the selected slave. The Wired Δ for a closed port is `−offset_us` from that ACK. The slave raw stamp is shown only when its COM port is open.

Constants are fixed in firmware (`SyncGpioLab::kPulses` / `kGapUs`); not sent over the air.

**Desktop Wired flow**

```mermaid
sequenceDiagram
  participant UI as Desktop
  participant M as Master
  participant S as Slave

  Note over S: Pin 33 CHANGE IRQ from boot
  UI->>M: sync gpio fire
  M->>S: pin33 16 edges at 10 ms
  alt Slave USB open
    M-->>UI: edge 0 epoch_us
    S-->>UI: sync_gpio_burst_done
    UI->>S: sync time T0 plus drift when pending
    S-->>UI: sync_commit ACK
  else Slave USB closed
    S->>M: SYNC_TIME_REQ sync_id 1
    alt drift pending
      M->>S: SYNC_TIME 15 bytes
    else T0 only
      M->>S: SYNC_TIME 11 bytes
    end
    S->>M: FPort3 0x05 ACK
    M-->>UI: sync_ack dev_addr
  end
```

### 5.1.4 GNSS PPS

**Status:** intended sync for **every** device (master and each slave). Firmware is not implemented.

Each node has its own u-blox **NEO-M8N**. The PPS / TIMEPULSE edge on Teensy pin **36** is the shared UTC second. Serial8 sets the absolute second: pin **34 = RX8 ← GPS TX**, pin **35 = TX8 → GPS RX**, **9600** 8N1 NMEA. `LapTimerClock` aligns to that edge on each board, so nodes that are not on the wired hub share UTC without a LoRa packet and without the ~60 ms RF residual.

NMEA without a PPS pin is not this method (millisecond-class). Hardware lock: `HARDWARE_DATASHEET` §7.5 / §11 (5-pin socket, VCC `+5V` or `+3V3` per breakout, UART/PPS at 3.3 V).

### 5.1.5 PC time sync

Sets the master’s soft clock from the desktop local time. This is step **1. Set master clock**. The top of the Time Sync page names the master and its COM port on every step. The step has one action, **Set from PC**. When photoeyes are already synced, it asks first, because every photoeye needs a new sync after the master clock is set. It samples the PC local clock (`Date.getMilliseconds()` × 1000, range 0..999999) and sends `time set Y M D h m s us`. A spinner runs until the reply. **Set** or **Failed** stays to the right of the button. Success also shows the ACK `ts_us`, Δ (ACK − sent) and a link to the next step. The command is master only. A slave answers `clock_set_fail` with `msg: master_only`. Success on the master is `clock_set_ok`, then `evt:time` with `wall` and `ts_us`. Slaves are unchanged until the next Wired sync. There is no Read button and no sync-event log.

```mermaid
sequenceDiagram
  participant UI as Desktop
  participant M as Master

  UI->>UI: sample local Date
  Note over UI: us equals milliseconds times 1000
  UI->>M: time set Y M D h m s us
  M->>M: setDateTime
  M-->>UI: clock_set_ok
  M-->>UI: evt time wall and ts_us
  UI->>UI: hint Synced plus ACK and delta

  Note over M: Slave role rejects the set
  M-->>UI: clock_set_fail master_only
  UI->>UI: hint Failed
```

---

### 5.1.6 Sync status on the desktop

The desktop works this out from the events it has seen since it opened (`src/lib/clockSync.ts`). Nothing is stored on disk and the boards are not asked.

| Status | When |
|--------|------|
| **Not confirmed** | No sync was seen since the app opened. The photoeye may still be in sync |
| **Synced … ago** | `sync_commit` from the slave over USB, or `sync_ack` through the master over LoRa, with nothing after it that breaks the sync |
| **Needs sync** | The master clock was set, the master restarted or the photoeye restarted after the last sync, or the last `gate_edge` was more than **60 s** from the master time |

A restart is a board `ts` that goes back by more than **5 s**, because a board boots at `2026-01-01`. A clock set and a sync are not counted as a restart. Set master clock also counts as done when the master is within **5 s** of the PC, so reopening the app does not ask for a new set.

**Limit for a photoeye that is only on LoRa.** The master does not forward the photoeye’s own clock, so a restart is not seen until its next `gate_edge`. That edge is off by far more than 60 s and turns the status to **Needs sync**. Small drift is not detected by this status. Use **Check** for that.

AutoX uses the same status. A course with two or more sections shows a warning that names each photoeye that is not confirmed in sync, with a link to Time Sync. It does not block timing. One section has one photoeye and needs no sync.

### 5.2 LinkCheck probe (replaces ping)

Proprietary ping (`msgType` `0x10`/`0x11`) is **removed**. RF link test uses LoRaWAN **LinkCheck** (CID `0x02`) plus a small app payload. MAC command bytes are [§4.7](#47-mac-commands-fport-0).

### 5.2.1 Flow

```mermaid
sequenceDiagram
  participant S as Slave
  participant M as Master
  participant UI as Desktop

  S->>M: DataUp FPort2 plus LinkCheckReq
  M-->>UI: link_probe_ul
  M->>S: DataDown LinkCheckAns RX1 or RX2
  Note over S: store packet RSSI SNR ansOk
  S->>M: next probe piggybacks those fields
```

Loss counting is **desktop-side** from `seq` gaps (`lost += seq - lastSeq - 1`). ED does not uplink a loss counter. The desktop also clears that slave’s LoRa status when no `link_probe_ul` arrives for three LinkCheck periods. The slave stays in the Time Sync roster.

### 5.2.2 FPort 2 probe payload (8 bytes, little-endian)

Periodic proof-of-link while the slave is joined. The payload carries metrics from the previous LinkCheckAns. `seq` starts at 1 after join or ABP. The uplink is unconfirmed; LinkCheckReq rides in FOpts. The packet flow is [§5.2.1](#521-flow).

| Offset | Field | Notes |
|--------|--------|--------|
| 0…3 | `seq` u32 | Monotonic; reset to 1 after join/ABP |
| 4 | `lastDlRssiDbm` i8 | Packet RSSI of last Ans; `0x7F` = none yet |
| 5 | `lastDlSnrX4` i8 | Packet SNR × 4; `0x7F` = none |
| 6 | `ansOk` u8 | 1 if previous probe got LinkCheckAns in RX1/RX2 |
| 7 | `reserved` | 0 |

### 5.2.3 Interval and link-lost

| Setting | Behavior |
|---------|----------|
| `lw_linkcheck_interval_ms` > 0 | Slave sends a probe every N ms when joined and ED state is `Ready` |
| `lw_linkcheck_interval_ms` = `0` | Probes off |
| `lw_link_lost_ms` > 0 | If no LinkCheckAns for that long **and** probes are enabled, ED leaves network, clears SD session, resets probe state, schedules re-OTAA via `LwJoinRetry` |
| `lw_link_lost_ms` = `0` | Link-lost timer off (independent of probe interval) |

```mermaid
flowchart TD
  poll[Joined and Ready]
  poll --> syncGate{time-sync listen}
  syncGate -->|yes| skip[skip probe and link-lost]
  syncGate -->|no| iv{interval ms}
  iv -->|0| off[probes off and link-lost off]
  iv -->|above 0| lost{no Ans for link_lost_ms}
  lost -->|yes and limit above 0| leave[lw_link_lost leave network]
  leave --> joinGate{auto_join}
  joinGate -->|1| retry[arm LwJoinRetry]
  joinGate -->|0| manual[stay off until lw join]
  lost -->|no or limit 0| due{interval elapsed}
  due -->|yes| tx[send FPort 2]
  tx --> ans{LinkCheckAns}
  ans -->|yes| okNode[reset timer ansOk 1]
  ans -->|no| miss[next payload ansOk 0]
```

Join starts the Ans timer. A LinkCheckAns in RX1 or RX2 resets it, and the next payload carries `ansOk` = 1. No Ans before the next probe: `ansOk` = 0, and the timer keeps running. The retry after link-lost transmits only when `lw_auto_join` = 1 ([§4.3](#43-auto-join-slave)). Otherwise the slave stays off the network until `lw join`. A busy TX retries in 500 ms and does not consume `seq`.

Configure via serial `lw linkcheck <ms>` / `lw linklost <ms>` (saved to SD) or the desktop **Default LinkCheck interval** in Settings (writes `lw linkcheck …` to each connected **slave** on save and on OTAA activation — [§8.1](#81-network-settings-appsettingsjson)).

### 5.2.4 Implementation pointers

| Piece | Location |
|-------|----------|
| Probe poll / encode | `src/lorawan/mac/LwLinkProbe.*` |
| LinkCheckReq append / Ans parse | `LwMacCommands`, `LwEndDevice::sendProbeUplink` |
| LinkADR apply / Ans | `LwMacCommands::processDownlinkCommands`; session `chMask` |
| NS LinkADR + FOpts merge | `LwNetworkServer` (`needLinkAdr`, `pendingFOpts`, `pollDownlinkTx_`) |
| NS Ans + `link_probe_ul` | `LwNetworkServer::handleDataUp_` |
| Probe interval / lost | `SettingsStore::linkCheckIntervalMs()` / `linkLostMs()` |
| Operating channel | `SettingsStore::ulChannel()`; Master listen / LinkADR mask bit |

### 5.3 Photoeye / gate edge (Skidpad, AutoX)

Slave **A6** (Teensy pin 20) photoeye: `INPUT_PULLUP`, **FALLING** IRQ, **300 ms** debounce in firmware. Compensated `LapTimerClock` stamp; **confirmed** uplink. One photoeye per slave.

The 300 ms gap is for mechanical contact bounce, and for not sending an uplink for each bounce. A hit inside it is dropped in the IRQ, so it is never stamped, logged, or uplinked. The desktop Skidpad and AutoX timers each have a separate, longer gap that only decides the lap tag ([§8.2](#82-skidpad), [§8.3](#83-autox)).

The IRQ keeps up to **16** edges. Each slot stores the raw `micros()` stamp and the clock anchors copied at the edge. `poll()` converts a slot once, writes `gate_edge_local` (USB and SD), and pushes one FPort-1 uplink when the end device is joined and `Ready`. Edges that arrive during TX or the Class A windows stay in the ring and go out on later `Ready` periods, about one edge every 2 s at the default 1 s `RECEIVE_DELAY1`. A 17th edge in one burst is dropped and counted in `gate_edge_drop`.

`setEpochUs`, `applyOffsetUs`, and `setDateTime` (PC `time set` and Wired offset) call `Photoeye::onWallClockReplaced()`. Queued slots already hold the pair from the IRQ. The new pair is snapshotted before interrupts are enabled, so the next gate uses the new wall clock. The boot seed (`2026-01-01 00:00:00`) does not notify: the photoeye snapshots when it arms. Folding the soft clock does not notify either. It advances epoch and `micros()` together, so a stored pair stays valid. Taking a past `micros()` stamp with a later `micros0` underflows `uint32` and adds about **71 min 35 s** (`2³²` µs).

```mermaid
sequenceDiagram
  participant S as Slave
  participant M as Master

  S->>S: A6 falling IRQ
  Note over S: debounce 300 ms
  Note over S: USB gate_edge_local
  S->>M: confirmed DataUp FPort 1
  Note over M: ACK in RX1 or RX2
  Note over M: USB gate_edge
```

Each queued edge is sent only when the slave is joined and the end-device state is `Ready`. One uplink is pushed per `Ready` period. Confirmed means the Master ACKs in RX1 or RX2. Master and slave must run this build together: an older image still sends 18 bytes with a gate id in front of the timestamps.

| Offset | Field | Notes |
|--------|--------|--------|
| 0 | `cmd` u8 | `0x01` = gate edge |
| 1…8 | `ts_us` u64 LE | Compensated wall epoch µs |
| 9…16 | `ts_us_raw` u64 LE | Raw epoch µs (pre-drift) |

Master decrypts FPort 1 and emits USB NDJSON `evt: "gate_edge"` (`dev_addr`, `dev_eui`, `ts_us`, `ts_us_raw`, `ts_domain: "compensated"`). That line’s `device_code` is the master. The slave writes `gate_edge_local` to USB and SD when the edge is stamped, including while an uplink is still in flight. Desktop **Skidpad** listens for `gate_edge`, tags the five used for a lap (`start`, `R1`, `R2`, `L1`, `L2`), and lists every `gate_edge` on Raw data ([§8.2](#82-skidpad)). Desktop **AutoX** uses the same `gate_edge` lines for the lap loop ([§8.3](#83-autox)). Only the timer opened last times them ([§8.4](#84-timer-tab)).

| Piece | Location |
|-------|----------|
| IRQ / debounce / UL | `src/Photoeye.*` |
| Master Serial | `SerialLog::eventGateEdge` / `LwNetworkServer::handleDataUp_` |
| Desktop | `SkidpadView`, `src/lib/skidpadRun.ts`, `AutoxView`, `src/lib/autoxRun.ts` |

---

## 6. Defined inputs

### 6.1 USB serial console (`LapTimerConsole`)

Line-oriented, CRLF or LF terminated. Baud **115200**.

| Command | Arguments | Effect |
|---------|-----------|--------|
| `help` / `?` | — | List commands (JSON `help`) |
| `lw join` | — | Slave: start OTAA JoinRequest |
| `lw auto join` | — | Print `lw_auto_join` (`0`/`1`) |
| `lw auto join <0\|1>` | `0` = off, non-zero → `1` | Save auto-join enable; Slave retries join via Ch.7 back-off when not joined ([§4.3](#43-auto-join-slave)) |
| `lw join interval` / `lw join interval <n>` | legacy alias | Same as `lw auto join` (any non-zero → on) |
| `lw abp` | — | Slave: ABP from settings |
| `lw set appeui <16hex>` | — | Save shared AppEUI / JoinEUI |
| `lw set appkey <32hex>` | — | Save OTAA AppKey |
| `lw set ul hop` | — | Print `lw_ul_hop` (`0`/`1`) — legacy |
| `lw set ul hop <0\|1>` | — | Save hop flag (Desktop forces `0`; ED TX ignores hop) |
| `lw set ul channel` | — | Print `lw_ul_channel` |
| `lw set ul channel <n>` | `0…255` (used as `% uplinkCount`) | Save operating/seed channel; **Master:** radio re-init (listen retune) |
| `lw set dr` | — | Print `lw_tx_dr` |
| `lw set dr <0-5>` | AS923 DR0–DR5 | Save data rate; **Master:** re-queue LinkADR + radio re-init |
| `lw set txpower` | — | Print `lw_tx_power` |
| `lw set txpower <0-7>` | RP002 §2.10.3 TXPower | Save TXPower index; **Master:** re-queue LinkADR + radio re-init |
| `lw set nbtrans` | — | Print `lw_nb_trans` |
| `lw set nbtrans <1-15>` | LinkADR NbTrans | Save NbTrans; **Master:** re-queue LinkADR |
| `lw provision otaa <deveui16hex>` | Master only | `provisionOtaa` for DevEUI using stored AppEUI+AppKey |
| `lw up [conf] [port] [hex\|"text"]` | optional confirmed, FPort, payload | Slave: application uplink |
| `lw down <devAddr> [port] ["text"]` | Master only | Queue Class A downlink |
| `lw band [AS923\|EU868]` | omit = print | Set band + radio re-init |
| `lw linkcheck` | — | Print probe interval |
| `lw linkcheck <ms>` | `0` = off | Set/save interval; reset probe session |
| `lw linklost` | — | Print link-lost timeout |
| `lw linklost <ms>` | `0` = off | Set/save ms without Ans before leave + re-OTAA |
| `status` | — | Emit `status` snapshot (`step` / `hint`, `link_ok`, …) |
| `time` / `time set Y M D h m s [us]` | set is master only; `us` 0..999999, omit = 0 | Soft wall clock. Slave set → `clock_set_fail` `msg: master_only`. Success: `clock_set_ok` then `evt:time` |
| `sync pathdelay [us]` | both | Get/set ED path-delay calibration |
| `sync gpio arm\|fire\|disarm` | both / Master fire | Wired GPIO burst (pin 33) |
| `radio` / `radio init` | — | Queue radio re-init |
| `role` / `role master\|slave` | — | Print / save role |
| `device` | — | Device info event |
| `settings` | — | Full SD settings dump (`settings` event) |
| `init master\|slave [force]` | WaitSetup or Run | After `save_()` succeeds, emit `device` and `role_set` (role, UID `device_code`, `initialized: true`), then `requestLoadSd()`. `busy` in other phases. `save_failed` rolls role, code, and flag back. `already_initialized` unless `force`. |
| `reset` | — | Factory reset SD settings (`initialized=false`, LoRaWAN defaults); **role preserved**; radio re-init; emits `device` + `reset_ok` |

Commands that touch the radio are queued via `RadioCommands` and drained on the radio thread.

### 6.2 Role / device settings

Runtime getters include: `isMaster()`, `isSlave()`, `uid64()`, `deviceCode()`, `initialized()`, `bandName()`, `linkCheckIntervalMs()`, `linkLostMs()`, `autoJoin()`, `ulHop()`, `ulChannel()`, LoRaWAN key getters.

### 6.3 Clock (`LapTimerClock`)

| Input | Format | Used for |
|-------|--------|----------|
| Soft wall time | `time set Y M D h m s [us]` (master only) | Serial log timestamps |
| Soft wall read | `time` → `evt:time` with `wall` (ms) + `ts_us` (µs) | Time Sync Test clocks |
| Default anchor | 2026-01-01 00:00:00 until set | Boot. Photoeye copies this at arm, then refreshes on `time set` / Wired offset ([§5.3](#53-photoeye--gate-edge-skidpad-autox)) |

---

## 7. Serial log events

NDJSON, one object per line. Fields are written left to right in the order below. The worked frame is a slave `gate_edge_local` line. The number above a box is the character offset of that field in the example. Inside the box, the first number is the value length and the last line is the example value.

```text
char     0      6                          30                                         61               79
       +------+--------------------------+------------------------------------------+----------------+--------+
       | v    | evt                      | ts                                       | t_us           | role   |
       | 1    | 15                       | 23                                       | 1..10          | 5      |
       | 1    | gate_edge_local          | 2026-12-04 22:45:00.123                  | 4294967295     | slave  |
       +------+--------------------------+------------------------------------------+----------------+--------+
char     94                                         135                                      172              198                    223
       +--------------------------------------------+------------------------------------------+----------------+----------------------+------------------+
       | ts_us_raw                                  | ts_us                                    | ts_domain      | device_code          | initialized      |
       | 26                                         | 26                                       | 11             | 8                    | 4 or 5           |
       | 2026-12-04 22:45:00.123456                 | 2026-12-04 22:45:00.123456               | compensated    | 12345678             | true             |
       +--------------------------------------------+------------------------------------------+----------------+----------------------+------------------+
```

Example, 243 characters, with a 10-digit `t_us` and `initialized` true:

```json
{"v":1,"evt":"gate_edge_local","ts":"2026-12-04 22:45:00.123","t_us":4294967295,"role":"slave","ts_us_raw":"2026-12-04 22:45:00.123456","ts_us":"2026-12-04 22:45:00.123456","ts_domain":"compensated","device_code":"12345678","initialized":true}
```

### `v`

| Value | Length | Description |
|-------|--------|-------------|
| `1` | 1 | Schema version |

### `evt`

| `evt` | Side | Description |
|-------|------|-------------|
| `lw_begin` | both | Stack started (`master_ns` / `slave_ed`) |
| `lw_band` | both | Active regional plan name |
| `lw_join` / `lw_join_ok` / `lw_abp` / `lw_uplink` | slave | Join status / successful join (`dev_addr`, `join_eui`, `dev_eui`) |
| `lw_auto_join_cfg` | slave | Auto-join enable (`lw_auto_join` / `auto_join` = 0\|1) |
| `lw_join_ch7_defer` | slave | Join deferred for Ch.7 airtime budget (`ms` until retry) |
| `lw_provision_otaa` | master | Provision status |
| `status` | both | Periodic/on-demand health: `sd_ok`, `radio_ok`, `joined`, `link_ok`, `auto_join`, `step`, `hint`, … |
| `device` | both | `uid64`, `join_eui`, `dev_eui`, `joined`, `dev_addr`, intervals, `lw_ul_hop`, `lw_ul_channel` |
| `settings` | both | Full `/settings.json` mirror (role, keys, counters, intervals, uplink channel) |
| `lw_ul_hop` / `lw_ul_channel` | both | Boot / set ack (`hop` / `ch` via `eventMsgInt`) |
| `serial_unknown_cmd` | both | Rejected console line; optional `cmd` string |
| `reset_ok` | both | Factory reset complete (`initialized=false`, `uid64` from chip) |
| `link_probe_cfg` | either | Interval applied (`interval_ms`) |
| `link_probe_ul` | **master** | Probe heard: `seq`, `rssi`, `snr` (UL), optional `ed_rssi`/`ed_snr`, `ans_ok`, `dev_addr`, `dev_eui`, `margin` |
| `gate_edge` | **master** | FPort-1 photoeye: `dev_addr`, `dev_eui`, `ts_us`, `ts_us_raw`, `ts_domain` |
| `gate_edge_local` | **slave** | Local A6 hit, logged when stamped (USB and SD), including while an uplink is in flight |
| `gate_edge_drop` | **slave** | Photoeye ring was full (`n` = edges dropped since the last report) |
| `link_probe_dl` | **slave** | Ans window metrics (USB debug): `seq`, `rssi`, `snr`, `margin`, `ans_ok` |
| `lw_link_lost` | **slave** | Link-lost fired (`elapsed` / limit); session cleared, rejoin scheduled |
| `lw_link_lost_cfg` | either | Link-lost timeout applied (`lw_link_lost_ms`) |
| `lw_rx_watchdog` | **slave** | Missed RX Timeout IRQ; detail `join`/`data`; forced Ready/Idle; then SPI probe (fault only if chip gone) |
| `lw_tx_watchdog` | both | Missed TxDone IRQ; detail `join`/`data` (ED) or `ns` (Master re-listen); then SPI probe |
| `lw_ns_oom` | **master** | Device-slot `new` failed; Join/provision rejected |
| `radio_spi_lost` | both | Post-init SPI presence fail; `code` (RadioLib), `trigger` (`watchdog` / `idle_ping`) |
| `radio_init` / init attempt events | both | SX1262 bring-up (boot, auto-retry, or after `radio_spi_lost`) |
| `radio_auto_retry` / `radio_init_stopped` | both | Init retry cadence when `radioOk` is false |
| `help` | both | Command list |
| `sync_*` | both | Time sync: `sync_time_ready` / `sync_time_tx` (`dev_addr`) / `sync_time_req`, `sync_commit`, `sync_ack` (FPort 3 `0x05`), `sync_gpio_*` (`epoch_us` on indexed edges), `sync_gpio_timeout`, `sync_drift_*`, … |

Desktop attributes `link_probe_ul` to the master COM path; card RSSI/SNR updates route to slaves by `dev_eui` (preferred) then `dev_addr`, with a single-slave fallback (slave USB not required). `dev_eui` enables Master-only attribution after re-join when DevAddr changes.

### `ts`

| Value | Length | Description |
|-------|--------|-------------|
| `YYYY-MM-DD HH:MM:SS.mmm` | 23 | Wall time when the line was written, to milliseconds. Not the photoeye hit |
| `invalid` | 7 | Soft clock could not be formatted |

### `t_us`

| Length | Description |
|--------|-------------|
| 1…10 | Raw `micros()` count of the GPIO edge |

### `role`

| Value | Length | Description |
|-------|--------|-------------|
| `master` | 6 | Master |
| `slave` | 5 | Slave |

### `ts_us_raw`

| Length | Description |
|--------|-------------|
| 26 | Hit time with no drift correction |

### `ts_us`

| Length | Description |
|--------|-------------|
| 26 | Same hit with the stored drift applied |

### `ts_domain`

| Value | Length | Description |
|-------|--------|-------------|
| `compensated` | 11 | `ts_us` is the compensated time |

### `device_code`

| Length | Description |
|--------|-------------|
| 8 | Board id. Written by `emitDoc` on every line except the USB-only `log_drop` line, which is `v`, `evt`, `ts`, `n` |

### `initialized`

| Value | Length | Description |
|-------|--------|-------------|
| `true` | 4 | Settings flag. Same `emitDoc` rule as `device_code` |
| `false` | 5 | Settings flag. Same `emitDoc` rule as `device_code` |

---

## 8. Desktop app

| UI | Behavior |
|----|----------|
| Device layout | Master card left column; slave cards right grid |
| Device card RSSI/SNR | Master card: GW UL `rssi`/`snr` from `link_probe_ul`; slave card: ED piggyback `ed_rssi`/`ed_snr` only |
| Device detail RSSI/SNR | Master: GW UL line; slave: single ED line + `lost` + `seq`; hint when probes seen but ED metrics still pending Ans |
| `probeLost` / `lastProbeSeq` | Seq-gap accounting on slave `link_probe_ul`. A new `dev_eui` creates a slave row whose code is the last 8 hex characters of the DevEUI |
| LoRa connected | Slave LoRa drops after three missed LinkCheck periods. The desktop judges this. The slave stays on the Time Sync card |
| **Settings** (device detail) | `settings` command → full SD snapshot on device sheet |
| **OTAA** (slave detail) | AppEUI / AppKey / auto-join enable; provisions Master + `lw join` |
| **Settings** view (app) | Cursor-style categories (General / Region / Radio / OTAA) → `appSettings.json` (see below) |
| **Header** | Tabs: Devices, Time Sync, Timer, Logs, Settings. The app opens on **Devices**. The pill on the right only shows **Master connected** or **Master disconnected**, with the COM port in its tooltip. Connect and disconnect on **Devices** |
| **Time Sync** view | **1. Set master clock** ([§5.1.5](#515-pc-time-sync)), **2. Sync photoeyes** ([§5.1.3](#513-wired-time-sync)), **3. Check** ([§5.1.2](#512-test-time-sync)), and **Drift compensation (optional)**. Every Devices-page slave is listed with its sync status ([§5.1.6](#516-sync-status-on-the-desktop)) and USB and LoRa capsules that turn gray when that link is down. Closed-port sync completes on `sync_ack`; Δ is `−offset_us` |
| **Logs** view | This session or an older one, with timer, lap and tag columns, filters, search and **Export CSV**. See [§8.5](#85-logs-and-csv-export) |
| **Devices** | Card top-right status badge (polled `status`); **Reconnect all** beside Add device |
| **Timer** view | Opens a chooser with **Skidpad** and **AutoX**. The timer opened last records. See [§8.4](#84-timer-tab) |
| **Skidpad** timer | Cone figure-eight; live `SS.UUU`; **Time History** \| **Raw data**. Listens with no Start button. See [§8.2](#82-skidpad) |
| **AutoX** timer | Stadium lap with colored sections; **Edit course** unlocks assign and section changes; **Done** locks the course and it listens with no Start button; **Time History** \| **Raw data**. See [§8.3](#83-autox) |

### 8.1 Network settings (`appSettings.json`)

Desktop Settings UI categories:

| Category | Fields |
|----------|--------|
| **General** | Default auto-join (`0`\|`1`); default LinkCheck interval (ms, `0` = off) |
| **Region** | Regional Parameter (§2.1); operating frequency (923.2 / 923.4) |
| **Radio** | Data Rate + TXPower (RP002-1.0.3 §2.10.3); NbTrans (1–15) |
| **OTAA** | AppEUI, AppKey |

| Field | Meaning |
|-------|---------|
| `appEui` / `appKey` / `autoJoin` | Shared OTAA defaults; `autoJoin` is **0\|1** (enable), not a millisecond period |
| `region` | RP002-1.0.3 §2.1 common name; only **`AS923`** implemented (others listed as not implemented in UI) |
| `ulChannel` | `0` = 923.2 MHz, `1` = 923.4 MHz (AS923 single-select) |
| `dataRate` | AS923 DR0–DR5 (default `5`) |
| `txPower` | AS923 TXPower 0–7 (default `0` = Max EIRP 16 dBm) |
| `nbTrans` | LinkADR NbTrans 1–15 (default `1`) |
| `linkCheckIntervalMs` | Default slave LinkCheck period; `0` = off (default `5000`) |

**Save → Master serial:**

1. `lw set appeui …` / `lw set appkey …`
2. `lw band AS923`
3. `lw set ul hop 0`
4. `lw set ul channel <ulChannel>`
5. `lw set dr <dataRate>`
6. `lw set txpower <txPower>`
7. `lw set nbtrans <nbTrans>`
8. `lw linkcheck <linkCheckIntervalMs>`

**Save → each connected slave:** `lw linkcheck <linkCheckIntervalMs>` (OTAA activate also applies the app default LinkCheck to that slave).

If region / frequency / DR / TX / NbTrans (or credentials) change, the app confirms before pushing and warns that devices may need to **rejoin** or wait for LinkADR after Master updates. Do **not** push operating channel / DR / TX over USB to every slave for the production path — slaves get those via LinkADR after join.

Connect Master USB to receive `link_probe_ul` while slaves probe over LoRa (slave USB optional for metrics).

### 8.2 Skidpad

Assign the start/finish slave on the sensor button. The choice is saved in `skidpadSettings.json` (`startFinishDeviceCode`). With no slave assigned, gate edges are still listed and none are tagged, and the run line reads **Setup**.

The track is the cone figure-eight (`src/assets/skidpad-diagram.svg`). Live lap stacks use `SS.UUU` (capped at `99.999`). While a lap is running, that clock stays blue. A finished split stays the normal text color, and a finished average stays orange, until the run itself is **Finished**. Then every settled time on the figure-eight takes the same purple, green, or yellow as its Time History cell. LEFT / RIGHT labels and the sensor button stay on the drawing.

The side pane is **Time History** | **Raw data**. Time History keeps the last **24** runs (`SKIDPAD_HISTORY_LIMIT`). Each run shows right 1, right 2, average right, left 1, left 2, and average left. Each column is colored on its own. A lower time is faster. **Purple** is the fastest value in that column, and a tie shares purple. **Green** set a best that a later run beat. **Yellow** did not improve the best so far. An empty split stays uncolored. Average numbers use those same colors. They are semibold and italic. The **Avg Right** and **Avg Left** header labels stay orange. Raw data keeps the `#` and `tag` header up even when no gate edge has arrived. Raw data cards take wall time from `ts_us`: `HH:MM` and `SS.mmm` (first three digits of the microseconds). `YYYY-MM-DD` is shown only when that date differs from the newer card. The device label is the 8-character code of the photoeye, taken from the edge’s DevEUI. The master `device_code` on the uplink is not shown. The tooltip is the full `ts_us`.

There is no Start button. Skidpad listens from the moment it is opened (`phase: armed`, label **Ready** when a slave is assigned), and keeps listening on other pages until AutoX is opened ([§8.4](#84-timer-tab)). **Debounce** sits to the right of Run. It is a whole number of milliseconds, default **500**, saved as `debounceMs` in `skidpadSettings.json`. The next tag is added only when the photoeye hit gap (`ts_us`) is greater than that value. An equal gap does not tag. The firmware debounce in [§5.3](#53-photoeye--gate-edge-skidpad-autox) is 300 ms. A hit inside that gap is dropped in the IRQ. It never reaches the log or an uplink. The desktop Debounce is additional. It only withholds the next lap tag. The edge stays on Raw data. The longer gap stays in the app because a hit that is not used as a lap tag might still be worth keeping. No specific case for that is known yet. There is no 1.5 s minimum lap. **Reset** clears the live stopwatch and the open-run count only. History rows and raw edges stay. The next accepted edge is tag `start`.

The live run, the history rows, and the tag map live in the app store for this launch. A tag is written when the `gate_edge` is appended. The tags are also saved beside the log file for Logs and the CSV export ([§8.5](#85-logs-and-csv-export)). Time History is not loaded back after a restart. Each app opening creates `logs/YYYY-MM-DD_HHMMSS.ndjson` under the desktop user-data folder. Logs and Raw data share that file. The Logs page shows its full path. Older openings stay in the `logs` folder and can be opened on Logs. Quit does not delete the file. The file is append-only for the whole launch and keeps every line. The on-screen Logs and Raw data lists keep up to **100,000** lines. Past that, the oldest lines drop down to **99,000** on screen only. Other disk files are `devices.json`, `appSettings.json`, `skidpadSettings.json`, `autoxSettings.json`, and one `.tags.json` beside each log that has timer tags.

**How Raw data picks a row**

The source is the on-screen list, the same array Logs shows. It is not a second list. That list keeps this session's events up to **100,000** lines. The file on disk keeps every line from the launch.

A row is kept only when `evt` is `gate_edge`. Link probes, clock, and sync events stay on Logs. Order is newest first, the same reverse Logs uses.

Membership is not “accepted edges.” An edge is listed when no start/finish slave is assigned, when it came from another device, when the in-app debounce rejected it, or when Skidpad was not the timer recording at that moment.

The tag is a lookup, not a filter. At append time, an edge is tagged only if Skidpad is the recording timer, it matches the assigned slave (`dev_eui` against `devEui` or `uid64`, otherwise `dev_addr`), and the photoeye hit gap is greater than the in-app debounce. The mark is stored under `ts_us|EUI|addr|device_code`. The chip sits between the run number and the time card. No mark means the row stays, with an empty tag slot and no run number. Tags are `start`, `R1`, `R2`, `L1`, and `L2`. The run number `#` matches Time History.

The chip opens a menu with those tags and **none**. Choosing a tag writes that edge. The raw row stays. The other chip that already has that tag is cleared, including when it sits on another run, and the new edge joins that run. The splits are rebuilt from the new stamp: right 1 is `R1` minus `start`, right 2 is `R2` minus `R1`, left 1 is `L1` minus `R2`, left 2 is `L2` minus `L1`. A missing end leaves that split empty. **none** clears that chip and the split that used it. A run that gave up its only edge stays in Time History with empty splits. When that edge was the open lap and the run now has `L2`, the stopwatch stops and Run shows Finished. On the open run, the running clock and the next automatic tag follow the tags that remain, in order from `start`. Putting `L2` back on the earlier edge makes the later edge `start` of the next run. An untagged edge inside a run's rail joins that run. An edge outside every run starts a new one when the chosen tag is not already in use. The open live run takes the same times.

RSSI and the JSON detail stay on Logs. The card shows wall time and the 8-character photoeye code. AutoX uses the same list.

The rail is drawn from tags already on the listed rows. It spans the newest-first indexes of one `runId`. Untagged rows inside that span sit on the line. The number sits on the middle index. A single tagged edge shows the number and no line. When the on-screen list drops an old line past the 100,000 ceiling, that row leaves Raw data and its tag is pruned. The line stays in the session file.

```mermaid
flowchart TD
  listen[Listening]
  edge[gate_edge arrives]
  slave{Assigned slave?}
  debounce{Hit gap greater than debounce?}
  listed[Listed, no tag]
  which{Open run?}
  startTag[Tag start, new run]
  r1[Tag R1]
  r2[Tag R2]
  l1[Tag L1]
  l2[Tag L2, run finished]
  reset[Reset clears live stopwatch]
  listen --> edge
  edge --> slave
  slave -->|no| listed
  slave -->|yes| debounce
  debounce -->|no| listed
  debounce -->|yes| which
  which -->|none or finished| startTag
  which -->|one edge| r1
  which -->|two| r2
  which -->|three| l1
  which -->|four| l2
  startTag --> listen
  r1 --> listen
  r2 --> listen
  l1 --> listen
  l2 --> listen
  reset --> listen
  listed --> listen
```

| Piece | Location |
|-------|----------|
| View | `src/views/SkidpadView.tsx` |
| Run, tags, debounce | `src/lib/skidpadRun.ts` |
| Ingest | `noteGateEdge` in `src/store/appStore.ts` |
| Diagram | `src/assets/skidpad-diagram.svg`, `src/components/SkidpadTrackSvg.tsx` |

### 8.3 AutoX

The page opens as one section: a stadium lap with a checkered start/finish on the bottom straight. Each section is a colored band with arrows in the lap direction. While the course is being edited, every section shows a `+` at its midpoint, up to 8 sections. A click splits that section, and every node moves to equal arc length, so N nodes make N+1 sections. The new gate can stay unassigned until a photoeye is picked. The Sections stepper adds or removes a section the same way. Direction is clockwise from start/finish. Section 1 is the left half when there is one node.

A pin is green when its photoeye is a ready slave and amber when it still needs one. While the course is being edited, click a pin or a gate chip under the map to open the assign popover. Slaves already used by another gate stay listed as in use. A node pin can also be removed from that popover while the course is being edited.

**Done** locks the course and starts listening. It stays disabled until start/finish and every node has a unique ready slave, and the line under the controls says which gate still needs a photoeye. After Done, the first accepted start/finish hit opens the lap. **Edit course** unlocks the lap and clears the open stopwatch. History and raw edges stay. A saved course whose gates are already assigned opens locked, and listens once AutoX is opened from Timer. An incomplete course opens in edit mode. During a lap, a finished section turns green with its time, the current section is blue with a live time, and a section not yet reached stays dim.

Debounce is per slave, default 500 ms, saved in `autoxSettings.json` with the node count and each gate’s device. A hit counts only when it is the next gate and the gap on that slave is greater than the debounce. Any other hit stays on Raw data. The start/finish hit closes the lap and starts the next one.

The right pane is the same **Time History** | **Raw data** layout as Skidpad. History keeps 24 laps. Columns are `#`, one section per split, and Total. A time of 60 s or more reads `M:SS.mmm`, for example `1:45.250`. **Reset** and **Edit course** drop the open lap, and the next start/finish hit does not close it. Raw tags are `S/F` plus one number per node. Each raw card shows the slave that hit, taken from that edge’s DevEUI. The master `device_code` on the uplink is not shown.

| Piece | Location |
|-------|----------|
| View | `src/views/AutoxView.tsx` |
| Run, tags, debounce | `src/lib/autoxRun.ts` |
| Ingest | `noteGateEdge` in `src/store/appStore.ts` |
| Diagram | `src/components/AutoxTrackSvg.tsx` |

### 8.4 Timer tab

**Timer** always opens a chooser with one card for **Skidpad** and one for **AutoX**. Each card shows a small track drawing, whether its photoeyes are assigned, and its state: **Setup**, **Ready**, **Recording** or **Running**. **← All modes** in a timer goes back to the chooser.

Only the timer opened last records. It keeps recording on the chooser and on every other page. Before a timer is opened, gate edges are listed on Logs and Raw data and are not timed.

Opening the other timer while a lap is running asks first. Confirming clears that running lap. Its finished times stay in Time History.

An edge belongs to one timer. Giving it a tag in one timer on Raw data clears the tag it had in the other.

Both timers share the status bar, the photoeye popover, Time History and Raw data. The popover works from the keyboard, and **Esc** closes it.

| Piece | Location |
|-------|----------|
| Chooser and switch confirmation | `src/views/TimerView.tsx` |
| Shared parts | `TimerStatusBar`, `PhotoeyePopover`, `HistoryPane`, `RawEdgeList` in `src/components/` |
| Recording timer | `recordingMode`, `openTimerMode`, `noteGateEdge` in `src/store/appStore.ts` |

### 8.5 Logs and CSV export

**Logs** lists this session, or an older one from the session menu, newest first. **Timer**, **Lap** and **Tag** say how each gate edge was used. The filters are **Gate edges only**, event, device, timer and search. The device filter matches the sender or the photoeye. Only the visible rows are drawn, and the rows being read stay in place when new events arrive. The list holds the newest **100,000** events of a session.

**Timer tags.** `YYYY-MM-DD_HHMMSS.tags.json` is saved beside the log each time a tag changes. The log file itself is not changed. A log from before this version has no tags file and shows empty timer columns.

**Export CSV** writes the chosen session with the current filters. It reads the whole file, so it includes events past the on-screen limit.

| Column | Content |
|--------|---------|
| `ts`, `evt`, `device_code` | From the log line. `device_code` is the sender |
| `photoeye` | 8-character code of the photoeye |
| `dev_eui`, `ts_us`, `ts_us_raw`, `rssi`, `snr` | From the log line |
| `timer_mode`, `lap`, `tag` | `skidpad` or `autox`, the `#` in Time History, and the tag |
| `split`, `split_s` | The split this edge closes, and its time in seconds |
| `closed_lap`, `lap_total_s` | The lap this edge finishes, and its total. An AutoX S/F edge closes one lap and opens the next |
| `side_avg_s` | Skidpad average of right or left |
| `raw_json` | The original log line |

A repeated uplink of the same edge stays in the export. Only its first line has timer columns, so a time is not counted twice.

**Before sharing an export:** `raw_json` keeps every field. The `settings` event includes the LoRaWAN app key and session keys. Turn on **Gate edges only** to leave those lines out.

| Piece | Location |
|-------|----------|
| View | `src/views/LogsView.tsx` |
| Filters and CSV rows | `src/lib/logExport.ts` |
| Tags and split times | `src/lib/timerTags.ts` |
| Files | `electron/main/logFiles.ts` |

---

## 9. Future functions

Suggested template:

```markdown
### F.N <Feature name>

**LoRaWAN:** FPort / MAC CID …

**Payload:** …

**Inputs:** …

**Behavior:** …
```

Reserved ideas (not implemented):

| Idea | Notes |
|------|--------|
| Dual SX1262 Master listen | Hear both AS923 defaults; then ED can rotate among multi-bit `chMask`; move toward strict AS923 (keep both defaults, RX2=923.2) |
| Other RP002 regions | UI already lists §2.1 names as not implemented |
| DeviceTime (`0x0D`) | Optional LoRaWAN MAC DeviceTime; **not** the wired FPort-3 path ([§5.1.3](#513-wired-time-sync)). Absolute time is GNSS PPS ([§5.1.4](#514-gnss-pps)) |
| Phase C — CAD wake | Map CadDone/CadDetected to DIO1; CAD loop instead of continuous RX in arm window; CadDetected → startReceive → stamp **RxDone** (not CadDetected alone). Energy win; expect worse edge jitter until GPIO-characterized |
| Confirmed uplink retransmission | TS001 §4.3.1.3 (Join path already uses Ch.7 back-off) |
| Class C | Continuous RX on ED for low-latency downlinks |
| CFList on Join-accept | Optional; not used in private single-radio flow |
| Idle ED slot reclaim | Slots persist for Master boot; same DevEUI reuses `findByDevEui_` |

When implementing, update §§2–8 and move items out of this list. GNSS PPS sync is [§5.1.4](#514-gnss-pps), not this list.

---

## Document history

| Date | Change |
|------|--------|
| 2026-07-29 | Initial datasheet: proprietary ping payload, serial/API inputs |
| 2026-07-30 | OTAA desktop flow; UID64 DevEUI; device_code from UID last 4 bytes; auto-join interval; settings v5 |
| 2026-07-30 | Fix UID/device_code from dashed string slice; `DeviceIdentity` byte API; `reset` command + desktop Reset button |
| 2026-07-30 | Device page UX: `settings` dump, dev_addr RSSI routing, master-left layout, uppercase codes |
| 2026-07-30 | Slave `lw_ul_hop` / `lw_ul_channel` (defaults off / 0); settings v6; single-channel GW listen note; dual-SX1262 future |
| 2026-07-31 | Private single-radio + LinkADR ChMask; Master listen/RX2 on `lw_ul_channel`; Desktop region/freq (AS923 only) Master-only push; ED TX via `chMask` |
| 2026-07-31 | Desktop Cursor-style Settings (General/Region/Radio/OTAA); AS923 §2.10.3 DR/TXPower + NbTrans + LinkCheck default; LinkADR encodes DR/TX/NbTrans; settings v8 |
| 2026-08-21 | Post-init SX1262 SPI health: `probeSpi` on MAC watchdogs + 10 s idle ping; `radio_spi_lost` → reinit; §3.5 |
| 2026-08-21 | Multi-slave notes (§1 / §3.6); `lw_auto_join` + Ch.7 join back-off; `lw_link_lost_ms`; `status` / link-lost events; console + desktop field sync |
| 2026-08-21 | Dynamic ED slot list (heap); per-device Class A DL arm + Join-Accept priority; remove `kMaxDevices=4` |
| 2026-08-21 | Time sync §3.7 Phase A (GPIO 8-pulse + T0 SYNC_TIME) + Phase B (SF5 short pulse + deferred T_master); Future Phase C CAD / Phase D GPS; Desktop Time Sync capsule UI |
| 2026-08-22 | §3.7 mermaid flows for Test / Phase A / Phase B; LapTimerClock `ts_us`; Devices card status + Reconnect all |
| 2026-08-22 | Test panel edge `ts_us`, arm/disarm acks, 3 s test timeout, stepper UI, duration Δ |
| 2026-08-22 | §3.7 Test post-fire firmware sequence diagram (arm acks, edge `ts_us`, timeout path) |
| 2026-08-23 | Wired tab Test-style stepper, T0 Δ table, one-button Sync now; path_delay removed from Wired UI |
| 2026-08-23 | Test continuous drift mode: switch + interval, multi-slave Δ chart, RANSAC drift µs/s |
| 2026-08-23 | §3.7.1 continuous drift monitor — purpose (clock drift after sync), chart axes, RANSAC fit parameters |
| 2026-08-23 | §3.7.1–3.7.2 wired drift compensation: 3 dp rate on SD, SYNC_TIME +4 B, Quick/Precise presets, why 3 dp + 3 s interval |
| 2026-08-24 | Countdown modal Wired Mode 2 only (embedded DriftChart); Test Continuous free-running |
| 2026-08-24 | Wired Sync+drift auto-starts sampling (no Continuous switch); once-per-connect sync drift query |
| 2026-08-24 | Wired Sync+drift: Start sampling button (no auto-start on mode select) |
| 2026-08-24 | Wired Sync+drift: single Sync + drift button (sync time, then start Continuous) |
| 2026-08-24 | Sync+drift: measure→review Apply/Discard; cancel discards; clear stale drift before measure |
| 2026-09-14 | Phase D **HW pin lock:** NEO-M8N; Serial8 **34 RX / 35 TX**, PPS **36**; secondary sync option beside A/B (`HARDWARE_DATASHEET` §7.5 / §11) |
| 2026-08-26 | FPort-1 photoeye gate edge (A6 FALLING, 10 ms debounce, confirmed UL); Master `gate_edge`; Desktop Skidpad page (FS D4) |
| 2026-08-25 | Time sync Test/Wired **multi-select** slaves; arm/complete only selected COM paths; Wired Sync now multi-slave burst; Drift compensate = Measure drift on selected set |
| 2026-11-11 | Time sync moved to §4. RF (§4.1) struck: lab residual **~60 ms**, calculated SF7 airtime **46.336 ms**. Wired (§4.2) unchanged in substance. GNSS PPS (§4.3) for every device. LinkCheck–Future renumbered to §5–§9 |
| 2026-12-02 | Layers: §2 implementation map, §3 PHY, §4 data link, §5 application (5.1 time sync, 5.2 LinkCheck, 5.3 photoeye). Diagrams for LinkADR, activation keys, SPI health, LinkCheck flow, link-lost, and auto-join |
| 2026-12-02 | §1.1 firmware boot FSM: LoadSd retries the card without clearing `initialized`; WaitSetup only after a successful read; StartRadio then Run |
| 2026-12-02 | Init no longer reloads the card just because `initialized` became true. `device` and `role_set` are sent first, then `requestLoadSd()` |
| 2026-12-02 | RF time sync **removed**: Desktop RF tab gone; firmware Phase B (SF5 pulse, arm/listen FSM, `sync arm|trigger|cancel`, `configureSyncPulse`) deleted. Wired Phase A (GPIO + FPort-3 `SYNC_TIME`) kept |
| 2026-12-02 | Time sync split: §5.1.2 Test (measure-only) before §5.1.3 Wired; GNSS is §5.1.4. Headings in this file stop at ### |
| 2026-12-02 | Time Sync **PC** tab: master-only `time set Y M D h m s [us]` from the desktop local clock; ACK is `evt:time` |
| 2026-12-02 | §5.1.5 PC time sync: Master chip on every tab, Sync-only button, spinner, **Synced** / **Failed** hint, sequence diagram |
| 2026-12-04 | §8.2 Skidpad: no Start button, Reset clears the live stopwatch only, Time History / Raw data, how Raw data picks `gate_edge` rows, listen / tag flowchart |
| 2026-12-04 | One `logs/YYYY-MM-DD_HHMMSS.ndjson` per app launch, shared by Logs and Raw data. Logs shows the path. Session ceiling 100,000 lines |
| 2026-12-04 | Session log is append-only. The 100,000-line trim drops rows on screen only |
| 2026-12-04 | §5.3 photoeye refreshes its frozen clock pair on `time set` / Wired offset. A latched edge keeps the old pair so the stamp does not jump by `2³²` µs |
| 2026-12-06 | §5.3 photoeye keeps up to 16 edges across an uplink and sends one FPort-1 frame per `Ready` period. Payload is 17 bytes (`cmd`, compensated µs, raw µs). `src` and `gate_id` are gone from USB and SD log lines |
| 2026-12-06 | §7 serial log: `gate_edge_local` payload frame (character offsets and value lengths), example line, and possible values for `evt`, `v`, `ts`, `role`, `ts_domain`, and `initialized` |
| 2026-12-06 | §7 field descriptions live in the field tables. "Possible values" headings removed |
| 2026-12-06 | §5.3 photoeye debounce is 300 ms. Captured bounce gaps were 20–167 ms; the shortest separate pass was 1445 ms |
| 2026-12-06 | §8.2 Skidpad Debounce sits to the right of Run. Default 500 ms, saved in `skidpadSettings.json`. The next tag needs a photoeye hit gap greater than that value |
| 2026-12-06 | §8.2 Raw data tag sits between the run number and the time card. Its menu reassigns the edge and rebuilds that run's splits |
| 2026-12-06 | §8.2 Choosing a tag clears the current edge that already has it, even on another run. The new edge joins that run and the split uses the new stamp |
| 2026-12-06 | §8.2 none clears that chip. The raw row stays. An empty run stays in Time History. On the open run the clock and the next tag follow the tags that remain, and putting L2 back on the earlier edge makes the later edge the next start |
| 2026-12-09 | §8.2 Time History uses F1 colors per column: purple fastest, green a beaten best, yellow no improvement. Average numbers are semibold italic. Raw data shows the `#` and `tag` header with no gate edges. When the run is Finished, the figure-eight clocks use those same colors |
| 2026-12-09 | §5.3 / §8.2 explain the two debounces. Firmware drops bounce before the uplink. The desktop gap only skips the tag, and the edge stays logged |
| 2026-12-10 | §5.1.3 Wired sync is one slave. USB open: PC `sync time` and `sync_commit`. USB closed: FPort 3 `SYNC_TIME` then `0x05` ACK. Drift measurement still needs the slave COM port |
| 2026-12-10 | §5.1.3 LoRa request uses `sync_id` 1 for the master’s current T0. Slave ignores a repeat of the id it just applied. Idle GPIO listen refreshes edge anchors so the offset is not the gap since boot |
| 2026-12-10 | Test and Wired share the slave card. LoRa slaves come from `link_probe_ul`. Three missed LinkCheck periods clear LoRa on the desktop |
| 2026-12-10 | Time Sync lists every Devices-page slave. Each chip shows the COM port or `-`, and USB and LoRa capsules that are gray when that link is down |
| 2026-12-10 | Time Sync master chip shows the COM port or `-` and a USB capsule. No LoRa capsule |
| 2026-12-19 | §8.3 AutoX: stadium lap, section `+` and Sections stepper while editing, pin assign, Done locks and listens, Edit course unlocks. Raw cards show the slave from the edge DevEUI |
| 2026-12-19 | §5.1.3 A new wired burst stops the previous T0 until the new T0 is ready, so a LoRa slave does not apply an old SYNC_TIME to the new burst |
| 2026-12-27 | §8.4 Skidpad and AutoX are under one **Timer** tab with a chooser. Only the timer opened last records. The header pill only shows the master status |
| 2026-12-27 | §8.5 Logs shows timer, lap and tag, opens older sessions, filters, and exports CSV. Timer tags are saved in `.tags.json` beside each log |
| 2026-12-27 | §5.1 Time Sync is three steps plus optional drift compensation. §5.1.6 adds a sync status for each photoeye and the AutoX warning |
| 2026-12-27 | §8.2 Raw data shows the photoeye code. §8.3 AutoX times of 60 s or more read `M:SS.mmm`, and a lap dropped by Reset or Edit course is not closed by the next start |
| 2026-12-30 | §8 The Command page is removed. Tab order is Devices, Time Sync, Timer, Logs, Settings |
| 2026-12-30 | §8 The **LinkCheck 5s** button is removed from device detail. Settings and OTAA activation still set the interval |
