#ifndef PHOTOEYE_H
#define PHOTOEYE_H

#include <stdint.h>

/**
 * Slave photoeye on Teensy A6 (pin 20): falling-edge IRQ with INPUT_PULLUP,
 * ~10 ms debounce, compensated LapTimerClock stamp, confirmed FPort-1 uplink.
 * Master decodes FPort 1 in LwNetworkServer and emits USB `gate_edge`.
 */
namespace Photoeye {

constexpr uint8_t kPin = 20; // Teensy 4.1 A6
constexpr uint8_t kFPort = 1;
constexpr uint8_t kCmdGateEdge = 0x01;
constexpr uint8_t kGateStartFinish = 0;
/** cmd | gateId | ts_comp u64 | ts_raw u64 */
constexpr uint8_t kPayloadLen = 18;
constexpr uint32_t kDebounceUs = 10000; // 10 ms

void begin();
void poll();

/**
 * setEpochUs / applyOffsetUs / setDateTime replaced the wall-clock anchor pair.
 * A latched ISR stamp is taken with the previous pair, the new pair is frozen
 * before interrupts are enabled, then that stamp is emitted. No-op until begin().
 */
void onWallClockReplaced();

} // namespace Photoeye

#endif
