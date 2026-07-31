#include "LwJoinRetry.h"

#include "LwEndDevice.h"
#include "LwMacTypes.h"
#include "LwRetransmitBackoff.h"
#include "../LwStack.h"
#include "../../SerialLog.h"
#include "../../SettingsStore.h"

#include <Arduino.h>

namespace LwJoinRetry {

namespace {

LwRetransmitBackoff backoff_;
uint32_t nextJoinMs_ = 0;

uint32_t estimateJoinAirtimeMs_(LwEndDevice& ed) {
    LwPhy& phy = LwStack::instance().phy();
    return phy.estimateAirtimeMs(LwMac::kJoinRequestLen, ed.session().txDr);
}

void scheduleAfterFail_(LwEndDevice& ed, uint32_t now) {
    const uint32_t air = estimateJoinAirtimeMs_(ed);
    if (!backoff_.canTransmit(now, air)) {
        nextJoinMs_ = backoff_.nextBudgetMs(now, air);
        SerialLog::eventMsgInt("lw_join_ch7_defer", "ms", static_cast<int32_t>(nextJoinMs_ - now));
        return;
    }
    nextJoinMs_ = now + backoff_.nextDelayMs();
}

} // namespace

void resetTimer(LwEndDevice& ed) {
    const uint32_t now = millis();
    backoff_.seed(ed.session().devEui);
    backoff_.onPowerUp(now);
    nextJoinMs_ = now + backoff_.nextDelayMs();
}

void onJoinTxStarted(uint32_t airtimeMs) {
    backoff_.recordTx(millis(), airtimeMs);
}

void onJoinAttemptFailed(LwEndDevice& ed) {
    if (SettingsStore::autoJoin() == 0 || ed.isJoined()) {
        return;
    }
    scheduleAfterFail_(ed, millis());
}

void pollSlave(LwEndDevice& ed) {
    if (SettingsStore::autoJoin() == 0 || ed.isJoined()) {
        return;
    }
    LwEndDevice::State st = ed.state();
    if (st != LwEndDevice::State::Ready && st != LwEndDevice::State::Idle) {
        return;
    }
    const uint32_t now = millis();
    if (static_cast<int32_t>(now - nextJoinMs_) < 0) {
        return;
    }

    const uint32_t air = estimateJoinAirtimeMs_(ed);
    if (!backoff_.canTransmit(now, air)) {
        nextJoinMs_ = backoff_.nextBudgetMs(now, air);
        SerialLog::eventMsgInt("lw_join_ch7_defer", "ms", static_cast<int32_t>(nextJoinMs_ - now));
        return;
    }

    nextJoinMs_ = now + backoff_.nextDelayMs();
    (void)LwStack::instance().join();
}

} // namespace LwJoinRetry
