#include "SerialLog.h"

#include "LapTimerClock.h"
#include "SettingsStore.h"

#include <ArduinoJson.h>
#include <RadioLib.h>
#include <TeensyThreads.h>
#include <stdio.h>
#include <string.h>

namespace {

Threads::Mutex gMutex;

constexpr size_t kLineCap = 512;
constexpr size_t kUsbRing = 24;
constexpr size_t kSdRing = 48;

char gUsbLines[kUsbRing][kLineCap];
size_t gUsbHead = 0;
size_t gUsbTail = 0;
uint32_t gUsbDropCount = 0;

char gSdLines[kSdRing][kLineCap];
size_t gSdHead = 0;
size_t gSdTail = 0;
uint32_t gSdDropCount = 0;

void appendTs(JsonDocument& doc) {
    char ts[LapTimerClock::kTimestampStrBufMin];
    if (LapTimerClock::formatNow(ts, sizeof(ts))) {
        doc["ts"] = ts;
    } else {
        doc["ts"] = "invalid";
    }
}

void appendDeviceInfo(JsonDocument& doc) {
    doc["device_code"] = SettingsStore::deviceCode();
    doc["initialized"] = SettingsStore::initialized();
}

void enqueueRing(char lines[][kLineCap], size_t cap, size_t& head, size_t& tail, uint32_t& drops, const char* line) {
    size_t next = (head + 1) % cap;
    if (next == tail) {
        tail = (tail + 1) % cap;
        drops++;
    }
    strncpy(lines[head], line, kLineCap - 1);
    lines[head][kLineCap - 1] = '\0';
    head = next;
}

void emitDocUsbOnly(JsonDocument& doc) {
    appendDeviceInfo(doc);
    char line[kLineCap];
    size_t n = serializeJson(doc, line, sizeof(line));
    if (n == 0 || n >= sizeof(line)) {
        return;
    }
    line[n] = '\0';
    Threads::Scope lock(gMutex);
    enqueueRing(gUsbLines, kUsbRing, gUsbHead, gUsbTail, gUsbDropCount, line);
}

void emitDoc(JsonDocument& doc) {
    appendDeviceInfo(doc);
    char line[kLineCap];
    size_t n = serializeJson(doc, line, sizeof(line));
    if (n == 0 || n >= sizeof(line)) {
        return;
    }
    line[n] = '\0';

    Threads::Scope lock(gMutex);
    enqueueRing(gUsbLines, kUsbRing, gUsbHead, gUsbTail, gUsbDropCount, line);
    enqueueRing(gSdLines, kSdRing, gSdHead, gSdTail, gSdDropCount, line);
}

} // namespace

void SerialLog::begin() {}

bool SerialLog::popSdLine(char* out, size_t outCap) {
    if (out == nullptr || outCap < 2) {
        return false;
    }
    Threads::Scope lock(gMutex);
    if (gSdTail == gSdHead) {
        return false;
    }
    strncpy(out, gSdLines[gSdTail], outCap - 1);
    out[outCap - 1] = '\0';
    gSdTail = (gSdTail + 1) % kSdRing;
    return true;
}

uint32_t SerialLog::takeSdDropCount() {
    Threads::Scope lock(gMutex);
    uint32_t n = gSdDropCount;
    gSdDropCount = 0;
    return n;
}

void SerialLog::flush() {
    char line[kLineCap];
    for (;;) {
        uint32_t drops = 0;
        gMutex.lock();
        if (gUsbTail == gUsbHead) {
            drops = gUsbDropCount;
            gUsbDropCount = 0;
            gMutex.unlock();

            if (drops > 0) {
                JsonDocument doc;
                doc["v"] = kSchemaVersion;
                doc["src"] = "lap_timer";
                doc["evt"] = "log_drop";
                appendTs(doc);
                doc["n"] = drops;
                char buf[kLineCap];
                (void)serializeJson(doc, buf, sizeof(buf));
                Serial.print(buf);
                Serial.print('\n');
            }
            break;
        }
        strncpy(line, gUsbLines[gUsbTail], kLineCap);
        gUsbTail = (gUsbTail + 1) % kUsbRing;
        gMutex.unlock();
        Serial.print(line);
        Serial.print('\n');
    }
}

void SerialLog::eventRadioInitAttempt(uint8_t attempt, uint8_t total, int16_t code) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "radio_init";
    appendTs(doc);
    doc["attempt"] = attempt;
    doc["total"] = total;
    doc["code"] = code;
    doc["ok"] = (code == 0);
    emitDoc(doc);
}

void SerialLog::eventRadioInitStopped(uint32_t nextRetrySec) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "radio_init_stopped";
    appendTs(doc);
    doc["next_retry_s"] = nextRetrySec;
    emitDoc(doc);
}

void SerialLog::eventRadioAutoRetry() {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "radio_auto_retry";
    appendTs(doc);
    emitDoc(doc);
}

void SerialLog::eventRadioCmdDropped() {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "radio_cmd_dropped";
    appendTs(doc);
    emitDoc(doc);
}

void SerialLog::eventRadioSpiLost(int16_t code, const char* trigger) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "radio_spi_lost";
    appendTs(doc);
    doc["code"] = code;
    if (trigger != nullptr && trigger[0] != '\0') {
        doc["trigger"] = trigger;
    }
    emitDoc(doc);
}

void SerialLog::eventLinkProbeUl(uint32_t seq, float gwRssi, float gwSnr, int8_t edRssi, int8_t edSnrX4, uint8_t ansOk,
                                 uint32_t devAddr, uint8_t margin, const uint8_t* devEui) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "link_probe_ul";
    appendTs(doc);
    doc["seq"] = seq;
    doc["rssi"] = gwRssi;
    doc["snr"] = gwSnr;
    if (edRssi != 0x7F) {
        doc["ed_rssi"] = edRssi;
    }
    if (edSnrX4 != 0x7F) {
        doc["ed_snr"] = (float)edSnrX4 / 4.0f;
    }
    doc["ans_ok"] = ansOk;
    doc["dev_addr"] = devAddr;
    doc["margin"] = margin;
    if (devEui != nullptr) {
        char hex[17];
        for (size_t i = 0; i < 8; i++) {
            const uint8_t b = devEui[i];
            const char hi = (b >> 4) & 0x0F;
            const char lo = b & 0x0F;
            hex[i * 2] = static_cast<char>(hi < 10 ? '0' + hi : 'A' + (hi - 10));
            hex[i * 2 + 1] = static_cast<char>(lo < 10 ? '0' + lo : 'A' + (lo - 10));
        }
        hex[16] = '\0';
        doc["dev_eui"] = hex;
    }
    emitDoc(doc);
}

void SerialLog::eventLinkProbeDl(uint32_t seq, float rssi, float snr, uint8_t margin, uint8_t ansOk) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "link_probe_dl";
    appendTs(doc);
    doc["seq"] = seq;
    doc["rssi"] = rssi;
    doc["snr"] = snr;
    doc["margin"] = margin;
    doc["ans_ok"] = ansOk;
    emitDoc(doc);
}

void SerialLog::eventLinkProbeCfg(uint32_t intervalMs) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "link_probe_cfg";
    appendTs(doc);
    doc["interval_ms"] = intervalMs;
    emitDoc(doc);
}

void SerialLog::eventLwJoinOk(uint32_t devAddr) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "lw_join_ok";
    appendTs(doc);
    doc["dev_addr"] = devAddr;
    doc["join_eui"] = SettingsStore::joinEuiHex();
    doc["dev_eui"] = SettingsStore::uid64();
    emitDoc(doc);
}

void SerialLog::eventLwAutoJoinCfg(uint8_t enabled) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "lw_auto_join_cfg";
    appendTs(doc);
    doc["lw_auto_join"] = enabled ? 1 : 0;
    doc["auto_join"] = enabled ? 1 : 0;
    doc["note"] = "ch7_enable_flag";
    emitDoc(doc);
}

void SerialLog::eventLwLinkLost(uint32_t elapsedMs, uint32_t limitMs) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "lw_link_lost";
    appendTs(doc);
    doc["elapsed_ms"] = elapsedMs;
    doc["limit_ms"] = limitMs;
    emitDoc(doc);
}

void SerialLog::eventLwLinkLostCfg(uint32_t linkLostMs) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "lw_link_lost_cfg";
    appendTs(doc);
    doc["lw_link_lost_ms"] = linkLostMs;
    emitDoc(doc);
}

void SerialLog::eventSerialRadioNotReady() {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "serial_radio_not_ready";
    appendTs(doc);
    emitDoc(doc);
}

void SerialLog::eventSerialUnknown(const char* cmd) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "serial_unknown_cmd";
    if (cmd != nullptr && cmd[0] != '\0') {
        doc["cmd"] = cmd;
    }
    appendTs(doc);
    emitDoc(doc);
}

void SerialLog::eventSerialRadioSubUnknown() {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "serial_radio_sub_unknown";
    appendTs(doc);
    emitDoc(doc);
}

void SerialLog::eventSerialLineTooLong() {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "serial_line_too_long";
    appendTs(doc);
    emitDoc(doc);
}

void SerialLog::eventClockSetOk() {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "clock_set_ok";
    appendTs(doc);
    emitDoc(doc);
}

void SerialLog::eventClockSetFail() {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "clock_set_fail";
    appendTs(doc);
    emitDoc(doc);
}

void SerialLog::eventTime(const char* tsMs, const char* tsUs) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "time";
    appendTs(doc);
    if (tsMs != nullptr) {
        doc["wall"] = tsMs;
    }
    if (tsUs != nullptr && tsUs[0] != '\0') {
        doc["ts_us"] = tsUs;
    }
    emitDoc(doc);
}

void SerialLog::eventTimeError() {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "time_error";
    appendTs(doc);
    emitDoc(doc);
}

void SerialLog::eventGateEdgeLocal(uint8_t gateId, uint32_t tUs, uint64_t edgeEpochRawUs,
                                   uint64_t edgeEpochCompUs) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "gate_edge_local";
    appendTs(doc);
    doc["gate_id"] = gateId;
    doc["t_us"] = tUs;
    doc["role"] = "slave";
    char tsBuf[LapTimerClock::kTimestampUsStrBufMin];
    if (edgeEpochRawUs > 0 && LapTimerClock::formatEpochUs(edgeEpochRawUs, tsBuf, sizeof(tsBuf))) {
        doc["ts_us_raw"] = tsBuf;
    }
    const uint64_t comp = edgeEpochCompUs > 0 ? edgeEpochCompUs : edgeEpochRawUs;
    if (comp > 0 && LapTimerClock::formatEpochUs(comp, tsBuf, sizeof(tsBuf))) {
        doc["ts_us"] = tsBuf;
    }
    doc["ts_domain"] = "compensated";
    emitDoc(doc);
}

void SerialLog::eventGateEdge(uint8_t gateId, uint32_t devAddr, const uint8_t* devEui, uint64_t edgeEpochRawUs,
                              uint64_t edgeEpochCompUs) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "gate_edge";
    appendTs(doc);
    doc["gate_id"] = gateId;
    doc["dev_addr"] = devAddr;
    if (devEui != nullptr) {
        char hex[17];
        for (size_t i = 0; i < 8; i++) {
            const uint8_t b = devEui[i];
            const char hi = (b >> 4) & 0x0F;
            const char lo = b & 0x0F;
            hex[i * 2] = static_cast<char>(hi < 10 ? '0' + hi : 'A' + (hi - 10));
            hex[i * 2 + 1] = static_cast<char>(lo < 10 ? '0' + lo : 'A' + (lo - 10));
        }
        hex[16] = '\0';
        doc["dev_eui"] = hex;
    }
    char tsBuf[LapTimerClock::kTimestampUsStrBufMin];
    if (edgeEpochRawUs > 0 && LapTimerClock::formatEpochUs(edgeEpochRawUs, tsBuf, sizeof(tsBuf))) {
        doc["ts_us_raw"] = tsBuf;
    }
    const uint64_t comp = edgeEpochCompUs > 0 ? edgeEpochCompUs : edgeEpochRawUs;
    if (comp > 0 && LapTimerClock::formatEpochUs(comp, tsBuf, sizeof(tsBuf))) {
        doc["ts_us"] = tsBuf;
    }
    doc["ts_domain"] = "compensated";
    emitDoc(doc);
}

void SerialLog::eventSyncGpioEdge(uint32_t tUs, bool isMaster, uint64_t edgeEpochRawUs,
                                  uint64_t edgeEpochCompUs) {
    eventSyncGpioEdgeIdx(tUs, 0, isMaster, edgeEpochRawUs, edgeEpochCompUs);
}

void SerialLog::eventSyncGpioEdgeIdx(uint32_t tUs, uint8_t idx, bool isMaster, uint64_t edgeEpochRawUs,
                                    uint64_t edgeEpochCompUs) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "sync_gpio_edge";
    appendTs(doc);
    doc["t_us"] = tUs;
    doc["idx"] = idx;
    doc["role"] = isMaster ? "master" : "slave";
    char tsBuf[LapTimerClock::kTimestampUsStrBufMin];
    if (edgeEpochRawUs > 0 && LapTimerClock::formatEpochUs(edgeEpochRawUs, tsBuf, sizeof(tsBuf))) {
        doc["ts_us_raw"] = tsBuf;
    }
    const uint64_t comp = edgeEpochCompUs > 0 ? edgeEpochCompUs : edgeEpochRawUs;
    if (comp > 0 && LapTimerClock::formatEpochUs(comp, tsBuf, sizeof(tsBuf))) {
        doc["ts_us"] = tsBuf;
    }
    // Primary ts_us is always the compensated domain (equals raw when no drift stored).
    doc["ts_domain"] = "compensated";
    emitDoc(doc);
}

void SerialLog::eventSyncGpioArmAck(bool isMaster) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "sync_gpio_arm_ack";
    appendTs(doc);
    doc["role"] = isMaster ? "master" : "slave";
    emitDoc(doc);
}

void SerialLog::eventSyncGpioDisarmAck(bool isMaster, const char* reason) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "sync_gpio_disarm_ack";
    appendTs(doc);
    doc["role"] = isMaster ? "master" : "slave";
    if (reason != nullptr && reason[0] != '\0') {
        doc["reason"] = reason;
    }
    emitDoc(doc);
}

void SerialLog::eventSyncGpioTimeout(uint8_t edgesGot, bool isMaster) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "sync_gpio_timeout";
    appendTs(doc);
    doc["edges"] = edgesGot;
    doc["role"] = isMaster ? "master" : "slave";
    emitDoc(doc);
}

void SerialLog::eventSyncGpioBurstDone(uint8_t edges, bool isMaster) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "sync_gpio_burst_done";
    appendTs(doc);
    doc["edges"] = edges;
    doc["role"] = isMaster ? "master" : "slave";
    emitDoc(doc);
}

void SerialLog::eventSyncArmStart(uint16_t syncId, uint32_t windowMs, uint32_t listenDelayMs, uint32_t armDeadlineMs) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "sync_arm_start";
    appendTs(doc);
    doc["sync_id"] = syncId;
    doc["window_ms"] = windowMs;
    doc["listen_delay_ms"] = listenDelayMs;
    doc["arm_deadline_ms"] = armDeadlineMs;
    emitDoc(doc);
}

void SerialLog::eventSyncArmQueued(uint32_t devAddr, uint16_t syncId) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "sync_arm_queued";
    appendTs(doc);
    doc["dev_addr"] = devAddr;
    doc["sync_id"] = syncId;
    emitDoc(doc);
}

void SerialLog::eventSyncArmRecv(uint16_t syncId, uint32_t windowMs, uint32_t listenDelayMs) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "sync_arm_recv";
    appendTs(doc);
    doc["sync_id"] = syncId;
    doc["window_ms"] = windowMs;
    doc["listen_delay_ms"] = listenDelayMs;
    emitDoc(doc);
}

void SerialLog::eventSyncArmedConfirm(uint32_t devAddr, uint16_t syncId, uint32_t confirmed, uint32_t total) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "sync_armed_confirm";
    appendTs(doc);
    doc["dev_addr"] = devAddr;
    doc["sync_id"] = syncId;
    doc["confirmed"] = confirmed;
    doc["total"] = total;
    emitDoc(doc);
}

void SerialLog::eventSyncListenEnter(uint16_t syncId, uint32_t windowMs) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "sync_listen_enter";
    appendTs(doc);
    doc["sync_id"] = syncId;
    doc["window_ms"] = windowMs;
    emitDoc(doc);
}

void SerialLog::eventSyncListenExit(const char* reason) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "sync_listen_exit";
    appendTs(doc);
    doc["reason"] = reason != nullptr ? reason : "";
    emitDoc(doc);
}

void SerialLog::eventSyncTriggerTx(uint16_t syncId, uint64_t tMasterUs) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "sync_trigger_tx";
    appendTs(doc);
    doc["sync_id"] = syncId;
    doc["T_master_us"] = static_cast<unsigned long long>(tMasterUs);
    emitDoc(doc);
}

void SerialLog::eventSyncTimeTx(uint16_t syncId, uint64_t tMasterUs) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "sync_time_tx";
    appendTs(doc);
    doc["sync_id"] = syncId;
    doc["T_master_us"] = static_cast<unsigned long long>(tMasterUs);
    emitDoc(doc);
}

void SerialLog::eventSyncMasterTxDone(uint16_t syncId, uint32_t tUs) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "sync_master_tx_done";
    appendTs(doc);
    doc["sync_id"] = syncId;
    doc["t_us"] = tUs;
    emitDoc(doc);
}

void SerialLog::eventSyncCommit(uint16_t syncId, uint32_t tUs, uint64_t tMasterUs, uint64_t tEdUs, int64_t offsetUs,
                                uint32_t pathDelayUs, bool hasDrift, int32_t driftRate1000, uint64_t driftAnchorUs) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "sync_commit";
    appendTs(doc);
    doc["sync_id"] = syncId;
    doc["t_us"] = tUs;
    doc["T_master_us"] = static_cast<unsigned long long>(tMasterUs);
    doc["t_ed_us"] = static_cast<unsigned long long>(tEdUs);
    doc["offset_us"] = static_cast<long long>(offsetUs);
    doc["path_delay_us"] = pathDelayUs;
    if (hasDrift) {
        doc["drift_rate_1000"] = driftRate1000;
        char anchorBuf[24];
        snprintf(anchorBuf, sizeof(anchorBuf), "%llu", static_cast<unsigned long long>(driftAnchorUs));
        doc["drift_anchor_us"] = anchorBuf;
    }
    emitDoc(doc);
}

void SerialLog::eventSyncDriftApplied(int32_t driftRate1000, uint64_t driftAnchorUs, bool valid) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "sync_drift_applied";
    appendTs(doc);
    doc["valid"] = valid;
    doc["drift_rate_1000"] = driftRate1000;
    char anchorBuf[24];
    snprintf(anchorBuf, sizeof(anchorBuf), "%llu", static_cast<unsigned long long>(driftAnchorUs));
    doc["drift_anchor_us"] = anchorBuf;
    emitDoc(doc);
}

void SerialLog::eventHelp() {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "help";
    appendTs(doc);
    JsonArray cmds = doc["cmds"].to<JsonArray>();
    cmds.add("lw join | lw auto join <0|1> | lw abp | lw up [conf] [port] [hex|\"text\"]");
    cmds.add("lw down <devAddr> [port] [\"text\"] | lw band [AS923|EU868]");
    cmds.add("lw linkcheck | lw linkcheck <ms>");
    cmds.add("lw linklost | lw linklost <ms>");
    cmds.add("lw set appeui <16hex> | lw set appkey <32hex>");
    cmds.add("lw set ul hop [0|1] | lw set ul channel [n]");
    cmds.add("lw set dr [0-5] | lw set txpower [0-7] | lw set nbtrans [1-15]");
    cmds.add("lw provision otaa <deveui16hex>");
    cmds.add("time | time set Y M D h m s");
    cmds.add("sync arm [window_ms] [listen_delay_ms] [arm_deadline_ms]");
    cmds.add("sync trigger | sync cancel | sync pathdelay [us]");
    cmds.add("sync drift | sync drift pending <measured_slope_1000> | sync drift set <measured_slope_1000> | sync drift clear");
    cmds.add("(drift pending/set: host sends Δ(slave-master) µs/s×1000; board stores correction=-slope)");
    cmds.add("sync gpio arm [test] | sync gpio fire [once] | sync gpio disarm");
    cmds.add("radio init");
    cmds.add("status");
    cmds.add("role | role master | role slave");
    cmds.add("device | init master|slave [force]");
    cmds.add("settings");
    cmds.add("reset");
    cmds.add("help");
    emitDoc(doc);
}

void SerialLog::eventStatus(bool sdOk, bool initialized, bool radioOk, bool lwReady, bool isMaster, bool joined,
                            bool listening, uint8_t autoJoin, bool linkOk, const char* band, uint32_t devAddr,
                            bool hasDevAddr, int16_t radioCode) {
    const char* step = "ok";
    const char* hint = "ready";
    if (!sdOk) {
        step = "sd";
        hint = "sd_unavailable";
    } else if (!initialized) {
        step = "initialized";
        hint = "run_init_master_or_slave";
    } else if (!radioOk) {
        step = "radio";
        if (radioCode == RADIOLIB_ERR_CHIP_NOT_FOUND) {
            hint = "sx1262_chip_not_found_check_spi_wiring";
        } else if (radioCode != 0) {
            hint = "radio_init_failed_retrying";
        } else {
            hint = "radio_init_failed_retrying";
        }
    } else if (!isMaster && !joined) {
        step = "joined";
        hint = (autoJoin != 0) ? "waiting_otaa_or_enable_auto_join" : "auto_join_off";
    } else if (!isMaster && !linkOk) {
        step = "link";
        hint = "joined_no_linkcheck_yet";
    } else if (isMaster && !listening) {
        step = "listening";
        hint = "gw_not_listening";
    }

    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "status";
    appendTs(doc);
    doc["sd_ok"] = sdOk;
    doc["initialized"] = initialized;
    doc["radio_ok"] = radioOk;
    doc["lw_ready"] = lwReady;
    doc["radio_code"] = radioCode;
    doc["role"] = isMaster ? "master" : "slave";
    if (!isMaster) {
        doc["joined"] = joined;
        doc["auto_join"] = autoJoin;
        doc["link_ok"] = linkOk;
    } else {
        doc["listening"] = listening;
        doc["link_ok"] = linkOk;
    }
    doc["band"] = (band != nullptr) ? band : "";
    if (hasDevAddr) {
        doc["dev_addr"] = devAddr;
    }
    doc["step"] = step;
    doc["hint"] = hint;
    // Soft-clock drift compensation persisted on SD (loaded at boot into LapTimerClock).
    const bool driftOk = SettingsStore::driftValid();
    doc["drift_valid"] = driftOk;
    doc["drift_rate_1000"] = driftOk ? SettingsStore::driftRate1000() : 0;
    emitDoc(doc);
}

void SerialLog::eventRoleBusy() {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "role_busy";
    appendTs(doc);
    emitDoc(doc);
}

void SerialLog::eventRoleSet(const char* roleStr) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "role_set";
    appendTs(doc);
    doc["role"] = roleStr;
    emitDoc(doc);
}

void SerialLog::eventDeviceInfo() {
    eventDeviceInfoWithSession(false, 0);
}

void SerialLog::eventDeviceInfoWithSession(bool joined, uint32_t devAddr) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "device";
    appendTs(doc);
    doc["uid64"] = SettingsStore::uid64();
    doc["join_eui"] = SettingsStore::joinEuiHex();
    doc["dev_eui"] = SettingsStore::uid64();
    doc["lw_auto_join"] = SettingsStore::autoJoin();
    doc["lw_linkcheck_interval_ms"] = SettingsStore::linkCheckIntervalMs();
    doc["lw_link_lost_ms"] = SettingsStore::linkLostMs();
    doc["joined"] = joined;
    if (joined) {
        doc["dev_addr"] = devAddr;
    }
    doc["lw_ul_hop"] = SettingsStore::ulHop();
    doc["lw_ul_channel"] = SettingsStore::ulChannel();
    emitDoc(doc);
}

void SerialLog::eventSettingsDump() {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "settings";
    appendTs(doc);
    doc["role"] = SettingsStore::isMaster() ? "master" : "slave";
    doc["uid64"] = SettingsStore::uid64();
    doc["device_code"] = SettingsStore::deviceCode();
    doc["initialized"] = SettingsStore::initialized();
    doc["lw_band"] = SettingsStore::bandName();
    doc["lw_join_eui"] = SettingsStore::joinEuiHex();
    doc["lw_dev_eui"] = SettingsStore::devEuiHex();
    doc["lw_app_key"] = SettingsStore::appKeyHex();
    doc["lw_nwk_skey"] = SettingsStore::nwkSKeyHex();
    doc["lw_app_skey"] = SettingsStore::appSKeyHex();
    doc["lw_dev_addr"] = SettingsStore::abpDevAddr();
    doc["lw_fcnt_up"] = SettingsStore::fCntUp();
    doc["lw_fcnt_down"] = SettingsStore::fCntDown();
    doc["lw_linkcheck_interval_ms"] = SettingsStore::linkCheckIntervalMs();
    doc["lw_link_lost_ms"] = SettingsStore::linkLostMs();
    doc["lw_auto_join"] = SettingsStore::autoJoin();
    doc["lw_ul_hop"] = SettingsStore::ulHop();
    doc["lw_ul_channel"] = SettingsStore::ulChannel();
    doc["lw_tx_dr"] = SettingsStore::txDr();
    doc["lw_tx_power"] = SettingsStore::txPower();
    doc["lw_nb_trans"] = SettingsStore::nbTrans();
    emitDoc(doc);
}

void SerialLog::eventResetOk() {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "reset_ok";
    appendTs(doc);
    doc["uid64"] = SettingsStore::uid64();
    emitDoc(doc);
}

void SerialLog::eventInitFail(const char* reason) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "init_fail";
    appendTs(doc);
    if (reason != nullptr && reason[0] != '\0') {
        doc["msg"] = reason;
    }
    emitDoc(doc);
}

void SerialLog::eventSdLogDrop(uint32_t n) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "sd_log_drop";
    appendTs(doc);
    doc["n"] = n;
    emitDocUsbOnly(doc);
}

void SerialLog::eventMsg(const char* evt, const char* detail) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = evt;
    appendTs(doc);
    if (detail != nullptr && detail[0] != '\0') {
        doc["msg"] = detail;
    }
    emitDoc(doc);
}

void SerialLog::eventMsgInt(const char* evt, const char* key, int32_t v) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = evt;
    appendTs(doc);
    doc[key] = v;
    emitDoc(doc);
}
