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

    static bool setRoleAndSave(Role r);
    static bool initializeAndSave(Role r, bool force = false);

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
};

#endif
