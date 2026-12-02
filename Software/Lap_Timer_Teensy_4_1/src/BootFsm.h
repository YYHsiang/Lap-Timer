#ifndef BOOT_FSM_H
#define BOOT_FSM_H

#include <stdint.h>

class LapTimer;

/**
 * Firmware boot after InitHw (serial is already up).
 * LoadSd retries the card. WaitSetup is USB init only.
 * StartRadio brings up role pins and the SX1262. Run is the live stack.
 */
namespace BootFsm {

enum class Phase : uint8_t { LoadSd = 0, WaitSetup, StartRadio, Run };

Phase phase();

/** Serial thread: settings were saved. Radio thread reloads the card. */
void requestLoadSd();

/** True while Run and no reload is waiting. Stack poll must not run otherwise. */
bool isRunning();

/** StartRadio or Run, and no reload waiting. Join/uplink/radio-init may run. */
bool acceptsRadioCommands();

/**
 * Advance one step. When this returns true the caller is in Run and should
 * poll the stack, then call onRadioFault() if the radio dropped.
 */
bool poll(LapTimer& lt, void (*dio1)(void));

/** Run → StartRadio. Does not touch the SD card. */
void onRadioFault();

} // namespace BootFsm

#endif
