#include "LwPhy.h"

#include <math.h>

LwPhy::LwPhy()
    : module_(new Module(LwPhyConfig::kPinNss, LwPhyConfig::kPinDio1, LwPhyConfig::kPinNrst, LwPhyConfig::kPinBusy)),
      radio_(module_),
      ready_(false),
      syncPulseMode_(false),
      band_(LwRegion::Band::AS923),
      currentDr_(5),
      currentFreqHz_(923200000UL),
      txPowerDbm_(16) {}

void LwPhy::configureExternalRfSwitch_() {
    static const uint32_t rfswitch_pins[Module::RFSWITCH_MAX_PINS] = {
        LwPhyConfig::kPinRfSwitch, RADIOLIB_NC, RADIOLIB_NC, RADIOLIB_NC, RADIOLIB_NC
    };
    static const Module::RfSwitchMode_t rfswitch_table[] = {
        {Module::MODE_IDLE, {(uint32_t)HIGH, 0, 0, 0, 0}},
        {Module::MODE_RX, {(uint32_t)HIGH, 0, 0, 0, 0}},
        {Module::MODE_TX, {(uint32_t)HIGH, 0, 0, 0, 0}},
        END_OF_MODE_TABLE
    };
    radio_.setRfSwitchTable(rfswitch_pins, rfswitch_table);
    pinMode(LwPhyConfig::kPinRfSwitch, OUTPUT);
    digitalWrite(LwPhyConfig::kPinRfSwitch, HIGH);
}

void LwPhy::attach() {
    configureExternalRfSwitch_();
}

/**
 * Initialize SX1262 in LoRa mode with public LoRaWAN sync word.
 * Ref: LoRaWAN TS001-1.0.3 §6.1.1 Preamble length / Sync word (0x34)
 * Ref: LoRaWAN RP002-1.0.3 regional default channels / data rates
 */
int16_t LwPhy::begin(LwRegion::Band band, uint8_t dataRate, int8_t txPowerDbm) {
    band_ = band;
    currentDr_ = dataRate;
    txPowerDbm_ = txPowerDbm;

    LwRegion::Plan plan;
    LwRegion::getPlan(band_, plan);
    if (plan.uplinkCount == 0) {
        ready_ = false;
        return RADIOLIB_ERR_INVALID_FREQUENCY;
    }
    currentFreqHz_ = plan.uplink[0].freqHz;

    LwRegion::DataRate drParams;
    if (!LwRegion::dataRateParams(band_, currentDr_, drParams)) {
        ready_ = false;
        return RADIOLIB_ERR_INVALID_DATA_RATE;
    }

    int16_t state = radio_.begin(currentFreqHz_ / 1000000.0f, drParams.bwKhz, drParams.sf, 5, LwPhyConfig::kPublicSyncWord,
                                 txPowerDbm_, LwPhyConfig::kPreambleLength);
    if (state != RADIOLIB_ERR_NONE) {
        ready_ = false;
        return state;
    }
    // Explicit sync word and CRC on (LoRaWAN requires PHY CRC).
    // Ref: LoRaWAN TS001-1.0.3 §4 — LoRaWAN packets use LoRa CRC
    (void)radio_.setSyncWord(LwPhyConfig::kPublicSyncWord);
    (void)radio_.setCRC(2);
    (void)radio_.setCurrentLimit(140);
    ready_ = true;
    return RADIOLIB_ERR_NONE;
}

/**
 * Apply frequency and data-rate for the next TX/RX.
 * Ref: LoRaWAN RP002-1.0.3 data rates / channel frequencies
 */
int16_t LwPhy::configureChannel(uint32_t freqHz, uint8_t dataRate) {
    LwRegion::DataRate drParams;
    if (!LwRegion::dataRateParams(band_, dataRate, drParams)) {
        return RADIOLIB_ERR_INVALID_DATA_RATE;
    }
    int16_t state = radio_.setFrequency(freqHz / 1000000.0f);
    if (state != RADIOLIB_ERR_NONE) {
        return state;
    }
    state = radio_.setBandwidth(drParams.bwKhz);
    if (state != RADIOLIB_ERR_NONE) {
        return state;
    }
    state = radio_.setSpreadingFactor(drParams.sf);
    if (state != RADIOLIB_ERR_NONE) {
        return state;
    }
    currentFreqHz_ = freqHz;
    currentDr_ = dataRate;
    return RADIOLIB_ERR_NONE;
}

int16_t LwPhy::setTxPower(int8_t txPowerDbm) {
    if (!ready_) {
        return RADIOLIB_ERR_WRONG_MODEM;
    }
    int16_t state = radio_.setOutputPower(txPowerDbm);
    if (state == RADIOLIB_ERR_NONE) {
        txPowerDbm_ = txPowerDbm;
    }
    return state;
}

int16_t LwPhy::startTransmit(const uint8_t* data, size_t len) {
    if (!ready_ || data == nullptr || len == 0 || len > LwPhyConfig::kMaxPhyPayload) {
        return RADIOLIB_ERR_PACKET_TOO_LONG;
    }
    return radio_.startTransmit(const_cast<uint8_t*>(data), len);
}

uint32_t LwPhy::rxTimeoutRawFromMs_(uint16_t ms) {
    // SX1262 timeout unit is 15.625 us.
    return static_cast<uint32_t>((static_cast<float>(ms) * 1000.0f) / 15.625f);
}

/**
 * Start receive; timeoutMs == 0 means continuous RX (Master listen).
 * Ref: LoRaWAN TS001-1.0.3 §3.3.1 Class A receive windows
 */
int16_t LwPhy::startReceive(uint16_t timeoutMs) {
    if (!ready_) {
        return RADIOLIB_ERR_WRONG_MODEM;
    }
    if (timeoutMs == 0) {
        return radio_.startReceive();
    }
    return radio_.startReceive(rxTimeoutRawFromMs_(timeoutMs));
}

int16_t LwPhy::readPacket(uint8_t* buf, size_t capacity, size_t& outLen) {
    outLen = 0;
    if (buf == nullptr || capacity == 0) {
        return RADIOLIB_ERR_MEMORY_ALLOCATION_FAILED;
    }
    int16_t state = radio_.readData(buf, capacity);
    if (state != RADIOLIB_ERR_NONE) {
        return state;
    }
    outLen = radio_.getPacketLength();
    if (outLen > capacity) {
        outLen = capacity;
    }
    return RADIOLIB_ERR_NONE;
}

int16_t LwPhy::standby() {
    return radio_.standby();
}

int16_t LwPhy::probeSpi() {
    if (module_ == nullptr) {
        return RADIOLIB_ERR_CHIP_NOT_FOUND;
    }
    // Avoid protected SX126x::getStatus()/getMod(); use Module SPI directly.
    // verify=true uses SX126x::SPIparseStatus (0x00/0xFF -> CHIP_NOT_FOUND).
    uint8_t data = 0;
    return module_->SPIreadStream(RADIOLIB_SX126X_CMD_GET_STATUS, &data, 0);
}

void LwPhy::setDio1Action(void (*cb)(void)) {
    radio_.setDio1Action(cb);
}

void LwPhy::clearDio1Action() {
    radio_.clearDio1Action();
}

float LwPhy::getRssi() {
    return radio_.getRSSI();
}

float LwPhy::getSnr() {
    return radio_.getSNR();
}

/**
 * Estimate LoRa airtime in ms for symbol-count planning of RX windows.
 * Ref: LoRaWAN TS001-1.0.3 §3 Physical layer / Semtech LoRa modem design guide
 */
uint32_t LwPhy::estimateAirtimeMs_(size_t payloadLen, uint8_t sf, float bwKhz, bool implicitHeader) const {
    const float bw = bwKhz * 1000.0f;
    const float sfF = static_cast<float>(sf);
    const float tSym = powf(2.0f, sfF) / bw;
    const float tPreamble = (LwPhyConfig::kPreambleLength + 4.25f) * tSym;
    const bool lowDrOptimize = (sf >= 11);
    const float de = lowDrOptimize ? 1.0f : 0.0f;
    const float cr = 1.0f; // 4/5 → numerator 1 in Semtech formula (CR=1)
    const float ih = implicitHeader ? 1.0f : 0.0f;
    float payloadSymbNb =
        8.0f +
        fmaxf(ceilf((8.0f * static_cast<float>(payloadLen) - 4.0f * sfF + 28.0f + 16.0f - 20.0f * ih) /
                    (4.0f * (sfF - 2.0f * de))) *
                  (cr + 4.0f),
              0.0f);
    const float tPayload = payloadSymbNb * tSym;
    return static_cast<uint32_t>((tPreamble + tPayload) * 1000.0f + 0.5f);
}

uint32_t LwPhy::estimateAirtimeMs(size_t payloadLen, uint8_t dataRate) const {
    LwRegion::DataRate dr;
    if (!LwRegion::dataRateParams(band_, dataRate, dr)) {
        return 0;
    }
    return estimateAirtimeMs_(payloadLen, dr.sf, dr.bwKhz, false);
}

uint32_t LwPhy::estimateSyncPulseAirtimeMs(size_t payloadLen) const {
    return estimateAirtimeMs_(payloadLen, 5, 125.0f, true);
}

int16_t LwPhy::configureSyncPulse() {
    if (!ready_) {
        return RADIOLIB_ERR_WRONG_MODEM;
    }
    int16_t state = radio_.setFrequency(currentFreqHz_ / 1000000.0f);
    if (state != RADIOLIB_ERR_NONE) {
        return state;
    }
    state = radio_.setBandwidth(125.0f);
    if (state != RADIOLIB_ERR_NONE) {
        return state;
    }
    state = radio_.setSpreadingFactor(5);
    if (state != RADIOLIB_ERR_NONE) {
        return state;
    }
    state = radio_.implicitHeader(4);
    if (state != RADIOLIB_ERR_NONE) {
        return state;
    }
    state = radio_.setCRC(2);
    if (state != RADIOLIB_ERR_NONE) {
        return state;
    }
    syncPulseMode_ = true;
    return RADIOLIB_ERR_NONE;
}

int16_t LwPhy::restoreNormal(uint8_t dataRate) {
    (void)radio_.explicitHeader();
    syncPulseMode_ = false;
    return configureChannel(currentFreqHz_, dataRate);
}
