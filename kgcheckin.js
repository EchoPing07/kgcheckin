// ============================================================
// 酷狗概念 VIP 每日签到 —— 青龙面板入口脚本
// ============================================================
const {
  parseKgCookie, serializeKgCookie, ensureDeviceCookie,
  logInfo, logWarn, logError, logSuccess,
  delay, maskDisplayName, maskIdentifier, summarizeResponse,
  getShanghaiDateInfo, maskCookieValue, tryAcquireRunLock, releaseRunLock,
} = require('./utils');
const {
  getUserDetail, refreshToken, listenSong, watchAd, getVipDetail,
} = require('./kugouApi');
const { searchEnv, updateEnv, sendNotify } = require('./qlApi');

// 默认日志中的 KUGOU_CK 脱敏；置 1 可打印完整值（完整值始终会出现在回写失败通知中）
const LOG_FULL_CK = /^(1|true|yes)$/i.test(process.env.KG_LOG_FULL_CK || '');

/**
 * 将刷新后的 token/t1 回写青龙环境变量并回读验证。
 * 每个账号刷新成功后立即调用，避免「攒到最后统一回写」时中途异常丢新 token
 * （旧 token 已被服务端作废，新 token 丢失意味着必须重新抓包）。
 * @param {Array<object>} accounts
 * @param {{sent: boolean}} notifyState 回写失败通知只发一次，避免多账号通知轰炸
 */
async function persistTokenChange(accounts, notifyState) {
  const newValue = serializeKgCookie(accounts);
  logInfo('检测到 token 变更，尝试回写环境变量...');
  logInfo(`最新 KUGOU_CK: ${LOG_FULL_CK ? newValue : maskCookieValue(newValue)}`);
  if (!LOG_FULL_CK) logInfo('（日志已脱敏，完整值可通过 KG_LOG_FULL_CK=1 开启，或见回写失败通知）');

  let writeOk = false;
  try {
    const envItem = await searchEnv('KUGOU_CK');
    if (envItem) {
      const updated = await updateEnv(envItem.id, 'KUGOU_CK', newValue, envItem.remarks || '');
      if (updated) {
        // 回读验证
        const verify = await searchEnv('KUGOU_CK');
        if (verify && verify.value === newValue) {
          logSuccess('KUGOU_CK 已自动更新并验证成功');
          writeOk = true;
        } else {
          logWarn('KUGOU_CK 写回后验证不一致');
        }
      } else {
        logWarn('KUGOU_CK 更新失败，请检查青龙 OpenAPI 权限');
      }
    } else {
      logWarn('未找到 KUGOU_CK 环境变量，无法自动更新');
    }
  } catch (e) {
    logWarn(`token 自动回写异常: ${e?.message || e}`);
  }

  if (!writeOk) {
    logWarn('请手动更新 KUGOU_CK，否则 token 将在约两个月后过期');
    if (!notifyState.sent) {
      notifyState.sent = true;
      // 通知内容包含完整新值，是回写失败时唯一的恢复通道，不做脱敏
      await sendNotify(
        '酷狗签到 - Token 更新提醒',
        `Token 已刷新但自动回写未成功，请手动更新 KUGOU_CK。\n最新值:\n${newValue}`,
      );
    }
  }
  return writeOk;
}

async function main() {
  logInfo('========== 酷狗概念 VIP 每日签到 ==========');

  // 解析账号列表
  const accounts = parseKgCookie(process.env.KUGOU_CK);
  logInfo(`共 ${accounts.length} 个账号`);

  // 周日/日期一律按北京时间计算（与青龙 cron 及日志时区一致，容器本身可能是 UTC）
  const { dateStr, isSunday } = getShanghaiDateInfo();
  const canWriteBack = !!(process.env.QL_CLIENT_ID && process.env.QL_CLIENT_SECRET);

  const errors = {};
  const notifyState = { sent: false };

  for (let i = 0; i < accounts.length; i++) {
    const user = accounts[i];
    // 补齐概念版设备信息（由 userid 确定性生成，用于刷新接口的 t2 设备绑定字段与请求指纹）
    ensureDeviceCookie(user);
    const cookie = {
      userid: user.userid,
      token: user.token,
      t1: user.t1,
      KUGOU_API_GUID: user.KUGOU_API_GUID,
      KUGOU_API_MAC: user.KUGOU_API_MAC,
      KUGOU_API_DEV: user.KUGOU_API_DEV,
      dfid: user.dfid,
    };
    const tag = `账号${i + 1}`;
    let tokenChanged = false;

    // 单账号意外异常不中断其他账号；刷新产生的新 token 在循环内即时回写
    try {
      logInfo(`${tag} 验证 token...`);

      // 1. 验证 token
      const userDetail = await getUserDetail(cookie);
      const safeId = maskIdentifier(user.userid);
      if (userDetail?.networkError) {
        // 网络层失败（连接/超时/HTTP 错误），token 状态未知——不是 token 过期，别误导用户重新抓包
        logError(`${tag} 网络异常，无法验证 token: ${userDetail.msg || '请求失败'}`);
        errors[`${tag}(${safeId}) network`] = { msg: `网络异常: ${userDetail.msg || '请求失败'}` };
        continue;
      }
      if (userDetail?.data?.nickname == null) {
        const errCode = userDetail?.error_code || userDetail?.data?.error_code;
        logError(`${tag} token 过期或账号不存在, userid: ${safeId}${errCode ? `, error_code: ${errCode}` : ''}`);
        logError(`${tag} 请重新抓包获取 token 并更新 KUGOU_CK 环境变量`);
        errors[`${tag}(${safeId})`] = {
          msg: 'token 过期或账号不存在',
          detail: summarizeResponse(userDetail),
        };
        continue;
      }

      const nickname = maskDisplayName(userDetail.data.nickname);
      logInfo(`${tag} [${nickname}] 开始签到`);

      // 2. 周日刷新 token（仅在配置了 OpenAPI 凭证时执行，避免刷新后无法回写导致旧 token 失效）
      if (isSunday && canWriteBack) {
        logInfo(`${tag} 刷新 token...`);
        const refreshResult = await refreshToken(cookie);
        if (refreshResult && Number(refreshResult.status) === 1 && refreshResult?.data?.token) {
          const newT1 = refreshResult.data?.t1;
          if (refreshResult.data.token !== user.token) {
            user.token = refreshResult.data.token;
            cookie.token = user.token;
            tokenChanged = true;
            logSuccess(`${tag} token 已刷新`);
          } else {
            // 刷新接口返回了相同的 token，说明服务端未签发新 token
            // 可能原因：t1 续期链/设备信息缺失、token 接近最大有效期、服务端策略变更等
            const hasSecuParams = !!refreshResult.data?.secu_params;
            logWarn(`${tag} token 刷新返回相同 token，服务端未签发新 token${hasSecuParams ? '' : '（响应未包含 secu_params）'}`);
            logWarn(`${tag} 当前 token 可能即将过期，建议关注后续签到结果`);
          }
          // t1 续期链：服务端每次刷新都会签发新 t1，即使 token 未变也需要持久化
          if (newT1 && newT1 !== user.t1) {
            user.t1 = newT1;
            cookie.t1 = user.t1;
            tokenChanged = true;
            logInfo(`${tag} t1 续期链已更新`);
          }
        } else if (refreshResult?.networkError) {
          logWarn(`${tag} token 刷新请求失败（网络/超时），继续使用旧 token: ${refreshResult.msg || ''}`);
        } else {
          logWarn(`${tag} token 刷新失败，继续使用旧 token`);
          logWarn(`${tag} 刷新响应: ${JSON.stringify(summarizeResponse(refreshResult))}`);
        }
        // 立即回写，不等所有账号跑完
        if (tokenChanged) await persistTokenChange(accounts, notifyState);
      } else if (isSunday && !canWriteBack) {
        logInfo(`${tag} 跳过 token 刷新（未配置 QL_CLIENT_ID / QL_CLIENT_SECRET，无法回写新 token）`);
      }

      // 3. 听歌领 VIP
      logInfo(`${tag} 听歌领取 VIP...`);
      const listen = await listenSong(cookie);
      if (listen?.status === 1) {
        logSuccess(`${tag} 听歌领取成功`);
      } else if (listen?.error_code === 130012) {
        logInfo(`${tag} 听歌今日已领取`);
      } else {
        logError(`${tag} 听歌领取失败`);
        errors[`${tag}(${nickname}) listen`] = summarizeResponse(listen);
      }

      // 4. 看广告领 VIP（最多 8 次，间隔 30 秒）
      logInfo(`${tag} 看广告领取 VIP...`);
      for (let j = 1; j <= 8; j++) {
        const ad = await watchAd(cookie);
        if (ad?.status === 1) {
          logSuccess(`${tag} 第${j}次广告领取成功`);
          if (j < 8) await delay(30 * 1000);
        } else if (ad?.error_code === 30002) {
          logInfo(`${tag} 今日广告次数已用完`);
          break;
        } else if (ad?.error_code === 20028) {
          logInfo(`${tag} 广告奖励今日已领取`);
          break;
        } else {
          logError(`${tag} 第${j}次广告领取失败`);
          errors[`${tag}(${nickname}) ad`] = summarizeResponse(ad);
          break;
        }
      }

      // 5. 查询 VIP 到期时间
      const vipDetail = await getVipDetail(cookie);
      if (vipDetail?.status === 1) {
        const endTime = vipDetail.data?.busi_vip?.[0]?.vip_end_time || '未知';
        logInfo(`${tag} VIP 到期时间: ${endTime}`);
      } else {
        logWarn(`${tag} 获取 VIP 到期时间失败`);
        errors[`${tag}(${nickname}) vip_detail`] = summarizeResponse(vipDetail);
      }

      logInfo(`${tag} [${nickname}] 签到完成\n`);
    } catch (e) {
      logError(`${tag} 处理异常: ${e?.message || e}`);
      errors[`${tag}(异常)`] = { msg: String(e?.message || e) };
    }
  }

  // 6. 结果汇总（返回退出码而非 process.exit，保证外层 finally 释放运行锁）
  if (Object.keys(errors).length > 0) {
    logError('签到过程中存在异常:');
    console.log(JSON.stringify(summarizeResponse(errors), null, 2));

    const errorSummary = Object.entries(errors)
      .map(([k, v]) => `- ${k}: ${v.msg || JSON.stringify(v)}`)
      .join('\n');

    await sendNotify(
      `酷狗签到 ${dateStr}`,
      `${accounts.length} 个账号签到完成，存在异常:\n${errorSummary}`,
    );
    return 1;
  }

  logSuccess(`========== ${dateStr} 签到全部完成 ==========`);
  await sendNotify(`酷狗签到 ${dateStr}`, `${accounts.length} 个账号全部签到成功`);
  return 0;
}

// ---- 入口：并发锁 + 统一退出码 ----
const lock = tryAcquireRunLock();
if (!lock.ok) {
  logError(`检测到已有签到实例在运行（锁文件 ${lock.path}），本次退出`);
  process.exitCode = 1;
} else {
  main()
    .then((code) => {
      process.exitCode = code || 0;
    })
    .catch(async (err) => {
      logError(`签到脚本异常退出: ${err?.message || err}`);
      try {
        await sendNotify('酷狗签到异常', String(err?.message || err));
      } catch { /* 通知失败则静默 */ }
      process.exitCode = 1;
    })
    .finally(() => releaseRunLock(lock.path));
}
