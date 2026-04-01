#include <RadioLib.h>

#define LAP_TIMER_MASTER
//#define LAP_TIMER_SLAVE

class LapTimer{
    public:
        void init(void);
        void PingPongInit(void* Dio1Callback);
        void PingPongLoop(void);
        void PingPongSetFlag(void);

    private:
        SX1262 radio = new Module(11, A2, A1, A3);  //TODO: correct way to init this

        // PingPong()
        struct {
            int transmissionState = RADIOLIB_ERR_NONE; // save transmission states between loops
            bool transmitFlag = false; // flag to indicate transmission or reception state
            volatile bool operationDone = false; // flag to indicate that a packet was sent or received
            int state;
        } PingPongVarible;
    };