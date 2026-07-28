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
