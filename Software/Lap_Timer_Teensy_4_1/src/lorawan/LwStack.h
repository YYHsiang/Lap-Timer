#ifndef LW_STACK_H
#define LW_STACK_H

#include "mac/LwEndDevice.h"
#include "mac/LwNetworkServer.h"
#include "phy/LwPhy.h"
#include "phy/LwRegion.h"

#include <stddef.h>
#include <stdint.h>

/**
 * Role facade: Master = GW+NS, Slave = Class A end-device.
 * Ref: LoRaWAN TS001-1.0.3 §3.3.1 Class A (end-device)
 * Ref: LoRaWAN TS001-1.0.3 §3 Network architecture (NS)
 */
class LwStack {
  public:
    static LwStack& instance();

    /**
     * Attach PHY, load regional plan / credentials from SettingsStore, begin role.
     * Ref: LoRaWAN TS001-1.0.3 §6.2 End-Device activation
     */
    bool begin();

    bool reinitRadio();
    bool isRadioReady() const;
    bool isBegun() const { return begun_; }
    /** Last RadioLib / PHY status from begin()/reinitRadio(). 0 = ok. */
    int16_t lastBeginCode() const { return lastBeginCode_; }

    void onRadioIrq();
    void poll();

    /**
     * Latch SPI/chip fault for LapTimer reinit; logs radio_spi_lost.
     * trigger: "watchdog" or "idle_ping".
     */
    void reportRadioFault(int16_t code, const char* trigger);

    /** If a fault was latched, clear it and return true (code out optional). */
    bool consumeRadioFault(int16_t* outCode = nullptr);

    /**
     * Slave: start OTAA join.
     * Ref: LoRaWAN TS001-1.0.3 §6.2.4 Join-request
     */
    LwMac::Status join();

    /**
     * Slave: ABP activate using settings keys.
     * Ref: LoRaWAN TS001-1.0.3 §6.2.3 ABP
     */
    LwMac::Status activateAbpFromSettings();

    /**
     * Slave: send uplink application payload.
     * Ref: LoRaWAN TS001-1.0.3 §4.2 Data messages
     */
    LwMac::Status uplink(const uint8_t* payload, size_t len, uint8_t fPort = 1, bool confirmed = false);

    /**
     * Master: queue downlink to DevAddr.
     * Ref: LoRaWAN TS001-1.0.3 §3.3.1 Class A
     */
    LwMac::Status queueDownlink(uint32_t devAddr, const uint8_t* payload, size_t len, uint8_t fPort = 1);

    LwPhy& phy() { return phy_; }
    LwEndDevice& endDevice() { return ed_; }
    LwNetworkServer& networkServer() { return ns_; }

    void applyCredentials();
    LwMac::Status provisionOtaaDevEui(const uint8_t devEui[8]);

  private:
    LwStack() = default;

    void applyCredentials_();
    void hexToBytes_(const char* hex, uint8_t* out, size_t outLen);
    void pollIdleSpiProbe_();

    LwPhy phy_;
    LwRegion::Plan plan_{};
    LwEndDevice ed_;
    LwNetworkServer ns_;
    bool begun_ = false;
    int16_t lastBeginCode_ = 0;

    bool radioFault_ = false;
    int16_t radioFaultCode_ = 0;
    uint32_t nextIdleSpiProbeMs_ = 0;

    static constexpr uint32_t kIdleSpiProbeIntervalMs = 10000;
};

#endif
