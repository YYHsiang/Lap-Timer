#include <LapTimer.h>
#include "SerialLog.h"
#include "lorawan/LwStack.h"

#include <RadioLib.h>

SX1262& LapTimer::radio() {
    return LwStack::instance().phy().radio();
}

void LapTimer::init(void) {
    (void)initRadioWithRetries();
}

bool LapTimer::initRadioWithRetries(void) {
    static constexpr uint8_t kNumRetriesAfterFail = 3;
    static constexpr uint8_t kTotalAttempts = 1 + kNumRetriesAfterFail;
    static constexpr uint16_t kRetryGapMs = 500;

    for (uint8_t attempt = 0; attempt < kTotalAttempts; attempt++) {
        if (attempt > 0) {
            delay(kRetryGapMs);
        }

        bool ok = LwStack::instance().reinitRadio();
        int16_t code = ok ? RADIOLIB_ERR_NONE : RADIOLIB_ERR_SPI_CMD_FAILED;
        SerialLog::eventRadioInitAttempt(attempt + 1, kTotalAttempts, code);
        if (ok) {
            this->radioOk_ = true;
            this->nextRadioAutoRetryMs_ = 0;
            return true;
        }
    }

    this->radioOk_ = false;
    this->nextRadioAutoRetryMs_ = millis() + 30000;
    SerialLog::eventRadioInitStopped(30);
    return false;
}

void LapTimer::pollRadioInitAutoRetry(void) {
    if (this->radioOk_) {
        return;
    }
    uint32_t now = millis();
    if ((int32_t)(now - this->nextRadioAutoRetryMs_) < 0) {
        return;
    }
    SerialLog::eventRadioAutoRetry();
    (void)initRadioWithRetries();
}
