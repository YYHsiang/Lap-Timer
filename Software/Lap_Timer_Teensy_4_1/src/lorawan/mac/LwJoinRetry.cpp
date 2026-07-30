#include "LwJoinRetry.h"

#include "LwEndDevice.h"
#include "../LwStack.h"
#include "../../SettingsStore.h"

#include <Arduino.h>

namespace LwJoinRetry {

namespace {
uint32_t nextJoinMs_ = 0;
} // namespace

void resetTimer() {
    nextJoinMs_ = millis();
}

void pollSlave(LwEndDevice& ed) {
    uint32_t interval = SettingsStore::joinIntervalMs();
    if (interval == 0 || ed.isJoined()) {
        return;
    }
    LwEndDevice::State st = ed.state();
    if (st != LwEndDevice::State::Ready && st != LwEndDevice::State::Idle) {
        return;
    }
    uint32_t now = millis();
    if (static_cast<int32_t>(now - nextJoinMs_) < 0) {
        return;
    }
    nextJoinMs_ = now + interval;
    (void)LwStack::instance().join();
}

} // namespace LwJoinRetry
