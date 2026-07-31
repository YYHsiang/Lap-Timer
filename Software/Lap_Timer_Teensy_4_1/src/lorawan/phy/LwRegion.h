#ifndef LW_REGION_H
#define LW_REGION_H

#include <stddef.h>
#include <stdint.h>

/**
 * Regional parameters (channels, RX2, delays, dwell).
 * Ref: LoRaWAN RP002-1.0.3 Regional Parameters
 * Ref: LoRaWAN TS001-1.0.3 §3.3.1 Receive windows (Class A timing defaults)
 */
namespace LwRegion {

enum class Band : uint8_t {
    AS923 = 0,
    EU868 = 1,
};

struct DataRate {
    uint8_t sf;   // spreading factor 7..12
    float bwKhz;  // 125 / 250
};

struct Channel {
    uint32_t freqHz;
    uint8_t minDr;
    uint8_t maxDr;
    bool enabled;
};

struct Plan {
    Band band;
    const char* name;
    Channel uplink[8];
    size_t uplinkCount;
    uint32_t rx2FreqHz;
    uint8_t rx2Dr;
    uint8_t defaultDr;
    int8_t maxEirpDbm;
    uint16_t receiveDelay1Ms;
    uint16_t receiveDelay2Ms;
    uint16_t joinAcceptDelay1Ms;
    uint16_t joinAcceptDelay2Ms;
    uint16_t dwellTimeMs; // 0 = no dwell limit
    bool uplinkDwellLimit;
};

/**
 * Resolve band id string ("AS923", "EU868"); default AS923.
 * Ref: LoRaWAN RP002-1.0.3 §2.7 AS923 / §2.2 EU868
 */
Band bandFromName(const char* name);

/**
 * Fill regional plan for the given band (defaults for private single-channel lab use).
 * Ref: LoRaWAN RP002-1.0.3 (AS923 / EU868 channel plans)
 * Ref: LoRaWAN TS001-1.0.3 §3.3.1 Class A receive windows (RECEIVE_DELAY1/2, JOIN_ACCEPT_DELAY1/2)
 */
void getPlan(Band band, Plan& out);

/**
 * Map LoRaWAN data-rate index to SF/BW for dynamic bands (AS923/EU868 style).
 * Ref: LoRaWAN RP002-1.0.3 §2.10.3 AS923 / §2.2.3 EU868 Data rates
 */
bool dataRateParams(Band band, uint8_t dr, DataRate& out);

/**
 * AS923/EU868 End-point Output Power encoding → EIRP dBm.
 * Ref: LoRaWAN RP002-1.0.3 §2.10.3 (EIRP = MaxEIRP − 2×TXPower)
 */
int8_t eirpDbmFromTxPower(int8_t maxEirpDbm, uint8_t txPower);

/**
 * RX1 data-rate given uplink DR and RX1DROffset.
 * Ref: LoRaWAN TS001-1.0.3 §5.8 RXParamSetupReq / RP002 RX1DROffset tables
 */
uint8_t rx1DataRate(Band band, uint8_t uplinkDr, uint8_t rx1DrOffset);

} // namespace LwRegion

#endif
