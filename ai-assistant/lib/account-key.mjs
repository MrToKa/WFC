import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';

async function masterKey() {
  const file = process.env.WFC_ACCOUNT_KEY_FILE || '/run/secrets/wfc-account-key';
  const encoded = (await readFile(file, 'utf8')).trim();
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32 || key.toString('base64') !== encoded) throw Error('Invalid account encryption key');
  return key;
}

// Layout v1: 12-byte nonce, 16-byte authentication tag, ciphertext.
// The account ID and purpose are authenticated so rows cannot be swapped across users.
function context(owner) {
  return Buffer.from('wfc/openai/account-key/v1/' + owner);
}

export async function sealAccountKey(owner, value) {
  const nonce = randomBytes(12);
  const key = await masterKey();
  try {
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(context(owner));
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
  } finally {
    key.fill(0);
  }
}

export async function openAccountKey(owner, envelope) {
  const key = await masterKey();
  try {
    const cipher = createDecipheriv('aes-256-gcm', key, envelope.subarray(0, 12));
    cipher.setAAD(context(owner));
    cipher.setAuthTag(envelope.subarray(12, 28));
    return Buffer.concat([cipher.update(envelope.subarray(28)), cipher.final()]).toString('utf8');
  } finally {
    key.fill(0);
  }
}
