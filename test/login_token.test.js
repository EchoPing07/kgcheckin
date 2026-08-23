'use strict';

// login_token 模块测试：用伪造的 useAxios 捕获请求，验证 t1/t2 加密明文格式与 HTTPS 降级策略。

process.env.KG_PLATFORM = 'lite';
process.env.platform = 'lite';

const test = require('node:test');
const assert = require('node:assert');
const loginByToken = require('../api/module/login_token');
const { cryptoAesDecrypt } = require('../api/util/crypto');

const { liteT1Key, liteT1Iv, liteT2Key, liteT2Iv, t2FixedPart } = loginByToken.CRYPTO_KEYS;

function makeRecorder(handler) {
  const calls = [];
  const fake = async (options) => {
    calls.push(options);
    return handler(options);
  };
  return { calls, fake };
}

const okResponse = { status: 200, body: { status: 1, data: { token: 'NEWTOKEN', userid: 42, t1: 'NEWT1' } }, cookie: [] };

test('t1/t2 加密明文格式（续期链 + 设备绑定）', async () => {
  const { calls, fake } = makeRecorder(() => okResponse);
  await loginByToken({
    cookie: {
      token: 'OLD', userid: '42', t1: 'PREV_T1',
      KUGOU_API_GUID: 'GUID1', KUGOU_API_MAC: 'MAC1', KUGOU_API_DEV: 'DEV1', dfid: 'DFID1',
    },
  }, fake);

  assert.equal(calls.length, 1);
  const data = calls[0].data;

  // t1 = AES("旧t1|毫秒时间戳")，无历史 t1 时为 "|毫秒时间戳"
  const t1Plain = cryptoAesDecrypt(data.t1, liteT1Key, liteT1Iv);
  assert.match(t1Plain, /^PREV_T1\|\d{13}$/);

  // t2 = AES("GUID|固定串|MAC|DEV|毫秒时间戳")
  const t2Plain = cryptoAesDecrypt(data.t2, liteT2Key, liteT2Iv);
  assert.match(t2Plain, new RegExp(`^GUID1\\|${t2FixedPart}\\|MAC1\\|DEV1\\|\\d{13}$`));

  assert.equal(data.dev, 'DEV1');
  assert.equal(data.dfid, 'DFID1');
});

test('无历史 t1 时续期链从空串起', async () => {
  const { calls, fake } = makeRecorder(() => okResponse);
  await loginByToken({ cookie: { token: 'x', userid: '1' } }, fake);
  const t1Plain = cryptoAesDecrypt(calls[0].data.t1, liteT1Key, liteT1Iv);
  assert.match(t1Plain, /^\|\d{13}$/);
});

test('主路径走 HTTPS 网关 + x-router 转发', async () => {
  const { calls, fake } = makeRecorder(() => okResponse);
  await loginByToken({ cookie: { token: 'x', userid: '1' } }, fake);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].baseURL, 'https://gateway.kugou.com');
  assert.equal(calls[0].headers['x-router'], 'login.user.kugou.com');
});

test('HTTPS 网络层失败时降级 http 直连（官方客户端行为）', async () => {
  const { calls, fake } = makeRecorder((options) => {
    if (options.baseURL.startsWith('https')) {
      // 模拟网关偶发 502：HTTP 状态码错误 → networkError
      throw { status: 502, body: { status: 0, networkError: true, msg: 'gateway 502' }, cookie: [] };
    }
    return okResponse;
  });
  const res = await loginByToken({ cookie: { token: 'x', userid: '1' } }, fake);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].baseURL, 'https://gateway.kugou.com');
  assert.equal(calls[1].baseURL, 'http://login.user.kugou.com');
  assert.equal(res.body.status, 1);
});

test('业务错误（服务端已应答）不触发降级重试', async () => {
  const { calls, fake } = makeRecorder(() => {
    throw { status: 502, body: { status: 0, error_code: 20010, msg: 'params error' }, cookie: [] };
  });
  await assert.rejects(loginByToken({ cookie: { token: 'x', userid: '1' } }, fake));
  assert.equal(calls.length, 1);
});
