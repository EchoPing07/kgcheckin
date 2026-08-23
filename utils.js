// ============================================================
// 工具函数 —— 日志脱敏、cookie 解析、延时等
// ============================================================

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SENSITIVE_KEYS = new Set([
  'token', 'vip_token', 'viptoken', 'cookie', 'authorization',
  'pat', 'gh_token', 'userinfo', 'password',
  'mobile', 'phone', 'qrcode', 'key',
]);
// 注意：'code' 不在脱敏列表中——它承载 axios 错误码（ECONNRESET 等）等诊断信息

const DISPLAY_NAME_KEYS = new Set(['nickname', 'username', 'display_name', 'displayname']);
const IDENTIFIER_KEYS = new Set(['userid', 'user_id', 'uid', 'kguid', 'kugouid', 't_userid']);

// ---- 日志前缀（替代 ANSI 彩色输出，适配青龙面板） ----

function log(level, msg) {
  const ts = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
  console.log(`[${ts}] [${level}] ${msg}`);
}

const logInfo  = (msg) => log('INFO', msg);
const logWarn  = (msg) => log('WARN', msg);
const logError = (msg) => log('ERROR', msg);
const logSuccess = (msg) => log('SUCCESS', msg);

// ---- 延时 ----

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---- 北京时间日期信息 ----

const SHANGHAI_TZ = 'Asia/Shanghai';

/**
 * 按北京时间获取日期字符串与周日标记。
 * 日志时区固定为 Asia/Shanghai，签到周期判断必须与之一致，
 * 否则 UTC 容器上「周日刷新」会落到错误的日期（北京时间周日 01:10 = UTC 周六 17:10）。
 * @param {Date?} now
 * @returns {{dateStr: string, isSunday: boolean}}
 */
function getShanghaiDateInfo(now = new Date()) {
  const dateStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: SHANGHAI_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const weekday = now.toLocaleDateString('en-US', { timeZone: SHANGHAI_TZ, weekday: 'short' });
  return { dateStr, isSunday: weekday === 'Sun' };
}

// ---- Cookie 工具 ----

/**
 * 解析 KUGOU_CK 环境变量
 * 格式：userid1#token1[#t1[#guid#mac#dev[#dfid]]]]@userid2#token2...
 * t1 为 token 续期链（由服务端签发），guid/mac/dev/dfid 为概念版设备信息
 * @param {string} envValue
 * @returns {Array<{userid: string, token: string, t1?: string, KUGOU_API_GUID?: string, KUGOU_API_MAC?: string, KUGOU_API_DEV?: string, dfid?: string}>}
 */
function parseKgCookie(envValue) {
  if (!envValue || !envValue.trim()) {
    throw new Error('KUGOU_CK 环境变量未配置或为空');
  }
  return envValue.split('@').map((item) => {
    const parts = item.trim().split('#');
    if (parts.length < 2 || !parts[0] || !parts[1]) {
      // 报错内容脱敏：格式错误的片段很可能包含 token，不能原样进日志/通知
      throw new Error(`KUGOU_CK 格式错误，期望 userid#token，实际(已脱敏): ${sanitizeString(maskCookieValue(item))}`);
    }
    const user = { userid: parts[0].trim(), token: parts[1].trim() };
    if (parts[2]) user.t1 = parts[2].trim();
    if (parts[3]) user.KUGOU_API_GUID = parts[3].trim();
    if (parts[4]) user.KUGOU_API_MAC = parts[4].trim();
    if (parts[5]) user.KUGOU_API_DEV = parts[5].trim();
    if (parts[6]) user.dfid = parts[6].trim();
    return user;
  });
}

/**
 * 序列化 KUGOU_CK 环境变量值（仅包含已有字段，保持向后兼容）
 * @param {Array<{userid: string, token: string, t1?: string, KUGOU_API_GUID?: string, KUGOU_API_MAC?: string, KUGOU_API_DEV?: string, dfid?: string}>} accounts
 * @returns {string}
 */
function serializeKgCookie(accounts) {
  return accounts
    .map((u) => [u.userid, u.token, u.t1, u.KUGOU_API_GUID, u.KUGOU_API_MAC, u.KUGOU_API_DEV, u.dfid].filter((v) => v).join('#'))
    .join('@');
}

/**
 * 补齐概念版设备信息（用于 login_by_token 的 t2 字段及请求指纹）
 * 由 userid 确定性生成，无需额外持久化；已有字段（如抓包所得真实值）保持不变。
 * dfid 缺省时同样按 userid 生成，避免所有用户共用 dfid='-' 导致
 * mid/uuid 指纹完全一致、被服务端聚类识别。
 * @param {{userid: string, token: string, t1?: string, KUGOU_API_GUID?: string, KUGOU_API_MAC?: string, KUGOU_API_DEV?: string, dfid?: string}} user
 */
function ensureDeviceCookie(user) {
  const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
  if (!user.KUGOU_API_GUID) user.KUGOU_API_GUID = md5(`kgcheckin:${user.userid}`);
  if (!user.KUGOU_API_MAC) user.KUGOU_API_MAC = '02:00:00:00:00:00';
  if (!user.KUGOU_API_DEV) user.KUGOU_API_DEV = md5(`kgcheckin_dev:${user.userid}`).slice(0, 10).toUpperCase();
  if (!user.dfid) user.dfid = md5(`kgcheckin_dfid:${user.userid}`);
}

/**
 * 对 KUGOU_CK 形式的字符串脱敏（掩去 token 与 t1，保留 userid 与设备字段）
 * @param {string} raw
 * @returns {string}
 */
function maskCookieValue(raw) {
  return String(raw ?? '').split('@').map((seg) => {
    const parts = seg.split('#');
    if (parts.length < 2) {
      // 非法片段：无法定位 token 位置，仅保留长度信息用于排障
      return `[已脱敏:${seg.length}字符]`;
    }
    for (const idx of [1, 2]) { // token / t1
      if (parts[idx]) parts[idx] = `${parts[idx].slice(0, 4)}***${parts[idx].slice(-4)}`;
    }
    return parts.join('#');
  }).join('@');
}

// ---- 并发锁（防止青龙任务重叠时的 last-write-wins 回写竞争） ----

const LOCK_STALE_MS = 3 * 60 * 60 * 1000;

/**
 * 尝试获取运行锁（O_EXCL 原子创建；超过 3 小时的陈旧锁自动接管）
 * 锁机制自身故障时不阻塞主流程（返回 ok:true 且 path 为 null）
 * @returns {{ok: boolean, path: string?}}
 */
function tryAcquireRunLock() {
  const lockPath = path.join(os.tmpdir(), 'kgcheckin.lock');
  const write = () => fs.writeFileSync(lockPath, String(Date.now()), { flag: 'wx' });
  try {
    write();
    return { ok: true, path: lockPath };
  } catch (e) {
    if (e?.code !== 'EEXIST') return { ok: true, path: null };
  }
  let stale = true;
  try {
    const ts = Number(fs.readFileSync(lockPath, 'utf8').trim());
    stale = !Number.isFinite(ts) || Date.now() - ts > LOCK_STALE_MS;
  } catch { /* 锁文件不可读视为陈旧 */ }
  if (stale) {
    try { fs.unlinkSync(lockPath); } catch { /* 忽略 */ }
    try {
      write();
      return { ok: true, path: lockPath };
    } catch { /* 竞争失败 */ }
  }
  return { ok: false, path: lockPath };
}

/**
 * 释放运行锁
 * @param {string?} lockPath
 */
function releaseRunLock(lockPath) {
  if (!lockPath) return;
  try { fs.unlinkSync(lockPath); } catch { /* 已删除或不可写 */ }
}

// ---- 脱敏工具 ----

function sanitizeString(value) {
  return value
    .replace(/(github_pat_[A-Za-z0-9_]+|gh[pousr]_[A-Za-z0-9]{20,})/g, '[REDACTED]')
    .replace(/(?<!\d)(1[3-9]\d{9})(?!\d)/g, (phone) => `${phone.slice(0, 2)}*******${phone.slice(-2)}`);
}

function maskDisplayName(value) {
  const text = String(value ?? '');
  const chars = Array.from(text);
  if (chars.length === 0) return '';
  if (chars.length === 1) return `${chars[0]}********`;
  if (chars.length === 2) return `${chars[0]}********${chars[1]}`;
  return `${chars.slice(0, 2).join('')}********${chars[chars.length - 1]}`;
}

function maskIdentifier(value) {
  const text = String(value ?? '');
  const chars = Array.from(text);
  if (chars.length === 0) return '';
  if (chars.length <= 2) return '*'.repeat(chars.length);
  if (chars.length <= 6) return `${chars[0]}***${chars[chars.length - 1]}`;
  return `${chars.slice(0, 3).join('')}***${chars.slice(-2).join('')}`;
}

function redactValue(key, value) {
  const nk = String(key).toLowerCase();
  if (DISPLAY_NAME_KEYS.has(nk)) return maskDisplayName(value);
  if (IDENTIFIER_KEYS.has(nk)) return maskIdentifier(value);
  if (SENSITIVE_KEYS.has(nk)) return '[REDACTED]';
  if (typeof value === 'string') return sanitizeString(value);
  return value;
}

function sanitizeForLog(value, depth = 0) {
  if (value == null) return value;
  if (typeof value !== 'object') return typeof value === 'string' ? sanitizeString(value) : value;
  if (depth >= 4) return '[Object]';
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => sanitizeForLog(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, sanitizeForLog(redactValue(k, v), depth + 1)]),
  );
}

function summarizeResponse(response) {
  const safe = sanitizeForLog(response);
  if (!safe || typeof safe !== 'object') return safe;

  const summary = {};
  for (const key of ['status', 'code', 'error_code', 'errcode', 'error', 'msg', 'message', 'httpStatus', 'networkError']) {
    if (safe[key] !== undefined) summary[key] = safe[key];
  }
  if (safe.data && typeof safe.data === 'object') {
    summary.data = {};
    for (const key of ['status', 'code', 'error_code', 'errcode', 'msg', 'message', 'nickname', 'userid']) {
      if (safe.data[key] !== undefined) summary.data[key] = safe.data[key];
    }
  }
  return Object.keys(summary).length > 0 ? summary : safe;
}

module.exports = {
  parseKgCookie, serializeKgCookie, ensureDeviceCookie,
  logInfo, logWarn, logError, logSuccess,
  delay, maskDisplayName, maskIdentifier, sanitizeForLog, summarizeResponse,
  getShanghaiDateInfo, maskCookieValue, tryAcquireRunLock, releaseRunLock,
};
