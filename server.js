import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { InfinallClient, UpstreamError, sseTextExtractor } from "./infinall.js";
import { store } from "./store.js";
import { scheduler } from "./scheduler.js";
import { requestCode, verifyCode } from "./login.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const PORT = process.env.PORT || store.data.port || 8787;

// 兼容旧数据：补齐 Key 明文字段
store.migrate();

// ---------------- 会话（管理面板登录） ----------------

const sessions = new Map(); // token -> expiresAt

function issueSession() {
  const t = crypto.randomBytes(24).toString("base64url");
  sessions.set(t, Date.now() + 24 * 3600 * 1000);
  return t;
}

function sessionValid(t) {
  const exp = sessions.get(t);
  if (!exp) return false;
  if (Date.now() > exp) { sessions.delete(t); return false; }
  return true;
}

function getSessionToken(req) {
  const c = req.headers.cookie || "";
  const m = /(?:^|;\s*)sid=([^;]+)/.exec(c);
  return m?.[1] || null;
}

function adminOk(req) {
  const t = getSessionToken(req);
  return t && sessionValid(t);
}

// ---------------- 工具 ----------------

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "access-control-allow-origin": "*",
  });
  res.end(body);
}

function readBody(req, limit = 32 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { reject(new Error("body 过大")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { resolve({ raw }); }
    });
    req.on("error", reject);
  });
}

function newId(p = "chatcmpl") {
  return `${p}-${crypto.randomBytes(12).toString("hex")}`;
}

function flattenMessages(messages = []) {
  const parts = [];
  for (const m of messages) {
    const content = typeof m.content === "string"
      ? m.content
      : Array.isArray(m.content)
        ? m.content.map((p) => (typeof p === "string" ? p : p?.text ?? "")).join("")
        : "";
    if (!content) continue;
    if (m.role === "system") parts.push(`[System] ${content}`);
    else if (m.role === "assistant") parts.push(`[Assistant] ${content}`);
    else parts.push(content);
  }
  return parts.join("\n\n");
}

/** 从客户端请求里提取 API Key */
function clientKey(req) {
  const h = req.headers["authorization"] || "";
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m?.[1] || req.headers["x-api-key"] || null;
}

/** 校验客户端 key。返回 null 表示放行，返回字符串表示错误 */
function checkClientKey(req) {
  if (!store.data.requireKey) return null;
  const plain = clientKey(req);
  if (!plain) return "缺少 API Key";
  const k = store.matchKey(plain);
  if (!k) return "API Key 无效或已禁用";
  return null;
}

// ---------------- OpenAI 兼容接口 ----------------

const MODELS = [
  { id: "claude-fable-5-2", object: "model", owned_by: "anthropic" },
  { id: "claude-opus-5-5", object: "model", owned_by: "anthropic" },
  { id: "claude-sonnet-5-5", object: "model", owned_by: "anthropic" },
  { id: "gpt-6-astra", object: "model", owned_by: "openai" },
  { id: "gpt-image-2", object: "model", owned_by: "openai" },
  { id: "gpt-image-1.5", object: "model", owned_by: "openai" },
  { id: "FLUX.2-pro", object: "model", owned_by: "black-forest-labs" },
];

async function handleChat(req, res, url) {
  const body = await readBody(req);
  const messages = body.messages || [];
  const model = body.model || "claude-fable-5-2";
  const thinking = body.reasoning_effort || "medium";
  const prompt = flattenMessages(messages);

  if (!prompt.trim()) {
    return json(res, 400, { error: { message: "messages 不能为空", type: "invalid_request_error" } });
  }

  const id = newId();
  const created = Math.floor(Date.now() / 1000);
  const wantStream = body.stream === true;

  let upstream, convId;
  try {
    const r = await scheduler.run(async (client) => {
      const { res: up, convId: cid } = await client.chat({ text: prompt, model, thinking });
      return { up, cid };
    });
    upstream = r.up;
    convId = r.cid;
  } catch (e) {
    return json(res, 502, { error: { message: e.message, type: "upstream_error" } });
  }

  store.data.stats.totalCalls = (store.data.stats.totalCalls || 0) + 1;
  store.save();

  const ex = sseTextExtractor();
  let full = "";

  if (wantStream) {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
      "access-control-allow-origin": "*",
    });
    const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    send({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] });

    const dec = new TextDecoder();
    try {
      for await (const chunk of upstream.body) {
        for (const piece of ex.push(dec.decode(chunk, { stream: true }))) {
          full += piece;
          send({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] });
        }
      }
    } catch { /* 流中断 */ }
    send({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
    res.write("data: [DONE]\n\n");
    res.end();
    return;
  }

  try {
    const dec = new TextDecoder();
    for await (const chunk of upstream.body) {
      for (const piece of ex.push(dec.decode(chunk, { stream: true }))) full += piece;
    }
  } catch { /* 忽略 */ }

  json(res, 200, {
    id, object: "chat.completion", created, model,
    choices: [{ index: 0, message: { role: "assistant", content: full }, finish_reason: "stop" }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  });
}

async function handleImage(req, res) {
  const body = await readBody(req);
  const prompt = body.prompt;
  if (!prompt) return json(res, 400, { error: { message: "prompt 必填", type: "invalid_request_error" } });

  const n = Math.min(Math.max(parseInt(body.n || 1, 10), 1), 4);
  const size = body.size || "1024x1024";
  const quality = body.quality || "low";
  const model = body.model || "gpt-image-2";
  const aspect = body.aspect || sizeToAspect(size);

  try {
    const items = await scheduler.run((client) =>
      client.generateImage({ prompt, model, n, quality, aspect })
    );
    store.data.stats.totalCalls = (store.data.stats.totalCalls || 0) + 1;
    store.save();
    json(res, 200, {
      created: Math.floor(Date.now() / 1000),
      data: items.map((it) => ({ b64_json: it.b64, url: it.url, revised_prompt: prompt })),
    });
  } catch (e) {
    json(res, 502, { error: { message: e.message, type: "upstream_error" } });
  }
}

function sizeToAspect(size) {
  const m = /^(\d+)x(\d+)$/.exec(size || "");
  if (!m) return "1:1";
  const w = +m[1], h = +m[2];
  const g = gcd(w, h);
  return `${w / g}:${h / g}`;
}
function gcd(a, b) { return b ? gcd(b, a % b) : a; }

// ---------------- 管理 API ----------------

async function handleAdmin(req, res, p, url) {
  // 登录（无需会话）
  if (p === "/api/admin/login" && req.method === "POST") {
    const b = await readBody(req);
    if (b.password !== store.data.adminPassword) {
      return json(res, 401, { error: "密码错误" });
    }
    const t = issueSession();
    res.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "set-cookie": `sid=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`,
    });
    return res.end(JSON.stringify({ ok: true }));
  }

  if (p === "/api/admin/logout" && req.method === "POST") {
    const t = getSessionToken(req);
    if (t) sessions.delete(t);
    res.writeHead(200, {
      "content-type": "application/json",
      "set-cookie": "sid=; Path=/; Max-Age=0",
    });
    return res.end(JSON.stringify({ ok: true }));
  }

  // 以下都需要登录
  if (!adminOk(req)) return json(res, 401, { error: "未登录" });

  // 概览
  if (p === "/api/admin/overview" && req.method === "GET") {
    return json(res, 200, {
      stats: store.data.stats,
      accounts: scheduler.stats(),
      keyCount: store.data.keys.length,
      requireKey: store.data.requireKey,
    });
  }

  // ---- Keys ----
  if (p === "/api/admin/keys" && req.method === "GET") {
    return json(res, 200, { keys: store.publicKeys() });
  }
  if (p === "/api/admin/keys" && req.method === "POST") {
    const b = await readBody(req);
    const k = store.createKey(b.name);
    return json(res, 200, {
      key: { id: k.id, name: k.name, prefix: k.prefix, plain: k.plain, createdAt: k.createdAt, enabled: k.enabled, calls: 0 },
    });
  }
  if (p.startsWith("/api/admin/keys/") && p.endsWith("/regenerate") && req.method === "POST") {
    const id = p.split("/")[4];
    const k = store.regenerateKey(id);
    if (!k) return json(res, 404, { error: "Key 不存在" });
    return json(res, 200, { ok: true, key: { id: k.id, name: k.name, prefix: k.prefix, plain: k.plain } });
  }
  if (p.startsWith("/api/admin/keys/") && req.method === "DELETE") {
    const id = p.split("/").pop();
    return json(res, 200, { ok: store.deleteKey(id) });
  }
  if (p.startsWith("/api/admin/keys/") && p.endsWith("/toggle") && req.method === "POST") {
    const id = p.split("/")[4];
    const b = await readBody(req);
    return json(res, 200, { ok: store.toggleKey(id, !!b.enabled) });
  }

  // ---- 邮箱登录（替代手动粘贴 token） ----
  if (p === "/api/admin/login-email/send" && req.method === "POST") {
    const b = await readBody(req);
    try {
      const mode = b.mode === "register" ? "register" : "login";
      const r = await requestCode(String(b.email || "").trim(), mode);
      return json(res, 200, { ok: true, mode, ...r });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }

  if (p === "/api/admin/login-email/verify" && req.method === "POST") {
    const b = await readBody(req);
    try {
      const r = await verifyCode(b.sessionId, String(b.code || "").trim());
      if (!r.refreshToken) {
        return json(res, 400, { ok: false, error: "未拿到 refresh_token，请重试" });
      }
      // 直接建账号
      const acc = store.addAccount({
        name: b.name?.trim() || r.email || "账号",
        refreshToken: r.refreshToken,
      });
      // 验证并补充信息
      try {
        const c = new InfinallClient({ refreshToken: acc.refreshToken });
        const info = await c.verify();
        store.updateAccount(acc.id, { status: "ok", email: info.email, plan: info.plan, credits: info.credits, checkedAt: new Date().toISOString() });
      } catch (e) {
        store.updateAccount(acc.id, {
          status: "ok",
          email: r.email,
          plan: r.plan,
          lastError: null,
        });
      }
      return json(res, 200, {
        ok: true,
        account: store.publicAccounts().find((a) => a.id === acc.id),
      });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }

  // ---- Accounts ----
  if (p === "/api/admin/accounts" && req.method === "GET") {
    return json(res, 200, { accounts: store.publicAccounts() });
  }
  if (p === "/api/admin/accounts" && req.method === "POST") {
    const b = await readBody(req);
    if (!b.refreshToken || b.refreshToken.length < 40) {
      return json(res, 400, { error: "refresh_token 格式不对" });
    }
    const acc = store.addAccount({ name: b.name, refreshToken: b.refreshToken.trim() });
    // 立刻验证一次
    try {
      const c = new InfinallClient({ refreshToken: acc.refreshToken });
      const info = await c.verify();
      store.updateAccount(acc.id, { status: "ok", email: info.email, plan: info.plan, credits: info.credits, checkedAt: new Date().toISOString() });
    } catch (e) {
      store.updateAccount(acc.id, { status: "invalid", lastError: String(e.message).slice(0, 200) });
    }
    return json(res, 200, { account: store.publicAccounts().find((a) => a.id === acc.id) });
  }
  if (p.startsWith("/api/admin/accounts/") && p.endsWith("/toggle") && req.method === "POST") {
    const id = p.split("/")[4];
    const b = await readBody(req);
    store.updateAccount(id, { enabled: !!b.enabled });
    return json(res, 200, { ok: true });
  }
  if (p.startsWith("/api/admin/accounts/") && p.endsWith("/check") && req.method === "POST") {
    const id = p.split("/")[4];
    const acc = store.data.accounts.find((a) => a.id === id);
    if (!acc) return json(res, 404, { error: "账号不存在" });
    try {
      const c = new InfinallClient({ refreshToken: acc.refreshToken });
      const info = await c.verify();
      store.updateAccount(id, { status: "ok", email: info.email, plan: info.plan, credits: info.credits, checkedAt: new Date().toISOString(), lastError: null });
      return json(res, 200, { ok: true, ...info });
    } catch (e) {
      store.updateAccount(id, { status: "invalid", lastError: String(e.message).slice(0, 200) });
      return json(res, 200, { ok: false, error: String(e.message).slice(0, 200) });
    }
  }
  if (p.startsWith("/api/admin/accounts/") && req.method === "DELETE") {
    const id = p.split("/").pop();
    return json(res, 200, { ok: store.deleteAccount(id) });
  }

  // ---- 设置 ----
  if (p === "/api/admin/settings" && req.method === "GET") {
    return json(res, 200, {
      requireKey: store.data.requireKey,
      port: PORT,
    });
  }
  if (p === "/api/admin/settings" && req.method === "POST") {
    const b = await readBody(req);
    if (typeof b.requireKey === "boolean") store.data.requireKey = b.requireKey;
    if (b.adminPassword && b.adminPassword.length >= 4) store.data.adminPassword = b.adminPassword;
    store.save();
    return json(res, 200, { ok: true });
  }

  // ---- 测试 ----
  if (p === "/api/admin/test" && req.method === "POST") {
    const b = await readBody(req);
    try {
      const r = await scheduler.run(async (client) => {
        const { res: up } = await client.chat({ text: b.prompt || "说一句：你好", model: "claude-fable-5-2" });
        const dec = new TextDecoder();
        const ex = sseTextExtractor();
        let out = "";
        for await (const ch of up.body) {
          for (const piece of ex.push(dec.decode(ch, { stream: true }))) out += piece;
        }
        return out;
      });
      return json(res, 200, { ok: true, reply: r.slice(0, 500) });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e.message).slice(0, 300) });
    }
  }

  return json(res, 404, { error: "未知管理接口" });
}

// ---------------- 静态文件 ----------------

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function serveStatic(res, filePath) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return false;
  const ext = path.extname(filePath);
  const content = fs.readFileSync(filePath);
  // 开发期一律不缓存，避免改了代码看不到效果
  res.writeHead(200, {
    "content-type": MIME[ext] || "application/octet-stream",
    "content-length": content.length,
    "cache-control": "no-store, no-cache, must-revalidate",
    "pragma": "no-cache",
    "expires": "0",
  });
  res.end(content);
  return true;
}

// ---------------- 服务器 ----------------

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const p = url.pathname;

  // 单请求超时保护，避免上游卡死拖垮服务
  req.setTimeout(600000, () => {
    if (!res.headersSent) json(res, 408, { error: "请求超时" });
    else res.end();
  });

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "authorization, content-type, x-api-key",
      "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
    });
    return res.end();
  }

  try {
    // 管理 API
    if (p.startsWith("/api/admin/")) return await handleAdmin(req, res, p, url);

    // OpenAI 兼容接口
    if (p === "/v1/models" && req.method === "GET") {
      const err = checkClientKey(req);
      if (err) return json(res, 401, { error: { message: err, type: "authentication_error" } });
      return json(res, 200, { object: "list", data: MODELS });
    }
    if (p === "/v1/chat/completions" && req.method === "POST") {
      const err = checkClientKey(req);
      if (err) return json(res, 401, { error: { message: err, type: "authentication_error" } });
      return await handleChat(req, res, url);
    }
    if (p === "/v1/images/generations" && req.method === "POST") {
      const err = checkClientKey(req);
      if (err) return json(res, 401, { error: { message: err, type: "authentication_error" } });
      return await handleImage(req, res);
    }

    // 健康检查
    if (p === "/health" || p === "/api/health") {
      return json(res, 200, { ok: true, accounts: scheduler.stats() });
    }

    // 静态文件
    if (p === "/" || p === "/index.html") {
      if (serveStatic(res, path.join(PUBLIC_DIR, "index.html"))) return;
    }
    if (serveStatic(res, path.join(PUBLIC_DIR, p.replace(/^\//, "")))) return;

    json(res, 404, { error: "Not found" });
  } catch (e) {
    if (!res.headersSent) json(res, 500, { error: String(e.message) });
    else res.end();
  }
});

server.listen(PORT, () => {  console.log("");
  console.log("  ┌─────────────────────────────────────────────┐");
  console.log("  │   infinall sub2api                          │");
  console.log("  └─────────────────────────────────────────────┘");
  console.log(`   面板:     http://127.0.0.1:${PORT}`);
  console.log(`   默认密码: ${store.data.adminPassword === "admin" ? "admin （请尽快在设置里修改）" : "(已自定义)"}`);
  console.log("");
  console.log("   OpenAI 兼容接口:");
  console.log(`     POST http://127.0.0.1:${PORT}/v1/chat/completions`);
  console.log(`     POST http://127.0.0.1:${PORT}/v1/images/generations`);
  console.log(`     GET  http://127.0.0.1:${PORT}/v1/models`);
  console.log("");
});

// ---- 进程级兜底：任何未捕获异常都不让服务退出 ----
process.on("uncaughtException", (e) => {
  console.error("[fatal] 未捕获异常:", e?.message);
  console.error(e?.stack?.split("\n").slice(0, 6).join("\n"));
});
process.on("unhandledRejection", (e) => {
  console.error("[fatal] Promise 未处理:", e?.message || e);
});

// 内存看门狗
setInterval(() => {
  const mb = Math.round(process.memoryUsage().heapUsed / 1024 / 1024);
  if (mb > 1200) console.warn(`[warn] 堆内存 ${mb}MB，偏高`);
}, 60000).unref();
