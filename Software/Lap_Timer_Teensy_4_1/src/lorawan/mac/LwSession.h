#ifndef LW_SESSION_H
#define LW_SESSION_H

#include "../phy/LwRegion.h"
#include "LwMacTypes.h"

#include <stdint.h>

/**
 * LoRaWAN session and identity state (1.0.3).
 * Ref: LoRaWAN TS001-1.0.3 §6.2 End-Device activation
 * Ref: LoRaWAN TS001-1.0.3 §4.3.1.5 Frame counter (FCnt)
 */
struct LwSession {
    bool active;

    uint8_t joinEui[8];
    uint8_t devEui[8];
    uint8_t appKey[16];

    uint32_t devAddr;
    uint8_t nwkSKey[16];
    uint8_t appSKey[16];

    uint16_t devNonce;
    uint32_t joinNonce;
    uint32_t netId;

    uint32_t fCntUp;
    uint32_t fCntDown;

    uint8_t rx1DrOffset;
    uint8_t rx2Dr;
    uint32_t rx2FreqHz;
    uint8_t receiveDelay1Sec; // RxTiming — seconds for RECEIVE_DELAY1
    uint8_t txDr;
    int8_t txPowerDbm;
    uint8_t nbTrans; // LinkADR NbTrans; 1 = single TX
    uint8_t channelIndex;
    uint16_t chMask; // bit i → plan.uplink[i] enabled (LinkADR / defaults)

    LwRegion::Band band;

    void clear();
    void setDefaultRxParams(const LwRegion::Plan& plan);
    /** Default ChMask for band (AS923: Ch0+Ch1 = 0x0003). */
    void initDefaultChMask(const LwRegion::Plan& plan);

    /**
     * Apply Join-accept fields into session and derive keys.
     * Ref: LoRaWAN TS001-1.0.3 §6.2.5 Join-accept message
     */
    void activateFromJoinAccept(uint16_t usedDevNonce, uint32_t joinNonce, uint32_t netId, uint32_t destAddr,
                                uint8_t dlSettings, uint8_t rxDelay);

    /**
     * Activate via ABP (pre-shared DevAddr + session keys).
     * Ref: LoRaWAN TS001-1.0.3 §6.2.3 Activation by Personalization (ABP)
     */
    void activateAbp(uint32_t destAddr, const uint8_t nwk[16], const uint8_t app[16], uint32_t fCntUpStart,
                     uint32_t fCntDownStart);
};

#endif
