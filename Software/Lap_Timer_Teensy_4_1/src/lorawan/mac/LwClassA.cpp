#include "LwClassA.h"

/**
 * Reset Class A window state.
 * Ref: LoRaWAN TS001-1.0.3 §3.3.1 Class A
 */
void LwClassA::reset() {
    phase_ = Phase::Idle;
}

/**
 * Arm RX1/RX2 (or JoinAccept Delay1/Delay2) after uplink/JoinRequest TX done.
 * Ref: LoRaWAN TS001-1.0.3 §3.3.1 Class A receive windows
 * Ref: LoRaWAN TS001-1.0.3 §6.2.5 Join-accept — JOIN_ACCEPT_DELAY1/2
 * Ref: LoRaWAN RP002-1.0.3 RX1 frequency (same as uplink for AS923/EU868)
 */
void LwClassA::armAfterUplink(uint32_t txDoneMs, const LwSession& session, const LwRegion::Plan& plan,
                              uint32_t uplinkFreqHz, uint8_t uplinkDr, WindowKind kind) {
    kind_ = kind;
    txDoneMs_ = txDoneMs;
    rxTimeoutMs_ = 100;

    if (kind == WindowKind::JoinAccept) {
        rx1OpenMs_ = txDoneMs + plan.joinAcceptDelay1Ms;
        rx2OpenMs_ = txDoneMs + plan.joinAcceptDelay2Ms;
        // Join accept RX1 uses same channel/DR as Join Request.
        // Ref: LoRaWAN TS001-1.0.3 §3.3.1 / §6.2.5
        rx1FreqHz_ = uplinkFreqHz;
        rx1Dr_ = uplinkDr;
        rx2FreqHz_ = plan.rx2FreqHz;
        rx2Dr_ = plan.rx2Dr;
    } else {
        uint32_t delay1 = static_cast<uint32_t>(session.receiveDelay1Sec) * 1000UL;
        if (delay1 == 0) {
            delay1 = plan.receiveDelay1Ms;
        }
        rx1OpenMs_ = txDoneMs + delay1;
        rx2OpenMs_ = txDoneMs + delay1 + 1000UL; // RECEIVE_DELAY2 = RECEIVE_DELAY1 + 1s
        // Ref: LoRaWAN TS001-1.0.3 §3.3.1 — RX1 on uplink channel; RX2 fixed
        rx1FreqHz_ = uplinkFreqHz;
        rx1Dr_ = LwRegion::rx1DataRate(session.band, uplinkDr, session.rx1DrOffset);
        rx2FreqHz_ = session.rx2FreqHz ? session.rx2FreqHz : plan.rx2FreqHz;
        rx2Dr_ = session.rx2Dr;
    }
    phase_ = Phase::WaitRx1;
}

/**
 * Poll whether RX1 or RX2 should open.
 * Ref: LoRaWAN TS001-1.0.3 §3.3.1
 */
bool LwClassA::pollOpenWindow(uint32_t nowMs, WindowParams& params) {
    if (phase_ == Phase::WaitRx1 && static_cast<int32_t>(nowMs - rx1OpenMs_) >= 0) {
        params.freqHz = rx1FreqHz_;
        params.dataRate = rx1Dr_;
        params.timeoutMs = rxTimeoutMs_;
        phase_ = Phase::InRx1;
        return true;
    }
    if (phase_ == Phase::WaitRx2 && static_cast<int32_t>(nowMs - rx2OpenMs_) >= 0) {
        params.freqHz = rx2FreqHz_;
        params.dataRate = rx2Dr_;
        params.timeoutMs = rxTimeoutMs_;
        phase_ = Phase::InRx2;
        return true;
    }
    return false;
}

/**
 * Close current RX window; advance to RX2 or Done.
 * Ref: LoRaWAN TS001-1.0.3 §3.3.1 — if RX1 receives valid downlink, RX2 is not opened
 */
void LwClassA::onWindowClosed(bool gotPacket) {
    if (phase_ == Phase::InRx1) {
        if (gotPacket) {
            phase_ = Phase::Done;
        } else {
            phase_ = Phase::WaitRx2;
        }
        return;
    }
    if (phase_ == Phase::InRx2) {
        phase_ = Phase::Done;
    }
}
