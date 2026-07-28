#include "SettingsStore.h"

#include "SerialLog.h"

#include <ArduinoJson.h>
#include <SD.h>
#include <string.h>

bool SettingsStore::sdOk_ = false;
bool SettingsStore::usedDefault_ = false;
SettingsStore::Role SettingsStore::role_ = SettingsStore::Role::Master;

namespace {
constexpr const char* kSettingsPath = "/settings.json";
}

bool SettingsStore::loadOrCreate_() {
    usedDefault_ = false;
    role_ = Role::Master;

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
    } else if (strcmp(roleStr, "master") == 0) {
        role_ = Role::Master;
    } else {
        usedDefault_ = true;
        role_ = Role::Master;
        return save_();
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
    doc["v"] = 1;
    doc["role"] = (role_ == Role::Slave) ? "slave" : "master";
    serializeJson(doc, f);
    f.close();
    return true;
}

bool SettingsStore::begin() {
    sdOk_ = SD.begin(BUILTIN_SDCARD);
    if (!sdOk_) {
        role_ = Role::Master;
        usedDefault_ = true;
        return false;
    }
    (void)loadOrCreate_();
    return true;
}

bool SettingsStore::setRoleAndSave(Role r) {
    role_ = r;
    if (!sdOk_) {
        // Runtime role still updates; persist fails without SD.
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
}
