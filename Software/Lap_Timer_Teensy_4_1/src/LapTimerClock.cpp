#include "LapTimerClock.h"

#include "SerialLog.h"

#include <stdio.h>
#include <string.h>
#include <time.h>

namespace {

bool g_softClockValid = false;
bool g_userWallTimeSet = false;
uint64_t g_epochMs0 = 0;
uint32_t g_millis0 = 0;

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
    g_epochMs0 = (uint64_t)t * 1000ULL;
    g_millis0 = millis();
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

bool LapTimerClock::formatNow(char* out, size_t outLen) {
    if (out == nullptr || outLen < kTimestampStrBufMin) {
        return false;
    }

    ensureSoftClock_();
    if (!g_softClockValid) {
        return false;
    }

    uint32_t deltaMs = millis() - g_millis0;
    uint64_t nowMs = g_epochMs0 + (uint64_t)deltaMs;
    time_t sec = (time_t)(nowMs / 1000ULL);
    int ms = (int)(nowMs % 1000ULL);

    struct tm tmBuf;
    struct tm* tm = localtime_r(&sec, &tmBuf);
    if (tm == nullptr) {
        return false;
    }

    int y = tm->tm_year + 1900;
    if (y < 2000) {
        return false;
    }

    snprintf(out, outLen, "%04d-%02d-%02d %02d:%02d:%02d.%03d", y, tm->tm_mon + 1, tm->tm_mday, tm->tm_hour, tm->tm_min, tm->tm_sec, ms);
    padToFieldWidth(out);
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
    char buf[kTimestampStrBufMin];
    if (formatNow(buf, sizeof(buf))) {
        SerialLog::eventTime(buf);
    } else {
        SerialLog::eventTimeError();
    }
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
    g_epochMs0 = (uint64_t)t * 1000ULL;
    g_millis0 = millis();
    g_softClockValid = true;
    g_userWallTimeSet = true;
    return true;
}
