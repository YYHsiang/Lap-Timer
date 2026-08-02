#ifndef LW_CLASS_A_H
#define LW_CLASS_A_H

#include "../phy/LwRegion.h"
#include "LwSession.h"

#include <stdint.h>

/**
 * Class A receive-window timing state machine.
 * Ref: LoRaWAN TS001-1.0.3 §3.3.1 Class A — two short receive windows after uplink
 * Ref: LoRaWAN TS001-1.0.3 §3.3.1 JOIN_ACCEPT_DELAY1 / JOIN_ACCEPT_DELAY2
 */
class LwClassA {
  public:
    enum class Phase : uint8_t {
        Idle = 0,
        WaitRx1,
        InRx1,
        WaitRx2,
        InRx2,
        Done,
    };

    enum class WindowKind : uint8_t {
        Data = 0,
        JoinAccept = 1,
    };

    struct WindowParams {
        uint32_t freqHz;
        uint8_t dataRate;
        uint16_t timeoutMs;
    };

    /**
     * Arm Class A windows relative to uplink TX-done epoch (millis).
     * Ref: LoRaWAN TS001-1.0.3 §3.3.1 Receive windows (Class A)
     */
    void armAfterUplink(uint32_t txDoneMs, const LwSession& session, const LwRegion::Plan& plan, uint32_t uplinkFreqHz,
                        uint8_t uplinkDr, WindowKind kind);

    /**
     * Poll timing; returns true when an RX window should be opened now (fills params).
     * Ref: LoRaWAN TS001-1.0.3 §3.3.1
     */
    bool pollOpenWindow(uint32_t nowMs, WindowParams& params);

    /**
     * Mark current RX window closed (timeout or packet).
     * Ref: LoRaWAN TS001-1.0.3 §3.3.1
     */
    void onWindowClosed(bool gotPacket);

    Phase phase() const { return phase_; }
    bool isBusy() const { return phase_ != Phase::Idle && phase_ != Phase::Done; }
    void reset();

    /**
     * Soft WDT deadline (millis): end of RX2 listen + margin.
     * Tracks RECEIVE_DELAY / JOIN_ACCEPT_DELAY via rx2OpenMs_ from armAfterUplink.
     */
    uint32_t hardDeadlineMs() const { return rx2OpenMs_ + static_cast<uint32_t>(rxTimeoutMs_) + kRxWdtMarginMs; }

    static constexpr uint32_t kRxWdtMarginMs = 100;

  private:
    Phase phase_ = Phase::Idle;
    WindowKind kind_ = WindowKind::Data;
    uint32_t txDoneMs_ = 0;
    uint32_t rx1OpenMs_ = 0;
    uint32_t rx2OpenMs_ = 0;
    uint32_t rx1FreqHz_ = 0;
    uint32_t rx2FreqHz_ = 0;
    uint8_t rx1Dr_ = 0;
    uint8_t rx2Dr_ = 0;
    uint16_t rxTimeoutMs_ = 100;
};

#endif
