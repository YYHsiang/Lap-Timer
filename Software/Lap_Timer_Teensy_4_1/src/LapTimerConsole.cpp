#include "LapTimerConsole.h"
#include "LapTimerClock.h"
#include "RadioCommands.h"
#include "BootFsm.h"
#include "SerialLog.h"
#include "SettingsStore.h"
#include "SyncGpioLab.h"
#include "lorawan/LwStack.h"
#include "lorawan/mac/LwLinkProbe.h"
#include "lorawan/mac/LwTimeSync.h"
#include <LapTimer.h>
#include <stdlib.h>
#include <string.h>

void LapTimerConsole::begin(LapTimer* lapTimer, void (*dio1Callback)(void)) {
    lt_ = lapTimer;
    dio1_ = dio1Callback;
    lineLen_ = 0;
}

void LapTimerConsole::printHelp() {
    SerialLog::eventHelp();
}

char* LapTimerConsole::skipSpaces_(char* s) {
    while (*s == ' ' || *s == '\t') {
        s++;
    }
    return s;
}

bool LapTimerConsole::lineStartsWith_(const char* line, const char* prefix) {
    return strncmp(line, prefix, strlen(prefix)) == 0;
}

void LapTimerConsole::tryLwLinkCheck_(char* args) {
    args = skipSpaces_(args);
    if (*args == '\0') {
        SerialLog::eventLinkProbeCfg(SettingsStore::linkCheckIntervalMs());
        return;
    }
    long ms = strtol(args, &args, 10);
    if (ms < 0) {
        SerialLog::eventSerialUnknown();
        return;
    }
    if (!RadioCommands::pushLinkCheckInterval(static_cast<uint32_t>(ms))) {
        SerialLog::eventRadioCmdDropped();
    }
}

void LapTimerConsole::tryLwLinkLost_(char* args) {
    args = skipSpaces_(args);
    if (*args == '\0') {
        SerialLog::eventLwLinkLostCfg(SettingsStore::linkLostMs());
        return;
    }
    long ms = strtol(args, &args, 10);
    if (ms < 0) {
        SerialLog::eventSerialUnknown();
        return;
    }
    if (!RadioCommands::pushLinkLost(static_cast<uint32_t>(ms))) {
        SerialLog::eventRadioCmdDropped();
    }
}

bool LapTimerConsole::parseHexByte_(const char*& p, uint8_t& out) {
    auto nib = [](char c) -> int {
        if (c >= '0' && c <= '9') {
            return c - '0';
        }
        if (c >= 'a' && c <= 'f') {
            return c - 'a' + 10;
        }
        if (c >= 'A' && c <= 'F') {
            return c - 'A' + 10;
        }
        return -1;
    };
    int hi = nib(p[0]);
    int lo = nib(p[1]);
    if (hi < 0 || lo < 0) {
        return false;
    }
    out = static_cast<uint8_t>((hi << 4) | lo);
    p += 2;
    return true;
}

void LapTimerConsole::tryLwJoin_() {
    if (!SettingsStore::isSlave()) {
        SerialLog::eventMsg("lw_join", "slave_only");
        return;
    }
    if (!lt_->isRadioReady()) {
        SerialLog::eventSerialRadioNotReady();
        return;
    }
    if (!RadioCommands::pushJoin()) {
        SerialLog::eventRadioCmdDropped();
    }
}

void LapTimerConsole::tryLwAutoJoin_(char* args) {
    args = skipSpaces_(args);
    if (*args == '\0') {
        SerialLog::eventLwAutoJoinCfg(SettingsStore::autoJoin());
        return;
    }
    long v = strtol(args, &args, 10);
    if (v < 0) {
        SerialLog::eventSerialUnknown();
        return;
    }
    if (!RadioCommands::pushAutoJoin(static_cast<uint8_t>(v != 0 ? 1 : 0))) {
        SerialLog::eventRadioCmdDropped();
    }
}

/** Legacy alias: lw join interval <n> → autoJoin (non-zero → 1). */
void LapTimerConsole::tryLwJoinInterval_(char* args) {
    args = skipSpaces_(args);
    if (*args == '\0') {
        SerialLog::eventLwAutoJoinCfg(SettingsStore::autoJoin());
        return;
    }
    long ms = strtol(args, &args, 10);
    if (ms < 0) {
        SerialLog::eventSerialUnknown();
        return;
    }
    if (!RadioCommands::pushAutoJoin(static_cast<uint8_t>(ms != 0 ? 1 : 0))) {
        SerialLog::eventRadioCmdDropped();
    }
}

void LapTimerConsole::tryLwSet_(char* args) {
    args = skipSpaces_(args);
    const char* rejected = args;
    if (lineStartsWith_(args, "appeui")) {
        args = skipSpaces_(args + 6);
        if (strlen(args) != 16) {
            SerialLog::eventSerialUnknown(rejected);
            return;
        }
        if (!SettingsStore::setJoinEuiAndSave(args)) {
            SerialLog::eventSerialUnknown(rejected);
            return;
        }
        if (!RadioCommands::pushApplyCredentials()) {
            SerialLog::eventRadioCmdDropped();
        }
        SerialLog::eventMsg("lw_join_eui", SettingsStore::joinEuiHex());
        return;
    }
    if (lineStartsWith_(args, "appkey")) {
        args = skipSpaces_(args + 6);
        if (strlen(args) != 32) {
            SerialLog::eventSerialUnknown(rejected);
            return;
        }
        if (!SettingsStore::setAppKeyAndSave(args)) {
            SerialLog::eventSerialUnknown(rejected);
            return;
        }
        if (!RadioCommands::pushApplyCredentials()) {
            SerialLog::eventRadioCmdDropped();
        }
        SerialLog::eventMsg("lw_app_key", "updated");
        return;
    }
    if (lineStartsWith_(args, "ul ")) {
        args = skipSpaces_(args + 3);
        if (lineStartsWith_(args, "hop")) {
            args = skipSpaces_(args + 3);
            if (*args == '\0') {
                SerialLog::eventMsgInt("lw_ul_hop", "hop", SettingsStore::ulHop() ? 1 : 0);
                return;
            }
            long v = strtol(args, &args, 10);
            if (v != 0 && v != 1) {
                SerialLog::eventSerialUnknown(rejected);
                return;
            }
            if (!SettingsStore::setUlHopAndSave(v == 1)) {
                SerialLog::eventSerialUnknown(rejected);
                return;
            }
            SerialLog::eventMsgInt("lw_ul_hop", "hop", SettingsStore::ulHop() ? 1 : 0);
            return;
        }
        if (lineStartsWith_(args, "channel")) {
            args = skipSpaces_(args + 7);
            if (*args == '\0') {
                SerialLog::eventMsgInt("lw_ul_channel", "ch", (int32_t)SettingsStore::ulChannel());
                return;
            }
            long v = strtol(args, &args, 10);
            if (v < 0 || v > 255) {
                SerialLog::eventSerialUnknown(rejected);
                return;
            }
            if (!SettingsStore::setUlChannelAndSave(static_cast<uint8_t>(v))) {
                SerialLog::eventSerialUnknown(rejected);
                return;
            }
            // Master listen / RX2 follow operating channel — reinit radio stack.
            if (!RadioCommands::pushInit()) {
                SerialLog::eventRadioCmdDropped();
            }
            SerialLog::eventMsgInt("lw_ul_channel", "ch", (int32_t)SettingsStore::ulChannel());
            return;
        }
        SerialLog::eventSerialUnknown(rejected);
        return;
    }
    if (lineStartsWith_(args, "dr")) {
        args = skipSpaces_(args + 2);
        if (*args == '\0') {
            SerialLog::eventMsgInt("lw_tx_dr", "dr", (int32_t)SettingsStore::txDr());
            return;
        }
        long v = strtol(args, &args, 10);
        if (v < 0 || v > 5) {
            SerialLog::eventSerialUnknown(rejected);
            return;
        }
        if (!SettingsStore::setTxDrAndSave(static_cast<uint8_t>(v))) {
            SerialLog::eventSerialUnknown(rejected);
            return;
        }
        if (SettingsStore::isMaster()) {
            LwStack::instance().networkServer().requestLinkAdrAll();
            if (!RadioCommands::pushInit()) {
                SerialLog::eventRadioCmdDropped();
            }
        }
        SerialLog::eventMsgInt("lw_tx_dr", "dr", (int32_t)SettingsStore::txDr());
        return;
    }
    if (lineStartsWith_(args, "txpower")) {
        args = skipSpaces_(args + 7);
        if (*args == '\0') {
            SerialLog::eventMsgInt("lw_tx_power", "pwr", (int32_t)SettingsStore::txPower());
            return;
        }
        long v = strtol(args, &args, 10);
        if (v < 0 || v > 7) {
            SerialLog::eventSerialUnknown(rejected);
            return;
        }
        if (!SettingsStore::setTxPowerAndSave(static_cast<uint8_t>(v))) {
            SerialLog::eventSerialUnknown(rejected);
            return;
        }
        if (SettingsStore::isMaster()) {
            LwStack::instance().networkServer().requestLinkAdrAll();
            if (!RadioCommands::pushInit()) {
                SerialLog::eventRadioCmdDropped();
            }
        }
        SerialLog::eventMsgInt("lw_tx_power", "pwr", (int32_t)SettingsStore::txPower());
        return;
    }
    if (lineStartsWith_(args, "nbtrans")) {
        args = skipSpaces_(args + 7);
        if (*args == '\0') {
            SerialLog::eventMsgInt("lw_nb_trans", "n", (int32_t)SettingsStore::nbTrans());
            return;
        }
        long v = strtol(args, &args, 10);
        if (v < 1 || v > 15) {
            SerialLog::eventSerialUnknown(rejected);
            return;
        }
        if (!SettingsStore::setNbTransAndSave(static_cast<uint8_t>(v))) {
            SerialLog::eventSerialUnknown(rejected);
            return;
        }
        if (SettingsStore::isMaster()) {
            LwStack::instance().networkServer().requestLinkAdrAll();
        }
        SerialLog::eventMsgInt("lw_nb_trans", "n", (int32_t)SettingsStore::nbTrans());
        return;
    }
    SerialLog::eventSerialUnknown(rejected);
}

void LapTimerConsole::tryLwProvisionOtaa_(char* args) {
    if (!SettingsStore::isMaster()) {
        SerialLog::eventMsg("lw_provision_otaa", "master_only");
        return;
    }
    args = skipSpaces_(args);
    if (strlen(args) != 16) {
        SerialLog::eventSerialUnknown(args);
        return;
    }
    uint8_t devEui[8]{};
    const char* p = args;
    for (int i = 0; i < 8; i++) {
        if (!parseHexByte_(p, devEui[i])) {
            SerialLog::eventSerialUnknown(args);
            return;
        }
    }
    if (!RadioCommands::pushProvisionOtaa(devEui)) {
        SerialLog::eventRadioCmdDropped();
    }
}

void LapTimerConsole::tryLwAbp_() {
    if (!SettingsStore::isSlave()) {
        SerialLog::eventMsg("lw_abp", "slave_only");
        return;
    }
    if (!RadioCommands::pushAbp()) {
        SerialLog::eventRadioCmdDropped();
    }
}

void LapTimerConsole::tryLwUplink_(char* args) {
    if (!SettingsStore::isSlave()) {
        SerialLog::eventMsg("lw_up", "slave_only");
        return;
    }
    args = skipSpaces_(args);
    long port = 1;
    bool confirmed = false;
    if (strncmp(args, "conf", 4) == 0 && (args[4] == '\0' || args[4] == ' ' || args[4] == '\t')) {
        confirmed = true;
        args += 4;
        args = skipSpaces_(args);
    }
    if (*args != '\0' && *args != '"') {
        port = strtol(args, &args, 10);
        args = skipSpaces_(args);
    }
    if (port < 1 || port > 223) {
        port = 1;
    }

    uint8_t payload[64];
    uint8_t len = 0;
    if (*args == '"') {
        args++;
        while (*args && *args != '"' && len < sizeof(payload)) {
            payload[len++] = static_cast<uint8_t>(*args++);
        }
    } else if (*args != '\0') {
        const char* p = args;
        while (len < sizeof(payload) && p[0] && p[1]) {
            uint8_t b = 0;
            if (!parseHexByte_(p, b)) {
                break;
            }
            payload[len++] = b;
            while (*p == ' ' || *p == '\t') {
                p++;
            }
        }
    } else {
        payload[0] = 'H';
        payload[1] = 'I';
        len = 2;
    }

    if (!lt_->isRadioReady()) {
        SerialLog::eventSerialRadioNotReady();
        return;
    }
    if (!RadioCommands::pushUplink(static_cast<uint8_t>(port), payload, len, confirmed)) {
        SerialLog::eventRadioCmdDropped();
    }
}

void LapTimerConsole::tryLwDownlink_(char* args) {
    if (!SettingsStore::isMaster()) {
        SerialLog::eventMsg("lw_down", "master_only");
        return;
    }
    args = skipSpaces_(args);
    uint32_t addr = strtoul(args, &args, 0);
    args = skipSpaces_(args);
    long port = 1;
    if (*args != '\0' && *args != '"') {
        port = strtol(args, &args, 10);
        args = skipSpaces_(args);
    }
    if (port < 1 || port > 223) {
        port = 1;
    }
    uint8_t payload[64];
    uint8_t len = 0;
    if (*args == '"') {
        args++;
        while (*args && *args != '"' && len < sizeof(payload)) {
            payload[len++] = static_cast<uint8_t>(*args++);
        }
    } else {
        payload[0] = 'O';
        payload[1] = 'K';
        len = 2;
    }
    if (!RadioCommands::pushDownlink(addr, static_cast<uint8_t>(port), payload, len)) {
        SerialLog::eventRadioCmdDropped();
    }
}

void LapTimerConsole::tryLwBand_(char* args) {
    args = skipSpaces_(args);
    if (*args == '\0') {
        SerialLog::eventMsg("lw_band", SettingsStore::bandName());
        return;
    }
    if (strcmp(args, "AS923") == 0 || strcmp(args, "as923") == 0) {
        (void)SettingsStore::setBandAndSave("AS923");
    } else if (strcmp(args, "EU868") == 0 || strcmp(args, "eu868") == 0) {
        (void)SettingsStore::setBandAndSave("EU868");
    } else {
        SerialLog::eventSerialUnknown();
        return;
    }
    SerialLog::eventMsg("lw_band", SettingsStore::bandName());
    if (!RadioCommands::pushInit()) {
        SerialLog::eventRadioCmdDropped();
    }
}

void LapTimerConsole::trySync_(char* args) {
    args = skipSpaces_(args);
    if (lineStartsWith_(args, "gpio")) {
        args = skipSpaces_(args + 4);
        if (lineStartsWith_(args, "arm")) {
            args = skipSpaces_(args + 3);
            if (lineStartsWith_(args, "test")) {
                SyncGpioLab::armTest();
            } else {
                SyncGpioLab::arm();
            }
            return;
        }
        if (lineStartsWith_(args, "fire")) {
            args = skipSpaces_(args + 4);
            if (lineStartsWith_(args, "once")) {
                if (!SyncGpioLab::fireMasterOnce()) {
                    SerialLog::eventMsg("sync_gpio_fire", "master_only");
                }
            } else if (!SyncGpioLab::fireMaster()) {
                SerialLog::eventMsg("sync_gpio_fire", "master_only");
            }
            return;
        }
        if (lineStartsWith_(args, "disarm")) {
            SyncGpioLab::disarm();
            return;
        }
        SerialLog::eventSerialUnknown();
        return;
    }
    if (lineStartsWith_(args, "pathdelay")) {
        args = skipSpaces_(args + 9);
        if (*args == '\0') {
            SerialLog::eventMsgInt("sync_path_delay", "us", static_cast<int32_t>(LwTimeSync::pathDelayUs()));
            return;
        }
        long us = strtol(args, &args, 10);
        if (us < 0) {
            SerialLog::eventSerialUnknown();
            return;
        }
        LwTimeSync::setPathDelayUs(static_cast<uint32_t>(us));
        return;
    }
    if (lineStartsWith_(args, "time")) {
        args = skipSpaces_(args + 4);
        if (*args == '\0') {
            SerialLog::eventSerialUnknown();
            return;
        }
        char* end = nullptr;
        uint64_t t0 = strtoull(args, &end, 10);
        if (end == args) {
            SerialLog::eventSerialUnknown();
            return;
        }
        args = skipSpaces_(end);
        bool hasDrift = false;
        int32_t rate1000 = 0;
        if (*args != '\0') {
            char* driftEnd = nullptr;
            long rate = strtol(args, &driftEnd, 10);
            if (driftEnd == args) {
                SerialLog::eventSerialUnknown();
                return;
            }
            hasDrift = true;
            rate1000 = static_cast<int32_t>(rate);
        }
        if (!LwTimeSync::applySerialTime(t0, hasDrift, rate1000)) {
            SerialLog::eventMsg("sync_time", "no_burst");
        }
        return;
    }
    if (lineStartsWith_(args, "drift")) {
        args = skipSpaces_(args + 5);
        if (lineStartsWith_(args, "pending")) {
            args = skipSpaces_(args + 7);
            if (*args == '\0') {
                SerialLog::eventSerialUnknown();
                return;
            }
            // Host sends measured Δ(slave−master) slope×1000 (signed). Soft-clock correction = −slope.
            long measured = strtol(args, &args, 10);
            LwTimeSync::setPendingDrift1000(static_cast<int32_t>(-measured));
            return;
        }
        if (lineStartsWith_(args, "set")) {
            args = skipSpaces_(args + 3);
            if (*args == '\0') {
                SerialLog::eventSerialUnknown();
                return;
            }
            // Host sends measured Δ slope×1000 (signed). Store soft-clock correction = −slope.
            long measured = strtol(args, &args, 10);
            args = skipSpaces_(args);
            uint64_t anchor = 0;
            if (*args != '\0') {
                anchor = strtoull(args, &args, 10);
            } else {
                (void)LapTimerClock::nowUs();
                uint32_t micros0 = 0;
                LapTimerClock::snapshotAnchors(anchor, micros0);
                (void)micros0;
            }
            LapTimerClock::setDriftCompensation(static_cast<int32_t>(-measured), anchor, true);
            SerialLog::eventSyncDriftApplied(LapTimerClock::driftRate1000(), LapTimerClock::driftAnchorEpochUs(), true);
            return;
        }
        if (lineStartsWith_(args, "clear")) {
            LapTimerClock::clearDriftCompensation(true);
            LwTimeSync::clearPendingDrift();
            SerialLog::eventSyncDriftApplied(0, 0, false);
            return;
        }
        // Query current compensation
        SerialLog::eventSyncDriftApplied(LapTimerClock::driftRate1000(), LapTimerClock::driftAnchorEpochUs(),
                                         LapTimerClock::driftCompensationValid());
        return;
    }
    SerialLog::eventSerialUnknown();
}

void LapTimerConsole::handleLine_(char* line) {
    line = skipSpaces_(line);
    if (*line == '\0') {
        return;
    }

    if (lineStartsWith_(line, "help") || lineStartsWith_(line, "?")) {
        printHelp();
        return;
    }

    if (lineStartsWith_(line, "sync")) {
        trySync_(line + 4);
        return;
    }

    if (strncmp(line, "time", 4) == 0 && (line[4] == '\0' || line[4] == ' ' || line[4] == '\t')) {
        char* rest = line + 4;
        rest = skipSpaces_(rest);
        if (lineStartsWith_(rest, "set")) {
            if (!SettingsStore::isMaster()) {
                SerialLog::eventClockSetFail("master_only");
                return;
            }
            rest += 3;
            rest = skipSpaces_(rest);
            char* p = rest;
            long y = strtol(p, &p, 10);
            long mo = strtol(p, &p, 10);
            long d = strtol(p, &p, 10);
            long h = strtol(p, &p, 10);
            long mi = strtol(p, &p, 10);
            long s = strtol(p, &p, 10);
            long us = 0;
            p = skipSpaces_(p);
            if (*p != '\0') {
                char* start = p;
                char* end = p;
                us = strtol(p, &end, 10);
                if (end == start || us < 0 || us > 999999) {
                    SerialLog::eventClockSetFail("bad_us");
                    return;
                }
                p = skipSpaces_(end);
                if (*p != '\0') {
                    SerialLog::eventClockSetFail("bad_us");
                    return;
                }
            }
            if (LapTimerClock::setDateTime((int)y, (int)mo, (int)d, (int)h, (int)mi, (int)s, (int)us)) {
                SerialLog::eventClockSetOk();
                LapTimerClock::printNow();
            } else {
                SerialLog::eventClockSetFail();
            }
            return;
        }
        LapTimerClock::printNow();
        return;
    }

    if (lineStartsWith_(line, "role")) {
        char* rest = line + 4;
        rest = skipSpaces_(rest);
        if (*rest == '\0') {
            SerialLog::eventMsg("role", SettingsStore::isMaster() ? "master" : "slave");
            return;
        }
        SettingsStore::Role next = SettingsStore::Role::Master;
        if (lineStartsWith_(rest, "master")) {
            next = SettingsStore::Role::Master;
        } else if (lineStartsWith_(rest, "slave")) {
            next = SettingsStore::Role::Slave;
        } else {
            SerialLog::eventSerialUnknown();
            return;
        }

        (void)SettingsStore::setRoleAndSave(next);
        SerialLog::eventRoleSet(SettingsStore::isMaster() ? "master" : "slave");
        return;
    }

    if (lineStartsWith_(line, "settings")) {
        char* rest = line + 8;
        rest = skipSpaces_(rest);
        if (*rest != '\0') {
            SerialLog::eventSerialUnknown();
            return;
        }
        SerialLog::eventSettingsDump();
        return;
    }

    if (lineStartsWith_(line, "status")) {
        char* rest = line + 6;
        rest = skipSpaces_(rest);
        if (*rest != '\0') {
            SerialLog::eventSerialUnknown();
            return;
        }
        const bool isMaster = SettingsStore::isMaster();
        const bool radioOk = (lt_ != nullptr) && lt_->isRadioReady();
        const bool lwReady = LwStack::instance().isBegun();
        bool joined = false;
        bool listening = false;
        bool linkOk = false;
        uint32_t devAddr = 0;
        bool hasDevAddr = false;
        if (isMaster) {
            listening = LwStack::instance().networkServer().isListening();
            linkOk = LwStack::instance().networkServer().hasSeenUplink();
        } else if (radioOk) {
            const LwEndDevice& ed = LwStack::instance().endDevice();
            joined = ed.isJoined();
            if (joined) {
                devAddr = ed.session().devAddr;
                hasDevAddr = true;
            }
            linkOk = LwLinkProbe::lastLinkCheckAnsOk();
        }
        SerialLog::eventStatus(SettingsStore::sdOk(), SettingsStore::initialized(), radioOk, lwReady, isMaster, joined,
                               listening, SettingsStore::autoJoin(), linkOk, SettingsStore::bandName(), devAddr,
                               hasDevAddr, LwStack::instance().lastBeginCode());
        return;
    }

    if (lineStartsWith_(line, "device")) {
        char* rest = line + 6;
        rest = skipSpaces_(rest);
        if (*rest == '\0') {
            if (SettingsStore::isSlave() && lt_->isRadioReady()) {
                const LwEndDevice& ed = LwStack::instance().endDevice();
                SerialLog::eventDeviceInfoWithSession(ed.isJoined(), ed.session().devAddr);
            } else {
                SerialLog::eventDeviceInfo();
            }
            return;
        }
        SerialLog::eventSerialUnknown();
        return;
    }

    if (lineStartsWith_(line, "reset")) {
        char* rest = line + 5;
        rest = skipSpaces_(rest);
        if (*rest != '\0') {
            SerialLog::eventSerialUnknown();
            return;
        }
        if (!RadioCommands::pushReset()) {
            SerialLog::eventRadioCmdDropped();
        }
        return;
    }

    if (lineStartsWith_(line, "init")) {
        char* rest = line + 4;
        rest = skipSpaces_(rest);
        SettingsStore::Role next = SettingsStore::Role::Master;
        bool force = false;
        if (lineStartsWith_(rest, "master")) {
            next = SettingsStore::Role::Master;
            rest += 6;
        } else if (lineStartsWith_(rest, "slave")) {
            next = SettingsStore::Role::Slave;
            rest += 5;
        } else {
            SerialLog::eventInitFail("usage");
            return;
        }
        rest = skipSpaces_(rest);
        if (*rest != '\0') {
            if (lineStartsWith_(rest, "force")) {
                rest += 5;
                rest = skipSpaces_(rest);
                if (*rest != '\0') {
                    SerialLog::eventInitFail("usage");
                    return;
                }
                force = true;
            } else {
                SerialLog::eventInitFail("usage");
                return;
            }
        }
        if (BootFsm::phase() != BootFsm::Phase::WaitSetup && BootFsm::phase() != BootFsm::Phase::Run) {
            SerialLog::eventInitFail("busy");
            return;
        }
        if (SettingsStore::initialized() && !force) {
            SerialLog::eventInitFail("already_initialized");
            return;
        }
        if (!SettingsStore::initializeAndSave(next, force)) {
            SerialLog::eventInitFail("save_failed");
            return;
        }
        SerialLog::eventDeviceInfo();
        SerialLog::eventRoleSet(SettingsStore::isMaster() ? "master" : "slave");
        BootFsm::requestLoadSd();
        return;
    }

    if (lineStartsWith_(line, "radio")) {
        char* rest = line + 5;
        rest = skipSpaces_(rest);
        if (*rest == '\0' || lineStartsWith_(rest, "init")) {
            if (!RadioCommands::pushInit()) {
                SerialLog::eventRadioCmdDropped();
            }
            return;
        }
        SerialLog::eventSerialRadioSubUnknown();
        return;
    }

    if (lineStartsWith_(line, "lw")) {
        char* rest = line + 2;
        rest = skipSpaces_(rest);
        if (lineStartsWith_(rest, "auto")) {
            char* aa = skipSpaces_(rest + 4);
            if (lineStartsWith_(aa, "join")) {
                tryLwAutoJoin_(aa + 4);
                return;
            }
            SerialLog::eventSerialUnknown(line);
            return;
        }
        if (lineStartsWith_(rest, "join")) {
            char* ja = rest + 4;
            ja = skipSpaces_(ja);
            if (lineStartsWith_(ja, "interval")) {
                tryLwJoinInterval_(ja + 8);
                return;
            }
            if (*ja != '\0') {
                SerialLog::eventSerialUnknown(line);
                return;
            }
            tryLwJoin_();
            return;
        }
        if (lineStartsWith_(rest, "abp")) {
            tryLwAbp_();
            return;
        }
        if (lineStartsWith_(rest, "up")) {
            tryLwUplink_(rest + 2);
            return;
        }
        if (lineStartsWith_(rest, "down")) {
            tryLwDownlink_(rest + 4);
            return;
        }
        if (lineStartsWith_(rest, "band")) {
            tryLwBand_(rest + 4);
            return;
        }
        if (lineStartsWith_(rest, "linkcheck")) {
            tryLwLinkCheck_(rest + 9);
            return;
        }
        if (lineStartsWith_(rest, "linklost")) {
            tryLwLinkLost_(rest + 8);
            return;
        }
        if (lineStartsWith_(rest, "set")) {
            tryLwSet_(rest + 3);
            return;
        }
        if (lineStartsWith_(rest, "provision")) {
            char* pa = rest + 9;
            pa = skipSpaces_(pa);
            if (lineStartsWith_(pa, "otaa")) {
                tryLwProvisionOtaa_(pa + 4);
                return;
            }
            SerialLog::eventSerialUnknown(line);
            return;
        }
        SerialLog::eventSerialUnknown(line);
        return;
    }

    SerialLog::eventSerialUnknown(line);
}

void LapTimerConsole::flushLine_() {
    Serial.write('\r');
    Serial.write('\n');
    if (lineLen_ >= kLineMax) {
        lineLen_ = kLineMax - 1;
    }
    lineBuf_[lineLen_] = '\0';
    lineLen_ = 0;
    handleLine_(lineBuf_);
}

void LapTimerConsole::poll() {
    while (Serial.available() > 0) {
        int ic = Serial.read();
        if (ic < 0) {
            break;
        }
        char c = (char)ic;

        if (c == '\r' || c == '\n') {
            flushLine_();
            return;
        }

        if (c == '\b' || c == 0x7F) {
            if (lineLen_ > 0) {
                lineLen_--;
                Serial.print(F("\b \b"));
            }
            continue;
        }

        if ((uint8_t)c >= 32 && (uint8_t)c <= 126) {
            if (lineLen_ < kLineMax - 1) {
                lineBuf_[lineLen_++] = c;
                Serial.write((uint8_t)c);
            } else {
                lineLen_ = 0;
                Serial.println();
                SerialLog::eventSerialLineTooLong();
            }
            continue;
        }
    }
}
