#include "LwEndDevice.h"

#include "LwCrypto.h"
#include "LwFrame.h"
#include "LwJoinRetry.h"
#include "LwLinkProbe.h"
#include "LwMacCommands.h"
#include "LwTimeSync.h"
#include "SerialLog.h"
#include "SettingsStore.h"
#include "../LwStack.h"

#include <Arduino.h>
#include <string.h>

void LwEndDevice::begin(LwPhy* phy, const LwRegion::Plan& plan) {
    phy_ = phy;
    plan_ = plan;
    session_.clear();
    session_.setDefaultRxParams(plan_);
    session_.txDr = SettingsStore::txDr();
    if (session_.txDr > 5) {
        session_.txDr = plan_.defaultDr;
    }
    session_.txPowerDbm = LwRegion::eirpDbmFromTxPower(plan_.maxEirpDbm, SettingsStore::txPower());
    session_.nbTrans = SettingsStore::nbTrans();
    if (session_.nbTrans < 1) {
        session_.nbTrans = 1;
    }
    syncUlChannelIndex_();
    state_ = State::Idle;
    classA_.reset();
}

bool LwEndDevice::isRadioBusy() const {
    return txPending_ || awaitingRx_ || LwTimeSync::edSyncListening();
}

/**
 * Configure OTAA identity (JoinEUI, DevEUI, AppKey).
 * Ref: LoRaWAN TS001-1.0.3 §6.2.2 Over-the-Air Activation (OTAA)
 */
void LwEndDevice::setOtaaIdentity(const uint8_t joinEui[8], const uint8_t devEui[8], const uint8_t appKey[16]) {
    memcpy(session_.joinEui, joinEui, 8);
    memcpy(session_.devEui, devEui, 8);
    memcpy(session_.appKey, appKey, 16);
}

/**
 * ABP activation.
 * Ref: LoRaWAN TS001-1.0.3 §6.2.3 Activation by Personalization (ABP)
 */
LwMac::Status LwEndDevice::activateAbp(uint32_t devAddr, const uint8_t nwkSKey[16], const uint8_t appSKey[16],
                                       uint32_t fCntUp, uint32_t fCntDown) {
    session_.band = plan_.band;
    session_.activateAbp(devAddr, nwkSKey, appSKey, fCntUp, fCntDown);
    session_.initDefaultChMask(plan_);
    session_.rx2FreqHz = plan_.rx2FreqHz;
    syncUlChannelIndex_();
    state_ = State::Ready;
    (void)SettingsStore::setSessionAndSave(session_.devAddr, session_.nwkSKey, session_.appSKey, session_.fCntUp,
                                           session_.fCntDown);
    LwLinkProbe::onJoined();
    return LwMac::Status::Ok;
}

void LwEndDevice::leaveNetwork() {
    uint8_t joinEui[8];
    uint8_t devEui[8];
    uint8_t appKey[16];
    memcpy(joinEui, session_.joinEui, 8);
    memcpy(devEui, session_.devEui, 8);
    memcpy(appKey, session_.appKey, 16);

    session_.clear();
    session_.setDefaultRxParams(plan_);
    memcpy(session_.joinEui, joinEui, 8);
    memcpy(session_.devEui, devEui, 8);
    memcpy(session_.appKey, appKey, 16);
    session_.txDr = SettingsStore::txDr();
    if (session_.txDr > 5) {
        session_.txDr = plan_.defaultDr;
    }
    session_.txPowerDbm = LwRegion::eirpDbmFromTxPower(plan_.maxEirpDbm, SettingsStore::txPower());
    session_.nbTrans = SettingsStore::nbTrans();
    if (session_.nbTrans < 1) {
        session_.nbTrans = 1;
    }
    syncUlChannelIndex_();

    state_ = State::Idle;
    classA_.reset();
    txPending_ = false;
    awaitingRx_ = false;
    txDeadlineMs_ = 0;
    pendingMacAnsLen_ = 0;
    lastDlLen_ = 0;
    lastDlPort_ = 0;
}

uint8_t LwEndDevice::resolvedUlChannel_() const {
    if (plan_.uplinkCount == 0) {
        return 0;
    }
    // Lab seed: prefer SettingsStore::ulChannel if that bit is enabled in chMask.
    uint8_t seed = static_cast<uint8_t>(SettingsStore::ulChannel() % plan_.uplinkCount);
    if (session_.chMask & (1u << seed)) {
        return seed;
    }
    for (uint8_t i = 0; i < plan_.uplinkCount && i < 16; i++) {
        if (session_.chMask & (1u << i)) {
            return i;
        }
    }
    return 0;
}

void LwEndDevice::syncUlChannelIndex_() {
    session_.channelIndex = resolvedUlChannel_();
}

void LwEndDevice::advanceUlChannelAfterTx_() {
    if (plan_.uplinkCount == 0) {
        return;
    }
    // Count enabled channels in chMask.
    uint8_t enabled = 0;
    uint8_t onlyIdx = 0;
    for (uint8_t i = 0; i < plan_.uplinkCount && i < 16; i++) {
        if (session_.chMask & (1u << i)) {
            enabled++;
            onlyIdx = i;
        }
    }
    if (enabled == 1) {
        session_.channelIndex = onlyIdx;
        return;
    }
    // Multiple defaults before LinkADR: stay on lab seed (ul_channel) for single-radio Join.
    // When NS listens on multiple freqs later, rotate among enabled bits here.
    syncUlChannelIndex_();
}

void LwEndDevice::armTxWatchdog_(size_t phyLen, uint8_t dr) {
    const uint32_t air = phy_->estimateAirtimeMs(phyLen, dr);
    txDeadlineMs_ = millis() + air + kTxWdtMarginMs;
}

uint32_t LwEndDevice::uplinkFreq_() {
    if (plan_.uplinkCount == 0) {
        return 0;
    }
    // Ensure current index is still enabled (e.g. after LinkADR).
    if ((session_.chMask & (1u << (session_.channelIndex % plan_.uplinkCount))) == 0) {
        syncUlChannelIndex_();
    }
    size_t idx = session_.channelIndex % plan_.uplinkCount;
    return plan_.uplink[idx].freqHz;
}

/**
 * Start OTAA Join-request.
 * Ref: LoRaWAN TS001-1.0.3 §6.2.4 Join-request message
 * Ref: LoRaWAN TS001-1.0.3 §6.2.2 OTAA
 */
LwMac::Status LwEndDevice::startJoin() {
    if (phy_ == nullptr || !phy_->isReady()) {
        return LwMac::Status::Busy;
    }
    if (state_ == State::JoiningTx || state_ == State::JoiningWindows || state_ == State::UplinkTx ||
        state_ == State::UplinkWindows) {
        return LwMac::Status::Busy;
    }

    session_.devNonce++;
    LwFrame::JoinRequest jr;
    memcpy(jr.joinEui, session_.joinEui, 8);
    memcpy(jr.devEui, session_.devEui, 8);
    jr.devNonce = session_.devNonce;

    uint8_t phy[LwMac::kJoinRequestLen];
    size_t len = 0;
    LwMac::Status st = LwFrame::buildJoinRequest(session_.appKey, jr, phy, sizeof(phy), len);
    if (st != LwMac::Status::Ok) {
        return st;
    }

    lastUplinkFreq_ = uplinkFreq_();
    lastUplinkDr_ = session_.txDr;
    (void)phy_->standby();
    (void)phy_->configureChannel(lastUplinkFreq_, lastUplinkDr_);
    (void)phy_->setTxPower(session_.txPowerDbm);
    int16_t r = phy_->startTransmit(phy, len);
    if (r != RADIOLIB_ERR_NONE) {
        return LwMac::Status::Busy;
    }
    LwJoinRetry::onJoinTxStarted(phy_->estimateAirtimeMs(len, lastUplinkDr_));
    armTxWatchdog_(len, lastUplinkDr_);
    txPending_ = true;
    windowKind_ = LwClassA::WindowKind::JoinAccept;
    state_ = State::JoiningTx;
    advanceUlChannelAfterTx_();
    return LwMac::Status::Ok;
}

/**
 * Send Class A data uplink.
 * Ref: LoRaWAN TS001-1.0.3 §4.2 Data messages
 * Ref: LoRaWAN TS001-1.0.3 §3.3.1 Class A
 */
LwMac::Status LwEndDevice::sendUplink(const uint8_t* payload, size_t len, uint8_t fPort, bool confirmed) {
    return sendUplinkInternal_(payload, len, fPort, confirmed, false);
}

/**
 * Probe uplink with LinkCheckReq.
 * Ref: LoRaWAN TS001-1.0.3 §5.1 LinkCheckReq
 */
LwMac::Status LwEndDevice::sendProbeUplink(const uint8_t* payload, size_t len) {
    return sendUplinkInternal_(payload, len, LwLinkProbe::kFPort, false, true);
}

LwMac::Status LwEndDevice::sendUplinkInternal_(const uint8_t* payload, size_t len, uint8_t fPort, bool confirmed,
                                               bool appendLinkCheck) {
    if (!session_.active) {
        return LwMac::Status::NotJoined;
    }
    if (phy_ == nullptr || !phy_->isReady()) {
        return LwMac::Status::Busy;
    }
    if (state_ != State::Ready && state_ != State::Idle) {
        return LwMac::Status::Busy;
    }
    if (len > LwMac::kMaxFrmPayload) {
        return LwMac::Status::BadLength;
    }

    LwFrame::DataFrame frame{};
    frame.mtype = confirmed ? LwMac::MType::ConfirmedDataUp : LwMac::MType::UnconfirmedDataUp;
    frame.devAddr = session_.devAddr;
    frame.fCtrl = 0;
    frame.fOptsLen = 0;
    if (pendingMacAnsLen_ > 0) {
        size_t n = pendingMacAnsLen_;
        if (n > LwMac::kFOptsMax) {
            n = LwMac::kFOptsMax;
        }
        memcpy(frame.fOpts, pendingMacAns_, n);
        frame.fOptsLen = static_cast<uint8_t>(n);
        pendingMacAnsLen_ = 0;
    }
    if (appendLinkCheck) {
        size_t optsLen = frame.fOptsLen;
        if (!LwMacCommands::appendLinkCheckReq(frame.fOpts, LwMac::kFOptsMax, optsLen)) {
            return LwMac::Status::BufferFull;
        }
        frame.fOptsLen = static_cast<uint8_t>(optsLen);
    }
    frame.hasFPort = true;
    frame.fPort = fPort;
    frame.frmPayloadLen = len;
    if (len > 0 && payload != nullptr) {
        memcpy(frame.frmPayload, payload, len);
    }

    uint8_t phyBuf[LwMac::kMaxPhyPayload];
    size_t phyLen = 0;
    LwMac::Status st =
        LwFrame::buildData(session_.nwkSKey, session_.appSKey, session_.fCntUp, frame, phyBuf, sizeof(phyBuf), phyLen);
    if (st != LwMac::Status::Ok) {
        return st;
    }

    lastUplinkFreq_ = uplinkFreq_();
    lastUplinkDr_ = session_.txDr;
    (void)phy_->standby();
    (void)phy_->configureChannel(lastUplinkFreq_, lastUplinkDr_);
    (void)phy_->setTxPower(session_.txPowerDbm);
    int16_t r = phy_->startTransmit(phyBuf, phyLen);
    if (r != RADIOLIB_ERR_NONE) {
        return LwMac::Status::Busy;
    }
    armTxWatchdog_(phyLen, lastUplinkDr_);
    txPending_ = true;
    windowKind_ = LwClassA::WindowKind::Data;
    state_ = State::UplinkTx;
    // FCntUp increments on each uplink transmission.
    // Ref: LoRaWAN TS001-1.0.3 §4.3.1.5 Frame counter (FCnt)
    session_.fCntUp++;
    advanceUlChannelAfterTx_();
    return LwMac::Status::Ok;
}

void LwEndDevice::onRadioIrq() {
    LwTimeSync::onRadioIrqEdge();
    irqFlag_ = true;
}

void LwEndDevice::handleTxDone_() {
    txPending_ = false;
    if (LwTimeSync::edSuppressClassA()) {
        state_ = State::Ready;
        awaitingRx_ = false;
        LwTimeSync::onEdTxDone(*this);
        return;
    }
    uint32_t now = millis();
    classA_.armAfterUplink(now, session_, plan_, lastUplinkFreq_, lastUplinkDr_, windowKind_);
    if (windowKind_ == LwClassA::WindowKind::JoinAccept) {
        state_ = State::JoiningWindows;
    } else {
        state_ = State::UplinkWindows;
    }
    awaitingRx_ = false;
    LwTimeSync::onEdTxDone(*this);
}

void LwEndDevice::openCurrentWindow_() {
    LwClassA::WindowParams wp{};
    if (!classA_.pollOpenWindow(millis(), wp)) {
        return;
    }
    (void)phy_->standby();
    (void)phy_->configureChannel(wp.freqHz, wp.dataRate);
    (void)phy_->startReceive(wp.timeoutMs);
    awaitingRx_ = true;
}

void LwEndDevice::processDownlinkPhy_(uint8_t* phy, size_t len) {
    if (state_ == State::JoiningWindows) {
        LwFrame::JoinAcceptPlain ja{};
        LwMac::Status st = LwFrame::parseJoinAccept(session_.appKey, phy, len, ja);
        if (st != LwMac::Status::Ok) {
            return;
        }
        session_.activateFromJoinAccept(session_.devNonce, ja.joinNonce, ja.netId, ja.devAddr, ja.dlSettings, ja.rxDelay);
        session_.band = plan_.band;
        session_.initDefaultChMask(plan_);
        if (session_.rx2FreqHz == 0) {
            session_.rx2FreqHz = plan_.rx2FreqHz;
        }
        syncUlChannelIndex_();
        classA_.onWindowClosed(true);
        classA_.reset();
        state_ = State::Ready;
        awaitingRx_ = false;
        (void)SettingsStore::setSessionAndSave(session_.devAddr, session_.nwkSKey, session_.appSKey, session_.fCntUp,
                                               session_.fCntDown);
        LwLinkProbe::onJoined();
        SerialLog::eventLwJoinOk(session_.devAddr);
        return;
    }

    LwFrame::DataFrame df{};
    LwMac::Status st =
        LwFrame::parseData(session_.nwkSKey, session_.appSKey, session_.fCntDown, phy, len, df);
    if (st != LwMac::Status::Ok) {
        return;
    }
    // Accept and bump downlink counter.
    // Ref: LoRaWAN TS001-1.0.3 §4.3.1.5 Frame counter (FCnt)
    uint32_t fCnt = (session_.fCntDown & 0xFFFF0000u) | df.fCnt16;
    if (fCnt < session_.fCntDown) {
        fCnt += 0x10000u;
    }
    session_.fCntDown = fCnt + 1;

    LwMacCommands::LinkCheckAnsInfo lc{};
    if (df.fOptsLen > 0) {
        LwMacCommands::processDownlinkCommands(session_, df.fOpts, df.fOptsLen, pendingMacAns_, sizeof(pendingMacAns_),
                                               pendingMacAnsLen_, &lc);
    }
    if (df.hasFPort && df.fPort == 0 && df.frmPayloadLen > 0) {
        size_t add = 0;
        uint8_t tmp[LwMac::kFOptsMax];
        LwMacCommands::LinkCheckAnsInfo lc2{};
        LwMacCommands::processDownlinkCommands(session_, df.frmPayload, df.frmPayloadLen, tmp, sizeof(tmp), add, &lc2);
        if (lc2.present) {
            lc = lc2;
        }
        if (add > 0 && pendingMacAnsLen_ + add <= sizeof(pendingMacAns_)) {
            memcpy(pendingMacAns_ + pendingMacAnsLen_, tmp, add);
            pendingMacAnsLen_ += add;
        }
    }
    if (df.hasFPort && df.fPort > 0 && df.frmPayloadLen > 0) {
        lastDlLen_ = df.frmPayloadLen;
        if (lastDlLen_ > sizeof(lastDl_)) {
            lastDlLen_ = sizeof(lastDl_);
        }
        memcpy(lastDl_, df.frmPayload, lastDlLen_);
        lastDlPort_ = df.fPort;
        if (df.fPort == LwTimeSync::kFPort) {
            LwTimeSync::onEdSyncDownlink(*this, df.frmPayload, df.frmPayloadLen);
        }
    }

    float rssi = phy_->getRssi();
    float snr = phy_->getSnr();
    LwLinkProbe::onDownlinkMetrics(rssi, snr, lc.present, lc.margin);

    classA_.onWindowClosed(true);
    classA_.reset();
    state_ = State::Ready;
    awaitingRx_ = false;
}

void LwEndDevice::handleRxDone_() {
    if (!awaitingRx_) {
        return;
    }
    uint8_t buf[LwMac::kMaxPhyPayload];
    size_t len = 0;
    int16_t r = phy_->readPacket(buf, sizeof(buf), len);
    awaitingRx_ = false;
    if (r == RADIOLIB_ERR_NONE && len > 0) {
        processDownlinkPhy_(buf, len);
        return;
    }
    // Timeout / error — close window and maybe open RX2.
    classA_.onWindowClosed(false);
    if (classA_.phase() == LwClassA::Phase::Done) {
        classA_.reset();
        if (state_ == State::JoiningWindows) {
            state_ = State::Idle;
            LwJoinRetry::onJoinAttemptFailed(*this);
        } else {
            state_ = State::Ready;
        }
    }
}

void LwEndDevice::poll() {
    if (LwTimeSync::edSyncListening()) {
        if (irqFlag_) {
            irqFlag_ = false;
            LwTimeSync::onEdSyncRxDone(*this, *phy_);
        }
        return;
    }

    if (irqFlag_) {
        irqFlag_ = false;
        if (txPending_) {
            handleTxDone_();
        } else if (awaitingRx_) {
            handleRxDone_();
        }
    }

    const uint32_t now = millis();

    // Soft WDT: missed TxDone IRQ — arm Class A as if TX completed.
    if (txPending_ && static_cast<int32_t>(now - txDeadlineMs_) >= 0) {
        SerialLog::eventMsg("lw_tx_watchdog",
                            windowKind_ == LwClassA::WindowKind::JoinAccept ? "join" : "data");
        handleTxDone_();
        if (phy_ != nullptr) {
            const int16_t st = phy_->probeSpi();
            if (st != RADIOLIB_ERR_NONE) {
                LwStack::instance().reportRadioFault(st, "watchdog");
            }
        }
    }

    if (state_ == State::JoiningWindows || state_ == State::UplinkWindows) {
        if (!awaitingRx_) {
            if (classA_.phase() == LwClassA::Phase::WaitRx1 || classA_.phase() == LwClassA::Phase::WaitRx2) {
                openCurrentWindow_();
            } else if (classA_.phase() == LwClassA::Phase::Done) {
                const bool joinFailed = (state_ == State::JoiningWindows);
                classA_.reset();
                state_ = joinFailed ? State::Idle : State::Ready;
                if (joinFailed) {
                    LwJoinRetry::onJoinAttemptFailed(*this);
                }
            }
        } else if (static_cast<int32_t>(now - classA_.hardDeadlineMs()) >= 0) {
            // Soft WDT: missed RX Timeout IRQ — force Ready/Idle.
            int16_t st = RADIOLIB_ERR_NONE;
            if (phy_ != nullptr) {
                st = phy_->standby();
                if (st == RADIOLIB_ERR_NONE) {
                    st = phy_->probeSpi();
                }
            }
            awaitingRx_ = false;
            classA_.reset();
            const bool joinFailed = (state_ == State::JoiningWindows);
            state_ = joinFailed ? State::Idle : State::Ready;
            SerialLog::eventMsg("lw_rx_watchdog", joinFailed ? "join" : "data");
            if (st != RADIOLIB_ERR_NONE) {
                LwStack::instance().reportRadioFault(st, "watchdog");
            }
            if (joinFailed) {
                LwJoinRetry::onJoinAttemptFailed(*this);
            }
        }
    }
}

size_t LwEndDevice::lastDownlink(uint8_t* out, size_t cap, uint8_t& fPort) const {
    fPort = lastDlPort_;
    size_t n = lastDlLen_;
    if (n > cap) {
        n = cap;
    }
    if (out != nullptr && n > 0) {
        memcpy(out, lastDl_, n);
    }
    return n;
}
