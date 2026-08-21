#include <LapTimer.h>
#include "SerialLog.h"
#include "lorawan/LwStack.h"

#include <RadioLib.h>

SX1262& LapTimer::radio() {
    return LwStack::instance().phy().radio();
}

void LapTimer::setDio1Action(void (*cb)(void)) {
    dio1Cb_ = cb;
    if (radioOk_ && dio1Cb_ != nullptr) {
        applyDio1Action_();
    }
}

void LapTimer::applyDio1Action_() {
    if (dio1Cb_ != nullptr) {
        LwStack::instance().phy().setDio1Action(dio1Cb_);
    }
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
        int16_t code = LwStack::instance().lastBeginCode();
        if (ok && code != RADIOLIB_ERR_NONE) {
            code = RADIOLIB_ERR_NONE;
        }
        if (!ok && code == RADIOLIB_ERR_NONE) {
            code = RADIOLIB_ERR_SPI_CMD_FAILED;
        }
        SerialLog::eventRadioInitAttempt(attempt + 1, kTotalAttempts, code);
        if (ok) {
            this->radioOk_ = true;
            this->nextRadioAutoRetryMs_ = 0;
            applyDio1Action_();
            return true;
        }
    }

    this->radioOk_ = false;
    this->nextRadioAutoRetryMs_ = millis() + 10000;
    SerialLog::eventRadioInitStopped(10);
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

void LapTimer::pollRadioHealth(void) {
    int16_t code = 0;
    if (!LwStack::instance().consumeRadioFault(&code)) {
        return;
    }
    this->radioOk_ = false;
    this->nextRadioAutoRetryMs_ = 0;
    SerialLog::eventRadioAutoRetry();
    (void)initRadioWithRetries();
}
