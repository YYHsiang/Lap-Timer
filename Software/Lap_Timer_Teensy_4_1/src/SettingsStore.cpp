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

char SettingsStore::bandName_[8] = "AS923";
char SettingsStore::joinEuiHex_[17] = "0000000000000000";
char SettingsStore::devEuiHex_[17] = "";
// Default private-network AppKey (lab). Override in settings.json.
char SettingsStore::appKeyHex_[33] = "2B7E151628AED2A6ABF7158809CF4F3C";
char SettingsStore::nwkSKeyHex_[33] = "2B7E151628AED2A6ABF7158809CF4F3C";
char SettingsStore::appSKeyHex_[33] = "2B7E151628AED2A6ABF7158809CF4F3C";
uint32_t SettingsStore::abpDevAddr_ = 0;
uint32_t SettingsStore::fCntUp_ = 0;
uint32_t SettingsStore::fCntDown_ = 0;
uint32_t SettingsStore::linkCheckIntervalMs_ = 5000;

namespace {
constexpr const char* kSettingsPath = "/settings.json";
constexpr int kSettingsVersion = 4;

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
    copyStr(bandName_, sizeof(bandName_), "AS923");
    copyStr(joinEuiHex_, sizeof(joinEuiHex_), "0000000000000000");
    devEuiHex_[0] = '\0';
    copyStr(appKeyHex_, sizeof(appKeyHex_), "2B7E151628AED2A6ABF7158809CF4F3C");
    copyStr(nwkSKeyHex_, sizeof(nwkSKeyHex_), "2B7E151628AED2A6ABF7158809CF4F3C");
    copyStr(appSKeyHex_, sizeof(appSKeyHex_), "2B7E151628AED2A6ABF7158809CF4F3C");
    abpDevAddr_ = 0;
    fCntUp_ = 0;
    fCntDown_ = 0;
    linkCheckIntervalMs_ = 5000;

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
        initialized_ = false;
    }

    copyStr(bandName_, sizeof(bandName_), doc["lw_band"] | "AS923");
    copyStr(joinEuiHex_, sizeof(joinEuiHex_), doc["lw_join_eui"] | "0000000000000000");
    copyStr(devEuiHex_, sizeof(devEuiHex_), doc["lw_dev_eui"] | "");
    copyStr(appKeyHex_, sizeof(appKeyHex_), doc["lw_app_key"] | "2B7E151628AED2A6ABF7158809CF4F3C");
    copyStr(nwkSKeyHex_, sizeof(nwkSKeyHex_), doc["lw_nwk_skey"] | "2B7E151628AED2A6ABF7158809CF4F3C");
    copyStr(appSKeyHex_, sizeof(appSKeyHex_), doc["lw_app_skey"] | "2B7E151628AED2A6ABF7158809CF4F3C");
    abpDevAddr_ = doc["lw_dev_addr"] | 0;
    fCntUp_ = doc["lw_fcnt_up"] | 0;
    fCntDown_ = doc["lw_fcnt_down"] | 0;
    linkCheckIntervalMs_ = doc["lw_linkcheck_interval_ms"] | 5000;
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
    doc["lw_band"] = bandName_;
    doc["lw_join_eui"] = joinEuiHex_;
    doc["lw_dev_eui"] = devEuiHex_;
    doc["lw_app_key"] = appKeyHex_;
    doc["lw_nwk_skey"] = nwkSKeyHex_;
    doc["lw_app_skey"] = appSKeyHex_;
    doc["lw_dev_addr"] = abpDevAddr_;
    doc["lw_fcnt_up"] = fCntUp_;
    doc["lw_fcnt_down"] = fCntDown_;
    doc["lw_linkcheck_interval_ms"] = linkCheckIntervalMs_;
    serializeJson(doc, f);
    f.close();
    return true;
}

bool SettingsStore::begin() {
    copyUid(uid64_, sizeof(uid64_), DeviceIdentity::uid64());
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

bool SettingsStore::setBandAndSave(const char* band) {
    if (band == nullptr || band[0] == '\0') {
        return false;
    }
    copyStr(bandName_, sizeof(bandName_), band);
    if (!sdOk_) {
        return false;
    }
    return save_();
}

bool SettingsStore::setLinkCheckIntervalAndSave(uint32_t intervalMs) {
    linkCheckIntervalMs_ = intervalMs;
    if (!sdOk_) {
        return false;
    }
    return save_();
}

bool SettingsStore::setSessionCounters(uint32_t fCntUp, uint32_t fCntDown) {
    // Avoid SD thrash: only persist when values change.
    if (fCntUp_ == fCntUp && fCntDown_ == fCntDown) {
        return true;
    }
    fCntUp_ = fCntUp;
    fCntDown_ = fCntDown;
    if (!sdOk_) {
        return false;
    }
    // Persist every 10 uplinks to reduce wear.
    if ((fCntUp_ % 10) == 0) {
        return save_();
    }
    return true;
}

void SettingsStore::emitBootEvents() {
    if (!sdOk_) {
        SerialLog::eventMsg("sd_error", "mount_failed");
    }
    if (usedDefault_) {
        SerialLog::eventMsg("settings_default", isMaster() ? "master" : "slave");
    }
    SerialLog::eventMsg("role", isMaster() ? "master" : "slave");
    SerialLog::eventMsg("lw_band", bandName_);
    SerialLog::eventMsgInt("lw_linkcheck_interval_ms", "ms", (int32_t)linkCheckIntervalMs_);
    SerialLog::eventDeviceInfo();
}
