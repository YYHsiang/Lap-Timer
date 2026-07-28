#include "SdLog.h"

#include "SerialLog.h"
#include "SettingsStore.h"

#include <SD.h>

bool SdLog::ready_ = false;
uint32_t SdLog::linesSinceFlush_ = 0;
uint32_t SdLog::lastFlushMs_ = 0;

namespace {
constexpr const char* kLogDir = "/logs";
constexpr const char* kLogPath = "/logs/lap_timer.ndjson";
constexpr uint32_t kFlushEveryLines = 16;
constexpr uint32_t kFlushEveryMs = 500;
File gFile;
}

bool SdLog::ensureOpen_() {
    if (!SettingsStore::sdOk()) {
        ready_ = false;
        return false;
    }
    if (gFile) {
        ready_ = true;
        return true;
    }
    if (!SD.exists(kLogDir)) {
        SD.mkdir(kLogDir);
    }
    gFile = SD.open(kLogPath, FILE_WRITE);
    ready_ = (bool)gFile;
    return ready_;
}

void SdLog::begin() {
    linesSinceFlush_ = 0;
    lastFlushMs_ = millis();
    (void)ensureOpen_();
}

void SdLog::flush() {
    uint32_t drops = SerialLog::takeSdDropCount();
    if (drops > 0) {
        SerialLog::eventSdLogDrop(drops);
    }

    if (!ensureOpen_()) {
        // Drain and discard so ring does not stay full forever without SD.
        char discard[256];
        while (SerialLog::popSdLine(discard, sizeof(discard))) {
        }
        return;
    }

    char line[256];
    bool wrote = false;
    while (SerialLog::popSdLine(line, sizeof(line))) {
        gFile.println(line);
        linesSinceFlush_++;
        wrote = true;
    }

    uint32_t now = millis();
    if (wrote && (linesSinceFlush_ >= kFlushEveryLines || (now - lastFlushMs_) >= kFlushEveryMs)) {
        gFile.flush();
        linesSinceFlush_ = 0;
        lastFlushMs_ = now;
    }
}
