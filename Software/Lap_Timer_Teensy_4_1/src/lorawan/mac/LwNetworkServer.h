#ifndef LW_NETWORK_SERVER_H
#define LW_NETWORK_SERVER_H

#include "../phy/LwPhy.h"
#include "../phy/LwRegion.h"
#include "LwMacTypes.h"
#include "LwSession.h"

#include <stddef.h>
#include <stdint.h>

/**
 * Private single-channel Gateway + Network Server (Master role).
 * Ref: LoRaWAN TS001-1.0.3 §3 Network architecture
 * Ref: LoRaWAN TS001-1.0.3 §6.2.5 Join-accept message
 * Ref: LoRaWAN TS001-1.0.3 §3.3.1 Class A downlink timing (RX1/RX2)
 *
 * Limitation: one SX1262 = half-duplex single channel (not a multi-SF concentrator).
 * Device slots are heap-allocated (linked list); scale limited by RAM / airtime, not a fixed table.
 */
class LwNetworkServer {
  public:
    struct DeviceSlot {
        DeviceSlot* next = nullptr;
        bool used = false;
        uint8_t joinEui[8]{};
        uint8_t devEui[8]{};
        uint8_t appKey[16]{};
        LwSession session{};

        bool hasPendingDl = false;
        uint8_t pendingPort = 1;
        uint8_t pendingPayload[64]{};
        size_t pendingLen = 0;
        bool pendingConfirmed = false;
        uint8_t pendingFOpts[LwMac::kFOptsMax]{};
        uint8_t pendingFOptsLen = 0;

        bool needLinkAdr = false;

        bool joinPending = false;
        uint32_t joinRxDoneMs = 0;
        uint32_t joinUplinkFreq = 0;
        uint8_t joinUplinkDr = 0;
        uint8_t jaPhy[33]{};
        size_t jaPhyLen = 0;
        uint8_t jaAttempt = 0; // 0 → DELAY1, 1 → DELAY2

        /** Per-device Class A downlink arm (single-radio: TX one at a time). */
        bool dlArmed = false;
        uint32_t dlUplinkDoneMs = 0;
        uint32_t dlUplinkFreq = 0;
        uint8_t dlUplinkDr = 0;
        uint8_t dlWindow = 0; // 0 → RX1, 1 → RX2
    };

    void begin(LwPhy* phy, const LwRegion::Plan& plan);

    /**
     * Register an OTAA device (AppKey / EUIs known to NS).
     * Ref: LoRaWAN TS001-1.0.3 §6.2.2 OTAA
     */
    bool provisionOtaa(const uint8_t joinEui[8], const uint8_t devEui[8], const uint8_t appKey[16]);

    /**
     * Provision ABP device session on NS.
     * Ref: LoRaWAN TS001-1.0.3 §6.2.3 ABP
     */
    bool provisionAbp(const uint8_t joinEui[8], const uint8_t devEui[8], uint32_t devAddr, const uint8_t nwkSKey[16],
                      const uint8_t appSKey[16]);

    /**
     * Queue application downlink for a joined DevAddr (next Class A RX1/RX2).
     * Ref: LoRaWAN TS001-1.0.3 §3.3.1 Class A
     */
    LwMac::Status queueDownlink(uint32_t devAddr, const uint8_t* payload, size_t len, uint8_t fPort, bool confirmed);

    /** Drop queued FPort-3 SYNC_TIME so a new GPIO burst cannot deliver the previous T0. */
    void dropPendingSyncTime();

    void onRadioIrq();
    void poll();

    /** True while TX pending (skip idle SPI probe). */
    bool isRadioBusy() const { return txPending_; }

    size_t lastUplink(uint8_t* out, size_t cap, uint8_t& fPort, uint32_t& devAddr) const;

    /** Start continuous single-channel listen (Master only). */
    void startListening();
    bool isListening() const { return listening_; }
    /** True after at least one uplink was received this boot. */
    bool hasSeenUplink() const { return lastUlLen_ > 0; }

    /** Mark TX pending for external Proprietary sync TX (IRQ / soft WDT). */
    void markExternalTxPending(uint32_t deadlineMs);

    /** Mark all joined devices to receive LinkADR on next Class A downlink. */
    void requestLinkAdrAll();

  private:
    DeviceSlot* findByDevEui_(const uint8_t devEui[8]);
    DeviceSlot* findByDevAddr_(uint32_t addr);
    DeviceSlot* allocSlot_();
    void clearDevices_();
    void clearPendingDl_(DeviceSlot& s);
    bool joinAcceptBlocksDl_(uint32_t now) const;
    DeviceSlot* nextDueDownlink_(uint32_t now);
    void startListen_();
    void handleRx_();
    void handleTxDone_();
    void handleJoinRequest_(const uint8_t* phy, size_t len, uint32_t freq, uint8_t dr);
    void handleDataUp_(const uint8_t* phy, size_t len, float snr);
    void pollJoinAcceptTx_();
    void pollDownlinkTx_();
    uint32_t nextDevAddr_();
    uint8_t operatingChannelIndex_() const;
    uint32_t operatingFreqHz_() const;
    void queueLinkAdrReq_(DeviceSlot& s);
    void appendPendingFOpts_(DeviceSlot& s, const uint8_t* data, size_t len);
    void armTxWatchdog_(size_t phyLen, uint8_t dr);

    static constexpr uint32_t kTxWdtMarginMs = 200;
    static constexpr int32_t kJoinAcceptLateMs = 150;
    static constexpr int32_t kDlRx1LateMs = 150;
    static constexpr int32_t kJoinAcceptBlockLeadMs = 50;

    LwPhy* phy_ = nullptr;
    LwRegion::Plan plan_{};
    DeviceSlot* devicesHead_ = nullptr;
    volatile bool irqFlag_ = false;
    bool listening_ = false;
    bool txPending_ = false;
    uint32_t txDeadlineMs_ = 0;

    uint32_t nextAddr_ = 0x26000001UL;
    uint32_t nextJoinNonce_ = 1;

    uint8_t lastUl_[LwMac::kMaxFrmPayload]{};
    size_t lastUlLen_ = 0;
    uint8_t lastUlPort_ = 0;
    uint32_t lastUlAddr_ = 0;
};

#endif
