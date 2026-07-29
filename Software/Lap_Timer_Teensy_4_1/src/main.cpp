#include <TeensyThreads.h>
#include <main.h>
#include "LapTimerClock.h"
#include "LapTimerConsole.h"
#include "RadioCommands.h"
#include "SdLog.h"
#include "SerialLog.h"
#include "SettingsStore.h"
#include "lorawan/LwStack.h"

LapTimer LT;
LapTimerConsole gLapTimerConsole;

void onRadioDio1(void) {
    // Legacy ping path flag + LoRaWAN stack IRQ.
    LT.PingSetFlag();
    LwStack::instance().onRadioIrq();
}

void threadRadio(void* /*arg*/) {
    static SettingsStore::Role lastRole = SettingsStore::Role::Master;

    for (;;) {
        SettingsStore::Role role = SettingsStore::role();
        if (role != lastRole) {
            lastRole = role;
            // Role change: re-init stack listen / identity side.
            if (LT.isRadioReady()) {
                (void)LwStack::instance().reinitRadio();
                LwStack::instance().phy().setDio1Action(onRadioDio1);
            }
        }

        LT.pollRadioInitAutoRetry();

        RadioCommands::drainAll();
        // LoRaWAN Class A ED / Master NS poll.
        // Ref: LoRaWAN TS001-1.0.3 §3.3.1 Class A
        LwStack::instance().poll();
        // Gated legacy ping: only runs when a ping session was explicitly started.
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
