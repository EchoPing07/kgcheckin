'use strict';

// golden vector 测试：锁定当前签名实现的行为。
// 若向量变化且无人主动改代码，说明上游算法/密钥被意外改动（如依赖更新、文件同步覆盖）。

const test = require('node:test');
const assert = require('node:assert');
const { signatureAndroidParams, signKey } = require('../api/util/helper');

const PARAMS = { a: '1', b: '2', clienttime: 1700000000 };

test('signatureAndroidParams 概念版 golden vector', () => {
  process.env.platform = 'lite';
  assert.equal(signatureAndroidParams(PARAMS), '67f8624c840dc4c96a677f89ee4ff17e');
  assert.equal(signatureAndroidParams(PARAMS, '{"x":1}'), 'fdef2065c7872291794dea165f3bf557');
});

test('signatureAndroidParams 正式版 golden vector', () => {
  process.env.platform = 'normal';
  assert.equal(signatureAndroidParams(PARAMS), '7fbfa93b9d2db3e0471d2c2173067a6e');
});

test('signKey golden vector', () => {
  process.env.platform = 'lite';
  assert.equal(signKey('deadbeef', 'mid123', '42', 3116), '0a400e06b315d6a74d3af58ce955ff35');
  process.env.platform = 'normal';
  assert.equal(signKey('deadbeef', 'mid123', '42', 3116), 'b7ef0e7d9b9f68c5e2a4273cd7c016f9');
});
