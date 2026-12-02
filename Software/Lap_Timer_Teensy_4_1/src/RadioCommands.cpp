#include "RadioCommands.h"

#include "BootFsm.h"
#include "LapTimer.h"
#include "SerialLog.h"
#include "SettingsStore.h"
#include "lorawan/LwStack.h"
#include "lorawan/mac/LwLinkProbe.h"
#include "lorawan/mac/LwJoinRetry.h"

#include <string.h>

LapTimer* RadioCommands::sLt_ = nullptr;
void (*RadioCommands::sDio1_)(void) = nullptr;
RadioCommands::Item RadioCommands::sQ_[RadioCommands::kCapacity];
size_t RadioCommands::sHead_ = 0;
size_t RadioCommands::sTail_ = 0;
Threads::Mutex RadioCommands::sMutex_;

void RadioCommands::begin(LapTimer* lt, void (*dio1Callback)(void)) {
    sLt_ = lt;
    sDio1_ = dio1Callback;
    sHead_ = sTail_ = 0;
}

bool RadioCommands::pushInit() {
    Threads::Scope lock(sMutex_);
    size_t next = (sHead_ + 1) % kCapacity;
    if (next == sTail_) {
        return false;
    }
    sQ_[sHead_] = Item{};
    sQ_[sHead_].type = Type::Init;
    sHead_ = next;
    return true;
}

bool RadioCommands::pushJoin() {
    Threads::Scope lock(sMutex_);
    size_t next = (sHead_ + 1) % kCapacity;
    if (next == sTail_) {
        return false;
    }
    sQ_[sHead_] = Item{};
    sQ_[sHead_].type = Type::Join;
    sHead_ = next;
    return true;
}

bool RadioCommands::pushAbp() {
    Threads::Scope lock(sMutex_);
    size_t next = (sHead_ + 1) % kCapacity;
    if (next == sTail_) {
        return false;
    }
    sQ_[sHead_] = Item{};
    sQ_[sHead_].type = Type::Abp;
    sHead_ = next;
    return true;
}

bool RadioCommands::pushUplink(uint8_t fPort, const uint8_t* payload, uint8_t len, bool confirmed) {
    Threads::Scope lock(sMutex_);
    size_t next = (sHead_ + 1) % kCapacity;
    if (next == sTail_) {
        return false;
    }
    if (len > sizeof(sQ_[0].payload)) {
        return false;
    }
    sQ_[sHead_] = Item{};
    sQ_[sHead_].type = Type::Uplink;
    sQ_[sHead_].fPort = fPort;
    sQ_[sHead_].len = len;
    sQ_[sHead_].confirmed = confirmed;
    if (len > 0 && payload != nullptr) {
        memcpy(sQ_[sHead_].payload, payload, len);
    }
    sHead_ = next;
    return true;
}

bool RadioCommands::pushDownlink(uint32_t devAddr, uint8_t fPort, const uint8_t* payload, uint8_t len) {
    Threads::Scope lock(sMutex_);
    size_t next = (sHead_ + 1) % kCapacity;
    if (next == sTail_) {
        return false;
    }
    if (len > sizeof(sQ_[0].payload)) {
        return false;
    }
    sQ_[sHead_] = Item{};
    sQ_[sHead_].type = Type::Downlink;
    sQ_[sHead_].devAddr = devAddr;
    sQ_[sHead_].fPort = fPort;
    sQ_[sHead_].len = len;
    if (len > 0 && payload != nullptr) {
        memcpy(sQ_[sHead_].payload, payload, len);
    }
    sHead_ = next;
    return true;
}

bool RadioCommands::pushLinkCheckInterval(uint32_t intervalMs) {
    Threads::Scope lock(sMutex_);
    size_t next = (sHead_ + 1) % kCapacity;
    if (next == sTail_) {
        return false;
    }
    sQ_[sHead_] = Item{};
    sQ_[sHead_].type = Type::LinkCheckInterval;
    sQ_[sHead_].intervalMs = intervalMs;
    sHead_ = next;
    return true;
}

bool RadioCommands::pushLinkLost(uint32_t linkLostMs) {
    Threads::Scope lock(sMutex_);
    size_t next = (sHead_ + 1) % kCapacity;
    if (next == sTail_) {
        return false;
    }
    sQ_[sHead_] = Item{};
    sQ_[sHead_].type = Type::LinkLost;
    sQ_[sHead_].intervalMs = linkLostMs;
    sHead_ = next;
    return true;
}

bool RadioCommands::pushAutoJoin(uint8_t enabled) {
    Threads::Scope lock(sMutex_);
    size_t next = (sHead_ + 1) % kCapacity;
    if (next == sTail_) {
        return false;
    }
    sQ_[sHead_] = Item{};
    sQ_[sHead_].type = Type::AutoJoin;
    sQ_[sHead_].autoJoin = (enabled != 0) ? 1u : 0u;
    sHead_ = next;
    return true;
}

bool RadioCommands::pushApplyCredentials() {
    Threads::Scope lock(sMutex_);
    size_t next = (sHead_ + 1) % kCapacity;
    if (next == sTail_) {
        return false;
    }
    sQ_[sHead_] = Item{};
    sQ_[sHead_].type = Type::ApplyCredentials;
    sHead_ = next;
    return true;
}

bool RadioCommands::pushProvisionOtaa(const uint8_t devEui[8]) {
    Threads::Scope lock(sMutex_);
    size_t next = (sHead_ + 1) % kCapacity;
    if (next == sTail_) {
        return false;
    }
    sQ_[sHead_] = Item{};
    sQ_[sHead_].type = Type::ProvisionOtaa;
    memcpy(sQ_[sHead_].devEui, devEui, 8);
    sHead_ = next;
    return true;
}

bool RadioCommands::pushReset() {
    Threads::Scope lock(sMutex_);
    size_t next = (sHead_ + 1) % kCapacity;
    if (next == sTail_) {
        return false;
    }
    sQ_[sHead_] = Item{};
    sQ_[sHead_].type = Type::Reset;
    sHead_ = next;
    return true;
}

void RadioCommands::drainAll() {
    for (;;) {
        Item it;
        {
            Threads::Scope lock(sMutex_);
            if (sTail_ == sHead_) {
                return;
            }
            it = sQ_[sTail_];
            sTail_ = (sTail_ + 1) % kCapacity;
        }
        if (sLt_ == nullptr || sDio1_ == nullptr) {
            continue;
        }
        if (it.type != Type::Reset && !BootFsm::acceptsRadioCommands()) {
            Threads::Scope lock(sMutex_);
            sTail_ = (sTail_ + kCapacity - 1) % kCapacity;
            return;
        }
        if (it.type == Type::Init) {
            (void)sLt_->initRadioWithRetries();
            LwStack::instance().phy().setDio1Action(sDio1_);
        } else if (it.type == Type::Join) {
            LwMac::Status st = LwStack::instance().join();
            SerialLog::eventMsgInt("lw_join", "status", static_cast<int32_t>(st));
        } else if (it.type == Type::Abp) {
            LwMac::Status st = LwStack::instance().activateAbpFromSettings();
            SerialLog::eventMsgInt("lw_abp", "status", static_cast<int32_t>(st));
        } else if (it.type == Type::Uplink) {
            LwMac::Status st = LwStack::instance().uplink(it.payload, it.len, it.fPort, it.confirmed);
            SerialLog::eventMsgInt("lw_uplink", "status", static_cast<int32_t>(st));
        } else if (it.type == Type::Downlink) {
            LwMac::Status st = LwStack::instance().queueDownlink(it.devAddr, it.payload, it.len, it.fPort);
            SerialLog::eventMsgInt("lw_downlink", "status", static_cast<int32_t>(st));
        } else if (it.type == Type::LinkCheckInterval) {
            (void)SettingsStore::setLinkCheckIntervalAndSave(it.intervalMs);
            LwLinkProbe::resetSession();
            if (LwStack::instance().endDevice().isJoined()) {
                LwLinkProbe::onJoined();
            }
            SerialLog::eventLinkProbeCfg(it.intervalMs);
        } else if (it.type == Type::LinkLost) {
            (void)SettingsStore::setLinkLostAndSave(it.intervalMs);
            SerialLog::eventLwLinkLostCfg(it.intervalMs);
        } else if (it.type == Type::AutoJoin) {
            (void)SettingsStore::setAutoJoinAndSave(it.autoJoin);
            LwJoinRetry::resetTimer(LwStack::instance().endDevice());
            SerialLog::eventLwAutoJoinCfg(it.autoJoin);
        } else if (it.type == Type::ApplyCredentials) {
            LwStack::instance().applyCredentials();
            SerialLog::eventMsg("lw_credentials", "applied");
        } else if (it.type == Type::ProvisionOtaa) {
            LwMac::Status st = LwStack::instance().provisionOtaaDevEui(it.devEui);
            SerialLog::eventMsgInt("lw_provision_otaa", "status", static_cast<int32_t>(st));
        } else if (it.type == Type::Reset) {
            if (!SettingsStore::factoryResetAndSave()) {
                SerialLog::eventInitFail("save_failed");
            } else {
                LwLinkProbe::resetSession();
                BootFsm::requestLoadSd();
                SerialLog::eventDeviceInfo();
                SerialLog::eventResetOk();
            }
        }
    }
}
