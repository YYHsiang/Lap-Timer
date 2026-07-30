#include "LwMacCommands.h"

#include "../phy/LwRegion.h"

namespace LwMacCommands {

static bool appendBytes(uint8_t* out, size_t cap, size_t& len, const uint8_t* data, size_t n) {
    if (len + n > cap) {
        return false;
    }
    for (size_t i = 0; i < n; i++) {
        out[len++] = data[i];
    }
    return true;
}

/**
 * Process downlink MAC commands on the end-device.
 * Ref: LoRaWAN TS001-1.0.3 §5 MAC commands
 */
void processDownlinkCommands(LwSession& session, const uint8_t* cmds, size_t len, uint8_t* ansOut, size_t ansCap,
                             size_t& ansLen, LinkCheckAnsInfo* linkCheckOut) {
    ansLen = 0;
    if (linkCheckOut != nullptr) {
        linkCheckOut->present = false;
    }
    size_t i = 0;
    while (i < len) {
        uint8_t cid = cmds[i++];
        switch (cid) {
            case LwMac::kCidLinkCheck:
                // Ref: LoRaWAN TS001-1.0.3 §5.1 LinkCheckAns
                if (i + 2 <= len) {
                    if (linkCheckOut != nullptr) {
                        linkCheckOut->present = true;
                        linkCheckOut->margin = cmds[i];
                        linkCheckOut->gwCnt = cmds[i + 1];
                    }
                    i += 2;
                }
                break;
            case LwMac::kCidLinkAdr: {
                // Ref: LoRaWAN TS001-1.0.3 §5.2 LinkADRReq, LinkADRAns
                if (i + 4 > len) {
                    return;
                }
                uint8_t dataRateTxPower = cmds[i++];
                uint16_t chMask = static_cast<uint16_t>(cmds[i] | (cmds[i + 1] << 8));
                i += 2;
                uint8_t redundancy = cmds[i++];
                (void)chMask;
                (void)redundancy;
                uint8_t dr = (dataRateTxPower >> 4) & 0x0F;
                uint8_t txPow = dataRateTxPower & 0x0F;
                if (dr != 0x0F) {
                    session.txDr = dr;
                }
                if (txPow != 0x0F) {
                    session.txPowerDbm = static_cast<int8_t>(14 - 2 * txPow);
                }
                uint8_t ans[2] = {LwMac::kCidLinkAdr, 0x07}; // PowerACK|DataRateACK|ChannelMaskACK
                (void)appendBytes(ansOut, ansCap, ansLen, ans, 2);
                break;
            }
            case LwMac::kCidDutyCycle: {
                // Ref: LoRaWAN TS001-1.0.3 §5.3 DutyCycleReq, DutyCycleAns
                if (i >= len) {
                    return;
                }
                i++; // MaxDutyCycle value ignored for private lab stack
                uint8_t ans[1] = {LwMac::kCidDutyCycle};
                (void)appendBytes(ansOut, ansCap, ansLen, ans, 1);
                break;
            }
            case LwMac::kCidRxParamSetup: {
                // Ref: LoRaWAN TS001-1.0.3 §5.4 RXParamSetupReq, RXParamSetupAns
                if (i + 4 > len) {
                    return;
                }
                uint8_t dlSettings = cmds[i++];
                uint32_t freq = static_cast<uint32_t>(cmds[i]) | (static_cast<uint32_t>(cmds[i + 1]) << 8) |
                                (static_cast<uint32_t>(cmds[i + 2]) << 16);
                i += 3;
                session.rx1DrOffset = dlSettings & 0x07;
                session.rx2Dr = (dlSettings >> 4) & 0x0F;
                session.rx2FreqHz = freq * 100UL;
                uint8_t ans[2] = {LwMac::kCidRxParamSetup, 0x07};
                (void)appendBytes(ansOut, ansCap, ansLen, ans, 2);
                break;
            }
            case LwMac::kCidDevStatus: {
                // Ref: LoRaWAN TS001-1.0.3 §5.5 DevStatusReq, DevStatusAns
                uint8_t ans[3] = {LwMac::kCidDevStatus, 0xFF /*battery*/, 0x20 /*margin*/};
                (void)appendBytes(ansOut, ansCap, ansLen, ans, 3);
                break;
            }
            case LwMac::kCidNewChannel: {
                // Ref: LoRaWAN TS001-1.0.3 §5.6 NewChannelReq, NewChannelAns
                if (i + 5 > len) {
                    return;
                }
                i += 5;
                uint8_t ans[2] = {LwMac::kCidNewChannel, 0x03};
                (void)appendBytes(ansOut, ansCap, ansLen, ans, 2);
                break;
            }
            case LwMac::kCidRxTimingSetup: {
                // Ref: LoRaWAN TS001-1.0.3 §5.7 RXTimingSetupReq, RXTimingSetupAns
                if (i >= len) {
                    return;
                }
                uint8_t del = cmds[i++] & 0x0F;
                session.receiveDelay1Sec = (del == 0) ? 1 : del;
                uint8_t ans[1] = {LwMac::kCidRxTimingSetup};
                (void)appendBytes(ansOut, ansCap, ansLen, ans, 1);
                break;
            }
            case LwMac::kCidTxParamSetup: {
                // Ref: LoRaWAN TS001-1.0.3 §5.8 TxParamSetupReq, TxParamSetupAns (AS923 dwell)
                if (i >= len) {
                    return;
                }
                i++;
                uint8_t ans[1] = {LwMac::kCidTxParamSetup};
                (void)appendBytes(ansOut, ansCap, ansLen, ans, 1);
                break;
            }
            default:
                // Unknown CID: stop parsing to avoid desync.
                return;
        }
    }
}

/**
 * Process uplink MAC commands on the network server.
 * Ref: LoRaWAN TS001-1.0.3 §5 MAC commands
 */
void processUplinkCommands(LwSession& /*session*/, const uint8_t* cmds, size_t len, int8_t snr, uint8_t* ansOut,
                           size_t ansCap, size_t& ansLen) {
    ansLen = 0;
    size_t i = 0;
    while (i < len) {
        uint8_t cid = cmds[i++];
        switch (cid) {
            case LwMac::kCidLinkCheck: {
                // Ref: LoRaWAN TS001-1.0.3 §5.1 LinkCheckReq → LinkCheckAns
                int8_t margin = snr;
                if (margin < 0) {
                    margin = 0;
                }
                uint8_t ans[3] = {LwMac::kCidLinkCheck, static_cast<uint8_t>(margin), 1};
                (void)appendBytes(ansOut, ansCap, ansLen, ans, 3);
                break;
            }
            case LwMac::kCidDevStatus:
                // Ans is solicited by NS; uplink DevStatusAns handled elsewhere.
                if (i + 2 <= len) {
                    i += 2;
                }
                break;
            default:
                // Skip unknown by aborting
                return;
        }
    }
}

/**
 * Append LinkCheckReq.
 * Ref: LoRaWAN TS001-1.0.3 §5.1 LinkCheckReq, LinkCheckAns
 */
bool appendLinkCheckReq(uint8_t* fOpts, size_t cap, size_t& len) {
    uint8_t b[1] = {LwMac::kCidLinkCheck};
    return appendBytes(fOpts, cap, len, b, 1);
}

} // namespace LwMacCommands
