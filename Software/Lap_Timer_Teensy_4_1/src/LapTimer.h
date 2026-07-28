#ifndef LAP_TIMER_H
#define LAP_TIMER_H

#include <RadioLib.h>

class LapTimer {
  public:
    void init(void);
    // Up to 4 attempts (first + 3 retries), 500 ms between failures. Returns true on success.
    bool initRadioWithRetries(void);
    void pollRadioInitAutoRetry(void);
    bool isRadioReady(void) const { return radioOk_; }
    void PingPongInit(void* Dio1Callback);
    void PingPongLoop(void);
    void PingPongSetFlag(void);
    // stampTimestampHeader: if true and dataLength >= 25, bytes [2..24] hold 23-char timestamp (master TX / echoed on slave).
    void PingInit(void* Dio1Callback, uint8_t dataLength, uint8_t repeat, bool stampTimestampHeader = false);
    void PingLoop(void);
    void PingSetFlag(void);
    // Master: true when no ping session is active. Slave: always true.
    bool pingMasterIdle(void) const;

  private:
    void configureExternalRfSwitch_(void);
    void pingMasterEmitSummaryAndStop(void);
    void pingMasterStartNextPing(void);
    void pingMasterFinishLostRound_(int16_t code);
    bool pingMasterAwaitingRx_ = false;
    uint32_t pingMasterRxDeadlineMs_ = 0;
    bool radioOk_ = false;
    uint32_t nextRadioAutoRetryMs_ = 0;
    SX1262 radio = new Module(11, A2, A1, A3);

    struct {
        int transmissionState = RADIOLIB_ERR_NONE;
        bool transmitFlag = false;
        volatile bool operationDone = false;
        int state;
    } PingPongVarible;

    struct {
        int transmissionState = RADIOLIB_ERR_NONE;
        bool transmitFlag = false;
        volatile bool operationDone = false;
        int state;
        uint8_t dataLength;
        uint8_t repeat;
        uint8_t seq;
        uint16_t okCount;
        uint16_t lostCount;
        bool pingComplete = true;
        bool stampTimestampHeader = false;
        uint8_t txBuf[256];
        uint8_t rxBuf[256];
    } PingVarible;
};

#endif
