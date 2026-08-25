#ifndef LW_TIME_SYNC_H
#define LW_TIME_SYNC_H

#include <stddef.h>
#include <stdint.h>

class LwEndDevice;
class LwNetworkServer;
class LwPhy;

/**
 * Master↔ED time sync:
 * Phase A — GPIO multi-edge + SYNC_TIME with T0 only
 * Phase B — SF5 short proprietary pulse + deferred SYNC_TIME (T_master at TX-done)
 */
namespace LwTimeSync {

constexpr uint8_t kFPort = 3;
constexpr uint8_t kCmdSyncArm = 0x01;
constexpr uint8_t kCmdSyncArmed = 0x02;
constexpr uint8_t kCmdSyncTimeReq = 0x03;
constexpr uint8_t kCmdSyncTime = 0x04;
constexpr uint16_t kMagic = 0xA55A;
constexpr uint32_t kDefaultWindowMs = 60000;
constexpr uint32_t kDefaultListenDelayMs = 0;
constexpr size_t kMaxTracked = 16;
constexpr size_t kTriggerPhyLen = 4; // magic + sync_id

enum class Phase : uint8_t {
    Idle = 0,
    Arming,
    TriggerPending,
    Triggering,
};

void begin();
void poll();

/** DIO1 ISR hook: candidate micros() stamp when ED is SyncListening (or Master triggering). */
void onRadioIrqEdge();

/** True if ED is in continuous-RX sync listen (skip Class A / link probe TX). */
bool edSyncListening();

/** True while ED should skip Class A RX windows (confirm TX → continuous listen / AwaitTime uses Class A). */
bool edSuppressClassA();

/** Master is mid sync-trigger TX — freeze other downlinks. */
bool masterTriggerBusy();

/** Master should not send Class A DLs (trigger pending or in flight). */
bool masterFreezeDownlinks();

/** Master: start arming session (queue SYNC_ARM on next LinkCheck DLs). */
bool masterStartArm(uint32_t windowMs = kDefaultWindowMs, uint32_t listenDelayMs = kDefaultListenDelayMs,
                    uint32_t armDeadlineMs = 120000);

/** Master: cancel session. */
void masterCancel();

/** Master: force trigger now (even if not all armed). */
bool masterTriggerNow();

Phase masterPhase();
uint16_t syncId();

/** Path delay calibration (µs) subtracted on ED: offset = T_master - t_ed - pathDelay. */
void setPathDelayUs(uint32_t us);
uint32_t pathDelayUs();

/**
 * Master: attach soft-clock correction (µs/s × 1000) to next SYNC_TIME downlink (Mode 2).
 * Callers that receive a measured Δ(slave−master) slope from the host must pass −slope.
 */
void setPendingDrift1000(int32_t rate1000);
void clearPendingDrift();

/** Called from NS when LinkCheck uplink handled — may piggyback SYNC_ARM on pending DL. */
void onMasterLinkCheckUplink(LwNetworkServer& ns, uint32_t devAddr);

/** Called from NS when FPort-3 uplink (SYNC_ARMED / SYNC_TIME_REQ). */
void onMasterSyncUplink(LwNetworkServer& ns, uint32_t devAddr, const uint8_t* payload, size_t len);

/** ED: handle FPort-3 downlink (SYNC_ARM / SYNC_TIME). */
void onEdSyncDownlink(LwEndDevice& ed, const uint8_t* payload, size_t len);

/** ED: after confirm uplink TX done — enter continuous RX when scheduled. */
void onEdTxDone(LwEndDevice& ed);

/** ED: RX done while sync listening — validate short Proprietary trigger (stamp only). */
void onEdSyncRxDone(LwEndDevice& ed, LwPhy& phy);

/** Master: TX done while sending sync trigger — stamp T_master, restore DR. */
void onMasterTxDone(LwNetworkServer& ns, LwPhy& phy);

/** Master poll helper: fire trigger when all armed / deadline; consume GPIO T0. */
void pollMaster(LwNetworkServer& ns, LwPhy& phy);

/** ED poll: listen timeout, deferred enter listen, confirm / SYNC_TIME_REQ; consume GPIO burst. */
void pollEd(LwEndDevice& ed, LwPhy& phy);

/** Take ISR candidate (clears). Returns false if none. */
bool takeCandidateUs(uint32_t& outUs);

} // namespace LwTimeSync

#endif
