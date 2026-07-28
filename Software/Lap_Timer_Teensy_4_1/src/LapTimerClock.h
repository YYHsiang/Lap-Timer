#ifndef LAP_TIMER_CLOCK_H
#define LAP_TIMER_CLOCK_H

#include <Arduino.h>
#include <stddef.h>
#include <stdint.h>

// Millisecond-resolution timestamps for Serial logs and RF payload headers.
// Software clock: default anchor 2026-01-01 00:00:00 local until `time set` replaces it.
class LapTimerClock {
  public:
    // Fixed-width ASCII field (no null): "YYYY-MM-DD HH:MM:SS.mmm"
    static constexpr size_t kTimestampFieldBytes = 23;
    // Buffer for formatNow() (includes terminating '\0')
    static constexpr size_t kTimestampStrBufMin = 24;

    // Seed default wall time (2026-01-01) if user has not set time; call from setup.
    static void begin();

    // Writes null-terminated datetime string into out (min 24 bytes). Returns true if valid wall time.
    static bool formatNow(char* out, size_t outLen);

    // Writes exactly kTimestampFieldBytes into dst (no NUL). Use as packet header prefix.
    // Returns kTimestampFieldBytes on success, 0 if dstCap too small.
    static size_t writeTimestampField(uint8_t* dst, size_t dstCap);

    static void printNow();

    // Set RTC/clock (libc local time). year full, month 1-12, day 1-31, hour 0-23, min/sec 0-59.
    static bool setDateTime(int year, int month, int day, int hour, int minute, int second);
};

#endif
