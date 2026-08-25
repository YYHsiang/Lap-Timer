#include "LwTimeSync.h"

#include "LwEndDevice.h"
#include "LwMacTypes.h"
#include "LwNetworkServer.h"
#include "../phy/LwPhy.h"
#include "../phy/LwRegion.h"
#include "LapTimerClock.h"
#include "SerialLog.h"
#include "SettingsStore.h"
#include "SyncGpioLab.h"

#include <Arduino.h>
#include <string.h>

namespace LwTimeSync {

namespace {

volatile uint32_t candidateUs_ = 0;
volatile bool candidatePending_ = false;
volatile bool captureIrq_ = false;

Phase phase_ = Phase::Idle;
uint16_t syncId_ = 0;
uint32_t windowMs_ = kDefaultWindowMs;
uint32_t listenDelayMs_ = kDefaultListenDelayMs;
uint32_t armDeadlineMs_ = 0;
uint32_t armStartedMs_ = 0;
uint32_t pathDelayUs_ = 0;

struct Tracked {
    uint32_t devAddr = 0;
    bool armQueued = false;
    bool confirmed = false;
};
Tracked tracked_[kMaxTracked];
size_t trackedCount_ = 0;

// ED side
bool edNeedConfirm_ = false;
bool edArmedPendingListen_ = false;
uint32_t edListenEnterMs_ = 0;
uint32_t edListenDeadlineMs_ = 0;
bool edListening_ = false;
uint16_t edExpectSyncId_ = 0;
bool edAwaitTime_ = false;
bool edNeedTimeReq_ = false;
bool edWiredAwait_ = false;
uint32_t edStampRawUs_ = 0;
uint64_t edStampEpochUs_ = 0;
uint64_t edWiredEpochUs_[SyncGpioLab::kEdgeCount]{};
uint8_t edWiredStampCount_ = 0;
uint8_t edRestoreDr_ = 5;

// Master trigger TX / deferred announce
bool masterTriggerTxPending_ = false;
uint8_t triggerPhy_[8]{};
size_t triggerPhyLen_ = 0;
uint8_t masterRestoreDr_ = 5;
bool pendingTMasterValid_ = false;
uint64_t pendingTMasterUs_ = 0;
uint16_t pendingSyncId_ = 0;
int32_t pendingDrift1000_ = 0;
bool pendingDriftValid_ = false;

void clearTracked_() {
    trackedCount_ = 0;
    memset(tracked_, 0, sizeof(tracked_));
}

Tracked* findTracked_(uint32_t addr) {
    for (size_t i = 0; i < trackedCount_; i++) {
        if (tracked_[i].devAddr == addr) {
            return &tracked_[i];
        }
    }
    return nullptr;
}

Tracked* addTracked_(uint32_t addr) {
    Tracked* t = findTracked_(addr);
    if (t != nullptr) {
        return t;
    }
    if (trackedCount_ >= kMaxTracked) {
        return nullptr;
    }
    t = &tracked_[trackedCount_++];
    t->devAddr = addr;
    t->armQueued = false;
    t->confirmed = false;
    return t;
}

bool allConfirmed_() {
    if (trackedCount_ == 0) {
        return false;
    }
    for (size_t i = 0; i < trackedCount_; i++) {
        if (!tracked_[i].confirmed) {
            return false;
        }
    }
    return true;
}

size_t confirmedCount_() {
    size_t n = 0;
    for (size_t i = 0; i < trackedCount_; i++) {
        if (tracked_[i].confirmed) {
            n++;
        }
    }
    return n;
}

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

uint16_t nextSyncId_() {
    uint16_t id = static_cast<uint16_t>((millis() ^ micros()) & 0xFFFF);
    if (id == 0) {
        id = 1;
    }
    return id;
}

void buildSyncArmPayload_(uint8_t* out, size_t& len) {
    out[0] = kCmdSyncArm;
    writeU16Le_(out + 1, syncId_);
    writeU32Le_(out + 3, windowMs_);
    writeU32Le_(out + 7, listenDelayMs_);
    len = 11;
}

void buildTriggerPhy_(uint8_t* out, size_t& len) {
    writeU16Le_(out + 0, kMagic);
    writeU16Le_(out + 2, syncId_);
    len = kTriggerPhyLen;
}

bool parseTriggerPhy_(const uint8_t* phy, size_t len, uint16_t& idOut) {
    if (phy == nullptr || len < kTriggerPhyLen) {
        return false;
    }
    if (readU16Le_(phy + 0) != kMagic) {
        return false;
    }
    idOut = readU16Le_(phy + 2);
    return true;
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
    SerialLog::eventMsgInt("sync_time_ready", "sync_id", static_cast<int32_t>(id));
}

bool queueSyncTimeDl_(LwNetworkServer& ns, uint32_t devAddr) {
    if (!pendingTMasterValid_) {
        return false;
    }
    uint8_t payload[15];
    size_t len = 0;
    buildSyncTimePayload_(payload, len, pendingSyncId_, pendingTMasterUs_);
    if (ns.queueDownlink(devAddr, payload, len, kFPort, false) == LwMac::Status::Ok) {
        SerialLog::eventSyncTimeTx(pendingSyncId_, pendingTMasterUs_);
        return true;
    }
    return false;
}

void edExitListen_(LwEndDevice& ed, LwPhy* phy, const char* reason) {
    (void)ed;
    edListening_ = false;
    captureIrq_ = false;
    edArmedPendingListen_ = false;
    edNeedConfirm_ = false;
    if (phy != nullptr) {
        if (phy->syncPulseMode()) {
            (void)phy->restoreNormal(edRestoreDr_);
        }
        (void)phy->standby();
    }
    SerialLog::eventSyncListenExit(reason);
}

void edEnterListen_(LwEndDevice& ed, LwPhy& phy) {
    uint8_t dr = ed.session().txDr;
    if (dr > 5) {
        dr = 5;
    }
    edRestoreDr_ = dr;
    uint32_t freq = 0;
    const uint8_t ch = SettingsStore::ulChannel();
    LwRegion::Plan plan{};
    LwRegion::getPlan(ed.session().band, plan);
    if (ch < plan.uplinkCount) {
        freq = plan.uplink[ch].freqHz;
    } else if (plan.uplinkCount > 0) {
        freq = plan.uplink[0].freqHz;
    }
    (void)phy.standby();
    if (freq != 0) {
        (void)phy.configureChannel(freq, dr);
    }
    (void)phy.configureSyncPulse();
    (void)phy.startReceive(0);
    edListening_ = true;
    captureIrq_ = true;
    edListenDeadlineMs_ = millis() + windowMs_;
    candidatePending_ = false;
    SerialLog::eventSyncListenEnter(syncId_, windowMs_);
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

void applyRfOffset_(uint16_t id, uint64_t tEd, uint64_t tMaster, bool hasDriftField, int32_t rate1000) {
    int64_t offset = static_cast<int64_t>(tMaster) - static_cast<int64_t>(tEd) - static_cast<int64_t>(pathDelayUs_);
    LapTimerClock::applyOffsetUs(offset);
    applyDriftAfterOffset_(hasDriftField, rate1000);
    SerialLog::eventSyncCommit(id, edStampRawUs_, tMaster, tEd, offset, pathDelayUs_,
                               hasDriftField, LapTimerClock::driftRate1000(), LapTimerClock::driftAnchorEpochUs());
}

void applyWiredOffset_(uint16_t id, uint64_t t0Master, bool hasDriftField, int32_t rate1000) {
    if (edWiredStampCount_ == 0) {
        return;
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
    edWiredStampCount_ = 0;
    edWiredAwait_ = false;
}

bool startMasterTrigger_(LwNetworkServer& ns, LwPhy& phy) {
    if (phase_ != Phase::TriggerPending && phase_ != Phase::Arming) {
        return false;
    }
    if (ns.isRadioBusy()) {
        return false;
    }
    buildTriggerPhy_(triggerPhy_, triggerPhyLen_);
    phase_ = Phase::Triggering;
    masterTriggerTxPending_ = true;
    captureIrq_ = true;
    candidatePending_ = false;
    masterRestoreDr_ = phy.currentDr();
    if (masterRestoreDr_ > 5) {
        masterRestoreDr_ = 5;
    }

    (void)phy.standby();
    (void)phy.configureSyncPulse();
    int16_t st = phy.startTransmit(triggerPhy_, triggerPhyLen_);
    if (st != RADIOLIB_ERR_NONE) {
        masterTriggerTxPending_ = false;
        captureIrq_ = false;
        phase_ = Phase::Idle;
        (void)phy.restoreNormal(masterRestoreDr_);
        SerialLog::eventMsgInt("sync_trigger_fail", "code", st);
        ns.startListening();
        return false;
    }
    uint32_t airMs = phy.estimateSyncPulseAirtimeMs(triggerPhyLen_);
    ns.markExternalTxPending(millis() + airMs + 200);
    SerialLog::eventMsg("sync_pulse", "");
    SerialLog::eventSyncTriggerTx(syncId_, 0); // T_master filled at TX-done
    return true;
}

void consumeGpioMaster_() {
    uint64_t t0 = 0;
    if (!SyncGpioLab::takeMasterBurst(t0, nullptr)) {
        return;
    }
    if (syncId_ == 0 || phase_ == Phase::Idle) {
        syncId_ = nextSyncId_();
    }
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
    edNeedTimeReq_ = true;
    if (edExpectSyncId_ == 0) {
        edExpectSyncId_ = 1; // accept Master's pending SYNC_TIME
    }
    SerialLog::eventMsg("sync_gpio_await_time", "");
}

} // namespace

void begin() {
    phase_ = Phase::Idle;
    clearTracked_();
    edListening_ = false;
    captureIrq_ = false;
    pathDelayUs_ = 0;
    pendingTMasterValid_ = false;
    pendingDriftValid_ = false;
    pendingDrift1000_ = 0;
    edAwaitTime_ = false;
    edNeedTimeReq_ = false;
    edWiredAwait_ = false;
}

void onRadioIrqEdge() {
    if (!captureIrq_) {
        return;
    }
    candidateUs_ = micros();
    candidatePending_ = true;
}

bool takeCandidateUs(uint32_t& outUs) {
    if (!candidatePending_) {
        return false;
    }
    noInterrupts();
    outUs = candidateUs_;
    candidatePending_ = false;
    interrupts();
    return true;
}

bool edSyncListening() {
    return edListening_;
}

bool edSuppressClassA() {
    // AwaitTime needs Class A RX1 for SYNC_TIME — do not suppress then.
    return edListening_ || edArmedPendingListen_ || edNeedConfirm_;
}

bool masterTriggerBusy() {
    return masterTriggerTxPending_ || phase_ == Phase::Triggering;
}

bool masterFreezeDownlinks() {
    return masterTriggerTxPending_ || phase_ == Phase::Triggering || phase_ == Phase::TriggerPending;
}

Phase masterPhase() {
    return phase_;
}

uint16_t syncId() {
    return syncId_;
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

bool masterStartArm(uint32_t windowMs, uint32_t listenDelayMs, uint32_t armDeadlineMs) {
    if (!SettingsStore::isMaster()) {
        return false;
    }
    syncId_ = nextSyncId_();
    windowMs_ = windowMs == 0 ? kDefaultWindowMs : windowMs;
    listenDelayMs_ = listenDelayMs;
    armDeadlineMs_ = armDeadlineMs == 0 ? 120000UL : armDeadlineMs;
    armStartedMs_ = millis();
    clearTracked_();
    pendingTMasterValid_ = false;
    phase_ = Phase::Arming;
    SerialLog::eventSyncArmStart(syncId_, windowMs_, listenDelayMs_, armDeadlineMs_);
    return true;
}

void masterCancel() {
    phase_ = Phase::Idle;
    clearTracked_();
    masterTriggerTxPending_ = false;
    captureIrq_ = false;
    pendingTMasterValid_ = false;
    SerialLog::eventMsg("sync_cancel", "");
}

bool masterTriggerNow() {
    if (!SettingsStore::isMaster()) {
        return false;
    }
    if (phase_ != Phase::Arming && phase_ != Phase::TriggerPending) {
        return false;
    }
    phase_ = Phase::TriggerPending;
    return true;
}

void onMasterLinkCheckUplink(LwNetworkServer& ns, uint32_t devAddr) {
    if (phase_ == Phase::Arming) {
        Tracked* t = addTracked_(devAddr);
        if (t != nullptr && !t->armQueued) {
            uint8_t payload[11];
            size_t len = 0;
            buildSyncArmPayload_(payload, len);
            if (ns.queueDownlink(devAddr, payload, len, kFPort, false) == LwMac::Status::Ok) {
                t->armQueued = true;
                SerialLog::eventSyncArmQueued(devAddr, syncId_);
            }
        }
    }
    // Piggyback deferred SYNC_TIME when pending (RF or wired T0).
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

    if (phase_ != Phase::Arming && phase_ != Phase::TriggerPending) {
        return;
    }
    if (len < 3 || payload[0] != kCmdSyncArmed) {
        return;
    }
    uint16_t id = readU16Le_(payload + 1);
    if (id != syncId_) {
        return;
    }
    Tracked* t = addTracked_(devAddr);
    if (t == nullptr) {
        return;
    }
    t->confirmed = true;
    t->armQueued = true;
    SerialLog::eventSyncArmedConfirm(devAddr, syncId_, static_cast<uint32_t>(confirmedCount_()),
                                     static_cast<uint32_t>(trackedCount_));
    if (allConfirmed_()) {
        phase_ = Phase::TriggerPending;
        SerialLog::eventMsg("sync_all_armed", "");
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
        if (!edAwaitTime_) {
            return;
        }
        if (id != edExpectSyncId_ && edExpectSyncId_ != 1 && id != 0) {
            // Still accept if wired await with placeholder expect id
            if (!edWiredAwait_) {
                return;
            }
        }
        if (edWiredAwait_) {
            applyWiredOffset_(id, tMaster, hasDrift, rate1000);
        } else {
            applyRfOffset_(id, edStampEpochUs_, tMaster, hasDrift, rate1000);
        }
        edAwaitTime_ = false;
        edNeedTimeReq_ = false;
        edExpectSyncId_ = id;
        return;
    }

    if (len < 11 || payload[0] != kCmdSyncArm) {
        return;
    }
    edExpectSyncId_ = readU16Le_(payload + 1);
    windowMs_ = readU32Le_(payload + 3);
    listenDelayMs_ = readU32Le_(payload + 7);
    syncId_ = edExpectSyncId_;
    edNeedConfirm_ = true;
    edArmedPendingListen_ = false;
    edAwaitTime_ = false;
    SerialLog::eventSyncArmRecv(syncId_, windowMs_, listenDelayMs_);
}

void onEdTxDone(LwEndDevice& ed) {
    if (!edNeedConfirm_ && !edArmedPendingListen_) {
        return;
    }
    if (edArmedPendingListen_ || edNeedConfirm_) {
        edNeedConfirm_ = false;
        edArmedPendingListen_ = true;
        edListenEnterMs_ = millis() + listenDelayMs_;
        SerialLog::eventMsg("sync_confirm_sent", "");
    }
    (void)ed;
}

void onEdSyncRxDone(LwEndDevice& ed, LwPhy& phy) {
    if (!edListening_) {
        return;
    }
    uint32_t cand = 0;
    bool haveCand = takeCandidateUs(cand);

    uint8_t buf[LwMac::kMaxPhyPayload];
    size_t len = 0;
    int16_t r = phy.readPacket(buf, sizeof(buf), len);
    if (r != RADIOLIB_ERR_NONE || len == 0) {
        (void)phy.startReceive(0);
        return;
    }

    uint16_t id = 0;
    if (!parseTriggerPhy_(buf, len, id) || id != edExpectSyncId_) {
        (void)phy.startReceive(0);
        return;
    }

    if (!haveCand) {
        cand = micros();
    }

    edStampRawUs_ = cand;
    {
        uint64_t epoch0 = 0;
        uint32_t micros0 = 0;
        LapTimerClock::snapshotAnchors(epoch0, micros0);
        edStampEpochUs_ = LapTimerClock::epochUsFromRawMicros(cand, epoch0, micros0);
    }
    edAwaitTime_ = true;
    edWiredAwait_ = false;
    edNeedTimeReq_ = true;
    edExitListen_(ed, &phy, "trigger");
    SerialLog::eventMsg("sync_pulse_rx", "");
    SerialLog::eventSyncMasterTxDone(id, cand); // local stamp log on ED
}

void onMasterTxDone(LwNetworkServer& ns, LwPhy& phy) {
    if (!masterTriggerTxPending_) {
        return;
    }
    uint32_t cand = 0;
    if (!takeCandidateUs(cand)) {
        cand = micros();
    }
    uint64_t epoch0 = 0;
    uint32_t micros0 = 0;
    LapTimerClock::snapshotAnchors(epoch0, micros0);
    uint64_t tMaster = LapTimerClock::epochUsFromRawMicros(cand, epoch0, micros0);
    setPendingTMaster_(syncId_, tMaster);
    SerialLog::eventSyncMasterTxDone(syncId_, cand);

    masterTriggerTxPending_ = false;
    captureIrq_ = false;
    phase_ = Phase::Idle;
    clearTracked_();
    (void)phy.restoreNormal(masterRestoreDr_);
    ns.startListening();
    SerialLog::eventMsg("sync_trigger_done", "");
}

void pollMaster(LwNetworkServer& ns, LwPhy& phy) {
    consumeGpioMaster_();

    if (phase_ == Phase::Idle) {
        return;
    }
    const uint32_t now = millis();
    if (phase_ == Phase::Arming) {
        if (static_cast<int32_t>(now - armStartedMs_) >= static_cast<int32_t>(armDeadlineMs_)) {
            if (confirmedCount_() > 0) {
                phase_ = Phase::TriggerPending;
                SerialLog::eventMsg("sync_arm_deadline", "trigger");
            } else {
                masterCancel();
                SerialLog::eventMsg("sync_arm_deadline", "cancel");
                return;
            }
        }
    }
    if (phase_ == Phase::TriggerPending && !masterTriggerTxPending_) {
        (void)startMasterTrigger_(ns, phy);
    }
}

void pollEd(LwEndDevice& ed, LwPhy& phy) {
    consumeGpioSlave_();

    // SYNC_ARMED confirm
    if (edNeedConfirm_ && ed.isJoined() && !edSyncListening() && !ed.isRadioBusy()) {
        uint8_t payload[3];
        payload[0] = kCmdSyncArmed;
        writeU16Le_(payload + 1, edExpectSyncId_);
        if (ed.sendUplink(payload, 3, kFPort, false) == LwMac::Status::Ok) {
            edNeedConfirm_ = false;
            edArmedPendingListen_ = true;
            edListenEnterMs_ = millis() + listenDelayMs_;
            SerialLog::eventMsg("sync_confirm_tx", "");
        }
    }

    // SYNC_TIME_REQ after pulse or wired burst
    if (edNeedTimeReq_ && edAwaitTime_ && ed.isJoined() && !edSyncListening() && !ed.isRadioBusy() && !edNeedConfirm_) {
        uint8_t payload[3];
        payload[0] = kCmdSyncTimeReq;
        writeU16Le_(payload + 1, edExpectSyncId_);
        if (ed.sendUplink(payload, 3, kFPort, false) == LwMac::Status::Ok) {
            edNeedTimeReq_ = false;
            SerialLog::eventMsg("sync_time_req", "");
        }
    }

    if (edArmedPendingListen_ && !edListening_) {
        if (static_cast<int32_t>(millis() - edListenEnterMs_) >= 0 && !ed.isRadioBusy()) {
            edArmedPendingListen_ = false;
            edEnterListen_(ed, phy);
        }
    }

    if (edListening_) {
        if (static_cast<int32_t>(millis() - edListenDeadlineMs_) >= 0) {
            edExitListen_(ed, &phy, "timeout");
        }
    }
}

void poll() {
    // Role-specific poll is invoked from LwStack with ed/ns handles.
}

} // namespace LwTimeSync
