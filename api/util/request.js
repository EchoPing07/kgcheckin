const axios = require('axios');
const { cryptoMd5 } = require('./crypto');
const { signKey, signatureAndroidParams, signatureRegisterParams, signatureWebParams } = require('./helper');
const { parseCookieString } = require('./util');
const { appid, clientver, liteAppid, liteClientver } = require('./config');
const { resolveProxy } = require('./runtime');

const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_USER_AGENT = 'Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi';

/**
 * @typedef {{status: number;body: any, cookie: string[], headers?: Record<string, string>}} UseAxiosResponse
 */

/**
 * 请求创建
 * @param {Object} options
 * @param {'get' | 'GET' | 'post' | 'POST'} options.method 请求方法
 * @param {string} options.url 请求 url
 * @param {string?} options.baseURL
 * @param {Record<string, any>?} options.params 请求参数
 * @param {Record<string, any>?} options.data 请求Body
 * @param {Record<string, string | number>?} options.headers 请求headers
 * @param {'android' | 'web' | 'register'} options.encryptType signature加密方式
 * @param {{ [key: string]: string | number }} options.cookie 请求cookie
 * @param {boolean?} options.encryptKey
 * @param {boolean?} options.clearDefaultParams 清除默认请求参数
 * @param {boolean?} options.notSignature
 * @param {string?} options.ip
 * @param {string?} options.realIP
 * @param {number?} options.timeout 请求超时毫秒数（默认 15s；0 表示禁用但不推荐）
 * @returns {Promise<UseAxiosResponse>}
 */

const createRequest = async (options) => {
  const isLite = process.env.platform === 'lite';
  const dfid = options?.cookie?.dfid || '-'; // 自定义
  const dfidMd5 = cryptoMd5(dfid);
  const mid = `${dfidMd5}${dfidMd5.slice(0, 7)}`; // 可以自定义
  const uuid = cryptoMd5(`${dfid}${mid}`); // 可以自定义
  const token = options?.cookie?.token || '';
  const userid = options?.cookie?.userid || 0;
  const clienttime = Math.floor(Date.now() / 1000);
  const ip = options?.realIP || options?.ip || '';

  const headers = {
    'User-Agent': DEFAULT_USER_AGENT,
    ...(options?.headers || {}),
    dfid,
    clienttime,
    mid,
  };
  // 合并后可能残留 User-Agent 的大小写变体（模块用小写 user-agent），统一为默认键名
  for (const key of Object.keys(headers)) {
    if (key !== 'User-Agent' && key.toLowerCase() === 'user-agent') {
      headers['User-Agent'] = headers[key];
      delete headers[key];
    }
  }
  if (ip) {
    headers['X-Real-IP'] = ip;
    headers['X-Forwarded-For'] = ip;
  }

  const defaultParams = {
    dfid,
    mid,
    uuid,
    appid: isLite ? liteAppid : appid,
    clientver: isLite ? liteClientver : clientver,
    userid,
    clienttime,
  };

  if (token) defaultParams['token'] = token;
  const params = options?.clearDefaultParams ? options?.params || {} : Object.assign({}, defaultParams, options?.params || {});

  if (options?.encryptKey) {
    params['key'] = signKey(params['hash'], params['mid'], params['userid'], params['appid']);
  }

  const data = typeof options?.data === 'object' && options?.data !== null ? JSON.stringify(options.data) : options?.data || '';

  if (!params['signature'] && !options.notSignature) {
    switch (options?.encryptType) {
      case 'register':
        params['signature'] = signatureRegisterParams(params);
        break;
      case 'web':
        params['signature'] = signatureWebParams(params);
        break;
      case 'android':
      default:
        params['signature'] = signatureAndroidParams(params, data);
        break;
    }
  }

  const baseURL = options?.baseURL || 'https://gateway.kugou.com';
  const requestOptions = {
    params,
    data: options?.data,
    method: options.method,
    baseURL,
    url: options.url,
    headers,
    withCredentials: true,
    responseType: options.responseType,
    maxRedirects: options?.maxRedirects,
    timeout: options?.timeout ?? DEFAULT_TIMEOUT_MS,
  };

  const proxyConfig = resolveProxy();
  if (proxyConfig) {
    requestOptions.proxy = proxyConfig;
  }

  if (baseURL.includes('openapicdn')) {
    const query = Object.keys(params)
      .map((key) => `${key}=${params[key]}`)
      .join('&');
    requestOptions.url = `${options.url}?${query}`;
    requestOptions.params = {};
  }

  const answer = { status: 500, body: {}, cookie: [], headers: {} };
  let response;
  try {
    response = await axios(requestOptions);
  } catch (e) {
    // 网络层失败：连接失败 / 超时 / HTTP 状态码错误等。
    // networkError 标记供上层与「服务端已应答的业务错误」区分（业务错误在下方 reject，无此标记）
    const responseBody = e?.response?.data;
    const responseSummary = responseBody && typeof responseBody === 'object'
      ? {
          status: responseBody.status,
          code: responseBody.code,
          error_code: responseBody.error_code,
          errcode: responseBody.errcode,
          msg: responseBody.msg || responseBody.message || responseBody.error,
        }
      : {};
    answer.status = 502;
    answer.body = {
      status: 0,
      networkError: true,
      msg: responseSummary.msg || e?.message || 'request failed',
      code: e?.code,
      httpStatus: e?.response?.status,
      ...responseSummary,
    };
    throw answer;
  }

  answer.cookie = (response.headers['set-cookie'] || []).map((x) => parseCookieString(x));

  if (response.headers['ssa-code']) {
    answer.headers['ssa-code'] = response.headers['ssa-code'];
  }

  try {
    answer.body = JSON.parse(response.data.toString());
  } catch (error) {
    answer.body = response.data;
  }

  if (response.data.status === 0 || (response.data?.error_code && response.data.error_code !== 0)) {
    answer.status = 502;
    throw answer;
  }

  answer.status = 200;
  return answer;
};

module.exports = { createRequest };
