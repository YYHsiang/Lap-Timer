#ifndef RADIO_COMMANDS_H
#define RADIO_COMMANDS_H

#include <Arduino.h>
#include <stdint.h>
#include <TeensyThreads.h>

class LapTimer;

// Thread-safe FIFO: serial thread pushes; radio thread drains before PingLoop.
class RadioCommands {
  public:
    static void begin(LapTimer* lt, void (*dio1Callback)(void));

    static bool pushInit();
    static bool pushPing(uint8_t payloadLen, uint8_t rounds, bool stamp);

    static void drainAll();

  private:
    enum class Type : uint8_t { Init = 1, Ping = 2 };

    struct Item {
        Type type;
        uint8_t len;
        uint8_t rep;
        bool stamp;
    };

    static constexpr size_t kCapacity = 8;

    static LapTimer* sLt_;
    static void (*sDio1_)(void);
    static Item sQ_[kCapacity];
    static size_t sHead_;
    static size_t sTail_;
    static Threads::Mutex sMutex_;
};

#endif
