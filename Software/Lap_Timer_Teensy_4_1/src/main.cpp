#include <TeensyThreads.h>
#include <main.h>
#include "BootFsm.h"
#include "LapTimerClock.h"
#include "LapTimerConsole.h"
#include "Photoeye.h"
#include "RadioCommands.h"
#include "SdLog.h"
#include "SerialLog.h"
#include "SettingsStore.h"
#include "SyncGpioLab.h"
#include "lorawan/LwStack.h"

LapTimer LT;
LapTimerConsole gLapTimerConsole;

void onRadioDio1(void) {
    LwStack::instance().onRadioIrq();
}

void threadRadio(void* /*arg*/) {
    for (;;) {
        const bool stack = BootFsm::poll(LT, onRadioDio1);
        RadioCommands::drainAll();
        if (stack && BootFsm::isRunning()) {
            LwStack::instance().poll();
            SyncGpioLab::poll();
            Photoeye::poll();
            LT.pollRadioHealth();
            if (!LT.isRadioReady()) {
                BootFsm::onRadioFault();
            }
        }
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

    // InitHw: serial only. SD mount, role pins, and LoRaWAN start in BootFsm.
    SettingsStore::prepare();
    LapTimerClock::begin();
    SerialLog::begin();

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
