#ifndef SERIAL_LOG_H
#define SERIAL_LOG_H

#include <Arduino.h>
#include <stddef.h>
#include <stdint.h>

// NDJSON (one JSON object per line) for USB serial; enqueue from any thread, flush from serial thread only.
class SerialLog {
  public:
    static constexpr int kSchemaVersion = 1;

    static void begin();
    // Drain USB ring to Serial (serial thread only).
    static void flush();
    // Pop one line from SD ring into out (null-terminated). Returns false if empty.
    // outCap must be >= line capacity used by SerialLog (256).
    static bool popSdLine(char* out, size_t outCap);
    // Take and clear SD drop count (for USB-only sd_log_drop events).
    static uint32_t takeSdDropCount();

    static void eventRoleBusy();
    static void eventRoleSet(const char* roleStr);
    static void eventDeviceInfo();
    static void eventInitFail(const char* reason);
    static void eventSdLogDrop(uint32_t n);

    static void eventRadioInitAttempt(uint8_t attempt, uint8_t total, int16_t code);
    static void eventRadioInitStopped(uint32_t nextRetrySec);
    static void eventRadioAutoRetry();
    static void eventRadioCmdDropped();

    static void eventPingConfig(uint16_t payloadBytes, uint8_t rounds, uint16_t rxTimeoutMs, bool stamp);
    static void eventPingEchoSlaveConfig(uint16_t payloadBytes);
    static void eventPingStampDisabled();
    static void eventPingOk(uint8_t seq, float rssi, float snr);
    static void eventPingLost(uint8_t seq, int16_t code);
    static void eventPingTxFail(int16_t code);
    static void eventPingRxSetupFail(int16_t code);
    static void eventPingSummary(uint16_t rounds, uint16_t ok, uint16_t lost, float lossPct);
    static void eventPingRadioNotReady();

    static void eventPingEchoRx(uint8_t seq, float rssi, float snr);
    static void eventPingEchoTx(uint8_t seq);
    static void eventPingEchoTxFail(int16_t code);
    static void eventPingEchoRxError(int16_t code);
    static void eventPingEchoIgnored();
    static void eventPingEchoRxStartFail(int16_t code);

    static void eventSerialRadioNotReady();
    static void eventSerialPingBusy();
    static void eventSerialUnknown();
    static void eventSerialRadioSubUnknown();
    static void eventSerialLineTooLong();
    static void eventSerialStartingPing();

    static void eventClockSetOk();
    static void eventClockSetFail();
    static void eventTime(const char* ts24);
    static void eventTimeError();

    static void eventHelp();

    // Generic one-line events (e.g. PingPong / legacy paths).
    static void eventMsg(const char* evt, const char* detail = "");
    static void eventMsgInt(const char* evt, const char* key, int32_t v);
};

#endif
