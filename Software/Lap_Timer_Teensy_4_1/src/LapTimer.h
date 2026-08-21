#ifndef LAP_TIMER_H
#define LAP_TIMER_H

#include <RadioLib.h>
#include <stdint.h>

class LapTimer {
  public:
    void init(void);
    // Up to 4 attempts (first + 3 retries), 500 ms between failures. Returns true on success.
    bool initRadioWithRetries(void);
    void pollRadioInitAutoRetry(void);
    /** Consume SPI fault latch and reinit immediately when radio was marked OK. */
    void pollRadioHealth(void);
    bool isRadioReady(void) const { return radioOk_; }

    /** Re-attach after begin()/reinit (stored and applied on successful init). */
    void setDio1Action(void (*cb)(void));

    SX1262& radio();

  private:
    void applyDio1Action_();

    bool radioOk_ = false;
    uint32_t nextRadioAutoRetryMs_ = 0;
    void (*dio1Cb_)(void) = nullptr;
};

#endif
