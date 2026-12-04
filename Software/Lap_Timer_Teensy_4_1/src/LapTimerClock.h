#ifndef LAP_TIMER_CLOCK_H
#define LAP_TIMER_CLOCK_H

#include <Arduino.h>
#include <stddef.h>
#include <stdint.h>

// Microsecond soft wall clock for Serial logs, sync, and RF timestamp headers.
// Software clock: default anchor 2026-01-01 00:00:00 local until `time set` / sync replaces it.
// setEpochUs / applyOffsetUs / setDateTime notify Photoeye to refresh its frozen copy.
// Monotonic base: micros() with fold-on-read (wrap ~71.6 min). Ref: https://www.pjrc.com/teensy/td_timing_millis.html
class LapTimerClock {
  public:
    // Fixed-width ASCII field (no null): "YYYY-MM-DD HH:MM:SS.mmm"
    static constexpr size_t kTimestampFieldBytes = 23;
    // Buffer for formatNow() (includes terminating '\0')
    static constexpr size_t kTimestampStrBufMin = 24;
    // "YYYY-MM-DD HH:MM:SS.uuuuuu" + NUL
    static constexpr size_t kTimestampUsStrBufMin = 27;

    // Seed default wall time (2026-01-01) if user has not set time; call from setup.
    static void begin();

    /** Fold micros into epoch and return current wall time in microseconds since Unix epoch. */
    static uint64_t nowUs();

    /**
     * Convert a raw micros() ISR stamp to wall epoch µs using a frozen anchor pair
     * (no fold — safe from ISR / after capturing anchors).
     */
    static uint64_t epochUsFromRawMicros(uint32_t rawMicros, uint64_t epochUs0, uint32_t micros0);

    /** Apply stored drift compensation to a RAW epoch (same formula as nowUs()). No-op if unset. */
    static uint64_t applyDriftToEpochUs(uint64_t rawEpochUs);

    /** Snapshot folded raw anchors for converting a later ISR micros() stamp (arm before edges). */
    static void snapshotAnchors(uint64_t& epochUs0, uint32_t& micros0);

    /** Set absolute wall epoch µs (e.g. after sync). Refreshes the micros anchor and Photoeye. */
    static void setEpochUs(uint64_t epochUs);

    /** Apply signed offset to wall clock (ED sync). Positive means local was behind Master. Refreshes Photoeye. */
    static void applyOffsetUs(int64_t offsetUs);

    /**
     * Frequency drift compensation (slave). rate1000 = µs/s × 1000 (3 decimal places).
     * Soft clock advances by rate relative to anchorEpochUs. Persists via SettingsStore when save=true.
     */
    static void setDriftCompensation(int32_t rate1000, uint64_t anchorEpochUs, bool save = true);
    static void clearDriftCompensation(bool save = true);
    static bool driftCompensationValid();
    static int32_t driftRate1000();
    static uint64_t driftAnchorEpochUs();

    // Writes null-terminated datetime string into out (min 24 bytes). Returns true if valid wall time.
    static bool formatNow(char* out, size_t outLen);

    /** Wall clock with microseconds: YYYY-MM-DD HH:MM:SS.uuuuuu (min 27-byte buffer). */
    static bool formatNowUs(char* out, size_t outLen);

    /** Format absolute epoch µs as YYYY-MM-DD HH:MM:SS.uuuuuu (min 27-byte buffer). */
    static bool formatEpochUs(uint64_t epochUs, char* out, size_t outLen);

    // Writes exactly kTimestampFieldBytes into dst (no NUL). Use as packet header prefix.
    // Returns kTimestampFieldBytes on success, 0 if dstCap too small.
    static size_t writeTimestampField(uint8_t* dst, size_t dstCap);

    static void printNow();

    // Set wall clock (libc local time). year full, month 1-12, day 1-31, hour 0-23, min/sec 0-59.
    // microsecond is 0..999999 and is added after mktime (default 0). Refreshes Photoeye on success.
    static bool setDateTime(int year, int month, int day, int hour, int minute, int second,
                            int microsecond = 0);
};

#endif
