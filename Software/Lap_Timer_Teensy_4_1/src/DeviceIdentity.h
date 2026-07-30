#ifndef DEVICE_IDENTITY_H
#define DEVICE_IDENTITY_H

#include <Arduino.h>
#include <stdint.h>

class DeviceIdentity {
  public:
    /** 16-char contiguous lowercase hex (8 UID bytes). */
    static const char* uid64();
    /** 8-char hex from last 4 UID bytes (device_code). */
    static const char* deviceCode();
    static void uid64Bytes(uint8_t out[8]);
};

#endif
