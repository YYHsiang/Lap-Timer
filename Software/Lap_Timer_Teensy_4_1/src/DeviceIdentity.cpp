#include "DeviceIdentity.h"

#include <TeensyID.h>

const char* DeviceIdentity::uid64() {
    return teensyUID64();
}
