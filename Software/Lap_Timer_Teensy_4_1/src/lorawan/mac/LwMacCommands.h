#ifndef LW_MAC_COMMANDS_H
#define LW_MAC_COMMANDS_H

#include "LwMacTypes.h"
#include "LwSession.h"

#include <stddef.h>
#include <stdint.h>

/**
 * Minimal Class A MAC command codec / handlers (1.0.3).
 * Ref: LoRaWAN TS001-1.0.3 §5 MAC commands
 */
namespace LwMacCommands {

struct LinkCheckAnsInfo {
    bool present = false;
    uint8_t margin = 0;
    uint8_t gwCnt = 0;
};

/**
 * Process downlink MAC commands (FOpts or FPort=0 payload) on the end-device.
 * Answers are appended to ansOut (for next uplink FOpts).
 * Ref: LoRaWAN TS001-1.0.3 §5 MAC commands
 */
void processDownlinkCommands(LwSession& session, const uint8_t* cmds, size_t len, uint8_t* ansOut, size_t ansCap,
                             size_t& ansLen, LinkCheckAnsInfo* linkCheckOut = nullptr);

/**
 * Process uplink MAC commands on the network server; append answers to ansOut.
 * Ref: LoRaWAN TS001-1.0.3 §5 MAC commands
 */
void processUplinkCommands(LwSession& session, const uint8_t* cmds, size_t len, int8_t snr, uint8_t* ansOut,
                           size_t ansCap, size_t& ansLen);

/**
 * Append LinkCheckReq (CID 0x02) into FOpts buffer.
 * Ref: LoRaWAN TS001-1.0.3 §5.1 LinkCheckReq, LinkCheckAns
 */
bool appendLinkCheckReq(uint8_t* fOpts, size_t cap, size_t& len);

} // namespace LwMacCommands

#endif
