#include <TeensyThreads.h>
#include <main.h>
#include "LapTimerClock.h"
#include "LapTimerConsole.h"
#include "RadioCommands.h"
#include "SdLog.h"
#include "SerialLog.h"
#include "SettingsStore.h"

LapTimer LT;
LapTimerConsole gLapTimerConsole;

void onRadioDio1(void) {
    LT.PingSetFlag();
}

void threadRadio(void* /*arg*/) {
    static bool slaveEchoArmed = false;
    static SettingsStore::Role lastRole = SettingsStore::Role::Master;

    for (;;) {
        SettingsStore::Role role = SettingsStore::role();
        if (role != lastRole) {
            slaveEchoArmed = false;
            lastRole = role;
        }

        LT.pollRadioInitAutoRetry();

        if (SettingsStore::isSlave()) {
            if (LT.isRadioReady()) {
                if (!slaveEchoArmed) {
                    LT.PingInit(onRadioDio1, LapTimerConsole::kDefaultPingPayloadBytes, LapTimerConsole::kDefaultPingRepeat);
                    slaveEchoArmed = true;
                }
            } else {
                slaveEchoArmed = false;
            }
        } else {
            slaveEchoArmed = false;
        }

        RadioCommands::drainAll();
        LT.PingLoop();
        threads.yield();
    }
}

void threadSerial(void* /*arg*/) {
    for (;;) {
        SerialLog::flush();
        gLapTimerConsole.poll();
        threads.yield();
    }
}

void threadSdLog(void* /*arg*/) {
    for (;;) {
        SdLog::flush();
        threads.yield();
    }
}

void setup() {
    Serial.begin(115200);

    (void)SettingsStore::begin();

    LapTimerClock::begin();
    SerialLog::begin();
    SettingsStore::emitBootEvents();
    SdLog::begin();

    LT.init();

    RadioCommands::begin(&LT, onRadioDio1);
    gLapTimerConsole.begin(&LT, onRadioDio1);
    gLapTimerConsole.printHelp();

    threads.setSliceMillis(2);
    int idRadio = threads.addThread(threadRadio, nullptr, 10240);
    int idSerial = threads.addThread(threadSerial, nullptr, 8192);
    int idSd = threads.addThread(threadSdLog, nullptr, 8192);
    if (idRadio >= 0) {
        threads.setTimeSlice(idRadio, 4);
    }
    if (idSerial >= 0) {
        threads.setTimeSlice(idSerial, 2);
    }
    if (idSd >= 0) {
        threads.setTimeSlice(idSd, 1);
    }
}

void loop() {
    threads.yield();
}
