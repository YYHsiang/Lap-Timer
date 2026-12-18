#ifndef SYNC_GPIO_LAB_H
#define SYNC_GPIO_LAB_H

#include <stdint.h>

/**
 * Wired GPIO lab (pin 33).
 * Burst: 8 pulses → 16 R+F edges @ 10 ms (Phase A sync).
 * A slave listens from begin() and re-arms after each burst, timeout, or test edge.
 * Test: single falling edge; Serial log only (no SYNC_TIME piggyback).
 */
namespace SyncGpioLab {

constexpr uint8_t kPin = 33;
constexpr uint8_t kPulses = 8;
constexpr uint8_t kEdgeCount = 16; // 8 pulses × rising+falling
constexpr uint32_t kGapUs = 10000;
constexpr uint32_t kBurstTimeoutMs = 500;
constexpr uint32_t kEarlyAbortGapMs = 30; // 3× gap
constexpr uint32_t kTestEdgeTimeoutMs = 3000; // test: no edge after arm (one-button arm+fire ~200 ms)

void begin();
void poll();

/** Slave / Master: arm for Phase A multi-edge burst. */
void arm();

/** Slave / Master: arm for single-edge test (Serial metrology only). */
void armTest();

/** Disarm interrupt / stop timer / ignore edges. */
void disarm();

/** Master: start non-blocking 8-pulse train (IntervalTimer). */
bool fireMaster();

/** Master: one falling edge; stamp + Serial log; does not complete Phase A burst. */
bool fireMasterOnce();

bool isArmed();
bool isBurstRunning();
bool isTestMode();

/** Slave or Master: true once after a completed 16-edge burst (cleared by take*). */
bool burstCompletePending();

/**
 * Master: consume completed burst T0 (wall epoch µs of edge 0). Returns false if none.
 * Also copies raw micros stamps if outStamps != nullptr (16 entries).
 */
bool takeMasterBurst(uint64_t& t0EpochUs, uint32_t* outStampsUs);

/**
 * Slave: consume completed burst. outStampsUs = raw micros; outEpochUs = wall epoch at each
 * edge (arm-anchor converted). Either pointer may be null. Returns false if none.
 */
bool takeSlaveBurst(uint32_t* outStampsUs, uint8_t& outCount, uint64_t* outEpochUs = nullptr);

uint8_t edgesCaptured();

} // namespace SyncGpioLab

#endif
