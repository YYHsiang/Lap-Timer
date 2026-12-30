# Release notes

## Timer tab, guided Time Sync, and CSV export

**Scope:** `Lap_Timer_Desktop`  
**Theme:** Skidpad and AutoX share one tab, Time Sync is three steps, and Logs exports the original events with their laps.

### What changed

**Timer.** Skidpad and AutoX are now under **Timer**, which opens a chooser. Only the timer you opened last records, and it keeps recording on other pages. Before you open one, gate edges are listed but not timed. Opening the other timer during a lap asks first, then clears that running lap. Finished times stay.

**Header.** The Connect button is gone. The pill only shows whether the master is connected. Connect on **Devices**, where the app opens. The tabs are now Devices, Time Sync, Timer, Logs and Settings. The **Command** page is removed. To type serial commands by hand, disconnect the port in the app and use a serial monitor.

**Time Sync.** The steps are **1. Set master clock**, **2. Sync photoeyes** and **3. Check**, with **Drift compensation** as an optional extra. Each photoeye shows **Synced**, **Needs sync** or **Not confirmed**. AutoX warns when a photoeye in a split course is not confirmed in sync.

**Logs.** New timer, lap and tag columns, filters, search, and a menu for older sessions. **Export CSV** writes the original events with timer mode, lap, tag, splits and totals.

### What was wrong

- Skidpad and AutoX both timed every gate edge, whichever page was open.
- Every AutoX time of 100 s or more showed as `99.999`. Times from 60 s now show minutes, so 105.25 s reads `1:45.250`.
- An AutoX lap dropped by **Reset** or **Edit course** could be closed by the next start.
- Skidpad Raw data showed the master’s code instead of the photoeye’s.

### Good to know

- A photoeye that is only on LoRa shows a restart after its next gate edge, not at once.
- **Check** gets its tick when a pulse completes. Read the difference in the table.
- Logs from before this version have no timer tags, so those columns are empty.
- A full CSV includes the `settings` event, which holds the LoRaWAN keys. Turn on **Gate edges only** before you share one.

### Action

Restart the desktop app. No firmware flash.

---

## A moved tag replaces the current one

**Scope:** `Lap_Timer_Desktop`  
**Theme:** Putting `L2` on the edge you want clears the `L2` that was on the wrong edge, and the split uses the new stamp.

### What it does

Choosing a tag writes that chip and clears the other chip that already has it. The raw row stays. The split and the timer use the new stamp. **none** clears that chip. A run left with no tags stays in Time History with empty splits. If that edge was the open lap and the run now has `L2`, the top-right clock stops and Run shows Finished. On the open run, changing `R2` to `R1` moves the running clock to Right 2, and the next edge is tagged `R2`. Putting `L2` back on the earlier edge makes the later edge the start of the next run.

### Action

Reload the desktop app. No firmware flash.

---

## Raw data tag sits beside the run number

**Scope:** `Lap_Timer_Desktop`  
**Theme:** A wrong cone tag can be reassigned, and that run's splits follow the new order.

### What it does

On Raw data the tag chip is between the run number and the time card. The chip opens a menu: `start`, `R1`, `R2`, `L1`, `L2`, or none. Choosing a tag that the run already uses takes it from the other edge. The splits are rebuilt from the photoeye stamps. A missing end leaves that split empty.

### Action

Reload the desktop app. No firmware flash.

---

## Skidpad debounce is the photoeye gap

**Scope:** `Lap_Timer_Desktop`  
**Theme:** The next skidpad tag waits until the beam breaks are farther apart than the Debounce field.

### What was wrong

The desktop check used the time the PC received the line, and the window was a fixed 100 ms. A bounce that the radio delivered about a second later still took the next tag.

### What it does now

Skidpad shows **Debounce** to the right of Run. The default is 500 ms, saved in `skidpadSettings.json`. The next tag is added only when the photoeye hit gap is greater than that value. A rejected edge stays on Raw data and has no tag.

### Action

Reload the desktop app. No firmware flash.

---

## Gate edges queue across an uplink

**Scope:** `Lap_Timer_Teensy_4_1` (firmware, master and slave)  
**Theme:** A second beam break during an uplink is stamped and sent later, instead of dropped.

### What was wrong

The slave photoeye kept one GPIO stamp. A later falling edge overwrote it, or `poll()` took it while the radio was still in TX or the Class A windows and then did not send it. That hit was gone. FPort 1 also carried a `gate_id` byte that was always `0`, because each slave has one photoeye. Every log line carried `src` set to `lap_timer`, which nothing reads.

### What it does now

The IRQ stores up to 16 edges, each with the clock anchors from the moment the beam broke. The slave logs `gate_edge_local` when it stamps the edge, including while an uplink is in flight, and sends one confirmed FPort-1 uplink each time the end device is `Ready`. A full ring drops the new edge and logs `gate_edge_drop`. The payload is 17 bytes: command `0x01`, compensated epoch µs, raw epoch µs. `src` and `gate_id` are gone from USB and SD lines.

### Action

Flash the **master and the slave** together. An older image still expects the gate byte in front of the timestamps. Desktop does not need a reload for this change.

---

## Photoeye stamp follows the wall clock

**Scope:** `Lap_Timer_Teensy_4_1` (firmware, slave)  
**Theme:** The first gate after a time set uses wall time, not `2026-01-01` plus uptime.

### What was wrong

The slave photoeye copies the clock pair when the pin is armed and converts each beam break with that copy. `time set`, PC sync, and Wired offset updated the live clock and left the copy alone. The copy was replaced only after a gate had already been stamped. The first edge of a run could read `2026-01-01` plus how long the board had been up. Later edges, stamped after that refresh, were real wall time. A lap split from those two stamps was the gap between the two clocks.

### What it does now

`setEpochUs`, `applyOffsetUs`, and `setDateTime` tell the photoeye the wall clock changed. If a beam break is already waiting, that stamp is sent with the old pair, then the new pair is taken before interrupts are enabled. The next gate uses the new clock. Converting a waiting stamp with the new `micros()` anchor would add about **71 min 35 s** (`2³²` µs). The boot seed and the ordinary clock fold do not refresh the pair. The photoeye snapshots when it arms.

### Action

Flash the **slave**. The master does not stamp the photoeye. Reload Desktop only if you also want the Skidpad UI changes below.

---

## Skidpad

**Scope:** `Lap_Timer_Desktop` (host UI)  
**Theme:** The page listens on its own. Raw data lists every gate edge. A tag marks the edges used for a lap.

### What you do

Open Skidpad. There is no Start button. Assign the start/finish slave. The first accepted edge from that slave is tag `start` and opens the run. The next edges are `R1`, `R2`, `L1`, and `L2`. After `L2`, the next accepted edge is `start` of the next run.

**Reset** blanks the live stopwatch only. Time History and the raw edges stay. The next accepted edge is `start` again.

The side pane switches between **Time History** and **Raw data**. The run number `#` matches Time History. A rail groups the tagged edges of one run. The track is the cone figure-eight. Lap times, LEFT/RIGHT, and the sensor button stay.

Raw data uses the same event file as Logs. Each time the app opens it creates a new file, `logs/YYYY-MM-DD_HHMMSS.ndjson`, in the desktop user-data folder. The Logs page shows that path. The file is append-only and keeps every line from this launch. The on-screen list keeps up to 100,000 lines, then drops the oldest rows from the page only. Quit leaves the file in place. Raw data keeps `gate_edge` only, newest first. An edge is still listed when no slave is assigned, when it came from another device, or when the 100 ms desktop debounce rejected it. The tag is a lookup on that list: only an accepted edge from the assigned slave gets `start`, `R1`, `R2`, `L1`, or `L2`. RSSI and the JSON detail stay on Logs.

### Action

Reload Desktop. No firmware flash.

---

## PC time sync

**Scope:** `Lap_Timer_Teensy_4_1` (firmware) + `Lap_Timer_Desktop` (host UI)  
**Theme:** Set the master’s soft clock from the PC. Slaves still follow on the next Wired sync.

### What you do

Connect the master. Open Time sync → **PC**. The Master chip shows the device code and COM port on Test, Wired, and PC. Press **Sync from PC**. A spinner runs until the board replies. **Synced** or **Failed** stays to the right of the button. A success also shows the ACK time and Δ (ACK − sent).

The desktop sends `time set Y M D h m s us` (`us` = PC milliseconds × 1000). Only a master accepts it. A slave answers `clock_set_fail` with `msg: master_only`. Success is `clock_set_ok`, then `evt:time`.

### Action

Flash the **master** with the updated firmware, then reload Desktop. Slaves do not need this flash for the PC set itself. They pick up the new clock on the next Wired sync.

---

## RF time sync removed

**Scope:** `Lap_Timer_Teensy_4_1` (firmware) + `Lap_Timer_Desktop` (host UI)  
**Theme:** Drop OTA RF / Phase B time sync; keep Wired GPIO + LoRa `SYNC_TIME`.

### Why

Lab RF sync left ~**60 ms** residual vs GPIO metrology (mostly SF7 airtime + stamp mismatch). Wired is the supported path; GNSS PPS remains the intended long-term sync.

### Removed

| Layer | What went away |
|-------|----------------|
| Desktop | Time Sync **RF** tab (arm / trigger / cancel / path-delay UI) |
| Console | `sync arm`, `sync trigger`, `sync cancel` |
| Firmware | Phase B arm/listen FSM, SF5 sync pulse (`configureSyncPulse`), RF IRQ stamp / suppress hooks |

### Unchanged

- **Test** GPIO metrology (`sync gpio arm test` / `fire once`)
- **Wired Sync now** (`sync gpio arm` / `fire` → FPort-3 `SYNC_TIME` → `sync_commit`)
- `sync pathdelay`, `sync drift …`

### Action

Flash **master and slaves** with the updated firmware; reload Desktop.

---

## Firmware boot and device init

**Scope:** `Lap_Timer_Teensy_4_1` (firmware)  
**Theme:** Load settings before LoRaWAN, and keep a saved init from being wiped.

### Boot order

`setup()` is **InitHw**: USB serial and the three threads. It does not mount the card or start LoRaWAN. The radio thread then runs `BootFsm::poll`:

1. **LoadSd** retries `SD.begin` every 500 ms. A mount timeout logs `sd_error` / `mount_failed` once. It does not clear `initialized`, and a later successful mount still reads `/settings.json`.
2. **WaitSetup** when the file is missing, `initialized` is false, `device_code` is empty, or JSON still fails after 3 reads. USB `init master|slave` is the way out. A torn file is rewritten as a clean uninitialized `/settings.json`.
3. **StartRadio** (drift, SD log, sync GPIO, photoeye, SX1262) runs only after a load that is actually initialized. **Run** is `LwStack::poll`.

### Init wiped the new device code

**Problem:** Initialize reported complete, but the reply had no device code. The board came back as an uninitialized master.

**Cause:** WaitSetup reloaded the card as soon as `initialized` flipped true, while `save_()` was still writing from that memory. The reload applied the blank master defaults, so the new slave role and device code never stayed on the card.

**Fix:** WaitSetup stays put until `init` calls `requestLoadSd()` after `save_()` returns. `device` and `role_set` are queued first, then the card is reloaded. `busy` outside WaitSetup or Run. `save_failed` rolls the role, code, and flag back.

Verified on COM4: `role_set` role `slave`, device code `0c3c69d7`, `initialized: true`. The following `status` was `sd_ok: true`, step `ok`.

Flash the Teensy, then restart Desktop. This fix does not change Desktop behavior.

---

## Time sync & drift compensation

**Scope:** `Lap_Timer_Teensy_4_1` (firmware) + `Lap_Timer_Desktop` (host UI)  
**Theme:** Correct wired offset sync, clear raw vs compensated timestamps, and reliable drift apply.

---

## Multi-slave COM selection (Desktop)

**Problem:** With more than one slave open on USB, **Test** (and continuous / drift sampling) armed **every** connected slave COM and required **all** of them to report a GPIO edge before marking the pulse **Complete**. Extra ports that were not on the pin-33 bus stayed **partial**, so continuous drift never recorded points. Slave chips were **single-select**, which did not control who was armed. **Wired → Sync now** only targeted one slave per burst.

**Fix (Desktop `TimeSyncView`):**

| Change | Behavior |
|--------|----------|
| **Multi-select** | On **Test** and **Wired**, click slave chips to toggle selection (multiple highlighted). |
| **Default** | All currently connected slaves start selected; disconnects prune the set. |
| **Test / Continuous** | Arm and “complete” only for **selected** slave paths (+ Master). Deselect any COM slave not wired to pin 33. |
| **Wired → Sync now** | Arms **all selected** slaves, then Master, then one burst; waits for `sync_commit` per selected path. Δ table shows one row per selected slave. |
| **Wired → Drift compensate** | Clear / measure / apply use the **selected** set (per-slave fit + `sync drift set`). |

No firmware change required for this UI behavior. Reload Desktop after updating.

**How to use:** Connect Master + slaves → Time sync → select only GPIO-bus slaves → **Send pulse** / **Sync now**.

---

## Summary

This release fixes a class of “clocks look wrong after sync” bugs and clarifies how Desktop and Teensy share time:

1. **Wired Sync clocks** could leave a residual of ~**1 h 11 m 35 s** (`2³²` µs) because GPIO edge times were converted with the wrong clock anchors.
2. **Drift compensation** is measured on **raw** time and applied with the correct sign on the Teensy (`correction = −measured_slope`).
3. Every `sync_gpio_edge` now carries **both** `ts_us_raw` and `ts_us` (compensated), and the Desktop UI picks the right field per screen.
4. **Multi-slave USB:** Test/Wired multi-select so only selected COM slaves are armed (see above).

Flash **both** master and slave with the updated firmware; reload Desktop.

---

## Timestamp domains

| Field | Meaning |
|--------|---------|
| `ts_us_raw` | Soft wall time **without** drift compensation (offset sync / drift fit) |
| `ts_us` | Soft wall time **with** stored drift applied (`ts_domain: "compensated"`) |
| Δ | Always **slave − master** on the chosen domain |

| UI surface | Domain | Why |
|------------|--------|-----|
| Wired → **Sync clocks only** | **raw** | Offset sync must not mix in drift |
| Wired → **Drift compensate** (measure plot) | **raw** | Fit crystal drift on uncompensated Δ |
| **Test** (single edge / continuous) | **compensated** | Verify flat Δ after Apply |

Desktop never rewrites Teensy stamps; it only chooses which JSON field to plot/compare.

---

## Problem 1 — Wired sync “stuck” by ~71:34.967 (micros wrap)

### What you saw

After **Sync clocks only**:

- Master T0 (raw) ≈ `01:32:xx`
- Slave T0 (raw) ≈ `00:21:xx`
- Δ ≈ **`−0000-00-00 01:11:34.967…`**
- `sync_commit.offset_us` was only **~100–200 µs**
- A second Sync still showed ~1 h 11 m on raw; slave wall time did not jump to match master

Numerically:

```text
2³² µs = 4_294_967_296 µs = 1 h 11 m 34.967296 s
```

Displayed Δ matched **−(2³² + small_residual)**. Firmware applied only the small residual.

### Root cause

Soft time is `g_epochUs0 + (micros() − g_micros0)` with `uint32_t` micros (wraps every ~71.6 min).

GPIO edges are stamped in an ISR as raw `micros()`. Converting them to wall epoch must use anchors taken **at or before** the edge:

```text
edge_epoch = epoch0 + (uint32_t)(edge_micros − micros0)
```

**Bug:** Burst logging / slave sync path often took a **new** `snapshotAnchors()` *after* the edges (and after other Serial logs had folded the clock). Then `edge_micros < micros0`, the `uint32` subtraction **underflowed**, and the edge epoch gained ~**2³²** µs.

So:

- USB `sync_gpio_edge` strings still showed the true lagging slave clock (~00:21)
- Sync math used “boosted” slave epochs (~01:32, matching master)
- `offset_us` ≈ tens–hundreds of µs only → **the real 71-minute gap was never applied**

```mermaid
flowchart TB
  subgraph before [Before fix — broken path]
    A1[Arm / fire burst] --> B1[ISR stores edge micros]
    B1 --> C1[Poll: snapshotAnchors AFTER edges]
    C1 --> D1["epoch = epoch0 + (edge − micros0) as uint32"]
    D1 --> E1{edge < micros0?}
    E1 -->|yes| F1["Underflow → +2³² µs"]
    E1 -->|no| G1[OK]
    F1 --> H1[edWiredEpoch ≈ master T0]
    H1 --> I1["offset ≈ residual only (~200 µs)"]
    I1 --> J1[Slave soft clock still ~71 min behind]
  end
```

### Fix

1. **`LapTimerClock::snapshotAnchors`** folds the soft clock first, then freezes `(epoch0, micros0)`.
2. **Burst arm / master fire** freezes **arm-time** anchors before edges.
3. All burst edge logs and `completedEpochUs_[]` use those arm anchors.
4. **`takeSlaveBurst`** returns precomputed epochs; `applyWiredOffset_` no longer re-converts stamps against a later snapshot.

```mermaid
flowchart TB
  subgraph after [After fix — correct path]
    A2[Arm / fire: snapshotAnchors → armEpoch, armMicros] --> B2[ISR stores edge micros]
    B2 --> C2["edge_epoch = armEpoch + (edge − armMicros)"]
    C2 --> D2[Log ts_us_raw / store completedEpochUs]
    D2 --> E2[Slave: SYNC_TIME with master T0]
    E2 --> F2["offset = mean(master_i − slave_i) − path_delay"]
    F2 --> G2[applyOffsetUs — full gap including any 2³² wrap]
    G2 --> H2[Next Sync / Test: raw Δ near 0]
  end
```

### Wired Sync clocks only — end-to-end flow

```mermaid
sequenceDiagram
  participant UI as Desktop
  participant M as Master Teensy
  participant S as Slave Teensy

  UI->>S: sync gpio arm
  Note over S: freeze arm anchors
  UI->>M: sync gpio arm
  Note over M: freeze arm anchors
  UI->>M: sync gpio fire
  Note over M: re-freeze anchors, 16-edge burst
  M-->>UI: sync_gpio_edge ×16 (raw + compensated)
  S-->>UI: sync_gpio_edge ×16 (raw + compensated)
  M->>M: pending T0 = edge0 epoch (arm anchors)
  S->>S: edWiredEpoch[] = completedEpochUs (arm anchors)
  S->>M: SYNC_TIME_REQ (LoRa Class A)
  M->>S: SYNC_TIME (T_master, optional drift)
  S->>S: applyWiredOffset_ → sync_commit
  S-->>UI: sync_commit (offset_us, …)
```

**Expectation after flash:** first Sync may show a large `offset_us` (including ~2³² if clocks were a wrap apart). A **second** Sync / Test should show raw Δ on the order of µs–ms, not ~1 h 11 m.

---

## Problem 2 — Drift sign / residual slope

### What you saw

After measuring slope and applying compensation, Test plots still showed roughly **twice** the measured drift (wrong sign → residual ≈ 2× measured).

### Fix

| Layer | Behavior |
|--------|----------|
| Desktop | Sends **measured** slope × 1000 (`Δ(slave−master)` µs/s × 1000) via `sync drift set` |
| Teensy `sync drift set` / `pending` | Stores **`correction = −measured`** |
| LoRa SYNC_TIME drift field | Already-corrected rate; slave applies as-is |

Measure and fit use **raw** stamps so stored compensation does not pollute the slope.

---

## Problem 3 — Mode 2 / UI clarity

### Changes

- Wired mode **“Drift compensate”**: clear drift → sample → **Apply** over USB `sync drift set` only (no GPIO offset burst on Apply).
- Wired mode **“Sync clocks only”**: GPIO burst + LoRa SYNC_TIME offset (unchanged intent; now with correct epochs).
- Countdown modal arms immediately when Measure drift is pressed.
- Explicit domain badges / notes: raw vs compensated per panel.

```mermaid
flowchart LR
  subgraph sync_only [Sync clocks only]
    S1[Sync now] --> S2[GPIO burst]
    S2 --> S3[LoRa SYNC_TIME]
    S3 --> S4[applyOffsetUs]
  end

  subgraph drift [Drift compensate]
    D1[Measure drift] --> D2[sync drift clear]
    D2 --> D3[Sample on raw Δ]
    D3 --> D4[Apply]
    D4 --> D5["sync drift set measured_slope"]
    D5 --> D6[Teensy stores −slope]
  end

  subgraph test [Test]
    T1[Single / continuous edge] --> T2[Compare compensated Δ]
  end
```

---

## Dual timestamps on every GPIO edge

Firmware (`SerialLog::eventSyncGpioEdgeIdx`):

```json
{
  "evt": "sync_gpio_edge",
  "role": "master|slave",
  "idx": 0,
  "ts_us_raw": "YYYY-MM-DD HH:MM:SS.uuuuuu",
  "ts_us": "YYYY-MM-DD HH:MM:SS.uuuuuu",
  "ts_domain": "compensated"
}
```

When no drift is stored, `ts_us` equals `ts_us_raw`.

---

## Files touched (high level)

### Firmware — `Software/Lap_Timer_Teensy_4_1`

| Area | Files |
|------|--------|
| Soft clock fold / anchors | `LapTimerClock.cpp`, `LapTimerClock.h` |
| GPIO burst arm-time epochs | `SyncGpioLab.cpp`, `SyncGpioLab.h` |
| Wired offset uses precomputed epochs | `lorawan/mac/LwTimeSync.cpp` |
| Dual stamp emit | `SerialLog.cpp` |
| Drift set = −measured | `LapTimerConsole.cpp` (+ help text in SerialLog) |

### Desktop — `Software/Lap_Timer_Desktop`

| Area | Files |
|------|--------|
| Domain-aware edge pick / Sync & Drift / Test UI / multi-slave select | `src/views/TimeSyncView.tsx` |
| Charts / countdown labels | `src/components/DriftChart.tsx`, `SamplingCountdownModal.tsx` |
| Drift fit helpers | `src/lib/driftFitStats.ts` |

---

## Verification checklist

1. Flash **master and slave** with this firmware; restart Desktop.
2. **Sync clocks only** → Sync now → note `offset_us` and raw Δ.
3. Sync now again → raw Δ should be near **0** (not `−01:11:34.967`).
4. **Drift compensate** → Measure → Apply → **Test** → compensated Δ should stay roughly flat (slope near 0).
5. Confirm Sync table badges say **raw**; Test badges say **compensated**.
6. With **two+** slave COMs open: multi-select only the GPIO-wired slave(s) → **Send pulse** reaches **Done** (not partial). Optional: select several wired slaves → **Sync now** syncs that set in one burst.

---

## Glossary

| Term | Definition |
|------|------------|
| Soft clock | Teensy wall time from `g_epochUs0` + folded `micros()` |
| Arm anchors | `(epoch0, micros0)` frozen when arming/firing, before burst edges |
| `rate1000` | Drift in µs/s × 1000 (three decimal places) |
| Path delay | Optional calibrated delay subtracted in `offset = meanΔ − path_delay` |
