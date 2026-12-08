import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import {
  DEFAULT_XAI_VOICES,
  XaiAdapter,
  createXaiAdapter,
  listXaiVoices,
} from '../dist/index.js';
import { MemoryStore } from '../../server/dist/memory-store.js';
import { compressRecentTurns } from '../../server/dist/memory-compress.js';
import { analyzeScreenFrame } from '../../server/dist/screen-vision.js';

class FakeWebSocket extends EventEmitter {
  readyState = WebSocket.CONNECTING;
  sent: string[] = [];
  url: string;
  headers: Record<string, string>;

  constructor(url: string, headers: Record<string, string>) {
    super();
    this.url = url;
    this.headers = headers;
    queueMicrotask(() => {
      this.readyState = WebSocket.OPEN;
      this.emit('open');
    });
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code = 1000, reason = ''): void {
    this.readyState = WebSocket.CLOSED;
    this.emit('close', code, Buffer.from(reason));
  }

  pushServerEvent(event: Record<string, unknown>): void {
    this.emit('message', JSON.stringify(event));
  }
}

test('DEFAULT_XAI_VOICES includes complete 12-voice roster with liora recommended first', () => {
  assert.equal(DEFAULT_XAI_VOICES.length, 12);
  assert.equal(DEFAULT_XAI_VOICES[0].id, 'liora');
  assert.equal(DEFAULT_XAI_VOICES[0].recommended, true);
  const ids = new Set(DEFAULT_XAI_VOICES.map((v) => v.id));
  for (const id of [
    'liora',
    'ara',
    'eve',
    'sal',
    'rex',
    'leo',
    'aurora',
    'carina',
    'luna',
    'orion',
    'helix',
    'zagan',
  ]) {
    assert.ok(ids.has(id), `missing voice ${id}`);
  }
  assert.equal(createXaiAdapter().id, 'xai');
});

test('XaiAdapter session.update, injectContext (silent vs trigger), and cancel-race suppression', async () => {
  let fakeWs!: FakeWebSocket;
  const adapter = new XaiAdapter((url, headers) => {
    fakeWs = new FakeWebSocket(url, headers);
    return fakeWs as unknown as WebSocket;
  });

  const states: Array<{ state: string; detail?: string }> = [];
  const audioChunks: Buffer[] = [];
  adapter.onState((state, detail) => states.push({ state, detail }));
  adapter.onAudio((chunk) => audioChunks.push(Buffer.from(chunk)));

  await adapter.connect({
    apiKey: 'xai-test-key',
    instructions: 'You are Liora.',
    voice: 'liora',
    speed: 1.0,
  });

  assert.equal(
    fakeWs.url,
    'wss://api.x.ai/v1/realtime?model=grok-voice-latest',
  );
  assert.equal(fakeWs.headers.Authorization, 'Bearer xai-test-key');

  const sessionUpdate = JSON.parse(fakeWs.sent[0]);
  assert.equal(sessionUpdate.type, 'session.update');
  assert.equal(sessionUpdate.session.voice, 'liora');
  assert.equal(sessionUpdate.session.audio.output.speed, 1.0);
  assert.deepEqual(sessionUpdate.session.turn_detection, {
    type: 'server_vad',
    threshold: 0.45,
    prefix_padding_ms: 250,
    silence_duration_ms: 450,
  });

  // Silent injectContext (triggerResponse = false) -> ONLY conversation.item.create
  adapter.injectContext('[屏幕动态] 正在写 TypeScript 测试', false);
  const afterSilent = fakeWs.sent.slice(1).map((s) => JSON.parse(s));
  assert.equal(afterSilent.length, 1);
  assert.equal(afterSilent[0].type, 'conversation.item.create');

  // Triggered injectContext (triggerResponse = true) -> conversation.item.create + response.create
  adapter.injectContext('[屏幕动态] 遇到了一个编译报错', true);
  const afterTrigger = fakeWs.sent.slice(2).map((s) => JSON.parse(s));
  assert.equal(afterTrigger.length, 2);
  assert.equal(afterTrigger[0].type, 'conversation.item.create');
  assert.equal(afterTrigger[1].type, 'response.create');

  // Interrupt when no active response -> NO response.cancel
  adapter.interrupt();
  assert.equal(
    fakeWs.sent.map((s) => JSON.parse(s)).filter((m) => m.type === 'response.cancel')
      .length,
    0,
  );

  // Active response -> interrupt sends response.cancel once
  fakeWs.pushServerEvent({ type: 'response.created' });
  adapter.interrupt();
  adapter.interrupt();
  assert.equal(
    fakeWs.sent.map((s) => JSON.parse(s)).filter((m) => m.type === 'response.cancel')
      .length,
    1,
  );

  // Benign cancel-race errors suppressed
  fakeWs.pushServerEvent({
    type: 'error',
    error: { code: 'response_cancel_not_active', message: 'No active response' },
  });
  fakeWs.pushServerEvent({
    type: 'error',
    error: { code: 'invalid_request', message: 'Cancellation failed: no active response' },
  });
  assert.equal(
    states.some((s) => s.state === 'error'),
    false,
  );

  await adapter.close();
});

test('listXaiVoices validates key, merges dynamic /v1/voices, and rejects 401', async () => {
  const dynamicFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith('/models')) {
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }
    if (url.endsWith('/v1/voices')) {
      return new Response(
        JSON.stringify({
          voices: [
            { id: 'liora', name: 'Liora' },
            { id: 'nova-x', name: 'Nova X', description: '动态发现的新声线' },
          ],
        }),
        { status: 200 },
      );
    }
    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  const voices = await listXaiVoices('xai-good-key', dynamicFetch);
  assert.equal(voices[0].id, 'liora');
  assert.ok(voices.some((v) => v.id === 'nova-x'));

  const badFetch = (async () =>
    new Response('Unauthorized', { status: 401 })) as typeof fetch;
  await assert.rejects(() => listXaiVoices('xai-bad-key', badFetch), /无效/);
});

test('MemoryStore encrypts SQLite at rest, supports CRUD, and enforces 2000-char cap', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'liora-mem-test-'));
  try {
    const dbPath = path.join(tmpDir, 'liora_memory.db');
    const keyPath = path.join(tmpDir, '.memory.key');

    const secretProfile = '最爱深夜写代码喝冰美式_SECRET_PROFILE';
    const secretSummary = '昨晚讨论了桌面伴侣产品架构_SECRET_SUMMARY';
    const secretTurn = '今天加班到十一点有点累_SECRET_TURN';

    const store = new MemoryStore(dbPath, keyPath);
    store.upsertProfile({ 称呼: 'Alex', 喜好: secretProfile });
    const summaryId = store.addSummary(secretSummary);
    store.addRecentTurn('sess-1', 'user', secretTurn);
    store.close();

    assert.ok(fs.existsSync(keyPath));
    const rawDbBytes = fs.readFileSync(dbPath);
    assert.equal(rawDbBytes.includes(Buffer.from(secretProfile, 'utf8')), false);
    assert.equal(rawDbBytes.includes(Buffer.from(secretSummary, 'utf8')), false);
    assert.equal(rawDbBytes.includes(Buffer.from(secretTurn, 'utf8')), false);

    // Reopen and verify decryption + CRUD
    const reopened = new MemoryStore(dbPath, keyPath);
    assert.deepEqual(reopened.getProfile(), {
      称呼: 'Alex',
      喜好: secretProfile,
    });
    const summaries = reopened.getRecentSummaries(10);
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].id, summaryId);
    assert.equal(summaries[0].text, secretSummary);

    assert.equal(reopened.countRecentTurns('sess-1'), 1);
    assert.equal(reopened.getRecentTurns('sess-1')[0].content, secretTurn);

    // Test 2000-char cap with oversized data
    reopened.upsertProfile({
      近况: '正在推进一个非常复杂的开源项目。'.repeat(120),
    });
    for (let i = 0; i < 6; i++) {
      reopened.addSummary(`第${i + 1}次摘要：` + '聊了很多细节和计划。'.repeat(50));
    }
    const ctx = reopened.buildMemoryContext(2000);
    assert.ok(ctx.combinedText.length <= 2000);
    assert.ok(ctx.combinedText.length > 0);

    // Delete & reset
    assert.equal(reopened.deleteProfileKey('喜好'), true);
    assert.equal(reopened.deleteSummary(summaryId), true);
    reopened.resetAllMemory();
    assert.deepEqual(reopened.getProfile(), {});
    assert.equal(reopened.getRecentSummaries().length, 0);
    assert.equal(reopened.countRecentTurns(), 0);
    reopened.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('compressRecentTurns distills turns via mocked xAI fetch and deletes raw turns', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'liora-compress-test-'));
  try {
    const store = new MemoryStore(
      path.join(tmpDir, 'mem.db'),
      path.join(tmpDir, '.key'),
    );

    const empty = await compressRecentTurns(store, 'xai-key', 's1');
    assert.deepEqual(empty, { compressed: 0, skipped: true });

    store.addRecentTurn('s1', 'user', '最近喜欢喝耶加雪菲手冲，周五是我生日。');
    store.addRecentTurn('s1', 'assistant', '记下啦，周五提前祝你生日快乐。');
    store.addRecentTurn('s2', 'user', '另一个会话的未压缩消息');

    const mockFetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: '用户分享了自己喜欢手冲耶加雪菲，并提到周五生日。',
                  profile_updates: { 喜好: '手冲耶加雪菲', 重要日期: '周五生日', 禁忌: '' },
                }),
              },
            },
          ],
        }),
        { status: 200 },
      )) as typeof fetch;

    const result = await compressRecentTurns(store, 'xai-key', 's1', mockFetch);
    assert.equal(result.skipped, false);
    assert.equal(result.compressed, 2);
    assert.deepEqual(result.profileUpdatedKeys?.sort(), ['喜好', '重要日期'].sort());
    assert.equal(store.countRecentTurns('s1'), 0);
    assert.equal(store.countRecentTurns('s2'), 1);
    assert.deepEqual(store.getProfile(), {
      喜好: '手冲耶加雪菲',
      重要日期: '周五生日',
    });
    assert.equal(store.getRecentSummaries().length, 1);

    store.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('analyzeScreenFrame calls xAI vision API and returns concise summary', async () => {
  let capturedBody: Record<string, unknown> | null = null;
  const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body || '{}'));
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: '你正在 VS Code 里调试 TypeScript 构建配置，终端里有一条类型不匹配提示。',
            },
          },
        ],
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  const summary = await analyzeScreenFrame(
    'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
    'xai-vision-key',
    '刚才在看项目目录',
    mockFetch,
  );

  assert.ok(summary.includes('TypeScript'));
  assert.ok(capturedBody);
  const messages = capturedBody.messages as Array<{ content: unknown }>;
  assert.equal(messages.length, 2);

  await assert.rejects(
    () => analyzeScreenFrame('not-a-data-url', 'xai-key', undefined, mockFetch),
    /格式无效/,
  );
});
