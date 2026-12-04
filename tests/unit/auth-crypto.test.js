import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { sha1Bytes } from '../../src/util/sha1.js';
import { sha256Bytes, sha256Hex, toHex } from '../../src/util/sha256.js';
import { hmacSha1, base32Encode, totp, verifyTotp } from '../../src/auth/otp.js';
import { utf8Encode } from '../../src/util/base64.js';

const B = s => utf8Encode(s);

test('SHA-1 / SHA-256 / HMAC-SHA1 与 Node 实现一致（含分块边界长度）', () => {
  for (const s of ['', 'abc', 'a'.repeat(55), 'a'.repeat(64), 'a'.repeat(1000), '中文🎉']) {
    assert.equal(toHex(sha1Bytes(B(s))), crypto.createHash('sha1').update(s).digest('hex'));
    assert.equal(toHex(sha256Bytes(B(s))), crypto.createHash('sha256').update(s).digest('hex'));
    assert.equal(sha256Hex(s), crypto.createHash('sha256').update(s).digest('hex'));
    for (const k of ['', 'key', 'k'.repeat(64), 'k'.repeat(100)]) {
      assert.equal(toHex(hmacSha1(B(k), B(s))), crypto.createHmac('sha1', k).update(s).digest('hex'));
    }
  }
});

test('TOTP（RFC 6238 附录 B 测试向量，SHA-1，8 位）', () => {
  const key = B('12345678901234567890');
  const cases = [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']];
  for (const [t, code] of cases) assert.equal(totp(key, Math.floor(t / 30), 8), code);
});

test('TOTP 校验：时钟偏差与防重放', () => {
  const secret = base32Encode(B('12345678901234567890'));
  const now = 1111111111;
  const code = totp(B('12345678901234567890'), Math.floor(now / 30));
  const step = verifyTotp(secret, code, now);
  assert.equal(step, Math.floor(now / 30));
  assert.equal(verifyTotp(secret, code, now + 30), step, '允许一个时间步的偏差');
  assert.equal(verifyTotp(secret, code, now + 90), null, '超出偏差');
  assert.equal(verifyTotp(secret, code, now, step), null, '同一时间步不可重复使用');
  assert.equal(verifyTotp(secret, '12345', now), null);
});
