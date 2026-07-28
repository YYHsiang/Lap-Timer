#include "SettingsStore.h"

#include "DeviceIdentity.h"
#include "SerialLog.h"

#include <ArduinoJson.h>
#include <SD.h>
#include <string.h>
#include <TeensyID.h>

bool SettingsStore::sdOk_ = false;
bool SettingsStore::usedDefault_ = false;
bool SettingsStore::initialized_ = false;
SettingsStore::Role SettingsStore::role_ = SettingsStore::Role::Master;
char SettingsStore::uid64_[17] = {0};
char SettingsStore::deviceCode_[9] = {0};

namespace {
constexpr const char* kSettingsPath = "/settings.json";
constexpr int kSettingsVersion = 2;

void copyUid(char* out, size_t outCap, const char* value) {
    if (outCap == 0) {
        return;
    }
    out[0] = '\0';
    if (value == nullptr || value[0] == '\0') {
        return;
    }
    strncpy(out, value, outCap - 1);
    out[outCap - 1] = '\0';
}

constexpr const char kDeviceCodeAlphabet[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

void generateDeviceCode(char* out, size_t outCap) {
    if (outCap < 9) {
        return;
    }
    // Generate 8 chars A-Z0-9. Collision probability is negligible for a small fleet.
    for (int i = 0; i < 8; i++) {
        uint32_t r = (uint32_t)random(0, (int)strlen(kDeviceCodeAlphabet));
        out[i] = kDeviceCodeAlphabet[r];
    }
    out[8] = '\0';
}

void copyStr(char* out, size_t outCap, const char* value) {
    if (outCap == 0) {
        return;
    }
    out[0] = '\0';
    if (value == nullptr || value[0] == '\0') {
        return;
    }
    strncpy(out, value, outCap - 1);
    out[outCap - 1] = '\0';
}
} // namespace

bool SettingsStore::loadOrCreate_() {
    usedDefault_ = false;
    initialized_ = false;
    role_ = Role::Master;
    copyUid(uid64_, sizeof(uid64_), DeviceIdentity::uid64());
    deviceCode_[0] = '\0';

    if (!SD.exists(kSettingsPath)) {
        usedDefault_ = true;
        return save_();
    }

    File f = SD.open(kSettingsPath, FILE_READ);
    if (!f) {
        usedDefault_ = true;
        return save_();
    }

    JsonDocument doc;
    DeserializationError err = deserializeJson(doc, f);
    f.close();
    if (err) {
        usedDefault_ = true;
        return save_();
    }

    const char* roleStr = doc["role"] | "master";
    if (strcmp(roleStr, "slave") == 0) {
        role_ = Role::Slave;
    } else {
        role_ = Role::Master;
    }

    const char* storedUid = doc["uid64"] | "";
    if (storedUid[0] != '\0') {
        copyUid(uid64_, sizeof(uid64_), storedUid);
    }
    const char* storedCode = doc["device_code"] | "";
    copyStr(deviceCode_, sizeof(deviceCode_), storedCode);

    initialized_ = doc["initialized"] | false;
    if (initialized_ && deviceCode_[0] == '\0') {
        // Old/partial settings: require explicit init again.
        initialized_ = false;
    }
    return true;
}

bool SettingsStore::save_() {
    if (!sdOk_) {
        return false;
    }
    if (SD.exists(kSettingsPath)) {
        SD.remove(kSettingsPath);
    }
    File f = SD.open(kSettingsPath, FILE_WRITE);
    if (!f) {
        return false;
    }
    JsonDocument doc;
    doc["v"] = kSettingsVersion;
    doc["role"] = (role_ == Role::Slave) ? "slave" : "master";
    doc["uid64"] = uid64_;
    doc["device_code"] = deviceCode_;
    doc["initialized"] = initialized_;
    serializeJson(doc, f);
    f.close();
    return true;
}

bool SettingsStore::begin() {
    copyUid(uid64_, sizeof(uid64_), DeviceIdentity::uid64());
    // Seed PRNG for random device_code generation (only used on first init).
    randomSeed((uint32_t)micros());
    sdOk_ = SD.begin(BUILTIN_SDCARD);
    if (!sdOk_) {
        role_ = Role::Master;
        initialized_ = false;
        usedDefault_ = true;
        return false;
    }
    (void)loadOrCreate_();
    return true;
}

bool SettingsStore::setRoleAndSave(Role r) {
    role_ = r;
    if (!sdOk_) {
        return false;
    }
    return save_();
}

bool SettingsStore::initializeAndSave(Role r, bool force) {
    if (initialized_ && !force) {
        return false;
    }
    role_ = r;
    generateDeviceCode(deviceCode_, sizeof(deviceCode_));
    initialized_ = true;
    if (!sdOk_) {
        return false;
    }
    return save_();
}

void SettingsStore::emitBootEvents() {
    if (!sdOk_) {
        SerialLog::eventMsg("sd_error", "mount_failed");
    }
    if (usedDefault_) {
        SerialLog::eventMsg("settings_default", isMaster() ? "master" : "slave");
    }
    SerialLog::eventMsg("role", isMaster() ? "master" : "slave");
    SerialLog::eventDeviceInfo();
}
