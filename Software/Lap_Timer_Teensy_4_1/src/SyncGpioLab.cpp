#include "SyncGpioLab.h"

#include "LapTimerClock.h"
#include "SerialLog.h"
#include "SettingsStore.h"

#include <Arduino.h>
#include <IntervalTimer.h>

namespace SyncGpioLab {

namespace {

IntervalTimer timer_;

volatile uint32_t stampsUs_[kEdgeCount]{};
volatile uint8_t stampCount_ = 0;
volatile uint32_t lastEdgeMs_ = 0;
volatile uint32_t burstStartMs_ = 0;
volatile bool levelHigh_ = true;
volatile bool testEdgePending_ = false;
volatile uint32_t testEdgeUs_ = 0;

bool armed_ = false;
bool pinReady_ = false;
bool burstRunning_ = false;
bool completePending_ = false;
bool timedOut_ = false;
bool testMode_ = false;
uint64_t armEpochUs0_ = 0;
uint32_t armMicros0_ = 0;
uint32_t testArmMs_ = 0;
uint64_t masterT0EpochUs_ = 0;
bool masterT0Valid_ = false;
uint32_t completedStampsUs_[kEdgeCount]{};
uint64_t completedEpochUs_[kEdgeCount]{};
uint8_t completedCount_ = 0;

uint64_t edgeEpochFromRaw_(uint32_t rawUs, uint64_t epochUs0, uint32_t micros0) {
    return LapTimerClock::epochUsFromRawMicros(rawUs, epochUs0, micros0);
}

void isrChange_();

void stopTimer_() {
    timer_.end();
    burstRunning_ = false;
}

/** Slave: attach the burst IRQ again. Keeps a completed burst for takeSlaveBurst(). */
void listenAgain_() {
    if (SettingsStore::isMaster()) {
        return;
    }
    noInterrupts();
    stampCount_ = 0;
    lastEdgeMs_ = 0;
    burstStartMs_ = 0;
    testEdgePending_ = false;
    testEdgeUs_ = 0;
    interrupts();
    timedOut_ = false;
    testMode_ = false;
    testArmMs_ = 0;
    pinMode(kPin, INPUT_PULLUP);
    attachInterrupt(digitalPinToInterrupt(kPin), isrChange_, CHANGE);
    armed_ = true;
    LapTimerClock::snapshotAnchors(armEpochUs0_, armMicros0_);
}

void finishBurstSuccess_() {
    stopTimer_();
    completedCount_ = stampCount_;
    for (uint8_t i = 0; i < completedCount_ && i < kEdgeCount; i++) {
        completedStampsUs_[i] = stampsUs_[i];
        // Prefer arm-time anchors so past ISR stamps never underflow vs a later micros0.
        if (armEpochUs0_ != 0 || armMicros0_ != 0) {
            completedEpochUs_[i] = edgeEpochFromRaw_(stampsUs_[i], armEpochUs0_, armMicros0_);
        } else {
            uint64_t epoch0 = 0;
            uint32_t micros0 = 0;
            LapTimerClock::snapshotAnchors(epoch0, micros0);
            completedEpochUs_[i] = edgeEpochFromRaw_(stampsUs_[i], epoch0, micros0);
        }
    }
    completePending_ = true;
    const bool isMaster = SettingsStore::isMaster();
    SerialLog::eventSyncGpioBurstDone(completedCount_, isMaster);
    if (!isMaster) {
        listenAgain_();
        return;
    }
    armed_ = false;
}

void failTimeout_() {
    stopTimer_();
    timedOut_ = true;
    const bool isMaster = SettingsStore::isMaster();
    SerialLog::eventSyncGpioTimeout(stampCount_, isMaster);
    completePending_ = false;
    if (!isMaster) {
        listenAgain_();
        return;
    }
    digitalWrite(kPin, HIGH);
    levelHigh_ = true;
    armed_ = false;
}

void recordEdgeIsr_(uint32_t tUs) {
    if (stampCount_ >= kEdgeCount) {
        return;
    }
    const uint8_t idx = stampCount_;
    stampsUs_[idx] = tUs;
    stampCount_ = static_cast<uint8_t>(idx + 1);
    lastEdgeMs_ = millis();
    if (idx == 0 && burstStartMs_ == 0) {
        burstStartMs_ = lastEdgeMs_;
    }
}

void isrChange_() {
    recordEdgeIsr_(micros());
}

void isrFallingTest_() {
    if (testEdgePending_) {
        return;
    }
    testEdgeUs_ = micros();
    testEdgePending_ = true;
    burstStartMs_ = millis();
}

void masterTimerIsr_() {
    levelHigh_ = !levelHigh_;
    digitalWriteFast(kPin, levelHigh_ ? HIGH : LOW);
    recordEdgeIsr_(micros());
    if (stampCount_ >= kEdgeCount) {
        timer_.end();
        burstRunning_ = false;
    }
}

void resetCapture_() {
    stopTimer_();
    noInterrupts();
    stampCount_ = 0;
    lastEdgeMs_ = 0;
    burstStartMs_ = 0;
    testEdgePending_ = false;
    testEdgeUs_ = 0;
    interrupts();
    completePending_ = false;
    timedOut_ = false;
    masterT0Valid_ = false;
    masterT0EpochUs_ = 0;
    completedCount_ = 0;
    testArmMs_ = 0;
    armEpochUs0_ = 0;
    armMicros0_ = 0;
}

void logEdgeIdx_(uint32_t tUs, uint8_t idx, bool isMaster, uint64_t epochUs0, uint32_t micros0) {
    const uint64_t edgeRaw = edgeEpochFromRaw_(tUs, epochUs0, micros0);
    const uint64_t edgeComp = LapTimerClock::applyDriftToEpochUs(edgeRaw);
    SerialLog::eventSyncGpioEdgeIdx(tUs, idx, isMaster, edgeRaw, edgeComp);
}

void disarmTestSlave_(const char* reason) {
    detachInterrupt(digitalPinToInterrupt(kPin));
    armed_ = false;
    testEdgePending_ = false;
    testMode_ = false;
    SerialLog::eventSyncGpioDisarmAck(false, reason);
    listenAgain_();
}

} // namespace

void begin() {
    pinReady_ = true;
    if (SettingsStore::isMaster()) {
        pinMode(kPin, OUTPUT);
        digitalWrite(kPin, HIGH);
        levelHigh_ = true;
    } else {
        listenAgain_();
    }
}

void arm() {
    if (!pinReady_) {
        begin();
    }
    testMode_ = false;
    resetCapture_();

    if (SettingsStore::isMaster()) {
        pinMode(kPin, OUTPUT);
        digitalWrite(kPin, HIGH);
        levelHigh_ = true;
        armed_ = true;
        // Freeze anchors before the burst so edge micros() convert without uint32 underflow.
        LapTimerClock::snapshotAnchors(armEpochUs0_, armMicros0_);
        SerialLog::eventMsg("sync_gpio_arm", "master");
        return;
    }

    pinMode(kPin, INPUT_PULLUP);
    attachInterrupt(digitalPinToInterrupt(kPin), isrChange_, CHANGE);
    armed_ = true;
    LapTimerClock::snapshotAnchors(armEpochUs0_, armMicros0_);
    SerialLog::eventMsg("sync_gpio_arm", "slave");
}

void armTest() {
    if (!pinReady_) {
        begin();
    }
    testMode_ = true;
    resetCapture_();

    if (SettingsStore::isMaster()) {
        pinMode(kPin, OUTPUT);
        digitalWrite(kPin, HIGH);
        levelHigh_ = true;
        armed_ = true;
        SerialLog::eventMsg("sync_gpio_arm", "master_test");
        SerialLog::eventSyncGpioArmAck(true);
        return;
    }

    pinMode(kPin, INPUT_PULLUP);
    attachInterrupt(digitalPinToInterrupt(kPin), isrFallingTest_, FALLING);
    armed_ = true;
    LapTimerClock::snapshotAnchors(armEpochUs0_, armMicros0_);
    testArmMs_ = millis();
    SerialLog::eventMsg("sync_gpio_arm", "slave_test");
    SerialLog::eventSyncGpioArmAck(false);
}

void disarm() {
    stopTimer_();
    if (!SettingsStore::isMaster()) {
        detachInterrupt(digitalPinToInterrupt(kPin));
    } else {
        digitalWrite(kPin, HIGH);
        levelHigh_ = true;
    }
    armed_ = false;
    burstRunning_ = false;
    completePending_ = false;
    testMode_ = false;
    testEdgePending_ = false;
    SerialLog::eventMsg("sync_gpio_disarm", "");
}

bool isArmed() {
    return armed_;
}

bool isBurstRunning() {
    return burstRunning_;
}

bool isTestMode() {
    return testMode_;
}

bool burstCompletePending() {
    return completePending_;
}

uint8_t edgesCaptured() {
    return stampCount_;
}

bool fireMaster() {
    if (!SettingsStore::isMaster()) {
        return false;
    }
    if (!pinReady_) {
        begin();
    }
    testMode_ = false;
    if (!armed_) {
        arm();
    }
    resetCapture_();
    // Re-freeze after resetCapture_ cleared arm anchors.
    LapTimerClock::snapshotAnchors(armEpochUs0_, armMicros0_);
    digitalWrite(kPin, HIGH);
    levelHigh_ = true;
    burstStartMs_ = millis();
    burstRunning_ = true;
    armed_ = true;
    masterTimerIsr_();
    if (stampCount_ >= kEdgeCount) {
        SerialLog::eventMsg("sync_gpio_fire", "burst");
        return true;
    }
    if (!timer_.begin(masterTimerIsr_, kGapUs)) {
        burstRunning_ = false;
        SerialLog::eventMsg("sync_gpio_fire", "timer_fail");
        return false;
    }
    SerialLog::eventMsg("sync_gpio_fire", "burst");
    return true;
}

bool fireMasterOnce() {
    if (!SettingsStore::isMaster()) {
        return false;
    }
    if (!pinReady_) {
        begin();
    }
    if (!armed_) {
        armTest();
    }
    testMode_ = true;
    stopTimer_();
    // Brief settle so recently-armed slaves (USB arm then this fire) attach IRQ first.
    delay(15);
    digitalWrite(kPin, HIGH);
    delayMicroseconds(20);
    uint64_t epoch0 = 0;
    uint32_t micros0 = 0;
    LapTimerClock::snapshotAnchors(epoch0, micros0);
    noInterrupts();
    digitalWrite(kPin, LOW);
    uint32_t t = micros();
    interrupts();
    delayMicroseconds(50);
    digitalWrite(kPin, HIGH);
    levelHigh_ = true;
    logEdgeIdx_(t, 0, true, epoch0, micros0);
    armed_ = false;
    testMode_ = false;
    SerialLog::eventSyncGpioDisarmAck(true, "master_done");
    SerialLog::eventMsg("sync_gpio_fire", "once");
    return true;
}

bool takeMasterBurst(uint64_t& t0EpochUs, uint32_t* outStampsUs) {
    if (!SettingsStore::isMaster() || !completePending_ || !masterT0Valid_ || testMode_) {
        return false;
    }
    t0EpochUs = masterT0EpochUs_;
    if (outStampsUs != nullptr) {
        for (uint8_t i = 0; i < kEdgeCount; i++) {
            outStampsUs[i] = completedStampsUs_[i];
        }
    }
    completePending_ = false;
    return true;
}

bool takeSlaveBurst(uint32_t* outStampsUs, uint8_t& outCount, uint64_t* outEpochUs) {
    if (SettingsStore::isMaster() || !completePending_ || testMode_) {
        return false;
    }
    outCount = completedCount_;
    if (outStampsUs != nullptr) {
        for (uint8_t i = 0; i < outCount && i < kEdgeCount; i++) {
            outStampsUs[i] = completedStampsUs_[i];
        }
    }
    if (outEpochUs != nullptr) {
        for (uint8_t i = 0; i < outCount && i < kEdgeCount; i++) {
            outEpochUs[i] = completedEpochUs_[i];
        }
    }
    completePending_ = false;
    return true;
}

void poll() {
    // Idle listen only. Anchors frozen at boot (or at the last burst) make
    // epochUsFromRawMicros drop whole micros() wraps, so a later clock set
    // turns into a bogus multi-day offset. Do not refresh once an edge is latched.
    if (!SettingsStore::isMaster() && armed_ && !completePending_) {
        noInterrupts();
        const bool idle = stampCount_ == 0 && !testEdgePending_;
        if (idle) {
            LapTimerClock::snapshotAnchors(armEpochUs0_, armMicros0_);
        }
        interrupts();
    }

    // Test mode: slave logs one falling edge via Serial, then disarms.
    if (testMode_ && !SettingsStore::isMaster() && armed_) {
        if (testEdgePending_) {
            noInterrupts();
            uint32_t t = testEdgeUs_;
            testEdgePending_ = false;
            interrupts();
            logEdgeIdx_(t, 0, false, armEpochUs0_, armMicros0_);
            disarmTestSlave_("edge");
            return;
        }
        const uint32_t now = millis();
        if (testArmMs_ != 0 &&
            static_cast<int32_t>(now - testArmMs_) >= static_cast<int32_t>(kTestEdgeTimeoutMs)) {
            SerialLog::eventSyncGpioTimeout(0, false);
            disarmTestSlave_("timeout");
        }
        return;
    }

    if (testMode_) {
        return; // Master test: fireOnce already logged; no burst poll
    }

    // Master: finish success path after timer ended in ISR.
    if (SettingsStore::isMaster() && armed_ && !burstRunning_ && stampCount_ >= kEdgeCount && !completePending_ &&
        !timedOut_) {
        for (uint8_t i = 0; i < kEdgeCount; i++) {
            logEdgeIdx_(stampsUs_[i], i, true, armEpochUs0_, armMicros0_);
        }
        masterT0EpochUs_ = edgeEpochFromRaw_(stampsUs_[0], armEpochUs0_, armMicros0_);
        masterT0Valid_ = true;
        finishBurstSuccess_();
        return;
    }

    // Slave burst: drain new edges to log; detect complete.
    if (!SettingsStore::isMaster() && armed_) {
        static uint8_t logged_ = 0;
        if (stampCount_ == 0) {
            logged_ = 0;
        }
        uint8_t n = stampCount_;
        while (logged_ < n && logged_ < kEdgeCount) {
            logEdgeIdx_(stampsUs_[logged_], logged_, false, armEpochUs0_, armMicros0_);
            logged_++;
        }
        if (n >= kEdgeCount && !completePending_) {
            finishBurstSuccess_();
            logged_ = 0;
            return;
        }
        const uint32_t now = millis();
        if (n >= 1 && burstStartMs_ != 0 &&
            static_cast<int32_t>(now - burstStartMs_) >= static_cast<int32_t>(kBurstTimeoutMs) && n < kEdgeCount) {
            failTimeout_();
            logged_ = 0;
            return;
        }
        if (n >= 1 && lastEdgeMs_ != 0 &&
            static_cast<int32_t>(now - lastEdgeMs_) >= static_cast<int32_t>(kEarlyAbortGapMs) && n < kEdgeCount) {
            failTimeout_();
            logged_ = 0;
            return;
        }
    }

    if (SettingsStore::isMaster() && (burstRunning_ || (armed_ && stampCount_ > 0 && stampCount_ < kEdgeCount))) {
        const uint32_t now = millis();
        if (static_cast<int32_t>(now - burstStartMs_) >= static_cast<int32_t>(kBurstTimeoutMs)) {
            failTimeout_();
        }
    }
}

} // namespace SyncGpioLab
