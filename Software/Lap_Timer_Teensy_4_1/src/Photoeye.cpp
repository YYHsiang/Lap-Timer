#include "Photoeye.h"

#include "LapTimerClock.h"
#include "RadioCommands.h"
#include "SerialLog.h"
#include "SettingsStore.h"
#include "lorawan/LwStack.h"
#include "lorawan/mac/LwEndDevice.h"

#include <Arduino.h>

namespace Photoeye {

namespace {

constexpr uint8_t kCap = 16;

struct Slot {
    uint32_t rawUs;
    uint64_t epoch0;
    uint32_t micros0;
    uint64_t edgeRaw;
    uint64_t edgeComp;
    bool stamped;
};

volatile Slot ring_[kCap];
volatile uint8_t head_ = 0;
volatile uint8_t tail_ = 0;
volatile uint8_t count_ = 0;
volatile uint32_t drops_ = 0;
volatile uint32_t lastAcceptedRawUs_ = 0;

volatile uint64_t armEpochUs0_ = 0;
volatile uint32_t armMicros0_ = 0;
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

void installArmAnchors_() {
    uint64_t epoch0 = 0;
    uint32_t micros0 = 0;
    LapTimerClock::snapshotAnchors(epoch0, micros0);
    noInterrupts();
    armEpochUs0_ = epoch0;
    armMicros0_ = micros0;
    interrupts();
}

void clearRing_() {
    head_ = 0;
    tail_ = 0;
    count_ = 0;
    drops_ = 0;
    lastAcceptedRawUs_ = 0;
    for (uint8_t i = 0; i < kCap; i++) {
        ring_[i].rawUs = 0;
        ring_[i].epoch0 = 0;
        ring_[i].micros0 = 0;
        ring_[i].edgeRaw = 0;
        ring_[i].edgeComp = 0;
        ring_[i].stamped = false;
    }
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
    if (count_ >= kCap) {
        drops_++;
        return;
    }
    const uint8_t i = head_;
    ring_[i].rawUs = now;
    ring_[i].epoch0 = armEpochUs0_;
    ring_[i].micros0 = armMicros0_;
    ring_[i].edgeRaw = 0;
    ring_[i].edgeComp = 0;
    ring_[i].stamped = false;
    head_ = static_cast<uint8_t>((i + 1) % kCap);
    count_++;
}

void detachIfAttached_() {
    if (pinReady_) {
        detachInterrupt(digitalPinToInterrupt(kPin));
        pinReady_ = false;
    }
}

bool pushOldest_() {
    uint64_t edgeRaw = 0;
    uint64_t edgeComp = 0;
    noInterrupts();
    const bool ready = count_ > 0 && ring_[tail_].stamped;
    if (ready) {
        edgeRaw = ring_[tail_].edgeRaw;
        edgeComp = ring_[tail_].edgeComp;
    }
    interrupts();
    if (!ready) {
        return false;
    }

    auto& ed = LwStack::instance().endDevice();
    if (!ed.isJoined() || ed.state() != LwEndDevice::State::Ready) {
        return false;
    }

    uint8_t payload[kPayloadLen];
    payload[0] = kCmdGateEdge;
    writeU64Le_(payload + 1, edgeComp);
    writeU64Le_(payload + 9, edgeRaw);
    if (!RadioCommands::pushUplink(kFPort, payload, kPayloadLen, true)) {
        return false;
    }

    noInterrupts();
    tail_ = static_cast<uint8_t>((tail_ + 1) % kCap);
    if (count_ > 0) {
        count_--;
    }
    interrupts();
    installArmAnchors_();
    return true;
}

} // namespace

void begin() {
    detachIfAttached_();
    noInterrupts();
    clearRing_();
    interrupts();
    armEpochUs0_ = 0;
    armMicros0_ = 0;

    if (!SettingsStore::isSlave()) {
        return;
    }

    pinMode(kPin, INPUT_PULLUP);
    // Anchors and pinReady_ publish together so a clock commit cannot observe
    // an armed pin that still has a zero pair, and cannot sneak in before the snapshot.
    uint64_t epoch0 = 0;
    uint32_t micros0 = 0;
    LapTimerClock::snapshotAnchors(epoch0, micros0);
    noInterrupts();
    armEpochUs0_ = epoch0;
    armMicros0_ = micros0;
    pinReady_ = true;
    interrupts();
    attachInterrupt(digitalPinToInterrupt(kPin), isrFalling_, FALLING);
}

void onWallClockReplaced() {
    if (!pinReady_) {
        return;
    }
    // Queued slots already hold the pair copied in the ISR. Only future edges use the new pair.
    installArmAnchors_();
}

void poll() {
    if (!SettingsStore::isSlave() || !pinReady_) {
        return;
    }

    struct PendingStamp {
        uint8_t index;
        uint32_t rawUs;
        uint64_t epoch0;
        uint32_t micros0;
    };
    PendingStamp pending[kCap];
    uint8_t pendingCount = 0;
    uint32_t drops = 0;

    noInterrupts();
    drops = drops_;
    drops_ = 0;
    uint8_t idx = tail_;
    const uint8_t n = count_;
    for (uint8_t i = 0; i < n; i++) {
        if (!ring_[idx].stamped) {
            pending[pendingCount].index = idx;
            pending[pendingCount].rawUs = ring_[idx].rawUs;
            pending[pendingCount].epoch0 = ring_[idx].epoch0;
            pending[pendingCount].micros0 = ring_[idx].micros0;
            pendingCount++;
        }
        idx = static_cast<uint8_t>((idx + 1) % kCap);
    }
    interrupts();

    if (drops > 0) {
        SerialLog::eventMsgInt("gate_edge_drop", "n", static_cast<int32_t>(drops));
    }

    for (uint8_t i = 0; i < pendingCount; i++) {
        const uint64_t edgeRaw =
            LapTimerClock::epochUsFromRawMicros(pending[i].rawUs, pending[i].epoch0, pending[i].micros0);
        const uint64_t edgeComp = LapTimerClock::applyDriftToEpochUs(edgeRaw);
        SerialLog::eventGateEdgeLocal(pending[i].rawUs, edgeRaw, edgeComp);
        noInterrupts();
        if (ring_[pending[i].index].rawUs == pending[i].rawUs && !ring_[pending[i].index].stamped) {
            ring_[pending[i].index].edgeRaw = edgeRaw;
            ring_[pending[i].index].edgeComp = edgeComp;
            ring_[pending[i].index].stamped = true;
        }
        interrupts();
    }

    (void)pushOldest_();
}

} // namespace Photoeye
