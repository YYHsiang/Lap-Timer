# Chenggong Lake range test area

**Site:** 成功湖 (Chenggong Lake), NTHU campus  
**Map scale:** Google Maps bar bottom-right = **20 m**  
**Radar center:** Location **1** (0 m)

![Chenggong Lake range radar — rings from Loc 1](docs/range_test/chenggong_lake_range_radar.png)

Concentric rings every **50 m** (50 / 100 / 150 / 200 m) are centered on Location 1. Distances below are approximate from that overlay and the 20 m scale.

| Loc | Position (path) | ≈ distance from Loc 1 |
|-----|-----------------|------------------------|
| 1 | NE shore (radar origin) | 0 m |
| 2 | North shore, west of 1 | ~40 m |
| 6 | East shore (昱寧亭) | ~105 m |
| 3 | West shore (bridge / 寄梅亭) | ~125 m |
| 5 | South shore | ~165 m |
| 4 | SW tip of path | ~210 m |

Walk order around the lake is typically **1 → 2 → 3 → 4 → 5 → 6**.

\*ED RSSI/SNR in the result tables are piggybacked from the **previous** downlink Ans (not the same instant as that UL).

---

## Test 1

**Result:** Healthy through Loc 1–3. After seq **118** (~toward Loc 4), master stops hearing uplinks — full outage (hard stop / stuck state), not a soft SNR cliff.

### Settings

| Setting | Value |
|---|---|
| Role | Master logs `link_probe_ul`; slave OTAA + LinkCheck |
| Interval | **5 s** (Δts ≈ 5.000 s from log) |
| Data rate | **DR5** (SF7 / 125 kHz) |
| TX power | default **TXPower 0** → 16 dBm EIRP (AS923) |
| Channel | default **ul channel 0** (923.2 MHz AS923) |
| Soft RX/TX WDT | **Not yet** (added after this test) |

### Payload

| Item | Value |
|---|---|
| App FRM | **8 bytes** on **FPort 2** |
| MAC | **LinkCheckReq** (CID `0x02`, 1 byte) in **FOpts** |

**FPort 2 layout (8 bytes LE):**

| Offset | Field | Size |
|---|---|---|
| 0–3 | `seq` | u32 |
| 4 | `lastDlRssiDbm` | i8 |
| 5 | `lastDlSnrX4` | i8 (SNR × 4) |
| 6 | `ansOk` | u8 |
| 7 | `reserved` | u8 |

### Results (master `link_probe_ul`)

| Location | ≈ dist | Seq | n | GW UL RSSI | GW UL SNR | ED RSSI | ED SNR | Notes |
|---|---|---|---|---|---|---|---|---|
| **1** | 0 m | 1–20 | 19† | **−25.2 dBm** | **12.34 dB** | −25.3 | 12.49 | Seq **9** missing; `ans_ok=0` on 1,3,10 |
| **2** | ~40 m | 35–55 | 21 | **−55.2 dBm** | **12.50 dB** | −54.3 | 12.55 | All `ans_ok=1` |
| **3** | ~125 m | 82–102 | 21 | **−66.2 dBm** | **12.42 dB** | −64.8 | 12.44 | All `ans_ok=1` |
| **4** | ~210 m | — | 0 | — | — | — | — | Lost after seq **118** while moving |
| **5–6** | — | — | — | — | — | — | — | Not reached |

†Expected 20 probes at Loc 1; master logged **19**.

```text
Loc1 −25 dBm → Loc2 −55 dBm (−30 dB) → Loc3 −66 dBm (−11 dB) → Loc4 lost
SNR ≈ 12–12.5 dB throughout (still high; not SNR-limited)
```

**Bottom line:** Usable through Loc 3 at race DR. Failure toward Loc 4 looked like a **hard stop** (state/IRQ), not gradual SNR death. Soft WDT was added afterward.

---

## Test 2

**Result:** All six stops completed end-to-end. Link held through ~−80 dBm (Loc 4) with occasional Ans misses; recovered after weak spots (no hard freeze).

### Settings

| Setting | Value |
|---|---|
| Role | Master logs `link_probe_ul`; slave OTAA + LinkCheck |
| Interval | **5 s** (Δts ≈ 5.000 s from log) |
| Data rate | **DR5** (SF7 / 125 kHz) |
| TX power | default **TXPower 0** → 16 dBm EIRP (AS923) |
| Channel | default **ul channel 0** (923.2 MHz AS923) |
| Soft RX/TX WDT | **Enabled** (post–Test 1 firmware) |

### Payload

| Item | Value |
|---|---|
| App FRM | **8 bytes** on **FPort 2** |
| MAC | **LinkCheckReq** (CID `0x02`, 1 byte) in **FOpts** |

**FPort 2 layout (8 bytes LE):**

| Offset | Field | Size |
|---|---|---|
| 0–3 | `seq` | u32 |
| 4 | `lastDlRssiDbm` | i8 |
| 5 | `lastDlSnrX4` | i8 (SNR × 4) |
| 6 | `ansOk` | u8 |
| 7 | `reserved` | u8 |

### Results (master `link_probe_ul`)

| Location | ≈ dist | Seq | n | GW UL RSSI | GW UL SNR | ED RSSI | ED SNR | Ans OK |
|---|---|---|---|---|---|---|---|---|
| **1** | 0 m | 35–55 | 21 | **−22.9 dBm** | **12.80 dB** | −23.0 | 12.52 | 21/21 (100%) |
| **2** | ~40 m | 67–87 | 21 | **−48.4 dBm** | **12.39 dB** | −47.9 | 12.45 | 21/21 (100%) |
| **3** | ~125 m | 120–140 | 21 | **−53.8 dBm** | **12.54 dB** | −53.8 | 12.37 | 19/21 (90%) |
| **4** | ~210 m | 170–190 | 21 | **−79.9 dBm** | **12.24 dB** | −78.4 | 11.86 | 19/21 (90%) |
| **5** | ~165 m | 208–228 | 21 | **−61.3 dBm** | **12.21 dB** | −61.5 | 12.51 | 19/21 (90%) |
| **6** | ~105 m | 254–274 | 21 | **−63.7 dBm** | **12.38 dB** | −63.7 | 12.60 | 19/21 (90%) |

```text
L1 −23 → L2 −48 → L3 −54 → L4 −80 → L5 −61 → L6 −64 → (return ~−20 by seq 300+)
```

- Loc 4 is the weakest stop (~−80 dBm; one UL at −93 / SNR 9.5).
- Loc 5–6 stronger again (geometry / LOS vs Loc 4).
- Ans misses from Loc 3 onward (~10%); one UL gap seq 191 → 193.
- SNR stayed ~12 dB at every stop — still not SNR-limited at DR5 through Loc 4.

**Bottom line:** At DR5 / 8-byte LinkCheck @ 5 s, solid through six stops. Treat **Loc 4 (~−80 dBm)** as the edge for race coverage; Ans loss shows up before UL loss.
