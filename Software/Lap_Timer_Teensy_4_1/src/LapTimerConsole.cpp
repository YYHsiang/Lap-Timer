#include "LapTimerConsole.h"
#include "LapTimerClock.h"
#include <LapTimer.h>
#include <stdlib.h>
#include <string.h>

void LapTimerConsole::begin(LapTimer* lapTimer, void (*dio1Callback)(void)) {
    lt_ = lapTimer;
    dio1_ = dio1Callback;
    lineLen_ = 0;
}

void LapTimerConsole::printHelp() {
    Serial.println(F("Serial commands (end line with Enter / CR or LF):"));
    Serial.println(F("  ping           run ping (default payload / rounds)"));
    Serial.println(F("  ping stamp ... optional 23 B datetime in payload (needs len >= 25)"));
    Serial.println(F("  ping <len> <n> payload bytes [2..255], rounds [1..255]"));
    Serial.println(F("  time           print datetime (YYYY-MM-DD HH:MM:SS.mmm)"));
    Serial.println(F("  time set Y M D h m s   set clock (local time)"));
    Serial.println(F("  radio init     SX1262 init (4 tries, 500 ms apart; auto every 30 s if fail)"));
    Serial.println(F("  help           show this text"));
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
        Serial.println(F("[serial] Radio not ready. Try: radio init"));
        return;
    }

    if (!lt_->pingMasterIdle()) {
        Serial.println(F("[serial] Ping already running; wait for summary."));
        return;
    }

    Serial.println(F("[serial] Starting ping..."));
    lt_->PingInit(dio1_, len, rep, stamp);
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
                Serial.println(F("[serial] Clock set."));
                LapTimerClock::printNow();
            } else {
                Serial.println(F("[serial] Clock set failed (check values / RTC)."));
            }
            return;
        }
        LapTimerClock::printNow();
        return;
    }

    if (lineStartsWith_(line, "radio")) {
        char* rest = line + 5;
        rest = skipSpaces_(rest);
        if (*rest == '\0' || lineStartsWith_(rest, "init")) {
            (void)lt_->initRadioWithRetries();
            return;
        }
        Serial.println(F("[serial] Unknown radio subcommand. Use: radio init"));
        return;
    }

    if (lineStartsWith_(line, "ping")) {
        char* rest = line + 4;
        if (*rest != '\0' && *rest != ' ' && *rest != '\t') {
            Serial.println(F("[serial] Unknown command. Try: help"));
            return;
        }
        tryStartPing_(rest);
        return;
    }

    Serial.println(F("[serial] Unknown command. Try: help"));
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
                Serial.println(F("[serial] Line too long (ignored)."));
            }
            continue;
        }
    }
}
