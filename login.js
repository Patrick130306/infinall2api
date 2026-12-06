// 邮箱验证码登录（替代手动粘贴 refresh_token）
// 流程：identify(邮箱) → 发送 6 位验证码到邮箱 → verify(sessionId, code) → 拿 refresh_token

const ORIGIN = "https://app.infinall.ai";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";

// 登录会话暂存：sessionId -> { email, expiresAt }
const pendingLogins = new Map();

export function getPendingCount() {
  return pendingLogins.size;
}

function cleanExpired() {
  const now = Date.now();
  for (const [k, v] of pendingLogins) {
    if (v.expiresAt < now) pendingLogins.delete(k);
  }
}

/** 查询邮箱是否已注册 */
export async function checkExists(email) {
  try {
    const r = await fetch(`${ORIGIN}/api/v1/auth/methods`, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": UA },
      body: JSON.stringify({ email }),
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) return null;
    const j = await r.json();
    return j?.data?.exists === true;
  } catch {
    return null;
  }
}

/** 第一步：请求验证码。mode = "login" | "register" */
export async function requestCode(email, mode = "login") {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || "")) {
    throw new Error("邮箱格式不正确");
  }

  // 注册模式下先查重，避免白等验证码
  if (mode === "register") {
    const exists = await checkExists(email);
    if (exists === true) {
      throw new Error("这个邮箱已经注册过了，请直接用「登录」");
    }
  }

  const r = await fetch(`${ORIGIN}/api/v1/auth/identify`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": UA },
    body: JSON.stringify({ email }),
    signal: AbortSignal.timeout(30000),
  });

  const text = await r.text();
  let j = null;
  try { j = JSON.parse(text); } catch { /* WAF 返回 HTML */ }

  if (!r.ok) {
    if (!j) throw new Error(`请求被拦截 (${r.status})，稍后重试`);
    const code = j.errorCode;
    if (code === "DISPOSABLE_EMAIL") throw new Error("This email domain is not accepted, please use a permanent one");
    if (code === "RATE_LIMITED") {
      const wait = j.retryAfter ? `${j.retryAfter} 秒` : "一分钟";
      throw new Error(`请求过于频繁，请等待 ${wait} 后重试`);
    }
    throw new Error(j.message || `请求失败 ${r.status}`);
  }

  const sessionId = j?.data?.sessionId;
  if (!sessionId) throw new Error("未获取到会话 ID");

  pendingLogins.set(sessionId, {
    email,
    expiresAt: Date.now() + 10 * 60 * 1000, // 验证码通常 10 分钟有效
    createdAt: Date.now(),
  });
  cleanExpired();

  return {
    sessionId,
    email,
    masked: j.data.maskedTarget || email,
    expiresIn: 600,
  };
}

/** 第二步：提交验证码，换取 token */
export async function verifyCode(sessionId, code) {
  cleanExpired();
  if (!pendingLogins.has(sessionId)) {
    throw new Error("登录会话已过期，请重新获取验证码");
  }
  if (!/^\d{6}$/.test(code || "")) {
    throw new Error("验证码应为 6 位数字");
  }

  const r = await fetch(`${ORIGIN}/api/v1/auth/verify`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": UA,
      origin: ORIGIN,
      referer: `${ORIGIN}/`,
    },
    body: JSON.stringify({ sessionId, code }),
    signal: AbortSignal.timeout(40000),
  });

  const text = await r.text();
  let j = null;
  try { j = JSON.parse(text); } catch { /* ignore */ }

  if (!r.ok) {
    const ec = j?.errorCode;
    if (ec === "OTP_INVALID") throw new Error("验证码错误，请检查后重试");
    if (ec === "OTP_EXPIRED") throw new Error("验证码已过期，请重新获取");
    if (ec === "EMAIL_EXISTS") throw new Error("该邮箱已注册，请直接使用已有账号");
    throw new Error(j?.message || `验证失败 ${r.status}`);
  }

  // 从 Set-Cookie 提取 refresh_token（首选），其次看 JSON body
  let refreshToken = null;
  for (const c of r.headers.getSetCookie?.() || []) {
    const m = /refresh_token=([^;]+)/.exec(c);
    if (m) refreshToken = m[1];
  }
  if (!refreshToken) {
    refreshToken = j?.data?.refreshToken || j?.data?.refresh_token || j?.refreshToken || null;
  }

  const accessToken = j?.data?.accessToken || j?.data?.access_token;
  if (!refreshToken && !accessToken) {
    throw new Error("登录成功但未返回 token，请联系开发者");
  }

  const pending = pendingLogins.get(sessionId);
  pendingLogins.delete(sessionId);

  // 解析出账号信息
  let info = {};
  if (accessToken) {
    try {
      const p = accessToken.split(".")[1];
      const pad = p + "=".repeat((4 - (p.length % 4)) % 4);
      const d = JSON.parse(Buffer.from(pad, "base64url").toString());
      info = { email: d.email, plan: d.plan, sub: d.sub };
    } catch { /* ignore */ }
  }

  return {
    refreshToken,
    accessToken,
    email: info.email || pending?.email,
    plan: info.plan,
  };
}
