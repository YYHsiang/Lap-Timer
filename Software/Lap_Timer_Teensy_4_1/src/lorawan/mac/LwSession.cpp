#include "LwSession.h"

#include "LwCrypto.h"

#include <string.h>

void LwSession::clear() {
    memset(this, 0, sizeof(*this));
    receiveDelay1Sec = 1;
    txDr = 5;
    txPowerDbm = 16;
    nbTrans = 1;
    channelIndex = 0;
    chMask = 0x0003; // AS923 defaults until plan applied
    band = LwRegion::Band::AS923;
}

/**
 * Load default RX2 / delays from regional plan.
 * Ref: LoRaWAN RP002-1.0.3 regional defaults
 * Ref: LoRaWAN TS001-1.0.3 §3.3.1 Class A receive windows
 */
void LwSession::setDefaultRxParams(const LwRegion::Plan& plan) {
    band = plan.band;
    rx2FreqHz = plan.rx2FreqHz;
    rx2Dr = plan.rx2Dr;
    rx1DrOffset = 0;
    receiveDelay1Sec = 1;
    txDr = plan.defaultDr;
    txPowerDbm = plan.maxEirpDbm;
    nbTrans = 1;
    initDefaultChMask(plan);
}

void LwSession::initDefaultChMask(const LwRegion::Plan& plan) {
    size_t n = plan.uplinkCount;
    if (n > 16) {
        n = 16;
    }
    if (n == 0) {
        chMask = 0;
        return;
    }
    chMask = static_cast<uint16_t>((1u << n) - 1u);
}

/**
 * Activate from Join-accept and derive NwkSKey/AppSKey.
 * Ref: LoRaWAN TS001-1.0.3 §6.2.5 Join-accept message
 * Ref: LoRaWAN TS001-1.0.3 §6.2.5 Session key derivation
 */
void LwSession::activateFromJoinAccept(uint16_t usedDevNonce, uint32_t jn, uint32_t nid, uint32_t destAddr,
                                       uint8_t dlSettings, uint8_t rxDelay) {
    joinNonce = jn;
    netId = nid;
    devAddr = destAddr;
    devNonce = usedDevNonce;
    rx1DrOffset = dlSettings & 0x07;
    rx2Dr = (dlSettings >> 4) & 0x0F;
    // Ref: LoRaWAN TS001-1.0.3 §5.7 RXTimingSetup — RxDelay 0 means 1s
    receiveDelay1Sec = (rxDelay == 0) ? 1 : rxDelay;
    LwCrypto::deriveSessionKey(0x01, appKey, joinNonce, netId, usedDevNonce, nwkSKey);
    LwCrypto::deriveSessionKey(0x02, appKey, joinNonce, netId, usedDevNonce, appSKey);
    fCntUp = 0;
    fCntDown = 0;
    // Keep / restore regional default channel mask until LinkADR.
    LwRegion::Plan p;
    LwRegion::getPlan(band, p);
    initDefaultChMask(p);
    active = true;
}

/**
 * Activate via ABP.
 * Ref: LoRaWAN TS001-1.0.3 §6.2.3 Activation by Personalization (ABP)
 */
void LwSession::activateAbp(uint32_t destAddr, const uint8_t nwk[16], const uint8_t app[16], uint32_t fCntUpStart,
                            uint32_t fCntDownStart) {
    devAddr = destAddr;
    memcpy(nwkSKey, nwk, 16);
    memcpy(appSKey, app, 16);
    fCntUp = fCntUpStart;
    fCntDown = fCntDownStart;
    LwRegion::Plan p;
    LwRegion::getPlan(band, p);
    initDefaultChMask(p);
    active = true;
}
