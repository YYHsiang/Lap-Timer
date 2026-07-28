#include <LapTimer.h>
#include "LapTimerClock.h"
#include "SerialLog.h"

#include <stdio.h>

namespace {

constexpr uint8_t kPingTypeReq = 0x10;
constexpr uint8_t kPingTypeRsp = 0x11;
constexpr uint16_t kPingRxTimeoutMs = 300;
constexpr uint16_t kPingRxWatchdogMarginMs = 100;
constexpr uint32_t kRadioAutoRetryPeriodMs = 30000;

inline uint32_t rxTimeoutRawFromMs(uint16_t ms) {
    return (uint32_t)((float)ms * 1000.0f / 15.625f);
}

void fillPingPayload(uint8_t* buf, uint8_t len, uint8_t type, uint8_t seq, bool stampHeader) {
    if (len < 2) {
        return;
    }
    buf[0] = type;
    buf[1] = seq;
    uint16_t i = 2;
    if (stampHeader && len >= 2 + LapTimerClock::kTimestampFieldBytes) {
        (void)LapTimerClock::writeTimestampField(buf + 2, len - 2);
        i = 2 + (uint16_t)LapTimerClock::kTimestampFieldBytes;
    }
    for (; i < len; i++) {
        buf[i] = 0x5A;
    }
}

bool isValidPingReq(const uint8_t* buf, uint8_t len) {
    return len >= 2 && buf[0] == kPingTypeReq;
}

bool isValidPingRsp(const uint8_t* buf, uint8_t len, uint8_t expectSeq) {
    return len >= 2 && buf[0] == kPingTypeRsp && buf[1] == expectSeq;
}

} // namespace

void LapTimer::configureExternalRfSwitch_(void) {
    static const uint32_t rfswitch_pins[Module::RFSWITCH_MAX_PINS] = {
        A0, RADIOLIB_NC, RADIOLIB_NC, RADIOLIB_NC, RADIOLIB_NC
    };
    static const Module::RfSwitchMode_t rfswitch_table[] = {
        { Module::MODE_IDLE, { (uint32_t)HIGH, 0, 0, 0, 0 } },
        { Module::MODE_RX,   { (uint32_t)HIGH, 0, 0, 0, 0 } },
        { Module::MODE_TX,   { (uint32_t)HIGH, 0, 0, 0, 0 } },
        END_OF_MODE_TABLE
    };
    this->radio.setRfSwitchTable(rfswitch_pins, rfswitch_table);
    pinMode(A0, OUTPUT);
    digitalWrite(A0, HIGH);
}

void LapTimer::init(void) {
    SX1262 _radio = new Module(10, A2, A1, A3);
    this->radio = _radio;

    this->configureExternalRfSwitch_();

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

        this->PingPongVarible.state = radio.begin();
        SerialLog::eventRadioInitAttempt(attempt + 1, kTotalAttempts, (int16_t)this->PingPongVarible.state);
        if (this->PingPongVarible.state == RADIOLIB_ERR_NONE) {
            this->radioOk_ = true;
            this->nextRadioAutoRetryMs_ = 0;
            return true;
        }
    }

    this->radioOk_ = false;
    this->nextRadioAutoRetryMs_ = millis() + kRadioAutoRetryPeriodMs;
    SerialLog::eventRadioInitStopped(kRadioAutoRetryPeriodMs / 1000);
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

void LapTimer::PingPongInit(void* Dio1Callback) {
    radio.setDio1Action(Dio1Callback);

    #if defined(LAP_TIMER_MASTER)
        SerialLog::eventMsg("sx1262_tx_first", "start");
        this->PingPongVarible.transmissionState = radio.startTransmit("Hello World!");
        this->PingPongVarible.transmitFlag = true;
    #else
        SerialLog::eventMsg("sx1262_listen", "start");
        this->PingPongVarible.state = radio.startReceive();
        if (this->PingPongVarible.state == RADIOLIB_ERR_NONE) {
            SerialLog::eventMsg("sx1262_listen", "ok");
        } else {
            SerialLog::eventMsgInt("sx1262_listen_fail", "code", this->PingPongVarible.state);
            while (true) {
                delay(10);
            }
        }
    #endif
}

void LapTimer::PingPongLoop(void) {
    if (this->PingPongVarible.operationDone) {
        this->PingPongVarible.operationDone = false;

        if (this->PingPongVarible.transmitFlag) {
            if (this->PingPongVarible.transmissionState == RADIOLIB_ERR_NONE) {
                SerialLog::eventMsg("sx1262_tx", "done");
            } else {
                SerialLog::eventMsgInt("sx1262_tx_fail", "code", this->PingPongVarible.transmissionState);
            }

            radio.startReceive();
            this->PingPongVarible.transmitFlag = false;

        } else {
            String str;
            this->PingPongVarible.state = radio.readData(str);

            if (this->PingPongVarible.state == RADIOLIB_ERR_NONE) {
                SerialLog::eventMsg("sx1262_rx", "packet");
                SerialLog::eventMsg("sx1262_rx_data", str.c_str());
                SerialLog::eventMsgInt("sx1262_rssi", "dbm", (int32_t)radio.getRSSI());
                char snrbuf[20];
                snprintf(snrbuf, sizeof(snrbuf), "%.1f", (double)radio.getSNR());
                SerialLog::eventMsg("sx1262_snr", snrbuf);
            }

            delay(1000);

            SerialLog::eventMsg("sx1262_tx", "another");
            this->PingPongVarible.transmissionState = radio.startTransmit("Hello World!");
            this->PingPongVarible.transmitFlag = true;
        }
    }
}

void LapTimer::PingPongSetFlag(void) {
    this->PingPongVarible.operationDone = true;
}

bool LapTimer::pingMasterIdle(void) const {
    #if defined(LAP_TIMER_MASTER)
        return this->PingVarible.pingComplete;
    #else
        return true;
    #endif
}

void LapTimer::pingMasterEmitSummaryAndStop(void) {
    this->pingMasterAwaitingRx_ = false;
    uint16_t total = (uint16_t)this->PingVarible.repeat;
    float lossPct = (100.0f * (float)this->PingVarible.lostCount) / (float)total;
    SerialLog::eventPingSummary(total, this->PingVarible.okCount, this->PingVarible.lostCount, lossPct);
    this->PingVarible.pingComplete = true;
    (void)radio.standby();
}

void LapTimer::pingMasterStartNextPing(void) {
    fillPingPayload(this->PingVarible.txBuf, this->PingVarible.dataLength, kPingTypeReq, this->PingVarible.seq, this->PingVarible.stampTimestampHeader);
    this->PingVarible.transmissionState = radio.startTransmit(this->PingVarible.txBuf, this->PingVarible.dataLength);
    this->PingVarible.transmitFlag = true;
}

void LapTimer::pingMasterFinishLostRound_(int16_t code) {
    #if !defined(LAP_TIMER_MASTER)
        (void)code;
    #else
        this->pingMasterAwaitingRx_ = false;
        this->PingVarible.operationDone = false;
        (void)this->radio.standby();

        this->PingVarible.lostCount++;
        SerialLog::eventPingLost(this->PingVarible.seq, code);

        this->PingVarible.seq++;
        if (this->PingVarible.seq >= this->PingVarible.repeat) {
            this->pingMasterEmitSummaryAndStop();
        } else {
            this->pingMasterStartNextPing();
        }
    #endif
}

void LapTimer::PingInit(void* Dio1Callback, uint8_t dataLength, uint8_t repeat, bool stampTimestampHeader) {
    if (!this->radioOk_) {
        SerialLog::eventPingRadioNotReady();
        return;
    }

    (void)radio.standby();
    radio.setDio1Action(Dio1Callback);

    if (dataLength < 2) {
        dataLength = 2;
    }
    if (repeat == 0) {
        repeat = 1;
    }

    this->PingVarible.dataLength = dataLength;
    this->PingVarible.repeat = repeat;
    this->PingVarible.seq = 0;
    this->PingVarible.okCount = 0;
    this->PingVarible.lostCount = 0;
    this->PingVarible.pingComplete = false;
    this->PingVarible.operationDone = false;
    this->pingMasterAwaitingRx_ = false;
    #if defined(LAP_TIMER_MASTER)
        this->PingVarible.stampTimestampHeader = stampTimestampHeader;
        if (stampTimestampHeader && dataLength < 2 + LapTimerClock::kTimestampFieldBytes) {
            SerialLog::eventPingStampDisabled();
            this->PingVarible.stampTimestampHeader = false;
        }
    #elif defined(LAP_TIMER_SLAVE)
        (void)stampTimestampHeader;
        this->PingVarible.stampTimestampHeader = (dataLength >= 2 + LapTimerClock::kTimestampFieldBytes);
    #endif

    #if defined(LAP_TIMER_MASTER)
        SerialLog::eventPingConfig(dataLength, repeat, kPingRxTimeoutMs, this->PingVarible.stampTimestampHeader);
        fillPingPayload(this->PingVarible.txBuf, this->PingVarible.dataLength, kPingTypeReq, 0, this->PingVarible.stampTimestampHeader);
        this->PingVarible.transmissionState = radio.startTransmit(this->PingVarible.txBuf, this->PingVarible.dataLength);
        this->PingVarible.transmitFlag = true;
    #elif defined(LAP_TIMER_SLAVE)
        SerialLog::eventPingEchoSlaveConfig(dataLength);
        this->PingVarible.transmitFlag = false;
        this->PingVarible.state = radio.startReceive();
        if (this->PingVarible.state != RADIOLIB_ERR_NONE) {
            SerialLog::eventPingEchoRxStartFail(this->PingVarible.state);
        }
    #endif
}

void LapTimer::PingLoop(void) {
    #if defined(LAP_TIMER_MASTER)
        if (this->PingVarible.pingComplete) {
            return;
        }

        if (this->pingMasterAwaitingRx_ && !this->PingVarible.operationDone) {
            if ((int32_t)(millis() - this->pingMasterRxDeadlineMs_) >= 0) {
                this->pingMasterFinishLostRound_(RADIOLIB_ERR_RX_TIMEOUT);
                return;
            }
        }

        if (!this->PingVarible.operationDone) {
            return;
        }
        this->PingVarible.operationDone = false;

        if (this->PingVarible.transmitFlag) {
            if (this->PingVarible.transmissionState != RADIOLIB_ERR_NONE) {
                SerialLog::eventPingTxFail(this->PingVarible.transmissionState);
                this->pingMasterFinishLostRound_(this->PingVarible.transmissionState);
                return;
            }
            this->PingVarible.state = radio.startReceive(rxTimeoutRawFromMs(kPingRxTimeoutMs));
            if (this->PingVarible.state != RADIOLIB_ERR_NONE) {
                SerialLog::eventPingRxSetupFail(this->PingVarible.state);
                this->pingMasterFinishLostRound_(this->PingVarible.state);
                return;
            }
            this->PingVarible.transmitFlag = false;
            this->pingMasterAwaitingRx_ = true;
            this->pingMasterRxDeadlineMs_ = millis() + (uint32_t)kPingRxTimeoutMs + (uint32_t)kPingRxWatchdogMarginMs;
        } else {
            this->pingMasterAwaitingRx_ = false;
            this->PingVarible.state = radio.readData(this->PingVarible.rxBuf, this->PingVarible.dataLength);
            if (this->PingVarible.state == RADIOLIB_ERR_NONE
                && isValidPingRsp(this->PingVarible.rxBuf, this->PingVarible.dataLength, this->PingVarible.seq)) {
                this->PingVarible.okCount++;
                SerialLog::eventPingOk(this->PingVarible.seq, radio.getRSSI(), radio.getSNR());

                this->PingVarible.seq++;
                if (this->PingVarible.seq >= this->PingVarible.repeat) {
                    this->pingMasterEmitSummaryAndStop();
                    return;
                }
                this->pingMasterStartNextPing();
            } else {
                this->pingMasterFinishLostRound_(this->PingVarible.state);
            }
        }
    #elif defined(LAP_TIMER_SLAVE)
        if (!this->PingVarible.operationDone) {
            return;
        }
        this->PingVarible.operationDone = false;

        if (!this->PingVarible.transmitFlag) {
            this->PingVarible.state = radio.readData(this->PingVarible.rxBuf, this->PingVarible.dataLength);
            if (this->PingVarible.state == RADIOLIB_ERR_NONE && isValidPingReq(this->PingVarible.rxBuf, this->PingVarible.dataLength)) {
                uint8_t seq = this->PingVarible.rxBuf[1];
                SerialLog::eventPingEchoRx(seq, radio.getRSSI(), radio.getSNR());
                fillPingPayload(this->PingVarible.txBuf, this->PingVarible.dataLength, kPingTypeRsp, seq, this->PingVarible.stampTimestampHeader);
                this->PingVarible.transmissionState = radio.startTransmit(this->PingVarible.txBuf, this->PingVarible.dataLength);
                this->PingVarible.transmitFlag = true;
            } else {
                if (this->PingVarible.state != RADIOLIB_ERR_NONE) {
                    SerialLog::eventPingEchoRxError(this->PingVarible.state);
                } else {
                    SerialLog::eventPingEchoIgnored();
                }
                this->PingVarible.state = radio.startReceive();
            }
        } else {
            if (this->PingVarible.transmissionState == RADIOLIB_ERR_NONE) {
                SerialLog::eventPingEchoTx(this->PingVarible.rxBuf[1]);
            } else {
                SerialLog::eventPingEchoTxFail(this->PingVarible.transmissionState);
            }
            this->PingVarible.transmitFlag = false;
            this->PingVarible.state = radio.startReceive();
            if (this->PingVarible.state != RADIOLIB_ERR_NONE) {
                SerialLog::eventPingEchoRxStartFail(this->PingVarible.state);
            }
        }
    #endif
}

void LapTimer::PingSetFlag(void) {
    this->PingVarible.operationDone = true;
}
