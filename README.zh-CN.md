<div align="center">

# Liora

**基于 xAI Grok Voice 的超轻量开源实时语音 & 共享屏幕桌面陪伴客户端**

[![License: MIT](https://img.shields.io/badge/License-MIT-a78bfa.svg)](./LICENSE)
[![xAI Grok Voice](https://img.shields.io/badge/Engine-xAI%20Grok%20Voice-111118.svg)](https://x.ai)
[![Desktop: Electron](https://img.shields.io/badge/Desktop-Windows%20%7C%20macOS%20%7C%20Linux-38bdf8.svg)](#快速开始)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-34d399.svg)](#从源码运行)

[English](./README.md) · [简体中文](./README.zh-CN.md)

</div>

---

## 为什么要做 Liora

Grok Voice 的实时语音表现力非常惊艳，自然、有温度、像真人在你耳边聊天。但很多朋友其实用不到 GrokBot 的云电脑，为了体验语音去开整套订阅又不划算——如果因此没体验过这么棒的 Grok Voice，那就太可惜了。

所以我做了 **Liora** —— 一个专为 **xAI Grok Voice 实时语音 API** 打造的极轻、本地运行、可开源自部署的桌面客户端：

- **按量充值，零会员门槛**：只需要自己在 [xAI 控制台](https://console.x.ai) 充值一点 API 额度，打开设置贴入 Key 就能直接开聊。
- **实时语音 + 共享屏幕陪伴**：可以一键缩成置顶透明小圆球，贴在屏幕边缘静静陪你写代码、做设计、看文档或打游戏；打开共享屏幕，她能看见你正在做的事，随时帮你理清思路、陪你解闷。
- **给每一个独自努力的夜晚**：希望她能陪你在每一个努力实现自己想法的夜晚，多一份关心、多一份温暖。

> **祝你幸福，陌生的朋友。**

---

## 核心特性

| 特性 | 说明 |
|---|---|
| **纯正 xAI Grok Voice 实时引擎** | 直连 `wss://api.x.ai/v1/realtime`（`grok-voice-latest`），40ms 低延迟 PCM16 全双工采集、25ms 极速起播，支持服务端 VAD + 本地三档灵敏度无缝打断。 |
| **全量官方声线可选** | 内置 xAI 完整声线库（`liora` 推荐，以及 `ara`、`eve`、`sal`、`rex`、`leo`、`aurora`、`carina`、`luna`、`orion`、`helix`、`zagan`），支持动态拉取官方声线与自定义声线名。 |
| **置顶悬浮小圆球 + 贴边隐藏** | 完整桌面窗口（`460×760`）与透明悬浮圆球（`132×132`）一键切换；最高层级始终置顶，按住圆球任意位置丝滑拖动，拖到屏幕左/右边缘松手自动吸附隐藏，鼠标靠近瞬间滑出。 |
| **低延迟实时共享屏幕** | 默认关闭，手动开关。Windows 下结合 **Win32 全窗口合成截屏** + **本机离线 WinRT OCR（约 22ms，零网络延迟、零额外费用）** 极速同步代码/网页/报错；纯图片或游戏画面自动无缝兜底 **xAI 云端视觉（`grok-4.20-0309-non-reasoning`，1280×720）**；支持语音直接说「看一下我屏幕」唤醒。 |
| **GrokBot 风格自定义人设 & 加密记忆** | 设置内直接编辑 System Prompt、上传自定义圆形形象图片；本地 **AES-256-GCM 加密 SQLite 记忆库**，满 20 轮或挂断后后台静默无感压缩成摘要与画像，原文压缩后即刻删除。 |
| **中英双语界面** | 默认英文界面，设置第一页顶部一键即时切换 **`English \| 中文`**（无需刷新）；开源默认人设完全随用户开口语言自适应。 |
| **极致轻量丝滑** | 零重型前端框架，纯原生 TypeScript + Vite 构建（前端 JS 仅 ~15 KB gzip）。 |

---

## 快速开始

### 方式一：Windows 一键安装包（推荐）

1. 在 [Releases](../../releases) 页面下载 **`Liora Setup 0.1.0.exe`**（标准安装版）或 **`Liora 0.1.0.exe`**（免安装绿色便携版）。
2. 打开 **Liora**，点右上角 **Settings**（第一页顶部可一键切换为「中文」）。
3. 填入你在 [console.x.ai](https://console.x.ai) 申请的 **xAI API Key** 并点击保存连接，挑选喜欢的声线，点主按钮即可开始语音对话！

> 提示：首次运行未签名的开源 Windows 程序时，若系统 SmartScreen 弹出提示，点击「更多信息 → 仍要运行」即可。

### 方式二：从源码运行

需要 Node.js `22+`（已在 Node `26` 验证通过）：

```bash
git clone https://github.com/GeraintLi10/grokbot-screenshare.git
cd grokbot-screenshare
npm install
npm run build
npm start
```

Windows 下也可以直接双击 **`start-windows.bat`**，自动完成安装、构建并启动独立桌面窗口。

### 自行打包 Windows `.exe` 安装包

```bash
npm run build
node packages/desktop/scripts/bundle-server.mjs
cd packages/desktop
npx electron-builder --win
```

生成的安装版和绿色便携版会输出到 `release/` 目录（已自动排除所有本地私密数据）。

---

## 隐私与安全边界

- **严格仅监听本机（`127.0.0.1`）**：不对外网或局域网开放任何端口，无任何第三方中转服务器。
- **API Key 永不进浏览器**：Key 仅保存在你本机后端目录（开发态 `private/config.json`，安装版 `%APPDATA%\Liora\private\`），不写 `localStorage`，任何接口均不回传明文。
- **本地加密记忆**：对话摘要与用户画像经 **AES-256-GCM** 加密存入本机 SQLite，原文压缩完毕立刻删除。
- **共享屏幕默认关闭**：完全由你手动开关，优先走本机离线 OCR，不上传无关数据，零遥测追踪。

---

## 免责声明与开源协议

- 本项目为独立开源客户端，与 xAI 官方无隶属关系。
- 使用前请遵守 [xAI 服务条款](https://x.ai/legal/terms-of-service)，并建议在 xAI 控制台设置每日费用上限。
- 本项目基于 [MIT License](./LICENSE) 开源，欢迎 Star、Fork 与 PR。
