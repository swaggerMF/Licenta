import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

// Local single-user default. Filesystem permissions protect this key; encryption
// alone does not protect against someone who can read both key and ciphertext.
export function localStorageKey(directory) {
  const filename = path.join(directory, 'storage.key');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!existsSync(filename)) {
    if (existsSync(path.join(directory, 'state.enc'))) {
      throw new Error('CareLink history exists without its local key. Supply the original CARELINK_STORAGE_KEY or restore storage.key.');
    }
    try { writeFileSync(filename, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const info = lstatSync(filename);
  if (!info.isFile() || (info.mode & 0o077)) throw new Error('CareLink storage.key must be a private regular file (permissions 0600).');
  const key = readFileSync(filename, 'utf8').trim();
  if (!/^[a-f0-9]{64}$/i.test(key)) throw new Error('Invalid CareLink storage.key. Restore the original key; it will not be replaced automatically.');
  return key;
}

export class CareLinkStore {
  constructor(filename, key) {
    if (!/^[a-f0-9]{64}$/i.test(key || '')) throw new Error('CARELINK_STORAGE_KEY must contain 64 hexadecimal characters.');
    this.filename = filename;
    this.key = Buffer.from(key, 'hex');
    this.queue = Promise.resolve();
  }

  async read() {
    await this.queue;
    let text;
    try { text = await readFile(this.filename, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return null; throw new Error('CareLink storage could not be read.'); }
    try {
      const { version, iv, tag, data } = JSON.parse(text);
      if (version !== 1) throw new Error();
      const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64'));
      decipher.setAAD(Buffer.from('carelink-storage-v1'));
      decipher.setAuthTag(Buffer.from(tag, 'base64'));
      return JSON.parse(Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8'));
    } catch { throw new Error('CareLink storage cannot be decrypted. Restore the original storage key.'); }
  }

  write(value) {
    const plaintext = JSON.stringify(value);
    const pending = this.queue.then(async () => {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', this.key, iv);
      cipher.setAAD(Buffer.from('carelink-storage-v1'));
      const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      const temporary = `${this.filename}.${randomBytes(8).toString('hex')}.tmp`;
      await mkdir(path.dirname(this.filename), { recursive: true, mode: 0o700 });
      try {
        await writeFile(temporary, JSON.stringify({ version: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }), { mode: 0o600, flag: 'wx' });
        await rename(temporary, this.filename);
      } finally { await rm(temporary, { force: true }); }
    });
    this.queue = pending.catch(() => {});
    return pending;
  }
}
