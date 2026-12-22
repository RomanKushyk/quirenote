// A token kept where somebody else may read it: AES-256-GCM under a key the caller draws, the
// relay's from its client secret and a session's from its id (*Auth model*).
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/** A FRESH RANDOM 96-BIT NONCE EVERY SEAL, NIST SP 800-38D §8.2.2's construction: GCM loses both
 *  its secrecy and its integrity once a nonce repeats under one key. */
export const seal = (key: Buffer, text: string): string => {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
  const sealed = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, sealed, cipher.getAuthTag()]).toString('base64url');
};

/** The text, or nothing for a value this key did not seal: altered, cut short, or another key's.
 *  GCM refuses each of them at `final`, and a value too short to hold a tag before that. */
export const unseal = (key: Buffer, value: string): string | undefined => {
  const bytes = Buffer.from(value, 'base64url');
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, NONCE_BYTES), {
      authTagLength: TAG_BYTES,
    }).setAuthTag(bytes.subarray(bytes.length - TAG_BYTES));
    const text = Buffer.concat([
      decipher.update(bytes.subarray(NONCE_BYTES, bytes.length - TAG_BYTES)),
      decipher.final(),
    ]);
    return text.toString('utf8');
  } catch {
    return undefined;
  }
};
