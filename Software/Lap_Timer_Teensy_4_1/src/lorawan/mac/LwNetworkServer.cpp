#include "LwNetworkServer.h"

#include "LwCrypto.h"
#include "LwFrame.h"
#include "LwLinkProbe.h"
#include "LwMacCommands.h"
#include "SettingsStore.h"
#include "SerialLog.h"
#include "../LwStack.h"

#include <Arduino.h>
#include <string.h>

void LwNetworkServer::begin(LwPhy* phy, const LwRegion::Plan& plan) {
    phy_ = phy;
    plan_ = plan;
    for (size_t i = 0; i < kMaxDevices; i++) {
        devices_[i] = DeviceSlot{};
    }
    listening_ = false;
    txPending_ = false;
}

void LwNetworkServer::armTxWatchdog_(size_t phyLen, uint8_t dr) {
    const uint32_t air = phy_->estimateAirtimeMs(phyLen, dr);
    txDeadlineMs_ = millis() + air + kTxWdtMarginMs;
}

uint8_t LwNetworkServer::operatingChannelIndex_() const {
    if (plan_.uplinkCount == 0) {
        return 0;
    }
    return static_cast<uint8_t>(SettingsStore::ulChannel() % plan_.uplinkCount);
}

uint32_t LwNetworkServer::operatingFreqHz_() const {
    if (plan_.uplinkCount == 0) {
        return 923200000UL;
    }
    return plan_.uplink[operatingChannelIndex_()].freqHz;
}

void LwNetworkServer::appendPendingFOpts_(DeviceSlot& s, const uint8_t* data, size_t len) {
    if (data == nullptr || len == 0) {
        return;
    }
    size_t room = LwMac::kFOptsMax - s.pendingFOptsLen;
    if (len > room) {
        len = room;
    }
    if (len == 0) {
        return;
    }
    memcpy(s.pendingFOpts + s.pendingFOptsLen, data, len);
    s.pendingFOptsLen = static_cast<uint8_t>(s.pendingFOptsLen + len);
}

void LwNetworkServer::queueLinkAdrReq_(DeviceSlot& s) {
    // Ref: LoRaWAN TS001-1.0.3 §5.2 LinkADRReq
    // Private single-radio: ChMask = 1 << operatingChannel
    // DataRate/TXPower/NbTrans from SettingsStore (RP002-1.0.3 §2.10.3 AS923)
    uint8_t ch = operatingChannelIndex_();
    uint16_t mask = static_cast<uint16_t>(1u << ch);
    uint8_t dr = SettingsStore::txDr();
    if (dr > 5) {
        dr = 5;
    }
    uint8_t txPow = SettingsStore::txPower();
    if (txPow > 7) {
        txPow = 7;
    }
    uint8_t nb = SettingsStore::nbTrans();
    if (nb < 1) {
        nb = 1;
    }
    if (nb > 15) {
        nb = 15;
    }
    uint8_t cmd[5] = {
        LwMac::kCidLinkAdr,
        static_cast<uint8_t>((dr << 4) | (txPow & 0x0F)),
        static_cast<uint8_t>(mask & 0xFF),
        static_cast<uint8_t>((mask >> 8) & 0xFF),
        static_cast<uint8_t>(nb & 0x0F), // ChMaskCntl=0, NbTrans
    };
    appendPendingFOpts_(s, cmd, sizeof(cmd));
    s.hasPendingDl = true;
    s.pendingConfirmed = false;
    // FOpts-only if no app/ACK payload queued yet.
    if (s.pendingLen == 0 && s.pendingPort != 0xFF && s.pendingPort != 0) {
        s.pendingPort = 0xFE;
    }
}

void LwNetworkServer::requestLinkAdrAll() {
    for (size_t i = 0; i < kMaxDevices; i++) {
        if (devices_[i].used && devices_[i].session.active) {
            devices_[i].needLinkAdr = true;
        }
    }
}

LwNetworkServer::DeviceSlot* LwNetworkServer::allocSlot_() {
    for (size_t i = 0; i < kMaxDevices; i++) {
        if (!devices_[i].used) {
            devices_[i] = DeviceSlot{};
            devices_[i].used = true;
            return &devices_[i];
        }
    }
    return nullptr;
}

LwNetworkServer::DeviceSlot* LwNetworkServer::findByDevEui_(const uint8_t devEui[8]) {
    for (size_t i = 0; i < kMaxDevices; i++) {
        if (devices_[i].used && memcmp(devices_[i].devEui, devEui, 8) == 0) {
            return &devices_[i];
        }
    }
    return nullptr;
}

LwNetworkServer::DeviceSlot* LwNetworkServer::findByDevAddr_(uint32_t addr) {
    for (size_t i = 0; i < kMaxDevices; i++) {
        if (devices_[i].used && devices_[i].session.active && devices_[i].session.devAddr == addr) {
            return &devices_[i];
        }
    }
    return nullptr;
}

uint32_t LwNetworkServer::nextDevAddr_() {
    return nextAddr_++;
}

/**
 * Provision OTAA credentials for a device.
 * Ref: LoRaWAN TS001-1.0.3 §6.2.2 OTAA
 */
bool LwNetworkServer::provisionOtaa(const uint8_t joinEui[8], const uint8_t devEui[8], const uint8_t appKey[16]) {
    DeviceSlot* s = findByDevEui_(devEui);
    if (s == nullptr) {
        s = allocSlot_();
    }
    if (s == nullptr) {
        return false;
    }
    memcpy(s->joinEui, joinEui, 8);
    memcpy(s->devEui, devEui, 8);
    memcpy(s->appKey, appKey, 16);
    s->session.clear();
    s->session.setDefaultRxParams(plan_);
    memcpy(s->session.joinEui, joinEui, 8);
    memcpy(s->session.devEui, devEui, 8);
    memcpy(s->session.appKey, appKey, 16);
    return true;
}

/**
 * Provision ABP session on NS.
 * Ref: LoRaWAN TS001-1.0.3 §6.2.3 ABP
 */
bool LwNetworkServer::provisionAbp(const uint8_t joinEui[8], const uint8_t devEui[8], uint32_t devAddr,
                                   const uint8_t nwkSKey[16], const uint8_t appSKey[16]) {
    DeviceSlot* s = findByDevEui_(devEui);
    if (s == nullptr) {
        s = allocSlot_();
    }
    if (s == nullptr) {
        return false;
    }
    memcpy(s->joinEui, joinEui, 8);
    memcpy(s->devEui, devEui, 8);
    memset(s->appKey, 0, 16);
    s->session.clear();
    s->session.setDefaultRxParams(plan_);
    memcpy(s->session.joinEui, joinEui, 8);
    memcpy(s->session.devEui, devEui, 8);
    s->session.activateAbp(devAddr, nwkSKey, appSKey, 0, 0);
    return true;
}

/**
 * Queue downlink for next Class A window.
 * Ref: LoRaWAN TS001-1.0.3 §3.3.1 Class A
 */
LwMac::Status LwNetworkServer::queueDownlink(uint32_t devAddr, const uint8_t* payload, size_t len, uint8_t fPort,
                                             bool confirmed) {
    DeviceSlot* s = findByDevAddr_(devAddr);
    if (s == nullptr) {
        return LwMac::Status::UnknownDevice;
    }
    if (len > sizeof(s->pendingPayload)) {
        return LwMac::Status::BadLength;
    }
    s->hasPendingDl = true;
    s->pendingPort = fPort;
    s->pendingLen = len;
    s->pendingConfirmed = confirmed;
    if (len > 0 && payload != nullptr) {
        memcpy(s->pendingPayload, payload, len);
    }
    // Keep any already-queued MAC FOpts (e.g. pending LinkADR).
    return LwMac::Status::Ok;
}

void LwNetworkServer::startListening() {
    startListen_();
}

void LwNetworkServer::startListen_() {
    if (phy_ == nullptr || !phy_->isReady()) {
        listening_ = false;
        return;
    }
    uint32_t freq = operatingFreqHz_();
    uint8_t dr = SettingsStore::txDr();
    if (dr > 5) {
        dr = plan_.defaultDr;
    }
    (void)phy_->standby();
    (void)phy_->configureChannel(freq, dr);
    (void)phy_->startReceive(0);
    listening_ = true;
}

void LwNetworkServer::onRadioIrq() {
    irqFlag_ = true;
}

void LwNetworkServer::handleTxDone_() {
    txPending_ = false;
    startListen_();
}

/**
 * Handle Join-request: verify MIC, build Join-accept, schedule DELAY1/DELAY2 TX.
 * Ref: LoRaWAN TS001-1.0.3 §6.2.4 Join-request message
 * Ref: LoRaWAN TS001-1.0.3 §6.2.5 Join-accept message
 * Ref: LoRaWAN TS001-1.0.3 §3.3.1 JOIN_ACCEPT_DELAY1 / JOIN_ACCEPT_DELAY2
 */
void LwNetworkServer::handleJoinRequest_(const uint8_t* phy, size_t len, uint32_t freq, uint8_t dr) {
    LwFrame::JoinRequest jr{};
    const uint8_t* mic = nullptr;
    if (LwFrame::parseJoinRequest(phy, len, jr, mic) != LwMac::Status::Ok) {
        return;
    }
    DeviceSlot* s = findByDevEui_(jr.devEui);
    if (s == nullptr) {
        // Private lab: auto-provision if JoinEUI+AppKey match an existing template slot.
        // Ref: LoRaWAN TS001-1.0.3 §6.2.2 OTAA
        for (size_t i = 0; i < kMaxDevices; i++) {
            if (!devices_[i].used) {
                continue;
            }
            if (memcmp(devices_[i].joinEui, jr.joinEui, 8) != 0) {
                continue;
            }
            uint8_t expect[4];
            LwCrypto::computeJoinRequestMic(devices_[i].appKey, phy, 19, expect);
            if (memcmp(expect, mic, 4) != 0) {
                continue;
            }
            s = allocSlot_();
            if (s == nullptr) {
                // Reuse template slot identity but bind this DevEUI
                s = &devices_[i];
            }
            memcpy(s->joinEui, devices_[i].joinEui, 8);
            memcpy(s->devEui, jr.devEui, 8);
            memcpy(s->appKey, devices_[i].appKey, 16);
            s->used = true;
            break;
        }
    }
    if (s == nullptr) {
        return;
    }
    if (memcmp(s->joinEui, jr.joinEui, 8) != 0) {
        return;
    }
    uint8_t expect[4];
    LwCrypto::computeJoinRequestMic(s->appKey, phy, 19, expect);
    if (memcmp(expect, mic, 4) != 0) {
        return;
    }

    LwFrame::JoinAcceptPlain ja{};
    ja.joinNonce = nextJoinNonce_++;
    ja.netId = 0x000013; // private NetID
    ja.devAddr = nextDevAddr_();
    ja.dlSettings = static_cast<uint8_t>((plan_.rx2Dr << 4) | 0x00); // RX1DROffset=0
    ja.rxDelay = 1;
    ja.hasCflist = false;

    size_t jaLen = 0;
    if (LwFrame::buildJoinAccept(s->appKey, ja, s->jaPhy, sizeof(s->jaPhy), jaLen) != LwMac::Status::Ok) {
        return;
    }
    s->jaPhyLen = jaLen;
    s->joinPending = true;
    s->jaAttempt = 0;
    s->joinRxDoneMs = millis();
    s->joinUplinkFreq = freq;
    s->joinUplinkDr = dr;

    // Activate session immediately (keys derived); DevNonce from JR.
    // Ref: LoRaWAN TS001-1.0.3 §6.2.5 Session key derivation
    memcpy(s->session.appKey, s->appKey, 16);
    s->session.activateFromJoinAccept(jr.devNonce, ja.joinNonce, ja.netId, ja.devAddr, ja.dlSettings, ja.rxDelay);
    s->session.band = plan_.band;
    s->session.initDefaultChMask(plan_);
    // Private single-radio: RX2 uses operating listen freq.
    s->session.rx2FreqHz = operatingFreqHz_();
    s->session.rx2Dr = plan_.rx2Dr;
    s->needLinkAdr = true;
}

/**
 * Handle data uplink: MIC, decrypt, optional MAC answers, arm Class A DL.
 * Ref: LoRaWAN TS001-1.0.3 §4.2 Data messages
 * Ref: LoRaWAN TS001-1.0.3 §3.3.1 Class A
 */
void LwNetworkServer::handleDataUp_(const uint8_t* phy, size_t len, float snr) {
    if (len < 12) {
        return;
    }
    uint32_t devAddr = LwFrame::readU32Le(phy + 1);
    DeviceSlot* s = findByDevAddr_(devAddr);
    if (s == nullptr) {
        return;
    }
    LwFrame::DataFrame df{};
    if (LwFrame::parseData(s->session.nwkSKey, s->session.appSKey, s->session.fCntUp, phy, len, df) !=
        LwMac::Status::Ok) {
        return;
    }
    uint32_t fCnt = (s->session.fCntUp & 0xFFFF0000u) | df.fCnt16;
    if (fCnt + 1 > s->session.fCntUp) {
        s->session.fCntUp = fCnt + 1;
    }

    float rssi = phy_->getRssi();
    uint8_t macAns[LwMac::kFOptsMax];
    size_t macAnsLen = 0;
    if (df.fOptsLen > 0) {
        LwMacCommands::processUplinkCommands(s->session, df.fOpts, df.fOptsLen, static_cast<int8_t>(snr), macAns,
                                             sizeof(macAns), macAnsLen);
    }
    if (df.hasFPort && df.fPort == 0 && df.frmPayloadLen > 0) {
        size_t add = 0;
        uint8_t tmp[LwMac::kFOptsMax];
        LwMacCommands::processUplinkCommands(s->session, df.frmPayload, df.frmPayloadLen, static_cast<int8_t>(snr), tmp,
                                             sizeof(tmp), add);
        if (add > 0 && macAnsLen + add <= sizeof(macAns)) {
            memcpy(macAns + macAnsLen, tmp, add);
            macAnsLen += add;
        }
    }

    uint8_t linkMargin = 0;
    for (size_t i = 0; i + 2 < macAnsLen; i++) {
        if (macAns[i] == LwMac::kCidLinkCheck) {
            linkMargin = macAns[i + 1];
            break;
        }
    }

    if (df.hasFPort && df.fPort > 0) {
        lastUlLen_ = df.frmPayloadLen;
        if (lastUlLen_ > sizeof(lastUl_)) {
            lastUlLen_ = sizeof(lastUl_);
        }
        memcpy(lastUl_, df.frmPayload, lastUlLen_);
        lastUlPort_ = df.fPort;
        lastUlAddr_ = devAddr;
        if (df.fPort == LwLinkProbe::kFPort) {
            LwLinkProbe::onMasterUplink(*phy_, devAddr, df.frmPayload, df.frmPayloadLen, rssi, snr, linkMargin,
                                       s->devEui);
        }
    }

    // Prefer FOpts for MAC answers (LinkCheckAns).
    // Ref: LoRaWAN TS001-1.0.3 §5.1
    if (macAnsLen > 0) {
        appendPendingFOpts_(*s, macAns, macAnsLen);
        if (!s->hasPendingDl) {
            s->hasPendingDl = true;
            s->pendingConfirmed = false;
            s->pendingPort = 0xFE;
            s->pendingLen = 0;
        }
    }

    // Private single-radio: pin ED to operating channel after join.
    // Ref: LoRaWAN TS001-1.0.3 §5.2 LinkADRReq
    if (s->needLinkAdr) {
        queueLinkAdrReq_(*s);
        s->needLinkAdr = false;
    }

    if (s->hasPendingDl || s->pendingFOptsLen > 0 || df.mtype == LwMac::MType::ConfirmedDataUp) {
        dlDevice_ = s;
        dlUplinkDoneMs_ = millis();
        dlUplinkFreq_ = phy_->currentFreqHz();
        dlUplinkDr_ = phy_->currentDr();
        dlArmed_ = true;
        dlWindow_ = 0;
        if (!s->hasPendingDl && s->pendingFOptsLen == 0 && df.mtype == LwMac::MType::ConfirmedDataUp) {
            s->hasPendingDl = true;
            s->pendingLen = 0;
            s->pendingConfirmed = false;
            s->pendingPort = 0xFF; // ACK-only
        } else if (!s->hasPendingDl && s->pendingFOptsLen > 0) {
            s->hasPendingDl = true;
            if (s->pendingPort != 0 && s->pendingPort != 0xFF && s->pendingLen == 0) {
                s->pendingPort = 0xFE;
            }
        }
    }
}

void LwNetworkServer::handleRx_() {
    uint8_t buf[LwMac::kMaxPhyPayload];
    size_t len = 0;
    int16_t r = phy_->readPacket(buf, sizeof(buf), len);
    float snr = phy_->getSnr();
    uint32_t freq = phy_->currentFreqHz();
    uint8_t dr = phy_->currentDr();
    if (r != RADIOLIB_ERR_NONE || len == 0) {
        startListen_();
        return;
    }
    LwMac::MType t = LwMac::mtypeOf(buf[0]);
    if (t == LwMac::MType::JoinRequest) {
        handleJoinRequest_(buf, len, freq, dr);
    } else if (t == LwMac::MType::UnconfirmedDataUp || t == LwMac::MType::ConfirmedDataUp) {
        handleDataUp_(buf, len, snr);
    }
    if (!txPending_) {
        startListen_();
    }
}

/**
 * Transmit Join-accept at JOIN_ACCEPT_DELAY1 then DELAY2 if needed.
 * Ref: LoRaWAN TS001-1.0.3 §6.2.5 / §3.3.1
 */
void LwNetworkServer::pollJoinAcceptTx_() {
    for (size_t i = 0; i < kMaxDevices; i++) {
        DeviceSlot& s = devices_[i];
        if (!s.used || !s.joinPending || txPending_) {
            continue;
        }
        uint32_t now = millis();
        uint32_t target =
            s.joinRxDoneMs + ((s.jaAttempt == 0) ? plan_.joinAcceptDelay1Ms : plan_.joinAcceptDelay2Ms);
        if (static_cast<int32_t>(now - target) < 0) {
            continue;
        }
        uint32_t freq = (s.jaAttempt == 0) ? s.joinUplinkFreq : operatingFreqHz_();
        uint8_t dr = (s.jaAttempt == 0) ? s.joinUplinkDr : plan_.rx2Dr;
        (void)phy_->standby();
        (void)phy_->configureChannel(freq, dr);
        int16_t r = phy_->startTransmit(s.jaPhy, s.jaPhyLen);
        if (r == RADIOLIB_ERR_NONE) {
            armTxWatchdog_(s.jaPhyLen, dr);
            txPending_ = true;
            listening_ = false;
            // Send once in the scheduled window (prefer DELAY1).
            // Ref: LoRaWAN TS001-1.0.3 §6.2.5 — NS transmits Join-accept in one of the device windows
            s.joinPending = false;
        } else if (s.jaAttempt == 0) {
            s.jaAttempt = 1; // retry at DELAY2
        } else {
            s.joinPending = false;
            startListen_();
        }
        return;
    }
}

/**
 * Transmit pending downlink in RX1 then RX2.
 * Ref: LoRaWAN TS001-1.0.3 §3.3.1 Class A
 * Ref: LoRaWAN TS001-1.0.3 §4.3.1 Frame header (ACK)
 */
void LwNetworkServer::pollDownlinkTx_() {
    if (!dlArmed_ || dlDevice_ == nullptr || txPending_) {
        return;
    }
    DeviceSlot* s = dlDevice_;
    uint32_t delay1 = static_cast<uint32_t>(s->session.receiveDelay1Sec) * 1000UL;
    if (delay1 == 0) {
        delay1 = plan_.receiveDelay1Ms;
    }
    uint32_t target = dlUplinkDoneMs_ + ((dlWindow_ == 0) ? delay1 : (delay1 + 1000UL));
    uint32_t now = millis();
    if (static_cast<int32_t>(now - target) < 0) {
        return;
    }

    uint32_t freq = (dlWindow_ == 0) ? dlUplinkFreq_ : (s->session.rx2FreqHz ? s->session.rx2FreqHz : operatingFreqHz_());
    uint8_t dr = (dlWindow_ == 0) ? LwRegion::rx1DataRate(s->session.band, dlUplinkDr_, s->session.rx1DrOffset)
                                  : s->session.rx2Dr;

    LwFrame::DataFrame frame{};
    bool ackOnly = (s->pendingPort == 0xFF);
    bool foptsOnly = (s->pendingPort == 0xFE);
    frame.mtype = s->pendingConfirmed ? LwMac::MType::ConfirmedDataDown : LwMac::MType::UnconfirmedDataDown;
    frame.devAddr = s->session.devAddr;
    frame.fCtrl = LwMac::kFCtrlAck;
    frame.fOptsLen = 0;

    // Merge pending MAC FOpts (LinkADRReq, LinkCheckAns, …).
    if (s->pendingFOptsLen > 0) {
        size_t n = s->pendingFOptsLen;
        if (n > LwMac::kFOptsMax) {
            n = LwMac::kFOptsMax;
        }
        memcpy(frame.fOpts, s->pendingFOpts, n);
        frame.fOptsLen = static_cast<uint8_t>(n);
    }

    if (ackOnly) {
        frame.hasFPort = false;
        frame.frmPayloadLen = 0;
    } else if (foptsOnly) {
        // Legacy path: MAC also stored in pendingPayload — merge if FOpts empty.
        if (frame.fOptsLen == 0 && s->pendingLen > 0) {
            size_t n = s->pendingLen;
            if (n > LwMac::kFOptsMax) {
                n = LwMac::kFOptsMax;
            }
            memcpy(frame.fOpts, s->pendingPayload, n);
            frame.fOptsLen = static_cast<uint8_t>(n);
        }
        frame.hasFPort = false;
        frame.frmPayloadLen = 0;
    } else if (s->pendingPort == 0) {
        frame.hasFPort = true;
        frame.fPort = 0;
        frame.frmPayloadLen = s->pendingLen;
        memcpy(frame.frmPayload, s->pendingPayload, s->pendingLen);
    } else {
        frame.hasFPort = true;
        frame.fPort = s->pendingPort;
        frame.frmPayloadLen = s->pendingLen;
        memcpy(frame.frmPayload, s->pendingPayload, s->pendingLen);
    }

    uint8_t phyBuf[LwMac::kMaxPhyPayload];
    size_t phyLen = 0;
    uint32_t fCnt = s->session.fCntDown;
    if (LwFrame::buildData(s->session.nwkSKey, s->session.appSKey, fCnt, frame, phyBuf, sizeof(phyBuf), phyLen) !=
        LwMac::Status::Ok) {
        dlArmed_ = false;
        s->hasPendingDl = false;
        s->pendingFOptsLen = 0;
        return;
    }

    (void)phy_->standby();
    (void)phy_->configureChannel(freq, dr);
    int16_t r = phy_->startTransmit(phyBuf, phyLen);
    if (r == RADIOLIB_ERR_NONE) {
        armTxWatchdog_(phyLen, dr);
        txPending_ = true;
        listening_ = false;
        s->session.fCntDown = fCnt + 1;
        s->hasPendingDl = false;
        s->pendingPort = 1;
        s->pendingLen = 0;
        s->pendingFOptsLen = 0;
        dlArmed_ = false;
        dlDevice_ = nullptr;
    } else if (dlWindow_ == 0) {
        dlWindow_ = 1; // try RX2
    } else {
        dlArmed_ = false;
        startListen_();
    }
}

void LwNetworkServer::poll() {
    if (irqFlag_) {
        irqFlag_ = false;
        if (txPending_) {
            handleTxDone_();
        } else {
            handleRx_();
        }
    }
    // Soft WDT: missed TxDone IRQ — resume continuous listen.
    if (txPending_ && static_cast<int32_t>(millis() - txDeadlineMs_) >= 0) {
        SerialLog::eventMsg("lw_tx_watchdog", "ns");
        handleTxDone_();
        if (phy_ != nullptr) {
            const int16_t st = phy_->probeSpi();
            if (st != RADIOLIB_ERR_NONE) {
                LwStack::instance().reportRadioFault(st, "watchdog");
            }
        }
    }
    pollJoinAcceptTx_();
    pollDownlinkTx_();
}

size_t LwNetworkServer::lastUplink(uint8_t* out, size_t cap, uint8_t& fPort, uint32_t& devAddr) const {
    fPort = lastUlPort_;
    devAddr = lastUlAddr_;
    size_t n = lastUlLen_;
    if (n > cap) {
        n = cap;
    }
    if (out != nullptr && n > 0) {
        memcpy(out, lastUl_, n);
    }
    return n;
}
