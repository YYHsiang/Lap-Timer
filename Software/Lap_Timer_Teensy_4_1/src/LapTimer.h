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
    bool isRadioReady(void) const { return radioOk_; }

    SX1262& radio();

  private:
    bool radioOk_ = false;
    uint32_t nextRadioAutoRetryMs_ = 0;
};

#endif
