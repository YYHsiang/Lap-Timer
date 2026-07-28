#include <RadioLib.h>

#if !defined(LAP_TIMER_MASTER) && !defined(LAP_TIMER_SLAVE)
#define LAP_TIMER_MASTER
#endif

class LapTimer{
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
        // Master: true when no ping session is active (ready for a new PingInit).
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
        SX1262 radio = new Module(11, A2, A1, A3);  //TODO: correct way to init this

        // PingPong()
        struct {
            int transmissionState = RADIOLIB_ERR_NONE; // save transmission states between loops
            bool transmitFlag = false; // flag to indicate transmission or reception state
            volatile bool operationDone = false; // flag to indicate that a packet was sent or received
            int state;
        } PingPongVarible;

        // Ping()
        struct {
            int transmissionState = RADIOLIB_ERR_NONE; // save transmission states between loops
            bool transmitFlag = false; // true: last IRQ was TX done; false: last IRQ was RX done
            volatile bool operationDone = false; // flag to indicate that a packet was sent or received
            int state;
            uint8_t dataLength;
            uint8_t repeat;
            uint8_t seq;           // current ping index (0 .. repeat-1)
            uint16_t okCount;
            uint16_t lostCount;
            bool pingComplete = true; // master: false while a run is in progress; true when idle / finished
            bool stampTimestampHeader = false;
            uint8_t txBuf[256];
            uint8_t rxBuf[256];
        } PingVarible;
    };