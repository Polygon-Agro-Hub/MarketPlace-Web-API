const crypto = require('crypto');

const getKey = () => {
  const k = Buffer.from(process.env.RESET_ENC_KEY || '', 'hex');
  if (k.length !== 32) throw new Error('RESET_ENC_KEY must be 32 bytes (64 hex chars)');
  return k;
};

exports.encryptPayload = (payload, ttlMs = 15 * 60 * 1000) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getKey(), iv);
  const data = JSON.stringify({ ...payload, exp: Date.now() + ttlMs });
  const enc = Buffer.concat([cipher.update(data, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64url');
};

exports.decryptPayload = (token) => {
  const raw = Buffer.from(token, 'base64url');
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const enc = raw.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', getKey(), iv);
  decipher.setAuthTag(tag);
  const dec = Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
  const payload = JSON.parse(dec);
  if (!payload.exp || payload.exp < Date.now()) throw new Error('EXPIRED_TOKEN');
  return payload;
};