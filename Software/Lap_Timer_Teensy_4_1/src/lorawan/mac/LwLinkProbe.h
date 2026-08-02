#ifndef LW_LINK_PROBE_H
#define LW_LINK_PROBE_H

#include <stddef.h>
#include <stdint.h>

class LwEndDevice;
class LwNetworkServer;
class LwPhy;

/**
 * Periodic LoRaWAN LinkCheck probe (replaces proprietary ping).
 * Ref: LoRaWAN TS001-1.0.3 §5.1 LinkCheckReq, LinkCheckAns
 *
 * FPort 2 app payload (8 bytes LE):
 *   seq u32 | lastDlRssi i8 | lastDlSnrX4 i8 | ansOk u8 | reserved u8
 */
namespace LwLinkProbe {

constexpr uint8_t kFPort = 2;
constexpr size_t kPayloadLen = 8;
constexpr int8_t kMetricNone = 0x7F;

struct Payload {
    uint32_t seq = 0;
    int8_t lastDlRssiDbm = kMetricNone;
    int8_t lastDlSnrX4 = kMetricNone;
    uint8_t ansOk = 0;
    uint8_t reserved = 0;
};

void encode(const Payload& p, uint8_t out[kPayloadLen]);
bool decode(const uint8_t* data, size_t len, Payload& out);

void resetSession();
void onJoined();
void onDownlinkMetrics(float rssiDbm, float snr, bool linkCheckAns, uint8_t margin);
/** True if a LinkCheckAns was received since last join/reset. */
bool lastLinkCheckAnsOk();

/** Slave: send probes on interval when joined. */
void pollSlave(LwEndDevice& ed);

/** Master: handle FPort-2 uplink and emit Serial event. */
void onMasterUplink(LwPhy& phy, uint32_t devAddr, const uint8_t* payload, size_t len, float gwRssi, float gwSnr,
                    uint8_t linkCheckMargin, const uint8_t* devEui);

} // namespace LwLinkProbe

#endif
