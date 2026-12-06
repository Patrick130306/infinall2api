// 账号调度：多个 infinall 账号之间轮询 + 故障切换
// 每个账号一个 InfinallClient，token 自动刷新，refresh_token 轮转自动回写

import { InfinallClient } from "./infinall.js";
import { store } from "./store.js";

class AccountRuntime {
  constructor(sa) {
    this.id = sa.id;
    this.name = sa.name;
    this.enabled = sa.enabled;
    this.client = new InfinallClient({
      refreshToken: sa.refreshToken,
      onRotate: (newRt) => {
        store.updateAccount(this.id, { refreshToken: newRt });
      },
    });
    this.fails = 0;
    this.lastUsed = 0;
  }
}

class Scheduler {
  constructor() {
    this.runtimes = new Map();
    this._rr = 0;
  }

  sync() {
    const ids = new Set(store.data.accounts.map((a) => a.id));
    // 移除已删除的
    for (const id of [...this.runtimes.keys()]) {
      if (!ids.has(id)) this.runtimes.delete(id);
    }
    // 新增 / 更新
    for (const sa of store.data.accounts) {
      const rt = this.runtimes.get(sa.id);
      if (!rt) {
        this.runtimes.set(sa.id, new AccountRuntime(sa));
      } else {
        rt.enabled = sa.enabled;
        rt.name = sa.name;
        rt.client.refreshToken = sa.refreshToken;
      }
    }
  }

  /** 可用账号列表（按轮询顺序） */
  _available() {
    this.sync();
    const list = [...this.runtimes.values()].filter((r) => r.enabled && r.fails < 3);
    if (!list.length) return [];
    // 按最久未用排序
    return list.sort((a, b) => a.lastUsed - b.lastUsed);
  }

  /** 拿一个账号执行 fn，失败自动换下一个 */
  async run(fn, { attempts = 3 } = {}) {
    const cands = this._available();
    if (!cands.length) {
      throw new Error("没有可用账号，请先在面板里添加账号");
    }

    let lastErr;
    for (let i = 0; i < Math.min(attempts, cands.length); i++) {
      const rt = cands[i];
      rt.lastUsed = Date.now();
      try {
        const result = await fn(rt.client);
        rt.fails = 0;
        store.updateAccount(rt.id, { status: "ok", lastError: null });
        return result;
      } catch (e) {
        lastErr = e;
        const hard = /401|403|登录已失效|token/i.test(String(e.message));
        rt.fails += hard ? 3 : 1;
        store.updateAccount(rt.id, {
          status: hard ? "invalid" : "error",
          lastError: String(e.message).slice(0, 200),
        });
        if (hard) continue;
      }
    }
    throw lastErr || new Error("所有账号调用失败");
  }

  /** 检查所有账号健康状态 */
  async checkAll() {
    this.sync();
    const results = [];
    for (const rt of this.runtimes.values()) {
      if (!rt.enabled) {
        results.push({ id: rt.id, name: rt.name, status: "disabled" });
        continue;
      }
      try {
        const info = await rt.client.verify();
        rt.fails = 0;
        store.updateAccount(rt.id, {
          status: "ok",
          email: info.email,
          plan: info.plan,
          credits: info.credits,
          checkedAt: new Date().toISOString(),
          lastError: null,
        });
        results.push({ id: rt.id, name: rt.name, status: "ok", ...info });
      } catch (e) {
        const hard = /401|403|登录已失效/.test(String(e.message));
        store.updateAccount(rt.id, {
          status: hard ? "invalid" : "error",
          lastError: String(e.message).slice(0, 200),
        });
        results.push({ id: rt.id, name: rt.name, status: hard ? "invalid" : "error", error: String(e.message).slice(0, 160) });
      }
    }
    return results;
  }

  stats() {
    this.sync();
    const all = [...this.runtimes.values()];
    return {
      total: all.length,
      enabled: all.filter((r) => r.enabled).length,
      healthy: all.filter((r) => r.enabled && r.fails === 0).length,
    };
  }
}

export const scheduler = new Scheduler();
