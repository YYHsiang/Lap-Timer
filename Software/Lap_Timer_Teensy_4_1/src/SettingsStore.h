#ifndef SETTINGS_STORE_H
#define SETTINGS_STORE_H

#include <Arduino.h>
#include <stdint.h>

// SD-backed settings (/settings.json). Role is runtime; one firmware image for all boards.
class SettingsStore {
  public:
    enum class Role : uint8_t { Master = 0, Slave = 1 };

    // Mount BUILTIN_SDCARD and load or create /settings.json. Call before SerialLog if desired.
    static bool begin();

    static bool sdOk() { return sdOk_; }
    static Role role() { return role_; }
    static bool isMaster() { return role_ == Role::Master; }
    static bool isSlave() { return role_ == Role::Slave; }

    // Write settings.json and update runtime role. Caller must ensure ping is idle when leaving master.
    static bool setRoleAndSave(Role r);

    // Emit settings_default / sd_error / role NDJSON after SerialLog::begin().
    static void emitBootEvents();

  private:
    static bool loadOrCreate_();
    static bool save_();

    static bool sdOk_;
    static bool usedDefault_;
    static Role role_;
};

#endif
