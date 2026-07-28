#ifndef SD_LOG_H
#define SD_LOG_H

#include <Arduino.h>
#include <stddef.h>

// Append-only NDJSON to /logs/lap_timer.ndjson. Call flush from sdLog thread only.
class SdLog {
  public:
    static void begin();
    // Drain SerialLog SD ring into the file; periodic flush.
    static void flush();
    static bool ready() { return ready_; }

  private:
    static bool ensureOpen_();
    static bool ready_;
    static uint32_t linesSinceFlush_;
    static uint32_t lastFlushMs_;
};

#endif
