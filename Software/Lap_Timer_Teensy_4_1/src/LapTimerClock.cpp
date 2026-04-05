#include "LapTimerClock.h"

#include <stdio.h>
#include <string.h>
#include <sys/time.h>
#include <time.h>

namespace {

// Teensyduino often does not link settimeofday(); keep wall time in software.
bool g_softClockValid = false;
uint64_t g_epochMs0 = 0;
uint32_t g_millis0 = 0;

void padToFieldWidth(char* out) {
    size_t L = strlen(out);
    while (L < LapTimerClock::kTimestampFieldBytes) {
        out[L++] = ' ';
    }
    out[LapTimerClock::kTimestampFieldBytes] = '\0';
}

void formatUptimeField(char* out, size_t outLen) {
    if (outLen < LapTimerClock::kTimestampStrBufMin) {
        return;
    }
    uint64_t msTotal = millis();
    uint32_t msRem = (uint32_t)(msTotal % 1000ULL);
    uint64_t sTotal = msTotal / 1000ULL;
    uint32_t d = (uint32_t)(sTotal / 86400ULL);
    if (d > 999U) {
        d = 999U;
    }
    sTotal %= 86400ULL;
    uint32_t h = (uint32_t)(sTotal / 3600ULL);
    sTotal %= 3600ULL;
    uint32_t mi = (uint32_t)(sTotal / 60ULL);
    uint32_t s = (uint32_t)(sTotal % 60ULL);

    snprintf(out, outLen, "UP %03u:%02u:%02u:%02u.%03u", d, h, mi, s, msRem);
    padToFieldWidth(out);
}

} // namespace

bool LapTimerClock::formatNow(char* out, size_t outLen) {
    if (out == nullptr || outLen < kTimestampStrBufMin) {
        return false;
    }

    time_t sec = 0;
    int ms = 0;

    if (g_softClockValid) {
        uint32_t deltaMs = millis() - g_millis0;
        uint64_t nowMs = g_epochMs0 + (uint64_t)deltaMs;
        sec = (time_t)(nowMs / 1000ULL);
        ms = (int)(nowMs % 1000ULL);
    } else {
        struct timeval tv;
        if (gettimeofday(&tv, nullptr) != 0) {
            formatUptimeField(out, outLen);
            return false;
        }
        sec = tv.tv_sec;
        ms = (int)(tv.tv_usec / 1000);
    }

    struct tm tmBuf;
    struct tm* tm = localtime_r(&sec, &tmBuf);
    if (tm == nullptr) {
        formatUptimeField(out, outLen);
        return false;
    }

    int y = tm->tm_year + 1900;
    if (y < 2000) {
        formatUptimeField(out, outLen);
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
        Serial.print(F("[time] "));
        Serial.println(buf);
    } else {
        Serial.print(F("[time] "));
        Serial.print(buf);
        Serial.println(F(" (uptime; use: time set YYYY MM DD hh mm ss)"));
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
    return true;
}
