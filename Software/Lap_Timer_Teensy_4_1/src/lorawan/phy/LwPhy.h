#ifndef LW_PHY_H
#define LW_PHY_H

#include "LwPhyConfig.h"
#include "LwRegion.h"

#include <RadioLib.h>
#include <stddef.h>
#include <stdint.h>

/**
 * Physical-layer radio front-end for LoRaWAN over SX1262 (RadioLib).
 * Ref: LoRaWAN TS001-1.0.3 §3 Physical layer
 * Ref: LoRaWAN TS001-1.0.3 §6.1 LoRaWAN options affecting the physical layer
 */
class LwPhy {
  public:
    LwPhy();

    /**
     * Bind radio module pins and RF switch; call begin() to reset the chip.
     * Ref: LoRaWAN TS001-1.0.3 §3 Physical layer
     */
    void attach();

    /**
     * Initialize SX1262 in LoRa mode with public LoRaWAN sync word.
     * Ref: LoRaWAN TS001-1.0.3 §6.1.1 Preamble length / Sync word (0x34)
     */
    int16_t begin(LwRegion::Band band, uint8_t dataRate, int8_t txPowerDbm = 16);

    bool isReady() const { return ready_; }
    SX1262& radio() { return radio_; }

    /**
     * Apply frequency and data-rate for the next TX/RX.
     * Ref: LoRaWAN RP002-1.0.3 data rates / channel frequencies
     */
    int16_t configureChannel(uint32_t freqHz, uint8_t dataRate);

    /** Apply conducted TX power for the next uplink (dBm). */
    int16_t setTxPower(int8_t txPowerDbm);

    /**
     * Start asynchronous transmit of a PHYPayload.
     * Ref: LoRaWAN TS001-1.0.3 §4 Message formats (PHYPayload on air)
     */
    int16_t startTransmit(const uint8_t* data, size_t len);

    /**
     * Start receive; timeoutMs == 0 means continuous RX (Master listen).
     * Ref: LoRaWAN TS001-1.0.3 §3.3.1 Class A receive windows
     */
    int16_t startReceive(uint16_t timeoutMs);

    int16_t readPacket(uint8_t* buf, size_t capacity, size_t& outLen);
    int16_t standby();

    /**
     * Lightweight SPI presence check (GetStatus). Does not reset the chip.
     * Returns RADIOLIB_ERR_CHIP_NOT_FOUND if status is 0x00/0xFF.
     */
    int16_t probeSpi();

    void setDio1Action(void (*cb)(void));
    void clearDio1Action();

    float getRssi();
    float getSnr();

    /**
     * Estimate LoRa airtime in ms for symbol-count planning of RX windows.
     * Ref: LoRaWAN TS001-1.0.3 §3 Physical layer / Semtech LoRa airtime formula
     */
    uint32_t estimateAirtimeMs(size_t payloadLen, uint8_t dataRate) const;

    /**
     * Proprietary sync pulse only: SF5 / 125 kHz / implicit header (4 B) / CRC on.
     * Keeps current frequency. Call restoreNormal() after the pulse.
     */
    int16_t configureSyncPulse();

    /** Restore explicit header + regional DR after configureSyncPulse(). */
    int16_t restoreNormal(uint8_t dataRate);

    /** Airtime estimate for sync pulse (SF5 / 125 kHz / implicit). */
    uint32_t estimateSyncPulseAirtimeMs(size_t payloadLen) const;

    bool syncPulseMode() const { return syncPulseMode_; }

    LwRegion::Band band() const { return band_; }
    uint8_t currentDr() const { return currentDr_; }
    uint32_t currentFreqHz() const { return currentFreqHz_; }

  private:
    void configureExternalRfSwitch_();
    static uint32_t rxTimeoutRawFromMs_(uint16_t ms);
    uint32_t estimateAirtimeMs_(size_t payloadLen, uint8_t sf, float bwKhz, bool implicitHeader) const;

    Module* module_;
    SX1262 radio_;
    bool ready_;
    bool syncPulseMode_;
    LwRegion::Band band_;
    uint8_t currentDr_;
    uint32_t currentFreqHz_;
    int8_t txPowerDbm_;
};

#endif
