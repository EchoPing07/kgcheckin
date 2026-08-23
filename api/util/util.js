const crypto = require('node:crypto');

/**
 * 随机字符串
 * 使用 crypto.randomInt 保证均匀分布与密码学强度
 * （randomString 会被用作 AES 会话密钥种子，不能依赖 Math.random）
 * @param {number} len
 * @returns {string}
 */
const randomString = (len = 16) => {
  const keyString = '1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let out = '';
  for (let i = 0; i < len; i += 1) {
    out += keyString[crypto.randomInt(keyString.length)];
  }
  return out;
};

/**
 * 格式化 cookie
 * @param {string} cookie
 * @returns {string}
 */
const parseCookieString = (cookie) => {
  const t = cookie.replace(/\s*(Domain|domain|path|expires)=[^(;|$)]+;*/g, '');
  return t.replace(/;HttpOnly/g, '');
};

module.exports = {
  parseCookieString,
  randomString,
};
