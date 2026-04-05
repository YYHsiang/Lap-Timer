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
    #elif defined(LAP_TIMER_SLAVE)
        LT.PingInit(onRadioDio1, LapTimerConsole::kDefaultPingPayloadBytes, LapTimerConsole::kDefaultPingRepeat);
    #endif
}

void loop() {
    #if defined(LAP_TIMER_MASTER)
        gLapTimerConsole.poll();
    #endif
    LT.PingLoop();
}
