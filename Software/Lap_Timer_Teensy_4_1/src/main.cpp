#include <TeensyThreads.h>
#include <main.h>
#include "LapTimerClock.h"
#include "LapTimerConsole.h"
#include "RadioCommands.h"
#include "SerialLog.h"

LapTimer LT;
LapTimerConsole gLapTimerConsole;

void onRadioDio1(void) {
    LT.PingSetFlag();
}

void threadRadio(void* /*arg*/) {
    for (;;) {
        LT.pollRadioInitAutoRetry();

        #if defined(LAP_TIMER_SLAVE)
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

        RadioCommands::drainAll();
        LT.PingLoop();
        threads.yield();
    }
}

void threadSerial(void* /*arg*/) {
    for (;;) {
        SerialLog::flush();
        #if defined(LAP_TIMER_MASTER)
            gLapTimerConsole.poll();
        #endif
        threads.yield();
    }
}

void setup() {
    Serial.begin(115200);

    LapTimerClock::begin();
    SerialLog::begin();

    LT.init();

    RadioCommands::begin(&LT, onRadioDio1);

    #if defined(LAP_TIMER_MASTER)
        gLapTimerConsole.begin(&LT, onRadioDio1);
        gLapTimerConsole.printHelp();
    #endif

    threads.setSliceMillis(2);
    threads.addThread(threadRadio, nullptr, 10240);
    threads.addThread(threadSerial, nullptr, 8192);
}

void loop() {
    threads.yield();
}
