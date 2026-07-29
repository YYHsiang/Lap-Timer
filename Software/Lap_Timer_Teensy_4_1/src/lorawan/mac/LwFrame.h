#ifndef LW_FRAME_H
#define LW_FRAME_H

#include "LwMacTypes.h"

#include <stddef.h>
#include <stdint.h>

/**
 * PHYPayload build/parse for LoRaWAN 1.0.3.
 * Ref: LoRaWAN TS001-1.0.3 §4 Message formats
 */
namespace LwFrame {

struct JoinRequest {
    uint8_t joinEui[8];
    uint8_t devEui[8];
    uint16_t devNonce;
};

struct JoinAcceptPlain {
    uint32_t joinNonce; // 24-bit
    uint32_t netId;     // 24-bit
    uint32_t devAddr;
    uint8_t dlSettings;
    uint8_t rxDelay;
    uint8_t cflist[16];
    bool hasCflist;
};

struct DataFrame {
    LwMac::MType mtype;
    uint32_t devAddr;
    uint8_t fCtrl;
    uint16_t fCnt16;
    uint8_t fOpts[LwMac::kFOptsMax];
    uint8_t fOptsLen;
    bool hasFPort;
    uint8_t fPort;
    uint8_t frmPayload[LwMac::kMaxFrmPayload];
    size_t frmPayloadLen;
};

/**
 * Build Join-request PHYPayload (23 bytes including MIC).
 * Ref: LoRaWAN TS001-1.0.3 §6.2.4 Join-request message
 * Ref: LoRaWAN TS001-1.0.3 §4.2.1 Message types (MHDR)
 */
LwMac::Status buildJoinRequest(const uint8_t appKey[16], const JoinRequest& jr, uint8_t* out, size_t cap,
                               size_t& outLen);

/**
 * Parse Join-request (validates length; MIC checked by caller with AppKey).
 * Ref: LoRaWAN TS001-1.0.3 §6.2.4 Join-request message
 */
LwMac::Status parseJoinRequest(const uint8_t* phy, size_t len, JoinRequest& out, const uint8_t*& mic);

/**
 * Build encrypted Join-accept PHYPayload.
 * Ref: LoRaWAN TS001-1.0.3 §6.2.5 Join-accept message
 */
LwMac::Status buildJoinAccept(const uint8_t appKey[16], const JoinAcceptPlain& ja, uint8_t* out, size_t cap,
                              size_t& outLen);

/**
 * Decrypt and parse Join-accept; verifies MIC.
 * Ref: LoRaWAN TS001-1.0.3 §6.2.5 Join-accept message
 */
LwMac::Status parseJoinAccept(const uint8_t appKey[16], uint8_t* phy /*mutable*/, size_t len, JoinAcceptPlain& out);

/**
 * Build data up/down PHYPayload (encrypt FRMPayload + MIC).
 * Ref: LoRaWAN TS001-1.0.3 §4.2 Data messages
 * Ref: LoRaWAN TS001-1.0.3 §4.3.1 Frame header (FHDR)
 * Ref: LoRaWAN TS001-1.0.3 §4.3.3 / §4.4 encryption and MIC
 */
LwMac::Status buildData(const uint8_t nwkSKey[16], const uint8_t appSKey[16], uint32_t fCnt32, DataFrame& frame,
                        uint8_t* out, size_t cap, size_t& outLen);

/**
 * Parse data frame, verify MIC, decrypt FRMPayload in place into frame.
 * Ref: LoRaWAN TS001-1.0.3 §4.2 / §4.3 / §4.4
 */
LwMac::Status parseData(const uint8_t nwkSKey[16], const uint8_t appSKey[16], uint32_t fCnt32Hint, const uint8_t* phy,
                        size_t len, DataFrame& out);

void writeU16Le(uint8_t* p, uint16_t v);
void writeU32Le(uint8_t* p, uint32_t v);
uint16_t readU16Le(const uint8_t* p);
uint32_t readU32Le(const uint8_t* p);
void writeU24Le(uint8_t* p, uint32_t v);
uint32_t readU24Le(const uint8_t* p);

} // namespace LwFrame

#endif
