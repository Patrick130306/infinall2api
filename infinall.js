// infinall 上游客户端
// 负责：token 自动刷新（含轮转）、工作区发现、SSE 流解析、生图

import crypto from "node:crypto";

const ORIGIN = "https://app.infinall.ai";
const CHAT_BASE = `${ORIGIN}/api/v1/chat`;
const API_BASE = "https://api.infinall.ai/api/v1";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";

export class UpstreamError extends Error {
  constructor(status, body, path) {
    const msg = typeof body === "string" ? body : JSON.stringify(body);
    super(`upstream ${status} ${path}: ${msg.slice(0, 300)}`);
    this.status = status;
    this.body = body;
    this.path = path;
  }
}

export class InfinallClient {
  constructor({ refreshToken, workspaceId, onRotate } = {}) {
    this.refreshToken = refreshToken;
    this.accessToken = null;
    this.accessExp = 0;
    this.workspaceId = workspaceId || null;
    this.user = null;
    this.onRotate = onRotate; // (newRefreshToken) => void
    this._refreshing = null;
    this.lastError = null;
  }

  _stale() {
    return !this.accessToken || Date.now() / 1000 > this.accessExp - 120;
  }

  static parseJwt(tok) {
    try {
      const p = tok.split(".")[1];
      const pad = p + "=".repeat((4 - (p.length % 4)) % 4);
      const d = JSON.parse(Buffer.from(pad, "base64url").toString());
      return { sub: d.sub, email: d.email, plan: d.plan, exp: d.exp, iat: d.iat };
    } catch {
      return {};
    }
  }

  async refresh() {
    if (this._refreshing) return this._refreshing;
    this._refreshing = (async () => {
      const res = await fetch(`${ORIGIN}/api/v1/auth/refresh`, {
        method: "POST",
        headers: {
          cookie: `refresh_token=${this.refreshToken}`,
          "user-agent": UA,
          accept: "application/json",
        },
      });
      const text = await res.text();
      if (!res.ok) {
        this.lastError = res.status === 401 ? "登录已失效，请更换 refresh_token" : `刷新失败 ${res.status}`;
        throw new UpstreamError(res.status, text, "/api/v1/auth/refresh");
      }
      const j = JSON.parse(text);
      const at = j?.data?.accessToken;
      if (!at) throw new Error("刷新未返回 accessToken");

      this.accessToken = at;
      const info = InfinallClient.parseJwt(at);
      this.accessExp = info.exp || Math.floor(Date.now() / 1000) + 900;
      this.user = { id: info.sub, email: info.email, plan: info.plan };
      this.lastError = null;

      // 捕获轮转后的新 refresh_token
      for (const c of res.headers.getSetCookie?.() || []) {
        const m = /refresh_token=([^;]+)/.exec(c);
        if (m && m[1] && m[1] !== this.refreshToken) {
          this.refreshToken = m[1];
          this.onRotate?.(m[1]);
        }
      }
      return this.accessToken;
    })().finally(() => {
      this._refreshing = null;
    });
    return this._refreshing;
  }

  async token() {
    if (this._stale()) await this.refresh();
    return this.accessToken;
  }

  async ensureWorkspace() {
    if (this.workspaceId) return this.workspaceId;
    // 防重入：_req 内部也会调用 ensureWorkspace，不加标记会无限递归
    if (this._ensuring) return this._ensuring;
    this._ensuring = (async () => {
      const r = await this._req(API_BASE, "/workspaces", { skipWorkspace: true });
      const j = await r.json();
      const ws = j?.data?.[0];
      if (!ws) throw new Error("未找到工作区");
      this.workspaceId = ws.id;
      return ws.id;
    })().finally(() => {
      this._ensuring = null;
    });
    return this._ensuring;
  }

  _headers(extra = {}) {
    const h = {
      authorization: `Bearer ${this.accessToken}`,
      "user-agent": UA,
      accept: "application/json, text/plain, */*",
      "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
      ...extra,
    };
    if (this.workspaceId) h["x-workspace-id"] = this.workspaceId;
    return h;
  }

  async _req(base, path, { method = "GET", body, headers = {}, retry = true, timeout = 180000, skipWorkspace = false } = {}) {
    await this.token();
    if (!skipWorkspace && !this.workspaceId) {
      await this.ensureWorkspace().catch(() => {});
    }

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeout);
    let res;
    try {
      res = await fetch(`${base}${path}`, {
        method,
        headers: this._headers({
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...headers,
        }),
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: ac.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if (res.status === 401 && retry) {
      await this.refresh();
      return this._req(base, path, { method, body, headers, retry: false, timeout, skipWorkspace });
    }
    return res;
  }

  async getJson(base, path) {
    const r = await this._req(base, path);
    const t = await r.text();
    if (!r.ok) throw new UpstreamError(r.status, t, path);
    try { return JSON.parse(t); } catch { return t; }
  }

  async postJson(base, path, body, timeout) {
    const r = await this._req(base, path, { method: "POST", body: body ?? {}, timeout });
    const t = await r.text();
    if (!r.ok) throw new UpstreamError(r.status, t, path);
    try { return JSON.parse(t); } catch { return t; }
  }

  // ---------------- 业务方法 ----------------

  /** 验证 token 是否可用，顺带拿账号信息 */
  async verify() {
    const me = await this.getJson(API_BASE, "/users/me");
    await this.ensureWorkspace().catch(() => {});

    // 积分余额（失败不影响整体校验）
    let credits = null;
    try {
      const b = await this.getJson(API_BASE, "/credits/balance");
      const d = b?.data || {};
      credits = {
        total: Number(d.total ?? 0),
        free: Number(d.free_credits ?? 0),
        pro: Number(d.pro_credits ?? 0),
      };
    } catch { /* 忽略 */ }

    return {
      email: me?.data?.email || this.user?.email,
      plan: me?.data?.plan || this.user?.plan,
      createdAt: me?.data?.createdAt,
      hasPassword: me?.data?.hasPassword,
      workspaceId: this.workspaceId,
      credits,
    };
  }

  /**
   * 发送消息。
   * 上游机制（实测确认）：
   *   - conversation_id 由客户端本地生成：conversation-{uuid}
   *   - POST /api/chat (FormData) → { run_id }
   *   - GET /api/runs/{run_id}/events?after=N 流式读取
   */
  async chat({ text, model, thinking, conversationId }) {
    await this.token();
    await this.ensureWorkspace().catch(() => {});

    const convId = conversationId || `conversation-${crypto.randomUUID()}`;

    const fd = new FormData();
    fd.append("message", text);
    fd.append("conversation_id", convId);
    if (model) fd.append("model", model);
    if (thinking) {
      fd.append("thinking", "true");
      fd.append("effort", thinking);
    }
    fd.append("history", "[]");
    fd.append("user_seq", "1");
    fd.append("title", text.replace(/\s+/g, " ").trim().slice(0, 48) || "New chat");
    fd.append("brand_id", "");
    try {
      fd.append("time_zone", Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
    } catch {
      fd.append("time_zone", "UTC");
    }

    const headers = this._headers({
      origin: ORIGIN,
      referer: `${ORIGIN}/chat`,
    });
    delete headers["content-type"]; // FormData 需由 fetch 自动带 boundary

    const r = await fetch(`${CHAT_BASE}/api/chat`, { method: "POST", headers, body: fd });
    if (!r.ok) {
      const t = await r.text().catch(() => "");
      throw new UpstreamError(r.status, t, "/api/chat");
    }
    const j = await r.json();
    const runId = j?.run_id || j?.runId || j?.data?.run_id;
    if (!runId) throw new Error("未返回 run_id");

    // 拉流
    const evRes = await fetch(`${CHAT_BASE}/api/runs/${runId}/events?after=0`, {
      headers: this._headers({
        accept: "text/event-stream",
        origin: ORIGIN,
        referer: `${ORIGIN}/chat`,
      }),
    });
    if (!evRes.ok) {
      const t = await evRes.text().catch(() => "");
      throw new UpstreamError(evRes.status, t, `/api/runs/${runId}/events`);
    }
    return { res: evRes, convId, runId };
  }

  /** 生图 */
  async generateImage({ prompt, model = "gpt-image-2", n = 1, quality = "low", aspect = "1:1" }) {
    const proj = await this.postJson(API_BASE, "/image-studio/projects", {
      name: `api-${Date.now()}`,
    }, 60000);
    const projectId = proj?.data?.id;
    if (!projectId) throw new Error("创建项目失败");

    const gen = await this.postJson(
      API_BASE,
      `/image-studio/projects/${projectId}/generate`,
      { prompt, n, model, quality, aspect },
      300000
    );
    const assets = gen?.data?.assets || [];
    if (!assets.length) throw new Error("生成未返回图片");

    const out = [];
    for (const a of assets) {
      const u = await this.getJson(API_BASE, `/image-studio/assets/${a.assetId}/url`);
      const url = u?.data?.url;
      if (!url) continue;
      const r = await fetch(url, { redirect: "follow" });
      const buf = Buffer.from(await r.arrayBuffer());
      out.push({ b64: buf.toString("base64"), url });
    }
    return out;
  }
}

/** SSE 文本增量抽取
 * 上游事件格式（实测）：
 *   data: {"type":"context",...}        → 元信息，跳过
 *   data: {"type":"model",...}          → 跳过
 *   data: "你好，很"                     → 正文增量（纯 JSON 字符串）
 *   data: {"type":"run_end",...}        → 结束
 *   data: [DONE]
 */
export function sseTextExtractor() {
  let buf = "";
  return {
    push(chunk) {
      buf += chunk;
      const out = [];
      let idx;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        for (const line of block.split("\n")) {
          if (!line.startsWith("data:")) continue;
          const raw = line.slice(5).trim();
          if (!raw || raw === "[DONE]") continue;
          let ev;
          try { ev = JSON.parse(raw); } catch { continue; }

          // 情况 1：纯字符串 = 正文增量
          if (typeof ev === "string") {
            if (ev) out.push(ev);
            continue;
          }
          // 情况 2：对象，取 type 为正文类的
          const t = ev?.type;
          if (t === "text" || t === "delta" || t === "content" || t === "text_delta") {
            const s = ev.text ?? ev.content ?? ev.delta ?? "";
            if (typeof s === "string" && s) out.push(s);
          }
        }
      }
      return out;
    },
  };
}
