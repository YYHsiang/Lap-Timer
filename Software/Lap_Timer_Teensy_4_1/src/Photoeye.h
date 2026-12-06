#ifndef PHOTOEYE_H
#define PHOTOEYE_H

#include <stdint.h>

/**
 * Slave photoeye on Teensy A6 (pin 20): falling-edge IRQ with INPUT_PULLUP,
 * 300 ms debounce, compensated LapTimerClock stamp, confirmed FPort-1 uplink.
 * Up to 16 edges are held while the radio is not Ready and sent one at a time.
 * Master decodes FPort 1 in LwNetworkServer and emits USB `gate_edge`.
 */
namespace Photoeye {

constexpr uint8_t kPin = 20; // Teensy 4.1 A6
constexpr uint8_t kFPort = 1;
constexpr uint8_t kCmdGateEdge = 0x01;
/** cmd | ts_comp u64 | ts_raw u64 */
constexpr uint8_t kPayloadLen = 17;
constexpr uint32_t kDebounceUs = 300000; // 300 ms

void begin();
void poll();

/**
 * setEpochUs / applyOffsetUs / setDateTime replaced the wall-clock anchor pair.
 * Queued ISR stamps already copied the previous pair. The new pair is frozen
 * before interrupts are enabled, so the next gate uses the new wall clock.
 * No-op until begin().
 */
void onWallClockReplaced();

} // namespace Photoeye

#endif
