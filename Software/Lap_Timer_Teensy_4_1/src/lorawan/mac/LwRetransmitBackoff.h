#ifndef LW_RETRANSMIT_BACKOFF_H
#define LW_RETRANSMIT_BACKOFF_H

#include <stdint.h>

/**
 * Retransmission back-off for answer-needed uplinks (Join / confirmed).
 * Ref: LoRaWAN TS001-1.0.3 Chapter 7 Retransmissions back-off
 */
class LwRetransmitBackoff {
  public:
    static constexpr uint32_t kDelayMinMs = 1000;
    static constexpr uint32_t kDelayMaxMs = 3000;
    static constexpr uint32_t kHourMs = 3600000UL;
    static constexpr uint32_t kDayMs = 86400000UL;
    static constexpr uint32_t kCapFirstHourMs = 36000UL;
    static constexpr uint32_t kCapNext10hMs = 36000UL;
    static constexpr uint32_t kCapRolling24hMs = 8700UL;

    void seed(const uint8_t id[8]);
    void onPowerUp(uint32_t t0Ms);
    uint32_t nextDelayMs();
    bool canTransmit(uint32_t nowMs, uint32_t airtimeMs);
    void recordTx(uint32_t nowMs, uint32_t airtimeMs);
    uint32_t nextBudgetMs(uint32_t nowMs, uint32_t airtimeMs);

  private:
    void syncWindow_(uint32_t nowMs);
    void windowParams_(uint32_t nowMs, uint32_t& windowStart, uint32_t& windowEnd, uint32_t& cap) const;

    uint32_t prng_ = 1;
    uint32_t t0Ms_ = 0;
    uint32_t windowStartMs_ = 0;
    uint32_t airtimeInWindowMs_ = 0;
};

#endif
