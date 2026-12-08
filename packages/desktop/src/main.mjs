import {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  ipcMain,
  screen,
  session,
  shell,
} from 'electron';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const SERVER_ENTRY = path.join(REPO_ROOT, 'packages', 'server', 'dist', 'index.js');
const PRELOAD_PATH = path.join(__dirname, 'preload.cjs');

const LOOPBACK_HOST = '127.0.0.1';
const DEFAULT_PORT = Number.parseInt(process.env.PORT ?? '8787', 10) || 8787;
const HEALTH_POLL_INTERVAL_MS = 50;
const HEALTH_TIMEOUT_MS = 10_000;

const NORMAL_WIDTH = 460;
const NORMAL_HEIGHT = 760;
const FLOATING_SIZE = 132;
const FLOATING_MARGIN = 28;

const DOCK_SNAP_THRESHOLD_PX = 32;
const DOCK_PEEK_PX = 24;
const DOCK_EXPANDED_GAP_PX = 6;
const DOCK_HOVER_PAD_PX = 14;
const DOCK_POLL_INTERVAL_MS = 80;
const DOCK_TUCK_DELAY_MS = 550;
const MOVE_DEBOUNCE_MS = 180;
const SLIDE_DURATION_MS = 120;
const SLIDE_STEP_MS = 15;

let mainWindow = null;
let serverProcess = null;
let captureHelperProcess = null;
let captureStdoutBuffer = '';
let capturePending = null;
let isQuitting = false;
let isFloating = false;
let normalBounds = null;
let activeAllowedOrigin = null;

// Floating orb edge-snap docking & pointer-drag state
let dockedSide = null; // 'left' | 'right' | null
let dockHidden = false;
let isProgrammaticMove = false;
let isDraggingOrb = false;
let dragStartBounds = null;
let moveDebounceTimer = null;
let dockPollTimer = null;
let tuckTimeout = null;
let slideTimer = null;

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function tryBindPort(port) {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.once('error', (err) => {
      reject(err);
    });
    probe.listen(port, LOOPBACK_HOST, () => {
      const address = probe.address();
      const boundPort = typeof address === 'object' && address ? address.port : port;
      probe.close((closeErr) => {
        if (closeErr) {
          reject(closeErr);
        } else {
          resolve(boundPort);
        }
      });
    });
  });
}

async function selectLocalPort(preferredPort) {
  try {
    return await tryBindPort(preferredPort);
  } catch {
    return await tryBindPort(0);
  }
}

function isAllowedOrigin(urlString, allowedOrigin) {
  if (!urlString || !allowedOrigin) return false;
  try {
    return new URL(urlString).origin === allowedOrigin;
  } catch {
    return false;
  }
}

function isExternalHttpUrl(urlString) {
  try {
    const parsed = new URL(urlString);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function checkHealthOnce(port) {
  return new Promise((resolve) => {
    const req = http.get(
      {
        hostname: LOOPBACK_HOST,
        port,
        path: '/health',
        timeout: 1000,
      },
      (res) => {
        res.resume();
        resolve(typeof res.statusCode === 'number' && res.statusCode >= 200 && res.statusCode < 300);
      }
    );

    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServerHealth(port, child, stderrBuffer) {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      const details = stderrBuffer.join('').trim();
      throw new Error(
        `Local server exited before becoming ready (code=${child.exitCode}, signal=${child.signalCode}).${
          details ? `\n\n${details}` : ''
        }`
      );
    }
    if (await checkHealthOnce(port)) {
      return;
    }
    await sleep(HEALTH_POLL_INTERVAL_MS);
  }
  throw new Error(`Timed out after ${HEALTH_TIMEOUT_MS}ms waiting for http://${LOOPBACK_HOST}:${port}/health`);
}

function resolveRuntimePaths() {
  if (app.isPackaged) {
    const dataDir = path.join(app.getPath('userData'), 'private');
    fs.mkdirSync(dataDir, { recursive: true });
    return {
      serverEntry: path.join(process.resourcesPath, 'app-server', 'server.mjs'),
      cwd: dataDir,
      extraEnv: {
        LIORA_DATA_DIR: dataDir,
        LIORA_WEB_DIST: path.join(process.resourcesPath, 'web-dist'),
        LIORA_DEFAULT_PERSONA: path.join(process.resourcesPath, 'config', 'persona.example.md'),
      },
    };
  }
  return {
    serverEntry: SERVER_ENTRY,
    cwd: REPO_ROOT,
    extraEnv: {},
  };
}

function startLocalServer(port) {
  const { serverEntry, cwd, extraEnv } = resolveRuntimePaths();
  if (!fs.existsSync(serverEntry)) {
    throw new Error(
      `Server bundle not found at ${serverEntry}.\nPlease run "npm run build" in the repository root first.`
    );
  }

  const stderrBuffer = [];
  const child = spawn(process.execPath, [serverEntry], {
    cwd,
    env: {
      ...process.env,
      ...extraEnv,
      ELECTRON_RUN_AS_NODE: '1',
      HOST: LOOPBACK_HOST,
      PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  child.stdout?.on('data', (chunk) => {
    process.stdout.write(chunk);
  });

  child.stderr?.on('data', (chunk) => {
    const text = chunk.toString('utf8');
    stderrBuffer.push(text);
    if (stderrBuffer.length > 40) {
      stderrBuffer.shift();
    }
    process.stderr.write(chunk);
  });

  child.on('exit', (code, signal) => {
    if (serverProcess === child) {
      serverProcess = null;
    }
    if (!isQuitting && code !== 0 && code !== null) {
      console.error(`[liora-desktop] Local server exited unexpectedly (code=${code}, signal=${signal})`);
    }
  });

  serverProcess = child;
  return { child, stderrBuffer };
}

function stopLocalServer() {
  const child = serverProcess;
  if (!child) return;
  serverProcess = null;

  if (child.exitCode !== null || child.killed) {
    return;
  }

  try {
    child.kill('SIGTERM');
  } catch {
    try {
      child.kill();
    } catch {
      // Ignore if process already exited.
    }
  }
}

// Persistent Win32 GDI+ screen capture + Windows built-in offline OCR worker
const WIN32_CAPTURE_WORKER_SCRIPT = `
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class LioraWin32Capture {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
}
"@
try { [void][LioraWin32Capture]::SetProcessDPIAware() } catch {}

# Initialize Windows 10/11 built-in offline WinRT OCR once (graceful fallback if unavailable)
$ocrEngine = $null
$asTaskGeneric = $null
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.DataWriter, Windows.Foundation, ContentType = WindowsRuntime]
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
  })[0]
  if ($null -ne $asTaskGeneric) {
    $ocrEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  }
} catch {
  $ocrEngine = $null
}

function Await-WinRT($winrtTask, $resultType) {
  $task = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($winrtTask))
  $task.Wait() | Out-Null
  return $task.Result
}

$jpegCodec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
$encParams = New-Object System.Drawing.Imaging.EncoderParameters(1)
$encParams.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]82)

while ($true) {
  $cmd = [Console]::In.ReadLine()
  if ($null -eq $cmd -or $cmd -eq 'EXIT') { break }
  if ($cmd -ne 'CAPTURE') { continue }
  $bmp = $null
  $ocrBmp = $null
  $outBmp = $null
  $ms = $null
  try {
    $pt = [System.Windows.Forms.Cursor]::Position
    $scr = [System.Windows.Forms.Screen]::FromPoint($pt)
    $bounds = $scr.Bounds
    $bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try {
      $g.CopyFromScreen($bounds.X, $bounds.Y, 0, 0, $bounds.Size, [System.Drawing.CopyPixelOperation]::SourceCopy)
    } finally {
      $g.Dispose()
    }

    # Run in-memory Windows.Media.Ocr directly on native full-resolution bitmap (1080p) for razor-sharp CJK/EN text
    $ocrText = ''
    $ocrMs = 0
    if ($null -ne $ocrEngine) {
      $ocrSw = [System.Diagnostics.Stopwatch]::StartNew()
      $ocrStream = $null
      $ras = $null
      $dw = $null
      $sbmp = $null
      try {
        $ocrStream = New-Object System.IO.MemoryStream
        $bmp.Save($ocrStream, [System.Drawing.Imaging.ImageFormat]::Png)
        $pngBytes = $ocrStream.ToArray()
        $ras = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
        $dw = New-Object Windows.Storage.Streams.DataWriter($ras)
        $dw.WriteBytes($pngBytes)
        $null = Await-WinRT ($dw.StoreAsync()) ([UInt32])
        $dw.DetachStream() | Out-Null
        $ras.Seek(0)
        $decoder = Await-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $sbmp = Await-WinRT ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        $ocrRes = Await-WinRT ($ocrEngine.RecognizeAsync($sbmp)) ([Windows.Media.Ocr.OcrResult])
        $rawText = ($ocrRes.Lines | ForEach-Object { $_.Text }) -join ' '
        $cleanText = [regex]::Replace($rawText, '\\s+', ' ').Trim()
        $cleanText = [regex]::Replace($cleanText, '(?<=[\\u4e00-\\u9fff\\u3000-\\u303f\\uff00-\\uffef])\\s+(?=[\\u4e00-\\u9fff\\u3000-\\u303f\\uff00-\\uffef])', '')
        if ($cleanText.Length -gt 1000) {
          $cleanText = $cleanText.Substring(0, 1000)
        }
        $ocrText = $cleanText
      } catch {
        $ocrText = ''
      } finally {
        $ocrSw.Stop()
        $ocrMs = [int]$ocrSw.ElapsedMilliseconds
        if ($null -ne $sbmp) { $sbmp.Dispose() }
        if ($null -ne $dw) { $dw.Dispose() }
        if ($null -ne $ras) { $ras.Dispose() }
        if ($null -ne $ocrStream) { $ocrStream.Dispose() }
      }
    }

    # Encode crisp max 1280x720 q82 JPEG for cloud vision fallback
    $scale = [Math]::Min(1.0, [Math]::Min(1280.0 / $bounds.Width, 720.0 / $bounds.Height))
    $tw = [Math]::Max(1, [int][Math]::Round($bounds.Width * $scale))
    $th = [Math]::Max(1, [int][Math]::Round($bounds.Height * $scale))
    $outBmp = New-Object System.Drawing.Bitmap($tw, $th, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $og = [System.Drawing.Graphics]::FromImage($outBmp)
    try {
      $og.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $og.DrawImage($bmp, 0, 0, $tw, $th)
    } finally {
      $og.Dispose()
    }
    $ms = New-Object System.IO.MemoryStream
    $outBmp.Save($ms, $jpegCodec, $encParams)
    $jpegBase64 = [Convert]::ToBase64String($ms.ToArray())

    $hwnd = [LioraWin32Capture]::GetForegroundWindow()
    $sb = New-Object System.Text.StringBuilder 512
    [void][LioraWin32Capture]::GetWindowText($hwnd, $sb, 512)
    $title = $sb.ToString().Trim()

    $payload = @{
      ok = $true
      title = $title
      jpegBase64 = $jpegBase64
      ocrText = $ocrText
      ocrMs = $ocrMs
    } | ConvertTo-Json -Compress
    [Console]::Out.WriteLine($payload)
    [Console]::Out.Flush()
  } catch {
    $errPayload = @{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
    [Console]::Out.WriteLine($errPayload)
    [Console]::Out.Flush()
  } finally {
    if ($null -ne $ms) { $ms.Dispose() }
    if ($null -ne $outBmp) { $outBmp.Dispose() }
    if ($null -ne $ocrBmp) { $ocrBmp.Dispose() }
    if ($null -ne $bmp) { $bmp.Dispose() }
  }
}
`;

function stopCaptureHelper() {
  const child = captureHelperProcess;
  captureHelperProcess = null;
  captureStdoutBuffer = '';
  if (capturePending) {
    const pending = capturePending;
    capturePending = null;
    clearTimeout(pending.timer);
    pending.reject(new Error('Capture helper stopped'));
  }
  if (!child || child.exitCode !== null || child.killed) {
    return;
  }
  try {
    child.stdin?.end('EXIT\n');
  } catch {
    // Ignore
  }
  try {
    child.kill();
  } catch {
    // Ignore
  }
}

function ensureWin32CaptureHelper() {
  if (captureHelperProcess && captureHelperProcess.exitCode === null && !captureHelperProcess.killed) {
    return captureHelperProcess;
  }

  const encodedScript = Buffer.from(WIN32_CAPTURE_WORKER_SCRIPT, 'utf16le').toString('base64');
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodedScript],
    {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    }
  );

  captureStdoutBuffer = '';
  child.stdout?.on('data', (chunk) => {
    captureStdoutBuffer += chunk.toString('utf8');
    let newlineIndex = captureStdoutBuffer.indexOf('\n');
    while (newlineIndex !== -1) {
      const line = captureStdoutBuffer.slice(0, newlineIndex).trim();
      captureStdoutBuffer = captureStdoutBuffer.slice(newlineIndex + 1);
      if (line && capturePending) {
        const pending = capturePending;
        capturePending = null;
        clearTimeout(pending.timer);
        try {
          pending.resolve(JSON.parse(line));
        } catch (err) {
          pending.reject(err);
        }
      }
      newlineIndex = captureStdoutBuffer.indexOf('\n');
    }
  });

  child.on('exit', () => {
    if (captureHelperProcess === child) {
      captureHelperProcess = null;
    }
    if (capturePending) {
      const pending = capturePending;
      capturePending = null;
      clearTimeout(pending.timer);
      pending.reject(new Error('Win32 capture helper exited unexpectedly'));
    }
  });

  child.on('error', (err) => {
    if (captureHelperProcess === child) {
      captureHelperProcess = null;
    }
    if (capturePending) {
      const pending = capturePending;
      capturePending = null;
      clearTimeout(pending.timer);
      pending.reject(err);
    }
  });

  captureHelperProcess = child;
  return child;
}

function captureWindowsGdiScreen() {
  return new Promise((resolve, reject) => {
    if (capturePending) {
      reject(new Error('Screen capture already in progress'));
      return;
    }
    const helper = ensureWin32CaptureHelper();
    const timer = setTimeout(() => {
      if (capturePending) {
        capturePending = null;
        stopCaptureHelper();
        reject(new Error('Win32 screen capture timed out'));
      }
    }, 5000);

    capturePending = { resolve, reject, timer };
    try {
      helper.stdin.write('CAPTURE\n');
    } catch (err) {
      clearTimeout(timer);
      capturePending = null;
      stopCaptureHelper();
      reject(err);
    }
  }).then((result) => {
    if (!result || !result.ok || typeof result.jpegBase64 !== 'string' || !result.jpegBase64) {
      throw new Error(result?.error || 'Win32 CopyFromScreen failed');
    }
    const jpegBuffer = Buffer.from(result.jpegBase64, 'base64');
    const hash = crypto.createHash('sha1').update(jpegBuffer).digest('hex');
    return {
      ok: true,
      dataUrl: `data:image/jpeg;base64,${result.jpegBase64}`,
      hash,
      activeWindowTitle: typeof result.title === 'string' ? result.title : '',
      ocrText: typeof result.ocrText === 'string' ? result.ocrText : '',
      ocrMs: typeof result.ocrMs === 'number' ? result.ocrMs : 0,
    };
  });
}

async function captureViaDesktopCapturer() {
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 800, height: 450 },
  });
  if (!sources || sources.length === 0) {
    return { ok: false, error: '未找到可用的屏幕源' };
  }

  const primaryDisplayId = String(screen.getPrimaryDisplay().id);
  const source =
    sources.find((item) => String(item.display_id) === primaryDisplayId) || sources[0];
  const thumbnail = source.thumbnail;
  if (!thumbnail || thumbnail.isEmpty()) {
    return { ok: false, error: '屏幕截图为空' };
  }

  const jpegBuffer = thumbnail.toJPEG(62);
  const dataUrl = `data:image/jpeg;base64,${jpegBuffer.toString('base64')}`;
  const tinyBitmap = thumbnail.resize({ width: 64 }).toBitmap();
  const hash = crypto.createHash('sha1').update(tinyBitmap).digest('hex');

  return { ok: true, dataUrl, hash, activeWindowTitle: '', ocrText: '', ocrMs: 0 };
}

// Floating orb edge-snap docking helpers
function emitDockState() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('liora:dock-state', {
      dockedSide,
      hidden: dockHidden,
    });
  }
}

function clearSlideAnimation() {
  if (slideTimer) {
    clearInterval(slideTimer);
    slideTimer = null;
  }
  isProgrammaticMove = false;
}

function clearDockTimers() {
  if (moveDebounceTimer) {
    clearTimeout(moveDebounceTimer);
    moveDebounceTimer = null;
  }
  if (dockPollTimer) {
    clearInterval(dockPollTimer);
    dockPollTimer = null;
  }
  if (tuckTimeout) {
    clearTimeout(tuckTimeout);
    tuckTimeout = null;
  }
  clearSlideAnimation();
}

function resetDockState(notifyRenderer = true) {
  clearDockTimers();
  isDraggingOrb = false;
  dragStartBounds = null;
  const hadState = dockedSide !== null || dockHidden;
  dockedSide = null;
  dockHidden = false;
  if (notifyRenderer && hadState) {
    emitDockState();
  }
}

function setWindowBoundsProgrammatic(win, bounds) {
  if (!win || win.isDestroyed()) return;
  isProgrammaticMove = true;
  try {
    win.setBounds(bounds);
  } finally {
    setTimeout(() => {
      if (!slideTimer) {
        isProgrammaticMove = false;
      }
    }, 30);
  }
}

function animateWindowToX(win, targetX, y) {
  clearSlideAnimation();
  if (!win || win.isDestroyed()) return;

  const startBounds = win.getBounds();
  const startX = startBounds.x;
  const deltaX = targetX - startX;
  if (Math.abs(deltaX) <= 1) {
    setWindowBoundsProgrammatic(win, { x: Math.round(targetX), y: Math.round(y), width: FLOATING_SIZE, height: FLOATING_SIZE });
    return;
  }

  const totalSteps = Math.max(1, Math.round(SLIDE_DURATION_MS / SLIDE_STEP_MS));
  let step = 0;
  isProgrammaticMove = true;

  slideTimer = setInterval(() => {
    if (!win || win.isDestroyed() || !isFloating) {
      clearSlideAnimation();
      return;
    }
    step += 1;
    const t = Math.min(1, step / totalSteps);
    // Ease-out cubic
    const eased = 1 - Math.pow(1 - t, 3);
    const nextX = Math.round(startX + deltaX * eased);
    win.setBounds({
      x: nextX,
      y: Math.round(y),
      width: FLOATING_SIZE,
      height: FLOATING_SIZE,
    });
    if (step >= totalSteps) {
      clearSlideAnimation();
    }
  }, SLIDE_STEP_MS);
}

function isCursorNearDockedOrb(cursor, bounds, workArea, side, hidden) {
  const inVerticalRange =
    cursor.y >= bounds.y - DOCK_HOVER_PAD_PX &&
    cursor.y <= bounds.y + FLOATING_SIZE + DOCK_HOVER_PAD_PX;
  if (!inVerticalRange) return false;

  if (side === 'left') {
    const maxX = hidden
      ? workArea.x + DOCK_PEEK_PX + DOCK_HOVER_PAD_PX
      : workArea.x + DOCK_EXPANDED_GAP_PX + FLOATING_SIZE + DOCK_HOVER_PAD_PX;
    return cursor.x >= workArea.x - 4 && cursor.x <= maxX;
  }

  if (side === 'right') {
    const minX = hidden
      ? workArea.x + workArea.width - DOCK_PEEK_PX - DOCK_HOVER_PAD_PX
      : workArea.x + workArea.width - FLOATING_SIZE - DOCK_EXPANDED_GAP_PX - DOCK_HOVER_PAD_PX;
    return cursor.x >= minX && cursor.x <= workArea.x + workArea.width + 4;
  }

  return false;
}

function getDockedTargetX(workArea, side, hidden) {
  if (side === 'left') {
    return hidden ? workArea.x - FLOATING_SIZE + DOCK_PEEK_PX : workArea.x + DOCK_EXPANDED_GAP_PX;
  }
  return hidden
    ? workArea.x + workArea.width - DOCK_PEEK_PX
    : workArea.x + workArea.width - FLOATING_SIZE - DOCK_EXPANDED_GAP_PX;
}

function startDockProximityPolling() {
  if (dockPollTimer) return;
  dockPollTimer = setInterval(() => {
    if (!isFloating || !dockedSide || !mainWindow || mainWindow.isDestroyed()) {
      clearDockTimers();
      return;
    }
    if (isDraggingOrb) {
      return;
    }

    const bounds = mainWindow.getBounds();
    const { workArea } = screen.getDisplayMatching(bounds);
    const cursor = screen.getCursorScreenPoint();
    const near = isCursorNearDockedOrb(cursor, bounds, workArea, dockedSide, dockHidden);

    if (near) {
      if (tuckTimeout) {
        clearTimeout(tuckTimeout);
        tuckTimeout = null;
      }
      if (dockHidden) {
        dockHidden = false;
        const targetX = getDockedTargetX(workArea, dockedSide, false);
        animateWindowToX(mainWindow, targetX, bounds.y);
        emitDockState();
      }
    } else if (!dockHidden && !tuckTimeout) {
      tuckTimeout = setTimeout(() => {
        tuckTimeout = null;
        if (!isFloating || !dockedSide || !mainWindow || mainWindow.isDestroyed()) return;
        const currentBounds = mainWindow.getBounds();
        const { workArea: currentWorkArea } = screen.getDisplayMatching(currentBounds);
        const currentCursor = screen.getCursorScreenPoint();
        if (isCursorNearDockedOrb(currentCursor, currentBounds, currentWorkArea, dockedSide, false)) {
          return;
        }
        dockHidden = true;
        const targetX = getDockedTargetX(currentWorkArea, dockedSide, true);
        animateWindowToX(mainWindow, targetX, currentBounds.y);
        emitDockState();
      }, DOCK_TUCK_DELAY_MS);
    }
  }, DOCK_POLL_INTERVAL_MS);
}

function evaluateFloatingDockSnap() {
  if (!isFloating || !mainWindow || mainWindow.isDestroyed()) return;

  const bounds = mainWindow.getBounds();
  const { workArea } = screen.getDisplayMatching(bounds);
  const clampedY = Math.max(
    workArea.y,
    Math.min(bounds.y, workArea.y + workArea.height - FLOATING_SIZE)
  );

  let nextSide = null;
  if (bounds.x <= workArea.x + DOCK_SNAP_THRESHOLD_PX) {
    nextSide = 'left';
  } else if (bounds.x + bounds.width >= workArea.x + workArea.width - DOCK_SNAP_THRESHOLD_PX) {
    nextSide = 'right';
  }

  if (!nextSide) {
    resetDockState(true);
    return;
  }

  dockedSide = nextSide;
  const cursor = screen.getCursorScreenPoint();
  const cursorNear = isCursorNearDockedOrb(
    cursor,
    { x: bounds.x, y: clampedY, width: FLOATING_SIZE, height: FLOATING_SIZE },
    workArea,
    nextSide,
    false
  );

  dockHidden = !cursorNear;
  const targetX = getDockedTargetX(workArea, nextSide, dockHidden);
  animateWindowToX(mainWindow, targetX, clampedY);
  emitDockState();
  startDockProximityPolling();
}

function configurePermissions(allowedOrigin) {
  const defaultSession = session.defaultSession;

  defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const requestingUrl = details?.requestingUrl || webContents?.getURL() || '';
    const allowed = permission === 'media' && isAllowedOrigin(requestingUrl, allowedOrigin);
    callback(allowed);
  });

  defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    const origin = requestingOrigin || webContents?.getURL() || '';
    return permission === 'media' && isAllowedOrigin(origin, allowedOrigin);
  });
}

function isTrustedIpcEvent(event) {
  const senderUrl = event.senderFrame?.url || event.sender?.getURL() || '';
  return isAllowedOrigin(senderUrl, activeAllowedOrigin);
}

function registerIpcHandlers() {
  ipcMain.handle('liora:minimize', (event) => {
    if (!isTrustedIpcEvent(event)) return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.minimize();
    }
  });

  ipcMain.handle('liora:close', (event) => {
    if (!isTrustedIpcEvent(event)) return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.close();
    }
  });

  ipcMain.handle('liora:set-floating', (event, enabled) => {
    if (!isTrustedIpcEvent(event)) {
      return { floating: isFloating };
    }
    if (!mainWindow || mainWindow.isDestroyed()) {
      return { floating: false };
    }

    const nextFloating = Boolean(enabled);
    if (nextFloating) {
      if (!isFloating) {
        normalBounds = mainWindow.getBounds();
      }
      resetDockState(true);
      isFloating = true;
      const { workArea } = screen.getPrimaryDisplay();
      const x = Math.round(workArea.x + workArea.width - FLOATING_SIZE - FLOATING_MARGIN);
      const y = Math.round(workArea.y + workArea.height - FLOATING_SIZE - FLOATING_MARGIN);

      mainWindow.setResizable(true);
      setWindowBoundsProgrammatic(mainWindow, { x, y, width: FLOATING_SIZE, height: FLOATING_SIZE });
      mainWindow.setResizable(false);
      mainWindow.setAlwaysOnTop(true, 'screen-saver');
      mainWindow.setSkipTaskbar(false);
    } else {
      resetDockState(true);
      isFloating = false;
      mainWindow.setAlwaysOnTop(false);
      mainWindow.setResizable(true);

      if (normalBounds) {
        setWindowBoundsProgrammatic(mainWindow, normalBounds);
      } else {
        const { workArea } = screen.getPrimaryDisplay();
        const x = Math.round(workArea.x + (workArea.width - NORMAL_WIDTH) / 2);
        const y = Math.round(workArea.y + (workArea.height - NORMAL_HEIGHT) / 2);
        setWindowBoundsProgrammatic(mainWindow, { x, y, width: NORMAL_WIDTH, height: NORMAL_HEIGHT });
      }
    }

    return { floating: isFloating };
  });

  ipcMain.handle('liora:orb-drag-start', (event) => {
    if (!isTrustedIpcEvent(event)) return null;
    if (!isFloating || !mainWindow || mainWindow.isDestroyed()) return null;

    clearSlideAnimation();
    if (tuckTimeout) {
      clearTimeout(tuckTimeout);
      tuckTimeout = null;
    }
    if (moveDebounceTimer) {
      clearTimeout(moveDebounceTimer);
      moveDebounceTimer = null;
    }

    isDraggingOrb = true;
    dockHidden = false;
    dragStartBounds = mainWindow.getBounds();
    return { x: dragStartBounds.x, y: dragStartBounds.y };
  });

  ipcMain.on('liora:orb-drag-move', (event, dx, dy) => {
    if (!isTrustedIpcEvent(event)) return;
    if (!isFloating || !isDraggingOrb || !dragStartBounds || !mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;

    isProgrammaticMove = true;
    try {
      mainWindow.setBounds({
        x: Math.round(dragStartBounds.x + dx),
        y: Math.round(dragStartBounds.y + dy),
        width: FLOATING_SIZE,
        height: FLOATING_SIZE,
      });
    } finally {
      isProgrammaticMove = false;
    }
  });

  ipcMain.handle('liora:orb-drag-end', (event) => {
    if (!isTrustedIpcEvent(event)) {
      return { dockedSide, hidden: dockHidden };
    }
    isDraggingOrb = false;
    dragStartBounds = null;
    if (isFloating && mainWindow && !mainWindow.isDestroyed()) {
      evaluateFloatingDockSnap();
    }
    return { dockedSide, hidden: dockHidden };
  });

  ipcMain.handle('liora:capture-screen', async (event) => {
    if (!isTrustedIpcEvent(event)) {
      return { ok: false, error: 'Unauthorized origin' };
    }
    try {
      if (process.platform === 'win32') {
        try {
          return await captureWindowsGdiScreen();
        } catch (winErr) {
          console.warn(
            `[liora-desktop] Win32 GDI+ capture failed, falling back to desktopCapturer: ${
              winErr instanceof Error ? winErr.message : String(winErr)
            }`
          );
        }
      }
      return await captureViaDesktopCapturer();
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });
}

function createMainWindow(appUrl, allowedOrigin) {
  const win = new BrowserWindow({
    width: NORMAL_WIDTH,
    height: NORMAL_HEIGHT,
    minWidth: 112,
    minHeight: 112,
    title: 'Liora',
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    show: true,
    autoHideMenuBar: true,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.on('moved', () => {
    if (!isFloating || isProgrammaticMove || isDraggingOrb) return;
    if (tuckTimeout) {
      clearTimeout(tuckTimeout);
      tuckTimeout = null;
    }
    if (moveDebounceTimer) {
      clearTimeout(moveDebounceTimer);
    }
    moveDebounceTimer = setTimeout(() => {
      moveDebounceTimer = null;
      evaluateFloatingDockSnap();
    }, MOVE_DEBOUNCE_MS);
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalHttpUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedOrigin(url, allowedOrigin)) {
      event.preventDefault();
      if (isExternalHttpUrl(url)) {
        void shell.openExternal(url);
      }
    }
  });

  win.on('closed', () => {
    resetDockState(false);
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  void win.loadURL(appUrl);
  mainWindow = win;
  return win;
}

function cleanupChildProcesses() {
  clearDockTimers();
  stopCaptureHelper();
  stopLocalServer();
}

app.on('before-quit', () => {
  isQuitting = true;
  cleanupChildProcesses();
});

app.on('will-quit', () => {
  isQuitting = true;
  cleanupChildProcesses();
});

app.on('window-all-closed', () => {
  isQuitting = true;
  cleanupChildProcesses();
  app.quit();
});

process.on('exit', () => {
  cleanupChildProcesses();
});

process.on('SIGINT', () => {
  isQuitting = true;
  cleanupChildProcesses();
  app.quit();
});

process.on('SIGTERM', () => {
  isQuitting = true;
  cleanupChildProcesses();
  app.quit();
});

if (hasSingleInstanceLock) {
  app
    .whenReady()
    .then(async () => {
      const port = await selectLocalPort(DEFAULT_PORT);
      const allowedOrigin = `http://${LOOPBACK_HOST}:${port}`;
      activeAllowedOrigin = allowedOrigin;

      configurePermissions(allowedOrigin);
      registerIpcHandlers();

      const { child, stderrBuffer } = startLocalServer(port);
      await waitForServerHealth(port, child, stderrBuffer);

      createMainWindow(allowedOrigin, allowedOrigin);
    })
    .catch((err) => {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[liora-desktop] Startup failed: ${message}`);
      cleanupChildProcesses();
      dialog.showErrorBox('Liora failed to start', message);
      isQuitting = true;
      app.quit();
    });
}
