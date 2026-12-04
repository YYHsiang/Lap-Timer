#include "Photoeye.h"

#include "LapTimerClock.h"
#include "RadioCommands.h"
#include "SerialLog.h"
#include "SettingsStore.h"
#include "lorawan/LwStack.h"
#include "lorawan/mac/LwEndDevice.h"

#include <Arduino.h>
#include <string.h>

namespace Photoeye {

namespace {

volatile bool pending_ = false;
volatile uint32_t pendingRawUs_ = 0;
volatile uint32_t lastAcceptedRawUs_ = 0;

uint64_t armEpochUs0_ = 0;
uint32_t armMicros0_ = 0;
bool pinReady_ = false;

void writeU64Le_(uint8_t* p, uint64_t v) {
    p[0] = static_cast<uint8_t>(v);
    p[1] = static_cast<uint8_t>(v >> 8);
    p[2] = static_cast<uint8_t>(v >> 16);
    p[3] = static_cast<uint8_t>(v >> 24);
    p[4] = static_cast<uint8_t>(v >> 32);
    p[5] = static_cast<uint8_t>(v >> 40);
    p[6] = static_cast<uint8_t>(v >> 48);
    p[7] = static_cast<uint8_t>(v >> 56);
}

void isrFalling_() {
    const uint32_t now = micros();
    const uint32_t last = lastAcceptedRawUs_;
    if (last != 0) {
        const uint32_t dt = now - last;
        if (dt < kDebounceUs) {
            return;
        }
    }
    lastAcceptedRawUs_ = now;
    pendingRawUs_ = now;
    pending_ = true;
}

void detachIfAttached_() {
    if (pinReady_) {
        detachInterrupt(digitalPinToInterrupt(kPin));
        pinReady_ = false;
    }
}

/** Log and uplink one edge. Caller passes the pair that was current when the ISR ran. Does not snapshot. */
bool publishEdge_(uint32_t rawUs, uint64_t epoch0, uint32_t micros0) {
    const uint64_t edgeRaw = LapTimerClock::epochUsFromRawMicros(rawUs, epoch0, micros0);
    const uint64_t edgeComp = LapTimerClock::applyDriftToEpochUs(edgeRaw);

    SerialLog::eventGateEdgeLocal(kGateStartFinish, rawUs, edgeRaw, edgeComp);

    auto& ed = LwStack::instance().endDevice();
    if (!ed.isJoined() || ed.state() != LwEndDevice::State::Ready) {
        return false;
    }

    uint8_t payload[kPayloadLen];
    payload[0] = kCmdGateEdge;
    payload[1] = kGateStartFinish;
    writeU64Le_(payload + 2, edgeComp);
    writeU64Le_(payload + 10, edgeRaw);

    if (!RadioCommands::pushUplink(kFPort, payload, kPayloadLen, true)) {
        SerialLog::eventRadioCmdDropped();
    }
    return true;
}

void snapshotArmIfIdle_() {
    noInterrupts();
    if (!pending_) {
        LapTimerClock::snapshotAnchors(armEpochUs0_, armMicros0_);
    }
    interrupts();
}

} // namespace

void begin() {
    detachIfAttached_();
    noInterrupts();
    pending_ = false;
    pendingRawUs_ = 0;
    lastAcceptedRawUs_ = 0;
    interrupts();
    armEpochUs0_ = 0;
    armMicros0_ = 0;

    if (!SettingsStore::isSlave()) {
        return;
    }

    pinMode(kPin, INPUT_PULLUP);
    // Anchors and pinReady_ publish together so a clock commit cannot observe
    // an armed pin that still has a zero pair, and cannot sneak in before the snapshot.
    noInterrupts();
    LapTimerClock::snapshotAnchors(armEpochUs0_, armMicros0_);
    pinReady_ = true;
    interrupts();
    attachInterrupt(digitalPinToInterrupt(kPin), isrFalling_, FALLING);
}

void onWallClockReplaced() {
    if (!pinReady_) {
        return;
    }

    uint32_t rawUs = 0;
    uint64_t epoch0 = 0;
    uint32_t micros0 = 0;
    bool hadPending = false;

    noInterrupts();
    if (pending_) {
        // This stamp was latched against the pair still stored in armEpoch*/armMicros0_.
        rawUs = pendingRawUs_;
        pending_ = false;
        epoch0 = armEpochUs0_;
        micros0 = armMicros0_;
        hadPending = true;
    }
    // Slot is empty and IRQ is still off: the new micros0 cannot be newer than a
    // raw micros() that still has to be converted (that underflow adds ~2^32 µs).
    LapTimerClock::snapshotAnchors(armEpochUs0_, armMicros0_);
    interrupts();

    if (!hadPending) {
        return;
    }

    // Convert the extracted stamp with the pre-change pair. armEpoch* is already
    // the new wall clock, so a gate that arrives after this uses that clock.
    (void)publishEdge_(rawUs, epoch0, micros0);
}

void poll() {
    if (!SettingsStore::isSlave() || !pinReady_) {
        return;
    }

    uint32_t rawUs = 0;
    uint64_t epoch0 = 0;
    uint32_t micros0 = 0;
    noInterrupts();
    if (!pending_) {
        interrupts();
        return;
    }
    // Copy the pair in the same critical section that claims the stamp so a clock
    // commit cannot replace armEpoch* between the read and the clear.
    rawUs = pendingRawUs_;
    pending_ = false;
    epoch0 = armEpochUs0_;
    micros0 = armMicros0_;
    interrupts();

    if (!publishEdge_(rawUs, epoch0, micros0)) {
        return;
    }
    // Same post-edge refresh as before (joined path only). Skip it while a newer
    // ISR stamp still needs the pair that was current when it was latched.
    snapshotArmIfIdle_();
}

} // namespace Photoeye
