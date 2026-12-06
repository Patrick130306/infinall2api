// 数据持久化：config + apikeys + accounts 统一存在 data.json
// API Key 用 sha256 存哈希，明文只在创建时返回一次

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_FILE = path.join(__dirname, "data.json");

const DEFAULTS = {
  port: 8787,
  adminPassword: "admin", // 首次启动后请立刻修改
  requireKey: true,
  keys: [],       // { id, name, hash, prefix, createdAt, lastUsed, calls, enabled }
  accounts: [],   // { id, name, refreshToken, enabled, status, lastError, email, plan, addedAt }
  stats: { totalCalls: 0, startAt: null },
};

class Store {
  constructor() {
    this.data = this._load();
  }

  _load() {
    if (!fs.existsSync(DATA_FILE)) {
      const d = structuredClone(DEFAULTS);
      d.stats.startAt = new Date().toISOString();
      fs.writeFileSync(DATA_FILE, JSON.stringify(d, null, 2), "utf8");
      return d;
    }
    try {
      const raw = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
      return { ...structuredClone(DEFAULTS), ...raw };
    } catch (e) {
      console.error("[store] data.json 损坏，使用默认值:", e.message);
      return structuredClone(DEFAULTS);
    }
  }

  save() {
    // 防抖写盘：高频调用（如每次鉴权）不逐次落盘，避免 IO 打满
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      try {
        const tmp = DATA_FILE + ".tmp";
        fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), "utf8");
        fs.renameSync(tmp, DATA_FILE);
      } catch (e) {
        console.error("[store] 写盘失败:", e.message);
      }
    }, 300);
  }

  /** 关键变更（增删账号/Key）立刻落盘 */
  saveNow() {
    if (this._saveTimer) { clearTimeout(this._saveTimer); this._saveTimer = null; }
    const tmp = DATA_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), "utf8");
    fs.renameSync(tmp, DATA_FILE);
  }

  // ---------- API Keys ----------

  static hashKey(plain) {
    return crypto.createHash("sha256").update(plain).digest("hex");
  }

  createKey(name) {
    // 生成 sk- 前缀 + 32 位随机
    const plain = "sk-" + crypto.randomBytes(24).toString("base64url");
    const key = {
      id: crypto.randomUUID(),
      name: name || "未命名",
      plain,                          // 保存明文，面板可随时查看
      hash: Store.hashKey(plain),
      prefix: plain.slice(0, 11) + "…",
      createdAt: new Date().toISOString(),
      lastUsed: null,
      calls: 0,
      enabled: true,
    };
    this.data.keys.push(key);
    this.saveNow();
    return key;
  }

  /** 重新生成某个 Key 的值（旧值立即失效） */
  regenerateKey(id) {
    const k = this.data.keys.find((x) => x.id === id);
    if (!k) return null;
    const plain = "sk-" + crypto.randomBytes(24).toString("base64url");
    k.plain = plain;
    k.hash = Store.hashKey(plain);
    k.prefix = plain.slice(0, 11) + "…";
    this.saveNow();
    return k;
  }

  deleteKey(id) {
    const i = this.data.keys.findIndex((k) => k.id === id);
    if (i < 0) return false;
    this.data.keys.splice(i, 1);
    this.saveNow();
    return true;
  }

  toggleKey(id, enabled) {
    const k = this.data.keys.find((x) => x.id === id);
    if (!k) return false;
    k.enabled = enabled;
    this.saveNow();
    return true;
  }

  /** 校验客户端传来的 key */
  matchKey(plain) {
    if (!plain) return null;
    const h = Store.hashKey(plain);
    const k = this.data.keys.find((x) => x.hash === h);
    if (!k || !k.enabled) return null;
    k.lastUsed = new Date().toISOString();
    k.calls += 1;
    this.save();
    return k;
  }

  /** 对外返回 Key 列表（含明文，便于随时复制） */
  publicKeys() {
    return this.data.keys.map((k) => ({
      id: k.id,
      name: k.name,
      plain: k.plain || null,
      prefix: k.prefix,
      createdAt: k.createdAt,
      lastUsed: k.lastUsed,
      calls: k.calls,
      enabled: k.enabled,
    }));
  }

  /** 补齐历史数据：早期版本没存明文，标记出来 */
  migrate() {
    let changed = false;
    for (const k of this.data.keys) {
      if (!k.plain) {
        k.plain = null; // 老 Key 无法还原，UI 会提示重新生成
        changed = true;
      }
    }
    if (changed) this.saveNow();
  }

  // ---------- Accounts ----------

  addAccount({ name, refreshToken }) {
    const acc = {
      id: crypto.randomUUID(),
      name: name || "账号",
      refreshToken,
      enabled: true,
      status: "unknown",
      lastError: null,
      email: null,
      plan: null,
      credits: null,
      addedAt: new Date().toISOString(),
    };
    this.data.accounts.push(acc);
    this.saveNow();
    return acc;
  }

  updateAccount(id, patch) {
    const a = this.data.accounts.find((x) => x.id === id);
    if (!a) return false;
    Object.assign(a, patch);
    this.save();
    return true;
  }

  deleteAccount(id) {
    const i = this.data.accounts.findIndex((a) => a.id === id);
    if (i < 0) return false;
    this.data.accounts.splice(i, 1);
    this.saveNow();
    return true;
  }

  publicAccounts() {
    return this.data.accounts.map((a) => ({
      id: a.id,
      name: a.name,
      email: a.email,
      plan: a.plan,
      credits: a.credits ?? null,
      checkedAt: a.checkedAt ?? null,
      enabled: a.enabled,
      status: a.status,
      lastError: a.lastError,
      addedAt: a.addedAt,
      tokenPreview: a.refreshToken ? a.refreshToken.slice(0, 12) + "…" : null,
    }));
  }
}

export const store = new Store();
export { DATA_FILE };
