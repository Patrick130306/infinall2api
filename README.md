<div align="center">

# ⚡ infinall2api

**把 infinall.ai 包装成 OpenAI 兼容接口 · 自带 Web 控制台**

[![Node](https://img.shields.io/badge/node-%3E%3D18-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![No Deps](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](package.json)
[![Release](https://img.shields.io/badge/release-v1.0.0-7c5cff.svg](../../releases)

[功能](#-功能) · [快速开始](#-快速开始) · [接口文档](#-接口文档) · [工作原理](#-工作原理) · [常见问题](#-常见问题)

</div>

---

## 📖 这是什么

`infinall2api` 是一个**反向代理网关**。它把 [infinall.ai](https://infinall.ai) 的对话与生图能力，包装成标准的 OpenAI API 格式。

**任何支持自定义 `base_url` 的客户端都能直接接入** —— Cherry Studio、LobeChat、NextChat、ChatBox、OpenAI SDK、LangChain、各种 Agent 框架。

```
你的客户端                  infinall2api              infinall.ai
─────────────            ──────────────            ─────────────
OpenAI 格式请求    ──►   校验 API Key         ──►   真实模型
                         账号池轮询
                         token 自动续期
OpenAI 格式响应    ◄──   SSE 流式转换        ◄──
```

### 核心特性

| 特性 | 说明 |
|---|---|
| 🔌 **完全兼容 OpenAI** | `/v1/chat/completions`、`/v1/images/generations`、`/v1/models` |
| 🖥 **Web 控制台** | 深色科技风面板，浏览器里管理一切 |
| 📧 **邮箱验证码登录** | 直接在面板里登录上游账号，不用翻 Cookie |
| 🔄 **Token 自动续期** | access_token 快过期自动刷新，refresh_token 轮转自动保存 |
| 👥 **多账号池** | 多账号轮询 + 故障自动切换 |
| 🔑 **API Key 管理** | 自定义 Key、随时查看、一键轮换、调用统计 |
| 💎 **实时积分显示** | 每个账号剩余积分一览，颜色分级预警 |
| 📦 **零依赖** | 只用了 Node 内置模块，无需 `npm install` |
| 🎨 **流式输出** | 完整支持 SSE，打字机效果 |

---

## 🚀 快速开始

### 环境要求

- **Node.js >= 18**（需要内置 `fetch` 和 `FormData`）
- 无需安装任何第三方依赖

### 启动

```bash
git clone https://github.com/Patrick130306/infinall2api.git
cd infinall2api
node server.js
```

看到这个就成功了：

```
  ┌─────────────────────────────────────────────┐
  │   infinall2api                              │
  └─────────────────────────────────────────────┘
   面板:     http://127.0.0.1:8787
   默认密码: admin （请尽快在设置里修改）
```

浏览器打开 **http://127.0.0.1:8787**，用密码 `admin` 进入。

### 三步配置

#### 1️⃣ 登录上游账号

进入「**上游账号**」页 → 点「**+ 登录账号**」

- **登录**：填你在 infinall.ai 注册的邮箱 → 收验证码 → 填入 6 位数字
- **注册**：切换到「新账号 · 注册」标签，填新邮箱即可

> 💡 登录成功后 `refresh_token` 会自动保存，之后 token 过期全自动续期，不用管。

#### 2️⃣ 创建 API Key

进入「**API Keys**」页 → 点「**+ 新建 Key**」

起个名字（比如“我的笔记本”），创建后会显示完整 Key。**之后随时可以在列表里点 👁 查看。**

#### 3️⃣ 接入客户端

在任何支持 OpenAI 的客户端里填：

```
Base URL:  http://127.0.0.1:8787/v1
API Key:   sk-xxxxxxxx...（刚创建的那个）
Model:     claude-opus-5-5
```

就这样，可以用了。

---

## 📡 接口文档

### POST `/v1/chat/completions`

标准 OpenAI 对话接口，支持流式。

```bash
curl http://127.0.0.1:8787/v1/chat/completions \
  -H "Authorization: Bearer sk-YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "claude-fable-5-2",
    "messages": [{"role": "user", "content": "你好"}]
  }'
```

流式：

```bash
curl -N http://127.0.0.1:8787/v1/chat/completions \
  -H "Authorization: Bearer sk-YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "claude-opus-5-5",
    "stream": true,
    "messages": [{"role": "user", "content": "写一首关于秋天的诗"}]
  }'
```

### POST `/v1/images/generations`

生成图片，返回 `b64_json`。

```bash
curl http://127.0.0.1:8787/v1/images/generations \
  -H "Authorization: Bearer sk-YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-image-2",
    "prompt": "赛博朋克风格的城市夜景，霓虹灯",
    "size": "1024x1024",
    "quality": "low"
  }'
```

| 参数 | 可选值 | 默认 |
|---|---|---|
| `size` | `1024x1024` / `1536x1024` / `1024x1536` | `1024x1024` |
| `quality` | `low` / `medium` / `high` | `low` |
| `n` | 1 ~ 4 | 1 |

> ⏱ 单张约 25 秒，`quality: high` 更慢。

### GET `/v1/models`

返回可用模型列表。

---

## 🤖 可用模型

### 对话模型

| 模型 ID | 说明 |
|---|---|
| `claude-fable-5-2` | Anthropic 最新旗舰，默认模型 |
| `claude-opus-5-5` | 深度推理，适合复杂任务 |
| `claude-sonnet-5-5` | 速度与质量平衡 |
| `gpt-6-astra` | OpenAI 模型 |

### 生图模型

| 模型 ID | 说明 |
|---|---|
| `gpt-image-2` | 通用图像生成 |
| `gpt-image-1.5` | 上一代，速度稍快 |
| `FLUX.2-pro` | Black Forest Labs |

---

## 🐍 代码调用示例

### Python (OpenAI 官方 SDK)

```python
from openai import OpenAI

client = OpenAI(
    base_url="http://127.0.0.1:8787/v1",
    api_key="sk-YOUR_KEY",
)

# 普通对话
resp = client.chat.completions.create(
    model="claude-fable-5-2",
    messages=[{"role": "user", "content": "你好"}],
)
print(resp.choices[0].message.content)

# 流式对话
stream = client.chat.completions.create(
    model="claude-opus-5-5",
    messages=[{"role": "user", "content": "讲讲量子纠缠"}],
    stream=True,
)
for chunk in stream:
    if chunk.choices[0].delta.content:
        print(chunk.choices[0].delta.content, end="", flush=True)
```

### Node.js

```javascript
import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "http://127.0.0.1:8787/v1",
  apiKey: "sk-YOUR_KEY",
});

const resp = await client.chat.completions.create({
  model: "claude-fable-5-2",
  messages: [{ role: "user", content: "你好" }],
});
console.log(resp.choices[0].message.content);
```

### 客户端推荐

| 客户端 | Base URL | 说明 |
|---|---|---|
| **Cherry Studio** | `http://127.0.0.1:8787/v1` | 桌面端，功能全 |
| **LobeChat** | `http://127.0.0.1:8787/v1` | Web 端，界面漂亮 |
| **NextChat** | `http://127.0.0.1:8787/v1` | 轻量，可自部署 |
| **ChatBox** | `http://127.0.0.1:8787/v1` | 跨平台 |

---

## 🔬 工作原理

> 这一节记录了逆向分析 infinall.ai 得出的结论。踩了不少坑，写下来方便后来的开发者参考。

### 认证链路

```
POST /api/v1/auth/identify   {email}
                             → { sessionId }          ← 发验证码

POST /api/v1/auth/verify     {sessionId, code}
                             → Set-Cookie: refresh_token

POST /api/v1/auth/refresh    cookie: refresh_token
                             → { accessToken }        ← 15 分钟有效

POST /api/v1/auth/methods    {email}
                             → { exists: bool }       ← 查账号是否存在
```

`refresh_token` 是**轮转式**的：每次刷新，服务端会通过 `Set-Cookie` 下发新值并让旧的失效。本程序会自动捕获并写回 `data.json`。

### 对话机制

聊天是一个**独立服务**，路径前缀为 `/api/v1/chat`。

```javascript
// 1. conversation_id 由客户端本地生成（后端不创建）
const convId = `conversation-${crypto.randomUUID()}`;

// 2. POST FormData 触发一次 run
POST /api/v1/chat/api/chat
  FormData: message, conversation_id, model, thinking, effort, user_seq, title, ...
  → { run_id }

// 3. 流式拉取结果
GET /api/v1/chat/api/runs/{run_id}/events?after=0
```

**SSE 事件格式**（注意正文是纯 JSON 字符串，不是对象）：

```
data: {"type":"context","used":3151,...}     ← 上下文用量，跳过
data: {"type":"model","model":"claude-..."}   ← 模型信息，跳过
data: "你好，"                                 ← 正文增量 ⭐
data: "很高兴见到你！"                          ← 正文增量 ⭐
data: {"type":"run_end","status":"done"}      ← 结束
data: [DONE]
```

### 生图机制

```javascript
// 1. 建项目
POST /api/v1/image-studio/projects           { name }
    → { data: { id: projectId } }

// 2. 生成
POST /api/v1/image-studio/projects/{id}/generate
    { prompt, n, model, quality, aspect }
    → { data: { assets: [{ assetId }] } }

// 3. 取签名 URL
GET /api/v1/image-studio/assets/{assetId}/url
    → { data: { url } }                      ← 带时效的签名地址
```

---

## ⚠️ 三个关键坑

这几个问题花了不少时间才定位，是理解本项目最重要的部分。

### 坑 1：必须携带 `User-Agent`

不带 UA 的请求会被 **CloudFront 直接返回 403**，而且返回的是 HTML 错误页：

```html
<HTML><HEAD><TITLE>ERROR: The request could not be satisfied</TITLE></HEAD>
<H1>403 ERROR</H1>
```

看起来像"路径不存在"，实际是 WAF 拦截。**加上浏览器 UA 就正常了。**

```javascript
headers: {
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) ... Chrome/158.0.0.0 Safari/537.36"
}
```

### 坑 2：`conversation_id` 是前端生成的

后端**不提供**创建会话的接口（`POST /api/conversations` 返回 404，只有 GET/PUT/PATCH/DELETE）。

会话 ID 由前端用 `crypto.randomUUID()` 本地拼出来，直接传给 `/api/chat`：

```javascript
const convId = `conversation-${crypto.randomUUID()}`;
```

硬要调 `POST /api/conversations` 建会话是行不通的。

### 坑 3：SSE 正文是字符串不是对象

大多数 API 的 SSE 是 `data: {"type":"text","text":"..."}`。但这里的正文增量是**裸字符串**：

```
data: "你好"
```

如果按对象解析（`ev.text`）会拿不到任何内容。正确做法是先判断类型：

```javascript
const ev = JSON.parse(raw);
if (typeof ev === "string") {
  // 正文增量
} else if (ev.type === "context" || ev.type === "model") {
  // 元信息，跳过
}
```

---

## 🗂 项目结构

```
infinall2api/
├── server.js           HTTP 服务、路由、OpenAI 适配、管理 API
├── infinall.js         上游客户端：token 刷新、对话、生图、SSE 解析
├── login.js            邮箱验证码登录 / 注册
├── scheduler.js        多账号轮询与故障切换
├── store.js            数据持久化（API Key 哈希 + 明文）
├── package.json
├── public/
│   ├── index.html      控制台页面
│   ├── style.css       深色科技风样式
│   └── app.js          前端逻辑
└── data.json           运行时数据（自动生成，已 gitignore）
```

### `data.json` 说明

首次启动自动创建，包含：

```json
{
  "port": 8787,
  "adminPassword": "admin",
  "requireKey": true,
  "keys": [
    { "id": "...", "name": "我的笔记本", "plain": "sk-...", "hash": "sha256...", "calls": 12 }
  ],
  "accounts": [
    { "id": "...", "name": "主号", "refreshToken": "...", "credits": { "total": 1000 } }
  ]
}
```

> 🔒 **这个文件包含所有敏感信息**，已在 `.gitignore` 中排除。千万不要提交到公开仓库。

---

## ❓ 常见问题

<details>
<summary><b>登录时收不到验证码？</b></summary>

1. 检查垃圾邮件箱
2. 确认该邮箱在 infinall.ai 注册过（用「注册」标签可新建）
3. 临时邮箱域名可能被拒绝，会有明确提示
4. 频率限制：1 分钟内最多 10 次，等一会儿再试
</details>

<details>
<summary><b>提示 "refresh_token 已失效"？</b></summary>

refresh_token 是轮转式的。如果你**同时在浏览器里刷新了 infinall.ai 页面**，会互相踢下线。

解决办法：面板里重新登录一次；或者浏览器和本服务用不同的账号。
</details>

<details>
<summary><b>客户端报 401 / API Key 无效？</b></summary>

1. 检查「设置」页是否开启了「强制校验 API Key」
2. 确认 Key 复制完整（没有多余空格）
3. 确认 Key 是「启用」状态
4. Key 被轮换过的话，旧 Key 已失效
</details>

<details>
<summary><b>对话回复是空的？</b></summary>

先到「概览」页点「发一条消息试试」测试。

- 如果测试失败 → 账号问题，重新登录
- 如果测试成功但客户端空 → 检查客户端是否发送 `stream: true`
</details>

<details>
<summary><b>生图很慢？</b></summary>

单张约 25 秒，这是上游模型的正常速度。`quality: high` 会更慢（可能 60 秒以上）。

建议客户端超时设置不低于 180 秒。
</details>

<details>
<summary><b>怎么修改端口？</b></summary>

```bash
PORT=3000 node server.js
```

或改 `data.json` 里的 `port` 字段。
</details>

<details>
<summary><b>多个账号有什么用？</b></summary>

- 额度叠加（每号 1000 积分）
- 故障切换（某个号失效自动用下一个）
- 负载分散

添加方式：「上游账号」页 → 登录多个不同邮箱。
</details>

---

## 🔐 安全建议

1. **立刻修改默认密码** —— 首次启动后进「设置」页改掉 `admin`
2. **不要暴露到公网** —— 默认监听 `127.0.0.1`，如需外网访问请加反向代理 + HTTPS
3. **保管好 `data.json`** —— 里面有 API Key 明文和账号 token
4. **定期轮换 Key** —— 怀疑泄露时用「轮换」按钮

---

## 📄 License

[MIT](LICENSE) © Patrick Cheung

---

## ⚖️ 免责声明

本项目仅供**学习与技术研究**使用，用于理解 API 逆向、SSE 流式解析、反向代理架构等工程实践。

使用本项目即表示你已了解：

- 本项目与 infinall.ai 官方**无任何关联**
- 请遵守目标服务的使用条款
- 由使用本项目产生的任何后果由使用者自行承担

---

<div align="center">

**如果这个项目对你有帮助，给个 ⭐ 吧**

</div>
