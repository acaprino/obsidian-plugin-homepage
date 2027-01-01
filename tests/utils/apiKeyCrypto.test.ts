import { describe, it, expect, beforeEach, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { decryptString, encryptString, encryptStringEx, isEncrypted, _resetDeviceKeyCache } from '../../src/utils/apiKeyCrypto';

/**
 * These tests only run in environments where WebCrypto + IndexedDB are available.
 * Happy-dom exposes both. The tests marked (crypto) skip themselves if the
 * environment lacks key generation or IndexedDB.
 */
const hasCryptoAndIdb =
  typeof globalThis.crypto?.subtle?.generateKey === 'function' &&
  typeof globalThis.indexedDB !== 'undefined';

beforeEach(() => {
  _resetDeviceKeyCache();
});

describe('isEncrypted', () => {
  it('detects the enc:v1: wire-format prefix', () => {
    expect(isEncrypted('enc:v1:iv:ct')).toBe(true);
    expect(isEncrypted('plain value')).toBe(false);
    expect(isEncrypted('')).toBe(false);
    expect(isEncrypted('enc:v0:iv:ct')).toBe(false); // different version
  });
});

describe('encryptString / decryptString', () => {
  it('never returns a plaintext fallback without a key store', async () => {
    vi.stubGlobal('indexedDB', undefined);
    try {
      const result = await encryptStringEx('secret-value');
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain('secret-value');
      await expect(encryptString('secret-value')).rejects.toThrow(/encrypt/i);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.skipIf(!hasCryptoAndIdb)('round-trips any plaintext (crypto)', async () => {
    const plaintexts = ['sk-short', 'sk-live-' + 'x'.repeat(48), 'unicode → 🔐 ∂', '   whitespace   '];
    for (const pt of plaintexts) {
      const enc = await encryptString(pt);
      expect(isEncrypted(enc)).toBe(true);
      expect(enc).not.toContain(pt); // sanity
      const dec = await decryptString(enc);
      expect(dec).toBe(pt);
    }
  });

  it('is idempotent for empty strings (no encryption needed)', async () => {
    expect(await encryptString('')).toBe('');
    expect(await decryptString('')).toBe('');
  });

  it.skipIf(!hasCryptoAndIdb)('is idempotent — encrypting an already-encrypted value is a no-op (crypto)', async () => {
    const enc = await encryptString('sk-secret');
    expect(isEncrypted(enc)).toBe(true);
    expect(await encryptString(enc)).toBe(enc);
  });

  it.skipIf(!hasCryptoAndIdb)('returns null when ciphertext is tampered (crypto)', async () => {
    const enc = await encryptString('sk-secret');
    // Flip the last base64 character — AES-GCM authenticates, so this must fail.
    const tampered = enc.slice(0, -2) + (enc.at(-2) === 'a' ? 'b' : 'a') + enc.at(-1);
    const result = await decryptString(tampered);
    expect(result).toBeNull();
  });

  it('returns null on malformed enc:v1: payloads', async () => {
    expect(await decryptString('enc:v1:no-separator')).toBeNull();
  });

  it('treats non-encrypted input as plaintext pass-through', async () => {
    expect(await decryptString('plain')).toBe('plain');
  });

  it.skipIf(!hasCryptoAndIdb)('two encryptions of the same plaintext produce different ciphertexts (IV reuse check)', async () => {
    const a = await encryptString('sk-same');
    const b = await encryptString('sk-same');
    expect(a).not.toBe(b);
    expect(await decryptString(a)).toBe('sk-same');
    expect(await decryptString(b)).toBe('sk-same');
  });

  it.skipIf(!hasCryptoAndIdb)('classifies a thrown encrypt() as TRANSIENT so the caller never downgrades to plaintext at rest (M1)', async () => {
    _resetDeviceKeyCache();
    // Force a successful key load, then make the actual encrypt throw.
    const spy = vi.spyOn(crypto.subtle, 'encrypt').mockRejectedValue(new Error('boom'));
    try {
      const r = await encryptStringEx('sk-secret');
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.reason).toBe('crypto-error');
        // A later save may retry a transient failure.
        expect(r.transient).toBe(true);
      }
    } finally {
      spy.mockRestore();
    }
  });
});

describe('device key under parallel first use (N6)', () => {
  it('encrypts every value with the same stored key, so all decrypt after a restart', async () => {
    const previous = globalThis.indexedDB;
    globalThis.indexedDB = new IDBFactory(); // a device that has no key yet
    _resetDeviceKeyCache();

    const [a, b, c] = await Promise.all([encryptString('one'), encryptString('two'), encryptString('three')]);
    _resetDeviceKeyCache(); // a restart: the cached CryptoKey is gone, the IndexedDB record stays

    expect(await Promise.all([decryptString(a), decryptString(b), decryptString(c)])).toEqual(['one', 'two', 'three']);
    globalThis.indexedDB = previous;
    _resetDeviceKeyCache();
  });
});
