#ifndef LW_TIME_SYNC_H
#define LW_TIME_SYNC_H

#include <stddef.h>
#include <stdint.h>

class LwEndDevice;
class LwNetworkServer;
class LwPhy;

/**
 * Master↔ED time sync (Phase A):
 * GPIO multi-edge burst on pin 33, then FPort-3 SYNC_TIME with Master T0.
 * RF Phase B (SF5 arm/listen/pulse) was removed.
 */
namespace LwTimeSync {

constexpr uint8_t kFPort = 3;
constexpr uint8_t kCmdSyncTimeReq = 0x03;
constexpr uint8_t kCmdSyncTime = 0x04;
constexpr uint8_t kCmdSyncAck = 0x05;

void begin();
void poll();

/** Path delay calibration (µs) subtracted on ED when applying wired offset. */
void setPathDelayUs(uint32_t us);
uint32_t pathDelayUs();

/**
 * Master: attach soft-clock correction (µs/s × 1000) to next SYNC_TIME downlink (Mode 2).
 * Callers that receive a measured Δ(slave−master) slope from the host must pass −slope.
 */
void setPendingDrift1000(int32_t rate1000);
void clearPendingDrift();

/** Called from NS when LinkCheck uplink handled — may piggyback pending SYNC_TIME. */
void onMasterLinkCheckUplink(LwNetworkServer& ns, uint32_t devAddr);

/** Called from NS when FPort-3 uplink (SYNC_TIME_REQ). */
void onMasterSyncUplink(LwNetworkServer& ns, uint32_t devAddr, const uint8_t* payload, size_t len);

/** ED: handle FPort-3 downlink (SYNC_TIME). */
void onEdSyncDownlink(LwEndDevice& ed, const uint8_t* payload, size_t len);

/**
 * Slave USB: apply T0 from `sync time`. drift_rate_1000 is the correction already
 * stored by `sync drift pending` (apply as-is). Returns false if no burst is waiting.
 */
bool applySerialTime(uint64_t t0Us, bool hasDrift, int32_t driftRate1000);

/** Master poll helper: consume GPIO T0. */
void pollMaster(LwNetworkServer& ns, LwPhy& phy);

/** ED poll: consume GPIO burst; send SYNC_TIME_REQ. */
void pollEd(LwEndDevice& ed, LwPhy& phy);

} // namespace LwTimeSync

#endif
