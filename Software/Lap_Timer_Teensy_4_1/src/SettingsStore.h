#ifndef SETTINGS_STORE_H
#define SETTINGS_STORE_H

#include <Arduino.h>
#include <stdint.h>

// SD-backed settings (/settings.json). Role is runtime; one firmware image for all boards.
class SettingsStore {
  public:
    enum class Role : uint8_t { Master = 0, Slave = 1 };

    static bool begin();

    static bool sdOk() { return sdOk_; }
    static Role role() { return role_; }
    static bool isMaster() { return role_ == Role::Master; }
    static bool isSlave() { return role_ == Role::Slave; }
    static const char* uid64() { return uid64_; }
    static const char* deviceCode() { return deviceCode_; }
    static bool initialized() { return initialized_; }

    // LoRaWAN credentials / regional plan
    static const char* bandName() { return bandName_; }
    static const char* joinEuiHex() { return joinEuiHex_; }
    static const char* devEuiHex() { return devEuiHex_; }
    static const char* appKeyHex() { return appKeyHex_; }
    static const char* nwkSKeyHex() { return nwkSKeyHex_; }
    static const char* appSKeyHex() { return appSKeyHex_; }
    static uint32_t abpDevAddr() { return abpDevAddr_; }
    static uint32_t fCntUp() { return fCntUp_; }
    static uint32_t fCntDown() { return fCntDown_; }
    static uint32_t linkCheckIntervalMs() { return linkCheckIntervalMs_; }
    static uint32_t joinIntervalMs() { return joinIntervalMs_; }

    static bool setRoleAndSave(Role r);
    static bool initializeAndSave(Role r, bool force = false);
    static bool setBandAndSave(const char* band);
    static bool setSessionCounters(uint32_t fCntUp, uint32_t fCntDown);
    static bool setLinkCheckIntervalAndSave(uint32_t intervalMs);
    static bool setJoinIntervalAndSave(uint32_t intervalMs);
    static bool setJoinEuiAndSave(const char* hex16);
    static bool setAppKeyAndSave(const char* hex32);
    static bool factoryResetAndSave();

    static void emitBootEvents();

  private:
    static bool loadOrCreate_();
    static bool save_();

    static bool sdOk_;
    static bool usedDefault_;
    static bool initialized_;
    static Role role_;
    static char uid64_[17];
    static char deviceCode_[9];

    static char bandName_[8];
    static char joinEuiHex_[17];
    static char devEuiHex_[17];
    static char appKeyHex_[33];
    static char nwkSKeyHex_[33];
    static char appSKeyHex_[33];
    static uint32_t abpDevAddr_;
    static uint32_t fCntUp_;
    static uint32_t fCntDown_;
    static uint32_t linkCheckIntervalMs_;
    static uint32_t joinIntervalMs_;
};

#endif
