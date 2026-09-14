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
    static void eventDeviceInfoWithSession(bool joined, uint32_t devAddr);
    static void eventInitFail(const char* reason);
    static void eventSdLogDrop(uint32_t n);

    static void eventRadioInitAttempt(uint8_t attempt, uint8_t total, int16_t code);
    static void eventRadioInitStopped(uint32_t nextRetrySec);
    static void eventRadioAutoRetry();
    static void eventRadioCmdDropped();
    /** SPI presence lost after init; trigger is "watchdog" or "idle_ping". */
    static void eventRadioSpiLost(int16_t code, const char* trigger);

    static void eventLinkProbeUl(uint32_t seq, float gwRssi, float gwSnr, int8_t edRssi, int8_t edSnrX4, uint8_t ansOk,
                                 uint32_t devAddr, uint8_t margin, const uint8_t* devEui);
    static void eventLinkProbeDl(uint32_t seq, float rssi, float snr, uint8_t margin, uint8_t ansOk);
    static void eventLinkProbeCfg(uint32_t intervalMs);

    static void eventLwJoinOk(uint32_t devAddr);
    static void eventLwAutoJoinCfg(uint8_t enabled);
    static void eventLwLinkLost(uint32_t elapsedMs, uint32_t limitMs);
    static void eventLwLinkLostCfg(uint32_t linkLostMs);
    static void eventResetOk();
    static void eventSettingsDump();
    static void eventStatus(bool sdOk, bool initialized, bool radioOk, bool lwReady, bool isMaster, bool joined,
                            bool listening, uint8_t autoJoin, bool linkOk, const char* band, uint32_t devAddr,
                            bool hasDevAddr, int16_t radioCode = 0);

    static void eventSerialRadioNotReady();
    /** Optional rejected command line included as JSON field "cmd". */
    static void eventSerialUnknown(const char* cmd = nullptr);
    static void eventSerialRadioSubUnknown();
    static void eventSerialLineTooLong();

    static void eventClockSetOk();
    static void eventClockSetFail();
    static void eventTime(const char* tsMs, const char* tsUs = nullptr);
    static void eventTimeError();

    static void eventSyncGpioEdge(uint32_t tUs, bool isMaster, uint64_t edgeEpochRawUs,
                                  uint64_t edgeEpochCompUs = 0);
    static void eventSyncGpioEdgeIdx(uint32_t tUs, uint8_t idx, bool isMaster, uint64_t edgeEpochRawUs,
                                     uint64_t edgeEpochCompUs = 0);
    /** Slave USB: local photoeye hit before LoRa UL. */
    static void eventGateEdgeLocal(uint8_t gateId, uint32_t tUs, uint64_t edgeEpochRawUs,
                                   uint64_t edgeEpochCompUs);
    /** Master USB: FPort-1 gate edge from ED. */
    static void eventGateEdge(uint8_t gateId, uint32_t devAddr, const uint8_t* devEui, uint64_t edgeEpochRawUs,
                              uint64_t edgeEpochCompUs);
    static void eventSyncGpioArmAck(bool isMaster);
    /** reason: edge | timeout | master_done | cancel */
    static void eventSyncGpioDisarmAck(bool isMaster, const char* reason);
    static void eventSyncGpioTimeout(uint8_t edgesGot, bool isMaster);
    static void eventSyncGpioBurstDone(uint8_t edges, bool isMaster);
    static void eventSyncArmStart(uint16_t syncId, uint32_t windowMs, uint32_t listenDelayMs, uint32_t armDeadlineMs);
    static void eventSyncArmQueued(uint32_t devAddr, uint16_t syncId);
    static void eventSyncArmRecv(uint16_t syncId, uint32_t windowMs, uint32_t listenDelayMs);
    static void eventSyncArmedConfirm(uint32_t devAddr, uint16_t syncId, uint32_t confirmed, uint32_t total);
    static void eventSyncListenEnter(uint16_t syncId, uint32_t windowMs);
    static void eventSyncListenExit(const char* reason);
    static void eventSyncTriggerTx(uint16_t syncId, uint64_t tMasterUs);
    static void eventSyncTimeTx(uint16_t syncId, uint64_t tMasterUs);
    static void eventSyncMasterTxDone(uint16_t syncId, uint32_t tUs);
    static void eventSyncCommit(uint16_t syncId, uint32_t tUs, uint64_t tMasterUs, uint64_t tEdUs, int64_t offsetUs,
                                uint32_t pathDelayUs, bool hasDrift = false, int32_t driftRate1000 = 0,
                                uint64_t driftAnchorUs = 0);
    static void eventSyncDriftApplied(int32_t driftRate1000, uint64_t driftAnchorUs, bool valid);

    static void eventHelp();

    // Generic one-line events (e.g. legacy paths).
    static void eventMsg(const char* evt, const char* detail = "");
    static void eventMsgInt(const char* evt, const char* key, int32_t v);
};

#endif
