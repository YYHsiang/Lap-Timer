#include "Photoeye.h"

#include "LapTimerClock.h"
#include "RadioCommands.h"
#include "SerialLog.h"
#include "SettingsStore.h"
#include "lorawan/LwStack.h"
#include "lorawan/mac/LwEndDevice.h"
#include "lorawan/mac/LwTimeSync.h"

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
    LapTimerClock::snapshotAnchors(armEpochUs0_, armMicros0_);
    attachInterrupt(digitalPinToInterrupt(kPin), isrFalling_, FALLING);
    pinReady_ = true;
}

void poll() {
    if (!SettingsStore::isSlave() || !pinReady_) {
        return;
    }

    uint32_t rawUs = 0;
    noInterrupts();
    const bool pending = pending_;
    if (pending) {
        rawUs = pendingRawUs_;
        pending_ = false;
    }
    interrupts();

    if (!pending) {
        return;
    }

    // Refresh anchors periodically so long uptimes stay accurate for micros wrap.
    if (armEpochUs0_ == 0 && armMicros0_ == 0) {
        LapTimerClock::snapshotAnchors(armEpochUs0_, armMicros0_);
    }

    const uint64_t edgeRaw = LapTimerClock::epochUsFromRawMicros(rawUs, armEpochUs0_, armMicros0_);
    const uint64_t edgeComp = LapTimerClock::applyDriftToEpochUs(edgeRaw);

    SerialLog::eventGateEdgeLocal(kGateStartFinish, rawUs, edgeRaw, edgeComp);

    if (LwTimeSync::edSyncListening() || LwTimeSync::edSuppressClassA()) {
        return;
    }

    auto& ed = LwStack::instance().endDevice();
    if (!ed.isJoined() || ed.state() != LwEndDevice::State::Ready) {
        return;
    }

    uint8_t payload[kPayloadLen];
    payload[0] = kCmdGateEdge;
    payload[1] = kGateStartFinish;
    writeU64Le_(payload + 2, edgeComp);
    writeU64Le_(payload + 10, edgeRaw);

    if (!RadioCommands::pushUplink(kFPort, payload, kPayloadLen, true)) {
        SerialLog::eventRadioCmdDropped();
    }

    LapTimerClock::snapshotAnchors(armEpochUs0_, armMicros0_);
}

} // namespace Photoeye
