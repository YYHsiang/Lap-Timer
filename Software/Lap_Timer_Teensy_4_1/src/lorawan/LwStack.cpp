#include "LwStack.h"

#include "SettingsStore.h"
#include "SerialLog.h"
#include "mac/LwLinkProbe.h"
#include "mac/LwJoinRetry.h"
#include "mac/LwTimeSync.h"

#include <Arduino.h>
#include <string.h>

LwStack& LwStack::instance() {
    static LwStack s;
    return s;
}

void LwStack::hexToBytes_(const char* hex, uint8_t* out, size_t outLen) {
    memset(out, 0, outLen);
    if (hex == nullptr) {
        return;
    }
    auto nibble = [](char c) -> int {
        if (c >= '0' && c <= '9') {
            return c - '0';
        }
        if (c >= 'a' && c <= 'f') {
            return c - 'a' + 10;
        }
        if (c >= 'A' && c <= 'F') {
            return c - 'A' + 10;
        }
        return -1;
    };
    size_t hexLen = strlen(hex);
    size_t need = outLen * 2;
    if (hexLen < need) {
        // allow shorter; remaining stays zero
        need = hexLen - (hexLen % 2);
    } else {
        need = outLen * 2;
    }
    for (size_t i = 0; i + 1 < need && (i / 2) < outLen; i += 2) {
        int hi = nibble(hex[i]);
        int lo = nibble(hex[i + 1]);
        if (hi < 0 || lo < 0) {
            break;
        }
        out[i / 2] = static_cast<uint8_t>((hi << 4) | lo);
    }
}

void LwStack::applyCredentials_() {
    uint8_t joinEui[8];
    uint8_t devEui[8];
    uint8_t appKey[16];
    hexToBytes_(SettingsStore::joinEuiHex(), joinEui, 8);
    hexToBytes_(SettingsStore::uid64(), devEui, 8);
    hexToBytes_(SettingsStore::appKeyHex(), appKey, 16);

    ed_.setOtaaIdentity(joinEui, devEui, appKey);
    (void)ns_.provisionOtaa(joinEui, devEui, appKey);

    // Also provision ABP template if keys present (shared lab pair).
    if (SettingsStore::abpDevAddr() != 0) {
        uint8_t nwk[16];
        uint8_t apps[16];
        hexToBytes_(SettingsStore::nwkSKeyHex(), nwk, 16);
        hexToBytes_(SettingsStore::appSKeyHex(), apps, 16);
        if (SettingsStore::isSlave()) {
            (void)ed_.activateAbp(SettingsStore::abpDevAddr(), nwk, apps, SettingsStore::fCntUp(),
                                  SettingsStore::fCntDown());
        } else {
            (void)ns_.provisionAbp(joinEui, devEui, SettingsStore::abpDevAddr(), nwk, apps);
        }
    }
}

/**
 * Attach PHY and start Master GW+NS or Slave Class A ED.
 * Ref: LoRaWAN TS001-1.0.3 §3.3.1 Class A
 * Ref: LoRaWAN TS001-1.0.3 §6.2 End-Device activation
 */
bool LwStack::begin() {
    phy_.attach();
    LwRegion::Band band = LwRegion::bandFromName(SettingsStore::bandName());
    LwRegion::getPlan(band, plan_);
    uint8_t dr = SettingsStore::txDr();
    if (dr > 5) {
        dr = plan_.defaultDr;
    }
    int8_t eirp = LwRegion::eirpDbmFromTxPower(plan_.maxEirpDbm, SettingsStore::txPower());
    int16_t st = phy_.begin(band, dr, eirp);
    lastBeginCode_ = st;
    if (st != RADIOLIB_ERR_NONE) {
        begun_ = false;
        return false;
    }
    ed_.begin(&phy_, plan_);
    ns_.begin(&phy_, plan_);
    applyCredentials_();
    LwTimeSync::begin();
    if (SettingsStore::isMaster()) {
        ns_.startListening();
    }
    begun_ = true;
    SerialLog::eventMsg("lw_begin", SettingsStore::isMaster() ? "master_ns" : "slave_ed");
    SerialLog::eventMsg("lw_band", plan_.name);
    if (SettingsStore::isSlave()) {
        LwJoinRetry::resetTimer(ed_);
    }
    return true;
}

bool LwStack::reinitRadio() {
    radioFault_ = false;
    radioFaultCode_ = 0;
    nextIdleSpiProbeMs_ = millis() + kIdleSpiProbeIntervalMs;
    return begin();
}

bool LwStack::isRadioReady() const {
    return begun_ && phy_.isReady();
}

void LwStack::reportRadioFault(int16_t code, const char* trigger) {
    if (radioFault_) {
        return;
    }
    radioFault_ = true;
    radioFaultCode_ = code;
    SerialLog::eventRadioSpiLost(code, trigger);
}

bool LwStack::consumeRadioFault(int16_t* outCode) {
    if (!radioFault_) {
        return false;
    }
    if (outCode != nullptr) {
        *outCode = radioFaultCode_;
    }
    radioFault_ = false;
    radioFaultCode_ = 0;
    return true;
}

void LwStack::onRadioIrq() {
    if (SettingsStore::isMaster()) {
        ns_.onRadioIrq();
    } else {
        ed_.onRadioIrq();
    }
}

void LwStack::pollIdleSpiProbe_() {
    if (!begun_ || !phy_.isReady() || radioFault_) {
        return;
    }
    const bool busy = SettingsStore::isMaster() ? ns_.isRadioBusy() : ed_.isRadioBusy();
    if (busy) {
        return;
    }
    const uint32_t now = millis();
    if (nextIdleSpiProbeMs_ == 0) {
        nextIdleSpiProbeMs_ = now + kIdleSpiProbeIntervalMs;
        return;
    }
    if (static_cast<int32_t>(now - nextIdleSpiProbeMs_) < 0) {
        return;
    }
    nextIdleSpiProbeMs_ = now + kIdleSpiProbeIntervalMs;
    const int16_t st = phy_.probeSpi();
    if (st != RADIOLIB_ERR_NONE) {
        reportRadioFault(st, "idle_ping");
    }
}

void LwStack::poll() {
    if (!begun_) {
        return;
    }
    if (SettingsStore::isMaster()) {
        // Publish a finished burst's T0 before handling uplinks that ask for SYNC_TIME.
        LwTimeSync::pollMaster(ns_, phy_);
        ns_.poll();
    } else {
        ed_.poll();
        LwTimeSync::pollEd(ed_, phy_);
        LwJoinRetry::pollSlave(ed_);
        LwLinkProbe::pollSlave(ed_);
        if (ed_.isJoined()) {
            SettingsStore::setSessionCounters(ed_.session().fCntUp, ed_.session().fCntDown);
        }
    }
    pollIdleSpiProbe_();
}

/**
 * Slave OTAA join.
 * Ref: LoRaWAN TS001-1.0.3 §6.2.4 Join-request message
 */
LwMac::Status LwStack::join() {
    if (!SettingsStore::isSlave()) {
        return LwMac::Status::InvalidArg;
    }
    applyCredentials_();
    return ed_.startJoin();
}

/**
 * Slave ABP from settings.
 * Ref: LoRaWAN TS001-1.0.3 §6.2.3 ABP
 */
LwMac::Status LwStack::activateAbpFromSettings() {
    if (!SettingsStore::isSlave()) {
        return LwMac::Status::InvalidArg;
    }
    uint8_t nwk[16];
    uint8_t apps[16];
    hexToBytes_(SettingsStore::nwkSKeyHex(), nwk, 16);
    hexToBytes_(SettingsStore::appSKeyHex(), apps, 16);
    if (SettingsStore::abpDevAddr() == 0) {
        return LwMac::Status::InvalidArg;
    }
    return ed_.activateAbp(SettingsStore::abpDevAddr(), nwk, apps, SettingsStore::fCntUp(), SettingsStore::fCntDown());
}

/**
 * Slave uplink.
 * Ref: LoRaWAN TS001-1.0.3 §4.2 Data messages
 */
LwMac::Status LwStack::uplink(const uint8_t* payload, size_t len, uint8_t fPort, bool confirmed) {
    if (!SettingsStore::isSlave()) {
        return LwMac::Status::InvalidArg;
    }
    return ed_.sendUplink(payload, len, fPort, confirmed);
}

/**
 * Master queue downlink.
 * Ref: LoRaWAN TS001-1.0.3 §3.3.1 Class A
 */
LwMac::Status LwStack::queueDownlink(uint32_t devAddr, const uint8_t* payload, size_t len, uint8_t fPort) {
    if (!SettingsStore::isMaster()) {
        return LwMac::Status::InvalidArg;
    }
    return ns_.queueDownlink(devAddr, payload, len, fPort, false);
}

void LwStack::applyCredentials() {
    applyCredentials_();
}

LwMac::Status LwStack::provisionOtaaDevEui(const uint8_t devEui[8]) {
    if (!SettingsStore::isMaster()) {
        return LwMac::Status::InvalidArg;
    }
    uint8_t joinEui[8];
    uint8_t appKey[16];
    hexToBytes_(SettingsStore::joinEuiHex(), joinEui, 8);
    hexToBytes_(SettingsStore::appKeyHex(), appKey, 16);
    if (!ns_.provisionOtaa(joinEui, devEui, appKey)) {
        return LwMac::Status::Busy;
    }
    return LwMac::Status::Ok;
}
