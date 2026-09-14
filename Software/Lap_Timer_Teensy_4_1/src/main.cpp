#include <TeensyThreads.h>
#include <main.h>
#include "LapTimerClock.h"
#include "LapTimerConsole.h"
#include "RadioCommands.h"
#include "SdLog.h"
#include "SerialLog.h"
#include "SettingsStore.h"
#include "Photoeye.h"
#include "SyncGpioLab.h"
#include "lorawan/LwStack.h"

LapTimer LT;
LapTimerConsole gLapTimerConsole;

void onRadioDio1(void) {
    LwStack::instance().onRadioIrq();
}

void threadRadio(void* /*arg*/) {
    static SettingsStore::Role lastRole = SettingsStore::Role::Master;

    for (;;) {
        SettingsStore::Role role = SettingsStore::role();
        if (role != lastRole) {
            lastRole = role;
            if (LT.isRadioReady()) {
                (void)LwStack::instance().reinitRadio();
                LwStack::instance().phy().setDio1Action(onRadioDio1);
            }
            SyncGpioLab::begin();
            Photoeye::begin();
        }

        LT.pollRadioInitAutoRetry();

        RadioCommands::drainAll();
        LwStack::instance().poll();
        SyncGpioLab::poll();
        Photoeye::poll();
        LT.pollRadioHealth();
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
    SyncGpioLab::begin();
    Photoeye::begin();

    LT.init();
    LT.setDio1Action(onRadioDio1);
    LwStack::instance().phy().setDio1Action(onRadioDio1);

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
