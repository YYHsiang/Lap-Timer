#include <Arduino.h>
#include <LoraSx1262.h>

#define MODE_SLAVE 0
#define MODE_MASTER 1

//TODO: RF_SW  HIGH for receive only and LOW for transmit only.
#define SX1262_RF_SW   A0

uint8_t mode = MODE_SLAVE;

// MODE_MASTER
byte receiveBuff[255];

// MODE_SLAVE
byte* payload_test = "0x40";
