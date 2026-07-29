#ifndef LW_CRYPTO_H
#define LW_CRYPTO_H

#include "LwMacTypes.h"

#include <stddef.h>
#include <stdint.h>

/**
 * LoRaWAN 1.0.3 cryptographic primitives (AES-128 ECB + AES-CMAC).
 * Ref: LoRaWAN TS001-1.0.3 §4.3.3 Message integrity code (MIC)
 * Ref: LoRaWAN TS001-1.0.3 §4.4 Message encryption
 * Ref: LoRaWAN TS001-1.0.3 §6.2.5 Join-accept message (encrypt / key derive)
 */
namespace LwCrypto {

/**
 * AES-128 ECB encrypt one or more 16-byte blocks (len must be multiple of 16).
 * Ref: LoRaWAN TS001-1.0.3 §6.2.5 Join-accept encryption uses AES-128 encrypt
 */
void aes128Encrypt(const uint8_t key[16], const uint8_t* in, size_t len, uint8_t* out);

/**
 * AES-CMAC; writes 16-byte MAC (caller may truncate to 4 for LoRaWAN MIC).
 * Ref: LoRaWAN TS001-1.0.3 §4.4 / IETF RFC4493 (AES-CMAC)
 */
void aesCmac(const uint8_t key[16], const uint8_t* msg, size_t len, uint8_t out[16]);

/**
 * Compute Join Request MIC (cmac(AppKey, MHDR|JoinEUI|DevEUI|DevNonce)[0..3]).
 * Ref: LoRaWAN TS001-1.0.3 §6.2.4 Join-request message
 */
void computeJoinRequestMic(const uint8_t appKey[16], const uint8_t* msgWithoutMic, size_t lenWithoutMic,
                           uint8_t micOut[4]);

/**
 * Compute Join Accept MIC over MHDR|JoinNonce|NetID|DevAddr|DLSettings|RxDelay|CFList.
 * Ref: LoRaWAN TS001-1.0.3 §6.2.5 Join-accept message
 */
void computeJoinAcceptMic(const uint8_t appKey[16], const uint8_t* msgWithoutMic, size_t lenWithoutMic,
                          uint8_t micOut[4]);

/**
 * Derive NwkSKey (type=0x01) or AppSKey (type=0x02) for LoRaWAN 1.0.x.
 * Ref: LoRaWAN TS001-1.0.3 §6.2.5 Join-accept — Session key derivation
 */
void deriveSessionKey(uint8_t keyType, const uint8_t appKey[16], uint32_t joinNonce, uint32_t netId,
                      uint16_t devNonce, uint8_t outKey[16]);

/**
 * Encrypt/decrypt FRMPayload in-place (CTR-like Ai blocks).
 * Ref: LoRaWAN TS001-1.0.3 §4.3.3 Frame payload encryption
 */
void cryptFrmPayload(const uint8_t key[16], uint8_t dir, uint32_t devAddr, uint32_t fCnt, uint8_t* payload,
                     size_t len);

/**
 * Compute data-frame MIC (cmac(NwkSKey, B0|MHDR|FHDR|FPort|FRMPayload)[0..3]).
 * Ref: LoRaWAN TS001-1.0.3 §4.4 Message integrity code (MIC)
 */
void computeDataMic(const uint8_t nwkSKey[16], uint8_t dir, uint32_t devAddr, uint32_t fCnt,
                    const uint8_t* msgWithoutMic, size_t lenWithoutMic, uint8_t micOut[4]);

/**
 * Encrypt Join-Accept payload (JoinNonce..MIC) with AppKey (AES encrypt blocks).
 * Ref: LoRaWAN TS001-1.0.3 §6.2.5 Join-accept message
 */
void encryptJoinAccept(const uint8_t appKey[16], uint8_t* jaFromJoinNonce, size_t lenInclMic);

/**
 * Decrypt Join-Accept payload (same as encrypt — AES ECB).
 * Ref: LoRaWAN TS001-1.0.3 §6.2.5 Join-accept message
 */
void decryptJoinAccept(const uint8_t appKey[16], uint8_t* jaFromJoinNonce, size_t lenInclMic);

} // namespace LwCrypto

#endif
