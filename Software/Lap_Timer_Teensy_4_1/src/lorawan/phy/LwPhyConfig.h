#ifndef LW_PHY_CONFIG_H
#define LW_PHY_CONFIG_H

#include <Arduino.h>
#include <stdint.h>

/**
 * SX1262 pin map and LoRaWAN PHY constants for this hardware.
 * Ref: LoRaWAN TS001-1.0.3 §3 Physical layer (LoRaWAN uses LoRa modulation)
 * Ref: LoRaWAN TS001-1.0.3 §6.1.1 Preamble length and Sync word (sync word 0x34 for public network)
 */
namespace LwPhyConfig {

// Module(NSS, DIO1, NRST, BUSY) — matches LapTimer init Module(10, A2, A1, A3).
constexpr uint32_t kPinNss = 10;
constexpr uint32_t kPinDio1 = A2;
constexpr uint32_t kPinNrst = A1;
constexpr uint32_t kPinBusy = A3;
constexpr uint32_t kPinRfSwitch = A0;

constexpr uint8_t kPublicSyncWord = 0x34;
constexpr uint16_t kPreambleLength = 8;

constexpr size_t kMaxPhyPayload = 255;

} // namespace LwPhyConfig

#endif
