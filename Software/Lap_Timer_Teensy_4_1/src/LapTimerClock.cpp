#include "LapTimerClock.h"

#include "SerialLog.h"

#include <stdio.h>
#include <string.h>
#include <time.h>

namespace {

bool g_softClockValid = false;
bool g_userWallTimeSet = false;
uint64_t g_epochUs0 = 0;
uint32_t g_micros0 = 0;

void padToFieldWidth(char* out) {
    size_t L = strlen(out);
    while (L < LapTimerClock::kTimestampFieldBytes) {
        out[L++] = ' ';
    }
    out[LapTimerClock::kTimestampFieldBytes] = '\0';
}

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

} // namespace

void LapTimerClock::begin() {
    if (!g_userWallTimeSet) {
        seedDefault2026_();
    }
}

uint64_t LapTimerClock::nowUs() {
    ensureSoftClock_();
    if (!g_softClockValid) {
        return 0;
    }
    uint32_t m = micros();
    uint32_t delta = (uint32_t)(m - g_micros0);
    g_epochUs0 += (uint64_t)delta;
    g_micros0 = m;
    return g_epochUs0;
}

uint64_t LapTimerClock::epochUsFromRawMicros(uint32_t rawMicros, uint64_t epochUs0, uint32_t micros0) {
    uint32_t delta = (uint32_t)(rawMicros - micros0);
    return epochUs0 + (uint64_t)delta;
}

void LapTimerClock::snapshotAnchors(uint64_t& epochUs0, uint32_t& micros0) {
    ensureSoftClock_();
    epochUs0 = g_epochUs0;
    micros0 = g_micros0;
}

void LapTimerClock::setEpochUs(uint64_t epochUs) {
    g_epochUs0 = epochUs;
    g_micros0 = micros();
    g_softClockValid = true;
    g_userWallTimeSet = true;
}

void LapTimerClock::applyOffsetUs(int64_t offsetUs) {
    (void)nowUs(); // fold first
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

bool LapTimerClock::setDateTime(int year, int month, int day, int hour, int minute, int second) {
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
    g_epochUs0 = (uint64_t)t * 1000000ULL;
    g_micros0 = micros();
    g_softClockValid = true;
    g_userWallTimeSet = true;
    return true;
}
