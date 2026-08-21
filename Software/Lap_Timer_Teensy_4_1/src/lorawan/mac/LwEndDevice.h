#ifndef LW_END_DEVICE_H
#define LW_END_DEVICE_H

#include "../phy/LwPhy.h"
#include "../phy/LwRegion.h"
#include "LwClassA.h"
#include "LwMacTypes.h"
#include "LwSession.h"

#include <stddef.h>
#include <stdint.h>

/**
 * LoRaWAN 1.0.3 Class A end-device (Slave role).
 * Ref: LoRaWAN TS001-1.0.3 §3.3.1 Class A
 * Ref: LoRaWAN TS001-1.0.3 §6.2 End-Device activation (OTAA / ABP)
 */
class LwEndDevice {
  public:
    enum class State : uint8_t {
        Idle = 0,
        JoiningTx,
        JoiningWindows,
        Ready,
        UplinkTx,
        UplinkWindows,
    };

    void begin(LwPhy* phy, const LwRegion::Plan& plan);

    /**
     * Configure root keys / EUIs for OTAA.
     * Ref: LoRaWAN TS001-1.0.3 §6.2.2 Over-the-Air Activation (OTAA)
     */
    void setOtaaIdentity(const uint8_t joinEui[8], const uint8_t devEui[8], const uint8_t appKey[16]);

    /**
     * Activate by personalization (ABP).
     * Ref: LoRaWAN TS001-1.0.3 §6.2.3 Activation by Personalization (ABP)
     */
    LwMac::Status activateAbp(uint32_t devAddr, const uint8_t nwkSKey[16], const uint8_t appSKey[16],
                              uint32_t fCntUp = 0, uint32_t fCntDown = 0);

    /**
     * Start OTAA Join-request transmission.
     * Ref: LoRaWAN TS001-1.0.3 §6.2.4 Join-request message
     */
    LwMac::Status startJoin();

    /**
     * Drop active session (keep JoinEUI / DevEUI / AppKey) for re-OTAA.
     * Ref: LoRaWAN TS001-1.0.3 §6.2.2 OTAA
     */
    void leaveNetwork();

    /**
     * Queue and send unconfirmed/confirmed uplink; opens Class A RX1/RX2 after TX.
     * Ref: LoRaWAN TS001-1.0.3 §4.2 Data messages
     * Ref: LoRaWAN TS001-1.0.3 §3.3.1 Class A
     */
    LwMac::Status sendUplink(const uint8_t* payload, size_t len, uint8_t fPort, bool confirmed);

    /**
     * Probe uplink: FPort 2 payload + LinkCheckReq in FOpts.
     * Ref: LoRaWAN TS001-1.0.3 §5.1 LinkCheckReq
     */
    LwMac::Status sendProbeUplink(const uint8_t* payload, size_t len);

    /**
     * Radio DIO1 / IRQ notification (TX done or RX done).
     */
    void onRadioIrq();

    /**
     * Cooperative poll from radio thread.
     */
    void poll();

    /** True while TX pending or RX window open (skip idle SPI probe). */
    bool isRadioBusy() const { return txPending_ || awaitingRx_; }

    bool isJoined() const { return session_.active; }
    State state() const { return state_; }
    LwSession& session() { return session_; }
    const LwSession& session() const { return session_; }

    /**
     * Last decrypted downlink application payload (FPort > 0).
     */
    size_t lastDownlink(uint8_t* out, size_t cap, uint8_t& fPort) const;

  private:
    LwMac::Status sendUplinkInternal_(const uint8_t* payload, size_t len, uint8_t fPort, bool confirmed,
                                      bool appendLinkCheck);
    void handleTxDone_();
    void handleRxDone_();
    void openCurrentWindow_();
    void processDownlinkPhy_(uint8_t* phy, size_t len);
    uint32_t uplinkFreq_();
    uint8_t resolvedUlChannel_() const;
    void syncUlChannelIndex_();
    void advanceUlChannelAfterTx_();
    void armTxWatchdog_(size_t phyLen, uint8_t dr);

    static constexpr uint32_t kTxWdtMarginMs = 200;

    LwPhy* phy_ = nullptr;
    LwRegion::Plan plan_{};
    LwSession session_{};
    LwClassA classA_{};
    State state_ = State::Idle;

    volatile bool irqFlag_ = false;
    bool txPending_ = false;
    bool awaitingRx_ = false;
    uint32_t txDeadlineMs_ = 0;

    uint8_t pendingMacAns_[LwMac::kFOptsMax]{};
    size_t pendingMacAnsLen_ = 0;

    uint8_t lastDl_[LwMac::kMaxFrmPayload]{};
    size_t lastDlLen_ = 0;
    uint8_t lastDlPort_ = 0;

    uint32_t lastUplinkFreq_ = 0;
    uint8_t lastUplinkDr_ = 0;
    LwClassA::WindowKind windowKind_ = LwClassA::WindowKind::Data;
};

#endif
