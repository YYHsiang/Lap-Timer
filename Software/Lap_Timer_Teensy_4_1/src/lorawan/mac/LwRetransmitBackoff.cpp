#include "LwRetransmitBackoff.h"

void LwRetransmitBackoff::seed(const uint8_t id[8]) {
    uint32_t s = 2166136261u;
    if (id != nullptr) {
        for (uint8_t i = 0; i < 8; i++) {
            s ^= id[i];
            s *= 16777619u;
        }
    }
    prng_ = (s == 0) ? 1u : s;
}

void LwRetransmitBackoff::onPowerUp(uint32_t t0Ms) {
    t0Ms_ = t0Ms;
    windowStartMs_ = t0Ms;
    airtimeInWindowMs_ = 0;
}

uint32_t LwRetransmitBackoff::nextDelayMs() {
    prng_ = prng_ * 1664525u + 1013904223u;
    constexpr uint32_t kSpan = kDelayMaxMs - kDelayMinMs + 1u;
    return kDelayMinMs + (prng_ % kSpan);
}

void LwRetransmitBackoff::windowParams_(uint32_t nowMs, uint32_t& windowStart, uint32_t& windowEnd,
                                        uint32_t& cap) const {
    const uint32_t age = nowMs - t0Ms_;
    if (age < kHourMs) {
        windowStart = t0Ms_;
        windowEnd = t0Ms_ + kHourMs;
        cap = kCapFirstHourMs;
        return;
    }
    if (age < 11u * kHourMs) {
        windowStart = t0Ms_ + kHourMs;
        windowEnd = t0Ms_ + 11u * kHourMs;
        cap = kCapNext10hMs;
        return;
    }
    const uint32_t after11 = age - 11u * kHourMs;
    const uint32_t winIdx = after11 / kDayMs;
    windowStart = t0Ms_ + 11u * kHourMs + winIdx * kDayMs;
    windowEnd = windowStart + kDayMs;
    cap = kCapRolling24hMs;
}

void LwRetransmitBackoff::syncWindow_(uint32_t nowMs) {
    uint32_t start = 0;
    uint32_t end = 0;
    uint32_t cap = 0;
    windowParams_(nowMs, start, end, cap);
    (void)end;
    (void)cap;
    if (start != windowStartMs_) {
        windowStartMs_ = start;
        airtimeInWindowMs_ = 0;
    }
}

bool LwRetransmitBackoff::canTransmit(uint32_t nowMs, uint32_t airtimeMs) {
    syncWindow_(nowMs);
    uint32_t start = 0;
    uint32_t end = 0;
    uint32_t cap = 0;
    windowParams_(nowMs, start, end, cap);
    (void)start;
    (void)end;
    return (airtimeInWindowMs_ + airtimeMs) <= cap;
}

void LwRetransmitBackoff::recordTx(uint32_t nowMs, uint32_t airtimeMs) {
    syncWindow_(nowMs);
    airtimeInWindowMs_ += airtimeMs;
}

uint32_t LwRetransmitBackoff::nextBudgetMs(uint32_t nowMs, uint32_t airtimeMs) {
    if (canTransmit(nowMs, airtimeMs)) {
        return nowMs;
    }
    uint32_t start = 0;
    uint32_t end = 0;
    uint32_t cap = 0;
    windowParams_(nowMs, start, end, cap);
    (void)start;
    (void)cap;
    return end;
}
