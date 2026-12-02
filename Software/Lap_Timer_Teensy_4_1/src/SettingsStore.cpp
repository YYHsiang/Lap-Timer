#include "SettingsStore.h"

#include "DeviceIdentity.h"
#include "SerialLog.h"

#include <ArduinoJson.h>
#include <SD.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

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
uint32_t SettingsStore::linkLostMs_ = 20000;
uint8_t SettingsStore::autoJoin_ = 1;
bool SettingsStore::ulHop_ = false;
uint8_t SettingsStore::ulChannel_ = 0;
uint8_t SettingsStore::txDr_ = 5;
uint8_t SettingsStore::txPower_ = 0;
uint8_t SettingsStore::nbTrans_ = 1;
bool SettingsStore::driftValid_ = false;
int32_t SettingsStore::driftRate1000_ = 0;
uint64_t SettingsStore::driftAnchorUs_ = 0;

namespace {
constexpr const char* kSettingsPath = "/settings.json";
constexpr int kSettingsVersion = 9;

uint8_t coerceAutoJoin(uint32_t v) {
    return (v != 0) ? 1u : 0u;
}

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

bool isHexLen(const char* hex, size_t expectLen) {
    if (hex == nullptr || strlen(hex) != expectLen) {
        return false;
    }
    for (size_t i = 0; i < expectLen; i++) {
        char c = hex[i];
        if ((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')) {
            continue;
        }
        return false;
    }
    return true;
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

void SettingsStore::applyDefaults_() {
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
    linkLostMs_ = 20000;
    autoJoin_ = 1;
    ulHop_ = false;
    ulChannel_ = 0;
    txDr_ = 5;
    txPower_ = 0;
    nbTrans_ = 1;
    driftValid_ = false;
    driftRate1000_ = 0;
    driftAnchorUs_ = 0;
}

bool SettingsStore::readExisting_() {
    applyDefaults_();

    File f = SD.open(kSettingsPath, FILE_READ);
    if (!f) {
        return false;
    }

    JsonDocument doc;
    DeserializationError err = deserializeJson(doc, f);
    f.close();
    if (err) {
        applyDefaults_();
        return false;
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
    linkLostMs_ = doc["lw_link_lost_ms"] | 20000;
    if (!doc["lw_auto_join"].isNull()) {
        autoJoin_ = coerceAutoJoin(static_cast<uint32_t>(doc["lw_auto_join"] | 1));
    } else {
        autoJoin_ = coerceAutoJoin(static_cast<uint32_t>(doc["lw_join_interval_ms"] | 1));
    }
    ulHop_ = doc["lw_ul_hop"] | false;
    {
        int ch = doc["lw_ul_channel"] | 0;
        if (ch < 0) {
            ch = 0;
        }
        if (ch > 255) {
            ch = 255;
        }
        ulChannel_ = static_cast<uint8_t>(ch);
    }
    {
        int dr = doc["lw_tx_dr"] | 5;
        if (dr < 0) {
            dr = 0;
        }
        if (dr > 5) {
            dr = 5;
        }
        txDr_ = static_cast<uint8_t>(dr);
    }
    {
        int pwr = doc["lw_tx_power"] | 0;
        if (pwr < 0) {
            pwr = 0;
        }
        if (pwr > 7) {
            pwr = 7;
        }
        txPower_ = static_cast<uint8_t>(pwr);
    }
    {
        int n = doc["lw_nb_trans"] | 1;
        if (n < 1) {
            n = 1;
        }
        if (n > 15) {
            n = 15;
        }
        nbTrans_ = static_cast<uint8_t>(n);
    }

    driftValid_ = doc["drift_valid"] | false;
    driftRate1000_ = doc["drift_rate_1000"] | 0;
    {
        // ArduinoJson may return double for large numbers; prefer string if present.
        if (doc["drift_anchor_us"].is<const char*>()) {
            driftAnchorUs_ = strtoull(doc["drift_anchor_us"] | "0", nullptr, 10);
        } else {
            driftAnchorUs_ = static_cast<uint64_t>(doc["drift_anchor_us"] | 0ULL);
        }
    }
    if (!driftValid_) {
        driftRate1000_ = 0;
        driftAnchorUs_ = 0;
    }

    copyStr(uid64_, sizeof(uid64_), DeviceIdentity::uid64());
    if (initialized_ && !isHexLen(deviceCode_, 8)) {
        copyStr(deviceCode_, sizeof(deviceCode_), DeviceIdentity::deviceCode());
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
    doc["lw_link_lost_ms"] = linkLostMs_;
    doc["lw_auto_join"] = autoJoin_;
    doc["lw_ul_hop"] = ulHop_;
    doc["lw_ul_channel"] = ulChannel_;
    doc["lw_tx_dr"] = txDr_;
    doc["lw_tx_power"] = txPower_;
    doc["lw_nb_trans"] = nbTrans_;
    doc["drift_valid"] = driftValid_;
    doc["drift_rate_1000"] = driftRate1000_;
    {
        char anchorBuf[24];
        snprintf(anchorBuf, sizeof(anchorBuf), "%llu", static_cast<unsigned long long>(driftAnchorUs_));
        doc["drift_anchor_us"] = anchorBuf;
    }
    serializeJson(doc, f);
    f.close();
    return true;
}

void SettingsStore::prepare() {
    copyUid(uid64_, sizeof(uid64_), DeviceIdentity::uid64());
    randomSeed((uint32_t)micros());
}

bool SettingsStore::tryMount() {
    if (sdOk_) {
        return true;
    }
    sdOk_ = SD.begin(BUILTIN_SDCARD);
    return sdOk_;
}

bool SettingsStore::loadFromCard() {
    if (!sdOk_) {
        return false;
    }
    if (!SD.exists(kSettingsPath)) {
        applyDefaults_();
        usedDefault_ = true;
        initialized_ = false;
        (void)save_();
        return true;
    }
    // A single bad read must not discard a valid file.
    constexpr uint8_t kReadAttempts = 3;
    for (uint8_t attempt = 0; attempt < kReadAttempts; attempt++) {
        if (readExisting_()) {
            return true;
        }
    }
    applyDefaults_();
    usedDefault_ = true;
    initialized_ = false;
    (void)save_();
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
    if (!sdOk_) {
        return false;
    }
    const Role prevRole = role_;
    char prevCode[sizeof(deviceCode_)];
    memcpy(prevCode, deviceCode_, sizeof(deviceCode_));
    const bool prevInit = initialized_;
    role_ = r;
    copyStr(deviceCode_, sizeof(deviceCode_), DeviceIdentity::deviceCode());
    initialized_ = true;
    if (!save_()) {
        role_ = prevRole;
        memcpy(deviceCode_, prevCode, sizeof(deviceCode_));
        initialized_ = prevInit;
        return false;
    }
    return true;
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

bool SettingsStore::setLinkLostAndSave(uint32_t linkLostMs) {
    linkLostMs_ = linkLostMs;
    if (!sdOk_) {
        return false;
    }
    return save_();
}

bool SettingsStore::clearSessionAndSave() {
    abpDevAddr_ = 0;
    fCntUp_ = 0;
    fCntDown_ = 0;
    if (!sdOk_) {
        return false;
    }
    return save_();
}

bool SettingsStore::setAutoJoinAndSave(uint8_t enabled) {
    autoJoin_ = coerceAutoJoin(enabled);
    if (!sdOk_) {
        return false;
    }
    return save_();
}

bool SettingsStore::setUlHopAndSave(bool hop) {
    ulHop_ = hop;
    if (!sdOk_) {
        return false;
    }
    return save_();
}

bool SettingsStore::setUlChannelAndSave(uint8_t channel) {
    ulChannel_ = channel;
    if (!sdOk_) {
        return false;
    }
    return save_();
}

bool SettingsStore::setTxDrAndSave(uint8_t dr) {
    if (dr > 5) {
        return false;
    }
    txDr_ = dr;
    if (!sdOk_) {
        return false;
    }
    return save_();
}

bool SettingsStore::setTxPowerAndSave(uint8_t txPower) {
    if (txPower > 7) {
        return false;
    }
    txPower_ = txPower;
    if (!sdOk_) {
        return false;
    }
    return save_();
}

bool SettingsStore::setNbTransAndSave(uint8_t nbTrans) {
    if (nbTrans < 1 || nbTrans > 15) {
        return false;
    }
    nbTrans_ = nbTrans;
    if (!sdOk_) {
        return false;
    }
    return save_();
}

bool SettingsStore::setJoinEuiAndSave(const char* hex16) {
    if (!isHexLen(hex16, 16)) {
        return false;
    }
    copyStr(joinEuiHex_, sizeof(joinEuiHex_), hex16);
    if (!sdOk_) {
        return false;
    }
    return save_();
}

bool SettingsStore::setAppKeyAndSave(const char* hex32) {
    if (!isHexLen(hex32, 32)) {
        return false;
    }
    copyStr(appKeyHex_, sizeof(appKeyHex_), hex32);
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

bool SettingsStore::setSessionAndSave(uint32_t devAddr, const uint8_t nwkSKey[16], const uint8_t appSKey[16],
                                      uint32_t fCntUp, uint32_t fCntDown) {
    if (nwkSKey == nullptr || appSKey == nullptr) {
        return false;
    }
    char nwkHex[33];
    char appHex[33];
    static const char* kHex = "0123456789ABCDEF";
    for (size_t i = 0; i < 16; i++) {
        nwkHex[i * 2] = kHex[(nwkSKey[i] >> 4) & 0x0F];
        nwkHex[i * 2 + 1] = kHex[nwkSKey[i] & 0x0F];
        appHex[i * 2] = kHex[(appSKey[i] >> 4) & 0x0F];
        appHex[i * 2 + 1] = kHex[appSKey[i] & 0x0F];
    }
    nwkHex[32] = '\0';
    appHex[32] = '\0';
    if (abpDevAddr_ == devAddr && fCntUp_ == fCntUp && fCntDown_ == fCntDown && strcmp(nwkSKeyHex_, nwkHex) == 0 &&
        strcmp(appSKeyHex_, appHex) == 0) {
        return true;
    }
    copyStr(nwkSKeyHex_, sizeof(nwkSKeyHex_), nwkHex);
    copyStr(appSKeyHex_, sizeof(appSKeyHex_), appHex);
    abpDevAddr_ = devAddr;
    fCntUp_ = fCntUp;
    fCntDown_ = fCntDown;
    if (!sdOk_) {
        return false;
    }
    return save_();
}

bool SettingsStore::setDriftAndSave(int32_t rate1000, uint64_t anchorUs, bool valid) {
    driftValid_ = valid;
    driftRate1000_ = valid ? rate1000 : 0;
    driftAnchorUs_ = valid ? anchorUs : 0;
    if (!sdOk_) {
        return false;
    }
    return save_();
}

bool SettingsStore::factoryResetAndSave() {
    Role keep = role_;
    role_ = keep;
    copyStr(uid64_, sizeof(uid64_), DeviceIdentity::uid64());
    deviceCode_[0] = '\0';
    initialized_ = false;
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
    linkLostMs_ = 20000;
    autoJoin_ = 1;
    ulHop_ = false;
    ulChannel_ = 0;
    txDr_ = 5;
    txPower_ = 0;
    nbTrans_ = 1;
    driftValid_ = false;
    driftRate1000_ = 0;
    driftAnchorUs_ = 0;
    if (!sdOk_) {
        return false;
    }
    if (SD.exists(kSettingsPath)) {
        SD.remove(kSettingsPath);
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
    SerialLog::eventMsg("lw_band", bandName_);
    SerialLog::eventMsgInt("lw_linkcheck_interval_ms", "ms", (int32_t)linkCheckIntervalMs_);
    SerialLog::eventMsgInt("lw_link_lost_ms", "ms", (int32_t)linkLostMs_);
    SerialLog::eventMsgInt("lw_auto_join", "on", (int32_t)autoJoin_);
    SerialLog::eventMsgInt("lw_ul_hop", "hop", ulHop_ ? 1 : 0);
    SerialLog::eventMsgInt("lw_ul_channel", "ch", (int32_t)ulChannel_);
    SerialLog::eventMsgInt("lw_tx_dr", "dr", (int32_t)txDr_);
    SerialLog::eventMsgInt("lw_tx_power", "pwr", (int32_t)txPower_);
    SerialLog::eventMsgInt("lw_nb_trans", "n", (int32_t)nbTrans_);
    SerialLog::eventDeviceInfo();
}
