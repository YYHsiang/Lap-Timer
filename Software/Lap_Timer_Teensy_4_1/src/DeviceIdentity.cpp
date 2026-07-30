#include "DeviceIdentity.h"

#include <TeensyID.h>
#include <stdio.h>
#include <string.h>

namespace {
uint8_t gUidBytes[8]{};
char gUidHex[17]{};
char gDeviceCode[9]{};

void refreshFromChip() {
    teensyUID64(gUidBytes);
    snprintf(gUidHex, sizeof(gUidHex), "%02x%02x%02x%02x%02x%02x%02x%02x", gUidBytes[0], gUidBytes[1],
             gUidBytes[2], gUidBytes[3], gUidBytes[4], gUidBytes[5], gUidBytes[6], gUidBytes[7]);
    snprintf(gDeviceCode, sizeof(gDeviceCode), "%02x%02x%02x%02x", gUidBytes[4], gUidBytes[5],
             gUidBytes[6], gUidBytes[7]);
}
} // namespace

const char* DeviceIdentity::uid64() {
    refreshFromChip();
    return gUidHex;
}

const char* DeviceIdentity::deviceCode() {
    refreshFromChip();
    return gDeviceCode;
}

void DeviceIdentity::uid64Bytes(uint8_t out[8]) {
    refreshFromChip();
    if (out != nullptr) {
        memcpy(out, gUidBytes, 8);
    }
}
