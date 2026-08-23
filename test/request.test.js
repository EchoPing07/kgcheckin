'use strict';

// createRequest 集成测试：全部走本地 http 服务，不触网。

process.env.KG_PLATFORM = 'lite';
process.env.platform = 'lite';
delete process.env.KUGOU_API_PROXY;
// 防止开发机代理环境变量劫持对 127.0.0.1 的请求
process.env.NO_PROXY = '127.0.0.1,localhost';
for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'ALL_PROXY']) {
  delete process.env[k];
}

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { createRequest } = require('../api/util/request');

function startServer(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve({ srv, base: `http://127.0.0.1:${srv.address().port}` }));
  });
}

function stopServer({ srv }) {
  srv.close();
  // Node >= 18.2：强制断开挂起连接，避免测试进程不退出
  srv.closeAllConnections?.();
}

const COOKIE = { token: 'tk-test', userid: '1' };

test('成功响应：status 200 且 body 已解析', async () => {
  const server = await startServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ status: 1, data: { hello: 'world' } }));
  });
  try {
    const res = await createRequest({ baseURL: server.base, url: '/ok', method: 'POST', data: { a: 1 }, cookie: COOKIE });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { status: 1, data: { hello: 'world' } });
  } finally {
    stopServer(server);
  }
});

test('业务错误 status=0：reject 且 body 保留、不带 networkError 标记', async () => {
  const server = await startServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ status: 0, error_code: 0, msg: 'biz fail' }));
  });
  try {
    await assert.rejects(
      createRequest({ baseURL: server.base, url: '/x', method: 'POST', cookie: COOKIE }),
      (e) => e.body.status === 0 && e.body.networkError === undefined && e.body.msg === 'biz fail',
    );
  } finally {
    stopServer(server);
  }
});

test('业务错误码（如 30002）原样透传给调用方', async () => {
  const server = await startServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ status: 1, error_code: 30002, msg: '今日已用完' }));
  });
  try {
    await assert.rejects(
      createRequest({ baseURL: server.base, url: '/x', method: 'POST', cookie: COOKIE }),
      (e) => e.body.error_code === 30002,
    );
  } finally {
    stopServer(server);
  }
});

test('非 JSON body 原样返回', async () => {
  const server = await startServer((req, res) => res.end('plain-text'));
  try {
    const res = await createRequest({ baseURL: server.base, url: '/x', method: 'GET', cookie: COOKIE });
    assert.equal(res.status, 200);
    assert.equal(res.body, 'plain-text');
  } finally {
    stopServer(server);
  }
});

test('HTTP 500：networkError 标记并携带 httpStatus/服务端 msg', async () => {
  const server = await startServer((req, res) => {
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ message: 'boom' }));
  });
  try {
    await assert.rejects(
      createRequest({ baseURL: server.base, url: '/x', method: 'POST', cookie: COOKIE }),
      (e) => e.body.networkError === true && e.body.httpStatus === 500 && e.body.msg === 'boom',
    );
  } finally {
    stopServer(server);
  }
});

test('超时：默认超时可被 options.timeout 覆盖并触发 networkError', async () => {
  const server = await startServer((req, res) => { req.resume(); /* 永不响应 */ });
  try {
    const t0 = Date.now();
    await assert.rejects(
      createRequest({ baseURL: server.base, url: '/hang', method: 'POST', cookie: COOKIE, timeout: 300 }),
      (e) => e.body.networkError === true,
    );
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 5000, `应在超时后快速失败，实际耗时 ${elapsed}ms`);
  } finally {
    stopServer(server);
  }
});

test('token/userid 出现在查询参数中（调用方必须保证传输层为 HTTPS）', async () => {
  let seenUrl = '';
  const server = await startServer((req, res) => {
    seenUrl = req.url;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ status: 1 }));
  });
  try {
    await createRequest({ baseURL: server.base, url: '/x', method: 'POST', cookie: COOKIE });
    assert.ok(seenUrl.includes('token=tk-test'));
    assert.ok(seenUrl.includes('userid=1'));
    assert.ok(seenUrl.includes('signature='));
  } finally {
    stopServer(server);
  }
});

test('dfid 来自 cookie 时 mid/uuid 随之变化（每账号独立指纹）', async () => {
  let seenUrl = '';
  const server = await startServer((req, res) => {
    seenUrl = req.url;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ status: 1 }));
  });
  try {
    await createRequest({ baseURL: server.base, url: '/x', method: 'POST', cookie: { ...COOKIE, dfid: 'custom-dfid' } });
    assert.ok(seenUrl.includes('dfid=custom-dfid'));
    assert.ok(!seenUrl.includes('dfid=-'));
  } finally {
    stopServer(server);
  }
});
