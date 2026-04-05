#include <main.h>
#include "LapTimerConsole.h"

LapTimer LT;
LapTimerConsole gLapTimerConsole;

void onRadioDio1(void) {
    LT.PingSetFlag();
}

void setup() {
    Serial.begin(115200);

    LT.init();

    #if defined(LAP_TIMER_MASTER)
        gLapTimerConsole.begin(&LT, onRadioDio1);
        gLapTimerConsole.printHelp();
    #endif
}

void loop() {
    LT.pollRadioInitAutoRetry();

    #if defined(LAP_TIMER_MASTER)
        gLapTimerConsole.poll();
    #elif defined(LAP_TIMER_SLAVE)
        static bool slaveEchoArmed = false;
        if (LT.isRadioReady()) {
            if (!slaveEchoArmed) {
                LT.PingInit(onRadioDio1, LapTimerConsole::kDefaultPingPayloadBytes, LapTimerConsole::kDefaultPingRepeat);
                slaveEchoArmed = true;
            }
        } else {
            slaveEchoArmed = false;
        }
    #endif

    LT.PingLoop();
}
