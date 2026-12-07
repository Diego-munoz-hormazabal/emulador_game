import { GameMultiAccountSnapshot, IPCEvents, RootStore } from '@lindo/shared'
import { ipcMain, safeStorage } from 'electron'
import * as argon2 from 'argon2'
import ElectronStore from 'electron-store'
import { onSnapshot } from 'mobx-state-tree'
import { UnlockWindow } from './windows'
import { logger } from './logger'
import { decrypt, deriveKey, encrypt, generateSalt, hashPassword, isLegacy, legacyDecrypt } from './secure-crypto'

interface MultiAccountStore {
  // argon2 hash of the master password (wrapped by the OS keychain when available)
  masterPassword: string
  useSecureStorage: boolean
  // encrypted GameMultiAccount snapshot
  multiAccountState: string
  // salt for deriving the encryption key from the master password (base64)
  encryptionSalt: string
}

export class MultiAccount {
  private _store = new ElectronStore<MultiAccountStore>()
  private _rootStore: RootStore
  // only the derived key is kept in memory, never the master password itself
  private _key?: Buffer

  constructor(rootStore: RootStore) {
    this._rootStore = rootStore

    onSnapshot(rootStore.optionStore.gameMultiAccount, (snapshot) => {
      if (!rootStore.optionStore.gameMultiAccount.locked && this._key) {
        logger.debug('Multi-account is unlocked, gonna encrypt the store')
        this._encryptAndSaveState(snapshot, this._key)
      }
    })

    ipcMain.handle(IPCEvents.SAVE_MASTER_PASSWORD, (event, masterPassword) => {
      return this._saveMasterPassword(masterPassword)
    })

    ipcMain.handle(IPCEvents.REMOVE_MASTER_PASSWORD, () => {
      return this._removeMasterPassword()
    })

    ipcMain.handle(IPCEvents.CHANGE_MASTER_PASSWORD, (event, masterPassword, oldPassword) => {
      return this._changeMasterPassword(masterPassword, oldPassword)
    })

    ipcMain.handle(IPCEvents.IS_MASTER_PASSWORD_CONFIGURED, () => {
      return this._isMasterPasswordConfigured()
    })

    ipcMain.handle(IPCEvents.DECRYPT_CHARACTER_PASSWORD, (event, input: string) => {
      return decrypt(input, this._requireKey())
    })

    ipcMain.handle(IPCEvents.ENCRYPT_CHARACTER_PASSWORD, (event, input: string) => {
      return encrypt(input, this._requireKey())
    })

    ipcMain.handle(IPCEvents.UNLOCK_APPLICATION, async (event, masterPassword: string) => {
      return this._unlockApplication(masterPassword)
    })

    this._isMasterPasswordConfigured().then((isConfigured) => {
      this._rootStore.optionStore.gameMultiAccount.setConfigured(isConfigured)
    })
  }

  async isEnabled() {
    return (await this._isMasterPasswordConfigured()) && this._rootStore.optionStore.multiAccountEnabled
  }

  async unlockWithTeam() {
    const unlockWindow = new UnlockWindow(this._rootStore)
    const closeListener = () => {
      unlockWindow.close()
    }
    ipcMain.on(IPCEvents.CLOSE_UNLOCK_WINDOW, closeListener)

    const selectTeamId = await new Promise<string>((resolve, reject) => {
      ipcMain.handleOnce(IPCEvents.SELECT_TEAM_TO_CONNECT, async (event, teamId: string) => {
        resolve(teamId)
      })
      unlockWindow.once('close', () => {
        reject(new Error('Multi-account unlock window was closed'))
      })
    })

    // close the window and return the selected team id
    unlockWindow.close()
    ipcMain.removeListener(IPCEvents.CLOSE_UNLOCK_WINDOW, closeListener)
    return selectTeamId
  }

  private _requireKey(): Buffer {
    if (!this._key) throw new Error('Master password is not configured')
    return this._key
  }

  private async _removeMasterPassword(): Promise<void> {
    this._store.delete('masterPassword')
    this._store.delete('multiAccountState')
    this._store.delete('useSecureStorage')
    this._store.delete('encryptionSalt')
    this._key = undefined
    this._rootStore.optionStore.restoreGameMultiAccount({})
  }

  private async _changeMasterPassword(masterPassword: string, oldPassword: string): Promise<boolean> {
    if (!(await this._checkMasterPassword(oldPassword))) return false

    const oldKey = await this._deriveStoredKey(oldPassword)
    const state = this._readState(oldPassword, oldKey)

    // switch to the new password (new salt, new key) and re-encrypt everything
    await this._saveMasterPassword(masterPassword)
    const newKey = this._requireKey()
    const reEncrypted = this._reEncryptCharacters(
      state,
      (value) => (isLegacy(value) ? legacyDecrypt(value, oldPassword) : decrypt(value, oldKey)),
      newKey
    )
    this._encryptAndSaveState(reEncrypted, newKey)
    this._restoreState(reEncrypted)
    return true
  }

  private async _saveMasterPassword(masterPassword: string): Promise<void> {
    const isEncryptionAvailable = await safeStorage.isEncryptionAvailable()
    let encryptedPassword = await hashPassword(masterPassword)
    if (!isEncryptionAvailable) {
      logger.warn('Safe storage is not available, warn multi-account will use non secure storage')
      this._store.set('useSecureStorage', false)
    } else {
      const buffer = safeStorage.encryptString(encryptedPassword)
      encryptedPassword = JSON.stringify(buffer.toJSON())
      this._store.set('useSecureStorage', true)
    }
    this._store.set('masterPassword', encryptedPassword)

    const salt = generateSalt()
    this._store.set('encryptionSalt', salt.toString('base64'))
    this._key = await deriveKey(masterPassword, salt)

    this._rootStore.optionStore.gameMultiAccount.setConfigured(true)
    this._rootStore.optionStore.gameMultiAccount.unlock()
  }

  private async _isMasterPasswordConfigured(): Promise<boolean> {
    return this._store.has('masterPassword')
  }

  private async _checkMasterPassword(input: string): Promise<boolean> {
    const encryptedPassword = this._store.get('masterPassword')
    const isEncrypted = this._store.get('useSecureStorage')
    let hashedPassword = encryptedPassword
    if (isEncrypted) {
      const buffer = Buffer.from(JSON.parse(encryptedPassword))
      hashedPassword = await safeStorage.decryptString(buffer)
    }
    return argon2.verify(hashedPassword, input)
  }

  /** Key for the stored salt; installs from before the migration get a fresh salt. */
  private async _deriveStoredKey(masterPassword: string): Promise<Buffer> {
    let saltB64 = this._store.get('encryptionSalt')
    if (!saltB64) {
      saltB64 = generateSalt().toString('base64')
      this._store.set('encryptionSalt', saltB64)
    }
    return deriveKey(masterPassword, Buffer.from(saltB64, 'base64'))
  }

  private _readState(masterPassword: string, key: Buffer): GameMultiAccountSnapshot | undefined {
    const encryptedState = this._store.get('multiAccountState')
    if (!encryptedState) return undefined
    const json = isLegacy(encryptedState) ? legacyDecrypt(encryptedState, masterPassword) : decrypt(encryptedState, key)
    return JSON.parse(json)
  }

  private _reEncryptCharacters(
    state: GameMultiAccountSnapshot | undefined,
    decryptOld: (value: string) => string,
    key: Buffer
  ): GameMultiAccountSnapshot | undefined {
    if (!state) return undefined
    return {
      ...state,
      characters: state.characters.map((character) => ({
        ...character,
        password: encrypt(decryptOld(character.password), key)
      }))
    }
  }

  private _restoreState(state: GameMultiAccountSnapshot | undefined) {
    if (state) this._rootStore.optionStore.restoreGameMultiAccount(state)
    this._rootStore.optionStore.gameMultiAccount.setConfigured(true)
    this._rootStore.optionStore.gameMultiAccount.unlock()
  }

  private _encryptAndSaveState(snapshot: GameMultiAccountSnapshot | undefined, key: Buffer): void {
    if (!snapshot) return
    this._store.set('multiAccountState', encrypt(JSON.stringify(snapshot), key))
  }

  private async _unlockApplication(masterPassword: string): Promise<boolean> {
    const passwordOk = await this._checkMasterPassword(masterPassword)
    if (!passwordOk) return false

    const key = await this._deriveStoredKey(masterPassword)
    const encryptedState = this._store.get('multiAccountState')
    let state = this._readState(masterPassword, key)

    // migrate data written by the old crypto-js scheme
    const needsMigration =
      (encryptedState && isLegacy(encryptedState)) || state?.characters.some((c) => isLegacy(c.password))
    if (state && needsMigration) {
      logger.info('Multi-account -> migrating stored passwords to argon2id + AES-256-GCM')
      state = this._reEncryptCharacters(
        state,
        (value) => (isLegacy(value) ? legacyDecrypt(value, masterPassword) : decrypt(value, key)),
        key
      )
      this._encryptAndSaveState(state, key)
    }

    this._key = key
    logger.debug('Multi-account is unlocked')
    this._restoreState(state)
    return true
  }
}
