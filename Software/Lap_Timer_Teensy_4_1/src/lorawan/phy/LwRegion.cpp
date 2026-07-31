#include "LwRegion.h"

#include <string.h>

namespace LwRegion {

Band bandFromName(const char* name) {
    if (name != nullptr) {
        if (strcmp(name, "EU868") == 0 || strcmp(name, "eu868") == 0) {
            return Band::EU868;
        }
    }
    return Band::AS923;
}

bool dataRateParams(Band /*band*/, uint8_t dr, DataRate& out) {
    // AS923 and EU868 share LoRa DR0..DR5 mapping for this stack.
    // Ref: LoRaWAN RP002-1.0.3 §2.10.3 AS923 / §2.2.3 EU868
    switch (dr) {
        case 0:
            out = {12, 125.0f};
            return true;
        case 1:
            out = {11, 125.0f};
            return true;
        case 2:
            out = {10, 125.0f};
            return true;
        case 3:
            out = {9, 125.0f};
            return true;
        case 4:
            out = {8, 125.0f};
            return true;
        case 5:
            out = {7, 125.0f};
            return true;
        case 6:
            out = {7, 250.0f};
            return true;
        default:
            return false;
    }
}

int8_t eirpDbmFromTxPower(int8_t maxEirpDbm, uint8_t txPower) {
    if (txPower > 7) {
        txPower = 7;
    }
    return static_cast<int8_t>(maxEirpDbm - static_cast<int8_t>(2 * txPower));
}

uint8_t rx1DataRate(Band /*band*/, uint8_t uplinkDr, uint8_t rx1DrOffset) {
    // Simplified: DR_rx1 = max(0, DR_uplink - offset) for dynamic European-style bands.
    // Ref: LoRaWAN RP002-1.0.3 RX1DROffset tables (AS923/EU868)
    if (rx1DrOffset > uplinkDr) {
        return 0;
    }
    return static_cast<uint8_t>(uplinkDr - rx1DrOffset);
}

void getPlan(Band band, Plan& out) {
    memset(&out, 0, sizeof(out));
    // Ref: LoRaWAN TS001-1.0.3 §3.3.1 Class A — default delays
    out.receiveDelay1Ms = 1000;
    out.receiveDelay2Ms = 2000;
    out.joinAcceptDelay1Ms = 5000;
    out.joinAcceptDelay2Ms = 6000;
    out.defaultDr = 5;
    out.maxEirpDbm = 16;

    if (band == Band::EU868) {
        // Ref: LoRaWAN RP002-1.0.3 §2.2 EU868
        out.band = Band::EU868;
        out.name = "EU868";
        out.uplinkCount = 3;
        out.uplink[0] = {868100000UL, 0, 5, true};
        out.uplink[1] = {868300000UL, 0, 5, true};
        out.uplink[2] = {868500000UL, 0, 5, true};
        out.rx2FreqHz = 869525000UL;
        out.rx2Dr = 0;
        out.dwellTimeMs = 0;
        out.uplinkDwellLimit = false;
        return;
    }

    // Default AS923 (Taiwan / APAC).
    // Ref: LoRaWAN RP002-1.0.3 §2.10 AS923
    out.band = Band::AS923;
    out.name = "AS923";
    out.uplinkCount = 2;
    out.uplink[0] = {923200000UL, 0, 5, true};
    out.uplink[1] = {923400000UL, 0, 5, true};
    out.rx2FreqHz = 923200000UL;
    out.rx2Dr = 2;
    out.dwellTimeMs = 400;
    out.uplinkDwellLimit = true;
}

} // namespace LwRegion
