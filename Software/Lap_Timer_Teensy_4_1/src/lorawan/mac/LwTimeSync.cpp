#include "LwTimeSync.h"

#include "LwEndDevice.h"
#include "LwMacTypes.h"
#include "LwNetworkServer.h"
#include "../phy/LwPhy.h"
#include "LapTimerClock.h"
#include "SerialLog.h"
#include "SettingsStore.h"
#include "SyncGpioLab.h"

#include <Arduino.h>
#include <string.h>

namespace LwTimeSync {

namespace {

uint16_t syncId_ = 0;
uint32_t pathDelayUs_ = 0;

// ED side
bool edAwaitTime_ = false;
bool edNeedTimeReq_ = false;
bool edWiredAwait_ = false;
bool edSerialWait_ = false;
uint32_t edSerialWaitMs_ = 0;
bool edNeedAck_ = false;
uint16_t edAckSyncId_ = 0;
int64_t edAckOffsetUs_ = 0;
bool edAckHasDrift_ = false;
int32_t edAckDrift1000_ = 0;

constexpr uint32_t kSerialWaitMs = 3000;
uint16_t edExpectSyncId_ = 0;
bool edAcceptNewId_ = false;
uint64_t edWiredEpochUs_[SyncGpioLab::kEdgeCount]{};
uint8_t edWiredStampCount_ = 0;

// Master deferred SYNC_TIME announce (wired T0)
bool pendingTMasterValid_ = false;
uint64_t pendingTMasterUs_ = 0;
uint16_t pendingSyncId_ = 0;
int32_t pendingDrift1000_ = 0;
bool pendingDriftValid_ = false;
// While a new GPIO burst is in progress, the previous T0 must not be sent.
bool syncHold_ = false;

void writeU16Le_(uint8_t* p, uint16_t v) {
    p[0] = static_cast<uint8_t>(v & 0xFF);
    p[1] = static_cast<uint8_t>((v >> 8) & 0xFF);
}

void writeU32Le_(uint8_t* p, uint32_t v) {
    p[0] = static_cast<uint8_t>(v & 0xFF);
    p[1] = static_cast<uint8_t>((v >> 8) & 0xFF);
    p[2] = static_cast<uint8_t>((v >> 16) & 0xFF);
    p[3] = static_cast<uint8_t>((v >> 24) & 0xFF);
}

void writeU64Le_(uint8_t* p, uint64_t v) {
    for (int i = 0; i < 8; i++) {
        p[i] = static_cast<uint8_t>((v >> (8 * i)) & 0xFF);
    }
}

void writeI32Le_(uint8_t* p, int32_t v) {
    writeU32Le_(p, static_cast<uint32_t>(v));
}

void writeI64Le_(uint8_t* p, int64_t v) {
    writeU64Le_(p, static_cast<uint64_t>(v));
}

uint16_t readU16Le_(const uint8_t* p) {
    return static_cast<uint16_t>(p[0] | (static_cast<uint16_t>(p[1]) << 8));
}

uint32_t readU32Le_(const uint8_t* p) {
    return static_cast<uint32_t>(p[0]) | (static_cast<uint32_t>(p[1]) << 8) | (static_cast<uint32_t>(p[2]) << 16) |
           (static_cast<uint32_t>(p[3]) << 24);
}

int32_t readI32Le_(const uint8_t* p) {
    return static_cast<int32_t>(readU32Le_(p));
}

uint64_t readU64Le_(const uint8_t* p) {
    uint64_t v = 0;
    for (int i = 0; i < 8; i++) {
        v |= (static_cast<uint64_t>(p[i]) << (8 * i));
    }
    return v;
}

int64_t readI64Le_(const uint8_t* p) {
    return static_cast<int64_t>(readU64Le_(p));
}

uint16_t nextSyncId_() {
    uint16_t id = static_cast<uint16_t>((millis() ^ micros()) & 0xFFFF);
    if (id == 0) {
        id = 1;
    }
    return id;
}

void buildSyncTimePayload_(uint8_t* out, size_t& len, uint16_t id, uint64_t tMaster) {
    out[0] = kCmdSyncTime;
    writeU16Le_(out + 1, id);
    writeU64Le_(out + 3, tMaster);
    if (pendingDriftValid_) {
        writeI32Le_(out + 11, pendingDrift1000_);
        len = 15;
    } else {
        len = 11;
    }
}

void setPendingTMaster_(uint16_t id, uint64_t tMaster) {
    pendingSyncId_ = id;
    pendingTMasterUs_ = tMaster;
    pendingTMasterValid_ = true;
    syncHold_ = false;
    SerialLog::eventMsgInt("sync_time_ready", "sync_id", static_cast<int32_t>(id));
}

bool queueSyncTimeDl_(LwNetworkServer& ns, uint32_t devAddr) {
    if (!pendingTMasterValid_ || syncHold_) {
        return false;
    }
    uint8_t payload[15];
    size_t len = 0;
    buildSyncTimePayload_(payload, len, pendingSyncId_, pendingTMasterUs_);
    if (ns.queueDownlink(devAddr, payload, len, kFPort, false) == LwMac::Status::Ok) {
        SerialLog::eventSyncTimeTx(devAddr, pendingSyncId_, pendingTMasterUs_);
        return true;
    }
    return false;
}

void applyDriftAfterOffset_(bool hasDriftField, int32_t rate1000) {
    if (!hasDriftField) {
        return;
    }
    if (rate1000 == 0) {
        LapTimerClock::clearDriftCompensation(true);
        return;
    }
    // SYNC_TIME drift field is soft-clock correction (µs/s × 1000), already converted
    // from measured Δ slope by Master sync drift pending (−measured). Apply as-is.
    // Anchor must be RAW epoch (same domain as applyDriftCorr_ input).
    (void)LapTimerClock::nowUs();
    uint64_t epoch0 = 0;
    uint32_t micros0 = 0;
    LapTimerClock::snapshotAnchors(epoch0, micros0);
    LapTimerClock::setDriftCompensation(rate1000, epoch0, true);
}

bool applyWiredOffset_(uint16_t id, uint64_t t0Master, bool hasDriftField, int32_t rate1000, int64_t& outOffset) {
    if (edWiredStampCount_ == 0) {
        return false;
    }

    int64_t sum = 0;
    uint8_t n = edWiredStampCount_;
    if (n > SyncGpioLab::kEdgeCount) {
        n = SyncGpioLab::kEdgeCount;
    }
    for (uint8_t i = 0; i < n; i++) {
        uint64_t tEd = edWiredEpochUs_[i];
        uint64_t tM = t0Master + static_cast<uint64_t>(i) * static_cast<uint64_t>(SyncGpioLab::kGapUs);
        sum += static_cast<int64_t>(tM) - static_cast<int64_t>(tEd);
    }
    int64_t meanDelta = sum / static_cast<int64_t>(n);
    int64_t offset = meanDelta - static_cast<int64_t>(pathDelayUs_);
    LapTimerClock::applyOffsetUs(offset);
    applyDriftAfterOffset_(hasDriftField, rate1000);

    SerialLog::eventSyncCommit(id, 0, t0Master, edWiredEpochUs_[0], offset, pathDelayUs_,
                               hasDriftField, LapTimerClock::driftRate1000(), LapTimerClock::driftAnchorEpochUs());
    if (hasDriftField) {
        SerialLog::eventSyncDriftApplied(LapTimerClock::driftRate1000(), LapTimerClock::driftAnchorEpochUs(),
                                         LapTimerClock::driftCompensationValid());
    }
    outOffset = offset;
    edWiredStampCount_ = 0;
    edWiredAwait_ = false;
    edSerialWait_ = false;
    return true;
}

void consumeGpioMaster_() {
    uint64_t t0 = 0;
    if (!SyncGpioLab::takeMasterBurst(t0, nullptr)) {
        return;
    }
    syncId_ = nextSyncId_();
    setPendingTMaster_(syncId_, t0);
    SerialLog::eventMsg("sync_gpio_t0", "");
}

void consumeGpioSlave_() {
    uint8_t n = 0;
    uint32_t stamps[SyncGpioLab::kEdgeCount]{};
    uint64_t epochs[SyncGpioLab::kEdgeCount]{};
    if (!SyncGpioLab::takeSlaveBurst(stamps, n, epochs) || n == 0) {
        return;
    }
    edWiredStampCount_ = n;
    for (uint8_t i = 0; i < n; i++) {
        edWiredEpochUs_[i] = epochs[i];
    }
    edWiredAwait_ = true;
    edAwaitTime_ = true;
    if (Serial.dtr()) {
        edNeedTimeReq_ = false;
        edAcceptNewId_ = false;
        edSerialWait_ = true;
        edSerialWaitMs_ = millis();
    } else {
        edSerialWait_ = false;
        edNeedTimeReq_ = true;
        // Ask for the master's current pending id. Keep the last applied id so a
        // piggybacked copy of that old SYNC_TIME is not applied to this burst.
        edAcceptNewId_ = true;
        if (edExpectSyncId_ == 0) {
            edExpectSyncId_ = 1;
        }
    }
    SerialLog::eventMsg("sync_gpio_await_time", "");
}

} // namespace

void begin() {
    syncId_ = 0;
    pathDelayUs_ = 0;
    pendingTMasterValid_ = false;
    pendingDriftValid_ = false;
    pendingDrift1000_ = 0;
    syncHold_ = false;
    edAwaitTime_ = false;
    edNeedTimeReq_ = false;
    edWiredAwait_ = false;
    edSerialWait_ = false;
    edNeedAck_ = false;
    edExpectSyncId_ = 0;
    edAcceptNewId_ = false;
    edWiredStampCount_ = 0;
}

void setPathDelayUs(uint32_t us) {
    pathDelayUs_ = us;
    SerialLog::eventMsgInt("sync_path_delay", "us", static_cast<int32_t>(us));
}

uint32_t pathDelayUs() {
    return pathDelayUs_;
}

void setPendingDrift1000(int32_t rate1000) {
    pendingDrift1000_ = rate1000;
    pendingDriftValid_ = true;
    SerialLog::eventMsgInt("sync_drift_pending", "rate_1000", rate1000);
}

void clearPendingDrift() {
    pendingDriftValid_ = false;
    pendingDrift1000_ = 0;
}

void onMasterLinkCheckUplink(LwNetworkServer& ns, uint32_t devAddr) {
    // Piggyback deferred SYNC_TIME when pending (wired T0).
    if (pendingTMasterValid_) {
        (void)queueSyncTimeDl_(ns, devAddr);
    }
}

void onMasterSyncUplink(LwNetworkServer& ns, uint32_t devAddr, const uint8_t* payload, size_t len) {
    if (payload == nullptr || len < 1) {
        return;
    }

    if (payload[0] == kCmdSyncTimeReq && len >= 3) {
        uint16_t id = readU16Le_(payload + 1);
        if (pendingTMasterValid_ && (id == pendingSyncId_ || id == 0 || id == 1)) {
            (void)queueSyncTimeDl_(ns, devAddr);
        }
        return;
    }

    if (payload[0] == kCmdSyncAck && len >= 11) {
        uint16_t id = readU16Le_(payload + 1);
        int64_t offsetUs = readI64Le_(payload + 3);
        bool hasDrift = len >= 15;
        int32_t rate1000 = hasDrift ? readI32Le_(payload + 11) : 0;
        SerialLog::eventSyncAck(devAddr, id, offsetUs, hasDrift, rate1000);
    }
}

void onEdSyncDownlink(LwEndDevice& ed, const uint8_t* payload, size_t len) {
    (void)ed;
    if (payload == nullptr || len < 1) {
        return;
    }

    if (payload[0] == kCmdSyncTime && len >= 11) {
        uint16_t id = readU16Le_(payload + 1);
        uint64_t tMaster = readU64Le_(payload + 3);
        bool hasDrift = len >= 15;
        int32_t rate1000 = hasDrift ? readI32Le_(payload + 11) : 0;
        if (!edAwaitTime_ || !edWiredAwait_ || edSerialWait_) {
            return;
        }
        if (edAcceptNewId_) {
            if (edExpectSyncId_ != 0 && edExpectSyncId_ != 1 && id == edExpectSyncId_) {
                return;
            }
        } else if (id != edExpectSyncId_ && edExpectSyncId_ != 1 && id != 0) {
            return;
        }
        int64_t offset = 0;
        if (!applyWiredOffset_(id, tMaster, hasDrift, rate1000, offset)) {
            return;
        }
        edAwaitTime_ = false;
        edNeedTimeReq_ = false;
        edAcceptNewId_ = false;
        edExpectSyncId_ = id;
        edNeedAck_ = true;
        edAckSyncId_ = id;
        edAckOffsetUs_ = offset;
        edAckHasDrift_ = hasDrift;
        edAckDrift1000_ = hasDrift ? LapTimerClock::driftRate1000() : 0;
    }
}

bool applySerialTime(uint64_t t0Us, bool hasDrift, int32_t driftRate1000) {
    if (SettingsStore::isMaster() || !edWiredAwait_ || edWiredStampCount_ == 0) {
        return false;
    }
    int64_t offset = 0;
    if (!applyWiredOffset_(0, t0Us, hasDrift, driftRate1000, offset)) {
        return false;
    }
    edAwaitTime_ = false;
    edNeedTimeReq_ = false;
    edAcceptNewId_ = false;
    edNeedAck_ = false;
    (void)offset;
    return true;
}

void pollMaster(LwNetworkServer& ns, LwPhy& phy) {
    (void)phy;
    // A new burst replaces T0. Stop the previous SYNC_TIME before any slave
    // pairs that old master time with the stamps from this burst.
    if (SyncGpioLab::isBurstRunning() || SyncGpioLab::burstCompletePending()) {
        if (!syncHold_) {
            syncHold_ = true;
            ns.dropPendingSyncTime();
        }
    } else if (syncHold_) {
        // Burst timed out. The previous T0 may be offered again.
        syncHold_ = false;
    }
    consumeGpioMaster_();
}

void pollEd(LwEndDevice& ed, LwPhy& phy) {
    (void)phy;
    consumeGpioSlave_();

    if (edSerialWait_ && edWiredAwait_ &&
        static_cast<int32_t>(millis() - edSerialWaitMs_) >= static_cast<int32_t>(kSerialWaitMs)) {
        edSerialWait_ = false;
        edWiredAwait_ = false;
        edAwaitTime_ = false;
        edNeedTimeReq_ = false;
        edAcceptNewId_ = false;
        edWiredStampCount_ = 0;
        SerialLog::eventMsg("sync_time_timeout", "");
    }

    // SYNC_TIME_REQ after wired burst when the USB host does not have the port open.
    if (edNeedTimeReq_ && edAwaitTime_ && ed.isJoined() && !ed.isRadioBusy()) {
        uint8_t payload[3];
        payload[0] = kCmdSyncTimeReq;
        writeU16Le_(payload + 1, edAcceptNewId_ ? static_cast<uint16_t>(1) : edExpectSyncId_);
        if (ed.sendUplink(payload, 3, kFPort, false) == LwMac::Status::Ok) {
            edNeedTimeReq_ = false;
            SerialLog::eventMsg("sync_time_req", "");
        }
    }

    // One ACK uplink after a LoRa SYNC_TIME apply. Retry only while the radio is busy.
    if (edNeedAck_ && ed.isJoined() && !ed.isRadioBusy()) {
        uint8_t payload[15];
        payload[0] = kCmdSyncAck;
        writeU16Le_(payload + 1, edAckSyncId_);
        writeI64Le_(payload + 3, edAckOffsetUs_);
        size_t len = 11;
        if (edAckHasDrift_) {
            writeI32Le_(payload + 11, edAckDrift1000_);
            len = 15;
        }
        if (ed.sendUplink(payload, len, kFPort, false) == LwMac::Status::Ok) {
            edNeedAck_ = false;
            SerialLog::eventMsg("sync_ack_tx", "");
        }
    }
}

void poll() {
    // Role-specific poll is invoked from LwStack with ed/ns handles.
}

} // namespace LwTimeSync
