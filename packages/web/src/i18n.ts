export type UiLang = "en" | "zh";

const STORAGE_UI_LANG = "liora_ui_lang";

export function loadUiLang(): UiLang {
  try {
    const raw = localStorage.getItem(STORAGE_UI_LANG);
    if (raw === "zh" || raw === "en") return raw;
  } catch {
    // Ignore storage errors
  }
  return "en";
}

export function saveUiLang(lang: UiLang): void {
  try {
    localStorage.setItem(STORAGE_UI_LANG, lang);
  } catch {
    // Ignore storage errors
  }
}

const VOICE_DESC_EN: Record<string, string> = {
  liora: "Soft, warm, breathy intimacy",
  ara: "Warm, natural, friendly conversation",
  eve: "Bright, expressive, lively energy",
  sal: "Smooth, balanced, crisp tone",
  rex: "Confident, articulate, clear",
  leo: "Calm, resonant, deep voice",
  aurora: "Gentle, airy, soothing presence",
  carina: "Refined, thoughtful, soft narration",
  luna: "Quiet, comforting, late-night calm",
  orion: "Steady, warm, grounded male voice",
  helix: "Clear, crisp, focused pacing",
  zagan: "Deep, atmospheric, hushed tone",
};

const EN = {
  // Header & Window Controls
  screenShareTitle: "Screen Companion",
  floatOrbTitle: "Switch to Floating Orb",
  settingsTitle: "Settings",
  minimizeTitle: "Minimize",
  closeTitle: "Close",
  expandWindowTitle: "Expand Window",
  dragOrbTitle: "Drag Orb",
  orbCallTitle: "Click to Start / End Call",

  // Status & Alerts
  statusIdle: "Idle · Tap to talk",
  statusConnecting: "Connecting…",
  statusReconnecting: "Reconnecting…",
  statusListening: "Listening",
  statusListeningScreen: "Listening · Live screen sync",
  statusThinking: "Thinking…",
  statusSpeaking: "Speaking",
  statusDisconnected: "Cannot reach Liora",
  statusReconnectIn: "Cannot reach Liora · Retry in {s}s",
  alertDefault: "Cannot reach Liora · Reconnecting…",
  micDenied: "Microphone access denied. Please allow mic permission.",

  // Main Controls & Subtitles
  startTalk: "Start Talking",
  endCall: "End Call",
  subtitles: "Subtitles",
  speakerUser: "You",
  askScreen: "Look at screen",
  lookingAtScreen: "Looking…",
  screenDesktopOnly: "Desktop app only",
  screenAckOcr: "Instant sync ✓",
  screenAckVision: "Screen seen ✓",

  // Drawer Header & Tabs
  drawerTitle: "Settings",
  tabConnect: "Connection & Voice",
  tabPersona: "Persona",
  tabMemory: "Memory",

  // Tab 1: Language, xAI Key, Voices, Barge-in, Screen Cadence
  langHeading: "Language / 语言",
  xaiKeyHeading: "xAI API Key",
  statusNotConfigured: "Not set",
  statusConnected: "Connected",
  statusConnectedHint: "Connected {hint}",
  xaiKeyPlaceholder: "Paste xAI API Key (xai-…)",
  xaiKeyPlaceholderUpdate: "Enter a new xAI API Key to update…",
  btnSaveConnect: "Save & Connect",
  btnValidating: "Validating…",
  btnClear: "Clear",
  errEnterApiKey: "Please enter your xAI API Key first.",
  errServerUnreachable: "Cannot reach local server. Make sure it is running.",
  errValidateFailed: "Validation failed (HTTP {code})",
  okKeyConnected: "Connected to xAI. Voice list updated.",
  okKeyCleared: "Local API Key cleared.",
  hintConfigureKey: "Please enter your xAI API Key and click Save & Connect first.",

  voicesHeading: "xAI Voices",
  badgeRecommended: "Recommended",
  customVoicePlaceholder: "Custom voice name (if xAI adds new ones)",
  btnApply: "Apply",

  bargeHeading: "Barge-in & Audio",
  bargeStandard: "Standard (Speakers)",
  bargeHeadset: "Headset (High sensitivity)",
  bargeServerOnly: "Server VAD only",
  bargeDescStandard: "Echo-safe for speakers; confirms speech after ~130ms.",
  bargeDescHeadset: "Best for headphones; instant local interruption.",
  bargeDescServerOnly: "Disables local RMS interrupt; relies on server VAD only.",

  screenCadenceHeading: "Screen Companion Cadence",
  screenCadence1: "Real-time (Every 1s · Recommended)",
  screenCadence2: "Fast (Every 2s)",
  screenCadence5: "Balanced (Every 5s)",
  screenCadence10: "Saver (Every 10s)",
  screenCadence0: "Manual only (Click \"Look at screen\")",
  screenCadenceNote: "Unchanged screens are automatically skipped at zero extra cost.",

  // Tab 2: Custom Avatar & Persona
  avatarHeading: "Custom Avatar",
  avatarOrbBadge: "Minimal Orb",
  avatarCustomBadge: "Custom Image",
  btnUploadImage: "Upload Image",
  btnUploading: "Uploading…",
  btnResetOrb: "Reset to Orb",
  errInvalidImage: "Please choose a valid image file (PNG / JPG / WebP / GIF).",
  errImageTooLarge: "Image must be 5 MB or smaller.",
  errImageRead: "Failed to read image file.",
  errUploadFailed: "Upload failed.",
  okAvatarUpdated: "Avatar updated for both main window and floating orb.",
  okAvatarReset: "Restored minimal living orb.",

  personaHeading: "System Prompt / Persona",
  badgeDefault: "Default",
  badgeCustom: "Custom",
  personaPlaceholder: "Edit Liora's persona and speaking style…",
  btnSavePersona: "Save Persona",
  btnResetDefault: "Reset Default",
  errPersonaEmpty: "Persona content cannot be empty.",
  errPersonaLoad: "Failed to load persona.",
  errSaveFailed: "Save failed.",
  okPersonaSaved: "Persona saved. Active on next connection or reconnect.",
  okPersonaReset: "Restored default persona.",

  // Tab 3: Encrypted Local Memory
  memoryBanner: "Encrypted locally (AES-256-GCM) · Silent background compression (every 20 turns or on hangup; raw transcripts deleted).",
  memoryPendingLabel: "Pending turns:",
  profileHeading: "Long-Term Profile",
  profileEmpty: "No profile facts yet. They accumulate automatically or can be added below.",
  profileKeyPlaceholder: "Key (e.g. Name)",
  profileValPlaceholder: "Value (e.g. Alex)",
  btnAdd: "+ Add",
  errProfileFields: "Please enter both a key and a value.",
  okProfileSaved: "Saved to local encrypted profile.",
  summariesHeading: "Conversation Summaries",
  summariesEmpty: "No compressed summaries yet.",
  deleteTitle: "Delete",
  btnCompressNow: "Compress Now",
  btnCompressing: "Compressing…",
  btnClearMemory: "Clear All Memory",
  btnConfirmClearMemory: "Click again to confirm",
  errMemoryLoad: "Failed to load local memory.",
  errCompressFailed: "Compression failed.",
  okCompressSkipped: "No pending conversation turns to compress.",
  okCompressed: "Compressed {n} turns and deleted raw transcripts.",
  okMemoryCleared: "All local memory cleared.",
} as const;

export type I18nKey = keyof typeof EN;

const ZH: Record<I18nKey, string> = {
  screenShareTitle: "共享屏幕陪伴",
  floatOrbTitle: "切换悬浮小圆球",
  settingsTitle: "设置",
  minimizeTitle: "最小化",
  closeTitle: "关闭",
  expandWindowTitle: "展开窗口",
  dragOrbTitle: "拖动悬浮球",
  orbCallTitle: "点击开始 / 结束通话",

  statusIdle: "待机 · 轻触说话",
  statusConnecting: "连接中…",
  statusReconnecting: "正在重连…",
  statusListening: "聆听中",
  statusListeningScreen: "聆听中 · 实时屏幕同步",
  statusThinking: "思考中…",
  statusSpeaking: "说话中",
  statusDisconnected: "连不上 Liora",
  statusReconnectIn: "连不上 Liora · {s}s 后重连",
  alertDefault: "连不上 Liora · 正在重连…",
  micDenied: "无法访问麦克风，请允许麦克风权限。",

  startTalk: "开始说话",
  endCall: "结束通话",
  subtitles: "字幕",
  speakerUser: "你",
  askScreen: "看下我屏幕",
  lookingAtScreen: "正在看屏幕…",
  screenDesktopOnly: "仅桌面端支持截屏",
  screenAckOcr: "已极速同步 ✓",
  screenAckVision: "已看到画面 ✓",

  drawerTitle: "设置",
  tabConnect: "连接与声线",
  tabPersona: "人设",
  tabMemory: "记忆",

  langHeading: "Language / 语言",
  xaiKeyHeading: "xAI API Key",
  statusNotConfigured: "未配置",
  statusConnected: "已连接",
  statusConnectedHint: "已连接 {hint}",
  xaiKeyPlaceholder: "粘贴 xAI API Key (xai-…)",
  xaiKeyPlaceholderUpdate: "输入新的 xAI API Key 以更新…",
  btnSaveConnect: "保存并连接",
  btnValidating: "校验中…",
  btnClear: "清除",
  errEnterApiKey: "请先输入 xAI API Key。",
  errServerUnreachable: "连不上本地服务，请确认后端已启动。",
  errValidateFailed: "校验失败（HTTP {code}）",
  okKeyConnected: "已连接 xAI，声线列表已更新。",
  okKeyCleared: "已清除本机保存的 API Key。",
  hintConfigureKey: "请先填入 xAI API Key 并点击「保存并连接」。",

  voicesHeading: "xAI 全部声线",
  badgeRecommended: "推荐",
  customVoicePlaceholder: "自定义声线名（如新上线声线）",
  btnApply: "应用",

  bargeHeading: "打断与音频",
  bargeStandard: "标准（外放推荐）",
  bargeHeadset: "耳机模式（高灵敏）",
  bargeServerOnly: "仅服务端打断",
  bargeDescStandard: "防外放回声误打断，需约 130ms 持续人声确认。",
  bargeDescHeadset: "佩戴耳机时推荐，开口即可快速打断。",
  bargeDescServerOnly: "关闭本地音量打断，仅由服务端 VAD 判断。",

  screenCadenceHeading: "屏幕陪伴识别频率",
  screenCadence1: "极速实时（每 1 秒 · 推荐）",
  screenCadence2: "快速（每 2 秒）",
  screenCadence5: "标准（每 5 秒）",
  screenCadence10: "省额度（每 10 秒）",
  screenCadence0: "仅手动点「看下我屏幕」",
  screenCadenceNote: "画面无变化时自动跳过，不消耗额外额度。",

  avatarHeading: "自定义形象图片",
  avatarOrbBadge: "极简光球",
  avatarCustomBadge: "自定义图片",
  btnUploadImage: "上传图片",
  btnUploading: "上传中…",
  btnResetOrb: "恢复极简光球",
  errInvalidImage: "请选择有效的图片文件（PNG / JPG / WebP / GIF）。",
  errImageTooLarge: "图片不能超过 5 MB，请换一张小一点的图片。",
  errImageRead: "读取图片失败。",
  errUploadFailed: "上传失败。",
  okAvatarUpdated: "已更新 Liora 形象，悬浮球与主窗口同步生效。",
  okAvatarReset: "已恢复为极简光球。",

  personaHeading: "System Prompt / 人设",
  badgeDefault: "默认",
  badgeCustom: "自定义",
  personaPlaceholder: "在此编辑 Liora 的人设与说话风格…",
  btnSavePersona: "保存人设",
  btnResetDefault: "恢复默认",
  errPersonaEmpty: "人设内容不能为空。",
  errPersonaLoad: "加载人设失败。",
  errSaveFailed: "保存失败。",
  okPersonaSaved: "人设已保存，下次连接或重连后生效。",
  okPersonaReset: "已恢复默认人设。",

  memoryBanner: "本机加密存储（AES-256-GCM）· 后台无感压缩（满 20 轮或挂断自动压缩，原文即删）。",
  memoryPendingLabel: "待压缩轮次：",
  profileHeading: "长期画像（Profile）",
  profileEmpty: "暂无画像记录，对话压缩后会自动积累，也可手动添加。",
  profileKeyPlaceholder: "字段（如 称呼）",
  profileValPlaceholder: "内容（如 Alex）",
  btnAdd: "+ 添加",
  errProfileFields: "请同时填写字段名和内容。",
  okProfileSaved: "已写入本机加密画像。",
  summariesHeading: "历史摘要（Summaries）",
  summariesEmpty: "暂无历史对话摘要。",
  deleteTitle: "删除",
  btnCompressNow: "立即压缩",
  btnCompressing: "压缩中…",
  btnClearMemory: "清空全部记忆",
  btnConfirmClearMemory: "再点一次确认清空",
  errMemoryLoad: "读取本机记忆失败。",
  errCompressFailed: "压缩失败。",
  okCompressSkipped: "当前没有待压缩的对话轮次。",
  okCompressed: "已压缩 {n} 轮对话并清除原文。",
  okMemoryCleared: "已清空本机全部记忆。",
};

const DICT: Record<UiLang, Record<I18nKey, string>> = { en: EN, zh: ZH };

export function t(
  key: I18nKey,
  lang: UiLang,
  params?: Record<string, string | number>
): string {
  let out = DICT[lang][key] ?? EN[key];
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replace(`{${k}}`, String(v));
    }
  }
  return out;
}

export function getVoiceDesc(
  voiceId: string,
  serverDesc: string | undefined,
  lang: UiLang
): string {
  if (lang === "en") {
    return VOICE_DESC_EN[voiceId.toLowerCase()] || serverDesc || "";
  }
  return serverDesc || VOICE_DESC_EN[voiceId.toLowerCase()] || "";
}
