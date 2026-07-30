#ifndef LW_JOIN_RETRY_H
#define LW_JOIN_RETRY_H

#include <stdint.h>

class LwEndDevice;

/**
 * Periodic OTAA join when end-device is not joined.
 * Ref: LoRaWAN TS001-1.0.3 §6.2.4 Join-request message
 */
namespace LwJoinRetry {

void resetTimer();
void pollSlave(LwEndDevice& ed);

} // namespace LwJoinRetry

#endif
