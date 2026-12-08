import "./styles.css";
import { AudioEngine } from "./audio-engine";
import { sanitizeSubtitleText } from "./sanitize";
import {
  getVoiceDesc,
  loadUiLang,
  saveUiLang,
  t,
  type I18nKey,
  type UiLang,
} from "./i18n";

// -----------------------------------------------------------------------------
// Types matching xAI-only @liora/core & @liora/server contracts
// -----------------------------------------------------------------------------
type VoiceState = "connecting" | "listening" | "thinking" | "speaking" | "closed" | "error";
type UiState = "idle" | "connecting" | "listening" | "thinking" | "speaking" | "disconnected" | "error";
type BargeInMode = "standard" | "headset" | "server_only";
type DrawerTab = "connect" | "persona" | "memory";

interface VoiceInfo {
  id: string;
  name: string;
  description?: string;
  recommended?: boolean;
}

interface XaiConfigView {
  configured: boolean;
  keyHint: string | null;
  voice: string;
  model: string;
  speed: number;
  screenIntervalSec: number;
  hasAvatar?: boolean;
  avatarUrl?: string | null;
  voices: VoiceInfo[];
}

interface PersonaView {
  content: string;
  isCustom: boolean;
  defaultContent?: string;
}

interface MemorySummaryItem {
  id: number;
  text: string;
  createdAt: string;
}

interface MemorySnapshot {
  profile: Record<string, string>;
  summaries: MemorySummaryItem[];
  pendingTurns: number;
}

type ServerWsMessage =
  | {
      type: "session.ready";
      provider?: string;
      voice: string;
      inputSampleRate: number;
      outputSampleRate: number;
    }
  | { type: "audio.out"; audio: string }
  | { type: "transcript"; who: "user" | "assistant"; text: string; final: boolean }
  | { type: "state"; state: VoiceState; detail?: string }
  | { type: "screen.ack"; summary: string; mode?: "ocr" | "vision" }
  | { type: "screen.request_capture" }
  | { type: "error"; code: string; message: string };

interface CaptureResult {
  ok: boolean;
  dataUrl?: string;
  hash?: string;
  activeWindowTitle?: string;
  ocrText?: string;
  ocrMs?: number;
  error?: string;
}

interface DockStatePayload {
  dockedSide: "left" | "right" | null;
  hidden: boolean;
}

declare global {
  interface Window {
    lioraDesktop?: {
      isDesktop?: boolean;
      platform?: string;
      minimize?: () => Promise<void> | void;
      close?: () => Promise<void> | void;
      setFloatingMode?: (enabled: boolean) => Promise<{ floating: boolean }>;
      captureScreenFrame?: () => Promise<CaptureResult>;
      onDockState?: (cb: (dock: DockStatePayload) => void) => () => void;
      startOrbDrag?: () => Promise<{ x: number; y: number }> | void;
      moveOrbBy?: (dx: number, dy: number) => void;
      endOrbDrag?: () => Promise<void> | void;
    };
  }
}

// -----------------------------------------------------------------------------
// Constants (NEVER store API keys in localStorage or sessionStorage!)
// -----------------------------------------------------------------------------
const STORAGE_SUBTITLES = "liora_xai_subtitles";
const STORAGE_BARGE_MODE = "liora_xai_barge_mode";
const RECONNECT_DELAYS_MS = [1500, 3000, 6000, 12000];
const SUBTITLE_NEAR_BOTTOM_PX = 28;
const BAR_COUNT = 22;

const BARGE_PRESETS: Record<
  BargeInMode,
  { rmsThreshold: number; sustainedMs: number; localEnabled: boolean; descKey: I18nKey }
> = {
  standard: {
    rmsThreshold: 0.065,
    sustainedMs: 130,
    localEnabled: true,
    descKey: "bargeDescStandard",
  },
  headset: {
    rmsThreshold: 0.032,
    sustainedMs: 0,
    localEnabled: true,
    descKey: "bargeDescHeadset",
  },
  server_only: {
    rmsThreshold: 1,
    sustainedMs: 0,
    localEnabled: false,
    descKey: "bargeDescServerOnly",
  },
};

// -----------------------------------------------------------------------------
// Desktop Detection
// -----------------------------------------------------------------------------
const isDesktop = Boolean(window.lioraDesktop?.isDesktop);
if (isDesktop) {
  document.documentElement.classList.add("is-desktop");
}

// -----------------------------------------------------------------------------
// DOM References
// -----------------------------------------------------------------------------
const bodyEl = document.body;
const alertBannerEl = document.getElementById("alert-banner") as HTMLDivElement;
const alertTextEl = document.getElementById("alert-text") as HTMLSpanElement;
const screenBtn = document.getElementById("screen-btn") as HTMLButtonElement;
const floatBtn = document.getElementById("float-btn") as HTMLButtonElement;
const settingsBtn = document.getElementById("settings-btn") as HTMLButtonElement;
const winMinBtn = document.getElementById("win-min-btn") as HTMLButtonElement;
const winCloseBtn = document.getElementById("win-close-btn") as HTMLButtonElement;

const statusTextEl = document.getElementById("status-text") as HTMLSpanElement;
const askScreenBtn = document.getElementById("ask-screen-btn") as HTMLButtonElement;
const askScreenLabel = document.getElementById("ask-screen-label") as HTMLSpanElement;
const orbCanvas = document.getElementById("orb-canvas") as HTMLCanvasElement;
const orbCtx = orbCanvas.getContext("2d")!;
const mainAvatarImg = document.getElementById("main-avatar-img") as HTMLImageElement;
const barsWrapEl = document.getElementById("bars-wrap") as HTMLDivElement;
const barsCanvas = document.getElementById("bars-canvas") as HTMLCanvasElement;
const barsCtx = barsCanvas.getContext("2d")!;
const subtitleAreaEl = document.getElementById("subtitle-area") as HTMLElement;
const subtitleScrollEl = document.getElementById("subtitle-scroll") as HTMLDivElement;
const callBtn = document.getElementById("call-btn") as HTMLButtonElement;
const callLabelEl = document.getElementById("call-label") as HTMLSpanElement;
const subtitleBtn = document.getElementById("subtitle-btn") as HTMLButtonElement;

// Floating orb DOM
const floatingShell = document.getElementById("floating-shell") as HTMLDivElement;
const floatingOrbCanvas = document.getElementById("floating-orb-canvas") as HTMLCanvasElement;
const floatingOrbCtx = floatingOrbCanvas.getContext("2d")!;
const floatingAvatarImg = document.getElementById("floating-avatar-img") as HTMLImageElement;
const floatingExpandBtn = document.getElementById("floating-expand-btn") as HTMLButtonElement;
const floatingScreenBtn = document.getElementById("floating-screen-btn") as HTMLButtonElement;

// Settings drawer DOM
const drawerBackdrop = document.getElementById("drawer-backdrop") as HTMLDivElement;
const drawerCloseBtn = document.getElementById("drawer-close-btn") as HTMLButtonElement;
const drawerHintEl = document.getElementById("drawer-hint") as HTMLDivElement;
const tabButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-tab]"));
const tabPanels: Record<DrawerTab, HTMLElement> = {
  connect: document.getElementById("tab-connect") as HTMLElement,
  persona: document.getElementById("tab-persona") as HTMLElement,
  memory: document.getElementById("tab-memory") as HTMLElement,
};
const langButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-ui-lang]"));

// Tab 1: xAI Connect & Voices
const xaiStatusBadge = document.getElementById("xai-status-badge") as HTMLSpanElement;
const xaiKeyInput = document.getElementById("xai-key-input") as HTMLInputElement;
const xaiSaveBtn = document.getElementById("xai-save-btn") as HTMLButtonElement;
const xaiClearBtn = document.getElementById("xai-clear-btn") as HTMLButtonElement;
const xaiFeedbackEl = document.getElementById("xai-feedback") as HTMLDivElement;
const voiceActiveLabel = document.getElementById("voice-active-label") as HTMLSpanElement;
const voiceGridEl = document.getElementById("voice-grid") as HTMLDivElement;
const customVoiceInput = document.getElementById("custom-voice-input") as HTMLInputElement;
const customVoiceBtn = document.getElementById("custom-voice-btn") as HTMLButtonElement;
const bargeDescEl = document.getElementById("barge-in-desc") as HTMLParagraphElement;
const bargeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-barge-mode]"));
const screenIntervalButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>("[data-screen-interval]")
);

// Tab 2: Custom Avatar & Persona
const avatarStatusBadge = document.getElementById("avatar-status-badge") as HTMLSpanElement;
const avatarPreviewImg = document.getElementById("avatar-preview-img") as HTMLImageElement;
const avatarPreviewOrb = document.getElementById("avatar-preview-orb") as HTMLSpanElement;
const avatarFileInput = document.getElementById("avatar-file-input") as HTMLInputElement;
const avatarUploadBtn = document.getElementById("avatar-upload-btn") as HTMLButtonElement;
const avatarResetBtn = document.getElementById("avatar-reset-btn") as HTMLButtonElement;
const avatarFeedbackEl = document.getElementById("avatar-feedback") as HTMLDivElement;

const personaBadge = document.getElementById("persona-badge") as HTMLSpanElement;
const personaEditor = document.getElementById("persona-editor") as HTMLTextAreaElement;
const personaSaveBtn = document.getElementById("persona-save-btn") as HTMLButtonElement;
const personaResetBtn = document.getElementById("persona-reset-btn") as HTMLButtonElement;
const personaFeedbackEl = document.getElementById("persona-feedback") as HTMLDivElement;

// Tab 3: Memory
const memoryPendingCount = document.getElementById("memory-pending-count") as HTMLElement;
const memoryProfileList = document.getElementById("memory-profile-list") as HTMLDivElement;
const profileKeyInput = document.getElementById("profile-key-input") as HTMLInputElement;
const profileValInput = document.getElementById("profile-val-input") as HTMLInputElement;
const profileAddBtn = document.getElementById("profile-add-btn") as HTMLButtonElement;
const memorySummaryList = document.getElementById("memory-summary-list") as HTMLDivElement;
const memoryCompressBtn = document.getElementById("memory-compress-btn") as HTMLButtonElement;
const memoryClearBtn = document.getElementById("memory-clear-btn") as HTMLButtonElement;
const memoryFeedbackEl = document.getElementById("memory-feedback") as HTMLDivElement;

// -----------------------------------------------------------------------------
// Application State
// -----------------------------------------------------------------------------
const state = {
  lang: loadUiLang() as UiLang,
  callActive: false,
  uiState: "idle" as UiState,
  fatalError: false,
  isFloating: false,

  ws: null as WebSocket | null,
  isSpeakingServer: false,

  // xAI config & cached views (never holds raw API key)
  xaiConfig: null as XaiConfigView | null,
  personaIsCustom: false,
  lastMemorySnapshot: null as MemorySnapshot | null,
  activeTab: "connect" as DrawerTab,

  // Screen-sharing companion
  screenShareEnabled: false,
  screenTimer: null as number | null,
  screenInFlight: false,
  lastScreenHash: "",
  lastSpeechCaptureAt: 0,

  // UI preferences (non-secret)
  showSubtitles: loadBool(STORAGE_SUBTITLES, false),
  bargeMode: loadBargeMode(),
  confirmClearMemory: false,

  // Audio visualization & barge-in
  smoothedOut: 0,
  smoothedIn: 0,
  barHeights: new Float32Array(BAR_COUNT),
  phase: 0,
  localSpeechStartAt: 0,
  lastInterruptAt: 0,

  // Subtitles
  assistantBuffer: "",
  activeAssistantRow: null as HTMLDivElement | null,
  activeAssistantBody: null as HTMLSpanElement | null,

  // Reconnect
  reconnectAttempt: 0,
  reconnectTimer: null as number | null,
  countdownTimer: null as number | null,
  reconnectSecondsLeft: 0,
};

function tr(key: I18nKey, params?: Record<string, string | number>): string {
  return t(key, state.lang, params);
}

function loadBool(key: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : raw === "true";
  } catch {
    return fallback;
  }
}

function saveBool(key: string, val: boolean): void {
  try {
    localStorage.setItem(key, val ? "true" : "false");
  } catch {
    // Ignore
  }
}

function loadBargeMode(): BargeInMode {
  try {
    const raw = localStorage.getItem(STORAGE_BARGE_MODE);
    if (raw === "standard" || raw === "headset" || raw === "server_only") return raw;
  } catch {
    // Ignore
  }
  return "standard";
}

function saveBargeMode(mode: BargeInMode): void {
  try {
    localStorage.setItem(STORAGE_BARGE_MODE, mode);
  } catch {
    // Ignore
  }
}

// -----------------------------------------------------------------------------
// Instant Zero-Reload i18n Application
// -----------------------------------------------------------------------------
function applyLanguage(lang: UiLang): void {
  state.lang = lang;
  saveUiLang(lang);
  document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";

  for (const btn of langButtons) {
    const selected = btn.dataset.uiLang === lang;
    btn.classList.toggle("is-selected", selected);
    btn.setAttribute("aria-checked", selected ? "true" : "false");
  }

  for (const el of document.querySelectorAll<HTMLElement>("[data-i18n]")) {
    const key = el.dataset.i18n as I18nKey | undefined;
    if (key) el.textContent = tr(key);
  }

  for (const el of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    "[data-i18n-placeholder]"
  )) {
    const key = el.dataset.i18nPlaceholder as I18nKey | undefined;
    if (key) el.placeholder = tr(key);
  }

  for (const el of document.querySelectorAll<HTMLElement>("[data-i18n-title]")) {
    const key = el.dataset.i18nTitle as I18nKey | undefined;
    if (key) {
      const label = tr(key);
      el.title = label;
      el.setAttribute("aria-label", label);
    }
  }

  // Refresh dynamic UI text immediately
  setUiState(state.uiState);
  applyBargeModeUI();
  if (state.xaiConfig) renderXaiConfig();
  personaBadge.textContent = state.personaIsCustom ? tr("badgeCustom") : tr("badgeDefault");
  if (state.lastMemorySnapshot) renderMemory(state.lastMemorySnapshot);
  if (!state.confirmClearMemory) {
    memoryClearBtn.textContent = tr("btnClearMemory");
  }
}

// -----------------------------------------------------------------------------
// Audio Engine (40ms full-duplex capture, 25ms-lead playback, instant barge-in)
// -----------------------------------------------------------------------------
const audioEngine = new AudioEngine({
  onMicChunk: ({ base64, rms }) => {
    const preset = BARGE_PRESETS[state.bargeMode];
    if ((audioEngine.isPlaying || state.isSpeakingServer) && preset.localEnabled) {
      if (rms >= preset.rmsThreshold) {
        const now = performance.now();
        if (state.localSpeechStartAt === 0) state.localSpeechStartAt = now;
        if (preset.sustainedMs === 0 || now - state.localSpeechStartAt >= preset.sustainedMs) {
          state.localSpeechStartAt = 0;
          triggerBargeIn();
        }
      } else {
        state.localSpeechStartAt = 0;
      }
    } else {
      state.localSpeechStartAt = 0;
      if (state.screenShareEnabled && rms >= 0.045) {
        maybeCaptureOnSpeechOnset();
      }
    }

    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      sendWs({ type: "audio.in", audio: base64 });
    }
  },
  onPlaybackDrained: () => {
    if (state.callActive && !state.isSpeakingServer && state.ws?.readyState === WebSocket.OPEN) {
      setUiState("listening");
    }
  },
});

function triggerBargeIn(): void {
  const now = Date.now();
  const shouldNotify = state.isSpeakingServer;
  audioEngine.flushPlayback();
  state.isSpeakingServer = false;

  if (
    shouldNotify &&
    now - state.lastInterruptAt > 220 &&
    state.ws &&
    state.ws.readyState === WebSocket.OPEN
  ) {
    state.lastInterruptAt = now;
    sendWs({ type: "interrupt" });
  }

  if (state.callActive && state.ws?.readyState === WebSocket.OPEN) {
    setUiState("listening");
    if (state.screenShareEnabled) {
      maybeCaptureOnSpeechOnset();
    }
  }
}

// -----------------------------------------------------------------------------
// UI State, Floating Mode & Screen-Share Companion Loop
// -----------------------------------------------------------------------------
function setUiState(next: UiState, customText?: string): void {
  state.uiState = next;
  bodyEl.dataset.state = next;

  const isAlert = next === "disconnected" || next === "error";
  alertBannerEl.hidden = !isAlert;
  if (isAlert) {
    alertTextEl.textContent = customText || tr("alertDefault");
  }

  if (customText) {
    statusTextEl.textContent = customText;
  } else {
    switch (next) {
      case "idle":
        statusTextEl.textContent = tr("statusIdle");
        break;
      case "connecting":
        statusTextEl.textContent = tr("statusConnecting");
        break;
      case "listening":
        statusTextEl.textContent = state.screenShareEnabled
          ? tr("statusListeningScreen")
          : tr("statusListening");
        break;
      case "thinking":
        statusTextEl.textContent = tr("statusThinking");
        break;
      case "speaking":
        statusTextEl.textContent = tr("statusSpeaking");
        break;
      case "disconnected":
      case "error":
        statusTextEl.textContent = tr("statusDisconnected");
        break;
    }
  }

  callBtn.classList.toggle("is-active", state.callActive);
  callBtn.setAttribute("aria-pressed", state.callActive ? "true" : "false");
  const callTxt = state.callActive ? tr("endCall") : tr("startTalk");
  callBtn.setAttribute("aria-label", callTxt);
  callLabelEl.textContent = callTxt;
  updateScreenShareUI();
}

function updateScreenShareUI(): void {
  const on = state.screenShareEnabled;
  screenBtn.classList.toggle("is-active", on);
  screenBtn.setAttribute("aria-pressed", on ? "true" : "false");
  floatingScreenBtn.classList.toggle("is-active", on);
  floatingScreenBtn.setAttribute("aria-pressed", on ? "true" : "false");

  const showAskPill =
    on && state.callActive && state.ws !== null && state.ws.readyState === WebSocket.OPEN;
  askScreenBtn.hidden = !showAskPill;

  if (state.uiState === "listening") {
    statusTextEl.textContent = on ? tr("statusListeningScreen") : tr("statusListening");
  }
}

function stopScreenLoop(): void {
  if (state.screenTimer !== null) {
    window.clearInterval(state.screenTimer);
    state.screenTimer = null;
  }
}

function syncScreenLoop(): void {
  stopScreenLoop();
  if (!state.screenShareEnabled || !state.callActive || state.ws?.readyState !== WebSocket.OPEN) {
    return;
  }
  const intervalSec = state.xaiConfig?.screenIntervalSec ?? 1;
  if (intervalSec <= 0) return;

  void captureAndSendScreenFrame(false);
  state.screenTimer = window.setInterval(() => {
    void captureAndSendScreenFrame(false);
  }, intervalSec * 1000);
}

function maybeCaptureOnSpeechOnset(): void {
  if (!state.screenShareEnabled || !state.callActive || state.ws?.readyState !== WebSocket.OPEN) {
    return;
  }
  const intervalSec = state.xaiConfig?.screenIntervalSec ?? 1;
  if (intervalSec <= 0) return;
  const now = performance.now();
  if (now - state.lastSpeechCaptureAt < 1500) return;
  state.lastSpeechCaptureAt = now;
  void captureAndSendScreenFrame(false);
}

async function captureAndSendScreenFrame(askNow: boolean): Promise<void> {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;
  if (state.screenInFlight && !askNow) return;

  if (!window.lioraDesktop?.captureScreenFrame) {
    if (askNow) {
      askScreenLabel.textContent = tr("screenDesktopOnly");
      window.setTimeout(() => {
        askScreenLabel.textContent = tr("askScreen");
      }, 2200);
    }
    return;
  }

  state.screenInFlight = true;
  if (askNow) {
    askScreenBtn.disabled = true;
    askScreenLabel.textContent = tr("lookingAtScreen");
  }

  try {
    const res = await window.lioraDesktop.captureScreenFrame();
    if (!res?.ok || !res.dataUrl) return;

    if (!askNow && res.hash && res.hash === state.lastScreenHash) {
      return;
    }

    if (res.hash) state.lastScreenHash = res.hash;
    sendWs({
      type: "screen.frame",
      imageDataUrl: res.dataUrl,
      askNow,
      activeWindowTitle: res.activeWindowTitle,
      ocrText: res.ocrText,
    });
  } finally {
    state.screenInFlight = false;
    if (askNow) {
      askScreenBtn.disabled = false;
      askScreenLabel.textContent = tr("askScreen");
    }
  }
}

function toggleScreenShare(): void {
  state.screenShareEnabled = !state.screenShareEnabled;
  if (!state.screenShareEnabled) {
    state.lastScreenHash = "";
  }
  updateScreenShareUI();
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    sendWs({ type: "screen.mode", enabled: state.screenShareEnabled });
  }
  syncScreenLoop();
}

async function setFloatingMode(enabled: boolean): Promise<void> {
  if (enabled) closeDrawer();
  state.isFloating = enabled;
  document.documentElement.classList.toggle("is-floating", enabled);
  if (!enabled) {
    document.documentElement.classList.remove("dock-left", "dock-right", "dock-hidden");
  }
  if (window.lioraDesktop?.setFloatingMode) {
    try {
      await window.lioraDesktop.setFloatingMode(enabled);
    } catch {
      // Fallback gracefully
    }
  }
}

function applyAvatarUI(hasAvatar: boolean, avatarUrl: string | null): void {
  const active = Boolean(hasAvatar && avatarUrl);
  document.documentElement.classList.toggle("has-custom-avatar", active);

  if (active && avatarUrl) {
    mainAvatarImg.src = avatarUrl;
    floatingAvatarImg.src = avatarUrl;
    avatarPreviewImg.src = avatarUrl;
    avatarPreviewImg.hidden = false;
    avatarPreviewOrb.hidden = true;
    avatarStatusBadge.textContent = tr("avatarCustomBadge");
    avatarStatusBadge.classList.add("is-ok");
    avatarResetBtn.hidden = false;
  } else {
    mainAvatarImg.removeAttribute("src");
    floatingAvatarImg.removeAttribute("src");
    avatarPreviewImg.removeAttribute("src");
    avatarPreviewImg.hidden = true;
    avatarPreviewOrb.hidden = false;
    avatarStatusBadge.textContent = tr("avatarOrbBadge");
    avatarStatusBadge.classList.remove("is-ok");
    avatarResetBtn.hidden = true;
  }
}

function uploadCustomAvatar(file: File): void {
  if (!file.type.startsWith("image/")) {
    setFeedback(avatarFeedbackEl, tr("errInvalidImage"), true);
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    setFeedback(avatarFeedbackEl, tr("errImageTooLarge"), true);
    return;
  }

  avatarUploadBtn.disabled = true;
  avatarUploadBtn.textContent = tr("btnUploading");
  setFeedback(avatarFeedbackEl, "", false);

  const reader = new FileReader();
  reader.onerror = () => {
    avatarUploadBtn.disabled = false;
    avatarUploadBtn.textContent = tr("btnUploadImage");
    setFeedback(avatarFeedbackEl, tr("errImageRead"), true);
  };
  reader.onload = async () => {
    const imageDataUrl = typeof reader.result === "string" ? reader.result : "";
    try {
      const resp = await fetch("/api/avatar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageDataUrl }),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        hasAvatar?: boolean;
        avatarUrl?: string;
        message?: string;
        error?: string;
      };
      if (!resp.ok) {
        setFeedback(avatarFeedbackEl, data.message || data.error || tr("errUploadFailed"), true);
        return;
      }
      applyAvatarUI(Boolean(data.hasAvatar), data.avatarUrl || null);
      setFeedback(avatarFeedbackEl, tr("okAvatarUpdated"), false);
    } catch {
      setFeedback(avatarFeedbackEl, tr("errServerUnreachable"), true);
    } finally {
      avatarFileInput.value = "";
      avatarUploadBtn.disabled = false;
      avatarUploadBtn.textContent = tr("btnUploadImage");
    }
  };
  reader.readAsDataURL(file);
}

async function resetCustomAvatar(): Promise<void> {
  avatarResetBtn.disabled = true;
  try {
    const resp = await fetch("/api/avatar", { method: "DELETE" });
    if (resp.ok) {
      applyAvatarUI(false, null);
      setFeedback(avatarFeedbackEl, tr("okAvatarReset"), false);
    }
  } finally {
    avatarResetBtn.disabled = false;
  }
}

// -----------------------------------------------------------------------------
// Scrollable Dual-Speaker Subtitles (Prosody-Tag Sanitized)
// -----------------------------------------------------------------------------
function applySubtitleToggle(): void {
  subtitleAreaEl.classList.toggle("is-hidden", !state.showSubtitles);
  subtitleBtn.classList.toggle("is-active", state.showSubtitles);
  subtitleBtn.setAttribute("aria-pressed", state.showSubtitles ? "true" : "false");
}

function isNearBottom(): boolean {
  return (
    subtitleScrollEl.scrollHeight -
      subtitleScrollEl.scrollTop -
      subtitleScrollEl.clientHeight <=
    SUBTITLE_NEAR_BOTTOM_PX
  );
}

function createTurnRow(who: "user" | "assistant", text: string): {
  row: HTMLDivElement;
  body: HTMLSpanElement;
} {
  const row = document.createElement("div");
  row.className = `subtitle-turn ${who === "user" ? "is-user" : "is-assistant"}`;

  const speaker = document.createElement("span");
  speaker.className = "subtitle-speaker";
  speaker.textContent = who === "user" ? tr("speakerUser") : "Liora";

  const body = document.createElement("span");
  body.className = "subtitle-body";
  body.textContent = text;

  row.append(speaker, body);
  return { row, body };
}

function handleTranscript(who: "user" | "assistant", text: string, isFinal: boolean): void {
  const sticky = isNearBottom();

  if (who === "user") {
    const cleaned = sanitizeSubtitleText(text);
    if (!cleaned) return;
    const { row } = createTurnRow("user", cleaned);
    subtitleScrollEl.appendChild(row);
    subtitleAreaEl.classList.remove("is-empty");
    if (sticky) subtitleScrollEl.scrollTop = subtitleScrollEl.scrollHeight;
    return;
  }

  if (isFinal) {
    const cleaned = sanitizeSubtitleText(text || state.assistantBuffer);
    if (!cleaned) {
      if (state.activeAssistantRow) {
        state.activeAssistantRow.remove();
        state.activeAssistantRow = null;
        state.activeAssistantBody = null;
        subtitleAreaEl.classList.toggle("is-empty", subtitleScrollEl.childElementCount === 0);
      }
      state.assistantBuffer = "";
      return;
    }
    if (!state.activeAssistantRow) {
      const { row } = createTurnRow("assistant", cleaned);
      subtitleScrollEl.appendChild(row);
    } else if (state.activeAssistantBody) {
      state.activeAssistantBody.textContent = cleaned;
    }
    state.activeAssistantRow = null;
    state.activeAssistantBody = null;
    state.assistantBuffer = "";
    subtitleAreaEl.classList.remove("is-empty");
    if (sticky) subtitleScrollEl.scrollTop = subtitleScrollEl.scrollHeight;
  } else {
    state.assistantBuffer += text;
    const cleaned = sanitizeSubtitleText(state.assistantBuffer);
    if (!cleaned) return;
    if (!state.activeAssistantRow) {
      const { row, body } = createTurnRow("assistant", cleaned);
      state.activeAssistantRow = row;
      state.activeAssistantBody = body;
      subtitleScrollEl.appendChild(row);
    } else if (state.activeAssistantBody) {
      state.activeAssistantBody.textContent = cleaned;
    }
    subtitleAreaEl.classList.remove("is-empty");
    if (sticky) subtitleScrollEl.scrollTop = subtitleScrollEl.scrollHeight;
  }
}

function clearSubtitles(): void {
  subtitleScrollEl.innerHTML = "";
  state.assistantBuffer = "";
  state.activeAssistantRow = null;
  state.activeAssistantBody = null;
  subtitleAreaEl.classList.add("is-empty");
}

// -----------------------------------------------------------------------------
// WebSocket Client + Exponential-Backoff Auto-Reconnect
// -----------------------------------------------------------------------------
function getWsUrl(): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/ws`;
}

function sendWs(payload: Record<string, unknown>): void {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    try {
      state.ws.send(JSON.stringify(payload));
    } catch {
      // onclose handles reconnect
    }
  }
}

function clearReconnectTimers(): void {
  if (state.reconnectTimer !== null) {
    window.clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }
  if (state.countdownTimer !== null) {
    window.clearInterval(state.countdownTimer);
    state.countdownTimer = null;
  }
  state.reconnectSecondsLeft = 0;
}

function scheduleReconnect(): void {
  clearReconnectTimers();
  if (!state.callActive || state.fatalError) return;

  const idx = Math.min(state.reconnectAttempt, RECONNECT_DELAYS_MS.length - 1);
  const delayMs = RECONNECT_DELAYS_MS[idx];
  state.reconnectAttempt += 1;
  state.reconnectSecondsLeft = Math.ceil(delayMs / 1000);

  setUiState("disconnected", tr("statusReconnectIn", { s: state.reconnectSecondsLeft }));

  state.countdownTimer = window.setInterval(() => {
    if (!state.callActive) {
      clearReconnectTimers();
      return;
    }
    state.reconnectSecondsLeft = Math.max(0, state.reconnectSecondsLeft - 1);
    if (state.reconnectSecondsLeft > 0) {
      setUiState("disconnected", tr("statusReconnectIn", { s: state.reconnectSecondsLeft }));
    } else {
      setUiState("connecting", tr("statusReconnecting"));
    }
  }, 1000);

  state.reconnectTimer = window.setTimeout(() => {
    clearReconnectTimers();
    if (state.callActive && !state.fatalError) {
      connectWs();
    }
  }, delayMs);
}

function connectWs(): void {
  if (!state.callActive) return;

  clearReconnectTimers();
  stopScreenLoop();
  if (state.ws) {
    const old = state.ws;
    state.ws = null;
    old.onopen = null;
    old.onmessage = null;
    old.onerror = null;
    old.onclose = null;
    try {
      old.close();
    } catch {
      // Ignore
    }
  }

  setUiState("connecting");

  let ws: WebSocket;
  try {
    ws = new WebSocket(getWsUrl());
  } catch {
    scheduleReconnect();
    return;
  }
  state.ws = ws;

  ws.onopen = () => {
    if (!state.callActive || state.ws !== ws) {
      ws.close();
      return;
    }
    state.reconnectAttempt = 0;
    state.fatalError = false;
  };

  ws.onmessage = (event: MessageEvent) => {
    if (state.ws !== ws || typeof event.data !== "string") return;
    let msg: ServerWsMessage;
    try {
      msg = JSON.parse(event.data) as ServerWsMessage;
    } catch {
      return;
    }
    handleServerMessage(msg);
  };

  ws.onerror = () => {
    // onclose follows immediately
  };

  ws.onclose = () => {
    if (state.ws !== ws) return;
    state.ws = null;
    state.isSpeakingServer = false;
    stopScreenLoop();
    audioEngine.flushPlayback();
    updateScreenShareUI();

    if (state.callActive && !state.fatalError) {
      scheduleReconnect();
    }
  };
}

function handleServerMessage(msg: ServerWsMessage): void {
  switch (msg.type) {
    case "session.ready":
      audioEngine.setSampleRates(msg.inputSampleRate, msg.outputSampleRate);
      setUiState("listening");
      if (state.screenShareEnabled) {
        sendWs({ type: "screen.mode", enabled: true });
        syncScreenLoop();
      }
      break;

    case "audio.out":
      state.isSpeakingServer = true;
      if (state.callActive && state.uiState !== "speaking") {
        setUiState("speaking");
      }
      audioEngine.enqueueBase64Pcm16(msg.audio);
      break;

    case "transcript":
      handleTranscript(msg.who, msg.text, msg.final);
      break;

    case "screen.ack":
      askScreenBtn.disabled = false;
      askScreenLabel.textContent =
        msg.mode === "ocr" ? tr("screenAckOcr") : tr("screenAckVision");
      if (state.uiState === "listening" && state.screenShareEnabled) {
        statusTextEl.textContent = tr("statusListeningScreen");
      }
      window.setTimeout(() => {
        if (!askScreenBtn.disabled) {
          askScreenLabel.textContent = tr("askScreen");
        }
      }, 1800);
      break;

    case "screen.request_capture":
      if (state.screenShareEnabled && state.callActive) {
        void captureAndSendScreenFrame(true);
      }
      break;

    case "state":
      if (msg.state === "speaking") {
        state.isSpeakingServer = true;
        setUiState("speaking");
      } else if (msg.state === "listening") {
        state.isSpeakingServer = false;
        if (!audioEngine.isPlaying) setUiState("listening");
      } else if (msg.state === "thinking") {
        setUiState("thinking");
      } else if (msg.state === "connecting") {
        setUiState("connecting");
      } else if (msg.state === "error") {
        setUiState("error", msg.detail || tr("statusDisconnected"));
      }
      break;

    case "error": {
      const lower = (msg.message || "").toLowerCase();
      if (
        msg.code === "response_cancel_not_active" ||
        lower.includes("no active response")
      ) {
        break;
      }
      if (msg.code === "missing_api_key" || msg.code === "unauthorized") {
        state.fatalError = true;
        stopCall({ keepError: false });
        if (state.isFloating) void setFloatingMode(false);
        openDrawer("connect", msg.message || tr("hintConfigureKey"));
        break;
      }
      setUiState("error", msg.message || tr("statusDisconnected"));
      break;
    }
  }
}

// -----------------------------------------------------------------------------
// Call Lifecycle
// -----------------------------------------------------------------------------
async function startCall(): Promise<void> {
  if (state.callActive) return;

  if (!state.xaiConfig) {
    await loadXaiConfig();
  }
  if (state.xaiConfig && !state.xaiConfig.configured) {
    if (state.isFloating) await setFloatingMode(false);
    openDrawer("connect", tr("hintConfigureKey"));
    return;
  }

  state.callActive = true;
  state.fatalError = false;
  state.reconnectAttempt = 0;
  setUiState("connecting");

  try {
    await audioEngine.start();
  } catch {
    state.callActive = false;
    setUiState("error", tr("micDenied"));
    return;
  }

  if (!state.callActive) {
    audioEngine.stopAll();
    return;
  }

  connectWs();
}

function stopCall({ keepError = false } = {}): void {
  state.callActive = false;
  state.isSpeakingServer = false;
  clearReconnectTimers();
  stopScreenLoop();

  if (state.ws) {
    const ws = state.ws;
    state.ws = null;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    try {
      ws.close(1000, "user_hangup");
    } catch {
      // Ignore
    }
  }

  audioEngine.stopAll();

  if (!keepError) {
    setUiState("idle");
    clearSubtitles();
  }
}

function toggleCall(): void {
  if (state.callActive) stopCall();
  else void startCall();
}

// -----------------------------------------------------------------------------
// Settings Drawer — Tab 1: xAI Connect, All Voices, Barge-In & Screen Interval
// -----------------------------------------------------------------------------
async function loadXaiConfig(): Promise<void> {
  try {
    const resp = await fetch("/api/xai/config", { cache: "no-store" });
    if (!resp.ok) throw new Error("config_fetch_failed");
    state.xaiConfig = (await resp.json()) as XaiConfigView;
    renderXaiConfig();
  } catch {
    setFeedback(xaiFeedbackEl, tr("errServerUnreachable"), true);
  }
}

function renderXaiConfig(): void {
  const cfg = state.xaiConfig;
  if (!cfg) return;

  xaiStatusBadge.classList.toggle("is-ok", cfg.configured);
  xaiStatusBadge.textContent = cfg.configured
    ? cfg.keyHint
      ? tr("statusConnectedHint", { hint: cfg.keyHint })
      : tr("statusConnected")
    : tr("statusNotConfigured");
  xaiClearBtn.hidden = !cfg.configured;
  xaiKeyInput.placeholder = cfg.configured
    ? tr("xaiKeyPlaceholderUpdate")
    : tr("xaiKeyPlaceholder");

  voiceActiveLabel.textContent = cfg.voice || "liora";
  voiceGridEl.innerHTML = "";

  for (const v of cfg.voices || []) {
    const chip = document.createElement("button");
    chip.type = "button";
    const selected = cfg.voice === v.id;
    chip.className = `voice-chip${selected ? " is-selected" : ""}`;

    const top = document.createElement("div");
    top.className = "voice-chip-top";
    top.innerHTML = v.recommended
      ? `<span>${escapeHtml(v.name || v.id)}</span><span class="voice-rec-tag">${escapeHtml(tr("badgeRecommended"))}</span>`
      : `<span>${escapeHtml(v.name || v.id)}</span>`;

    chip.appendChild(top);

    const descText = getVoiceDesc(v.id, v.description, state.lang);
    if (descText) {
      const desc = document.createElement("span");
      desc.className = "voice-chip-desc";
      desc.textContent = descText;
      chip.appendChild(desc);
    }

    chip.addEventListener("click", () => {
      if (cfg.voice === v.id) return;
      void saveXaiVoice(v.id);
    });
    voiceGridEl.appendChild(chip);
  }

  for (const btn of screenIntervalButtons) {
    const val = Number(btn.dataset.screenInterval);
    btn.classList.toggle("is-selected", val === cfg.screenIntervalSec);
  }

  applyAvatarUI(Boolean(cfg.hasAvatar), cfg.avatarUrl ?? null);
}

async function saveXaiApiKey(): Promise<void> {
  const apiKey = xaiKeyInput.value.trim();
  if (!apiKey) {
    setFeedback(xaiFeedbackEl, tr("errEnterApiKey"), true);
    xaiKeyInput.focus();
    return;
  }

  xaiSaveBtn.disabled = true;
  xaiSaveBtn.textContent = tr("btnValidating");
  setFeedback(xaiFeedbackEl, "", false);

  try {
    const resp = await fetch("/api/xai/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apiKey }),
    });
    const data = (await resp.json().catch(() => ({}))) as Partial<XaiConfigView> & {
      message?: string;
      error?: string;
    };

    if (!resp.ok) {
      setFeedback(
        xaiFeedbackEl,
        data.message || data.error || tr("errValidateFailed", { code: resp.status }),
        true
      );
      return;
    }

    xaiKeyInput.value = "";
    drawerHintEl.hidden = true;
    await loadXaiConfig();
    setFeedback(xaiFeedbackEl, tr("okKeyConnected"), false);
    if (state.callActive) connectWs();
  } catch {
    setFeedback(xaiFeedbackEl, tr("errServerUnreachable"), true);
  } finally {
    xaiSaveBtn.disabled = false;
    xaiSaveBtn.textContent = tr("btnSaveConnect");
  }
}

async function clearXaiApiKey(): Promise<void> {
  xaiClearBtn.disabled = true;
  try {
    await fetch("/api/xai/config", { method: "DELETE" });
    await loadXaiConfig();
    setFeedback(xaiFeedbackEl, tr("okKeyCleared"), false);
  } finally {
    xaiClearBtn.disabled = false;
  }
}

async function saveXaiVoice(voice: string): Promise<void> {
  const trimmed = voice.trim();
  if (!trimmed) return;
  if (state.xaiConfig) {
    state.xaiConfig.voice = trimmed;
    renderXaiConfig();
  }
  try {
    const resp = await fetch("/api/xai/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ voice: trimmed }),
    });
    if (resp.ok) {
      await loadXaiConfig();
      if (state.callActive) connectWs();
    }
  } catch {
    // Ignore transient errors
  }
}

async function saveScreenInterval(intervalSec: number): Promise<void> {
  if (state.xaiConfig) {
    state.xaiConfig.screenIntervalSec = intervalSec;
    renderXaiConfig();
  }
  try {
    await fetch("/api/xai/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ screenIntervalSec: intervalSec }),
    });
    syncScreenLoop();
  } catch {
    // Ignore
  }
}

// -----------------------------------------------------------------------------
// Settings Drawer — Tab 2: Persona Editor
// -----------------------------------------------------------------------------
async function loadPersona(): Promise<void> {
  try {
    const resp = await fetch("/api/persona", { cache: "no-store" });
    if (!resp.ok) return;
    const data = (await resp.json()) as PersonaView;
    personaEditor.value = data.content || "";
    state.personaIsCustom = Boolean(data.isCustom);
    personaBadge.textContent = state.personaIsCustom ? tr("badgeCustom") : tr("badgeDefault");
    personaBadge.classList.toggle("is-ok", state.personaIsCustom);
  } catch {
    setFeedback(personaFeedbackEl, tr("errPersonaLoad"), true);
  }
}

async function savePersona(): Promise<void> {
  const content = personaEditor.value.trim();
  if (!content) {
    setFeedback(personaFeedbackEl, tr("errPersonaEmpty"), true);
    return;
  }
  personaSaveBtn.disabled = true;
  try {
    const resp = await fetch("/api/persona", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
    });
    if (!resp.ok) {
      setFeedback(personaFeedbackEl, tr("errSaveFailed"), true);
      return;
    }
    await loadPersona();
    setFeedback(personaFeedbackEl, tr("okPersonaSaved"), false);
    if (state.callActive) connectWs();
  } finally {
    personaSaveBtn.disabled = false;
  }
}

async function resetPersona(): Promise<void> {
  personaResetBtn.disabled = true;
  try {
    const resp = await fetch("/api/persona/reset", { method: "POST" });
    if (resp.ok) {
      await loadPersona();
      setFeedback(personaFeedbackEl, tr("okPersonaReset"), false);
      if (state.callActive) connectWs();
    }
  } finally {
    personaResetBtn.disabled = false;
  }
}

// -----------------------------------------------------------------------------
// Settings Drawer — Tab 3: Encrypted Local Memory
// -----------------------------------------------------------------------------
async function loadMemory(): Promise<void> {
  try {
    const resp = await fetch("/api/memory", { cache: "no-store" });
    if (!resp.ok) return;
    const data = (await resp.json()) as MemorySnapshot;
    state.lastMemorySnapshot = data;
    renderMemory(data);
  } catch {
    setFeedback(memoryFeedbackEl, tr("errMemoryLoad"), true);
  }
}

function renderMemory(data: MemorySnapshot): void {
  memoryPendingCount.textContent = String(data.pendingTurns ?? 0);

  const entries = Object.entries(data.profile || {});
  memoryProfileList.innerHTML = "";
  if (entries.length === 0) {
    memoryProfileList.innerHTML = `<div class="memory-empty">${escapeHtml(tr("profileEmpty"))}</div>`;
  } else {
    for (const [k, v] of entries) {
      const row = document.createElement("div");
      row.className = "memory-item";

      const main = document.createElement("div");
      main.className = "memory-item-main";
      main.innerHTML = `<span class="memory-key">${escapeHtml(k)}</span><span>${escapeHtml(v)}</span>`;

      const del = document.createElement("button");
      del.type = "button";
      del.className = "memory-del-btn";
      del.title = tr("deleteTitle");
      del.textContent = "×";
      del.addEventListener("click", async () => {
        await fetch(`/api/memory/profile/${encodeURIComponent(k)}`, { method: "DELETE" });
        await loadMemory();
      });

      row.append(main, del);
      memoryProfileList.appendChild(row);
    }
  }

  const summaries = data.summaries || [];
  memorySummaryList.innerHTML = "";
  if (summaries.length === 0) {
    memorySummaryList.innerHTML = `<div class="memory-empty">${escapeHtml(tr("summariesEmpty"))}</div>`;
  } else {
    for (const item of summaries) {
      const row = document.createElement("div");
      row.className = "memory-item";

      const main = document.createElement("div");
      main.className = "memory-item-main";
      main.innerHTML = `<span>${escapeHtml(item.text)}</span><span class="memory-time">${escapeHtml(formatShortTime(item.createdAt))}</span>`;

      const del = document.createElement("button");
      del.type = "button";
      del.className = "memory-del-btn";
      del.title = tr("deleteTitle");
      del.textContent = "×";
      del.addEventListener("click", async () => {
        await fetch(`/api/memory/summaries/${encodeURIComponent(String(item.id))}`, {
          method: "DELETE",
        });
        await loadMemory();
      });

      row.append(main, del);
      memorySummaryList.appendChild(row);
    }
  }
}

async function addProfileFact(): Promise<void> {
  const key = profileKeyInput.value.trim();
  const value = profileValInput.value.trim();
  if (!key || !value) {
    setFeedback(memoryFeedbackEl, tr("errProfileFields"), true);
    return;
  }
  profileAddBtn.disabled = true;
  try {
    const resp = await fetch("/api/memory/profile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, value }),
    });
    if (resp.ok) {
      profileKeyInput.value = "";
      profileValInput.value = "";
      setFeedback(memoryFeedbackEl, tr("okProfileSaved"), false);
      await loadMemory();
    }
  } finally {
    profileAddBtn.disabled = false;
  }
}

async function triggerManualCompress(): Promise<void> {
  memoryCompressBtn.disabled = true;
  memoryCompressBtn.textContent = tr("btnCompressing");
  try {
    const resp = await fetch("/api/memory/compress", { method: "POST" });
    const data = (await resp.json().catch(() => ({}))) as {
      compressed?: number;
      skipped?: boolean;
      error?: string;
    };
    if (!resp.ok || data.error) {
      setFeedback(memoryFeedbackEl, data.error || tr("errCompressFailed"), true);
    } else if (data.skipped) {
      setFeedback(memoryFeedbackEl, tr("okCompressSkipped"), false);
    } else {
      setFeedback(memoryFeedbackEl, tr("okCompressed", { n: data.compressed ?? 0 }), false);
    }
    await loadMemory();
  } finally {
    memoryCompressBtn.disabled = false;
    memoryCompressBtn.textContent = tr("btnCompressNow");
  }
}

async function clearAllMemory(): Promise<void> {
  if (!state.confirmClearMemory) {
    state.confirmClearMemory = true;
    memoryClearBtn.textContent = tr("btnConfirmClearMemory");
    window.setTimeout(() => {
      state.confirmClearMemory = false;
      memoryClearBtn.textContent = tr("btnClearMemory");
    }, 3500);
    return;
  }
  state.confirmClearMemory = false;
  memoryClearBtn.disabled = true;
  try {
    await fetch("/api/memory", { method: "DELETE" });
    setFeedback(memoryFeedbackEl, tr("okMemoryCleared"), false);
    await loadMemory();
  } finally {
    memoryClearBtn.disabled = false;
    memoryClearBtn.textContent = tr("btnClearMemory");
  }
}

// -----------------------------------------------------------------------------
// Drawer Navigation & Helpers
// -----------------------------------------------------------------------------
function switchTab(tab: DrawerTab): void {
  state.activeTab = tab;
  for (const btn of tabButtons) {
    const active = btn.dataset.tab === tab;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  }
  (Object.keys(tabPanels) as DrawerTab[]).forEach((k) => {
    tabPanels[k].hidden = k !== tab;
  });

  if (tab === "connect") void loadXaiConfig();
  else if (tab === "persona") void loadPersona();
  else if (tab === "memory") void loadMemory();
}

function openDrawer(tab: DrawerTab = "connect", hintMessage?: string): void {
  if (hintMessage) {
    drawerHintEl.textContent = hintMessage;
    drawerHintEl.hidden = false;
  } else {
    drawerHintEl.hidden = true;
  }
  drawerBackdrop.hidden = false;
  window.requestAnimationFrame(() => {
    drawerBackdrop.classList.add("is-open");
  });
  switchTab(tab);
}

function closeDrawer(): void {
  drawerBackdrop.classList.remove("is-open");
  window.setTimeout(() => {
    if (!drawerBackdrop.classList.contains("is-open")) {
      drawerBackdrop.hidden = true;
    }
  }, 240);
}

function applyBargeModeUI(): void {
  for (const btn of bargeButtons) {
    const mode = btn.dataset.bargeMode as BargeInMode;
    btn.classList.toggle("is-selected", mode === state.bargeMode);
    btn.setAttribute("aria-checked", mode === state.bargeMode ? "true" : "false");
  }
  bargeDescEl.textContent = tr(BARGE_PRESETS[state.bargeMode].descKey);
}

function setFeedback(el: HTMLElement, text: string, isError: boolean): void {
  el.textContent = text;
  el.className = text
    ? `inline-feedback ${isError ? "is-error" : "is-ok"}`
    : "inline-feedback";
}

function formatShortTime(iso: string): string {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  } catch {
    return iso;
  }
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// -----------------------------------------------------------------------------
// 60fps Living Orb (Full Mode + Floating Mode) & On-Demand Volume Bars
// -----------------------------------------------------------------------------
function syncCanvasDpr(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D): {
  w: number;
  h: number;
} {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(64, Math.round(rect.width));
  const h = Math.max(28, Math.round(rect.height));
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  return { w, h };
}

function renderFrame(): void {
  const liveOut = audioEngine.sampleOutputRms();
  const liveIn = state.callActive ? audioEngine.micRms : 0;

  state.smoothedOut += (liveOut - state.smoothedOut) * 0.22;
  state.smoothedIn += (liveIn - state.smoothedIn) * 0.24;

  const outE = Math.min(1, state.smoothedOut * 4.2);
  const inE = Math.min(1, state.smoothedIn * 4.0);
  const speaking = outE > 0.025 || audioEngine.isPlaying || state.uiState === "speaking";

  state.phase += 0.024 + Math.max(outE, inE) * 0.06;

  if (state.isFloating) {
    drawOrbOn(floatingOrbCanvas, floatingOrbCtx, outE, inE, speaking, true);
  } else {
    const glowScale = state.callActive ? 1 + outE * 0.16 + inE * 0.06 : 1;
    const glowOpacity = state.callActive
      ? Math.min(0.85, 0.22 + outE * 0.56 + inE * 0.22)
      : 0.14;
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty("--glow-scale", glowScale.toFixed(3));
    rootStyle.setProperty("--glow-opacity", glowOpacity.toFixed(3));

    drawOrbOn(orbCanvas, orbCtx, outE, inE, speaking, false);
    drawOnDemandBars(outE, inE, speaking);
  }

  window.requestAnimationFrame(renderFrame);
}

function drawOrbOn(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  outE: number,
  inE: number,
  speaking: boolean,
  compact: boolean
): void {
  const { w, h } = syncCanvasDpr(canvas, ctx);
  const cx = w / 2;
  const cy = h / 2;
  const baseR = Math.min(w, h) * (compact ? 0.36 : 0.34);

  ctx.clearRect(0, 0, w, h);

  const isConnecting = state.uiState === "connecting" || state.uiState === "thinking";
  const isError = state.uiState === "error" || state.uiState === "disconnected";

  const breath = Math.sin(state.phase * 0.65) * (compact ? 1.4 : state.callActive ? 3.0 : 1.5);
  const energyBoost = (speaking ? outE * 13 : inE * 6.5) * (compact ? 0.45 : 1);
  const radius = baseR + breath + energyBoost;

  const coreGrad = ctx.createRadialGradient(
    cx - radius * 0.22,
    cy - radius * 0.24,
    radius * 0.1,
    cx,
    cy,
    radius
  );
  if (speaking) {
    coreGrad.addColorStop(0, "rgba(243, 161, 142, 0.28)");
    coreGrad.addColorStop(0.65, "rgba(26, 20, 34, 0.78)");
    coreGrad.addColorStop(1, "rgba(10, 9, 16, 0.94)");
  } else if (isError) {
    coreGrad.addColorStop(0, "rgba(233, 117, 109, 0.22)");
    coreGrad.addColorStop(1, "rgba(10, 9, 16, 0.94)");
  } else if (state.callActive) {
    coreGrad.addColorStop(0, "rgba(120, 210, 164, 0.2)");
    coreGrad.addColorStop(0.65, "rgba(20, 18, 32, 0.78)");
    coreGrad.addColorStop(1, "rgba(9, 8, 15, 0.95)");
  } else {
    coreGrad.addColorStop(0, "rgba(196, 184, 240, 0.2)");
    coreGrad.addColorStop(0.65, "rgba(20, 18, 32, 0.78)");
    coreGrad.addColorStop(1, "rgba(9, 8, 15, 0.95)");
  }

  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fillStyle = coreGrad;
  ctx.fill();

  const segments = 84;
  const deformScale = compact ? 0.45 : 1;
  ctx.beginPath();
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const deform = speaking
      ? (Math.sin(a * 3 + state.phase * 2.2) * 0.55 +
          Math.cos(a * 5 - state.phase * 1.6) * 0.45) *
        (outE * 9 * deformScale)
      : state.callActive
        ? Math.sin(a * 2 + state.phase) * (inE * 4.5 * deformScale)
        : 0;
    const r = radius + deform;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();

  ctx.lineWidth = speaking ? 2.2 : 1.6;
  if (speaking) {
    ctx.strokeStyle = `rgba(243, 161, 142, ${(0.62 + outE * 0.36).toFixed(3)})`;
  } else if (isError) {
    ctx.strokeStyle = "rgba(233, 117, 109, 0.62)";
  } else if (state.callActive) {
    ctx.strokeStyle = `rgba(196, 184, 240, ${(0.52 + inE * 0.42).toFixed(3)})`;
  } else {
    ctx.strokeStyle = "rgba(196, 184, 240, 0.32)";
  }
  ctx.stroke();

  if (isConnecting) {
    const startA = state.phase * 1.8;
    ctx.beginPath();
    ctx.arc(cx, cy, radius + (compact ? 4 : 7), startA, startA + Math.PI * 0.55);
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.strokeStyle = "rgba(230, 224, 250, 0.82)";
    ctx.stroke();
  }
}

function drawOnDemandBars(outE: number, inE: number, speaking: boolean): void {
  const { w, h } = syncCanvasDpr(barsCanvas, barsCtx);
  const show =
    state.callActive &&
    (state.uiState === "speaking" || state.uiState === "listening") &&
    (speaking || inE > 0.03);

  barsWrapEl.classList.toggle("is-visible", show);
  barsCtx.clearRect(0, 0, w, h);
  if (!show) return;

  const gap = 5;
  const barW = Math.max(4, Math.floor((w - gap * (BAR_COUNT - 1)) / BAR_COUNT));
  const totalW = barW * BAR_COUNT + gap * (BAR_COUNT - 1);
  const startX = Math.floor((w - totalW) / 2);
  const midY = h / 2;
  const maxH = h - 4;
  const freq = audioEngine.freqData;
  const energy = speaking ? Math.max(outE, 0.14) : Math.max(inE, 0.1);

  barsCtx.fillStyle = speaking ? "rgba(243, 161, 142, 0.92)" : "rgba(196, 184, 240, 0.9)";

  for (let i = 0; i < BAR_COUNT; i++) {
    const tNorm = i / (BAR_COUNT - 1);
    const bell = Math.sin(tNorm * Math.PI);
    const env = 0.26 + 0.74 * bell * bell;

    let norm: number;
    if (speaking && freq && freq.length > 0) {
      const bin = Math.min(freq.length - 1, Math.floor(2 + Math.abs(tNorm - 0.5) * 30));
      norm = ((freq[bin] / 255) * 0.65 + energy * 0.55) * env;
    } else {
      const wave = 0.6 + 0.4 * Math.sin(state.phase * 2.4 + i * 0.58);
      norm = energy * wave * env * 1.15;
    }

    const clamped = Math.max(0.14, Math.min(1, norm));
    state.barHeights[i] += (clamped - state.barHeights[i]) * 0.34;

    const bh = Math.max(5, state.barHeights[i] * maxH);
    const x = startX + i * (barW + gap);
    const y = midY - bh / 2;
    barsCtx.beginPath();
    barsCtx.roundRect(x, y, barW, bh, barW / 2);
    barsCtx.fill();
  }
}

// -----------------------------------------------------------------------------
// Pointer-Driven Floating Orb Dragging (60fps rAF + 5px click-vs-drag threshold)
// -----------------------------------------------------------------------------
const orbDrag = {
  pointerId: null as number | null,
  startScreenX: 0,
  startScreenY: 0,
  moved: false,
  rafId: null as number | null,
  pendingDx: 0,
  pendingDy: 0,
};

floatingShell.addEventListener("pointerdown", (e: PointerEvent) => {
  if (e.button !== 0) return;
  const target = e.target as HTMLElement | null;
  if (target?.closest(".floating-micro-btn")) return;

  orbDrag.pointerId = e.pointerId;
  orbDrag.startScreenX = e.screenX;
  orbDrag.startScreenY = e.screenY;
  orbDrag.moved = false;
  orbDrag.pendingDx = 0;
  orbDrag.pendingDy = 0;

  try {
    floatingShell.setPointerCapture(e.pointerId);
  } catch {
    // Ignore
  }
  void window.lioraDesktop?.startOrbDrag?.();
});

floatingShell.addEventListener("pointermove", (e: PointerEvent) => {
  if (orbDrag.pointerId !== e.pointerId) return;
  const dx = e.screenX - orbDrag.startScreenX;
  const dy = e.screenY - orbDrag.startScreenY;

  if (!orbDrag.moved && Math.hypot(dx, dy) > 5) {
    orbDrag.moved = true;
    floatingShell.classList.add("is-dragging");
  }

  if (orbDrag.moved) {
    orbDrag.pendingDx = dx;
    orbDrag.pendingDy = dy;
    if (orbDrag.rafId === null) {
      orbDrag.rafId = window.requestAnimationFrame(() => {
        orbDrag.rafId = null;
        window.lioraDesktop?.moveOrbBy?.(orbDrag.pendingDx, orbDrag.pendingDy);
      });
    }
  }
});

function finishOrbPointer(e: PointerEvent, allowClick: boolean): void {
  if (orbDrag.pointerId !== e.pointerId) return;

  if (orbDrag.rafId !== null) {
    window.cancelAnimationFrame(orbDrag.rafId);
    orbDrag.rafId = null;
  }

  try {
    if (floatingShell.hasPointerCapture(e.pointerId)) {
      floatingShell.releasePointerCapture(e.pointerId);
    }
  } catch {
    // Ignore
  }

  const wasDragged = orbDrag.moved;
  orbDrag.pointerId = null;
  orbDrag.moved = false;
  floatingShell.classList.remove("is-dragging");

  if (wasDragged) {
    void window.lioraDesktop?.endOrbDrag?.();
  } else if (allowClick) {
    toggleCall();
  }
}

floatingShell.addEventListener("pointerup", (e) => finishOrbPointer(e, true));
floatingShell.addEventListener("pointercancel", (e) => finishOrbPointer(e, false));

// -----------------------------------------------------------------------------
// Event Bindings & Boot
// -----------------------------------------------------------------------------
callBtn.addEventListener("click", toggleCall);

screenBtn.addEventListener("click", toggleScreenShare);
floatingScreenBtn.addEventListener("click", toggleScreenShare);
askScreenBtn.addEventListener("click", () => void captureAndSendScreenFrame(true));

floatBtn.addEventListener("click", () => void setFloatingMode(true));
floatingExpandBtn.addEventListener("click", () => void setFloatingMode(false));

winMinBtn.addEventListener("click", () => void window.lioraDesktop?.minimize?.());
winCloseBtn.addEventListener("click", () => void window.lioraDesktop?.close?.());

subtitleBtn.addEventListener("click", () => {
  state.showSubtitles = !state.showSubtitles;
  saveBool(STORAGE_SUBTITLES, state.showSubtitles);
  applySubtitleToggle();
});

settingsBtn.addEventListener("click", () => openDrawer(state.activeTab));
drawerCloseBtn.addEventListener("click", closeDrawer);
drawerBackdrop.addEventListener("click", (e) => {
  if (e.target === drawerBackdrop) closeDrawer();
});

window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !drawerBackdrop.hidden) closeDrawer();
});

for (const btn of tabButtons) {
  btn.addEventListener("click", () => {
    const tab = btn.dataset.tab as DrawerTab;
    if (tab) switchTab(tab);
  });
}

for (const btn of langButtons) {
  btn.addEventListener("click", () => {
    const lang = btn.dataset.uiLang as UiLang;
    if (lang === "en" || lang === "zh") {
      applyLanguage(lang);
    }
  });
}

// Tab 1 bindings
xaiSaveBtn.addEventListener("click", () => void saveXaiApiKey());
xaiKeyInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    void saveXaiApiKey();
  }
});
xaiClearBtn.addEventListener("click", () => void clearXaiApiKey());

customVoiceBtn.addEventListener("click", () => {
  const v = customVoiceInput.value.trim();
  if (v) {
    customVoiceInput.value = "";
    void saveXaiVoice(v);
  }
});
customVoiceInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    const v = customVoiceInput.value.trim();
    if (v) {
      customVoiceInput.value = "";
      void saveXaiVoice(v);
    }
  }
});

for (const btn of bargeButtons) {
  btn.addEventListener("click", () => {
    const mode = btn.dataset.bargeMode as BargeInMode;
    if (mode && BARGE_PRESETS[mode]) {
      state.bargeMode = mode;
      state.localSpeechStartAt = 0;
      saveBargeMode(mode);
      applyBargeModeUI();
    }
  });
}

for (const btn of screenIntervalButtons) {
  btn.addEventListener("click", () => {
    const val = Number(btn.dataset.screenInterval);
    if (!Number.isNaN(val)) void saveScreenInterval(val);
  });
}

// Tab 2 bindings (Custom Avatar + Persona)
avatarUploadBtn.addEventListener("click", () => avatarFileInput.click());
avatarFileInput.addEventListener("change", () => {
  const file = avatarFileInput.files?.[0];
  if (file) uploadCustomAvatar(file);
});
avatarResetBtn.addEventListener("click", () => void resetCustomAvatar());

personaSaveBtn.addEventListener("click", () => void savePersona());
personaResetBtn.addEventListener("click", () => void resetPersona());

// Tab 3 bindings
profileAddBtn.addEventListener("click", () => void addProfileFact());
profileValInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    void addProfileFact();
  }
});
memoryCompressBtn.addEventListener("click", () => void triggerManualCompress());
memoryClearBtn.addEventListener("click", () => void clearAllMemory());

window.addEventListener("beforeunload", () => {
  if (state.callActive) stopCall();
});

// Subscribe to Electron floating-orb edge-snap dock state
if (window.lioraDesktop?.onDockState) {
  window.lioraDesktop.onDockState(({ dockedSide, hidden }) => {
    const root = document.documentElement;
    root.classList.toggle("dock-left", dockedSide === "left");
    root.classList.toggle("dock-right", dockedSide === "right");
    root.classList.toggle("dock-hidden", Boolean(dockedSide && hidden));
  });
}

// Boot
applySubtitleToggle();
applyLanguage(state.lang);
void loadXaiConfig();
window.requestAnimationFrame(renderFrame);
