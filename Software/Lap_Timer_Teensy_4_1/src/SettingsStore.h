#ifndef SETTINGS_STORE_H
#define SETTINGS_STORE_H

#include <Arduino.h>
#include <stdint.h>

// SD-backed settings (/settings.json). Role is runtime; one firmware image for all boards.
class SettingsStore {
  public:
    enum class Role : uint8_t { Master = 0, Slave = 1 };

    /** Seed identity. Does not touch the SD card or the initialized flag. */
    static void prepare();
    /**
     * One SD.begin attempt. Failure leaves initialized_ unchanged so a later
     * success can still read /settings.json.
     */
    static bool tryMount();
    /**
     * Read /settings.json after a successful mount.
     * Missing file, initialized false, empty device_code, or a file that still
     * fails to parse after a short retry all leave initialized() false.
     * A torn file is rewritten as a clean uninitialized settings file.
     */
    static bool loadFromCard();

    static bool sdOk() { return sdOk_; }
    static Role role() { return role_; }
    static bool isMaster() { return role_ == Role::Master; }
    static bool isSlave() { return role_ == Role::Slave; }
    static const char* uid64() { return uid64_; }
    static const char* deviceCode() { return deviceCode_; }
    static bool initialized() { return initialized_; }

    // LoRaWAN credentials / regional plan
    static const char* bandName() { return bandName_; }
    static const char* joinEuiHex() { return joinEuiHex_; }
    static const char* devEuiHex() { return devEuiHex_; }
    static const char* appKeyHex() { return appKeyHex_; }
    static const char* nwkSKeyHex() { return nwkSKeyHex_; }
    static const char* appSKeyHex() { return appSKeyHex_; }
    static uint32_t abpDevAddr() { return abpDevAddr_; }
    static uint32_t fCntUp() { return fCntUp_; }
    static uint32_t fCntDown() { return fCntDown_; }
    static uint32_t linkCheckIntervalMs() { return linkCheckIntervalMs_; }
    /**
     * Slave: ms without LinkCheckAns before leave + re-OTAA (0 = disable).
     * Independent of linkCheckIntervalMs.
     */
    static uint32_t linkLostMs() { return linkLostMs_; }
    /**
     * Auto OTAA join enable (0=off, 1=on). Not a time period.
     * When on, LwJoinRetry uses LoRaWAN Ch.7 back-off (DevEUI-seeded random 1–3 s
     * + aggregate airtime caps). When off, join only on demand (`lw join`).
     * Ref: LoRaWAN TS001-1.0.3 Chapter 7 Retransmissions back-off
     */
    static uint8_t autoJoin() { return autoJoin_; }
    /** Slave uplink: hop across regional channels after each TX (default false). */
    static bool ulHop() { return ulHop_; }
    /** Slave uplink: fixed channel index when hop is off (default 0 = plan.uplink[0]). */
    static uint8_t ulChannel() { return ulChannel_; }
    /** Default / LinkADR data-rate index (AS923 DR0–DR5). */
    static uint8_t txDr() { return txDr_; }
    /** AS923 TXPower encoding index 0–7 (EIRP = MaxEIRP − 2×n). */
    static uint8_t txPower() { return txPower_; }
    /** LinkADR NbTrans (1–15). */
    static uint8_t nbTrans() { return nbTrans_; }

    static bool setRoleAndSave(Role r);
    static bool initializeAndSave(Role r, bool force = false);
    static bool setBandAndSave(const char* band);
    static bool setSessionCounters(uint32_t fCntUp, uint32_t fCntDown);
    /** Persist OTAA/ABP session (DevAddr + session keys + counters) to SD. */
    static bool setSessionAndSave(uint32_t devAddr, const uint8_t nwkSKey[16], const uint8_t appSKey[16],
                                  uint32_t fCntUp, uint32_t fCntDown);
    /** Clear persisted session (DevAddr=0) so boot does not ABP-restore a dead session. */
    static bool clearSessionAndSave();
    static bool setLinkCheckIntervalAndSave(uint32_t intervalMs);
    static bool setLinkLostAndSave(uint32_t linkLostMs);
    /** Coerces any non-zero to 1. Also used by legacy `lw join interval` alias. */
    static bool setAutoJoinAndSave(uint8_t enabled);
    static bool setUlHopAndSave(bool hop);
    static bool setUlChannelAndSave(uint8_t channel);
    static bool setTxDrAndSave(uint8_t dr);
    static bool setTxPowerAndSave(uint8_t txPower);
    static bool setNbTransAndSave(uint8_t nbTrans);
    static bool setJoinEuiAndSave(const char* hex16);
    static bool setAppKeyAndSave(const char* hex32);
    static bool factoryResetAndSave();

    /** Soft-clock drift compensation (µs/s × 1000). Loaded into LapTimerClock on begin. */
    static bool driftValid() { return driftValid_; }
    static int32_t driftRate1000() { return driftRate1000_; }
    static uint64_t driftAnchorUs() { return driftAnchorUs_; }
    static bool setDriftAndSave(int32_t rate1000, uint64_t anchorUs, bool valid);

    static void emitBootEvents();

  private:
    static void applyDefaults_();
    /** Parse an existing file into RAM. False on open or JSON failure; does not write. */
    static bool readExisting_();
    static bool save_();

    static bool sdOk_;
    static bool usedDefault_;
    static bool initialized_;
    static Role role_;
    static char uid64_[17];
    static char deviceCode_[9];

    static char bandName_[8];
    static char joinEuiHex_[17];
    static char devEuiHex_[17];
    static char appKeyHex_[33];
    static char nwkSKeyHex_[33];
    static char appSKeyHex_[33];
    static uint32_t abpDevAddr_;
    static uint32_t fCntUp_;
    static uint32_t fCntDown_;
    static uint32_t linkCheckIntervalMs_;
    static uint32_t linkLostMs_;
    static uint8_t autoJoin_;
    static bool ulHop_;
    static uint8_t ulChannel_;
    static uint8_t txDr_;
    static uint8_t txPower_;
    static uint8_t nbTrans_;
    static bool driftValid_;
    static int32_t driftRate1000_;
    static uint64_t driftAnchorUs_;
};

#endif
