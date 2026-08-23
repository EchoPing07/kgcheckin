// ============================================================
// 青龙面板 OpenAPI 交互 —— token 回写 + 通知推送
// ============================================================

const { execFileSync } = require('child_process');
const fs = require('node:fs');
const { logWarn } = require('./utils');

const QL_URL    = (process.env.QL_URL || 'http://127.0.0.1:5700').replace(/\/$/, '');
const QL_DIR    = process.env.QL_DIR || '/ql';
const CLIENT_ID = process.env.QL_CLIENT_ID;
const SECRET    = process.env.QL_CLIENT_SECRET;
const FETCH_TIMEOUT_MS = 15000;

let _token = null;

// ---- 内部工具 ----

async function qlFetch(path, options = {}) {
  const res = await fetch(`${QL_URL}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { code: res.status || 0, message: `青龙接口返回非 JSON 内容: ${text.slice(0, 120)}` };
  }
}

/**
 * 获取青龙 OpenAPI 访问令牌
 */
async function getQlToken() {
  if (_token) return _token;
  if (!CLIENT_ID || !SECRET) {
    throw new Error('未配置 QL_CLIENT_ID / QL_CLIENT_SECRET，无法自动回写 token');
  }
  const query = `client_id=${encodeURIComponent(CLIENT_ID)}&client_secret=${encodeURIComponent(SECRET)}`;
  const data = await qlFetch(`/open/auth/token?${query}`);
  if (data.code === 200 && data.data?.token) {
    _token = data.data.token;
    return _token;
  }
  throw new Error(`获取青龙 token 失败: ${data.message || JSON.stringify(data)}`);
}

// ---- 环境变量操作 ----

/**
 * 按名称搜索环境变量，优先返回启用状态的匹配项
 * @param {string} envName  变量名（如 "KUGOU_CK"）
 * @returns {Promise<{id: number, name: string, value: string, remarks: string}|null>}
 */
async function searchEnv(envName) {
  try {
    const token = await getQlToken();
    const data = await qlFetch(`/open/envs?searchValue=${encodeURIComponent(envName)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (data.code === 200 && Array.isArray(data.data)) {
      const matches = data.data.filter((item) => item.name === envName);
      // status 0 = 启用，1 = 停用；避免误更新同名停用变量
      return matches.find((item) => item.status === 0) || matches[0] || null;
    }
    return null;
  } catch (e) {
    logWarn(`查询青龙环境变量失败: ${e?.message || e}`);
    return null;
  }
}

/**
 * 更新环境变量值
 * @param {number} id     变量 ID
 * @param {string} name   变量名
 * @param {string} value  新值
 * @param {string} remarks 备注
 */
async function updateEnv(id, name, value, remarks = '') {
  const token = await getQlToken();
  const data = await qlFetch('/open/envs', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ id, name, value, remarks }),
  });
  return data.code === 200;
}

// ---- 通知 ----

// 青龙内置通知模块的候选路径（Node 模块，导出 sendNotify(title, content)）
const NOTIFY_MODULE_CANDIDATES = [
  `${QL_DIR}/scripts/notify.js`,
  '/ql/scripts/notify.js',
  `${QL_DIR}/data/scripts/notify.js`,
];

// 自备 bash 通知脚本的候选路径（保留旧机制；数组参数调用，无注入风险）
const NOTIFY_SCRIPT_CANDIDATES = [
  `${QL_DIR}/data/scripts/sendNotify`,
  `${QL_DIR}/scripts/sendNotify`,
];

/**
 * 发送通知，按以下顺序尝试：
 * 1. 自备 bash 脚本 sendNotify（若存在）
 * 2. 青龙内置 notify 模块（随青龙镜像分发，导出 sendNotify 函数）
 * 3. 均不可用时输出到日志兜底
 * 注意：content 可能包含需手动恢复的完整凭证（token 回写失败场景），属于恢复通道，
 * 兜底日志因此保留原文，不做脱敏。
 * @param {string} title   通知标题
 * @param {string} content 通知内容
 * @returns {Promise<boolean>} 是否通过前两种渠道发出
 */
async function sendNotify(title, content) {
  for (const scriptPath of NOTIFY_SCRIPT_CANDIDATES) {
    try {
      if (!fs.existsSync(scriptPath)) continue;
      execFileSync('bash', [scriptPath, title, content], { timeout: 15000, stdio: 'ignore' });
      return true;
    } catch (e) {
      logWarn(`通知脚本执行失败(${scriptPath}): ${e?.message || e}`);
    }
  }

  for (const modPath of NOTIFY_MODULE_CANDIDATES) {
    try {
      const mod = require(modPath);
      const fn = mod?.sendNotify || mod?.default?.sendNotify;
      if (typeof fn === 'function') {
        await fn(title, content);
        return true;
      }
    } catch { /* 路径不存在或加载失败，尝试下一个 */ }
  }

  console.log(`[NOTIFY] ${title}\n${content}`);
  return false;
}

module.exports = { searchEnv, updateEnv, sendNotify };
