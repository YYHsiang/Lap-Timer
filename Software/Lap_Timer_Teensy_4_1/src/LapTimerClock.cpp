#include "LapTimerClock.h"

#include "Photoeye.h"
#include "SerialLog.h"
#include "SettingsStore.h"

#include <stdio.h>
#include <string.h>
#include <time.h>

namespace {

bool g_softClockValid = false;
bool g_userWallTimeSet = false;
uint64_t g_epochUs0 = 0;
uint32_t g_micros0 = 0;

bool g_driftValid = false;
int32_t g_driftRate1000 = 0;
uint64_t g_driftAnchorUs = 0;

void padToFieldWidth(char* out) {
    size_t L = strlen(out);
    while (L < LapTimerClock::kTimestampFieldBytes) {
        out[L++] = ' ';
    }
    out[LapTimerClock::kTimestampFieldBytes] = '\0';
}

void notifyPhotoeyeAnchors_() {
    Photoeye::onWallClockReplaced();
}

// Boot seed only. Photoeye snapshots when it arms. foldRaw_ keeps a frozen pair
// valid by advancing epoch and micros together. Do not notify from here:
// snapshot() can call this with interrupts masked (fold → ensureSoftClock_),
// and the photoeye hook's interrupts() would turn them back on.
void seedDefault2026_(void) {
    struct tm tm = {};
    tm.tm_year = 2026 - 1900;
    tm.tm_mon = 0;
    tm.tm_mday = 1;
    tm.tm_hour = 0;
    tm.tm_min = 0;
    tm.tm_sec = 0;
    time_t t = mktime(&tm);
    if (t == (time_t)-1) {
        return;
    }
    g_epochUs0 = (uint64_t)t * 1000000ULL;
    g_micros0 = micros();
    g_softClockValid = true;
}

void ensureSoftClock_(void) {
    if (!g_softClockValid) {
        seedDefault2026_();
    }
}

/** corr_us = rate1000 * (epoch − anchor) / 1e9  (rate1000 = µs/s × 1000). */
uint64_t applyDriftCorr_(uint64_t epochUs) {
    if (!g_driftValid || g_driftRate1000 == 0) {
        return epochUs;
    }
    int64_t elapsed = static_cast<int64_t>(epochUs) - static_cast<int64_t>(g_driftAnchorUs);
    int64_t corr = (elapsed * static_cast<int64_t>(g_driftRate1000)) / 1000000000LL;
    if (corr >= 0) {
        return epochUs + static_cast<uint64_t>(corr);
    }
    uint64_t mag = static_cast<uint64_t>(-corr);
    if (mag >= epochUs) {
        return 0;
    }
    return epochUs - mag;
}

} // namespace

void LapTimerClock::begin() {
    if (!g_userWallTimeSet) {
        seedDefault2026_();
    }
    if (SettingsStore::driftValid()) {
        g_driftRate1000 = SettingsStore::driftRate1000();
        g_driftAnchorUs = SettingsStore::driftAnchorUs();
        g_driftValid = true;
    }
}

void foldRaw_() {
    ensureSoftClock_();
    if (!g_softClockValid) {
        return;
    }
    uint32_t m = micros();
    uint32_t delta = (uint32_t)(m - g_micros0);
    g_epochUs0 += (uint64_t)delta;
    g_micros0 = m;
}

uint64_t LapTimerClock::nowUs() {
    foldRaw_();
    if (!g_softClockValid) {
        return 0;
    }
    return applyDriftCorr_(g_epochUs0);
}

uint64_t LapTimerClock::epochUsFromRawMicros(uint32_t rawMicros, uint64_t epochUs0, uint32_t micros0) {
    // RAW soft-clock only — do not apply drift here.
    // GPIO sync offset is computed from these stamps and applied to g_epochUs0 (raw).
    // Applying drift in both domains left a multi-ms residual after wired sync.
    //
    // Callers MUST pass anchors taken at/before the ISR stamp (e.g. arm time).
    // Converting a past micros() stamp with a later micros0 underflows uint32 and
    // adds ~2^32 µs (71:34.967) — wired sync then applies a tiny residual only.
    uint32_t delta = (uint32_t)(rawMicros - micros0);
    return epochUs0 + (uint64_t)delta;
}

uint64_t LapTimerClock::applyDriftToEpochUs(uint64_t rawEpochUs) {
    return applyDriftCorr_(rawEpochUs);
}

void LapTimerClock::snapshotAnchors(uint64_t& epochUs0, uint32_t& micros0) {
    // Fold first so anchors match "now"; then freeze the pair for ISR stamp conversion.
    foldRaw_();
    epochUs0 = g_epochUs0;
    micros0 = g_micros0;
}

void LapTimerClock::setEpochUs(uint64_t epochUs) {
    g_epochUs0 = epochUs;
    g_micros0 = micros();
    g_softClockValid = true;
    g_userWallTimeSet = true;
    notifyPhotoeyeAnchors_();
}

void LapTimerClock::applyOffsetUs(int64_t offsetUs) {
    (void)nowUs(); // fold first (returns drift-corrected; fold still updates g_epochUs0)
    // Re-fold raw without double-counting: nowUs already folded. Adjust raw anchor.
    if (offsetUs >= 0) {
        g_epochUs0 += (uint64_t)offsetUs;
    } else {
        uint64_t mag = (uint64_t)(-offsetUs);
        if (mag > g_epochUs0) {
            g_epochUs0 = 0;
        } else {
            g_epochUs0 -= mag;
        }
    }
    g_micros0 = micros();
    g_userWallTimeSet = true;
    g_softClockValid = true;
    notifyPhotoeyeAnchors_();
}

void LapTimerClock::setDriftCompensation(int32_t rate1000, uint64_t anchorEpochUs, bool save) {
    g_driftRate1000 = rate1000;
    g_driftAnchorUs = anchorEpochUs;
    g_driftValid = true;
    if (save) {
        (void)SettingsStore::setDriftAndSave(rate1000, anchorEpochUs, true);
    }
}

void LapTimerClock::clearDriftCompensation(bool save) {
    g_driftValid = false;
    g_driftRate1000 = 0;
    g_driftAnchorUs = 0;
    if (save) {
        (void)SettingsStore::setDriftAndSave(0, 0, false);
    }
}

bool LapTimerClock::driftCompensationValid() {
    return g_driftValid;
}

int32_t LapTimerClock::driftRate1000() {
    return g_driftValid ? g_driftRate1000 : 0;
}

uint64_t LapTimerClock::driftAnchorEpochUs() {
    return g_driftValid ? g_driftAnchorUs : 0;
}

bool LapTimerClock::formatNow(char* out, size_t outLen) {
    if (out == nullptr || outLen < kTimestampStrBufMin) {
        return false;
    }

    ensureSoftClock_();
    if (!g_softClockValid) {
        return false;
    }

    uint64_t nowUsVal = nowUs();
    time_t sec = (time_t)(nowUsVal / 1000000ULL);
    int ms = (int)((nowUsVal / 1000ULL) % 1000ULL);

    struct tm tmBuf;
    struct tm* tm = localtime_r(&sec, &tmBuf);
    if (tm == nullptr) {
        return false;
    }

    int y = tm->tm_year + 1900;
    if (y < 2000) {
        return false;
    }

    snprintf(out, outLen, "%04d-%02d-%02d %02d:%02d:%02d.%03d", y, tm->tm_mon + 1, tm->tm_mday, tm->tm_hour, tm->tm_min,
             tm->tm_sec, ms);
    padToFieldWidth(out);
    return true;
}

bool LapTimerClock::formatEpochUs(uint64_t epochUs, char* out, size_t outLen) {
    if (out == nullptr || outLen < kTimestampUsStrBufMin) {
        return false;
    }

    time_t sec = (time_t)(epochUs / 1000000ULL);
    int us = (int)(epochUs % 1000000ULL);

    struct tm tmBuf;
    struct tm* tm = localtime_r(&sec, &tmBuf);
    if (tm == nullptr) {
        return false;
    }

    int y = tm->tm_year + 1900;
    if (y < 2000) {
        return false;
    }

    snprintf(out, outLen, "%04d-%02d-%02d %02d:%02d:%02d.%06d", y, tm->tm_mon + 1, tm->tm_mday, tm->tm_hour, tm->tm_min,
             tm->tm_sec, us);
    return true;
}

bool LapTimerClock::formatNowUs(char* out, size_t outLen) {
    if (out == nullptr || outLen < kTimestampUsStrBufMin) {
        return false;
    }

    ensureSoftClock_();
    if (!g_softClockValid) {
        return false;
    }

    uint64_t nowUsVal = nowUs();
    time_t sec = (time_t)(nowUsVal / 1000000ULL);
    int us = (int)(nowUsVal % 1000000ULL);

    struct tm tmBuf;
    struct tm* tm = localtime_r(&sec, &tmBuf);
    if (tm == nullptr) {
        return false;
    }

    int y = tm->tm_year + 1900;
    if (y < 2000) {
        return false;
    }

    snprintf(out, outLen, "%04d-%02d-%02d %02d:%02d:%02d.%06d", y, tm->tm_mon + 1, tm->tm_mday, tm->tm_hour, tm->tm_min,
             tm->tm_sec, us);
    return true;
}

size_t LapTimerClock::writeTimestampField(uint8_t* dst, size_t dstCap) {
    if (dst == nullptr || dstCap < kTimestampFieldBytes) {
        return 0;
    }
    char tmp[kTimestampStrBufMin];
    (void)formatNow(tmp, sizeof(tmp));
    memcpy(dst, tmp, kTimestampFieldBytes);
    return kTimestampFieldBytes;
}

void LapTimerClock::printNow() {
    char bufMs[kTimestampStrBufMin];
    char bufUs[kTimestampUsStrBufMin];
    // formatNowUs folds; format ms from same epoch by calling Us first then deriving ms string.
    if (!formatNowUs(bufUs, sizeof(bufUs))) {
        SerialLog::eventTimeError();
        return;
    }
    // Re-format ms without a second fold gap: copy Us and trim to .mmm (good enough for wall field).
    if (!formatNow(bufMs, sizeof(bufMs))) {
        SerialLog::eventTime(nullptr, bufUs);
        return;
    }
    SerialLog::eventTime(bufMs, bufUs);
}

bool LapTimerClock::setDateTime(int year, int month, int day, int hour, int minute, int second,
                                int microsecond) {
    if (microsecond < 0 || microsecond > 999999) {
        return false;
    }
    struct tm tm = {};
    tm.tm_year = year - 1900;
    tm.tm_mon = month - 1;
    tm.tm_mday = day;
    tm.tm_hour = hour;
    tm.tm_min = minute;
    tm.tm_sec = second;
    time_t t = mktime(&tm);
    if (t == (time_t)-1) {
        return false;
    }
    g_epochUs0 = (uint64_t)t * 1000000ULL + (uint64_t)microsecond;
    g_micros0 = micros();
    g_softClockValid = true;
    g_userWallTimeSet = true;
    notifyPhotoeyeAnchors_();
    return true;
}
