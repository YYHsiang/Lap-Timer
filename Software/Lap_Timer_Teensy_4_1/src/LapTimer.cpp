#include <LapTimer.h>
#include "LapTimerClock.h"

namespace {

constexpr uint8_t kPingTypeReq = 0x10;
constexpr uint8_t kPingTypeRsp = 0x11;
// SX126x RX timeout register uses steps of 15.625 µs (see RadioLib SX126x::receive)
constexpr uint16_t kPingRxTimeoutMs = 300;
// Extra margin after configured RX timeout so we recover if DIO1 does not fire (chip still times out).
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
    // RF_SW (A0): held HIGH at all times. TX/RX path switching is DIO2 (RadioLib default).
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

void LapTimer::init(void){
    // SX1262 has the following connections:
    // NSS pin:   10
    // DIO1 pin:  A2
    // NRST pin:  A1
    // BUSY pin:  A3
    // RF_SW pin: A0 (held HIGH; DIO2 handles TX/RX)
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

        Serial.print(F("[SX1262] Initializing ("));
        Serial.print(attempt + 1);
        Serial.print(F("/"));
        Serial.print(kTotalAttempts);
        Serial.print(F(") ... "));

        this->PingPongVarible.state = radio.begin();
        if (this->PingPongVarible.state == RADIOLIB_ERR_NONE) {
            Serial.println(F("success!"));
            this->radioOk_ = true;
            this->nextRadioAutoRetryMs_ = 0;
            return true;
        }

        Serial.print(F("failed, code "));
        Serial.println(this->PingPongVarible.state);
    }

    this->radioOk_ = false;
    this->nextRadioAutoRetryMs_ = millis() + kRadioAutoRetryPeriodMs;
    Serial.print(F("[SX1262] Init stopped after retries. Next auto-retry in "));
    Serial.print(kRadioAutoRetryPeriodMs / 1000);
    Serial.println(F(" s (or serial: radio init)"));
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
    Serial.println(F("[SX1262] Auto-retry radio init..."));
    (void)initRadioWithRetries();
}

void LapTimer::PingPongInit(void* Dio1Callback){
    // set the function that will be called
    // when new packet is received
    radio.setDio1Action(Dio1Callback);

    #if defined(LAP_TIMER_MASTER)
        // send the first packet on this node
        Serial.print(F("[SX1262] Sending first packet ... "));
        this->PingPongVarible.transmissionState = radio.startTransmit("Hello World!");
        this->PingPongVarible.transmitFlag = true;
    #else
        // start listening for LoRa packets on this node
        Serial.print(F("[SX1262] Starting to listen ... "));
        this->PingPongVarible.state = radio.startReceive();
        if (this->PingPongVarible.state == RADIOLIB_ERR_NONE) {
        Serial.println(F("success!"));
        } else {
        Serial.print(F("failed, code "));
        Serial.println(this->PingPongVarible.state);
        while (true) { delay(10); }
        }
    #endif
}
void LapTimer::PingPongLoop(void){
    // check if the previous operation finished
    if(this->PingPongVarible.operationDone) {
        // reset flag
        this->PingPongVarible.operationDone = false;

        if(this->PingPongVarible.transmitFlag) {
        // the previous operation was transmission, listen for response
        // print the result
        if (this->PingPongVarible.transmissionState == RADIOLIB_ERR_NONE) {
            // packet was successfully sent
            Serial.println(F("transmission finished!"));

        } else {
            Serial.print(F("failed, code "));
            Serial.println(this->PingPongVarible.transmissionState);

        }

        // listen for response
        radio.startReceive();
        this->PingPongVarible.transmitFlag = false;

        } else {
        // the previous operation was reception
        // print data and send another packet
        String str;
        this->PingPongVarible.state = radio.readData(str);

        if (this->PingPongVarible.state == RADIOLIB_ERR_NONE) {
            // packet was successfully received
            Serial.println(F("[SX1262] Received packet!"));

            // print data of the packet
            Serial.print(F("[SX1262] Data:\t\t"));
            Serial.println(str);

            // print RSSI (Received Signal Strength Indicator)
            Serial.print(F("[SX1262] RSSI:\t\t"));
            Serial.print(radio.getRSSI());
            Serial.println(F(" dBm"));

            // print SNR (Signal-to-Noise Ratio)
            Serial.print(F("[SX1262] SNR:\t\t"));
            Serial.print(radio.getSNR());
            Serial.println(F(" dB"));

        }

        // wait a second before transmitting again
        delay(1000);

        // send another one
        Serial.print(F("[SX1262] Sending another packet ... "));
        this->PingPongVarible.transmissionState = radio.startTransmit("Hello World!");
        this->PingPongVarible.transmitFlag = true;
        }
    
    }
}
void LapTimer::PingPongSetFlag(void){
    // we sent or received a packet, set the flag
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
    Serial.println(F("[SX1262] Ping: --- summary ---"));
    Serial.print(F("  rounds: "));
    Serial.println(total);
    Serial.print(F("  OK:   "));
    Serial.println(this->PingVarible.okCount);
    Serial.print(F("  lost: "));
    Serial.print(this->PingVarible.lostCount);
    Serial.print(F(" ("));
    Serial.print(lossPct, 1);
    Serial.println(F("% loss)"));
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
        Serial.print(F("[SX1262] Ping: lost seq "));
        Serial.print(this->PingVarible.seq);
        Serial.print(F(" (code "));
        Serial.print(code);
        Serial.println(F(")"));

        this->PingVarible.seq++;
        if (this->PingVarible.seq >= this->PingVarible.repeat) {
            this->pingMasterEmitSummaryAndStop();
        } else {
            this->pingMasterStartNextPing();
        }
    #endif
}

// LoRa link ping (echo) test: master sends `repeat` frames of `dataLength` bytes; slave echoes each frame.
// Packet loss = failed round-trips / repeat. Uses the same non-blocking DIO1 pattern as PingPong.
//
// dataLength: payload bytes per frame (minimum 2: type + sequence).
// repeat: number of ping attempts (0 is treated as 1).
void LapTimer::PingInit(void* Dio1Callback, uint8_t dataLength, uint8_t repeat, bool stampTimestampHeader){
    if (!this->radioOk_) {
        Serial.println(F("[SX1262] Ping: radio not ready (run: radio init)"));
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
            Serial.println(F("[SX1262] Ping: timestamp header needs payload >= 25 B; stamp disabled."));
            this->PingVarible.stampTimestampHeader = false;
        }
    #elif defined(LAP_TIMER_SLAVE)
        (void)stampTimestampHeader;
        this->PingVarible.stampTimestampHeader = (dataLength >= 2 + LapTimerClock::kTimestampFieldBytes);
    #endif

    #if defined(LAP_TIMER_MASTER)
        Serial.print(F("[SX1262] Ping master: "));
        Serial.print(dataLength);
        Serial.print(F(" B/frame, "));
        Serial.print(repeat);
        Serial.print(F(" rounds, "));
        Serial.print(kPingRxTimeoutMs);
        Serial.println(F(" ms RX timeout"));
        fillPingPayload(this->PingVarible.txBuf, this->PingVarible.dataLength, kPingTypeReq, 0, this->PingVarible.stampTimestampHeader);
        this->PingVarible.transmissionState = radio.startTransmit(this->PingVarible.txBuf, this->PingVarible.dataLength);
        this->PingVarible.transmitFlag = true;
    #elif defined(LAP_TIMER_SLAVE)
        Serial.print(F("[SX1262] Ping echo slave: "));
        Serial.print(dataLength);
        Serial.println(F(" B/frame (match master `ping <len>`; slave has no round count)"));
        this->PingVarible.transmitFlag = false;
        this->PingVarible.state = radio.startReceive();
        if (this->PingVarible.state != RADIOLIB_ERR_NONE) {
            Serial.print(F("[SX1262] Ping: startReceive failed, code "));
            Serial.println(this->PingVarible.state);
        }
    #endif
}

void LapTimer::PingLoop(void){
    #if defined(LAP_TIMER_MASTER)
        if (this->PingVarible.pingComplete) {
            return;
        }

        // If DIO1 never fires on RX timeout, IRQ-based wait would hang forever; recover in software.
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
                Serial.print(F("[SX1262] Ping: TX start failed, code "));
                Serial.println(this->PingVarible.transmissionState);
                this->pingMasterFinishLostRound_(this->PingVarible.transmissionState);
                return;
            }
            this->PingVarible.state = radio.startReceive(rxTimeoutRawFromMs(kPingRxTimeoutMs));
            if (this->PingVarible.state != RADIOLIB_ERR_NONE) {
                Serial.print(F("[SX1262] Ping: startReceive failed, code "));
                Serial.println(this->PingVarible.state);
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
                Serial.print(F("[SX1262] Ping: OK seq "));
                Serial.print(this->PingVarible.seq);
                Serial.print(F(" RSSI "));
                Serial.print(radio.getRSSI());
                Serial.print(F(" dBm, SNR "));
                Serial.print(radio.getSNR());
                Serial.println(F(" dB"));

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
                Serial.print(F("[SX1262] Ping echo: RX req seq "));
                Serial.print(seq);
                Serial.print(F(" RSSI "));
                Serial.print(radio.getRSSI());
                Serial.print(F(" dBm, SNR "));
                Serial.print(radio.getSNR());
                Serial.println(F(" dB"));
                fillPingPayload(this->PingVarible.txBuf, this->PingVarible.dataLength, kPingTypeRsp, seq, this->PingVarible.stampTimestampHeader);
                this->PingVarible.transmissionState = radio.startTransmit(this->PingVarible.txBuf, this->PingVarible.dataLength);
                this->PingVarible.transmitFlag = true;
            } else {
                if (this->PingVarible.state != RADIOLIB_ERR_NONE) {
                    Serial.print(F("[SX1262] Ping echo: RX error, code "));
                    Serial.println(this->PingVarible.state);
                } else {
                    Serial.println(F("[SX1262] Ping echo: ignored non-ping frame"));
                }
                this->PingVarible.state = radio.startReceive();
            }
        } else {
            if (this->PingVarible.transmissionState == RADIOLIB_ERR_NONE) {
                Serial.print(F("[SX1262] Ping echo: TX pong seq "));
                Serial.println(this->PingVarible.rxBuf[1]);
            } else {
                Serial.print(F("[SX1262] Ping echo: TX failed, code "));
                Serial.println(this->PingVarible.transmissionState);
            }
            this->PingVarible.transmitFlag = false;
            this->PingVarible.state = radio.startReceive();
            if (this->PingVarible.state != RADIOLIB_ERR_NONE) {
                Serial.print(F("[SX1262] Ping echo: startReceive failed, code "));
                Serial.println(this->PingVarible.state);
            }
        }
    #endif
}

void LapTimer::PingSetFlag(void){
    // we sent or received a packet, set the flag
    this->PingVarible.operationDone = true;
}