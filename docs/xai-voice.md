# xAI Grok Voice 协议与能力说明

> Liora 桌面陪伴体专注接入 **xAI 官方 API**（实时语音、记忆压缩、屏幕视觉陪伴），所有连接均由本机 `127.0.0.1` 后端直连 xAI，不经过任何第三方中转服务器。

---

## 1. 实时语音（xAI Realtime API）

- **WebSocket 端点**：`wss://api.x.ai/v1/realtime?model=grok-voice-latest`
- **鉴权方式**：`Authorization: Bearer <XAI_API_KEY>`（仅保存在本机 `private/config.json` 或 `.env`，永不暴露到前端）
- **音频格式**：双向 24 kHz 单声道 PCM16 小端序
- **会话配置（`session.update`）**：
  - `voice`：默认 `liora`，可在设置抽屉自由切换全部 xAI 声线
  - `audio.output.speed`：默认 `1.0`
  - `turn_detection`：`server_vad`（`threshold: 0.45`，`prefix_padding_ms: 250`，`silence_duration_ms: 450`）
- **全双工打断与防竞态**：
  - `RealtimeBaseAdapter` 追踪 `activeResponse`，仅在存在活跃回复时发送 `response.cancel`
  - 静默忽略 `response_cancel_not_active` / `no active response` 竞态错误
- **静默上下文注入**：
  - `injectContext(text, triggerResponse?)` 发送 `conversation.item.create`，仅在 `triggerResponse === true` 时触发 `response.create`，用于屏幕陪伴画面静默同步。

---

## 2. xAI 官方声线列表

连接并校验 `XAI_API_KEY` 后，系统会校验 `GET https://api.x.ai/v1/models` 并尝试发现 `/v1/voices` 与 `/v1/tts/voices` 动态声线，与内置完整声线列表合并展示：

| 声线 ID | 风格描述 |
|---|---|
| `liora` | 温柔慵懒、带气声 · 推荐 |
| `ara` | 温暖自然、亲切对话 |
| `eve` | 活泼明亮、富有感染力 |
| `sal` | 顺滑平衡、清脆耐听 |
| `rex` | 自信干练、清晰专业 |
| `leo` | 沉稳有力、低沉磁性 |
| `aurora` | 柔和空灵、轻声陪伴 |
| `carina` | 细腻知性、柔和叙述 |
| `luna` | 安静治愈、深夜陪伴 |
| `orion` | 从容温和、稳重男声 |
| `helix` | 理性清晰、节奏明快 |
| `zagan` | 深沉低语、氛围感强 |

---

## 3. 记忆压缩与屏幕视觉陪伴

- **本地加密记忆库**：使用 Node 内置 `node:sqlite` + `node:crypto` AES-256-GCM 字段级加密，数据库存放在 `private/liora_memory.db`，32 字节本地密钥保存在 `private/.memory.key`（均被 `.gitignore` 忽略）。
- **静默记忆压缩**：调用 `POST https://api.x.ai/v1/chat/completions`（默认 `XAI_TEXT_MODEL=grok-3-mini`），将对话原文提炼为 2–4 句摘要与用户画像增量，随后立即删除原文。日志永不记录对话原文。
- **屏幕视觉陪伴**：调用 `POST https://api.x.ai/v1/chat/completions`（默认 `XAI_VISION_MODEL=grok-2-vision-latest`），用 1–2 句自然语言概括用户当前屏幕内容与可能卡点，不朗读整屏代码。
