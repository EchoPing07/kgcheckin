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

module.exports = (params, useAxios) => {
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

  return new Promise((resolve, reject) => {
    useAxios({
      // 直连 login 后端：官方客户端及所有参考实现均直连 http://login.user.kugou.com
      // （网关 gateway.kugou.com 在高频请求下偶发 502，且多一跳代理）
      // maxRedirects:0 兜底——若服务端发生 HTTP→HTTPS 重定向，宁可失败也不丢 POST body
      baseURL: 'http://login.user.kugou.com',
      // 官方客户端对概念版使用 /v5/login_by_token
      url: '/v5/login_by_token',
      method: 'POST',
      data: dataMap,
      cookie: params?.cookie,
      encryptType: 'android',
      headers: { 'x-router': 'login.user.kugou.com' },
      maxRedirects: 0,
    })
      .then((res) => {
        const { body } = res;
        if (body?.status && body?.status === 1) {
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
        resolve(res);
      })
      .catch((e) => reject(e));
  });
};
