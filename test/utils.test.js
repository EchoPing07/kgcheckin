'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  parseKgCookie, serializeKgCookie, ensureDeviceCookie,
  maskDisplayName, maskIdentifier, sanitizeForLog, summarizeResponse,
  getShanghaiDateInfo, maskCookieValue, tryAcquireRunLock, releaseRunLock,
} = require('../utils');

// ---- parseKgCookie / serializeKgCookie / ensureDeviceCookie ----

test('parseKgCookie 解析单账号最小格式', () => {
  const [user] = parseKgCookie('0001#tokenAAA');
  assert.deepStrictEqual(user, { userid: '0001', token: 'tokenAAA' });
});

test('parseKgCookie 解析多账号与全部可选字段（含 dfid）', () => {
  const users = parseKgCookie('1#t1#chain#g#m#d#f@2#t2');
  assert.equal(users.length, 2);
  assert.deepStrictEqual(users[0], {
    userid: '1', token: 't1', t1: 'chain',
    KUGOU_API_GUID: 'g', KUGOU_API_MAC: 'm', KUGOU_API_DEV: 'd', dfid: 'f',
  });
  assert.deepStrictEqual(users[1], { userid: '2', token: 't2' });
});

test('parseKgCookie 空值/格式错误时抛出', () => {
  assert.throws(() => parseKgCookie(''), /未配置或为空/);
  assert.throws(() => parseKgCookie('   '), /未配置或为空/);
  assert.throws(() => parseKgCookie('onlyuserid'), /格式错误/);
  assert.throws(() => parseKgCookie('user#'), /格式错误/);
  assert.throws(() => parseKgCookie('a#b@'), /格式错误/);
});

test('parseKgCookie 格式错误报错不泄露原始凭证', () => {
  try {
    parseKgCookie('SECRET_TOKEN_ALONE');
    assert.fail('应当抛出');
  } catch (e) {
    assert.ok(!e.message.includes('SECRET_TOKEN_ALONE'), `报错不应包含原始串: ${e.message}`);
    assert.match(e.message, /已脱敏/);
  }
});

test('parse → serialize 往返稳定', () => {
  const raw = '1#tok1#c1#g1#m1#d1#f1@2#tok2';
  const again = serializeKgCookie(parseKgCookie(raw));
  assert.equal(again, raw);
});

test('serializeKgCookie 仅包含已有字段', () => {
  const out = serializeKgCookie([{ userid: '1', token: 't' }, { userid: '2', token: 't2', t1: 'x' }]);
  assert.equal(out, '1#t@2#t2#x');
});

test('ensureDeviceCookie 补齐字段且确定性、保留已有字段', () => {
  const a = { userid: '42', token: 't' };
  const b = { userid: '42', token: 't2' };
  ensureDeviceCookie(a);
  ensureDeviceCookie(b);
  // 同 userid 确定性生成
  assert.equal(a.KUGOU_API_GUID, b.KUGOU_API_GUID);
  assert.equal(a.dfid, b.dfid);
  assert.match(a.KUGOU_API_GUID, /^[0-9a-f]{32}$/);
  assert.match(a.dfid, /^[0-9a-f]{32}$/);
  assert.equal(a.KUGOU_API_MAC, '02:00:00:00:00:00');
  assert.match(a.KUGOU_API_DEV, /^[0-9A-F]{10}$/);
  // 不同 userid 生成不同设备指纹
  const c = { userid: '43', token: 't' };
  ensureDeviceCookie(c);
  assert.notEqual(a.dfid, c.dfid);
  assert.notEqual(a.KUGOU_API_GUID, c.KUGOU_API_GUID);
  // 已有字段保持不变
  const d = { userid: '44', token: 't', dfid: 'REALDFID' };
  ensureDeviceCookie(d);
  assert.equal(d.dfid, 'REALDFID');
});

// ---- 脱敏 ----

test('maskDisplayName 处理空串/单字/双字/emoji', () => {
  assert.equal(maskDisplayName(''), '');
  assert.equal(maskDisplayName('张'), '张********');
  assert.equal(maskDisplayName('张三'), '张********三');
  assert.equal(maskDisplayName('张小三'), '张小********三');
  assert.equal(maskDisplayName('😀😀😀'), '😀😀********😀');
});

test('maskIdentifier 分长度掩码', () => {
  assert.equal(maskIdentifier(''), '');
  assert.equal(maskIdentifier('1'), '*');
  assert.equal(maskIdentifier('12'), '**');
  assert.equal(maskIdentifier('123456'), '1***6');
  assert.equal(maskIdentifier('12345678'), '123***78');
});

test('maskCookieValue 掩去 token 与 t1，保留其他字段', () => {
  const masked = maskCookieValue('1#tokenabcdef#chain12345@2#tok2');
  assert.ok(!masked.includes('tokenabcdef'));
  assert.ok(!masked.includes('chain12345'));
  assert.equal(masked.split('@')[0].split('#')[0], '1');
  assert.ok(masked.includes('***'));
});

test('sanitizeForLog: token 字段脱敏、userid 掩码、code 保留', () => {
  const out = sanitizeForLog({ token: 'SECRET', userid: '12345678', code: 'ECONNRESET', msg: 'ok' });
  assert.equal(out.token, '[REDACTED]');
  assert.equal(out.userid, '123***78');
  assert.equal(out.code, 'ECONNRESET'); // 诊断信息不再被误脱敏
});

test('sanitizeForLog: 手机号脱敏', () => {
  const out = sanitizeForLog({ msg: 'contact 13812345678 now' });
  assert.ok(!out.msg.includes('13812345678'));
  assert.ok(out.msg.includes('13*******78'));
});

test('summarizeResponse 提取诊断字段（含 networkError）', () => {
  const out = summarizeResponse({ status: 0, networkError: true, msg: 'timeout', code: 'ETIMEDOUT', extra: 'dropped' });
  assert.deepEqual(out, { status: 0, networkError: true, msg: 'timeout', code: 'ETIMEDOUT' });
});

// ---- 北京时间 ----

test('getShanghaiDateInfo 与本地时区无关（UTC 容器边界）', () => {
  // 北京周日 01:00 = UTC 周六 17:00 —— 旧实现按本地时区会误判为周六
  const sunday = getShanghaiDateInfo(new Date('2026-08-22T17:00:00Z'));
  assert.equal(sunday.dateStr, '2026-08-23');
  assert.equal(sunday.isSunday, true);

  // 北京周日晚 23:59（临界）
  const sundayLate = getShanghaiDateInfo(new Date('2026-08-23T15:59:00Z'));
  assert.equal(sundayLate.isSunday, true);

  // 北京周一 00:01（临界）
  const monday = getShanghaiDateInfo(new Date('2026-08-23T16:01:00Z'));
  assert.equal(monday.dateStr, '2026-08-24');
  assert.equal(monday.isSunday, false);
});

// ---- 并发锁 ----

test('运行锁：互斥、释放、陈旧接管', () => {
  const lockPath = path.join(os.tmpdir(), 'kgcheckin.lock');
  releaseRunLock(lockPath); // 清理历史残留，保证测试前置干净

  const first = tryAcquireRunLock();
  assert.equal(first.ok, true);
  assert.equal(first.path, lockPath);

  const second = tryAcquireRunLock();
  assert.equal(second.ok, false);

  releaseRunLock(first.path);
  const third = tryAcquireRunLock();
  assert.equal(third.ok, true);

  // 模拟陈旧锁：写入 4 小时前的时间戳后可被接管
  fs.writeFileSync(lockPath, String(Date.now() - 4 * 60 * 60 * 1000));
  const stale = tryAcquireRunLock();
  assert.equal(stale.ok, true);

  releaseRunLock(lockPath);
  assert.ok(!fs.existsSync(lockPath));
});
