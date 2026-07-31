#ifndef LW_JOIN_RETRY_H
#define LW_JOIN_RETRY_H

#include <stdint.h>

class LwEndDevice;

/**
 * Auto OTAA join when end-device is not joined (gated by SettingsStore::autoJoin).
 * Scheduling: LoRaWAN Ch.7 random per-device delay + airtime caps.
 * Ref: LoRaWAN TS001-1.0.3 §6.2.4 Join-request message
 * Ref: LoRaWAN TS001-1.0.3 Chapter 7 Retransmissions back-off
 */
namespace LwJoinRetry {

void resetTimer(LwEndDevice& ed);
void pollSlave(LwEndDevice& ed);
void onJoinTxStarted(uint32_t airtimeMs);
void onJoinAttemptFailed(LwEndDevice& ed);

} // namespace LwJoinRetry

#endif
