#include "LwLinkProbe.h"

#include "LwEndDevice.h"
#include "LwJoinRetry.h"
#include "LwMacCommands.h"
#include "LwTimeSync.h"
#include "../phy/LwPhy.h"
#include "SerialLog.h"
#include "SettingsStore.h"

#include <Arduino.h>
#include <string.h>

namespace LwLinkProbe {

namespace {

uint32_t seq_ = 0;
uint32_t nextProbeMs_ = 0;
uint32_t lastLinkOkMs_ = 0;
int8_t lastDlRssi_ = kMetricNone;
int8_t lastDlSnrX4_ = kMetricNone;
uint8_t lastAnsOk_ = 0;
uint8_t hadSuccessfulAns_ = 0;
uint8_t lastMargin_ = 0;
uint32_t lastProbeSeq_ = 0;
bool awaitingAns_ = false;

int8_t clampRssi_(float rssi) {
    if (rssi > 20.0f) {
        return 20;
    }
    if (rssi < -128.0f) {
        return -128;
    }
    return static_cast<int8_t>(rssi);
}

int8_t clampSnrX4_(float snr) {
    float x4 = snr * 4.0f;
    if (x4 > 127.0f) {
        return 127;
    }
    if (x4 < -128.0f) {
        return -128;
    }
    return static_cast<int8_t>(x4);
}

void leaveOnLinkLost_(LwEndDevice& ed, uint32_t now, uint32_t limitMs) {
    const uint32_t elapsed = now - lastLinkOkMs_;
    SerialLog::eventLwLinkLost(elapsed, limitMs);
    ed.leaveNetwork();
    (void)SettingsStore::clearSessionAndSave();
    resetSession();
    LwJoinRetry::resetTimer(ed);
}

} // namespace

void encode(const Payload& p, uint8_t out[kPayloadLen]) {
    out[0] = static_cast<uint8_t>(p.seq & 0xFF);
    out[1] = static_cast<uint8_t>((p.seq >> 8) & 0xFF);
    out[2] = static_cast<uint8_t>((p.seq >> 16) & 0xFF);
    out[3] = static_cast<uint8_t>((p.seq >> 24) & 0xFF);
    out[4] = static_cast<uint8_t>(p.lastDlRssiDbm);
    out[5] = static_cast<uint8_t>(p.lastDlSnrX4);
    out[6] = p.ansOk;
    out[7] = p.reserved;
}

bool decode(const uint8_t* data, size_t len, Payload& out) {
    if (data == nullptr || len < kPayloadLen) {
        return false;
    }
    out.seq = static_cast<uint32_t>(data[0]) | (static_cast<uint32_t>(data[1]) << 8) |
              (static_cast<uint32_t>(data[2]) << 16) | (static_cast<uint32_t>(data[3]) << 24);
    out.lastDlRssiDbm = static_cast<int8_t>(data[4]);
    out.lastDlSnrX4 = static_cast<int8_t>(data[5]);
    out.ansOk = data[6];
    out.reserved = data[7];
    return true;
}

void resetSession() {
    seq_ = 0;
    nextProbeMs_ = 0;
    lastLinkOkMs_ = 0;
    lastDlRssi_ = kMetricNone;
    lastDlSnrX4_ = kMetricNone;
    lastAnsOk_ = 0;
    hadSuccessfulAns_ = 0;
    lastMargin_ = 0;
    lastProbeSeq_ = 0;
    awaitingAns_ = false;
}

void onJoined() {
    seq_ = 0;
    const uint32_t now = millis();
    nextProbeMs_ = now; // allow first probe soon
    lastLinkOkMs_ = now;
    lastDlRssi_ = kMetricNone;
    lastDlSnrX4_ = kMetricNone;
    lastAnsOk_ = 0;
    hadSuccessfulAns_ = 0;
    awaitingAns_ = false;
}

bool lastLinkCheckAnsOk() {
    return hadSuccessfulAns_ != 0;
}

void onDownlinkMetrics(float rssiDbm, float snr, bool linkCheckAns, uint8_t margin) {
    lastDlRssi_ = clampRssi_(rssiDbm);
    lastDlSnrX4_ = clampSnrX4_(snr);
    if (linkCheckAns) {
        lastMargin_ = margin;
        lastAnsOk_ = 1;
        hadSuccessfulAns_ = 1;
        lastLinkOkMs_ = millis();
    } else {
        lastAnsOk_ = 0;
    }
    if (awaitingAns_) {
        SerialLog::eventLinkProbeDl(lastProbeSeq_, rssiDbm, snr, lastMargin_, lastAnsOk_);
        awaitingAns_ = false;
    }
}

/**
 * Slave periodic LinkCheck probe + link-lost rejoin timer.
 * Ref: LoRaWAN TS001-1.0.3 §5.1 LinkCheckReq
 */
void pollSlave(LwEndDevice& ed) {
    if (!ed.isJoined()) {
        return;
    }
    if (LwTimeSync::edSyncListening() || LwTimeSync::edSuppressClassA()) {
        return;
    }
    if (ed.state() != LwEndDevice::State::Ready) {
        return;
    }

    const uint32_t now = millis();
    const uint32_t interval = SettingsStore::linkCheckIntervalMs();
    const uint32_t lostMs = SettingsStore::linkLostMs();

    // Link-lost timer requires probes enabled (Ans is proof-of-link).
    if (lostMs != 0 && interval != 0 && lastLinkOkMs_ != 0 &&
        static_cast<int32_t>(now - lastLinkOkMs_) >= static_cast<int32_t>(lostMs)) {
        leaveOnLinkLost_(ed, now, lostMs);
        return;
    }

    if (interval == 0) {
        return;
    }
    if (static_cast<int32_t>(now - nextProbeMs_) < 0) {
        return;
    }

    // If previous probe got no Ans, mark ansOk=0 for piggyback
    if (awaitingAns_) {
        lastAnsOk_ = 0;
        awaitingAns_ = false;
    }

    seq_++;
    Payload p{};
    p.seq = seq_;
    p.lastDlRssiDbm = lastDlRssi_;
    p.lastDlSnrX4 = lastDlSnrX4_;
    p.ansOk = lastAnsOk_;
    uint8_t buf[kPayloadLen];
    encode(p, buf);

    LwMac::Status st = ed.sendProbeUplink(buf, kPayloadLen);
    if (st == LwMac::Status::Ok) {
        lastProbeSeq_ = seq_;
        awaitingAns_ = true;
        lastAnsOk_ = 0; // until Ans arrives
        nextProbeMs_ = now + interval;
    } else {
        // Retry shortly if busy
        nextProbeMs_ = now + 500;
        if (seq_ > 0) {
            seq_--;
        }
    }
}

void onMasterUplink(LwPhy& phy, uint32_t devAddr, const uint8_t* payload, size_t len, float gwRssi, float gwSnr,
                    uint8_t linkCheckMargin, const uint8_t* devEui) {
    Payload p{};
    if (!decode(payload, len, p)) {
        return;
    }
    (void)phy;
    SerialLog::eventLinkProbeUl(p.seq, gwRssi, gwSnr, p.lastDlRssiDbm, p.lastDlSnrX4, p.ansOk, devAddr, linkCheckMargin,
                                devEui);
}

} // namespace LwLinkProbe
