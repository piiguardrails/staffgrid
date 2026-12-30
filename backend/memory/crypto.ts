import crypto from 'crypto';
import { config } from '../config.js';
import { EncryptedMemoryPayload, MemoryScope } from '../types/domain.js';

/**
 * AES-256-GCM Envelope Encryption with HKDF-SHA256 Scope-Derived Keys
 */
export class MemoryCrypto {
  private masterKey: Buffer;
  private readonly salt = 'virtualdesk-memory-vault-v1';

  constructor(customMasterKey?: string) {
    const rawKey = customMasterKey || config.memoryMasterKey;
    this.masterKey = crypto.createHash('sha256').update(rawKey).digest();
  }

  private deriveDek(scope: MemoryScope, ownerId: string, teamId: string): Buffer {
    let contextInfo = `scope:${scope}`;
    if (scope === 'private') contextInfo += `:owner:${ownerId}`;
    else if (scope === 'team') contextInfo += `:team:${teamId}`;
    else contextInfo += ':tenant:global';

    const derived = crypto.hkdfSync(
      'sha256',
      this.masterKey,
      Buffer.from(this.salt, 'utf-8'),
      Buffer.from(contextInfo, 'utf-8'),
      32
    );
    return Buffer.from(derived);
  }

  public encrypt(
    plaintext: string,
    scope: MemoryScope,
    ownerId: string,
    teamId: string
  ): EncryptedMemoryPayload {
    const dek = this.deriveDek(scope, ownerId, teamId);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', dek, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf-8'), cipher.final()]);
    return {
      ciphertext,
      iv,
      authTag: cipher.getAuthTag(),
      keyVersion: 1,
    };
  }

  public decrypt(
    payload: EncryptedMemoryPayload,
    scope: MemoryScope,
    ownerId: string,
    teamId: string
  ): string {
    const dek = this.deriveDek(scope, ownerId, teamId);
    const decipher = crypto.createDecipheriv('aes-256-gcm', dek, payload.iv);
    decipher.setAuthTag(payload.authTag);
    return Buffer.concat([decipher.update(payload.ciphertext), decipher.final()]).toString('utf-8');
  }
}

export const memoryCrypto = new MemoryCrypto();
