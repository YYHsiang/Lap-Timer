#ifndef RADIO_COMMANDS_H
#define RADIO_COMMANDS_H

#include <Arduino.h>
#include <stdint.h>
#include <TeensyThreads.h>

class LapTimer;

// Thread-safe FIFO: serial thread pushes; radio thread drains before LoRaWAN poll.
class RadioCommands {
  public:
    static void begin(LapTimer* lt, void (*dio1Callback)(void));

    static bool pushInit();
    static bool pushJoin();
    static bool pushAbp();
    static bool pushUplink(uint8_t fPort, const uint8_t* payload, uint8_t len, bool confirmed);
    static bool pushDownlink(uint32_t devAddr, uint8_t fPort, const uint8_t* payload, uint8_t len);
    static bool pushLinkCheckInterval(uint32_t intervalMs);
    static bool pushLinkLost(uint32_t linkLostMs);
    static bool pushAutoJoin(uint8_t enabled);
    static bool pushApplyCredentials();
    static bool pushProvisionOtaa(const uint8_t devEui[8]);
    static bool pushReset();

    static void drainAll();

  private:
    enum class Type : uint8_t {
        Init = 1,
        Join = 3,
        Abp = 4,
        Uplink = 5,
        Downlink = 6,
        LinkCheckInterval = 7,
        AutoJoin = 8,
        ApplyCredentials = 9,
        ProvisionOtaa = 10,
        Reset = 11,
        LinkLost = 12
    };

    struct Item {
        Type type;
        uint8_t len;
        bool confirmed;
        uint8_t fPort;
        uint32_t devAddr;
        uint32_t intervalMs;
        uint8_t autoJoin;
        uint8_t devEui[8];
        uint8_t payload[64];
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
