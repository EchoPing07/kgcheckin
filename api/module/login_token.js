// 刷新登录
const { cryptoAesDecrypt, cryptoAesEncrypt, cryptoRSAEncrypt, isLite } = require('../util');

const key = '90b8382a1bb4ccdcf063102053fd75b8';
const iv = 'f063102053fd75b8';

const liteKey = 'c24f74ca2820225badc01946dba4fdf7';
const liteIv = 'adc01946dba4fdf7';

// 概念版续期链(t1)/设备绑定(t2)专用密钥，与官方客户端一致
const liteT1Key = '5e4ef500e9597fe004bd09a46d8add98';
const liteT1Iv = '04bd09a46d8add98';
const liteT2Key = 'fd14b35e3f81af3817a20ae7adae7020';
const liteT2Iv = '17a20ae7adae7020';
const t2FixedPart = '0f607264fc6318a92b9e13c65db7cd3c';

const loginByToken = async (params, useAxios) => {
  const dateNow = Date.now();
  const token = params?.token || params?.cookie?.token || '';
  const userid = params?.userid || params?.cookie?.userid || '0';
  const encrypt = cryptoAesEncrypt({ clienttime: Math.floor(dateNow / 1000), token }, { key: isLite ? liteKey : key, iv: isLite ? liteIv : iv });
  const encryptParams = cryptoAesEncrypt({});
  const pk = cryptoRSAEncrypt({ clienttime_ms: dateNow, key: encryptParams.key }).toUpperCase();

  const dataMap = {
    dfid: params?.cookie?.dfid || '-',
    p3: encrypt,
    plat: 1,
    t1: 0,
    t2: 0,
    t3: 'MCwwLDAsMCwwLDAsMCwwLDA=',
    pk,
    params: encryptParams.str,
    userid,
    clienttime_ms: dateNow,
  };

  if (isLite) {
    // t1: 续期链，服务端每次签发新 t1，需持久化供下次刷新使用
    dataMap.t1 = cryptoAesEncrypt(params?.cookie?.t1 ? `${params.cookie.t1}|${dateNow}` : `|${dateNow}`, { key: liteT1Key, iv: liteT1Iv });
    // t2: 设备绑定（GUID|固定串|MAC|DEV|时间戳）
    dataMap.t2 = cryptoAesEncrypt(
      `${params?.cookie?.KUGOU_API_GUID || ''}|${t2FixedPart}|${params?.cookie?.KUGOU_API_MAC || ''}|${params?.cookie?.KUGOU_API_DEV || ''}|${dateNow}`,
      { key: liteT2Key, iv: liteT2Iv },
    );
    if (params?.cookie?.KUGOU_API_DEV) dataMap.dev = params.cookie.KUGOU_API_DEV;
  }

  const doRequest = (baseURL) => useAxios({
    // 传输安全：token 会出现在 URL 查询参数中，主路径走 HTTPS 网关（证书有效）+ x-router 转发。
    // login.user.kugou.com 直连 HTTPS 的证书为 *.kugou.com（仅覆盖一级子域），无法通过校验；
    // 降级路径保留官方客户端的 http 直连（网关对 login 后端偶发 502 时触发）。
    baseURL,
    url: '/v5/login_by_token',
    method: 'POST',
    data: dataMap,
    cookie: params?.cookie,
    encryptType: 'android',
    headers: { 'x-router': 'login.user.kugou.com' },
    maxRedirects: 0,
  }).then((res) => {
    const { body } = res;
    if (body?.status === 1) {
      if (body?.data?.secu_params) {
        const getToken = cryptoAesDecrypt(body.data.secu_params, encryptParams.key);
        if (typeof getToken === 'object') {
          res.body.data = { ...body.data, ...getToken };
          Object.keys(getToken).forEach((key) => res.cookie.push(`${key}=${getToken[key]}`));
        } else {
          res.body.data['token'] = getToken;
        }
      }
      // t1 续期链：服务端每次刷新签发新 t1，通过 body.data.t1 暴露给调用方持久化
      res.cookie.push(`t1=${res.body.data?.['t1'] || ''}`);
      res.cookie.push(`token=${res.body.data['token']}`);
      res.cookie.push(`userid=${res.body.data?.userid || 0}`);
      res.cookie.push(`vip_type=${res.body.data?.vip_type || 0}`);
      res.cookie.push(`vip_token=${res.body.data?.vip_token || ''}`);
    }
    return res;
  });

  try {
    return await doRequest('https://gateway.kugou.com');
  } catch (e) {
    // 仅在网络/HTTP 层失败时降级（网关 502、连接失败、超时等）；
    // 业务错误说明 login 后端已应答，重试无意义
    if (e?.body?.networkError) {
      return doRequest('http://login.user.kugou.com');
    }
    throw e;
  }
};

// 供测试解密验证 t1/t2 明文格式（密钥本身已随源码分发，导出不增加暴露面）
loginByToken.CRYPTO_KEYS = { liteT1Key, liteT1Iv, liteT2Key, liteT2Iv, t2FixedPart };

module.exports = loginByToken;
