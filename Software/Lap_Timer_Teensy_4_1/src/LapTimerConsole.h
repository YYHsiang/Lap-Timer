#ifndef LAP_TIMER_CONSOLE_H
#define LAP_TIMER_CONSOLE_H

#include <Arduino.h>

class LapTimer;

// USB serial command line for the lap timer (ping today; more commands later).
class LapTimerConsole {
  public:
    static constexpr uint8_t kDefaultPingPayloadBytes = 16;
    static constexpr uint8_t kDefaultPingRepeat = 20;

    void begin(LapTimer* lapTimer, void (*dio1Callback)(void));
    void poll();
    void printHelp();

  private:
    static constexpr size_t kLineMax = 96;

    LapTimer* lt_ = nullptr;
    void (*dio1_)(void) = nullptr;
    char lineBuf_[kLineMax];
    size_t lineLen_ = 0;

    void flushLine_();
    void handleLine_(char* line);
    void tryStartPing_(char* args);
    void tryLwJoin_();
    void tryLwAbp_();
    void tryLwUplink_(char* args);
    void tryLwDownlink_(char* args);
    void tryLwBand_(char* args);
    static char* skipSpaces_(char* s);
    static bool lineStartsWith_(const char* line, const char* prefix);
    static bool parseHexByte_(const char*& p, uint8_t& out);
};

#endif
