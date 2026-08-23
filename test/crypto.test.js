'use strict';

process.env.KG_PLATFORM = 'lite';
process.env.platform = 'lite';

const test = require('node:test');
const assert = require('node:assert');
const {
  cryptoMd5, cryptoAesEncrypt, cryptoAesDecrypt, cryptoRSAEncrypt,
} = require('../api/util/crypto');

test('cryptoMd5 已知向量', () => {
  assert.equal(cryptoMd5('abc'), '900150983cd24fb0d6963f7d28e17f72');
});

test('AES: 显式 key+iv 时返回字符串并可解密还原', () => {
  const key = 'k'.repeat(32);
  const iv = 'i'.repeat(16);
  const enc = cryptoAesEncrypt('payload中文', { key, iv });
  assert.equal(typeof enc, 'string');
  assert.equal(cryptoAesDecrypt(enc, key, iv), 'payload中文');
});

test('AES: 无参数时返回 {str,key} 且可解密还原', () => {
  const enc = cryptoAesEncrypt({ a: 1, b: 'x' });
  assert.equal(typeof enc, 'object');
  assert.equal(typeof enc.key, 'string');
  assert.deepEqual(cryptoAesDecrypt(enc.str, enc.key), { a: 1, b: 'x' });
});

test('AES 回归: 仅传 key（不传 iv）必须返回 {str,key} 而非字符串', () => {
  // 历史 bug: 判断写成 opt?.key && opt?.key，导致 key-only 调用拿到错误返回类型
  const enc = cryptoAesEncrypt('secret-data', { key: 'seed-key' });
  assert.equal(typeof enc, 'object');
  assert.equal(enc.key, 'seed-key');
  assert.equal(cryptoAesDecrypt(enc.str, 'seed-key'), 'secret-data');
});

test('RSA: 返回 256 位 hex 且确定性', () => {
  const a = cryptoRSAEncrypt({ clienttime_ms: 1700000000000, key: 'ABC123' });
  const b = cryptoRSAEncrypt({ clienttime_ms: 1700000000000, key: 'ABC123' });
  assert.match(a, /^[0-9a-f]{256}$/);
  assert.equal(a, b);
});
