#include "SerialLog.h"

#include "LapTimerClock.h"
#include "SettingsStore.h"

#include <ArduinoJson.h>
#include <TeensyThreads.h>
#include <string.h>

namespace {

Threads::Mutex gMutex;

constexpr size_t kLineCap = 256;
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

void SerialLog::eventPingConfig(uint16_t payloadBytes, uint8_t rounds, uint16_t rxTimeoutMs, bool stamp) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "ping_master_start";
    appendTs(doc);
    doc["payload_bytes"] = payloadBytes;
    doc["rounds"] = rounds;
    doc["rx_timeout_ms"] = rxTimeoutMs;
    doc["stamp"] = stamp;
    emitDoc(doc);
}

void SerialLog::eventPingEchoSlaveConfig(uint16_t payloadBytes) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "ping_echo_slave";
    appendTs(doc);
    doc["payload_bytes"] = payloadBytes;
    emitDoc(doc);
}

void SerialLog::eventPingStampDisabled() {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "ping_stamp_disabled";
    appendTs(doc);
    emitDoc(doc);
}

void SerialLog::eventPingOk(uint8_t seq, float rssi, float snr) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "ping_ok";
    appendTs(doc);
    doc["seq"] = seq;
    doc["rssi"] = rssi;
    doc["snr"] = snr;
    emitDoc(doc);
}

void SerialLog::eventPingLost(uint8_t seq, int16_t code) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "ping_lost";
    appendTs(doc);
    doc["seq"] = seq;
    doc["code"] = code;
    emitDoc(doc);
}

void SerialLog::eventPingTxFail(int16_t code) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "ping_tx_fail";
    appendTs(doc);
    doc["code"] = code;
    emitDoc(doc);
}

void SerialLog::eventPingRxSetupFail(int16_t code) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "ping_rx_setup_fail";
    appendTs(doc);
    doc["code"] = code;
    emitDoc(doc);
}

void SerialLog::eventPingSummary(uint16_t rounds, uint16_t ok, uint16_t lost, float lossPct) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "ping_summary";
    appendTs(doc);
    doc["rounds"] = rounds;
    doc["ok"] = ok;
    doc["lost"] = lost;
    doc["loss_pct"] = lossPct;
    emitDoc(doc);
}

void SerialLog::eventPingRadioNotReady() {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "ping_radio_not_ready";
    appendTs(doc);
    emitDoc(doc);
}

void SerialLog::eventPingEchoRx(uint8_t seq, float rssi, float snr) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "ping_echo_rx";
    appendTs(doc);
    doc["seq"] = seq;
    doc["rssi"] = rssi;
    doc["snr"] = snr;
    emitDoc(doc);
}

void SerialLog::eventPingEchoTx(uint8_t seq) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "ping_echo_tx";
    appendTs(doc);
    doc["seq"] = seq;
    emitDoc(doc);
}

void SerialLog::eventPingEchoTxFail(int16_t code) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "ping_echo_tx_fail";
    appendTs(doc);
    doc["code"] = code;
    emitDoc(doc);
}

void SerialLog::eventPingEchoRxError(int16_t code) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "ping_echo_rx_err";
    appendTs(doc);
    doc["code"] = code;
    emitDoc(doc);
}

void SerialLog::eventPingEchoIgnored() {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "ping_echo_ignored";
    appendTs(doc);
    emitDoc(doc);
}

void SerialLog::eventPingEchoRxStartFail(int16_t code) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "ping_echo_rx_start_fail";
    appendTs(doc);
    doc["code"] = code;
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

void SerialLog::eventSerialPingBusy() {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "serial_ping_busy";
    appendTs(doc);
    emitDoc(doc);
}

void SerialLog::eventSerialUnknown() {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "serial_unknown_cmd";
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

void SerialLog::eventSerialStartingPing() {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "serial_ping_starting";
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

void SerialLog::eventTime(const char* ts24) {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "time";
    appendTs(doc);
    doc["wall"] = ts24;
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

void SerialLog::eventHelp() {
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "help";
    appendTs(doc);
    JsonArray cmds = doc["cmds"].to<JsonArray>();
    cmds.add("lw join | lw abp | lw up [conf] [port] [hex|\"text\"]");
    cmds.add("lw down <devAddr> [port] [\"text\"] | lw band [AS923|EU868]");
    cmds.add("ping | ping stamp | ping <len> <n>");
    cmds.add("time | time set Y M D h m s");
    cmds.add("radio init");
    cmds.add("role | role master | role slave");
    cmds.add("device | init master|slave [force]");
    cmds.add("help");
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
    JsonDocument doc;
    doc["v"] = kSchemaVersion;
    doc["src"] = "lap_timer";
    doc["evt"] = "device";
    appendTs(doc);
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
