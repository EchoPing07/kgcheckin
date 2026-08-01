// ============================================================
// 工具函数 —— 日志脱敏、cookie 解析、延时等
// ============================================================

const crypto = require('node:crypto');

const SENSITIVE_KEYS = new Set([
  'token', 'vip_token', 'viptoken', 'cookie', 'authorization',
  'pat', 'gh_token', 'userinfo', 'password', 'code',
  'mobile', 'phone', 'qrcode', 'key',
]);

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

// ---- Cookie 工具 ----

/**
 * 解析 KUGOU_CK 环境变量
 * 格式：userid1#token1[#t1[#guid#mac#dev]]@userid2#token2...
 * t1 为 token 续期链（由服务端签发），guid/mac/dev 为概念版设备信息
 * @param {string} envValue
 * @returns {Array<{userid: string, token: string, t1?: string, KUGOU_API_GUID?: string, KUGOU_API_MAC?: string, KUGOU_API_DEV?: string}>}
 */
function parseKgCookie(envValue) {
  if (!envValue || !envValue.trim()) {
    throw new Error('KUGOU_CK 环境变量未配置或为空');
  }
  return envValue.split('@').map((item) => {
    const parts = item.trim().split('#');
    if (parts.length < 2 || !parts[0] || !parts[1]) {
      throw new Error(`KUGOU_CK 格式错误，期望 userid#token，实际: ${item}`);
    }
    const user = { userid: parts[0].trim(), token: parts[1].trim() };
    if (parts[2]) user.t1 = parts[2].trim();
    if (parts[3]) user.KUGOU_API_GUID = parts[3].trim();
    if (parts[4]) user.KUGOU_API_MAC = parts[4].trim();
    if (parts[5]) user.KUGOU_API_DEV = parts[5].trim();
    return user;
  });
}

/**
 * 序列化 KUGOU_CK 环境变量值（仅包含已有字段，保持向后兼容）
 * @param {Array<{userid: string, token: string, t1?: string, KUGOU_API_GUID?: string, KUGOU_API_MAC?: string, KUGOU_API_DEV?: string}>} accounts
 * @returns {string}
 */
function serializeKgCookie(accounts) {
  return accounts
    .map((u) => [u.userid, u.token, u.t1, u.KUGOU_API_GUID, u.KUGOU_API_MAC, u.KUGOU_API_DEV].filter((v) => v).join('#'))
    .join('@');
}

/**
 * 补齐概念版设备信息（用于 login_by_token 的 t2 字段）
 * 由 userid 确定性生成，无需额外持久化；已有字段（如抓包所得真实值）保持不变
 * @param {{userid: string, token: string, t1?: string, KUGOU_API_GUID?: string, KUGOU_API_MAC?: string, KUGOU_API_DEV?: string}} user
 */
function ensureDeviceCookie(user) {
  const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
  if (!user.KUGOU_API_GUID) user.KUGOU_API_GUID = md5(`kgcheckin:${user.userid}`);
  if (!user.KUGOU_API_MAC) user.KUGOU_API_MAC = '02:00:00:00:00:00';
  if (!user.KUGOU_API_DEV) user.KUGOU_API_DEV = md5(`kgcheckin_dev:${user.userid}`).slice(0, 10).toUpperCase();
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
  for (const key of ['status', 'code', 'error_code', 'errcode', 'error', 'msg', 'message', 'httpStatus']) {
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
};
