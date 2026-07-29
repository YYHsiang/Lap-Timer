#include "LwFrame.h"

#include "LwCrypto.h"

#include <string.h>

namespace LwFrame {

void writeU16Le(uint8_t* p, uint16_t v) {
    p[0] = static_cast<uint8_t>(v & 0xFF);
    p[1] = static_cast<uint8_t>((v >> 8) & 0xFF);
}

void writeU32Le(uint8_t* p, uint32_t v) {
    p[0] = static_cast<uint8_t>(v & 0xFF);
    p[1] = static_cast<uint8_t>((v >> 8) & 0xFF);
    p[2] = static_cast<uint8_t>((v >> 16) & 0xFF);
    p[3] = static_cast<uint8_t>((v >> 24) & 0xFF);
}

uint16_t readU16Le(const uint8_t* p) {
    return static_cast<uint16_t>(p[0] | (static_cast<uint16_t>(p[1]) << 8));
}

uint32_t readU32Le(const uint8_t* p) {
    return static_cast<uint32_t>(p[0]) | (static_cast<uint32_t>(p[1]) << 8) | (static_cast<uint32_t>(p[2]) << 16) |
           (static_cast<uint32_t>(p[3]) << 24);
}

void writeU24Le(uint8_t* p, uint32_t v) {
    p[0] = static_cast<uint8_t>(v & 0xFF);
    p[1] = static_cast<uint8_t>((v >> 8) & 0xFF);
    p[2] = static_cast<uint8_t>((v >> 16) & 0xFF);
}

uint32_t readU24Le(const uint8_t* p) {
    return static_cast<uint32_t>(p[0]) | (static_cast<uint32_t>(p[1]) << 8) | (static_cast<uint32_t>(p[2]) << 16);
}

/**
 * Build Join-request PHYPayload.
 * Ref: LoRaWAN TS001-1.0.3 §6.2.4 Join-request message
 * Ref: LoRaWAN TS001-1.0.3 §4.2.1 Message types (MHDR)
 */
LwMac::Status buildJoinRequest(const uint8_t appKey[16], const JoinRequest& jr, uint8_t* out, size_t cap,
                               size_t& outLen) {
    outLen = 0;
    if (out == nullptr || cap < LwMac::kJoinRequestLen) {
        return LwMac::Status::BadLength;
    }
    out[0] = LwMac::mhdr(LwMac::MType::JoinRequest);
    memcpy(out + 1, jr.joinEui, 8);
    memcpy(out + 9, jr.devEui, 8);
    writeU16Le(out + 17, jr.devNonce);
    uint8_t mic[4];
    LwCrypto::computeJoinRequestMic(appKey, out, 19, mic);
    memcpy(out + 19, mic, 4);
    outLen = LwMac::kJoinRequestLen;
    return LwMac::Status::Ok;
}

/**
 * Parse Join-request fields (MIC not verified here).
 * Ref: LoRaWAN TS001-1.0.3 §6.2.4 Join-request message
 */
LwMac::Status parseJoinRequest(const uint8_t* phy, size_t len, JoinRequest& out, const uint8_t*& mic) {
    if (phy == nullptr || len != LwMac::kJoinRequestLen) {
        return LwMac::Status::BadLength;
    }
    if (LwMac::mtypeOf(phy[0]) != LwMac::MType::JoinRequest) {
        return LwMac::Status::BadMtype;
    }
    memcpy(out.joinEui, phy + 1, 8);
    memcpy(out.devEui, phy + 9, 8);
    out.devNonce = readU16Le(phy + 17);
    mic = phy + 19;
    return LwMac::Status::Ok;
}

/**
 * Build encrypted Join-accept PHYPayload.
 * Ref: LoRaWAN TS001-1.0.3 §6.2.5 Join-accept message
 */
LwMac::Status buildJoinAccept(const uint8_t appKey[16], const JoinAcceptPlain& ja, uint8_t* out, size_t cap,
                              size_t& outLen) {
    outLen = 0;
    size_t plainLen = 1 + 3 + 3 + 4 + 1 + 1 + (ja.hasCflist ? 16 : 0); // MHDR + fields
    size_t total = plainLen + LwMac::kMicLen;
    if (out == nullptr || cap < total) {
        return LwMac::Status::BadLength;
    }
    out[0] = LwMac::mhdr(LwMac::MType::JoinAccept);
    writeU24Le(out + 1, ja.joinNonce);
    writeU24Le(out + 4, ja.netId);
    writeU32Le(out + 7, ja.devAddr);
    out[11] = ja.dlSettings;
    out[12] = ja.rxDelay;
    if (ja.hasCflist) {
        memcpy(out + 13, ja.cflist, 16);
    }
    uint8_t mic[4];
    LwCrypto::computeJoinAcceptMic(appKey, out, plainLen, mic);
    memcpy(out + plainLen, mic, 4);
    // Encrypt JoinNonce..MIC (everything after MHDR).
    LwCrypto::encryptJoinAccept(appKey, out + 1, total - 1);
    outLen = total;
    return LwMac::Status::Ok;
}

/**
 * Decrypt and parse Join-accept; verifies MIC.
 * Ref: LoRaWAN TS001-1.0.3 §6.2.5 Join-accept message
 */
LwMac::Status parseJoinAccept(const uint8_t appKey[16], uint8_t* phy, size_t len, JoinAcceptPlain& out) {
    if (phy == nullptr || (len != 17 && len != 33)) {
        return LwMac::Status::BadLength;
    }
    if (LwMac::mtypeOf(phy[0]) != LwMac::MType::JoinAccept) {
        return LwMac::Status::BadMtype;
    }
    LwCrypto::decryptJoinAccept(appKey, phy + 1, len - 1);
    size_t plainLen = len - LwMac::kMicLen;
    uint8_t expect[4];
    LwCrypto::computeJoinAcceptMic(appKey, phy, plainLen, expect);
    if (memcmp(expect, phy + plainLen, 4) != 0) {
        return LwMac::Status::BadMic;
    }
    out.joinNonce = readU24Le(phy + 1);
    out.netId = readU24Le(phy + 4);
    out.devAddr = readU32Le(phy + 7);
    out.dlSettings = phy[11];
    out.rxDelay = phy[12];
    out.hasCflist = (len == 33);
    if (out.hasCflist) {
        memcpy(out.cflist, phy + 13, 16);
    }
    return LwMac::Status::Ok;
}

/**
 * Build data PHYPayload.
 * Ref: LoRaWAN TS001-1.0.3 §4.2 Data messages
 * Ref: LoRaWAN TS001-1.0.3 §4.3.1 Frame header (FHDR)
 * Ref: LoRaWAN TS001-1.0.3 §4.3.3 / §4.4
 */
LwMac::Status buildData(const uint8_t nwkSKey[16], const uint8_t appSKey[16], uint32_t fCnt32, DataFrame& frame,
                        uint8_t* out, size_t cap, size_t& outLen) {
    outLen = 0;
    if (frame.fOptsLen > LwMac::kFOptsMax) {
        return LwMac::Status::InvalidArg;
    }
    const bool uplink = LwMac::isUplink(frame.mtype);
    if (!uplink && !LwMac::isDownlink(frame.mtype)) {
        return LwMac::Status::BadMtype;
    }
    if (frame.mtype == LwMac::MType::JoinRequest || frame.mtype == LwMac::MType::JoinAccept) {
        return LwMac::Status::BadMtype;
    }

    size_t fhdrLen = 7 + frame.fOptsLen;
    size_t body = 1 + fhdrLen + (frame.hasFPort ? 1 : 0) + frame.frmPayloadLen;
    if (cap < body + LwMac::kMicLen) {
        return LwMac::Status::BadLength;
    }

    out[0] = LwMac::mhdr(frame.mtype);
    writeU32Le(out + 1, frame.devAddr);
    uint8_t fCtrl = static_cast<uint8_t>((frame.fCtrl & ~LwMac::kFCtrlFOptsLenMask) | (frame.fOptsLen & 0x0F));
    out[5] = fCtrl;
    writeU16Le(out + 6, static_cast<uint16_t>(fCnt32 & 0xFFFF));
    if (frame.fOptsLen > 0) {
        memcpy(out + 8, frame.fOpts, frame.fOptsLen);
    }
    size_t pos = 8 + frame.fOptsLen;
    if (frame.hasFPort) {
        out[pos++] = frame.fPort;
    }
    if (frame.frmPayloadLen > 0) {
        memcpy(out + pos, frame.frmPayload, frame.frmPayloadLen);
        // Ref: LoRaWAN TS001-1.0.3 §4.3.2 Port field (FPort)
        if (frame.hasFPort) {
            const uint8_t* key = (frame.fPort == 0) ? nwkSKey : appSKey;
            LwCrypto::cryptFrmPayload(key, uplink ? LwMac::kDirUplink : LwMac::kDirDownlink, frame.devAddr, fCnt32,
                                      out + pos, frame.frmPayloadLen);
        }
        pos += frame.frmPayloadLen;
    }
    uint8_t mic[4];
    LwCrypto::computeDataMic(nwkSKey, uplink ? LwMac::kDirUplink : LwMac::kDirDownlink, frame.devAddr, fCnt32, out, pos,
                             mic);
    memcpy(out + pos, mic, 4);
    outLen = pos + 4;
    return LwMac::Status::Ok;
}

/**
 * Parse data frame, verify MIC, decrypt FRMPayload.
 * Ref: LoRaWAN TS001-1.0.3 §4.2 / §4.3 / §4.4
 */
LwMac::Status parseData(const uint8_t nwkSKey[16], const uint8_t appSKey[16], uint32_t fCnt32Hint, const uint8_t* phy,
                        size_t len, DataFrame& out) {
    memset(&out, 0, sizeof(out));
    if (phy == nullptr || len < 12) {
        return LwMac::Status::BadLength;
    }
    out.mtype = LwMac::mtypeOf(phy[0]);
    if (out.mtype != LwMac::MType::UnconfirmedDataUp && out.mtype != LwMac::MType::UnconfirmedDataDown &&
        out.mtype != LwMac::MType::ConfirmedDataUp && out.mtype != LwMac::MType::ConfirmedDataDown) {
        return LwMac::Status::BadMtype;
    }
    const bool uplink = LwMac::isUplink(out.mtype);
    out.devAddr = readU32Le(phy + 1);
    out.fCtrl = phy[5];
    out.fOptsLen = out.fCtrl & LwMac::kFCtrlFOptsLenMask;
    out.fCnt16 = readU16Le(phy + 6);
    if (8 + out.fOptsLen + LwMac::kMicLen > len) {
        return LwMac::Status::BadLength;
    }
    if (out.fOptsLen > 0) {
        memcpy(out.fOpts, phy + 8, out.fOptsLen);
    }
    size_t pos = 8 + out.fOptsLen;
    size_t micPos = len - LwMac::kMicLen;
    if (pos < micPos) {
        out.hasFPort = true;
        out.fPort = phy[pos++];
        out.frmPayloadLen = micPos - pos;
        if (out.frmPayloadLen > LwMac::kMaxFrmPayload) {
            return LwMac::Status::BadLength;
        }
        memcpy(out.frmPayload, phy + pos, out.frmPayloadLen);
    } else {
        out.hasFPort = false;
        out.frmPayloadLen = 0;
    }

    // Reconstruct 32-bit FCnt from hint (same high bits) + frame FCnt16.
    // Ref: LoRaWAN TS001-1.0.3 §4.3.1.5 Frame counter (FCnt)
    uint32_t fCnt32 = (fCnt32Hint & 0xFFFF0000u) | out.fCnt16;
    if (out.fCnt16 < (fCnt32Hint & 0xFFFF) && (fCnt32Hint & 0xFFFF) > 0xF000) {
        // simple wrap heuristic unused for lab stack; keep hint high word
    }

    uint8_t expect[4];
    LwCrypto::computeDataMic(nwkSKey, uplink ? LwMac::kDirUplink : LwMac::kDirDownlink, out.devAddr, fCnt32, phy, micPos,
                             expect);
    if (memcmp(expect, phy + micPos, 4) != 0) {
        return LwMac::Status::BadMic;
    }

    if (out.hasFPort && out.frmPayloadLen > 0) {
        const uint8_t* key = (out.fPort == 0) ? nwkSKey : appSKey;
        LwCrypto::cryptFrmPayload(key, uplink ? LwMac::kDirUplink : LwMac::kDirDownlink, out.devAddr, fCnt32,
                                  out.frmPayload, out.frmPayloadLen);
    }
    return LwMac::Status::Ok;
}

} // namespace LwFrame
