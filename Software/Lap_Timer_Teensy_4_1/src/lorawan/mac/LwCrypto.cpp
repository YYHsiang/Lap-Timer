#include "LwCrypto.h"

#include <RadioLib.h>
#include <string.h>

namespace LwCrypto {

void aes128Encrypt(const uint8_t key[16], const uint8_t* in, size_t len, uint8_t* out) {
    uint8_t k[16];
    memcpy(k, key, 16);
    RadioLibAES128Instance.init(k);
    (void)RadioLibAES128Instance.encryptECB(in, len, out);
}

void aesCmac(const uint8_t key[16], const uint8_t* msg, size_t len, uint8_t out[16]) {
    uint8_t k[16];
    memcpy(k, key, 16);
    RadioLibAES128Instance.init(k);
    RadioLibAES128Instance.generateCMAC(msg, len, out);
}

/**
 * Compute Join Request MIC.
 * Ref: LoRaWAN TS001-1.0.3 §6.2.4 Join-request message
 */
void computeJoinRequestMic(const uint8_t appKey[16], const uint8_t* msgWithoutMic, size_t lenWithoutMic,
                           uint8_t micOut[4]) {
    uint8_t cmac[16];
    aesCmac(appKey, msgWithoutMic, lenWithoutMic, cmac);
    memcpy(micOut, cmac, 4);
}

/**
 * Compute Join Accept MIC.
 * Ref: LoRaWAN TS001-1.0.3 §6.2.5 Join-accept message
 */
void computeJoinAcceptMic(const uint8_t appKey[16], const uint8_t* msgWithoutMic, size_t lenWithoutMic,
                          uint8_t micOut[4]) {
    uint8_t cmac[16];
    aesCmac(appKey, msgWithoutMic, lenWithoutMic, cmac);
    memcpy(micOut, cmac, 4);
}

/**
 * Derive NwkSKey (0x01) or AppSKey (0x02).
 * Ref: LoRaWAN TS001-1.0.3 §6.2.5 — aes128_encrypt(AppKey, 0x0x | JoinNonce | NetID | DevNonce | pad16)
 */
void deriveSessionKey(uint8_t keyType, const uint8_t appKey[16], uint32_t joinNonce, uint32_t netId,
                      uint16_t devNonce, uint8_t outKey[16]) {
    uint8_t block[16];
    memset(block, 0, sizeof(block));
    block[0] = keyType;
    block[1] = static_cast<uint8_t>(joinNonce & 0xFF);
    block[2] = static_cast<uint8_t>((joinNonce >> 8) & 0xFF);
    block[3] = static_cast<uint8_t>((joinNonce >> 16) & 0xFF);
    block[4] = static_cast<uint8_t>(netId & 0xFF);
    block[5] = static_cast<uint8_t>((netId >> 8) & 0xFF);
    block[6] = static_cast<uint8_t>((netId >> 16) & 0xFF);
    block[7] = static_cast<uint8_t>(devNonce & 0xFF);
    block[8] = static_cast<uint8_t>((devNonce >> 8) & 0xFF);
    aes128Encrypt(appKey, block, 16, outKey);
}

/**
 * Encrypt/decrypt FRMPayload.
 * Ref: LoRaWAN TS001-1.0.3 §4.3.3 Frame payload encryption
 */
void cryptFrmPayload(const uint8_t key[16], uint8_t dir, uint32_t devAddr, uint32_t fCnt, uint8_t* payload,
                     size_t len) {
    if (payload == nullptr || len == 0) {
        return;
    }
    uint8_t ai[16];
    uint8_t si[16];
    size_t offset = 0;
    uint8_t blockIndex = 1;
    while (offset < len) {
        memset(ai, 0, sizeof(ai));
        ai[0] = 0x01;
        ai[5] = dir;
        ai[6] = static_cast<uint8_t>(devAddr & 0xFF);
        ai[7] = static_cast<uint8_t>((devAddr >> 8) & 0xFF);
        ai[8] = static_cast<uint8_t>((devAddr >> 16) & 0xFF);
        ai[9] = static_cast<uint8_t>((devAddr >> 24) & 0xFF);
        ai[10] = static_cast<uint8_t>(fCnt & 0xFF);
        ai[11] = static_cast<uint8_t>((fCnt >> 8) & 0xFF);
        ai[12] = static_cast<uint8_t>((fCnt >> 16) & 0xFF);
        ai[13] = static_cast<uint8_t>((fCnt >> 24) & 0xFF);
        ai[15] = blockIndex;
        aes128Encrypt(key, ai, 16, si);
        size_t n = len - offset;
        if (n > 16) {
            n = 16;
        }
        for (size_t i = 0; i < n; i++) {
            payload[offset + i] ^= si[i];
        }
        offset += n;
        blockIndex++;
    }
}

/**
 * Compute data-frame MIC.
 * Ref: LoRaWAN TS001-1.0.3 §4.4 Message integrity code (MIC)
 */
void computeDataMic(const uint8_t nwkSKey[16], uint8_t dir, uint32_t devAddr, uint32_t fCnt,
                    const uint8_t* msgWithoutMic, size_t lenWithoutMic, uint8_t micOut[4]) {
    uint8_t b0[16];
    memset(b0, 0, sizeof(b0));
    b0[0] = 0x49;
    b0[5] = dir;
    b0[6] = static_cast<uint8_t>(devAddr & 0xFF);
    b0[7] = static_cast<uint8_t>((devAddr >> 8) & 0xFF);
    b0[8] = static_cast<uint8_t>((devAddr >> 16) & 0xFF);
    b0[9] = static_cast<uint8_t>((devAddr >> 24) & 0xFF);
    b0[10] = static_cast<uint8_t>(fCnt & 0xFF);
    b0[11] = static_cast<uint8_t>((fCnt >> 8) & 0xFF);
    b0[12] = static_cast<uint8_t>((fCnt >> 16) & 0xFF);
    b0[13] = static_cast<uint8_t>((fCnt >> 24) & 0xFF);
    b0[15] = static_cast<uint8_t>(lenWithoutMic & 0xFF);

    // CMAC over B0 || msg
    uint8_t tmp[16 + LwMac::kMaxPhyPayload];
    if (lenWithoutMic > LwMac::kMaxPhyPayload) {
        memset(micOut, 0, 4);
        return;
    }
    memcpy(tmp, b0, 16);
    memcpy(tmp + 16, msgWithoutMic, lenWithoutMic);
    uint8_t cmac[16];
    aesCmac(nwkSKey, tmp, 16 + lenWithoutMic, cmac);
    memcpy(micOut, cmac, 4);
}

/**
 * Encrypt Join-Accept payload (JoinNonce..MIC).
 * Ref: LoRaWAN TS001-1.0.3 §6.2.5 Join-accept message
 */
void encryptJoinAccept(const uint8_t appKey[16], uint8_t* jaFromJoinNonce, size_t lenInclMic) {
    // NS produces ciphertext via aes128_decrypt(AppKey, plaintext); ED uses aes128_encrypt.
    // Ref: LoRaWAN TS001-1.0.3 §6.2.5 Join-accept message
    uint8_t k[16];
    uint8_t tmp[32];
    if (lenInclMic > sizeof(tmp) || (lenInclMic % 16) != 0) {
        return;
    }
    memcpy(k, appKey, 16);
    RadioLibAES128Instance.init(k);
    (void)RadioLibAES128Instance.decryptECB(jaFromJoinNonce, lenInclMic, tmp);
    memcpy(jaFromJoinNonce, tmp, lenInclMic);
}

/**
 * Decrypt Join-Accept on the end-device (aes128_encrypt).
 * Ref: LoRaWAN TS001-1.0.3 §6.2.5 Join-accept message
 */
void decryptJoinAccept(const uint8_t appKey[16], uint8_t* jaFromJoinNonce, size_t lenInclMic) {
    uint8_t tmp[32];
    if (lenInclMic > sizeof(tmp) || (lenInclMic % 16) != 0) {
        return;
    }
    aes128Encrypt(appKey, jaFromJoinNonce, lenInclMic, tmp);
    memcpy(jaFromJoinNonce, tmp, lenInclMic);
}

} // namespace LwCrypto
