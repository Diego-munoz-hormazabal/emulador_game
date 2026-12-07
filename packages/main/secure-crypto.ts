import crypto from 'crypto'
import * as argon2 from 'argon2'
import CryptoJS from 'crypto-js'

// Encrypted values look like "v2:<base64(iv | authTag | ciphertext)>".
// Anything without the prefix was written by the old crypto-js scheme.
const PREFIX = 'v2:'
const IV_LENGTH = 12
const TAG_LENGTH = 16

// argon2id key derivation: memory-hard, so guessing the master password from a
// stolen settings file is slow (the old scheme used a single MD5 round).
const KDF_OPTIONS = {
  type: argon2.argon2id,
  hashLength: 32,
  memoryCost: 64 * 1024, // KiB = 64 MiB
  timeCost: 3,
  parallelism: 1
} as const

export const generateSalt = (): Buffer => crypto.randomBytes(16)

export const deriveKey = (password: string, salt: Buffer): Promise<Buffer> =>
  argon2.hash(password, { ...KDF_OPTIONS, salt, raw: true })

export const hashPassword = (password: string): Promise<string> =>
  argon2.hash(password, { type: argon2.argon2id, memoryCost: KDF_OPTIONS.memoryCost, timeCost: KDF_OPTIONS.timeCost })

export const isLegacy = (value: string): boolean => !value.startsWith(PREFIX)

export const encrypt = (plain: string, key: Buffer): string => {
  const iv = crypto.randomBytes(IV_LENGTH)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64')
}

export const decrypt = (value: string, key: Buffer): string => {
  if (isLegacy(value)) throw new Error('Legacy encrypted value, use legacyDecrypt')
  const data = Buffer.from(value.slice(PREFIX.length), 'base64')
  const iv = data.subarray(0, IV_LENGTH)
  const tag = data.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH)
  const ciphertext = data.subarray(IV_LENGTH + TAG_LENGTH)
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
}

// Old Lindo format (crypto-js passphrase AES, base64 wrapped). Only read, to
// migrate existing data; never written anymore.
export const legacyDecrypt = (value: string, password: string): string => {
  const decData = CryptoJS.enc.Base64.parse(value).toString(CryptoJS.enc.Utf8)
  return CryptoJS.AES.decrypt(decData, password).toString(CryptoJS.enc.Utf8)
}
