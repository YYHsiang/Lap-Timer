#ifndef LW_MAC_TYPES_H
#define LW_MAC_TYPES_H

#include <stddef.h>
#include <stdint.h>

/**
 * LoRaWAN MAC constants and message types (1.0.3).
 * Ref: LoRaWAN TS001-1.0.3 §4 Message formats
 * Ref: LoRaWAN TS001-1.0.3 §4.2.1 Message types (MHDR)
 */
namespace LwMac {

constexpr uint8_t kMajorR1 = 0x00;

enum class MType : uint8_t {
    JoinRequest = 0x00,
    JoinAccept = 0x01,
    UnconfirmedDataUp = 0x02,
    UnconfirmedDataDown = 0x03,
    ConfirmedDataUp = 0x04,
    ConfirmedDataDown = 0x05,
    Proprietary = 0x07,
};

constexpr uint8_t kDirUplink = 0x00;
constexpr uint8_t kDirDownlink = 0x01;

constexpr size_t kMicLen = 4;
constexpr size_t kJoinRequestLen = 23;
constexpr size_t kJoinAcceptMinLen = 17; // MHDR + 12 JA + MIC (no CFList)
constexpr size_t kJoinAcceptMaxLen = 33; // with CFList
constexpr size_t kDevEuiLen = 8;
constexpr size_t kJoinEuiLen = 8;
constexpr size_t kKeyLen = 16;
constexpr size_t kFOptsMax = 15;
constexpr size_t kMaxFrmPayload = 242;
constexpr size_t kMaxPhyPayload = 255;

constexpr uint8_t kFCtrlAdr = 0x80;
constexpr uint8_t kFCtrlAdrAckReq = 0x40;
constexpr uint8_t kFCtrlAck = 0x20;
constexpr uint8_t kFCtrlFPending = 0x10;
constexpr uint8_t kFCtrlFOptsLenMask = 0x0F;

constexpr uint8_t kFPortMacOnly = 0x00;

// MAC command CIDs — Ref: LoRaWAN TS001-1.0.3 §5 MAC commands
constexpr uint8_t kCidLinkCheck = 0x02;
constexpr uint8_t kCidLinkAdr = 0x03;
constexpr uint8_t kCidDutyCycle = 0x04;
constexpr uint8_t kCidRxParamSetup = 0x05;
constexpr uint8_t kCidDevStatus = 0x06;
constexpr uint8_t kCidNewChannel = 0x07;
constexpr uint8_t kCidRxTimingSetup = 0x08;
constexpr uint8_t kCidTxParamSetup = 0x09;

inline uint8_t mhdr(MType t) {
    return static_cast<uint8_t>((static_cast<uint8_t>(t) << 5) | kMajorR1);
}

inline MType mtypeOf(uint8_t mhdrByte) {
    return static_cast<MType>((mhdrByte >> 5) & 0x07);
}

inline bool isUplink(MType t) {
    return t == MType::JoinRequest || t == MType::UnconfirmedDataUp || t == MType::ConfirmedDataUp;
}

inline bool isDownlink(MType t) {
    return t == MType::JoinAccept || t == MType::UnconfirmedDataDown || t == MType::ConfirmedDataDown;
}

enum class Status : int8_t {
    Ok = 0,
    BadMic = -1,
    BadLength = -2,
    BadMtype = -3,
    NoSession = -4,
    Busy = -5,
    NoWindow = -6,
    CryptoFail = -7,
    UnknownDevice = -8,
    BufferFull = -9,
    NotJoined = -10,
    InvalidArg = -11,
};

} // namespace LwMac

#endif
