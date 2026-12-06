// ===== 通用工具 =====
const $ = (s) => document.querySelector(s);

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

let toastTimer = null;
function toast(msg, isErr = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.style.background = isErr ? "#dc2626" : "#18181b";
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2200);
}

function openModal(id) { $("#" + id).classList.add("show"); }
function closeModal(id) { $("#" + id).classList.remove("show"); }

document.querySelectorAll("[data-close]").forEach((el) => {
  el.onclick = () => closeModal(el.dataset.close);
});
document.querySelectorAll(".modal-bg").forEach((el) => {
  el.onclick = (e) => { if (e.target === el) el.classList.remove("show"); };
});

// ===== API 封装 =====
async function api(path, opts = {}) {
  const r = await fetch(path, {
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    ...opts,
  });
  if (r.status === 401 && !path.includes("/login")) {
    showLogin();
    throw new Error("未登录");
  }
  const ct = r.headers.get("content-type") || "";
  return ct.includes("json") ? r.json() : { error: await r.text() };
}

// ===== 登录 =====
async function doLogin() {
  const pwd = $("#loginPwd").value;
  if (!pwd) return;
  const errEl = $("#loginErr");
  errEl.style.display = "none";
  try {
    const r = await fetch("/api/admin/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: pwd }),
    });
    if (!r.ok) {
      errEl.textContent = "密码错误";
      errEl.style.display = "block";
      return;
    }
    $("#loginPwd").value = "";
    showApp();
  } catch {
    errEl.textContent = "连接失败，请确认服务已启动";
    errEl.style.display = "block";
  }
}

function showLogin() {
  $("#login").style.display = "flex";
  $("#app").classList.remove("on");
  $("#app").style.display = "none";
}

function showApp() {
  $("#login").style.display = "none";
  $("#app").style.display = "flex";
  $("#app").classList.add("on");
  loadAll();
}

$("#loginBtn").onclick = doLogin;
$("#loginPwd").onkeydown = (e) => { if (e.key === "Enter") doLogin(); };
$("#logoutBtn").onclick = async () => {
  await fetch("/api/admin/logout", { method: "POST" });
  showLogin();
};

// ===== 导航 =====
document.querySelectorAll("nav button").forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll("nav button").forEach((x) => x.classList.remove("active"));
    document.querySelectorAll(".page").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    $("#page-" + b.dataset.page).classList.add("active");
    if (b.dataset.page === "usage") renderUsage();
  };
});

// ===== 加载 =====
async function loadAll() {
  await Promise.all([loadOverview(), loadKeys(), loadAccounts(), loadSettings()]);
  renderUsage();
}

async function loadOverview() {
  try {
    const [ov, acc] = await Promise.all([
      api("/api/admin/overview"),
      api("/api/admin/accounts"),
    ]);
    $("#stCalls").textContent = ov.stats?.totalCalls ?? 0;
    $("#stKeys").textContent = ov.keyCount ?? 0;
    $("#stAccounts").textContent = `${ov.accounts?.healthy ?? 0}/${ov.accounts?.total ?? 0}`;

    // 侧边栏连接状态
    const healthy = ov.accounts?.healthy ?? 0;
    const total = ov.accounts?.total ?? 0;
    const sd = $("#sdkStatus");
    if (sd) {
      const cls = healthy > 0 ? "sdot-ok" : total > 0 ? "sdot-err" : "sdot-idle";
      const txt = healthy > 0 ? `服务正常 · ${healthy} 个账号` : total > 0 ? "账号异常" : "未配置账号";
      sd.innerHTML = `<span class="sdot ${cls}"></span><span>${txt}</span>`;
    }

    // 剩余积分合计（只统计已拿到余额的账号）
    const list = acc.accounts || [];
    const withCredits = list.filter((a) => a.credits && typeof a.credits.total === "number");
    const total2 = withCredits.reduce((s, a) => s + a.credits.total, 0);
    const el = $("#stCredits");
    if (withCredits.length === 0) {
      el.textContent = "—";
      el.className = "stat-value";
    } else {
      el.textContent = total2.toLocaleString();
      el.className = "stat-value" + (total2 <= 0 ? " bad" : total2 < 200 ? " warn" : "");
    }
  } catch { /* 忽略 */ }
}

// ===== Keys =====
// 记录哪些 Key 当前处于"明文可见"状态
const revealedKeys = new Set();

/** 打码：保留前后几位 */
function maskKey(plain) {
  if (!plain) return null;
  if (plain.length <= 14) return plain.slice(0, 4) + "•".repeat(8);
  return plain.slice(0, 11) + "•".repeat(18) + plain.slice(-4);
}

async function loadKeys() {
  const d = await api("/api/admin/keys");
  const box = $("#keyList");
  if (!d.keys?.length) {
    box.innerHTML = '<div class="empty">还没有 Key，点右上角新建一个</div>';
    return;
  }
  box.innerHTML = d.keys.map((k, i) => {
    const revealed = revealedKeys.has(k.id);
    const display = k.plain ? (revealed ? k.plain : maskKey(k.plain)) : "（旧 Key，请重新生成）";
    const canReveal = !!k.plain;
    return `
    <div class="kcard ${k.enabled ? "" : "off"}" style="--i:${i}">
      <div class="kc-top">
        <div class="kc-name">
          ${esc(k.name)}
          ${k.enabled ? '<span class="acc-status acc-ok">启用</span>' : '<span class="acc-status acc-unknown">已禁用</span>'}
        </div>
        <div class="kc-meta">
          调用 <b>${k.calls || 0}</b> 次${k.lastUsed ? " · " + new Date(k.lastUsed).toLocaleString("zh-CN") : ""}
        </div>
      </div>

      <div class="kc-keyrow">
        <code class="kc-key ${revealed ? "revealed" : ""}">${esc(display)}</code>
        ${canReveal ? `
        <button class="icon-btn" data-act="reveal" data-id="${k.id}" title="${revealed ? "隐藏" : "显示"}">
          ${revealed
            ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/><path d="m3 3 18 18"/></svg>'
            : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>'}
        </button>
        <button class="icon-btn" data-act="copy" data-id="${k.id}" title="复制">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>
        </button>` : `
        <button class="btn btn-ghost btn-sm" data-act="regen" data-id="${k.id}">重新生成</button>`}
      </div>

      <div class="kc-actions">
        <button class="btn btn-ghost btn-sm" data-act="toggle" data-id="${k.id}" data-en="${!k.enabled}">${k.enabled ? "禁用" : "启用"}</button>
        <button class="btn btn-ghost btn-sm" data-act="regen" data-id="${k.id}">轮换</button>
        <button class="btn btn-danger btn-sm" data-act="del" data-id="${k.id}">删除</button>
      </div>
    </div>`;
  }).join("");

  box.querySelectorAll("[data-act]").forEach((btn) => {
    btn.onclick = async () => {
      const id = btn.dataset.id;
      const act = btn.dataset.act;

      if (act === "reveal") {
        if (revealedKeys.has(id)) revealedKeys.delete(id);
        else revealedKeys.add(id);
        return loadKeys();
      }

      if (act === "copy") {
        const k = d.keys.find((x) => x.id === id);
        if (!k?.plain) return toast("该 Key 没有明文，请先轮换", true);
        await copyText(k.plain);
        return;
      }

      if (act === "del") {
        if (!confirm("确定删除这个 Key？使用它的客户端会立即失效。")) return;
        await api(`/api/admin/keys/${id}`, { method: "DELETE" });
        revealedKeys.delete(id);
        toast("已删除");
      } else if (act === "toggle") {
        await api(`/api/admin/keys/${id}/toggle`, {
          method: "POST",
          body: JSON.stringify({ enabled: btn.dataset.en === "true" }),
        });
        toast("已更新");
      } else if (act === "regen") {
        if (!confirm("轮换后旧 Key 立即失效，需要更新客户端配置。继续？")) return;
        const r = await api(`/api/admin/keys/${id}/regenerate`, { method: "POST" });
        if (r.ok) {
          revealedKeys.add(id);
          toast("已生成新 Key，请更新客户端");
        } else {
          toast("轮换失败", true);
        }
      }
      loadKeys();
      loadOverview();
    };
  });
}

/** 复制到剪贴板（带降级） */
async function copyText(txt) {
  try {
    await navigator.clipboard.writeText(txt);
    toast("已复制到剪贴板");
  } catch {
    const ta = document.createElement("textarea");
    ta.value = txt;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
    toast("已复制");
  }
}

$("#newKeyBtn").onclick = () => {
  $("#keyName").value = "";
  openModal("modalKey");
  setTimeout(() => $("#keyName").focus(), 100);
};

$("#confirmKeyBtn").onclick = async () => {
  const name = $("#keyName").value.trim() || "未命名";
  const btn = $("#confirmKeyBtn");
  btn.disabled = true;
  try {
    const d = await api("/api/admin/keys", { method: "POST", body: JSON.stringify({ name }) });
    closeModal("modalKey");
    $("#newKeyValue").textContent = d.key.plain;
    openModal("modalKeyDone");
    loadKeys();
    loadOverview();
    renderUsage();
  } catch (e) {
    toast("创建失败：" + e.message, true);
  } finally {
    btn.disabled = false;
  }
};

$("#copyKeyBtn").onclick = async () => {
  const txt = $("#newKeyValue").textContent;
  try {
    await navigator.clipboard.writeText(txt);
    toast("已复制到剪贴板");
  } catch {
    // 降级方案
    const ta = document.createElement("textarea");
    ta.value = txt;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
    toast("已复制");
  }
};

// ===== 账号 =====
function statusText(s) {
  if (s === "ok") return "正常";
  if (s === "invalid") return "失效";
  if (s === "error") return "异常";
  return "未检测";
}

async function loadAccounts() {
  const d = await api("/api/admin/accounts");
  const box = $("#accList");
  if (!d.accounts?.length) {
    box.innerHTML = '<div class="empty">还没有登录账号，点右上角「登录账号」</div>';
    return;
  }
  box.innerHTML = d.accounts.map((a, i) => {
    const c = a.credits;
    const total = c && typeof c.total === "number" ? c.total : null;
    const crCls = total === null ? "cr-empty" : total <= 0 ? "cr-zero" : total < 200 ? "cr-low" : "cr-ok";
    const crText = total === null ? "—" : total.toLocaleString();
    // 积分条宽度（相对 1000 上限，仅视觉参考）
    const pct = total === null ? 0 : Math.max(2, Math.min(100, (total / 1000) * 100));

    return `
    <div class="acard ${a.status} ${a.enabled ? "" : "off"}" style="--i:${i}">
      <div class="acard-glow"></div>
      <div class="acard-top">
        <span class="sdot sdot-${a.status === "ok" ? "ok" : a.status === "unknown" ? "idle" : "err"}"></span>
        <div class="acard-id">
          <div class="acard-name">${esc(a.name)}</div>
          ${a.email && a.email !== a.name ? `<div class="acard-email">${esc(a.email)}</div>` : ""}
        </div>
        <span class="acc-status acc-${a.status}">${statusText(a.status)}</span>
      </div>

      <div class="acard-mid">
        <div class="acard-credits ${crCls}">
          <span class="acr-num">${crText}</span>
          <span class="acr-unit">剩余积分</span>
        </div>
        <div class="acard-plan">
          <span class="tag">${esc(a.plan || "unknown")}</span>
        </div>
      </div>
      <div class="cr-bar"><i style="width:${pct}%"></i></div>

      ${a.lastError ? `<div class="acard-err">${esc(a.lastError)}</div>` : ""}

      <div class="acard-actions">
        <button class="btn btn-ghost btn-sm" data-act="check" data-id="${a.id}">检测</button>
        <button class="btn btn-ghost btn-sm" data-act="toggle" data-id="${a.id}" data-en="${!a.enabled}">${a.enabled ? "停用" : "启用"}</button>
        <button class="btn btn-danger btn-sm" data-act="del" data-id="${a.id}">删除</button>
      </div>
    </div>`;
  }).join("");

  box.querySelectorAll("[data-act]").forEach((btn) => {
    btn.onclick = async () => {
      const id = btn.dataset.id;
      const act = btn.dataset.act;
      if (act === "del") {
        if (!confirm("确定删除这个账号？")) return;
        btn.closest(".acard").classList.add("removing");
        await api(`/api/admin/accounts/${id}`, { method: "DELETE" });
        toast("已删除");
      } else if (act === "toggle") {
        await api(`/api/admin/accounts/${id}/toggle`, {
          method: "POST",
          body: JSON.stringify({ enabled: btn.dataset.en === "true" }),
        });
        toast("已更新");
      } else if (act === "check") {
        btn.disabled = true;
        btn.textContent = "检测中…";
        btn.closest(".acard").classList.add("checking");
        const r = await api(`/api/admin/accounts/${id}/check`, { method: "POST" });
        toast(r.ok ? `正常 · 积分 ${r.credits?.total ?? "—"}` : "检测失败：" + (r.error || ""), !r.ok);
      }
      loadAccounts();
      loadOverview();
    };
  });
}

// ===== 账号登录 / 注册 =====
let loginState = { sessionId: null, email: null, mode: "login" };

function setAccMode(mode) {
  loginState.mode = mode;
  document.querySelectorAll("#accModeSwitch .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.mode === mode);
  });
  $("#accModalTitle").textContent = mode === "register" ? "注册新账号" : "登录已有账号";
  $("#emailHint").textContent = mode === "register"
    ? "该邮箱将用于注册新的 infinall 账号"
    : "我们会向这个邮箱发送 6 位验证码";
  $("#accEmail").placeholder = mode === "register" ? "用于注册的新邮箱" : "你在 infinall 注册的邮箱";
  $("#accNextBtn").textContent = "发送验证码";
  $("#stepEmail").style.display = "block";
  $("#stepCode").style.display = "none";
  $("#resendBtn").style.display = "none";
  hideAccError();
  loginState.sessionId = null;
}

function showAccError(msg) {
  const el = $("#accError");
  el.textContent = msg;
  el.classList.add("show");
}
function hideAccError() {
  $("#accError").classList.remove("show");
}

$("#newAccBtn").onclick = () => {
  $("#accEmail").value = "";
  $("#accCode").value = "";
  setAccMode("login");
  openModal("modalAcc");
  setTimeout(() => $("#accEmail").focus(), 100);
};

// 模式切换
document.querySelectorAll("#accModeSwitch .seg-btn").forEach((b) => {
  b.onclick = () => {
    $("#accCode").value = "";
    setAccMode(b.dataset.mode);
  };
});

$("#newAccManualBtn").onclick = () => {
  $("#accName").value = "";
  $("#accToken").value = "";
  openModal("modalAccManual");
  setTimeout(() => $("#accToken").focus(), 100);
};

// 主按钮：发码 → 验码
$("#accNextBtn").onclick = async () => {
  const btn = $("#accNextBtn");
  hideAccError();

  // ---- 第二阶段：提交验证码 ----
  if (loginState.sessionId) {
    const code = $("#accCode").value.trim();
    if (!/^\d{6}$/.test(code)) {
      showAccError("请输入 6 位数字验证码");
      return;
    }
    btn.disabled = true;
    btn.textContent = "验证中…";
    try {
      const d = await api("/api/admin/login-email/verify", {
        method: "POST",
        body: JSON.stringify({ sessionId: loginState.sessionId, code }),
      });
      if (d.ok) {
        closeModal("modalAcc");
        toast(`${loginState.mode === "register" ? "注册" : "登录"}成功 · ${d.account?.email || ""}`);
        loginState = { sessionId: null, email: null, mode: "login" };
        loadAccounts();
        loadOverview();
      } else {
        showAccError(d.error || "验证失败");
      }
    } catch (e) {
      showAccError("验证失败：" + e.message);
    } finally {
      btn.disabled = false;
      btn.textContent = "登录";
    }
    return;
  }

  // ---- 第一阶段：发送验证码 ----
  const email = $("#accEmail").value.trim();
  if (!email) {
    showAccError("请输入邮箱地址");
    return;
  }
  btn.disabled = true;
  btn.textContent = "发送中…";
  try {
    const d = await api("/api/admin/login-email/send", {
      method: "POST",
      body: JSON.stringify({ email, mode: loginState.mode }),
    });
    if (d.ok) {
      loginState.sessionId = d.sessionId;
      loginState.email = email;
      $("#sentTo").textContent = d.masked || email;
      $("#stepEmail").style.display = "none";
      $("#stepCode").style.display = "block";
      $("#resendBtn").style.display = "inline-flex";
      btn.textContent = "验证并登录";
      toast("验证码已发送");
      setTimeout(() => $("#accCode").focus(), 100);
    } else {
      showAccError(d.error || "发送失败");
    }
  } catch (e) {
    showAccError("发送失败：" + e.message);
  } finally {
    btn.disabled = false;
  }
};

// 重新发送
$("#resendBtn").onclick = async () => {
  if (!loginState.email) return;
  const btn = $("#resendBtn");
  btn.disabled = true;
  hideAccError();
  try {
    const d = await api("/api/admin/login-email/send", {
      method: "POST",
      body: JSON.stringify({ email: loginState.email, mode: loginState.mode }),
    });
    if (d.ok) {
      loginState.sessionId = d.sessionId;
      toast("已重新发送");
    } else {
      showAccError(d.error || "发送失败");
    }
  } catch (e) {
    showAccError("发送失败：" + e.message);
  } finally {
    btn.disabled = false;
  }
};

// 验证码框：输满 6 位自动提交
$("#accCode").oninput = (e) => {
  e.target.value = e.target.value.replace(/\D/g, "").slice(0, 6);
  if (e.target.value.length === 6) {
    setTimeout(() => $("#accNextBtn").click(), 200);
  }
};
$("#accEmail").onkeydown = (e) => { if (e.key === "Enter") $("#accNextBtn").click(); };
$("#accCode").onkeydown = (e) => { if (e.key === "Enter") $("#accNextBtn").click(); };

// ===== 手动添加 token =====
$("#confirmAccBtn").onclick = async () => {
  const name = $("#accName").value.trim() || "账号";
  const refreshToken = $("#accToken").value.trim();
  if (!refreshToken) {
    toast("请粘贴 refresh_token", true);
    return;
  }
  const btn = $("#confirmAccBtn");
  btn.disabled = true;
  btn.textContent = "检测中…";
  try {
    const d = await api("/api/admin/accounts", {
      method: "POST",
      body: JSON.stringify({ name, refreshToken }),
    });
    closeModal("modalAccManual");
    if (d.account?.status === "ok") {
      toast(`添加成功 · ${d.account.email || ""}`);
    } else {
      toast("已添加，但检测失败：" + (d.account?.lastError || "token 无效"), true);
    }
    loadAccounts();
    loadOverview();
  } catch (e) {
    toast("添加失败：" + e.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "添加并检测";
  }
};

$("#checkAllBtn").onclick = async () => {
  const btn = $("#checkAllBtn");
  btn.disabled = true;
  btn.textContent = "检测中…";
  try {
    const d = await api("/api/admin/accounts");
    if (!d.accounts?.length) return toast("没有账号可检测");
    let ok = 0;
    for (const a of d.accounts) {
      const r = await api(`/api/admin/accounts/${a.id}/check`, { method: "POST" });
      if (r.ok) ok++;
    }
    toast(`检测完成：${ok}/${d.accounts.length} 正常`, ok === 0);
    loadAccounts();
    loadOverview();
  } finally {
    btn.disabled = false;
    btn.textContent = "全部检测";
  }
};

// ===== 测试 =====
$("#testBtn").onclick = async () => {
  const btn = $("#testBtn");
  btn.disabled = true;
  btn.textContent = "调用中…";
  $("#testResult").textContent = "正在调用上游…";
  try {
    const r = await api("/api/admin/test", {
      method: "POST",
      body: JSON.stringify({ prompt: "用一句话介绍你自己" }),
    });
    if (r.ok) {
      $("#testResult").innerHTML = '<div class="alert alert-ok" style="margin:0"><span>✅</span><div>链路正常，模型回复：<br><b>' + esc(r.reply) + "</b></div></div>";
    } else {
      $("#testResult").innerHTML = '<div class="alert alert-err" style="margin:0"><span>❌</span><div>调用失败：' + esc(r.error) + "</div></div>";
    }
  } catch (e) {
    $("#testResult").textContent = "请求失败：" + e.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "发一条消息试试";
    loadOverview();
  }
};

// ===== 设置 =====
async function loadSettings() {
  const d = await api("/api/admin/settings");
  $("#requireKey").checked = !!d.requireKey;
}

$("#requireKey").onchange = async (e) => {
  await api("/api/admin/settings", {
    method: "POST",
    body: JSON.stringify({ requireKey: e.target.checked }),
  });
  toast(e.target.checked ? "已开启 Key 校验" : "已关闭 Key 校验（任何人都能调用）", !e.target.checked);
};

$("#savePwdBtn").onclick = async () => {
  const pwd = $("#newPwd").value;
  if (pwd.length < 4) return toast("密码至少 4 位", true);
  await api("/api/admin/settings", {
    method: "POST",
    body: JSON.stringify({ adminPassword: pwd }),
  });
  $("#newPwd").value = "";
  toast("密码已修改，请重新登录");
  setTimeout(() => {
    fetch("/api/admin/logout", { method: "POST" }).then(showLogin);
  }, 1200);
};

// ===== 接入说明渲染 =====
function renderUsage() {
  const base = `${location.origin}/v1`;
  $("#baseUrl").textContent = base;
  $("#curlExample").innerHTML =
    '<span class="c"># 聊天</span>\n' +
    `curl ${sp(base)}/chat/completions \\\n` +
    `  -H ${sp('"Authorization: Bearer YOUR_KEY"')} \\\n` +
    `  -H ${sp('"Content-Type: application/json"')} \\\n` +
    `  -d ${sp('\'{"model":"claude-fable-5-2","messages":[{"role":"user","content":"你好"}]}\'')}\n\n` +
    '<span class="c"># 流式</span>\n' +
    `curl -N ${sp(base)}/chat/completions \\\n` +
    `  -H ${sp('"Authorization: Bearer YOUR_KEY"')} \\\n` +
    `  -H ${sp('"Content-Type: application/json"')} \\\n` +
    `  -d ${sp('\'{"model":"claude-opus-5-5","stream":true,"messages":[{"role":"user","content":"写首诗"}]}\'')}\n\n` +
    '<span class="c"># 生图</span>\n' +
    `curl ${sp(base)}/images/generations \\\n` +
    `  -H ${sp('"Authorization: Bearer YOUR_KEY"')} \\\n` +
    `  -H ${sp('"Content-Type: application/json"')} \\\n` +
    `  -d ${sp('\'{"model":"gpt-image-2","prompt":"赛博朋克城市夜景","size":"1024x1024","quality":"low"}\'')}`;

  $("#pyExample").innerHTML =
    '<span class="c"># pip install openai</span>\n' +
    "from openai import OpenAI\n\n" +
    "client = OpenAI(\n" +
    `    base_url=${sp('"' + base + '"')},\n` +
    `    api_key=${sp('"YOUR_KEY"')},\n` +
    ")\n\n" +
    "resp = client.chat.completions.create(\n" +
    `    model=${sp('"claude-fable-5-2"')},\n` +
    `    messages=[{"role": "user", "content": "你好"}],\n` +
    ")\n" +
    "print(resp.choices[0].message.content)";
}

function sp(s) { return `<span class="s">${esc(s)}</span>`; }

// ===== 启动：探测登录态 =====
(async () => {
  try {
    const r = await fetch("/api/admin/overview", { credentials: "same-origin" });
    if (r.ok) showApp();
    else showLogin();
  } catch {
    showLogin();
  }
})();
