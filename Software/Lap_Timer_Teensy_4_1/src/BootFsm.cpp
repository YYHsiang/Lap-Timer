#include "BootFsm.h"

#include "LapTimer.h"
#include "Photoeye.h"
#include "SettingsStore.h"
#include "SdLog.h"
#include "SerialLog.h"
#include "SyncGpioLab.h"
#include "LapTimerClock.h"
#include "lorawan/LwStack.h"

namespace BootFsm {

namespace {

constexpr uint32_t kMountPeriodMs = 500;

volatile Phase phase_ = Phase::LoadSd;
volatile bool reloadRequested_ = false;
uint32_t nextMountMs_ = 0;
bool mountFailLogged_ = false;
bool radioBringupStarted_ = false;
SettingsStore::Role roleAtRadio_ = SettingsStore::Role::Master;

void enterStartRadio_() {
    phase_ = Phase::StartRadio;
    radioBringupStarted_ = false;
}

void enterLoadSd_() {
    phase_ = Phase::LoadSd;
    nextMountMs_ = 0;
    radioBringupStarted_ = false;
    mountFailLogged_ = false;
}

} // namespace

Phase phase() {
    return phase_;
}

void requestLoadSd() {
    reloadRequested_ = true;
}

bool isRunning() {
    return phase_ == Phase::Run && !reloadRequested_;
}

bool acceptsRadioCommands() {
    return !reloadRequested_ && (phase_ == Phase::StartRadio || phase_ == Phase::Run);
}

void onRadioFault() {
    if (phase_ != Phase::Run) {
        return;
    }
    enterStartRadio_();
}

bool poll(LapTimer& lt, void (*dio1)(void)) {
    if (reloadRequested_) {
        reloadRequested_ = false;
        enterLoadSd_();
    }

    for (;;) {
        switch (phase_) {
        case Phase::LoadSd: {
            const uint32_t now = millis();
            if (nextMountMs_ != 0 && static_cast<int32_t>(now - nextMountMs_) < 0) {
                return false;
            }
            nextMountMs_ = now + kMountPeriodMs;
            if (!SettingsStore::tryMount()) {
                if (!mountFailLogged_) {
                    SerialLog::eventMsg("sd_error", "mount_failed");
                    mountFailLogged_ = true;
                }
                return false;
            }
            if (!SettingsStore::loadFromCard()) {
                return false;
            }
            SettingsStore::emitBootEvents();
            if (!SettingsStore::initialized()) {
                phase_ = Phase::WaitSetup;
                return false;
            }
            enterStartRadio_();
            break;
        }
        case Phase::WaitSetup:
            // Stay here until init calls requestLoadSd() after save_() returns.
            // Reloading on the initialized flag races that save and wipes the new code.
            return false;
        case Phase::StartRadio:
            if (!radioBringupStarted_) {
                radioBringupStarted_ = true;
                roleAtRadio_ = SettingsStore::role();
                LapTimerClock::begin();
                SdLog::begin();
                SyncGpioLab::begin();
                Photoeye::begin();
                lt.setDio1Action(dio1);
                (void)lt.init();
                LwStack::instance().phy().setDio1Action(dio1);
            }
            if (SettingsStore::role() != roleAtRadio_) {
                radioBringupStarted_ = false;
                break;
            }
            if (lt.isRadioReady()) {
                phase_ = Phase::Run;
                return true;
            }
            lt.pollRadioInitAutoRetry();
            return false;
        case Phase::Run:
            if (SettingsStore::role() != roleAtRadio_) {
                enterStartRadio_();
                break;
            }
            return true;
        }
    }
}

} // namespace BootFsm
