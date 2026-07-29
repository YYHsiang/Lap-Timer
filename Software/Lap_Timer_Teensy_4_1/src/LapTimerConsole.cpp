#include "LapTimerConsole.h"
#include "LapTimerClock.h"
#include "RadioCommands.h"
#include "SerialLog.h"
#include "SettingsStore.h"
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

void LapTimerConsole::tryStartPing_(char* args) {
    if (!SettingsStore::isMaster()) {
        SerialLog::eventMsg("serial_ping_slave", "ping is master-only");
        return;
    }

    args = skipSpaces_(args);
    bool stamp = false;
    if (strncmp(args, "stamp", 5) == 0 && (args[5] == '\0' || args[5] == ' ' || args[5] == '\t')) {
        stamp = true;
        args += 5;
        args = skipSpaces_(args);
    }
    uint8_t len = kDefaultPingPayloadBytes;
    uint8_t rep = kDefaultPingRepeat;

    if (*args != '\0') {
        long a = strtol(args, &args, 10);
        if (a >= 2 && a <= 255) {
            len = (uint8_t)a;
        }
        args = skipSpaces_(args);
        if (*args != '\0') {
            long b = strtol(args, nullptr, 10);
            if (b >= 1 && b <= 255) {
                rep = (uint8_t)b;
            }
        }
    }

    if (!lt_->isRadioReady()) {
        SerialLog::eventSerialRadioNotReady();
        return;
    }

    if (!lt_->pingMasterIdle()) {
        SerialLog::eventSerialPingBusy();
        return;
    }

    SerialLog::eventSerialStartingPing();
    if (!RadioCommands::pushPing(len, rep, stamp)) {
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

void LapTimerConsole::handleLine_(char* line) {
    line = skipSpaces_(line);
    if (*line == '\0') {
        return;
    }

    if (lineStartsWith_(line, "help") || lineStartsWith_(line, "?")) {
        printHelp();
        return;
    }

    if (strncmp(line, "time", 4) == 0 && (line[4] == '\0' || line[4] == ' ' || line[4] == '\t')) {
        char* rest = line + 4;
        rest = skipSpaces_(rest);
        if (lineStartsWith_(rest, "set")) {
            rest += 3;
            rest = skipSpaces_(rest);
            char* p = rest;
            long y = strtol(p, &p, 10);
            long mo = strtol(p, &p, 10);
            long d = strtol(p, &p, 10);
            long h = strtol(p, &p, 10);
            long mi = strtol(p, &p, 10);
            long s = strtol(p, &p, 10);
            if (LapTimerClock::setDateTime((int)y, (int)mo, (int)d, (int)h, (int)mi, (int)s)) {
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

        if (SettingsStore::isMaster() && next == SettingsStore::Role::Slave && !lt_->pingMasterIdle()) {
            SerialLog::eventRoleBusy();
            return;
        }

        (void)SettingsStore::setRoleAndSave(next);
        SerialLog::eventRoleSet(SettingsStore::isMaster() ? "master" : "slave");
        return;
    }

    if (lineStartsWith_(line, "device")) {
        char* rest = line + 6;
        rest = skipSpaces_(rest);
        if (*rest == '\0') {
            SerialLog::eventDeviceInfo();
            return;
        }
        SerialLog::eventSerialUnknown();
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
        if (!SettingsStore::initializeAndSave(next, force)) {
            SerialLog::eventInitFail(SettingsStore::initialized() ? "already_initialized" : "save_failed");
            return;
        }
        SerialLog::eventDeviceInfo();
        SerialLog::eventRoleSet(SettingsStore::isMaster() ? "master" : "slave");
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
        if (lineStartsWith_(rest, "join")) {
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
        SerialLog::eventSerialUnknown();
        return;
    }

    if (lineStartsWith_(line, "ping")) {
        char* rest = line + 4;
        if (*rest != '\0' && *rest != ' ' && *rest != '\t') {
            SerialLog::eventSerialUnknown();
            return;
        }
        tryStartPing_(rest);
        return;
    }

    SerialLog::eventSerialUnknown();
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
