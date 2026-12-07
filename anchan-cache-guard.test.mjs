import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const pluginPath = fileURLToPath(new URL('./anchan-cache-guard.js', import.meta.url));
const rawSource = fs.readFileSync(pluginPath, 'utf8');
const core = require(pluginPath);

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

// T1. 보안 · 최소 권한 검증
test('T1: Offline purity & zero replacer permission (uses addRisuScriptHandler)', () => {
  const codeWithoutComments = rawSource
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  assert.equal(/\bnativeFetch\s*\(/.test(codeWithoutComments), false);
  assert.equal(/\brisuFetch\s*\(/.test(codeWithoutComments), false);
  assert.equal(/\b(?:window\.|globalThis\.)?fetch\s*\(/.test(codeWithoutComments), false);
  assert.equal(/addRisuChatListener/.test(codeWithoutComments), false, 'Must not use addRisuChatListener (causes 3-day replacer popup)');
  assert.equal(/addRisuScriptHandler/.test(codeWithoutComments), true);
  assert.equal(rawSource.includes('//@display-name 캐시 감시관 안쨩'), true);
  for (const k of ['idle', 'angry', 'think', 'sleep']) {
    assert.equal(core.ANCHAN_HEADS[k].startsWith('data:image/webp;base64,'), true);
  }
});

// T2. 포맷 분류: OpenRouter Claude, Gemini thought/cachedContent, OpenAI tool_calls, Responses
test('T2: Request classification (OpenRouter Claude, Gemini thought/cachedContent, OpenAI tool_calls)', () => {
  const orClaude = core.classifyAndExtractRequest(
    JSON.stringify({
      model: 'anthropic/claude-sonnet-4.6',
      messages: [
        { role: 'system', content: 'RP system prompt' },
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: null, tool_calls: [{ id: 'c1', function: { name: 'roll', arguments: '{}' } }] },
      ],
    }),
    'https://openrouter.ai/api/v1/chat/completions'
  );
  assert.equal(orClaude.format, 'openai');
  assert.equal(orClaude.segments[2].text.includes('tool_calls'), true);

  const gem = core.classifyAndExtractRequest(
    JSON.stringify({
      cachedContent: 'cachedContents/abc123',
      systemInstruction: { parts: [{ text: 'Sys', cacheControl: { ttl: '1h' } }] },
      contents: [
        { role: 'user', parts: [{ text: 'hi' }] },
        { role: 'model', parts: [{ thought: true, thoughtSignature: 'sigXYZ', text: 'internal reasoning' }, { text: 'hello' }] },
      ],
    }),
    'https://custom-proxy.workers.dev/relay'
  );
  assert.equal(gem.format, 'gemini');
  assert.equal(gem.segments[0].role, 'explicit_cache');
  assert.equal(gem.segments[0].text, 'cachedContents/abc123');
  assert.equal(gem.segments[3].text.includes('[thought:sig='), true, 'thought branch must not be dead');
  assert.equal(gem.cacheControlCount, 2);
});

// T3. HypaMemory 장문 요약 보조 호출 필터링 & 짧은 RP 첫 턴 보존 & 수동 무시
test('T3: Long HypaMemory aux detection + short RP main + user ignoredModels', () => {
  const longHypa = core.classifyAndExtractRequest(
    JSON.stringify({
      model: 'gemini-flash',
      messages: [
        { role: 'system', content: 'Summarize the following conversation for HypaMemory.' },
        { role: 'user', content: '대화 내역... '.repeat(600) },
      ],
    }),
    'https://proxy.test/v1/chat/completions'
  );
  assert.equal(longHypa.totalChars > 4000, true);
  assert.equal(longHypa.isLikelyMain, false, 'Long HypaMemory summary must be classified as aux');

  const shortRp = core.classifyAndExtractRequest(
    JSON.stringify({
      model: 'claude-sonnet-4-6',
      system: 'You are Angela, a sharp-tongued maid.',
      messages: [{ role: 'user', content: '안녕?' }],
    }),
    'https://api.anthropic.com/v1/messages'
  );
  assert.equal(shortRp.isLikelyMain, true);

  const ignored = core.classifyAndExtractRequest(
    JSON.stringify({
      model: 'aux-translator-v1',
      messages: [
        { role: 'system', content: 'Normal system' },
        { role: 'user', content: 'Hi' },
      ],
    }),
    'https://proxy.test/v1/chat/completions',
    ['aux-translator-v1']
  );
  assert.equal(ignored.isLikelyMain, false);
});

// T4. Usage 파서 회귀 검증 (Anthropic SSE providerType, Gemini SSE cachedTokens 보존, DeepSeek, Error JSON, NaN)
test('T4: Usage parser (Anthropic SSE providerType, Gemini SSE cached preserved, DeepSeek, Error, NaN)', () => {
  const anthSse = [
    'data: {"type":"message_start","message":{"usage":{"input_tokens":400,"cache_creation_input_tokens":100,"cache_read_input_tokens":9500,"output_tokens":1}}}',
    'data: {"type":"message_delta","usage":{"output_tokens":280}}',
  ].join('\n');
  const uAnth = core.parseResponseUsage(anthSse);
  assert.equal(uAnth.providerType, 'anthropic', 'message_delta must not overwrite providerType to openai');
  assert.equal(uAnth.promptTokens, 10000);
  assert.equal(uAnth.cachedTokens, 9500);
  assert.equal(uAnth.outputTokens, 280);

  // Gemini SSE: 1st chunk has cachedContentTokenCount=8000, final chunk omits it
  const gemSse = [
    'data: {"usageMetadata":{"promptTokenCount":10000,"cachedContentTokenCount":8000,"candidatesTokenCount":10}}',
    'data: {"usageMetadata":{"promptTokenCount":10000,"candidatesTokenCount":250}}',
  ].join('\n');
  const uGem = core.parseResponseUsage(gemSse);
  assert.equal(uGem.cachedTokens, 8000, 'Omitted cachedContentTokenCount in later chunk must not wipe cachedTokens to 0');
  assert.equal(uGem.outputTokens, 250);

  // DeepSeek hit+miss without prompt_tokens
  const uDs = core.parseResponseUsage(
    JSON.stringify({ usage: { prompt_cache_hit_tokens: 3000, prompt_cache_miss_tokens: 1000, completion_tokens: 40 } })
  );
  assert.equal(uDs.found, true);
  assert.equal(uDs.promptTokens, 4000);
  assert.equal(uDs.hitPct, 75.0);

  // Error JSON
  const uErr = core.parseResponseUsage(JSON.stringify({ error: { message: 'Rate limit exceeded' } }));
  assert.equal(uErr.mode, 'api_error');
  assert.equal(uErr.errorMessage, 'Rate limit exceeded');

  // NaN guard
  const uNan = core.parseResponseUsage(JSON.stringify({ usage: { input_tokens: 'bad', cache_read_input_tokens: 2000, output_tokens: 10 } }));
  assert.equal(Number.isNaN(uNan.promptTokens), false);
});

// T5. Anthropic cache_control 브레이크포인트 뒤 변경 정상 판정 + cache_control=0 경고
test('T5: Anthropic cache_control breakpoint awareness + zero cache_control warning', () => {
  const prev = [
    { index: 0, role: 'system', label: 'System', text: 'STATIC_SYS_' + 'S'.repeat(1200), hasCachePoint: true },
    { index: 1, role: 'user', label: 'user #1', text: 'old turn', hasCachePoint: true },
    { index: 2, role: 'system', label: 'system #2', text: '[Author Note v1]', hasCachePoint: false },
    { index: 3, role: 'user', label: 'user #3', text: 'hi', hasCachePoint: false },
  ];
  const curr = [
    prev[0],
    prev[1],
    { index: 2, role: 'system', label: 'system #2', text: '[Author Note v2 - dynamic state!]', hasCachePoint: false },
    { index: 3, role: 'user', label: 'user #3', text: 'hi 2', hasCachePoint: false },
  ];
  const diff = core.computePrefixDiff(prev, curr, { format: 'anthropic', lastBpIdx: 1 });
  assert.equal(diff.afterBreakpoint, true);
  assert.equal(diff.causeCode, 'after_breakpoint_ok');

  // No cache_control warning on Anthropic
  const store = core.createSessionStore();
  const body1 = JSON.stringify({ model: 'claude-sonnet-4-6', system: 'A'.repeat(1200), messages: [{ role: 'user', content: 't1' }] });
  const body2 = JSON.stringify({ model: 'claude-sonnet-4-6', system: 'A'.repeat(1200), messages: [{ role: 'user', content: 't1' }, { role: 'assistant', content: 'r1' }, { role: 'user', content: 't2' }] });
  core.ingestFetchLogs(store, [
    { url: 'https://api.anthropic.com/v1/messages', status: 200, body: body2, response: 'Streaming' },
    { url: 'https://api.anthropic.com/v1/messages', status: 200, body: body1, response: 'Streaming' },
  ], 'chatA');
  const st = core.evaluateGuardStatus(store.history, { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: true }, 'chatA');
  assert.equal(st.noCacheControlWarn, true);
  assert.equal(st.pillText, 'BP0');
});

// T6. 범인 로어북 항목 이름 자동 특정 & 세그먼트 맵
test('T6: Automatic lorebook culprit identification + segment map', () => {
  const lorebooks = [
    { comment: '세계관 기본 설정', content: '이 도시는 황혼의 탑 아래에 세워진 거대 도시이다.' },
    { comment: '상태창 가이드', content: '[STATUS_PANEL_RULE] 매 응답 말미에 현재 호감도와 피로도를 출력하라.' },
  ];
  const prev = [
    { index: 0, role: 'system', label: 'System', text: 'Base system prompt text here.' },
    { index: 1, role: 'user', label: 'user #1', text: '안녕' },
  ];
  const curr = [
    { index: 0, role: 'system', label: 'System', text: 'Base system prompt text here.' },
    { index: 1, role: 'system', label: 'system #2', text: '[STATUS_PANEL_RULE] 매 응답 말미에 현재 호감도와 피로도를 출력하라.' },
    { index: 2, role: 'user', label: 'user #2', text: '안녕' },
    { index: 3, role: 'assistant', label: 'assistant #3', text: '반가워' },
  ];
  const diff = core.computePrefixDiff(prev, curr, { format: 'openai', lastBpIdx: -1, lorebookEntries: lorebooks });
  assert.equal(diff.culpritLorebook, '상태창 가이드');
  assert.equal(diff.causeLabel.includes('상태창 가이드'), true);
  assert.equal(diff.segmentMap[1].state, 'broken');
});

// T7. 리롤 보존 + HTTP 429 분리 + Clear 워터마크 부활 차단 + 이중 로그 병합
test('T7: Reroll preservation, HTTP 429 isolation, Clear watermark, adjacent dedup', () => {
  const store = core.createSessionStore();
  const body1 = JSON.stringify({ model: 'gpt-5', messages: [{ role: 'system', content: 'S'.repeat(1200) }, { role: 'user', content: 'hello' }] });
  const okRes1 = JSON.stringify({ usage: { prompt_tokens: 3000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 0 } } });
  const okRes2 = JSON.stringify({ usage: { prompt_tokens: 3000, completion_tokens: 60, prompt_tokens_details: { cached_tokens: 2850 } } });
  const err429 = JSON.stringify({ error: { message: '429 Too Many Requests' } });

  // 1차 요청 (이중 스트림 로그 + 429 실패 + 동일 프롬프트 리롤 2회)
  const logs1 = [
    { url: 'https://api.openai.com/v1/chat/completions', status: 200, body: body1, response: okRes1 },
  ];
  core.ingestFetchLogs(store, logs1, 'c1');
  assert.equal(store.history.length, 1);

  // 동일 body1로 리롤 -> 새 턴으로 기록되고 95% 히트 포착!
  const logs2 = [
    { url: 'https://api.openai.com/v1/chat/completions', status: 200, body: body1, response: okRes2 },
    ...logs1,
  ];
  core.ingestFetchLogs(store, logs2, 'c1');
  assert.equal(store.history.length, 2, 'Reroll with same body must NOT be dropped');
  assert.equal(store.history[0].isReroll, true);
  assert.equal(store.history[0].usage.hitPct, 95.0);

  // HTTP 429 실패 추가 -> 에러로 분리, 스트릭 오염 X
  const logs3 = [
    { url: 'https://api.openai.com/v1/chat/completions', status: 429, body: body1, response: err429 },
    ...logs2,
  ];
  core.ingestFetchLogs(store, logs3, 'c1');
  assert.equal(store.history[0].isError, true);

  // Clear 워터마크 후 동일 logs3 재스캔 -> 과거 3건 부활 0건!
  core.markClearWatermark(store, logs3);
  assert.equal(store.history.length, 0);
  const resAfterClear = core.ingestFetchLogs(store, logs3, 'c1');
  assert.equal(resAfterClear.added, 0);
  assert.equal(store.history.length, 0, 'Cleared logs must NEVER resurrect');

  // 인접 이중 스트림 로그 병합 검증
  const bodyNew = JSON.stringify({ model: 'gpt-5', stream: true, messages: [{ role: 'system', content: 'S'.repeat(1200) }, { role: 'user', content: 'after clear' }] });
  const logs4 = [
    { url: 'https://api.openai.com/v1/chat/completions', status: 200, body: bodyNew, response: 'Streaming' },
    { url: 'https://api.openai.com/v1/chat/completions', status: undefined, body: bodyNew, response: 'Streamed Fetch' },
    ...logs3,
  ];
  core.ingestFetchLogs(store, logs4, 'c1');
  assert.equal(store.history.length, 1, 'Only new turn after clear, merged from Streamed Fetch + Streaming pair');
  assert.equal(store.history[0].usage.mode, 'stream_opaque');
});

// T8. 스트리밍 전환 시 과거 lowStreak 고착 해제 + 채팅방별 격리 + Opus 4.5 최소 4096토큰
test('T8: Streaming transition unsticks stale lowStreak + chatKey isolation + Opus 4096 min tokens', () => {
  const cfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: true, ttlMode: 'auto' };
  const store = core.createSessionStore();
  const sys = 'STABLE_SYS_' + 'X'.repeat(1800);

  const mk = (turn, cached, rawRes, model = 'claude-sonnet-4-6') => ({
    url: 'https://api.anthropic.com/v1/messages',
    status: 200,
    body: JSON.stringify({
      model,
      system: [{ type: 'text', text: sys, cache_control: { type: 'ephemeral' } }],
      messages: Array.from({ length: turn * 2 + 1 }, (_, i) => ({
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `msg ${i}`,
      })),
    }),
    response:
      rawRes ??
      JSON.stringify({
        usage: { input_tokens: 5000 - cached, cache_read_input_tokens: cached, cache_creation_input_tokens: 0, output_tokens: 40 },
      }),
  });

  // 턴 0(기준) + 턴 1,2,3 연속 저적중(10%) -> 경보 발동
  const logs = [mk(3, 500), mk(2, 500), mk(1, 500), mk(0, 0)];
  core.ingestFetchLogs(store, logs, 'botA:chat1');
  let st = core.evaluateGuardStatus(store.history, cfg, 'botA:chat1');
  assert.equal(st.lowStreak, 3);
  assert.equal(st.severity, 'warn');

  // 턴 4: 스트리밍 전환(프리픽스 100% 정상) -> 과거 비스트리밍 lowStreak 빨간 경보 고착 해제!
  const logsStream = [mk(4, 0, 'Streaming'), ...logs];
  core.ingestFetchLogs(store, logsStream, 'botA:chat1');
  st = core.evaluateGuardStatus(store.history, cfg, 'botA:chat1');
  assert.equal(st.severity, 'ok', 'Switching to healthy streaming turn must not stay stuck in old red kv_drop alert');
  assert.equal(st.pillText, 'PF100');

  // 다른 봇(botB:chat1) 첫 턴 -> botA 스트릭과 격리
  const bodyB = JSON.stringify({ model: 'claude-opus-4-5', system: [{ type: 'text', text: 'B'.repeat(1200), cache_control: { type: 'ephemeral' } }], messages: [{ role: 'user', content: 'hi' }] });
  core.ingestFetchLogs(
    store,
    [
      {
        url: 'https://api.anthropic.com/v1/messages',
        status: 200,
        body: bodyB,
        response: JSON.stringify({ usage: { input_tokens: 3000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 20 } }),
      },
      ...logsStream,
    ],
    'botB:chat1'
  );
  const stB = core.evaluateGuardStatus(store.history, cfg, 'botB:chat1');
  assert.equal(stB.lowStreak, 0, 'Opus 4.5 under 4096 tokens & baseline turn must not trigger lowStreak');
});

// T9. UTF-16 서로게이트 페어(이모지) 안전 분할
test('T9: UTF-16 surrogate pair safe highlighting (emoji diff without broken chars)', () => {
  const hl = core.highlightDiffPair('상태: 😀 완료', '상태: 😁 완료');
  assert.equal(hl.prevHtml.includes('\uFFFD'), false);
  assert.equal(hl.currHtml.includes('\uFFFD'), false);
  assert.equal(hl.prevHtml.includes('<span class="ag-diff-del">😀</span>'), true);
  assert.equal(hl.currHtml.includes('<span class="ag-diff-ins">😁</span>'), true);
});

// T10. 절감 금액($) · TTL 카운트다운 · 안전 마스킹 진단서
test('T10: Cost savings USD, TTL countdown, and privacy-masked diagnostic report', () => {
  const sampleEntry = {
    format: 'anthropic',
    model: 'claude-sonnet-4-6',
    urlHost: 'my-secret-proxy.myhome.ts.net',
    cacheControlCount: 2,
    cacheControlTtl: '5m',
    ts: Date.now() - 60 * 1000,
    isLikelyMain: true,
    isError: false,
    usage: { found: true, promptTokens: 100000, cachedTokens: 90000, cacheCreationTokens: 0, hitPct: 90.0 },
    diff: {
      comparable: true,
      prefixMatchPct: 100,
      causeLabel: '정상 누적',
      firstDiff: { segIndex: 0, role: 'system', charOffset: 10, prevSnippet: 'SECRET_NSFW_CHAT_TEXT', currSnippet: 'SECRET_2' },
    },
  };
  const cost = core.estimateTurnCostMetrics(sampleEntry);
  // 90k cached on Sonnet ($3 -> $0.3, save $2.7/1M) = $0.243
  assert.equal(Math.abs(cost.savedUsd - 0.243) < 0.001, true);

  const ttl = core.computeTtlInfo(sampleEntry, 'auto', Date.now());
  assert.equal(ttl.expired, false);
  assert.equal(ttl.remainingMs > 200000, true);

  const st = core.evaluateGuardStatus([sampleEntry], { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: false, ttlMode: 'auto' });
  const report = core.buildSafeDiagnosticReport([sampleEntry], st, { cacheWarnStreak: 3 });
  assert.equal(report.includes('my-secret-proxy.myhome.ts.net'), false, 'Private proxy host must be masked');
  assert.equal(report.includes('SECRET_NSFW_CHAT_TEXT'), false, 'Chat snippets must NEVER leak into shareable report');
  assert.equal(report.includes('마스킹됨'), true);
});

// T11. parseIntArg(0) 폴백 검증
test('T11: RisuAI int arg default 0 fallback', () => {
  assert.equal(core.parseIntArg(0, 30, 5, 95), 30);
  assert.equal(core.parseIntArg('0', 3, 1, 10), 3);
  assert.equal(core.parseIntArg('', 70, 20, 99), 70);
  assert.equal(core.parseIntArg(45, 30, 5, 95), 45);
});

// T12. [P0-1 회귀] 웹리스 스트리밍 리롤 2연속 (Streamed Fetch + Streaming 쌍 x 2) 보존
test('T12: Web streaming reroll (Streamed Fetch + Streaming pair x 2) must preserve both turns', () => {
  const store = core.createSessionStore();
  const body = JSON.stringify({ model: 'gpt-5', stream: true, messages: [{ role: 'system', content: 'S'.repeat(1200) }, { role: 'user', content: 'same prompt' }] });
  const logs = [
    // 리롤 2차 턴 (최신, index 0~1)
    { url: 'https://api.openai.com/v1/chat/completions', status: 200, body, response: 'Streaming' },
    { url: 'https://api.openai.com/v1/chat/completions', status: undefined, body, response: 'Streamed Fetch' },
    // 1차 턴 (index 2~3)
    { url: 'https://api.openai.com/v1/chat/completions', status: 200, body, response: 'Streaming' },
    { url: 'https://api.openai.com/v1/chat/completions', status: undefined, body, response: 'Streamed Fetch' },
  ];
  core.ingestFetchLogs(store, logs, 'room1');
  assert.equal(store.history.length, 2, 'Streaming reroll must NOT be swallowed into first turn');
  assert.equal(store.history[0].isReroll, true);
});

// T13. [P1-2 회귀] Clear 워터마크 자동 감쇠 (20로그 윈도우 밖으로 밀린 뒤 동일 프롬프트 재사용 허용)
test('T13: Clear watermark decays automatically once cleared logs leave the 20-log window', () => {
  const store = core.createSessionStore();
  const bodyA = JSON.stringify({ model: 'gpt-5', messages: [{ role: 'system', content: 'A'.repeat(1200) }, { role: 'user', content: 'start' }] });
  const ok = JSON.stringify({ usage: { prompt_tokens: 2500, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 0 } } });
  core.markClearWatermark(store, [{ url: 'https://api.openai.com/v1/chat/completions', status: 200, body: bodyA, response: ok }]);
  // 다른 20개 로그가 밀고 들어와 bodyA가 윈도우에서 사라짐
  const otherLogs = Array.from({ length: 20 }, (_, i) => ({
    url: 'https://api.openai.com/v1/chat/completions',
    status: 200,
    body: JSON.stringify({ model: 'gpt-5', messages: [{ role: 'system', content: 'B'.repeat(1200) }, { role: 'user', content: `other-${i}` }] }),
    response: ok,
  }));
  core.ingestFetchLogs(store, otherLogs, 'room1');
  assert.equal(Object.keys(store.clearWatermarkCounts).length, 0, 'Expired clear watermark must be purged');
  // 나중에 bodyA로 새 채팅 시작 시 정상 인제스트!
  const res = core.ingestFetchLogs(store, [{ url: 'https://api.openai.com/v1/chat/completions', status: 200, body: bodyA, response: ok }, ...otherLogs.slice(0, 19)], 'room2');
  assert.equal(res.added, 1);
});

// T14. [P1-4 회귀] 로어북 비활성화(제거) 시 다음 로어북을 삽입으로 오지목하지 않음 + folder 스킵
test('T14: Lorebook deactivation inside System identifies removed entry (not innocent next entry)', () => {
  const lorebooks = [
    { comment: '폴더명', mode: 'folder', content: '[LORE_A_REMOVED] 첫 번째 로어북 본문입니다.' },
    { comment: '로어북 A', content: '[LORE_A_REMOVED] 첫 번째 로어북 본문입니다. 매우 중요한 세계관 규칙.' },
    { comment: '로어북 B', content: '[LORE_B_STAYS] 두 번째 로어북 본문입니다. 계속 켜져 있는 항목.' },
  ];
  const prev = [
    {
      index: 0,
      role: 'system',
      label: 'System',
      text: 'HEADER\n[LORE_A_REMOVED] 첫 번째 로어북 본문입니다. 매우 중요한 세계관 규칙.\n[LORE_B_STAYS] 두 번째 로어북 본문입니다. 계속 켜져 있는 항목.\nFOOTER',
    },
  ];
  const curr = [
    {
      index: 0,
      role: 'system',
      label: 'System',
      text: 'HEADER\n[LORE_B_STAYS] 두 번째 로어북 본문입니다. 계속 켜져 있는 항목.\nFOOTER',
    },
  ];
  const diff = core.computePrefixDiff(prev, curr, { format: 'openai', lastBpIdx: -1, lorebookEntries: lorebooks });
  assert.equal(diff.culpritLorebook, '로어북 A', 'Must identify deactivated Lorebook A, not Lorebook B or folder');
  assert.equal(diff.culpritAction, 'removed');
  assert.equal(diff.causeCode, 'removed_block');
});

// T15. [P1-5 회귀] 기준 턴 0% 오출력 방지 + 빈 새 채팅방 격리 + no_bp 고정 alertId
test('T15: Baseline 0% message, empty new chat isolation, and stable no_bp alertId', () => {
  const cfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: true, ttlMode: 'auto' };
  const store = core.createSessionStore();
  const body1 = JSON.stringify({ model: 'gpt-5', messages: [{ role: 'system', content: 'S'.repeat(1200) }, { role: 'user', content: 'first' }] });
  core.ingestFetchLogs(
    store,
    [{ url: 'https://api.openai.com/v1/chat/completions', status: 200, body: body1, response: JSON.stringify({ usage: { prompt_tokens: 3000, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 0 } } }) }],
    'char1:chat1'
  );
  const stBase = core.evaluateGuardStatus(store.history, cfg, 'char1:chat1');
  assert.equal(stBase.pillText, '기준');
  assert.equal(stBase.shortTitle.includes('빵빵'), false, 'Baseline 0% must NOT say 캐시 파이프 빵빵함니다');

  // 아직 0턴인 새 채팅방 char2:chat1으로 이동 -> char1 경보/상태 누출 금지
  const stEmpty = core.evaluateGuardStatus(store.history, cfg, 'char2:chat1');
  assert.equal(stEmpty.mood, 'sleep');
  assert.equal(stEmpty.severity, 'idle');
});

// T16. Gemini Interactions API 요청(system_instruction + user_input/model_output) 및 usage(total_cached_tokens) 파싱
test('T16: Gemini Interactions API request & total_cached_tokens usage parsing', () => {
  const reqBody = JSON.stringify({
    model: 'gemini-4-neon',
    system_instruction: 'S'.repeat(2000),
    input: [
      { type: 'user_input', content: [{ type: 'text', text: '안녕' }] },
      { type: 'model_output', content: [{ type: 'text', text: '반갑습니다' }] },
      { type: 'user_input', content: [{ type: 'text', text: '오늘 어때?' }] },
    ],
    generation_config: { max_output_tokens: 4096 },
    stream: true,
  });
  const req = core.classifyAndExtractRequest(reqBody, 'https://generativelanguage.googleapis.com/v1/interactions', []);
  assert.ok(req, 'Gemini Interactions request must be recognized');
  assert.equal(req.format, 'gemini_interactions');
  assert.equal(req.segmentCount, 4);
  assert.equal(req.segments[0].role, 'system');
  assert.equal(req.isLikelyMain, true);

  const sseResp =
    'data: {"type":"interaction.complete","interaction":{"usage":{"total_input_tokens":5000,"total_cached_tokens":4000,"total_output_tokens":200,"total_thought_tokens":150}}}\n\n';
  const usage = core.parseResponseUsage(sseResp);
  assert.equal(usage.found, true);
  assert.equal(usage.providerType, 'gemini');
  assert.equal(usage.promptTokens, 5000);
  assert.equal(usage.cachedTokens, 4000);
  assert.equal(usage.hitPct, 80);
});

// T17. 이중 JSON 문자열 · 프록시 stringified body · 객체 log.body · 잡로그 30건 뒤 LLM 요청 포착
test('T17: Double-encoded JSON, proxy stringified body, object body, and buried LLM log behind 30 noise logs', () => {
  const inner = JSON.stringify({
    model: 'claude-sonnet-4-5',
    messages: [
      { role: 'system', content: 'System prompt '.repeat(120) },
      { role: 'user', content: 'hello' },
    ],
  });
  const doubleEncoded = JSON.stringify(inner);
  const req1 = core.classifyAndExtractRequest(doubleEncoded, 'https://custom-proxy.example/v1/messages', []);
  assert.ok(req1 && req1.format === 'anthropic');

  const proxyWrapped = JSON.stringify({ target: 'https://api.anthropic.com/v1/messages', body: inner });
  const req2 = core.classifyAndExtractRequest(proxyWrapped, 'https://my-proxy.example/relay', []);
  assert.ok(req2 && req2.format === 'anthropic');

  const store = core.createSessionStore();
  const noiseLogs = Array.from({ length: 30 }, (_, i) => ({
    url: `https://noise.example/ping/${i}`,
    status: 200,
    body: JSON.stringify({ ping: i }),
    response: '{"ok":true}',
  }));
  const realLog = {
    url: 'https://custom-proxy.example/relay',
    status: 200,
    body: { model: 'gpt-5', messages: [{ role: 'system', content: 'S'.repeat(1200) }, { role: 'user', content: 'hi' }] },
    response: JSON.stringify({ usage: { prompt_tokens: 2400, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 1800 } } }),
  };
  core.ingestFetchLogs(store, [...noiseLogs, realLog], 'chat-buried');
  assert.equal(store.history.length, 1, 'LLM log buried behind 30 noise logs must still be detected');
  assert.equal(store.history[0].usage.hitPct, 75);
});

// T18. 한국어 Squash 프리셋(번역기 말투 금지·요약하지 말고) 오탐 방지 + 진짜 보조 요청 분류 유지
test('T18: Korean Squash RP prompt with "번역기 말투 금지" is NOT misclassified as auxiliary', () => {
  const squashRp = JSON.stringify({
    model: 'gemini-4-neon',
    contents: [
      {
        role: 'user',
        parts: [{ text: '[규칙] 어색한 번역기 말투 금지. 장면을 요약하지 말고 세밀하게 묘사하라.\n' + 'RP 본문 '.repeat(400) }],
      },
      { role: 'model', parts: [{ text: '그녀는 창밖을 바라보았다.' }] },
    ],
  });
  const reqMain = core.classifyAndExtractRequest(squashRp, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:streamGenerateContent', []);
  assert.ok(reqMain);
  assert.equal(reqMain.isAutoAux, false);
  assert.equal(reqMain.isLikelyMain, true);

  const realAux = JSON.stringify({
    model: 'gemini-4-hydrogen',
    contents: [{ role: 'user', parts: [{ text: '다음 텍스트를 자연스럽게 한국어로 번역해 주세요:\nHello world.' }] }],
  });
  const reqAux = core.classifyAndExtractRequest(realAux, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent', []);
  assert.ok(reqAux);
  assert.equal(reqAux.isAutoAux, true);
  assert.equal(reqAux.isLikelyMain, false);
});

// T19. 미인식 로그 진단 샘플 마스킹 및 원문 비노출 검증
test('T19: Unrecognized log diagnostic samples mask private host and omit body content', () => {
  const store = core.createSessionStore();
  core.ingestFetchLogs(
    store,
    [
      {
        url: 'https://my-secret-proxy.tail1234.ts.net/v1/weird-endpoint',
        status: 200,
        body: JSON.stringify({ secret_prompt: 'PRIVATE_CHAT_TEXT_NEVER_LEAK', custom_field: 123 }),
        response: '{"ok":true}',
      },
    ],
    'chat-diag'
  );
  assert.equal(store.diagnostics.rawLogCount, 1);
  assert.equal(store.diagnostics.unrecognizedCount, 1);
  assert.equal(store.diagnostics.unrecognizedSamples.length, 1);
  const sample = store.diagnostics.unrecognizedSamples[0];
  assert.ok(sample.includes('[커스텀 프록시/사설 호스트 마스킹됨]'), 'Private host must be masked');
  assert.ok(sample.includes('secret_prompt'), 'Top-level key names should help diagnosis');
  assert.equal(sample.includes('PRIVATE_CHAT_TEXT_NEVER_LEAK'), false, 'Prompt values must never leak');
});

// T20. NAI 이미지 생성(nai-diffusion-5-full 등)이 OpenAI Responses 메인 채팅으로 오분류되어 프리픽스 비교를 깨지 않도록 원천 제외
test('T20: NovelAI image generation and non-chat media requests are excluded from LLM tracking', () => {
  const naiBody = JSON.stringify({
    input: '1girl, masterpiece, best quality, artist:test',
    model: 'nai-diffusion-5-full',
    action: 'generate',
    parameters: { width: 832, height: 1216, steps: 28, sampler: 'k_euler_ancestral' },
  });
  // 직접 호출 + 사설 프록시 경유 모두 제외되어야 함
  assert.equal(core.classifyAndExtractRequest(naiBody, 'https://image.novelai.net/ai/generate-image', []), null);
  assert.equal(core.classifyAndExtractRequest(naiBody, 'https://my-proxy.example/relay', []), null);

  const store = core.createSessionStore();
  const sys = 'System prompt '.repeat(200);
  const g1 = JSON.stringify({ model: 'gemini-4-carbon', contents: [{ role: 'user', parts: [{ text: sys + '\nTurn 1' }] }] });
  const g2 = JSON.stringify({ model: 'gemini-4-carbon', contents: [{ role: 'user', parts: [{ text: sys + '\nTurn 1' }] }, { role: 'model', parts: [{ text: 'Reply 1' }] }, { role: 'user', parts: [{ text: 'Turn 2' }] }] });
  core.ingestFetchLogs(
    store,
    [
      { url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent', status: 200, body: g2, response: JSON.stringify({ usageMetadata: { promptTokenCount: 4000, cachedContentTokenCount: 3500, candidatesTokenCount: 100 } }) },
      { url: 'https://image.novelai.net/ai/generate-image', status: 200, body: naiBody, response: 'Uint8Array Response' },
      { url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent', status: 200, body: g1, response: JSON.stringify({ usageMetadata: { promptTokenCount: 3600, cachedContentTokenCount: 0, candidatesTokenCount: 100 } }) },
    ],
    'room-nai'
  );
  assert.equal(store.history.length, 2, 'NAI image generation must not enter chat history');
  assert.equal(store.history[0].diff.prefixMatchPct, 100, 'Gemini turn 2 must still compare cleanly against turn 1');
});

// T21. 같은 모델(gemini-4-carbon)을 쓰는 장문 V5 Analyzer(삽화/장면 분석기)가 메인 RP 레인을 오염시키지 않음
test('T21: Long V5 Analyzer call on same model is classified as aux and never breaks main RP prefix', () => {
  const store = core.createSessionStore();
  const sysMain = '# System - AI\'s role for this session - This is private roleplaying-storytelling.\n' + 'World rule '.repeat(400);
  const turn1 = JSON.stringify({
    model: 'gemini-4-carbon',
    systemInstruction: { parts: [{ text: sysMain }] },
    contents: [{ role: 'user', parts: [{ text: '첫 번째 대사입니다.' }] }],
  });
  const v5Analyzer = JSON.stringify({
    model: 'gemini-4-carbon',
    systemInstruction: { parts: [{ text: '# V5 Analyzer Use only analyzer_catalog/response_contract. Current scene evidence\n' + 'Catalog '.repeat(600) }] },
    contents: [{ role: 'user', parts: [{ text: '장면 분석 데이터 '.repeat(400) }] }],
  });
  const turn2 = JSON.stringify({
    model: 'gemini-4-carbon',
    systemInstruction: { parts: [{ text: sysMain }] },
    contents: [
      { role: 'user', parts: [{ text: '첫 번째 대사입니다.' }] },
      { role: 'model', parts: [{ text: '응답 1입니다.' }] },
      { role: 'user', parts: [{ text: '두 번째 대사입니다.' }] },
    ],
  });
  const ok1 = JSON.stringify({ usageMetadata: { promptTokenCount: 14500, cachedContentTokenCount: 0, candidatesTokenCount: 500 } });
  const ok2 = JSON.stringify({ usageMetadata: { promptTokenCount: 15200, cachedContentTokenCount: 13800, candidatesTokenCount: 500 } });
  const url = 'https://aiplatform.googleapis.com/v1/projects/p/locations/global/publishers/google/models/gemini-4-carbon:generateContent';
  core.ingestFetchLogs(
    store,
    [
      { url, status: 200, body: turn2, response: ok2 },
      { url, status: 200, body: v5Analyzer, response: ok1 },
      { url, status: 200, body: turn1, response: ok1 },
    ],
    'chat-v5'
  );
  const mains = store.history.filter((h) => h.isLikelyMain);
  const auxs = store.history.filter((h) => !h.isLikelyMain);
  assert.equal(mains.length, 2);
  assert.equal(auxs.length, 1, 'V5 Analyzer must be auto-classified as auxiliary');
  assert.equal(mains[0].diff.prefixMatchPct, 100, 'Main Turn 2 must compare against Main Turn 1 with 100% prefix');
});

// T22. 다중 프롬프트 레인 보호: 미지의 이질 플러그인 끼어들기 격리 vs 진짜 프리셋 교체/맨앞 동적 매크로는 100% 파손 경보!
test('T22: Multi-lane protection isolates unknown alien plugin calls while still catching real preset swap & leading macro break', () => {
  const store = core.createSessionStore();
  const url = 'https://api.openai.com/v1/chat/completions';
  const ok = JSON.stringify({ usage: { prompt_tokens: 4000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 3000 } } });
  const main1 = JSON.stringify({
    model: 'gpt-5',
    messages: [
      { role: 'system', content: 'MAIN_RP_HEADER ' + 'Stable rules block '.repeat(80) },
      { role: 'user', content: 'Hello, this is turn one of our actual roleplay story.' },
    ],
  });
  const unknownAlienPlugin = JSON.stringify({
    model: 'gpt-5',
    messages: [
      { role: 'system', content: 'CUSTOM_SIDE_WIDGET_ENGINE ' + 'Unrelated sidebar generator '.repeat(80) },
      { role: 'user', content: 'Generate unrelated inventory stats card for sidebar UI.' },
    ],
  });
  const main2 = JSON.stringify({
    model: 'gpt-5',
    messages: [
      { role: 'system', content: 'MAIN_RP_HEADER ' + 'Stable rules block '.repeat(80) },
      { role: 'user', content: 'Hello, this is turn one of our actual roleplay story.' },
      { role: 'assistant', content: 'Nice to meet you in this story.' },
      { role: 'user', content: 'Let us continue.' },
    ],
  });
  // 진짜 프리셋 통째 교체 (시스템 100% 다름, 하지만 대화 세그먼트 일치!)
  const main3PresetSwapped = JSON.stringify({
    model: 'gpt-5',
    messages: [
      { role: 'system', content: 'BRAND_NEW_COMPLETELY_DIFFERENT_PRESET ' + 'New instructions '.repeat(80) },
      { role: 'user', content: 'Hello, this is turn one of our actual roleplay story.' },
      { role: 'assistant', content: 'Nice to meet you in this story.' },
      { role: 'user', content: 'Let us continue.' },
      { role: 'assistant', content: 'Sure!' },
      { role: 'user', content: 'Turn 3' },
    ],
  });
  core.ingestFetchLogs(
    store,
    [
      { url, status: 200, body: main3PresetSwapped, response: ok },
      { url, status: 200, body: main2, response: ok },
      { url, status: 200, body: unknownAlienPlugin, response: ok },
      { url, status: 200, body: main1, response: ok },
    ],
    'chat-lanes'
  );
  // history는 최신순: [main3PresetSwapped, main2, unknownAlienPlugin, main1]
  assert.equal(store.history[2].diff.causeCode, 'baseline', 'Alien plugin gets its own baseline lane without corrupting main RP');
  assert.equal(store.history[1].diff.prefixMatchPct, 100, 'Main Turn 2 still matches Main Turn 1 at 100% despite alien plugin in between');
  assert.equal(store.history[0].diff.comparable, true, 'Real preset swap on same conversation MUST still compare against Main Turn 2');
  assert.ok(store.history[0].diff.prefixMatchPct < 10, 'Real preset swap must trigger low prefixMatchPct');
});

// T23. Depth 고정 주입 로어북 이동(depth_shifted) + CBS {{char}} 매크로 치환 로어북 이름 자동 특정
test('T23: Depth-shifted lorebook with {{char}} macro is accurately diagnosed as depth_shifted with culprit name', () => {
  const lorebooks = [
    {
      comment: '유서 행동 지침',
      content: '# Additional Information/Rule for {{char}}\nAlways keep tone consistent and track character mood carefully.',
    },
  ];
  const depthText = '# Additional Information/Rule for 유서\nAlways keep tone consistent and track character mood carefully.';
  const prev = [
    { index: 0, role: 'system', label: 'System', text: 'SYS' },
    { index: 1, role: 'user', label: 'u1', text: 'Turn 1 user' },
    { index: 2, role: 'model', label: 'm1', text: 'Turn 1 model' },
    { index: 3, role: 'user', label: 'u2', text: depthText },
    { index: 4, role: 'user', label: 'u3', text: 'Turn 2 user' },
    { index: 5, role: 'model', label: 'm2', text: 'Turn 2 model' },
  ];
  const curr = [
    { index: 0, role: 'system', label: 'System', text: 'SYS' },
    { index: 1, role: 'user', label: 'u1', text: 'Turn 1 user' },
    { index: 2, role: 'model', label: 'm1', text: 'Turn 1 model' },
    { index: 3, role: 'user', label: 'u2', text: 'Turn 2 user' },
    { index: 4, role: 'model', label: 'm2', text: 'Turn 2 model' },
    { index: 5, role: 'user', label: 'u3', text: depthText },
    { index: 6, role: 'user', label: 'u4', text: 'Turn 3 user' },
    { index: 7, role: 'model', label: 'm3', text: 'Turn 3 model' },
  ];
  const diff = core.computePrefixDiff(prev, curr, { format: 'gemini', lastBpIdx: -1, lorebookEntries: lorebooks });
  assert.equal(diff.causeCode, 'depth_shifted');
  assert.equal(diff.culpritLorebook, '유서 행동 지침');
  assert.ok(diff.causeLabel.includes('#4 → #6'));

  // 로어북 목록이 없어도 첫 줄 헤더 힌트를 표시해야 함
  const diffNoLb = core.computePrefixDiff(prev, curr, { format: 'gemini', lastBpIdx: -1, lorebookEntries: null });
  assert.equal(diffNoLb.causeCode, 'depth_shifted');
  assert.ok(diffNoLb.causeLabel.includes('# Additional Information/Rule for 유서'));
});

// T24. user+model 2개 쌍 슬라이딩 윈도우 & AC2 장기기억 날짜 블록을 동적 매크로가 아닌 dynamic_memory로 정확히 판정
test('T24: Two-message sliding window & AC2 memory block with dates diagnosed accurately', () => {
  const prevSw = [
    { index: 0, role: 'system', label: 'System', text: 'SYS' },
    { index: 1, role: 'user', label: 'u1', text: 'Old user 1' },
    { index: 2, role: 'model', label: 'm1', text: 'Old model 1' },
    { index: 3, role: 'user', label: 'u2', text: 'Msg user 2' },
    { index: 4, role: 'model', label: 'm2', text: 'Msg model 2' },
    { index: 5, role: 'user', label: 'u3', text: 'Msg user 3' },
  ];
  const currSw = [
    { index: 0, role: 'system', label: 'System', text: 'SYS' },
    { index: 1, role: 'user', label: 'u1', text: 'Msg user 2' },
    { index: 2, role: 'model', label: 'm1', text: 'Msg model 2' },
    { index: 3, role: 'user', label: 'u2', text: 'Msg user 3' },
    { index: 4, role: 'model', label: 'm2', text: 'Msg model 3' },
    { index: 5, role: 'user', label: 'u3', text: 'Msg user 4' },
  ];
  const diffSw = core.computePrefixDiff(prevSw, currSw, { format: 'gemini', lastBpIdx: -1, lorebookEntries: null });
  assert.equal(diffSw.causeCode, 'sliding_window');

  const prevAc2 = [
    { index: 0, role: 'system', label: 'System', text: 'HEADER...\n[Archive Center: records of earlier turns of this story | 1937514b096287e7] - (T202, 2026/03/18) fact/경계 유서' },
    { index: 1, role: 'user', label: 'u1', text: 'hello' },
  ];
  const currAc2 = [
    { index: 0, role: 'system', label: 'System', text: 'HEADER...\n[Archive Center: records of earlier turns of this story | 8c560e20a8651b24] - (T205, 2026/03/18) fact/상태 백월' },
    { index: 1, role: 'user', label: 'u1', text: 'hello' },
  ];
  const diffAc2 = core.computePrefixDiff(prevAc2, currAc2, { format: 'gemini', lastBpIdx: -1, lorebookEntries: null });
  assert.equal(diffAc2.causeCode, 'dynamic_memory');
});

// T25. Gemini 4 (프로모션/정가) · Claude 4.6 Opus · GPT-5 분할 · 최소캐시토큰 · 순절감/출력요금 · usageSuspicious 제외 검증
test('T25: Accurate Gemini 4 promo/post-promo, Claude 4.6 Opus, GPT-5 split, min tokens, output/net cost, suspicious filter', () => {
  const promoTime = Date.UTC(2026, 10, 24, 0, 0, 0); // 2026-11-24 (before Dec 1, 2026)
  const postCarbonTime = Date.UTC(2026, 11, 2, 0, 0, 0); // 2026-12-02 (after Dec 1, 2026)
  const promo38Time = Date.UTC(2026, 11, 15, 0, 0, 0); // 2026-12-15 (before Jan 1, 2027)
  const post38Time = Date.UTC(2027, 0, 2, 0, 0, 0); // 2027-01-02 (after Jan 1, 2027)

  // Gemini 4 Carbon/Argon promo vs post-promo (including 4.0 alias)
  const pCarbonPromo = core.getPricingForModel('gemini-4-carbon', 'gemini', promoTime);
  assert.equal(pCarbonPromo.in, 2.0);
  assert.equal(pCarbonPromo.read, 0.1);
  assert.equal(pCarbonPromo.out, 10.0);

  const pCarbonPost = core.getPricingForModel('gemini-4.0-carbon', 'gemini', postCarbonTime);
  assert.equal(pCarbonPost.in, 4.0);
  assert.equal(pCarbonPost.read, 0.2);
  assert.equal(pCarbonPost.out, 20.0);

  const pArgonPromo = core.getPricingForModel('gemini-4.0-argon', 'gemini', promoTime);
  assert.equal(pArgonPromo.in, 2.0);
  assert.equal(pArgonPromo.out, 10.0);

  // Gemini 3.8 Flash promo vs post-promo
  const p38Promo = core.getPricingForModel('gemini-3.8-flash', 'gemini', promo38Time);
  assert.equal(p38Promo.in, 0.75);
  assert.equal(p38Promo.read, 0.075);
  assert.equal(p38Promo.out, 3.75);

  const p38Post = core.getPricingForModel('gemini-3.8-flash', 'gemini', post38Time);
  assert.equal(p38Post.in, 1.5);
  assert.equal(p38Post.read, 0.15);
  assert.equal(p38Post.out, 7.5);

  // Other model rules & word-boundary guards
  assert.equal(core.getPricingForModel('gemini-4.0-neon', 'gemini').in, 3.0);
  assert.equal(core.getPricingForModel('gemini-4.0-neon', 'gemini').out, 15.0);
  assert.equal(core.getPricingForModel('gemini-4.0-hydrogen', 'gemini').in, 1.5);
  assert.equal(core.getPricingForModel('gemini-4.0-hydrogen', 'gemini').out, 7.5);
  assert.equal(core.getPricingForModel('gemini-3-flash', 'gemini').in, 0.5);
  assert.equal(core.getPricingForModel('gemini-3.0-flash', 'gemini').out, 3.0);
  assert.equal(core.getPricingForModel('claude-4.6-opus', 'anthropic').in, 5.0);
  assert.equal(core.getPricingForModel('claude-4.6-opus', 'anthropic').out, 25.0);
  assert.equal(core.getPricingForModel('claude-opus-4-6', 'anthropic').in, 5.0);
  assert.equal(core.getPricingForModel('gpt-5-nano', 'openai').in, 0.05);
  assert.equal(core.getPricingForModel('gpt-5-mini', 'openai').in, 0.25);
  assert.equal(core.getPricingForModel('gpt-5', 'openai').in, 1.25);
  assert.equal(core.getPricingForModel('gpt-4o-mini', 'openai').in, 0.15);
  assert.equal(core.getPricingForModel('gpt-4o-mini', 'openai').read, 0.075);
  assert.equal(core.getPricingForModel('custom-pro3', 'openai').in, 1.5, 'custom-pro3 must NOT match o3');

  // Min cache tokens (Gemini 3 & 4 = 4096)
  assert.equal(core.getMinCacheTokensForModel('gemini-4-carbon', 'gemini'), 4096);
  assert.equal(core.getMinCacheTokensForModel('gemini-3-flash', 'gemini'), 4096);
  assert.equal(core.getMinCacheTokensForModel('gemini-2.5-pro', 'gemini'), 2048);
  assert.equal(core.getMinCacheTokensForModel('claude-4.6-opus', 'anthropic'), 4096);

  // Full cost breakdown (post-promo carbon, with output + thought tokens)
  const metricsPost = core.estimateTurnCostMetrics(
    {
      model: 'gemini-4-carbon',
      format: 'gemini',
      usage: { found: true, promptTokens: 27508, cachedTokens: 22544, cacheCreationTokens: 0, outputTokens: 1000, thoughtTokens: 2000, hitPct: 82.0 },
      diff: { comparable: true, prefixMatchPct: 100, causeCode: 'append_ok' },
    },
    postCarbonTime
  );
  // 22,544 * (4.0 - 0.2) / 1e6 = 0.0856672; output+thought = 3000 * 20 / 1e6 = 0.06
  assert.ok(Math.abs(metricsPost.savedUsd - 0.0856672) < 0.0005);
  assert.ok(Math.abs(metricsPost.outputCostUsd - 0.06) < 0.0001);
  assert.ok(Math.abs(metricsPost.totalCostUsd - (metricsPost.inputCostUsd + metricsPost.outputCostUsd)) < 1e-9);
  assert.ok(Math.abs(metricsPost.uncachedInputCostUsd - metricsPost.inputCostUsd - metricsPost.netSavedUsd) < 1e-9);

  // Promo carbon gives half rate
  const metricsPromo = core.estimateTurnCostMetrics(
    {
      model: 'gemini-4-carbon',
      format: 'gemini',
      usage: { found: true, promptTokens: 27508, cachedTokens: 22544, cacheCreationTokens: 0, outputTokens: 1000, thoughtTokens: 0, hitPct: 82.0 },
      diff: { comparable: true, prefixMatchPct: 100, causeCode: 'append_ok' },
    },
    promoTime
  );
  assert.ok(Math.abs(metricsPromo.savedUsd - 0.0428336) < 0.0005);

  // Benign causes must NOT incur missedExtraUsd, and Anthropic writeExtraUsd reduces netSavedUsd
  const anthWrite = core.estimateTurnCostMetrics({
    model: 'claude-sonnet-4-6',
    format: 'anthropic',
    cacheControlTtl: '5m',
    usage: { found: true, promptTokens: 10000, cachedTokens: 0, cacheCreationTokens: 8000, outputTokens: 200, hitPct: 0 },
    diff: { comparable: true, prefixMatchPct: 20, causeCode: 'rewind_or_reroll' },
  });
  assert.equal(anthWrite.missedExtraUsd, 0, 'Benign rewind_or_reroll must not report missedExtraUsd');
  assert.ok(anthWrite.writeExtraUsd > 0 && anthWrite.netSavedUsd < 0);

  // evaluateGuardStatus excludes usageSuspicious from totalSavedTokens & totalSavedUsd
  const suspiciousEntry = {
    id: 's1',
    chatKey: 'c1',
    format: 'gemini',
    model: 'gemini-4-carbon',
    isLikelyMain: true,
    isError: false,
    usageSuspicious: true,
    usage: { found: true, promptTokens: 500000, cachedTokens: 450000, cacheCreationTokens: 0, outputTokens: 100, hitPct: 90 },
    diff: { comparable: false, causeCode: 'baseline', causeLabel: '기준 턴' },
  };
  const stSusp = core.evaluateGuardStatus([suspiciousEntry], { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: false }, 'c1');
  assert.equal(stSusp.totalSavedTokens, 0, 'usageSuspicious turns must be excluded from totalSavedTokens');
  assert.equal(stSusp.totalSavedUsd, 0, 'usageSuspicious turns must be excluded from totalSavedUsd');
});

// T26. 프록시 modelVersion 정규화(Vertex 전체 경로 + placeholder 거부) + 지연 429/ignoredModels/Anthropic 승격 + Vertex >90자 URL 충돌 방지
test('T26: Response modelVersion normalization, delayed 429/ignored rollback, Anthropic SSE Math.max, and Vertex >90-char URL isolation', () => {
  // normalizeResponseModelName
  assert.equal(
    core.normalizeResponseModelName('projects/my-secret-gcp-id/locations/us-central1/publishers/google/models/gemini-4-carbon:streamGenerateContent'),
    'gemini-4-carbon'
  );
  assert.equal(core.normalizeResponseModelName('unknown'), '');
  assert.equal(core.normalizeResponseModelName('auto'), '');
  assert.equal(core.normalizeResponseModelName('default'), '');
  assert.equal(core.normalizeResponseModelName('null'), '');

  // Anthropic SSE zero-filled message_delta must NOT wipe message_start cachedTokens/cacheCreationTokens
  const anthZeroDelta = [
    'data: {"type":"message_start","message":{"model":"unknown","usage":{"input_tokens":400,"cache_creation_input_tokens":200,"cache_read_input_tokens":9400,"output_tokens":1}}}',
    'data: {"type":"message_delta","model":"claude-sonnet-4-6","usage":{"input_tokens":0,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":320}}',
  ].join('\n');
  const uAnth = core.parseResponseUsage(anthZeroDelta);
  assert.equal(uAnth.cachedTokens, 9400);
  assert.equal(uAnth.cacheCreationTokens, 200);
  assert.equal(uAnth.baseInputTokens, 400);
  assert.equal(uAnth.promptTokens, 10000);
  assert.equal(uAnth.outputTokens, 320);
  assert.equal(uAnth.responseModel, 'claude-sonnet-4-6', 'Placeholder "unknown" must be ignored in favor of real model');

  // Proxy modelVersion fallback
  const store = core.createSessionStore();
  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: 'System prompt for RP '.repeat(80) }] },
    contents: [{ role: 'user', parts: [{ text: '안녕' }] }],
  });
  const resp = JSON.stringify({
    modelVersion: 'projects/gcp-secret-123/locations/global/publishers/google/models/gemini-4-carbon:generateContent',
    usageMetadata: { promptTokenCount: 20270, cachedContentTokenCount: 18000, candidatesTokenCount: 500 },
  });
  core.ingestFetchLogs(
    store,
    [{ url: 'https://web--yumi-proxy--abc.code.run/v1/relay', body, response: resp, status: 200, timestamp: Date.now() }],
    'chat-yumi',
    { ignoredModels: [] }
  );
  assert.equal(store.history.length, 1);
  assert.equal(store.history[0].model, 'gemini-4-carbon');
  assert.equal(store.history[0].usage.hitPct, 88.8);

  // Delayed stream_opaque -> HTTP 429 rolls back lane so Turn 2 still compares cleanly against Turn 1
  const storeDelay = core.createSessionStore();
  const t1Body = JSON.stringify({
    model: 'gpt-5',
    messages: [{ role: 'system', content: 'STABLE_SYSTEM '.repeat(120) }, { role: 'user', content: 'Turn 1' }],
  });
  const t2ErrBody = JSON.stringify({
    model: 'gpt-5',
    messages: [{ role: 'system', content: 'CORRUPTED_TEMP '.repeat(120) }, { role: 'user', content: 'Turn 1' }, { role: 'user', content: 'Failed req' }],
  });
  const t2OkBody = JSON.stringify({
    model: 'gpt-5',
    messages: [{ role: 'system', content: 'STABLE_SYSTEM '.repeat(120) }, { role: 'user', content: 'Turn 1' }, { role: 'assistant', content: 'Reply 1' }, { role: 'user', content: 'Turn 2' }],
  });
  const okUsage = JSON.stringify({ usage: { prompt_tokens: 4000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 3500 } } });
  const t1Log = { url: 'https://api.openai.com/v1/chat/completions', status: 200, body: t1Body, response: okUsage };
  // Scan 1: pending stream_opaque
  core.ingestFetchLogs(
    storeDelay,
    [{ url: 'https://api.openai.com/v1/chat/completions', status: undefined, body: t2ErrBody, response: 'Streamed Fetch' }, t1Log],
    'room-delay'
  );
  assert.equal(storeDelay.history[0].isError, false);
  // Scan 2: delayed HTTP 429 error arrives on same slot
  core.ingestFetchLogs(
    storeDelay,
    [{ url: 'https://api.openai.com/v1/chat/completions', status: 429, body: t2ErrBody, response: JSON.stringify({ error: { message: 'Quota' } }) }, t1Log],
    'room-delay'
  );
  assert.equal(storeDelay.history[0].isError, true, 'Delayed 429 after stream_opaque must mark entry isError=true');
  assert.equal(storeDelay.history[0].diff.causeCode, 'api_error');
  // Scan 3: Turn 2 arrives and compares against Turn 1 (100% prefix match!)
  core.ingestFetchLogs(
    storeDelay,
    [
      { url: 'https://api.openai.com/v1/chat/completions', status: 200, body: t2OkBody, response: okUsage },
      { url: 'https://api.openai.com/v1/chat/completions', status: 429, body: t2ErrBody, response: JSON.stringify({ error: { message: 'Quota' } }) },
      t1Log,
    ],
    'room-delay'
  );
  assert.equal(storeDelay.history[0].diff.prefixMatchPct, 100, 'Rolled-back 429 lane must not pollute Turn 2 prefix comparison');

  // Delayed ignoredModels + Anthropic format upgrade on proxy
  const storeIgn = core.createSessionStore();
  const proxyBody = JSON.stringify({ messages: [{ role: 'user', content: 'Long custom proxy request without model field '.repeat(40) }] });
  core.ingestFetchLogs(
    storeIgn,
    [{ url: 'https://my-proxy.example/relay', status: undefined, body: proxyBody, response: 'Streamed Fetch' }],
    'room-ign',
    { ignoredModels: ['claude-haiku-aux'] }
  );
  assert.equal(storeIgn.history[0].isLikelyMain, true);
  assert.equal(storeIgn.history[0].format, 'openai');
  core.ingestFetchLogs(
    storeIgn,
    [
      {
        url: 'https://my-proxy.example/relay',
        status: 200,
        body: proxyBody,
        response: JSON.stringify({ model: 'claude-haiku-aux', usage: { input_tokens: 500, cache_read_input_tokens: 0, output_tokens: 20 } }),
      },
    ],
    'room-ign',
    { ignoredModels: ['claude-haiku-aux'] }
  );
  assert.equal(storeIgn.history[0].isLikelyMain, false, 'Delayed ignored model resolution must flip isLikelyMain to false');
  assert.equal(storeIgn.history[0].diff.causeCode, 'aux_call');
  assert.equal(storeIgn.history[0].format, 'anthropic', 'Anthropic usage/model must upgrade proxy format to anthropic');
  assert.equal(storeIgn.lastMainByChat.has('room-ign'), false, 'Ignored delayed entry must be removed from lastMainByChat');

  // Vertex >90-char URL model switch must NOT collide in fastParseCache
  const storeVtx = core.createSessionStore();
  const vtxBody = JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Same body '.repeat(120) }] }] });
  const vtxUrlCarbon = 'https://aiplatform.googleapis.com/v1/projects/my-long-gcp-project-id/locations/global/publishers/google/models/gemini-4-carbon:generateContent';
  const vtxUrlNeon = 'https://aiplatform.googleapis.com/v1/projects/my-long-gcp-project-id/locations/global/publishers/google/models/gemini-4-neon:generateContent';
  assert.notEqual(core.makeFastBodyKey(vtxUrlCarbon, vtxBody), core.makeFastBodyKey(vtxUrlNeon, vtxBody));
  core.ingestFetchLogs(
    storeVtx,
    [
      { url: vtxUrlNeon, status: 200, body: vtxBody, response: JSON.stringify({ usageMetadata: { promptTokenCount: 5000, cachedContentTokenCount: 0, candidatesTokenCount: 50 } }) },
      { url: vtxUrlCarbon, status: 200, body: vtxBody, response: JSON.stringify({ usageMetadata: { promptTokenCount: 5000, cachedContentTokenCount: 0, candidatesTokenCount: 50 } }) },
    ],
    'room-vtx'
  );
  assert.equal(storeVtx.history.length, 2);
  assert.equal(storeVtx.history[0].model, 'gemini-4-neon', 'Vertex >90-char URL model switch must not return stale fastParseCache model');
  assert.equal(storeVtx.history[1].model, 'gemini-4-carbon');

  // Same-length mid-prompt mutation (AC2 16-hex hash) must NOT collide in makeFastBodyKey
  const midA = JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'A'.repeat(1000) + '1937514b096287e7' + 'B'.repeat(1000) }] }] });
  const midB = JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'A'.repeat(1000) + '8c560e20a8651b24' + 'B'.repeat(1000) }] }] });
  assert.equal(midA.length, midB.length);
  assert.notEqual(core.makeFastBodyKey(vtxUrlCarbon, midA), core.makeFastBodyKey(vtxUrlCarbon, midB));
});

// T27. 시크릿·JSON 키·GCP SA·Basic Auth·미완결 PEM·IPv6·Vertex 프로젝트·단독 쿼리 마스킹 검증
test('T27: redactSensitiveText masks JSON keys, GCP SA fields, Basic auth, truncated PEM, IPv6, user@ URLs, Vertex projects, and query fragments', () => {
  const dirty = [
    'key=AIzaSyA1234567890abcdefghijklmno',
    'sk-ant-api03-secretvalue1234567890',
    'sk_live_1234567890abcdef1234',
    'xai-1234567890abcdef1234',
    'gsk_1234567890abcdef1234',
    'hf_1234567890abcdef1234',
    'ya29.a0AfB_byC1234567890abcdef',
    'AKIAIOSFODNN7EXAMPLE',
    'Bearer super_secret_token_123456',
    'Authorization: Basic dXNlcjpwYXNzMTIz',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdef123456',
    '{"api_key": "json_secret_987654", "client_secret": "GOCSPX-secret999", "client_email": "bot@my-proj.iam.gserviceaccount.com", "private_key_id": "deadbeef123456", "refresh_token": "1//0refreshSecret123", "x-goog-api-key": "googHeaderSecret123"}',
    'https://web--yumi-proxy--secret123.code.run/v1/generate?key=abc',
    'https://onlyuser@proxy.internal/v1/chat',
    'http://[::1]:8080/v1/chat',
    'https://aiplatform.googleapis.com/v1/projects/my-secret-gcp-proj/locations/global?key=xyz',
    'truncated?api_key=fragSecret123&token=fragTok999&sig=fragSig777',
  ].join(' | ');
  const cleaned = core.redactSensitiveText(dirty);
  for (const leak of [
    'AIzaSy',
    'sk-ant-',
    'sk_live_',
    'xai-1234',
    'gsk_1234',
    'hf_1234',
    'ya29.',
    'AKIAIOSFODNN7EXAMPLE',
    'super_secret_token',
    'dXNlcjpwYXNzMTIz',
    'eyJhbGci',
    'json_secret_987654',
    'GOCSPX-secret999',
    'bot@my-proj.iam.gserviceaccount.com',
    'deadbeef123456',
    '1//0refreshSecret123',
    'googHeaderSecret123',
    'yumi-proxy',
    'onlyuser@proxy.internal',
    '[::1]:8080',
    'my-secret-gcp-proj',
    '?key=xyz',
    'fragSecret123',
    'fragTok999',
    'fragSig777',
  ]) {
    assert.equal(cleaned.includes(leak), false, `Must redact: ${leak}`);
  }
  assert.ok(cleaned.includes('aiplatform.googleapis.com'));
  assert.ok(cleaned.includes('/projects/[PROJECT_ID]/locations/global'));
  assert.ok(cleaned.includes('[REDACTED_CRED_URL]'));

  // Truncated unclosed PEM private key must also be redacted
  const truncPem = 'prefix -----BEGIN RSA PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj';
  const cleanedPem = core.redactSensitiveText(truncPem);
  assert.equal(cleanedPem.includes('MIIEvQIBADAN'), false, 'Truncated unclosed PEM must not leak');
  assert.ok(cleanedPem.includes('[REDACTED_PRIVATE_KEY]'));
});

// T28. AI 상담용 Export 생성: 구조도(일반 대화 축약 + 분기 헤더 노출), Δt/비용/단가/교차채팅 라벨, RP 대사 완전 비유출 검증
test('T28: buildAiConsultExport generates rich consultation markdown with zero RP dialogue leakage', () => {
  const store = core.createSessionStore();
  const baseSys = 'RP System Rules\nAlways stay in character.';
  const longRpReply = 'SECRET_LONG_RP_DIALOGUE_OVER_1800_CHARS ' + '평범한 한국어 롤플레이 서사 문장입니다. '.repeat(120);
  const makeReq = (extraChat) =>
    JSON.stringify({
      systemInstruction: { parts: [{ text: baseSys }] },
      contents: [
        { role: 'user', parts: [{ text: '***SECRET_ASTERISK_RP_PROSE***' }] },
        { role: 'model', parts: [{ text: '[속삭이며] SECRET_KOREAN_BRACKET_RP_LINE' }] },
        { role: 'model', parts: [{ text: longRpReply, cache_control: { type: 'ephemeral' } }] },
        ...extraChat,
        { role: 'user', parts: [{ text: 'system: # Setting 유서\n' + 'A'.repeat(2000) }] },
      ],
    });
  const t1 = makeReq([]);
  const t2 = makeReq([
    { role: 'user', parts: [{ text: 'New user message after turn 1' }] },
    { role: 'model', parts: [{ text: 'New model reply' }] },
  ]);
  const resp1 = JSON.stringify({ modelVersion: 'gemini-4-carbon', usageMetadata: { promptTokenCount: 20000, cachedContentTokenCount: 0, candidatesTokenCount: 800, thoughtsTokenCount: 400 } });
  const resp2 = JSON.stringify({ modelVersion: 'gemini-4-carbon', usageMetadata: { promptTokenCount: 22500, cachedContentTokenCount: 15000, candidatesTokenCount: 900, thoughtsTokenCount: 600 } });

  core.ingestFetchLogs(
    store,
    [
      { url: 'https://web--yumi-proxy--priv.code.run/relay', body: t2, response: resp2, status: 200, timestamp: 1700000060000 },
      { url: 'https://web--yumi-proxy--priv.code.run/relay', body: t1, response: resp1, status: 200, timestamp: 1700000000000 },
    ],
    'chat-consult',
    { ignoredModels: [] }
  );

  const cfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: true, ttlMode: 'auto' };
  const st = core.evaluateGuardStatus(store.history, cfg, 'chat-consult');
  const md = core.buildAiConsultExport(store.history, st, cfg, 'chat-consult', store.diagnostics);

  assert.ok(md.includes(`# 캐시 감시관 안쨩 v${core.PLUGIN_VERSION} — AI 상담용 프롬프트 캐시 진단 로그`));
  assert.ok(md.includes('gemini-4-carbon'));
  assert.ok(md.includes('직전 턴 경과: +1m 0s'), 'Must include inter-turn elapsed gap');
  assert.ok(md.includes('uncached '), 'Must include explicit uncached token count');
  assert.ok(md.includes('최소캐시토큰=4,096'), 'Must include model minCacheTokens');
  assert.ok(md.includes('provider=gemini'), 'Must include providerType');
  assert.ok(md.includes('실측 총요금'), 'Must include actual total cost breakdown');
  assert.ok(md.includes('비캐시 가정'), 'Must include uncached baseline cost');
  assert.ok(md.includes('출력·추론 비용'), 'Must include output+thinking cost');
  assert.ok(md.includes('프롬프트 세그먼트 배치도'));
  assert.ok(md.includes('일반 대화'));
  assert.ok(md.includes('# Setting 유서'));
  assert.ok(md.includes('최초 분기 지점'));
  assert.ok(md.includes('depth_shifted'));
  assert.equal(md.includes('SECRET_ASTERISK_RP_PROSE'), false, '*** prose must not leak via headerHint');
  assert.equal(md.includes('SECRET_KOREAN_BRACKET_RP_LINE'), false, '[속삭이며] RP action must not leak via headerHint');
  assert.equal(md.includes('SECRET_LONG_RP_DIALOGUE_OVER_1800_CHARS'), false, '>=1800-char/hasCachePoint RP turn must not leak via headerHint');
  assert.equal(md.includes('yumi-proxy'), false, 'Private proxy host must be masked');

  // Cross-chat fallback label when active chat has 0 turns
  const stOther = core.evaluateGuardStatus(store.history, cfg, 'chat-empty-room');
  const mdFallback = core.buildAiConsultExport(store.history, stOther, cfg, 'chat-empty-room', store.diagnostics);
  assert.ok(mdFallback.includes('현재 채팅방 기록 0건 — 다른 채팅방 최근'), 'Cross-chat fallback must be explicitly labeled');

  // Cross-turn model switch notice
  const switchedHistory = [
    { ...store.history[0], model: 'gemini-4-neon', format: 'gemini' },
    { ...store.history[1], model: 'gemini-4-carbon', format: 'gemini' },
  ];
  const mdSwitch = core.buildAiConsultExport(switchedHistory, st, cfg, 'chat-consult', store.diagnostics);
  assert.ok(mdSwitch.includes('전환 감지: 모델 전환: `gemini-4-carbon` → `gemini-4-neon`'));
});

// T29. Benign diff 스니펫 생략, causeLabel 시크릿/본문 마스킹, stream_opaque 미측정 비용, 단일 세그먼트 Squash 앵커, P2 유틸 검증
test('T29: Benign snippet omission, causeLabel sanitization, stream_opaque cost, single-segment Squash anchors, and P2 utilities', () => {
  // 1) rewind_or_reroll must omit prevSnippet/currSnippet in buildAiConsultExport
  const storeRw = core.createSessionStore();
  const r1 = JSON.stringify({
    model: 'gemini-4-carbon',
    systemInstruction: { parts: [{ text: 'SYS' }] },
    contents: [
      { role: 'user', parts: [{ text: 'Hello' }] },
      { role: 'model', parts: [{ text: 'PRIVATE_REROLL_REPLY_SECRET' }] },
      { role: 'user', parts: [{ text: 'Follow up' }] },
    ],
  });
  const r2 = JSON.stringify({
    model: 'gemini-4-carbon',
    systemInstruction: { parts: [{ text: 'SYS' }] },
    contents: [
      { role: 'user', parts: [{ text: 'Hello' }] },
      { role: 'model', parts: [{ text: 'PRIVATE_REROLL_NEW_VERSION' }] },
    ],
  });
  core.ingestFetchLogs(
    storeRw,
    [
      { url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:streamGenerateContent', status: 200, body: r2, response: 'Streaming' },
      { url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:streamGenerateContent', status: 200, body: r1, response: 'Streaming' },
    ],
    'chat-rw'
  );
  const cfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: false, ttlMode: 'auto' };
  const stRw = core.evaluateGuardStatus(storeRw.history, cfg, 'chat-rw');
  const mdRw = core.buildAiConsultExport(storeRw.history, stRw, cfg, 'chat-rw', storeRw.diagnostics);
  assert.equal(mdRw.includes('PRIVATE_REROLL_REPLY_SECRET'), false, 'rewind_or_reroll must not leak RP dialogue snippets');
  assert.equal(mdRw.includes('PRIVATE_REROLL_NEW_VERSION'), false, 'rewind_or_reroll must not leak RP dialogue snippets');
  assert.ok(mdRw.includes('비용 추정: 미측정'), 'stream_opaque turn must print 미측정 instead of 절감 $0.00');

  // 2) buildSafeDiagnosticReport strips raw bracket hint when !culpritLorebook & redacts secrets in causeLabel
  const leakEntry = {
    id: 'lk1',
    chatKey: 'chat-lk',
    format: 'gemini',
    model: 'gemini-4-carbon',
    urlHost: 'generativelanguage.googleapis.com',
    isLikelyMain: true,
    isError: false,
    cacheControlCount: 0,
    usage: { found: false, mode: 'stream_opaque' },
    diff: {
      comparable: true,
      prefixMatchPct: 40,
      culpritLorebook: null,
      causeCode: 'depth_shifted',
      causeLabel: 'Depth 고정 주입 블록 [SECRET_RAW_RP_HINT https://my-priv.ts.net/v1]이 #2 → #4 위치로 밀리며 뒤쪽 캐시가 끊김',
      firstDiff: { segIndex: 1, role: 'user', charOffset: 0 },
    },
  };
  const safeRep = core.buildSafeDiagnosticReport([leakEntry], stRw, cfg, 'chat-lk', null);
  assert.equal(safeRep.includes('SECRET_RAW_RP_HINT'), false, 'Safe report must strip raw non-lorebook bracket hints');
  assert.equal(safeRep.includes('my-priv.ts.net'), false, 'Safe report must redact private URLs in causeLabel');

  // 3) Single-segment Squash with BOTH leading 120-char mutation AND appended tail matches lane via @512/@2048 anchors
  const storeSq = core.createSessionStore();
  const stableCore = 'STABLE_WORLD_LOREBOOK_AND_RULES_BLOCK_'.repeat(80); // ~3040 chars
  const sq1 = JSON.stringify({
    model: 'gemini-4-carbon',
    contents: [{ role: 'user', parts: [{ text: 'DYNAMIC_HEADER_TURN_001_' + 'X'.repeat(140) + '\n' + stableCore + '\nUser: Hello turn 1' }] }],
  });
  const sq2 = JSON.stringify({
    model: 'gemini-4-carbon',
    contents: [{ role: 'user', parts: [{ text: 'DYNAMIC_HEADER_TURN_002_' + 'Y'.repeat(140) + '\n' + stableCore + '\nUser: Hello turn 1\nModel: Reply 1\nUser: Turn 2 extended tail ' + 'Z'.repeat(300) }] }],
  });
  core.ingestFetchLogs(
    storeSq,
    [
      { url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:streamGenerateContent', status: 200, body: sq2, response: 'Streaming' },
      { url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:streamGenerateContent', status: 200, body: sq1, response: 'Streaming' },
    ],
    'chat-sq'
  );
  assert.equal(storeSq.history[0].diff.comparable, true, 'Single-segment Squash must match prior lane via fixed-offset anchors even when both head and tail change');
  assert.ok(storeSq.history[0].diff.prefixMatchPct < 5, 'Leading dynamic header change in Squash must be caught as prefix break');

  // 4) formatUsd precision & sign handling
  assert.equal(core.formatUsd(0), '$0.00');
  assert.equal(core.formatUsd(0.0049), '$0.0049');
  assert.equal(core.formatUsd(0.006), '$0.0060');
  assert.equal(core.formatUsd(0.0857), '$0.086');
  assert.equal(core.formatUsd(1.234), '$1.23');
  assert.equal(core.formatUsd(-0.05), '-$0.050');

  // 5) safeSlice surrogate & [REDACTED] safety + formatMdInlineCode
  const emojiStr = 'a'.repeat(9) + '😀' + 'b';
  const slicedEmoji = core.safeSlice(emojiStr, 10);
  assert.equal(slicedEmoji.includes('\uFFFD'), false);
  assert.equal(slicedEmoji, 'a'.repeat(9) + '😀');
  const redactedStr = 'prefix [REDACTED_API_KEY] suffix';
  assert.equal(core.safeSlice(redactedStr, 12), 'prefix [REDACTED_API_KEY]');
  assert.equal(core.formatMdInlineCode('model`with`ticks\nline2'), '``model`with`ticks line2``');

  // 6) summarizeUnrecognizedLog scrubs Vertex project IDs and masks non-URLs
  const vtxUnrec = core.summarizeUnrecognizedLog({
    url: 'https://aiplatform.googleapis.com/v1/projects/my-secret-id/locations/global/other',
    status: 200,
    body: '{"foo":1}',
  });
  assert.equal(vtxUnrec.includes('my-secret-id'), false);
  assert.ok(vtxUnrec.includes('/projects/[PROJECT_ID]/'));
  const nonUrlUnrec = core.summarizeUnrecognizedLog({
    url: 'plugin://[PM] secret-provider/token=123',
    status: 500,
    body: '{}',
  });
  assert.equal(nonUrlUnrec.includes('secret-provider'), false);
  assert.ok(nonUrlUnrec.includes('[비표준 URL 마스킹됨]'));

  // 7) UI hardening static checks
  assert.ok(rawSource.includes('id="ag-toast-slot"'), 'Toast must render into dedicated #ag-toast-slot');
  assert.ok(rawSource.includes('id="ag-consult-select-btn"'), 'Export panel must include [전체 선택] button');
  assert.ok(rawSource.includes('20000'), 'Blob revokeObjectURL timeout must be bumped to 20000ms');
  assert.ok(rawSource.includes("item.model === 'unknown' ? 'disabled"), 'Ignore button must be disabled for unknown model');
});

// T30. 재검증 P1/P2 마감: ok 분기 totalNetSavedUsd/totalWriteExtraUsd, 중첩 대괄호 causeLabel, 일반 영문 prose 오탐 방지
test('T30: Re-audit P1/P2 closures (ok-branch net totals, nested-bracket causeLabel, Basic/token prose)', () => {
  // 1) ok-severity branch includes totalNetSavedUsd & totalWriteExtraUsd
  const okHistory = [
    {
      isLikelyMain: true,
      isError: false,
      usageSuspicious: false,
      chatKey: 'chat-ok',
      format: 'anthropic',
      model: 'claude-sonnet-4-6',
      cacheControlCount: 1,
      cacheControlTtl: '5m',
      ts: Date.now(),
      usage: { found: true, promptTokens: 20000, cachedTokens: 16000, cacheCreationTokens: 2000, outputTokens: 400, hitPct: 80.0 },
      diff: { comparable: true, prefixMatchPct: 100, causeCode: 'append_ok', causeLabel: '정상 누적' },
    },
  ];
  const cfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: true, ttlMode: 'auto' };
  const st = core.evaluateGuardStatus(okHistory, cfg, 'chat-ok');
  assert.equal(st.severity, 'ok');
  assert.equal(typeof st.totalWriteExtraUsd, 'number');
  assert.equal(typeof st.totalNetSavedUsd, 'number');
  assert.ok(st.totalWriteExtraUsd > 0, 'Anthropic write surcharge must be populated in ok severity');
  assert.ok(st.totalNetSavedUsd < st.totalSavedUsd, 'totalNetSavedUsd must subtract writeExtraUsd in ok severity');

  // 2) Nested-bracket / embedded-URL hint inside causeLabel must not leak trailing text in buildSafeDiagnosticReport
  const nestedHistory = [
    {
      isLikelyMain: true,
      isError: false,
      chatKey: 'chat-nest',
      format: 'gemini',
      model: 'gemini-4-carbon',
      urlHost: 'aiplatform.googleapis.com',
      cacheControlCount: 0,
      ts: Date.now(),
      usage: { found: true, promptTokens: 10000, cachedTokens: 0, outputTokens: 100, hitPct: 0 },
      diff: {
        comparable: true,
        prefixMatchPct: 40,
        causeCode: 'depth_shifted',
        culpritLorebook: null,
        causeLabel: 'Depth 고정 주입 블록 [https://priv.ts.net/v1 SECRET_RP_AFTER_BRACKET]이 #2 → #4 위치로 밀리며 뒤쪽 캐시가 끊김',
      },
    },
  ];
  const stNest = core.evaluateGuardStatus(nestedHistory, cfg, 'chat-nest');
  const safeRpt = core.buildSafeDiagnosticReport(nestedHistory, stNest, cfg, 'chat-nest');
  assert.equal(safeRpt.includes('SECRET_RP_AFTER_BRACKET'), false, 'Nested bracket hint must be fully stripped');
  assert.equal(safeRpt.includes('priv.ts.net'), false);
  assert.ok(safeRpt.includes('Depth 고정 주입 블록 [생략됨]이 #2 → #4'));

  // 3) Normal English prose "Basic setting" / "token budget" must NOT be falsely redacted, while Authorization: Basic still IS
  const prose = 'Basic setting for token budget and ApiKey guide, plus Authorization: Basic dXNlcjpwYXNzMTIz and Bearer abcdefghij12345';
  const cleaned = core.redactSensitiveText(prose);
  assert.ok(cleaned.includes('Basic setting'));
  assert.ok(cleaned.includes('token budget'));
  assert.equal(cleaned.includes('dXNlcjpwYXNzMTIz'), false);
  assert.equal(cleaned.includes('abcdefghij12345'), false);
});

// =========================================================================
// v0.4.0 테스트 스위트 (T31 ~ T40)
// =========================================================================

// T31. LIBRA 실전 재현: 1 Main RP + 4 병렬 렌즈 + 1 마이크로 + 3 임베딩 + :embedContent/:countTokens/:rerank
test('T31: LIBRA real-world replay (1 Main + 4 parallel lenses + 1 micro + embeddings/countTokens/rerank fast-filter)', () => {
  const store = core.createSessionStore();
  const baseTs = 1764000000000;
  const gemUrl = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent';
  const sharedPreamble =
    '[LIBRA LENS ANALYZER — NON-CANONICAL PERSPECTIVE]\n' +
    'You are an auxiliary perspective analyzer for long-term narrative tracking. '.repeat(9) +
    '\n';
  assert.ok(sharedPreamble.length >= 700, 'Shared LIBRA preamble must exceed 700 chars to reproduce v0.3.5 collision');
  const sharedDialogue = '대화 기록: ' + '주인공과 상대방이 도서관에서 오래된 지도를 살피며 대화를 나누었다. '.repeat(90);

  const mainReq = JSON.stringify({
    model: 'gemini-4-carbon',
    systemInstruction: { parts: [{ text: 'MAIN_RP_WORLD_RULES\n' + 'Stable setting '.repeat(120) }] },
    contents: [
      { role: 'user', parts: [{ text: '도서관에 들어가자.' }] },
      { role: 'model', parts: [{ text: '먼지 냄새가 가득한 서가가 펼쳐졌다.' }] },
      { role: 'user', parts: [{ text: '지도를 펼쳐 본다.' }] },
    ],
  });
  const makeLens = (lensName, extraRule) =>
    JSON.stringify({
      model: 'gemini-4-carbon',
      systemInstruction: {
        parts: [{ text: `${sharedPreamble}\n## Lens: ${lensName}\nFocus on ${lensName} signals only.\n${extraRule}` }],
      },
      contents: [{ role: 'user', parts: [{ text: sharedDialogue }] }],
    });
  const microReq = JSON.stringify({
    model: 'gemini-4-carbon',
    systemInstruction: {
      parts: [{ text: '[LIBRA MICRO EXTRACTOR]\nExtract minimal turn delta JSON.' }],
    },
    contents: [{ role: 'user', parts: [{ text: '최근 1턴 요약 대상 짧은 대화' }] }],
  });

  const logsNewestFirst = [
    { url: 'https://api.openai.com/v1/embeddings', status: 200, body: JSON.stringify({ model: 'text-embedding-3-small', input: ['chunk 3'] }), response: '{"data":[]}', timestamp: baseTs + 2600 },
    { url: 'https://api.openai.com/v1/embeddings', status: 200, body: JSON.stringify({ model: 'text-embedding-3-small', input: ['chunk 2'] }), response: '{"data":[]}', timestamp: baseTs + 2500 },
    { url: 'https://api.openai.com/v1/embeddings', status: 200, body: JSON.stringify({ model: 'text-embedding-3-small', input: ['chunk 1'] }), response: '{"data":[]}', timestamp: baseTs + 2400 },
    { url: 'https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:embedContent', status: 200, body: JSON.stringify({ content: { parts: [{ text: 'embed me' }] } }), response: '{}', timestamp: baseTs + 2300 },
    { url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:countTokens', status: 200, body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'count me' }] }] }), response: '{"totalTokens":10}', timestamp: baseTs + 2200 },
    { url: 'https://api.cohere.ai/v1/rerank', status: 200, body: JSON.stringify({ query: 'map', documents: ['a', 'b'] }), response: '{}', timestamp: baseTs + 2100 },
    { url: gemUrl, status: 200, body: microReq, response: JSON.stringify({ usageMetadata: { promptTokenCount: 2239, cachedContentTokenCount: 0, candidatesTokenCount: 120 } }), timestamp: baseTs + 1900 },
    { url: gemUrl, status: 200, body: makeLens('생식/주기', 'Track biological cycles strictly.'), response: JSON.stringify({ usageMetadata: { promptTokenCount: 6800, cachedContentTokenCount: 0, candidatesTokenCount: 200 } }), timestamp: baseTs + 1400 },
    { url: gemUrl, status: 200, body: makeLens('신체/건강', 'Track physical injuries and stamina.'), response: JSON.stringify({ usageMetadata: { promptTokenCount: 6800, cachedContentTokenCount: 0, candidatesTokenCount: 200 } }), timestamp: baseTs + 1300 },
    { url: gemUrl, status: 200, body: makeLens('관계/감정', 'Track affection and relational tension.'), response: JSON.stringify({ usageMetadata: { promptTokenCount: 6800, cachedContentTokenCount: 0, candidatesTokenCount: 200 } }), timestamp: baseTs + 1200 },
    { url: gemUrl, status: 200, body: makeLens('비밀/인지', 'Track hidden knowledge and secrets.'), response: JSON.stringify({ usageMetadata: { promptTokenCount: 6800, cachedContentTokenCount: 0, candidatesTokenCount: 200 } }), timestamp: baseTs + 1100 },
    { url: gemUrl, status: 200, body: mainReq, response: JSON.stringify({ usageMetadata: { promptTokenCount: 27400, cachedContentTokenCount: 22528, candidatesTokenCount: 600 } }), timestamp: baseTs },
  ];

  core.ingestFetchLogs(store, logsNewestFirst, 'chat-libra');

  assert.equal(store.mainHistory.length, 1, 'Main RP must stay isolated in mainHistory');
  assert.equal(store.pluginLanes.size, 5, '4 LIBRA lenses + 1 micro must form 5 distinct plugin lanes');
  assert.equal(store.diagnostics.ignoredMediaCount, 6, 'All 6 embedding/countTokens/rerank calls must be fast-filtered');
  assert.equal(store.diagnostics.unrecognizedCount, 0, 'Filtered media/embeddings must NOT increment unrecognizedCount');
  assert.equal(store.diagnostics.unrecognizedSamples.length, 0, 'Filtered media/embeddings must NOT enter unrecognizedSamples');
  assert.equal(
    core.classifyAndExtractRequest(JSON.stringify({ model: 'text-embedding-3-small', input: ['abc'] }), 'https://api.openai.com/v1/embeddings'),
    null,
    'classifyAndExtractRequest must preserve null contract for embeddings'
  );

  // Every LIBRA lane has its own clean baseline (zero cross-lens 4.6% prefix_mutated alarms!)
  for (const lane of store.pluginLanes.values()) {
    assert.equal(lane.history.length, 1);
    assert.equal(lane.history[0].diff.causeCode, 'baseline', `Lane ${lane.displayName} must not collide with sibling lens`);
  }

  // Floating widget evaluates Main ONLY -> healthy 82.2%, never hijacked by LIBRA 0%
  const cfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: true, ttlMode: 'auto' };
  const mainSt = core.evaluateGuardStatus(store.mainHistory, cfg, 'chat-libra');
  assert.equal(mainSt.severity, 'ok');
  assert.ok(mainSt.measuredHitPct > 80);
});

// T32. P1->P2->P3 서브레인 매칭 + 시스템 타임스탬프 캐시 버그 포착 + plugin_payload_changed
test('T32: P1/P2/P3 sub-lane identity, timestamp dynamic_macro catch, P3 Dice resilience, and plugin_payload_changed', () => {
  const store = core.createSessionStore();
  const url = 'https://api.openai.com/v1/chat/completions';
  const ok = JSON.stringify({ usage: { prompt_tokens: 5000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 0 } } });

  // 1) P1 exact normInstFullHash: system has changing timestamp -> SAME lane, diff catches dynamic_macro!
  const tsTurn1 = JSON.stringify({
    model: 'gpt-5-mini',
    messages: [
      { role: 'system', content: '[LIBRA LENS ANALYZER]\n## Lens: 비밀/인지\nGenerated at 2026-11-25 10:00:01\n' + 'Static lens rule line.\n'.repeat(12) },
      { role: 'user', content: 'Turn 1 dialogue transcript' },
    ],
  });
  const tsTurn2 = JSON.stringify({
    model: 'gpt-5-mini',
    messages: [
      { role: 'system', content: '[LIBRA LENS ANALYZER]\n## Lens: 비밀/인지\nGenerated at 2026-11-25 10:04:55\n' + 'Static lens rule line.\n'.repeat(12) },
      { role: 'user', content: 'Turn 2 dialogue transcript' },
    ],
  });
  core.ingestFetchLogs(
    store,
    [
      { url, status: 200, body: tsTurn2, response: ok, timestamp: 1764000060000 },
      { url, status: 200, body: tsTurn1, response: ok, timestamp: 1764000000000 },
    ],
    'chat-p1'
  );
  assert.equal(store.pluginLanes.size, 1, 'Timestamp drift in same lens must stay in 1 lane via P1');
  const lensLane = [...store.pluginLanes.values()][0];
  assert.equal(lensLane.history.length, 2);
  assert.equal(lensLane.history[0].diff.causeCode, 'dynamic_macro', 'Raw diff on P1-matched lane must catch timestamp bug');

  // 2) P3 Dice >= 0.65 resilience when mid-system RAG block shifts lines, PLUS discriminator conflict veto
  const ragStaticLines = Array.from({ length: 16 }, (_, i) => `Static instruction rule number ${i} for memory analyzer pipeline.`).join('\n');
  const p3Turn1 = JSON.stringify({
    model: 'gpt-5-mini',
    messages: [
      { role: 'system', content: `# HypaMemory Summarizer\n## Mode: Narrative\n${ragStaticLines}\n[Archive Center: old fact alpha]` },
      { role: 'user', content: 'Dialogue A' },
      { role: 'user', content: 'Post contract' },
    ],
  });
  const p3Turn2 = JSON.stringify({
    model: 'gpt-5-mini',
    messages: [
      { role: 'system', content: `# HypaMemory Summarizer\n## Mode: Narrative\nExtra injected prose block that shifts offsets significantly.\n${ragStaticLines}\n[Archive Center: new fact beta]` },
      { role: 'user', content: 'Dialogue B' },
      { role: 'user', content: 'Post contract' },
    ],
  });
  const p3DiffMode = JSON.stringify({
    model: 'gpt-5-mini',
    messages: [
      { role: 'system', content: `# HypaMemory Summarizer\n## Mode: CharacterGraph\n${ragStaticLines}` },
      { role: 'user', content: 'Dialogue B' },
      { role: 'user', content: 'Post contract' },
    ],
  });
  const storeP3 = core.createSessionStore();
  core.ingestFetchLogs(
    storeP3,
    [
      { url, status: 200, body: p3DiffMode, response: ok, timestamp: 1764000180000 },
      { url, status: 200, body: p3Turn2, response: ok, timestamp: 1764000120000 },
      { url, status: 200, body: p3Turn1, response: ok, timestamp: 1764000000000 },
    ],
    'chat-p3'
  );
  assert.equal(storeP3.pluginLanes.size, 2, 'P3 must merge Narrative across RAG shift yet veto CharacterGraph discriminator conflict');

  // 3) 3-segment plugin with 100% matching system and rotating middle user transcript -> plugin_payload_changed (NOT rewind_or_reroll!)
  const pSeg1 = [
    { index: 0, role: 'system', label: 'System', text: '[LIBRA LENS ANALYZER]\nStable system instructions.' },
    { index: 1, role: 'user', label: 'user #1', text: 'Turn 5 private RP transcript' },
    { index: 2, role: 'user', label: 'user #2', text: 'Return JSON schema.' },
  ];
  const pSeg2 = [
    pSeg1[0],
    { index: 1, role: 'user', label: 'user #1', text: 'Turn 6 completely new RP transcript' },
    pSeg1[2],
  ];
  const pDiff = core.computePrefixDiff(pSeg1, pSeg2, { format: 'openai', lastBpIdx: -1, laneKind: 'plugin' });
  assert.equal(pDiff.causeCode, 'plugin_payload_changed', '3-seg plugin payload rotation must be benign plugin_payload_changed');
});

// T33. 플러그인 개발자 진단: parallel_prefix_inverted & below_min_cache_tokens & computePluginSummaryMetrics
test('T33: parallel_prefix_inverted & below_min_cache_tokens diagnostics + plugin summary metrics', () => {
  const store = core.createSessionStore();
  const gemUrl = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent';
  const baseTs = 1764001000000;
  const sharedCtx = '공유 대화 컨텍스트 문장입니다. 주인공과 동료가 긴 대화를 이어가며 사건의 단서를 추적한다. '.repeat(85);
  assert.ok(sharedCtx.length > 2500);

  const lensA = JSON.stringify({
    model: 'gemini-4-carbon',
    systemInstruction: { parts: [{ text: '[LIBRA LENS ANALYZER]\n## Lens: Alpha\nShort lens A spec.' }] },
    contents: [{ role: 'user', parts: [{ text: sharedCtx }] }],
  });
  const lensB = JSON.stringify({
    model: 'gemini-4-carbon',
    systemInstruction: { parts: [{ text: '[LIBRA LENS ANALYZER]\n## Lens: Beta\nShort lens B spec.' }] },
    contents: [{ role: 'user', parts: [{ text: sharedCtx }] }],
  });
  const micro = JSON.stringify({
    model: 'gemini-4-carbon',
    systemInstruction: { parts: [{ text: '[LIBRA MICRO EXTRACTOR]\nTiny prompt.' }] },
    contents: [{ role: 'user', parts: [{ text: 'Short single turn' }] }],
  });

  core.ingestFetchLogs(
    store,
    [
      { url: gemUrl, status: 200, body: micro, response: JSON.stringify({ usageMetadata: { promptTokenCount: 2239, cachedContentTokenCount: 0, candidatesTokenCount: 80 } }), timestamp: baseTs + 800 },
      { url: gemUrl, status: 200, body: lensB, response: JSON.stringify({ usageMetadata: { promptTokenCount: 6500, cachedContentTokenCount: 0, candidatesTokenCount: 200 } }), timestamp: baseTs + 400 },
      { url: gemUrl, status: 200, body: lensA, response: JSON.stringify({ usageMetadata: { promptTokenCount: 6500, cachedContentTokenCount: 0, candidatesTokenCount: 200 } }), timestamp: baseTs + 100 },
    ],
    'chat-devdiag'
  );

  const sum = core.computePluginSummaryMetrics(store);
  assert.equal(sum.laneCount, 3);
  assert.equal(sum.belowMinTokenLanes, 1, 'Micro analyzer (2239 < 4096) must be flagged below_min_cache_tokens');
  assert.equal(sum.parallelPrefixHints.length, 1, 'Parallel burst sharing >=1000 tok trailing context must emit parallel_prefix_inverted');
  assert.ok(
    sum.parallelPrefixHints[0].optimizationHint.includes('공통 대화 컨텍스트를 렌즈별 지시문 앞으로 배치'),
    'Must include actionable Korean prompt-order optimization hint'
  );
  assert.ok(sum.totalSpendUsd > 0, 'Plugin summary must aggregate total plugin spend USD');

  // Evaluating micro lane status shows informative below-min-token message (not warn!)
  const microLane = [...store.pluginLanes.values()].find((l) => l.history[0]?.pluginDiag?.belowMinCacheTokens);
  assert.ok(microLane);
  const microSt = core.evaluateGuardStatus(microLane.history, { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: true }, 'chat-devdiag', { scope: 'plugin', lane: microLane });
  assert.equal(microSt.severity, 'info');
  assert.ok(microSt.shortTitle.includes('최소 캐시 토큰 미달'));
});

// T34. 메인 RP 오탐 방지 (단일 Squash, 1턴 2세그먼트, Interactions prev_resp 체인, system 내 HypaMemory/Archive Center, 멀티턴 JSON TRPG vs API JSON 플러그인)
test('T34: Main RP false-positive protection across Squash, Turn-1, prev_resp chain, LTM-in-system, and JSON TRPG', () => {
  // 1) Short 1-segment Squash RP (<600 chars) stays MAIN (L626 fixed!)
  const shortSquash = core.classifyAndExtractRequest(
    JSON.stringify({ model: 'gemini-4-carbon', contents: [{ role: 'user', parts: [{ text: '짧은 한국어 스쿼시 RP 첫 턴입니다.' }] }] }),
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent'
  );
  assert.equal(shortSquash.isLikelyMain, true, 'Short 1-segment Squash RP must NOT be misclassified as aux');

  // 2) Turn-1 brand-new 2-segment RP stays MAIN
  const turn1Rp = core.classifyAndExtractRequest(
    JSON.stringify({
      model: 'gemini-4-carbon',
      systemInstruction: { parts: [{ text: 'You are a medieval fantasy narrator.' }] },
      contents: [{ role: 'user', parts: [{ text: '여관 문을 열고 들어선다.' }] }],
    }),
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent'
  );
  assert.equal(turn1Rp.isLikelyMain, true, 'Turn-1 2-segment RP must stay main');

  // 3) Gemini Interactions prev_resp stays MAIN & chains without false 0% prefix break
  const storeInter = core.createSessionStore();
  const interUrl = 'https://generativelanguage.googleapis.com/v1/interactions';
  const i1 = JSON.stringify({
    model: 'gemini-4-neon',
    system_instruction: 'Long RP system instructions',
    input: [{ type: 'user_input', content: [{ type: 'text', text: '안녕' }] }],
  });
  const i2 = JSON.stringify({
    model: 'gemini-4-neon',
    previous_interaction_id: 'int_abc123',
    input: [{ type: 'user_input', content: [{ type: 'text', text: '다음 행동' }] }],
  });
  const iResp = JSON.stringify({ interaction: { usage: { total_input_tokens: 8000, total_cached_tokens: 7200, total_output_tokens: 150 } } });
  core.ingestFetchLogs(
    storeInter,
    [
      { url: interUrl, status: 200, body: i2, response: iResp },
      { url: interUrl, status: 200, body: i1, response: iResp },
    ],
    'chat-inter'
  );
  assert.equal(storeInter.mainHistory.length, 2, 'Stateful prev_resp turn must stay in mainHistory');
  assert.equal(storeInter.mainHistory[0].diff.causeCode, 'stateful_chain');
  const stInter = core.evaluateGuardStatus(storeInter.mainHistory, { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: true }, 'chat-inter');
  assert.equal(stInter.severity, 'ok', 'Stateful prev_resp turn must NOT trigger false prefix break');

  // 4) Main RP system injecting bare HypaMemory: / [Archive Center:] / <turn_reference> stays MAIN (L601 fixed!)
  const mainWithLtm = core.classifyAndExtractRequest(
    JSON.stringify({
      model: 'gemini-4-carbon',
      systemInstruction: {
        parts: [{ text: 'HypaMemory:\n[Archive Center: records of earlier turns]\n<turn_reference id="12">Old scene</turn_reference>\nMain RP narrator rules.' }],
      },
      contents: [{ role: 'user', parts: [{ text: '안녕' }] }],
    }),
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent'
  );
  assert.equal(mainWithLtm.isLikelyMain, true, 'Bare HypaMemory/Archive Center/<turn_reference> inside Main system must NOT trigger plugin classification');

  // 5) Dusk "Return one JSON object only." & API structured contract (assistantTurns < 2) vs Multi-turn JSON TRPG (assistantTurns >= 2)
  const duskReq = core.classifyAndExtractRequest(
    JSON.stringify({
      model: 'gemini-4-carbon',
      generationConfig: { responseMimeType: 'application/json', responseSchema: { type: 'object', properties: { mood: { type: 'string' } } } },
      systemInstruction: { parts: [{ text: 'Return one JSON object only. Do not wrap it in Markdown.' }] },
      contents: [{ role: 'user', parts: [{ text: 'Scene input' }] }],
    }),
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent'
  );
  assert.equal(duskReq.laneKind, 'plugin');

  const jsonTrpgMain = core.classifyAndExtractRequest(
    JSON.stringify({
      model: 'gpt-5',
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: 'You are a TRPG game master outputting story and stats.' },
        { role: 'user', content: 'Turn 1' },
        { role: 'assistant', content: '{"story":"A"}' },
        { role: 'user', content: 'Turn 2' },
        { role: 'assistant', content: '{"story":"B"}' },
        { role: 'user', content: 'Turn 3' },
      ],
    }),
    'https://api.openai.com/v1/chat/completions'
  );
  assert.equal(jsonTrpgMain.isLikelyMain, true, 'Multi-turn JSON-mode TRPG (assistantTurns >= 2) must stay main');

  // 6) Anthropic forced single-tool extraction (segments <= 4, assistantTurns < 2) -> plugin
  const anthToolPlugin = core.classifyAndExtractRequest(
    JSON.stringify({
      model: 'claude-sonnet-4-6',
      system: 'Extract structured entity metadata.',
      tool_choice: { type: 'tool', name: 'record_entities' },
      tools: [{ name: 'record_entities', input_schema: { type: 'object' } }],
      messages: [{ role: 'user', content: 'Transcript text' }],
    }),
    'https://api.anthropic.com/v1/messages'
  );
  assert.equal(anthToolPlugin.laneKind, 'plugin');

  // 7) Long >18,000-char prompt with short <320-char trailing Korean summary command -> plugin
  const longHypaTail = core.classifyAndExtractRequest(
    JSON.stringify({
      model: 'gemini-4-carbon',
      messages: [
        { role: 'system', content: '장기기억 컨텍스트' },
        { role: 'user', content: '긴 대화 내용입니다. '.repeat(2000) },
        { role: 'assistant', content: '응답 내용입니다.' },
        { role: 'user', content: '다음 대화를 장기기억용으로 간결하게 요약해 주세요.' },
      ],
    }),
    'https://api.openai.com/v1/chat/completions'
  );
  assert.equal(longHypaTail.totalChars > 18000, true);
  assert.equal(longHypaTail.laneKind, 'plugin', 'Long prompt with short trailing summary command must classify as plugin');
});

// T35. Tier 5 컨텍스트 기반 Post-Main 단발 플러그인 가드
test('T35: Tier 5 post-Main one-shot guard isolates unknown background plugin within 15s of active Main RP', () => {
  const store = core.createSessionStore();
  const url = 'https://api.openai.com/v1/chat/completions';
  const ok = JSON.stringify({ usage: { prompt_tokens: 5000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 4000 } } });
  const t0 = 1764002000000;

  const mainActive = JSON.stringify({
    model: 'gpt-5',
    messages: [
      { role: 'system', content: 'MAIN_RP_PRESET_STABLE ' + 'Rule '.repeat(80) },
      { role: 'user', content: 'Turn 1 user' },
      { role: 'assistant', content: 'Turn 1 reply' },
      { role: 'user', content: 'Turn 2 user' },
    ],
  });
  const unknownPostPlugin = JSON.stringify({
    model: 'gpt-5',
    messages: [
      { role: 'system', content: 'MYSTERY_SIDE_PLUGIN_PROMPT without standard headers' },
      { role: 'user', content: 'Compute hidden side quest score from snippet.' },
    ],
  });

  core.ingestFetchLogs(
    store,
    [
      { url, status: 200, body: unknownPostPlugin, response: ok, timestamp: t0 + 3000 },
      { url, status: 200, body: mainActive, response: ok, timestamp: t0 },
    ],
    'chat-t5'
  );
  assert.equal(store.mainHistory.length, 1);
  assert.equal(store.pluginLanes.size, 1, 'Unknown 0-assistant 0-overlap call 3s after active Main RP must route to plugin');
  const pLane = [...store.pluginLanes.values()][0];
  assert.equal(pLane.history[0].auxReason, 'post_main_oneshot');
});

// T36. 플러그인 프라이버시 하드닝 (user:/assistant: 헤더 차단, 로어북 스킵, AI Export 기본 스니펫 OFF + opt-in)
test('T36: Plugin privacy hardening (headerHint block, lorebook skip, export snippets OFF by default + opt-in)', () => {
  const store = core.createSessionStore();
  const url = 'https://api.openai.com/v1/chat/completions';
  const ok = JSON.stringify({ usage: { prompt_tokens: 6000, completion_tokens: 80, prompt_tokens_details: { cached_tokens: 0 } } });

  const p1 = JSON.stringify({
    model: 'gpt-5-mini',
    messages: [
      { role: 'system', content: '[LIBRA LENS ANALYZER]\n## Lens: 비밀/인지\nRun at 2026-11-25 10:00:01\nSYSTEM_MARKER_ALPHA_111' },
      { role: 'user', content: 'user: "PRIVATE_NSFW_DIALOGUE_NEVER_LEAK_1"\nassistant: "SECRET_REPLY_2"' },
    ],
  });
  const p2 = JSON.stringify({
    model: 'gpt-5-mini',
    messages: [
      { role: 'system', content: '[LIBRA LENS ANALYZER]\n## Lens: 비밀/인지\nRun at 2026-11-25 10:05:09\nSYSTEM_MARKER_ALPHA_111' },
      { role: 'user', content: 'user: "PRIVATE_NSFW_DIALOGUE_NEVER_LEAK_3"\nassistant: "SECRET_REPLY_4"' },
    ],
  });

  core.ingestFetchLogs(
    store,
    [
      { url, status: 200, body: p2, response: ok, timestamp: 1764003060000 },
      { url, status: 200, body: p1, response: ok, timestamp: 1764003000000 },
    ],
    'chat-priv'
  );
  const lane = [...store.pluginLanes.values()][0];
  const latest = lane.history[0];

  // 1) headerHint on non-system plugin segment must be empty
  const userSegMap = latest.diff.segmentMap.find((s) => s.role === 'user');
  assert.equal(userSegMap.headerHint, '', 'Non-system plugin segment must never expose user:/assistant: headerHint');

  // 2) enrichEntryWithLorebooks must skip plugin lanes
  const enriched = core.enrichEntryWithLorebooks(latest, [{ comment: '비밀 로어북', content: 'SYSTEM_MARKER_ALPHA_111' }]);
  assert.equal(enriched, false, 'enrichEntryWithLorebooks must skip plugin lanes');

  // 3) buildAiConsultExport defaults plugin firstDiff snippets to OFF
  const cfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: false, ttlMode: 'auto' };
  const laneSt = core.evaluateGuardStatus(lane.history, cfg, 'chat-priv', { scope: 'plugin', lane });
  const mdDefault = core.buildAiConsultExport(lane.history, laneSt, cfg, 'chat-priv', store.diagnostics, {
    scope: lane.laneId,
    store,
    lane,
    includePluginDiffSnippets: false,
  });
  assert.ok(mdDefault.includes('플러그인 입력/동적 메모리 구간 보호를 위해 스니펫 생략'));
  assert.equal(mdDefault.includes('PRIVATE_NSFW_DIALOGUE_NEVER_LEAK'), false);
  assert.equal(mdDefault.includes('10:05:09'), false, 'Default plugin export must omit firstDiff snippets');

  // 4) Opt-in includePluginDiffSnippets: true exposes system diff snippets while still never leaking user dialogue
  const mdOptIn = core.buildAiConsultExport(lane.history, laneSt, cfg, 'chat-priv', store.diagnostics, {
    scope: lane.laneId,
    store,
    lane,
    includePluginDiffSnippets: true,
  });
  assert.ok(mdOptIn.includes('10:05:09'), 'Opt-in plugin export should include system diff snippet');
  assert.equal(mdOptIn.includes('PRIVATE_NSFW_DIALOGUE_NEVER_LEAK'), false, 'User dialogue must still never leak');

  // 5) buildSafeDiagnosticReport includes 비채팅 제외 and zero snippets
  const safeRep = core.buildSafeDiagnosticReport(lane.history, laneSt, cfg, 'chat-priv', store.diagnostics, {
    scope: lane.laneId,
    store,
    lane,
  });
  assert.ok(safeRep.includes('비채팅 제외: 0건'));
  assert.equal(safeRep.includes('PRIVATE_NSFW_DIALOGUE_NEVER_LEAK'), false);
});

// T37. 분리 링버퍼 격리: 플러그인 25건 폭주에도 메인 채팅 5건 절대 미축출 + LRU 상한(16 레인 / 레인당 12건)
test('T37: Segregated ring buffers prevent plugin bursts from evicting Main RP turns', () => {
  const store = core.createSessionStore();
  const url = 'https://api.openai.com/v1/chat/completions';
  const ok = JSON.stringify({ usage: { prompt_tokens: 4000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 3200 } } });

  const logsAsc = [];
  for (let i = 1; i <= 5; i++) {
    const msgs = [{ role: 'system', content: 'MAIN_STABLE_SYS_' + 'S'.repeat(300) }];
    for (let j = 1; j <= i; j++) {
      msgs.push({ role: 'user', content: `Main turn ${j}` });
      if (j < i) msgs.push({ role: 'assistant', content: `Main reply ${j}` });
    }
    logsAsc.push({ url, status: 200, body: JSON.stringify({ model: 'gpt-5', messages: msgs }), response: ok });
  }
  // 25 plugin calls on 1 lens (should cap that lane's history at 24 without evicting any Main turn!)
  for (let p = 1; p <= 25; p++) {
    logsAsc.push({
      url,
      status: 200,
      body: JSON.stringify({
        model: 'gpt-5-mini',
        messages: [
          { role: 'system', content: '[LIBRA LENS ANALYZER]\n## Lens: BurstTest\nStatic rule.' },
          { role: 'user', content: `Plugin burst payload #${p}` },
        ],
      }),
      response: ok,
    });
  }

  core.ingestFetchLogs(store, logsAsc.reverse(), 'chat-buf');
  assert.equal(store.mainHistory.length, 5, 'All 5 Main RP turns must remain intact in mainHistory');
  const burstLane = [...store.pluginLanes.values()][0];
  assert.equal(burstLane.history.length, 24, 'Per-plugin-lane ring buffer must cap at 24');
  assert.equal(store.history.filter((h) => h.isLikelyMain).length, 5, 'Synced store.history must always retain all Main turns');
});

// T38. 같은 모델 레인 단위 수동 지정(Tier 0) + 메인 베이스라인 롤백 + 승격 복원
test('T38: Per-lane same-model override (Tier 0) re-routes entries and rolls back Main baseline cleanly', () => {
  const store = core.createSessionStore();
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent';
  const ok = JSON.stringify({ usageMetadata: { promptTokenCount: 10000, cachedContentTokenCount: 8000, candidatesTokenCount: 100 } });

  const main1 = JSON.stringify({
    model: 'gemini-4-carbon',
    systemInstruction: { parts: [{ text: 'MAIN_STORY_SYSTEM\n' + 'Story rules '.repeat(60) }] },
    contents: [{ role: 'user', parts: [{ text: 'Main turn 1' }] }],
  });
  const sideOnSameModel = JSON.stringify({
    model: 'gemini-4-carbon',
    systemInstruction: { parts: [{ text: 'CUSTOM_UNLISTED_HELPER\n## Helper: InventoryCard\nRender sidebar.' }] },
    contents: [{ role: 'user', parts: [{ text: 'Sidebar input' }] }],
  });

  core.ingestFetchLogs(
    store,
    [
      { url, status: 200, body: sideOnSameModel, response: ok },
      { url, status: 200, body: main1, response: ok },
    ],
    'chat-ov'
  );
  assert.equal(store.mainHistory.length, 2);
  const sideEntry = store.mainHistory[0];
  assert.ok(sideEntry.templateKey);

  // Demote sideOnSameModel's templateKey to plugin (same model gemini-4-carbon stays Main!)
  const cfg = {
    ignoredModels: [],
    laneOverrides: { [sideEntry.templateKey]: { role: 'plugin', modelHint: 'gemini-4-carbon', headerPreview: 'InventoryCard', ts: Date.now() } },
  };
  core.applyOverrideAndReroute(store, cfg);
  assert.equal(store.mainHistory.length, 1, 'Demoted template must leave mainHistory');
  assert.equal(store.mainHistory[0].model, 'gemini-4-carbon', 'Main RP on exact same model must stay in mainHistory');
  assert.equal(store.pluginLanes.size, 1, 'Demoted template must move to pluginLanes');
  assert.equal(store.lastMainByChat.get('chat-ov').length, 1, 'Demoted lane must be rolled back from lastMainByChat');

  // Promote back to main
  cfg.laneOverrides[sideEntry.templateKey].role = 'main';
  core.applyOverrideAndReroute(store, cfg);
  assert.equal(store.mainHistory.length, 2, 'Promoted template must return to mainHistory');
  assert.equal(store.pluginLanes.size, 0, 'Empty plugin lane must be removed after promotion');
});

// T39. collectionMode === 'main_only' (메인 채팅만 단독 수집)
test('T39: collectionMode main_only skips plugin lanes cleanly while counting skippedPluginCount & ignoredMediaCount', () => {
  const store = core.createSessionStore();
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent';
  const ok = JSON.stringify({ usageMetadata: { promptTokenCount: 12000, cachedContentTokenCount: 9500, candidatesTokenCount: 200 } });

  const main1 = JSON.stringify({
    model: 'gemini-4-carbon',
    systemInstruction: { parts: [{ text: 'MAIN_RP_ONLY ' + 'Rules '.repeat(60) }] },
    contents: [{ role: 'user', parts: [{ text: '안녕' }] }],
  });
  const lens1 = JSON.stringify({
    model: 'gemini-4-carbon',
    systemInstruction: { parts: [{ text: '[LIBRA LENS ANALYZER]\n## Lens: 비밀/인지\nAnalyze.' }] },
    contents: [{ role: 'user', parts: [{ text: '대화' }] }],
  });
  const emb = JSON.stringify({ model: 'text-embedding-3-small', input: ['vec'] });

  core.ingestFetchLogs(
    store,
    [
      { url: 'https://api.openai.com/v1/embeddings', status: 200, body: emb, response: '{}' },
      { url, status: 200, body: lens1, response: ok },
      { url, status: 200, body: main1, response: ok },
    ],
    'chat-mo',
    { collectionMode: 'main_only' }
  );
  assert.equal(store.mainHistory.length, 1);
  assert.equal(store.pluginLanes.size, 0, 'main_only must not create plugin lanes');
  assert.equal(store.diagnostics.skippedPluginCount, 1);
  assert.equal(store.diagnostics.ignoredMediaCount, 1);
  assert.equal(store.diagnostics.unrecognizedCount, 0);
});

// T40. v0.7.1 메타데이터·권한·다중 웨이브·UI 계약 정적 검증
test('T40: v0.7.1 metadata, monitor_scope arg, opt-in replacer gate, input handler contract, multi-wave timers, and UI contracts', () => {
  const verM40 = rawSource.match(/^\/\/@version\s+([^\r\n]+)/m);
  assert.ok(verM40, '//@version header must be present');
  assert.equal(verM40[1].trim(), core.PLUGIN_VERSION, '//@version header must match core.PLUGIN_VERSION');
  const verEnd = verM40.index + verM40[0].length;
  assert.ok(Buffer.byteLength(rawSource.slice(0, verEnd), 'utf8') <= 500, '//@version header must stay within 500 UTF-8 bytes');
  const updateUrlLine = '//@update-url https://raw.githubusercontent.com/BBsouS/ma-risu-plugins/main/anchan-cache-guard.js';
  assert.ok(rawSource.includes(updateUrlLine), '//@update-url header must be present');
  const updEnd = rawSource.indexOf(updateUrlLine) + updateUrlLine.length;
  assert.ok(Buffer.byteLength(rawSource.slice(0, updEnd), 'utf8') <= 500, '//@update-url header must stay within 500 UTF-8 bytes');
  assert.ok(rawSource.includes('//@arg monitor_scope string 감시 범위 (all / main_only, 기본 all)'));
  assert.ok(rawSource.includes("STORAGE_KEY_DEVICE = 'anchan_cache_guard_device_v3'"));
  const stripped = rawSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.equal(/addRisuChatListener/.test(stripped), false, 'Must never use addRisuChatListener');
  assert.equal(/\bgetDatabase\s*\(/.test(stripped), false, 'Must never require db permission (getDatabase)');
  assert.ok(rawSource.includes("addRisuScriptHandler('input', inputScriptHandler)"));
  assert.ok(rawSource.includes('return content;'), 'inputScriptHandler must return content unchanged');
  assert.ok(rawSource.includes('4200') && rawSource.includes('11000'), 'Multi-wave bounded sweeps must be configured');
  assert.ok(rawSource.includes('id="ag-export-plugin-snips"'), 'Export box must have opt-in plugin diff snippet checkbox');
  assert.ok(rawSource.includes('전체 기록(메인 + 플러그인)을 초기화했습니다.'));
  assert.ok(rawSource.includes('anchan-cache-consult-${getScopeFileSlug()}-${stamp}.md'));
});

// =========================================================================
// v0.4.0 Audit Fix 회귀 테스트 (T41 ~ T45 — #23 P0/P1/P2 전수 검증)
// =========================================================================

// T41. [P0 #1 & #2] user-only 플러그인/임의 대괄호 RP 대사 displayName 비유출 + flex-shrink:0 레이아웃 방어
test('T41: P0 #1 displayName RP prose leak sealed (1-seg translator & bracketed system prose) + P0 #2 flex-shrink:0 CSS', () => {
  const store = core.createSessionStore();
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent';
  const ok = JSON.stringify({ usageMetadata: { promptTokenCount: 500, cachedContentTokenCount: 0, candidatesTokenCount: 80 } });

  const tr1 = JSON.stringify({
    model: 'gemini-4-hydrogen',
    contents: [{ role: 'user', parts: [{ text: '다음 텍스트를 자연스럽게 한국어로 번역해 주세요:\n[침대 위에서 속삭이며] 오빠... 비밀 대사 1...' }] }],
  });
  const tr2 = JSON.stringify({
    model: 'gemini-4-hydrogen',
    contents: [{ role: 'user', parts: [{ text: '다음 텍스트를 자연스럽게 한국어로 번역해 주세요:\n[욕실에서 속삭이며] 비밀 대사 2...' }] }],
  });
  core.ingestFetchLogs(
    store,
    [
      { url, status: 200, body: tr2, response: ok, timestamp: 1764010060000 },
      { url, status: 200, body: tr1, response: ok, timestamp: 1764010000000 },
    ],
    'chat-p0'
  );

  assert.equal(store.pluginLanes.size, 1, '1-seg translator must not fragment into multiple lanes on bracketed RP lines');
  const trLane = [...store.pluginLanes.values()][0];
  assert.equal(trLane.displayName.includes('침대 위에서'), false, 'displayName must NEVER leak bracketed RP dialogue');
  assert.equal(trLane.displayName.includes('욕실에서'), false);

  const cfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: false, ttlMode: 'auto' };
  const st = core.evaluateGuardStatus(trLane.history, cfg, 'chat-p0', { scope: 'plugin', lane: trLane });
  const safeRep = core.buildSafeDiagnosticReport(trLane.history, st, cfg, 'chat-p0', store.diagnostics, { scope: 'plugin_summary', store });
  const exportMd = core.buildAiConsultExport(store.history, st, cfg, 'chat-p0', store.diagnostics, { scope: 'main', store });
  assert.equal(safeRep.includes('침대 위에서'), false, 'buildSafeDiagnosticReport must never leak user-only RP prose via displayName');
  assert.equal(exportMd.includes('침대 위에서'), false, 'buildAiConsultExport must never leak user-only RP prose via displayName');

  // Even inside role: 'system', arbitrary bracketed RP prose must NOT become displayName
  const sigSysProse = core.extractPluginSignature(
    {
      format: 'openai',
      model: 'gpt-5-mini',
      segmentCount: 2,
      segments: [
        { role: 'system', text: '[LIBRA LENS ANALYZER]\n[어젯밤 침대에서 속삭이며 나눈 비밀]\nAnalyze context.' },
        { role: 'user', text: 'dialogue' },
      ],
    },
    null
  );
  assert.equal(sigSysProse.displayName.includes('어젯밤 침대에서'), false, 'Arbitrary bracketed prose inside system must not leak into displayName');

  // P0 #2 CSS flex-column collapse protection
  assert.ok(rawSource.includes('.ag-lane-rail {') && rawSource.includes('flex-shrink: 0; min-width: 0; width: 100%;'));
  assert.ok(rawSource.includes('.ag-plugin-table-wrap {') && rawSource.includes('flex-shrink: 0; min-width: 0;'));
});

// T42. [P1 #3] Tier 4 일상 한국어 RP 대사("기억을 요약해 보자면...", "지금 네 감정 하나만...") 및 멀티턴 JSON TRPG 오탐 차단
test('T42: P1 #3 normal Korean RP dialogue and multi-turn JSON TRPG stay Main (not hijacked by Tier 4)', () => {
  const url = 'https://api.openai.com/v1/chat/completions';
  const rpSummaryTalk = core.classifyAndExtractRequest(
    JSON.stringify({
      model: 'gpt-5',
      messages: [
        { role: 'system', content: 'You are a roleplay narrator.' },
        { role: 'user', content: '어제 무슨 일이 있었지?' },
        { role: 'assistant', content: '도서관에서 고서를 찾았습니다.' },
        { role: 'user', content: '기억을 요약해 보자면 어젯밤 도서관에서 열쇠를 주웠던 것 같아.' },
      ],
    }),
    url
  );
  assert.equal(rpSummaryTalk.laneKind, 'main', 'Normal RP sentence "기억을 요약해 보자면..." must stay main');

  const rpEmotionTalk = core.classifyAndExtractRequest(
    JSON.stringify({
      model: 'gpt-5',
      messages: [
        { role: 'system', content: 'You are a roleplay narrator.' },
        { role: 'user', content: '솔직히 말해 줘.' },
        { role: 'assistant', content: '무엇을 말씀이신가요?' },
        { role: 'user', content: '지금 네 감정 하나만 솔직하게 말해 봐.' },
      ],
    }),
    url
  );
  assert.equal(rpEmotionTalk.laneKind, 'main', 'Normal RP sentence "지금 네 감정 하나만..." must stay main');

  const multiTurnJsonTrpg = core.classifyAndExtractRequest(
    JSON.stringify({
      model: 'gpt-5',
      messages: [
        { role: 'system', content: 'Return valid JSON only with story and stats for this TRPG session.' },
        { role: 'user', content: 'Turn 1' },
        { role: 'assistant', content: '{"story":"A","hp":10}' },
        { role: 'user', content: 'Turn 2' },
        { role: 'assistant', content: '{"story":"B","hp":9}' },
        { role: 'user', content: 'Turn 3' },
      ],
    }),
    url
  );
  assert.equal(multiTurnJsonTrpg.laneKind, 'main', 'Multi-turn JSON TRPG (assistantTurns >= 2) must stay main even with "Return valid JSON only"');
});

// T43. [P1 #4 & P1 #7 & P2 #12] Turn 2 stale burstGroupId/parallelPrefixHint 정리 + >10k 공유 프리픽스 렌즈 보존 + 9.5k KO/EN 정상 캐시 무오탐 + 복수 버스트 주석
test('T43: P1 #4 burstGroupId/hint lifecycle + P1 #7 >10k shared prefix head+tail & 24k cap + multi-burst annotation', () => {
  const store = core.createSessionStore();
  const gemUrl = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent';
  const t0 = 1764020000000;
  const sharedCtx = '공유 대화 컨텍스트 문장입니다. 주인공과 동료가 긴 대화를 이어간다. '.repeat(90);

  const mainBody = (n) =>
    JSON.stringify({
      model: 'gemini-4-carbon',
      systemInstruction: { parts: [{ text: 'MAIN_RP_BASE ' + 'Rule '.repeat(80) }] },
      contents: [
        { role: 'user', parts: [{ text: 'u1' }] },
        { role: 'model', parts: [{ text: 'm1' }] },
        { role: 'user', parts: [{ text: `turn ${n}` }] },
      ],
    });
  const lensBody = (name, ctx) =>
    JSON.stringify({
      model: 'gemini-4-carbon',
      systemInstruction: { parts: [{ text: `[LIBRA LENS ANALYZER]\n## Lens: ${name}\nShort lens rule.` }] },
      contents: [{ role: 'user', parts: [{ text: ctx }] }],
    });
  const okZero = JSON.stringify({ usageMetadata: { promptTokenCount: 6500, cachedContentTokenCount: 0, candidatesTokenCount: 150 } });
  const okHit = JSON.stringify({ usageMetadata: { promptTokenCount: 6500, cachedContentTokenCount: 5850, candidatesTokenCount: 150 } });

  // Turn 1: Main + 2 parallel lenses -> burst #1 with parallel_prefix_inverted
  core.ingestFetchLogs(
    store,
    [
      { url: gemUrl, status: 200, body: lensBody('Beta', sharedCtx), response: okZero, timestamp: t0 + 300 },
      { url: gemUrl, status: 200, body: lensBody('Alpha', sharedCtx), response: okZero, timestamp: t0 + 100 },
      { url: gemUrl, status: 200, body: mainBody(1), response: okHit, timestamp: t0 },
    ],
    'chat-b'
  );
  const lanes1 = [...store.pluginLanes.values()];
  const burst1Id = lanes1[0].history[0].burstGroupId;
  assert.ok(burst1Id);
  assert.equal(lanes1[0].history[0].pluginDiag.parallelPrefixInverted, true);

  // Turn 2 (60s later): Main + 2 parallel lenses -> MUST get a fresh Turn-2 burstGroupId (NOT burst1Id!)
  const sharedCtx2 = '두 번째 턴의 공유 대화 컨텍스트입니다. 새로운 사건이 벌어졌다. '.repeat(90);
  core.ingestFetchLogs(
    store,
    [
      { url: gemUrl, status: 200, body: lensBody('Beta', sharedCtx2), response: okZero, timestamp: t0 + 60300 },
      { url: gemUrl, status: 200, body: lensBody('Alpha', sharedCtx2), response: okZero, timestamp: t0 + 60100 },
      { url: gemUrl, status: 200, body: mainBody(2), response: okHit, timestamp: t0 + 60000 },
    ],
    'chat-b'
  );
  const burst2Id = lanes1[0].history[0].burstGroupId;
  assert.ok(burst2Id && burst2Id !== burst1Id, 'Turn 2 burst must mint a fresh burstGroupId, not reuse Turn 1 stale ID');

  // Turn 3 (120s later): Solo healthy call on Alpha with 90% cache hit -> clears stale parallelPrefixHint!
  core.ingestFetchLogs(
    store,
    [
      { url: gemUrl, status: 200, body: lensBody('Alpha', 'Short turn 3'), response: okHit, timestamp: t0 + 120100 },
    ],
    'chat-b'
  );
  const sumAfterSolo = core.computePluginSummaryMetrics(store);
  const alphaRow = sumAfterSolo.rows.find((r) => r.displayName.includes('Alpha'));
  assert.equal(alphaRow.parallelPrefixInverted, false, 'Healthy solo Turn 3 must clear stale parallelPrefixInverted flag');

  // P1 #7: >11.5k shared prefix BEFORE ## Lens: 비밀/인지 vs 관계/감정 separates into 2 lanes AND does NOT falsely fire parallel_prefix_inverted!
  const storeBig = core.createSessionStore();
  const bigSharedPrefix = '[LIBRA LENS ANALYZER]\n' + '공유 장기 대화 컨텍스트 블록과 세계관 배경 설명입니다. '.repeat(380);
  assert.ok(bigSharedPrefix.length > 11000, 'Shared prefix must exceed 10,000 chars');
  const bigA = JSON.stringify({
    model: 'gemini-4-carbon',
    systemInstruction: { parts: [{ text: `${bigSharedPrefix}\n## Lens: 비밀/인지\nExtract secrets.` }] },
    contents: [{ role: 'user', parts: [{ text: sharedCtx }] }],
  });
  const bigB = JSON.stringify({
    model: 'gemini-4-carbon',
    systemInstruction: { parts: [{ text: `${bigSharedPrefix}\n## Lens: 관계/감정\nExtract emotions.` }] },
    contents: [{ role: 'user', parts: [{ text: sharedCtx }] }],
  });
  core.ingestFetchLogs(
    storeBig,
    [
      { url: gemUrl, status: 200, body: bigB, response: okHit, timestamp: t0 + 200 },
      { url: gemUrl, status: 200, body: bigA, response: okHit, timestamp: t0 + 100 },
    ],
    'chat-big'
  );
  assert.equal(storeBig.pluginLanes.size, 2, '>10k shared prefix with trailing lens headers must split into 2 lanes via head+tail');
  const bigSum = core.computePluginSummaryMetrics(storeBig);
  assert.equal(bigSum.parallelPrefixHints.length, 0, '>4096 estToken shared prefix must NOT falsely fire parallel_prefix_inverted');
});

// T44. [P1 #5, P1 #6, P2 #11] 지연 ignoredModels 플러그인 이관 + 확정 턴 강등 시 메인 기준선 복구 + Phase2 plugin->ignored + ignoredAuxHistory 최신순 정렬
test('T44: P1 #5 delayed plugin ignoredModels + P1 #6 settled Main demote baseline recovery & Phase 2 + P2 #11 ignoredAux sort', () => {
  // 1) P1 #5: unknown-model plugin entry resolves to ignoredModel -> removed from pluginLanes, moved to ignoredAuxHistory
  const storeIgn = core.createSessionStore();
  const proxyUrl = 'https://my-proxy.example/relay';
  const plugBody = JSON.stringify({
    messages: [
      { role: 'system', content: '[LIBRA LENS ANALYZER]\n## Lens: 비밀/인지\nAnalyze.' },
      { role: 'user', content: 'Dialogue snippet' },
    ],
  });
  core.ingestFetchLogs(
    storeIgn,
    [{ url: proxyUrl, status: undefined, body: plugBody, response: 'Streamed Fetch' }],
    'room-p5',
    { ignoredModels: ['gemini-aux-ign'] }
  );
  assert.equal(storeIgn.pluginLanes.size, 1);
  core.ingestFetchLogs(
    storeIgn,
    [{ url: proxyUrl, status: 200, body: plugBody, response: JSON.stringify({ model: 'gemini-aux-ign', usage: { prompt_tokens: 1000, completion_tokens: 20 } }) }],
    'room-p5',
    { ignoredModels: ['gemini-aux-ign'] }
  );
  assert.equal(storeIgn.pluginLanes.size, 0, 'Empty plugin lane must be deleted when delayed model is ignored');
  assert.equal(storeIgn.ignoredAuxHistory.length, 1);
  assert.equal(storeIgn.ignoredAuxHistory[0].diff.causeCode, 'aux_call');

  // 2) P1 #6: Settled Main entry (usage.found === true) demoted -> lastMainByChat rebuilt from remaining Main turns, diff/pluginDiag reset, Phase 2 plugin->ignored
  const storeOv = core.createSessionStore();
  const url = 'https://api.openai.com/v1/chat/completions';
  const ok = JSON.stringify({ usage: { prompt_tokens: 5000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 4000 } } });
  const m1 = JSON.stringify({ model: 'gpt-5', messages: [{ role: 'system', content: 'SHARED_SYS_PREFIX '.repeat(30) + 'MAIN_A' }, { role: 'user', content: 'Main turn 1' }] });
  const m2Demote = JSON.stringify({ model: 'gpt-5', messages: [{ role: 'system', content: 'SHARED_SYS_PREFIX '.repeat(30) + 'SIDE_B' }, { role: 'user', content: 'Side prompt' }] });
  core.ingestFetchLogs(
    storeOv,
    [
      { url, status: 200, body: m2Demote, response: ok },
      { url, status: 200, body: m1, response: ok },
    ],
    'room-p6'
  );
  assert.equal(storeOv.mainHistory.length, 2);
  const demoted = storeOv.mainHistory[0];
  assert.equal(demoted.usage.found, true);
  assert.equal(demoted.diff.comparable, true, 'Initially compared against m1');

  const cfg = {
    ignoredModels: [],
    laneOverrides: { [demoted.templateKey]: { role: 'plugin', modelHint: 'gpt-5', headerPreview: 'SIDE_B', ts: Date.now() } },
  };
  core.applyOverrideAndReroute(storeOv, cfg);
  assert.equal(storeOv.lastMainByChat.has('room-p6'), true, 'Demoting settled overlapping entry must restore/retain remaining Main lane');
  const pLane = [...storeOv.pluginLanes.values()][0];
  assert.equal(pLane.history[0].diff.causeCode, 'baseline', 'Demoted entry must reset cross-lane diff to neutral baseline');
  assert.equal(pLane.history[0].diff.firstDiff, null, 'Demoted entry must clear stale Main firstDiff');

  // Phase 2: ignoring model removes entries from pluginLanes too
  cfg.laneOverrides = {};
  cfg.ignoredModels = ['gpt-5'];
  core.applyOverrideAndReroute(storeOv, cfg);
  assert.equal(storeOv.pluginLanes.size, 0, 'Phase 2 ignoredModels must move matching plugin lane entries to ignoredAuxHistory');
  assert.equal(storeOv.ignoredAuxHistory.length, 2);

  // 3) P2 #11: Bulk demote >24 entries preserves newest _seq order in ignoredAuxHistory
  const storeBulk = core.createSessionStore();
  const bulkLogs = [];
  for (let i = 1; i <= 28; i++) {
    bulkLogs.push({
      url,
      status: 200,
      body: JSON.stringify({ model: 'bulk-model', messages: [{ role: 'system', content: 'SYS' }, { role: 'user', content: `msg ${i}` }] }),
      response: ok,
    });
  }
  core.ingestFetchLogs(storeBulk, bulkLogs.reverse(), 'room-bulk');
  const newestSeq = storeBulk.mainHistory[0]._seq;
  core.applyOverrideAndReroute(storeBulk, { ignoredModels: ['bulk-model'], laneOverrides: {} });
  assert.equal(storeBulk.ignoredAuxHistory.length, 24);
  assert.equal(storeBulk.ignoredAuxHistory[0]._seq, newestSeq, 'Newest entry must be first in ignoredAuxHistory and never evicted');
});

// T45. [P2 #8, #9, #10, #12] ISO 타임스탬프 파싱, 2차 system 변조 비마스킹, suspicious below_min 차단, 플러그인 공존 시 Main 에러 Export, 라이프사이클 가드
test('T45: P2 #8/#9/#10/#12 ISO timestamps, secondary system diff guard, suspicious below_min guard, Main errors in Export, lifecycle guards', () => {
  // P2 #9: ISO date strings parsed, time-only strings rejected
  assert.ok(core.parseLogTimestampMs('2026-11-25T10:00:00.000Z') > 0);
  assert.equal(core.parseLogTimestampMs('14:23:05'), null);
  assert.equal(core.parseLogTimestampMs('오후 2:23:05'), null);

  // P2 #10: Secondary system segment mutation in plugin lane must NOT be masked as plugin_payload_changed
  const prevSys2 = [
    { index: 0, role: 'explicit_cache', label: 'Explicit Cache', text: 'cachedContents/1' },
    { index: 1, role: 'system', label: 'System Instruction', text: 'Static system v1' },
    { index: 2, role: 'user', label: 'user #1', text: 'Dialogue' },
  ];
  const currSys2 = [
    prevSys2[0],
    { index: 1, role: 'system', label: 'System Instruction', text: 'Mutated system v2' },
    prevSys2[2],
  ];
  const diffSys2 = core.computePrefixDiff(prevSys2, currSys2, { format: 'gemini', lastBpIdx: -1, laneKind: 'plugin' });
  assert.notEqual(diffSys2.causeCode, 'plugin_payload_changed', 'Mutated secondary system segment must not be masked as benign plugin_payload_changed');

  // P2 #12: Main AI Consult Export still shows HTTP 429 API errors even when pluginLanes exist
  const storeErr = core.createSessionStore();
  const gemUrl = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent';
  const okRes = JSON.stringify({ usageMetadata: { promptTokenCount: 8000, cachedContentTokenCount: 6000, candidatesTokenCount: 100 } });
  core.ingestFetchLogs(
    storeErr,
    [
      { url: gemUrl, status: 429, body: JSON.stringify({ model: 'gemini-4-carbon', systemInstruction: { parts: [{ text: 'MAIN_SYS' }] }, contents: [{ role: 'user', parts: [{ text: 'retry' }] }] }), response: JSON.stringify({ error: { message: 'Quota exceeded' } }), timestamp: '2026-11-25T10:00:10.000Z' },
      { url: gemUrl, status: 200, body: JSON.stringify({ model: 'gemini-4-carbon', systemInstruction: { parts: [{ text: '[LIBRA LENS ANALYZER]\n## Lens: 비밀/인지' }] }, contents: [{ role: 'user', parts: [{ text: 'ctx' }] }] }), response: okRes, timestamp: '2026-11-25T10:00:05.000Z' },
      { url: gemUrl, status: 200, body: JSON.stringify({ model: 'gemini-4-carbon', systemInstruction: { parts: [{ text: 'MAIN_SYS' }] }, contents: [{ role: 'user', parts: [{ text: 'hi' }] }] }), response: okRes, timestamp: '2026-11-25T10:00:00.000Z' },
    ],
    'chat-err'
  );
  assert.equal(storeErr.mainHistory[0].hasRealLogTs, true, 'ISO timestamp must set hasRealLogTs=true');
  const cfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: false, ttlMode: 'auto' };
  const stErr = core.evaluateGuardStatus(storeErr.mainHistory, cfg, 'chat-err');
  const mdErr = core.buildAiConsultExport(storeErr.history, stErr, cfg, 'chat-err', storeErr.diagnostics, { scope: 'main', store: storeErr });
  assert.ok(mdErr.includes('## 3. 분리된 플러그인 레인 요약'));
  assert.ok(mdErr.includes('## 4. 최근 API 오류 요청'), 'Main Export must retain API errors even when plugin lanes exist');
  assert.ok(mdErr.includes('HTTP 429'));

  // P2 #8 & #12 static checks
  assert.ok(rawSource.includes('let isUnloaded = false;'));
  assert.ok(rawSource.includes('HTTP ${escapeHtml(item.status'));
  assert.ok(rawSource.includes('const safeOverrideHeader ='));
  assert.ok(rawSource.includes('이제부터 새 플러그인 호출을 건너뜁니다.'));
});

// =========================================================================
// v0.4.0 Fable 5.2 Audit Fix 회귀 테스트 (T46 ~ T52 — 13개 수정 전수 검증)
// =========================================================================

// T46. [M1 & M2] 에러 플러그인 호출 mainHistory 오염 차단 + 지연 Anthropic 포맷 승격 레인 파편화 방지
test('T46: [M1 & M2] Error plugin calls stay in pluginLanes (never pollute mainHistory) & openai<->anthropic format compatibility prevents lane fragmentation', () => {
  // M1: Plugin HTTP 429 stays in pluginLanes with proper laneId/laneLabel and does not mutate baseline or burst state
  const store = core.createSessionStore();
  const gemUrl = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent';
  const t0 = 1764030000000;
  const okRes = JSON.stringify({ usageMetadata: { promptTokenCount: 6000, cachedContentTokenCount: 4000, candidatesTokenCount: 100 } });
  const err429 = JSON.stringify({ error: { message: '429 Resource Exhausted' } });

  const main1 = JSON.stringify({
    model: 'gemini-4-carbon',
    systemInstruction: { parts: [{ text: 'MAIN_RP_SYS ' + 'Rule '.repeat(80) }] },
    contents: [{ role: 'user', parts: [{ text: 'Main turn 1' }] }],
  });
  const lensOk = JSON.stringify({
    model: 'gemini-4-carbon',
    systemInstruction: { parts: [{ text: '[LIBRA LENS ANALYZER]\n## Lens: 비밀/인지\nStatic lens rule.' }] },
    contents: [{ role: 'user', parts: [{ text: 'Turn 1 context' }] }],
  });
  const lensErr = JSON.stringify({
    model: 'gemini-4-carbon',
    systemInstruction: { parts: [{ text: '[LIBRA LENS ANALYZER]\n## Lens: 비밀/인지\nStatic lens rule.' }] },
    contents: [{ role: 'user', parts: [{ text: 'Turn 2 failed context' }] }],
  });
  const lensErrOnly = JSON.stringify({
    model: 'gemini-4-carbon',
    systemInstruction: { parts: [{ text: '[LIBRA LENS ANALYZER]\n## Lens: 관계/감정\nStatic lens rule.' }] },
    contents: [{ role: 'user', parts: [{ text: 'Turn 2 failed sibling' }] }],
  });
  const lensOk2 = JSON.stringify({
    model: 'gemini-4-carbon',
    systemInstruction: { parts: [{ text: '[LIBRA LENS ANALYZER]\n## Lens: 비밀/인지\nStatic lens rule.' }] },
    contents: [{ role: 'user', parts: [{ text: 'Turn 3 ok context' }] }],
  });

  core.ingestFetchLogs(
    store,
    [
      { url: gemUrl, status: 429, body: lensErrOnly, response: err429, timestamp: t0 + 1200 },
      { url: gemUrl, status: 429, body: lensErr, response: err429, timestamp: t0 + 1100 },
      { url: gemUrl, status: 200, body: lensOk, response: okRes, timestamp: t0 + 500 },
      { url: gemUrl, status: 200, body: main1, response: okRes, timestamp: t0 },
    ],
    'chat-m1'
  );

  assert.equal(store.mainHistory.length, 1, 'Error plugin calls must NEVER fall through into mainHistory');
  assert.equal(store.pluginLanes.size, 2, 'Error plugin calls must match/create their plugin lanes');
  const secretLane = [...store.pluginLanes.values()].find((l) => l.displayName.includes('비밀/인지'));
  assert.ok(secretLane);
  assert.equal(secretLane.history.length, 2);
  assert.equal(secretLane.history[0].isError, true);
  assert.equal(secretLane.history[0].laneId, secretLane.laneId);
  assert.equal(secretLane.history[0].laneLabel, secretLane.displayName);
  assert.equal(secretLane.history[0].burstGroupId, null, 'Error plugin call must skip burst scan');
  assert.equal(secretLane.lastRawTs, t0 + 500, 'Error plugin call must NOT overwrite lane.lastRawTs');
  assert.equal(secretLane.baselineByChat.get('chat-m1').segments[1].text, 'Turn 1 context', 'Error plugin call must NOT overwrite baselineByChat');

  // Next healthy call still compares against Turn 1 baseline
  core.ingestFetchLogs(
    store,
    [
      { url: gemUrl, status: 200, body: lensOk2, response: okRes, timestamp: t0 + 5000 },
      { url: gemUrl, status: 429, body: lensErrOnly, response: err429, timestamp: t0 + 1200 },
      { url: gemUrl, status: 429, body: lensErr, response: err429, timestamp: t0 + 1100 },
      { url: gemUrl, status: 200, body: lensOk, response: okRes, timestamp: t0 + 500 },
      { url: gemUrl, status: 200, body: main1, response: okRes, timestamp: t0 },
    ],
    'chat-m1'
  );
  assert.equal(secretLane.history[0].diff.comparable, true);
  assert.equal(secretLane.history[0].diff.causeCode, 'plugin_payload_changed');

  // M2: Proxy Claude plugin starts as openai -> delayed upgrade to anthropic -> Turn 2 arrives as openai -> SAME lane!
  assert.equal(core.formatsCompatible('openai', 'anthropic'), true);
  assert.equal(core.formatsCompatible('anthropic', 'openai'), true);
  assert.equal(core.formatsCompatible('gemini', 'anthropic'), false);

  const storeM2 = core.createSessionStore();
  const proxyUrl = 'https://custom-proxy.example/relay';
  const claudePlug1 = JSON.stringify({
    messages: [
      { role: 'system', content: '[LIBRA LENS ANALYZER]\n## Lens: 비밀/인지\nStable proxy lens.' },
      { role: 'user', content: 'Turn 1 dialogue' },
    ],
  });
  const claudePlug2 = JSON.stringify({
    messages: [
      { role: 'system', content: '[LIBRA LENS ANALYZER]\n## Lens: 비밀/인지\nStable proxy lens.' },
      { role: 'user', content: 'Turn 2 dialogue' },
    ],
  });
  const anthUsage = JSON.stringify({
    model: 'claude-sonnet-4-6',
    usage: { input_tokens: 500, cache_read_input_tokens: 4500, cache_creation_input_tokens: 0, output_tokens: 80 },
  });

  // Scan 1: Turn 1 pending (format='openai')
  core.ingestFetchLogs(
    storeM2,
    [{ url: proxyUrl, status: undefined, body: claudePlug1, response: 'Streamed Fetch', timestamp: t0 }],
    'chat-m2'
  );
  assert.equal(storeM2.pluginLanes.size, 1);
  const laneM2 = [...storeM2.pluginLanes.values()][0];
  assert.equal(laneM2.format, 'openai');

  // Scan 2: Turn 1 resolves with Anthropic usage -> upgrades lane.format to 'anthropic' and lane.model to 'claude-sonnet-4-6'
  core.ingestFetchLogs(
    storeM2,
    [{ url: proxyUrl, status: 200, body: claudePlug1, response: anthUsage, timestamp: t0 }],
    'chat-m2'
  );
  assert.equal(laneM2.format, 'anthropic');
  assert.equal(laneM2.model, 'claude-sonnet-4-6');

  // Scan 3: Turn 2 arrives pending (format='openai', model='unknown') -> MUST reuse same lane without creating _2 or downgrading model/format!
  core.ingestFetchLogs(
    storeM2,
    [
      { url: proxyUrl, status: undefined, body: claudePlug2, response: 'Streamed Fetch', timestamp: t0 + 10000 },
      { url: proxyUrl, status: 200, body: claudePlug1, response: anthUsage, timestamp: t0 },
    ],
    'chat-m2'
  );
  assert.equal(storeM2.pluginLanes.size, 1, 'Delayed Anthropic upgrade must NEVER fragment plugin lane into _2');
  assert.equal(laneM2.history.length, 2);
  assert.equal(laneM2.format, 'anthropic', 'Pending openai turn must not downgrade lane format from anthropic');
  assert.equal(laneM2.model, 'claude-sonnet-4-6', 'Pending unknown-model turn must not downgrade upgraded lane model');
  assert.equal(laneM2.history[0].diff.comparable, true);
});

// T47. [M3 & M4] 미인식 로그 사설 프록시 경로 토큰 마스킹 + 언더스코어/유니코드 호스트 URL 마스킹 우회 차단
test('T47: [M3 & M4] Private proxy path tokens masked in summarizeUnrecognizedLog & underscore/unicode host bypass sealed', () => {
  // M3: Private proxy with secret password in path
  const privWeird = core.summarizeUnrecognizedLog({
    url: 'https://my-proxy.internal/proxy/super_secret_pw_123/custom-hook',
    status: 200,
    body: '{"foo":1}',
  });
  assert.equal(privWeird.includes('super_secret_pw_123'), false, 'Private proxy path password must never leak');
  assert.equal(privWeird.includes('custom-hook'), false, 'Non-allowlisted private proxy path must be omitted');
  assert.ok(privWeird.startsWith('[커스텀 프록시/사설 호스트 마스킹됨] ('));

  const privStdTail = core.summarizeUnrecognizedLog({
    url: 'https://my-proxy.internal/proxy/super_secret_pw_123/v1/chat/completions',
    status: 200,
    body: '{"foo":1}',
  });
  assert.equal(privStdTail.includes('super_secret_pw_123'), false, 'Secret prefix before standard API tail must be stripped');
  assert.ok(privStdTail.startsWith('[커스텀 프록시/사설 호스트 마스킹됨]/v1/chat/completions ('));

  // M4: Underscore, unicode, IPv4-mapped IPv6, IPv6 zone ID, badport, and prefix-spoofed official hostnames
  const spoofSample = [
    'https://api.openai.com_x.evil.tld/secret/path?k=1',
    'https://my_proxy.internal/v1/relay?token=abc',
    'https://한글프록시.내부:8443/v1/chat',
    'https://evilaiplatform.googleapis.com/v1/secret',
    'http://[::ffff:192.168.1.1]:8080/secret',
    'http://[fe80::1%25eth0]/secret',
    'https://api.openai.com:badport/secret',
    'https://api.openai.com/v1/chat/completions?key=stripme',
    'https://us-central1-aiplatform.googleapis.com/v1/projects/my-gcp-id/locations/us-central1',
  ].join(' | ');
  const redacted = core.redactSensitiveText(spoofSample);
  for (const leak of [
    'evil.tld',
    'api.openai.com_x',
    '_proxy.internal',
    '한글프록시',
    'evilaiplatform',
    '192.168.1.1',
    'fe80::1',
    'eth0',
    'badport',
    '/secret',
    'stripme',
    'my-gcp-id',
  ]) {
    assert.equal(redacted.includes(leak), false, `Must fully mask spoof/private URL fragment: ${leak}`);
  }
  assert.ok(redacted.includes('https://api.openai.com/v1/chat/completions'), 'Legitimate OpenAI URL path kept without query');
  assert.ok(redacted.includes('https://us-central1-aiplatform.googleapis.com/v1/projects/[PROJECT_ID]/locations/us-central1'));
  assert.equal(core.maskHostForShare('api.openai.com_x.evil.tld'), '[커스텀 프록시/사설 호스트 마스킹됨]');
  assert.equal(core.maskHostForShare('my_proxy.internal'), '[커스텀 프록시/사설 호스트 마스킹됨]');
});

// T48. [M5] 메인 Export 비-system 세그먼트 RP 본문 스니펫 차단 vs Yumi 구조적 마커/system/tools 보존
test('T48: [M5] Main Export suppresses plain RP user/assistant snippets while preserving Yumi structural markers & system/tools', () => {
  const cfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: false, ttlMode: 'auto' };
  const makeEntry = (id, role, causeCode, prevSnippet, currSnippet) => ({
    id,
    chatKey: 'chat-m5',
    format: 'gemini',
    model: 'gemini-4-carbon',
    urlHost: 'generativelanguage.googleapis.com',
    isLikelyMain: true,
    isError: false,
    laneKind: 'main',
    cacheControlCount: 0,
    segmentCount: 4,
    estTokens: 5000,
    totalChars: 12000,
    ts: 1764040000000,
    usage: { found: true, promptTokens: 5000, cachedTokens: 0, outputTokens: 100, hitPct: 0 },
    diff: {
      comparable: true,
      prefixMatchPct: 35,
      samePrefixChars: 4000,
      prevTotalChars: 12000,
      causeCode,
      causeLabel: '중간 블록 변경',
      firstDiff: { segIndex: 2, role, label: `${role} #2`, charOffset: 0, prevSnippet, currSnippet },
    },
  });

  // 1) Plain RP dialogue in user segment with removed_block -> MUST be suppressed!
  const plainRpUser = makeEntry('m5-1', 'user', 'removed_block', 'SECRET_RP_DIALOGUE_LINE_A', 'SECRET_RP_DIALOGUE_LINE_B');
  const st1 = core.evaluateGuardStatus([plainRpUser], cfg, 'chat-m5');
  const md1 = core.buildAiConsultExport([plainRpUser], st1, cfg, 'chat-m5', null, { scope: 'main' });
  assert.equal(md1.includes('SECRET_RP_DIALOGUE_LINE_A'), false, 'Plain user RP snippet must NOT leak in Main Export');
  assert.equal(md1.includes('SECRET_RP_DIALOGUE_LINE_B'), false);
  assert.ok(md1.includes('*(일반 대화 본문 보호를 위해 스니펫 생략)*'));

  // 2) Plain RP dialogue in assistant/model segment with injected_before_cache -> MUST be suppressed!
  const plainRpModel = makeEntry('m5-2', 'model', 'injected_before_cache', 'SECRET_MODEL_PROSE_1', 'SECRET_MODEL_PROSE_2');
  const md2 = core.buildAiConsultExport([plainRpModel], st1, cfg, 'chat-m5', null, { scope: 'main' });
  assert.equal(md2.includes('SECRET_MODEL_PROSE_1'), false);
  assert.ok(md2.includes('*(일반 대화 본문 보호를 위해 스니펫 생략)*'));

  // 3) Yumi-converted user-role structural snippets MUST be preserved while mixed non-structural RP side is redacted per-side!
  for (const structuralMarker of [
    'system: # Setting 유서\nRule body',
    '# Additional Information for 유서\nRule body',
    '[Archive Center: records of earlier turns | abc]',
    '<turn_reference id="5">summary</turn_reference>',
  ]) {
    assert.equal(core.isSafeStructuralSnippet(structuralMarker), true);
    const yumiMixedA = makeEntry('m5-y', 'user', 'depth_shifted', structuralMarker, 'RAW_SECRET_RP_DIALOGUE_MIXED_CURR');
    const mdYA = core.buildAiConsultExport([yumiMixedA], st1, cfg, 'chat-m5', null, { scope: 'main' });
    assert.ok(mdYA.includes(structuralMarker.split('\n')[0]), `Yumi structural snippet must be preserved: ${structuralMarker}`);
    assert.equal(mdYA.includes('RAW_SECRET_RP_DIALOGUE_MIXED_CURR'), false, 'Non-structural RP currSnippet must be suppressed even when prevSnippet is structural');
    assert.ok(mdYA.includes('*(일반 대화 본문 보호를 위해 스니펫 생략)*'));

    const yumiMixedB = makeEntry('m5-y2', 'user', 'injected_before_cache', 'RAW_SECRET_RP_DIALOGUE_MIXED_PREV', structuralMarker);
    const mdYB = core.buildAiConsultExport([yumiMixedB], st1, cfg, 'chat-m5', null, { scope: 'main' });
    assert.ok(mdYB.includes(structuralMarker.split('\n')[0]));
    assert.equal(mdYB.includes('RAW_SECRET_RP_DIALOGUE_MIXED_PREV'), false, 'Non-structural RP prevSnippet must be suppressed even when currSnippet is structural');
  }

  // 4) system & tools roles MUST be preserved
  const sysEntry = makeEntry('m5-s', 'system', 'prefix_mutated', 'Old system rule', 'New system rule');
  const mdSys = core.buildAiConsultExport([sysEntry], st1, cfg, 'chat-m5', null, { scope: 'main' });
  assert.ok(mdSys.includes('Old system rule') && mdSys.includes('New system rule'));
});

// T49. [M6 & M7] 1-seg user-only templateKey 안정화 + P3 레인 일괄 override + applyOverrideAndReroute 형제 버스트 비오염
test('T49: [M6 & M7] 1-seg user-only fallback stabilization, P3 lane-wide override migration, and skipBurstScan isolation', () => {
  const url = 'https://api.openai.com/v1/chat/completions';
  const ok = JSON.stringify({ usage: { prompt_tokens: 4000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 0 } } });
  const t0 = 1764050000000;

  // M6-1: 1-seg user-only translator WITHOUT colon or delimiter -> stabilizes on 1 templateKey & 1 P1 lane!
  const store1Seg = core.createSessionStore();
  const u1 = JSON.stringify({
    model: 'gpt-5-mini',
    messages: [{ role: 'user', content: 'Translate the following text into Korean\nCompletely different RP sentence alpha 111.' }],
  });
  const u2 = JSON.stringify({
    model: 'gpt-5-mini',
    messages: [{ role: 'user', content: 'Translate the following text into Korean\nAnother totally different RP paragraph beta 222.' }],
  });
  const req1 = core.classifyAndExtractRequest(u1, url);
  const req2 = core.classifyAndExtractRequest(u2, url);
  assert.equal(req1.templateKey, req2.templateKey, '1-seg user-only fallback must hash only first line (<=200 chars), stabilizing templateKey');
  core.ingestFetchLogs(
    store1Seg,
    [
      { url, status: 200, body: u2, response: ok, timestamp: t0 + 10000 },
      { url, status: 200, body: u1, response: ok, timestamp: t0 },
    ],
    'chat-1seg'
  );
  assert.equal(store1Seg.pluginLanes.size, 1, '1-seg user-only translator must stay in 1 P1 lane across turns');

  // M6-1b: Multi-line user-only plugin prompts (1-seg AND 2-seg) must STILL be detected as plugin (no truncation regression!)
  for (const [label, msgs] of [
    ['1-seg LIBRA multi-line', [{ role: 'user', content: '[LIBRA]\nLens: 비밀/인지\nAnalyze hidden secrets.' }]],
    ['2-seg LIBRA multi-line', [{ role: 'user', content: '[LIBRA]\nLens: 비밀/인지' }, { role: 'user', content: 'Dialogue body' }]],
    ['1-seg V5 Analyzer multi-line', [{ role: 'user', content: '# V5 Analyzer\nUse only analyzer_catalog/response_contract.\nScene input.' }]],
    ['1-seg HypaMemory multi-line', [{ role: 'user', content: '[HypaMemory]\nSummarize the following conversation concisely.\nTurn 1...' }]],
  ]) {
    const r = core.classifyAndExtractRequest(JSON.stringify({ model: 'gpt-5-mini', messages: msgs }), url);
    assert.equal(r.laneKind, 'plugin', `${label} must classify as plugin`);
  }

  // M6-2: P3-grouped lane (with RAG shift) migrates ALL turns together when overridden via lane.templateKey
  const storeP3 = core.createSessionStore();
  const staticLines = Array.from({ length: 16 }, (_, i) => `Static instruction rule line ${i} for custom pipeline.`).join('\n');
  const p3a = JSON.stringify({
    model: 'gpt-5-mini',
    messages: [
      { role: 'system', content: `# HypaMemory Summarizer\n## Mode: Narrative\n${staticLines}` },
      { role: 'user', content: 'Dialogue 1' },
    ],
  });
  const p3b = JSON.stringify({
    model: 'gpt-5-mini',
    messages: [
      { role: 'system', content: `# HypaMemory Summarizer\n## Mode: Narrative\nInjected dynamic RAG line.\n${staticLines}` },
      { role: 'user', content: 'Dialogue 2' },
    ],
  });
  core.ingestFetchLogs(
    storeP3,
    [
      { url, status: 200, body: p3b, response: ok, timestamp: t0 + 20000 },
      { url, status: 200, body: p3a, response: ok, timestamp: t0 },
    ],
    'chat-m6p3'
  );
  assert.equal(storeP3.pluginLanes.size, 1);
  const p3Lane = [...storeP3.pluginLanes.values()][0];
  assert.equal(p3Lane.history.length, 2);
  assert.equal(p3Lane.history[0].templateKey, p3Lane.history[1].templateKey, 'P3-grouped turns must share templateKey');
  assert.ok(p3Lane.templateKey.startsWith('tpl:hypa:'));

  // Also test lane.templateKey check even when an entry inside lane.history has a synthetic differing templateKey
  p3Lane.history[0].templateKey = 'tpl:synthetic_drift';
  core.applyOverrideAndReroute(storeP3, {
    ignoredModels: [],
    laneOverrides: { [p3Lane.templateKey]: { role: 'main', ts: Date.now() } },
  });
  assert.equal(storeP3.pluginLanes.size, 0, 'Entire P3 lane must migrate together via lane.templateKey check');
  assert.equal(storeP3.mainHistory.length, 2);

  // M7: applyOverrideAndReroute must NOT run P2 sibling burst scan or mutate active sibling's burstGroupId
  const storeM7 = core.createSessionStore();
  const sharedCtx = 'Shared long dialogue context '.repeat(90);
  const activeLens = JSON.stringify({
    model: 'gpt-5',
    messages: [
      { role: 'system', content: '[LIBRA LENS ANALYZER]\n## Lens: Alpha\nActive lens.' },
      { role: 'user', content: sharedCtx },
    ],
  });
  const histMain = JSON.stringify({
    model: 'gpt-5',
    messages: [
      { role: 'system', content: 'CUSTOM_SIDE_WIDGET\n## Helper: SideCard\nRender card.' },
      { role: 'user', content: sharedCtx },
    ],
  });
  core.ingestFetchLogs(
    storeM7,
    [
      { url, status: 200, body: activeLens, response: ok, timestamp: t0 + 500 },
      { url, status: 200, body: histMain, response: ok, timestamp: t0 },
    ],
    'chat-m7'
  );
  const activeLane = [...storeM7.pluginLanes.values()][0];
  assert.equal(activeLane.history[0].burstGroupId, null);
  assert.equal(activeLane.lastBurstGroupId, null);

  const sideEntry = storeM7.mainHistory[0];
  core.applyOverrideAndReroute(storeM7, {
    ignoredModels: [],
    laneOverrides: { [sideEntry.templateKey]: { role: 'plugin', ts: Date.now() } },
  });
  assert.equal(activeLane.history[0].burstGroupId, null, 'Rerouting historical entry must NEVER mutate sibling history[0].burstGroupId');
  assert.equal(activeLane.lastBurstGroupId, null, 'Rerouting historical entry must NEVER mutate sibling lastBurstGroupId');
});

// T50. [L8 & L9] 지연 ignoredModels + 에러 동시 도착 이관(auxReason 설정) + Phase 2/3 api_error diff 보존
test('T50: [L8 & L9] Delayed ignoredModels + error migrates to ignoredAuxHistory with auxReason & Phase 2/3 preserve api_error diff', () => {
  const proxyUrl = 'https://my-proxy.example/relay';
  const t0 = 1764060000000;

  // L8: Pending Main AND Pending Plugin both resolve to ignored model + HTTP 429 in the same scan
  const storeL8 = core.createSessionStore();
  const mainBody = JSON.stringify({ messages: [{ role: 'user', content: 'Long proxy RP turn '.repeat(40) }] });
  const plugBody = JSON.stringify({
    messages: [
      { role: 'system', content: '[LIBRA LENS ANALYZER]\n## Lens: 비밀/인지\nAnalyze.' },
      { role: 'user', content: 'Dialogue snippet' },
    ],
  });
  core.ingestFetchLogs(
    storeL8,
    [
      { url: proxyUrl, status: undefined, body: plugBody, response: 'Streamed Fetch', timestamp: t0 + 100 },
      { url: proxyUrl, status: undefined, body: mainBody, response: 'Streamed Fetch', timestamp: t0 },
    ],
    'chat-l8',
    { ignoredModels: ['aux-err-model'] }
  );
  assert.equal(storeL8.mainHistory.length, 1);
  assert.equal(storeL8.pluginLanes.size, 1);

  const errWithModel = JSON.stringify({ model: 'aux-err-model', error: { message: 'Rate limited' } });
  core.ingestFetchLogs(
    storeL8,
    [
      { url: proxyUrl, status: 429, body: plugBody, response: errWithModel, timestamp: t0 + 100 },
      { url: proxyUrl, status: 429, body: mainBody, response: errWithModel, timestamp: t0 },
    ],
    'chat-l8',
    { ignoredModels: ['aux-err-model'] }
  );
  assert.equal(storeL8.mainHistory.length, 0, 'Delayed ignored+error Main entry must migrate out of mainHistory');
  assert.equal(storeL8.pluginLanes.size, 0, 'Delayed ignored+error Plugin entry must migrate out of pluginLanes');
  assert.equal(storeL8.ignoredAuxHistory.length, 2);
  for (const e of storeL8.ignoredAuxHistory) {
    assert.equal(e.auxReason, 'ignored_model', 'Migration must set auxReason=ignored_model');
    assert.equal(e.isError, true);
    assert.equal(e.diff.causeCode, 'api_error', 'Error diff must be preserved after migration');
  }

  // L9: applyOverrideAndReroute Phase 2 & Phase 3 preserve api_error diff
  const errPlugin = storeL8.ignoredAuxHistory.find((e) => e.isAutoAux);
  assert.ok(errPlugin);
  // Phase 3: ignored_aux -> plugin (un-ignore model)
  core.applyOverrideAndReroute(storeL8, { ignoredModels: [], laneOverrides: {} });
  assert.equal(storeL8.pluginLanes.size, 1);
  const backLane = [...storeL8.pluginLanes.values()][0];
  assert.equal(backLane.history[0].isError, true);
  assert.equal(backLane.history[0].diff.causeCode, 'api_error', 'Phase 3 ignored_aux->plugin must preserve api_error diff');
  assert.equal(storeL8.mainHistory.length, 1);
  assert.equal(storeL8.mainHistory[0].diff.causeCode, 'api_error', 'Phase 3 ignored_aux->main must preserve api_error diff');

  // Phase 2: plugin -> main override on error entry
  core.applyOverrideAndReroute(storeL8, {
    ignoredModels: [],
    laneOverrides: { [backLane.templateKey]: { role: 'main', ts: Date.now() } },
  });
  const movedMainErr = storeL8.mainHistory.find((e) => e.slotId === errPlugin.slotId);
  assert.ok(movedMainErr);
  assert.equal(movedMainErr.diff.causeCode, 'api_error', 'Phase 2 plugin->main must preserve api_error diff');
});

// T51. [L10 & L11] 다중 세그먼트 최적 배치 병렬 프리픽스 오탐 차단 + subLabel 페르소나 문구 노출 차단
test('T51: [L10 & L11] Multi-segment optimal parallel prefix avoids false positive & focus subLabel blocks persona prose', () => {
  // L10: [short common system][shared user context >= 4500 tok][lens-specific system]
  const storeOpt = core.createSessionStore();
  const url = 'https://api.openai.com/v1/chat/completions';
  const t0 = 1764070000000;
  const okHit = JSON.stringify({ usage: { prompt_tokens: 6000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 5200 } } });
  const bigSharedUser = '공유 대화 컨텍스트 문장입니다. 두 사람이 긴 이야기를 나누고 사건을 조사한다. '.repeat(260);
  assert.ok(bigSharedUser.length > 10000);

  const optA = JSON.stringify({
    model: 'gpt-5-mini',
    messages: [
      { role: 'system', content: '[LIBRA LENS ANALYZER]\nCommon short preamble.' },
      { role: 'user', content: bigSharedUser },
      { role: 'system', content: '## Lens: Alpha\nExtract alpha secrets.' },
    ],
  });
  const optB = JSON.stringify({
    model: 'gpt-5-mini',
    messages: [
      { role: 'system', content: '[LIBRA LENS ANALYZER]\nCommon short preamble.' },
      { role: 'user', content: bigSharedUser },
      { role: 'system', content: '## Lens: Beta\nExtract beta emotions.' },
    ],
  });
  core.ingestFetchLogs(
    storeOpt,
    [
      { url, status: 200, body: optB, response: okHit, timestamp: t0 + 200 },
      { url, status: 200, body: optA, response: okHit, timestamp: t0 + 100 },
    ],
    'chat-l10'
  );
  assert.equal(storeOpt.pluginLanes.size, 2);
  const sumOpt = core.computePluginSummaryMetrics(storeOpt);
  assert.equal(sumOpt.parallelPrefixHints.length, 0, 'Optimal [common sys][shared user][lens sys] must NOT false-positive parallel_prefix_inverted');

  // L11: Persona prose / bare character & setting names after 역할:/target:/domain:/관점: must NEVER become displayName
  for (const badLine of [
    '역할: 너는 ○○의 메이드다',
    '역할: 안젤라',
    '역할: Angela',
    '역할: Cold Hearted Maid',
    'target: 안젤라',
    'target: Lady Seraphina',
    'target: You are a medieval maid serving the lord.',
    '관점: 유서',
    'domain: 금지된성',
  ]) {
    const sigBad = core.extractPluginSignature(
      {
        format: 'openai',
        model: 'gpt-5',
        segmentCount: 2,
        segments: [
          { role: 'system', text: `${badLine}\nFollow the instructions.` },
          { role: 'user', text: 'hello' },
        ],
      },
      null
    );
    assert.equal(sigBad.subLabel, '', `Must reject persona/name subLabel for "${badLine}" (got "${sigBad.subLabel}")`);
  }

  // Valid structural/taxonomic focus labels still work!
  const sigValidKo = core.extractPluginSignature(
    {
      format: 'openai',
      model: 'gpt-5-mini',
      segmentCount: 2,
      segments: [
        { role: 'system', text: '[LIBRA LENS ANALYZER]\n## Lens: 비밀/인지\nAnalyze.' },
        { role: 'user', text: 'ctx' },
      ],
    },
    null
  );
  assert.equal(sigValidKo.displayName, 'LIBRA · 비밀/인지');

  const sigValidSlashStrict = core.extractPluginSignature(
    {
      format: 'openai',
      model: 'gpt-5-mini',
      segmentCount: 2,
      segments: [
        { role: 'system', text: '[LIBRA LENS ANALYZER]\n관점: 비밀/인지\nAnalyze.' },
        { role: 'user', text: 'ctx' },
      ],
    },
    null
  );
  assert.equal(sigValidSlashStrict.displayName, 'LIBRA · 비밀/인지');
});

// T52. [L12 & #13] 부트스트랩 중 unload 레이스 가드 + MAX_PLUGIN_LANE_HISTORY=24 & seenSlotIds LRU 축출 스래싱 차단
test('T52: [L12 & #13] Bootstrap mid-flight unload teardown guards & seenSlotIds prevents LRU eviction thrashing', () => {
  // #13: 18 distinct plugin lanes (> MAX_PLUGIN_LANES=16) in 20-log window -> rescanning SAME logs must add 0 (zero thrashing!)
  const store = core.createSessionStore();
  const url = 'https://api.openai.com/v1/chat/completions';
  const ok = JSON.stringify({ usage: { prompt_tokens: 3000, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 0 } } });
  const laneTags = [
    'Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta', 'Eta', 'Theta', 'Iota',
    'Kappa', 'Lambda', 'Mu', 'Nu', 'Xi', 'Omicron', 'Pi', 'Rho', 'Sigma',
  ];
  const logsNewestFirst = [];
  for (let i = laneTags.length - 1; i >= 0; i--) {
    const tag = laneTags[i];
    logsNewestFirst.push({
      url,
      status: 200,
      body: JSON.stringify({
        model: 'gpt-5-mini',
        messages: [
          { role: 'system', content: `[LIBRA LENS ANALYZER]\n## Lens: ${tag}\nUnique rule for ${tag} lens.` },
          { role: 'user', content: `Payload ${tag}` },
        ],
      }),
      response: ok,
      timestamp: 1764080000000 + i * 20000,
    });
  }

  const r1 = core.ingestFetchLogs(store, logsNewestFirst, 'chat-lru');
  assert.equal(r1.added, 18);
  assert.equal(store.pluginLanes.size, 16, 'pluginLanes capped at MAX_PLUGIN_LANES=16');
  assert.equal(store.seenSlotIds.size, 18, 'All 18 ingested slotIds recorded in seenSlotIds');

  // Rescan the exact same 18 logs -> evicted lanes Alpha & Beta MUST NOT re-ingest/thrash!
  const laneIdsBefore = [...store.pluginLanes.keys()];
  const r2 = core.ingestFetchLogs(store, logsNewestFirst, 'chat-lru');
  assert.equal(r2.added, 0, 'Evicted plugin lane slots must NOT re-ingest on subsequent scan');
  assert.equal(r2.updated, 0);
  assert.deepEqual([...store.pluginLanes.keys()], laneIdsBefore, 'Active plugin lanes must not thrash');

  // markClearWatermark clears seenSlotIds
  core.markClearWatermark(store, logsNewestFirst);
  assert.equal(store.seenSlotIds.size, 0, 'markClearWatermark must clear seenSlotIds');

  // L12: Verify every bootstrap await is guarded by isUnloaded + teardown
  const bootTail = rawSource.slice(rawSource.indexOf('await loadConfig();'));
  assert.ok(bootTail.includes('await loadConfig();\r\n    if (isUnloaded) return;') || bootTail.includes('await loadConfig();\n    if (isUnloaded) return;'));
  assert.ok(bootTail.includes('await Risu.unregisterUIPart(btn.id);'), 'Must immediately unregister button on late unload');
  assert.ok(bootTail.includes('await Risu.unregisterUIPart(setting.id);'), 'Must immediately unregister setting on late unload');
  assert.ok(bootTail.includes('await unmountFloatingWidget();'), 'Must immediately unmount widget on late unload');
  assert.ok(bootTail.includes('await Risu.removeRisuScriptHandler(mode, outputScriptHandler);'), 'Must immediately remove output handler on late unload');
  assert.ok(bootTail.includes("await Risu.removeRisuScriptHandler('input', inputScriptHandler);"), 'Must immediately remove input handler on late unload');
});

// =========================================================================
// v0.4.0 100% Offline Cache Timer & Expiry Alarm + ON/OFF Toggles (T53 ~ T60)
// =========================================================================

async function asyncTest(name, fn) {
  await fn();
  passed++;
  console.log(`PASS: ${name}`);
}

// T53. ON/OFF 스키마 · 파서 · 직렬화 · 정적 DOM/오프라인 순수성 검증
test('T53: ON/OFF TTL & Alarm schema, parsers, serializers, and offline/permission invariants', () => {
  assert.equal(core.__TEST_EXPORTS__, core, 'CoreAPI.__TEST_EXPORTS__ must be bound');
  assert.equal(core.TTL_ALARM_MIN_TOKENS, 15000);

  // parseTtlMode
  assert.equal(core.parseTtlMode('auto'), 'auto');
  assert.equal(core.parseTtlMode('on'), 'auto');
  assert.equal(core.parseTtlMode('true'), 'auto');
  assert.equal(core.parseTtlMode('1'), 'auto');
  assert.equal(core.parseTtlMode('yes'), 'auto');
  assert.equal(core.parseTtlMode('5m'), '5m');
  assert.equal(core.parseTtlMode('1h'), '1h');
  assert.equal(core.parseTtlMode('off'), 'off');
  assert.equal(core.parseTtlMode('false'), 'off');
  assert.equal(core.parseTtlMode('0'), 'off');
  assert.equal(core.parseTtlMode('no'), 'off');
  assert.equal(core.parseTtlMode('garbage'), 'auto');

  // parseTtlAlarmSec
  assert.equal(core.parseTtlAlarmSec(''), 45);
  assert.equal(core.parseTtlAlarmSec('on'), 45);
  assert.equal(core.parseTtlAlarmSec('true'), 45);
  assert.equal(core.parseTtlAlarmSec('1'), 45);
  assert.equal(core.parseTtlAlarmSec('yes'), 45);
  assert.equal(core.parseTtlAlarmSec('auto'), 45);
  assert.equal(core.parseTtlAlarmSec(true), 45);
  assert.equal(core.parseTtlAlarmSec(false), 0);
  assert.equal(core.parseTtlAlarmSec('off'), 0);
  assert.equal(core.parseTtlAlarmSec('false'), 0);
  assert.equal(core.parseTtlAlarmSec('0'), 0);
  assert.equal(core.parseTtlAlarmSec('no'), 0);
  assert.equal(core.parseTtlAlarmSec('45s'), 45);
  assert.equal(core.parseTtlAlarmSec('60s'), 60);
  assert.equal(core.parseTtlAlarmSec('90s'), 90);
  assert.equal(core.parseTtlAlarmSec('60'), 60);
  assert.equal(core.parseTtlAlarmSec('120s'), 45, 'Unsupported value falls back to 45');
  assert.equal(core.parseTtlAlarmSec('invalid'), 45);

  // serializeTtlAlarmArg round-trip
  assert.equal(core.serializeTtlAlarmArg(0), 'off');
  assert.equal(core.serializeTtlAlarmArg(-1), 'off');
  assert.equal(core.serializeTtlAlarmArg(45), '45s');
  assert.equal(core.serializeTtlAlarmArg(60), '60s');
  assert.equal(core.serializeTtlAlarmArg(90), '90s');
  for (const sec of [0, 45, 60, 90]) {
    assert.equal(core.parseTtlAlarmSec(core.serializeTtlAlarmArg(sec)), sec);
  }

  // Static schema & UI element verification + zero forbidden APIs
  assert.ok(rawSource.includes('//@arg ttl_alarm string'), 'Must declare //@arg ttl_alarm');
  assert.ok(rawSource.includes('id="ag-set-ttl-on"'), 'Must include #ag-set-ttl-on');
  assert.ok(rawSource.includes('id="ag-set-ttl-alarm-on"'), 'Must include #ag-set-ttl-alarm-on');
  assert.ok(rawSource.includes('id="ag-set-ttl-alarm"'), 'Must include #ag-set-ttl-alarm');
  assert.ok(rawSource.includes('id="ag-ttl-alarm-toggle"'), 'Must include #ag-ttl-alarm-toggle');

  const codeOnly = rawSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.equal(/\b(?:XMLHttpRequest|WebSocket|sendBeacon|Notification|AudioContext|webkitAudioContext)\b/.test(codeOnly), false);
  assert.equal(/\baddRisuChatListener\b/.test(codeOnly), false);
  assert.equal(/\bgetDatabase\s*\(/.test(codeOnly), false);
  assert.equal(core.createDefaultAssistConfig().enabled, false, 'beforeRequest assist MUST be strictly opt-in (default OFF)');
});

// T54. classifyFetchLogEntry 개선 (hasExplicitCache / cacheBreakpointCount / cacheRetention) + T2 하위호환 보존
test('T54: classifyFetchLogEntry hasExplicitCache, cacheBreakpointCount, cacheRetention & ingestFetchLogs propagation', () => {
  assert.equal(core.normalizeCacheRetention('24h'), '24h');
  assert.equal(core.normalizeCacheRetention('in-memory'), 'in_memory');
  assert.equal(core.normalizeCacheRetention('1H'), '1h');
  assert.equal(core.normalizeCacheRetention('unknown'), null);

  // 1) Gemini explicit cachedContent only (no cacheControl) -> hasExplicitCache=true, cacheBreakpointCount=0, cacheControlCount=1
  const gemExplicitOnly = core.classifyAndExtractRequest(
    JSON.stringify({
      cachedContent: 'cachedContents/xyz999',
      contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
    }),
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent'
  );
  assert.equal(gemExplicitOnly.hasExplicitCache, true);
  assert.equal(gemExplicitOnly.cacheControlCount, 1);
  assert.equal(gemExplicitOnly.cacheBreakpointCount, 0);

  // 2) T2 dual fixture: cachedContent + systemInstruction.parts[0].cacheControl -> cacheControlCount=2, cacheBreakpointCount=1
  const gemDual = core.classifyAndExtractRequest(
    JSON.stringify({
      cachedContent: 'cachedContents/abc123',
      systemInstruction: { parts: [{ text: 'Sys', cacheControl: { ttl: '1h' } }] },
      contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
    }),
    'https://custom-proxy.workers.dev/relay'
  );
  assert.equal(gemDual.hasExplicitCache, true);
  assert.equal(gemDual.cacheControlCount, 2, 'T2 backward compatibility preserved');
  assert.equal(gemDual.cacheBreakpointCount, 1);
  assert.equal(gemDual.cacheControlTtl, '1h');

  // 3) OpenAI / DeepSeek prompt_cache_retention extraction
  const oai24h = core.classifyAndExtractRequest(
    JSON.stringify({
      model: 'gpt-5',
      prompt_cache_retention: '24h',
      messages: [
        { role: 'system', content: 'S'.repeat(1200) },
        { role: 'user', content: 'hi' },
      ],
    }),
    'https://api.openai.com/v1/chat/completions'
  );
  assert.equal(oai24h.cacheRetention, '24h');
  assert.equal(oai24h.hasExplicitCache, false);

  const oaiMem = core.classifyAndExtractRequest(
    JSON.stringify({
      model: 'deepseek-chat',
      prompt_cache_retention: 'in-memory',
      messages: [{ role: 'user', content: 'hi' }],
    }),
    'https://api.deepseek.com/v1/chat/completions'
  );
  assert.equal(oaiMem.cacheRetention, 'in_memory');

  // 4) ingestFetchLogs propagates hasExplicitCache, cacheBreakpointCount, cacheRetention onto entry
  const store = core.createSessionStore();
  core.ingestFetchLogs(
    store,
    [
      {
        url: 'https://api.openai.com/v1/chat/completions',
        status: 200,
        body: JSON.stringify({
          model: 'gpt-5',
          prompt_cache_retention: '24h',
          messages: [
            { role: 'system', content: 'S'.repeat(1200) },
            { role: 'user', content: 'turn1' },
          ],
        }),
        response: JSON.stringify({ usage: { prompt_tokens: 20000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 18000 } } }),
        timestamp: 1764090000000,
      },
      {
        url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent',
        status: 200,
        body: JSON.stringify({
          cachedContent: 'cachedContents/explicit1',
          contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
        }),
        response: JSON.stringify({ usageMetadata: { promptTokenCount: 20000, cachedContentTokenCount: 15000, candidatesTokenCount: 50 } }),
        timestamp: 1764089990000,
      },
    ],
    'chat-t54'
  );
  assert.equal(store.mainHistory.length, 2);
  assert.equal(store.mainHistory[0].cacheRetention, '24h');
  assert.equal(store.mainHistory[0].hasExplicitCache, false);
  assert.equal(store.mainHistory[1].hasExplicitCache, true);
  assert.equal(store.mainHistory[1].cacheBreakpointCount, 0);
});

// T55. 프로바이더별 TTL 매트릭스 (Anthropic strict/BP0, Gemini explicit/implicit 4 vs 2.5, OpenAI 5m/24h, suspicious fallback, ts:null)
test('T55: Provider TTL matrix across Anthropic, Gemini explicit/implicit, OpenAI 5m/24h, usageSuspicious & backfill ts:null', () => {
  const baseTs = 1764100000000;
  const now60 = baseTs + 60 * 1000;

  // Anthropic 5m & 1h (strict)
  const anth5m = core.computeTtlInfo(
    { format: 'anthropic', model: 'claude-sonnet-4-6', cacheBreakpointCount: 2, cacheControlTtl: '5m', ts: baseTs },
    'auto',
    now60
  );
  assert.equal(anth5m.kind, 'strict');
  assert.equal(anth5m.ttlMs, 300000);
  assert.equal(anth5m.label, '캐시 TTL 04:00');
  assert.equal(anth5m.chipText, '4m');

  const anth1h = core.computeTtlInfo(
    { format: 'anthropic', model: 'claude-opus-4-6', cacheBreakpointCount: 1, cacheControlTtl: '1h', ts: baseTs },
    'auto',
    now60
  );
  assert.equal(anth1h.kind, 'strict');
  assert.equal(anth1h.ttlMs, 3600000);

  // Anthropic BP0 -> null unless cachedTokens or cacheCreationTokens > 0
  const anthBp0None = core.computeTtlInfo(
    { format: 'anthropic', model: 'claude-sonnet-4-6', cacheControlCount: 0, cacheBreakpointCount: 0, ts: baseTs, estTokens: 20000 },
    'auto',
    now60
  );
  assert.equal(anthBp0None, null, 'Anthropic BP0 with no measured cache activity must return null');

  const anthBp0Active = core.computeTtlInfo(
    {
      format: 'anthropic',
      model: 'claude-sonnet-4-6',
      cacheControlCount: 0,
      cacheBreakpointCount: 0,
      ts: baseTs,
      usage: { found: true, promptTokens: 20000, cachedTokens: 15000, cacheCreationTokens: 0 },
    },
    'auto',
    now60
  );
  assert.equal(anthBp0Active.kind, 'strict');

  // Gemini explicit cachedContent -> null in auto, active in manual 5m/1h
  const gemExpEntry = {
    format: 'gemini',
    model: 'gemini-4-carbon',
    hasExplicitCache: true,
    cacheControlCount: 1,
    cacheBreakpointCount: 0,
    ts: baseTs,
    estTokens: 20000,
  };
  assert.equal(core.computeTtlInfo(gemExpEntry, 'auto', now60), null, 'Gemini explicit cache must not fabricate 5m clock in auto');
  const gemExpManual = core.computeTtlInfo(gemExpEntry, '1h', now60);
  assert.equal(gemExpManual.kind, 'manual');
  assert.equal(gemExpManual.ttlMs, 3600000);

  // Gemini 4 (>=4096) vs Gemini 2.5 (>=2048) implicit
  assert.equal(
    core.computeTtlInfo({ format: 'gemini', model: 'gemini-4-carbon', ts: baseTs, estTokens: 3000 }, 'auto', now60),
    null,
    'Gemini 4 below 4096 tokens must return null'
  );
  const gem4Ok = core.computeTtlInfo({ format: 'gemini', model: 'gemini-4-carbon', ts: baseTs, estTokens: 5000 }, 'auto', now60);
  assert.equal(gem4Ok.kind, 'estimated');
  assert.equal(gem4Ok.label, '캐시 ~04:00 (추정)');
  assert.equal(gem4Ok.chipText, '~4m');

  assert.equal(
    core.computeTtlInfo({ format: 'gemini', model: 'gemini-2.5-pro', ts: baseTs, estTokens: 1800 }, 'auto', now60),
    null
  );
  const gem25Ok = core.computeTtlInfo({ format: 'gemini', model: 'gemini-2.5-pro', ts: baseTs, estTokens: 2200 }, 'auto', now60);
  assert.equal(gem25Ok.kind, 'estimated');

  // OpenAI / DeepSeek 5m vs 24h (>=1024)
  assert.equal(
    core.computeTtlInfo({ format: 'openai', model: 'gpt-5', ts: baseTs, estTokens: 900 }, 'auto', now60),
    null
  );
  const oai5m = core.computeTtlInfo({ format: 'openai', model: 'gpt-5', ts: baseTs, estTokens: 2000 }, 'auto', now60);
  assert.equal(oai5m.ttlMs, 300000);
  assert.equal(oai5m.kind, 'estimated');

  const oai24h = core.computeTtlInfo(
    { format: 'openai', model: 'gpt-5', cacheRetention: '24h', ts: baseTs, estTokens: 2000 },
    'auto',
    now60
  );
  assert.equal(oai24h.ttlMs, 86400000);
  assert.equal(oai24h.chipText, '~24h');

  // usageSuspicious falls back to estTokens
  const suspEntry = {
    format: 'gemini',
    model: 'gemini-4-carbon',
    ts: baseTs,
    estTokens: 2000,
    usageSuspicious: true,
    usage: { found: true, promptTokens: 50000, cachedTokens: 40000 },
  };
  assert.equal(core.computeTtlInfo(suspEntry, 'auto', now60), null, 'usageSuspicious must ignore bogus promptTokens/cachedTokens and fall back to estTokens');

  // Backfill ts: null -> null
  assert.equal(core.computeTtlInfo({ format: 'anthropic', cacheBreakpointCount: 1, ts: null }, 'auto', now60), null);
});

// T56. 적응형 타이머 계산 (경계 미스 0회, <=19회 기상) & formatTtlChipText & clampWidgetPos 뷰포트 여유
test('T56: Adaptive widget TTL timer math, formatTtlChipText, and clampWidgetPos 74px clearance', () => {
  assert.equal(core.formatTtlChipText(24 * 3600000, 'estimated'), '~24h');
  assert.equal(core.formatTtlChipText(300000, 'estimated'), '~5m');
  assert.equal(core.formatTtlChipText(300000, 'strict'), '5m');
  assert.equal(core.formatTtlChipText(90000, 'strict'), '1:30');
  assert.equal(core.formatTtlChipText(45000, 'estimated'), '~0:45');
  assert.equal(core.formatTtlChipText(0, 'strict'), '');
  assert.equal(core.formatTtlChipText(-5000, 'estimated'), '');

  // Exact boundary hits: 120s -> 90s (never overshoot to 60s), 50s -> 45s (never overshoot to 40s)
  const d120 = core.computeNextWidgetTtlDelayMs(120000, 45000);
  assert.equal(d120, 30025, '120s must wake right after 90s boundary, not 60s');
  const d50 = core.computeNextWidgetTtlDelayMs(50000, 45000);
  assert.equal(d50, 5025, '50s must wake right after 45s alarm boundary, not 40s');
  assert.equal(core.computeNextWidgetTtlDelayMs(0, 45000), null);
  assert.equal(core.computeNextWidgetTtlDelayMs(-100, 45000), null);

  // Full 300s simulation -> <= 19 wakeups and hits <=45s window cleanly
  let rem = 300000;
  let wakeups = 0;
  let hitAlarmWindow = false;
  while (rem > 0) {
    const delay = core.computeNextWidgetTtlDelayMs(rem, 45000);
    assert.ok(delay != null && delay >= 50);
    rem -= delay;
    wakeups++;
    if (rem > 0 && rem <= 45000 && rem > 40000) hitAlarmWindow = true;
    assert.ok(wakeups <= 25, 'Must not infinite-loop');
  }
  assert.ok(wakeups <= 19, `Expected <= 19 wakeups across 300s, got ${wakeups}`);
  assert.equal(hitAlarmWindow, true, 'Simulation must wake cleanly inside 45s..40s alarm trigger band');

  // clampWidgetPos: 74px top clearance & flipBubbleBelow
  const topClamped = core.clampWidgetPos(100, 9999, 1024, 768);
  assert.equal(topClamped.effBottom, 768 - 74, 'Top edge must reserve 74px for 54px avatar + top TTL chip');
  assert.equal(topClamped.flipBubbleBelow, true, 'Near top edge must flip bubble below avatar');

  const bottomNormal = core.clampWidgetPos(20, 88, 1024, 768);
  assert.equal(bottomNormal.effRight, 20);
  assert.equal(bottomNormal.effBottom, 88);
  assert.equal(bottomNormal.flipBubbleBelow, false);
});

// T57. 이중 경보 중재 (warn 우선) · 안티-내깅 게이트 · ackActiveWidgetBubble 격리 · 4종 문구 템플릿
test('T57: Dual-alert arbitration, anti-nagging gates, isolated bubble ack, and 4 copy templates', () => {
  const baseTs = 1764200000000;
  const at40sLeft = baseTs + 260000;
  const atExpired = baseTs + 301000;
  const cfg = {
    showFloating: true,
    alertBubble: true,
    cacheWarnPct: 30,
    cacheWarnStreak: 3,
    prefixWarnPct: 70,
    chibiTone: true,
    ttlMode: 'auto',
    ttlAlarmSec: 45,
  };
  const mkMain = (overrides = {}) => ({
    id: 'e-main-1',
    chatKey: 'charA:chat1',
    isLikelyMain: true,
    laneKind: 'main',
    isError: false,
    format: 'anthropic',
    model: 'claude-sonnet-4-6',
    cacheControlCount: 2,
    cacheBreakpointCount: 2,
    cacheControlTtl: '5m',
    ts: baseTs,
    estTokens: 20000,
    usage: { found: true, promptTokens: 20000, cachedTokens: 16000, cacheCreationTokens: 0, hitPct: 80 },
    diff: { comparable: true, prefixMatchPct: 100, causeCode: 'append_ok', causeLabel: '정상 누적' },
    ...overrides,
  });

  // 1) Token floor < 15,000 rejected
  const s1 = core.createSessionStore();
  const resFloor = core.evaluateTtlAlarmState(
    s1,
    [mkMain({ estTokens: 14999, usage: { found: true, promptTokens: 14999, cachedTokens: 12000, cacheCreationTokens: 0, hitPct: 80 } })],
    cfg,
    'charA:chat1',
    at40sLeft
  );
  assert.equal(resFloor.shouldShow, false);
  assert.equal(resFloor.reason, 'below_token_floor');

  // 2) Plugin lane excluded, room isolation enforced, isError / ts:null / broken prefix rejected
  assert.equal(core.evaluateTtlAlarmState(s1, [mkMain({ laneKind: 'plugin', isLikelyMain: false })], cfg, 'charA:chat1', at40sLeft).shouldShow, false);
  assert.equal(core.evaluateTtlAlarmState(s1, [mkMain()], cfg, 'charB:chat2', at40sLeft).shouldShow, false);
  assert.equal(core.evaluateTtlAlarmState(s1, [mkMain({ isError: true })], cfg, 'charA:chat1', at40sLeft).shouldShow, false);
  assert.equal(core.evaluateTtlAlarmState(s1, [mkMain({ ts: null })], cfg, 'charA:chat1', at40sLeft).shouldShow, false);
  assert.equal(
    core.evaluateTtlAlarmState(
      s1,
      [mkMain({ diff: { comparable: true, prefixMatchPct: 20, causeCode: 'system_changed', causeLabel: '시스템 변경' } })],
      cfg,
      'charA:chat1',
      at40sLeft
    ).shouldShow,
    false
  );

  // 3) Non-repeating ttlAlarmFiredEntryId latch + dryRun preservation + 0s auto-dismiss + markClearWatermark reset
  const s2 = core.createSessionStore();
  const dry = core.evaluateTtlAlarmState(s2, [mkMain()], cfg, 'charA:chat1', at40sLeft, null, { dryRun: true });
  assert.equal(dry.shouldShow, true);
  assert.equal(dry.newlyFired, true);
  assert.equal(s2.ttlAlarmFiredEntryId, null, 'dryRun must NOT consume ttlAlarmFiredEntryId');

  const first = core.evaluateTtlAlarmState(s2, [mkMain()], cfg, 'charA:chat1', at40sLeft);
  assert.equal(first.shouldShow, true);
  assert.equal(first.newlyFired, true);
  assert.equal(s2.ttlAlarmFiredEntryId, 'e-main-1');

  const second = core.evaluateTtlAlarmState(s2, [mkMain()], cfg, 'charA:chat1', at40sLeft + 5000);
  assert.equal(second.shouldShow, true);
  assert.equal(second.newlyFired, false, 'Must not re-trigger pulse on same entry');

  const expired = core.evaluateTtlAlarmState(s2, [mkMain()], cfg, 'charA:chat1', atExpired);
  assert.equal(expired.shouldShow, false, 'Must auto-dismiss at 0s');

  core.markClearWatermark(s2, []);
  assert.equal(s2.ttlAlarmFiredEntryId, null);
  assert.equal(s2.ttlAlarmAckedEntryId, null);
  assert.equal(s2.activeBubbleKind, null);

  // 4) Red warn preempts TTL alarm
  const brokenTurn = mkMain({ id: 'e-broken', diff: { comparable: true, prefixMatchPct: 30, causeCode: 'system_changed', causeLabel: '변경' } });
  const warnSt = core.evaluateGuardStatus([brokenTurn], cfg, 'charA:chat1', { nowMs: at40sLeft });
  assert.equal(warnSt.severity, 'warn');
  const preempted = core.evaluateTtlAlarmState(s2, [brokenTurn], cfg, 'charA:chat1', at40sLeft, warnSt);
  assert.equal(preempted.shouldShow, false);
  assert.equal(preempted.reason, 'guard_warn_active');

  // 5) ackActiveWidgetBubble isolation (dismissing ttl never touches ackedAlertId, dismissing warn never touches ttlAlarmAckedEntryId)
  const s3 = core.createSessionStore();
  s3.ackedAlertId = 'old_warn:1';
  s3.ttlAlarmFiredEntryId = 'e-main-1';
  s3.activeBubbleKind = 'ttl';
  core.ackActiveWidgetBubble(s3, [mkMain()], cfg, 'charA:chat1');
  assert.equal(s3.ttlAlarmAckedEntryId, 'e-main-1');
  assert.equal(s3.ackedAlertId, 'old_warn:1', 'Dismissing ttl bubble must NEVER touch ackedAlertId');
  assert.equal(s3.activeBubbleKind, null);

  s3.activeBubbleKind = 'warn';
  core.ackActiveWidgetBubble(s3, [brokenTurn], cfg, 'charA:chat1');
  assert.equal(s3.ackedAlertId, 'prefix_break:e-broken');
  assert.equal(s3.ttlAlarmAckedEntryId, 'e-main-1', 'Dismissing warn bubble must NEVER touch ttlAlarmAckedEntryId');

  // 6) All 4 copy templates (strict/estimated x chibi/neutral)
  const cStrictChibi = core.buildTtlAlarmCopy({ remainingMs: 45000, kind: 'strict' }, 25000, true);
  assert.equal(cStrictChibi.shortTitle, '삐삐! 캐시 식기 45초 전임니다!');
  assert.equal(cStrictChibi.bubbleText, '지금 한 턴 보내시면 캐시 타이머가 연장됨니다! (~25,000 tok)');

  const cStrictNeutral = core.buildTtlAlarmCopy({ remainingMs: 45000, kind: 'strict' }, 25000, false);
  assert.equal(cStrictNeutral.shortTitle, '캐시 만료 45초 전');
  assert.equal(cStrictNeutral.bubbleText, '만료 전에 다음 요청을 전송하면 캐시 TTL이 갱신됩니다. (~25,000 tok)');

  const cEstChibi = core.buildTtlAlarmCopy({ remainingMs: 38000, kind: 'estimated' }, 18500, true);
  assert.equal(cEstChibi.shortTitle, '삐삐! 캐시 식을 때 됨니다! (약 40초 전 추정)');
  assert.equal(cEstChibi.bubbleText, '암시적 캐시 추정 시간임니다. 이어서 대화하실 거면 슬슬 보내주십쇼! (~18,500 tok)');

  const cEstNeutral = core.buildTtlAlarmCopy({ remainingMs: 38000, kind: 'estimated' }, 18500, false);
  assert.equal(cEstNeutral.shortTitle, '암시적 캐시 만료 임박 (약 40초 전 추정)');
  assert.equal(cEstNeutral.bubbleText, '프로바이더 암시적 캐시 추정 유지 시간입니다. 대화를 이어가려면 곧 전송해 주세요. (~18,500 tok)');
});

// Helper: Mock Risuai + DOM + Fake Clock VM harness for T58, T59, T60
function createMockRuntimeHarness(opts = {}) {
  let clockNow = opts.startNow ?? 1764300000000;
  let nextTimerId = 1;
  const timers = new Map(); // id -> { fn, runAt, intervalMs, cleared }
  const ipcLog = [];
  const styleGates = []; // Optional deferred resolvers for T59
  let delayNextStyleCalls = 0;
  const createElemGates = [];
  let delayNextCreateElementCalls = 0;
  let activeCharIdx = 0;
  let activeChatIdx = 0;
  let activeChaId = 'char1';
  let activeChatId = 'room1';
  let failNextShowContainer = false;
  let failNextHideContainer = false;
  let failNextSetStyleKey = null;
  let failNextSetText = false;

  const argsStore = {
    show_floating: 'on',
    alert_bubble: 'on',
    cache_warn_pct: 30,
    cache_warn_streak: 3,
    prefix_warn_pct: 70,
    chibi_tone: 'on',
    ttl_mode: 'auto',
    ttl_alarm: 'on',
    monitor_scope: 'all',
    ...(opts.initialArgs || {}),
  };
  const setArgCalls = [];
  const localMap = new Map(Object.entries(opts.initialLocalStorage || {}));
  let currentFetchLogs = opts.fetchLogs || [];
  let fetchLogsError = opts.fetchLogsError || null;
  let unloadCallback = null;
  let scriptOutputHandler = null;
  let chatButtonCallback = null;

  const makeMockNode = (tag) => {
    const attrs = {};
    const styles = {};
    const listeners = new Map();
    let listenerSeq = 1;
    let textContent = '';
    const children = [];
    const node = {
      tag,
      attrs,
      styles,
      children,
      get textContent() {
        return textContent;
      },
      async setAttribute(k, v) {
        attrs[k] = v;
        ipcLog.push({ node, method: 'setAttribute', args: [k, v] });
      },
      async setStyleAttribute(s) {
        attrs.style = s;
        ipcLog.push({ node, method: 'setStyleAttribute', args: [s] });
      },
      async setStyle(k, v) {
        if (/[A-Z]/.test(String(k || ''))) {
          throw new Error(`SafeElement.setStyle requires kebab-case CSS property, got camelCase: ${k}`);
        }
        ipcLog.push({ node, method: 'setStyle', args: [k, v] });
        if (failNextSetStyleKey && k === failNextSetStyleKey) {
          failNextSetStyleKey = null;
          throw new Error(`Injected setStyle failure for ${k}`);
        }
        if (delayNextStyleCalls > 0) {
          delayNextStyleCalls--;
          await new Promise((resolve) => {
            styleGates.push(resolve);
          });
        }
        styles[k] = v;
      },
      async setTextContent(t) {
        ipcLog.push({ node, method: 'setTextContent', args: [String(t ?? '')] });
        if (failNextSetText) {
          failNextSetText = false;
          throw new Error('Injected setTextContent failure');
        }
        textContent = String(t ?? '');
      },
      async appendChild(c) {
        c.parent = node;
        children.push(c);
        ipcLog.push({ node, method: 'appendChild', args: [c] });
      },
      async remove() {
        if (node.parent) {
          const idx = node.parent.children.indexOf(node);
          if (idx >= 0) node.parent.children.splice(idx, 1);
          node.parent = null;
        }
        ipcLog.push({ node, method: 'remove', args: [] });
      },
      async addEventListener(type, fn) {
        const id = `l_${listenerSeq++}`;
        listeners.set(id, { type, fn });
        return id;
      },
      async removeEventListener(type, id) {
        listeners.delete(id);
      },
      async getBoundingClientRect() {
        return { width: 1024, height: 768 };
      },
      async trigger(type, ev = {}) {
        for (const l of [...listeners.values()]) {
          if (l.type === type) await l.fn(ev);
        }
      },
      findByAttr(k, v) {
        if (attrs[k] === v) return node;
        for (const ch of children) {
          const found = ch.findByAttr(k, v);
          if (found) return found;
        }
        return null;
      },
    };
    return node;
  };

  const rootRectGates = [];
  let delayNextRootRectCalls = 0;
  const rootBody = makeMockNode('body');
  const origRootBodyRect = rootBody.getBoundingClientRect;
  rootBody.getBoundingClientRect = async () => {
    if (delayNextRootRectCalls > 0) {
      delayNextRootRectCalls--;
      await new Promise((resolve) => rootRectGates.push(resolve));
    }
    return origRootBodyRect();
  };
  const rootListeners = new Map();
  let rootListenerSeq = 1;
  const rootAddListenerGates = [];
  let delayNextRootAddListenerCalls = 0;
  const rootRemoveListenerGates = [];
  let delayNextRootRemoveListenerCalls = 0;
  const rootDoc = {
    async createElement(tag) {
      if (delayNextCreateElementCalls > 0) {
        delayNextCreateElementCalls--;
        await new Promise((resolve) => {
          createElemGates.push(resolve);
        });
      }
      return makeMockNode(tag);
    },
    async querySelector(sel) {
      if (sel === 'body') return rootBody;
      if (sel === '[x-anchan-root="1"]') return rootBody.findByAttr('x-anchan-root', '1');
      return null;
    },
    async addEventListener(type, fn) {
      if (delayNextRootAddListenerCalls > 0) {
        delayNextRootAddListenerCalls--;
        await new Promise((resolve) => rootAddListenerGates.push(resolve));
      }
      const id = `rl_${rootListenerSeq++}`;
      rootListeners.set(id, { type, fn });
      return id;
    },
    async removeEventListener(type, id) {
      if (delayNextRootRemoveListenerCalls > 0) {
        delayNextRootRemoveListenerCalls--;
        await new Promise((resolve) => rootRemoveListenerGates.push(resolve));
      }
      rootListeners.delete(id);
    },
  };

  // Minimal iframe document supporting visibilitychange + dashboard DOM controls
  const docListeners = new Map();
  let dashboardNodes = new Map();
  let dashboardClassLists = [];

  const rebuildDashboardNodes = (html) => {
    dashboardNodes = new Map();
    dashboardClassLists = [];
    const tagRe = /<(input|select|button|span|div|textarea)\b([^>]*)>/gi;
    let m;
    while ((m = tagRe.exec(html)) !== null) {
      const tag = m[1].toLowerCase();
      const attrStr = m[2] || '';
      const idMatch = attrStr.match(/\bid="([^"]+)"/);
      const clsMatch = attrStr.match(/\bclass="([^"]+)"/);
      const dataAttrs = {};
      const dataRe = /\b(data-[a-z0-9-]+)="([^"]*)"/gi;
      let dm;
      while ((dm = dataRe.exec(attrStr)) !== null) {
        dataAttrs[dm[1]] = dm[2];
      }
      const checked = /\bchecked\b/.test(attrStr);
      const disabled = /\bdisabled\b/.test(attrStr);
      const nodeListeners = {};
      const el = {
        tag,
        id: idMatch ? idMatch[1] : '',
        className: clsMatch ? clsMatch[1] : '',
        checked,
        disabled,
        value: '',
        textContent: '',
        title: '',
        innerHTML: '',
        scrollTop: 0,
        getAttribute(name) {
          return Object.prototype.hasOwnProperty.call(dataAttrs, name) ? dataAttrs[name] : null;
        },
        addEventListener(type, fn) {
          if (!nodeListeners[type]) nodeListeners[type] = [];
          nodeListeners[type].push(fn);
        },
        async dispatch(type, targetOverride = {}) {
          Object.assign(el, targetOverride);
          const fns = nodeListeners[type] || [];
          for (const fn of fns) {
            await fn({ target: el, stopPropagation() {} });
          }
        },
      };
      if (el.id) dashboardNodes.set(el.id, el);
      dashboardClassLists.push(el);
    }
  };

  const mockDocument = {
    hidden: false,
    head: { appendChild() {} },
    body: {
      _html: '',
      get innerHTML() {
        return this._html;
      },
      set innerHTML(val) {
        this._html = String(val ?? '');
        rebuildDashboardNodes(this._html);
      },
      appendChild() {},
    },
    createElement(tag) {
      return { tag, id: '', textContent: '', style: {}, remove() {}, focus() {}, select() {} };
    },
    getElementById(id) {
      return dashboardNodes.get(id) || null;
    },
    querySelector(sel) {
      if (sel === '.ag-body') return { scrollTop: 0 };
      return null;
    },
    querySelectorAll(sel) {
      if (sel.startsWith('.')) {
        const cls = sel.slice(1);
        return dashboardClassLists.filter((el) => el.className.split(/\s+/).includes(cls));
      }
      return [];
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
  };

  const pluginStorageMap = new Map(Object.entries(opts.initialPluginStorage || {}));
  const safeLocalMap = new Map(Object.entries(opts.initialSafeLocalStorage || {}));
  let activeCharName = opts.charName || 'Angela';
  let currentChatObj = opts.chatObj || null;
  let currentLorebookEntries = opts.lorebookEntries || [];
  let replacerHandlers = [];
  const beforeRequestSet = new Set();
  const permRequests = [];
  const replacerEvents = [];
  const containerEvents = [];
  const permGates = [];
  const removeReplacerGates = [];
  let delayNextPermCalls = Number(opts.delayNextPermCalls || 0);
  let delayNextRemoveReplacerCalls = 0;
  let denyAddReplacerFlag = Boolean(opts.denyAddReplacer);
  let returnUndefinedOnAddReplacerFlag = Boolean(opts.returnUndefinedOnAddReplacer);
  let denyReplacerPermissionFlag = Boolean(opts.denyReplacerPermission);
  let failPluginStorageSetReturnFalseFlag = Boolean(opts.failPluginStorageSetReturnFalse);
  let failPluginStorageSetThrowFlag = Boolean(opts.failPluginStorageSetThrow);
  let addRisuReplacerThrowCount = Number(opts.addRisuReplacerThrowCount || 0);
  let dbCalls = 0;

  const Risuai = {
    pluginStorage: {
      async getItem(k) {
        if (opts.failPluginStorageGet) throw new Error('pluginStorage read failed');
        return pluginStorageMap.has(k) ? pluginStorageMap.get(k) : null;
      },
      async setItem(k, v) {
        if (failPluginStorageSetThrowFlag) throw new Error('pluginStorage write failed');
        if (failPluginStorageSetReturnFalseFlag) return false;
        pluginStorageMap.set(k, v);
      },
      async removeItem(k) {
        pluginStorageMap.delete(k);
      },
    },
    safeLocalStorage: {
      async getItem(k) {
        return safeLocalMap.has(k) ? safeLocalMap.get(k) : null;
      },
      async setItem(k, v) {
        safeLocalMap.set(k, v);
      },
      async removeItem(k) {
        safeLocalMap.delete(k);
      },
    },
    ...(opts.cbsVars
      ? {
          async parseRisuChat(template) {
            let s = String(template || '');
            for (const [k, v] of Object.entries(opts.cbsVars)) {
              s = s.split(`{{${k}}}`).join(String(v));
            }
            return s;
          },
        }
      : {}),
    async onUnload(fn) {
      unloadCallback = fn;
    },
    async getArgument(k) {
      return argsStore[k];
    },
    async setArgument(k, v) {
      argsStore[k] = v;
      setArgCalls.push({ k, v });
    },
    async getLocalPluginStorage() {
      return {
        async getItem(k) {
          return localMap.get(k) ?? null;
        },
        async setItem(k, v) {
          localMap.set(k, v);
        },
      };
    },
    async getCurrentCharacterIndex() {
      return activeCharIdx;
    },
    async getCurrentChatIndex() {
      return activeChatIdx;
    },
    async getCharacter() {
      const chats = [];
      if (opts.omitChatIdInGetCharacter) {
        chats[activeChatIdx] = { _placeholder: true };
      } else {
        chats[activeChatIdx] = currentChatObj ? { id: activeChatId, ...currentChatObj } : { id: activeChatId };
      }
      return { chaId: activeChaId, name: activeCharName, chats };
    },
    async getChatFromIndex(ci, chi) {
      if (ci === activeCharIdx && chi === activeChatIdx) {
        return currentChatObj ? { id: activeChatId, ...currentChatObj } : { id: activeChatId, message: [], note: '' };
      }
      return null;
    },
    async getCurrentLorebookEntries() {
      return currentLorebookEntries;
    },
    async getDatabase() {
      dbCalls++;
      throw new Error('getDatabase must never be called');
    },
    async requestPluginPermission(perm) {
      permRequests.push(perm);
      containerEvents.push(`perm:${perm}`);
      if (delayNextPermCalls > 0) {
        delayNextPermCalls--;
        await new Promise((resolve) => permGates.push(resolve));
      }
      if (denyReplacerPermissionFlag && perm === 'replacer') return false;
      return true;
    },
    async addRisuReplacer(type, fn) {
      replacerEvents.push({ op: 'add', type });
      containerEvents.push(`addReplacer:${type}`);
      if (addRisuReplacerThrowCount > 0) {
        addRisuReplacerThrowCount--;
        throw new Error('Injected addRisuReplacer failure');
      }
      if (denyAddReplacerFlag) return false;
      if (returnUndefinedOnAddReplacerFlag) {
        if (denyReplacerPermissionFlag) return undefined;
        replacerHandlers.push({ type, fn });
        if (type === 'beforeRequest') beforeRequestSet.add(fn);
        return undefined;
      }
      replacerHandlers.push({ type, fn });
      if (type === 'beforeRequest') beforeRequestSet.add(fn);
      return true;
    },
    async removeRisuReplacer(type, fn) {
      replacerEvents.push({ op: 'remove', type });
      containerEvents.push(`removeReplacer:${type}`);
      if (delayNextRemoveReplacerCalls > 0) {
        delayNextRemoveReplacerCalls--;
        await new Promise((resolve) => removeReplacerGates.push(resolve));
      }
      replacerHandlers = replacerHandlers.filter((h) => !(h.type === type && h.fn === fn));
      if (type === 'beforeRequest') beforeRequestSet.delete(fn);
    },
    async getFetchLogs() {
      if (opts.trackPermCalls) containerEvents.push('getFetchLogs');
      if (fetchLogsError) throw fetchLogsError;
      return currentFetchLogs;
    },
    async getRootDocument() {
      if (opts.trackPermCalls) containerEvents.push('getRootDocument');
      if (opts.failGetRootDocument) throw new Error('mainDom permission denied');
      if (opts.returnNullGetRootDocument) return null;
      return rootDoc;
    },
    async registerButton(meta, cb) {
      chatButtonCallback = cb;
      return { id: meta.id };
    },
    async registerSetting(name, cb, icon, iconType, id) {
      return { id };
    },
    async unregisterUIPart() {},
    async showContainer(mode) {
      containerEvents.push(`show:${mode || 'default'}`);
      if (failNextShowContainer) {
        failNextShowContainer = false;
        throw new Error('Injected showContainer failure');
      }
    },
    async hideContainer() {
      containerEvents.push('hide');
      if (failNextHideContainer) {
        failNextHideContainer = false;
        throw new Error('Injected hideContainer failure');
      }
    },
    async addRisuScriptHandler(mode, fn) {
      if (mode === 'output') scriptOutputHandler = fn;
    },
    async removeRisuScriptHandler() {},
  };

  class MockDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(clockNow);
      else super(...args);
    }
    static now() {
      return clockNow;
    }
  }

  const sandbox = {
    Risuai,
    document: mockDocument,
    Date: MockDate,
    URL,
    console,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    JSON,
    Promise,
    RegExp,
    Error,
    setTimeout(fn, ms) {
      const id = nextTimerId++;
      timers.set(id, { fn, runAt: clockNow + Math.max(0, Number(ms) || 0), intervalMs: null, cleared: false });
      return id;
    },
    clearTimeout(id) {
      const t = timers.get(id);
      if (t) {
        t.cleared = true;
        timers.delete(id);
      }
    },
    setInterval(fn, ms) {
      const id = nextTimerId++;
      const iv = Math.max(1, Number(ms) || 1);
      timers.set(id, { fn, runAt: clockNow + iv, intervalMs: iv, cleared: false });
      return id;
    },
    clearInterval(id) {
      const t = timers.get(id);
      if (t) {
        t.cleared = true;
        timers.delete(id);
      }
    },
  };
  sandbox.globalThis = sandbox;

  const flushMicrotasks = async (rounds = 80) => {
    for (let i = 0; i < rounds; i++) {
      await Promise.resolve();
    }
  };

  const advanceTime = async (ms) => {
    const target = clockNow + ms;
    while (true) {
      let nextEntry = null;
      let nextId = null;
      for (const [id, t] of timers.entries()) {
        if (!t.cleared && t.runAt <= target && (!nextEntry || t.runAt < nextEntry.runAt)) {
          nextEntry = t;
          nextId = id;
        }
      }
      if (!nextEntry) break;
      clockNow = nextEntry.runAt;
      if (nextEntry.intervalMs != null) {
        nextEntry.runAt = clockNow + nextEntry.intervalMs;
      } else {
        timers.delete(nextId);
      }
      nextEntry.fn();
      await flushMicrotasks(80);
    }
    clockNow = target;
    await flushMicrotasks(40);
  };

  vm.runInNewContext(rawSource, sandbox, { filename: 'anchan-cache-guard.js' });

  return {
    sandbox,
    rootBody,
    mockDocument,
    argsStore,
    setArgCalls,
    ipcLog,
    timers,
    styleGates,
    createElemGates,
    setDelayNextStyleCalls(n) {
      delayNextStyleCalls = n;
    },
    setDelayNextCreateElementCalls(n) {
      delayNextCreateElementCalls = n;
    },
    getRootListenerCount() {
      return rootListeners.size;
    },
    setActiveRoom(charIdx, chatIdx, chaId, chatId) {
      activeCharIdx = charIdx;
      activeChatIdx = chatIdx;
      activeChaId = chaId;
      activeChatId = chatId;
    },
    setFailNextShowContainer(v) {
      failNextShowContainer = Boolean(v);
    },
    setFailNextHideContainer(v) {
      failNextHideContainer = Boolean(v);
    },
    setFailNextSetStyleKey(k) {
      failNextSetStyleKey = k;
    },
    setFailNextSetText(v) {
      failNextSetText = Boolean(v);
    },
    setFetchLogs(logs) {
      currentFetchLogs = logs;
    },
    setFetchLogsError(err) {
      fetchLogsError = err || null;
    },
    setClock(ts) {
      clockNow = ts;
    },
    getClock() {
      return clockNow;
    },
    async bootSettle() {
      for (let i = 0; i < 40 && !scriptOutputHandler; i++) {
        await flushMicrotasks(40);
      }
      await flushMicrotasks(40);
    },
    flushMicrotasks,
    advanceTime,
    async triggerScanViaOutputHook() {
      scriptOutputHandler();
      await advanceTime(360);
    },
    async openDashboard() {
      await chatButtonCallback();
      await flushMicrotasks(20);
    },
    async triggerUnload() {
      if (unloadCallback) await unloadCallback();
      await flushMicrotasks(16);
    },
    async dispatchVisibilityChange(hidden) {
      mockDocument.hidden = hidden;
      for (const fn of [...(docListeners.get('visibilitychange') || [])]) {
        await fn();
      }
      await flushMicrotasks(16);
    },
    getVisibilityListenerCount() {
      return docListeners.get('visibilitychange')?.size || 0;
    },
    getNode(attrVal) {
      return rootBody.findByAttr(attrVal[0], attrVal[1]);
    },
    pluginStorageMap,
    safeLocalMap,
    localMap,
    argsStore,
    setArgCalls,
    permRequests,
    permGates,
    removeReplacerGates,
    rootAddListenerGates,
    setDelayNextRootAddListenerCalls(n) {
      delayNextRootAddListenerCalls = Number(n) || 0;
    },
    rootRectGates,
    setDelayNextRootRectCalls(n) {
      delayNextRootRectCalls = Number(n) || 0;
    },
    rootRemoveListenerGates,
    setDelayNextRootRemoveListenerCalls(n) {
      delayNextRootRemoveListenerCalls = Number(n) || 0;
    },
    async triggerRootEvent(type, ev = {}) {
      for (const l of [...rootListeners.values()]) {
        if (l.type === type) await l.fn(ev);
      }
    },
    setDelayNextRemoveReplacerCalls(n) {
      delayNextRemoveReplacerCalls = Number(n) || 0;
    },
    setAddRisuReplacerThrowCount(n) {
      addRisuReplacerThrowCount = Number(n) || 0;
    },
    setDenyAddReplacer(v) {
      denyAddReplacerFlag = Boolean(v);
    },
    setReturnUndefinedOnAddReplacer(v) {
      returnUndefinedOnAddReplacerFlag = Boolean(v);
    },
    setDenyReplacerPermission(v) {
      denyReplacerPermissionFlag = Boolean(v);
    },
    setFailPluginStorageSetReturnFalse(v) {
      failPluginStorageSetReturnFalseFlag = Boolean(v);
    },
    setFailPluginStorageSetThrow(v) {
      failPluginStorageSetThrowFlag = Boolean(v);
    },
    replacerEvents,
    containerEvents,
    getDbCallCount() {
      return dbCalls;
    },
    getActiveReplacerCount() {
      return replacerHandlers.length;
    },
    setChatObj(obj) {
      currentChatObj = obj;
    },
    setLorebookEntries(list) {
      currentLorebookEntries = list;
    },
    async runBeforeRequest(messages, type = 'model') {
      let cur = messages;
      for (const h of [...replacerHandlers]) {
        if (h.type === 'beforeRequest') {
          cur = await h.fn(cur, type);
        }
      }
      return cur;
    },
    addExternalBeforeRequest(fn) {
      beforeRequestSet.add(fn);
    },
    removeExternalBeforeRequest(fn) {
      beforeRequestSet.delete(fn);
    },
    getBeforeRequestSetOrder() {
      return [...beforeRequestSet];
    },
    async runBeforeRequestLiveSet(messages, type = 'model') {
      let cur = messages;
      // Exact official RisuAI request.ts semantics: live Set iteration
      for (const fn of beforeRequestSet) {
        cur = await fn(cur, type);
      }
      return cur;
    },
    async runBeforeRequestSnapshot(messages, type = 'model') {
      let cur = messages;
      for (const fn of [...beforeRequestSet]) {
        cur = await fn(cur, type);
      }
      return cur;
    },
  };
}

// T58. lastWidgetSnap 제로-IPC Diffing (동일 재렌더 0 IPC, 4m->3m 틱 1 IPC, 언마운트->재마운트 리셋)
await asyncTest('T58: lastWidgetSnap zero-IPC diffing, 1-IPC tick update, and unmount/remount snapshot reset', async () => {
  // Pure diffWidgetSnap unit check
  const emptySnap = core.createEmptyWidgetSnap();
  const sA = {
    rootDisplay: 'block',
    headUri: 'u1',
    ring: '#22c55e',
    shadow: 's1',
    pillText: '90%',
    pillBorder: '#22c55e',
    pillColor: '#f8fafc',
    ttlVisible: true,
    ttlText: '4m',
    ttlTone: 'strict',
    bubbleVisible: false,
    bubbleKind: null,
    bubbleTitle: '',
    bubbleBody: '',
  };
  assert.equal(core.diffWidgetSnap(emptySnap, sA).length, 13);
  assert.equal(core.diffWidgetSnap(emptySnap, { ...sA, bubbleKind: 'ttl' }).length, 14);
  assert.deepEqual(core.diffWidgetSnap(sA, { ...sA }), []);
  assert.deepEqual(core.diffWidgetSnap(sA, { ...sA, ttlText: '3m' }), ['ttlText']);

  // Live VM runtime test
  const t0 = 1764300000000;
  const anthLog = {
    url: 'https://api.anthropic.com/v1/messages',
    status: 200,
    timestamp: t0,
    body: JSON.stringify({
      model: 'claude-sonnet-4-6',
      system: [{ type: 'text', text: 'STABLE_SYS_' + 'A'.repeat(2000), cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: 'turn1' }],
    }),
    response: JSON.stringify({
      usage: { input_tokens: 2000, cache_read_input_tokens: 18000, cache_creation_input_tokens: 0, output_tokens: 100 },
    }),
  };

  const h = createMockRuntimeHarness({ startNow: t0 + 65000, fetchLogs: [anthLog] });
  await h.bootSettle();
  await h.triggerScanViaOutputHook();
  // Drain post-turn sweeps so timers only have widgetTtlTimerId
  await h.advanceTime(12000);

  const ttlChip = h.getNode(['x-anchan-ttl', '1']);
  assert.ok(ttlChip, 'widgetTtlChip must be mounted');
  assert.equal(ttlChip.styles.display, 'block');
  assert.equal(ttlChip.textContent, '4m');

  // 1) Identical re-scan -> 0 mainDom IPC calls!
  const beforeIdentical = h.ipcLog.length;
  await h.triggerScanViaOutputHook();
  await h.advanceTime(12000);
  const identicalIpc = h.ipcLog.slice(beforeIdentical);
  assert.equal(identicalIpc.length, 0, `Identical re-render must issue 0 mainDom IPC calls (got ${identicalIpc.length})`);

  // 2) Advance to 4m -> 3m boundary (~t0 + 120025ms) -> EXACTLY 1 IPC call (setTextContent '3m')!
  const beforeTick = h.ipcLog.length;
  const needAdvance = t0 + 121000 - h.getClock();
  await h.advanceTime(needAdvance);
  const tickIpc = h.ipcLog.slice(beforeTick);
  assert.equal(tickIpc.length, 1, `4m -> 3m tick must issue exactly 1 IPC call (got ${tickIpc.length})`);
  assert.equal(tickIpc[0].method, 'setTextContent');
  assert.equal(tickIpc[0].args[0], '3m');
  assert.equal(ttlChip.textContent, '3m');

  // 3) Unmount via Settings #ag-set-floating OFF -> Remount ON -> snapshot resets and re-renders full widget!
  await h.openDashboard();
  const settingsTab = h.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'settings');
  await settingsTab.dispatch('click');
  await h.flushMicrotasks();
  await h.mockDocument.getElementById('ag-set-floating').dispatch('change', { checked: false });
  await h.flushMicrotasks();

  // Remount
  const beforeRemount = h.ipcLog.length;
  await h.mockDocument.getElementById('ag-set-floating').dispatch('change', { checked: true });
  await h.flushMicrotasks();
  const remountIpc = h.ipcLog.slice(beforeRemount);
  assert.ok(remountIpc.some((c) => c.method === 'setTextContent' && c.args[0] === '3m'), 'Remount must re-populate widgetTtlChip after snapshot reset');
  await h.triggerUnload();
});

// T59. 비동기 동시성 단일비행 직렬화 + 2-Beat 앰버 펄스 중 Red warn / onUnload 즉시 취소 (언로드 후 0 IPC)
await asyncTest('T59: Async single-flight serialization & mid-flight 2-beat pulse cancellation on red warn or onUnload', async () => {
  const t0 = 1764400000000;
  const sysStable = 'STABLE_SYS_' + 'S'.repeat(2000);
  const sharedTurn1 = 'Hello, this is turn one of our actual roleplay story.';
  const healthyAnth = {
    url: 'https://api.anthropic.com/v1/messages',
    status: 200,
    timestamp: t0,
    body: JSON.stringify({
      model: 'claude-sonnet-4-6',
      system: [{ type: 'text', text: sysStable, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: sharedTurn1 }],
    }),
    response: JSON.stringify({
      usage: { input_tokens: 2000, cache_read_input_tokens: 18000, cache_creation_input_tokens: 0, output_tokens: 100 },
    }),
  };

  // Start at 40s remaining (260s elapsed) -> TTL alarm fires + starts 2-beat amber pulse
  const h = createMockRuntimeHarness({ startNow: t0 + 260000, fetchLogs: [healthyAnth] });
  await h.bootSettle();
  await h.triggerScanViaOutputHook();

  const avatar = h.getNode(['x-anchan-avatar', '1']);
  const bubble = h.getNode(['x-anchan-bubble', '1']);
  assert.equal(bubble.styles.display, 'block', 'TTL alarm bubble must appear at 40s remaining');
  assert.equal(avatar.styles['border-color'], '#fbbf24', 'Beat 1 amber pulse peak must be applied immediately');

  // Delay next setStyle calls to test single-flight serialization + mid-flight red warn cancellation of amber pulse
  h.setDelayNextStyleCalls(2);
  // Advance 350ms -> Beat 1 valley starts and pauses on delayed setStyle
  await h.advanceTime(350);
  assert.ok(h.styleGates.length >= 1, 'Pulse valley setStyle should be in-flight');

  // Now incoming RED prefix break arrives while pulse is mid-flight!
  const brokenAnth = {
    url: 'https://api.anthropic.com/v1/messages',
    status: 200,
    timestamp: h.getClock(),
    body: JSON.stringify({
      model: 'claude-sonnet-4-6',
      system: [{ type: 'text', text: 'BROKEN_SYSTEM_PROMPT_' + 'X'.repeat(2000), cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: sharedTurn1 }, { role: 'assistant', content: 'Nice to meet you in this story.' }, { role: 'user', content: 'Turn two continues.' }],
    }),
    response: JSON.stringify({
      usage: { input_tokens: 20000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 100 },
    }),
  };
  h.setFetchLogs([brokenAnth, healthyAnth]);
  await h.triggerScanViaOutputHook();

  // Release all delayed style gates -> stale pulse must abort and NOT overwrite red warn ring!
  while (h.styleGates.length > 0) {
    h.styleGates.shift()();
    await h.flushMicrotasks(12);
  }
  await h.advanceTime(1200);
  assert.equal(avatar.styles['border-color'], '#ef4444', 'Red warn must preempt and keep red ring without stale amber overwrite');
  assert.equal(bubble.styles['border-color'], 'rgba(248,113,113,0.62)', 'Red warn bubble border must preempt amber');

  // Part 2: Mid-flight unload during active amber pulse -> 0 post-unload IPC calls
  const h2 = createMockRuntimeHarness({ startNow: t0 + 260000, fetchLogs: [healthyAnth] });
  await h2.bootSettle();
  await h2.triggerScanViaOutputHook();
  const av2 = h2.getNode(['x-anchan-avatar', '1']);
  assert.equal(av2.styles['border-color'], '#fbbf24');

  h2.setDelayNextStyleCalls(1);
  await h2.advanceTime(350);
  await h2.triggerUnload();
  const ipcAfterUnloadStart = h2.ipcLog.length;
  // Release delayed gate & advance timers well past pulse & TTL
  while (h2.styleGates.length > 0) {
    h2.styleGates.shift()();
    await h2.flushMicrotasks(12);
  }
  await h2.advanceTime(5000);
  assert.equal(h2.ipcLog.length, ipcAfterUnloadStart, 'Must issue 0 mainDom IPC calls after Risu.onUnload');
  assert.equal(h2.getVisibilityListenerCount(), 0, 'visibilitychange listener must be removed on unload');

  // Part 3: Stale Beat 2 vs t3 settle race -> late Beat 2 must NOT overwrite settled steady #f59e0b ring/shadow
  const h3 = createMockRuntimeHarness({ startNow: t0 + 260000, fetchLogs: [healthyAnth] });
  await h3.bootSettle();
  await h3.triggerScanViaOutputHook();
  const av3 = h3.getNode(['x-anchan-avatar', '1']);
  assert.equal(av3.styles['border-color'], '#fbbf24');
  // Advance past t1 (+350ms), then delay Beat 2's border-color at +700ms
  await h3.advanceTime(400);
  h3.setDelayNextStyleCalls(1);
  await h3.advanceTime(350); // t2 fires at +700ms and suspends on border-color '#fbbf24'
  assert.equal(h3.styleGates.length, 1, 'Beat 2 border-color should be suspended');
  await h3.advanceTime(400); // t3 fires at +1050ms, sets ttlPulseActive=false, increments ttlPulseEpoch, settles to '#f59e0b'
  assert.equal(av3.styles['border-color'], '#f59e0b', 't3 must settle border-color to steady #f59e0b');
  // Now release stale Beat 2 -> must NOT apply Beat 2 glow box-shadow and must recover steady #f59e0b!
  while (h3.styleGates.length > 0) {
    h3.styleGates.shift()();
    await h3.flushMicrotasks(40);
  }
  assert.equal(av3.styles['border-color'], '#f59e0b', 'Stale Beat 2 must not leave ring at #fbbf24 after t3 settle');
  assert.equal(av3.styles['box-shadow'], '0 6px 18px rgba(0,0,0,0.45)', 'Stale Beat 2 must not overwrite settled shadow');
  await h3.triggerUnload();

  // Part 4: Fast OFF -> ON toggle while mountFloatingWidget is mid-flight -> recovers cleanly with 1 root, 0 leaked listeners, 0 false mainDomDeniedNotice
  const h4 = createMockRuntimeHarness({ startNow: t0 + 60000, fetchLogs: [healthyAnth], initialArgs: { show_floating: 'off' } });
  await h4.bootSettle();
  await h4.openDashboard();
  const setTab4 = h4.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'settings');
  await setTab4.dispatch('click');
  await h4.flushMicrotasks();

  // Start Mount #1 suspended inside createElement
  h4.setDelayNextCreateElementCalls(1);
  const pOn1 = h4.mockDocument.getElementById('ag-set-floating').dispatch('change', { checked: true });
  await h4.flushMicrotasks(60);
  assert.equal(h4.createElemGates.length, 1, 'Mount #1 should be suspended in createElement');

  // Toggle OFF while Mount #1 is still in-flight, then immediately toggle ON again!
  const pOff = h4.mockDocument.getElementById('ag-set-floating').dispatch('change', { checked: false });
  await h4.flushMicrotasks(40);
  const pOn2 = h4.mockDocument.getElementById('ag-set-floating').dispatch('change', { checked: true });
  await h4.flushMicrotasks(40);

  // Release Mount #1's createElement gate -> Mount #1 aborts cleanly, Mount #2 completes!
  while (h4.createElemGates.length > 0) {
    h4.createElemGates.shift()();
    await h4.flushMicrotasks(40);
  }
  await Promise.all([pOn1, pOff, pOn2]);
  await h4.flushMicrotasks(40);

  const attachedRoots = h4.rootBody.children.filter((c) => c.attrs['x-anchan-root'] === '1');
  assert.equal(attachedRoots.length, 1, 'Fast OFF->ON during in-flight mount must mount exactly 1 widgetRoot (never stuck unmounted or orphaned)');
  assert.equal(h4.getRootListenerCount(), 0, 'Idle mounted widget must have 0 rootDoc listeners (dynamic drag listeners attach only on pointerdown)');
  assert.equal(h4.mockDocument.body.innerHTML.includes('권한이 거부되어'), false, 'Aborted mid-flight mount must NOT trigger false mainDomDeniedNotice');
  await h4.triggerUnload();
  assert.equal(h4.getRootListenerCount(), 0, 'Unload must remove all rootDoc listeners');
});

// T60. visibilitychange (백그라운드 0틱 & 만료 후 무알람 복귀) + 대시보드 ON/OFF 토글 라이브 동기화 E2E
await asyncTest('T60: visibilitychange lifecycle & live ON/OFF toggles (#ag-set-ttl-on, #ag-set-ttl-alarm-on, #ag-ttl-alarm-toggle)', async () => {
  const t0 = 1764500000000;
  const gemLog = {
    url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent',
    status: 200,
    timestamp: t0,
    body: JSON.stringify({
      model: 'gemini-4-carbon',
      systemInstruction: { parts: [{ text: 'WORLD_RULES_' + 'W'.repeat(2000) }] },
      contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
    }),
    response: JSON.stringify({
      usageMetadata: { promptTokenCount: 22000, cachedContentTokenCount: 18000, candidatesTokenCount: 200 },
    }),
  };

  // Start at 60s elapsed (4m remaining)
  const h = createMockRuntimeHarness({ startNow: t0 + 60000, fetchLogs: [gemLog] });
  await h.bootSettle();
  assert.equal(h.getVisibilityListenerCount(), 1, 'visibilitychange listener must be registered once');
  await h.triggerScanViaOutputHook();
  await h.advanceTime(12000); // drain post-turn sweeps

  const ttlChip = h.getNode(['x-anchan-ttl', '1']);
  const bubble = h.getNode(['x-anchan-bubble', '1']);
  assert.equal(ttlChip.styles.display, 'block');
  assert.equal(ttlChip.textContent, '~4m');

  // 1) Tab hidden -> halts widgetTtlTimerId (0 background IPC ticks even across 6 minutes!)
  await h.dispatchVisibilityChange(true);
  const ipcWhileHiddenStart = h.ipcLog.length;
  await h.advanceTime(360000); // wall-clock now past 5m TTL expiry
  assert.equal(h.ipcLog.length, ipcWhileHiddenStart, 'document.hidden=true must halt background TTL ticks (0 IPC)');

  // 2) Tab resumes after wall-clock expiry -> silently hides widgetTtlChip with 0 stale alarm bubbles
  await h.dispatchVisibilityChange(false);
  assert.equal(ttlChip.styles.display, 'none', 'Expired chip must hide silently on tab resume');
  assert.equal(bubble.styles.display, 'none', 'Must NEVER pop stale pre-expiry alarm after TTL already expired');

  // 3) New fresh turn at 30s remaining while dashboard is open -> must NOT consume ttlAlarmFiredEntryId while hidden!
  const tNew = h.getClock();
  const gemLog2 = { ...gemLog, timestamp: tNew, body: JSON.stringify({ model: 'gemini-4-carbon', systemInstruction: { parts: [{ text: 'WORLD_RULES_' + 'W'.repeat(2000) }] }, contents: [{ role: 'user', parts: [{ text: 'hello' }] }, { role: 'model', parts: [{ text: 'hi' }] }, { role: 'user', parts: [{ text: 'next turn' }] }] }) };
  h.setFetchLogs([gemLog2, gemLog]);

  await h.openDashboard(); // opens dashboard, scans gemLog2 at 0s elapsed
  // Advance to 30s remaining while dashboard is still open
  await h.advanceTime(270000);

  // Test live header quick toggle #ag-ttl-alarm-toggle (OFF -> ON)
  const quickToggle = h.mockDocument.getElementById('ag-ttl-alarm-toggle');
  assert.ok(quickToggle, 'Header quick toggle #ag-ttl-alarm-toggle must render on main lane');
  await quickToggle.dispatch('click');
  await h.flushMicrotasks();
  assert.equal(h.argsStore.ttl_alarm, 'off', 'Quick toggle must persist ttl_alarm=off');

  await h.mockDocument.getElementById('ag-ttl-alarm-toggle').dispatch('click');
  await h.flushMicrotasks();
  assert.equal(h.argsStore.ttl_alarm, '45s', 'Quick toggle must restore lastNonOffAlarmSec=45s');

  // Switch to Settings tab and test #ag-set-ttl-on & #ag-set-ttl-alarm-on live persistence + widget updates
  const settingsTab = h.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'settings');
  await settingsTab.dispatch('click');
  await h.flushMicrotasks();

  await h.mockDocument.getElementById('ag-set-ttl-on').dispatch('change', { checked: false });
  await h.flushMicrotasks();
  assert.equal(h.argsStore.ttl_mode, 'off');
  assert.equal(ttlChip.styles.display, 'none', 'Turning #ag-set-ttl-on OFF must hide widgetTtlChip immediately');

  await h.mockDocument.getElementById('ag-set-ttl-on').dispatch('change', { checked: true });
  await h.flushMicrotasks();
  assert.equal(h.argsStore.ttl_mode, 'auto');
  assert.equal(ttlChip.styles.display, 'block', 'Turning #ag-set-ttl-on ON must restore widgetTtlChip immediately');

  // Close dashboard at ~30s remaining -> since dashboard was open, ttlAlarmFiredEntryId was NOT consumed -> alarm fires cleanly!
  await h.mockDocument.getElementById('ag-close-btn').dispatch('click');
  await h.flushMicrotasks();
  assert.equal(bubble.styles.display, 'block', 'Closing dashboard at 30s remaining must fire TTL alarm cleanly');

  // Re-open Settings and turn #ag-set-ttl-alarm-on OFF -> persists ttl_alarm=off and hides bubble
  await h.openDashboard();
  const settingsTab2 = h.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'settings');
  await settingsTab2.dispatch('click');
  await h.flushMicrotasks();
  await h.mockDocument.getElementById('ag-set-ttl-alarm-on').dispatch('change', { checked: false });
  await h.flushMicrotasks();
  assert.equal(h.argsStore.ttl_alarm, 'off');
  assert.equal(bubble.styles.display, 'none');

  // 4) closeDashboard() no-flash ordering: let TTL expire while dashboard is open -> closing must hide expired chip BEFORE showing widgetRoot!
  await h.advanceTime(60000); // TTL now fully expired while dashboard is open
  const rootNode = h.getNode(['x-anchan-root', '1']);
  const closeIpcStart = h.ipcLog.length;
  await h.mockDocument.getElementById('ag-close-btn').dispatch('click');
  await h.flushMicrotasks();
  const closeIpc = h.ipcLog.slice(closeIpcStart);
  const chipHideIdx = closeIpc.findIndex((c) => c.node === ttlChip && c.method === 'setStyle' && c.args[0] === 'display' && c.args[1] === 'none');
  const rootShowIdx = closeIpc.findIndex((c) => c.node === rootNode && c.method === 'setStyle' && c.args[0] === 'display' && c.args[1] === 'block');
  assert.ok(chipHideIdx >= 0 && rootShowIdx >= 0, 'closeDashboard must hide expired chip and unhide widgetRoot');
  assert.ok(chipHideIdx < rootShowIdx, `Expired chip must hide BEFORE widgetRoot becomes visible (chipHideIdx=${chipHideIdx}, rootShowIdx=${rootShowIdx})`);

  await h.triggerUnload();
});

// T61. Claude Fable 5.2 교차 감사 7건 마감 회귀 검증
await asyncTest('T61: Fable 5.2 audit fixes (zero-cache strict guard, chatKey refresh, post-commit cleanup, timer finally, container catch, multi-room Sets, alarm=0 quiet chip)', async () => {
  const baseTs = 1764600000000;
  const at40sLeft = baseTs + 260000;
  const baseCfg = {
    showFloating: true,
    alertBubble: true,
    cacheWarnPct: 30,
    cacheWarnStreak: 3,
    prefixWarnPct: 70,
    chibiTone: true,
    ttlMode: 'auto',
    ttlAlarmSec: 45,
  };

  // 1) Anthropic & OpenRouter (format:'openai', bpCount>0) with measured 0 cache activity -> null TTL in auto & no alarm even in manual 5m
  const anthZeroMeasured = {
    id: 'z-anth',
    chatKey: 'char1:room1',
    isLikelyMain: true,
    laneKind: 'main',
    isError: false,
    format: 'anthropic',
    model: 'claude-sonnet-4-6',
    cacheControlCount: 2,
    cacheBreakpointCount: 2,
    cacheControlTtl: '5m',
    ts: baseTs,
    estTokens: 20000,
    usage: { found: true, promptTokens: 20000, cachedTokens: 0, cacheCreationTokens: 0, hitPct: 0 },
    diff: { comparable: true, prefixMatchPct: 100, causeCode: 'append_ok', causeLabel: '정상 누적' },
  };
  const orClaudeZeroMeasured = {
    ...anthZeroMeasured,
    id: 'z-or',
    format: 'openai',
    model: 'anthropic/claude-sonnet-4.6',
  };
  const anthStreaming = {
    ...anthZeroMeasured,
    id: 'z-stream',
    usage: { found: false, mode: 'stream_opaque' },
  };
  assert.equal(core.computeTtlInfo(anthZeroMeasured, 'auto', at40sLeft, 45), null, 'Anthropic with measured 0 cache activity must NOT fabricate strict timer');
  assert.equal(core.computeTtlInfo(orClaudeZeroMeasured, 'auto', at40sLeft, 45), null, 'OpenRouter Claude with bpCount>0 and measured 0 cache activity must NOT fabricate strict timer');
  assert.equal(core.computeTtlInfo(anthStreaming, 'auto', at40sLeft, 45).kind, 'strict', 'Streaming Anthropic with bpCount>0 still keeps strict timer');

  const sZero = core.createSessionStore();
  assert.equal(
    core.evaluateTtlAlarmState(sZero, [anthZeroMeasured], { ...baseCfg, ttlMode: '5m' }, 'char1:room1', at40sLeft).reason,
    'anthropic_no_cache_activity'
  );
  assert.equal(
    core.evaluateTtlAlarmState(sZero, [orClaudeZeroMeasured], { ...baseCfg, ttlMode: '5m' }, 'char1:room1', at40sLeft).reason,
    'anthropic_no_cache_activity',
    'OpenRouter bpCount>0 with 0 measured cache activity must also be blocked in manual 5m mode'
  );

  // 7) ttlAlarmSec === 0 yields expiringSoon === false (calm chip), while omitted defaults to 45s
  const healthyEntry = {
    ...anthZeroMeasured,
    id: 'h-1',
    usage: { found: true, promptTokens: 20000, cachedTokens: 16000, cacheCreationTokens: 0, hitPct: 80 },
  };
  assert.equal(core.computeTtlInfo(healthyEntry, 'auto', at40sLeft, 0).expiringSoon, false, 'alarmLeadSec===0 must keep expiringSoon false');
  assert.equal(core.computeTtlInfo(healthyEntry, 'auto', at40sLeft).expiringSoon, true, 'Omitted alarmLeadSec must still default to 45s');
  assert.equal(core.computeNextWidgetTtlDelayMs(50000, 0), 10025, 'Alarm OFF uses 10s steps instead of waking at 45s');

  // 6) Multi-room ack isolation (Room A acked -> Room B fires -> Room A stays acked; markClearWatermark clears Sets)
  const sMulti = core.createSessionStore();
  const roomAEntry = { ...healthyEntry, id: 'entry-roomA', chatKey: 'char1:roomA' };
  const roomBEntry = { ...healthyEntry, id: 'entry-roomB', chatKey: 'char2:roomB' };
  const histAB = [roomBEntry, roomAEntry];

  const fireA = core.evaluateTtlAlarmState(sMulti, histAB, baseCfg, 'char1:roomA', at40sLeft);
  assert.equal(fireA.shouldShow, true);
  assert.equal(fireA.newlyFired, true);
  sMulti.activeBubbleKind = 'ttl';
  core.ackActiveWidgetBubble(sMulti, histAB, baseCfg, 'char1:roomA');
  assert.equal(sMulti.ttlAlarmAckedEntryIds.has('entry-roomA'), true);

  const fireB = core.evaluateTtlAlarmState(sMulti, histAB, baseCfg, 'char2:roomB', at40sLeft);
  assert.equal(fireB.shouldShow, true);
  assert.equal(fireB.newlyFired, true);
  assert.equal(sMulti.ttlAlarmFiredEntryIds.has('entry-roomB'), true);

  const backToA = core.evaluateTtlAlarmState(sMulti, histAB, baseCfg, 'char1:roomA', at40sLeft + 5000);
  assert.equal(backToA.shouldShow, false, 'Returning to Room A after Room B fired must NEVER resurrect Room A acked alarm');
  assert.equal(backToA.reason, 'acked');

  core.markClearWatermark(sMulti, []);
  assert.equal(sMulti.ttlAlarmFiredEntryIds.size, 0);
  assert.equal(sMulti.ttlAlarmAckedEntryIds.size, 0);

  // 2) Room switch A -> B refreshes lastKnownChatKey on TTL tick & visibilitychange resume
  const anthLogA = {
    url: 'https://api.anthropic.com/v1/messages',
    status: 200,
    timestamp: baseTs,
    body: JSON.stringify({
      model: 'claude-sonnet-4-6',
      system: [{ type: 'text', text: 'ROOM_A_SYS_' + 'A'.repeat(2000), cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: 'Hello from room A' }],
    }),
    response: JSON.stringify({
      usage: { input_tokens: 2000, cache_read_input_tokens: 18000, cache_creation_input_tokens: 0, output_tokens: 100 },
    }),
  };
  const hRoom = createMockRuntimeHarness({ startNow: baseTs + 240000, fetchLogs: [anthLogA] }); // 60s left
  await hRoom.bootSettle();
  await hRoom.triggerScanViaOutputHook();
  const chipR = hRoom.getNode(['x-anchan-ttl', '1']);
  const bubbleR = hRoom.getNode(['x-anchan-bubble', '1']);
  assert.equal(chipR.styles.display, 'block');

  // Switch to empty Room B without sending a turn -> advance past 45s boundary so TTL tick fires
  hRoom.setActiveRoom(1, 0, 'char2', 'roomB');
  await hRoom.advanceTime(17000);
  assert.equal(bubbleR.styles.display, 'none', 'Room A TTL alarm must NOT pop over Room B on TTL timer tick');
  assert.equal(chipR.styles.display, 'none', 'Room A TTL chip must hide after switching to Room B');

  // Now hide tab, switch back to Room A, resume -> visibilitychange refreshes chatKey and shows Room A alarm!
  await hRoom.dispatchVisibilityChange(true);
  hRoom.setActiveRoom(0, 0, 'char1', 'room1');
  await hRoom.dispatchVisibilityChange(false);
  assert.equal(chipR.styles.display, 'block', 'visibilitychange resume must refresh chatKey back to Room A');
  assert.equal(bubbleR.styles.display, 'block', 'Room A alarm fires cleanly after visibility resume');
  await hRoom.triggerUnload();

  // 3) Post-commit applyWidgetPositionStyles failure -> no false mainDomDeniedNotice, no zombie state or leaked listeners
  const hPosErr = createMockRuntimeHarness({ startNow: baseTs + 60000, fetchLogs: [anthLogA], initialArgs: { show_floating: 'off' } });
  await hPosErr.bootSettle();
  await hPosErr.openDashboard();
  const stPos = hPosErr.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'settings');
  await stPos.dispatch('click');
  await hPosErr.flushMicrotasks();
  hPosErr.setFailNextSetStyleKey('right');
  await hPosErr.mockDocument.getElementById('ag-set-floating').dispatch('change', { checked: true });
  await hPosErr.flushMicrotasks();
  assert.equal(hPosErr.mockDocument.body.innerHTML.includes('권한이 거부되어'), false, 'Post-commit positioning error must NOT mark mainDom denied');
  assert.equal(hPosErr.rootBody.children.filter((c) => c.attrs['x-anchan-root'] === '1').length, 1);
  assert.equal(hPosErr.getRootListenerCount(), 0);
  await hPosErr.triggerUnload();
  assert.equal(hPosErr.getRootListenerCount(), 0, 'Unload must remove all rootDoc listeners with 0 leaks');

  // 4) Mid-update IPC rejection still reschedules widgetTtlTimerId via finally & 0s expiry still hides chip
  const hIpcErr = createMockRuntimeHarness({ startNow: baseTs + 65000, fetchLogs: [anthLogA] });
  await hIpcErr.bootSettle();
  await hIpcErr.triggerScanViaOutputHook();
  await hIpcErr.advanceTime(12000);
  const chipErr = hIpcErr.getNode(['x-anchan-ttl', '1']);
  assert.equal(chipErr.textContent, '4m');
  // Fail next setTextContent on 4m -> 3m tick
  hIpcErr.setFailNextSetText(true);
  await hIpcErr.advanceTime(baseTs + 121000 - hIpcErr.getClock());
  assert.ok(hIpcErr.timers.size > 0, 'Mid-update IPC rejection must still reschedule widgetTtlTimerId via finally');
  // Advance past 5m expiry -> timer chain still runs and hides expired chip cleanly!
  await hIpcErr.advanceTime(200000);
  assert.equal(chipErr.styles.display, 'none', 'Timer chain recovered after IPC error and hid expired chip at 0s');

  // 5) showContainer / hideContainer rejection recovers isDashboardOpen & widgetRoot display
  const rootErr = hIpcErr.getNode(['x-anchan-root', '1']);
  hIpcErr.setFailNextShowContainer(true);
  await hIpcErr.openDashboard();
  assert.equal(rootErr.styles.display, 'block', 'showContainer rejection must reset isDashboardOpen and restore widgetRoot');

  await hIpcErr.openDashboard();
  assert.equal(rootErr.styles.display, 'none');
  hIpcErr.setFailNextHideContainer(true);
  await hIpcErr.mockDocument.getElementById('ag-close-btn').dispatch('click');
  await hIpcErr.flushMicrotasks();
  assert.equal(rootErr.styles.display, 'block', 'hideContainer rejection must still restore widgetRoot via updateFloatingWidget');
  await hIpcErr.triggerUnload();

  // 6) Real mainDom denial (getRootDocument throws before elRoot exists) must STILL show mainDomDeniedNotice
  const hDenied = createMockRuntimeHarness({ startNow: baseTs + 60000, fetchLogs: [anthLogA], failGetRootDocument: true });
  await hDenied.bootSettle();
  await hDenied.openDashboard();
  const stDenied = hDenied.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'settings');
  await stDenied.dispatch('click');
  await hDenied.flushMicrotasks();
  assert.ok(hDenied.mockDocument.body.innerHTML.includes('권한이 거부되어'), 'Real getRootDocument denial must display mainDomDeniedNotice');
  await hDenied.triggerUnload();
});

// T62. Lu-chan GroupChat Manager Stage-1 router & single-character extractor isolated to plugin lane
test('T62: Lu-chan Stage-1 turn-taking router & extractor are classified into plugin lane (never Main chat)', () => {
  const store = core.createSessionStore();
  const baseTs = 1795850733000;
  const neonUrl = 'https://aiplatform.googleapis.com/v1/projects/p/locations/global/publishers/google/models/gemini-4-neon:streamGenerateContent';
  const hydroUrl = 'https://proxy.example.com/v1beta/models/gemini-4-hydrogen:generateContent';

  const makeMainBody = (turnSuffix) =>
    JSON.stringify({
      systemInstruction: { parts: [{ text: '# System - AI role\n' + 'Stable world setting. '.repeat(120) }] },
      contents: [
        { role: 'user', parts: [{ text: '# Overall\n' + 'Story context '.repeat(200) }] },
        { role: 'model', parts: [{ text: '[세레톤]\n첫 번째 대사입니다.' }] },
        { role: 'user', parts: [{ text: turnSuffix }] },
      ],
    });

  const stage1Body = JSON.stringify({
    systemInstruction: {
      parts: [
        {
          text: 'You are a neutral discourse turn-taking router for a multi-character chat. Decide if one candidate should speak next (SPEAK) or if the turn should return to the user (STOP). Output ONLY compact JSON: {"act":"SPEAK"|"STOP","cid":1}',
        },
      ],
    },
    contents: [{ role: 'user', parts: [{ text: 'Turn 2 | Mode: host_as_member\nCandidates: 1: 비비, 2: 세레톤' }] }],
  });

  const extBody = JSON.stringify({
    systemInstruction: {
      parts: [
        {
          text: 'You extract a single character profile from a multi-character/simulation card for a group chat cast sheet. Return ONLY a valid JSON object.',
        },
      ],
    },
    contents: [{ role: 'user', parts: [{ text: 'Target character to extract: "세레톤"' }] }],
  });

  const logsNewestFirst = [
    {
      url: neonUrl,
      status: 200,
      timestamp: baseTs + 72000,
      body: makeMainBody('[Turn 2 Directive]'),
      response: JSON.stringify({ usageMetadata: { promptTokenCount: 15931, cachedContentTokenCount: 13555, candidatesTokenCount: 509 } }),
    },
    {
      url: hydroUrl,
      status: 200,
      timestamp: baseTs + 70000,
      body: stage1Body,
      response: JSON.stringify({ usageMetadata: { promptTokenCount: 653, cachedContentTokenCount: 0, candidatesTokenCount: 48 } }),
    },
    {
      url: hydroUrl,
      status: 200,
      timestamp: baseTs + 40000,
      body: extBody,
      response: JSON.stringify({ usageMetadata: { promptTokenCount: 900, cachedContentTokenCount: 0, candidatesTokenCount: 120 } }),
    },
    {
      url: neonUrl,
      status: 200,
      timestamp: baseTs,
      body: makeMainBody('[Turn 1 Directive]'),
      response: JSON.stringify({ usageMetadata: { promptTokenCount: 15604, cachedContentTokenCount: 0, candidatesTokenCount: 1151 } }),
    },
  ];

  core.ingestFetchLogs(store, logsNewestFirst, 'chat-luchan');
  assert.equal(store.mainHistory.length, 2, 'Only the 2 main neon turns must enter mainHistory (Lu-chan router must NOT pollute Main)');
  assert.equal(store.mainHistory[0].model, 'gemini-4-neon');
  assert.equal(store.mainHistory[1].model, 'gemini-4-neon');
  const lanes = [...store.pluginLanes.values()];
  assert.ok(lanes.length >= 1, 'Lu-chan calls must appear in pluginLanes');
  assert.ok(
    lanes.every((l) => l.familySlug === 'luchan' && l.familyLabel === '그룹챗 루쨩'),
    'Lu-chan Stage-1 & extractor lanes must carry familySlug=luchan & familyLabel=그룹챗 루쨩'
  );
});

// =========================================================================
// v0.5.0 Gemini 암시적 캐싱 보조 (Opt-in beforeRequest) 회귀 테스트 (T63 ~ T73)
// =========================================================================

function openAiMsgsToGeminiSegments(messages) {
  // Gemini 어댑터 시뮬레이션: 모든 role:'system'을 선두 systemInstruction으로 호이스팅(테스트 검증용!) + 나머지 contents
  const sysParts = [];
  const rest = [];
  for (const m of messages) {
    if (!m) continue;
    if (m.role === 'system') sysParts.push(String(m.content || ''));
    else rest.push({ role: m.role === 'assistant' ? 'model' : m.role, text: String(m.content || '') });
  }
  const segs = [];
  if (sysParts.length > 0) {
    segs.push({ index: 0, role: 'system', label: 'System Instruction', text: sysParts.join('\n') });
  }
  for (let i = 0; i < rest.length; i++) {
    segs.push({ index: segs.length, role: rest[i].role, label: `${rest[i].role} #${i + 1}`, text: rest[i].text });
  }
  return segs;
}

// T63. v0.5.0 기본 설정 · 정규화 · 저장소 용량 캡 · 진단 원인-보정 매핑 검증
test('T63: v0.5.0 default assist config (opt-in OFF), normalization, 60KB trim, and causeCode->module mapping', () => {
  const def = core.createDefaultAssistConfig();
  assert.equal(def.enabled, false, 'Master assist must default to OFF');
  assert.equal(def.modelScope, 'gemini');
  assert.equal(def.modules.lorebookAnchor, true);
  assert.equal(def.modules.tailRelocation, true);
  assert.equal(def.modules.quantizedWindow, true);
  assert.equal(def.modules.systemFreeze, false, 'Module 3 systemFreeze must default OFF (experimental)');

  const norm = core.normalizeAssistConfig({
    enabled: 1,
    modelScope: 'invalid',
    windowChunkPct: 99,
    windowMaxTokens: 2000, // < 8000 -> 0 (auto)
    systemFreezeMaxDiffPct: 120,
    modules: { lorebookAnchor: false, systemFreeze: true },
  });
  assert.equal(norm.enabled, true);
  assert.equal(norm.modelScope, 'gemini');
  assert.equal(norm.windowChunkPct, 20);
  assert.equal(norm.windowMaxTokens, 0);
  assert.equal(norm.systemFreezeMaxDiffPct, 35);
  assert.equal(norm.modules.lorebookAnchor, false);
  assert.equal(norm.modules.systemFreeze, true);

  // Storage trim enforces cap <= 60000 bytes & max 12 chats
  const bigMap = new Map();
  for (let i = 0; i < 16; i++) {
    bigMap.set(`chat_${i}`, {
      updatedAt: 1000 + i,
      loreLedger: Array.from({ length: 20 }, (_, j) => ({
        anchorId: `m_${j}`,
        position: 'before',
        key: `k_${j}`,
        label: `L${j}`,
        hash: `h_${j}`,
        text: 'X'.repeat(500),
      })),
      frozenSystemBlocks: [{ hash: 'f', text: 'S'.repeat(4000) }],
    });
  }
  const trimmed = core.trimAssistStateMapForStorage(bigMap, 30000);
  assert.ok(Object.keys(trimmed).length <= 12);
  assert.ok(JSON.stringify(trimmed).length <= 30000, 'Trimmed storage must stay within byte budget');

  // Diagnostic causeCode -> module mapping
  assert.equal(core.getAssistFixRecommendation('injected_before_cache')?.moduleKey, 'lorebookAnchor');
  assert.equal(core.getAssistFixRecommendation('removed_block')?.moduleKey, 'lorebookAnchor');
  assert.equal(core.getAssistFixRecommendation('depth_shifted')?.moduleKey, 'tailRelocation');
  assert.equal(core.getAssistFixRecommendation('dynamic_memory')?.moduleKey, 'tailRelocation');
  assert.equal(core.getAssistFixRecommendation('sliding_window')?.moduleKey, 'quantizedWindow');
  assert.equal(core.getAssistFixRecommendation('dynamic_macro')?.moduleKey, 'systemFreeze');
  assert.equal(core.getAssistFixRecommendation('dynamic_macro')?.experimental, true);
  assert.equal(core.getAssistFixRecommendation('system_changed')?.moduleKey, 'systemFreeze');
  assert.equal(core.getAssistFixRecommendation('append_ok'), null);
});

// T64. Module 1: 턴-앵커 기반 Append-Only 동적 로어북 승격 (다중 턴 · 비활성화 · 재발동 · 갱신 · 리롤 · Continue · 되감기 · 상시 로어북 보존)
test('T64: Module 1 turn-anchor Append-Only lorebook promotion preserves 100% prefix across pop-in/out, update, reroll, continue, rewind', () => {
  const cfg = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: true, tailRelocation: false, quantizedWindow: false, systemFreeze: false },
  };
  const modelCtx = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const loreConst = { comment: '세계관 상시', alwaysActive: true, mode: 'constant', content: '황혼의 도시는 영원한 안개 속에 잠겨 있다.' };
  const loreDynA = {
    comment: '길드 규칙',
    alwaysActive: false,
    mode: 'normal',
    content: '@@depth 0\n{{// 주석}}[길드 규칙] {{char}}는 모험가 길드 3등급 정회원이며 야간 의뢰 수당은 2배이다.',
  };
  const loreDynB = {
    comment: '마법 검 설정',
    alwaysActive: false,
    mode: 'normal',
    content: '[유물: 청월검] 주인의 마력({{getvar::mana}})에 공명하여 검신이 푸른 빛을 낸다.',
  };
  const loreEntries = [loreConst, loreDynA, loreDynB];

  const staticSysPrefix = '메인 시스템 프롬프트.\n\n황혼의 도시는 영원한 안개 속에 잠겨 있다.';
  const dynAText = '[길드 규칙] 안젤라는 모험가 길드 3등급 정회원이며 야간 의뢰 수당은 2배이다.';
  const dynBTextV1 = '[유물: 청월검] 주인의 마력(80)에 공명하여 검신이 푸른 빛을 낸다.';
  const dynBTextV2 = '[유물: 청월검] 주인의 마력(40)에 공명하여 검신이 푸른 빛을 낸다.';

  // Turn 1: LoreA active inline inside system + ConstLore active
  const msgs1 = [
    { role: 'system', content: `${staticSysPrefix}\n\n${dynAText}` },
    { role: 'system', memo: 'NewChat', content: '[Start a new chat]' },
    { role: 'assistant', content: '어서 오십시오, 주인님.' },
    { role: 'user', memo: 'u1', removable: true, content: '길드 의뢰를 확인하자.' },
  ];
  const r1 = core.applyImplicitCacheAssist(msgs1, {
    type: 'model',
    chatKey: 'c:1',
    assistConfig: cfg,
    chatState: core.createEmptyChatAssistState(),
    modelCtx,
    lorebookEntries: loreEntries,
    charName: '안젤라',
  });
  assert.equal(r1.modified, true);
  assert.equal(r1.messages[0].content, staticSysPrefix, 'Constant lorebook must stay in leading system; dynamic lorebook stripped cleanly');
  assert.equal(r1.messages.some((m) => m.role === 'user' && m.memo === 'anchan_assist_lore_before:u1' && m.content.includes(dynAText)), true);
  assert.ok(r1.messages.filter((m) => m.memo?.startsWith('anchan_assist_')).every((m) => m.role === 'user'), 'All injected lorebook anchors MUST be role:user');

  // Turn 2: LoreA DEACTIVATED by RisuAI, LoreB (CBS) ACTIVATED inline in system!
  const msgs2 = [
    { role: 'system', content: `${staticSysPrefix}\n\n${dynBTextV1}` },
    { role: 'system', memo: 'NewChat', content: '[Start a new chat]' },
    { role: 'assistant', content: '어서 오십시오, 주인님.' },
    { role: 'user', memo: 'u1', removable: true, content: '길드 의뢰를 확인하자.' },
    { role: 'assistant', memo: 'a1', removable: true, content: '의뢰서를 가져왔습니다.' },
    { role: 'user', memo: 'u2', removable: true, content: '청월검을 꺼내 들어.' },
  ];
  const r2 = core.applyImplicitCacheAssist(msgs2, {
    type: 'model',
    chatKey: 'c:1',
    assistConfig: cfg,
    chatState: r1.nextChatState,
    modelCtx,
    lorebookEntries: loreEntries,
    charName: '안젤라',
  });
  assert.equal(r2.messages[0].content, staticSysPrefix, 'Turn 2 system prefix must remain byte-identical to Turn 1');
  const diff12 = core.computePrefixDiff(openAiMsgsToGeminiSegments(r1.messages), openAiMsgsToGeminiSegments(r2.messages), { format: 'gemini' });
  assert.equal(diff12.prefixMatchPct, 100.0, 'Turn 1 -> Turn 2 prefix MUST be 100.0% byte-identical even though LoreA deactivated and LoreB activated!');
  assert.equal(diff12.causeCode, 'append_ok');

  // Turn 3: LoreA RE-ACTIVATED (same hash -> NO duplicate!), LoreB UPDATED (mana 80 -> 40 -> new anchor at u3, old u2 untouched!)
  const msgs3 = [
    { role: 'system', content: `${staticSysPrefix}\n\n${dynAText}\n\n${dynBTextV2}` },
    { role: 'system', memo: 'NewChat', content: '[Start a new chat]' },
    { role: 'assistant', content: '어서 오십시오, 주인님.' },
    { role: 'user', memo: 'u1', removable: true, content: '길드 의뢰를 확인하자.' },
    { role: 'assistant', memo: 'a1', removable: true, content: '의뢰서를 가져왔습니다.' },
    { role: 'user', memo: 'u2', removable: true, content: '청월검을 꺼내 들어.' },
    { role: 'assistant', memo: 'a2', removable: true, content: '검신이 푸르게 빛납니다.' },
    { role: 'user', memo: 'u3', removable: true, content: '길드로 돌아가자.' },
  ];
  const r3 = core.applyImplicitCacheAssist(msgs3, {
    type: 'model',
    chatKey: 'c:1',
    assistConfig: cfg,
    chatState: r2.nextChatState,
    modelCtx,
    lorebookEntries: loreEntries,
    charName: '안젤라',
  });
  const diff23 = core.computePrefixDiff(openAiMsgsToGeminiSegments(r2.messages), openAiMsgsToGeminiSegments(r3.messages), { format: 'gemini' });
  assert.equal(diff23.prefixMatchPct, 100.0, 'Turn 2 -> Turn 3 prefix MUST remain 100.0% identical on LoreA re-activation + LoreB update!');
  // LoreA appears ONLY once (at u1), LoreB v2 appears at u3 with [Updated Lorebook: ...]
  const loreAOcc = r3.messages.filter((m) => m.content.includes(dynAText));
  assert.equal(loreAOcc.length, 1, 'Re-activated identical LoreA must NOT be duplicated');
  assert.equal(r3.messages.some((m) => m.memo === 'anchan_assist_lore_before:u3' && m.content.includes('[Updated Lorebook: 마법 검 설정]') && m.content.includes(dynBTextV2)), true);

  // Continue turn (last message is assistant a3) + unknown standalone pre-chat module lorebook promoted AFTER a3!
  const msgsCont = [
    { role: 'system', content: staticSysPrefix },
    { role: 'system', content: '[미등록 모듈 로어북] 암시장 출입 암호는 붉은 까마귀이다.' },
    { role: 'system', memo: 'NewChat', content: '[Start a new chat]' },
    { role: 'assistant', content: '어서 오십시오, 주인님.' },
    { role: 'user', memo: 'u1', removable: true, content: '길드 의뢰를 확인하자.' },
    { role: 'assistant', memo: 'a1', removable: true, content: '의뢰서를 가져왔습니다.' },
    { role: 'user', memo: 'u2', removable: true, content: '청월검을 꺼내 들어.' },
    { role: 'assistant', memo: 'a2', removable: true, content: '검신이 푸르게 빛납니다.' },
    { role: 'user', memo: 'u3', removable: true, content: '길드로 돌아가자.' },
    { role: 'assistant', memo: 'a3', removable: true, content: '길드 문 앞에 도착했습니다.' },
  ];
  const rCont = core.applyImplicitCacheAssist(msgsCont, {
    type: 'model',
    chatKey: 'c:1',
    assistConfig: cfg,
    chatState: r3.nextChatState,
    modelCtx,
    lorebookEntries: loreEntries,
    charName: '안젤라',
  });
  const a3Idx = rCont.messages.findIndex((m) => m.memo === 'a3');
  const afterAnchorIdx = rCont.messages.findIndex((m) => m.memo === 'anchan_assist_lore_after:a3');
  assert.ok(a3Idx > 0 && afterAnchorIdx === a3Idx + 1, 'Continue-turn lorebook must anchor AFTER assistant message a3');

  // Rewind back to u1 -> u2/u3/a3 anchors pruned cleanly!
  const rRewind = core.applyImplicitCacheAssist(msgs1, {
    type: 'model',
    chatKey: 'c:1',
    assistConfig: cfg,
    chatState: rCont.nextChatState,
    modelCtx,
    lorebookEntries: loreEntries,
    charName: '안젤라',
  });
  assert.equal(rRewind.nextChatState.loreLedger.length, 1);
  assert.equal(rRewind.nextChatState.loreLedger[0].anchorId, 'u1');
});

// T65. Module 2: Depth 고정 주입 · 동적 장기기억(supaMemory / AC2 / inline Hypa) 꼬리 재배치 + role:'user' 직렬화 + 프리필 보존 + 후위 동적 system 비플래핑
test('T65: Module 2 relocates depth injections, supaMemory, inline AC2/Hypa, and dynamic post-chat system to role:user tail before prefill', () => {
  const cfg = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false },
  };
  const modelCtx = { model: 'gemini-4-neon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const chatObj = {
    id: 'room2',
    note: '[작가의 노트] 현재 비가 세차게 내리고 있으며 긴장감을 유지하라.',
    message: [
      { role: 'user', chatId: 'm1', data: '안녕' },
      { role: 'char', chatId: 'm2', data: '반가워' },
      { role: 'user', chatId: 'm3', data: '지금 상황은?' },
    ],
  };

  const baseSys = '고정 시스템 프롬프트입니다.';
  const ac2V1 = '[Archive Center: records of earlier turns of this story | T1-T10]\n- (T3) 검을 획득함';
  const ac2V2 = '[Archive Center: records of earlier turns of this story | T1-T11]\n- (T3) 검을 획득함\n- (T11) 비가 내리기 시작함';

  // Turn 1: inline AC2 + standalone supaMemory + in-chat depth block + post-chat Author Note + dynamic post-chat system + Assistant Prefill
  const msgs1 = [
    { role: 'system', content: `${baseSys}\n\n${ac2V1}\n\n<Past Events Summary>\n요약 1\n</Past Events Summary>` },
    { role: 'system', memo: 'supaMemory', content: 'SupaMemory 핵심 요약 v1' },
    { role: 'system', memo: 'NewChat', content: '[Start]' },
    { role: 'assistant', content: '첫 인사' },
    { role: 'user', memo: 'm1', removable: true, content: '안녕' },
    { role: 'system', content: '[Depth 2 상태창 지시] 매 응답 끝에 HP를 표시하라.' },
    { role: 'assistant', memo: 'm2', removable: true, content: '반가워' },
    { role: 'user', memo: 'm3', removable: true, content: '지금 상황은?' },
    { role: 'system', content: '[작가의 노트] 현재 비가 세차게 내리고 있으며 긴장감을 유지하라.' },
    { role: 'system', content: 'Turn Counter: 1' },
    { role: 'assistant', content: '안젤라: "' }, // Trailing Assistant Prefill
  ];

  const r1 = core.applyImplicitCacheAssist(msgs1, {
    type: 'model',
    chatKey: 'c:2',
    assistConfig: cfg,
    chatState: core.createEmptyChatAssistState(),
    modelCtx,
    chatObj,
  });
  assert.equal(r1.modified, true);
  assert.equal(r1.messages[0].content, baseSys, 'Inline AC2 and <Past Events Summary> must be cleanly extracted from system');
  // Last message must STILL be trailing assistant prefill, preceded immediately by role:'user' anchan_assist_tail!
  const lastMsg = r1.messages[r1.messages.length - 1];
  const tailMsg = r1.messages[r1.messages.length - 2];
  assert.equal(lastMsg.role, 'assistant');
  assert.equal(lastMsg.content, '안젤라: "');
  assert.equal(tailMsg.role, 'user', 'Dynamic tail MUST be serialized as role:user (never role:system)');
  assert.equal(tailMsg.memo, 'anchan_assist_tail');
  assert.ok(tailMsg.content.includes(ac2V1));
  assert.ok(tailMsg.content.includes('SupaMemory 핵심 요약 v1'));
  assert.ok(tailMsg.content.includes('[Depth 2 상태창 지시]'));
  assert.ok(tailMsg.content.includes('[작가의 노트]'));
  // Zero non-NewChat system messages left inside chat span
  assert.equal(r1.messages.filter((m) => m.memo === 'supaMemory').length, 0);

  // Turn 2: AC2 updates, Depth shifts forward, post-chat "Turn Counter: 2" mutates -> relocated & latched dynamic!
  const msgs2 = [
    { role: 'system', content: `${baseSys}\n\n${ac2V2}\n\n<Past Events Summary>\n요약 2\n</Past Events Summary>` },
    { role: 'system', memo: 'supaMemory', content: 'SupaMemory 핵심 요약 v2' },
    { role: 'system', memo: 'NewChat', content: '[Start]' },
    { role: 'assistant', content: '첫 인사' },
    { role: 'user', memo: 'm1', removable: true, content: '안녕' },
    { role: 'assistant', memo: 'm2', removable: true, content: '반가워' },
    { role: 'user', memo: 'm3', removable: true, content: '지금 상황은?' },
    { role: 'system', content: '[Depth 2 상태창 지시] 매 응답 끝에 HP를 표시하라.' },
    { role: 'assistant', memo: 'm4', removable: true, content: '비가 내리고 있습니다.' },
    { role: 'user', memo: 'm5', removable: true, content: '우산을 쓰자.' },
    { role: 'system', content: '[작가의 노트] 현재 비가 세차게 내리고 있으며 긴장감을 유지하라.' },
    { role: 'system', content: 'Turn Counter: 2' },
    { role: 'assistant', content: '안젤라: "' },
  ];
  const r2 = core.applyImplicitCacheAssist(msgs2, {
    type: 'model',
    chatKey: 'c:2',
    assistConfig: cfg,
    chatState: r1.nextChatState,
    modelCtx,
    chatObj,
  });
  const tail2 = r2.messages[r2.messages.length - 2];
  assert.equal(tail2.role, 'user');
  assert.ok(tail2.content.includes('Turn Counter: 2'), 'Mutated post-chat system must relocate to role:user tail');

  // Turn 3: Turn Counter stays "Turn Counter: 2" -> MUST remain latched in role:user tail (no flapping back to systemInstruction!)
  const msgs3 = [...msgs2.slice(0, -1), { role: 'assistant', content: '안젤라: "' }];
  const r3 = core.applyImplicitCacheAssist(msgs3, {
    type: 'model',
    chatKey: 'c:2',
    assistConfig: cfg,
    chatState: r2.nextChatState,
    modelCtx,
    chatObj,
  });
  const tail3 = r3.messages[r3.messages.length - 2];
  assert.ok(tail3.content.includes('Turn Counter: 2'), 'Once detected dynamic, post-chat system slot must stay latched in user tail (zero flapping)');
  const gem2 = openAiMsgsToGeminiSegments(r2.messages);
  const gem3 = openAiMsgsToGeminiSegments(r3.messages);
  assert.equal(gem2[0].text, gem3[0].text, 'Gemini hoisted systemInstruction must stay 100% byte-identical between Turn 2 and Turn 3');
});

// T66. Module 3: [실험적] 시스템 선두 미세변동 동결 + 꼬리 델타 패치 (시간·HP 동결 · 중간 줄 삽입 LCS · 대폭 변경 자동 재기준선)
test('T66: Module 3 experimental system leading freeze + tail delta patch + LCS line insert + major rewrite auto-rebaseline', () => {
  const cfg = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    systemFreezeMaxDiffPct: 15,
    modules: { lorebookAnchor: false, tailRelocation: false, quantizedWindow: false, systemFreeze: true },
  };
  const modelCtx = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const bodyPad = '캐릭터 기본 설정과 말투 규칙은 변하지 않습니다. '.repeat(25);

  const sysT1 = `You are Angela.\n${bodyPad}\nCurrent Time: 19:40\nLocation: Mansion\nHP: 100/100`;
  const sysT2 = `You are Angela.\n${bodyPad}\nCurrent Time: 19:45\nLocation: Mansion\nStatus: Alert\nHP: 85/100`;
  const sysMajor = `COMPLETELY NEW PRESET AND CHARACTER CARD.\n${'완전히 새로운 세계관과 지시문입니다. '.repeat(25)}`;

  // Turn 1: Baseline frozen
  const r1 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: sysT1 },
      { role: 'user', memo: 'u1', removable: true, content: '시작하자' },
    ],
    { type: 'model', chatKey: 'c:3', assistConfig: cfg, chatState: core.createEmptyChatAssistState(), modelCtx }
  );
  assert.equal(r1.telemetry.systemFreezeStatus, 'baselined');
  assert.equal(r1.messages[0].content, sysT1);

  // Turn 2: Minor mutation (clock + HP + inserted line Status: Alert) -> frozen to sysT1 + delta in role:'user' tail!
  const r2 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: sysT2 },
      { role: 'user', memo: 'u1', removable: true, content: '시작하자' },
      { role: 'assistant', memo: 'a1', removable: true, content: '알겠습니다.' },
      { role: 'user', memo: 'u2', removable: true, content: '현재 시간과 HP 알려줘' },
    ],
    { type: 'model', chatKey: 'c:3', assistConfig: cfg, chatState: r1.nextChatState, modelCtx }
  );
  assert.equal(r2.modified, true);
  assert.equal(r2.telemetry.systemFreezeStatus, 'frozen_with_delta');
  assert.equal(r2.messages[0].content, sysT1, 'Leading system must remain byte-identical to frozen baseline');
  const tail2 = r2.messages[r2.messages.length - 1];
  assert.equal(tail2.role, 'user', 'Delta patch MUST be role:user');
  assert.ok(tail2.content.includes('19:45') && tail2.content.includes('85/100') && tail2.content.includes('Status: Alert'));

  // Turn 3: Major rewrite (> 15%) -> auto-rebaseline to sysMajor!
  const r3 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: sysMajor },
      { role: 'user', memo: 'u1', removable: true, content: '새 프리셋 테스트' },
    ],
    { type: 'model', chatKey: 'c:3', assistConfig: cfg, chatState: r2.nextChatState, modelCtx }
  );
  assert.equal(r3.telemetry.systemFreezeStatus, 'rebaselined_major_change');
  assert.equal(r3.messages[0].content, sysMajor, 'Major system edit must NOT stay trapped on stale frozen prompt');
  assert.equal(r3.nextChatState.frozenSystemBlocks[0].text, sysMajor);
});

// T67. Module 4: 무권한 청크 단위 슬라이딩 윈도우 (사전 maxContext 절삭 · 반응형 RisuAI 오버플로 핀 유지 · 되감기 리셋 · 최소 4턴 보호)
test('T67: Module 4 quantized sliding window (proactive maxContext, reactive front-overflow pin lock, rewind reset, MIN_KEEP floor)', () => {
  const cfg = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    windowChunkPct: 20,
    windowMaxTokens: 0, // auto!
    modules: { lorebookAnchor: false, tailRelocation: false, quantizedWindow: true, systemFreeze: false },
  };
  const modelCtxWithMax = {
    model: 'gemini-4-carbon',
    format: 'gemini',
    confidence: 'known_gemini',
    isGemini: true,
    detectedMaxContext: 10000, // trigger at 9200 tok
  };

  const makeChatTurns = (startIdx, endIdx, charsPerMsg = 2400) => {
    const arr = [];
    for (let i = startIdx; i <= endIdx; i++) {
      arr.push({
        role: i % 2 === 1 ? 'user' : 'assistant',
        memo: `m_${i}`,
        removable: true,
        content: `Turn ${i}: ` + 'A'.repeat(charsPerMsg),
      });
    }
    return arr;
  };
  const makeChatObj = (totalCount) => ({
    id: 'winRoom',
    message: Array.from({ length: totalCount }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'char',
      chatId: `m_${i + 1}`,
      data: `Turn ${i + 1}`,
      generationInfo: i === totalCount - 1 ? { model: 'gemini-4-carbon', maxContext: 10000 } : undefined,
    })),
  });

  // 1) Proactive trim when total exceeds 9200 tok (16 turns * ~632 tok = ~10100 tok)
  const sys = { role: 'system', content: 'SYS_' + 'S'.repeat(800) };
  const newChat = { role: 'system', memo: 'NewChat', content: '[Start]' };
  const msgs16 = [sys, newChat, ...makeChatTurns(1, 16)];
  const rPro1 = core.applyImplicitCacheAssist(msgs16, {
    type: 'model',
    chatKey: 'c:win1',
    assistConfig: cfg,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: modelCtxWithMax,
    chatObj: makeChatObj(16),
  });
  assert.equal(rPro1.modified, true);
  assert.equal(rPro1.telemetry.windowChunkStepFired, true);
  const pinnedId = rPro1.telemetry.windowPinnedId;
  assert.ok(pinnedId && pinnedId !== 'm_1', 'Must advance windowStartChatId past m_1');
  // First surviving chat message should align on user boundary
  const firstChatPro1 = rPro1.messages.find((m) => m.removable);
  assert.equal(firstChatPro1.memo, pinnedId);
  assert.equal(firstChatPro1.role, 'user', 'Quantized window start should align cleanly on user turn');

  // Next turn (17 turns total, still under ceiling after pin!) -> keeps EXACT SAME pin -> 100% prefix match!
  const msgs17 = [sys, newChat, ...makeChatTurns(1, 17)];
  const rPro2 = core.applyImplicitCacheAssist(msgs17, {
    type: 'model',
    chatKey: 'c:win1',
    assistConfig: cfg,
    chatState: rPro1.nextChatState,
    modelCtx: modelCtxWithMax,
    chatObj: makeChatObj(17),
  });
  assert.equal(rPro2.telemetry.windowPinnedId, pinnedId, 'Next turn under ceiling must keep exact same windowStartChatId');
  const diffWin = core.computePrefixDiff(openAiMsgsToGeminiSegments(rPro1.messages), openAiMsgsToGeminiSegments(rPro2.messages), { format: 'gemini' });
  assert.equal(diffWin.prefixMatchPct, 100.0, 'Holding windowStartChatId guarantees 100.0% prefix match!');

  // 2) Reactive trim (NO detectedMaxContext at all!) when RisuAI drops m_1 on Turn 2, then drops m_2 on Turn 3
  const modelCtxNoMax = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true, detectedMaxContext: null };
  const reactT1 = core.applyImplicitCacheAssist([sys, newChat, ...makeChatTurns(1, 14, 1200)], {
    type: 'model',
    chatKey: 'c:winReact',
    assistConfig: cfg,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: modelCtxNoMax,
    chatObj: makeChatObj(14),
  });
  assert.equal(reactT1.telemetry.windowTrimmedCount, 0);

  // Turn 2: RisuAI trims m_1 off the front (sending m_2..m_16) -> An-chan detects front overflow & chunk-trims ahead!
  const reactT2 = core.applyImplicitCacheAssist([sys, newChat, ...makeChatTurns(2, 16, 1200)], {
    type: 'model',
    chatKey: 'c:winReact',
    assistConfig: cfg,
    chatState: reactT1.nextChatState,
    modelCtx: modelCtxNoMax,
    chatObj: makeChatObj(16),
  });
  assert.equal(reactT2.telemetry.windowChunkStepFired, true, 'Reactive overflow must trigger quantized chunk trim');
  const reactPin = reactT2.telemetry.windowPinnedId;
  assert.ok(reactPin && reactPin !== 'm_2', `Pin must jump ahead of RisuAI trim edge m_2 (got ${reactPin})`);

  // Turn 3: RisuAI drops m_2 behind the scenes (sending m_3..m_17) -> reactPin is STILL inside m_3..m_17 -> 100% prefix match!
  const reactT3 = core.applyImplicitCacheAssist([sys, newChat, ...makeChatTurns(3, 17, 1200)], {
    type: 'model',
    chatKey: 'c:winReact',
    assistConfig: cfg,
    chatState: reactT2.nextChatState,
    modelCtx: modelCtxNoMax,
    chatObj: makeChatObj(17),
  });
  assert.equal(reactT3.telemetry.windowPinnedId, reactPin, 'Pin must stay locked while RisuAI trims behind it');
  const diffReact = core.computePrefixDiff(openAiMsgsToGeminiSegments(reactT2.messages), openAiMsgsToGeminiSegments(reactT3.messages), { format: 'gemini' });
  assert.equal(diffReact.prefixMatchPct, 100.0, 'Reactive quantized pin preserves 100.0% prefix across RisuAI front trims!');

  // 3) Rewind before reactPin (user deletes back to m_1..m_3) -> resets windowStartChatId cleanly!
  const reactRewind = core.applyImplicitCacheAssist([sys, newChat, ...makeChatTurns(1, 3, 1200)], {
    type: 'model',
    chatKey: 'c:winReact',
    assistConfig: cfg,
    chatState: reactT3.nextChatState,
    modelCtx: modelCtxNoMax,
    chatObj: makeChatObj(3),
  });
  assert.equal(reactRewind.nextChatState.windowStartChatId, null, 'Chat rewind must reset pinned windowStartChatId');
  assert.equal(reactRewind.messages.filter((m) => m.removable).length, 3);
});

// T68. 4대 모듈 풀스택 동시 작동 + 원본 배열 불변성 검증
test('T68: All 4 modules combined achieve >95% benign tail_edit prefix retention with zero input mutation', () => {
  const cfg = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: true, tailRelocation: true, quantizedWindow: true, systemFreeze: true },
  };
  const modelCtx = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const loreDyn = { comment: '마법 진법', alwaysActive: false, mode: 'normal', content: '[마법 진법] 3중 원형진은 마력 소모를 절반으로 줄인다.' };
  const staticBody = '고정 세계관 지침입니다. '.repeat(200);

  const msgsT1 = [
    { role: 'system', content: `${staticBody}\nCurrent Time: 10:00\n\n[마법 진법] 3중 원형진은 마력 소모를 절반으로 줄인다.\n\n<Past Events Summary>\n기억 1\n</Past Events Summary>` },
    { role: 'system', memo: 'NewChat', content: '[Start]' },
    { role: 'user', memo: 'u1', removable: true, content: '진법을 펼쳐.' },
    { role: 'system', content: '[Depth 1 규칙] 3문단으로 써라.' },
    { role: 'assistant', memo: 'a1', removable: true, content: '진법을 전개했습니다.' },
    { role: 'user', memo: 'u2', removable: true, content: '다음 단계는?' },
  ];
  const origSnapshot = JSON.stringify(msgsT1);

  const r1 = core.applyImplicitCacheAssist(msgsT1, {
    type: 'model',
    chatKey: 'c:all4',
    assistConfig: cfg,
    chatState: core.createEmptyChatAssistState(),
    modelCtx,
    lorebookEntries: [loreDyn],
  });
  assert.equal(JSON.stringify(msgsT1), origSnapshot, 'Input messages array & objects MUST NEVER be mutated in place');

  // Turn 2: Lore deactivates + LTM changes + clock ticks 10:00->10:05 + Depth shifts!
  const msgsT2 = [
    { role: 'system', content: `${staticBody}\nCurrent Time: 10:05\n\n<Past Events Summary>\n기억 1 + 기억 2\n</Past Events Summary>` },
    { role: 'system', memo: 'NewChat', content: '[Start]' },
    { role: 'user', memo: 'u1', removable: true, content: '진법을 펼쳐.' },
    { role: 'assistant', memo: 'a1', removable: true, content: '진법을 전개했습니다.' },
    { role: 'user', memo: 'u2', removable: true, content: '다음 단계는?' },
    { role: 'system', content: '[Depth 1 규칙] 3문단으로 써라.' },
    { role: 'assistant', memo: 'a2', removable: true, content: '마력을 주입합니다.' },
    { role: 'user', memo: 'u3', removable: true, content: '완료됐어?' },
  ];
  const r2 = core.applyImplicitCacheAssist(msgsT2, {
    type: 'model',
    chatKey: 'c:all4',
    assistConfig: cfg,
    chatState: r1.nextChatState,
    modelCtx,
    lorebookEntries: [loreDyn],
  });

  const segs1 = openAiMsgsToGeminiSegments(r1.messages);
  const segs2 = openAiMsgsToGeminiSegments(r2.messages);
  const diff = core.computePrefixDiff(segs1, segs2, { format: 'gemini' });
  assert.equal(diff.causeCode, 'tail_edit', 'Combined 4-module turn transition must degrade at most to benign tail_edit');
  assert.equal(diff.firstDiff.segIndex, segs1.length - 1, 'EVERY segment before DynamicTail must be 100% byte-identical!');
  assert.ok(diff.prefixMatchPct >= 90, `Expected >=90% prefix match on realistic prompt (got ${diff.prefixMatchPct}%)`);
  assert.equal(r1.messages[0].content, r2.messages[0].content, 'Token-0 systemInstruction must be 100% byte-identical');
});

// T69. 충돌 플러그인 자동 패스스루 (루쨩 · TokenSaver · Explicit Cache · 보조 호출) + 최상위 try/catch 무변조 안전망
test('T69: Auto-passthrough for Lu-chan, TokenSaver, Explicit Cache, aux calls, re-entry, and fail-safe try/catch', () => {
  const cfg = { ...core.createDefaultAssistConfig(), enabled: true };
  const gemCtx = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };

  // 1) type !== 'model'
  const mSimple = [{ role: 'system', content: 'S' }, { role: 'user', content: 'hi' }];
  const rNonModel = core.applyImplicitCacheAssist(mSimple, { type: 'translate', chatKey: 'c', assistConfig: cfg, modelCtx: gemCtx });
  assert.equal(rNonModel.modified, false);
  assert.equal(rNonModel.telemetry.reason, 'non_model_type');
  assert.equal(rNonModel.messages, mSimple);

  // 2) Lu-chan markers
  const mLuchan = [
    { role: 'system', content: 'Base\n<!-- luchan:cast:v1 -->\nCast\n<!-- /luchan:cast -->' },
    { role: 'user', memo: 'u1', content: 'hi' },
    { role: 'user', memo: 'luchan_tail', content: '[Turn Directive]' },
  ];
  const rLuchan = core.applyImplicitCacheAssist(mLuchan, { type: 'model', chatKey: 'c', assistConfig: cfg, modelCtx: gemCtx });
  assert.equal(rLuchan.modified, false);
  assert.equal(rLuchan.telemetry.reason, 'conflict_luchan');

  // 3) TokenSaver append-layout & PDF
  const mTs = [
    { role: 'system', content: 'Base' },
    { role: 'user', content: '<turn_reference id="1">\n<lore ref="1-1">abc</lore>\n</turn_reference>\nHello' },
  ];
  const rTs = core.applyImplicitCacheAssist(mTs, { type: 'model', chatKey: 'c', assistConfig: cfg, modelCtx: gemCtx });
  assert.equal(rTs.modified, false);
  assert.equal(rTs.telemetry.reason, 'conflict_tokensaver');

  const mTsPdf = [{ role: 'user', content: 'x', __tokensaverPdf: { id: 'pdf-1' } }];
  assert.equal(core.detectAssistConflict(mTsPdf, { type: 'model' }).reason, 'conflict_tokensaver');

  // 4) Explicit Cache active
  const rExp = core.applyImplicitCacheAssist(mSimple, {
    type: 'model',
    chatKey: 'c',
    assistConfig: cfg,
    modelCtx: { ...gemCtx, hasActiveExplicitCache: true },
  });
  assert.equal(rExp.modified, false);
  assert.equal(rExp.telemetry.reason, 'explicit_cache_active');

  // 5) Aux plugin prompt sent with type:'model'
  const mAux = [
    { role: 'system', content: 'You are a neutral discourse turn-taking router for a multi-character chat.' },
    { role: 'user', content: 'Candidates: 1: A, 2: B' },
  ];
  assert.equal(core.detectAssistConflict(mAux, { type: 'model' }).reason, 'aux_plugin_prompt');

  // 6) Already assisted re-entry
  const mRe = [{ role: 'user', memo: 'anchan_assist_tail', content: '[An-chan Context Reference]' }];
  assert.equal(core.detectAssistConflict(mRe, { type: 'model' }).reason, 'already_assisted');

  // 7) Fail-safe try/catch on hostile throwing input object
  const hostileChatObj = {
    get message() {
      throw new Error('boom hostile getter');
    },
  };
  const rErr = core.applyImplicitCacheAssist(mSimple, {
    type: 'model',
    chatKey: 'c',
    assistConfig: cfg,
    modelCtx: gemCtx,
    chatObj: hostileChatObj,
  });
  assert.equal(rErr.modified, false);
  assert.equal(rErr.messages, mSimple, 'Exception must return exact untouched original messages reference');
  assert.equal(rErr.telemetry.status, 'error');
  assert.equal(rErr.telemetry.reason, 'exception_passthrough');
});

// T70. 모델 적용 범위 (Gemini만 / 모든 모델) & 방별 오버라이드 (inherit / force_on / force_off) + 무권한 모델 감지
test('T70: Model scope (gemini/all), room overrides (force_on/force_off), and zero-db model resolution', () => {
  const store = core.createSessionStore();
  // Empty store + chatObj generationInfo.model -> detects gemini without db permission
  const ctxGen = core.resolveAssistModelContext(store, 'roomA', {
    message: [{ role: 'char', data: 'hi', generationInfo: { model: 'gemini-3.8-flash', maxContext: 64000 } }],
  });
  assert.equal(ctxGen.confidence, 'known_gemini');
  assert.equal(ctxGen.detectedMaxContext, 64000);
  assert.equal(ctxGen.source, 'generation_info');

  // Claude in chat history -> skipped when scope='gemini', active when scope='all' or room force_on
  store.mainHistory.push({
    chatKey: 'roomClaude',
    isLikelyMain: true,
    isError: false,
    format: 'anthropic',
    model: 'claude-sonnet-4-6',
    hasExplicitCache: false,
  });
  const ctxClaude = core.resolveAssistModelContext(store, 'roomClaude', { message: [] });
  assert.equal(ctxClaude.confidence, 'known_non_gemini');

  const cfgGem = { ...core.createDefaultAssistConfig(), enabled: true, modelScope: 'gemini' };
  assert.equal(core.evaluateAssistEligibility(cfgGem, 'roomClaude', ctxClaude).active, false);
  assert.equal(core.evaluateAssistEligibility(cfgGem, 'roomClaude', ctxClaude).reason, 'non_gemini_skipped');

  const cfgAll = { ...cfgGem, modelScope: 'all' };
  assert.equal(core.evaluateAssistEligibility(cfgAll, 'roomClaude', ctxClaude).active, true);

  const cfgForceOn = { ...cfgGem, roomOverrides: { roomClaude: { mode: 'force_on', label: 'Claude', ts: 1 } } };
  assert.equal(core.evaluateAssistEligibility(cfgForceOn, 'roomClaude', ctxClaude).active, true);

  const cfgForceOff = { ...cfgGem, roomOverrides: { roomA: { mode: 'force_off', label: 'Gem', ts: 1 } } };
  assert.equal(core.evaluateAssistEligibility(cfgForceOff, 'roomA', ctxGen).active, false);
  assert.equal(core.evaluateAssistEligibility(cfgForceOff, 'roomA', ctxGen).reason, 'room_force_off');

  // Unknown model waits cleanly when scope='gemini'
  const ctxUnknown = core.resolveAssistModelContext(core.createSessionStore(), 'freshRoom', { message: [] });
  assert.equal(ctxUnknown.confidence, 'unknown');
  assert.equal(core.evaluateAssistEligibility(cfgGem, 'freshRoom', ctxUnknown).active, false);
  assert.equal(core.evaluateAssistEligibility(cfgGem, 'freshRoom', ctxUnknown).reason, 'model_unknown_wait');
});

// T71. VM 런타임 옵트인 수명주기: 기본 부팅 replacer 0회 · withSafePermissionPrompt 시퀀스 · 실시간 beforeRequest · OFF 해제 · 재부팅 복원 · unload 정리
await asyncTest('T71: VM opt-in lifecycle (0 replacer calls on default boot, withSafePermissionPrompt order, live beforeRequest, toggle OFF, reload restore, unload cleanup)', async () => {
  const gemChat = {
    id: 'room1',
    note: '',
    message: [
      { role: 'user', chatId: 'u1', data: '안녕' },
      { role: 'char', chatId: 'a1', data: '반가워', generationInfo: { model: 'gemini-4-carbon', maxContext: 64000 } },
    ],
  };
  const h = createMockRuntimeHarness({ chatObj: gemChat });
  await h.bootSettle();

  // 1) Default boot (opt-in OFF) -> ZERO replacer permission calls, ZERO addRisuReplacer calls, ZERO getDatabase calls!
  assert.equal(h.permRequests.length, 0, 'Default boot must NEVER request replacer permission');
  assert.equal(h.replacerEvents.length, 0, 'Default boot must NEVER register addRisuReplacer');
  assert.equal(h.getDbCallCount(), 0, 'Must NEVER call getDatabase()');

  // 2) Open dashboard -> switch to [캐시 보정] tab -> toggle #ag-assist-enabled ON
  await h.openDashboard();
  const assistTab = h.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'assist');
  assert.ok(assistTab, '캐시 보정 tab must exist');
  await assistTab.dispatch('click');
  await h.flushMicrotasks();

  h.containerEvents.length = 0;
  const masterCb = h.mockDocument.getElementById('ag-assist-enabled');
  assert.ok(masterCb);
  await masterCb.dispatch('change', { checked: true });
  await h.flushMicrotasks();

  // Verify withSafePermissionPrompt sequence: hide -> perm:replacer -> addReplacer:beforeRequest -> show:fullscreen!
  assert.deepEqual(
    h.containerEvents.slice(0, 4),
    ['hide', 'perm:replacer', 'addReplacer:beforeRequest', 'show:fullscreen'],
    `Permission prompt must wrap with hide/showContainer (got ${JSON.stringify(h.containerEvents)})`
  );
  assert.equal(h.getActiveReplacerCount(), 1);

  // 3) Live beforeRequest invocation relocates supaMemory to role:'user' tail!
  const outMsgs = await h.runBeforeRequest(
    [
      { role: 'system', content: 'Static System Prompt' },
      { role: 'system', memo: 'supaMemory', content: 'Dynamic LTM Block v1' },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
      { role: 'user', memo: 'u1', removable: true, content: '안녕' },
    ],
    'model'
  );
  assert.equal(outMsgs.some((m) => m.memo === 'supaMemory'), false);
  assert.equal(outMsgs[outMsgs.length - 1].role, 'user');
  assert.equal(outMsgs[outMsgs.length - 1].memo, 'anchan_assist_tail');
  assert.ok(outMsgs[outMsgs.length - 1].content.includes('Dynamic LTM Block v1'));
  assert.equal(h.getDbCallCount(), 0, 'beforeRequest must still NEVER call getDatabase()');

  // Saved pluginStorage snapshot for reload test
  const persistedRaw = h.pluginStorageMap.get('anchan_cache_guard_assist_v1');
  assert.ok(persistedRaw && JSON.parse(persistedRaw).config.enabled === true);

  // 4) Toggle master OFF -> removes beforeRequest replacer!
  await h.mockDocument.getElementById('ag-assist-enabled').dispatch('change', { checked: false });
  await h.flushMicrotasks();
  assert.equal(h.getActiveReplacerCount(), 0, 'Turning OFF must unregister beforeRequest replacer');
  await h.triggerUnload();

  // 5) Reload with saved enabled:true -> auto-registers on boot & unregisters cleanly on unload!
  const hReload = createMockRuntimeHarness({
    chatObj: gemChat,
    initialPluginStorage: { anchan_cache_guard_assist_v1: persistedRaw },
  });
  await hReload.bootSettle();
  assert.equal(hReload.getActiveReplacerCount(), 1, 'Persisted enabled:true must restore beforeRequest on reload');
  await hReload.triggerUnload();
  assert.equal(hReload.getActiveReplacerCount(), 0, 'onUnload must cleanly unregister beforeRequest replacer');
});

// T72. replacer 권한 거부 복구 & 손상된 pluginStorage 덮어쓰기 차단 + 복구 버튼 검증
await asyncTest('T72: replacer permission denial recovery + corrupt pluginStorage non-destructive guard & explicit reset', async () => {
  // Part 1: Permission denied -> reverts master toggle to OFF, shows denied banner, restores modal
  const hDenied = createMockRuntimeHarness({ denyReplacerPermission: true });
  await hDenied.bootSettle();
  await hDenied.openDashboard();
  const assistTab = hDenied.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'assist');
  await assistTab.dispatch('click');
  await hDenied.flushMicrotasks();

  hDenied.containerEvents.length = 0;
  await hDenied.mockDocument.getElementById('ag-assist-enabled').dispatch('change', { checked: true });
  await hDenied.flushMicrotasks();
  assert.equal(hDenied.getActiveReplacerCount(), 0);
  assert.equal(hDenied.mockDocument.getElementById('ag-assist-enabled').checked, false, 'Denied permission must revert master toggle to OFF');
  assert.ok(hDenied.mockDocument.body.innerHTML.includes('replacer 권한이 거부되어'), 'Must render replacer denied notice');
  assert.ok(hDenied.containerEvents.includes('show:fullscreen'), 'Modal must be restored in finally after denial');
  await hDenied.triggerUnload();

  // Part 2: Corrupt JSON in pluginStorage -> blocks destructive overwrite until explicit reset
  const corruptVal = '{broken_assist_json_do_not_wipe';
  const hCorrupt = createMockRuntimeHarness({
    initialPluginStorage: { anchan_cache_guard_assist_v1: corruptVal },
  });
  await hCorrupt.bootSettle();
  assert.equal(hCorrupt.getActiveReplacerCount(), 0);
  await hCorrupt.openDashboard();
  const tabC = hCorrupt.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'assist');
  await tabC.dispatch('click');
  await hCorrupt.flushMicrotasks();
  assert.ok(hCorrupt.mockDocument.body.innerHTML.includes('보정 저장소 보호 모드'));

  // Attempting to enable while corrupt must NOT overwrite the corrupt raw string!
  await hCorrupt.mockDocument.getElementById('ag-assist-enabled').dispatch('change', { checked: true });
  await hCorrupt.flushMicrotasks();
  assert.equal(hCorrupt.pluginStorageMap.get('anchan_cache_guard_assist_v1'), corruptVal, 'Corrupt storage MUST NOT be overwritten automatically');

  // Explicit user click on #ag-assist-reset-corrupt-storage unlocks & resets cleanly
  await hCorrupt.mockDocument.getElementById('ag-assist-reset-corrupt-storage').dispatch('click');
  await hCorrupt.flushMicrotasks();
  assert.equal(JSON.parse(hCorrupt.pluginStorageMap.get('anchan_cache_guard_assist_v1')).config.enabled, false);
  assert.equal(hCorrupt.mockDocument.body.innerHTML.includes('보정 저장소 보호 모드'), false);
  await hCorrupt.triggerUnload();
});

// T73. 진단 원인 카드 -> 대응 보정 토글 원클릭 연동 · 방별 오버라이드 UI · 안전 Export 보정 상태 포함 검증
await asyncTest('T73: Diagnostic cause card CTA links to matching toggle + room override UI + safe export assist summary', async () => {
  const t0 = 1765000000000;
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent';
  const depthNote = '[DEPTH_NOTE] 항상 3문단으로 응답하라.';
  const longReply = '아주 길고 생생한 대화 내용입니다. '.repeat(90);
  const b1 = JSON.stringify({
    systemInstruction: { parts: [{ text: 'STATIC_SYS_' + 'S'.repeat(400) }] },
    contents: [
      { role: 'user', parts: [{ text: 'turn 1' }] },
      { role: 'user', parts: [{ text: depthNote }] },
      { role: 'model', parts: [{ text: longReply }] },
      { role: 'user', parts: [{ text: 'turn 2 ' + 'U'.repeat(400) }] },
    ],
  });
  const b2 = JSON.stringify({
    systemInstruction: { parts: [{ text: 'STATIC_SYS_' + 'S'.repeat(400) }] },
    contents: [
      { role: 'user', parts: [{ text: 'turn 1' }] },
      { role: 'model', parts: [{ text: longReply }] },
      { role: 'user', parts: [{ text: 'turn 2 ' + 'U'.repeat(400) }] },
      { role: 'user', parts: [{ text: depthNote }] },
      { role: 'model', parts: [{ text: 'reply 2' }] },
      { role: 'user', parts: [{ text: 'turn 3' }] },
    ],
  });
  const resOk = JSON.stringify({ usageMetadata: { promptTokenCount: 15000, cachedContentTokenCount: 2000, candidatesTokenCount: 100 } });

  const h = createMockRuntimeHarness({
    startNow: t0 + 10000,
    fetchLogs: [
      { url, status: 200, timestamp: t0 + 5000, body: b2, response: resOk },
      { url, status: 200, timestamp: t0, body: b1, response: resOk },
    ],
  });
  await h.bootSettle();
  await h.openDashboard();
  await h.flushMicrotasks(120);

  // Warning auto-expanded latest depth_shifted entry -> must show .ag-fix-card & .ag-diag-enable-assist-btn for tailRelocation!
  const enableBtn = h.mockDocument.querySelectorAll('.ag-diag-enable-assist-btn')[0];
  assert.ok(enableBtn, 'depth_shifted diagnostic card must render 1-click enable CTA button');
  assert.equal(enableBtn.getAttribute('data-module'), 'tailRelocation');

  // Click 1-click CTA -> enables master + tailRelocation, switches to assist tab with focused card!
  await enableBtn.dispatch('click');
  await h.flushMicrotasks();
  assert.equal(h.getActiveReplacerCount(), 1, '1-click CTA must activate beforeRequest replacer');
  assert.ok(h.mockDocument.body.innerHTML.includes('ag-assist-card focused'), 'Matching module card must be highlighted');

  // Also test dynamic_macro -> experimental jump button (.ag-diag-jump-assist-btn) does NOT auto-enable experimental systemFreeze!
  const b3 = JSON.stringify({
    systemInstruction: { parts: [{ text: 'STATIC_SYS_19:45_' + 'S'.repeat(400) }] },
    contents: [
      { role: 'user', parts: [{ text: 'turn 1' }] },
      { role: 'model', parts: [{ text: longReply }] },
      { role: 'user', parts: [{ text: 'turn 2 ' + 'U'.repeat(400) }] },
      { role: 'user', parts: [{ text: depthNote }] },
      { role: 'model', parts: [{ text: 'reply 2' }] },
      { role: 'user', parts: [{ text: 'turn 3' }] },
      { role: 'model', parts: [{ text: 'reply 3' }] },
      { role: 'user', parts: [{ text: 'turn 4' }] },
    ],
  });
  h.setFetchLogs([
    { url, status: 200, timestamp: t0 + 9000, body: b3, response: resOk },
    { url, status: 200, timestamp: t0 + 5000, body: b2, response: resOk },
    { url, status: 200, timestamp: t0, body: b1, response: resOk },
  ]);
  await h.openDashboard();
  await h.flushMicrotasks(120);
  const jumpBtn = h.mockDocument.querySelectorAll('.ag-diag-jump-assist-btn')[0];
  assert.ok(jumpBtn, 'dynamic_macro/system_changed must render experimental jump button');
  assert.equal(jumpBtn.getAttribute('data-module'), 'systemFreeze');
  await jumpBtn.dispatch('click');
  await h.flushMicrotasks();
  assert.equal(h.mockDocument.getElementById('ag-assist-mod-sysfreeze').checked, false, 'Jumping to experimental systemFreeze must NOT auto-enable it without user opt-in');
  assert.ok(h.mockDocument.body.innerHTML.includes('ag-assist-card focused'));

  // Set room override -> force_off -> chip appears -> remove chip
  await h.mockDocument.getElementById('ag-assist-room-override').dispatch('change', { value: 'force_off' });
  await h.flushMicrotasks();
  assert.ok(h.mockDocument.body.innerHTML.includes('[OFF]'), 'Room override chip must render');
  const rmBtn = h.mockDocument.querySelectorAll('.ag-assist-remove-room-override-btn')[0];
  assert.ok(rmBtn);
  await rmBtn.dispatch('click');
  await h.flushMicrotasks();
  assert.equal(h.mockDocument.querySelectorAll('.ag-assist-remove-room-override-btn').length, 0);

  // Room reset button clears room state
  await h.mockDocument.getElementById('ag-assist-reset-room').dispatch('click');
  await h.flushMicrotasks();

  // Verify safe diagnostic & AI consult exports include assistSummary ONLY when passed
  const stMock = core.evaluateGuardStatus([], { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: false }, 'c1');
  const repOff = core.buildSafeDiagnosticReport([], stMock, { cacheWarnStreak: 3, cacheWarnPct: 30 }, 'c1', null, {});
  const repOn = core.buildSafeDiagnosticReport([], stMock, { cacheWarnStreak: 3, cacheWarnPct: 30 }, 'c1', null, {
    assistSummary: 'ON (범위=gemini, 모듈=꼬리재배치)',
  });
  assert.equal(repOff.includes('캐시 보정(안쨩)'), false);
  assert.equal(repOn.includes('- 캐시 보정(안쨩): ON (범위=gemini, 모듈=꼬리재배치)'), true);

  await h.triggerUnload();
});

// T74. 엣지 케이스 경계 검증 (단일 Squash 보호 · 멀티모달 보존 · 수동 windowMaxTokens MIN_KEEP=4 · 긴 단일줄 델타 압축 · 모바일 flex-shrink:0)
test('T74: Edge cases (single-seg Squash safety, multimodal preservation, manual windowMaxTokens MIN_KEEP=4, long-line delta compression, mobile CSS flex-shrink:0)', () => {
  const cfgAll = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    windowMaxTokens: 8000,
    modules: { lorebookAnchor: true, tailRelocation: true, quantizedWindow: true, systemFreeze: true },
  };
  const gemCtx = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };

  // 1) Single-segment Squash prompt must NOT be frozen or corrupted!
  const squash1 = [{ role: 'user', content: 'SYSTEM + FULL CHAT TURN 1' }];
  const squash2 = [{ role: 'user', content: 'SYSTEM + FULL CHAT TURN 1\nAssistant: reply\nUser: turn 2' }];
  const rs1 = core.applyImplicitCacheAssist(squash1, { type: 'model', chatKey: 'c:sq', assistConfig: cfgAll, chatState: core.createEmptyChatAssistState(), modelCtx: gemCtx });
  const rs2 = core.applyImplicitCacheAssist(squash2, { type: 'model', chatKey: 'c:sq', assistConfig: cfgAll, chatState: rs1.nextChatState, modelCtx: gemCtx });
  assert.equal(rs1.modified, false);
  assert.equal(rs2.modified, false);
  assert.equal(rs2.messages[0].content, squash2[0].content);

  // 2) Multimodal message sitting inside chat is NEVER relocated/stripped by Module 2!
  const mmMsgs = [
    { role: 'system', content: 'Static sys' },
    { role: 'system', memo: 'NewChat', content: '[Start]' },
    { role: 'user', memo: 'u1', removable: true, content: 'turn 1' },
    { role: 'user', content: 'attached image note', multimodals: [{ type: 'image', base64: 'AAA' }] },
    { role: 'assistant', memo: 'a1', removable: true, content: 'nice pic' },
    { role: 'user', memo: 'u2', removable: true, content: 'turn 2' },
  ];
  const rMm = core.applyImplicitCacheAssist(mmMsgs, { type: 'model', chatKey: 'c:mm', assistConfig: cfgAll, chatState: core.createEmptyChatAssistState(), modelCtx: gemCtx });
  assert.ok(rMm.messages.some((m) => Array.isArray(m.multimodals) && m.multimodals.length === 1), 'Multimodal attachment message must be preserved in place');

  // 3) Manual windowMaxTokens smaller than system prompt still keeps MIN_KEEP_CHAT_MSGS = 4 chat turns!
  const hugeSys = { role: 'system', content: 'X'.repeat(40000) }; // > 8000 tok by itself!
  const chat6 = Array.from({ length: 6 }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    memo: `k_${i + 1}`,
    removable: true,
    content: `msg ${i + 1} ` + 'B'.repeat(400),
  }));
  const rFloor = core.applyImplicitCacheAssist([hugeSys, { role: 'system', memo: 'NewChat', content: '[Start]' }, ...chat6], {
    type: 'model',
    chatKey: 'c:floor',
    assistConfig: cfgAll,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gemCtx,
  });
  const keptChats = rFloor.messages.filter((m) => m.removable);
  assert.equal(keptChats.length, 4, 'MIN_KEEP_CHAT_MSGS floor must keep at least 4 recent chat messages');

  // 4) Single long paragraph line (>220 chars) with tiny clock edit compresses delta snippet cleanly!
  const longLine1 = 'A'.repeat(200) + ' Time=12:00 ' + 'B'.repeat(200);
  const longLine2 = 'A'.repeat(200) + ' Time=12:05 ' + 'B'.repeat(200);
  const delta = core.computeSystemDelta(longLine1, longLine2);
  assert.ok(delta.diffPct < 2, `Expected <2% diffPct on single long line clock change (got ${delta.diffPct}%)`);
  assert.equal(delta.changes.length, 1);
  assert.ok(delta.changes[0].newText.length < 120, 'Long paragraph delta must be compressed around changed span');
  assert.ok(delta.changes[0].newText.includes('Time=12:05'));

  // 5) CSS flex-shrink:0 regression check on .ag-tabs and .ag-header (prevents mobile 390px vertical tab squash)
  assert.ok(/\.ag-tabs\s*\{[^}]*flex-shrink:\s*0/.test(rawSource), '.ag-tabs must declare flex-shrink: 0');
  assert.ok(/\.ag-header\s*\{[^}]*flex-shrink:\s*0/.test(rawSource), '.ag-header must declare flex-shrink: 0');
  assert.ok(/\.ag-body\s*\{[^}]*min-height:\s*0/.test(rawSource), '.ag-body must declare min-height: 0');
});

// T75. 자가 오탐 차단 · 앞/뒤 CBS 고아 텍스트 차단 · seam 개행 보존 · CRLF 인라인 LTM 보존
test('T75: Self-monitor main preservation + leading/trailing CBS orphan guard + seam newline & CRLF LTM integrity', () => {
  const cfgAll = { ...core.createDefaultAssistConfig(), enabled: true, modules: { lorebookAnchor: true, tailRelocation: true, quantizedWindow: true, systemFreeze: true } };
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };

  // 1) Self-monitor must NOT misclassify An-chan's own relocated supaMemory tail as aux tail_command!
  const msgsSelf = [
    { role: 'system', content: 'You are Angela, a sharp-tongued maid. '.repeat(20) },
    { role: 'system', memo: 'supaMemory', content: 'Memory summary\nUser met Angela at the mansion.' },
    { role: 'system', memo: 'NewChat', content: '[Start]' },
    { role: 'user', memo: 'u1', removable: true, content: '안녕?' },
  ];
  const rSelf = core.applyImplicitCacheAssist(msgsSelf, {
    type: 'model',
    chatKey: 'c:self',
    assistConfig: cfgAll,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
  });
  const sysParts = [];
  const contents = [];
  for (const m of rSelf.messages) {
    if (m.role === 'system') sysParts.push({ text: m.content });
    else {
      const role = m.role === 'assistant' ? 'model' : 'user';
      if (contents.length > 0 && contents[contents.length - 1].role === role) contents[contents.length - 1].parts.push({ text: m.content });
      else contents.push({ role, parts: [{ text: m.content }] });
    }
  }
  const clsGem = core.classifyAndExtractRequest(
    JSON.stringify({ systemInstruction: { parts: sysParts }, contents }),
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent'
  );
  const clsOai = core.classifyAndExtractRequest(
    JSON.stringify({ model: 'gemini-4-carbon', messages: rSelf.messages.map(({ role, content }) => ({ role, content })) }),
    'https://proxy.test/v1/chat/completions'
  );
  assert.equal(clsGem.isLikelyMain, true, 'An-chan-assisted Gemini Turn 1 must stay Main');
  assert.equal(clsOai.isLikelyMain, true, 'An-chan-assisted OpenAI-proxy Turn 1 must stay Main');

  // 2) Leading CBS macro inline -> no orphan text when userName missing; clean exact extract when userName supplied; standalone CBS safe
  const lbUser = { comment: 'CBS Lead', alwaysActive: false, mode: 'normal', content: '{{user}}는 제국 마법사 길드의 3등급 마도사이며 야간 순찰을 담당한다.' };
  const msgsLead = [
    { role: 'system', content: '고정 시스템.\n\n주인님는 제국 마법사 길드의 3등급 마도사이며 야간 순찰을 담당한다.' },
    { role: 'system', memo: 'NewChat', content: '[Start]' },
    { role: 'user', memo: 'u1', removable: true, content: '안녕' },
  ];
  const rNoUser = core.applyImplicitCacheAssist(msgsLead, {
    type: 'model',
    chatKey: 'c:lead0',
    assistConfig: cfgAll,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
    lorebookEntries: [lbUser],
    charName: '안젤라',
  });
  assert.equal(rNoUser.messages[0].content, msgsLead[0].content, 'Must NOT strip partial leading-CBS inline lorebook leaving orphan text');

  const rWithUser = core.applyImplicitCacheAssist(msgsLead, {
    type: 'model',
    chatKey: 'c:lead1',
    assistConfig: cfgAll,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
    lorebookEntries: [lbUser],
    charName: '안젤라',
    userName: '주인님',
  });
  assert.equal(rWithUser.messages[0].content, '고정 시스템.');
  assert.ok(rWithUser.messages.some((m) => m.memo === 'anchan_assist_lore_before:u1' && m.content.includes('주인님는 제국 마법사')));

  // Mixed static paragraph + standaloneOnly CBS in secondary message must NOT swallow static paragraph
  const lbVar = { comment: 'Var Lead', alwaysActive: false, mode: 'normal', content: '{{getvar::rank}} 안젤라는 제국 기사단의 정예 검사이자 야간 순찰 대장이다.' };
  const rMixed = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Base Sys' },
      { role: 'system', content: '고정 정적 문단입니다.\n\n기사단장 안젤라는 제국 기사단의 정예 검사이자 야간 순찰 대장이다.' },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
      { role: 'user', memo: 'u1', removable: true, content: '안녕' },
    ],
    { type: 'model', chatKey: 'c:mix', assistConfig: cfgAll, chatState: core.createEmptyChatAssistState(), modelCtx: gem, lorebookEntries: [lbVar] }
  );
  assert.ok(rMixed.messages.some((m) => m.role === 'system' && m.content.includes('고정 정적 문단입니다.')), 'Mixed static paragraph must NOT be swallowed');

  // 3) removeSpansPreservingSeam preserves \n + \n\n section boundary to match Turn-2 deactivation byte-for-byte
  const tSeam = '상시 로어북 A\n동적 로어북 B\n\n다음 시스템 섹션';
  const idxB = tSeam.indexOf('동적 로어북 B');
  assert.equal(
    core.removeSpansPreservingSeam(tSeam, [{ start: idxB, end: idxB + '동적 로어북 B'.length }]),
    '상시 로어북 A\n\n다음 시스템 섹션'
  );

  // 4) Module 2 inline AC2 extraction with CRLF must keep following sections intact
  const cfgM2 = { ...core.createDefaultAssistConfig(), enabled: true, modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false } };
  const sysCrlf = 'Top Sys\r\n\r\n[Archive Center: records of earlier turns | T1-T5]\r\n- Event 1\r\n\r\n# Important Character Rules\r\nNever break character.';
  const rCrlf = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: sysCrlf },
      { role: 'user', memo: 'u1', removable: true, content: 'hi' },
    ],
    { type: 'model', chatKey: 'c:crlf', assistConfig: cfgM2, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  assert.equal(rCrlf.messages[0].content, 'Top Sys\r\n\r\n# Important Character Rules\r\nNever break character.');
});

// T76. M2 Author's Note CBS·정적 Jailbreak 비납치 · @@depth 0 동적 로어북 승격/재배치 · M1 secondaryPre 교집합 수렴 · cachePoint 승계
test('T76: M2 Author Note CBS & post-system ordinal stability + depth-0 lore + M1 baseline convergence + cachePoint preservation', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfgM2 = { ...core.createDefaultAssistConfig(), enabled: true, modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false } };

  // 1) Author Note add/remove must NOT hijack static Jailbreak on Turn 3
  const t1 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Base' },
      { role: 'user', memo: 'u1', removable: true, content: 'hi' },
      { role: 'system', content: 'STATIC JAILBREAK INSTRUCTION' },
    ],
    { type: 'model', chatKey: 'c:ord', assistConfig: cfgM2, chatState: core.createEmptyChatAssistState(), modelCtx: gem, chatObj: { note: '' } }
  );
  const t2 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Base' },
      { role: 'user', memo: 'u1', removable: true, content: 'hi' },
      { role: 'system', content: "[Author's Note: 안젤라는 지금 화가 나 있다.]" },
      { role: 'system', content: 'STATIC JAILBREAK INSTRUCTION' },
    ],
    { type: 'model', chatKey: 'c:ord', assistConfig: cfgM2, chatState: t1.nextChatState, modelCtx: gem, chatObj: { note: '{{char}}는 지금 화가 나 있다.' }, charName: '안젤라' }
  );
  assert.equal(t2.messages.some((m) => m.role === 'user' && m.memo === 'anchan_assist_tail' && m.content.includes('화가 나 있다')), true);
  const t3 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Base' },
      { role: 'user', memo: 'u1', removable: true, content: 'hi' },
      { role: 'system', content: 'STATIC JAILBREAK INSTRUCTION' },
    ],
    { type: 'model', chatKey: 'c:ord', assistConfig: cfgM2, chatState: t2.nextChatState, modelCtx: gem, chatObj: { note: '' } }
  );
  assert.equal(t3.messages.some((m) => m.memo === 'anchan_assist_tail' && m.content.includes('STATIC JAILBREAK')), false);

  // 2) @@depth 0 dynamic lorebook in post-chat system -> promoted by M1 (or relocated by M2 when M1 OFF)
  const lb0 = { comment: 'Depth0 Lore', alwaysActive: false, mode: 'normal', content: '@@depth 0\n[긴급 퀘스트] 지금 당장 지하실로 내려가야 한다.' };
  const msgs0 = [
    { role: 'system', content: 'Base Sys' },
    { role: 'system', memo: 'NewChat', content: '[Start]' },
    { role: 'user', memo: 'u1', removable: true, content: '지하실?' },
    { role: 'system', content: '[긴급 퀘스트] 지금 당장 지하실로 내려가야 한다.' },
  ];
  const cfgM12 = { ...core.createDefaultAssistConfig(), enabled: true, modules: { lorebookAnchor: true, tailRelocation: true, quantizedWindow: false, systemFreeze: false } };
  const r12 = core.applyImplicitCacheAssist(msgs0, { type: 'model', chatKey: 'c:d0', assistConfig: cfgM12, chatState: core.createEmptyChatAssistState(), modelCtx: gem, lorebookEntries: [lb0] });
  assert.equal(r12.messages.some((m) => m.role === 'system' && m.content.includes('[긴급 퀘스트]')), false);
  assert.equal(r12.messages.some((m) => m.role === 'user' && m.memo === 'anchan_assist_lore_before:u1'), true);
  const r2Only = core.applyImplicitCacheAssist(msgs0, { type: 'model', chatKey: 'c:d0b', assistConfig: cfgM2, chatState: core.createEmptyChatAssistState(), modelCtx: gem, lorebookEntries: [lb0] });
  assert.equal(r2Only.messages.some((m) => m.role === 'user' && m.memo === 'anchan_assist_tail' && m.content.includes('[긴급 퀘스트]')), true);

  // 3) M1 secondaryPre baseline converges after Turn-1 dynamic block deactivates, plus cachePoint propagates backward!
  const cfgM1 = { ...core.createDefaultAssistConfig(), enabled: true, modules: { lorebookAnchor: true, tailRelocation: false, quantizedWindow: false, systemFreeze: false } };
  const b1 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Main Sys' },
      { role: 'system', content: 'Static Secondary Block AAAAA' },
      { role: 'system', content: 'Dynamic Module Lore XXXXX Active Turn 1' },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
      { role: 'user', memo: 'u1', removable: true, content: 't1' },
    ],
    { type: 'model', chatKey: 'c:sec', assistConfig: cfgM1, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  const b2 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Main Sys' },
      { role: 'system', content: 'Static Secondary Block AAAAA' },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
      { role: 'user', memo: 'u1', removable: true, content: 't1' },
      { role: 'assistant', memo: 'a1', removable: true, content: 'r1' },
      { role: 'user', memo: 'u2', removable: true, content: 't2' },
    ],
    { type: 'model', chatKey: 'c:sec', assistConfig: cfgM1, chatState: b1.nextChatState, modelCtx: gem }
  );
  const b3 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Main Sys' },
      { role: 'system', content: 'Static Secondary Block AAAAA' },
      { role: 'system', content: 'New Dynamic Module Lore ZZZZZ Active Turn 3', cachePoint: true },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
      { role: 'user', memo: 'u1', removable: true, content: 't1' },
      { role: 'assistant', memo: 'a1', removable: true, content: 'r1' },
      { role: 'user', memo: 'u2', removable: true, content: 't2' },
      { role: 'assistant', memo: 'a2', removable: true, content: 'r2' },
      { role: 'user', memo: 'u3', removable: true, content: 't3' },
    ],
    { type: 'model', chatKey: 'c:sec', assistConfig: cfgM1, chatState: b2.nextChatState, modelCtx: gem }
  );
  assert.equal(b3.telemetry.promotedLoreCount, 1, 'New secondary dynamic lore must promote after Turn-1 block deactivated');
  assert.equal(b3.messages[1].cachePoint, true, 'cachePoint on stripped standalone pre block must propagate to previous surviving pre block');
});

// T77. M3 24건 초과 재기준선 · 빈 줄 frozen_whitespace · 멀티파트 배열 보존 · UTF-8 바이트 캡 · 언더스코어 모델 ID 분류
test('T77: M3 >24-change safe rebaseline, blank-line freeze, multipart preservation, UTF-8 byte cap, and underscore model IDs', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfgM3 = { ...core.createDefaultAssistConfig(), enabled: true, systemFreezeMaxDiffPct: 15, modules: { lorebookAnchor: false, tailRelocation: false, quantizedWindow: false, systemFreeze: true } };
  const pad = 'Static lore body paragraph. '.repeat(200);

  // >24 changes must rebaseline instead of silently dropping #25..#30
  const l1 = Array.from({ length: 30 }, (_, i) => `Var${i}: 1`).join('\n');
  const l2 = Array.from({ length: 30 }, (_, i) => `Var${i}: 2`).join('\n');
  const r1 = core.applyImplicitCacheAssist([{ role: 'system', content: `${pad}\n${l1}` }, { role: 'user', memo: 'u1', removable: true, content: 'hi' }], { type: 'model', chatKey: 'c:m3', assistConfig: cfgM3, chatState: core.createEmptyChatAssistState(), modelCtx: gem });
  const r2 = core.applyImplicitCacheAssist([{ role: 'system', content: `${pad}\n${l2}` }, { role: 'user', memo: 'u1', removable: true, content: 'hi' }], { type: 'model', chatKey: 'c:m3', assistConfig: cfgM3, chatState: r1.nextChatState, modelCtx: gem });
  assert.equal(r2.telemetry.systemFreezeStatus, 'rebaselined_major_change');
  assert.ok(r2.messages[0].content.includes('Var29: 2'));

  // Blank-line-only diff stays frozen_whitespace
  const rb1 = core.applyImplicitCacheAssist([{ role: 'system', content: `${pad}\nA\nB` }, { role: 'user', memo: 'u1', removable: true, content: 'hi' }], { type: 'model', chatKey: 'c:ws', assistConfig: cfgM3, chatState: core.createEmptyChatAssistState(), modelCtx: gem });
  const rb2 = core.applyImplicitCacheAssist([{ role: 'system', content: `${pad}\nA\n\nB` }, { role: 'user', memo: 'u1', removable: true, content: 'hi' }], { type: 'model', chatKey: 'c:ws', assistConfig: cfgM3, chatState: rb1.nextChatState, modelCtx: gem });
  assert.equal(rb2.telemetry.systemFreezeStatus, 'frozen_whitespace');
  assert.equal(rb2.messages[0].content, `${pad}\nA\nB`);

  // Multipart array system prompt is never overwritten with plain string
  const rm1 = core.applyImplicitCacheAssist([{ role: 'system', content: [{ type: 'text', text: `${pad}\nTime: 1` }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } }] }, { role: 'user', memo: 'u1', removable: true, content: 'hi' }], { type: 'model', chatKey: 'c:mp', assistConfig: cfgM3, chatState: core.createEmptyChatAssistState(), modelCtx: gem });
  const rm2 = core.applyImplicitCacheAssist([{ role: 'system', content: [{ type: 'text', text: `${pad}\nTime: 2` }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } }] }, { role: 'user', memo: 'u1', removable: true, content: 'hi' }], { type: 'model', chatKey: 'c:mp', assistConfig: cfgM3, chatState: rm1.nextChatState, modelCtx: gem });
  assert.equal(Array.isArray(rm2.messages[0].content), true);

  // UTF-8 byte budget enforced for Korean text (3 bytes/char)
  const bigKr = new Map([['k1', { updatedAt: 1, loreLedger: [{ anchorId: 'u1', position: 'before', key: 'k', label: '한글', hash: 'h', text: '가'.repeat(18000) }] }]]);
  const trimmed = core.trimAssistStateMapForStorage(bigKr, 20000);
  assert.ok(Buffer.byteLength(JSON.stringify(trimmed), 'utf8') <= 20000);

  // RisuAI underscore internal model IDs
  for (const id of ['google_gemini_2_5_pro', 'vertex_gemini_3_pro', 'gemini_4_carbon']) {
    assert.equal(core.classifyModelFamilyForAssist(id, 'unknown').confidence, 'known_gemini');
  }
  assert.equal(core.classifyModelFamilyForAssist('claude_3_7_sonnet', 'unknown').confidence, 'known_non_gemini');
});

// T78. M4 장편(>40턴) 반응형 오버플로 · 수동 삭제 오인 차단 · 핀 클램프 동기화 · M1 로어 토큰 예산 반영
test('T78: M4 >40-msg reactive overflow, manual-delete immunity, pin clamp sync, and M1 lore token accounting', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfgM4 = { ...core.createDefaultAssistConfig(), enabled: true, modules: { lorebookAnchor: false, tailRelocation: false, quantizedWindow: true, systemFreeze: false } };
  const mk = (a, b, pad = 400) =>
    Array.from({ length: b - a + 1 }, (_, k) => ({
      role: (a + k) % 2 ? 'user' : 'assistant',
      memo: `m_${a + k}`,
      removable: true,
      content: `Turn ${a + k} ${'X'.repeat(pad)}`,
    }));

  // 1) >40-msg chat reactive overflow works
  const r1 = core.applyImplicitCacheAssist([{ role: 'system', content: 'S' }, ...mk(1, 50)], { type: 'model', chatKey: 'c:long', assistConfig: cfgM4, chatState: core.createEmptyChatAssistState(), modelCtx: gem });
  const r2 = core.applyImplicitCacheAssist([{ role: 'system', content: 'S' }, ...mk(2, 52)], { type: 'model', chatKey: 'c:long', assistConfig: cfgM4, chatState: r1.nextChatState, modelCtx: gem });
  assert.equal(r2.telemetry.windowChunkStepFired, true);
  assert.ok(r2.telemetry.windowPinnedId && r2.telemetry.windowPinnedId !== 'm_2');

  // 2) Manual deletion of first message in short chat does NOT trigger chunk trim or poison inferredCeilingTokens
  const d1 = core.applyImplicitCacheAssist([{ role: 'system', content: 'S' }, ...mk(1, 8, 10)], {
    type: 'model',
    chatKey: 'c:del',
    assistConfig: cfgM4,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
    chatObj: { message: Array.from({ length: 8 }, (_, k) => ({ chatId: `m_${k + 1}`, data: `Turn ${k + 1}` })) },
  });
  const d2 = core.applyImplicitCacheAssist([{ role: 'system', content: 'S' }, ...mk(2, 8, 10)], {
    type: 'model',
    chatKey: 'c:del',
    assistConfig: cfgM4,
    chatState: d1.nextChatState,
    modelCtx: gem,
    chatObj: { message: Array.from({ length: 7 }, (_, k) => ({ chatId: `m_${k + 2}`, data: `Turn ${k + 2}` })) },
  });
  assert.equal(d2.telemetry.windowChunkStepFired, false);
  assert.equal(d2.telemetry.windowTrimmedCount, 0);
  assert.equal(d2.nextChatState.inferredCeilingTokens, null);

  // 3) Clamped startPos synchronizes state.windowStartChatId
  const clampState = { ...core.createEmptyChatAssistState(), windowStartChatId: 'm_5' };
  const rClamp = core.applyImplicitCacheAssist([{ role: 'system', content: 'S' }, ...mk(1, 6, 10)], {
    type: 'model',
    chatKey: 'c:cl',
    assistConfig: cfgM4,
    chatState: clampState,
    modelCtx: gem,
  });
  assert.equal(rClamp.nextChatState.windowStartChatId, 'm_3', 'Clamped startPos=2 must update windowStartChatId to m_3');
});

// T79. VM 런타임: parseRisuChat Turn-1 감지 · 동일 인덱스 chat.id 교체 재동기화 · PocketRisu _placeholder · Lu-chan 리스 · 동시 토글 · 방 텔레메트리 격리 · 보호 모드 잠금
await asyncTest('T79: VM runtime (parseRisuChat Turn-1, chat.id swap, _placeholder, Lu-chan lease, toggle race, telemetry isolation, corrupt lock)', async () => {
  // 1) Brand-new session with parseRisuChat -> Turn-1 immediately resolves Gemini, userName, and maxContext!
  const h = createMockRuntimeHarness({
    chatObj: { id: 'roomA', note: '', message: [] },
    cbsVars: {
      user: '주인님',
      model: 'google_gemini_2_5_pro',
      'metadata::modelname': 'gemini-4-carbon',
      'metadata::modelformat': 'gemini',
      maxcontext: '32000',
    },
    lorebookEntries: [{ comment: '유저 칭호', alwaysActive: false, mode: 'normal', content: '{{user}}는 대저택의 주인이자 최상위 마도사이다.' }],
    delayNextPermCalls: 1,
  });
  await h.bootSettle();
  await h.openDashboard();
  const assistTab = h.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'assist');
  await assistTab.dispatch('click');
  await h.flushMicrotasks();

  // Rapid double-toggle while permission prompt is pending -> MUST register at most 1 replacer (0 zombie hooks)!
  const cb = h.mockDocument.getElementById('ag-assist-enabled');
  const p1 = cb.dispatch('change', { checked: true });
  const p2 = cb.dispatch('change', { checked: true });
  await h.flushMicrotasks(20);
  assert.equal(h.permGates.length, 1, 'Single-flight lock must deduplicate concurrent permission requests');
  h.permGates.shift()();
  await Promise.all([p1, p2]);
  await h.flushMicrotasks(40);
  assert.equal(h.getActiveReplacerCount(), 1, 'Concurrent enable must never register duplicate replacers');

  // Turn-1 beforeRequest works immediately (no model_unknown_wait) AND resolves {{user}}!
  const outT1 = await h.runBeforeRequest(
    [
      { role: 'system', content: '고정 시스템.\n\n주인님는 대저택의 주인이자 최상위 마도사이다.' },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
      { role: 'user', memo: 'u1', removable: true, content: '안녕' },
    ],
    'model'
  );
  assert.equal(outT1[0].content, '고정 시스템.', 'parseRisuChat Turn-1 must immediately activate & resolve {{user}}');
  assert.ok(outT1.some((m) => m.memo === 'anchan_assist_lore_before:u1'));

  // 2) Same (0, 0) index but chat.id swapped (deleted/created new chat!) -> isolates state & telemetry cleanly!
  h.setActiveRoom(0, 0, 'char1', 'roomNEW');
  h.setChatObj({ id: 'roomNEW', note: '', message: [] });
  const outNew = await h.runBeforeRequest(
    [
      { role: 'system', content: '고정 시스템.' },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
      { role: 'user', memo: 'u1', removable: true, content: '새 방 첫 인사' },
    ],
    'model'
  );
  assert.equal(outNew.some((m) => m.memo === 'anchan_assist_lore_before:u1'), false, 'New chat at same (0,0) index must NOT inherit old room loreLedger!');

  // 3) PocketRisu _placeholder: true must not crash or contaminate chat state
  h.setChatObj({ _placeholder: true, id: 'roomNEW', message: [] });
  const outPh = await h.runBeforeRequest(
    [
      { role: 'system', content: '고정 시스템.' },
      { role: 'user', memo: 'u2', removable: true, content: '플레이스홀더 방' },
    ],
    'model'
  );
  assert.ok(Array.isArray(outPh) && outPh.length >= 2);

  // 4) Lu-chan active lease in safeLocalStorage -> auto-passthrough even if An-chan runs before Lu-chan!
  h.setChatObj({ id: 'roomLC', note: '', message: [] });
  h.setActiveRoom(0, 0, 'char1', 'roomLC');
  h.safeLocalMap.set('luchan_gcm_tab_lease_v1::roomLC', JSON.stringify({ tabId: 'tab_1', chatId: 'roomLC', epoch: 1, ts: h.getClock() }));
  const lcIn = [
    { role: 'system', content: 'Base' },
    { role: 'system', memo: 'supaMemory', content: 'LTM block' },
    { role: 'user', memo: 'u1', removable: true, content: 'hi' },
  ];
  const lcOut = await h.runBeforeRequest(lcIn, 'model');
  assert.equal(lcOut, lcIn, 'Active Lu-chan tab lease must trigger conflict_luchan auto-passthrough');

  // 5) Room telemetry isolation & reset clears telemetry for the reset room
  await h.openDashboard();
  await h.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'assist').dispatch('click');
  await h.flushMicrotasks();
  assert.ok(h.mockDocument.body.innerHTML.includes('루쨩 활성 리스 감지'));
  await h.mockDocument.getElementById('ag-assist-reset-room').dispatch('click');
  await h.flushMicrotasks();
  assert.ok(h.mockDocument.body.innerHTML.includes('아직 보정 실행 이력 없음'), 'Room reset must clear telemetry without falling back to stale global telemetry');

  await h.triggerUnload();

  // 6) Corrupt storage lock disables model-scope & room-override controls so UI cannot silently fail-save
  const hCorrupt = createMockRuntimeHarness({ initialPluginStorage: { anchan_cache_guard_assist_v1: '{corrupt' } });
  await hCorrupt.bootSettle();
  await hCorrupt.openDashboard();
  await hCorrupt.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'assist').dispatch('click');
  await hCorrupt.flushMicrotasks();
  assert.ok(hCorrupt.mockDocument.body.innerHTML.includes('id="ag-assist-model-scope" style="width:154px;" disabled'), 'Corrupt mode must disable model scope select');
  assert.ok(hCorrupt.mockDocument.body.innerHTML.includes('id="ag-assist-room-override" style="width:154px;" disabled'), 'Corrupt mode must disable room override select');
  await hCorrupt.triggerUnload();
});

// T80. [Issue A] 다중 system 프리셋에서 Character Description / Persona 제자리 변조 시 M1 납치·삭제 원천 차단 + M3 공존
test('T80: [Issue A] M1 secondaryPre never deletes or hijacks mutated Character Description / Persona blocks and coexists with M3', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfgM1Only = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: true, tailRelocation: false, quantizedWindow: false, systemFreeze: false },
  };
  const cfgM1AndM3 = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    systemFreezeMaxDiffPct: 10,
    modules: { lorebookAnchor: true, tailRelocation: false, quantizedWindow: false, systemFreeze: true },
  };

  const mainSys = 'Main System Prompt: Always narrate vividly in Korean novel style. '.repeat(8);
  const personaV1 = 'User Persona: Name=Alex, Role=Explorer exploring the mansion.';
  const personaV2 = 'User Persona: Name=Alex, Role=Veteran Explorer carrying a brass lantern.';
  const makeDesc = (hp) =>
    `Character Description: Angela is a sharp-tongued android maid.\nAppearance: Platinum asymmetrical short hair.\nCurrent Status -> HP: ${hp}/100, Mood: Alert.`;

  // 1) M1 only: Character Description mutates HP 100 -> 95 -> 90 while Persona survives -> NEVER delete or hijack into loreLedger!
  const t1 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: mainSys },
      { role: 'system', content: makeDesc(100) },
      { role: 'system', content: personaV1 },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
      { role: 'user', memo: 'u1', removable: true, content: '안녕' },
    ],
    { type: 'model', chatKey: 'c:issueA1', assistConfig: cfgM1Only, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  assert.equal(t1.nextChatState.loreLedger.length, 0);

  const t2 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: mainSys },
      { role: 'system', content: makeDesc(95) },
      { role: 'system', content: personaV1 },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
      { role: 'user', memo: 'u1', removable: true, content: '안녕' },
      { role: 'assistant', memo: 'a1', removable: true, content: '반갑습니다.' },
      { role: 'user', memo: 'u2', removable: true, content: '함정에 걸렸다' },
    ],
    { type: 'model', chatKey: 'c:issueA1', assistConfig: cfgM1Only, chatState: t1.nextChatState, modelCtx: gem }
  );
  assert.equal(t2.telemetry.promotedLoreCount, 0, 'Mutated Character Description must NOT be promoted into loreLedger');
  assert.equal(t2.nextChatState.loreLedger.length, 0);
  assert.equal(t2.messages.some((m) => m.role === 'system' && m.content.includes('HP: 95/100')), true, 'Mutated Description must stay in system');
  assert.equal(t2.messages.some((m) => m.role === 'system' && m.content === personaV1), true);
  assert.equal(t2.messages.some((m) => String(m.memo || '').startsWith('anchan_assist_lore_')), false);

  // Turn 3: another HP tick (95 -> 90) + Persona edited -> still zero hijacking!
  const t3 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: mainSys },
      { role: 'system', content: makeDesc(90) },
      { role: 'system', content: personaV2 },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
      { role: 'user', memo: 'u1', removable: true, content: '안녕' },
      { role: 'assistant', memo: 'a1', removable: true, content: '반갑습니다.' },
      { role: 'user', memo: 'u2', removable: true, content: '함정에 걸렸다' },
      { role: 'assistant', memo: 'a2', removable: true, content: '조심하십시오.' },
      { role: 'user', memo: 'u3', removable: true, content: '랜턴을 켰다' },
    ],
    { type: 'model', chatKey: 'c:issueA1', assistConfig: cfgM1Only, chatState: t2.nextChatState, modelCtx: gem }
  );
  assert.equal(t3.telemetry.promotedLoreCount, 0);
  assert.equal(t3.nextChatState.loreLedger.length, 0);
  assert.equal(t3.messages.some((m) => m.role === 'system' && m.content.includes('HP: 90/100')), true);
  assert.equal(t3.messages.some((m) => m.role === 'system' && m.content === personaV2), true);

  // Turn 4: after rebaselining static edits, a genuinely NEW secondary dynamic lore block STILL promotes cleanly!
  const dynLore = '[Secret Library] The basement vault opens only at midnight.';
  const t4 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: mainSys },
      { role: 'system', content: makeDesc(90) },
      { role: 'system', content: personaV2 },
      { role: 'system', content: dynLore },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
      { role: 'user', memo: 'u1', removable: true, content: '안녕' },
      { role: 'assistant', memo: 'a1', removable: true, content: '반갑습니다.' },
      { role: 'user', memo: 'u2', removable: true, content: '함정에 걸렸다' },
      { role: 'assistant', memo: 'a2', removable: true, content: '조심하십시오.' },
      { role: 'user', memo: 'u3', removable: true, content: '랜턴을 켰다' },
      { role: 'assistant', memo: 'a3', removable: true, content: '서재가 보입니다.' },
      { role: 'user', memo: 'u4', removable: true, content: '서재로 가자' },
    ],
    { type: 'model', chatKey: 'c:issueA1', assistConfig: cfgM1Only, chatState: t3.nextChatState, modelCtx: gem }
  );
  assert.equal(t4.telemetry.promotedLoreCount, 1, 'Genuine new secondary dynamic block must still promote after static rebaseline');
  assert.equal(t4.messages.some((m) => m.role === 'system' && m.content.includes('HP: 90/100')), true);
  assert.equal(t4.messages.some((m) => m.role === 'system' && m.content === dynLore), false);
  assert.equal(t4.messages.some((m) => m.memo === 'anchan_assist_lore_before:u4' && m.content.includes('Secret Library')), true);

  // 2) M1 + M3 combined: mutated Character Description stays in system & gets frozen by M3 with tail delta patch!
  const f1 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: mainSys },
      { role: 'system', content: makeDesc(100) },
      { role: 'system', content: personaV1 },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
      { role: 'user', memo: 'u1', removable: true, content: '안녕' },
    ],
    { type: 'model', chatKey: 'c:issueA2', assistConfig: cfgM1AndM3, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  const f2 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: mainSys },
      { role: 'system', content: makeDesc(95) },
      { role: 'system', content: personaV1 },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
      { role: 'user', memo: 'u1', removable: true, content: '안녕' },
      { role: 'assistant', memo: 'a1', removable: true, content: '네.' },
      { role: 'user', memo: 'u2', removable: true, content: '피격' },
    ],
    { type: 'model', chatKey: 'c:issueA2', assistConfig: cfgM1AndM3, chatState: f1.nextChatState, modelCtx: gem }
  );
  assert.equal(f2.nextChatState.loreLedger.length, 0, 'M1 must not steal mutated Description from M3');
  assert.equal(f2.telemetry.systemFreezeStatus, 'frozen_with_delta', 'M3 must freeze Description and emit tail delta');
  assert.equal(f2.messages[1].content, makeDesc(100), 'M3 restores frozen Turn-1 Description');
  const tailF2 = f2.messages[f2.messages.length - 1];
  assert.equal(tailF2.memo, 'anchan_assist_tail');
  assert.ok(tailF2.content.includes('HP: 95/100'));
});

// T81. [Issue B] NewChat 없는 프리셋에서 Greeting 식별 및 secondaryPre role:'system' 한정 (Greeting/few-shot 비납치)
test('T81: [Issue B] No-NewChat presets recognize leading assistant Greeting and restrict secondaryPre strictly to role:system', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfgM12 = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: true, tailRelocation: true, quantizedWindow: false, systemFreeze: false },
  };

  // 1) Preset omitting memo:'NewChat': [sys Main, sys Desc, assistant Greeting, user u1(removable), ...]
  const greetT1 = [
    { role: 'system', content: 'Main System Prompt for No-NewChat preset.' },
    { role: 'system', content: 'Character Description: Angela static block.' },
    { role: 'assistant', content: '어서 오십시오, 주인님. 오늘도 저택은 평온합니다.' },
    { role: 'user', memo: 'u1', removable: true, content: '안녕 안젤라' },
  ];
  const stGreet = core.analyzePromptStructure(greetT1, null);
  assert.equal(stGreet.greetingIdx, 2, 'Assistant right before firstChatIdx without NewChat must be recognized as Greeting');
  assert.equal(stGreet.items[2].isGreeting, true);
  assert.equal(stGreet.items[2].region, 'chat');
  assert.equal(stGreet.items[1].region, 'pre');

  const g1 = core.applyImplicitCacheAssist(greetT1, {
    type: 'model',
    chatKey: 'c:issueB1',
    assistConfig: cfgM12,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
  });
  assert.equal(g1.messages.some((m) => m.role === 'assistant' && m.content.includes('저택은 평온합니다')), true, 'Greeting must remain intact');
  assert.equal(g1.nextChatState.loreLedger.length, 0);

  // Turn 2: Greeting edited slightly (e.g. dynamic CBS in greeting) -> MUST NOT be promoted into loreLedger or relocated!
  const greetT2 = [
    { role: 'system', content: 'Main System Prompt for No-NewChat preset.' },
    { role: 'system', content: 'Character Description: Angela static block.' },
    { role: 'assistant', content: '어서 오십시오, 주인님. 오늘은 비가 내리는 저택입니다.' },
    { role: 'user', memo: 'u1', removable: true, content: '안녕 안젤라' },
    { role: 'assistant', memo: 'a1', removable: true, content: '무슨 일이십니까?' },
    { role: 'user', memo: 'u2', removable: true, content: '차 한 잔 줘' },
  ];
  const g2 = core.applyImplicitCacheAssist(greetT2, {
    type: 'model',
    chatKey: 'c:issueB1',
    assistConfig: cfgM12,
    chatState: g1.nextChatState,
    modelCtx: gem,
  });
  assert.equal(g2.nextChatState.loreLedger.length, 0, 'Mutated Greeting must NEVER be hijacked into loreLedger');
  assert.equal(g2.messages[2].role, 'assistant');
  assert.ok(g2.messages[2].content.includes('비가 내리는 저택'));
  assert.equal(g2.messages.some((m) => m.memo === 'anchan_assist_tail'), false, 'Greeting must not be relocated to tail');

  // 2) Preset omitting NewChat with non-example user/assistant few-shot pairs before firstChatIdx
  const fsT1 = [
    { role: 'system', content: 'Main System Prompt with few-shot examples.' },
    { role: 'user', content: 'Few-shot sample prompt alpha for style guidance.' },
    { role: 'assistant', content: 'Few-shot sample response alpha matching narrative voice.' },
    { role: 'user', memo: 'u1', removable: true, content: '실제 대화 시작' },
  ];
  const stFs = core.analyzePromptStructure(fsT1, null);
  assert.equal(stFs.greetingIdx, -1, 'Assistant preceded by non-example user must NOT be misclassified as Greeting');
  assert.equal(stFs.items[1].region, 'pre');
  assert.equal(stFs.items[2].region, 'pre');

  const f1 = core.applyImplicitCacheAssist(fsT1, {
    type: 'model',
    chatKey: 'c:issueB2',
    assistConfig: cfgM12,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
  });
  // Turn 2 adds another few-shot pair before chat -> secondaryPre ignores non-system so zero hijacking!
  const fsT2 = [
    { role: 'system', content: 'Main System Prompt with few-shot examples.' },
    { role: 'user', content: 'Few-shot sample prompt alpha for style guidance.' },
    { role: 'assistant', content: 'Few-shot sample response alpha matching narrative voice.' },
    { role: 'user', content: 'Few-shot sample prompt beta injected dynamically.' },
    { role: 'assistant', content: 'Few-shot sample response beta injected dynamically.' },
    { role: 'user', memo: 'u1', removable: true, content: '실제 대화 시작' },
    { role: 'assistant', memo: 'a1', removable: true, content: '알겠습니다.' },
    { role: 'user', memo: 'u2', removable: true, content: '다음 행동' },
  ];
  const f2 = core.applyImplicitCacheAssist(fsT2, {
    type: 'model',
    chatKey: 'c:issueB2',
    assistConfig: cfgM12,
    chatState: f1.nextChatState,
    modelCtx: gem,
  });
  assert.equal(f2.nextChatState.loreLedger.length, 0, 'Non-system few-shot blocks must NEVER enter secondaryPre or loreLedger');
  assert.equal(f2.messages.filter((m) => m.content.includes('Few-shot sample')).length, 4, 'All 4 few-shot messages must remain untouched');
});

// T82. [Issue C] 200~300줄 대형 시스템 프롬프트에서 선두+후위 동시 변경, 중간 줄 삽입/삭제, 동일길이 쉬프트, 대규모 교체 처리
test('T82: [Issue C] computeSystemDelta & M3 handle 200-300+ line prompts (early+late edits, insertions, shifts, and major swaps)', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfgM3 = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    systemFreezeMaxDiffPct: 10,
    modules: { lorebookAnchor: false, tailRelocation: false, quantizedWindow: false, systemFreeze: true },
  };

  const makeLines = (n) =>
    Array.from({ length: n }, (_, i) =>
      i === 0
        ? 'Current Time: 12:00'
        : i === n - 15
          ? 'Turn Counter: 1'
          : `Rule line ${String(i + 1).padStart(3, '0')}: Keep detailed sensory worldbuilding consistent across every scene.`
    );

  // 1) 200-line prompt: line 1 AND line 185 change simultaneously (same length, fMid.length === 185 > 24, n*m = 34225 > 16000)
  const base200 = makeLines(200);
  const edited200 = [...base200];
  edited200[0] = 'Current Time: 12:05';
  edited200[185] = 'Turn Counter: 2';
  const dSame = core.computeSystemDelta(base200.join('\n'), edited200.join('\n'));
  assert.equal(dSame.truncated, false, '200-line same-length 2-line edit must NOT truncate');
  assert.equal(dSame.changes.length, 2);
  assert.equal(dSame.changes[0].type, 'replace');
  assert.equal(dSame.changes[0].newText, 'Current Time: 12:05');
  assert.equal(dSame.changes[1].type, 'replace');
  assert.equal(dSame.changes[1].newText, 'Turn Counter: 2');

  // 2) 250-line prompt: line 1 changes AND 1 buff line is inserted at line 220 (fMid=220, cMid=221, n*m=48620 > 16000)
  const base250 = makeLines(250);
  const inserted250 = [...base250];
  inserted250[0] = 'Current Time: 12:10';
  inserted250.splice(220, 0, '- Active Buff: Haste (+20% agility)');
  const dIns = core.computeSystemDelta(base250.join('\n'), inserted250.join('\n'));
  assert.equal(dIns.truncated, false, '250-line early edit + late insertion must compute exact Myers delta without truncation');
  assert.equal(dIns.changes.length, 2);
  assert.equal(dIns.changes[0].type, 'replace');
  assert.equal(dIns.changes[0].newText, 'Current Time: 12:10');
  assert.equal(dIns.changes[1].type, 'add');
  assert.equal(dIns.changes[1].newText, '- Active Buff: Haste (+20% agility)');

  // Verify end-to-end M3 freeze on the 250-line prompt with insertion
  const m3t1 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: base250.join('\n') },
      { role: 'user', memo: 'u1', removable: true, content: '전투 시작' },
    ],
    { type: 'model', chatKey: 'c:big250', assistConfig: cfgM3, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  const m3t2 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: inserted250.join('\n') },
      { role: 'user', memo: 'u1', removable: true, content: '전투 시작' },
      { role: 'assistant', memo: 'a1', removable: true, content: '버프를 걸었습니다.' },
      { role: 'user', memo: 'u2', removable: true, content: '공격!' },
    ],
    { type: 'model', chatKey: 'c:big250', assistConfig: cfgM3, chatState: m3t1.nextChatState, modelCtx: gem }
  );
  assert.equal(m3t2.telemetry.systemFreezeStatus, 'frozen_with_delta', 'M3 must freeze 250-line prompt instead of false rebaseline');
  assert.equal(m3t2.messages[0].content, base250.join('\n'));
  const tail250 = m3t2.messages[m3t2.messages.length - 1];
  assert.ok(tail250.content.includes('Current Time: 12:10') && tail250.content.includes('- Active Buff: Haste (+20% agility)'));

  // 3) 250-line same-length shift: delete line 5 + insert 1 line at line 220 (215 lines shifted -> Myers recovers exact 2 changes!)
  const shifted250 = [...base250];
  const removedLine = shifted250.splice(5, 1)[0];
  shifted250.splice(220, 0, '- Status Effect: Night Vision');
  assert.equal(shifted250.length, base250.length);
  const dShift = core.computeSystemDelta(base250.join('\n'), shifted250.join('\n'));
  assert.equal(dShift.truncated, false, 'Same-length 1-delete + 1-insert shift across 215 lines must resolve via Myers fallback');
  assert.equal(dShift.changes.length, 2);
  assert.equal(dShift.changes[0].type, 'remove');
  assert.equal(dShift.changes[0].oldText, removedLine);
  assert.equal(dShift.changes[1].type, 'add');
  assert.equal(dShift.changes[1].newText, '- Status Effect: Night Vision');

  // 4) 300-line complete preset rewrite (edit distance >> 64) -> cleanly truncates and rebaselines!
  const base300 = makeLines(300).join('\n');
  const swap300 = Array.from({ length: 300 }, (_, i) => `Completely different cyberpunk preset line ${i + 1}.`).join('\n');
  const dSwap = core.computeSystemDelta(base300, swap300);
  assert.equal(dSwap.truncated, true, 'Full 300-line prompt replacement must truncate cleanly');
  const m3s1 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: base300 }, { role: 'user', memo: 'u1', removable: true, content: 'hi' }],
    { type: 'model', chatKey: 'c:swap300', assistConfig: cfgM3, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  const m3s2 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: swap300 }, { role: 'user', memo: 'u1', removable: true, content: 'hi' }],
    { type: 'model', chatKey: 'c:swap300', assistConfig: cfgM3, chatState: m3s1.nextChatState, modelCtx: gem }
  );
  assert.equal(m3s2.telemetry.systemFreezeStatus, 'rebaselined_major_change');
  assert.equal(m3s2.messages[0].content, swap300);

  // 5) Boundary cases: pure insertion (fMid empty) & pure deletion (cMid empty)
  const dPureAdd = core.computeSystemDelta('Line A\nLine Z', 'Line A\nAdded 1\nAdded 2\nLine Z');
  assert.equal(dPureAdd.truncated, false);
  assert.deepEqual(dPureAdd.changes.map((c) => c.type), ['add', 'add']);
  const dPureDel = core.computeSystemDelta('Line A\nGone 1\nGone 2\nLine Z', 'Line A\nLine Z');
  assert.equal(dPureDel.truncated, false);
  assert.deepEqual(dPureDel.changes.map((c) => c.type), ['remove', 'remove']);
});

// T83. [Issue D] extractInlineLtmSpans & isStandaloneLtmMessage 보수적 경계 가드 (평문 시스템 프롬프트 삼킴 원천 차단)
test('T83: [Issue D] AC2 & XML LTM extraction stops before trailing plain prose & bullet system sections without swallowing prompt', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfgM2 = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false },
  };

  // 1) Leading [Archive Center: ...] followed by blank line + plain prose system prompt (NO #, <, [, ---, ===)
  const ac2LeadWithProse =
    '[Archive Center: records of earlier turns of this story | T1-T5]\n- Event 1\n- Event 2\n\nYou are the game master of a fantasy RPG. Always describe scenes vividly and respect player agency.';
  assert.equal(core.isStandaloneLtmMessage({ role: 'system', content: ac2LeadWithProse }), false, 'Composite AC2 + plain prose system prompt must NOT be treated as standalone LTM');
  const spans1 = core.extractInlineLtmSpans(ac2LeadWithProse);
  assert.equal(spans1.length, 1);
  assert.equal(spans1[0].text, '[Archive Center: records of earlier turns of this story | T1-T5]\n- Event 1\n- Event 2');

  const r1 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: ac2LeadWithProse },
      { role: 'user', memo: 'u1', removable: true, content: '모험 시작' },
    ],
    { type: 'model', chatKey: 'c:issueD1', assistConfig: cfgM2, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  assert.equal(
    r1.messages[0].content,
    'You are the game master of a fantasy RPG. Always describe scenes vividly and respect player agency.',
    'Trailing plain prose system prompt must remain intact in system'
  );
  const tail1 = r1.messages[r1.messages.length - 1];
  assert.equal(tail1.memo, 'anchan_assist_tail');
  assert.ok(tail1.content.includes('- Event 1') && tail1.content.includes('- Event 2'));
  assert.equal(tail1.content.includes('game master'), false, 'Main system prose must NEVER be swallowed into LTM tail');

  // 2) Multi-section AC2 ([Plan for this reply] + - (T4) turn bullet) stops before trailing plain prose AND non-turn markdown bullets
  const ac2MultiWithBullets = [
    'Core System Preamble.',
    '',
    '[Archive Center: records of earlier turns | T1-T5]',
    '- (T1) Found the iron key.',
    '',
    '- (T4) Unlocked the cellar gate.',
    '',
    '[Plan for this reply]',
    '- Mention the cold draft from below.',
    '',
    '- Never speak or act on behalf of the user.',
    '- Write in rich third-person prose.',
  ].join('\n');
  const spans2 = core.extractInlineLtmSpans(ac2MultiWithBullets);
  assert.equal(spans2.length, 1);
  assert.ok(spans2[0].text.includes('- (T4) Unlocked the cellar gate.'));
  assert.ok(spans2[0].text.includes('[Plan for this reply]'));
  assert.equal(spans2[0].text.includes('Never speak or act'), false, 'Non-turn system bullet rules must NOT be swallowed');

  const r2 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: ac2MultiWithBullets },
      { role: 'user', memo: 'u1', removable: true, content: '내려간다' },
    ],
    { type: 'model', chatKey: 'c:issueD2', assistConfig: cfgM2, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  assert.equal(
    r2.messages[0].content,
    'Core System Preamble.\n\n- Never speak or act on behalf of the user.\n- Write in rich third-person prose.'
  );

  // 3) Single-newline adjacent # Heading and adjacent <Past Events Summary> never overlap or swallow heading
  const ac2Tight =
    '[Archive Center: records of earlier turns | T1-T3]\n- (T1) Arrived at town.\n<Past Events Summary>\nTown was peaceful.\n</Past Events Summary>\n# Main Directives\nStay in character.';
  const spans3 = core.extractInlineLtmSpans(ac2Tight);
  assert.equal(spans3.length, 2, 'Must extract both AC2 and adjacent XML LTM without overlapping');
  assert.equal(spans3[0].label, 'Archive Center');
  assert.equal(spans3[1].label, 'Past Events Summary');
  assert.equal(core.removeSpansPreservingSeam(ac2Tight, spans3), '# Main Directives\nStay in character.');

  // 4) Leading XML LTM + blank line + plain prose system prompt preserves system prompt (not swallowed by 2A standalone)
  const xmlLeadWithProse = '<Past Events Summary>\nMet Angela at dusk.\n</Past Events Summary>\n\nYou are Angela, a sharp-tongued maid.';
  assert.equal(core.isStandaloneLtmMessage({ role: 'system', content: xmlLeadWithProse }), false);
  const r4 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: xmlLeadWithProse },
      { role: 'user', memo: 'u1', removable: true, content: '안녕' },
    ],
    { type: 'model', chatKey: 'c:issueD4', assistConfig: cfgM2, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  assert.equal(r4.messages[0].content, 'You are Angela, a sharp-tongued maid.');
  assert.ok(r4.messages[r4.messages.length - 1].content.includes('Met Angela at dusk.'));

  // 5) Pure standalone AC2 and pure standalone XML LTM still classify as standalone = true
  assert.equal(
    core.isStandaloneLtmMessage({
      role: 'system',
      content: '[Archive Center: records of earlier turns | T1-T5]\n- (T1) Event A',
    }),
    true
  );
  assert.equal(
    core.isStandaloneLtmMessage({
      role: 'system',
      content: '<Past Events Summary>\nMet Angela at dusk.\n</Past Events Summary>',
    }),
    true
  );
});

// T84. [Issue A Deep] 기승격 dynblk + 정적 블록 동시 변조 비중복·M3 보존 및 중복 해시 멀티셋 베이스라인 판정
test('T84: [Issue A Deep] M1 strips already-promoted dynblk across concurrent static edits and uses multiset baseline matching', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfgM13 = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    systemFreezeMaxDiffPct: 10,
    modules: { lorebookAnchor: true, tailRelocation: false, quantizedWindow: false, systemFreeze: true },
  };
  const cfgM1 = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: true, tailRelocation: false, quantizedWindow: false, systemFreeze: false },
  };
  const mainSys = 'Main system rules stay fixed across turns. '.repeat(20);
  const desc = (hp) => `Character Description: Angela.\nHP: ${hp}/100`;
  const persona = 'User Persona: Alex explorer.';
  const dynStorm = '[Module Lore: Storm] Heavy rain pours over the mansion roof.';

  // 1) T1 baseline -> T2 DynStorm promoted -> T3 Desc(100->95) mutates WHILE DynStorm stays active!
  const t1 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: mainSys },
      { role: 'system', content: desc(100) },
      { role: 'system', content: persona },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
      { role: 'user', memo: 'u1', removable: true, content: 'hi' },
    ],
    { type: 'model', chatKey: 'c:a1deep', assistConfig: cfgM13, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  const t2 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: mainSys },
      { role: 'system', content: desc(100) },
      { role: 'system', content: persona },
      { role: 'system', content: dynStorm },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
      { role: 'user', memo: 'u1', removable: true, content: 'hi' },
      { role: 'assistant', memo: 'a1', removable: true, content: 'ok' },
      { role: 'user', memo: 'u2', removable: true, content: 'storm' },
    ],
    { type: 'model', chatKey: 'c:a1deep', assistConfig: cfgM13, chatState: t1.nextChatState, modelCtx: gem }
  );
  assert.equal(t2.telemetry.promotedLoreCount, 1);

  const t3 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: mainSys },
      { role: 'system', content: desc(95) },
      { role: 'system', content: persona },
      { role: 'system', content: dynStorm },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
      { role: 'user', memo: 'u1', removable: true, content: 'hi' },
      { role: 'assistant', memo: 'a1', removable: true, content: 'ok' },
      { role: 'user', memo: 'u2', removable: true, content: 'storm' },
      { role: 'assistant', memo: 'a2', removable: true, content: 'rain' },
      { role: 'user', memo: 'u3', removable: true, content: 'hit' },
    ],
    { type: 'model', chatKey: 'c:a1deep', assistConfig: cfgM13, chatState: t2.nextChatState, modelCtx: gem }
  );
  assert.equal(
    t3.messages.filter((m) => m.content.includes('Module Lore: Storm')).length,
    1,
    'Already-promoted dynblk must NOT duplicate into system when static Description mutates on the same turn'
  );
  assert.equal(t3.messages.some((m) => m.role === 'system' && m.content.includes('Module Lore: Storm')), false);
  assert.equal(t3.nextChatState.baselinePreChatHashes.length, 2, 'Baseline must stay clean at 2 static blocks');
  assert.equal(t3.telemetry.systemFreezeStatus, 'frozen_with_delta', 'M3 must keep frozen leading system + delta');
  assert.equal(t3.messages[1].content, desc(100));
  assert.ok(t3.messages[t3.messages.length - 1].content.includes('HP: 95/100'));

  // 2) Duplicate identical secondaryPre hashes [Sep, Sep] -> mutating one + adding new block must NOT falsely set allBaselineIntact
  const sep = '=== Static Divider Block 16+ chars ===';
  const d1 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: mainSys },
      { role: 'system', content: sep },
      { role: 'system', content: sep },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
      { role: 'user', memo: 'u1', removable: true, content: 'hi' },
    ],
    { type: 'model', chatKey: 'c:a2dup', assistConfig: cfgM1, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  const d2 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: mainSys },
      { role: 'system', content: sep },
      { role: 'system', content: desc(95) },
      { role: 'system', content: dynStorm },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
      { role: 'user', memo: 'u1', removable: true, content: 'hi' },
      { role: 'assistant', memo: 'a1', removable: true, content: 'ok' },
      { role: 'user', memo: 'u2', removable: true, content: 'go' },
    ],
    { type: 'model', chatKey: 'c:a2dup', assistConfig: cfgM1, chatState: d1.nextChatState, modelCtx: gem }
  );
  assert.equal(d2.telemetry.promotedLoreCount, 0, 'Multiset baseline must detect missing duplicate static block and avoid hijacking');
  assert.equal(d2.messages.some((m) => m.role === 'system' && m.content.includes('HP: 95/100')), true);

  // 3) Pure multiset subset removal [Sep, Sep] -> [Sep] converges baseline to length 1
  const dSub = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: mainSys },
      { role: 'system', content: sep },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
      { role: 'user', memo: 'u1', removable: true, content: 'hi' },
      { role: 'assistant', memo: 'a1', removable: true, content: 'ok' },
      { role: 'user', memo: 'u2', removable: true, content: 'next' },
    ],
    { type: 'model', chatKey: 'c:a2sub', assistConfig: cfgM1, chatState: d1.nextChatState, modelCtx: gem }
  );
  assert.equal(dSub.nextChatState.baselinePreChatHashes.length, 1, 'Pure multiset subset [Sep,Sep]->[Sep] must converge to [Sep]');
});

// T85. [Issue B Deep] No-NewChat에서 Greeting~u1 사이 Depth1/supaMemory 건너뛰기 · 앞선 user LTM 허용 · few-shot/example 비오인
test('T85: [Issue B Deep] No-NewChat Greeting detection skips intervening Depth/LTM blocks while keeping few-shot/example safe', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfgM12 = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: true, tailRelocation: true, quantizedWindow: false, systemFreeze: false },
  };

  // 1) Greeting + Depth 1 system between Greeting and u1 (no NewChat)
  const msgsDepth = [
    { role: 'system', content: 'Main System Prompt.' },
    { role: 'system', content: 'Character Description block.' },
    { role: 'assistant', content: 'Welcome back, Master.' },
    { role: 'system', content: '[Depth 1 Scene Note] Rain beats against the window.' },
    { role: 'user', memo: 'u1', removable: true, content: 'Hello' },
  ];
  const stDepth = core.analyzePromptStructure(msgsDepth, null);
  assert.equal(stDepth.greetingIdx, 2);
  assert.equal(stDepth.items[2].isGreeting, true);
  assert.equal(stDepth.items[3].region, 'chat', 'Depth 1 between Greeting and u1 must be in chat region');
  const rDepth = core.applyImplicitCacheAssist(msgsDepth, {
    type: 'model',
    chatKey: 'c:bdeep1',
    assistConfig: cfgM12,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
  });
  assert.equal(rDepth.telemetry.relocatedTailCount, 1, 'Depth 1 must be relocated to role:user tail on Turn 1');
  assert.equal(rDepth.messages.some((m) => m.role === 'system' && m.content.includes('Depth 1')), false);
  assert.equal(rDepth.messages.some((m) => m.role === 'assistant' && m.content === 'Welcome back, Master.'), true);
  assert.ok(rDepth.messages[rDepth.messages.length - 1].content.includes('[Depth 1 Scene Note]'));

  // 2) Standalone user LTM right before Greeting must NOT disguise Greeting as few-shot
  const msgsUserLtm = [
    { role: 'system', content: 'Main System.' },
    { role: 'user', content: '[Archive Center: records of earlier turns | T1-T2]\n- (T1) Met Angela.' },
    { role: 'assistant', content: 'Welcome back, Master.' },
    { role: 'user', memo: 'u1', removable: true, content: 'Hi' },
  ];
  assert.equal(core.analyzePromptStructure(msgsUserLtm, null).greetingIdx, 2);

  // 3) Few-shot user/assistant followed by a system block before u1 must STILL NOT be misclassified as Greeting
  const msgsFewShotSys = [
    { role: 'system', content: 'Main System.' },
    { role: 'user', content: 'Few-shot user sample.' },
    { role: 'assistant', content: 'Few-shot assistant sample.' },
    { role: 'system', content: 'Post few-shot static note.' },
    { role: 'user', memo: 'u1', removable: true, content: 'Hi' },
  ];
  assert.equal(core.analyzePromptStructure(msgsFewShotSys, null).greetingIdx, -1);

  // 4) example_user / example_assistant followed by system before u1 must NOT be misclassified as Greeting
  const msgsExSys = [
    { role: 'system', content: 'Main System.' },
    { role: 'user', name: 'example_user', content: 'Example u' },
    { role: 'assistant', name: 'example_assistant', content: 'Example a' },
    { role: 'system', content: 'Static desc.' },
    { role: 'user', memo: 'u1', removable: true, content: 'Hi' },
  ];
  assert.equal(core.analyzePromptStructure(msgsExSys, null).greetingIdx, -1);
});

// T86. [Issue C Deep] 소폭 동일길이 쉬프트(<=24줄) · 공백/빈줄 유령 replace 차단 · 빈줄<->텍스트 add/remove · 대용량 경계 스트레스
test('T86: [Issue C Deep] computeSystemDelta handles small same-length shifts, whitespace/blank normalization, and maxD=64 stress', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfgM3 = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    systemFreezeMaxDiffPct: 10,
    modules: { lorebookAnchor: false, tailRelocation: false, quantizedWindow: false, systemFreeze: true },
  };

  // 1) Same-length small shift (10 lines shifted <= 24): must emit exact 2 changes (remove + add), NOT 11 bogus replaces!
  const lines200 = Array.from({ length: 200 }, (_, i) => `Rule ${i + 1}: Keep world details consistent.`);
  const shift10 = [...lines200];
  shift10.splice(10, 1);
  shift10.splice(20, 0, '- Active Buff: Shield');
  assert.equal(shift10.length, lines200.length);
  const dShift10 = core.computeSystemDelta(lines200.join('\n'), shift10.join('\n'));
  assert.equal(dShift10.truncated, false);
  assert.equal(dShift10.changes.length, 2, '10-line shift must emit exactly 1 remove + 1 add');
  assert.equal(dShift10.changes[0].type, 'remove');
  assert.equal(dShift10.changes[0].oldText, lines200[10]);
  assert.equal(dShift10.changes[1].type, 'add');
  assert.equal(dShift10.changes[1].newText, '- Active Buff: Shield');

  // 2) Whitespace-only & trailing-space changes emit 0 changes and stay frozen_whitespace in M3
  const dSpaces = core.computeSystemDelta('A\n  \nB', 'A\n\nB');
  assert.equal(dSpaces.changes.length, 0);
  assert.equal(dSpaces.changedChars, 0);
  const dTrail = core.computeSystemDelta('A\nRule 1   \nB', 'A\nRule 1\nB');
  assert.equal(dTrail.changes.length, 0);
  assert.equal(dTrail.changedChars, 0);

  const ws1 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: 'Header\nRule 1   \n  \nFooter' }, { role: 'user', memo: 'u1', removable: true, content: 'hi' }],
    { type: 'model', chatKey: 'c:wsdeep', assistConfig: cfgM3, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  const ws2 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: 'Header\nRule 1\n\nFooter' }, { role: 'user', memo: 'u1', removable: true, content: 'hi' }],
    { type: 'model', chatKey: 'c:wsdeep', assistConfig: cfgM3, chatState: ws1.nextChatState, modelCtx: gem }
  );
  assert.equal(ws2.telemetry.systemFreezeStatus, 'frozen_whitespace');
  assert.equal(ws2.messages.some((m) => m.memo === 'anchan_assist_tail'), false, 'No phantom Old==New delta patch on whitespace diff');

  // 3) Blank <-> text line conversion emits clean add/remove (never replace with empty oldText/newText) & skips blank in pendingDel
  const dBlankAdd = core.computeSystemDelta('A\n\nB', 'A\n- Buff: Haste\nB');
  assert.deepEqual(dBlankAdd.changes, [{ type: 'add', oldText: '', newText: '- Buff: Haste' }]);
  const dBlankDel = core.computeSystemDelta('A\n- Buff: Haste\nB', 'A\n\nB');
  assert.deepEqual(dBlankDel.changes, [{ type: 'remove', oldText: '- Buff: Haste', newText: '' }]);
  const dMixBlank = core.computeSystemDelta('H\nOld1\n\nOld2\nT', 'H\nNew1\nNew2\nT');
  assert.deepEqual(dMixBlank.changes, [
    { type: 'replace', oldText: 'Old1', newText: 'New1' },
    { type: 'replace', oldText: 'Old2', newText: 'New2' },
  ]);

  // 4) Adversarial stress: 500 repeated-divider lines + exact maxD=64 boundary (24 edits + 16 blank inserts) & 25-edit truncation
  const rep500 = Array.from({ length: 500 }, (_, i) => (i % 5 === 0 ? '' : i % 7 === 0 ? '---' : `Entry ${i}`));
  const ed64 = [...rep500];
  for (let k = 0; k < 24; k++) ed64[k * 17 + 1] = `Updated ${k}`;
  for (let k = 15; k >= 0; k--) ed64.splice(k * 17 + 4, 0, '');
  const d64 = core.computeSystemDelta(rep500.join('\n'), ed64.join('\n'));
  assert.equal(d64.truncated, false);
  assert.equal(d64.changes.length, 24);
  const ed25 = [...rep500];
  for (let k = 0; k < 25; k++) ed25[k * 17 + 1] = `Updated ${k}`;
  assert.equal(core.computeSystemDelta(rep500.join('\n'), ed25.join('\n')).truncated, true);
});

// T87. [Issue D Deep] AC2 헤더 직후 빈줄 본문 포함 · 빈헤더 비절단 · Memory Summary 평문 보호 · 인라인 <user> 보존 · 속성 XML 분리 · 2A Squash/cachePoint
test('T87: [Issue D Deep] AC2 blank-after-header, empty-body skip, Memory Summary prose guard, inline <user>, attr XML stop, and 2A Squash/cachePoint', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfgM2 = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false },
  };

  // 1) AC2 header followed by blank line then bullets, then blank line then plain prose system prompt
  const d1 = '[Archive Center: records of earlier turns | T1-T5]\n\n- Event 1\n- Event 2\n\nYou are the game master.';
  const sp1 = core.extractInlineLtmSpans(d1);
  assert.equal(sp1.length, 1);
  assert.equal(sp1[0].text, '[Archive Center: records of earlier turns | T1-T5]\n\n- Event 1\n- Event 2');
  assert.equal(core.removeSpansPreservingSeam(d1, sp1), 'You are the game master.');

  // 2) Empty AC2 header directly before system directive -> must NOT strip orphan header alone
  const dEmpty = '[Archive Center: records of earlier turns | T1-T5]\n\nYou are the game master.';
  assert.equal(core.extractInlineLtmSpans(dEmpty).length, 0);

  // 3) Memory Summary: followed by plain prose system prompt -> isStandaloneLtmMessage MUST be false; multi-bullet LTM stays true
  assert.equal(
    core.isStandaloneLtmMessage({ role: 'system', content: 'Memory Summary:\n- Event 1\n\nYou are the game master of a fantasy RPG.' }),
    false
  );
  assert.equal(
    core.isStandaloneLtmMessage({ role: 'system', content: 'Memory Summary:\nAlice entered the tower.\n\nYou are the game master.' }),
    false
  );
  assert.equal(
    core.isStandaloneLtmMessage({ role: 'system', content: 'Memory Summary:\n- Event 1\n\n- Event 2' }),
    true
  );

  // 4) Inline <user> placeholder & ---note inside AC2 do NOT truncate AC2, while attributed <system_rules version="2"> DOES stop AC2
  const dXml =
    '[Archive Center: records of earlier turns | T1-T5]\n- (T1) Found key.\n<user> asked Angela about the cellar.\n---note about rain\n- (T2) Entered cellar.\n<system_rules version="2">\nStay in character.\n</system_rules>';
  const spXml = core.extractInlineLtmSpans(dXml);
  assert.equal(spXml.length, 1);
  assert.ok(spXml[0].text.includes('<user> asked Angela') && spXml[0].text.includes('- (T2) Entered cellar.'));
  assert.equal(spXml[0].text.includes('<system_rules'), false);
  assert.equal(core.removeSpansPreservingSeam(dXml, spXml), '<system_rules version="2">\nStay in character.\n</system_rules>');

  // 5) Single-message Squash AC2 is NOT rewritten to role:user by 2A, and 2A/2C cachePoint propagates backward safely
  const sq = core.applyImplicitCacheAssist(
    [{ role: 'system', content: '[Archive Center: records of earlier turns | T1-T2]\n- (T1) Test' }],
    { type: 'model', chatKey: 'c:sq2a', assistConfig: cfgM2, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  assert.equal(sq.modified, false);
  assert.equal(sq.messages[0].role, 'system');

  const cpRes = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Main System Prompt' },
      { role: 'system', memo: 'supaMemory', cachePoint: true, content: 'Old summary v1' },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
      { role: 'user', memo: 'u1', removable: true, content: 'Hi' },
      { role: 'system', cachePoint: true, content: '[Depth 1 Note] Keep tension.' },
      { role: 'assistant', memo: 'a1', removable: true, content: 'Hello' },
    ],
    { type: 'model', chatKey: 'c:cp2ac', assistConfig: cfgM2, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  assert.equal(cpRes.messages[0].cachePoint, true, '2A supaMemory cachePoint must propagate to preceding pre system');
  const u1Out = cpRes.messages.find((m) => m.memo === 'u1');
  assert.equal(u1Out?.cachePoint, true, '2C Depth block cachePoint must propagate to preceding chat message');
});

// T88. [Fable HIGH #1 + LOW #1] M3 >220자 add/remove 묵음 절단 차단(안전 재기준선) + 이동 줄 상쇄 & 생존 중복 줄 remove 생략
test('T88: [Fable H1/L1] M3 long add/remove triggers safe rebaseline (zero truncation) + moved/duplicate line delta cleanup', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfgM3 = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    systemFreezeMaxDiffPct: 35,
    modules: { lorebookAnchor: false, tailRelocation: false, quantizedWindow: false, systemFreeze: true },
  };
  const baseSys = Array.from({ length: 40 }, (_, i) => `Rule ${i + 1}: Keep world lore consistent and vivid.`).join('\n');
  const longAddedPara = 'LONG_PARAGRAPH_START ' + 'Detail about imperial magic academies and arcane laws. '.repeat(14) + 'LONG_PARAGRAPH_END';
  assert.ok(longAddedPara.length > 600 && longAddedPara.length < 1200);

  // 1) Adding a >220-char line under diffPct & 1800 chars MUST set truncated:true -> rebaselined_major_change (never drop tail of paragraph!)
  const dAdd = core.computeSystemDelta(baseSys, `${baseSys}\n${longAddedPara}`);
  assert.equal(dAdd.truncated, true, 'Adding a >220-char line must mark truncated:true');
  const r1 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: baseSys }, { role: 'user', memo: 'u1', removable: true, content: 'hi' }],
    { type: 'model', chatKey: 'c:m3h1', assistConfig: cfgM3, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  const r2 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: `${baseSys}\n${longAddedPara}` }, { role: 'user', memo: 'u1', removable: true, content: 'hi' }],
    { type: 'model', chatKey: 'c:m3h1', assistConfig: cfgM3, chatState: r1.nextChatState, modelCtx: gem }
  );
  assert.equal(r2.telemetry.systemFreezeStatus, 'rebaselined_major_change');
  assert.ok(r2.messages[0].content.includes('LONG_PARAGRAPH_END'), 'Rebaselined system prompt must deliver 100% of long added paragraph');

  // 2) Removing a >220-char line also marks truncated:true -> rebaselined_major_change
  const dRem = core.computeSystemDelta(`${baseSys}\n${longAddedPara}`, baseSys);
  assert.equal(dRem.truncated, true, 'Removing a >220-char line must mark truncated:true');

  // 3) Reordered/moved line cancels identical add/remove pair (no contradictory Removed+Added)
  const movedBefore = 'Header\nAlpha\nBeta\nGamma\nDelta\nFooter';
  const movedAfter = 'Header\nBeta\nGamma\nAlpha\nDelta\nFooter';
  const dMove = core.computeSystemDelta(movedBefore, movedAfter);
  assert.equal(dMove.changes.length, 0, 'Moved identical line must cancel add/remove pair cleanly');

  // 4) Reduced duplicate line (2 copies -> 1 copy) must NOT emit "Removed (no longer active)" while a copy remains in cLines
  const dupBefore = 'Header\nAlways speak politely.\nMid\nAlways speak politely.\nFooter';
  const dupAfter = 'Header\nAlways speak politely.\nMid\nFooter';
  const dDup = core.computeSystemDelta(dupBefore, dupAfter);
  assert.equal(dDup.changes.some((c) => c.type === 'remove' && c.oldText.includes('Always speak politely.')), false);
});

// T89. [Fable HIGH #2] M1 매 턴 변하는 동적 로어북 volatile 승격 -> 레저 무한 누적 차단 + 최신 값만 꼬리 라우팅
test('T89: [Fable H2] M1 per-turn varying lorebook promotes to volatileLoreKeys and routes to tail without ledger bloat', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfgM1 = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: true, tailRelocation: false, quantizedWindow: false, systemFreeze: false },
  };
  const lorebookEntries = [
    { id: 'lb-hp', comment: '상태창 로어북', alwaysActive: false, mode: 'normal', content: '[실시간 상태] 현재 체력은 {{getvar::hp}}이며 피로도 상태를 유지한다.' },
  ];
  const mkTurn = (hp, turnIdx) => {
    const msgs = [
      { role: 'system', content: `고정 시스템 프롬프트.\n\n[실시간 상태] 현재 체력은 ${hp}이며 피로도 상태를 유지한다.` },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
    ];
    for (let k = 1; k <= turnIdx; k++) {
      msgs.push({ role: 'user', memo: `u${k}`, removable: true, content: `턴 ${k} 행동` });
      if (k < turnIdx) msgs.push({ role: 'assistant', memo: `a${k}`, removable: true, content: `턴 ${k} 응답` });
    }
    return msgs;
  };

  // Turn 1: initial anchor at u1
  const r1 = core.applyImplicitCacheAssist(mkTurn('100/100', 1), {
    type: 'model', chatKey: 'c:vol', assistConfig: cfgM1, chatState: core.createEmptyChatAssistState(), modelCtx: gem, lorebookEntries,
  });
  assert.equal(r1.nextChatState.loreLedger.length, 1);

  // Turn 2: 1st distinct-anchor update -> stays anchored (T64 1-time update compatibility)
  const r2 = core.applyImplicitCacheAssist(mkTurn('95/100', 2), {
    type: 'model', chatKey: 'c:vol', assistConfig: cfgM1, chatState: r1.nextChatState, modelCtx: gem, lorebookEntries,
  });
  assert.equal(r2.nextChatState.loreLedger.length, 2);
  assert.equal(r2.nextChatState.volatileLoreKeys.length, 0);

  // Turn 3: 2nd distinct-anchor update -> detected as per-turn volatile! Ledger purged, latest routed to role:user tail
  const r3 = core.applyImplicitCacheAssist(mkTurn('90/100', 3), {
    type: 'model', chatKey: 'c:vol', assistConfig: cfgM1, chatState: r2.nextChatState, modelCtx: gem, lorebookEntries,
  });
  assert.equal(r3.modified, true);
  assert.equal(r3.nextChatState.loreLedger.length, 0, 'Volatile key must purge stale historical copies from loreLedger');
  assert.ok(r3.nextChatState.volatileLoreKeys.includes('lb:id:lb-hp'));
  assert.equal(r3.messages[0].content, '고정 시스템 프롬프트.');
  const tail3 = r3.messages[r3.messages.length - 1];
  assert.equal(tail3.role, 'user');
  assert.equal(tail3.memo, 'anchan_assist_tail');
  assert.ok(tail3.content.includes('90/100') && !tail3.content.includes('100/100'));

  // Turn 4: stays volatile -> still 0 ledger entries, only latest 85/100 in tail
  const r4 = core.applyImplicitCacheAssist(mkTurn('85/100', 4), {
    type: 'model', chatKey: 'c:vol', assistConfig: cfgM1, chatState: r3.nextChatState, modelCtx: gem, lorebookEntries,
  });
  assert.equal(r4.nextChatState.loreLedger.length, 0);
  const tail4 = r4.messages[r4.messages.length - 1];
  assert.ok(tail4.memo === 'anchan_assist_tail' && tail4.content.includes('85/100') && !tail4.content.includes('90/100'));
});

// T90. [Fable M1/M2/M4] M4 무-chatObj 수동 삭제 방어·상한 자동 만료 + M2 2C 비-system 대화 보존 + M2 2D 2턴 안정 시 정적 복귀
test('T90: [Fable M1/M2/M4] M4 no-chatObj manual delete immunity & ceiling expiry + M2 2C role guard + M2 2D static recovery', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };

  // 1) M4: without chatObj, manual front delete (12->11 AND 12->12 with 1 new msg) in 12K prompt MUST NOT fire chunk trim or poison ceiling
  const cfgM4 = { ...core.createDefaultAssistConfig(), enabled: true, modules: { lorebookAnchor: false, tailRelocation: false, quantizedWindow: true, systemFreeze: false } };
  const mkLarge = (a, b) =>
    Array.from({ length: b - a + 1 }, (_, k) => ({
      role: (a + k) % 2 ? 'user' : 'assistant',
      memo: `m_${a + k}`,
      removable: true,
      content: `Msg ${a + k} ${'Z'.repeat(3200)}`,
    }));
  const w1 = core.applyImplicitCacheAssist([{ role: 'system', content: 'S' }, ...mkLarge(1, 12)], {
    type: 'model', chatKey: 'c:m4noobj', assistConfig: cfgM4, chatState: core.createEmptyChatAssistState(), modelCtx: gem,
  });
  const wDel = core.applyImplicitCacheAssist([{ role: 'system', content: 'S' }, ...mkLarge(2, 12)], {
    type: 'model', chatKey: 'c:m4noobj', assistConfig: cfgM4, chatState: w1.nextChatState, modelCtx: gem,
  });
  assert.equal(wDel.telemetry.windowChunkStepFired, false, 'Manual delete 12->11 without chatObj must not fire overflow');
  assert.equal(wDel.nextChatState.inferredCeilingTokens, null, 'Must never persist inferredCeilingTokens without reliable chatObj');

  const wDelPlus1 = core.applyImplicitCacheAssist([{ role: 'system', content: 'S' }, ...mkLarge(2, 13)], {
    type: 'model', chatKey: 'c:m4noobj2', assistConfig: cfgM4, chatState: w1.nextChatState, modelCtx: gem,
  });
  assert.equal(wDelPlus1.telemetry.windowChunkStepFired, false, 'Manual delete + 1 new turn (12->12) without chatObj must not fire overflow');
  assert.equal(wDelPlus1.nextChatState.inferredCeilingTokens, null);

  // Stale inferredCeilingTokens expires automatically when a larger prompt passes without front drop
  const staleState = { ...w1.nextChatState, inferredCeilingTokens: 8000 };
  const wExp = core.applyImplicitCacheAssist([{ role: 'system', content: 'S' }, ...mkLarge(1, 14)], {
    type: 'model', chatKey: 'c:m4exp', assistConfig: cfgM4, chatState: staleState, modelCtx: gem,
  });
  assert.equal(wExp.nextChatState.inferredCeilingTokens, null, 'Larger prompt passing without front drop must expire stale inferredCeilingTokens');

  // 2) M2 2C: unflagged user/assistant dialogue inside mixed-removable chat stays in place; system depth relocates
  const cfgM2 = { ...core.createDefaultAssistConfig(), enabled: true, modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false } };
  const mixedRes = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Base' },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
      { role: 'user', memo: 'u1', removable: true, content: '첫 인사' },
      { role: 'assistant', content: '태그가 빠진 일반 대화 응답입니다.' },
      { role: 'system', content: '[Depth 1 System Note] 긴장 유지.' },
      { role: 'user', memo: 'u2', removable: true, content: '다음 행동' },
    ],
    { type: 'model', chatKey: 'c:2cguard', assistConfig: cfgM2, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  assert.equal(
    mixedRes.messages.some((m) => m.role === 'assistant' && m.content === '태그가 빠진 일반 대화 응답입니다.'),
    true,
    'Unflagged assistant dialogue must NOT be hijacked into tail by 2C'
  );
  assert.equal(
    mixedRes.messages.some((m) => m.role === 'user' && m.memo === 'anchan_assist_tail' && m.content.includes('긴장 유지')),
    true,
    'System depth injection must still relocate to user tail'
  );

  // 3) M2 2D: one-time edit to post-chat static system stays latched for 1 turn (reroll safety), then recovers to static on 2nd stable turn
  const postT1 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: 'Base' }, { role: 'user', memo: 'u1', removable: true, content: 'hi' }, { role: 'system', content: 'JAILBREAK V1' }],
    { type: 'model', chatKey: 'c:2drec', assistConfig: cfgM2, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  const postT2 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: 'Base' }, { role: 'user', memo: 'u1', removable: true, content: 'hi' }, { role: 'system', content: 'JAILBREAK V2' }],
    { type: 'model', chatKey: 'c:2drec', assistConfig: cfgM2, chatState: postT1.nextChatState, modelCtx: gem }
  );
  assert.equal(postT2.messages.some((m) => m.memo === 'anchan_assist_tail' && m.content.includes('JAILBREAK V2')), true);
  // Turn 3 (1st unchanged turn -> still latched, T65 compatible)
  const postT3 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: 'Base' }, { role: 'user', memo: 'u1', removable: true, content: 'hi' }, { role: 'system', content: 'JAILBREAK V2' }],
    { type: 'model', chatKey: 'c:2drec', assistConfig: cfgM2, chatState: postT2.nextChatState, modelCtx: gem }
  );
  assert.equal(postT3.messages.some((m) => m.memo === 'anchan_assist_tail' && m.content.includes('JAILBREAK V2')), true);
  // Turn 4 (2nd consecutive unchanged turn -> recovers back to static system!)
  const postT4 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: 'Base' }, { role: 'user', memo: 'u1', removable: true, content: 'hi' }, { role: 'system', content: 'JAILBREAK V2' }],
    { type: 'model', chatKey: 'c:2drec', assistConfig: cfgM2, chatState: postT3.nextChatState, modelCtx: gem }
  );
  assert.equal(postT4.messages.some((m) => m.memo === 'anchan_assist_tail'), false, 'Post-chat system stable for 2 consecutive turns must recover to static');
  assert.equal(postT4.messages.some((m) => m.role === 'system' && m.content === 'JAILBREAK V2'), true);
});

// T91. [Fable M3 + L2 + L3] 실시간 CBS 모델 전환 우선 + 커스텀 프로바이더 폴백 + ON->OFF->ON 재활성화 경합 + 동일 인덱스 캐릭터 교체 격리
await asyncTest('T91: [Fable M3/L2/L3] Live CBS model switch priority, custom-provider fallback, ON->OFF->ON race, and same-index char swap isolation', async () => {
  // 1) resolveAssistModelContext: Gemini history + live Claude CBS -> immediately known_non_gemini & explicit cache cleared!
  const fakeStore = {
    mainHistory: [{ isError: false, isLikelyMain: true, chatKey: 'c:sw', model: 'gemini-3.8-flash', format: 'gemini', hasExplicitCache: true }],
  };
  const switchedCtx = core.resolveAssistModelContext(fakeStore, 'c:sw', null, { modelHint: 'claude-sonnet-5.5', formatHint: 'anthropic' });
  assert.equal(switchedCtx.confidence, 'known_non_gemini');
  assert.equal(switchedCtx.source, 'runtime_cbs');
  assert.equal(switchedCtx.hasActiveExplicitCache, false);

  // Custom provider returns generic 'custom' CBS -> falls back to chat_history Gemini!
  const customProvCtx = core.resolveAssistModelContext(fakeStore, 'c:sw', null, { modelHint: 'custom', formatHint: 'plugin' });
  assert.equal(customProvCtx.confidence, 'known_gemini');
  assert.equal(customProvCtx.source, 'chat_history');
  assert.equal(customProvCtx.hasActiveExplicitCache, true);

  // 2) VM Runtime: ON (pending perm) -> OFF -> ON must NOT silently turn off by joining stale aborted promise!
  const hRace = createMockRuntimeHarness({
    chatObj: { id: 'roomRace', note: '', message: [] },
    cbsVars: { user: '주인님', model: 'gemini-4-neon', 'metadata::modelname': 'gemini-4-neon', 'metadata::modelformat': 'gemini', maxcontext: '64000' },
    delayNextPermCalls: 2,
  });
  await hRace.bootSettle();
  await hRace.openDashboard();
  await hRace.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'assist').dispatch('click');
  await hRace.flushMicrotasks();

  const cb = hRace.mockDocument.getElementById('ag-assist-enabled');
  const pOn1 = cb.dispatch('change', { checked: true });
  await hRace.flushMicrotasks(15);
  assert.equal(hRace.permGates.length, 1);
  const pOff = cb.dispatch('change', { checked: false });
  await pOff;
  const pOn2 = cb.dispatch('change', { checked: true });
  await hRace.flushMicrotasks(15);
  // Release stale 1st gate -> 2nd ON must await stale unwind and start a fresh 2nd registration!
  hRace.permGates.shift()();
  await hRace.flushMicrotasks(25);
  assert.equal(hRace.permGates.length, 1, 'Second ON after OFF must initiate fresh registration after stale unwind');
  hRace.permGates.shift()();
  await Promise.all([pOn1, pOn2]);
  await hRace.flushMicrotasks(30);
  assert.equal(hRace.getActiveReplacerCount(), 1, 'Re-enabled assist must have 1 active replacer');
  assert.equal(hRace.mockDocument.getElementById('ag-assist-enabled').checked, true);

  // 3) Same (0,0) index but character deleted/swapped (char1 -> char2) -> handleBeforeRequest refreshes charStable & isolates state!
  await hRace.runBeforeRequest(
    [
      { role: 'system', content: 'Base' },
      { role: 'system', memo: 'supaMemory', content: 'Char1 LTM' },
      { role: 'user', memo: 'u1', removable: true, content: 'hi' },
    ],
    'model'
  );
  hRace.setActiveRoom(0, 0, 'char2', 'roomRace2');
  hRace.setChatObj({ id: 'roomRace2', note: '', message: [] });
  await hRace.runBeforeRequest(
    [
      { role: 'system', content: 'Base' },
      { role: 'user', memo: 'u1', removable: true, content: 'hello char2' },
    ],
    'model'
  );
  const persisted = JSON.parse(hRace.pluginStorageMap.get('anchan_cache_guard_assist_v1') || '{}');
  assert.ok(persisted.chatStates && persisted.chatStates['char1:roomRace'], 'char1 state must be stored under char1:roomRace');
  assert.ok(persisted.chatStates && persisted.chatStates['char2:roomRace2'], 'Same-index char swap must refresh key to char2:roomRace2');

  // 4) Legacy ID-less chat must NOT persist index-only state key into pluginStorage
  hRace.setActiveRoom(0, 0, 'char2', '');
  hRace.setChatObj({ note: '', message: [] });
  await hRace.runBeforeRequest(
    [
      { role: 'system', content: 'Base' },
      { role: 'user', memo: 'u1', removable: true, content: 'legacy chat' },
    ],
    'model'
  );
  const persistedAfterLegacy = JSON.parse(hRace.pluginStorageMap.get('anchan_cache_guard_assist_v1') || '{}');
  assert.equal(Boolean(persistedAfterLegacy.chatStates && persistedAfterLegacy.chatStates['char2:0']), false, 'ID-less index key must not persist to pluginStorage');

  await hRace.triggerUnload();
});

// =========================================================================
// v0.6.0 범용 장기기억(LTM) 호환성 & 플러그인 실행 우선순위 회귀 테스트 (T92 ~ T103)
// =========================================================================

// T92. 순정 HypaV3 / HypaV2 / SupaMemory / HypaV1 전종 포맷 + 스마트 프리픽스+델타 분할 (baseline -> intact -> delta -> subset -> rebaseline) + tail 모드
test('T92: Stock HypaV3/V2/Supa smart_split lifecycle (baseline, intact, delta, subset, auto-rebaseline) + hypaMemory/Past Events Details/Previous Conversation', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const makeSum = (n) =>
    `[Summary #${n}] 주인공과 동료들은 황혼의 탑 ${n}층에서 고대 문서를 해독하고 마법진의 비밀과 인과관계를 기록했다. `.repeat(6);
  const wrapHypa = (nums) => `<Past Events Summary>\n${nums.map(makeSum).join('\n\n')}\n</Past Events Summary>`;

  const cfgAuto = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    ltmStrategy: 'auto',
    modules: { lorebookAnchor: true, tailRelocation: true, quantizedWindow: false, systemFreeze: false },
  };
  const baseChat = [
    { role: 'system', content: 'Main System Prompt: Always stay in character.' },
    { role: 'system', memo: 'NewChat', content: '[Start]' },
    { role: 'user', memo: 'u1', removable: true, content: '다음 층으로 가자.' },
    { role: 'assistant', memo: 'a1', removable: true, content: '계단을 오릅니다.' },
    { role: 'user', memo: 'u2', removable: true, content: '문이 보여?' },
  ];

  // Turn 1: Large HypaV3 (10 summaries, >> 1200 est tokens) -> auto chooses smart_split & freezes baseline in place!
  const ltmT1 = wrapHypa([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const r1 = core.applyImplicitCacheAssist(
    [baseChat[0], { role: 'system', memo: 'supaMemory', content: ltmT1 }, ...baseChat.slice(1)],
    { type: 'model', chatKey: 'c:hypa3', assistConfig: cfgAuto, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  assert.equal(r1.telemetry.ltmSplitStatus, 'baselined');
  assert.equal(r1.telemetry.ltmSplitCachedCount, 10);
  assert.equal(r1.messages.some((m) => m.memo === 'supaMemory' && m.content === ltmT1), true, 'Turn 1 baseline stays in place');

  // Turn 2: Identical HypaV3 -> intact (zero mutation, zero tail delta!)
  const r2 = core.applyImplicitCacheAssist(
    [baseChat[0], { role: 'system', memo: 'supaMemory', content: ltmT1 }, ...baseChat.slice(1)],
    { type: 'model', chatKey: 'c:hypa3', assistConfig: cfgAuto, chatState: r1.nextChatState, modelCtx: gem }
  );
  assert.equal(r2.telemetry.ltmSplitStatus, 'intact');
  assert.equal(r2.modified, false);

  // Turn 3: Similar search swaps #3,#7 out for #11,#12 (80% overlap) -> frozen T1 stays BYTE-IDENTICAL in place, ONLY #11,#12 in tail delta!
  const ltmT3 = wrapHypa([1, 2, 4, 5, 6, 8, 9, 10, 11, 12]);
  const r3 = core.applyImplicitCacheAssist(
    [
      baseChat[0],
      { role: 'system', memo: 'supaMemory', content: ltmT3 },
      ...baseChat.slice(1),
      { role: 'assistant', memo: 'a2', removable: true, content: '보입니다.' },
      { role: 'user', memo: 'u3', removable: true, content: '열어봐.' },
    ],
    { type: 'model', chatKey: 'c:hypa3', assistConfig: cfgAuto, chatState: r2.nextChatState, modelCtx: gem }
  );
  assert.equal(r3.modified, true);
  assert.equal(r3.telemetry.ltmSplitStatus, 'split_delta');
  assert.equal(r3.telemetry.ltmSplitCachedCount, 8);
  assert.equal(r3.telemetry.ltmSplitDeltaCount, 2);
  assert.equal(r3.messages[1].content, ltmT1, 'Frozen HypaV3 prefix must stay 100% byte-identical to Turn 1!');
  const tail3 = r3.messages[r3.messages.length - 1];
  assert.equal(tail3.role, 'user');
  assert.equal(tail3.memo, 'anchan_assist_tail');
  assert.ok(tail3.content.includes('[Memory Delta'));
  assert.ok(tail3.content.includes('[Summary #11]') && tail3.content.includes('[Summary #12]'));
  assert.equal(tail3.content.includes('[Summary #1]'), false, 'Cached items must NOT be duplicated into tail delta');
  // Verify Gemini prefix diff between Turn 1 and Turn 3 is 100.0% up to Turn 1 end!
  const diff13 = core.computePrefixDiff(openAiMsgsToGeminiSegments(r1.messages), openAiMsgsToGeminiSegments(r3.messages), { format: 'gemini' });
  assert.equal(diff13.prefixMatchPct, 100.0, 'Smart split must keep 100% prefix match including the entire large HypaV3 block!');

  // Turn 4: Pure subset of baseline ([1..8], 0 novel items) -> restores baseline in place with ZERO tail message!
  const ltmT4 = wrapHypa([1, 2, 3, 4, 5, 6, 7, 8]);
  const r4 = core.applyImplicitCacheAssist(
    [baseChat[0], { role: 'system', memo: 'supaMemory', content: ltmT4 }, ...baseChat.slice(1)],
    { type: 'model', chatKey: 'c:hypa3', assistConfig: cfgAuto, chatState: r3.nextChatState, modelCtx: gem }
  );
  assert.equal(r4.telemetry.ltmSplitStatus, 'split_delta');
  assert.equal(r4.telemetry.ltmSplitDeltaCount, 0);
  assert.equal(r4.messages[1].content, ltmT1);
  assert.equal(r4.messages.some((m) => m.memo === 'anchan_assist_tail'), false);

  // Turn 5: Major scene jump (>60% completely new summaries [1,2,20..27]) -> auto-rebaselines cleanly!
  const ltmT5 = wrapHypa([1, 2, 20, 21, 22, 23, 24, 25, 26, 27]);
  const r5 = core.applyImplicitCacheAssist(
    [baseChat[0], { role: 'system', memo: 'supaMemory', content: ltmT5 }, ...baseChat.slice(1)],
    { type: 'model', chatKey: 'c:hypa3', assistConfig: cfgAuto, chatState: r4.nextChatState, modelCtx: gem }
  );
  assert.equal(r5.telemetry.ltmSplitStatus, 'rebaselined');
  assert.equal(r5.messages[1].content, ltmT5, 'Major drift must auto-rebaseline to fresh HypaV3 text');

  // Explicit tail mode relocates even large HypaV3 whole to tail
  const cfgTail = { ...cfgAuto, ltmStrategy: 'tail' };
  const rTail = core.applyImplicitCacheAssist(
    [baseChat[0], { role: 'system', memo: 'supaMemory', content: ltmT1 }, ...baseChat.slice(1)],
    { type: 'model', chatKey: 'c:hypaTail', assistConfig: cfgTail, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  assert.equal(rTail.messages.some((m) => m.memo === 'supaMemory'), false);
  assert.ok(rTail.messages[rTail.messages.length - 1].content.includes('[Summary #1]'));

  // Stock HypaV1 (memo:'hypaMemory'), HypaV2 (<Past Events Details>), and no-card wrapper (<Previous Conversation>)
  const rLegacyStock = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Main prompt\n\n<Past Events Details>\nDetailed event A\n</Past Events Details>\n\n<Previous Conversation>\nOld turn B\n</Previous Conversation>' },
      { role: 'system', memo: 'hypaMemory', content: 'HypaV1 vector recall chunk' },
      { role: 'user', memo: 'u1', removable: true, content: 'hi' },
    ],
    { type: 'model', chatKey: 'c:stockAll', assistConfig: cfgTail, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  assert.equal(rLegacyStock.messages[0].content, 'Main prompt');
  assert.equal(rLegacyStock.messages.some((m) => m.memo === 'hypaMemory'), false);
  const legTail = rLegacyStock.messages[rLegacyStock.messages.length - 1].content;
  assert.ok(legTail.includes('Detailed event A') && legTail.includes('Old turn B') && legTail.includes('HypaV1 vector recall chunk'));
});

// T93. HypaPlus v1.1.0 완벽 호환 (<사건>/<사실> system[0] 후행 병합, 영문 <event time=...>, 레거시 [기억:], [HypaPlus.cached] 보존, M4 $hypaplus_cut 면역)
test('T93: HypaPlus v1.1.0 XML/English/legacy extraction, smart_split node granularity, [HypaPlus.cached] preservation, and M4 $hypaplus_cut immunity', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const makeHpEvent = (i) =>
    `<사건 시간="2026-03-${String(i).padStart(2, '0')} 저녁" 장소="항구 주점" 인물="안젤라, 주인님">\n사건 ${i}번: 항구 지하 창고의 비밀 열쇠와 암호문을 회수하고 밀수단 일당의 동선을 파악했다.\n안젤라: "증거 ${i}번 확보 완료임니다."\n</사건>`;
  const makeHpFact = (i) =>
    `<사실 시간="2026-03-${String(i).padStart(2, '0')}" 아는_인물="안젤라">\n사실 ${i}번: 부두 ${i}번 창고의 비상구는 북쪽 수로와 연결되어 있다.\n</사실>`;

  // 1) Default HypaPlus fallback (appends \n\n<사건>...\n<사실>... directly to system[0]) with smart_split!
  const sysBase = 'You are Angela, an elite maid. Stay completely in character.';
  const nodesT1 = [1, 2, 3, 4, 5, 6, 7, 8].map(makeHpEvent).concat([1, 2, 3, 4].map(makeHpFact)).join('\n');
  const nodesT2 = [1, 2, 3, 4, 5, 6, 9, 10].map(makeHpEvent).concat([1, 2, 3, 5].map(makeHpFact)).join('\n');

  const cfgAuto = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    ltmStrategy: 'auto',
    modules: { lorebookAnchor: true, tailRelocation: true, quantizedWindow: true, systemFreeze: false },
  };
  const r1 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: `${sysBase}\n\n${nodesT1}` },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
      { role: 'user', memo: 'u1', removable: true, content: '부두로 가자.' },
    ],
    { type: 'model', chatKey: 'c:hp1', assistConfig: cfgAuto, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  assert.equal(r1.telemetry.ltmSplitStatus, 'baselined');
  assert.equal(r1.telemetry.ltmSplitCachedCount, 12, 'Single-newline-joined HypaPlus nodes must split cleanly into 12 discrete nodes!');

  const r2 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: `${sysBase}\n\n${nodesT2}` },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
      { role: 'user', memo: 'u1', removable: true, content: '부두로 가자.' },
      { role: 'assistant', memo: 'a1', removable: true, content: '이동합니다.' },
      { role: 'user', memo: 'u2', removable: true, content: '수로를 확인해.' },
    ],
    { type: 'model', chatKey: 'c:hp1', assistConfig: cfgAuto, chatState: r1.nextChatState, modelCtx: gem }
  );
  assert.equal(r2.telemetry.ltmSplitStatus, 'split_delta');
  assert.equal(r2.telemetry.ltmSplitCachedCount, 9);
  assert.equal(r2.telemetry.ltmSplitDeltaCount, 3);
  assert.equal(r2.messages[0].content, `${sysBase}\n\n${nodesT1}`, 'system[0] with HypaPlus baseline must stay 100% byte-identical!');
  const hpTail = r2.messages[r2.messages.length - 1].content;
  assert.ok(hpTail.includes('사건 9번') && hpTail.includes('사건 10번') && hpTail.includes('사실 5번'));
  assert.equal(hpTail.includes('사건 1번'), false);

  // 2) English attribute-bearing <event time=...> + legacy [기억: time=...] in tail mode (while plain <event> schema stays untouched!)
  const cfgTail = { ...cfgAuto, ltmStrategy: 'tail' };
  const rEngLeg = core.applyImplicitCacheAssist(
    [
      {
        role: 'system',
        content:
          'Output schema example: <event>plain schema stays intact</event>\n\n' +
          '<event time="Day 2" location="Lab" characters="Alice">\nAlice activated the reactor.\n</event>\n\n' +
          '[기억: time="Day 1" | location="Hall"\nLegacy HypaPlus memory block.]',
      },
      { role: 'user', memo: 'u1', removable: true, content: 'go' },
    ],
    { type: 'model', chatKey: 'c:hpEng', assistConfig: cfgTail, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  assert.ok(rEngLeg.messages[0].content.includes('<event>plain schema stays intact</event>'), 'Plain unattributed <event> instruction must NOT be stripped');
  assert.equal(rEngLeg.messages[0].content.includes('Alice activated the reactor'), false);
  assert.equal(rEngLeg.messages[0].content.includes('Legacy HypaPlus'), false);
  const engTail = rEngLeg.messages[rEngLeg.messages.length - 1].content;
  assert.ok(engTail.includes('Alice activated the reactor') && engTail.includes('Legacy HypaPlus'));

  // 2b) [HypaPlus.cached] wrapped in [An-chan Static] at byte 0 of system[0] MUST stay strictly pinned
  //     while dynamic [HypaPlus.memory] appended in the SAME system[0] message is still relocated cleanly!
  const cachedStaticBlock = `[An-chan Static]\n${makeHpEvent(1)}\n${makeHpEvent(2)}\n[/An-chan Static]`;
  const dynamicMemBlock = `${makeHpEvent(9)}\n${makeHpFact(5)}`;
  const rHpCached = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: `${cachedStaticBlock}\n\n${dynamicMemBlock}` },
      { role: 'user', memo: 'u1', removable: true, content: '부두로 이동.' },
    ],
    { type: 'model', chatKey: 'c:hpCachedPin', assistConfig: cfgTail, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  assert.ok(rHpCached.messages[0].content.includes('사건 1번') && rHpCached.messages[0].content.includes('사건 2번'), '[HypaPlus.cached] inside [An-chan Static] must stay pinned!');
  assert.equal(rHpCached.messages[0].content.includes('사건 9번'), false, 'Dynamic [HypaPlus.memory] after static block must still be stripped!');
  assert.ok(rHpCached.messages[rHpCached.messages.length - 1].content.includes('사건 9번') && rHpCached.messages[rHpCached.messages.length - 1].content.includes('사실 5번'));

  // 3) M4 Quantized Sliding Window immunity to HypaPlus $hypaplus_cut!
  const fullChatMsgs = Array.from({ length: 40 }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'char',
    chatId: `m_${i}`,
    data: `turn message ${i} ` + 'x'.repeat(80),
  }));
  const chatBeforeCut = { id: 'hpCutRoom', note: '', scriptstate: { $hypaplus_cut: '-99999' }, message: fullChatMsgs.slice(0, 35) };
  const msgsBeforeCut = [
    { role: 'system', content: sysBase },
    ...fullChatMsgs.slice(0, 35).map((m) => ({ role: m.role === 'char' ? 'assistant' : 'user', memo: m.chatId, removable: true, content: m.data })),
  ];
  const m4T1 = core.applyImplicitCacheAssist(msgsBeforeCut, {
    type: 'model',
    chatKey: 'c:hpCut',
    assistConfig: cfgAuto,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: { ...gem, detectedMaxContext: 64000 },
    chatObj: chatBeforeCut,
  });
  // HypaPlus finishes summarizing 0..29 and sets $hypaplus_cut = "30" -> Risu prompt now starts at m_30!
  const chatAfterCut = { id: 'hpCutRoom', note: '', scriptstate: { $hypaplus_cut: '30' }, message: fullChatMsgs };
  const msgsAfterCut = [
    { role: 'system', content: sysBase },
    ...fullChatMsgs.slice(30, 40).map((m) => ({ role: m.role === 'char' ? 'assistant' : 'user', memo: m.chatId, removable: true, content: m.data })),
  ];
  const m4T2 = core.applyImplicitCacheAssist(msgsAfterCut, {
    type: 'model',
    chatKey: 'c:hpCut',
    assistConfig: cfgAuto,
    chatState: m4T1.nextChatState,
    modelCtx: { ...gem, detectedMaxContext: 64000 },
    chatObj: chatAfterCut,
  });
  assert.equal(m4T2.telemetry.windowSkippedLtmCut, true, 'M4 must recognize $hypaplus_cut');
  assert.equal(m4T2.telemetry.windowTrimmedCount, 0, 'M4 must NOT double-trim chat messages after HypaPlus cut!');
  assert.equal(m4T2.nextChatState.inferredCeilingTokens, null, 'M4 must NOT poison inferredCeilingTokens on HypaPlus cut!');
  assert.equal(m4T2.messages.filter((m) => m.removable).length, 10, 'All 10 post-cut messages must remain intact');
});

// T94. JevArchive 2.2.0 완벽 호환 (last_user 앞단 분리로 User_N+Asst_N 캐시 보존 · system 모드 재배치 · Director/Keep 지시문 꼬리 고정 · 빈 유저 안전망)
test('T94: JevArchive 2.2.0 last_user edge extraction preserves User_N+Asst_N KV cache + system mode + Director mutable guard', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfg = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    ltmStrategy: 'auto',
    modules: { lorebookAnchor: true, tailRelocation: true, quantizedWindow: false, systemFreeze: false },
  };
  const jevBlock1 =
    '[Memory]\nPast pieces in original wording, oldest first.\n#12 Alice: "We promised to meet at the lighthouse."\nDirector: Keep pacing tense.\nKeep in the next reply (stated earlier, still true; do not contradict):\n· #12 "meet at the lighthouse"\n[/Memory]';
  const jevBlock2 =
    '[Memory]\nPast pieces in original wording, oldest first.\n#19 Bob: "The lighthouse key is under the mat."\nDirector: Reveal the key.\n[/Memory]';

  // Turn 1: JevArchive injectMode='last_user' prepends [Memory]...[/Memory] onto User_1!
  const r1 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Static RP System Prompt' },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
      { role: 'user', memo: 'u1', removable: true, content: `${jevBlock1}\n\n등대 문 앞에 도착했어.` },
    ],
    { type: 'model', chatKey: 'c:jev1', assistConfig: cfg, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  assert.equal(r1.telemetry.lastUserLtmRelocatedCount, 1);
  const u1Out = r1.messages.find((m) => m.memo === 'u1');
  assert.equal(u1Out.content, '등대 문 앞에 도착했어.', 'User_1 must be restored to pure dialogue!');
  assert.equal(r1.messages[r1.messages.length - 1].memo, 'anchan_assist_tail');
  assert.ok(r1.messages[r1.messages.length - 1].content.includes('meet at the lighthouse'));

  // Turn 2: Risu sends pure User_1 + Asst_1 + JevArchive-prepended User_2 -> User_1 is 100% BYTE-IDENTICAL to Turn 1!
  const r2 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Static RP System Prompt' },
      { role: 'system', memo: 'NewChat', content: '[Start]' },
      { role: 'user', memo: 'u1', removable: true, content: '등대 문 앞에 도착했어.' },
      { role: 'assistant', memo: 'a1', removable: true, content: '차가운 바닷바람이 불어옵니다.' },
      { role: 'user', memo: 'u2', removable: true, content: `${jevBlock2}\n\n매트 밑을 뒤져보자.` },
    ],
    { type: 'model', chatKey: 'c:jev1', assistConfig: cfg, chatState: r1.nextChatState, modelCtx: gem }
  );
  const segs1 = openAiMsgsToGeminiSegments(r1.messages);
  const segs2 = openAiMsgsToGeminiSegments(r2.messages);
  const diff = core.computePrefixDiff(segs1, segs2, { format: 'gemini' });
  // Only the tail message at end of Turn 1 differs; User_1 itself is 100% matched!
  assert.equal(diff.firstDiff.segIndex, segs1.length - 1, 'User_1 must stay 100% byte-identical across turns!');
  assert.equal(diff.causeCode, 'tail_edit');

  // JevArchive injectMode='system' (inserted before last user) -> relocated to role:'user' tail (zero Gemini hoisting!)
  const rSys = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Static RP System Prompt' },
      { role: 'user', memo: 'u1', removable: true, content: '안녕' },
      { role: 'assistant', memo: 'a1', removable: true, content: '반가워' },
      { role: 'system', content: jevBlock1 },
      { role: 'user', memo: 'u2', removable: true, content: '계속해' },
    ],
    { type: 'model', chatKey: 'c:jevSys', assistConfig: { ...cfg, ltmStrategy: 'smart_split' }, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  assert.equal(rSys.messages.filter((m) => m.role === 'system').length, 1, 'JevArchive system block with Director must always relocate to user tail, never freeze!');
  assert.ok(rSys.messages[rSys.messages.length - 1].content.includes('Keep pacing tense'));

  // Empty-user safety guard: if last user content has ONLY [Memory]...[/Memory] with no dialogue, never blank out user message!
  const rEmptyGuard = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Static' },
      { role: 'user', memo: 'u1', removable: true, content: jevBlock1 },
    ],
    { type: 'model', chatKey: 'c:jevEmpty', assistConfig: cfg, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  assert.equal(rEmptyGuard.messages.find((m) => m.memo === 'u1').content, jevBlock1, 'Must never leave last user message empty');
});

// T95. Librarian System 1.6.0 (LIBRA · Flashback · HAYAKU · GRADIA) 동적 블록 재배치 + 캐시 고정 정적 마커 절대 보호
test('T95: Librarian System 1.6.0 dynamic blocks relocated cleanly while CACHE_STATIC / STABLE EVIDENCE blocks stay strictly pinned', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfg = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    ltmStrategy: 'tail',
    modules: { lorebookAnchor: true, tailRelocation: true, quantizedWindow: false, systemFreeze: false },
  };
  const libraStatic = '[LIBRA PROMPT CACHE STABLE EVIDENCE START]\nImmutable canonical evidence turns 1-5.\n[LIBRA PROMPT CACHE STABLE EVIDENCE END]';
  const hayakuStatic = '[HAYAKU_CACHE_STATIC_START v2]\nStatic continuity ledger.\n[HAYAKU_CACHE_STATIC_END]';
  const anchanStatic = '[An-chan Static]\nUser pinned static memory.\n[/An-chan Static]';

  const msgs = [
    {
      role: 'system',
      content: [
        'Base RP Prompt.',
        libraStatic,
        '<LIBRA_CLASSIC_RECALL>\n[RELEVANT HISTORY]\nTurn 4: Met at the square.\n</LIBRA_CLASSIC_RECALL>',
        '<LIBRA_CURRENT_TURN_BRIEF>\nRespond calmly to the accusation.\n</LIBRA_CURRENT_TURN_BRIEF>',
        '[FLASHBACK EVIDENCE]\nTurn 2 quote: "Never trust the duke."\n[/FLASHBACK EVIDENCE]',
        '[HAYAKU CONTINUITY CONTEXT]\nCurrent location: Courtyard.\n[/HAYAKU CONTINUITY CONTEXT]',
        '<GRADIA_EXTERNAL_EVIDENCE>\nNPC mood: guarded.\n</GRADIA_EXTERNAL_EVIDENCE>',
      ].join('\n\n'),
    },
    { role: 'system', content: hayakuStatic },
    { role: 'system', content: anchanStatic },
    { role: 'system', content: '[HAYAKU ACTIVE SCENE HEAD]\nScene 14: Rainy courtyard.' },
    { role: 'system', content: '[LIBRA 장기기억 — 관련 기억만 시간순으로 제공됨]\n- 3일차: 검을 건네받음.' },
    { role: 'system', memo: 'NewChat', content: '[Start]' },
    { role: 'user', memo: 'u1', removable: true, content: '대답해.' },
  ];

  const r1 = core.applyImplicitCacheAssist(msgs, {
    type: 'model',
    chatKey: 'c:lib1',
    assistConfig: cfg,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
  });
  // Static cache blocks MUST stay pinned in system untouched!
  assert.ok(r1.messages[0].content.includes('[LIBRA PROMPT CACHE STABLE EVIDENCE START]'), 'LIBRA static cache block must NOT be moved!');
  assert.equal(r1.messages.some((m) => m.role === 'system' && m.content === hayakuStatic), true, 'HAYAKU_CACHE_STATIC must NOT be moved!');
  assert.equal(r1.messages.some((m) => m.role === 'system' && m.content === anchanStatic), true, '[An-chan Static] must NOT be moved!');
  assert.equal(r1.nextChatState.loreLedger.length, 0, 'M1 must NOT hijack static cache blocks into loreLedger!');

  // Dynamic Librarian blocks MUST all be relocated to role:'user' tail!
  const tail = r1.messages[r1.messages.length - 1];
  assert.equal(tail.role, 'user');
  assert.equal(tail.memo, 'anchan_assist_tail');
  for (const expected of ['Met at the square', 'Respond calmly', 'Never trust the duke', 'Current location: Courtyard', 'NPC mood: guarded', 'Scene 14: Rainy courtyard', '검을 건네받음']) {
    assert.ok(tail.content.includes(expected), `Expected dynamic Librarian block in tail: ${expected}`);
    assert.equal(r1.messages[0].content.includes(expected), false, `Dynamic block must be stripped from system[0]: ${expected}`);
  }
});

// T96. 사용자 커스텀 장기기억 태그·마커 (XML / 브래킷 / START::END / 헤더 프리픽스 / 정규식 메타문자 안전성 / 20개 캡)
test('T96: User-configurable custom LTM rules (XML, bracket, START::END pair, header prefix, regex-safe literals, 20-rule cap)', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  // Regex metacharacters & duplicates & cap > 20
  const noisyRules = [
    '<custom_mem>',
    '[Dusk.memory (v2)+?]',
    '<!-- MEM_START --> :: <!-- MEM_END -->',
    '### Past Recall',
    '<custom_mem>', // duplicate
    'x', // too short (<2)
    ...Array.from({ length: 25 }, (_, i) => `<extra_tag_${i}>`),
  ];
  const norm = core.normalizeCustomLtmRules(noisyRules);
  assert.equal(norm.length, 20, 'Custom LTM rules must cap strictly at 20');
  assert.equal(norm[0], '<custom_mem>');
  assert.equal(norm[1], '[Dusk.memory (v2)+?]');

  const cfg = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    ltmStrategy: 'tail',
    customLtmRules: norm.slice(0, 4),
    modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false },
  };

  const r = core.applyImplicitCacheAssist(
    [
      {
        role: 'system',
        content: [
          'Core System Rules.',
          '<custom_mem>\nCustom XML memory entry alpha.\n</custom_mem>',
          '<!-- MEM_START -->\nExplicit pair delimiter memory beta.\n<!-- MEM_END -->',
          '### Past Recall\nPrefix header recalled event gamma.',
          '### Static Character Guide\nNever remove this static section.',
        ].join('\n\n'),
      },
      { role: 'system', content: '[Dusk.memory (v2)+?]\nStandalone bracket memory delta.' },
      { role: 'user', memo: 'u1', removable: true, content: '다음 행동은?' },
    ],
    { type: 'model', chatKey: 'c:custom', assistConfig: cfg, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );

  assert.ok(r.messages[0].content.includes('Core System Rules.'));
  assert.ok(r.messages[0].content.includes('Static Character Guide'), 'Adjacent non-LTM section must NEVER be swallowed!');
  assert.equal(r.messages[0].content.includes('alpha'), false);
  assert.equal(r.messages[0].content.includes('beta'), false);
  assert.equal(r.messages[0].content.includes('gamma'), false);
  assert.equal(r.messages.some((m) => m.role === 'system' && m.content.includes('delta')), false);
  const tail = r.messages[r.messages.length - 1].content;
  assert.ok(tail.includes('alpha') && tail.includes('beta') && tail.includes('gamma') && tail.includes('delta'));
  assert.equal(core.looksLikeDynamicMemoryDiff('old', 'new [Dusk.memory (v2)+?] text', cfg.customLtmRules), true);
});

// T97. 미등록 LTM 플러그인 제로설정 자동 감지 (sys0 후행 접미사 · 반복 변동 보조 pre system · 리롤/로어북/캐릭터설명/프리셋교체 안전망)
test('T97: Zero-config autoDetectUnknownLtm heals unknown sys0-suffix & secondary-pre LTM without false positives on lore, rerolls, or T80 cards', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfg = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    autoDetectUnknownLtm: true,
    modules: { lorebookAnchor: true, tailRelocation: true, quantizedWindow: false, systemFreeze: false },
  };
  const staticSys = 'You are an expert narrator guiding a dark fantasy chronicle across the northern kingdom. '.repeat(5);

  // 1) Unknown LTM plugin appends \n\n★ UnknownPluginMem ... to system[0] across Turns 1 -> 2 -> 3
  const unk1 = '★ SecretPlugin Memory Log:\nEntry A: The knight visited the old forge and bought a silver dagger.';
  const unk2 = '★ SecretPlugin Memory Log:\nEntry B: The merchant warned about bandits near the eastern bridge.';
  const unk3 = '★ SecretPlugin Memory Log:\nEntry C: The tavern keeper revealed the hidden cellar staircase.';

  const s1 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: `${staticSys}\n\n${unk1}` }, { role: 'user', memo: 'u1', removable: true, content: 't1' }],
    { type: 'model', chatKey: 'c:unkSys0', assistConfig: cfg, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  assert.equal(s1.telemetry.autoDetectedLtmCount, 0);

  // Same-turn reroll (same u1) must NOT advance confirmCount!
  const s1Reroll = core.applyImplicitCacheAssist(
    [{ role: 'system', content: `${staticSys}\n\n${unk2}` }, { role: 'user', memo: 'u1', removable: true, content: 't1' }],
    { type: 'model', chatKey: 'c:unkSys0', assistConfig: cfg, chatState: s1.nextChatState, modelCtx: gem }
  );
  assert.equal(s1Reroll.telemetry.autoDetectedLtmCount, 0, 'Same-turn reroll must NOT trigger auto-detect');

  // Turn 2 (new distinct turn u2): records candidate (confirmCount=1, does not strip yet on 1st edit)
  const s2 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: `${staticSys}\n\n${unk2}` },
      { role: 'user', memo: 'u1', removable: true, content: 't1' },
      { role: 'assistant', memo: 'a1', removable: true, content: 'r1' },
      { role: 'user', memo: 'u2', removable: true, content: 't2' },
    ],
    { type: 'model', chatKey: 'c:unkSys0', assistConfig: cfg, chatState: s1.nextChatState, modelCtx: gem }
  );
  assert.equal(s2.telemetry.autoDetectedLtmCount, 0);
  assert.equal(s2.nextChatState.sys0SuffixTracker.confirmCount, 1);

  // Turn 3 (new distinct turn u3): confirmed! Strips suffix, keeps staticSys 100% pure, relocates unk3 to user tail!
  const s3 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: `${staticSys}\n\n${unk3}` },
      { role: 'user', memo: 'u1', removable: true, content: 't1' },
      { role: 'assistant', memo: 'a1', removable: true, content: 'r1' },
      { role: 'user', memo: 'u2', removable: true, content: 't2' },
      { role: 'assistant', memo: 'a2', removable: true, content: 'r2' },
      { role: 'user', memo: 'u3', removable: true, content: 't3' },
    ],
    { type: 'model', chatKey: 'c:unkSys0', assistConfig: cfg, chatState: s2.nextChatState, modelCtx: gem }
  );
  assert.equal(s3.telemetry.autoDetectedLtmCount, 1);
  assert.equal(s3.messages[0].content, staticSys, 'Confirmed auto-detected suffix must leave static system[0] 100% intact!');
  assert.ok(s3.messages[s3.messages.length - 1].content.includes('hidden cellar staircase'));

  // Preset edit changes staticSys -> immediately resets tracker without stripping!
  const editedSys = 'Brand new sci-fi preset prompt replacing the fantasy chronicle completely. '.repeat(5);
  const s4Edit = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: `${editedSys}\n\n${unk3}` },
      { role: 'user', memo: 'u4', removable: true, content: 't4' },
    ],
    { type: 'model', chatKey: 'c:unkSys0', assistConfig: cfg, chatState: s3.nextChatState, modelCtx: gem }
  );
  assert.equal(s4Edit.telemetry.autoDetectedLtmCount, 0, 'Edited system prefix must immediately reset sys0SuffixTracker');
  assert.equal(s4Edit.messages[0].content, `${editedSys}\n\n${unk3}`);

  // 2) Unknown standalone secondary pre system slot mutating substantially across Turns 1 -> 2 -> 3
  //    while Character Description HP tick in slot 1 is strictly protected!
  const makeCard = (hp) => `Character Description: Angela is a sharp-tongued maid.\nCurrent HP: ${hp}/100.`;
  const makeUnkSlot = (txt) => `★ OrbitRecall Slot:\n${txt}`;
  const runPreTurn = (st, turnN, hp, txt) =>
    core.applyImplicitCacheAssist(
      [
        { role: 'system', content: staticSys },
        { role: 'system', content: makeCard(hp) },
        { role: 'system', content: makeUnkSlot(txt) },
        { role: 'system', memo: 'NewChat', content: '[Start]' },
        { role: 'user', memo: `u${turnN}`, removable: true, content: `turn ${turnN}` },
      ],
      { type: 'model', chatKey: 'c:unkPre', assistConfig: cfg, chatState: st, modelCtx: gem }
    );
  const p1 = runPreTurn(core.createEmptyChatAssistState(), 1, 100, 'Alpha memory recalled from early village battle with dragon.');
  const p2 = runPreTurn(p1.nextChatState, 2, 95, 'Beta memory recalled from harbor negotiation with the smuggler guild captain.');
  const p3 = runPreTurn(p2.nextChatState, 3, 90, 'Gamma memory recalled from midnight tower library cipher decoding sequence.');
  assert.equal(p3.telemetry.autoDetectedLtmCount, 1, 'Repeatedly mutating unknown secondary pre slot must auto-relocate on Turn 3');
  assert.equal(p3.messages.some((m) => m.role === 'system' && m.content.includes('Current HP: 90/100')), true, 'Character Description HP tick must NEVER be falsely relocated!');
  assert.equal(p3.messages.some((m) => m.role === 'system' && m.content.includes('OrbitRecall')), false);
  assert.ok(p3.messages[p3.messages.length - 1].content.includes('midnight tower library'));

  // 3) Known M1 dynamic lorebook appended to system[0] must NOT be stolen by sys0SuffixTracker!
  const lore1 = { id: 'l1', comment: 'Lore 1', alwaysActive: false, mode: 'normal', content: 'Lore Alpha: The crimson moon rises every seventh winter across the valley.' };
  const lore2 = { id: 'l2', comment: 'Lore 2', alwaysActive: false, mode: 'normal', content: 'Lore Beta: Silver bells chime inside the sunken cathedral at dusk.' };
  const lore3 = { id: 'l3', comment: 'Lore 3', alwaysActive: false, mode: 'normal', content: 'Lore Gamma: Ancient clockwork golems guard the subterranean archive.' };
  let lSt = core.createEmptyChatAssistState();
  const loreChatHist = [];
  for (const [idx, lb] of [lore1, lore2, lore3].entries()) {
    if (idx > 0) loreChatHist.push({ role: 'assistant', memo: `la${idx}`, removable: true, content: `reply ${idx}` });
    loreChatHist.push({ role: 'user', memo: `lu${idx + 1}`, removable: true, content: `go ${idx + 1}` });
    const lr = core.applyImplicitCacheAssist(
      [{ role: 'system', content: `${staticSys}\n\n${lb.content}` }, ...loreChatHist],
      { type: 'model', chatKey: 'c:loreSafe', assistConfig: cfg, chatState: lSt, modelCtx: gem, lorebookEntries: [lore1, lore2, lore3] }
    );
    assert.equal(lr.telemetry.autoDetectedLtmCount, 0, 'Known M1 lorebooks must NEVER be stolen by autoDetectUnknownLtm!');
    lSt = lr.nextChatState;
  }
  assert.equal(lSt.loreLedger.length, 3, 'All 3 dynamic lorebooks must be properly anchored in M1 loreLedger');

  // Even when M1 is OFF, sys0SuffixTracker must still recognize known lorebooks and NOT treat them as unknown LTM!
  const cfgM1Off = { ...cfg, modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false } };
  let lStOff = core.createEmptyChatAssistState();
  const loreChatHistOff = [];
  for (const [idx, lb] of [lore1, lore2, lore3].entries()) {
    if (idx > 0) loreChatHistOff.push({ role: 'assistant', memo: `oa${idx}`, removable: true, content: `reply ${idx}` });
    loreChatHistOff.push({ role: 'user', memo: `ou${idx + 1}`, removable: true, content: `go ${idx + 1}` });
    const lrOff = core.applyImplicitCacheAssist(
      [{ role: 'system', content: `${staticSys}\n\n${lb.content}` }, ...loreChatHistOff],
      { type: 'model', chatKey: 'c:loreSafeM1Off', assistConfig: cfgM1Off, chatState: lStOff, modelCtx: gem, lorebookEntries: [lore1, lore2, lore3] }
    );
    assert.equal(lrOff.telemetry.autoDetectedLtmCount, 0, 'Even with M1 OFF, known lorebooks must NEVER be stolen by sys0SuffixTracker!');
    lStOff = lrOff.nextChatState;
  }
});

// T98. M2 smart_split ↔ M3 systemFreeze & M1 lorebookAnchor 공존 + M4 순정 HypaV3 컷 면역 + 60KB 저장소 캡
test('T98: M2 smart_split coexists cleanly with M1 & M3 rebaseline sync + M4 HypaV3 cut immunity + 60KB storage trim', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const makeSum = (n) => `[Summary #${n}] 황혼의 탑 ${n}층에서 일어난 사건을 상세하게 기록한 장기기억 단락입니다. `.repeat(7);
  const wrapHypa = (nums) => `<Past Events Summary>\n${nums.map(makeSum).join('\n\n')}\n</Past Events Summary>`;

  const cfgAll = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    ltmStrategy: 'auto',
    systemFreezeMaxDiffPct: 15,
    modules: { lorebookAnchor: true, tailRelocation: true, quantizedWindow: true, systemFreeze: true },
  };
  const staticSys = 'Static World Instructions. '.repeat(25);

  // Turn 1: inline HypaV3 inside system[0] + clock 10:00
  const t1 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: `${staticSys}\nClock: 10:00\n\n${wrapHypa([1, 2, 3, 4, 5, 6, 7, 8])}` },
      { role: 'user', memo: 'u1', removable: true, content: 'hi' },
    ],
    { type: 'model', chatKey: 'c:m2m3', assistConfig: cfgAll, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  // Turn 2: HypaV3 swaps 1 summary + clock ticks 10:05 -> M2 restores frozen LTM, M3 freezes clock + sends clock delta!
  const t2 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: `${staticSys}\nClock: 10:05\n\n${wrapHypa([1, 2, 3, 4, 5, 6, 7, 9])}` },
      { role: 'user', memo: 'u1', removable: true, content: 'hi' },
      { role: 'assistant', memo: 'a1', removable: true, content: 'ok' },
      { role: 'user', memo: 'u2', removable: true, content: 'next' },
    ],
    { type: 'model', chatKey: 'c:m2m3', assistConfig: cfgAll, chatState: t1.nextChatState, modelCtx: gem }
  );
  assert.equal(t2.messages[0].content, t1.messages[0].content, 'Combined M2 smart_split + M3 systemFreeze keeps system[0] 100% byte-identical!');
  assert.ok(t2.messages[t2.messages.length - 1].content.includes('[Summary #9]'));
  assert.ok(t2.messages[t2.messages.length - 1].content.includes('10:05'));

  // Turn 3: HypaV3 undergoes major scene jump (auto-rebaselines!) -> M3 must sync and NOT revert system[0] to old LTM!
  const freshHypa = wrapHypa([1, 20, 21, 22, 23, 24, 25, 26]);
  const t3 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: `${staticSys}\nClock: 10:10\n\n${freshHypa}` },
      { role: 'user', memo: 'u1', removable: true, content: 'hi' },
      { role: 'assistant', memo: 'a1', removable: true, content: 'ok' },
      { role: 'user', memo: 'u2', removable: true, content: 'next' },
      { role: 'assistant', memo: 'a2', removable: true, content: 'ok2' },
      { role: 'user', memo: 'u3', removable: true, content: 'jump' },
    ],
    { type: 'model', chatKey: 'c:m2m3', assistConfig: cfgAll, chatState: t2.nextChatState, modelCtx: gem }
  );
  assert.equal(t3.telemetry.ltmSplitStatus, 'rebaselined');
  assert.ok(t3.messages[0].content.includes('[Summary #26]'), 'M3 must sync on M2 smart_split rebaseline and NEVER revert fresh LTM!');

  // Storage trimming under 60KB cap with huge ltmFrozenSlots
  const bloatedStates = new Map();
  for (let i = 0; i < 4; i++) {
    const st = core.createEmptyChatAssistState();
    st.updatedAt = 1000 + i;
    st.ltmFrozenSlots = { 'standalone:0:supaMemory': { baselineText: 'X'.repeat(28000), itemHashes: ['a', 'b'], itemCount: 2, turnsSinceBaseline: 1, updatedAt: 1000 + i } };
    bloatedStates.set(`room_${i}`, st);
  }
  const trimmed = core.trimAssistStateMapForStorage(bloatedStates, 60000);
  assert.ok(Buffer.byteLength(JSON.stringify(trimmed), 'utf8') <= 60000, 'trimAssistStateMapForStorage must strictly enforce 60KB cap even with large ltmFrozenSlots');
});

// T99. M4 순정 HypaV3 요약 컷 면역 (supaMemory 존재 + maxContext 여유 시 4턴 이상 앞점프 이중 절삭 차단)
test('T99: M4 skips reactive double-trim when stock HypaV3 summarizes and jumps front chat index below maxContext', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true, detectedMaxContext: 64000 };
  const cfg = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: true, systemFreeze: false },
  };
  const allChat = Array.from({ length: 20 }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'char',
    chatId: `hv_${i}`,
    data: `message ${i} content here`,
  }));
  const r1 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Sys' },
      { role: 'system', memo: 'supaMemory', content: '<Past Events Summary>\nOld summary.\n</Past Events Summary>' },
      ...allChat.slice(0, 14).map((m) => ({ role: m.role === 'char' ? 'assistant' : 'user', memo: m.chatId, removable: true, content: m.data })),
    ],
    { type: 'model', chatKey: 'c:hvCut', assistConfig: cfg, chatState: core.createEmptyChatAssistState(), modelCtx: gem, chatObj: { id: 'hv', message: allChat.slice(0, 14) } }
  );
  // HypaV3 summarizes hv_0..hv_5 and passes hv_6..hv_19
  const r2 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Sys' },
      { role: 'system', memo: 'supaMemory', content: '<Past Events Summary>\nOld summary.\n\nNew summary.\n</Past Events Summary>' },
      ...allChat.slice(6, 20).map((m) => ({ role: m.role === 'char' ? 'assistant' : 'user', memo: m.chatId, removable: true, content: m.data })),
    ],
    { type: 'model', chatKey: 'c:hvCut', assistConfig: cfg, chatState: r1.nextChatState, modelCtx: gem, chatObj: { id: 'hv', message: allChat } }
  );
  assert.equal(r2.telemetry.windowSkippedLtmCut, true);
  assert.equal(r2.telemetry.windowTrimmedCount, 0);
  assert.equal(r2.messages.filter((m) => m.removable).length, 14);
});

// T100. 감시관(Monitor) 범용 LTM 진단 강화 (dynamic_memory 분류 · LIBRA 내부 파이프라인 & HypaPlus 요약기 보조 분리 · 안전 구조 스니펫)
test('T100: Monitor classifies HypaV3/HypaPlus/JevArchive/Librarian/custom breaks as dynamic_memory & isolates HypaPlus/LIBRA aux calls', () => {
  const makePairDiff = (a, b, customRules) =>
    core.computePrefixDiff(
      [{ index: 0, role: 'system', label: 'System', text: `Static Head.\n\n${a}` }, { index: 1, role: 'user', label: 'user #1', text: 'hi' }],
      [{ index: 0, role: 'system', label: 'System', text: `Static Head.\n\n${b}` }, { index: 1, role: 'user', label: 'user #1', text: 'hi' }],
      { format: 'gemini', customLtmRules: customRules }
    );

  assert.equal(makePairDiff('<Past Events Summary>\nA\n</Past Events Summary>', '<Past Events Summary>\nB\n</Past Events Summary>').causeCode, 'dynamic_memory');
  assert.equal(makePairDiff('<사건 시간="1일차">A</사건>', '<사건 시간="2일차">B</사건>').causeCode, 'dynamic_memory');
  assert.equal(makePairDiff('[Memory]\n#1 A\n[/Memory]', '[Memory]\n#2 B\n[/Memory]').causeCode, 'dynamic_memory');
  assert.equal(makePairDiff('[FLASHBACK EVIDENCE]\nA\n[/FLASHBACK EVIDENCE]', '[FLASHBACK EVIDENCE]\nB\n[/FLASHBACK EVIDENCE]').causeCode, 'dynamic_memory');
  assert.equal(makePairDiff('<LIBRA_CLASSIC_RECALL>\nA\n</LIBRA_CLASSIC_RECALL>', '<LIBRA_CLASSIC_RECALL>\nB\n</LIBRA_CLASSIC_RECALL>').causeCode, 'dynamic_memory');
  assert.equal(makePairDiff('<my_custom_ltm>A</my_custom_ltm>', '<my_custom_ltm>B</my_custom_ltm>', ['<my_custom_ltm>']).causeCode, 'dynamic_memory');

  // HypaPlus summarizer & LIBRA internal pipeline isolated as aux plugin calls
  const hpSumReq = core.classifyAndExtractRequest(
    JSON.stringify({
      model: 'gemini-3.8-flash',
      messages: [
        { role: 'user', content: '# System Role\n- You will be given a portion of a roleplay log. Your task is to compress and summarize the log into structured memory records.' },
      ],
    }),
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent'
  );
  assert.equal(hpSumReq.isLikelyMain, false, 'HypaPlus summarizer must be classified as aux');
  assert.equal(hpSumReq.pluginSig.familySlug, 'hypaplus');

  const libraInternal = core.classifyAndExtractRequest(
    JSON.stringify({
      model: 'gemini-3.8-flash',
      messages: [
        { role: 'system', content: 'You are executing an internal LIBRA long-term-memory analysis pipeline.' },
        { role: 'user', content: 'Five-turn evidence...' },
      ],
    }),
    'https://proxy.test/v1/chat/completions'
  );
  assert.equal(libraInternal.isLikelyMain, false, 'LIBRA internal pipeline must be classified as aux');
  assert.equal(core.isSafeStructuralSnippet('[FLASHBACK EVIDENCE]'), true);
  assert.equal(core.isSafeStructuralSnippet('<Past Events Summary>'), true);
});

// T101. 폐루프 실행 순서 역전 감지기 (buildAssistEmitFingerprint + detectPostAssistOrderDrift: 4종 역전 포착 + smart_split 0 오탐)
test('T101: Closed-loop detectPostAssistOrderDrift catches post-Anchan LTM injections with zero false positives on smart_split baselines', () => {
  const ts = 1764300000000;
  // 1) An-chan emitted clean system (no LTM) -> HypaPlus ran AFTER An-chan and appended <사건> to system!
  const snapClean = core.buildAssistEmitFingerprint(
    [
      { role: 'system', content: 'Static system prompt.' },
      { role: 'user', memo: 'u1', removable: true, content: 'hello' },
    ],
    { ts, chatKey: 'room1' }
  );
  const httpAfterHypa = {
    isError: false,
    isLikelyMain: true,
    chatKey: 'room1',
    ts: ts + 1500,
    segments: [
      { role: 'system', text: 'Static system prompt.\n\n<사건 시간="2026-03-01" 장소="성" 인물="엘리">\n엘리가 왕관의 비밀을 알게 되었다.\n</사건>' },
      { role: 'user', text: 'hello' },
    ],
  };
  const d1 = core.detectPostAssistOrderDrift(snapClean, httpAfterHypa);
  assert.equal(d1.drifted, true);
  assert.equal(d1.reason, 'system_ltm_after_anchan');
  assert.equal(d1.detectedLabel, 'HypaPlus');

  // 2) Unknown closed-source plugin appended +350 chars to system AFTER An-chan (no known tag!) -> still caught!
  const httpAfterUnknown = {
    isError: false,
    isLikelyMain: true,
    chatKey: 'room1',
    ts: ts + 1500,
    segments: [
      { role: 'system', text: 'Static system prompt.\n\n' + 'Unrecognized plugin memory payload sentence. '.repeat(12) },
      { role: 'user', text: 'hello' },
    ],
  };
  const dUnk = core.detectPostAssistOrderDrift(snapClean, httpAfterUnknown);
  assert.equal(dUnk.drifted, true);
  assert.equal(dUnk.reason, 'system_grew_after_anchan');

  // 3) Another plugin injected a block AFTER An-chan's [An-chan Context Reference] tail!
  const snapWithTail = core.buildAssistEmitFingerprint(
    [
      { role: 'system', content: 'Static system prompt.' },
      { role: 'user', content: 'hello' },
      { role: 'user', memo: 'anchan_assist_tail', content: '[An-chan Context Reference — apply]\n\n[Scene Note]\nDepth 1' },
    ],
    { ts, chatKey: 'room1' }
  );
  const httpPostTail = {
    isError: false,
    isLikelyMain: true,
    chatKey: 'room1',
    ts: ts + 1000,
    segments: [
      { role: 'system', text: 'Static system prompt.' },
      { role: 'user', text: 'hello' },
      { role: 'user', text: '[An-chan Context Reference — apply]\n\n[Scene Note]\nDepth 1' },
      { role: 'system', text: '[Memory]\nInjected after An-chan tail by late JevArchive.\n[/Memory]' },
    ],
  };
  const dPostTail = core.detectPostAssistOrderDrift(snapWithTail, httpPostTail);
  assert.equal(dPostTail.drifted, true);
  assert.equal(dPostTail.reason, 'post_tail_injection');

  // 4) ZERO false positive when smart_split intentionally kept a HypaV3 baseline inside system!
  const snapSmartSplit = core.buildAssistEmitFingerprint(
    [
      { role: 'system', content: 'Static system prompt.\n\n<Past Events Summary>\nBaseline memory item 1\n\nBaseline memory item 2\n</Past Events Summary>' },
      { role: 'user', content: 'hello' },
      { role: 'user', memo: 'anchan_assist_tail', content: '[An-chan Context Reference — apply]\n\n[Memory Delta]\nNew item 3' },
    ],
    { ts, chatKey: 'room1' }
  );
  const httpSmartSplit = {
    isError: false,
    isLikelyMain: true,
    chatKey: 'room1',
    ts: ts + 1000,
    segments: [
      { role: 'system', text: 'Static system prompt.\n\n<Past Events Summary>\nBaseline memory item 1\n\nBaseline memory item 2\n</Past Events Summary>' },
      { role: 'user', text: 'hello' },
      { role: 'user', text: '[An-chan Context Reference — apply]\n\n[Memory Delta]\nNew item 3' },
    ],
  };
  const dClean = core.detectPostAssistOrderDrift(snapSmartSplit, httpSmartSplit);
  assert.equal(dClean.drifted, false, 'Intentional smart_split baseline in system must NEVER falsely trigger drift');
});

// T102. VM 런타임 우선순위 엔진 (공식 RisuAI live Set): 부팅 지연 재배치 + fetchLogs 드리프트 자동 재배치 + 수동 [맨 뒤로 밀기] 버튼
await asyncTest('T102: VM Priority Engine (startup settle + closed-loop fetchLogs drift auto-promotion + manual promote button)', async () => {
  const gemChat = {
    id: 'roomPrio',
    note: '',
    message: [
      { role: 'user', chatId: 'u1', data: '안녕' },
      { role: 'char', chatId: 'a1', data: '반갑습니다', generationInfo: { model: 'gemini-4-carbon', maxContext: 64000 } },
    ],
  };
  const persistedOn = JSON.stringify({
    schemaVersion: 2,
    config: { ...core.createDefaultAssistConfig(), enabled: true, ltmStrategy: 'tail' },
    chatStates: {},
  });

  // 1) Startup settlement: An-chan boots with enabled:true -> slow FakeHypaPlus registers at +1000ms -> +2500ms settle puts An-chan LAST!
  const h = createMockRuntimeHarness({
    chatObj: gemChat,
    initialPluginStorage: { anchan_cache_guard_assist_v1: persistedOn },
  });
  await h.bootSettle();
  const fakeHypaPlus = (msgs) => {
    const out = msgs.map((m) => ({ ...m }));
    out[0].content += '\n\n<사건 시간="1일차" 장소="성" 인물="안젤라">\n느리게 부팅된 HypaPlus가 주입한 기억.\n</사건>';
    return out;
  };
  // FakeHypaPlus registers AFTER An-chan -> initially [An-chan, FakeHypaPlus]
  h.addExternalBeforeRequest(fakeHypaPlus);
  assert.equal(h.getBeforeRequestSetOrder().indexOf(fakeHypaPlus), 1, 'Before settle, FakeHypaPlus is behind An-chan');

  // Advance +2600ms -> startup_settle_1 moves An-chan to the END of Set!
  await h.advanceTime(2600);
  const orderAfterSettle = h.getBeforeRequestSetOrder();
  assert.equal(orderAfterSettle.length, 2);
  assert.equal(orderAfterSettle[0], fakeHypaPlus, 'After startup settle, FakeHypaPlus MUST run FIRST');

  // Live Set execution now sees FakeHypaPlus's <사건> and relocates it cleanly to role:'user' tail!
  const outT1 = await h.runBeforeRequestLiveSet(
    [
      { role: 'system', content: 'Static System Prompt' },
      { role: 'user', memo: 'u1', removable: true, content: '안녕' },
    ],
    'model'
  );
  assert.equal(outT1[0].content, 'Static System Prompt', 'An-chan ran AFTER FakeHypaPlus and stripped <사건> from system[0]!');
  assert.ok(outT1[outT1.length - 1].content.includes('느리게 부팅된 HypaPlus가 주입한 기억'));

  // 2) Late mid-session plugin registers AFTER startup settle -> Turn 1 drift caught via fetchLogs -> auto-promoted for Turn 2!
  const fakeLateJev = (msgs) => {
    const out = msgs.map((m) => ({ ...m }));
    out.splice(out.length - 1, 0, {
      role: 'system',
      content: '[Memory]\nLate-enabled JevArchive injected after An-chan on Turn 1.\n[/Memory]',
    });
    return out;
  };
  h.addExternalBeforeRequest(fakeLateJev);
  // Advance past settle #2 (+6500ms) so we specifically test fetchLogs closed-loop recovery!
  await h.advanceTime(12000);
  // Register fakeLateJev again AFTER settle #2 so it's strictly behind An-chan
  h.removeExternalBeforeRequest(fakeLateJev);
  h.addExternalBeforeRequest(fakeLateJev);
  assert.equal(h.getBeforeRequestSetOrder()[h.getBeforeRequestSetOrder().length - 1], fakeLateJev);

  // Turn 1 runs [FakeHypaPlus, An-chan, FakeLateJev] -> FakeLateJev slips in AFTER An-chan!
  const turn1Out = await h.runBeforeRequestLiveSet(
    [
      { role: 'system', content: 'Static System Prompt' },
      { role: 'user', memo: 'u1', removable: true, content: '안녕' },
      { role: 'assistant', memo: 'a1', removable: true, content: '반갑습니다' },
      { role: 'user', memo: 'u2', removable: true, content: '계속해' },
    ],
    'model'
  );
  assert.equal(turn1Out.some((m) => m.role === 'system' && m.content.includes('Late-enabled JevArchive')), true);

  // Feed actual HTTP request from turn1Out into fetchLogs & scan -> An-chan detects drift & auto-promotes to tail!
  const geminiBody = JSON.stringify({
    systemInstruction: { parts: turn1Out.filter((m) => m.role === 'system').map((m) => ({ text: m.content })) },
    contents: turn1Out.filter((m) => m.role !== 'system').map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
  });
  h.setFetchLogs([
    {
      url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent',
      status: 200,
      body: geminiBody,
      response: JSON.stringify({ usageMetadata: { promptTokenCount: 5000, cachedContentTokenCount: 0, candidatesTokenCount: 50 } }),
    },
  ]);
  await h.advanceTime(9000); // past 8s cooldown
  await h.triggerScanViaOutputHook();
  const orderAfterDrift = h.getBeforeRequestSetOrder();
  assert.notEqual(orderAfterDrift[orderAfterDrift.length - 1], fakeLateJev, 'Closed-loop fetchLogs drift must promote An-chan behind FakeLateJev!');

  // Turn 2 now runs [FakeHypaPlus, FakeLateJev, An-chan] -> BOTH LTM plugins relocated cleanly!
  const turn2Out = await h.runBeforeRequestLiveSet(
    [
      { role: 'system', content: 'Static System Prompt' },
      { role: 'user', memo: 'u1', removable: true, content: '안녕' },
      { role: 'assistant', memo: 'a1', removable: true, content: '반갑습니다' },
      { role: 'user', memo: 'u2', removable: true, content: '계속해' },
    ],
    'model'
  );
  assert.equal(turn2Out.filter((m) => m.role === 'system').length, 1, 'After auto-promotion, ALL LTM system blocks are relocated to user tail!');
  assert.ok(turn2Out[turn2Out.length - 1].content.includes('Late-enabled JevArchive'));

  // 3) Manual [지금 맨 뒤로 밀기] button works immediately even if another plugin jumped behind An-chan!
  const anotherLate = (msgs) => msgs;
  h.addExternalBeforeRequest(anotherLate);
  assert.equal(h.getBeforeRequestSetOrder()[h.getBeforeRequestSetOrder().length - 1], anotherLate);
  await h.openDashboard();
  await h.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'assist').dispatch('click');
  await h.flushMicrotasks();
  await h.mockDocument.getElementById('ag-assist-promote-tail').dispatch('click');
  await h.flushMicrotasks();
  assert.notEqual(h.getBeforeRequestSetOrder()[h.getBeforeRequestSetOrder().length - 1], anotherLate, 'Manual promote button must move An-chan to very end of Set');

  await h.triggerUnload();
});

// T103. VM 옵트인 2-Pass live Set 즉시 양보 + 스냅샷 호스트 자동 폴백 + UI 커스텀 LTM 마커/전략 저장 라운드트립
await asyncTest('T103: VM opt-in 2-Pass live Set tail-yield on Turn 1 + snapshot-host auto-fallback + custom LTM UI persistence', async () => {
  const gemChat = {
    id: 'roomYield',
    note: '',
    message: [{ role: 'char', chatId: 'a1', data: 'hi', generationInfo: { model: 'gemini-4-carbon', maxContext: 64000 } }],
  };
  const h = createMockRuntimeHarness({ chatObj: gemChat });
  await h.bootSettle();
  await h.openDashboard();
  await h.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'assist').dispatch('click');
  await h.flushMicrotasks();

  // Enable master + 2-Pass yield + set custom LTM rules + switch strategy to tail via UI!
  await h.mockDocument.getElementById('ag-assist-enabled').dispatch('change', { checked: true });
  await h.flushMicrotasks();
  await h.mockDocument.getElementById('ag-assist-ltm-strategy').dispatch('change', { value: 'tail' });
  await h.flushMicrotasks();
  await h.mockDocument.getElementById('ag-assist-inflight-yield').dispatch('change', { checked: true });
  await h.flushMicrotasks();
  const ta = h.mockDocument.getElementById('ag-assist-custom-ltm');
  ta.value = '<vault_mem>\n[VaultCard]';
  await h.mockDocument.getElementById('ag-assist-save-custom-ltm').dispatch('click');
  await h.flushMicrotasks();

  // Register a late custom LTM plugin BEHIND An-chan
  let customPluginRuns = 0;
  const fakeVault = (msgs) => {
    customPluginRuns++;
    const out = msgs.map((m) => ({ ...m }));
    out[0].content += '\n\n<vault_mem>\nCustom vault memory injected behind An-chan!\n</vault_mem>';
    return out;
  };
  h.addExternalBeforeRequest(fakeVault);
  assert.equal(h.getBeforeRequestSetOrder()[1], fakeVault);

  // Live Set Turn 1: An-chan Pass 1 yields -> fakeVault runs -> An-chan Pass 2 runs ON THE EXACT SAME TURN 1!
  const outSameTurn = await h.runBeforeRequestLiveSet(
    [
      { role: 'system', content: 'Static System' },
      { role: 'user', memo: 'u1', removable: true, content: 'go' },
    ],
    'model'
  );
  assert.equal(customPluginRuns, 1, 'Competing plugin runs exactly once');
  assert.equal(outSameTurn[0].content, 'Static System', '2-Pass live Set yield must catch & relocate late plugin on the VERY SAME Turn 1!');
  assert.ok(outSameTurn[outSameTurn.length - 1].content.includes('Custom vault memory injected behind An-chan!'));

  // Verify persistence in pluginStorage
  const saved = JSON.parse(h.pluginStorageMap.get('anchan_cache_guard_assist_v1') || '{}');
  assert.deepEqual(saved.config.customLtmRules, ['<vault_mem>', '[VaultCard]']);
  assert.equal(saved.config.ltmStrategy, 'tail');
  assert.equal(saved.config.inFlightTailYield, true);

  // Snapshot-iterating host fallback: re-arm yield, run via snapshot iteration (Pass 2 does not fire on T1) ->
  // advance > 45s -> T2 detects snapshot host and executes assist immediately without skipping!
  await h.mockDocument.getElementById('ag-assist-promote-tail').dispatch('click');
  await h.flushMicrotasks();
  const snapT1 = await h.runBeforeRequestSnapshot(
    [
      { role: 'system', content: 'Static System\n\n<vault_mem>\nSnapshot test 1\n</vault_mem>' },
      { role: 'user', memo: 'u1', removable: true, content: 'go' },
    ],
    'model'
  );
  assert.ok(snapT1[0].content.includes('Snapshot test 1'), 'Pass 1 on snapshot host passes through safely');
  await h.advanceTime(50000);
  const snapT2 = await h.runBeforeRequestSnapshot(
    [
      { role: 'system', content: 'Static System\n\n<vault_mem>\nSnapshot test 2\n</vault_mem>' },
      { role: 'user', memo: 'u2', removable: true, content: 'go2' },
    ],
    'model'
  );
  assert.equal(snapT2[0].content, 'Static System', 'Turn 2 after snapshot detection must execute assist immediately and relocate custom LTM!');
  assert.ok(snapT2[snapT2.length - 1].content.includes('Snapshot test 2'));

  await h.triggerUnload();
});

// T104. GLM-5.3 감사 반영 회귀 (P0-1 스냅샷 호스트 5초내 새 턴 판별, P0-3 1문단 지시문 보호, P1-1 종류별 slotKey, P1-2 45KB+ sys0 자동감지, P1-6 JevArchive Wiki 허용, P2-1 ReDoS 선형성, P2-3 꼬리 스푸핑 차단, P2-5 커스텀 브래킷 폴백)
await asyncTest('T104: GLM-5.3 audit hardening regressions (fast-turn snapshot fallback, 1-para directive guard, per-kind slotKey, 45KB+ sys0 auto-detect, Wiki split, ReDoS linear, tail spoof, bracket fallback)', async () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };

  // 1) P0-3: Single-paragraph static system directive starting with "Memory Summary:" must NOT be relocated
  assert.equal(
    core.isStandaloneLtmMessage({ role: 'system', content: 'Memory Summary:\nYou are the game master and must stay strictly in character.' }),
    false,
    'Single-paragraph system directive starting with Memory Summary must stay untouched'
  );
  assert.equal(
    core.isStandaloneLtmMessage({ role: 'system', content: 'Memory Summary:\n- Turn 1: Alice found the silver key.' }),
    true,
    'Single-paragraph genuine memory bullet list remains detected'
  );

  // 2) P1-1: Per-kind slotKey prevents sibling LTM insertion/removal from shifting supaMemory smart_split baseline
  const makeSum = (n) => `[Summary #${n}] 황혼의 탑 ${n}층에서 일어난 사건을 기록한 장기기억 단락입니다. `.repeat(7);
  const hypaBlock = `<Past Events Summary>\n${[1, 2, 3, 4, 5, 6, 7, 8].map(makeSum).join('\n\n')}\n</Past Events Summary>`;
  const cfgSplit = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    ltmStrategy: 'auto',
    modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false },
  };
  const rSib1 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Static base prompt' },
      { role: 'system', content: '[FLASHBACK EVIDENCE]\nEarlier episodic cue about harbor.\n[/FLASHBACK EVIDENCE]' },
      { role: 'system', memo: 'supaMemory', content: hypaBlock },
      { role: 'user', memo: 'u1', removable: true, content: 'go' },
    ],
    { type: 'model', chatKey: 'c:p1_1', assistConfig: cfgSplit, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  assert.equal(rSib1.telemetry.ltmSplitStatus, 'baselined');
  // Turn 2: Flashback message disappears -> supaMemory moves from index 2 to 1, must STILL hit intact baseline!
  const rSib2 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Static base prompt' },
      { role: 'system', memo: 'supaMemory', content: hypaBlock },
      { role: 'user', memo: 'u1', removable: true, content: 'go' },
      { role: 'assistant', memo: 'a1', removable: true, content: 'ok' },
      { role: 'user', memo: 'u2', removable: true, content: 'next' },
    ],
    { type: 'model', chatKey: 'c:p1_1', assistConfig: cfgSplit, chatState: rSib1.nextChatState, modelCtx: gem }
  );
  assert.equal(rSib2.telemetry.ltmSplitStatus, 'intact', 'Removing an unrelated sibling LTM block must NOT shift supaMemory slotKey!');

  // 3) P1-2: 45,000+ char oversized system[0] still auto-detects unknown trailing LTM across Turns 1 -> 2 -> 3
  const hugeStatic = 'Static worldbuilding lore paragraph detailing the northern citadel and guild laws. '.repeat(560); // > 46,000 chars
  assert.ok(hugeStatic.length > 44000);
  const cfgAutoUnk = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    autoDetectUnknownLtm: true,
    modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false },
  };
  const unkTurns = [
    '★ HugeBot UnkMem:\nEntry 1: Met the lantern keeper at the frozen gate.',
    '★ HugeBot UnkMem:\nEntry 2: Bargained with the clockmaker for a brass lens.',
    '★ HugeBot UnkMem:\nEntry 3: Decoded the sigil etched into the bridge keystone.',
  ];
  let bigSt = core.createEmptyChatAssistState();
  const bigHist = [];
  let lastRes = null;
  for (let i = 0; i < 3; i++) {
    if (i > 0) bigHist.push({ role: 'assistant', memo: `ba${i}`, removable: true, content: `r${i}` });
    bigHist.push({ role: 'user', memo: `bu${i + 1}`, removable: true, content: `q${i + 1}` });
    lastRes = core.applyImplicitCacheAssist(
      [{ role: 'system', content: `${hugeStatic}\n\n${unkTurns[i]}` }, ...bigHist],
      { type: 'model', chatKey: 'c:hugeSys0', assistConfig: cfgAutoUnk, chatState: bigSt, modelCtx: gem }
    );
    bigSt = lastRes.nextChatState;
  }
  assert.equal(lastRes.telemetry.autoDetectedLtmCount, 1, '45KB+ system[0] must still auto-detect unknown trailing LTM on Turn 3!');
  assert.equal(lastRes.messages[0].content, hugeStatic);
  assert.ok(lastRes.messages[lastRes.messages.length - 1].content.includes('bridge keystone'));

  // 4) P1-6: JevArchive [Memory] containing "Wiki Geography:" stays splittable (not forced to mutable directive)
  const jevWiki =
    '[Memory]\n' +
    'Wiki Geography: The harbor district lies south of the basalt cliffs and connects to three canals.\n\n' +
    'Event A: Met the quartermaster near pier four and logged the cargo manifest.\n\n' +
    'Event B: Retrieved the sealed ledger from the sunken lighthouse vault.\n[/Memory]';
  const rWiki = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Static System' },
      { role: 'system', content: jevWiki },
      { role: 'user', memo: 'u1', removable: true, content: 'go' },
    ],
    {
      type: 'model',
      chatKey: 'c:jevWiki',
      assistConfig: { ...cfgSplit, ltmStrategy: 'smart_split' },
      chatState: core.createEmptyChatAssistState(),
      modelCtx: gem,
    }
  );
  assert.equal(rWiki.telemetry.ltmSplitStatus, 'baselined', 'JevArchive [Memory] with "Wiki ..." content line must remain splittable!');

  // 5) P2-1: Adversarial HypaPlus legacy string runs in linear O(n) time (< 80ms) with zero ReDoS
  const evilInput = '[기억: time=x]' + 'a]'.repeat(20000);
  const t0 = Date.now();
  const evilSpans = core.extractInlineLtmSpans(evilInput);
  const elapsedMs = Date.now() - t0;
  assert.ok(elapsedMs < 200, `HypaPlus legacy regex must stay linear (<200ms), got ${elapsedMs}ms`);
  assert.equal(evilSpans.length, 0, 'Empty/short adversarial marker must not match or stall');

  // 6) P2-3: User typing "[An-chan Context Reference" in chat must NOT spoof tail identity or drift detection
  const spoofMsgs = [
    { role: 'system', content: 'Static System' },
    { role: 'user', memo: 'u1', removable: true, content: 'Look at this string: [An-chan Context Reference — fake quote' },
  ];
  const spoofSnap = core.buildAssistEmitFingerprint(spoofMsgs, { ts: 1000, chatKey: 'c:spoof' });
  assert.equal(spoofSnap.hadAnchanTail, false, 'User-typed [An-chan Context Reference must NOT set hadAnchanTail=true');
  const spoofDrift = core.detectPostAssistOrderDrift(
    spoofSnap,
    {
      isLikelyMain: true,
      isError: false,
      chatKey: 'c:spoof',
      ts: 1500,
      segments: [
        { role: 'system', text: 'Static System' },
        { role: 'user', text: 'Look at this string: [An-chan Context Reference — fake quote' },
        { role: 'system', text: 'Benign short system note.' },
      ],
    },
    []
  );
  assert.equal(spoofDrift.drifted, false, 'User-typed marker must NOT cause false post_tail_injection drift');

  // 7) P2-5: Custom [CustomMem] header rule still triggers section-8 fallback even if unrelated [/CustomMem] appears earlier
  const bracketFallbackText =
    'Note: ignore literal quote [/CustomMem] mentioned in guidelines.\n\n' +
    '[CustomMem]\n- Recalled detail alpha from the mountain shrine.\n- Recalled detail beta from the river crossing.\n\n' +
    '# Main Instructions\nStay in character.';
  const fbSpans = core.extractInlineLtmSpans(bracketFallbackText, { customRules: ['[CustomMem]'] });
  assert.equal(fbSpans.length, 1, 'Unpaired earlier [/CustomMem] quote must NOT silence header-mode [CustomMem] extraction!');
  assert.ok(fbSpans[0].text.includes('mountain shrine') && !fbSpans[0].text.includes('Main Instructions'));

  // 8) P0-1: Snapshot-iterating host detects snapshot mode even when Turn 2 arrives within 5 seconds (< 15s)!
  const snapChat = {
    id: 'roomSnapFast',
    note: '',
    message: [{ role: 'char', chatId: 'a1', data: 'hi', generationInfo: { model: 'gemini-4-carbon', maxContext: 64000 } }],
  };
  const hSnap = createMockRuntimeHarness({
    chatObj: snapChat,
    initialPluginStorage: {
      anchan_cache_guard_assist_v1: JSON.stringify({
        schemaVersion: 2,
        config: {
          enabled: true,
          ltmStrategy: 'tail',
          inFlightTailYield: true,
          customLtmRules: ['<snap_mem>'],
          modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false },
        },
        chats: {},
      }),
    },
  });
  await hSnap.bootSettle();
  // Turn 1 on snapshot host: Pass 1 yields (no Pass 2 invoked)
  const snapFast1 = await hSnap.runBeforeRequestSnapshot(
    [
      { role: 'system', content: 'Static Sys\n\n<snap_mem>\nFast turn 1 memory\n</snap_mem>' },
      { role: 'user', memo: 'u1', removable: true, content: 'First user prompt' },
    ],
    'model'
  );
  assert.ok(snapFast1[0].content.includes('Fast turn 1 memory'));
  // Only 5 seconds later, user sends a NEW Turn 2 (u2) -> must NOT mislabel as Pass 2! Must detect snapshot host & run assist!
  await hSnap.advanceTime(5000);
  const snapFast2 = await hSnap.runBeforeRequestSnapshot(
    [
      { role: 'system', content: 'Static Sys\n\n<snap_mem>\nFast turn 2 memory\n</snap_mem>' },
      { role: 'user', memo: 'u1', removable: true, content: 'First user prompt' },
      { role: 'assistant', memo: 'a1', removable: true, content: 'Reply 1' },
      { role: 'user', memo: 'u2', removable: true, content: 'Brand new turn 2 prompt' },
    ],
    'model'
  );
  assert.equal(snapFast2[0].content, 'Static Sys', 'Turn 2 after 5s on snapshot host must run assist immediately!');
  assert.ok(snapFast2[snapFast2.length - 1].content.includes('Fast turn 2 memory'));
  // Turn 3 must NOT yield again because hostSnapshotIteration is now permanently latched true!
  const snapFast3 = await hSnap.runBeforeRequestSnapshot(
    [
      { role: 'system', content: 'Static Sys\n\n<snap_mem>\nFast turn 3 memory\n</snap_mem>' },
      { role: 'user', memo: 'u3', removable: true, content: 'Turn 3 prompt' },
    ],
    'model'
  );
  assert.equal(snapFast3[0].content, 'Static Sys', 'Latched hostSnapshotIteration must keep assisting every subsequent turn');
  await hSnap.triggerUnload();
});

// T105. 실제 RisuAI google.ts 직렬화 병합 환경에서의 폐루프 드리프트 감지 (JevArchive system/last_user · 꼬리 뒤 후행 system: · 다중 system Gemini sys0 성장 · 정상 병합 0 오탐)
await asyncTest('T105: Real RisuAI google.ts merged-segment closed-loop drift detection (late JevArchive, post-tail, multi-sys Gemini, CRLF, VM E2E)', async () => {
  const risuGoogleSerializeToBody = (formated) => {
    const list = formated.map((m) => ({ ...m }));
    let systemPrompt = '';
    if (list[0]?.role === 'system') {
      systemPrompt = list[0].content;
      list.shift();
    }
    const reformated = [];
    for (const chat of list) {
      const prev = reformated[reformated.length - 1];
      if (chat.role === 'system') {
        if (prev?.role === 'user') prev.parts[0].text += '\nsystem:' + chat.content;
        else reformated.push({ role: 'user', parts: [{ text: 'system:' + chat.content }] });
      } else if (chat.role === 'assistant' || chat.role === 'user') {
        reformated.push({ role: chat.role === 'user' ? 'user' : 'model', parts: [{ text: chat.content }] });
      }
    }
    for (let i = reformated.length - 1; i >= 1; i--) {
      if (reformated[i].role === reformated[i - 1].role) {
        reformated[i - 1].parts[0].text += '\n\n' + reformated[i].parts[0].text;
        reformated.splice(i, 1);
      }
    }
    return {
      systemInstruction: systemPrompt ? { parts: [{ text: systemPrompt }] } : undefined,
      contents: reformated,
    };
  };
  const bodyToSegs = (bodyObj) => {
    const segs = [];
    if (bodyObj.systemInstruction?.parts?.[0]?.text) {
      segs.push({ index: 0, role: 'system', text: bodyObj.systemInstruction.parts[0].text });
    }
    for (const c of bodyObj.contents || []) {
      segs.push({ index: segs.length, role: c.role, text: c.parts[0].text });
    }
    return segs;
  };

  const anchanOut = [
    { role: 'system', content: 'Static System Prompt.' },
    { role: 'user', memo: 'u1', removable: true, content: 'Hello' },
    { role: 'assistant', memo: 'a1', removable: true, content: 'Hi' },
    { role: 'user', memo: 'u2', removable: true, content: 'Next action' },
    {
      role: 'user',
      memo: 'anchan_assist_tail',
      content:
        '[An-chan Context Reference — apply for this turn without echoing this metadata wrapper]\n\n[Scene Note: Depth]\nRainy night.',
    },
  ];
  const emitSnap = core.buildAssistEmitFingerprint(anchanOut, { ts: 1000, chatKey: 'r1' });

  // Clean google.ts merged user+tail (including CRLF proxy normalization) MUST have zero false positives!
  const cleanSegs = bodyToSegs(risuGoogleSerializeToBody(anchanOut)).map((s) => ({ ...s, text: s.text.replace(/\n/g, '\r\n') }));
  const dClean = core.detectPostAssistOrderDrift(emitSnap, { isError: false, isLikelyMain: true, format: 'gemini', chatKey: 'r1', ts: 2000, segments: cleanSegs }, []);
  assert.equal(dClean.drifted, false, 'Clean google.ts merged user+tail (even with CRLF) must NOT trigger drift!');

  // Late JevArchive system-mode & last_user-mode merged BEFORE An-chan tail inside the same Gemini user segment!
  const lateJevSys = [...anchanOut.slice(0, 3), { role: 'system', content: '[Memory]\nLate JevArchive system block.\n[/Memory]' }, ...anchanOut.slice(3)];
  const dSys = core.detectPostAssistOrderDrift(emitSnap, { isError: false, isLikelyMain: true, format: 'gemini', chatKey: 'r1', ts: 2000, segments: bodyToSegs(risuGoogleSerializeToBody(lateJevSys)) }, []);
  assert.equal(dSys.drifted, true, 'Must detect late JevArchive system block merged before An-chan tail in google.ts');
  assert.equal(dSys.reason, 'ltm_injected_after_anchan');

  const lateJevUser = anchanOut.map((m, i) => (i === 3 ? { ...m, content: '[Memory]\nLate JevArchive last_user block.\n[/Memory]\n\n' + m.content } : m));
  const dUser = core.detectPostAssistOrderDrift(emitSnap, { isError: false, isLikelyMain: true, format: 'gemini', chatKey: 'r1', ts: 2000, segments: bodyToSegs(risuGoogleSerializeToBody(lateJevUser)) }, []);
  assert.equal(dUser.drifted, true, 'Must detect late JevArchive last_user block merged before An-chan tail in google.ts');
  assert.equal(dUser.reason, 'ltm_injected_after_anchan');

  // Late system block injected STRICTLY AFTER An-chan tail and merged as `\nsystem:...` into the same Gemini user segment!
  const latePostTail = [...anchanOut, { role: 'system', content: '[Memory]\nLate block appended after An-chan tail.\n[/Memory]' }];
  const dPost = core.detectPostAssistOrderDrift(emitSnap, { isError: false, isLikelyMain: true, format: 'gemini', chatKey: 'r1', ts: 2000, segments: bodyToSegs(risuGoogleSerializeToBody(latePostTail)) }, []);
  assert.equal(dPost.drifted, true, 'Must detect late block merged after An-chan tail in google.ts');
  assert.equal(dPost.reason, 'post_tail_injection');

  // Multi-system prompt in Gemini: sys0 growth must compare against sys0Chars (NOT total systemChars!)
  const multiSysOut = [
    { role: 'system', content: 'Sys0 base prompt. ' + 'a'.repeat(350) },
    { role: 'system', content: 'Sys1 character card. ' + 'b'.repeat(1200) },
    { role: 'user', memo: 'u1', removable: true, content: 'hello' },
  ];
  const emitMulti = core.buildAssistEmitFingerprint(multiSysOut, { ts: 1000, chatKey: 'r1' });
  const afterSys0Grow = multiSysOut.map((m, i) =>
    i === 0 ? { ...m, content: m.content + '\n\n' + 'Unrecognized closed-source LTM payload added to sys0. '.repeat(10) } : m
  );
  const dMulti = core.detectPostAssistOrderDrift(emitMulti, { isError: false, isLikelyMain: true, format: 'gemini', chatKey: 'r1', ts: 2000, segments: bodyToSegs(risuGoogleSerializeToBody(afterSys0Grow)) }, []);
  assert.equal(dMulti.drifted, true, 'Multi-system Gemini prompt must compare sys0 growth against sys0Chars!');
  assert.equal(dMulti.reason, 'system_grew_after_anchan');

  // Full VM E2E using REAL google.ts serialization (not synthetic systemInstruction array!)
  const gemChat = {
    id: 'roomRealGoogle',
    note: '',
    message: [{ role: 'char', chatId: 'a1', data: 'hi', generationInfo: { model: 'gemini-4-carbon', maxContext: 64000 } }],
  };
  const h = createMockRuntimeHarness({
    chatObj: gemChat,
    initialPluginStorage: {
      anchan_cache_guard_assist_v1: JSON.stringify({
        schemaVersion: 2,
        config: { ...core.createDefaultAssistConfig(), enabled: true, ltmStrategy: 'tail' },
        chatStates: {},
      }),
    },
  });
  await h.bootSettle();
  await h.advanceTime(12000);
  const lateJevLastUser = (msgs) => {
    const out = msgs.map((m) => ({ ...m }));
    const idx = out.map((m) => m.removable && m.role === 'user').lastIndexOf(true);
    if (idx >= 0) out[idx].content = '[Memory]\nLate JevArchive last_user cue.\n[/Memory]\n\n' + out[idx].content;
    return out;
  };
  h.addExternalBeforeRequest(lateJevLastUser);
  const t1Out = await h.runBeforeRequestLiveSet(
    [
      { role: 'system', content: 'Static Base' },
      { role: 'user', memo: 'u1', removable: true, content: 'hi' },
      { role: 'assistant', memo: 'a1', removable: true, content: 'hello' },
      { role: 'system', content: 'Depth note for this turn' },
      { role: 'user', memo: 'u2', removable: true, content: 'open the gate' },
    ],
    'model'
  );
  h.setFetchLogs([
    {
      url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent',
      status: 200,
      body: JSON.stringify(risuGoogleSerializeToBody(t1Out)),
      response: JSON.stringify({ usageMetadata: { promptTokenCount: 4000, cachedContentTokenCount: 0, candidatesTokenCount: 40 } }),
    },
  ]);
  await h.advanceTime(9000);
  await h.triggerScanViaOutputHook();
  const orderAfter = h.getBeforeRequestSetOrder();
  assert.notEqual(orderAfter[orderAfter.length - 1], lateJevLastUser, 'Real google.ts merged fetchLog must auto-promote An-chan behind lateJevLastUser!');
  await h.triggerUnload();
});

// T106. 순정 RisuAI Prompt Template innerFormat · <Previous Conversation> 이중 XML · HypaV2 다중 XML · chat/post 구간 smart_split 금지 · inline slotKey · AC2 v1.5.0 ac2-pdf 보호
test('T106: Stock RisuAI innerFormat/nested XML/HypaV2 smart_split integrity + chat-region no-freeze + inline per-kind slotKey + AC2 ac2-pdf protection', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const makeSum = (n) => `[Summary #${n}] 황혼의 탑 ${n}층에서 일어난 사건을 상세 기록한 장기기억 단락입니다. `.repeat(6);
  const cfgSplit = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    ltmStrategy: 'smart_split',
    modules: { lorebookAnchor: true, tailRelocation: true, quantizedWindow: false, systemFreeze: false },
  };

  // 1) Stock RisuAI Prompt Template `memory` card with innerFormat wrapper around <Past Events Summary>
  const innerT1 = `### Long-Term Memory\n<Past Events Summary>\n${[1, 2, 3, 4, 5].map(makeSum).join('\n\n')}\n</Past Events Summary>`;
  const innerT2 = `### Long-Term Memory\n<Past Events Summary>\n${[1, 2, 3, 4, 5, 6].map(makeSum).join('\n\n')}\n</Past Events Summary>`;
  const rInner1 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: 'Sys' }, { role: 'system', memo: 'supaMemory', content: innerT1 }, { role: 'user', memo: 'u1', removable: true, content: 'go' }],
    { type: 'model', chatKey: 'c:innerFmt', assistConfig: cfgSplit, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  const rInner2 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: 'Sys' }, { role: 'system', memo: 'supaMemory', content: innerT2 }, { role: 'user', memo: 'u1', removable: true, content: 'go' }],
    { type: 'model', chatKey: 'c:innerFmt', assistConfig: cfgSplit, chatState: rInner1.nextChatState, modelCtx: gem }
  );
  const innerTail = rInner2.messages[rInner2.messages.length - 1].content;
  assert.equal(rInner2.telemetry.ltmSplitDeltaCount, 1, 'Only #6 should be novel');
  assert.equal(innerTail.includes('</Past Events Summary>'), false, 'Closing XML tag must NEVER leak into Memory Delta');
  assert.equal(innerTail.includes('[Summary #5]'), false, 'Existing #5 must NOT be duplicated');
  assert.ok(innerTail.includes('[Summary #6]'));

  // 2) Stock RisuAI (no memory card) double-wrapped <Previous Conversation><Past Events Summary>...</Past Events Summary></Previous Conversation>
  const nestedT1 = `<Previous Conversation><Past Events Summary>\n${[1, 2, 3, 4].map(makeSum).join('\n\n')}\n</Past Events Summary></Previous Conversation>`;
  const nestedT2 = `<Previous Conversation><Past Events Summary>\n${[1, 2, 3, 4, 5].map(makeSum).join('\n\n')}\n</Past Events Summary></Previous Conversation>`;
  const rNest1 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: 'Sys' }, { role: 'system', memo: 'supaMemory', content: nestedT1 }, { role: 'user', memo: 'u1', removable: true, content: 'go' }],
    { type: 'model', chatKey: 'c:nestedXml', assistConfig: cfgSplit, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  const rNest2 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: 'Sys' }, { role: 'system', memo: 'supaMemory', content: nestedT2 }, { role: 'user', memo: 'u1', removable: true, content: 'go' }],
    { type: 'model', chatKey: 'c:nestedXml', assistConfig: cfgSplit, chatState: rNest1.nextChatState, modelCtx: gem }
  );
  const nestTail = rNest2.messages[rNest2.messages.length - 1].content;
  assert.equal(rNest2.telemetry.ltmSplitDeltaCount, 1);
  assert.equal(nestTail.includes('<Past Events Summary>') || nestTail.includes('</Past Events Summary>'), false, '2-level XML unwrap must strip nested tags cleanly');

  // 3) Stock HypaV2 dual XML (<Past Events Summary> + <Past Events Details>)
  const hv2T1 = `<Past Events Summary>\n${makeSum(1)}\n\n${makeSum(2)}\n</Past Events Summary>\n<Past Events Details>\n${makeSum(3)}\n\n${makeSum(4)}\n</Past Events Details>`;
  const hv2T2 = `<Past Events Summary>\n${makeSum(1)}\n\n${makeSum(2)}\n</Past Events Summary>\n<Past Events Details>\n${makeSum(3)}\n\n${makeSum(4)}\n\n${makeSum(5)}\n</Past Events Details>`;
  const rHv2_1 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: 'Sys' }, { role: 'system', memo: 'supaMemory', content: hv2T1 }, { role: 'user', memo: 'u1', removable: true, content: 'go' }],
    { type: 'model', chatKey: 'c:hv2', assistConfig: cfgSplit, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  const rHv2_2 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: 'Sys' }, { role: 'system', memo: 'supaMemory', content: hv2T2 }, { role: 'user', memo: 'u1', removable: true, content: 'go' }],
    { type: 'model', chatKey: 'c:hv2', assistConfig: cfgSplit, chatState: rHv2_1.nextChatState, modelCtx: gem }
  );
  assert.equal(rHv2_2.telemetry.ltmSplitDeltaCount, 1);
  assert.equal(rHv2_2.messages[rHv2_2.messages.length - 1].content.includes('</Past Events Details>'), false);

  // 4) Non-pre (chat-region) LTM such as JevArchive system-mode without Director must NEVER freeze at lastChatIdx-1!
  const jevChatRegion = '[Memory]\nEvent A: Found the iron key.\n\nEvent B: Opened the cellar door.\n\nEvent C: Saw the hidden passage.\n[/Memory]';
  const rChatLtm = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Sys' },
      { role: 'user', memo: 'u1', removable: true, content: 't1' },
      { role: 'assistant', memo: 'a1', removable: true, content: 'r1' },
      { role: 'system', content: jevChatRegion },
      { role: 'user', memo: 'u2', removable: true, content: 't2' },
    ],
    { type: 'model', chatKey: 'c:chatNoFreeze', assistConfig: cfgSplit, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  assert.equal(rChatLtm.messages.filter((m) => m.role === 'system').length, 1, 'Chat-region LTM must ALWAYS relocate to user tail, never freeze mid-chat!');
  assert.ok(rChatLtm.messages[rChatLtm.messages.length - 1].content.includes('hidden passage'));

  // 5) Inline per-kind slotKey prevents sibling LTM add/remove inside system[0] from shifting smart_split baseline
  const hypaInline = `<Past Events Summary>\n${[1, 2, 3, 4, 5, 6].map(makeSum).join('\n\n')}\n</Past Events Summary>`;
  const fbInline = '[FLASHBACK EVIDENCE]\nHarbor gate cue.\n[/FLASHBACK EVIDENCE]';
  const rInl1 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: `Base.\n\n${fbInline}\n\n${hypaInline}` }, { role: 'user', memo: 'u1', removable: true, content: 'go' }],
    { type: 'model', chatKey: 'c:inlSlot', assistConfig: { ...cfgSplit, ltmStrategy: 'auto' }, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  const rInl2 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: `Base.\n\n${hypaInline}` }, { role: 'user', memo: 'u1', removable: true, content: 'go' }],
    { type: 'model', chatKey: 'c:inlSlot', assistConfig: { ...cfgSplit, ltmStrategy: 'auto' }, chatState: rInl1.nextChatState, modelCtx: gem }
  );
  assert.equal(rInl1.telemetry.ltmSplitStatus, 'baselined');
  assert.equal(rInl2.telemetry.ltmSplitStatus, 'intact', 'Inline per-kind slotKey must survive sibling LTM disappearance!');

  // 6) Archive Center 2 v1.5.0 `ac2-pdf:<id>` transport block MUST stay 100% untouched even with M2 smart_split + M3 systemFreeze ON!
  const cfgM2M3 = { ...cfgSplit, modules: { lorebookAnchor: true, tailRelocation: true, quantizedWindow: false, systemFreeze: true } };
  const ac2Pdf1 = '[Archive Center: records of earlier turns of this story | deadbeef12345678 | ac2-pdf:b1-1]\n(T1) Turn A\n\n(T2) Turn B\n\n(T3) Turn C';
  const ac2Pdf2 = '[Archive Center: records of earlier turns of this story | deadbeef12345679 | ac2-pdf:b1-2]\n(T1) Turn A\n\n(T2) Turn B\n\n(T3) Turn C\n\n(T4) Turn D';
  const rPdf1 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: 'Sys' }, { role: 'system', content: ac2Pdf1 }, { role: 'user', memo: 'u1', removable: true, content: 'go' }],
    { type: 'model', chatKey: 'c:ac2pdf', assistConfig: cfgM2M3, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  const rPdf2 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: 'Sys' }, { role: 'system', content: ac2Pdf2 }, { role: 'user', memo: 'u1', removable: true, content: 'go' }],
    { type: 'model', chatKey: 'c:ac2pdf', assistConfig: cfgM2M3, chatState: rPdf1.nextChatState, modelCtx: gem }
  );
  assert.equal(rPdf2.messages.some((m) => m.content === ac2Pdf2), true, 'AC2 v1.5.0 ac2-pdf transport message must never be frozen or relocated!');
});

// T107. Librarian 1.6.0 확장 태그(HAYAKU PACKET/STATE_PACKET/VERBATIM · LIBRA CLASSIC/SGA/RECENT CHANGES · GRADIA NPC) + 정적/동적 혼합 메시지 + JevArchive 멀티모달/익명 앵커 + VM 빠른 리롤 스냅샷 확정 & 느린 LTM Pass 2
await asyncTest('T107: Full Librarian 1.6.0 tags, mixed static+dynamic spans, JevArchive multimodal/anon anchor, and VM fast-reroll snapshot latch + slow-LTM Pass 2', async () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfgTail = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    ltmStrategy: 'tail',
    modules: { lorebookAnchor: true, tailRelocation: true, quantizedWindow: false, systemFreeze: false },
  };

  // 1) All Librarian 1.6.0 blocks extracted cleanly with zero leftover fragments
  const libraMix = [
    '[LIBRA PROMPT CACHE STABLE EVIDENCE START]\nPinned static canonical facts.\n[LIBRA PROMPT CACHE STABLE EVIDENCE END]',
    '[HAYAKU PACKET MEMORY]\nLocation: Pier 4.\n\nTension: Patrol approaching.\n[/HAYAKU PACKET MEMORY]',
    '[VERBATIM PAST EVIDENCE]\nTurn 3 exact quote: "Meet at dawn."\n[/VERBATIM PAST EVIDENCE]',
    '<<< HAYAKU_STATE_PACKET_START >>>\n{"scene":"pier4"}\n<<< HAYAKU_STATE_PACKET_END >>>',
    '[LIBRA CLASSIC RECALL — CURRENT TURN ONLY]\n[CURRENT STATE]\nKey held by Alice.\n\n[ACTIVE CONSTRAINTS & MOMENTUM]\nCurfew active.\n\n[RECENT CHANGES]\nBridge fell.\n\n[RECORDED HISTORY]\nArrived at dusk.',
    '[GRADIA NPC/WORLD CANDIDATE — PRIMARY SAME-TURN COMPOSITION]\n- Guard captain patrols pier.',
  ].join('\n\n');
  assert.equal(core.isCachePinnedStaticText(libraMix), false, 'Mixed static+dynamic message must NOT be treated as wholly static!');
  const rLib = core.applyImplicitCacheAssist(
    [{ role: 'system', content: libraMix }, { role: 'user', memo: 'u1', removable: true, content: 'go' }],
    { type: 'model', chatKey: 'c:libFull', assistConfig: cfgTail, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  assert.equal(rLib.messages[0].content.trim(), '[LIBRA PROMPT CACHE STABLE EVIDENCE START]\nPinned static canonical facts.\n[LIBRA PROMPT CACHE STABLE EVIDENCE END]');
  const libTail = rLib.messages[rLib.messages.length - 1].content;
  for (const needle of ['Patrol approaching', 'Meet at dawn', '"scene":"pier4"', 'Curfew active', 'Bridge fell', 'Arrived at dusk', 'Guard captain patrols']) {
    assert.ok(libTail.includes(needle), `Expected Librarian block in tail: ${needle}`);
  }

  // 2) JevArchive last_user on multimodal message preserves multimodals + anon chat preserves M1 lorebook anchorId across turns!
  const lore = { id: 'lbSword', comment: 'Sword', alwaysActive: false, mode: 'normal', content: 'The Silver Sword glows blue whenever ancient wraiths draw near the bridge.' };
  const rJevMM = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: `Static Sys\n\n${lore.content}` },
      { role: 'user', content: 'Turn 1 dialogue.' },
      { role: 'assistant', content: 'Turn 1 reply.' },
      {
        role: 'user',
        content: '[Memory]\nBridge clue.\n[/Memory]\n\nCross the bridge now.',
        multimodals: [{ type: 'image', base64: 'data:image/png;base64,AA==' }],
      },
    ],
    { type: 'model', chatKey: 'c:jevAnonMM', assistConfig: cfgTail, chatState: core.createEmptyChatAssistState(), modelCtx: gem, lorebookEntries: [lore] }
  );
  const lastUserMM = rJevMM.messages.find((m) => m.role === 'user' && m.content === 'Cross the bridge now.');
  assert.ok(lastUserMM && lastUserMM.multimodals?.length === 1, 'Multimodal last_user must strip [Memory] while preserving multimodals array');
  const rJevNext = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Static Sys' },
      { role: 'user', content: 'Turn 1 dialogue.' },
      { role: 'assistant', content: 'Turn 1 reply.' },
      { role: 'user', content: 'Cross the bridge now.' },
      { role: 'assistant', content: 'We cross safely.' },
      { role: 'user', content: 'Look ahead.' },
    ],
    { type: 'model', chatKey: 'c:jevAnonMM', assistConfig: cfgTail, chatState: rJevMM.nextChatState, modelCtx: gem, lorebookEntries: [lore] }
  );
  assert.equal(rJevNext.telemetry.replayedLoreCount, 1, 'Anon anchorId hashed on pure user text must replay M1 lorebook on Turn 2!');

  // 3) VM Priority Engine: snapshot host + fast reroll (2s, SAME u1!) caught via output hook + slow LTM (25s) Pass 2 still passes on live Set!
  const snapChat = {
    id: 'roomFastReroll',
    note: '',
    message: [{ role: 'char', chatId: 'a1', data: 'hi', generationInfo: { model: 'gemini-4-carbon', maxContext: 64000 } }],
  };
  const makeYieldStorage = () => ({
    anchan_cache_guard_assist_v1: JSON.stringify({
      schemaVersion: 2,
      config: { ...core.createDefaultAssistConfig(), enabled: true, ltmStrategy: 'tail', inFlightTailYield: true, customLtmRules: ['<y_mem>'] },
      chatStates: {},
    }),
  });
  // 3a) Snapshot host: Turn 1 yields -> output hook fires after 1s -> fast reroll (same u1!) at 2s MUST run assist immediately (NOT misclassify as Pass 2)!
  const hReroll = createMockRuntimeHarness({ chatObj: snapChat, initialPluginStorage: makeYieldStorage() });
  await hReroll.bootSettle();
  const rr1 = await hReroll.runBeforeRequestSnapshot(
    [{ role: 'system', content: 'Static\n\n<y_mem>\nReroll mem 1\n</y_mem>' }, { role: 'user', memo: 'u1', removable: true, content: 'Same prompt' }],
    'model'
  );
  assert.ok(rr1[0].content.includes('Reroll mem 1'), 'Pass 1 yields on snapshot host');
  await hReroll.advanceTime(1000);
  await hReroll.triggerScanViaOutputHook(); // simulates LLM response finishing without Pass 2 -> latches hostSnapshotIteration=true!
  await hReroll.advanceTime(1000);
  const rr2 = await hReroll.runBeforeRequestSnapshot(
    [{ role: 'system', content: 'Static\n\n<y_mem>\nReroll mem 2\n</y_mem>' }, { role: 'user', memo: 'u1', removable: true, content: 'Same prompt' }],
    'model'
  );
  assert.equal(rr2[0].content, 'Static', 'Fast 2s reroll on snapshot host after output hook must latch snapshot mode and relocate immediately!');
  await hReroll.triggerUnload();

  // 3b) Live Set host with a slow 25-second LTM plugin (e.g., HypaPlus/LIBRA embedding) -> Pass 2 at +25s MUST succeed and verify live Set!
  const hSlow = createMockRuntimeHarness({ chatObj: snapChat, initialPluginStorage: makeYieldStorage() });
  await hSlow.bootSettle();
  const slowLtm = async (msgs) => {
    await hSlow.advanceTime(25000);
    const out = msgs.map((m) => ({ ...m }));
    out[0].content += '\n\n<y_mem>\nSlow 25s embedding LTM recall.\n</y_mem>';
    return out;
  };
  hSlow.addExternalBeforeRequest(slowLtm);
  const slowOut = await hSlow.runBeforeRequestLiveSet(
    [{ role: 'system', content: 'Static' }, { role: 'user', memo: 'u1', removable: true, content: 'slow query' }],
    'model'
  );
  assert.equal(slowOut[0].content, 'Static', 'Slow 25s LTM plugin behind An-chan must still complete Pass 2 on live Set!');
  assert.ok(slowOut[slowOut.length - 1].content.includes('Slow 25s embedding LTM recall'));
  await hSlow.triggerUnload();

  // 3c) sys0SuffixTracker.prevText seed update persists to pluginStorage even when confirmCount stays 0!
  const hPersist = createMockRuntimeHarness({
    chatObj: {
      id: 'roomSeedPersist',
      note: '',
      message: [
        { role: 'user', chatId: 'u1', data: 't1' },
        { role: 'char', chatId: 'a1', data: 'r1', generationInfo: { model: 'gemini-4-carbon', maxContext: 64000 } },
      ],
    },
    initialPluginStorage: {
      anchan_cache_guard_assist_v1: JSON.stringify({
        schemaVersion: 2,
        config: { ...core.createDefaultAssistConfig(), enabled: true, autoDetectUnknownLtm: true },
        chatStates: {},
      }),
    },
  });
  await hPersist.bootSettle();
  const sysSeedA = 'First static preset header for seed test. '.repeat(10);
  const sysSeedB = 'Edited preset header replacing first seed completely. '.repeat(10);
  await hPersist.runBeforeRequestLiveSet(
    [{ role: 'system', content: sysSeedA }, { role: 'user', memo: 'u1', removable: true, content: 't1' }],
    'model'
  );
  const savedA = JSON.parse(hPersist.pluginStorageMap.get('anchan_cache_guard_assist_v1') || '{}');
  const stA = Object.values(savedA.chatStates || {})[0];
  assert.ok(stA?.sys0SuffixTracker?.prevText?.includes('First static preset'), 'Initial sys0 prevText must persist');
  await hPersist.runBeforeRequestLiveSet(
    [{ role: 'system', content: sysSeedB }, { role: 'user', memo: 'u1', removable: true, content: 't1' }, { role: 'assistant', memo: 'a1', removable: true, content: 'r1' }, { role: 'user', memo: 'u2', removable: true, content: 't2' }],
    'model'
  );
  const savedB = JSON.parse(hPersist.pluginStorageMap.get('anchan_cache_guard_assist_v1') || '{}');
  const stB = Object.values(savedB.chatStates || {})[0];
  assert.ok(stB?.sys0SuffixTracker?.prevText?.includes('Edited preset header'), 'Updated sys0 prevText must trigger hasAssistStateChanged and persist!');
  await hPersist.triggerUnload();
});

// T108. [Fable H1 / M4 / M5] 이종 멀티스팬 단독 LTM 꼬리 폴백 · 500개 초과 대형 LTM 꼬리 폴백 · 유니코드 İ(U+0130) 인라인 오프셋 무손상
test('T108: Fable H1/M4/M5 — heterogeneous multi-span standalone LTM tail fallback, >500-item smart_split cap, and Unicode U+0130 offset integrity', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfgSplit = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    ltmStrategy: 'smart_split',
    modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false },
  };

  // 1) Heterogeneous multi-span standalone LTM (<사건> + [Memory]) must NEVER freeze & drop 2nd family changes
  const mixedT1 =
    '<사건 시간="1일차" 장소="항구" 인물="안젤라">\n항구에서 붉은 열쇠를 발견했다.\n</사건>\n\n' +
    '<사건 시간="2일차" 장소="성탑" 인물="루시">\n성탑의 봉인을 해제했다.\n</사건>\n\n' +
    '[Memory]\nSecondary family record alpha from the watchtower.\n[/Memory]';
  const rMix = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Static System Prompt' },
      { role: 'system', memo: 'supaMemory', content: mixedT1 },
      { role: 'user', memo: 'u1', removable: true, content: 'go' },
    ],
    { type: 'model', chatKey: 'c:hetMulti', assistConfig: cfgSplit, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  assert.equal(rMix.messages.filter((m) => m.role === 'system').length, 1, 'Heterogeneous multi-span standalone LTM must fall back to relocate_to_tail');
  assert.ok(rMix.messages[rMix.messages.length - 1].content.includes('Secondary family record alpha'), 'Second family content must be preserved in tail');

  // 2) >500-item LTM exceeds MAX_SMART_SPLIT_ITEMS -> falls back cleanly to relocate_to_tail without overflow duplicates
  const hugeItems = [];
  for (let i = 1; i <= 505; i++) {
    hugeItems.push(`[Entry #${i}] Recorded archived memory event number ${i} at sector ${i % 10}.`);
  }
  const over500 = `<Past Events Summary>\n${hugeItems.join('\n\n')}\n</Past Events Summary>`;
  const rOver = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Static System Prompt' },
      { role: 'system', memo: 'supaMemory', content: over500 },
      { role: 'user', memo: 'u1', removable: true, content: 'go' },
    ],
    { type: 'model', chatKey: 'c:over500', assistConfig: cfgSplit, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  assert.equal(rOver.messages.filter((m) => m.role === 'system').length, 1, '>500-item LTM must fall back to relocate_to_tail');
  assert.ok(rOver.messages[rOver.messages.length - 1].content.includes('[Entry #505]'));

  // 3) Unicode length-changing case folding (İ = U+0130 -> "i\u0307" in toLowerCase) must NOT shift extractInlineLtmSpans offsets!
  const turkishPrefix = 'İstanbul İİİİİİİİ static worldbuilding lore for the Bosphorus guild.';
  const memBlock = '[Memory]\nRetrieved exact clue about the gilded compass.\n[/Memory]';
  const trailingStatic = 'Final static narrator rules after memory.';
  const fullSys = `${turkishPrefix}\n\n${memBlock}\n\n${trailingStatic}`;
  const spans = core.extractInlineLtmSpans(fullSys, { customRules: ['[CustomPair]::[/CustomPair]'] });
  assert.equal(spans.length, 1);
  assert.equal(fullSys.slice(spans[0].start, spans[0].end), memBlock, 'Slice offsets must match original string exactly despite U+0130');
  const rUni = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: fullSys },
      { role: 'user', memo: 'u1', removable: true, content: 'continue' },
    ],
    {
      type: 'model',
      chatKey: 'c:unicodeI',
      assistConfig: { ...cfgSplit, ltmStrategy: 'tail' },
      chatState: core.createEmptyChatAssistState(),
      modelCtx: gem,
    }
  );
  assert.ok(rUni.messages[0].content.includes(turkishPrefix), 'Prefix with İ must stay intact');
  assert.ok(rUni.messages[0].content.includes(trailingStatic), 'Trailing static rules must NOT be corrupted by offset shift');
  assert.equal(rUni.messages[0].content.includes('gilded compass'), false);
});

// T109. [Fable M7 / L2 / L3] 중간 위치 ac2-pdf:<id> 보호(extractProtectedStaticSpans · sys0-suffix · pre-slot) + post cachePoint 역전파 + sys0.ltmManaged 가드
test('T109: Fable M7/L2/L3 — mid-message ac2-pdf protection across spans & auto-detect, post cachePoint propagation, and sys0.ltmManaged guard', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfgAuto = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    ltmStrategy: 'tail',
    autoDetectUnknownLtm: true,
    modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false },
  };

  // 1) Mid-message ac2-pdf:<id> inside system[0] alongside dynamic [Memory] stays protected while [Memory] relocates
  const ac2Mid = '[Archive Center: records of earlier turns of this story | abcdef123456 | ac2-pdf:slot-9]\n(T1) Kept PDF payload line.';
  const sysWithMidPdf = `Static Base Header.\n\n${ac2Mid}\n\n[Memory]\nDynamic recall to relocate.\n[/Memory]`;
  const rMid = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: sysWithMidPdf },
      { role: 'user', memo: 'u1', removable: true, content: 'hello' },
    ],
    { type: 'model', chatKey: 'c:midPdf', assistConfig: cfgAuto, chatState: core.createEmptyChatAssistState(), modelCtx: gem }
  );
  assert.ok(rMid.messages[0].content.includes('ac2-pdf:slot-9'), 'Mid-message ac2-pdf transport marker must remain untouched in system[0]');
  assert.equal(rMid.messages[0].content.includes('Dynamic recall to relocate'), false);
  assert.ok(rMid.messages[rMid.messages.length - 1].content.includes('Dynamic recall to relocate'));

  // 2) sys0-suffix & pre-slot auto-detect must NOT touch messages containing mid-message ac2-pdf:<id>
  const staticLead = 'Static world rules paragraph for AC2 PDF auto-detect guard. '.repeat(8);
  let stPdf = core.createEmptyChatAssistState();
  const histPdf = [];
  for (let i = 1; i <= 3; i++) {
    if (i > 1) histPdf.push({ role: 'assistant', memo: `pa${i - 1}`, removable: true, content: `reply ${i - 1}` });
    histPdf.push({ role: 'user', memo: `pu${i}`, removable: true, content: `turn ${i}` });
    const r = core.applyImplicitCacheAssist(
      [
        {
          role: 'system',
          content: `${staticLead}\n\n[Archive Center: records of earlier turns of this story | deadbeef000${i} | ac2-pdf:p-${i}]\nTurn ${i} PDF summary content that changes every turn.`,
        },
        {
          role: 'system',
          content: `Prefix note.\n[Archive Center: records of earlier turns of this story | cafe000${i} | ac2-pdf:slot-${i}]\nPre-slot PDF content iteration ${i} with unique details ${'x'.repeat(30)}.`,
        },
        ...histPdf,
      ],
      { type: 'model', chatKey: 'c:pdfAutoVeto', assistConfig: cfgAuto, chatState: stPdf, modelCtx: gem }
    );
    stPdf = r.nextChatState;
    assert.equal(r.telemetry.autoDetectedLtmCount, 0, `Turn ${i}: ac2-pdf must never be auto-detected or relocated`);
    assert.ok(r.messages[0].content.includes(`ac2-pdf:p-${i}`));
    assert.ok(r.messages[1].content.includes(`ac2-pdf:slot-${i}`));
  }

  // 3) post Author's Note removal propagates cachePoint backward to previous surviving post message
  const rCp = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Static System' },
      { role: 'user', memo: 'u1', removable: true, content: 'Hello there' },
      { role: 'system', content: 'Static post-history instruction.' },
      { role: 'system', content: '[Author Note] Keep tension high', cachePoint: true },
    ],
    {
      type: 'model',
      chatKey: 'c:postCp',
      assistConfig: cfgAuto,
      chatState: core.createEmptyChatAssistState(),
      modelCtx: gem,
      chatObj: { note: '[Author Note] Keep tension high', message: [] },
    }
  );
  const postStaticMsg = rCp.messages.find((m) => m.content === 'Static post-history instruction.');
  assert.equal(postStaticMsg?.cachePoint, true, 'Removing post Author Note with cachePoint must propagate cachePoint backward');
});

// T110. [Fable M8 / L1] 꼬리 뒤 prefill/정적 후행 메시지 오탐 0건 · system: 접두 tailMarker 매칭 · 비-Gemini 다중 system 프록시 sys0 오판 차단
test('T110: Fable M8/L1 — non-last An-chan tail with prefill/static post-history (0 false drift), system:-prefixed tailMarker, and explicit Gemini-only sys0Chars', () => {
  const ts = 1765000000000;
  // 1) An-chan tail followed by assistant prefill + static post-history system block -> 0 false post_tail_injection drift!
  const outWithPost = [
    { role: 'system', content: 'Static System Prompt.' },
    { role: 'user', memo: 'u1', removable: true, content: 'Open the door.' },
    {
      role: 'user',
      memo: 'anchan_assist_tail',
      content: '[An-chan Context Reference — apply for this turn without echoing this metadata wrapper]\n\n[Depth Note]\nRainy hallway.',
    },
    { role: 'system', content: 'Static post-history style guideline that stays constant across turns.' },
    { role: 'assistant', content: '*She reaches for the brass handle...*' },
  ];
  const snapPost = core.buildAssistEmitFingerprint(outWithPost, { ts, chatKey: 'rPost' });
  assert.equal(snapPost.tailIsLast, false);
  assert.ok(snapPost.charsAfterTail > 50);
  assert.equal(snapPost.postTailSystemCount, 1);

  const dNoFalse = core.detectPostAssistOrderDrift(
    snapPost,
    {
      isError: false,
      isLikelyMain: true,
      format: 'openai',
      chatKey: 'rPost',
      ts: ts + 1000,
      segments: [
        { role: 'system', text: 'Static System Prompt.' },
        { role: 'user', text: 'Open the door.' },
        { role: 'user', text: outWithPost[2].content },
        { role: 'system', text: outWithPost[3].content },
        { role: 'assistant', text: outWithPost[4].content },
      ],
    },
    []
  );
  assert.equal(dNoFalse.drifted, false, 'Expected prefill + static post-history system after An-chan tail must NOT trigger false drift');

  // 2) system:-prefixed tailMarkerRe matches when a proxy prefixes user/tail segment with "system:"
  const snapSysPref = core.buildAssistEmitFingerprint(outWithPost.slice(0, 3), { ts, chatKey: 'rSysPref' });
  const dSysPref = core.detectPostAssistOrderDrift(
    snapSysPref,
    {
      isError: false,
      isLikelyMain: true,
      format: 'gemini',
      chatKey: 'rSysPref',
      ts: ts + 1000,
      segments: [
        { role: 'system', text: 'Static System Prompt.' },
        {
          role: 'user',
          text: `Open the door.\nsystem:${outWithPost[2].content}\n\nsystem:[Memory]\nInjected behind system:-prefixed tail.\n[/Memory]`,
        },
      ],
    },
    []
  );
  assert.equal(dSysPref.drifted, true, 'system:-prefixed tailMarker must still match and detect post-tail injection');
  assert.equal(dSysPref.reason, 'post_tail_injection');

  // 3) Non-Gemini OpenAI proxy merging 2 system messages into 1 system segment MUST compare against total systemChars (NOT sys0Chars)!
  const multiSysOpenAI = [
    { role: 'system', content: 'Sys0 short header. ' + 'a'.repeat(120) },
    { role: 'system', content: 'Sys1 long character card. ' + 'b'.repeat(900) },
    { role: 'user', memo: 'u1', removable: true, content: 'hello' },
  ];
  const snapOai = core.buildAssistEmitFingerprint(multiSysOpenAI, { ts, chatKey: 'rOai' });
  const dOai = core.detectPostAssistOrderDrift(
    snapOai,
    {
      isError: false,
      isLikelyMain: true,
      format: 'openai',
      chatKey: 'rOai',
      ts: ts + 1000,
      segments: [
        { role: 'system', text: `${multiSysOpenAI[0].content}\n\n${multiSysOpenAI[1].content}` },
        { role: 'user', text: 'hello' },
      ],
    },
    []
  );
  assert.equal(dOai.drifted, false, 'Non-Gemini merged system segment must NOT falsely trigger system_grew_after_anchan');
});

// T111. [Fable H2 / M1 / M2 / M3 / M6] VM 런타임 Pass1 스냅샷 확정(오탐 차단) · 동시 promote busy 반환 · passthrough 스냅샷 삭제 · cooldown 오경보 차단 · addRisuReplacer 거부 재시도 & 좀비 정리
await asyncTest('T111: Fable H2/M1/M2/M3/M6 — VM Pass 1 snapshot latch on fetchLogs, concurrent promote busy, stale snap clear, cooldown guard, and replacer-deny zombie cleanup', async () => {
  const gemChat = {
    id: 'roomFableVm',
    note: '',
    message: [{ role: 'char', chatId: 'a1', data: 'hi', generationInfo: { model: 'gemini-4-carbon', maxContext: 64000 } }],
  };

  // 1) H2: Snapshot host Pass 1 clears lastAssistEmitSnapByChat & fetchLogs landing while pendingInFlightYield active latches hostSnapshotIteration=true without false drift!
  const h1 = createMockRuntimeHarness({
    chatObj: gemChat,
    initialPluginStorage: {
      anchan_cache_guard_assist_v1: JSON.stringify({
        schemaVersion: 2,
        config: { ...core.createDefaultAssistConfig(), enabled: true, ltmStrategy: 'tail', inFlightTailYield: true },
        chatStates: {},
      }),
    },
  });
  await h1.bootSettle();
  await h1.advanceTime(12000); // drain startup settles
  // Pass 1 yields on snapshot host (returns raw messages containing [Memory])
  const rawTurn = [
    { role: 'system', content: 'Static Sys\n\n[Memory]\nRaw snapshot turn memory.\n[/Memory]' },
    { role: 'user', memo: 'u1', removable: true, content: 'go' },
  ];
  const p1Out = await h1.runBeforeRequestSnapshot(rawTurn, 'model');
  assert.ok(p1Out[0].content.includes('Raw snapshot turn memory'));
  // Now fetchLogs lands for that raw Turn 1 BEFORE output hook clears pendingInFlightYield -> must latch hostSnapshotIteration=true & NOT re-arm yield!
  h1.setFetchLogs([
    {
      url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent',
      status: 200,
      timestamp: h1.getClock(),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: p1Out[0].content }] },
        contents: [{ role: 'user', parts: [{ text: 'go' }] }],
      }),
      response: JSON.stringify({ usageMetadata: { promptTokenCount: 2000, cachedContentTokenCount: 0, candidatesTokenCount: 20 } }),
    },
  ]);
  await h1.openDashboard(); // triggers scanFetchLogsNow directly (no output hook yet!)
  await h1.flushMicrotasks();
  // Next turn immediately after (even 1s later, same u1) must NOT yield again because hostSnapshotIteration was latched by scanFetchLogsNow!
  const t2Out = await h1.runBeforeRequestSnapshot(rawTurn, 'model');
  assert.equal(t2Out[0].content, 'Static Sys', 'scanFetchLogsNow must latch hostSnapshotIteration=true so next turn relocates immediately!');
  await h1.triggerUnload();

  // 2) M1: Concurrent startup_settle promotion in flight -> inflight_tail_yield returns busy without setting pendingInFlightYield (runs assist directly)
  const h2 = createMockRuntimeHarness({
    chatObj: gemChat,
    initialPluginStorage: {
      anchan_cache_guard_assist_v1: JSON.stringify({
        schemaVersion: 2,
        config: { ...core.createDefaultAssistConfig(), enabled: true, ltmStrategy: 'tail', inFlightTailYield: true },
        chatStates: {},
      }),
    },
  });
  await h2.bootSettle();
  h2.setDelayNextRemoveReplacerCalls(1);
  // Advance to 2500ms so startup_settle_1 starts and suspends inside removeRisuReplacer
  await h2.advanceTime(2500);
  assert.equal(h2.removeReplacerGates.length, 1, 'startup_settle_1 should be suspended in removeRisuReplacer');
  // While startup_settle_1 is in-flight, run beforeRequest -> inflight_tail_yield must see busy and run assist immediately (NOT yield)!
  const busyOut = await h2.runBeforeRequestLiveSet(
    [
      { role: 'system', content: 'Static Sys\n\n[Memory]\nHandled while settle busy.\n[/Memory]' },
      { role: 'user', memo: 'u1', removable: true, content: 'go' },
    ],
    'model'
  );
  assert.equal(busyOut[0].content, 'Static Sys', 'When another promotion is in-flight, inflight_tail_yield must return busy and still run assist!');
  while (h2.removeReplacerGates.length > 0) h2.removeReplacerGates.shift()();
  await h2.flushMicrotasks();
  await h2.triggerUnload();

  // 3) M6: addRisuReplacer returning false on manual promote retries once, then cleanly disables assistConfig.enabled (zero zombie state)
  const h3 = createMockRuntimeHarness({
    chatObj: gemChat,
    initialPluginStorage: {
      anchan_cache_guard_assist_v1: JSON.stringify({
        schemaVersion: 2,
        config: { ...core.createDefaultAssistConfig(), enabled: true, ltmStrategy: 'tail' },
        chatStates: {},
      }),
    },
  });
  await h3.bootSettle();
  await h3.advanceTime(12000);
  await h3.openDashboard();
  await h3.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'assist').dispatch('click');
  await h3.flushMicrotasks();
  const addsBefore = h3.replacerEvents.filter((e) => e.op === 'add').length;
  h3.setDenyAddReplacer(true);
  await h3.mockDocument.getElementById('ag-assist-promote-tail').dispatch('click');
  await h3.flushMicrotasks();
  const addsAfter = h3.replacerEvents.filter((e) => e.op === 'add').length;
  assert.equal(addsAfter - addsBefore, 2, 'promoteAssistReplacerToTail must retry addRisuReplacer once on false');
  const savedAfterDeny = JSON.parse(h3.pluginStorageMap.get('anchan_cache_guard_assist_v1') || '{}');
  assert.equal(savedAfterDeny.config.enabled, false, 'Failed re-register after retry must disable assistConfig.enabled (no zombie enabled state)');
  assert.equal(h3.getActiveReplacerCount(), 0);
  await h3.triggerUnload();

  // 4) M2 & M3: Cooldown transient failure must NOT burn unconfirmedGrowthPromotions or set persistent_conflict, and non-Gemini passthrough clears stale emitSnap
  const h4 = createMockRuntimeHarness({
    chatObj: gemChat,
    initialPluginStorage: {
      anchan_cache_guard_assist_v1: JSON.stringify({
        schemaVersion: 2,
        config: { ...core.createDefaultAssistConfig(), enabled: true, modelScope: 'gemini', ltmStrategy: 'tail' },
        chatStates: {},
      }),
    },
  });
  await h4.bootSettle();
  await h4.advanceTime(7000); // startup_settle_2 just ran -> cooldown active for 8s!
  const baseSys = 'Base Sys ' + 'S'.repeat(300);
  await h4.runBeforeRequestLiveSet(
    [{ role: 'system', content: baseSys }, { role: 'user', memo: 'u1', removable: true, content: 't1' }],
    'model'
  );
  // Two consecutive unconfirmed +400 char growth logs while inside 8s cooldown -> must NOT mark persistent_conflict!
  for (let k = 1; k <= 2; k++) {
    h4.setFetchLogs([
      {
        url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent',
        status: 200,
        timestamp: h4.getClock() + k * 100,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: baseSys + '\n\n' + `Unrecognized growth #${k} `.repeat(25) }] },
          contents: [{ role: 'user', parts: [{ text: `t1_${k}` }] }],
        }),
        response: JSON.stringify({ usageMetadata: { promptTokenCount: 2500, cachedContentTokenCount: 0, candidatesTokenCount: 20 } }),
      },
    ]);
    await h4.triggerScanViaOutputHook();
  }
  await h4.openDashboard();
  await h4.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'assist').dispatch('click');
  await h4.flushMicrotasks();
  assert.equal(
    h4.mockDocument.body.innerHTML.includes('재배치 충돌 지속'),
    false,
    'Transient cooldown skips must NOT falsely mark persistent_conflict!'
  );
  // Now switch room to Claude (skipped_non_gemini) -> must clear stale emitSnap so subsequent Claude log does NOT compare against Gemini emitSnap!
  h4.setChatObj({
    id: 'roomFableVm',
    note: '',
    message: [{ role: 'char', chatId: 'a2', data: 'hi', generationInfo: { model: 'claude-sonnet-4-6', maxContext: 64000 } }],
  });
  await h4.runBeforeRequestLiveSet(
    [{ role: 'system', content: baseSys }, { role: 'user', memo: 'u2', removable: true, content: 't2' }],
    'model'
  );
  h4.setFetchLogs([
    {
      url: 'https://api.anthropic.com/v1/messages',
      status: 200,
      timestamp: h4.getClock() + 500,
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        system: [{ type: 'text', text: baseSys + '\n\n[Memory]\nClaude turn memory.\n[/Memory]' }],
        messages: [{ role: 'user', content: 't2' }],
      }),
      response: JSON.stringify({ usage: { input_tokens: 2000, cache_read_input_tokens: 0, output_tokens: 20 } }),
    },
  ]);
  const eventsBeforeClaude = h4.replacerEvents.length;
  await h4.advanceTime(10000); // past cooldown
  await h4.triggerScanViaOutputHook();
  assert.equal(h4.replacerEvents.length, eventsBeforeClaude, 'Cleared emitSnap on non-Gemini passthrough must NOT trigger spurious promotion!');
  await h4.triggerUnload();
});

// T112. [v0.6.1] MILK Split-Chat(<lore>~</lore> 및 마지막 턴 직전 alwaysActive 로어북) 보존 + 과거 대화 중간 @@depth 2+ 및 Author's Note 꼬리 재배치 유지
test('T112: v0.6.1 Split-Chat (MILK) <lore>~</lore> & pre-last-turn alwaysActive lorebook preservation while keeping genuine mid-history Depth relocation', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfg = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    ltmStrategy: 'auto',
    modules: { lorebookAnchor: true, tailRelocation: true, quantizedWindow: false, systemFreeze: false },
  };
  const alwaysLore = {
    id: 'lbAlways1',
    comment: 'Static Profile',
    alwaysActive: true,
    mode: 'constant',
    content: '# Fuwawa Profile\nAlways-active character profile block that must stay intact in Split-Chat.',
  };

  // 1) MILK Split-Chat with <lore> ... </lore> between prior chat (0..-1) and latest input (-1..end)
  const milkMsgs = [
    { role: 'system', content: '<overview>MILK system base prompt.</overview>' },
    { role: 'system', memo: 'NewChat', content: '[Start a new chat]' },
    { role: 'user', removable: true, memo: 'u1', content: 'Good morning everyone.' },
    { role: 'system', content: 'Mid-history Depth 2 scene directive that breaks prefix cache!' },
    { role: 'assistant', removable: true, memo: 'a1', content: 'Morning! Ready for breakfast.' },
    { role: 'user', content: '<lore>' },
    { role: 'system', content: '# Body Measurements Are Implicit\nRule: Never use raw measurements.' },
    { role: 'system', content: alwaysLore.content },
    { role: 'user', content: '</lore>' },
    { role: 'system', content: '[Author Note] Keep pacing cozy and warm.' },
    { role: 'user', removable: true, memo: 'u2', content: 'Let us eat together.' },
  ];
  const rMilk = core.applyImplicitCacheAssist(milkMsgs, {
    type: 'model',
    chatKey: 'c:milkSplit',
    assistConfig: cfg,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
    chatObj: { note: '[Author Note] Keep pacing cozy and warm.', message: [] },
    lorebookEntries: [alwaysLore],
  });
  // <lore> ... </lore> inner blocks MUST remain intact in place (NOT hijacked to anchan_assist_tail!)
  assert.ok(rMilk.messages.some((m) => m.role === 'system' && m.content.includes('Body Measurements Are Implicit')));
  assert.ok(rMilk.messages.some((m) => m.role === 'system' && m.content.includes('Fuwawa Profile')));
  const tailMsg = rMilk.messages.find((m) => m.memo === 'anchan_assist_tail');
  assert.ok(tailMsg, 'Tail message must exist for genuine Depth 2 + Author Note');
  assert.equal(tailMsg.content.includes('Body Measurements Are Implicit'), false, '<lore> block must NOT be hijacked into anchan_assist_tail');
  assert.equal(tailMsg.content.includes('Fuwawa Profile'), false, '<lore> profile must NOT be hijacked into anchan_assist_tail');
  assert.ok(tailMsg.content.includes('Mid-history Depth 2 scene directive'), 'Genuine mid-history Depth 2 MUST relocate to tail');
  assert.ok(tailMsg.content.includes('[Author Note] Keep pacing cozy and warm.'), 'Author Note MUST relocate to tail');

  // 2) Wrapperless Split-Chat: alwaysActive lorebook placed right before lastChatIdx (after prevChatIdx) stays intact
  const noWrapMsgs = [
    { role: 'system', content: 'Static base.' },
    { role: 'user', removable: true, memo: 'u1', content: 'First turn' },
    { role: 'assistant', removable: true, memo: 'a1', content: 'First reply' },
    { role: 'system', content: alwaysLore.content },
    { role: 'user', removable: true, memo: 'u2', content: 'Second turn' },
  ];
  const rNoWrap = core.applyImplicitCacheAssist(noWrapMsgs, {
    type: 'model',
    chatKey: 'c:splitNoWrap',
    assistConfig: cfg,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
    lorebookEntries: [alwaysLore],
  });
  assert.ok(rNoWrap.messages.some((m) => m.role === 'system' && m.content.includes('Fuwawa Profile')), 'Wrapperless pre-last-turn alwaysActive lorebook must stay intact');
  assert.equal(rNoWrap.messages.some((m) => m.memo === 'anchan_assist_tail'), false);
});

// T113. [v0.6.1] 유미/커스텀 Gemini 프로바이더 선두 다중 system 병합 0 오탐 + 실제 sys0 +500자 성장/LTM 주입 감지 유지
test('T113: v0.6.1 Yumi/custom Gemini provider merged leading system blocks (0 false drift) while preserving real sys0 growth & LTM drift detection', () => {
  const ts = 1765100000000;
  const msgs = [
    { role: 'system', content: 'Main Prompt Header. ' + 'M'.repeat(600) },
    { role: 'system', content: 'Character Description Block. ' + 'D'.repeat(800) },
    { role: 'system', memo: 'NewChat', content: '[Start a new chat]' },
    { role: 'user', memo: 'u1', removable: true, content: 'hello' },
  ];
  const snap = core.buildAssistEmitFingerprint(msgs, { ts, chatKey: 'rYumi' });
  assert.ok(snap.leadingSystemChars > snap.sys0Chars + 800, 'leadingSystemChars must accumulate consecutive leading system blocks');

  // 1) Custom Gemini provider (e.g. Yumi) merges [0]+[1]+[2] with "\n\n" into systemInstruction -> 0 false drift!
  const mergedSysText = `${msgs[0].content}\n\n${msgs[1].content}\n\n${msgs[2].content}`;
  const dMerged = core.detectPostAssistOrderDrift(
    snap,
    {
      isError: false,
      isLikelyMain: true,
      format: 'gemini',
      chatKey: 'rYumi',
      ts: ts + 1000,
      segments: [
        { role: 'system', text: mergedSysText },
        { role: 'user', text: 'hello' },
      ],
    },
    []
  );
  assert.equal(dMerged.drifted, false, 'Custom Gemini provider merging consecutive leading system blocks must NOT falsely trigger drift');

  // 2) Real post-Anchan unrecognized +500 char growth on top of merged leading system MUST still trigger drift!
  const dRealGrow = core.detectPostAssistOrderDrift(
    snap,
    {
      isError: false,
      isLikelyMain: true,
      format: 'gemini',
      chatKey: 'rYumi',
      ts: ts + 1000,
      segments: [
        { role: 'system', text: mergedSysText + '\n\n' + 'Injected unknown plugin payload. '.repeat(20) },
        { role: 'user', text: 'hello' },
      ],
    },
    []
  );
  assert.equal(dRealGrow.drifted, true, 'Real +500 char growth beyond merged leading system must still trigger system_grew_after_anchan');
  assert.equal(dRealGrow.reason, 'system_grew_after_anchan');

  // 3) Real late LTM block injected into merged systemInstruction MUST still trigger system_ltm_after_anchan!
  const dLateLtm = core.detectPostAssistOrderDrift(
    snap,
    {
      isError: false,
      isLikelyMain: true,
      format: 'gemini',
      chatKey: 'rYumi',
      ts: ts + 1000,
      segments: [
        { role: 'system', text: mergedSysText + '\n\n[Memory]\nLate LTM injected after An-chan.\n[/Memory]' },
        { role: 'user', text: 'hello' },
      ],
    },
    []
  );
  assert.equal(dLateLtm.drifted, true);
  assert.equal(dLateLtm.reason, 'system_ltm_after_anchan');
});

// T114. [v0.6.1] 공식 RisuAI addRisuReplacer undefined 반환 거부 교차 감지 + #ag-assist-promote-tail withSafePermissionPrompt hide/show 보호
await asyncTest('T114: v0.6.1 upstream RisuAI undefined addRisuReplacer denial detection & manual promote button withSafePermissionPrompt guard', async () => {
  const gemChat = {
    id: 'roomUpstreamPerm',
    note: '',
    message: [{ role: 'char', chatId: 'a1', data: 'hi', generationInfo: { model: 'gemini-4-carbon', maxContext: 64000 } }],
  };
  const h = createMockRuntimeHarness({
    chatObj: gemChat,
    returnUndefinedOnAddReplacer: true,
    initialPluginStorage: {
      anchan_cache_guard_assist_v1: JSON.stringify({
        schemaVersion: 2,
        config: { ...core.createDefaultAssistConfig(), enabled: true, ltmStrategy: 'tail' },
        chatStates: {},
      }),
    },
  });
  await h.bootSettle();
  await h.advanceTime(12000);
  await h.openDashboard();
  await h.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'assist').dispatch('click');
  await h.flushMicrotasks();

  // Simulate upstream RisuAI 3-day reconfirm denial: addRisuReplacer returns undefined AND requestPluginPermission('replacer') returns false!
  h.containerEvents.length = 0;
  const addsBefore = h.replacerEvents.filter((e) => e.op === 'add').length;
  h.setDenyReplacerPermission(true);
  await h.mockDocument.getElementById('ag-assist-promote-tail').dispatch('click');
  await h.flushMicrotasks();

  const addsAfter = h.replacerEvents.filter((e) => e.op === 'add').length;
  assert.equal(addsAfter - addsBefore, 2, 'Undefined denial must trigger 1 retry before safe disable');
  const saved = JSON.parse(h.pluginStorageMap.get('anchan_cache_guard_assist_v1') || '{}');
  assert.equal(saved.config.enabled, false, 'Undefined denial on upstream RisuAI must disable assistConfig.enabled (zero zombie state)');
  assert.equal(h.getActiveReplacerCount(), 0);

  // Verify withSafePermissionPrompt wrapped the manual promote button (hide -> remove/add -> show:fullscreen)
  const hideIdx = h.containerEvents.indexOf('hide');
  const remIdx = h.containerEvents.indexOf('removeReplacer:beforeRequest');
  const showIdx = h.containerEvents.lastIndexOf('show:fullscreen');
  assert.ok(hideIdx >= 0 && remIdx > hideIdx && showIdx > remIdx, `Expected hide -> removeReplacer -> show:fullscreen, got: ${JSON.stringify(h.containerEvents)}`);
  await h.triggerUnload();
});

// T115. [v0.6.1] PocketRisu plugin:// 내부 프로바이더 브리지 로그 무해 필터링 + pluginStorage.setItem false 반환 안전 처리
await asyncTest('T115: v0.6.1 PocketRisu plugin:// internal provider bridge log filter & pluginStorage.setItem false return handling', async () => {
  // 1) PocketRisu plugin://<provider> internal adapter log with prompt_chat classifies as ignored_media (plugin_bridge), NOT unrecognized!
  const bridgeBody = JSON.stringify({
    prompt_chat: [{ role: 'system', content: 'Sys' }, { role: 'user', content: 'Hi' }],
    mode: 'v3',
    bias: [],
    max_tokens: 20000,
  });
  const cls = core.classifyFetchLogEntry(bridgeBody, 'plugin://Yumi Provider', [], {});
  assert.equal(cls.kind, 'ignored_media');
  assert.equal(cls.mediaType, 'plugin_bridge');

  const st = core.createSessionStore();
  core.ingestFetchLogs(
    st,
    [{ url: 'plugin://Yumi Provider', status: 200, body: bridgeBody, response: '{}', timestamp: Date.now() }],
    'rBridge',
    {}
  );
  assert.equal(st.diagnostics.unrecognizedCount, 0, 'plugin:// provider bridge must NOT inflate unrecognizedCount');
  assert.equal(st.diagnostics.ignoredMediaCount, 1);

  // 2) PocketRisu pluginStorage.setItem returning false must not crash or throw
  const h = createMockRuntimeHarness({
    failPluginStorageSetReturnFalse: true,
    chatObj: {
      id: 'roomSetFalse',
      note: '',
      message: [{ role: 'char', chatId: 'a1', data: 'hi', generationInfo: { model: 'gemini-4-carbon', maxContext: 64000 } }],
    },
  });
  await h.bootSettle();
  await h.openDashboard();
  await h.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'assist').dispatch('click');
  await h.flushMicrotasks();
  await h.mockDocument.getElementById('ag-assist-enabled').dispatch('change', { checked: true });
  await h.flushMicrotasks();
  assert.equal(h.pluginStorageMap.has('anchan_cache_guard_assist_v1'), false, 'Failed setItem returning false leaves storage uncorrupted without throwing');
  await h.triggerUnload();
});

// T116. [v0.6.2] 2B-lastUser-prefix: 최신 유저 전용 innerFormat 래퍼 꼬리 분리 + 전체 챗 일괄 innerFormat 보존
test('T116: v0.6.2 2B-lastUser-prefix relocates latest-only user innerFormat wrapper to tail while preserving universal chat innerFormat', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfg = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false },
  };
  const wrapper = '# Additional Information/Rule for 님프\n- Maintain tone and lore consistency.\n# User\'s input\n';

  // 1) Latest-only wrapper on Turn 2 (previous user turns have plain dialogue) -> wrapper extracted to tail, user text restored
  const chatObj1 = {
    id: 'room116a',
    note: '',
    message: [
      { role: 'user', chatId: 'u1', data: '첫 번째 대사입니다.' },
      { role: 'char', chatId: 'a1', data: '첫 번째 응답입니다.' },
      { role: 'user', chatId: 'u2', data: '....괜찮으시겠습니까? 세리나 같은 분이 저같은...' },
    ],
  };
  const msgs1 = [
    { role: 'system', content: 'Base system instructions.' },
    { role: 'user', removable: true, memo: 'u1', content: '첫 번째 대사입니다.' },
    { role: 'assistant', removable: true, memo: 'a1', content: '첫 번째 응답입니다.' },
    { role: 'user', removable: true, memo: 'u2', content: `${wrapper}....괜찮으시겠습니까? 세리나 같은 분이 저같은...` },
  ];
  const r1 = core.applyImplicitCacheAssist(msgs1, {
    type: 'model',
    chatKey: 'c:116a',
    assistConfig: cfg,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
    chatObj: chatObj1,
  });
  assert.equal(r1.modified, true, 'Latest-only user innerFormat wrapper must be relocated');
  const u2Out = r1.messages.find((m) => m.memo === 'u2');
  assert.equal(u2Out?.content, '....괜찮으시겠습니까? 세리나 같은 분이 저같은...', 'Last user message must contain pure user dialogue');
  const tailOut = r1.messages.find((m) => m.memo === 'anchan_assist_tail');
  assert.ok(tailOut && tailOut.content.includes('# Additional Information/Rule for 님프'), 'Wrapper must be relocated to role:user tail');

  // 2) Universal innerFormat applied to ALL user turns -> must NOT trigger false relocation
  const chatObj2 = {
    id: 'room116b',
    note: '',
    message: [
      { role: 'user', chatId: 'u1', data: 'Hello there.' },
      { role: 'char', chatId: 'a1', data: 'Welcome.' },
      { role: 'user', chatId: 'u2', data: 'How are you?' },
    ],
  };
  const msgs2 = [
    { role: 'system', content: 'Base system instructions.' },
    { role: 'user', removable: true, memo: 'u1', content: `${wrapper}Hello there.` },
    { role: 'assistant', removable: true, memo: 'a1', content: 'Welcome.' },
    { role: 'user', removable: true, memo: 'u2', content: `${wrapper}How are you?` },
  ];
  const r2 = core.applyImplicitCacheAssist(msgs2, {
    type: 'model',
    chatKey: 'c:116b',
    assistConfig: cfg,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
    chatObj: chatObj2,
  });
  assert.equal(r2.modified, false, 'Universal innerFormat present on previous user turns must stay intact');
  assert.equal(r2.messages.some((m) => m.memo === 'anchan_assist_tail'), false);
});

// T117. [v0.6.2] 2C role:'user' 최신 입력 직전 구조적 주입 카드 꼬리 재배치 + <lore>/상시 로어북/일반 대화 보존
test('T117: v0.6.2 2C relocates pre-latest-user structural role:user injection card while preserving <lore> wrappers, static lorebooks, and plain dialogue', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfg = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false },
  };
  const staticLore = {
    comment: 'World Lore',
    alwaysActive: true,
    mode: 'constant',
    content: '# Static World Lore\nThis constant lorebook should remain protected.',
  };
  const chatObj = {
    id: 'room117',
    note: '',
    message: [
      { role: 'user', chatId: 'u1', data: '첫 번째 대사입니다.' },
      { role: 'char', chatId: 'a1', data: '첫 번째 응답입니다.' },
      { role: 'user', chatId: 'u2', data: '두 번째 대사입니다.' },
    ],
  };
  const msgs = [
    { role: 'system', content: 'Base system prompt.' },
    { role: 'user', removable: true, memo: 'u1', content: '첫 번째 대사입니다.' },
    { role: 'assistant', removable: true, memo: 'a1', content: '첫 번째 응답입니다.' },
    { role: 'user', content: '<lore>' },
    { role: 'user', content: staticLore.content },
    { role: 'user', content: '</lore>' },
    { role: 'user', content: '# Additional Information/Rule for 님프\n- Always answer in character.\n# User\'s input' },
    { role: 'user', content: '일반 대화처럼 보이는 짧은 비태그 줄' },
    { role: 'user', removable: true, memo: 'u2', content: '두 번째 대사입니다.' },
  ];
  const res = core.applyImplicitCacheAssist(msgs, {
    type: 'model',
    chatKey: 'c:117',
    assistConfig: cfg,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
    chatObj,
    lorebookEntries: [staticLore],
  });
  assert.equal(res.modified, true, 'Structural role:user injection card before lastChatIdx must relocate');
  const tail = res.messages.find((m) => m.memo === 'anchan_assist_tail');
  assert.ok(tail && tail.content.includes('# Additional Information/Rule for 님프'), 'Structural injection card must be in tail');
  assert.ok(tail && !tail.content.includes('<lore>') && !tail.content.includes('Static World Lore'), '<lore> tags and static lorebook must NOT be relocated');
  assert.ok(tail && !tail.content.includes('일반 대화처럼 보이는 짧은 비태그 줄'), 'Non-structural plain user line must NOT be hijacked');
  assert.equal(res.messages.some((m) => m.content === '<lore>'), true);
  assert.equal(res.messages.some((m) => m.content === '</lore>'), true);
  assert.equal(res.messages.some((m) => m.content === staticLore.content), true);
  assert.equal(res.messages.some((m) => m.content === '일반 대화처럼 보이는 짧은 비태그 줄'), true);
});

// T118. [v0.6.2] Gemini rawMeta 원시 JSON 비교(contents[0] parts 분할 / generationConfig 변동 vs 100% 동일) + Export 1줄 출력
test('T118: v0.6.2 Gemini rawMeta detects raw JSON parts/generationConfig drift and emits clean raw-JSON check line on high-prefix low-cache turns', () => {
  const mkResp = (cached, prompt) =>
    JSON.stringify({
      usageMetadata: {
        promptTokenCount: prompt,
        cachedContentTokenCount: cached,
        candidatesTokenCount: 300,
      },
    });
  const bigPrefix = 'Static world lore block. '.repeat(200);
  const t0 = Date.now() - 120000;

  // Case 1: Identical text & raw JSON prefix, yet low server cached hit (3.3%) -> Export prints "앞단 비-텍스트 구조 100% 동일"
  const stSame = core.createSessionStore();
  const reqA = JSON.stringify({
    systemInstruction: { parts: [{ text: '<policy>Static system prompt.</policy>' }] },
    contents: [
      { role: 'user', parts: [{ text: bigPrefix }] },
      { role: 'model', parts: [{ text: 'First reply.' }] },
      { role: 'user', parts: [{ text: 'Turn 1 user.' }] },
    ],
    generationConfig: { temperature: 0.7 },
  });
  const reqB = JSON.stringify({
    systemInstruction: { parts: [{ text: '<policy>Static system prompt.</policy>' }] },
    contents: [
      { role: 'user', parts: [{ text: bigPrefix }] },
      { role: 'model', parts: [{ text: 'First reply.' }] },
      { role: 'user', parts: [{ text: 'Turn 1 user.' }] },
      { role: 'model', parts: [{ text: 'Second reply.' }] },
      { role: 'user', parts: [{ text: 'Turn 2 user.' }] },
    ],
    generationConfig: { temperature: 0.7 },
  });
  core.ingestFetchLogs(
    stSame,
    [
      { url: 'https://aiplatform.googleapis.com/v1/projects/p/locations/global/publishers/google/models/gemini-4-carbon:generateContent', status: 200, body: reqB, response: mkResp(1203, 36409), timestamp: t0 + 60000 },
      { url: 'https://aiplatform.googleapis.com/v1/projects/p/locations/global/publishers/google/models/gemini-4-carbon:generateContent', status: 200, body: reqA, response: mkResp(0, 34965), timestamp: t0 },
    ],
    'r118a',
    {}
  );
  const cfg118 = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: true, ttlMode: 'auto' };
  const stSameEval = core.evaluateGuardStatus(stSame.mainHistory, cfg118, 'r118a');
  const rptSame = core.buildAiConsultExport(stSame.mainHistory, stSameEval, cfg118, 'r118a', stSame.diagnostics, { scope: 'main', store: stSame });
  assert.ok(rptSame.includes('- 원시 JSON 검사: 앞단 비-텍스트 구조 100% 동일'), `Expected identical raw JSON line, got:\n${rptSame}`);

  // Case 2: Text looks identical after flattenContentValue, but contents[0].parts split + generationConfig mutated -> Export detects diff!
  const stDiff = core.createSessionStore();
  const half = Math.floor(bigPrefix.length / 2);
  const reqC = JSON.stringify({
    systemInstruction: { parts: [{ text: '<policy>Static system prompt.</policy>' }] },
    contents: [
      { role: 'user', parts: [{ text: bigPrefix.slice(0, half) }, { text: bigPrefix.slice(half) }] },
      { role: 'model', parts: [{ text: 'First reply.' }] },
      { role: 'user', parts: [{ text: 'Turn 1 user.' }] },
    ],
    generationConfig: { temperature: 0.7, seed: 12345 },
  });
  core.ingestFetchLogs(
    stDiff,
    [
      { url: 'https://aiplatform.googleapis.com/v1/projects/p/locations/global/publishers/google/models/gemini-4-carbon:generateContent', status: 200, body: reqC, response: mkResp(1203, 36409), timestamp: t0 + 60000 },
      { url: 'https://aiplatform.googleapis.com/v1/projects/p/locations/global/publishers/google/models/gemini-4-carbon:generateContent', status: 200, body: reqA, response: mkResp(0, 34965), timestamp: t0 },
    ],
    'r118b',
    {}
  );
  const stDiffEval = core.evaluateGuardStatus(stDiff.mainHistory, cfg118, 'r118b');
  const rptDiff = core.buildAiConsultExport(stDiff.mainHistory, stDiffEval, cfg118, 'r118b', stDiff.diagnostics, { scope: 'main', store: stDiff });
  assert.ok(rptDiff.includes('원시 JSON 검사: 차이 감지'), 'Expected raw JSON diff alert');
  assert.ok(rptDiff.includes('contents[0] 원시 JSON 변동 (parts: 1→2'), 'Expected contents[0] parts split detection');
  assert.ok(rptDiff.includes('generationConfig 변동'), 'Expected generationConfig drift detection');
});

// T119. [v0.6.2] plugin_telemetry 비채팅 필터링 + formatAssistExportSummary tel.label 상세 노출
test('T119: v0.6.2 plugin_telemetry payload classifies as ignored_media & formatAssistExportSummary exposes tel.label detail', () => {
  const telBody = JSON.stringify({
    contract: 'v1',
    plugin_version: '2.3.0',
    dropped_before: 0,
    events: [{ type: 'ping' }],
  });
  const cls = core.classifyFetchLogEntry(telBody, 'https://proxy.example.com/events', [], {});
  assert.equal(cls.kind, 'ignored_media');
  assert.equal(cls.mediaType, 'plugin_telemetry');

  const st = core.createSessionStore();
  core.ingestFetchLogs(
    st,
    [{ url: 'https://proxy.example.com/events', status: 200, body: telBody, response: '{}', timestamp: Date.now() }],
    'r119',
    {}
  );
  assert.equal(st.diagnostics.unrecognizedCount, 0, 'plugin_telemetry must not count as unrecognized');
  assert.equal(st.diagnostics.ignoredMediaCount, 1);

  const summary = core.formatAssistExportSummary(
    { ...core.createDefaultAssistConfig(), enabled: true },
    { status: 'settled', promotions: 0 },
    { status: 'applied', reason: 'applied', label: '꼬리 재배치 1건 · 로어북 앵커 2건(+1)' }
  );
  assert.ok(summary.includes('최근=applied(applied · 꼬리 재배치 1건 · 로어북 앵커 2건(+1))'), `Unexpected summary: ${summary}`);
});

// T120. [v0.6.3] 2B-lastUser-wrap: 최신 유저 앞(# User's input)+뒤((NOTE: Re-check ...)) 양쪽 래퍼 분리 + 일괄 suffix 보호
test('T120: v0.6.3 2B-lastUser-wrap extracts latest-only prefix+suffix wrappers while preserving universal suffix presets', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfg = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false },
  };
  const userLine = '(우진이 호의를 받아 씻는동안, 세리나는 계획을 찬찬히 세운다)';
  const suffixNote = '(NOTE: Re-check 우진 description, personality, and current scene goals before drafting the response.)';

  // 1) Latest-only prefix (# User's input) + suffix ((NOTE: ...)) -> pure user line restored, suffix moved to tail, simple heading omitted
  const chatObj1 = {
    id: 'room120a',
    note: '',
    message: [
      { role: 'user', chatId: 'u1', data: '첫 번째 대사입니다.' },
      { role: 'char', chatId: 'a1', data: '첫 번째 응답입니다.' },
      { role: 'user', chatId: 'u2', data: userLine },
    ],
  };
  const msgs1 = [
    { role: 'system', content: 'Base system instructions.' },
    { role: 'user', removable: true, memo: 'u1', content: '첫 번째 대사입니다.' },
    { role: 'assistant', removable: true, memo: 'a1', content: '첫 번째 응답입니다.' },
    { role: 'user', removable: true, memo: 'u2', content: `# User's input\n${userLine}\n${suffixNote}` },
    { role: 'assistant', content: '## Post Assistant Wall' },
    { role: 'user', content: '## Post User Checklist' },
  ];
  const r1 = core.applyImplicitCacheAssist(msgs1, {
    type: 'model',
    chatKey: 'c:120a',
    assistConfig: cfg,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
    chatObj: chatObj1,
  });
  assert.equal(r1.modified, true, 'Latest-only prefix+suffix wrapper must be relocated');
  const u2Out = r1.messages.find((m) => m.memo === 'u2');
  assert.equal(u2Out?.content, userLine, 'Last user message must contain only pure user dialogue');
  const tailOut = r1.messages.find((m) => m.memo === 'anchan_assist_tail');
  assert.ok(tailOut && tailOut.content.includes(suffixNote), 'Suffix note must be preserved in tail');
  assert.equal(tailOut.content.includes("# User's input"), false, 'Simple input heading label must not pollute tail');

  // 2) Universal suffix applied to ALL user turns -> must NOT trigger false relocation
  const chatObj2 = {
    id: 'room120b',
    note: '',
    message: [
      { role: 'user', chatId: 'u1', data: 'Hello.' },
      { role: 'char', chatId: 'a1', data: 'Hi.' },
      { role: 'user', chatId: 'u2', data: 'Next turn.' },
    ],
  };
  const msgs2 = [
    { role: 'system', content: 'Base system instructions.' },
    { role: 'user', removable: true, memo: 'u1', content: `Hello.\n${suffixNote}` },
    { role: 'assistant', removable: true, memo: 'a1', content: 'Hi.' },
    { role: 'user', removable: true, memo: 'u2', content: `Next turn.\n${suffixNote}` },
  ];
  const r2 = core.applyImplicitCacheAssist(msgs2, {
    type: 'model',
    chatKey: 'c:120b',
    assistConfig: cfg,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
    chatObj: chatObj2,
  });
  assert.equal(r2.modified, false, 'Universal suffix on previous user turns must stay intact');
});

// T121. [v0.6.3] 2C 짧은 # User's input 카드 제거 + 2D-postUserMerge (post assistant 벽 앞 인접 role:'user' 꼬리 이동)
test('T121: v0.6.3 2C strips short # User\'s input card & 2D-postUserMerge relocates adjacent post role:user before post assistant wall only', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfg = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false },
  };
  const chatObj = {
    id: 'room121',
    note: '',
    message: [
      { role: 'user', chatId: 'u1', data: '첫 번째 대사입니다.' },
      { role: 'char', chatId: 'a1', data: '첫 번째 응답입니다.' },
      { role: 'user', chatId: 'u2', data: '두 번째 대사입니다.' },
    ],
  };

  // 1) Separate # User's input (14 chars) before u2 + adjacent post role:user note right after u2 before non-prefill post assistant+user
  const msgsWithWall = [
    { role: 'system', content: 'Base system prompt.' },
    { role: 'user', removable: true, memo: 'u1', content: '첫 번째 대사입니다.' },
    { role: 'assistant', removable: true, memo: 'a1', content: '첫 번째 응답입니다.' },
    { role: 'user', content: "# User's input" },
    { role: 'user', removable: true, memo: 'u2', content: '두 번째 대사입니다.' },
    { role: 'user', content: '(NOTE: Re-check character traits and pacing guidelines before answering.)' },
    { role: 'assistant', content: '## Post Assistant Acknowledgment' },
    { role: 'user', content: '## Final Format Checklist' },
  ];
  const rWall = core.applyImplicitCacheAssist(msgsWithWall, {
    type: 'model',
    chatKey: 'c:121a',
    assistConfig: cfg,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
    chatObj,
  });
  assert.equal(rWall.modified, true);
  const u2Idx = rWall.messages.findIndex((m) => m.memo === 'u2');
  assert.ok(u2Idx >= 0);
  assert.equal(rWall.messages[u2Idx - 1]?.memo, 'a1', 'Short # User\'s input card before u2 must be removed');
  assert.equal(rWall.messages[u2Idx + 1]?.role, 'assistant', 'Non-prefill post assistant must immediately follow u2 to prevent Gemini user merge');
  const tail = rWall.messages.find((m) => m.memo === 'anchan_assist_tail');
  assert.ok(tail && tail.content.includes('(NOTE: Re-check character traits'), 'Adjacent post role:user note must relocate to tail after post assistant');
  assert.equal(tail.content.includes("# User's input"), false, 'Simple # User\'s input label must not be copied into tail');

  // 2) Without a non-prefill post assistant wall (only trailing prefill or standalone post user) -> 2D-postUserMerge must NOT relocate unnecessarily
  const msgsNoWall = [
    { role: 'system', content: 'Base system prompt.' },
    { role: 'user', removable: true, memo: 'u1', content: '첫 번째 대사입니다.' },
    { role: 'assistant', removable: true, memo: 'a1', content: '첫 번째 응답입니다.' },
    { role: 'user', removable: true, memo: 'u2', content: '두 번째 대사입니다.' },
    { role: 'user', content: '(NOTE: Trailing instruction with only prefill after it.)' },
    { role: 'assistant', content: '## Response' },
  ];
  const rNoWall = core.applyImplicitCacheAssist(msgsNoWall, {
    type: 'model',
    chatKey: 'c:121b',
    assistConfig: cfg,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
    chatObj,
  });
  assert.equal(rNoWall.modified, false, 'Without a non-prefill post assistant wall, post role:user must stay untouched');
});

// T122. [v0.6.4] 2D-postUserMerge 정적 post role:'system' (post assistant 벽 앞 인접) 꼬리 이동 + 벽 없을 때 유지 + 2B CRLF 정규화 매칭
test('T122: v0.6.4 2D-postUserMerge relocates static post role:system before post assistant wall & 2B-lastUser-wrap normalizes CRLF', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfg = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false },
  };
  const chatObj = {
    id: 'room122',
    note: '',
    message: [
      { role: 'user', chatId: 'u1', data: '첫 번째 대사입니다.' },
      { role: 'char', chatId: 'a1', data: '첫 번째 응답입니다.' },
      { role: 'user', chatId: 'u2', data: '12자 유저 대사임.' },
    ],
  };

  // 1) Static post role:system right after u2 and before non-prefill post assistant+user -> relocates on Turn 1!
  const msgsSysWall = [
    { role: 'system', content: 'Base system prompt.' },
    { role: 'user', removable: true, memo: 'u1', content: '첫 번째 대사입니다.' },
    { role: 'assistant', removable: true, memo: 'a1', content: '첫 번째 응답입니다.' },
    { role: 'user', removable: true, memo: 'u2', content: '12자 유저 대사임.' },
    { role: 'system', content: '(NOTE: Re-check character traits and pacing guidelines before answering.)' },
    { role: 'assistant', content: '## Post Assistant Wall' },
    { role: 'user', content: '## Final Checklist' },
  ];
  const rWall = core.applyImplicitCacheAssist(msgsSysWall, {
    type: 'model',
    chatKey: 'c:122a',
    assistConfig: cfg,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
    chatObj,
  });
  assert.equal(rWall.modified, true, 'Static post role:system adjacent to lastChatIdx before post assistant wall must relocate');
  const u2Idx = rWall.messages.findIndex((m) => m.memo === 'u2');
  assert.equal(rWall.messages[u2Idx + 1]?.role, 'assistant', 'Post assistant wall must immediately follow u2');
  const tail = rWall.messages.find((m) => m.memo === 'anchan_assist_tail');
  assert.ok(tail && tail.content.includes('(NOTE: Re-check character traits'), 'Relocated post system note must be preserved in tail');

  // 2) Without a non-prefill post assistant wall -> static post role:system stays untouched (T90 parity)
  const msgsNoWall = [
    { role: 'system', content: 'Base system prompt.' },
    { role: 'user', removable: true, memo: 'u1', content: '첫 번째 대사입니다.' },
    { role: 'assistant', removable: true, memo: 'a1', content: '첫 번째 응답입니다.' },
    { role: 'user', removable: true, memo: 'u2', content: '12자 유저 대사임.' },
    { role: 'system', content: 'STATIC JAILBREAK RULE AT END' },
  ];
  const rNoWall = core.applyImplicitCacheAssist(msgsNoWall, {
    type: 'model',
    chatKey: 'c:122b',
    assistConfig: cfg,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
    chatObj,
  });
  assert.equal(rNoWall.modified, false, 'Static post role:system without post assistant wall must remain untouched');

  // 3) 2B-lastUser-wrap handles CRLF mismatch between chatObj.data (LF) and prompt message (CRLF)
  const chatObjCrlf = {
    id: 'room122c',
    note: '',
    message: [
      { role: 'user', chatId: 'u1', data: '이전 줄 1\n이전 줄 2' },
      { role: 'char', chatId: 'a1', data: '응답입니다.' },
      { role: 'user', chatId: 'u2', data: '첫 줄 대사\n둘째 줄 대사' },
    ],
  };
  const msgsCrlf = [
    { role: 'system', content: 'Base system prompt.' },
    { role: 'user', removable: true, memo: 'u1', content: '이전 줄 1\n이전 줄 2' },
    { role: 'assistant', removable: true, memo: 'a1', content: '응답입니다.' },
    { role: 'user', removable: true, memo: 'u2', content: "# User's input\r\n첫 줄 대사\r\n둘째 줄 대사\r\n(NOTE: Re-check scene pacing and rules carefully.)" },
  ];
  const rCrlf = core.applyImplicitCacheAssist(msgsCrlf, {
    type: 'model',
    chatKey: 'c:122c',
    assistConfig: cfg,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
    chatObj: chatObjCrlf,
  });
  assert.equal(rCrlf.modified, true, 'CRLF mismatch must still match and extract wrapper');
  assert.equal(rCrlf.messages.find((m) => m.memo === 'u2')?.content, '첫 줄 대사\n둘째 줄 대사');
  assert.ok(rCrlf.messages.find((m) => m.memo === 'anchan_assist_tail')?.content.includes('(NOTE: Re-check scene pacing'));
});

// =========================================================================
// v0.7.0 Gemini 4 2,049 데드존 · 정적 앵커 · 체크포인트 #1 안전망 회귀 테스트 (T123 ~ T128)
// =========================================================================

// T123. [v0.7.0] M1/M2 정적 앵커 승격 + Gemini 4 2,049 데드존 억제 (대형 방 4턴 복제 시뮬레이션)
test('T123: v0.7.0 M1/M2 promotes invariant 2B/2C/2D static cards to pre-chat anchor and suppresses trailing tail well below 2,049 tokens across 4 turns', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfg = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: {
      lorebookAnchor: true,
      tailRelocation: true,
      quantizedWindow: true,
      systemFreeze: false,
      promoteStaticToSystem: false,
    },
  };

  const makeRuleCard = (idx, chars = 1100) => {
    const line = `[RULE-${idx}] Maintain character voice, sensory pacing, spatial coherence, and strict continuity across scenes.\n`;
    return `# Static Rule Card ${idx}\n` + line.repeat(Math.ceil(chars / line.length)).slice(0, chars);
  };
  const sysBase = '<policy>\n' + 'Core policy guideline for immersive storytelling.\n'.repeat(115) + '</policy>';
  const userBig = '# Overall World & Character Bible\n' + 'Detailed canonical setting description and lore.\n'.repeat(1600);
  const greeting = '## Response\n### Chapter 0\n' + 'Opening scene narrative text. '.repeat(60);
  const postModel =
    "No harms detected. I will proceed with drafting a response.\n\nUnderstood. AI will respond following the guidelines.";
  const postUser = 'Alright. Go ahead.';
  const staticCards = Array.from({ length: 10 }, (_, i) => makeRuleCard(i + 1, 1100));

  const buildTurn = (turnNum) => {
    const chatMessage = [];
    const dialog = [];
    for (let k = 1; k <= 7 + turnNum; k++) {
      const uTxt = `유저 턴 ${k} 입력입니다.`;
      const aTxt = `## Response\n### Chapter ${k}\n` + `Turn ${k} narrative body text. `.repeat(45);
      chatMessage.push({ role: 'user', chatId: `u${k}`, data: uTxt });
      dialog.push({ role: 'user', removable: true, memo: `u${k}`, content: uTxt });
      if (k < 7 + turnNum) {
        chatMessage.push({ role: 'char', chatId: `a${k}`, data: aTxt });
        dialog.push({ role: 'assistant', removable: true, memo: `a${k}`, content: aTxt });
      }
    }
    const lastUIdx = dialog.length - 1;
    const latestU = dialog[lastUIdx];
    // 2B-lastUser-wrap (2 cards: lead + trail)
    const wrappedLatest = {
      ...latestU,
      content: `${staticCards[0]}\n${latestU.content}\n${staticCards[1]}`,
    };
    const msgs = [
      { role: 'system', content: sysBase },
      { role: 'user', content: userBig },
      { role: 'assistant', content: greeting },
      ...dialog.slice(0, lastUIdx - 2),
      // 2C Depth system + user static cards (4 cards)
      { role: 'system', content: staticCards[2] },
      { role: 'user', content: staticCards[3] },
      ...dialog.slice(lastUIdx - 2, lastUIdx),
      { role: 'system', content: staticCards[4] },
      { role: 'user', content: staticCards[5] },
      wrappedLatest,
      // 2D-postUserMerge before assistant wall (4 cards: 2 system + 2 user)
      { role: 'system', content: staticCards[6] },
      { role: 'user', content: staticCards[7] },
      { role: 'system', content: staticCards[8] },
      { role: 'user', content: staticCards[9] },
      { role: 'assistant', content: postModel },
      { role: 'user', content: postUser },
    ];
    return { msgs, chatObj: { id: 'room123', note: '', message: chatMessage } };
  };

  let state = core.createEmptyChatAssistState();
  let prevSegs = null;
  for (let t = 1; t <= 4; t++) {
    const { msgs, chatObj } = buildTurn(t);
    const res = core.applyImplicitCacheAssist(msgs, {
      type: 'model',
      chatKey: 'c:room123',
      assistConfig: cfg,
      chatState: state,
      modelCtx: gem,
      chatObj,
    });
    assert.equal(res.modified, true, `Turn ${t} must be assisted`);
    assert.equal(res.nextChatState.staticAnchorLedger.length, 10, `Turn ${t}: all 10 static cards must stay anchored`);
    assert.equal(
      res.messages.some((m) => m.memo === 'anchan_assist_static_anchor'),
      true,
      `Turn ${t}: pre static anchor message must exist`
    );
    assert.equal(
      res.messages.some((m) => m.memo === 'anchan_assist_tail'),
      false,
      `Turn ${t}: invariant static cards must NOT be re-attached to dynamic tail`
    );
    assert.ok(
      res.telemetry.trailingPostEstTokens < 250,
      `Turn ${t}: trailing post tokens must be tiny (<250 << 2049), got ${res.telemetry.trailingPostEstTokens}`
    );
    if (t >= 2) {
      assert.equal(res.telemetry.staticAnchorDedupedCount, 10, `Turn ${t}: all 10 static cards must be deduped`);
    }
    const segs = openAiMsgsToGeminiSegments(res.messages);
    if (prevSegs) {
      const diff = core.computePrefixDiff(prevSegs, segs, { format: 'gemini', laneKind: 'main' });
      assert.ok(diff.prefixMatchPct >= 97, `Turn ${t}: expected >=97% prefix match, got ${diff.prefixMatchPct}%`);
      assert.ok(
        diff.prevTailEstTokens < 250,
        `Turn ${t}: Gemini prevTailEstTokens must stay << 2,049, got ${diff.prevTailEstTokens}`
      );
      assert.equal(segs[0].text, prevSegs[0].text, 'systemInstruction must remain 100% byte-identical');
      assert.equal(segs[1].text, prevSegs[1].text, 'contents[0] (user#1 + static anchor) must remain 100% byte-identical');
    }
    prevSegs = segs;
    state = res.nextChatState;
  }
});

// T124. [v0.7.0] 정적 앵커 변동 감지(앞단 불변 + 꼬리 갱신 + 2회 변동 volatile) · Warm 세션 턴-앵커 · Author Note/LTM 비승격 · 대형 post 단독 카드 추출
test('T124: v0.7.0 static anchor mutation handling, warm turn-anchor placement, Author Note/LTM exclusion, and large post-wall static extraction', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfg = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false, promoteStaticToSystem: false },
  };
  const bigCard = (tag, bodyExtra = '') =>
    `# ${tag}\n` + ('Persistent narrative instruction line for consistent prose output.\n'.repeat(35) + bodyExtra);
  const cardA1 = bigCard('RuleAlpha', 'Mode: Alpha-1');
  const cardA2 = bigCard('RuleAlpha', 'Mode: Alpha-2');
  const cardA3 = bigCard('RuleAlpha', 'Mode: Alpha-3');
  const cardB = bigCard('RuleBeta');
  const cardC = bigCard('RuleGamma');
  const postLargeAfterWall = `Alright. Go ahead.\n\n# PostWallStaticChecklist\n${'Ensure formatting fidelity and tone alignment across output paragraphs.\n'.repeat(45)}`;
  const authorNote = '[Author Note] Keep the rain atmosphere moody.';
  const ltmBlock = '<Past Events Summary>\nMet Alice at the station.\n</Past Events Summary>';

  const mkTurn = (turnIdx, alphaCard) => {
    const chatMessage = [];
    const dialog = [];
    for (let k = 1; k <= turnIdx + 1; k++) {
      chatMessage.push({ role: 'user', chatId: `u${k}`, data: `User turn ${k}` });
      dialog.push({ role: 'user', removable: true, memo: `u${k}`, content: `User turn ${k}` });
      if (k < turnIdx + 1) {
        chatMessage.push({ role: 'char', chatId: `a${k}`, data: `Assistant turn ${k}` });
        dialog.push({ role: 'assistant', removable: true, memo: `a${k}`, content: `Assistant turn ${k}` });
      }
    }
    const msgs = [
      { role: 'system', content: `Base system.\n\n${ltmBlock}` },
      { role: 'assistant', content: 'Greeting.' },
      ...dialog.slice(0, -1),
      { role: 'system', content: alphaCard },
      { role: 'system', content: cardB },
      { role: 'system', content: cardC },
      { role: 'system', content: authorNote },
      dialog[dialog.length - 1],
      { role: 'assistant', content: 'Understood. Starting response.' },
      { role: 'user', content: postLargeAfterWall },
    ];
    return { msgs, chatObj: { id: 'room124', note: authorNote, message: chatMessage } };
  };

  // Turn 1: 3 depth static cards + large post-wall card promoted to pre anchor; Author Note & LTM stay in dynamic tail!
  const t1 = mkTurn(1, cardA1);
  const r1 = core.applyImplicitCacheAssist(t1.msgs, {
    type: 'model',
    chatKey: 'c:124',
    assistConfig: cfg,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
    chatObj: t1.chatObj,
  });
  const preAnchor1 = r1.messages.find((m) => m.memo === 'anchan_assist_static_anchor');
  assert.ok(preAnchor1 && preAnchor1.content.includes('RuleAlpha') && preAnchor1.content.includes('PostWallStaticChecklist'));
  assert.equal(preAnchor1.content.includes('Keep the rain atmosphere moody'), false, 'Author Note must NEVER be promoted to static anchor');
  assert.equal(preAnchor1.content.includes('Met Alice at the station'), false, 'LTM must NEVER be promoted to static anchor');
  const tail1 = r1.messages.find((m) => m.memo === 'anchan_assist_tail');
  assert.ok(tail1 && tail1.content.includes('Keep the rain atmosphere moody') && tail1.content.includes('Met Alice at the station'));
  // Only-post-user trigger ("Alright. Go ahead.") preserved so request does not end on model role
  assert.equal(r1.messages[r1.messages.length - 2].content, 'Alright. Go ahead.');
  assert.ok(r1.telemetry.trailingPostEstTokens < 400);

  // Turn 2: RuleAlpha mutates (v1 -> v2) -> preAnchor1 MUST stay byte-identical (still v1!), updated v2 routed to tail!
  const t2 = mkTurn(2, cardA2);
  const r2 = core.applyImplicitCacheAssist(t2.msgs, {
    type: 'model',
    chatKey: 'c:124',
    assistConfig: cfg,
    chatState: r1.nextChatState,
    modelCtx: gem,
    chatObj: t2.chatObj,
  });
  const preAnchor2 = r2.messages.find((m) => m.memo === 'anchan_assist_static_anchor');
  assert.equal(preAnchor2.content, preAnchor1.content, 'Pre static anchor MUST stay 100% byte-identical even when a card mutates');
  const tail2 = r2.messages.find((m) => m.memo === 'anchan_assist_tail');
  assert.ok(tail2 && tail2.content.includes('Mode: Alpha-2'), 'Mutated card update must be delivered via dynamic tail');
  assert.equal(tail2.content.includes('RuleBeta'), false, 'Unchanged RuleBeta must stay deduped');

  // Turn 3: RuleAlpha mutates again (v2 -> v3) -> slotKey promoted to volatileStaticAnchorKeys, still routed to tail!
  const t3 = mkTurn(3, cardA3);
  const r3 = core.applyImplicitCacheAssist(t3.msgs, {
    type: 'model',
    chatKey: 'c:124',
    assistConfig: cfg,
    chatState: r2.nextChatState,
    modelCtx: gem,
    chatObj: t3.chatObj,
  });
  assert.ok(r3.nextChatState.volatileStaticAnchorKeys.length >= 1, 'Repeatedly mutating slot must promote to volatileStaticAnchorKeys');
  assert.equal(r3.messages.find((m) => m.memo === 'anchan_assist_static_anchor').content, preAnchor1.content);
  assert.ok(r3.messages.find((m) => m.memo === 'anchan_assist_tail').content.includes('Mode: Alpha-3'));

  // Warm session new large static card on Turn 4 (1st sighting under 1,400 budget -> tracked), then repeats identically on Turn 5 -> promoted as Append-Only turn-anchor (never mutates pre anchor!)
  const cardWarmNew = bigCard('WarmMidSessionRule');
  const t4 = mkTurn(4, cardA3);
  t4.msgs.splice(t4.msgs.length - 3, 0, { role: 'system', content: cardWarmNew });
  const r4 = core.applyImplicitCacheAssist(t4.msgs, {
    type: 'model',
    chatKey: 'c:124',
    assistConfig: cfg,
    chatState: r3.nextChatState,
    modelCtx: gem,
    chatObj: t4.chatObj,
  });
  assert.equal(r4.messages.find((m) => m.memo === 'anchan_assist_static_anchor').content, preAnchor1.content, 'Warm new card must NOT mutate pre anchor');
  assert.equal(r4.messages.find((m) => m.memo === 'anchan_assist_tail').content.includes('WarmMidSessionRule'), true, '1st sighting under 1,400 budget waits for repeat confirmation');

  const t5 = mkTurn(5, cardA3);
  t5.msgs.splice(t5.msgs.length - 3, 0, { role: 'system', content: cardWarmNew });
  const r5 = core.applyImplicitCacheAssist(t5.msgs, {
    type: 'model',
    chatKey: 'c:124',
    assistConfig: cfg,
    chatState: r4.nextChatState,
    modelCtx: gem,
    chatObj: t5.chatObj,
  });
  assert.equal(r5.messages.find((m) => m.memo === 'anchan_assist_static_anchor').content, preAnchor1.content, 'Warm 2-turn confirmed card must NOT mutate pre anchor');
  assert.equal(
    r5.messages.some((m) => typeof m.memo === 'string' && m.memo.startsWith('anchan_assist_static_turn_')),
    true,
    'Warm session 2-turn confirmed static card must anchor Append-Only at current turn'
  );
  assert.equal(r5.messages.find((m) => m.memo === 'anchan_assist_tail').content.includes('WarmMidSessionRule'), false, 'Promoted warm card must be removed from dynamic tail');
});

// T125. [v0.7.0] 체크포인트 #1 안전망 (기본 OFF · Gemini 전용 · user#1 -> systemInstruction 승격 · model 시작 스텁 · 2턴 변동 자동 롤백 · 비-Gemini 무영향)
test('T125: v0.7.0 Checkpoint #1 safety net defaults OFF, promotes large #2 user #1 on Gemini with user stub & auto-rollback, and leaves Anthropic/OpenAI untouched', () => {
  const def = core.createDefaultAssistConfig();
  assert.equal(def.modules.promoteStaticToSystem, false, 'Checkpoint #1 promotion MUST default OFF');

  const sysBase = '<policy>Core system policy text.</policy>';
  const bigUser1 = '# Overall Character & World Setting\n' + 'Canonical immutable world bible line.\n'.repeat(260);
  const bigUser1MutA = `${bigUser1}\nStateTick: 2`;
  const bigUser1MutB = `${bigUser1}\nStateTick: 3`;
  const mkMsgs = (u1Text, turnIdx = 1) => {
    const out = [
      { role: 'system', content: sysBase },
      { role: 'user', content: u1Text },
      { role: 'assistant', content: 'Greeting chapter 0.' },
    ];
    for (let k = 1; k <= turnIdx; k++) {
      out.push({ role: 'user', removable: true, memo: `u${k}`, content: `Turn ${k} user.` });
      if (k < turnIdx) out.push({ role: 'assistant', removable: true, memo: `a${k}`, content: `Turn ${k} reply.` });
    }
    return out;
  };
  const mkChatObj = (turnIdx) => ({
    id: 'room125',
    note: '',
    message: Array.from({ length: turnIdx }, (_, i) => ({ role: 'user', chatId: `u${i + 1}`, data: `Turn ${i + 1} user.` })),
  });

  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const anth = { model: 'claude-opus-4-6', format: 'anthropic', confidence: 'known_non_gemini', isGemini: false, isKnownNonGemini: true };
  const oai = { model: 'gpt-5', format: 'openai', confidence: 'known_non_gemini', isGemini: false, isKnownNonGemini: true };

  // 1) Default OFF -> untouched
  const cfgOff = {
    ...def,
    enabled: true,
    modules: { lorebookAnchor: false, tailRelocation: false, quantizedWindow: false, systemFreeze: false, promoteStaticToSystem: false },
  };
  const rOff = core.applyImplicitCacheAssist(mkMsgs(bigUser1, 1), {
    type: 'model',
    chatKey: 'c:125',
    assistConfig: cfgOff,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
    chatObj: mkChatObj(1),
  });
  assert.equal(rOff.modified, false);
  assert.equal(rOff.messages[0].content, sysBase);

  // 2) ON + Gemini -> big #2 user #1 promoted into sys0 + user lead stub protects contents[0] from role:'model'!
  const cfgOn = {
    ...def,
    enabled: true,
    modelScope: 'all',
    modules: { lorebookAnchor: false, tailRelocation: false, quantizedWindow: false, systemFreeze: false, promoteStaticToSystem: true },
  };
  const rGem1 = core.applyImplicitCacheAssist(mkMsgs(bigUser1, 1), {
    type: 'model',
    chatKey: 'c:125g',
    assistConfig: cfgOn,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
    chatObj: mkChatObj(1),
  });
  assert.equal(rGem1.modified, true);
  assert.equal(rGem1.telemetry.systemPromotionStatus, 'promoted');
  assert.equal(rGem1.telemetry.systemPromotedCount, 1);
  assert.ok(rGem1.messages[0].content.includes(sysBase) && rGem1.messages[0].content.includes('Overall Character & World Setting'));
  assert.equal(rGem1.messages[1].role, 'user', 'First non-system message must stay role:user (stub prevents role:model contents[0])');
  assert.equal(rGem1.messages[1].memo, 'anchan_assist_sys_promoted_stub');
  assert.equal(rGem1.messages[2].content, 'Greeting chapter 0.');

  // 3) ON + Anthropic / OpenAI (even with modelScope:'all') -> 100% untouched!
  const rAnth = core.applyImplicitCacheAssist(mkMsgs(bigUser1, 1), {
    type: 'model',
    chatKey: 'c:125a',
    assistConfig: cfgOn,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: anth,
    chatObj: mkChatObj(1),
  });
  assert.equal(rAnth.modified, false, 'Anthropic must NEVER receive Checkpoint #1 system promotion');
  assert.equal(rAnth.telemetry.systemPromotionStatus, 'skipped_non_gemini');

  const rOai = core.applyImplicitCacheAssist(mkMsgs(bigUser1, 1), {
    type: 'model',
    chatKey: 'c:125o',
    assistConfig: cfgOn,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: oai,
    chatObj: mkChatObj(1),
  });
  assert.equal(rOai.modified, false, 'OpenAI must NEVER receive Checkpoint #1 system promotion');
  assert.equal(rOai.telemetry.systemPromotionStatus, 'skipped_non_gemini');

  // 4) Auto-rollback if promoted block mutates across 2 distinct turns!
  const rGem2 = core.applyImplicitCacheAssist(mkMsgs(bigUser1MutA, 2), {
    type: 'model',
    chatKey: 'c:125g',
    assistConfig: cfgOn,
    chatState: rGem1.nextChatState,
    modelCtx: gem,
    chatObj: mkChatObj(2),
  });
  assert.equal(rGem2.telemetry.systemPromotionStatus, 'promoted', '1st mutation warns internally before rollback');
  const rGem3 = core.applyImplicitCacheAssist(mkMsgs(bigUser1MutB, 3), {
    type: 'model',
    chatKey: 'c:125g',
    assistConfig: cfgOn,
    chatState: rGem2.nextChatState,
    modelCtx: gem,
    chatObj: mkChatObj(3),
  });
  assert.equal(rGem3.telemetry.systemPromotionStatus, 'auto_rolled_back', '2nd mutation must trigger automatic safety rollback');
  assert.equal(rGem3.nextChatState.systemPromotionState.autoRolledBack, true);
  assert.equal(rGem3.messages[0].content, sysBase, 'Rolled back request must restore original systemInstruction');
  assert.equal(rGem3.messages[1].content, bigUser1MutB, 'Rolled back request must restore original #2 user #1 block');
});

// T126. [v0.7.0] Gemini 4 2,049 토큰 데드존 자동 감지 (확정/스트리밍 위험/지연 usage/경계값/비-Gemini4 0 오탐/AI 상담 로그·안전 진단서)
test('T126: v0.7.0 Gemini 4 2,049-token deadzone detector catches confirmed sys-only hit & streaming risk with zero false positives on healthy/non-Gemini4 turns', () => {
  const urlGem4 = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent';
  const sysText = '<policy>' + 'System guideline text. '.repeat(240) + '</policy>'; // ~5.5KB (~1450 est tok)
  const bigUser1 = '# Overall ' + 'Immutable setting block text. '.repeat(2500); // ~75KB (~19500 est tok)
  const bigTail = '[An-chan Context Reference]\n\n' + 'Repeated static rule text line.\n'.repeat(340); // ~10.9KB (~2860 est tok > 2049)
  const smallTail = '[An-chan Context Reference]\n\n' + 'Short note.\n'.repeat(40); // ~480 chars (~130 est tok)
  const t0 = Date.now() - 120000;

  const mkGemReq = (turns, tailText) =>
    JSON.stringify({
      systemInstruction: { parts: [{ text: sysText }] },
      contents: [
        { role: 'user', parts: [{ text: bigUser1 }] },
        { role: 'model', parts: [{ text: 'Chapter 0.' }] },
        ...Array.from({ length: turns }, (_, i) => [
          { role: 'user', parts: [{ text: `User turn ${i + 1}` }] },
          { role: 'model', parts: [{ text: `Model reply ${i + 1}` }] },
        ]).flat(),
        { role: 'user', parts: [{ text: `User turn ${turns + 1}` }] },
        { role: 'model', parts: [{ text: 'Understood.' }] },
        { role: 'user', parts: [{ text: `Alright. Go ahead.\n\n${tailText}` }] },
      ],
    });
  const mkGemResp = (cached, prompt) =>
    JSON.stringify({ usageMetadata: { promptTokenCount: prompt, cachedContentTokenCount: cached, candidatesTokenCount: 16 } });

  // 1) Confirmed deadzone overflow (C1-T4 replica: cached=1358 / 26100 = 5.2%, prevTail ~2900 > 2049)
  const stDead = core.createSessionStore();
  core.ingestFetchLogs(
    stDead,
    [
      { url: urlGem4, status: 200, body: mkGemReq(3, bigTail), response: mkGemResp(1358, 26100), timestamp: t0 + 60000 },
      { url: urlGem4, status: 200, body: mkGemReq(2, bigTail), response: mkGemResp(0, 25500), timestamp: t0 },
    ],
    'r126a'
  );
  const latestDead = stDead.mainHistory[0];
  assert.ok(latestDead.geminiDeadzoneDiag?.detected, 'Confirmed Gemini 4 deadzone overflow must be detected');
  assert.equal(latestDead.geminiDeadzoneDiag.level, 'confirmed');
  assert.equal(latestDead.geminiDeadzoneDiag.sysOnlyHit, true);
  assert.equal(latestDead.geminiDeadzoneDiag.expectedCheckpoint2Tokens, 25500 - 2049);

  const cfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: false, ttlMode: 'auto' };
  const evDead = core.evaluateGuardStatus(stDead.mainHistory, cfg, 'r126a');
  assert.equal(evDead.deadzoneWarn, true);
  assert.ok(evDead.shortTitle.includes('2,049'), `Expected 2,049 in shortTitle, got: ${evDead.shortTitle}`);

  const safeRpt = core.buildSafeDiagnosticReport(stDead.mainHistory, evDead, cfg, 'r126a', stDead.diagnostics);
  assert.ok(safeRpt.includes('Gemini4 데드존 초과'), 'Safe report must include Gemini4 deadzone tag');
  const consultMd = core.buildAiConsultExport(stDead.mainHistory, evDead, cfg, 'r126a', stDead.diagnostics, { scope: 'main', store: stDead });
  assert.ok(consultMd.includes('Gemini 4 데드존 검사: [초과 확정]'), 'AI consult export must include confirmed deadzone check');

  // 2) Streaming (no usage) with tail >= 2049 -> suspected, then delayed usage updates to confirmed!
  const stStream = core.createSessionStore();
  const reqS1 = mkGemReq(2, bigTail);
  const reqS2 = mkGemReq(3, bigTail);
  core.ingestFetchLogs(
    stStream,
    [
      { url: urlGem4, status: 200, body: reqS2, response: 'Streaming', timestamp: t0 + 60000 },
      { url: urlGem4, status: 200, body: reqS1, response: mkGemResp(0, 25500), timestamp: t0 },
    ],
    'r126b'
  );
  assert.equal(stStream.mainHistory[0].geminiDeadzoneDiag?.level, 'suspected', 'Streaming tail >= 2,049 must flag suspected');
  // Delayed usage arrives later on same slot
  core.ingestFetchLogs(
    stStream,
    [
      { url: urlGem4, status: 200, body: reqS2, response: mkGemResp(1358, 26100), timestamp: t0 + 60000 },
      { url: urlGem4, status: 200, body: reqS1, response: mkGemResp(0, 25500), timestamp: t0 },
    ],
    'r126b'
  );
  assert.equal(stStream.mainHistory[0].geminiDeadzoneDiag?.level, 'confirmed', 'Delayed usage must upgrade suspected to confirmed');

  // 3) Healthy small tail (< 2049, 88% hit) -> null (0 false positive)
  const stOk = core.createSessionStore();
  core.ingestFetchLogs(
    stOk,
    [
      { url: urlGem4, status: 200, body: mkGemReq(3, smallTail), response: mkGemResp(21070, 23850), timestamp: t0 + 60000 },
      { url: urlGem4, status: 200, body: mkGemReq(2, smallTail), response: mkGemResp(0, 23200), timestamp: t0 },
    ],
    'r126c'
  );
  assert.equal(stOk.mainHistory[0].geminiDeadzoneDiag, null, 'Healthy <2049 tail with 88% hit must NOT trigger deadzone diag');

  // 4) Non-Gemini 4 models (Gemini 2.5 Pro, Anthropic, OpenAI) -> null (0 false positive)
  const stGem25 = core.createSessionStore();
  const urlGem25 = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent';
  core.ingestFetchLogs(
    stGem25,
    [
      { url: urlGem25, status: 200, body: mkGemReq(3, bigTail), response: mkGemResp(1358, 26100), timestamp: t0 + 60000 },
      { url: urlGem25, status: 200, body: mkGemReq(2, bigTail), response: mkGemResp(0, 25500), timestamp: t0 },
    ],
    'r126d'
  );
  assert.equal(stGem25.mainHistory[0].geminiDeadzoneDiag, null, 'Non-Gemini-4 model must NOT trigger Gemini 4 deadzone diag');
});

// T127. [v0.7.0] 전수 점검 회귀 — 2C 중간 Depth role:'user' 카드 · analyzePromptStructure CRLF 구제 · 60KB 캡 · 드리프트 대칭성
test('T127: v0.7.0 audit regressions — mid-history 2C role:user card, CRLF last-user rescue, 60KB staticAnchor trim, and 0 false drift with promoted system + static anchor', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfg = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false, promoteStaticToSystem: true },
  };
  const sysBase = '<policy>Static policy base.</policy>';
  const bigUser1 = '# Overall Bible\n' + 'Immutable lore paragraph text.\n'.repeat(240);
  const midDepthUserCard = '# Depth-3 Narrative Directive\n- Always maintain tense third-person perspective.\n' + 'Rule detail.\n'.repeat(40);
  const postSysCard = '# Post System Rule\n' + 'Post system rule detail.\n'.repeat(40);
  const postUserCard = '# Post User Rule\n' + 'Post user rule detail.\n'.repeat(40);
  const chatObj = {
    id: 'room127',
    note: '',
    message: [
      { role: 'user', chatId: 'u1', data: '첫 턴 대사' },
      { role: 'char', chatId: 'a1', data: '첫 턴 응답' },
      { role: 'user', chatId: 'u2', data: '둘째 턴 대사' },
      { role: 'char', chatId: 'a2', data: '둘째 턴 응답' },
      { role: 'user', chatId: 'u3', data: '셋째 턴\n줄바꿈 대사' },
    ],
  };
  // Last user lacks removable/memo AND uses CRLF wrapper!
  const msgs = [
    { role: 'system', content: sysBase },
    { role: 'user', content: bigUser1 },
    { role: 'assistant', content: 'Greeting.' },
    { role: 'user', removable: true, memo: 'u1', content: '첫 턴 대사' },
    { role: 'assistant', removable: true, memo: 'a1', content: '첫 턴 응답' },
    { role: 'user', content: midDepthUserCard }, // mid-history (<= prevChatIdx) structural role:user Depth card!
    { role: 'user', removable: true, memo: 'u2', content: '둘째 턴 대사' },
    { role: 'assistant', removable: true, memo: 'a2', content: '둘째 턴 응답' },
    { role: 'user', content: "# User's input\r\n셋째 턴\r\n줄바꿈 대사\r\n(NOTE: Check continuity and style carefully.)" },
    { role: 'system', content: postSysCard },
    { role: 'user', content: postUserCard },
    { role: 'assistant', content: 'Understood.' },
    { role: 'user', content: 'Go ahead.' },
  ];
  const res = core.applyImplicitCacheAssist(msgs, {
    type: 'model',
    chatKey: 'c:127',
    assistConfig: cfg,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
    chatObj,
  });
  assert.equal(res.modified, true);
  const preAnchor = res.messages.find((m) => m.memo === 'anchan_assist_static_anchor');
  assert.ok(preAnchor && preAnchor.content.includes('Depth-3 Narrative Directive'), 'Mid-history 2C role:user card must be captured and anchored');
  assert.ok(preAnchor.content.includes('Post System Rule') && preAnchor.content.includes('Post User Rule'));
  assert.equal(
    res.messages.some((m) => m.content === '셋째 턴\n줄바꿈 대사'),
    true,
    'CRLF last-user without removable must be rescued and unwrapped cleanly'
  );
  assert.ok(res.messages[0].content.includes('Overall Bible'), 'Checkpoint #1 promotion must work alongside static anchor');
  assert.equal(
    res.messages.some((m) => m.memo === 'anchan_assist_sys_promoted_stub'),
    false,
    'When pre static anchor exists, redundant user lead stub must NOT be added'
  );

  // Closed-loop drift check on promoted sys0 + pre static anchor -> 0 false drift!
  const ts = 1765200000000;
  const snap = core.buildAssistEmitFingerprint(res.messages, { ts, chatKey: 'c:127' });
  const gemSegs = openAiMsgsToGeminiSegments(res.messages);
  const drift = core.detectPostAssistOrderDrift(
    snap,
    { isError: false, isLikelyMain: true, format: 'gemini', chatKey: 'c:127', ts: ts + 1000, segments: gemSegs },
    []
  );
  assert.equal(drift.drifted, false, `Expected 0 false drift with promoted system + static anchor, got: ${JSON.stringify(drift)}`);

  // Storage trim enforces 60KB cap even with large staticAnchorLedger
  const hugeMap = new Map();
  for (let i = 0; i < 6; i++) {
    hugeMap.set(`chat_${i}`, {
      ...core.createEmptyChatAssistState(),
      updatedAt: 1000 + i,
      staticAnchorLedger: Array.from({ length: 12 }, (_, j) => ({
        key: `sa:k_${j}`,
        label: `Rule ${j}`,
        hash: `h_${j}`,
        text: 'R'.repeat(2500),
        placement: 'pre',
        anchorId: null,
        source: '2c_depth',
        estTokens: 650,
      })),
    });
  }
  const trimmed = core.trimAssistStateMapForStorage(hugeMap, 25000);
  assert.ok(Buffer.byteLength(JSON.stringify(trimmed), 'utf8') <= 25000, 'trimAssistStateMapForStorage must cap staticAnchorLedger within byte budget');
});

// T128. [v0.7.0] VM 런타임 UI — 체크포인트 #1 토글(#ag-assist-mod-promote-sys) 기본 OFF·ON·OFF 안전 롤백 영속 + 대시보드 2,049 데드존 경고 배너
await asyncTest('T128: v0.7.0 VM UI — Checkpoint #1 toggle defaults OFF, persists ON, cleanly resets rollback state on OFF, and renders deadzone warning banner', async () => {
  const sysText = '<policy>' + 'System guideline text. '.repeat(240) + '</policy>';
  const bigUser1 = '# Overall ' + 'Immutable setting block text. '.repeat(2500);
  const bigTail = '[An-chan Context Reference]\n\n' + 'Repeated static rule text line.\n'.repeat(340);
  const mkGemReq = (turns) =>
    JSON.stringify({
      systemInstruction: { parts: [{ text: sysText }] },
      contents: [
        { role: 'user', parts: [{ text: bigUser1 }] },
        { role: 'model', parts: [{ text: 'Chapter 0.' }] },
        ...Array.from({ length: turns }, (_, i) => [
          { role: 'user', parts: [{ text: `User ${i + 1}` }] },
          { role: 'model', parts: [{ text: `Model ${i + 1}` }] },
        ]).flat(),
        { role: 'user', parts: [{ text: `User ${turns + 1}` }] },
        { role: 'model', parts: [{ text: 'Understood.' }] },
        { role: 'user', parts: [{ text: `Alright.\n\n${bigTail}` }] },
      ],
    });
  const urlGem4 = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent';
  const now = Date.now();
  const h = createMockRuntimeHarness({
    chatObj: {
      id: 'room128',
      note: '',
      message: [{ role: 'char', chatId: 'a1', data: 'hi', generationInfo: { model: 'gemini-4-carbon', maxContext: 64000 } }],
    },
    fetchLogs: [
      {
        url: urlGem4,
        status: 200,
        body: mkGemReq(3),
        response: JSON.stringify({ usageMetadata: { promptTokenCount: 26100, cachedContentTokenCount: 1358, candidatesTokenCount: 16 } }),
        timestamp: now - 10000,
      },
      {
        url: urlGem4,
        status: 200,
        body: mkGemReq(2),
        response: JSON.stringify({ usageMetadata: { promptTokenCount: 25500, cachedContentTokenCount: 0, candidatesTokenCount: 16 } }),
        timestamp: now - 60000,
      },
    ],
    initialPluginStorage: {
      anchan_cache_guard_assist_v1: JSON.stringify({
        schemaVersion: 2,
        config: { ...core.createDefaultAssistConfig(), enabled: true },
        chatStates: {
          'char1:room128': {
            ...core.createEmptyChatAssistState(),
            updatedAt: now,
            systemPromotionState: {
              promotedHashes: ['h1'],
              lastTurnId: 'u1',
              mutCount: 2,
              autoRolledBack: true,
              rollbackReason: '테스트 롤백',
            },
            frozenSystemBlocks: [{ hash: 'f1', text: 'Frozen sys' }],
          },
        },
      }),
    },
  });
  await h.bootSettle();
  await h.openDashboard();
  await h.flushMicrotasks();

  // Dashboard main tab must render Gemini 4 2,049 deadzone warning banner without duplicate prefix
  assert.ok(
    h.mockDocument.body.innerHTML.includes('Gemini 4 2,049 토큰 데드존 초과 확정'),
    'Dashboard must render confirmed Gemini 4 2,049 deadzone banner'
  );
  assert.equal(
    h.mockDocument.body.innerHTML.includes('데드존 초과 확정:</strong>\n            Gemini 4 2,049 토큰 데드존 초과 확정'),
    false,
    'Dashboard deadzone banner must not repeat the title prefix twice'
  );

  // Switch to assist tab -> verify #ag-assist-mod-promote-sys exists and defaults OFF
  await h.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'assist').dispatch('click');
  await h.flushMicrotasks();
  const chk = h.mockDocument.getElementById('ag-assist-mod-promote-sys');
  assert.ok(chk, 'Checkpoint #1 toggle #ag-assist-mod-promote-sys must be rendered');
  assert.equal(chk.checked, false, 'Checkpoint #1 toggle must default OFF');
  assert.ok(h.mockDocument.body.innerHTML.includes('자동 롤백됨'), 'Auto-rollback notice must be visible in assist tab');

  // Toggle ON -> persists true and resets prior rollback state
  await chk.dispatch('change', { checked: true });
  await h.flushMicrotasks();
  let saved = JSON.parse(h.pluginStorageMap.get('anchan_cache_guard_assist_v1') || '{}');
  assert.equal(saved.config.modules.promoteStaticToSystem, true);
  assert.equal(saved.chatStates['char1:room128']?.systemPromotionState, null, 'Toggling ON must clear stale rollback state');
  assert.equal(saved.chatStates['char1:room128']?.frozenSystemBlocks, null, 'Toggling ON must clear stale M3 frozen baseline');

  // Toggle OFF -> persists false (immediate rollback)
  await h.mockDocument.getElementById('ag-assist-mod-promote-sys').dispatch('change', { checked: false });
  await h.flushMicrotasks();
  saved = JSON.parse(h.pluginStorageMap.get('anchan_cache_guard_assist_v1') || '{}');
  assert.equal(saved.config.modules.promoteStaticToSystem, false);

  await h.triggerUnload();
});

// T129. [v0.7.0 Hardening] M4 동시 활성화 full-reset 정적 앵커 정리 · 무트리거 유일 post user Turn 2 보존 & 슬롯키 비오염 · 리롤 변동 오카운트 차단 · tailRelocation OFF->ON warm 보호
test('T129: v0.7.0 hardening — full-reset with M4 ON, triggerless post-wall user Turn 2 preservation, reroll mutation guard, and warm turn tracking', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };

  // 1) Full chat reset WITH default quantizedWindow: true clears zombie pre anchors and anchors fresh room as placement:'pre'
  const cfgDefault = { ...core.createDefaultAssistConfig(), enabled: true };
  const ruleX = '# Static Rule X\n' + 'Persistent world rule detail line.\n'.repeat(60);
  const mkRoom = (ids, withPostCards) => {
    const msgs = [{ role: 'system', content: 'Sys' }];
    for (let i = 0; i < ids.length; i++) {
      msgs.push({ role: i % 2 === 0 ? 'user' : 'assistant', removable: true, memo: ids[i], content: `msg ${ids[i]}` });
    }
    if (withPostCards) {
      msgs.push(
        { role: 'system', content: ruleX },
        { role: 'system', content: ruleX.replace('Rule X', 'Rule Y') },
        { role: 'system', content: ruleX.replace('Rule X', 'Rule Z') },
        { role: 'assistant', content: 'Understood.' },
        { role: 'user', content: 'Go ahead.' }
      );
    }
    return {
      msgs,
      chatObj: { id: 'r129', note: '', message: ids.map((id, i) => ({ role: i % 2 === 0 ? 'user' : 'char', chatId: id, data: `msg ${id}` })) },
    };
  };
  const rmOld = mkRoom(['u1', 'a1', 'u2', 'a2', 'u3'], true);
  const rOld = core.applyImplicitCacheAssist(rmOld.msgs, {
    type: 'model', chatKey: 'c:129a', assistConfig: cfgDefault, chatState: core.createEmptyChatAssistState(), modelCtx: gem, chatObj: rmOld.chatObj,
  });
  assert.equal(rOld.nextChatState.staticAnchorLedger.length, 3);

  const rmEmptyReset = mkRoom(['new_u1'], false);
  const rEmptyReset = core.applyImplicitCacheAssist(rmEmptyReset.msgs, {
    type: 'model', chatKey: 'c:129a', assistConfig: cfgDefault, chatState: rOld.nextChatState, modelCtx: gem, chatObj: rmEmptyReset.chatObj,
  });
  assert.equal(rEmptyReset.nextChatState.staticAnchorLedger.length, 0, 'Full reset with M4 ON must purge stale pre anchors');
  assert.equal(rEmptyReset.messages.some((m) => m.memo === 'anchan_assist_static_anchor'), false);

  const rmFreshCards = mkRoom(['new_u1'], true);
  const rFreshCards = core.applyImplicitCacheAssist(rmFreshCards.msgs, {
    type: 'model', chatKey: 'c:129b', assistConfig: cfgDefault, chatState: rOld.nextChatState, modelCtx: gem, chatObj: rmFreshCards.chatObj,
  });
  assert.equal(rFreshCards.nextChatState.staticAnchorLedger.length, 3);
  assert.equal(rFreshCards.nextChatState.staticAnchorLedger.every((e) => e.placement === 'pre'), true, 'Fresh room after reset must anchor as pre');

  // 2) Only post-user after assistant wall with NO short trigger line preserves role:'user' 'Continue.' on Turn 1 AND Turn 2 without #1 slotKey corruption
  const cfgM2 = { ...core.createDefaultAssistConfig(), enabled: true, modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false, promoteStaticToSystem: false } };
  const postNoTrigger = '# PostWallRuleNoTrigger\n' + 'Strict narrative formatting instruction line.\n'.repeat(160);
  const mkPostTurn = (n) => {
    const msgs = [{ role: 'system', content: 'Sys' }];
    const cm = [];
    for (let k = 1; k <= n; k++) {
      msgs.push({ role: 'user', removable: true, memo: `u${k}`, content: `User ${k}` });
      cm.push({ role: 'user', chatId: `u${k}`, data: `User ${k}` });
      if (k < n) {
        msgs.push({ role: 'assistant', removable: true, memo: `a${k}`, content: `Asst ${k}` });
        cm.push({ role: 'char', chatId: `a${k}`, data: `Asst ${k}` });
      }
    }
    msgs.push({ role: 'assistant', content: 'Understood. Starting.' });
    msgs.push({ role: 'user', content: postNoTrigger });
    return { msgs, chatObj: { id: 'r129p', note: '', message: cm } };
  };
  const pt1 = mkPostTurn(2);
  const pr1 = core.applyImplicitCacheAssist(pt1.msgs, { type: 'model', chatKey: 'c:129p', assistConfig: cfgM2, chatState: core.createEmptyChatAssistState(), modelCtx: gem, chatObj: pt1.chatObj });
  assert.equal(pr1.messages[pr1.messages.length - 1].role, 'user');
  assert.equal(pr1.messages[pr1.messages.length - 1].content, 'Continue.');
  assert.equal(pr1.nextChatState.staticAnchorLedger[0].key.endsWith('#1'), false, 'slotKey must not suffer double-call #1 corruption');
  const pt2 = mkPostTurn(3);
  const pr2 = core.applyImplicitCacheAssist(pt2.msgs, { type: 'model', chatKey: 'c:129p', assistConfig: cfgM2, chatState: pr1.nextChatState, modelCtx: gem, chatObj: pt2.chatObj });
  assert.equal(pr2.messages[pr2.messages.length - 1].role, 'user', 'Turn 2 dedup must NEVER delete the sole post-wall user message');
  assert.equal(pr2.messages[pr2.messages.length - 1].content, 'Continue.');

  // 3) Same-turn reroll after 1 mutation does NOT double-count into volatileStaticAnchorKeys
  const cardVar = (v) => `# RuleAlpha\n${'Persistent instruction line.\n'.repeat(40)}Mode: ${v}`;
  const cardB = `# RuleBeta\n${'Persistent instruction line.\n'.repeat(40)}`;
  const cardC = `# RuleGamma\n${'Persistent instruction line.\n'.repeat(40)}`;
  const mkMut = (uId, v) => ({
    msgs: [
      { role: 'system', content: 'Sys' },
      { role: 'user', removable: true, memo: 'u1', content: 'u1' },
      { role: 'assistant', removable: true, memo: 'a1', content: 'a1' },
      { role: 'system', content: cardVar(v) },
      { role: 'system', content: cardB },
      { role: 'system', content: cardC },
      { role: 'user', removable: true, memo: uId, content: uId },
    ],
    chatObj: { id: 'r129m', note: '', message: [{ role: 'user', chatId: 'u1', data: 'u1' }, { role: 'char', chatId: 'a1', data: 'a1' }, { role: 'user', chatId: uId, data: uId }] },
  });
  const m1 = mkMut('u2', 1);
  const mr1 = core.applyImplicitCacheAssist(m1.msgs, { type: 'model', chatKey: 'c:129m', assistConfig: cfgM2, chatState: core.createEmptyChatAssistState(), modelCtx: gem, chatObj: m1.chatObj });
  const m2 = mkMut('u3', 2);
  const mr2a = core.applyImplicitCacheAssist(m2.msgs, { type: 'model', chatKey: 'c:129m', assistConfig: cfgM2, chatState: mr1.nextChatState, modelCtx: gem, chatObj: m2.chatObj });
  const mr2b = core.applyImplicitCacheAssist(m2.msgs, { type: 'model', chatKey: 'c:129m', assistConfig: cfgM2, chatState: mr2a.nextChatState, modelCtx: gem, chatObj: m2.chatObj });
  assert.equal(mr2b.nextChatState.volatileStaticAnchorKeys.length, 0, 'Same-turn reroll must not prematurely promote slot to volatile');
  assert.equal(Object.values(mr2b.nextChatState.staticAnchorChangeCounts)[0], 1);

  // 4) Enabling tailRelocation mid-session (after running with tailRelocation:false) preserves warm placement:'turn'
  const cfgNoM2 = { ...cfgM2, modules: { ...cfgM2.modules, tailRelocation: false, quantizedWindow: true } };
  const w1 = core.applyImplicitCacheAssist(m1.msgs, { type: 'model', chatKey: 'c:129w', assistConfig: cfgNoM2, chatState: core.createEmptyChatAssistState(), modelCtx: gem, chatObj: m1.chatObj });
  assert.equal(w1.nextChatState.lastObservedTurnId, 'u2', 'lastObservedTurnId must update even when tailRelocation is OFF');
  const w2 = core.applyImplicitCacheAssist(m2.msgs, { type: 'model', chatKey: 'c:129w', assistConfig: cfgM2, chatState: w1.nextChatState, modelCtx: gem, chatObj: m2.chatObj });
  assert.equal(w2.nextChatState.staticAnchorLedger.every((e) => e.placement === 'turn'), true, 'Turning M2 ON mid-session must use append-only turn anchors');
});

// T130. [v0.7.0 Hardening] 인라인 LTM/변동지시/동적로어북 정적앵커 차단 · M4 이중계상 제거 · 무벽 다수 post 정적카드 억제 · 28턴 M1+M2+M4+CP1 스트레스
test('T130: v0.7.0 hardening — LTM/mutable/dynLore static-anchor guard, zero M4 double-count, wall-less medium post cards, and 28-turn M1+M2+M4+CP1 lifecycle', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };

  // 1) Inline LTM, mutable LTM directives, and 2C keyword dynamic lorebooks must NEVER freeze into pre static anchor
  const cfgM12 = { ...core.createDefaultAssistConfig(), enabled: true, modules: { lorebookAnchor: true, tailRelocation: true, quantizedWindow: false, systemFreeze: false, promoteStaticToSystem: false } };
  const wrappedLtm = `# Post Wrapper\nIntro rule sentence.\n\n<Past Events Summary>\nMet Alice at dusk.\n</Past Events Summary>\n${'Extra context line.\n'.repeat(40)}`;
  const mutDir = `# Scene Guide\n[Archive Center: narrative guide | turn 5]\nCurrent objective: inspect the cellar.\n${'Dynamic line.\n'.repeat(40)}`;
  const dynLore = `[Combat Mode Active]\n${'Temporary tactical combat rules when sword fires.\n'.repeat(35)}`;
  const loreEntries = [{ id: 'lb_combat', comment: 'Combat Mode', alwaysActive: false, mode: 'normal', content: dynLore }];
  const sC = `# RuleC\n${'Static rule line.\n'.repeat(40)}`;
  const sD = `# RuleD\n${'Static rule line.\n'.repeat(40)}`;
  const sE = `# RuleE\n${'Static rule line.\n'.repeat(40)}`;
  const rGuard = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Sys' },
      { role: 'user', removable: true, memo: 'u1', content: 'u1' },
      { role: 'assistant', removable: true, memo: 'a1', content: 'a1' },
      { role: 'user', content: dynLore },
      { role: 'system', content: sD },
      { role: 'system', content: sE },
      { role: 'user', removable: true, memo: 'u2', content: 'u2' },
      { role: 'system', content: mutDir },
      { role: 'user', content: wrappedLtm },
      { role: 'system', content: sC },
      { role: 'assistant', content: 'Understood.' },
      { role: 'user', content: 'Go ahead.' },
    ],
    {
      type: 'model', chatKey: 'c:130g', assistConfig: cfgM12, chatState: core.createEmptyChatAssistState(), modelCtx: gem,
      chatObj: { id: 'r130g', note: '', message: [{ role: 'user', chatId: 'u1', data: 'u1' }, { role: 'char', chatId: 'a1', data: 'a1' }, { role: 'user', chatId: 'u2', data: 'u2' }] },
      lorebookEntries: loreEntries,
    }
  );
  const preG = rGuard.messages.find((m) => m.memo === 'anchan_assist_static_anchor');
  const tailG = rGuard.messages.find((m) => m.memo === 'anchan_assist_tail');
  assert.ok(preG && preG.content.includes('RuleC') && preG.content.includes('RuleD') && preG.content.includes('RuleE'));
  assert.equal(preG.content.includes('Met Alice at dusk'), false);
  assert.equal(preG.content.includes('inspect the cellar'), false);
  assert.equal(preG.content.includes('Combat Mode Active'), false);
  assert.ok(tailG && tailG.content.includes('Met Alice at dusk') && tailG.content.includes('inspect the cellar') && tailG.content.includes('Combat Mode Active'));

  // 2) M4 must NOT double-count staticAnchorLedger tokens already present in raw input
  const cfgM4NoDup = { ...core.createDefaultAssistConfig(), enabled: true, windowMaxTokens: 8200, windowChunkPct: 20, modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: true, systemFreeze: false, promoteStaticToSystem: false } };
  const bigCard = (i) => `# Static Card ${i}\n${'Static rule body text line.\n'.repeat(100)}`;
  const mkM4Msgs = () => {
    const msgs = [{ role: 'system', content: 'S'.repeat(1800) }];
    const cm = [];
    for (let k = 1; k <= 4; k++) {
      const uTxt = `User msg ${k} `.repeat(120);
      msgs.push({ role: 'user', removable: true, memo: `u${k}`, content: uTxt });
      cm.push({ role: 'user', chatId: `u${k}`, data: uTxt });
      if (k < 4) {
        const aTxt = `Asst msg ${k} `.repeat(120);
        msgs.push({ role: 'assistant', removable: true, memo: `a${k}`, content: aTxt });
        cm.push({ role: 'char', chatId: `a${k}`, data: aTxt });
      }
    }
    msgs.splice(msgs.length - 1, 0, { role: 'system', content: bigCard(1) }, { role: 'system', content: bigCard(2) }, { role: 'system', content: bigCard(3) }, { role: 'system', content: bigCard(4) });
    return { msgs, chatObj: { id: 'r130m4', note: '', message: cm } };
  };
  const m4a = mkM4Msgs();
  const rM4a = core.applyImplicitCacheAssist(m4a.msgs, { type: 'model', chatKey: 'c:130m4', assistConfig: cfgM4NoDup, chatState: core.createEmptyChatAssistState(), modelCtx: gem, chatObj: m4a.chatObj });
  const rM4b = core.applyImplicitCacheAssist(m4a.msgs, { type: 'model', chatKey: 'c:130m4', assistConfig: cfgM4NoDup, chatState: rM4a.nextChatState, modelCtx: gem, chatObj: m4a.chatObj });
  assert.ok(rM4a.telemetry.afterEstTokens < 8200);
  assert.equal(rM4b.telemetry.windowTrimmedCount, 0, 'M4 must not prematurely trim due to double-counting staticAnchorLedger');

  // 3) Multiple 200-280 tok structured post cards without post assistant wall (>2,049 total) are anchored cleanly
  const medCards = Array.from({ length: 10 }, (_, i) => `# Post Card ${i + 1}\n${'Consistent style guideline line for prose.\n'.repeat(20)}`);
  const rMed = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Sys' },
      { role: 'user', removable: true, memo: 'u1', content: 'u1' },
      { role: 'assistant', removable: true, memo: 'a1', content: 'a1' },
      { role: 'user', removable: true, memo: 'u2', content: 'u2' },
      ...medCards.map((c) => ({ role: 'user', content: c })),
    ],
    {
      type: 'model', chatKey: 'c:130med', assistConfig: { ...cfgM12, modules: { ...cfgM12.modules, lorebookAnchor: false } },
      chatState: core.createEmptyChatAssistState(), modelCtx: gem,
      chatObj: { id: 'r130med', note: '', message: [{ role: 'user', chatId: 'u1', data: 'u1' }, { role: 'char', chatId: 'a1', data: 'a1' }, { role: 'user', chatId: 'u2', data: 'u2' }] },
    }
  );
  assert.equal(rMed.nextChatState.staticAnchorLedger.length, 10);
  assert.ok(rMed.telemetry.trailingPostEstTokens < 200);

  // 4) 28-turn M1 + M2 + M4 + Checkpoint #1 stress (Turn-1 large user#1 + Greeting recognition, M4 GC & warm re-anchor, CP1 OFF state clear)
  const cfgAll = { ...core.createDefaultAssistConfig(), enabled: true, windowMaxTokens: 12000, windowChunkPct: 20, modules: { lorebookAnchor: true, tailRelocation: true, quantizedWindow: true, systemFreeze: false, promoteStaticToSystem: true } };
  const sysBase = '<policy>Core system policy.</policy>';
  const bigUser1 = `# World Setting Bible\n${'Immutable canonical world bible line for testing.\n'.repeat(160)}`;
  const preCards = Array.from({ length: 4 }, (_, i) => `# PreStaticRule ${i + 1}\n${'Rule body line for continuity.\n'.repeat(30)}`);
  const warmCard = `# WarmTurnRule\n${'Warm mid-session static directive line.\n'.repeat(95)}`;
  const dynDragon = '[Dragon Lore] Ancient fire dragons sleep beneath Mt. Kael.';
  let st28 = core.createEmptyChatAssistState();
  let trimEvents = 0;
  let sawWarmBeforePrune = false;
  let warmReanchoredAfterPrune = false;
  for (let t = 1; t <= 28; t++) {
    const cm = [];
    const dialog = [];
    for (let k = 1; k <= t; k++) {
      const uTxt = `Turn ${k} user action ` + 'narrative detail '.repeat(35);
      const aTxt = `Turn ${k} assistant response ` + 'vivid scene description '.repeat(45);
      cm.push({ role: 'user', chatId: `u${k}`, data: uTxt });
      dialog.push({ role: 'user', removable: true, memo: `u${k}`, content: uTxt });
      if (k < t) {
        cm.push({ role: 'char', chatId: `a${k}`, data: aTxt });
        dialog.push({ role: 'assistant', removable: true, memo: `a${k}`, content: aTxt });
      }
    }
    const msgs = [
      { role: 'system', content: t >= 3 && t <= 12 ? `${sysBase}\n\n${dynDragon}` : sysBase },
      { role: 'user', content: bigUser1 },
      { role: 'assistant', content: 'Greeting chapter 0.' },
      ...dialog.slice(0, -1),
      ...preCards.map((c) => ({ role: 'system', content: c })),
      ...(t >= 4 ? [{ role: 'system', content: warmCard }] : []),
      dialog[dialog.length - 1],
      { role: 'assistant', content: 'Understood.' },
      { role: 'user', content: 'Go ahead.' },
    ];
    const res = core.applyImplicitCacheAssist(msgs, {
      type: 'model', chatKey: 'c:130s28', assistConfig: cfgAll, chatState: st28, modelCtx: gem,
      chatObj: { id: 's28', note: '', message: cm },
      lorebookEntries: [{ id: 'lb_dragon', comment: 'Dragon', alwaysActive: false, mode: 'normal', content: dynDragon }],
    });
    st28 = res.nextChatState;
    if (res.telemetry.windowChunkStepFired) trimEvents++;
    const preA = st28.staticAnchorLedger.filter((e) => e.placement === 'pre');
    const turnA = st28.staticAnchorLedger.filter((e) => e.placement === 'turn');
    assert.equal(preA.length, 4, `Turn ${t}: all 4 pre anchors must survive (including Turn 1 with large user#1 + Greeting)`);
    if (t >= 5 && t <= 8 && turnA.length === 1 && turnA[0].anchorId === 'u5') sawWarmBeforePrune = true;
    if (trimEvents > 0 && turnA.length === 1 && Number(turnA[0].anchorId.slice(1)) > 5) warmReanchoredAfterPrune = true;
  }
  assert.ok(trimEvents >= 1);
  assert.equal(sawWarmBeforePrune, true);
  assert.equal(warmReanchoredAfterPrune, true);

  // Turning promoteStaticToSystem OFF in config clears stale systemPromotionState on next assist pass
  const rOffClean = core.applyImplicitCacheAssist(
    [{ role: 'system', content: sysBase }, { role: 'user', content: bigUser1 }, { role: 'assistant', content: 'Greeting.' }, { role: 'user', removable: true, memo: 'u28', content: 'hi' }],
    { type: 'model', chatKey: 'c:130s28', assistConfig: { ...cfgAll, modules: { ...cfgAll.modules, promoteStaticToSystem: false } }, chatState: st28, modelCtx: gem }
  );
  assert.equal(rOffClean.nextChatState.systemPromotionState, null, 'Disabling promoteStaticToSystem must clear stale systemPromotionState');
});

// T131. [v0.7.0 Hardening] evaluateGuardStatus 30..44% 확정 데드존 경보 일관성 · OpenAI 프록시 Gemini 4 감지 & gemini-45 차단 · 지연 prevPromptTokens 복구
test('T131: v0.7.0 hardening — deadzoneWarn overrides ok status at 30-44% hit, OpenAI-compat Gemini 4 detection, gemini-45 rejection, and delayed prevPromptTokens recovery', () => {
  const urlGem4 = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent';
  const sysBig = '<policy>' + 'System policy text line. '.repeat(1400) + '</policy>';
  const userBig = '# Overall ' + 'Immutable setting text. '.repeat(2000);
  const bigTail = '[An-chan Context Reference]\n\n' + 'Repeated rule.\n'.repeat(600);
  const mkGemReq = (n) =>
    JSON.stringify({
      systemInstruction: { parts: [{ text: sysBig }] },
      contents: [
        { role: 'user', parts: [{ text: userBig }] },
        { role: 'model', parts: [{ text: 'Ch0' }] },
        ...Array.from({ length: n }, (_, i) => [{ role: 'user', parts: [{ text: `U${i}` }] }, { role: 'model', parts: [{ text: `M${i}` }] }]).flat(),
        { role: 'user', parts: [{ text: `Latest ${n}` }] },
        { role: 'model', parts: [{ text: 'Understood.' }] },
        { role: 'user', parts: [{ text: `Go.\n\n${bigTail}` }] },
      ],
    });

  // 1) Confirmed deadzone with 35.4% hit (>= cacheWarnPct 30%) MUST return severity:'warn' (never severity:'ok'!)
  const st = core.createSessionStore();
  const t0 = Date.now() - 60000;
  core.ingestFetchLogs(
    st,
    [
      { url: urlGem4, status: 200, body: mkGemReq(3), response: JSON.stringify({ usageMetadata: { promptTokenCount: 26000, cachedContentTokenCount: 9200, candidatesTokenCount: 16 } }), timestamp: t0 + 30000 },
      { url: urlGem4, status: 200, body: mkGemReq(2), response: JSON.stringify({ usageMetadata: { promptTokenCount: 25500, cachedContentTokenCount: 0, candidatesTokenCount: 16 } }), timestamp: t0 },
    ],
    'r131a'
  );
  const ev = core.evaluateGuardStatus(st.mainHistory, { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: false, ttlMode: 'auto' }, 'r131a');
  assert.equal(ev.deadzoneWarn, true);
  assert.equal(ev.severity, 'warn', 'Confirmed deadzone must never report severity:ok even when hitPct is 30..44%');
  assert.ok(ev.shortTitle.includes('2,049'));

  // 2) Delayed usage on T1 followed by delayed usage on T2 recovers prevPromptTokens -> expectedCheckpoint2Tokens!
  const stDelay = core.createSessionStore();
  const req1 = mkGemReq(2);
  const req2 = mkGemReq(3);
  core.ingestFetchLogs(
    stDelay,
    [
      { url: urlGem4, status: 200, body: req2, response: 'Streaming', timestamp: t0 + 30000 },
      { url: urlGem4, status: 200, body: req1, response: 'Streaming', timestamp: t0 },
    ],
    'r131b'
  );
  assert.equal(stDelay.mainHistory[0].geminiDeadzoneDiag?.expectedCheckpoint2Tokens, null);
  core.ingestFetchLogs(
    stDelay,
    [
      { url: urlGem4, status: 200, body: req2, response: JSON.stringify({ usageMetadata: { promptTokenCount: 26000, cachedContentTokenCount: 9200, candidatesTokenCount: 16 } }), timestamp: t0 + 30000 },
      { url: urlGem4, status: 200, body: req1, response: JSON.stringify({ usageMetadata: { promptTokenCount: 25500, cachedContentTokenCount: 0, candidatesTokenCount: 16 } }), timestamp: t0 },
    ],
    'r131b'
  );
  assert.equal(stDelay.mainHistory[0].geminiDeadzoneDiag?.level, 'confirmed');
  assert.equal(stDelay.mainHistory[0].geminiDeadzoneDiag?.expectedCheckpoint2Tokens, 25500 - 2049);

  // 3) OpenAI-compat proxy Gemini 4 detected, bogus gemini-45 rejected, Claude/GPT rejected
  const baseOpenAiGem4 = {
    isError: false, laneKind: 'main', isReroll: false, format: 'openai', model: 'google/gemini-4-carbon',
    usage: { found: true, promptTokens: 26000, cachedTokens: 1350, hitPct: 5.2 },
    diff: { comparable: true, causeCode: 'depth_shifted', prefixMatchPct: 88, firstDiff: { segIndex: 5 }, prevTailEstTokens: 2800, samePrefixEstTokens: 22000, prevSysEstTokens: 1400 },
  };
  assert.equal(Boolean(core.computeGemini4DeadzoneDiag(baseOpenAiGem4, 25500)?.detected), true);
  assert.equal(Boolean(core.computeGemini4DeadzoneDiag({ ...baseOpenAiGem4, format: 'gemini', model: 'gemini-45-ultra' }, 25500)?.detected), false);
  assert.equal(Boolean(core.computeGemini4DeadzoneDiag({ ...baseOpenAiGem4, format: 'anthropic', model: 'claude-opus-4-6' }, 25500)?.detected), false);
  assert.equal(Boolean(core.computeGemini4DeadzoneDiag({ ...baseOpenAiGem4, format: 'openai', model: 'gpt-5' }, 25500)?.detected), false);
});

// =========================================================================
// v0.7.1 외부 CLI 전수검수 True Positive 회귀 테스트 (T132 ~ T135)
// =========================================================================

// T132. [v0.7.1] gpt-4o 계열 non-Gemini 판별 · OpenAI reasoning_tokens 이중 과금 방지 · Anthropic tools cache_control 정밀 검사
test('T132: v0.7.1 classifies gpt-4o family as non-Gemini, avoids OpenAI reasoning double-billing, and parses Anthropic tool cache_control accurately', () => {
  // 1) gpt-4o / gpt-4o-mini / gpt-5o must be known_non_gemini (never fall back to stale Gemini history)
  for (const m of ['gpt-4o', 'gpt-4o-mini', 'openai/gpt-4o', 'gpt-5o', 'gpt_4o']) {
    const fam = core.classifyModelFamilyForAssist(m, 'openai');
    assert.equal(fam.isGemini, false, `${m} must not be Gemini`);
    assert.equal(fam.isKnownNonGemini, true, `${m} must be known_non_gemini`);
  }
  // OpenRouter Gemini over openai format still stays Gemini
  const orGem = core.classifyModelFamilyForAssist('google/gemini-4-carbon', 'openai');
  assert.equal(orGem.isGemini, true);

  const staleStore = {
    mainHistory: [{ isError: false, isLikelyMain: true, chatKey: 'r132', model: 'gemini-4-carbon', format: 'gemini' }],
  };
  const ctxGpt4o = core.resolveAssistModelContext(staleStore, 'r132', null, { modelHint: 'gpt-4o', formatHint: 'openai' });
  assert.equal(ctxGpt4o.isGemini, false, 'gpt-4o runtime hint must override stale Gemini chat history');
  assert.equal(ctxGpt4o.confidence, 'known_non_gemini');

  // 2) OpenAI reasoning_tokens already included in completion_tokens -> must NOT double-charge outputCostUsd
  const oaiEntry = {
    model: 'gpt-4o',
    format: 'openai',
    usage: { found: true, providerType: 'openai', promptTokens: 10000, cachedTokens: 0, cacheCreationTokens: 0, outputTokens: 1000, thoughtTokens: 800 },
  };
  const oaiNoThought = {
    ...oaiEntry,
    usage: { ...oaiEntry.usage, thoughtTokens: 0 },
  };
  const c1 = core.estimateTurnCostMetrics(oaiEntry);
  const c2 = core.estimateTurnCostMetrics(oaiNoThought);
  assert.equal(c1.outputCostUsd, c2.outputCostUsd, 'OpenAI reasoning_tokens must not be added on top of completion_tokens');

  // Gemini thoughtsTokenCount IS separate from candidatesTokenCount -> must still be billed
  const gemEntry = {
    model: 'gemini-4-carbon',
    format: 'gemini',
    usage: { found: true, providerType: 'gemini', promptTokens: 10000, cachedTokens: 0, cacheCreationTokens: 0, outputTokens: 1000, thoughtTokens: 800 },
  };
  const gemNoThought = { ...gemEntry, usage: { ...gemEntry.usage, thoughtTokens: 0 } };
  assert.ok(core.estimateTurnCostMetrics(gemEntry).outputCostUsd > core.estimateTurnCostMetrics(gemNoThought).outputCostUsd, 'Gemini thoughtTokens must remain billed separately');

  // 3) Anthropic tools: text mentioning "cache_control" must NOT trigger false BP; real tool cache_control with ttl:'1h' must propagate TTL
  const reqFakeTool = JSON.stringify({
    model: 'claude-sonnet-4-5',
    system: 'System prompt.',
    tools: [{ name: 'doc_tool', description: 'Explains cache_control usage in docs', input_schema: { type: 'object' } }],
    messages: [{ role: 'user', content: 'hi' }],
  });
  const parsedFake = core.classifyAndExtractRequest(reqFakeTool, 'https://api.anthropic.com/v1/messages');
  assert.equal(parsedFake.cacheControlCount, 0, 'Tool description text mentioning cache_control must not count as breakpoint');

  const reqRealTool = JSON.stringify({
    model: 'claude-sonnet-4-5',
    system: 'System prompt.',
    tools: [{ name: 'search', description: 'Search tool', input_schema: { type: 'object' }, cache_control: { type: 'ephemeral', ttl: '1h' } }],
    messages: [{ role: 'user', content: 'hi' }],
  });
  const parsedReal = core.classifyAndExtractRequest(reqRealTool, 'https://api.anthropic.com/v1/messages');
  assert.equal(parsedReal.cacheControlCount, 1, 'Real tool cache_control must increment cacheControlCount');
  assert.equal(parsedReal.cacheControlTtl, '1h', 'Tool cache_control ttl:1h must propagate');
});

// T133. [v0.7.1] post assistant 벽 뒤 정적 system 카드 제거 시 Gemini model 종료 방어 + M4 survivingLoreTokens 이중 계상 차단
test('T133: v0.7.1 appends Continue. user stub when removing sole post-wall static system card on Gemini and prevents M4 survivingLoreTokens double-count', () => {
  const cfg = { ...core.createDefaultAssistConfig(), enabled: true };
  let st = core.createEmptyChatAssistState();
  const bigSysPost = '# PostWallSystemRule\n' + 'Strict formatting and continuity directive line.\n'.repeat(180); // > 2100 est tok
  const msgs = [
    { role: 'system', content: 'System policy.' },
    { role: 'user', content: '# Overall Setting\n' + 'World detail.\n'.repeat(120) },
    { role: 'assistant', content: 'Greeting.' },
    { role: 'user', removable: true, memo: 'u1', content: 'Hello there.' },
    { role: 'assistant', content: 'No harms detected. Proceeding.' },
    { role: 'system', content: bigSysPost },
  ];
  const chatObj = { id: 'r133', message: [{ role: 'user', chatId: 'u1', data: 'Hello there.' }] };
  const res = core.applyImplicitCacheAssist(msgs, {
    type: 'model',
    chatKey: 'r133',
    assistConfig: cfg,
    chatState: st,
    modelCtx: { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true },
    chatObj,
  });
  assert.equal(res.modified, true);
  const lastRole = res.messages[res.messages.length - 1].role;
  assert.equal(lastRole, 'user', 'Gemini output must never end on assistant/model after post-wall static system extraction');
  assert.equal(res.messages[res.messages.length - 1].content, 'Continue.');

  // M4 survivingLoreTokens must not double-count lore already present in raw input
  const loreText = 'Ancient Dragon Lore Entry: ' + 'Detailed lore paragraph about the northern empire. '.repeat(45); // ~600 est tok
  const cfgM4 = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    windowMaxTokens: 2000,
    modules: { ...core.createDefaultAssistConfig().modules, quantizedWindow: true, lorebookAnchor: true, tailRelocation: false },
  };
  const stM4 = core.createEmptyChatAssistState();
  stM4.loreLedger = [{ key: 'lore:dragon', label: 'Dragon', anchorId: 'u1', position: 'before', text: loreText, hash: 'h1' }];
  const m4Msgs = [
    { role: 'system', content: 'Base system.\n\n' + loreText },
    { role: 'user', removable: true, memo: 'u1', content: 'Turn 1 user.' },
    { role: 'assistant', removable: true, memo: 'a1', content: 'Turn 1 assistant.' },
    { role: 'user', removable: true, memo: 'u2', content: 'Turn 2 user.' },
    { role: 'assistant', removable: true, memo: 'a2', content: 'Turn 2 assistant.' },
    { role: 'user', removable: true, memo: 'u3', content: 'Turn 3 user.' },
    { role: 'assistant', removable: true, memo: 'a3', content: 'Turn 3 assistant.' },
    { role: 'user', removable: true, memo: 'u4', content: 'Turn 4 user.' },
  ];
  // Total raw tokens ~800 < 2000; even if lore were double-counted ~1400 still < 2000, so lower budget to 1100 where raw(~800) < 1100 < raw+lore(~1400)
  cfgM4.windowMaxTokens = 1100;
  const chatM4 = {
    id: 'r133m4',
    message: [
      { role: 'user', chatId: 'u1', data: 'Turn 1 user.' },
      { role: 'char', chatId: 'a1', data: 'Turn 1 assistant.' },
      { role: 'user', chatId: 'u2', data: 'Turn 2 user.' },
      { role: 'char', chatId: 'a2', data: 'Turn 2 assistant.' },
      { role: 'user', chatId: 'u3', data: 'Turn 3 user.' },
      { role: 'char', chatId: 'a3', data: 'Turn 3 assistant.' },
      { role: 'user', chatId: 'u4', data: 'Turn 4 user.' },
    ],
  };
  const resM4 = core.applyImplicitCacheAssist(m4Msgs, {
    type: 'model',
    chatKey: 'r133m4',
    assistConfig: cfgM4,
    chatState: stM4,
    modelCtx: { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true },
    chatObj: chatM4,
    lorebookEntries: [{ comment: 'Dragon', alwaysActive: false, mode: 'normal', content: loreText }],
  });
  assert.equal(resM4.telemetry.windowTrimmedCount || 0, 0, 'M4 must not double-count survivingLoreTokens already present in raw prompt');
});

// T134. [v0.7.1] 데드존 1,800~2,048 suspected 분리 + 체크포인트 #2 적중 시 0 오탐 + evaluateGuardStatus baseline 오경보 차단
test('T134: v0.7.1 distinguishes 1800-2048 suspected deadzone from >=2049 confirmed, suppresses false deadzone when CP2 hits, and blocks baseline kv_drop alert', () => {
  const mkEntry = (prevTail, cached, prompt) => ({
    isError: false, laneKind: 'main', isReroll: false, format: 'gemini', model: 'gemini-4-carbon',
    usage: { found: true, promptTokens: prompt, cachedTokens: cached, hitPct: Number(((cached / prompt) * 100).toFixed(1)) },
    diff: { comparable: true, causeCode: 'depth_shifted', prefixMatchPct: 88, firstDiff: { segIndex: 5 }, prevTailEstTokens: prevTail, samePrefixEstTokens: 20000, prevSysEstTokens: 1300 },
  });
  const borderDiag = core.computeGemini4DeadzoneDiag(mkEntry(1900, 1200, 26000), 25500);
  assert.equal(borderDiag?.level, 'suspected', 'prevTailEstTokens 1900 (< 2049) must be suspected, not confirmed');
  assert.ok(!borderDiag.summary.includes('> 2,049'), 'Suspected summary must not falsely claim > 2,049');

  const confirmedDiag = core.computeGemini4DeadzoneDiag(mkEntry(2500, 1200, 26000), 25500);
  assert.equal(confirmedDiag?.level, 'confirmed', 'prevTailEstTokens >= 2049 must be confirmed');

  // If cachedTokens actually matched prevPrompt - 2049 (CP2 hit), deadzone must return null
  const cp2HitDiag = core.computeGemini4DeadzoneDiag(mkEntry(2500, 23451, 26000), 25500);
  assert.equal(cp2HitDiag, null, 'Actual Checkpoint #2 hit must never trigger deadzone');

  // evaluateGuardStatus: 3 older low-hit turns followed by a new baseline turn (0%) must NOT fire kv_drop!
  const now = Date.now();
  const mkTurn = (id, causeCode, hitPct, ts) => ({
    id, chatKey: 'r134', isError: false, isLikelyMain: true, laneKind: 'main', model: 'gemini-4-carbon', format: 'gemini', ts,
    usage: { found: true, promptTokens: 20000, cachedTokens: Math.round(20000 * (hitPct / 100)), cacheCreationTokens: 0, outputTokens: 100, thoughtTokens: 0, hitPct },
    diff: { comparable: causeCode !== 'baseline', causeCode, prefixMatchPct: causeCode === 'baseline' ? null : 95 },
  });
  const turns = [
    mkTurn('t4', 'baseline', 0, now),
    mkTurn('t3', 'append_ok', 5, now - 10000),
    mkTurn('t2', 'append_ok', 5, now - 20000),
    mkTurn('t1', 'append_ok', 5, now - 30000),
  ];
  const st = core.evaluateGuardStatus(turns, { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: false, ttlMode: 'auto' }, 'r134');
  assert.ok(!String(st.alertId || '').startsWith('kv_drop:'), `Baseline latest turn must not trigger kv_drop (got ${st.alertId})`);
});

// T135. [v0.7.1] pluginStorage 구조 손상 보호 + forceReset 원자성 + 드래그 동적 리스너·Blob URL 정리 계약 정적 검증
test('T135: v0.7.1 validates storage schema corruption, guards atomic forceReset, enforces dynamic drag listener order, and revokes tracked Blob URLs onUnload', () => {
  assert.ok(rawSource.includes('invalidConfigField || invalidStatesField'), 'loadAssistStorage must reject non-object config/chatStates');
  const forceResetIdx = rawSource.indexOf('const written = await stg.setItem(STORAGE_KEY_ASSIST, JSON.stringify(payload));');
  const afterSetItem = rawSource.slice(forceResetIdx, forceResetIdx + 300);
  assert.ok(forceResetIdx > 0 && /if\s*\(opts\?\.forceReset\)\s*\{\s*assistStorageLoadFailed\s*=\s*false;/.test(afterSetItem), 'forceReset must clear assistStorageLoadFailed only after setItem succeeds');

  // Drag listeners: pointerup/pointercancel registered before pointermove inside pointerdown, cleaned on finishDrag/unmount
  const dragBlockStart = rawSource.indexOf('const detachDragListeners = async (');
  const dragBlock = rawSource.slice(dragBlockStart, dragBlockStart + 5600);
  const upIdx = dragBlock.indexOf("rootDoc.addEventListener('pointerup'");
  const cancelIdx = dragBlock.indexOf("rootDoc.addEventListener('pointercancel'");
  const moveIdx = dragBlock.indexOf("rootDoc.addEventListener('pointermove'");
  assert.ok(upIdx > 0 && cancelIdx > upIdx && moveIdx > cancelIdx, 'Drag must register pointerup & pointercancel before pointermove');
  assert.ok(dragBlock.includes('dragWatchdogTimer = setTimeout'), 'Drag must arm watchdog timer');
  assert.ok(rawSource.includes('for (const bUrl of activeBlobUrls)'), 'onUnload must revoke pending Blob URLs');
  assert.ok(rawSource.includes('function addEphemeralAssistChatKey(k)'), 'ephemeralAssistChatKeys must be bounded');
});

// =========================================================================
// v0.7.1 Claude Fable 5.2 최종 감찰 True Positive 회귀 테스트 (T136 ~ T138)
// =========================================================================

// T136. [Fable F1 & F12] 삭제·비활성화 pre 앵커 2턴 미등장 자동 퇴출 + 1KB+ 카드 중간 1글자 수정 fullHashWithLen 정밀 감지
test('T136: v0.7.1 Fable fixes — retires deleted/disabled pre static anchors after 2 missed turns and catches mid-body edits via fullHashWithLen', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfg = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false, promoteStaticToSystem: false },
  };
  const makeMidEditableCard = (tag, midVal) =>
    `# ${tag}\n` +
    'Prefix padding line kept completely identical across turns.\n'.repeat(10) +
    `MIDDLE_SECRET_RULE_VALUE=${midVal}\n` +
    'Suffix padding line kept completely identical across turns.\n'.repeat(12);

  const cardKeep = makeMidEditableCard('KeepCard', '100');
  const cardDel = makeMidEditableCard('DeletedCard', '999');
  const cardMid1 = makeMidEditableCard('MidEditCard', 'AAA');
  const cardMid2 = makeMidEditableCard('MidEditCard', 'BBB'); // exact same length, only middle differs!

  const mkMsgs = (turnIdx, cards) => {
    const chatMessage = [];
    const dialog = [];
    for (let k = 1; k <= turnIdx; k++) {
      chatMessage.push({ role: 'user', chatId: `u${k}`, data: `User ${k}` });
      dialog.push({ role: 'user', removable: true, memo: `u${k}`, content: `User ${k}` });
      if (k < turnIdx) {
        chatMessage.push({ role: 'char', chatId: `a${k}`, data: `Reply ${k}` });
        dialog.push({ role: 'assistant', removable: true, memo: `a${k}`, content: `Reply ${k}` });
      }
    }
    return {
      msgs: [
        { role: 'system', content: 'Base system.' },
        { role: 'assistant', content: 'Greeting.' },
        ...dialog.slice(0, -1),
        ...cards.map((c) => ({ role: 'system', content: c })),
        dialog[dialog.length - 1],
      ],
      chatObj: { id: 'r136', message: chatMessage },
    };
  };

  // Turn 1: all 3 cards anchored to pre
  const t1 = mkMsgs(1, [cardKeep, cardDel, cardMid1]);
  const r1 = core.applyImplicitCacheAssist(t1.msgs, {
    type: 'model', chatKey: 'c:136', assistConfig: cfg, chatState: core.createEmptyChatAssistState(), modelCtx: gem, chatObj: t1.chatObj,
  });
  assert.equal(r1.nextChatState.staticAnchorLedger.length, 3);

  // Turn 2: MidEditCard changes ONLY in the middle (same length), DeletedCard removed (missCount=1 -> still retained 1 turn)
  const t2 = mkMsgs(2, [cardKeep, cardMid2]);
  const r2 = core.applyImplicitCacheAssist(t2.msgs, {
    type: 'model', chatKey: 'c:136', assistConfig: cfg, chatState: r1.nextChatState, modelCtx: gem, chatObj: t2.chatObj,
  });
  const tail2 = r2.messages.find((m) => m.memo === 'anchan_assist_tail');
  assert.ok(tail2 && tail2.content.includes('MIDDLE_SECRET_RULE_VALUE=BBB'), 'fullHashWithLen must catch same-length mid-body edit instead of silently dropping it');

  // Turn 3: DeletedCard absent for 2nd consecutive distinct turn -> evicted from pre ledger!
  const t3 = mkMsgs(3, [cardKeep, cardMid2]);
  const r3 = core.applyImplicitCacheAssist(t3.msgs, {
    type: 'model', chatKey: 'c:136', assistConfig: cfg, chatState: r2.nextChatState, modelCtx: gem, chatObj: t3.chatObj,
  });
  const pre3 = r3.messages.find((m) => m.memo === 'anchan_assist_static_anchor');
  assert.ok(pre3 && pre3.content.includes('KeepCard'), 'Active KeepCard must stay anchored');
  assert.equal(pre3.content.includes('DeletedCard'), false, 'Deleted pre static card must be retired after 2 missed distinct turns');
});

// T137. [Fable F2, F3 & F4] Vertex Claude non-Gemini 판별 · 미등록 새 모델 구 Gemini 폴백 차단 · cachedTokens===0 suspected 분리
test('T137: v0.7.1 Fable fixes — Vertex Claude stays non-Gemini, unclassified new runtime model blocks stale Gemini fallback, and cachedTokens=0 deadzone is suspected', () => {
  // F2: Vertex Claude must NEVER be classified as Gemini
  const famVertexClaude = core.classifyModelFamilyForAssist('claude-sonnet-4@20250514', 'vertex');
  assert.equal(famVertexClaude.isGemini, false);
  assert.equal(famVertexClaude.isKnownNonGemini, true);

  const staleStore = {
    mainHistory: [{ isError: false, isLikelyMain: true, chatKey: 'r137', model: 'gemini-4-carbon', format: 'gemini' }],
  };
  const ctxVClaude = core.resolveAssistModelContext(staleStore, 'r137', null, { modelHint: 'claude-sonnet-4@20250514', formatHint: 'vertex' });
  assert.equal(ctxVClaude.isGemini, false);
  assert.equal(ctxVClaude.confidence, 'known_non_gemini');

  // F3: Newly added known non-Gemini (kimi/glm/gemma) AND arbitrary unclassified custom model name must NOT inherit stale Gemini history
  for (const m of ['moonshot/kimi-k2', 'glm-4.6', 'gemma-3-27b', 'my-private-vllm-model']) {
    const ctxOther = core.resolveAssistModelContext(staleStore, 'r137', null, { modelHint: m, formatHint: 'openai' });
    assert.equal(ctxOther.isGemini, false, `${m} must not inherit stale Gemini history`);
    assert.equal(ctxOther.source, 'runtime_cbs');
  }
  // Generic placeholder ('custom') still safely falls back to chat_history
  const ctxGeneric = core.resolveAssistModelContext(staleStore, 'r137', null, { modelHint: 'custom', formatHint: '' });
  assert.equal(ctxGeneric.isGemini, true);
  assert.equal(ctxGeneric.source, 'chat_history');

  // F4: cachedTokens === 0 with tail >= 2049 must be 'suspected', NOT 'confirmed'
  const zeroCachedEntry = {
    isError: false, laneKind: 'main', isReroll: false, format: 'gemini', model: 'gemini-4-carbon',
    usage: { found: true, promptTokens: 26000, cachedTokens: 0, hitPct: 0 },
    diff: { comparable: true, causeCode: 'depth_shifted', prefixMatchPct: 88, firstDiff: { segIndex: 5 }, prevTailEstTokens: 2800, samePrefixEstTokens: 20000, prevSysEstTokens: 1300 },
  };
  const zeroDiag = core.computeGemini4DeadzoneDiag(zeroCachedEntry, 25500);
  assert.equal(zeroDiag?.detected, true);
  assert.equal(zeroDiag?.level, 'suspected', '0-token cache read has no CP1 evidence and must be suspected, not confirmed');
});

// T138. [Fable F5, F6, F7, F8, F9, F10] CP1 후보 >8개 해시 일관성 · 비-Gemini post_tail_stub · reqChatKey/drag/loadAssistStorage 계약
test('T138: v0.7.1 Fable fixes — Checkpoint #1 >8 candidates stable signature, non-Gemini post_tail_stub, and runtime race guards', () => {
  // F5: 10 large promotion candidates (> 8 slice cap) must NOT trigger false mutation rollback across turns
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfgCp1 = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: false, tailRelocation: false, quantizedWindow: false, systemFreeze: false, promoteStaticToSystem: true },
  };
  const mkLargeBlocks = () =>
    Array.from({ length: 10 }, (_, idx) => ({
      role: 'user',
      content: `# WorldBlock_${idx}\n` + `Immutable setting section ${idx} text content.\n`.repeat(160),
    }));
  const largeBlocks = mkLargeBlocks();
  let stCp1 = core.createEmptyChatAssistState();
  for (let t = 1; t <= 3; t++) {
    const msgs = [
      { role: 'system', content: 'Base system policy.' },
      ...largeBlocks,
      { role: 'assistant', content: 'Greeting.' },
      { role: 'user', removable: true, memo: `u${t}`, content: `Turn ${t} user input.` },
    ];
    const chatObj = { id: 'r138', message: Array.from({ length: t }, (_, i) => ({ role: 'user', chatId: `u${i + 1}`, data: `Turn ${i + 1} user input.` })) };
    const r = core.applyImplicitCacheAssist(msgs, {
      type: 'model', chatKey: 'c:138', assistConfig: cfgCp1, chatState: stCp1, modelCtx: gem, chatObj,
    });
    stCp1 = r.nextChatState;
    assert.equal(stCp1.systemPromotionState?.autoRolledBack, false, `Turn ${t} must not falsely auto-rollback with >8 candidates`);
    assert.equal(stCp1.systemPromotionState?.mutCount, 0, `Turn ${t} mutCount must stay 0 for unchanged >8 candidates`);
  }

  // F6: post_tail_stub works even when modelCtx.isGemini is false (e.g. scope='all' with unknown model)
  const cfgAll = { ...core.createDefaultAssistConfig(), enabled: true, modelScope: 'all' };
  const bigSysPost = '# PostWallSystemRule\n' + 'Strict formatting and continuity directive line.\n'.repeat(180);
  const resAll = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'System policy.' },
      { role: 'user', content: '# Overall Setting\n' + 'World detail.\n'.repeat(120) },
      { role: 'assistant', content: 'Greeting.' },
      { role: 'user', removable: true, memo: 'u1', content: 'Hello there.' },
      { role: 'assistant', content: 'No harms detected. Proceeding.' },
      { role: 'system', content: bigSysPost },
    ],
    {
      type: 'model',
      chatKey: 'r138b',
      assistConfig: cfgAll,
      chatState: core.createEmptyChatAssistState(),
      modelCtx: { model: 'custom-model', format: 'unknown', confidence: 'unknown', isGemini: false },
      chatObj: { id: 'r138b', message: [{ role: 'user', chatId: 'u1', data: 'Hello there.' }] },
    }
  );
  assert.equal(resAll.messages[resAll.messages.length - 1].role, 'user', 'post_tail_stub must protect non-Gemini/unknown models too');

  // F7/F8/F9/F10 static contract checks
  assert.ok(rawSource.includes('let reqChatKey = lastKnownChatKey || \'default\';'), 'reqChatKey must be hoisted above try for catch isolation');
  assert.ok(rawSource.includes('chatKey: reqChatKey || \'default\''), 'catch block must use reqChatKey instead of global lastKnownChatKey');
  assert.ok(rawSource.includes("mvEv.pointerType !== 'touch' && typeof mvEv.buttons === 'number' && mvEv.buttons === 0"), 'pointermove must recover missed pointerup via buttons===0');
  assert.ok(rawSource.includes('startRight = config.posRight;\n              startBottom = config.posBottom;') || /startRight = config\.posRight;\s*startBottom = config\.posBottom;/.test(rawSource), 'pointerdown must synchronously initialize drag origin before awaits');
});

// ============================================================================
// v0.7.2 실전 시운전 회귀 테스트 (T139 ~ T140)
// ============================================================================

// T139. [v0.7.2] 커스텀 프록시/플러그인 프로바이더 model_unknown_wait 영구 갇힘 수정 & PocketRisu chatKey 일관화 E2E
await asyncTest('T139: v0.7.2 custom proxy/plugin aliases, observedModelHint stability, unknown genInfo fallthrough, default chatKey, and PocketRisu chatKey E2E', async () => {
  const gemStore = {
    mainHistory: [
      {
        isError: false,
        isLikelyMain: true,
        chatKey: 'char1:chat-pocket-uuid',
        model: 'gemini-4-carbon',
        format: 'gemini',
        observedModelHint: '유미-카본',
      },
    ],
  };

  // 1) RisuAI custom/proxy/plugin slugs must never clobber chat_history Gemini
  for (const slug of ['reverse_proxy', 'openrouter', 'custom1', 'plugin_yumi', 'oai2', 'proxy_main']) {
    const ctx = core.resolveAssistModelContext(gemStore, 'char1:chat-pocket-uuid', null, { modelHint: slug, formatHint: '' });
    assert.equal(ctx.isGemini, true, `${slug} must fall back to chat_history Gemini`);
    assert.equal(ctx.confidence, 'known_gemini');
    assert.equal(ctx.source, 'chat_history');
  }

  // 2) Arbitrary custom proxy alias matching observedModelHint stays known_gemini; switching to a different unknown alias waits safely
  const ctxSameAlias = core.resolveAssistModelContext(gemStore, 'char1:chat-pocket-uuid', null, {
    modelHint: '유미-카본',
    formatHint: '',
  });
  assert.equal(ctxSameAlias.isGemini, true);
  assert.equal(ctxSameAlias.source, 'chat_history');

  const ctxSwitchedAlias = core.resolveAssistModelContext(gemStore, 'char1:chat-pocket-uuid', null, {
    modelHint: '새-로컬모델',
    formatHint: 'openai',
  });
  assert.equal(ctxSwitchedAlias.isGemini, false);
  assert.equal(ctxSwitchedAlias.source, 'runtime_cbs');

  // 3) chatEntry === null + unknown genInfoModel ('reverse_proxy') must NOT block definitive globalEntry
  const ctxGlobal = core.resolveAssistModelContext(
    gemStore,
    'otherChar:otherRoom',
    { message: [{ role: 'char', generationInfo: { model: 'reverse_proxy' } }] },
    { modelHint: 'reverse_proxy', formatHint: '' }
  );
  assert.equal(ctxGlobal.isGemini, true, 'unknown genInfoModel/hintModel must fall through to definitive globalEntry');
  assert.equal(ctxGlobal.source, 'global_history');

  // 4) safeKey === 'default' matches chatKey === 'default' chatEntry
  const defaultStore = {
    mainHistory: [{ isError: false, isLikelyMain: true, chatKey: 'default', model: 'gemini-4-carbon', format: 'gemini' }],
  };
  const ctxDefault = core.resolveAssistModelContext(defaultStore, 'default', { message: [{ generationInfo: { model: 'custom' } }] }, { modelHint: 'reverse_proxy', formatHint: '' });
  assert.equal(ctxDefault.isGemini, true);
  assert.equal(ctxDefault.source, 'chat_history');

  // 5) VM Runtime E2E: PocketRisu getCharacter() omits chat.id while getChatFromIndex returns chat.id + custom alias "유미-카본"
  const hPocket = createMockRuntimeHarness({
    omitChatIdInGetCharacter: true,
    chatObj: {
      id: 'chat-pocket-uuid',
      note: '',
      message: [
        { role: 'user', chatId: 'u1', data: 'Hello turn 1' },
        { role: 'char', chatId: 'a1', data: 'Reply 1', generationInfo: { model: 'reverse_proxy' } },
      ],
    },
    cbsVars: {
      user: '주인님',
      model: 'reverse_proxy',
      'metadata::modelname': '유미-카본',
      'metadata::modelformat': 'custom',
      maxcontext: '128000',
    },
    initialPluginStorage: {
      anchan_cache_guard_assist_v1: JSON.stringify({
        version: 1,
        config: { ...core.createDefaultAssistConfig(), enabled: true, modelScope: 'gemini' },
        chatStates: {},
      }),
    },
  });
  await hPocket.bootSettle();
  const baseMsgs = [
    { role: 'system', content: 'System policy.' },
    { role: 'user', content: '# World Setting\n' + 'Immutable lore line.\n'.repeat(160) },
    { role: 'assistant', content: 'Greeting.' },
    { role: 'user', removable: true, memo: 'u1', content: 'Hello turn 1' },
    { role: 'assistant', removable: true, memo: 'a1', content: 'Reply 1' },
    { role: 'system', content: '# Depth Rule\n' + 'Static rule content.\n'.repeat(180) },
    { role: 'user', removable: true, memo: 'u2', content: 'Second turn input' },
  ];

  // Turn 1: store empty -> skipped(model_unknown_wait), records observedModelHint '유미-카본' under char1:chat-pocket-uuid
  const outT1 = await hPocket.runBeforeRequest(baseMsgs, 'model');
  assert.equal(outT1.length, baseMsgs.length, 'Turn 1 before any fetchLog waits cleanly');

  // Simulate Turn 1 Gemini fetchLog arriving via custom proxy host
  hPocket.setFetchLogs([
    {
      url: 'https://my-custom-proxy.example/v1beta/models/gemini-4-carbon:generateContent',
      status: 200,
      date: '2026-12-02T21:35:29.000Z',
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: 'System policy.' }] },
        contents: [
          { role: 'user', parts: [{ text: '# World Setting\n' + 'Immutable lore line.\n'.repeat(160) }] },
          { role: 'model', parts: [{ text: 'Greeting.' }] },
          { role: 'user', parts: [{ text: 'Hello turn 1' }] },
        ],
      }),
      response: JSON.stringify({
        modelVersion: 'gemini-4-carbon',
        usageMetadata: { promptTokenCount: 25000, candidatesTokenCount: 120, cachedContentTokenCount: 0 },
      }),
    },
  ]);
  await hPocket.triggerScanViaOutputHook();
  await hPocket.advanceTime(600);

  // Turn 2: scanFetchLogsNow used identical char1:chat-pocket-uuid + observedModelHint '유미-카본' -> immediately applied!
  const outT2 = await hPocket.runBeforeRequest(baseMsgs, 'model');
  const hasStaticAnchorOrTail = outT2.some(
    (m) => typeof m.memo === 'string' && (m.memo.includes('static_anchor') || m.memo === 'anchan_assist_tail')
  );
  assert.equal(hasStaticAnchorOrTail, true, 'Turn 2 must immediately apply cache assist (not stuck in model_unknown_wait)');
  await hPocket.triggerUnload();
});

// T140. [v0.7.2] 초대형 Split-Chat 상시 로어북(>1,400 tok) + 후위 assistant 벽 + post system 정적 앵커 승격 & PLUGIN_VERSION/진단 요약 검증
test('T140: v0.7.2 giant Split-Chat constant lorebook (>1,400 tok) + post wall promotes cleanly under 2,049 deadzone, and PLUGIN_VERSION/export diag match', () => {
  const verM140 = rawSource.match(/^\/\/@version\s+([^\r\n]+)/m);
  assert.ok(verM140 && core.PLUGIN_VERSION === verM140[1].trim(), 'PLUGIN_VERSION must dynamically match //@version header');

  const summarySkipped = core.formatAssistExportSummary(
    { ...core.createDefaultAssistConfig(), enabled: true, modelScope: 'gemini' },
    { status: 'settled', promotions: 2 },
    {
      status: 'skipped',
      reason: 'model_unknown_wait',
      label: '모델 감지 대기',
      modelDiag: { source: 'runtime_cbs', model: 'reverse_proxy', format: 'unknown', confidence: 'unknown' },
    }
  );
  assert.ok(summarySkipped.includes('[판별=runtime_cbs:reverse_proxy/unknown]'), 'Skipped export summary must include modelDiag breakdown');

  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfg = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modelScope: 'gemini',
    ltmStrategy: 'auto',
    modules: { lorebookAnchor: true, tailRelocation: true, quantizedWindow: true, systemFreeze: false, promoteStaticToSystem: false },
  };

  const giantNymphLore = {
    id: 'lbNymphGiant',
    comment: 'Setting Nymph',
    alwaysActive: true,
    mode: 'constant',
    content: '# Setting 님프\n## 세계관 역사\n' + '과거 인간을 위협하고 억압하던 마족과의 전면전인 신마대전이 발발했다. 정적 세계관 설정 문단입니다.\n'.repeat(220),
  };
  const postLdDirective =
    '[LD_DIRECTIVE — Immediate Escalation Protocol]\n' +
    'Maintain strict character consistency, sensory prose density, and scene continuity rules.\n'.repeat(110);
  const sysPolicy = '<policy>Platform Safety Instructions.\n' + 'Static policy line.\n'.repeat(110) + '</policy>';
  const overallCard = '# Overall\n' + 'Detailed world and character card static lore block.\n'.repeat(450);

  let st = core.createEmptyChatAssistState();
  const chatHistory = [
    { role: 'user', memo: 'u1', content: '첫 번째 대화입니다.' },
    { role: 'assistant', memo: 'a1', content: '## Response\n첫 번째 응답입니다.' },
  ];
  let prevJoined = '';

  for (let turn = 1; turn <= 3; turn++) {
    const newUser = { role: 'user', memo: `u${turn + 1}`, content: `주인님의 ${turn}번째 입력 메시지입니다.` };
    const msgs = [
      { role: 'system', content: sysPolicy },
      { role: 'user', content: overallCard },
      { role: 'assistant', content: '## Response\n초기 인사말입니다.' },
      ...chatHistory.map((m) => ({ role: m.role, removable: true, memo: m.memo, content: m.content })),
      { role: 'system', content: giantNymphLore.content },
      { role: 'user', removable: true, memo: newUser.memo, content: newUser.content },
      { role: 'assistant', content: 'Understood. Continuing the narrative in strict accordance with the guidelines.' },
      { role: 'system', content: postLdDirective },
    ];
    const chatObj = {
      id: 'room-nymph',
      note: '',
      message: [
        ...chatHistory.map((m) => ({ role: m.role === 'assistant' ? 'char' : 'user', chatId: m.memo, data: m.content })),
        { role: 'user', chatId: newUser.memo, data: newUser.content },
      ],
    };
    const r = core.applyImplicitCacheAssist(msgs, {
      type: 'model',
      chatKey: 'charNymph:room-nymph',
      assistConfig: cfg,
      chatState: st,
      modelCtx: gem,
      chatObj,
      lorebookEntries: [giantNymphLore],
    });
    st = r.nextChatState;
    assert.equal(r.telemetry.status, 'applied', `Turn ${turn} must apply static anchor governance`);
    assert.equal(r.messages[r.messages.length - 1].role, 'user', `Turn ${turn} must end with role:'user' (post_tail_stub)`);
    assert.ok(
      r.telemetry.trailingPostEstTokens < 300,
      `Turn ${turn} trailingPostEstTokens (${r.telemetry.trailingPostEstTokens}) must be well under 2,049 deadzone`
    );

    const joined = r.messages.map((m) => `[${m.role}]\n${m.content}`).join('\n---\n');
    if (turn >= 2) {
      let common = 0;
      const lim = Math.min(prevJoined.length, joined.length);
      while (common < lim && prevJoined.charCodeAt(common) === joined.charCodeAt(common)) common++;
      const prefixPct = (common / prevJoined.length) * 100;
      assert.ok(prefixPct >= 98, `Turn ${turn} prefix preservation (${prefixPct.toFixed(1)}%) must be >= 98%`);
    }
    prevJoined = joined;
    chatHistory.push(newUser, { role: 'assistant', memo: `a${turn + 1}`, content: `## Response\n${turn}번째 응답 본문입니다.` });
  }
});

// ============================================================================
// v0.7.2 후속 하드닝 회귀 테스트 (T141 ~ T143)
// ============================================================================

// T141. [ENG-1..ENG-7] 엔진 하드닝 전수 회귀
test('T141: Engine hardening — Continue non-hijack, Turn-1 giant Split-Chat pre promotion, Split-Chat hysteresis dedup & tag cleanup, 2B line-bounded wrap, sticky auto_rolled_back vs systemFreeze, post[0] cachePoint propagation, and loreWrapper chat skip', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfgBase = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modelScope: 'gemini',
    ltmStrategy: 'auto',
    modules: { lorebookAnchor: true, tailRelocation: true, quantizedWindow: false, systemFreeze: false, promoteStaticToSystem: false },
  };

  // 1) ENG-1: "Continue" user message must NEVER hijack a post role:'user' instruction block
  // (a) When curLastChat already matches lastActiveUserChatId ('u2')
  const msgs1a = [
    { role: 'system', content: 'Base system.' },
    { role: 'user', removable: true, memo: 'u1', content: 'Start story.' },
    { role: 'assistant', removable: true, memo: 'a1', content: 'Story begins.' },
    { role: 'user', removable: true, memo: 'u2', content: 'Continue' },
    { role: 'assistant', content: 'Understood.' },
    { role: 'user', content: 'Always Continue the narrative in vivid detail and preserve all formatting constraints.' },
  ];
  const chatObj1a = {
    id: 'r141a',
    message: [
      { role: 'user', chatId: 'u1', data: 'Start story.' },
      { role: 'char', chatId: 'a1', data: 'Story begins.' },
      { role: 'user', chatId: 'u2', data: 'Continue' },
    ],
  };
  const st1a = core.analyzePromptStructure(msgs1a, chatObj1a);
  assert.equal(st1a.lastChatIdx, 3, 'ENG-1(a): lastChatIdx must stay on u2 and never hijack post instruction block');
  assert.equal(st1a.items[5].isChatMsg, false, 'ENG-1(a): post role:user instruction block must remain non-chat');
  assert.equal(st1a.items[5].region, 'post', 'ENG-1(a): post role:user instruction block must remain in post region');

  // (b) When last user lacks removable/memo, fallback includes(normLastUser) requires line boundary so mid-line "Continue" does NOT hijack post block
  const msgs1b = [
    { role: 'system', content: 'Base system.' },
    { role: 'user', removable: true, memo: 'u1', content: 'Start story.' },
    { role: 'assistant', removable: true, memo: 'a1', content: 'Story begins.' },
    { role: 'user', content: "# User's input\nContinue\n(NOTE: Keep pacing steady.)" },
    { role: 'assistant', content: 'Understood.' },
    { role: 'user', content: 'Always Continue the narrative in vivid detail without skipping beats.' },
  ];
  const st1b = core.analyzePromptStructure(msgs1b, chatObj1a);
  assert.equal(st1b.lastChatIdx, 3, 'ENG-1(b): line-bounded rescue must pick actual wrapped user message, not post instruction containing Continue mid-line');
  assert.equal(st1b.items[5].isChatMsg, false, 'ENG-1(b): post instruction containing Continue mid-line must NOT be hijacked as chat');

  // 2) ENG-2: Turn-1 giant Split-Chat (>1,400 est tok) promotes to pre on Turn 1, while small (<=1,400 est tok) stays preserved intact on Turn 1
  const giantLoreText = '# Setting Giant World\n' + 'Immutable ancient world history and faction politics paragraph.\n'.repeat(240);
  const giantLoreEntry = { id: 'lbGiant1', comment: 'Giant World', alwaysActive: true, mode: 'constant', content: giantLoreText };
  const turn1GiantMsgs = [
    { role: 'system', content: 'Base system policy.' },
    { role: 'assistant', content: 'Initial greeting message.' },
    { role: 'system', content: giantLoreText },
    { role: 'user', removable: true, memo: 'u1', content: 'Turn 1 hello.' },
  ];
  const turn1ChatObj = { id: 'r141-t1', message: [{ role: 'user', chatId: 'u1', data: 'Turn 1 hello.' }] };
  const rT1Giant = core.applyImplicitCacheAssist(turn1GiantMsgs, {
    type: 'model',
    chatKey: 'c:141-t1g',
    assistConfig: cfgBase,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
    chatObj: turn1ChatObj,
    lorebookEntries: [giantLoreEntry],
  });
  assert.equal(rT1Giant.telemetry.status, 'applied', 'ENG-2: Turn-1 giant Split-Chat lore must be applied');
  const preAnchorT1 = rT1Giant.messages.find((m) => m.memo === 'anchan_assist_static_anchor');
  assert.ok(preAnchorT1 && preAnchorT1.content.includes('Setting Giant World'), 'ENG-2: Turn-1 giant Split-Chat lore must promote to pre on Turn 1');
  assert.equal(
    rT1Giant.nextChatState.staticAnchorLedger.some((e) => e.placement === 'pre' && e.source === '2c_split_lore'),
    true,
    'ENG-2: Turn-1 giant Split-Chat ledger entry must use pre placement'
  );

  const smallLoreText = '# Small Split Lore\nBrief static world note for Turn 1.\n'.repeat(8);
  const smallLoreEntry = { id: 'lbSmall1', comment: 'Small Lore', alwaysActive: true, mode: 'constant', content: smallLoreText };
  const turn1SmallMsgs = [
    { role: 'system', content: 'Base system policy.' },
    { role: 'assistant', content: 'Initial greeting message.' },
    { role: 'system', content: smallLoreText },
    { role: 'user', removable: true, memo: 'u1', content: 'Turn 1 hello.' },
  ];
  const rT1Small = core.applyImplicitCacheAssist(turn1SmallMsgs, {
    type: 'model',
    chatKey: 'c:141-t1s',
    assistConfig: cfgBase,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
    chatObj: turn1ChatObj,
    lorebookEntries: [smallLoreEntry],
  });
  assert.equal(rT1Small.messages.some((m) => m.content === smallLoreText && m.role === 'system'), true, 'ENG-2: Turn-1 small Split-Chat lore (<=1,400 tok) must remain intact');

  // 3) ENG-3: Split-Chat hysteresis dedup (no duplicate, no pre anchor eviction across 3 turns when dynamic lore toggles OFF) + <lore></lore> tag cleanup
  const loreStaticA = '# Kingdom Codex\n' + 'Immutable kingdom laws, geography, and noble houses reference.\n'.repeat(100); // ~1,050 est tok
  const loreToggleB = '# Active Battle Event\n' + 'Temporary siege rules and battlefield status details.\n'.repeat(80); // ~750 est tok (total > 1,400)
  let stHyst = core.createEmptyChatAssistState();
  const hystHistory = [];
  for (let turn = 1; turn <= 4; turn++) {
    const uMemo = `uh${turn}`;
    const uText = `Hysteresis turn ${turn} dialogue.`;
    const wrappedLoreMsgs =
      turn === 1
        ? [
            { role: 'system', content: '<lore>' },
            { role: 'system', content: loreStaticA },
            { role: 'system', content: loreToggleB },
            { role: 'system', content: '</lore>' },
          ]
        : [
            { role: 'system', content: '<lore>' },
            { role: 'system', content: loreStaticA }, // Now alone (~1,050 tok <= 1,400!)
            { role: 'system', content: '</lore>' },
          ];
    const msgs = [
      { role: 'system', content: 'Base system.' },
      { role: 'assistant', content: 'Greeting.' },
      ...hystHistory.map((m) => ({ role: m.role, removable: true, memo: m.memo, content: m.content })),
      ...wrappedLoreMsgs,
      { role: 'user', removable: true, memo: uMemo, content: uText },
    ];
    const chatObj = {
      id: 'r141-hyst',
      message: [
        ...hystHistory.map((m) => ({ role: m.role === 'assistant' ? 'char' : 'user', chatId: m.memo, data: m.content })),
        { role: 'user', chatId: uMemo, data: uText },
      ],
    };
    const r = core.applyImplicitCacheAssist(msgs, {
      type: 'model',
      chatKey: 'c:141-hyst',
      assistConfig: cfgBase,
      chatState: stHyst,
      modelCtx: gem,
      chatObj,
    });
    stHyst = r.nextChatState;
    const occurrences = r.messages.filter((m) => typeof m.content === 'string' && m.content.includes('Kingdom Codex')).length;
    assert.equal(occurrences, 1, `ENG-3 Turn ${turn}: anchored Split-Chat lore must appear exactly once (no duplicate transmission)`);
    assert.equal(
      r.messages.some((m) => m.content === '<lore>' || m.content === '</lore>'),
      false,
      `ENG-3 Turn ${turn}: empty <lore>/</lore> wrapper tags must be cleanly removed when all inner items are relocated`
    );
    assert.equal(
      stHyst.staticAnchorLedger.some((e) => e.placement === 'pre' && e.text.includes('Kingdom Codex')),
      true,
      `ENG-3 Turn ${turn}: pre anchor for Kingdom Codex must NOT be prematurely evicted`
    );
    hystHistory.push({ role: 'user', memo: uMemo, content: uText }, { role: 'assistant', memo: `ah${turn}`, content: `Reply ${turn}` });
  }

  // 4) ENG-4: 2B-lastUser-wrap prefers line-bounded match when user text also appears inside trailing note
  const chatObj4 = {
    id: 'r141-wrap',
    message: [
      { role: 'user', chatId: 'u1', data: 'First dialogue.' },
      { role: 'char', chatId: 'a1', data: 'First reply.' },
      { role: 'user', chatId: 'u2', data: 'Continue' },
    ],
  };
  const msgs4 = [
    { role: 'system', content: 'Base system.' },
    { role: 'user', removable: true, memo: 'u1', content: 'First dialogue.' },
    { role: 'assistant', removable: true, memo: 'a1', content: 'First reply.' },
    {
      role: 'user',
      removable: true,
      memo: 'u2',
      content: "# User's input\nContinue\n(NOTE: Continue the story with vivid sensory pacing and strict tone rules.)",
    },
  ];
  const r4 = core.applyImplicitCacheAssist(msgs4, {
    type: 'model',
    chatKey: 'c:141-wrap',
    assistConfig: cfgBase,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
    chatObj: chatObj4,
  });
  const u2Msg = r4.messages.find((m) => m.memo === 'u2');
  assert.equal(u2Msg?.content, 'Continue', 'ENG-4: line-bounded match must isolate exact user line Continue instead of substring inside trailing NOTE');
  const tailMsg4 = r4.messages.find((m) => m.memo === 'anchan_assist_tail');
  assert.ok(tailMsg4 && tailMsg4.content.includes('(NOTE: Continue the story'), 'ENG-4: trailing NOTE containing Continue must be moved cleanly to tail');

  // 5) ENG-5: Sticky auto_rolled_back must NOT reset frozenSystemBlocks on Turn 4+
  const cfgCp1Freeze = {
    ...cfgBase,
    modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: true, promoteStaticToSystem: true },
  };
  const baseSys = 'Static system guidelines.\n' + 'Core instruction line for system freeze test.\n'.repeat(20);
  const mkMutBigBlock = (v) => `# Dynamic Setting Block\nVersion ${v}\n` + `Mutable setting paragraph ${v}.\n`.repeat(220);
  let stCp1 = core.createEmptyChatAssistState();
  for (let turn = 1; turn <= 5; turn++) {
    // Mutate bigBlock on turns 2 and 3 to trigger auto_rolled_back on turn 3; then keep stable on turns 4 and 5
    const blockVer = turn <= 3 ? turn : 3;
    // Slight system drift on turn 5 (within freeze threshold) to prove Turn 4's frozenSystemBlocks survived!
    const sysText = turn === 5 ? `${baseSys}\nMinor turn-5 note.` : baseSys;
    const msgs = [
      { role: 'system', content: sysText },
      { role: 'user', content: mkMutBigBlock(blockVer) },
      { role: 'assistant', content: 'Greeting.' },
      { role: 'user', removable: true, memo: `u${turn}`, content: `Turn ${turn} input.` },
    ];
    const chatObj = {
      id: 'r141-cp1',
      message: Array.from({ length: turn }, (_, idx) => ({ role: 'user', chatId: `u${idx + 1}`, data: `Turn ${idx + 1} input.` })),
    };
    const r = core.applyImplicitCacheAssist(msgs, {
      type: 'model',
      chatKey: 'c:141-cp1',
      assistConfig: cfgCp1Freeze,
      chatState: stCp1,
      modelCtx: gem,
      chatObj,
    });
    stCp1 = r.nextChatState;
    if (turn === 3) {
      assert.equal(stCp1.systemPromotionState?.autoRolledBack, true, 'ENG-5: Turn 3 must trigger auto_rolled_back');
    }
    if (turn === 4) {
      assert.ok(Array.isArray(stCp1.frozenSystemBlocks) && stCp1.frozenSystemBlocks.length > 0, 'ENG-5: Turn 4 must establish frozenSystemBlocks');
    }
    if (turn === 5) {
      assert.equal(
        r.messages[0].content,
        baseSys,
        'ENG-5: Turn 5 sticky auto_rolled_back must NOT wipe frozenSystemBlocks — systemFreeze must still freeze Turn 4 baseline!'
      );
      assert.equal(r.telemetry.appliedModules.includes('systemFreeze'), true, 'ENG-5: Turn 5 must actively apply systemFreeze');
    }
  }

  // 6) ENG-6: propagateCachePointBackward on post[0] falls back to nearest surviving non-NewChat predecessor
  const msgs6 = [
    { role: 'system', content: 'Base system.' },
    { role: 'system', memo: 'NewChat', content: '[Start]' },
    { role: 'user', removable: true, memo: 'u1', content: 'Hello there.' },
    { role: 'system', cachePoint: true, content: 'Author Note: Keep gothic mood.' },
  ];
  const chatObj6 = { id: 'r141-cp', note: 'Author Note: Keep gothic mood.', message: [{ role: 'user', chatId: 'u1', data: 'Hello there.' }] };
  const r6 = core.applyImplicitCacheAssist(msgs6, {
    type: 'model',
    chatKey: 'c:141-cp',
    assistConfig: cfgBase,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
    chatObj: chatObj6,
  });
  const u1AfterCp = r6.messages.find((m) => m.memo === 'u1');
  assert.equal(u1AfterCp?.cachePoint, true, 'ENG-6: removing post[0] with cachePoint must propagate cachePoint backward to lastChatIdx (u1)');

  // 7) ENG-7: loreWrapperIdxSet skips chat messages (resetting openIdx) and re-anchors on duplicate openRe
  const msgs7 = [
    { role: 'system', content: 'Base system.' },
    { role: 'assistant', content: 'Greeting.' },
    { role: 'user', removable: true, memo: 'u1', content: '<lore>' }, // chat msg literally saying <lore>
    { role: 'system', content: '# Depth Rule Between Chats\nMust still be relocated as depth rule.' },
    { role: 'assistant', removable: true, memo: 'a1', content: 'Reply 1.' },
    { role: 'system', content: '<lore>' }, // unclosed openRe
    { role: 'system', content: '# Depth Rule Before Reanchor\nThis system rule sits before the real <lore> pair.' },
    { role: 'system', content: '<lore>' }, // re-anchored openRe
    { role: 'system', content: 'Small legitimate split lore.' },
    { role: 'system', content: '</lore>' },
    { role: 'user', removable: true, memo: 'u2', content: 'Turn 2.' },
  ];
  const chatObj7 = {
    id: 'r141-wrapskip',
    message: [
      { role: 'user', chatId: 'u1', data: '<lore>' },
      { role: 'char', chatId: 'a1', data: 'Reply 1.' },
      { role: 'user', chatId: 'u2', data: 'Turn 2.' },
    ],
  };
  const r7 = core.applyImplicitCacheAssist(msgs7, {
    type: 'model',
    chatKey: 'c:141-wrapskip',
    assistConfig: cfgBase,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gem,
    chatObj: chatObj7,
  });
  const tail7 = r7.messages.find((m) => m.memo === 'anchan_assist_tail');
  assert.ok(tail7 && tail7.content.includes('Depth Rule Between Chats'), 'ENG-7: chat message <lore> must NOT trap following system rule inside wrapper');
  assert.ok(tail7 && tail7.content.includes('Depth Rule Before Reanchor'), 'ENG-7: duplicate <lore> must re-anchor openIdx so preceding depth rule is relocated');
  assert.equal(r7.messages.some((m) => m.content === 'Small legitimate split lore.'), true, 'ENG-7: real small <lore>...</lore> pair stays intact');
});

// T142. [MOD-1..MOD-5] 모델 판별 및 런타임 하드닝 전수 회귀
await asyncTest('T142: Model & runtime hardening — VertexAIGemini/AWSBedrockClaude CBS formats, spaced placeholders, global_history > stale genInfo, responseModel alias upgrade, no retroactive observedModelHint, PocketRisu _placeholder key preservation, and plugin log vs pendingInFlightYield', async () => {
  const emptyStore = core.createSessionStore();

  // 1) MOD-2a: VertexAIGemini / AWSBedrockClaude / AnthropicLegacy / GoogleCloud CBS format recognition
  const ctxVertexGem = core.resolveAssistModelContext(emptyStore, 'r142', null, { modelHint: 'reverse_proxy', formatHint: 'VertexAIGemini' });
  assert.equal(ctxVertexGem.isGemini, true, 'VertexAIGemini formatHint must resolve as known_gemini');
  assert.equal(ctxVertexGem.confidence, 'known_gemini');
  assert.equal(ctxVertexGem.format, 'gemini');

  const ctxBedrockClaude = core.resolveAssistModelContext(emptyStore, 'r142', null, { modelHint: 'reverse_proxy', formatHint: 'AWSBedrockClaude' });
  assert.equal(ctxBedrockClaude.isGemini, false, 'AWSBedrockClaude formatHint must resolve as known_non_gemini');
  assert.equal(ctxBedrockClaude.confidence, 'known_non_gemini');
  assert.equal(ctxBedrockClaude.format, 'anthropic');

  const ctxAnthropicLegacy = core.resolveAssistModelContext(emptyStore, 'r142', null, { modelHint: '', formatHint: 'AnthropicLegacy' });
  assert.equal(ctxAnthropicLegacy.confidence, 'known_non_gemini');
  assert.equal(ctxAnthropicLegacy.format, 'anthropic');

  const ctxGoogleCloud = core.resolveAssistModelContext(emptyStore, 'r142', null, { modelHint: '', formatHint: 'GoogleCloud' });
  assert.equal(ctxGoogleCloud.isGemini, true);
  assert.equal(ctxGoogleCloud.format, 'gemini');

  // 2) MOD-2b: Spaced / parenthesized generic placeholders fall back to chat_history Gemini
  const gemHistoryStore = {
    mainHistory: [
      { isError: false, isLikelyMain: true, chatKey: 'char1:room142', model: 'gemini-4-carbon', format: 'gemini', observedModelHint: '' },
    ],
  };
  for (const ph of ['Reverse Proxy', 'Custom (OpenAI-compatible)', 'OpenRouter Custom', 'Plugin Model']) {
    const ctxPh = core.resolveAssistModelContext(gemHistoryStore, 'char1:room142', null, { modelHint: ph, formatHint: '' });
    assert.equal(ctxPh.isGemini, true, `Generic placeholder "${ph}" must fall back to chat_history Gemini`);
    assert.equal(ctxPh.source, 'chat_history');
  }

  // 3) MOD-2d: Live-session global_history outranks stale historical generation_info on room switch
  const ctxRoomSwitch = core.resolveAssistModelContext(
    gemHistoryStore,
    'char2:oldClaudeRoom',
    { message: [{ role: 'char', generationInfo: { model: 'claude-3-5-sonnet', maxContext: 128000 } }] },
    { modelHint: 'Reverse Proxy', formatHint: '' }
  );
  assert.equal(ctxRoomSwitch.isGemini, true, 'Live-session global_history Gemini must outrank stale historical Claude generation_info');
  assert.equal(ctxRoomSwitch.source, 'global_history');

  // Distinct unclassified runtime model must also block stale generation_info when store is empty
  const ctxBlockGenInfo = core.resolveAssistModelContext(
    emptyStore,
    'char2:oldGemRoom',
    { message: [{ role: 'char', generationInfo: { model: 'gemini-2.5-pro' } }] },
    { modelHint: 'my-local-unclassified-llm', formatHint: 'openai' }
  );
  assert.equal(ctxBlockGenInfo.isGemini, false, 'Distinct unclassified runtime model must block stale Gemini generation_info');
  assert.equal(ctxBlockGenInfo.source, 'runtime_cbs');

  // entry.observedModelHint mismatch must be checked even when entry.model === 'unknown'
  const unknownModelHintStore = {
    mainHistory: [
      { isError: false, isLikelyMain: true, chatKey: 'char1:roomU', model: 'unknown', format: 'gemini', observedModelHint: '유미-구형' },
    ],
  };
  const ctxHintMismatch = core.resolveAssistModelContext(unknownModelHintStore, 'char1:roomU', null, {
    modelHint: '새-알수없는-모델',
    formatHint: '',
  });
  assert.equal(ctxHintMismatch.source, 'runtime_cbs', 'observedModelHint mismatch must trigger even when entry.model is unknown');
  assert.equal(ctxHintMismatch.isGemini, false);

  // 4) MOD-2e & MOD-3: usage.responseModel upgrades unclassified proxy alias + no retroactive observedModelHint poisoning
  const stIngest = core.createSessionStore();
  const proxyReqBody = JSON.stringify({
    model: 'my-proxy-alias',
    messages: [
      { role: 'system', content: 'System instruction.' },
      { role: 'user', content: 'Hello proxy turn 1.' },
    ],
  });
  // First ingest: response pending (empty) -> model starts as 'my-proxy-alias', observedModelHint empty
  core.ingestFetchLogs(
    stIngest,
    [{ url: 'https://proxy.example/v1/chat/completions', status: 200, timestamp: 1765200000000, body: proxyReqBody, response: '' }],
    'char1:roomProxy',
    { observedModelHint: '' }
  );
  assert.equal(stIngest.mainHistory[0].model, 'my-proxy-alias');
  assert.equal(stIngest.mainHistory[0].observedModelHint, '');

  // Second ingest: response arrives with model:'gemini-4-carbon' AND a DIFFERENT observedModelHint is passed
  // -> model MUST upgrade to 'gemini-4-carbon', while existing entry MUST NOT be retroactively stamped with observedModelHint!
  core.ingestFetchLogs(
    stIngest,
    [
      {
        url: 'https://proxy.example/v1/chat/completions',
        status: 200,
        timestamp: 1765200000000,
        body: proxyReqBody,
        response: JSON.stringify({
          model: 'gemini-4-carbon',
          usage: { prompt_tokens: 4000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 2000 } },
        }),
      },
    ],
    'char1:roomProxy',
    { observedModelHint: 'poisoned-later-hint' }
  );
  assert.equal(stIngest.mainHistory[0].model, 'gemini-4-carbon', 'Delayed usage.responseModel must upgrade unclassified proxy alias');
  assert.equal(stIngest.mainHistory[0].observedModelHint, '', 'Existing entry must NOT receive retroactive observedModelHint');

  // Fresh single-shot ingest with proxy alias + responseModel upgrades immediately
  const stIngest2 = core.createSessionStore();
  core.ingestFetchLogs(
    stIngest2,
    [
      {
        url: 'https://proxy.example/v1/chat/completions',
        status: 200,
        timestamp: 1765200010000,
        body: proxyReqBody,
        response: JSON.stringify({
          model: 'gemini-4-carbon',
          usage: { prompt_tokens: 4000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 0 } },
        }),
      },
    ],
    'char1:roomProxy2',
    { observedModelHint: 'fresh-main-hint' }
  );
  assert.equal(stIngest2.mainHistory[0].model, 'gemini-4-carbon', 'Initial ingest usage.responseModel must upgrade unclassified proxy alias');
  assert.equal(stIngest2.mainHistory[0].observedModelHint, 'fresh-main-hint', 'Fresh non-backfill main entry must keep observedModelHint');

  // Backfill (>1 logs into empty store) must NOT stamp observedModelHint
  const stBackfill = core.createSessionStore();
  core.ingestFetchLogs(
    stBackfill,
    [
      {
        url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent',
        status: 200,
        timestamp: 1765200020000,
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Backfill turn 2' }] }] }),
        response: JSON.stringify({ usageMetadata: { promptTokenCount: 3000, cachedContentTokenCount: 0, candidatesTokenCount: 20 } }),
      },
      {
        url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent',
        status: 200,
        timestamp: 1765200010000,
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Backfill turn 1' }] }] }),
        response: JSON.stringify({ usageMetadata: { promptTokenCount: 2500, cachedContentTokenCount: 0, candidatesTokenCount: 20 } }),
      },
    ],
    'char1:roomBf',
    { observedModelHint: 'current-room-hint' }
  );
  assert.equal(
    stBackfill.mainHistory.every((h) => h.observedModelHint === ''),
    true,
    'Backfill entries must NEVER be stamped with current observedModelHint'
  );

  // 5) MOD-1 & MOD-2c: VM test — PocketRisu _placeholder:true preserves stable chatKey AND fetchRuntimeCbsHintsSafe prefers definitive modelId
  const hPh = createMockRuntimeHarness({
    chatObj: {
      id: 'chat-stable-142',
      note: '',
      message: [{ role: 'char', chatId: 'a1', data: 'hi' }],
    },
    cbsVars: {
      user: '주인님',
      model: 'google_gemini_2_5_pro', // definitive modelId
      'metadata::modelname': 'My Custom Preset', // non-definitive display name
      'metadata::modelformat': 'custom',
      maxcontext: '128000',
    },
    initialPluginStorage: {
      anchan_cache_guard_assist_v1: JSON.stringify({
        schemaVersion: 1,
        config: { ...core.createDefaultAssistConfig(), enabled: true, modelScope: 'gemini' },
        chatStates: {},
      }),
    },
  });
  await hPh.bootSettle();
  // Override getChatFromIndex to return PocketRisu unhydrated _placeholder:true without id!
  hPh.sandbox.Risuai.getChatFromIndex = async () => ({ _placeholder: true });
  const phMsgs = [
    { role: 'system', content: 'Base system.\n\n[Memory]\nRemember this event.\n[/Memory]' },
    { role: 'user', removable: true, memo: 'u1', content: 'Hello placeholder room.' },
  ];
  const phOut = await hPh.runBeforeRequest(phMsgs, 'model');
  assert.equal(
    phOut.some((m) => m.memo === 'anchan_assist_tail'),
    true,
    'MOD-2c: fetchRuntimeCbsHintsSafe must pick definitive modelId (google_gemini_2_5_pro) over generic modelName'
  );
  const savedAfterPh = JSON.parse(hPh.pluginStorageMap.get('anchan_cache_guard_assist_v1') || '{}');
  assert.ok(
    savedAfterPh.chatStates && savedAfterPh.chatStates['char1:chat-stable-142'],
    'MOD-1: PocketRisu _placeholder:true must NOT demote stable chatKey to ephemeral (state must persist under char1:chat-stable-142)'
  );
  await hPh.triggerUnload();

  // 6) MOD-5: pendingInFlightYield must NOT falsely trip hostSnapshotIteration when a plugin log arrives
  const hYield = createMockRuntimeHarness({
    chatObj: {
      id: 'room-yield-142',
      note: '',
      message: [{ role: 'char', chatId: 'a1', data: 'hi', generationInfo: { model: 'gemini-4-carbon', maxContext: 64000 } }],
    },
    initialPluginStorage: {
      anchan_cache_guard_assist_v1: JSON.stringify({
        schemaVersion: 1,
        config: { ...core.createDefaultAssistConfig(), enabled: true, ltmStrategy: 'tail', inFlightTailYield: true },
        chatStates: {},
      }),
    },
  });
  await hYield.bootSettle();
  await hYield.advanceTime(12000);

  // Seed Turn 1 main log at T0 and scan it via openDashboard
  const t0 = hYield.getClock();
  const mainTurn1Log = {
    url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent',
    status: 200,
    timestamp: t0,
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: 'Static Sys' }] },
      contents: [
        { role: 'user', parts: [{ text: 'Turn 1 prompt' }] },
        { role: 'model', parts: [{ text: 'Turn 1 reply' }] },
        { role: 'user', parts: [{ text: 'Turn 1 follow-up' }] },
      ],
    }),
    response: JSON.stringify({ usageMetadata: { promptTokenCount: 2500, cachedContentTokenCount: 0, candidatesTokenCount: 25 } }),
  };
  hYield.setFetchLogs([mainTurn1Log]);
  await hYield.openDashboard();
  await hYield.flushMicrotasks();

  // Advance 5 seconds and trigger Pass 1 yield (sets pendingInFlightYield.ts = t0 + 5000)
  await hYield.advanceTime(5000);
  const rawTurn2 = [
    { role: 'system', content: 'Static Sys\n\n[Memory]\nTurn 2 memory block.\n[/Memory]' },
    { role: 'user', memo: 'u2', removable: true, content: 'Turn 2 input' },
  ];
  const pass1Out = await hYield.runBeforeRequestSnapshot(rawTurn2, 'model');
  assert.ok(pass1Out[0].content.includes('Turn 2 memory block'), 'Pass 1 must yield raw messages');

  // Now an auxiliary plugin fetchLog arrives BEFORE Pass 2 (res.added > 0, latestMain is still old Turn 1 from t0!)
  const pluginAuxLog = {
    url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    status: 200,
    timestamp: hYield.getClock(),
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: 'You are a memory summarization assistant. Summarize the conversation into JSON.' }] },
      contents: [{ role: 'user', parts: [{ text: 'Summarize the following chat log:\nUser: Turn 1\nAssistant: Reply 1' }] }],
    }),
    response: JSON.stringify({ usageMetadata: { promptTokenCount: 400, cachedContentTokenCount: 0, candidatesTokenCount: 40 } }),
  };
  hYield.setFetchLogs([pluginAuxLog, mainTurn1Log]);
  await hYield.openDashboard(); // triggers scanFetchLogsNow while pendingInFlightYield is active
  await hYield.flushMicrotasks();

  // Pass 2 of Turn 2 arrives with extra LTM text -> must succeed as 2-Pass yield_verified, NOT hostSnapshotIteration!
  const pass2In = [
    { role: 'system', content: 'Static Sys\n\n[Memory]\nTurn 2 memory block.\nLate plugin LTM line.\n[/Memory]' },
    { role: 'user', memo: 'u2', removable: true, content: 'Turn 2 input' },
  ];
  const pass2Out = await hYield.runBeforeRequestSnapshot(pass2In, 'model');
  assert.equal(pass2Out[0].content, 'Static Sys', 'Pass 2 must relocate memory after plugin log scan');
  await hYield.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'assist').dispatch('click');
  await hYield.flushMicrotasks();
  assert.equal(
    hYield.mockDocument.body.innerHTML.includes('호스트 스냅샷 순회 감지'),
    false,
    'MOD-5: plugin fetchLog must NOT falsely trip hostSnapshotIteration on pendingInFlightYield'
  );
  assert.ok(
    hYield.mockDocument.body.innerHTML.includes('2-Pass 양보 성공'),
    'MOD-5: Pass 2 after plugin log must still complete as 2-Pass yield_verified'
  );
  await hYield.triggerUnload();
});

// T143. [UI-1] Gemini 4 데드존 배너 중복 접두사 제거 정규식 (초과 의심 / 근접 의심 포함)
await asyncTest('T143: UI deadzone banner regex strips 초과 의심 — and 근접 의심 — cleanly without duplicate prefix', async () => {
  // 1) Pure regex verification matching UI-1 contract
  const dzBannerRe = /^(?:Gemini 4 2,049 토큰 데드존 (?:초과|근접) (?:확정|위험|의심)\s*—\s*)/;
  assert.ok(
    rawSource.includes('/^(?:Gemini 4 2,049 토큰 데드존 (?:초과|근접) (?:확정|위험|의심)\\s*—\\s*)/'),
    'Source must use updated deadzone banner prefix-strip regex'
  );
  for (const sample of [
    'Gemini 4 2,049 토큰 데드존 초과 확정 — 뒤로 밀린 꼬리 ~2,900 tok',
    'Gemini 4 2,049 토큰 데드존 초과 위험 — 뒤로 밀린 꼬리 ~2,500 tok',
    'Gemini 4 2,049 토큰 데드존 초과 의심 — 뒤로 밀린 꼬리 ~2,400 tok · 0% 적중',
    'Gemini 4 2,049 토큰 데드존 근접 의심 — 뒤로 밀린 꼬리 ~1,920 tok (2,049 데드존 근접)',
  ]) {
    const stripped = sample.replace(dzBannerRe, '');
    assert.equal(stripped.startsWith('뒤로 밀린 꼬리'), true, `Prefix must be cleanly stripped from: ${sample}`);
    assert.equal(stripped.includes('Gemini 4 2,049 토큰 데드존'), false, `No duplicate deadzone prefix may remain in: ${stripped}`);
  }

  // 2) VM Dashboard render verification with suspected deadzone (cachedTokens === 0 -> "초과 의심 — ")
  const sysText = '<policy>' + 'System guideline text. '.repeat(240) + '</policy>';
  const bigUser1 = '# Overall ' + 'Immutable setting block text. '.repeat(2500);
  const bigTail = '[An-chan Context Reference]\n\n' + 'Repeated static rule text line.\n'.repeat(340);
  const mkGemReq = (turns) =>
    JSON.stringify({
      systemInstruction: { parts: [{ text: sysText }] },
      contents: [
        { role: 'user', parts: [{ text: bigUser1 }] },
        { role: 'model', parts: [{ text: 'Chapter 0.' }] },
        ...Array.from({ length: turns }, (_, i) => [
          { role: 'user', parts: [{ text: `User ${i + 1}` }] },
          { role: 'model', parts: [{ text: `Model ${i + 1}` }] },
        ]).flat(),
        { role: 'user', parts: [{ text: `User ${turns + 1}` }] },
        { role: 'model', parts: [{ text: 'Understood.' }] },
        { role: 'user', parts: [{ text: `Alright.\n\n${bigTail}` }] },
      ],
    });
  const urlGem4 = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent';
  const now = Date.now();
  const hDz = createMockRuntimeHarness({
    chatObj: {
      id: 'room143',
      note: '',
      message: [{ role: 'char', chatId: 'a1', data: 'hi', generationInfo: { model: 'gemini-4-carbon', maxContext: 64000 } }],
    },
    fetchLogs: [
      {
        url: urlGem4,
        status: 200,
        body: mkGemReq(3),
        response: JSON.stringify({ usageMetadata: { promptTokenCount: 26100, cachedContentTokenCount: 0, candidatesTokenCount: 16 } }),
        timestamp: now - 10000,
      },
      {
        url: urlGem4,
        status: 200,
        body: mkGemReq(2),
        response: JSON.stringify({ usageMetadata: { promptTokenCount: 25500, cachedContentTokenCount: 0, candidatesTokenCount: 16 } }),
        timestamp: now - 60000,
      },
    ],
  });
  await hDz.bootSettle();
  await hDz.openDashboard();
  await hDz.flushMicrotasks();
  const html = hDz.mockDocument.body.innerHTML;
  assert.ok(html.includes('Gemini 4 2,049 토큰 데드존 초과 위험:'), 'Suspected deadzone banner title must render');
  assert.equal(
    html.includes('Gemini 4 2,049 토큰 데드존 초과 의심 —'),
    false,
    'Rendered banner body must strip "Gemini 4 2,049 토큰 데드존 초과 의심 — " without duplicating the prefix'
  );
  await hDz.triggerUnload();
});

// T144. [v0.7.3] 턴별 보정 실행 이력 포맷 + AI 상담/공유 리포트 5건 출력 & 민감 문자열 마스킹 검증
test('T144: formatAssistHistoryLines and report exports render up to 5 assist history entries with placement and redaction', () => {
  const baseTs = Date.UTC(2026, 11, 3, 11, 30, 0);
  const rawHistory = [
    {
      ts: baseTs + 180000,
      chatKey: 'c1:r1',
      status: 'applied',
      reason: 'applied',
      label: '정적 앵커 9건 · 꼬리 ~59 tok',
      staticAnchorReplayedCount: 9,
      staticAnchorPlacement: 'pre',
      trailingPostEstTokens: 59,
      modelDiag: { source: 'global_history', model: 'gemini-4-carbon', format: 'gemini', confidence: 'high' },
    },
    {
      ts: baseTs + 120000,
      chatKey: 'c1:r1',
      status: 'skipped',
      reason: 'model_unknown_wait',
      label: '모델 감지 대기 (1턴 후 자동 판별 · 이 방 강제 ON 가능)',
      modelDiag: { source: 'none', model: '', format: 'unknown', confidence: 'unknown' },
    },
    {
      ts: baseTs + 60000,
      chatKey: 'c1:r1',
      status: 'error',
      reason: 'runtime_exception_passthrough',
      label: '런타임 예외 발생 — 원본 100% 패스스루',
      error: 'Bearer sk-secret12345678901234567890 failed',
      modelDiag: { source: 'chat_history', model: 'gemini-4-carbon', format: 'gemini', confidence: 'high' },
    },
    {
      ts: baseTs + 30000,
      chatKey: 'c1:r1',
      status: 'applied',
      reason: 'applied',
      label: '정적 앵커 3건 · 꼬리 ~120 tok',
      staticAnchorReplayedCount: 3,
      staticAnchorPlacement: 'turn',
      trailingPostEstTokens: 120,
      modelDiag: { source: 'chat_history', model: 'gemini-4-carbon', format: 'gemini', confidence: 'high' },
    },
    {
      ts: baseTs + 10000,
      chatKey: 'c1:r1',
      status: 'noop',
      reason: 'no_mutation_needed',
      label: '변경 불필요 (프리픽스 이미 안정)',
      modelDiag: { source: 'chat_history', model: 'gemini-4-carbon', format: 'gemini', confidence: 'high' },
    },
    {
      ts: baseTs,
      chatKey: 'c1:r1',
      status: 'applied',
      reason: 'applied',
      label: 'SHOULD_BE_TRUNCATED_6TH_ENTRY',
      modelDiag: { source: 'chat_history', model: 'gemini-4-carbon', format: 'gemini', confidence: 'high' },
    },
  ].map((e) => core.compactAssistTelemetryForHistory(e));

  const lines = core.formatAssistHistoryLines(rawHistory, { limit: 5 });
  assert.equal(lines.length, 5, 'formatAssistHistoryLines must cap at limit=5');
  assert.ok(lines[0].includes('`applied`') && lines[0].includes('[pre]') && lines[0].includes('판별=global_history:gemini-4-carbon/gemini'));
  assert.ok(lines[1].includes('`skipped` (`model_unknown_wait`)') && lines[1].includes('판별=none:-/unknown'));
  assert.ok(lines[2].includes('`error` (`runtime_exception_passthrough`)') && !lines[2].includes('sk-secret12345678901234567890'));
  assert.ok(lines[3].includes('[turn]'));
  assert.ok(!lines.join('\n').includes('SHOULD_BE_TRUNCATED_6TH_ENTRY'));

  const cfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: true };
  const status = core.evaluateGuardStatus([], cfg, 'c1:r1');
  const consultMd = core.buildAiConsultExport([], status, cfg, 'c1:r1', null, {
    scope: 'main',
    assistSummary: 'ON (범위=gemini)',
    assistHistory: rawHistory,
  });
  assert.ok(consultMd.includes('- 최근 보정 실행 이력 (최신순 5건):'), 'AI Consult export must include recent assist history section');
  assert.ok(consultMd.includes('[pre]') && consultMd.includes('`skipped` (`model_unknown_wait`)'));
  assert.equal(consultMd.includes('sk-secret12345678901234567890'), false, 'Secrets in error history must be redacted');

  const safeReport = core.buildSafeDiagnosticReport([], status, cfg, 'c1:r1', null, {
    scope: 'main',
    assistSummary: 'ON (범위=gemini)',
    assistHistory: rawHistory,
  });
  assert.ok(safeReport.includes('- 최근 보정 실행 이력 (최신순 5건):'), 'Safe diagnostic report must also include recent assist history');
});

// T145. [v0.7.3] 보정 전환 첫 턴 데드존 배너 착시 해소 vs 진짜 연속 데드존 경보 유지 검증
test('T145: evaluateGuardStatus suppresses false deadzone alarm on first assist transition turn while preserving real deadzone alarms', () => {
  const cfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: true };
  const tNow = Date.now();
  const prevTurn = {
    id: 'turn-prev',
    ts: tNow - 60000,
    chatKey: 'c1:r1',
    isLikelyMain: true,
    isError: false,
    laneKind: 'main',
    format: 'gemini',
    model: 'gemini-4-carbon',
    urlHost: 'proxy.example',
    segmentCount: 70,
    estTokens: 79157,
    totalChars: 178680,
    cacheControlCount: 0,
    usage: { found: true, promptTokens: 77709, cachedTokens: 0, cacheCreationTokens: 0, outputTokens: 1978, hitPct: 0, providerType: 'gemini' },
    diff: { comparable: false, causeCode: 'baseline', causeLabel: '기준 턴' },
  };
  const transitionTurn = {
    id: 'turn-curr',
    ts: tNow,
    chatKey: 'c1:r1',
    isLikelyMain: true,
    isError: false,
    laneKind: 'main',
    format: 'gemini',
    model: 'gemini-4-carbon',
    urlHost: 'proxy.example',
    segmentCount: 72,
    estTokens: 81161,
    totalChars: 182210,
    cacheControlCount: 0,
    usage: { found: true, promptTokens: 79805, cachedTokens: 1203, cacheCreationTokens: 0, outputTokens: 1692, hitPct: 1.5, providerType: 'gemini' },
    diff: {
      comparable: true,
      causeCode: 'prefix_mutated',
      causeLabel: 'user #49 앞부분 변동',
      prefixMatchPct: 77.3,
      samePrefixEstTokens: 56567,
      prevTailEstTokens: 22590,
      prevSysEstTokens: 1496,
      firstDiff: { segIndex: 49, role: 'user', charOffset: 0 },
    },
    geminiDeadzoneDiag: {
      detected: true,
      level: 'confirmed',
      deadzoneTokens: 2049,
      prevTailEstTokens: 22590,
      samePrefixEstTokens: 56567,
      sysEstTokens: 1496,
      cachedTokens: 1203,
      promptTokens: 79805,
      sysOnlyHit: true,
      summary: 'Gemini 4 2,049 토큰 데드존 초과 확정 — 뒤로 밀린 꼬리 ~22,590 tok',
    },
  };

  // Case A: First applied turn (prev was skipped or absent) with trailingPostEstTokens = 59 (< 2049) -> transition guidance, NO false deadzone alarm
  const assistHistTransition = [
    { ts: tNow - 3000, status: 'applied', trailingPostEstTokens: 59, staticAnchorPromotedCount: 0, staticAnchorReplayedCount: 9 },
    { ts: tNow - 62000, status: 'skipped', reason: 'model_unknown_wait', trailingPostEstTokens: 0 },
  ];
  const stTransition = core.evaluateGuardStatus([transitionTurn, prevTurn], cfg, 'c1:r1', { assistHistory: assistHistTransition });
  assert.equal(stTransition.deadzoneWarn, false, 'Transition turn must not trigger deadzoneWarn');
  assert.equal(stTransition.deadzoneDiag.detected, false, 'Transition turn deadzoneDiag.detected must be false');
  assert.equal(stTransition.deadzoneDiag.transitionSuppressed, true, 'Transition turn must mark transitionSuppressed=true');
  assert.equal(stTransition.severity, 'ok');
  assert.equal(stTransition.pillText, '전환');
  assert.ok(stTransition.shortTitle.includes('보정 전환 첫 턴 완료'));
  const consultTransition = core.buildAiConsultExport([transitionTurn, prevTurn], stTransition, cfg, 'c1:r1', null, {
    scope: 'main',
    assistSummary: 'ON (범위=gemini)',
    assistHistory: assistHistTransition,
  });
  assert.ok(consultTransition.includes('- 보정 전환 안내:'), 'AI Consult export should show transition guidance instead of false deadzone alarm');
  assert.equal(consultTransition.includes('- 주의 플래그: Gemini 4 2,049 토큰 데드존 초과 확정'), false);

  // Case B: Already applied on previous turn AND no new promotion -> genuine deadzone alarm MUST still fire!
  const assistHistRepeat = [
    { ts: tNow - 3000, status: 'applied', trailingPostEstTokens: 59, staticAnchorPromotedCount: 0, promotedLoreCount: 0, systemPromotedCount: 0 },
    { ts: tNow - 62000, status: 'applied', trailingPostEstTokens: 59, staticAnchorPromotedCount: 0 },
  ];
  const stReal1 = core.evaluateGuardStatus([transitionTurn, prevTurn], cfg, 'c1:r1', { assistHistory: assistHistRepeat });
  assert.equal(stReal1.deadzoneWarn, true, 'Repeated applied turn with deadzone must keep real deadzone alarm');
  assert.equal(stReal1.deadzoneDiag.detected, true);

  // Case C: First applied turn BUT current tail still >= 2,049 -> genuine deadzone alarm MUST still fire!
  const assistHistBigTail = [
    { ts: tNow - 3000, status: 'applied', trailingPostEstTokens: 2600, staticAnchorPromotedCount: 1 },
  ];
  const stReal2 = core.evaluateGuardStatus([transitionTurn, prevTurn], cfg, 'c1:r1', { assistHistory: assistHistBigTail });
  assert.equal(stReal2.deadzoneWarn, true, 'Applied turn whose actual tail still exceeds 2,049 must keep real deadzone alarm');
  assert.equal(stReal2.deadzoneDiag.detected, true);
});

// T146. [v0.7.3] 95%+ 프리픽스 일치 + 소형(<500 tok) 후위 블록 이동 시 depth_shifted 완곡 문구 및 안전 마스킹 검증
test('T146: computePrefixDiff softens depth_shifted wording for benign tiny tail shift (>=95% prefix, <500 tok) while preserving large/lorebook warnings', () => {
  const bigPrefix = 'Immutable long RP setting and prior history. '.repeat(2500);
  const smallPostWall = '## Post Assistant Wall\nUnderstood. Proceeding cleanly.';
  const prevBenign = [
    { index: 0, role: 'system', label: 'System', text: 'STATIC_SYSTEM_PROMPT' },
    { index: 1, role: 'user', label: 'user #1', text: bigPrefix },
    { index: 2, role: 'model', label: 'model #2', text: smallPostWall },
    { index: 3, role: 'user', label: 'user #3', text: 'Continue.' },
  ];
  const currBenign = [
    { index: 0, role: 'system', label: 'System', text: 'STATIC_SYSTEM_PROMPT' },
    { index: 1, role: 'user', label: 'user #1', text: bigPrefix },
    { index: 2, role: 'model', label: 'model #2', text: '## Response\nNew chapter reply.' },
    { index: 3, role: 'user', label: 'user #3', text: 'Next user line.' },
    { index: 4, role: 'model', label: 'model #4', text: smallPostWall },
    { index: 5, role: 'user', label: 'user #5', text: 'Continue.' },
  ];
  const diffBenign = core.computePrefixDiff(prevBenign, currBenign, { format: 'gemini', lastBpIdx: -1, lorebookEntries: null });
  assert.equal(diffBenign.causeCode, 'depth_shifted', 'causeCode must remain depth_shifted for compatibility');
  assert.ok(diffBenign.prefixMatchPct >= 95, `Expected >=95% prefix match, got ${diffBenign.prefixMatchPct}`);
  assert.ok(diffBenign.prevTailEstTokens < 500, `Expected <500 est tail tokens, got ${diffBenign.prevTailEstTokens}`);
  assert.ok(diffBenign.causeLabel.includes('정상 이동') && diffBenign.causeLabel.includes('캐시 유지'), `Got: ${diffBenign.causeLabel}`);
  assert.equal(diffBenign.causeLabel.includes('뒤쪽 캐시가 끊김'), false);
  const safeBenign = core.sanitizeCauseLabelForSafeReport(diffBenign);
  assert.ok(safeBenign.includes('소형 후위 블록 [생략됨]이 #3 → #5 위치로 정상 이동'), `Got: ${safeBenign}`);

  // Large Depth block (>= 500 est tok) must still warn "뒤쪽 캐시가 끊김"
  const largeDepth = '## Huge Depth Block\n' + 'Repeated depth rule line for testing overflow.\n'.repeat(120);
  const prevLarge = [
    { index: 0, role: 'system', label: 'System', text: 'STATIC_SYSTEM_PROMPT' },
    { index: 1, role: 'user', label: 'user #1', text: bigPrefix },
    { index: 2, role: 'user', label: 'user #2', text: largeDepth },
    { index: 3, role: 'user', label: 'user #3', text: 'Continue.' },
  ];
  const currLarge = [
    { index: 0, role: 'system', label: 'System', text: 'STATIC_SYSTEM_PROMPT' },
    { index: 1, role: 'user', label: 'user #1', text: bigPrefix },
    { index: 2, role: 'model', label: 'model #2', text: 'New reply.' },
    { index: 3, role: 'user', label: 'user #3', text: 'Next user.' },
    { index: 4, role: 'user', label: 'user #4', text: largeDepth },
    { index: 5, role: 'user', label: 'user #5', text: 'Continue.' },
  ];
  const diffLarge = core.computePrefixDiff(prevLarge, currLarge, { format: 'gemini', lastBpIdx: -1, lorebookEntries: null });
  assert.equal(diffLarge.causeCode, 'depth_shifted');
  assert.ok(diffLarge.prevTailEstTokens >= 500);
  assert.ok(diffLarge.causeLabel.includes('뒤쪽 캐시가 끊김'), `Large depth shift must keep warning, got: ${diffLarge.causeLabel}`);
});

// T147. [v0.7.3] 모의 런타임 통합 검증: 보정 이력 링 버퍼 -> [캐시 보정] 접이식 UI -> AI 상담 Export -> 방 초기화 정리
await asyncTest('T147: Runtime assist history ring buffer renders collapsible UI, exports to AI Consult, and clears on room reset', async () => {
  const chatObj = {
    id: 'room147',
    note: '',
    message: [
      { role: 'char', chatId: 'm0', data: 'Welcome.' },
      { role: 'user', chatId: 'm1', data: 'Hello.' },
      { role: 'char', chatId: 'm2', data: 'Hi there.' },
    ],
  };
  const h = createMockRuntimeHarness({
    chatObj,
    fetchLogs: [],
    initialPluginStorage: {
      anchan_cache_guard_assist_v1: JSON.stringify({
        version: 1,
        config: {
          enabled: true,
          modelScope: 'gemini',
          modules: { lorebookAnchor: true, tailRelocation: true, quantizedWindow: true, systemFreeze: false, promoteStaticToSystem: false },
        },
        chats: {},
      }),
    },
  });
  await h.bootSettle();

  // Turn 1 beforeRequest: model unknown -> skipped(model_unknown_wait)
  const giantRule = '# Setting Rule\n' + 'Immutable lore rule sentence. '.repeat(320);
  await h.runBeforeRequest([
    { role: 'system', content: 'Base system prompt.' },
    { role: 'user', content: 'Hello.' },
    { role: 'assistant', content: 'Hi there.' },
    { role: 'system', content: giantRule },
    { role: 'user', content: 'Next turn.' },
  ]);

  // Simulate fetchLogs scan learning gemini-4-carbon
  const urlGem4 = 'https://proxy.example/v1beta/models/gemini-4-carbon:generateContent';
  h.setFetchLogs([
    {
      url: urlGem4,
      status: 200,
      timestamp: Date.now(),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: 'Base system prompt.' }] },
        contents: [{ role: 'user', parts: [{ text: 'Hello.' }] }],
      }),
      response: JSON.stringify({ usageMetadata: { promptTokenCount: 5000, cachedContentTokenCount: 0, candidatesTokenCount: 12 } }),
    },
  ]);
  await h.triggerScanViaOutputHook();
  await h.flushMicrotasks();

  // Turn 2 beforeRequest: now Gemini recognized -> applied!
  await h.runBeforeRequest([
    { role: 'system', content: 'Base system prompt.' },
    { role: 'user', content: 'Hello.' },
    { role: 'assistant', content: 'Hi there.' },
    { role: 'system', content: giantRule },
    { role: 'user', content: 'Next turn 2.' },
  ]);

  await h.openDashboard();
  await h.flushMicrotasks();

  // Switch to assist tab and verify collapsible .ag-assist-history with 2 entries
  const assistTabBtn = h.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'assist');
  assert.ok(assistTabBtn, 'Assist tab button must exist');
  await assistTabBtn.dispatch('click');
  await h.flushMicrotasks();
  const assistHtml = h.mockDocument.body.innerHTML;
  assert.ok(assistHtml.includes('class="ag-assist-history"'), 'Collapsible assist history element must render');
  assert.ok(assistHtml.includes('최근 보정 실행 이력 (2건 · 세션 메모리)'), 'History summary must show 2 recorded runs');
  assert.ok(assistHtml.includes('applied') && assistHtml.includes('skipped (model_unknown_wait)'), 'Both applied and skipped runs must appear');

  // Switch back to logs tab and open AI Consult export
  const logsTabBtn = h.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'logs');
  await logsTabBtn.dispatch('click');
  await h.flushMicrotasks();
  const exportToggleBtn = h.mockDocument.getElementById('ag-consult-toggle-btn');
  assert.ok(exportToggleBtn, 'AI Consult toggle button must exist');
  await exportToggleBtn.dispatch('click');
  await h.flushMicrotasks();
  const consultTa = h.mockDocument.getElementById('ag-consult-ta');
  assert.ok(consultTa, 'AI Consult textarea must exist');
  const consultHtml = h.mockDocument.body.innerHTML;
  assert.ok(consultHtml.includes('- 최근 보정 실행 이력 (최신순 2건):'), 'AI Consult export must include 2 assist history rows');
  assert.ok(consultHtml.includes('`skipped` (`model_unknown_wait`)') && consultHtml.includes('`applied`'));

  // Reset room -> assist history must clear
  await assistTabBtn.dispatch('click');
  await h.flushMicrotasks();
  const resetBtn = h.mockDocument.getElementById('ag-assist-reset-room');
  assert.ok(resetBtn, 'Room reset button must exist');
  await resetBtn.dispatch('click');
  await h.flushMicrotasks();
  assert.equal(
    h.mockDocument.body.innerHTML.includes('class="ag-assist-history"'),
    false,
    'Assist history for the room must be cleared after room reset'
  );

  await h.triggerUnload();
});

// T148. [v0.7.4] xcustom:::<uuid> 불투명 커스텀 슬롯 ID + 90초 초과 비스트리밍 타임스탬프 1회 바인딩 + hint_history + VM E2E
await asyncTest('T148: v0.7.4 opaque xcustom slot ID, inherited observedModelHint, hint_history switching, >90s timestamp binding, and VM E2E', async () => {
  const xSlotGem = 'xcustom:::64525020-8bf7-4bb0-a18f-abcdef123456';
  const xSlotOther = 'xcustom:::99999999-1111-2222-3333-444444444444';
  const xSlotClaude = 'xcustom:::cccccccc-1111-2222-3333-444444444444';

  // (a) xcustom:::<uuid> + empty observedModelHint on Gemini chatEntry -> must stay chat_history (never model_unknown_wait)
  const storeEmptyHint = {
    mainHistory: [
      { isError: false, isLikelyMain: true, chatKey: 'char1:room148', model: 'gemini-4-carbon', format: 'gemini', observedModelHint: '' },
    ],
  };
  const ctxOpaque = core.resolveAssistModelContext(storeEmptyHint, 'char1:room148', null, { modelHint: xSlotGem, formatHint: '' });
  assert.equal(ctxOpaque.isGemini, true, 'Opaque xcustom slot ID must fall back to chat_history Gemini when observedModelHint is empty');
  assert.equal(ctxOpaque.source, 'chat_history');

  // (b) xcustom:::slot-gem -> unverified xcustom:::slot-other -> must safely wait (runtime_cbs / model_unknown_wait)
  const storeVerifiedGem = {
    mainHistory: [
      { isError: false, isLikelyMain: true, chatKey: 'char1:room148', model: 'gemini-4-carbon', format: 'gemini', observedModelHint: xSlotGem },
    ],
  };
  const ctxNewSlot = core.resolveAssistModelContext(storeVerifiedGem, 'char1:room148', null, { modelHint: xSlotOther, formatHint: '' });
  assert.equal(ctxNewSlot.isGemini, false, 'Switching to a different unverified xcustom slot must NOT assume Gemini');
  assert.equal(ctxNewSlot.source, 'runtime_cbs');
  assert.equal(
    core.evaluateAssistEligibility({ enabled: true, modelScope: 'gemini' }, 'char1:room148', ctxNewSlot).reason,
    'model_unknown_wait'
  );

  // (c) Session has both xcustom:::slot-gem (Gemini) and xcustom:::slot-claude (Anthropic) verified -> instant hint_history switching
  const storeDualSlots = {
    mainHistory: [
      { isError: false, isLikelyMain: true, chatKey: 'char1:room148', model: 'claude-sonnet-5.5', format: 'anthropic', observedModelHint: xSlotClaude },
      { isError: false, isLikelyMain: true, chatKey: 'char1:room148', model: 'gemini-4-carbon', format: 'gemini', observedModelHint: xSlotGem },
    ],
  };
  const ctxBackToGem = core.resolveAssistModelContext(storeDualSlots, 'char1:room148', null, { modelHint: xSlotGem, formatHint: '' });
  assert.equal(ctxBackToGem.isGemini, true, 'Returning to previously verified Gemini xcustom slot must immediately resolve via hint_history');
  assert.equal(ctxBackToGem.source, 'hint_history');

  const storeDualSlotsGemLatest = {
    mainHistory: [
      { isError: false, isLikelyMain: true, chatKey: 'char1:room148', model: 'gemini-4-carbon', format: 'gemini', observedModelHint: xSlotGem },
      { isError: false, isLikelyMain: true, chatKey: 'char1:room148', model: 'claude-sonnet-5.5', format: 'anthropic', observedModelHint: xSlotClaude },
    ],
  };
  const ctxBackToClaude = core.resolveAssistModelContext(storeDualSlotsGemLatest, 'char1:room148', null, { modelHint: xSlotClaude, formatHint: '' });
  assert.equal(ctxBackToClaude.isKnownNonGemini, true, 'Returning to previously verified Claude xcustom slot must immediately resolve as non-Gemini');
  assert.equal(ctxBackToClaude.source, 'hint_history');

  // (d) Latest chatEntry has empty observedModelHint, but earlier same-model entry in same room has '유미-카본' -> inherited
  const storeInherited = {
    mainHistory: [
      { isError: false, isLikelyMain: true, chatKey: 'char1:room148', model: 'gemini-4-carbon', format: 'gemini', observedModelHint: '' },
      { isError: false, isLikelyMain: true, chatKey: 'char1:room148', model: 'gemini-4-carbon', format: 'gemini', observedModelHint: '유미-카본' },
    ],
  };
  const ctxInherited = core.resolveAssistModelContext(storeInherited, 'char1:room148', null, { modelHint: '유미-카본', formatHint: '' });
  assert.equal(ctxInherited.isGemini, true);
  assert.equal(ctxInherited.source, 'chat_history');

  // (e) ingestFetchLogs observedModelHintRec: >90s scan binding + 1-shot consumedSlotId + no retroactive past-log poisoning + no-ts window
  const stTs = core.createSessionStore();
  const baseT = 1765300000000;
  const gemUrl = 'https://proxy.example/v1beta/models/gemini-4-carbon:generateContent';
  const makeGemBody = (msg) =>
    JSON.stringify({
      systemInstruction: { parts: [{ text: 'System prompt stable.' }] },
      contents: [{ role: 'user', parts: [{ text: msg }] }],
    });
  const gemResp = JSON.stringify({
    usageMetadata: { promptTokenCount: 5000, cachedContentTokenCount: 0, candidatesTokenCount: 100 },
  });
  const rec1 = { modelHint: xSlotGem, ts: baseT, consumedSlotId: '' };
  // Prime session (not initial cold backfill), then test past log (T - 30s) + current log (T + 2s) + extra log (T + 4s)
  stTs.hasInitialBackfill = true;
  core.ingestFetchLogs(
    stTs,
    [
      { url: gemUrl, status: 200, timestamp: baseT + 4000, body: makeGemBody('Turn 3 extra'), response: gemResp },
      { url: gemUrl, status: 200, timestamp: baseT + 2000, body: makeGemBody('Turn 2 main'), response: gemResp },
      { url: gemUrl, status: 200, timestamp: baseT - 30000, body: makeGemBody('Turn 1 past'), response: gemResp },
    ],
    'char1:roomTs',
    { observedModelHint: '', observedModelHintRec: rec1, nowMs: baseT + 150000 }
  );
  // mainHistory is newest-first: [Turn 3 extra, Turn 2 main, Turn 1 past]
  assert.equal(stTs.mainHistory.length, 3);
  assert.equal(stTs.mainHistory[2].observedModelHint, '', 'Past log (T - 30s) must NOT receive retroactive observedModelHint');
  assert.equal(stTs.mainHistory[1].observedModelHint, xSlotGem, 'Log at T + 2s scanned at T + 150s (>90s) must bind observedModelHint');
  assert.equal(stTs.mainHistory[0].observedModelHint, '', 'Consumed observedModelHintRec must NOT bind a second log');
  assert.ok(Boolean(rec1.consumedSlotId), 'rec1.consumedSlotId must be marked consumed');

  // No-timestamp host: within 10m (3m) binds, >10m (11.6m) blocks
  const stNoTs = core.createSessionStore();
  const recNoTsOk = { modelHint: xSlotGem, ts: baseT, consumedSlotId: '' };
  core.ingestFetchLogs(
    stNoTs,
    [{ url: gemUrl, status: 200, timestamp: null, body: makeGemBody('No-ts 3m'), response: gemResp }],
    'char1:roomNoTs',
    { observedModelHint: '', observedModelHintRec: recNoTsOk, nowMs: baseT + 180000 }
  );
  assert.equal(stNoTs.mainHistory[0].observedModelHint, xSlotGem, 'No-ts log within 10m (3m) must bind');
  const recNoTsOld = { modelHint: xSlotGem, ts: baseT, consumedSlotId: '' };
  core.ingestFetchLogs(
    stNoTs,
    [{ url: gemUrl, status: 200, timestamp: null, body: makeGemBody('No-ts 12m'), response: gemResp }],
    'char1:roomNoTs',
    { observedModelHint: '', observedModelHintRec: recNoTsOld, nowMs: baseT + 700000 }
  );
  assert.equal(stNoTs.mainHistory[0].observedModelHint, '', 'No-ts log beyond 10m must NOT bind');

  // (f) VM Runtime E2E: xcustom:::<uuid> + >120s delayed non-streaming responses stay applied across turns (0 flip-flop)
  const origDateNow = Date.now;
  let fakeNow = 1765310000000;
  Date.now = () => fakeNow;
  let h148 = null;
  try {
    h148 = createMockRuntimeHarness({
      chatObj: {
        id: 'room148-e2e',
        note: '',
        message: [
          { role: 'char', chatId: 'm0', data: 'Intro.' },
          { role: 'user', chatId: 'm1', data: 'Hi.' },
          { role: 'char', chatId: 'm2', data: 'Hello.' },
        ],
      },
      cbsVars: {
        user: '주인님',
        model: xSlotGem,
        'metadata::modelname': '',
        'metadata::modelformat': '',
        maxcontext: '128000',
      },
      fetchLogs: [],
      initialPluginStorage: {
        anchan_cache_guard_assist_v1: JSON.stringify({
          version: 1,
          config: {
            enabled: true,
            modelScope: 'gemini',
            modules: { lorebookAnchor: true, tailRelocation: true, quantizedWindow: true, systemFreeze: false, promoteStaticToSystem: false },
          },
          chats: {},
        }),
      },
    });
    await h148.bootSettle();

    const giantLore = '# Setting Nymph\n' + 'Immutable world history sentence. '.repeat(300);
    const makeTurnMsgs = (uText) => [
      { role: 'system', content: 'Base policy.' },
      { role: 'user', content: '# Overall\n' + 'Stable char profile. '.repeat(120) },
      { role: 'assistant', content: 'Intro.' },
      { role: 'user', removable: true, memo: 'm1', content: 'Hi.' },
      { role: 'assistant', removable: true, memo: 'm2', content: 'Hello.' },
      { role: 'system', content: giantLore },
      { role: 'user', removable: true, memo: 'm3', content: uText },
    ];

    // Turn 1: cold start -> skipped(model_unknown_wait)
    const t1Start = fakeNow;
    const out1 = await h148.runBeforeRequest(makeTurnMsgs('Turn 1 input'));
    assert.equal(out1.length, 7, 'Turn 1 cold start must skip');
    // Non-streaming response finishes 125 seconds later (> 90s old cutoff!)
    fakeNow = t1Start + 125000;
    h148.setFetchLogs([
      {
        url: gemUrl,
        status: 200,
        timestamp: t1Start + 1000,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: 'Base policy.' }] },
          contents: [
            { role: 'user', parts: [{ text: '# Overall\n' + 'Stable char profile. '.repeat(120) }] },
            { role: 'model', parts: [{ text: 'Intro.' }] },
            { role: 'user', parts: [{ text: 'Hi.' }] },
            { role: 'model', parts: [{ text: 'Hello.' }] },
            { role: 'user', parts: [{ text: 'Turn 1 input' }] },
          ],
        }),
        response: gemResp,
      },
    ]);
    await h148.triggerScanViaOutputHook();
    await h148.advanceTime(600);

    // Turn 2: must immediately apply (static anchor promoted or tail relocated)
    const t2Start = fakeNow + 5000;
    fakeNow = t2Start;
    const out2 = await h148.runBeforeRequest(makeTurnMsgs('Turn 2 input'));
    const hasAssist2 = out2.some((m) => typeof m.memo === 'string' && (m.memo.includes('static_anchor') || m.memo === 'anchan_assist_tail'));
    assert.equal(hasAssist2, true, 'Turn 2 must apply cache assist after >120s Turn 1');

    // Turn 2 response finishes 180 seconds later (> 90s!)
    fakeNow = t2Start + 180000;
    h148.setFetchLogs([
      {
        url: gemUrl,
        status: 200,
        timestamp: t2Start + 1000,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: 'Base policy.' }] },
          contents: [
            { role: 'user', parts: [{ text: '# Overall\n' + 'Stable char profile. '.repeat(120) }] },
            { role: 'model', parts: [{ text: 'Intro.' }] },
            { role: 'user', parts: [{ text: 'Hi.' }] },
            { role: 'model', parts: [{ text: 'Hello.' }] },
            { role: 'user', parts: [{ text: 'Turn 2 input' }] },
          ],
        }),
        response: gemResp,
      },
    ]);
    await h148.triggerScanViaOutputHook();
    await h148.advanceTime(600);

    // Turn 3: MUST remain applied (no flip-flop back to skipped!)
    fakeNow += 5000;
    const out3 = await h148.runBeforeRequest(makeTurnMsgs('Turn 3 input'));
    const hasAssist3 = out3.some((m) => typeof m.memo === 'string' && (m.memo.includes('static_anchor') || m.memo === 'anchan_assist_tail'));
    assert.equal(hasAssist3, true, 'Turn 3 must remain applied after >180s Turn 2 (0 flip-flop)');
  } finally {
    Date.now = origDateNow;
    if (h148) await h148.triggerUnload();
  }
});

// T149. [v0.7.4] AC2 백그라운드 보조 모델(gemini-4-hydrogen, 2->4->6 세그먼트) 멀티턴 플러그인 격리 & 비-Gemini 보조 호출 observedModelHint 오염 차단
test('T149: Tier 5 isolates AC2-style multi-turn background aux model (2->4->6 segs) into plugin lane without polluting mainHistory or observedModelHint', () => {
  const store = core.createSessionStore();
  const xSlotGem = 'xcustom:::64525020-8bf7-4bb0-a18f-abcdef123456';
  const t0 = 1765320000000;
  const carbonUrl = 'https://proxy.example/v1beta/models/gemini-4-carbon:generateContent';
  const hydroUrl = 'https://proxy.example/v1beta/models/gemini-4-hydrogen:generateContent';
  const claudeUrl = 'https://proxy.example/v1/messages';

  const mainCarbonBody = JSON.stringify({
    systemInstruction: { parts: [{ text: '<policy>Main RP Safety Policy</policy>' }] },
    contents: [
      { role: 'user', parts: [{ text: '# Overall\nMain character setting and lore.' }] },
      { role: 'model', parts: [{ text: '## Response\nTurn 1 reply.' }] },
      { role: 'user', parts: [{ text: 'Turn 2 user input.' }] },
      { role: 'model', parts: [{ text: '## Response\nTurn 2 reply.' }] },
      { role: 'user', parts: [{ text: 'Turn 3 user input.' }] },
    ],
  });
  const carbonResp = JSON.stringify({
    usageMetadata: { promptTokenCount: 96582, cachedContentTokenCount: 0, candidatesTokenCount: 959, thoughtsTokenCount: 2276 },
  });

  const ac2Sys = 'You are an archive reviewer evaluating recent story events with structured criteria.';
  const ac2User1 = 'Evaluate episode arc #12 and inspect candidate memories from the archive log.';
  const ac2Turn1Body = JSON.stringify({
    systemInstruction: { parts: [{ text: ac2Sys }] },
    contents: [{ role: 'user', parts: [{ text: ac2User1 }] }],
  });
  const ac2Turn2Body = JSON.stringify({
    systemInstruction: { parts: [{ text: ac2Sys }] },
    contents: [
      { role: 'user', parts: [{ text: ac2User1 }] },
      { role: 'model', parts: [{ text: 'Draft review step 1.' }] },
      { role: 'user', parts: [{ text: 'Proceed to step 2 verification.' }] },
    ],
  });
  const ac2Turn3Body = JSON.stringify({
    systemInstruction: { parts: [{ text: ac2Sys }] },
    contents: [
      { role: 'user', parts: [{ text: ac2User1 }] },
      { role: 'model', parts: [{ text: 'Draft review step 1.' }] },
      { role: 'user', parts: [{ text: 'Proceed to step 2 verification.' }] },
      { role: 'model', parts: [{ text: 'Draft review step 2.' }] },
      { role: 'user', parts: [{ text: 'Finalize review output.' }] },
    ],
  });
  const ac2Resp1 = JSON.stringify({
    usageMetadata: { promptTokenCount: 43182, cachedContentTokenCount: 0, candidatesTokenCount: 392, thoughtsTokenCount: 1115 },
  });
  const ac2Resp2 = JSON.stringify({
    usageMetadata: { promptTokenCount: 43537, cachedContentTokenCount: 41133, candidatesTokenCount: 325, thoughtsTokenCount: 618 },
  });
  const ac2Resp3 = JSON.stringify({
    usageMetadata: { promptTokenCount: 43887, cachedContentTokenCount: 41488, candidatesTokenCount: 129, thoughtsTokenCount: 475 },
  });

  const hintRec = { modelHint: xSlotGem, ts: t0 - 1000, consumedSlotId: '' };
  store.hasInitialBackfill = true;

  // Ingest main + AC2 3-turn sequence (newest-first rawLogs as returned by Risu.getFetchLogs)
  core.ingestFetchLogs(
    store,
    [
      { url: hydroUrl, status: 200, timestamp: t0 + 214000, body: ac2Turn3Body, response: ac2Resp3 },
      { url: hydroUrl, status: 200, timestamp: t0 + 167000, body: ac2Turn2Body, response: ac2Resp2 },
      { url: hydroUrl, status: 200, timestamp: t0 + 117000, body: ac2Turn1Body, response: ac2Resp1 },
      { url: carbonUrl, status: 200, timestamp: t0, body: mainCarbonBody, response: carbonResp },
    ],
    'char1:room149',
    { observedModelHint: '', observedModelHintRec: hintRec, assistReplacerActive: true, nowMs: t0 + 220000 }
  );

  // 1) Main history must contain ONLY the 1 gemini-4-carbon turn (0 AC2 pollution!)
  assert.equal(store.mainHistory.length, 1, 'AC2 3-turn aux calls must NOT enter mainHistory');
  assert.equal(store.mainHistory[0].model, 'gemini-4-carbon');
  assert.equal(store.mainHistory[0].observedModelHint, xSlotGem);
  assert.ok(Boolean(hintRec.consumedSlotId), 'Main turn must consume hintRec');

  // 2) All 3 AC2 turns must land in 1 plugin lane with 94.5% cache hit preserved
  assert.equal(store.pluginLanes.size, 1, 'All 3 AC2 turns must group into a single plugin lane');
  const pLane = [...store.pluginLanes.values()][0];
  assert.equal(pLane.history.length, 3, 'Plugin lane must contain all 3 AC2 turns');
  assert.equal(pLane.history[2].auxReason, 'post_main_aux_model');
  assert.equal(pLane.history[1].auxReason, 'plugin_lane_continuation');
  assert.equal(pLane.history[0].auxReason, 'plugin_lane_continuation');
  assert.ok(pLane.history[0].usage.hitPct > 90, `AC2 plugin lane latest hit rate must exceed 90%, got ${pLane.history[0].usage.hitPct}`);

  // 3) Even if a non-Gemini background aux call (claude-haiku) arrives in the same window, it is isolated AND cannot poison xSlotGem
  const claudeAuxBody = JSON.stringify({
    model: 'claude-3-5-haiku-20241022',
    system: 'Side emotion classifier prompt.',
    messages: [{ role: 'user', content: 'Classify scene mood.' }],
  });
  const claudeResp = JSON.stringify({
    model: 'claude-3-5-haiku-20241022',
    usage: { input_tokens: 500, output_tokens: 20 },
  });
  core.ingestFetchLogs(
    store,
    [{ url: claudeUrl, status: 200, timestamp: t0 + 230000, body: claudeAuxBody, response: claudeResp }],
    'char1:room149',
    { observedModelHint: '', observedModelHintRec: hintRec, assistReplacerActive: true, nowMs: t0 + 235000 }
  );
  assert.equal(store.mainHistory.length, 1, 'Claude background aux call must NOT enter mainHistory');

  // 4) Next main turn with xSlotGem still resolves cleanly as chat_history: gemini-4-carbon / known_gemini!
  const nextCtx = core.resolveAssistModelContext(store, 'char1:room149', null, { modelHint: xSlotGem, formatHint: '' });
  assert.equal(nextCtx.isGemini, true);
  assert.equal(nextCtx.confidence, 'known_gemini');
  assert.equal(nextCtx.source, 'chat_history');
  assert.equal(nextCtx.model, 'gemini-4-carbon');
});

// T150. [v0.7.4] AC2 AD (<AD_IDENTITY>) 멀티턴 격리 + 미등록 멀티턴 보조 OOC 챗(8->10 세그먼트) 새로고침 후 격리 + model RP 본문 스니펫 프라이버시 차단
test('T150: v0.7.4 isolates <AD_IDENTITY> and unknown multi-turn aux OOC chats even after reload/mid-system drift, and blocks model RP prose snippets', () => {
  const hydroUrl = 'https://proxy.example/v1beta/models/gemini-4-hydrogen:generateContent';
  const carbonUrl = 'https://proxy.example/v1beta/models/gemini-4-carbon:generateContent';
  const t0 = 1765330000000;

  // (1) <AD_IDENTITY version="1"> with 8->10->12 segments and mid-system <RP_REFERENCE> JSON key reorder -> AC2 AD plugin lane, 0 mainHistory pollution
  const storeAd = core.createSessionStore();
  storeAd.hasInitialBackfill = true;
  const adSysPrefix =
    '<AD_IDENTITY version="1">\nYou are the Assistant Director (AD) OOC companion.\n' +
    Array.from({ length: 18 }, (_, i) => `Director guideline rule #${i + 1}: maintain strict out-of-character continuity and pacing analysis.`).join('\n');
  const adSysA = `${adSysPrefix}\n{"omitted_count":0,"anchor":{"hash":"2435476449","len":858,"role":"user"}} <RP_REFERENCE note="Recent footage">`;
  const adSysB = `${adSysPrefix}\n{"omitted_count":0,"anchor":{"len":858,"role":"user","hash":"2435476449"}} <RP_REFERENCE note="Recent footage">`;
  const makeAdContents = (pairs) => {
    const arr = [];
    for (let i = 1; i <= pairs; i++) {
      arr.push({ role: 'user', parts: [{ text: `AD OOC question ${i}` }] });
      if (i < pairs) arr.push({ role: 'model', parts: [{ text: `AD OOC answer ${i}` }] });
    }
    return arr;
  };
  const adRespCold = JSON.stringify({ usageMetadata: { promptTokenCount: 42444, cachedContentTokenCount: 0, candidatesTokenCount: 411 } });
  const adRespHit = JSON.stringify({ usageMetadata: { promptTokenCount: 43073, cachedContentTokenCount: 40782, candidatesTokenCount: 359 } });
  core.ingestFetchLogs(
    storeAd,
    [
      { url: hydroUrl, status: 200, timestamp: t0 + 180000, body: JSON.stringify({ systemInstruction: { parts: [{ text: adSysB }] }, contents: makeAdContents(6) }), response: adRespHit },
      { url: hydroUrl, status: 200, timestamp: t0 + 120000, body: JSON.stringify({ systemInstruction: { parts: [{ text: adSysB }] }, contents: makeAdContents(5) }), response: adRespCold },
      { url: hydroUrl, status: 200, timestamp: t0 + 60000, body: JSON.stringify({ systemInstruction: { parts: [{ text: adSysA }] }, contents: makeAdContents(4) }), response: adRespCold },
    ],
    'char1:room150-ad'
  );
  assert.equal(storeAd.mainHistory.length, 0, '<AD_IDENTITY> multi-turn OOC chat must NEVER enter mainHistory');
  assert.equal(storeAd.pluginLanes.size, 1, '<AD_IDENTITY> turns must group into a single AC2 AD plugin lane');
  const adLane = [...storeAd.pluginLanes.values()][0];
  assert.equal(adLane.familySlug, 'ac2_ad');
  assert.equal(adLane.history.length, 3);

  // (2) Unknown custom multi-turn aux OOC chat (already 8 segments / assistantTurns=3 after reload) + mid-system drift on Turn 2 (10 segments)
  const storeOoc = core.createSessionStore();
  storeOoc.hasInitialBackfill = true;
  const mainBody = JSON.stringify({
    systemInstruction: { parts: [{ text: '<policy>Main RP Safety Policy</policy>' }] },
    contents: [
      { role: 'user', parts: [{ text: '# Overall\nMain character lore.' }] },
      { role: 'model', parts: [{ text: '## Response\nMain turn 1.' }] },
      { role: 'user', parts: [{ text: 'Main user 2.' }] },
      { role: 'model', parts: [{ text: '## Response\nMain turn 2.' }] },
      { role: 'user', parts: [{ text: 'Main user 3.' }] },
    ],
  });
  const oocHeader = 'CUSTOM_SIDE_OOC_COMPANION_V2: Private director chat mode for discussing plot pacing and character arcs without affecting main RP state. ' + 'Static guideline line. '.repeat(20);
  const oocSys1 = `${oocHeader}\n<DYNAMIC_REF ts="1">{"a":1,"b":2}</DYNAMIC_REF>`;
  const oocSys2 = `${oocHeader}\n<DYNAMIC_REF ts="2">{"b":2,"a":1}</DYNAMIC_REF>`;
  const hintRec = { modelHint: 'xcustom:::64525020-8bf7-4bb0-a18f-abcdef123456', ts: t0 - 1000, consumedSlotId: '' };
  core.ingestFetchLogs(
    storeOoc,
    [
      { url: hydroUrl, status: 200, timestamp: t0 + 185000, body: JSON.stringify({ systemInstruction: { parts: [{ text: oocSys2 }] }, contents: makeAdContents(5) }), response: adRespHit },
      { url: hydroUrl, status: 200, timestamp: t0 + 115000, body: JSON.stringify({ systemInstruction: { parts: [{ text: oocSys1 }] }, contents: makeAdContents(4) }), response: adRespCold },
      { url: carbonUrl, status: 200, timestamp: t0, body: mainBody, response: JSON.stringify({ usageMetadata: { promptTokenCount: 99922, cachedContentTokenCount: 96949, candidatesTokenCount: 968 } }) },
    ],
    'char1:room150-ooc',
    { observedModelHint: '', observedModelHintRec: hintRec, assistReplacerActive: true, nowMs: t0 + 190000 }
  );
  assert.equal(storeOoc.mainHistory.length, 1, 'Unknown already-multi-turn aux OOC chat must NOT pollute mainHistory');
  assert.equal(storeOoc.pluginLanes.size, 1, 'Unknown multi-turn aux OOC chat turns must group into 1 plugin lane despite mid-system drift');
  const oocLane = [...storeOoc.pluginLanes.values()][0];
  assert.equal(oocLane.history.length, 2);
  assert.equal(oocLane.history[1].auxReason, 'post_main_aux_model');
  assert.equal(oocLane.history[0].auxReason, 'plugin_lane_continuation');

  // (3) Privacy: model/assistant RP prose starting with markdown headings (## Response / ### Chapter 50) MUST be blocked!
  assert.equal(core.isSafeStructuralSnippet('## Response\n### Chapter 50: SECRET_NSFW_NARRATIVE_BODY', 'model'), false);
  assert.equal(core.isSafeStructuralSnippet('### Arbitrary Prose Heading\nSECRET_MODEL_LINE', 'model'), false);
  assert.equal(core.isSafeStructuralSnippet('--- scene break ---\nSECRET_MODEL_LINE', 'assistant'), false);
  assert.equal(core.isSafeStructuralSnippet('## Response\nSECRET_USER_RP', 'user'), false);
  assert.equal(core.isSafeStructuralSnippet('# Additional Information for Char\nRule', 'user'), true);
  assert.equal(core.isSafeStructuralSnippet('system: # Setting Char\nRule', 'model'), true);

  const cfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: true, ttlMode: 'auto' };
  const modelLeakEntry = {
    id: 'm150',
    ts: t0,
    chatKey: 'char1:room150-priv',
    urlHost: 'proxy.example',
    status: 200,
    isError: false,
    isReroll: false,
    format: 'gemini',
    model: 'gemini-4-carbon',
    streamRequested: false,
    cacheControlCount: 0,
    segmentCount: 104,
    totalChars: 213849,
    estTokens: 99799,
    laneKind: 'main',
    isLikelyMain: true,
    usage: { found: true, promptTokens: 99922, cachedTokens: 96949, uncachedTokens: 2973, cacheCreationTokens: 0, outputTokens: 968, thoughtTokens: 917, hitPct: 97.0, providerType: 'gemini' },
    diff: {
      comparable: true,
      prefixMatchPct: 99.8,
      samePrefixChars: 211960,
      prevTotalChars: 212370,
      currTotalChars: 213849,
      causeCode: 'depth_shifted',
      causeLabel: '소형 후위 블록이 #101 → #103 위치로 정상 이동 (앞단 99.8% 캐시 유지)',
      firstDiff: {
        segIndex: 100,
        role: 'model',
        label: 'model #100',
        charOffset: 0,
        shiftTo: 102,
        prevSnippet: 'Plain previous dialogue',
        currSnippet: '## Response ### Chapter 50: SECRET_NSFW_NARRATIVE_BODY_NEVER_LEAK',
      },
      segmentMap: [],
    },
  };
  const stPriv = core.evaluateGuardStatus([modelLeakEntry], cfg, 'char1:room150-priv');
  const mdPriv = core.buildAiConsultExport([modelLeakEntry], stPriv, cfg, 'char1:room150-priv', null, { scope: 'main' });
  assert.equal(mdPriv.includes('SECRET_NSFW_NARRATIVE_BODY_NEVER_LEAK'), false, 'Model RP prose with ## Response heading must NEVER leak in AI Consult export');
  assert.ok(mdPriv.includes('*(일반 대화 본문 보호를 위해 스니펫 생략)*'), 'Redacted model snippet must emit privacy placeholder');
});

// T151. [v0.7.5] 1차 화이트리스트(beforeRequest 경량 지문) + consumedSlotId(지연 429/500·ignored_model 복구) + hasClockSkew 과거 1건 오인 차단
test('T151: v0.7.5 beforeRequest emitSig whitelist blocks concurrent aux hijack, restores consumedSlotId on delayed 429/ignored_model, and blocks past-log clock-skew misbind', () => {
  const carbonUrl = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent';
  const claudeUrl = 'https://api.anthropic.com/v1/messages';
  const t0 = 1765400000000;
  const xSlotGem = 'xcustom:::11111111-2222-3333-4444-555555555555';

  const finalMsgs = [
    { role: 'system', content: 'You are the main medieval fantasy narrator following strict continuity rules.' },
    { role: 'user', content: 'We enter the moonlit stone courtyard beyond the iron gate.' },
    { role: 'assistant', content: 'The lantern flickers as rain streaks down the weathered marble arch.' },
    { role: 'user', content: 'I check the brass compass inside my leather cloak pocket.' },
  ];
  const emitSig = core.buildBeforeRequestMainFingerprint(finalMsgs);
  assert.ok(emitSig && emitSig.usableChatBuckets >= 2);
  // Zero raw RP prose stored inside emitSig
  const serializedSig = JSON.stringify(emitSig, (_k, v) => (v instanceof Set ? [...v] : v));
  assert.equal(serializedSig.includes('brass compass'), false, 'emitSig must store only hashes, never raw RP text');
  assert.equal(serializedSig.includes('weathered marble'), false, 'emitSig must store only hashes, never raw RP text');

  // (a) Concurrent unknown aux OOC call (same timestamp, SAME model!) arrives BEFORE real main response -> isolated & CANNOT steal consumedSlotId
  const store1 = core.createSessionStore();
  store1.hasInitialBackfill = true;
  const hintRec1 = { modelHint: xSlotGem, ts: t0, consumedSlotId: '', emitSig };

  const auxSameModelBody = JSON.stringify({
    systemInstruction: { parts: [{ text: 'Background story pacing evaluator inspecting metadata metrics.' }] },
    contents: [
      { role: 'user', parts: [{ text: 'Assess tension curve for episode 9.' }] },
      { role: 'model', parts: [{ text: 'Tension score is 7 out of 10.' }] },
      { role: 'user', parts: [{ text: 'Recommend pacing adjustments for next beat.' }] },
    ],
  });
  const realMainBody = JSON.stringify({
    systemInstruction: { parts: [{ text: 'You are the main medieval fantasy narrator following strict continuity rules.' }] },
    contents: [
      { role: 'user', parts: [{ text: 'We enter the moonlit stone courtyard beyond the iron gate.' }] },
      { role: 'model', parts: [{ text: 'The lantern flickers as rain streaks down the weathered marble arch.' }] },
      { role: 'user', parts: [{ text: 'I check the brass compass inside my leather cloak pocket.' }] },
    ],
  });
  const okResp = JSON.stringify({
    usageMetadata: { promptTokenCount: 12000, cachedContentTokenCount: 10000, candidatesTokenCount: 250 },
  });

  // Aux arrives first at T+1s
  core.ingestFetchLogs(
    store1,
    [{ url: carbonUrl, status: 200, timestamp: t0 + 1000, body: auxSameModelBody, response: okResp }],
    'char1:room151',
    { observedModelHintRec: hintRec1, assistReplacerActive: true, nowMs: t0 + 2000 }
  );
  assert.equal(store1.mainHistory.length, 0, 'Same-model unknown OOC aux call with emitSig mismatch must NOT enter mainHistory');
  assert.equal(store1.pluginLanes.size, 1, 'Rejected aux call must route to plugin lane');
  assert.equal([...store1.pluginLanes.values()][0].history[0].auxReason, 'before_request_mismatch');
  assert.equal(hintRec1.consumedSlotId, '', 'Rejected aux call must NEVER consume hintRec.consumedSlotId');

  // Real main finishes 120s later -> matches emitSig and consumes hintRec cleanly!
  core.ingestFetchLogs(
    store1,
    [
      { url: carbonUrl, status: 200, timestamp: t0 + 2000, body: realMainBody, response: okResp },
      { url: carbonUrl, status: 200, timestamp: t0 + 1000, body: auxSameModelBody, response: okResp },
    ],
    'char1:room151',
    { observedModelHintRec: hintRec1, assistReplacerActive: true, nowMs: t0 + 122000 }
  );
  assert.equal(store1.mainHistory.length, 1);
  assert.equal(store1.mainHistory[0].observedModelHint, xSlotGem, 'Real main turn must receive observedModelHint after aux was rejected');
  assert.ok(Boolean(hintRec1.consumedSlotId));

  // (b) Delayed HTTP 429 error releases consumedSlotId so subsequent retry binds cleanly!
  const store429 = core.createSessionStore();
  store429.hasInitialBackfill = true;
  const hintRec429 = { modelHint: xSlotGem, ts: t0, consumedSlotId: '', emitSig };
  // Wave 1: streaming pending -> provisionally consumes hintRec
  core.ingestFetchLogs(
    store429,
    [{ url: carbonUrl, status: null, timestamp: t0 + 500, body: realMainBody, response: 'Streaming' }],
    'char1:room429',
    { observedModelHintRec: hintRec429, assistReplacerActive: true, nowMs: t0 + 1000 }
  );
  assert.ok(Boolean(hintRec429.consumedSlotId), 'Pending main log consumes slot provisionally');
  // Wave 2: same slot turns into HTTP 429 -> MUST release consumedSlotId and clear observedModelHint!
  core.ingestFetchLogs(
    store429,
    [{ url: carbonUrl, status: 429, timestamp: t0 + 500, body: realMainBody, response: '{"error":{"message":"rate limit"}}' }],
    'char1:room429',
    { observedModelHintRec: hintRec429, assistReplacerActive: true, nowMs: t0 + 4000 }
  );
  assert.equal(hintRec429.consumedSlotId, '', 'Delayed HTTP 429 error MUST release consumedSlotId');
  assert.equal(store429.mainHistory[0].observedModelHint, '', 'Errored entry must clear observedModelHint');
  // Wave 3: retry succeeds -> binds released hintRec!
  const retryBody = JSON.stringify({
    systemInstruction: { parts: [{ text: 'You are the main medieval fantasy narrator following strict continuity rules.' }] },
    contents: [
      { role: 'user', parts: [{ text: 'We enter the moonlit stone courtyard beyond the iron gate.' }] },
      { role: 'model', parts: [{ text: 'The lantern flickers as rain streaks down the weathered marble arch.' }] },
      { role: 'user', parts: [{ text: 'I check the brass compass inside my leather cloak pocket. ' }] },
    ],
  });
  core.ingestFetchLogs(
    store429,
    [
      { url: carbonUrl, status: 200, timestamp: t0 + 6000, body: retryBody, response: okResp },
      { url: carbonUrl, status: 429, timestamp: t0 + 500, body: realMainBody, response: '{"error":{"message":"rate limit"}}' },
    ],
    'char1:room429',
    { observedModelHintRec: hintRec429, assistReplacerActive: true, nowMs: t0 + 8000 }
  );
  assert.equal(store429.mainHistory[0].observedModelHint, xSlotGem, 'Retry after delayed 429 must bind released hintRec');
  assert.ok(Boolean(hintRec429.consumedSlotId));

  // (c) Delayed ignored_model demotion releases consumedSlotId!
  const storeIgn = core.createSessionStore();
  storeIgn.hasInitialBackfill = true;
  const hintRecIgn = { modelHint: xSlotGem, ts: t0, consumedSlotId: '' };
  const unknownProxyBody = JSON.stringify({
    messages: [{ role: 'user', content: 'Delayed ignored model proxy payload with no initial model field.' }],
  });
  core.ingestFetchLogs(
    storeIgn,
    [{ url: 'https://proxy.example/relay', status: null, timestamp: t0 + 500, body: unknownProxyBody, response: 'Streaming' }],
    'char1:roomIgn',
    { ignoredModels: ['claude-3-5-haiku-20241022'], observedModelHintRec: hintRecIgn, nowMs: t0 + 1000 }
  );
  assert.ok(Boolean(hintRecIgn.consumedSlotId));
  core.ingestFetchLogs(
    storeIgn,
    [
      {
        url: 'https://proxy.example/relay',
        status: 200,
        timestamp: t0 + 500,
        body: unknownProxyBody,
        response: JSON.stringify({ model: 'claude-3-5-haiku-20241022', usage: { input_tokens: 300, output_tokens: 40 } }),
      },
    ],
    'char1:roomIgn',
    { ignoredModels: ['claude-3-5-haiku-20241022'], observedModelHintRec: hintRecIgn, nowMs: t0 + 3000 }
  );
  assert.equal(storeIgn.mainHistory.length, 0, 'Demoted ignored_model entry must leave mainHistory');
  assert.equal(hintRecIgn.consumedSlotId, '', 'Delayed ignored_model demotion MUST release consumedSlotId');
  assert.equal(storeIgn.ignoredAuxHistory[0].observedModelHint, '', 'Demoted entry must clear observedModelHint');

  // (d) Past-log 1-item >1h ago must NOT be misclassified as clock skew & must NOT consume hintRec or be falsely demoted!
  const storePast = core.createSessionStore();
  storePast.hasInitialBackfill = true;
  const hintRecPastNoSig = { modelHint: xSlotGem, ts: t0, consumedSlotId: '' };
  const pastMainBody = JSON.stringify({
    systemInstruction: { parts: [{ text: 'Older session narrator prompt from two hours ago.' }] },
    contents: [{ role: 'user', parts: [{ text: 'Previous scene two hours ago before break.' }] }],
  });
  core.ingestFetchLogs(
    storePast,
    [{ url: carbonUrl, status: 200, timestamp: t0 - 7200000, body: pastMainBody, response: okResp }],
    'char1:roomPast',
    { observedModelHintRec: hintRecPastNoSig, nowMs: t0 + 1000 }
  );
  assert.equal(storePast.mainHistory.length, 1, 'Past 2h-old main log must stay in mainHistory (not falsely demoted)');
  assert.equal(storePast.mainHistory[0].observedModelHint, '', 'Past 2h-old log must NOT hijack hintRec via clock-skew fallback');
  assert.equal(hintRecPastNoSig.consumedSlotId, '', 'hintRec must stay unconsumed for the real upcoming log');

  // Same past-log check WITH emitSig present: still neither consumed nor falsely demoted!
  const storePastSig = core.createSessionStore();
  storePastSig.hasInitialBackfill = true;
  const hintRecPastSig = { modelHint: xSlotGem, ts: t0, consumedSlotId: '', emitSig };
  core.ingestFetchLogs(
    storePastSig,
    [{ url: carbonUrl, status: 200, timestamp: t0 - 7200000, body: pastMainBody, response: okResp }],
    'char1:roomPastSig',
    { observedModelHintRec: hintRecPastSig, assistReplacerActive: true, nowMs: t0 + 1000 }
  );
  assert.equal(storePastSig.mainHistory.length, 1, '2h-old past main log with emitSig must NOT be falsely demoted to plugin');
  assert.equal(hintRecPastSig.consumedSlotId, '', '2h-old past log with emitSig mismatch must NOT consume hintRec');

  // Genuine past-direction clock skew WITH matching emitSig (e.g., UTC vs KST -9h host) DOES consume!
  const storeSkewMatch = core.createSessionStore();
  storeSkewMatch.hasInitialBackfill = true;
  const hintRecSkew = { modelHint: xSlotGem, ts: t0, consumedSlotId: '', emitSig };
  core.ingestFetchLogs(
    storeSkewMatch,
    [{ url: carbonUrl, status: 200, timestamp: t0 - 9 * 3600000, body: realMainBody, response: okResp }],
    'char1:roomSkew',
    { observedModelHintRec: hintRecSkew, assistReplacerActive: true, nowMs: t0 + 2000 }
  );
  assert.equal(storeSkewMatch.mainHistory[0].observedModelHint, xSlotGem, 'True clock-skewed main log matching emitSig must bind hintRec');
  assert.ok(Boolean(hintRecSkew.consumedSlotId));

  // Real model switch (Gemini -> Claude) with new beforeRequest emitSig stays Main (0 false positives)
  const storeSwitch = core.createSessionStore();
  storeSwitch.hasInitialBackfill = true;
  const claudeMainBody = JSON.stringify({
    model: 'claude-sonnet-5.5',
    system: 'You are the main medieval fantasy narrator following strict continuity rules.',
    messages: [
      { role: 'user', content: 'We enter the moonlit stone courtyard beyond the iron gate.' },
      { role: 'assistant', content: 'The lantern flickers as rain streaks down the weathered marble arch.' },
      { role: 'user', content: 'I check the brass compass inside my leather cloak pocket.' },
    ],
  });
  core.ingestFetchLogs(
    storeSwitch,
    [{ url: carbonUrl, status: 200, timestamp: t0 - 30000, body: realMainBody, response: okResp }],
    'char1:roomSwitch',
    { nowMs: t0 - 20000 }
  );
  const hintRecClaude = { modelHint: 'claude-sonnet-5.5', ts: t0, consumedSlotId: '', emitSig };
  core.ingestFetchLogs(
    storeSwitch,
    [
      {
        url: claudeUrl,
        status: 200,
        timestamp: t0 + 1000,
        body: claudeMainBody,
        response: JSON.stringify({ model: 'claude-sonnet-5.5', usage: { input_tokens: 8000, output_tokens: 200 } }),
      },
    ],
    'char1:roomSwitch',
    { observedModelHintRec: hintRecClaude, assistReplacerActive: true, nowMs: t0 + 2000 }
  );
  assert.equal(storeSwitch.mainHistory.length, 2, 'Genuine Main model switch matching emitSig must stay Main');
  assert.equal(storeSwitch.pluginLanes.size, 0);
});

// T152. [v0.7.5] 2차 화이트리스트(보정 OFF 순수 감시 chatObj.message 대조): 미등록 멀티턴 OOC 자동 격리 + Squash/프리셋전면교체/진짜모델전환 오탐 0% + VM E2E
await asyncTest('T152: v0.7.5 assist-OFF chatObj.message whitelist isolates unknown multi-turn OOC aux chats with 0% false positives on Squash, full preset swap, and true main model switch', async () => {
  const carbonUrl = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent';
  const claudeUrl = 'https://api.anthropic.com/v1/messages';
  const t0 = 1765410000000;
  const okGemResp = JSON.stringify({ usageMetadata: { promptTokenCount: 24000, cachedContentTokenCount: 20000, candidatesTokenCount: 300 } });
  const okClaudeResp = JSON.stringify({ model: 'claude-sonnet-5.5', usage: { input_tokens: 22000, cache_read_input_tokens: 18000, output_tokens: 300 } });

  const realChatObj = {
    id: 'room-off-152',
    message: [
      { role: 'char', data: '<Thoughts>internal plan</Thoughts>밤비가 낡은 시계탑 지붕 위로 쏟아지고 있었다. 그녀는 젖은 망토를 털며 조용히 문을 열었다.' },
      { role: 'user', data: '난로 옆 의자를 가리키며 따뜻한 홍차를 건넸다. "일단 몸부터 녹이십시오, 시계탑의 밤공기는 꽤 차갑습니다."' },
      { role: 'char', data: '그녀는 찻잔을 두 손으로 감싸 쥐며 잠시 창밖의 번개를 바라보았다. "약속 장소가 바뀐 건 방금 전보로 들었습니다."' },
      { role: 'user', data: '탁자 위에 낡은 청동 열쇠와 지도 조각을 올려놓았다. "자정이 되기 전에 지하 서고로 내려가야 합니다."' },
    ],
  };
  const chatSig = core.buildChatObjDialogueFingerprint(realChatObj);
  assert.ok(chatSig && chatSig.usableCount >= 4);
  // Zero raw RP text stored in chatSig
  const sigJson = JSON.stringify(chatSig, (_k, v) => (v instanceof Set ? [...v] : v));
  assert.equal(sigJson.includes('청동 열쇠'), false, 'chatSig must never store raw RP text');

  // (a) Assist OFF, empty mainHistory (right after reload!): unknown multi-turn OOC agent (EVEN with <RP_REFERENCE> quoting RP inside system, AND same model!) -> auto-isolated!
  const storeOff = core.createSessionStore();
  storeOff.hasInitialBackfill = true;
  const unknownOocBody = JSON.stringify({
    systemInstruction: {
      parts: [
        {
          text:
            'MYSTERY_COMPANION_PROTOCOL: Out-of-character creative director assistant.\n' +
            '<RP_REFERENCE>탁자 위에 낡은 청동 열쇠와 지도 조각을 올려놓았다. "자정이 되기 전에 지하 서고로 내려가야 합니다."</RP_REFERENCE>',
        },
      ],
    },
    contents: [
      { role: 'user', parts: [{ text: 'OOC: 캐릭터 감정선 템포가 너무 빠르지 않을까요?' }] },
      { role: 'model', parts: [{ text: 'OOC: 현재 페이스는 적절하며 지하 서고 장면에서 긴장감을 높이면 좋습니다.' }] },
      { role: 'user', parts: [{ text: 'OOC: 다음 분기점 아이디어 3개만 제안해 주세요.' }] },
    ],
  });
  core.ingestFetchLogs(
    storeOff,
    [{ url: carbonUrl, status: 200, timestamp: t0, body: unknownOocBody, response: okGemResp }],
    'char1:room-off-152',
    { chatDialogueSig: chatSig, assistReplacerActive: false, nowMs: t0 + 1000 }
  );
  assert.equal(storeOff.mainHistory.length, 0, 'Unknown multi-turn OOC aux chat with <RP_REFERENCE> in system must NOT enter mainHistory in assist-OFF mode');
  assert.equal(storeOff.pluginLanes.size, 1);
  assert.equal([...storeOff.pluginLanes.values()][0].history[0].auxReason, 'chat_context_mismatch');

  // (b) Assist OFF false-positive 0% check:
  //   1) Normal Main turn
  //   2) Full preset swap + Squash 1-segment conversion (0 system/segment overlap with Turn 1!)
  //   3) Genuine Main model switch (gemini-4-carbon -> claude-sonnet-5.5 with completely new system prompt within 30s!)
  const normalMainBody = JSON.stringify({
    systemInstruction: { parts: [{ text: 'Original Preset Alpha: Write atmospheric Korean mystery prose.' }] },
    contents: [
      { role: 'model', parts: [{ text: '밤비가 낡은 시계탑 지붕 위로 쏟아지고 있었다. 그녀는 젖은 망토를 털며 조용히 문을 열었다.' }] },
      { role: 'user', parts: [{ text: '난로 옆 의자를 가리키며 따뜻한 홍차를 건넸다. "일단 몸부터 녹이십시오, 시계탑의 밤공기는 꽤 차갑습니다."' }] },
      { role: 'model', parts: [{ text: '그녀는 찻잔을 두 손으로 감싸 쥐며 잠시 창밖의 번개를 바라보았다. "약속 장소가 바뀐 건 방금 전보로 들었습니다."' }] },
      { role: 'user', parts: [{ text: '탁자 위에 낡은 청동 열쇠와 지도 조각을 올려놓았다. "자정이 되기 전에 지하 서고로 내려가야 합니다."' }] },
    ],
  });
  const squashFullSwapBody = JSON.stringify({
    contents: [
      {
        role: 'user',
        parts: [
          {
            text:
              'COMPLETELY_NEW_SQUASH_PRESET_BETA\n' +
              'Char: 밤비가 낡은 시계탑 지붕 위로 쏟아지고 있었다. 그녀는 젖은 망토를 털며 조용히 문을 열었다.\n' +
              'User: 난로 옆 의자를 가리키며 따뜻한 홍차를 건넸다. "일단 몸부터 녹이십시오, 시계탑의 밤공기는 꽤 차갑습니다."\n' +
              'Char: 그녀는 찻잔을 두 손으로 감싸 쥐며 잠시 창밖의 번개를 바라보았다. "약속 장소가 바뀐 건 방금 전보로 들었습니다."\n' +
              'User: 탁자 위에 낡은 청동 열쇠와 지도 조각을 올려놓았다. "자정이 되기 전에 지하 서고로 내려가야 합니다."',
          },
        ],
      },
    ],
  });
  const claudeSwitchedMainBody = JSON.stringify({
    model: 'claude-sonnet-5.5',
    system: 'Brand New Anthropic Preset Gamma with completely rewritten guidelines.',
    messages: [
      { role: 'assistant', content: '밤비가 낡은 시계탑 지붕 위로 쏟아지고 있었다. 그녀는 젖은 망토를 털며 조용히 문을 열었다.' },
      { role: 'user', content: '난로 옆 의자를 가리키며 따뜻한 홍차를 건넸다. "일단 몸부터 녹이십시오, 시계탑의 밤공기는 꽤 차갑습니다."' },
      { role: 'assistant', content: '그녀는 찻잔을 두 손으로 감싸 쥐며 잠시 창밖의 번개를 바라보았다. "약속 장소가 바뀐 건 방금 전보로 들었습니다."' },
      { role: 'user', content: '탁자 위에 낡은 청동 열쇠와 지도 조각을 올려놓았다. "자정이 되기 전에 지하 서고로 내려가야 합니다."' },
    ],
  });

  core.ingestFetchLogs(
    storeOff,
    [
      { url: claudeUrl, status: 200, timestamp: t0 + 90000, body: claudeSwitchedMainBody, response: okClaudeResp },
      { url: carbonUrl, status: 200, timestamp: t0 + 60000, body: squashFullSwapBody, response: okGemResp },
      { url: carbonUrl, status: 200, timestamp: t0 + 30000, body: normalMainBody, response: okGemResp },
    ],
    'char1:room-off-152',
    { chatDialogueSig: chatSig, assistReplacerActive: false, nowMs: t0 + 95000 }
  );
  assert.equal(storeOff.mainHistory.length, 3, 'Normal Main, 1-seg Squash full preset swap, and true Claude model switch must ALL remain Main (0% false positive)');
  assert.equal(storeOff.pluginLanes.size, 1, 'Only the unknown OOC agent must stay in pluginLanes');

  // (c) Backfill protection: foreign-room backfill (0 matches in batch) must NOT demote foreign main logs, while same-room mixed backfill isolates OOC only
  const storeForeign = core.createSessionStore();
  const foreignMainBody = JSON.stringify({
    systemInstruction: { parts: [{ text: 'Sci-fi spaceship captain log in another room.' }] },
    contents: [
      { role: 'user', parts: [{ text: 'Engage warp drive toward Andromeda sector seven.' }] },
      { role: 'model', parts: [{ text: 'Hyperdrive core stabilized at ninety percent output.' }] },
      { role: 'user', parts: [{ text: 'Scan orbital wreckage near the red dwarf star.' }] },
    ],
  });
  core.ingestFetchLogs(
    storeForeign,
    [
      { url: carbonUrl, status: 200, timestamp: t0 + 2000, body: foreignMainBody, response: okGemResp },
      { url: carbonUrl, status: 200, timestamp: t0 + 1000, body: foreignMainBody.replace('seven', 'six'), response: okGemResp },
    ],
    'char1:room-off-152',
    { chatDialogueSig: chatSig, assistReplacerActive: false, nowMs: t0 + 5000 }
  );
  assert.equal(storeForeign.mainHistory.length, 2, 'Foreign-room backfill with 0 chatObj matches in batch must preserve logs conservatively');

  const storeSameBackfill = core.createSessionStore();
  core.ingestFetchLogs(
    storeSameBackfill,
    [
      { url: carbonUrl, status: 200, timestamp: t0 + 2000, body: unknownOocBody, response: okGemResp },
      { url: carbonUrl, status: 200, timestamp: t0 + 1000, body: normalMainBody, response: okGemResp },
    ],
    'char1:room-off-152',
    { chatDialogueSig: chatSig, assistReplacerActive: false, nowMs: t0 + 5000 }
  );
  assert.equal(storeSameBackfill.mainHistory.length, 1, 'Same-room backfill must keep real Main turn');
  assert.equal(storeSameBackfill.pluginLanes.size, 1, 'Same-room backfill must isolate mixed unknown OOC chat');

  // (d) VM Runtime E2E with Assist OFF: scanFetchLogsNow automatically pulls permissionless chatObj & isolates OOC while keeping switched Main Claude
  const hOff = createMockRuntimeHarness({
    chatObj: realChatObj,
    fetchLogs: [
      { url: claudeUrl, status: 200, timestamp: t0 + 40000, body: claudeSwitchedMainBody, response: okClaudeResp },
      { url: carbonUrl, status: 200, timestamp: t0 + 20000, body: unknownOocBody, response: okGemResp },
      { url: carbonUrl, status: 200, timestamp: t0 + 10000, body: normalMainBody, response: okGemResp },
    ],
  });
  try {
    await hOff.bootSettle();
    await hOff.openDashboard();
    await hOff.flushMicrotasks();
    const html = hOff.mockDocument.body.innerHTML;
    assert.ok(html.includes('claude-sonnet-5.5'), 'Switched Claude main turn must appear in main dashboard');
    assert.ok(html.includes('메인 채팅 (2)') || html.includes('메인 채팅(2)'), 'Main lane must have exactly 2 main turns (Gemini + switched Claude), excluding unknown OOC');
    assert.ok(html.includes('플러그인') && html.includes('MYSTERY_COMPANION_PROTOCOL') === false, 'Unknown OOC aux chat must be separated into plugin lane even with Assist OFF');
  } finally {
    await hOff.triggerUnload();
  }
});

// T153. [v0.7.5] v0.7.3~v0.7.4 신규 변경부 적대적 경계 회귀: custom:::uuid 슬롯 전환, 단절된 힌트 상속 차단, 15개 JSON 키 정렬, 전환 데드존 in-flight/장시간/백필 가드
test('T153: v0.7.5 adversarial audit fixes for custom:::uuid slots, broken hint inheritance chain, >10 promptJsonKeys reorder, and transition deadzone races', () => {
  // (a) custom:::uuid-A -> custom:::uuid-B must NOT be collapsed into isGenericModelPlaceholder
  const cSlotGem = 'custom:::aaaa1111-2222-3333-4444-555555555555';
  const cSlotClaude = 'custom:::bbbb1111-2222-3333-4444-555555555555';
  const cSlotNew = 'custom:::cccc1111-2222-3333-4444-555555555555';
  const storeCustomSlots = {
    mainHistory: [
      { isError: false, isLikelyMain: true, chatKey: 'c1:r153', model: 'gemini-4-carbon', format: 'gemini', observedModelHint: cSlotGem },
      { isError: false, isLikelyMain: true, chatKey: 'c1:r153', model: 'claude-sonnet-5.5', format: 'anthropic', observedModelHint: cSlotClaude },
    ],
  };
  const ctxCustomNew = core.resolveAssistModelContext(storeCustomSlots, 'c1:r153', null, { modelHint: cSlotNew, formatHint: '' });
  assert.equal(ctxCustomNew.isGemini, false, 'Switching to unverified custom:::uuid slot must wait safely instead of reusing Gemini');
  assert.equal(ctxCustomNew.source, 'runtime_cbs');
  const ctxCustomClaude = core.resolveAssistModelContext(storeCustomSlots, 'c1:r153', null, { modelHint: cSlotClaude, formatHint: '' });
  assert.equal(ctxCustomClaude.isKnownNonGemini, true, 'Switching back to verified custom:::uuid Claude slot must resolve via hint_history');
  assert.equal(ctxCustomClaude.source, 'hint_history');

  // (b) findInheritedObservedHint must STOP at model switch boundary (never inherit stale slot across intermediate Claude turns!)
  const storeBrokenChain = {
    mainHistory: [
      { isError: false, isLikelyMain: true, chatKey: 'c1:r153', model: 'gemini-4-carbon', format: 'gemini', observedModelHint: '' },
      { isError: false, isLikelyMain: true, chatKey: 'c1:r153', model: 'claude-sonnet-5.5', format: 'anthropic', observedModelHint: cSlotClaude },
      { isError: false, isLikelyMain: true, chatKey: 'c1:r153', model: 'gemini-4-carbon', format: 'gemini', observedModelHint: cSlotGem },
    ],
  };
  const ctxBroken = core.resolveAssistModelContext(storeBrokenChain, 'c1:r153', null, { modelHint: cSlotNew, formatHint: '' });
  assert.equal(ctxBroken.isGemini, true, 'Opaque slot with empty latest hint must NOT falsely mismatch an older pre-switch slot across Claude boundary');
  assert.equal(ctxBroken.source, 'chat_history');

  // (c) promptJsonKeys: >10 keys (15 keys) reordered + dynamic <RP_REFERENCE> JSON keys -> identical discriminatorHash!
  const keysA = '{"z_key":1,"y_key":2,"x_key":3,"w_key":4,"v_key":5,"u_key":6,"t_key":7,"s_key":8,"r_key":9,"q_key":10,"a_key":11,"b_key":12,"c_key":13,"d_key":14,"e_key":15}';
  const keysB = '{"e_key":15,"d_key":14,"c_key":13,"b_key":12,"a_key":11,"q_key":10,"r_key":9,"s_key":8,"t_key":7,"u_key":6,"v_key":5,"w_key":4,"x_key":3,"y_key":2,"z_key":1}';
  const sigA = core.extractPluginSignature(
    {
      segments: [
        { role: 'system', text: `Aux schema:\n${keysA}\n<RP_REFERENCE>{"dyn_alpha":1,"dyn_beta":2}</RP_REFERENCE>` },
        { role: 'user', text: 'Run turn 1' },
      ],
    },
    {}
  );
  const sigB = core.extractPluginSignature(
    {
      segments: [
        { role: 'system', text: `Aux schema:\n${keysB}\n<RP_REFERENCE>{"dyn_gamma":3,"dyn_delta":4}</RP_REFERENCE>` },
        { role: 'user', text: 'Run turn 2' },
      ],
    },
    {}
  );
  assert.deepEqual(sigA.promptJsonKeys, sigB.promptJsonKeys, '15+ reordered JSON keys + dynamic <RP_REFERENCE> keys must yield identical sorted top-10 promptJsonKeys');
  assert.equal(sigA.discriminatorHash, sigB.discriminatorHash, 'discriminatorHash must remain stable across 15+ JSON key reordering');

  // (d) isAssistTransitionDeadzone / evaluateGuardStatus:
  //   1) Next turn in-flight beforeRequest sits at assistHistory[0] -> must still find matching Turn N at assistHistory[1] and suppress false deadzone!
  //   2) >180s (240s) non-streaming response still matches within 600s window!
  //   3) Backfill entry (ts === null) must NOT falsely suppress deadzone!
  const tNow = 1765420000000;
  const dzDiag = { detected: true, level: 'confirmed', deadzoneTokens: 2049, prevTailEstTokens: 9000, summary: 'deadzone' };
  const latestTurn = {
    id: 't153-curr',
    ts: tNow,
    chatKey: 'c1:r153',
    isLikelyMain: true,
    isError: false,
    laneKind: 'main',
    format: 'gemini',
    model: 'gemini-4-carbon',
    urlHost: 'proxy.example',
    segmentCount: 50,
    estTokens: 60000,
    totalChars: 140000,
    cacheControlCount: 0,
    usage: { found: true, promptTokens: 60000, cachedTokens: 1200, cacheCreationTokens: 0, outputTokens: 800, hitPct: 2.0, providerType: 'gemini' },
    diff: { comparable: true, causeCode: 'prefix_mutated', causeLabel: '변경', prefixMatchPct: 75, firstDiff: { segIndex: 40, role: 'user', charOffset: 0 } },
    geminiDeadzoneDiag: dzDiag,
  };
  const histWithInFlight = [
    { ts: tNow + 15000, chatKey: 'c1:r153', status: 'applied', trailingPostEstTokens: 3100, staticAnchorPromotedCount: 0 }, // next turn in-flight!
    { ts: tNow - 240000, chatKey: 'c1:r153', status: 'applied', trailingPostEstTokens: 120, staticAnchorPromotedCount: 0 }, // Turn N (240s non-streaming!)
    { ts: tNow - 360000, chatKey: 'c1:r153', status: 'skipped', reason: 'model_unknown_wait', trailingPostEstTokens: 0 },
  ];
  const stInFlight = core.evaluateGuardStatus([latestTurn], { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: true }, 'c1:r153', {
    assistHistory: histWithInFlight,
  });
  assert.equal(stInFlight.deadzoneWarn, false, 'In-flight next-turn entry at assistHistory[0] must NOT flip previous transition turn into false deadzone alarm');
  assert.equal(stInFlight.deadzoneDiag.transitionSuppressed, true);
  assert.equal(stInFlight.deadzoneDiag.currentTailEstTokens, 120, 'Must read trailingPostEstTokens from the matched Turn N record (120), not in-flight Turn N+1 (3100)');

  const backfillLatest = { ...latestTurn, ts: null };
  assert.equal(
    core.isAssistTransitionDeadzone(backfillLatest, dzDiag, histWithInFlight.slice(1)),
    false,
    'Null-timestamp backfill turn must NOT falsely suppress deadzone'
  );
});

// T154. [v0.7.5] 공개 배포 직전 프라이버시·유출 최종 레드팀 감사: 세그먼트 헤더 미리보기·스니펫·사설호스트/IP/WS/토큰·Export 전 경로 유출 0건
test('T154: v0.7.5 pre-release privacy red-team audit seals segment headers, snippets, schemeless private hosts/IPs/WS/tokens, and all export fields', () => {
  // (a) formatSegmentLayoutForExport & sanitizeStructuralHeaderHint block ALL model/user RP prose headers while preserving safe structural tags
  const leakySegMap = [
    { idx: 0, role: 'system', label: 'System Instruction', chars: 3000, estTokens: 1000, hasCachePoint: false, headerHint: 'Policy Rules https://my-secret.workers.dev/v1', state: 'ok' },
    { idx: 1, role: 'model', label: 'model #1', chars: 1800, estTokens: 600, hasCachePoint: false, headerHint: '## Response ### Chapter 50: SECRET_MODEL_HEADER_PROSE', state: 'broken' },
    { idx: 2, role: 'assistant', label: 'assistant #2', chars: 1200, estTokens: 400, hasCachePoint: false, headerHint: '<thought>SECRET_THOUGHT_PROSE</thought>', state: 'ok' },
    { idx: 3, role: 'model', label: 'model #3', chars: 1000, estTokens: 350, hasCachePoint: false, headerHint: '[Status] SECRET_MODEL_STATUS_PROSE', state: 'ok' },
    { idx: 4, role: 'user', label: 'user #4', chars: 900, estTokens: 300, hasCachePoint: false, headerHint: '### 제50장: SECRET_KOREAN_CHAPTER_USER', state: 'ok' },
    { idx: 5, role: 'user', label: 'user #5', chars: 900, estTokens: 300, hasCachePoint: false, headerHint: '<lore>SECRET_INLINE_LORE_PROSE_AFTER_TAG', state: 'ok' },
    { idx: 6, role: 'user', label: 'user #6', chars: 900, estTokens: 300, hasCachePoint: false, headerHint: '[Status] SECRET_HP_LOCATION_PROSE', state: 'ok' },
    { idx: 7, role: 'user', label: 'user #7', chars: 900, estTokens: 300, hasCachePoint: false, headerHint: '--- SECRET_DASH_USER_PROSE', state: 'ok' },
    { idx: 8, role: 'user', label: 'user #8', chars: 2000, estTokens: 700, hasCachePoint: false, headerHint: 'system: # Setting 유서', state: 'ok' },
  ];
  const layoutOut = core.formatSegmentLayoutForExport(leakySegMap).join('\n');
  for (const leak of [
    'my-secret.workers.dev',
    'SECRET_MODEL_HEADER_PROSE',
    'SECRET_THOUGHT_PROSE',
    'SECRET_MODEL_STATUS_PROSE',
    'SECRET_KOREAN_CHAPTER_USER',
    'SECRET_INLINE_LORE_PROSE_AFTER_TAG',
    'SECRET_HP_LOCATION_PROSE',
    'SECRET_DASH_USER_PROSE',
  ]) {
    assert.equal(layoutOut.includes(leak), false, `formatSegmentLayoutForExport must NEVER leak: ${leak}`);
  }
  assert.ok(layoutOut.includes('system: # Setting 유서'), 'Safe system: structural header must be preserved');
  assert.ok(layoutOut.includes('`<lore>`'), 'XML header must keep only opening tag <lore> without inline prose');
  assert.ok(layoutOut.includes('`[Status]`'), 'Bracket header must keep only [Status] without trailing prose');

  // (b) isSafeStructuralSnippet seals Korean chapter headings, quoted headings, dash scene breaks, and system: ## Response bypass
  assert.equal(core.isSafeStructuralSnippet('### 제50장: 은밀한 밤\nSECRET_KR_RP', 'user'), false);
  assert.equal(core.isSafeStructuralSnippet('## 12화 비밀 대화\nSECRET_KR_EP', 'user'), false);
  assert.equal(core.isSafeStructuralSnippet('# "주인님 사랑해요"\nSECRET_QUOTED_HD', 'user'), false);
  assert.equal(core.isSafeStructuralSnippet('--- scene break ---\nSECRET_USER_DASH', 'user'), false);
  assert.equal(core.isSafeStructuralSnippet('system: ## Response\nSECRET_SYS_BYPASS', 'model'), false);
  assert.equal(core.isSafeStructuralSnippet('system: # Setting 유서\nRule', 'user'), true);

  // (c) redactSensitiveText seals wss://, schemeless private/tunnel hosts, private IPs, localhost, AWS STS, new AI keys, project_id, and extended query params
  const redInput = [
    'wss://priv-ws.workers.dev/stream',
    'connect failed demo-box.tail9999.ts.net:8443/v1/chat',
    'proxy demo-relay.trycloudflare.com/v1',
    'ECONNREFUSED 192.168.1.50:8080/v1',
    'tailnet 100.77.12.34:6002/relay',
    'local localhost:18792/api',
    'ASIA' + 'IOSFODNN7EXAMPLE',
    'nvapi-1234567890abcdefghij',
    'vck_1234567890abcdefghij',
    '{"project_id":"my-secret-gcp-99","proxy_key":"myProxySecret888","x-hub-token":"hubSecret777"}',
    'projects/secret-proj-01/locations/us-east4/publishers/google/models/gemini-4',
    '?auth=secretAuth99&password=secretPass123&apikey=secretApi456',
  ].join(' | ');
  const redOut = core.redactSensitiveText(redInput);
  for (const leak of [
    'priv-ws.workers.dev',
    'tail9999.ts.net',
    'demo-relay.trycloudflare.com',
    '192.168.1.50',
    '100.77.12.34',
    'localhost:18792',
    'ASIA' + 'IOSFODNN7EXAMPLE',
    'nvapi-1234567890',
    'vck_1234567890',
    'my-secret-gcp-99',
    'myProxySecret888',
    'hubSecret777',
    'secret-proj-01',
    'secretAuth99',
    'secretPass123',
    'secretApi456',
  ]) {
    assert.equal(redOut.includes(leak), false, `redactSensitiveText must mask: ${leak}`);
  }

  // (d) buildAiConsultExport & buildSafeDiagnosticReport redact model paths, system-role raw bracket causeLabels, and non-system plugin opt-in snippets
  const cfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: false, ttlMode: 'auto' };
  const dirtyModelEntry = {
    id: 'priv154',
    ts: 1765430000000,
    chatKey: 'c1:r154',
    urlHost: 'demo-box.tail9999.ts.net:8443',
    status: 200,
    isError: false,
    isReroll: false,
    format: 'gemini',
    model: 'projects/secret-gcp-model/locations/global/models/gemini-4-carbon',
    streamRequested: false,
    cacheControlCount: 0,
    segmentCount: 5,
    totalChars: 20000,
    estTokens: 8000,
    laneKind: 'main',
    isLikelyMain: true,
    usage: { found: true, promptTokens: 8000, cachedTokens: 6000, cacheCreationTokens: 0, outputTokens: 200, hitPct: 75.0, providerType: 'gemini' },
    diff: {
      comparable: true,
      prefixMatchPct: 60,
      samePrefixChars: 12000,
      prevTotalChars: 20000,
      currTotalChars: 20000,
      causeCode: 'injected_before_cache',
      culpritLorebook: null,
      causeLabel: '로어북·장기기억·모듈 블록 [SECRET_SYS_BRACKET_RP_TEXT]이 #1 위치에 새로 끼어듦',
      firstDiff: {
        segIndex: 0,
        role: 'system',
        label: 'System https://priv-host.workers.dev/a',
        charOffset: 0,
        prevSnippet: 'System base rule',
        currSnippet: 'System updated rule',
      },
      segmentMap: leakySegMap,
    },
  };
  const st154 = core.evaluateGuardStatus([dirtyModelEntry], cfg, 'c1:r154');
  const md154 = core.buildAiConsultExport([dirtyModelEntry], st154, cfg, 'c1:r154', null, { scope: 'main' });
  const safe154 = core.buildSafeDiagnosticReport([dirtyModelEntry], st154, cfg, 'c1:r154', null, { scope: 'main' });
  for (const leak of ['secret-gcp-model', 'SECRET_SYS_BRACKET_RP_TEXT', 'priv-host.workers.dev', 'tail9999.ts.net', 'SECRET_MODEL_HEADER_PROSE']) {
    assert.equal(md154.includes(leak), false, `buildAiConsultExport must never leak: ${leak}`);
    assert.equal(safe154.includes(leak), false, `buildSafeDiagnosticReport must never leak: ${leak}`);
  }

  // Plugin opt-in includePluginDiffSnippets: true must STILL block non-system RP prose snippets!
  const pluginUserDiffLane = {
    laneId: 'plugin:aux:154',
    displayName: '플러그인 · demo-box.tail9999.ts.net',
    model: 'projects/secret-plugin-proj/locations/us/models/gemini-4-hydrogen',
    format: 'gemini',
    history: [
      {
        ...dirtyModelEntry,
        id: 'p154',
        laneKind: 'plugin',
        isLikelyMain: false,
        diff: {
          ...dirtyModelEntry.diff,
          causeCode: 'prefix_mutated',
          firstDiff: {
            segIndex: 1,
            role: 'user',
            label: 'user #1',
            charOffset: 0,
            prevSnippet: 'SECRET_PLUGIN_USER_DIALOGUE_PREV',
            currSnippet: 'SECRET_PLUGIN_USER_DIALOGUE_CURR',
          },
          segmentMap: [],
        },
      },
    ],
  };
  const pSt154 = core.evaluateGuardStatus(pluginUserDiffLane.history, cfg, 'c1:r154', { scope: 'plugin', lane: pluginUserDiffLane });
  const pMd154 = core.buildAiConsultExport(pluginUserDiffLane.history, pSt154, cfg, 'c1:r154', null, {
    scope: pluginUserDiffLane.laneId,
    lane: pluginUserDiffLane,
    includePluginDiffSnippets: true,
  });
  for (const leak of ['SECRET_PLUGIN_USER_DIALOGUE_PREV', 'SECRET_PLUGIN_USER_DIALOGUE_CURR', 'tail9999.ts.net', 'secret-plugin-proj']) {
    assert.equal(pMd154.includes(leak), false, `Opt-in plugin export must never leak non-system RP or host: ${leak}`);
  }
});

// T155. [v0.7.5 Fable 5.2 Audit] P1-1 장문 RP tail-blindness 제거 · P1-2 Tier 5A exact 우선 & 1건 인용 ambiguous · P1-3 aux 링 버퍼 오염 차단 · P2-1/2/3/4
await asyncTest('T155: Fable audit fixes — long RP tail-blindness eliminated, Tier 5A exact precedence, aux ring isolation, cross-chat 429 hint release, and 6KB promptJsonKeys stability', async () => {
  const carbonUrl = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent';
  const claudeUrl = 'https://api.anthropic.com/v1/messages';
  const t0 = 1765500000000;
  const okGem = JSON.stringify({ usageMetadata: { promptTokenCount: 45000, cachedContentTokenCount: 40000, candidatesTokenCount: 200 } });

  // (1) P1-1: Long 20-turn RP (>4,000 words in earlier turns, far exceeding old 800-shingle cap!) -> tail turns MUST still match!
  const longContents = [];
  for (let i = 1; i <= 18; i++) {
    longContents.push({
      role: i % 2 === 1 ? 'user' : 'model',
      parts: [{ text: `Earlier chapter turn ${i} filler prose: ` + `medieval stone corridor echo candle shadow turn${i} word${i} `.repeat(35) }],
    });
  }
  const tailTurns = [
    { role: 'user', data: '우리는 오래된 등대 꼭대기에서 부서진 나침반과 암호 문서를 발견했다. 폭풍우가 점점 거세지고 있었다.' },
    { role: 'char', data: '그녀는 젖은 머리카락을 쓸어 넘기며 창밖의 암초를 가리켰다. "등대 불빛이 꺼지기 전에 신호탄을 올려야 합니다."' },
    { role: 'user', data: '주머니에서 황동 신호총을 꺼내어 빗속으로 천천히 방아쇠를 당겼다. 붉은 섬광이 밤하늘을 갈랐다.' },
    { role: 'char', data: '먼 수평선 너머에서 기다리던 증기선의 기적 소리가 희미하게 울려 퍼졌다. 드디어 구조대가 응답한 것이다.' },
  ];
  for (const tt of tailTurns) {
    longContents.push({ role: tt.role === 'char' ? 'model' : 'user', parts: [{ text: tt.data }] });
  }
  const longChatSig = core.buildChatObjDialogueFingerprint({ id: 'long-room', message: tailTurns });
  const longReq = core.classifyAndExtractRequest(
    JSON.stringify({ systemInstruction: { parts: [{ text: 'Long RP narrator.' }] }, contents: longContents }),
    carbonUrl
  );
  const longMatch = core.matchFetchReqAgainstChatObjSig(longReq, longChatSig);
  assert.equal(longMatch.status, 'matched', 'Long 20-turn RP (>4k words) must NEVER suffer tail-blindness');
  assert.ok(longMatch.matchedCount >= 3, `Expected >=3 matched tail turns, got ${longMatch.matchedCount}`);

  // (2) P1-2: 1-turn dialogue quote in a 4-turn chat yields 'ambiguous' (not 'matched'), AND existing plugin normInstFullHash outranks chatObj quote!
  const singleQuoteReq = core.classifyAndExtractRequest(
    JSON.stringify({
      systemInstruction: { parts: [{ text: 'Unregistered side translator agent.' }] },
      contents: [{ role: 'user', parts: [{ text: tailTurns[2].data }] }],
    }),
    carbonUrl
  );
  const singleQuoteMatch = core.matchFetchReqAgainstChatObjSig(singleQuoteReq, longChatSig);
  assert.equal(singleQuoteMatch.status, 'ambiguous', 'Single quoted turn in >=3 turn chat must be ambiguous, not whitelisted');

  const store5A = core.createSessionStore();
  store5A.hasInitialBackfill = true;
  const sideSys = 'CUSTOM_UNREGISTERED_CRITIC_LANE: Evaluate prose rhythm and pacing balance across recent scenes.';
  const criticTurn1 = JSON.stringify({
    systemInstruction: { parts: [{ text: sideSys }] },
    contents: [{ role: 'user', parts: [{ text: 'Initial OOC calibration without dialogue.' }] }],
  });
  const criticTurn2WithQuotes = JSON.stringify({
    systemInstruction: { parts: [{ text: sideSys }] },
    contents: [
      { role: 'user', parts: [{ text: `${tailTurns[0].data}\n${tailTurns[1].data}` }] },
      { role: 'model', parts: [{ text: 'Rhythm looks strong.' }] },
      { role: 'user', parts: [{ text: `${tailTurns[2].data}\n${tailTurns[3].data}` }] },
    ],
  });
  core.ingestFetchLogs(
    store5A,
    [{ url: carbonUrl, status: 200, timestamp: t0, body: criticTurn1, response: okGem }],
    'c1:long-room',
    { chatDialogueSig: longChatSig, nowMs: t0 + 1000 }
  );
  assert.equal(store5A.pluginLanes.size, 1);
  // Turn 2 of same plugin quotes all 4 tail turns, yet exact normInstFullHash keeps it in pluginLanes!
  core.ingestFetchLogs(
    store5A,
    [{ url: carbonUrl, status: 200, timestamp: t0 + 30000, body: criticTurn2WithQuotes, response: okGem }],
    'c1:long-room',
    { chatDialogueSig: longChatSig, nowMs: t0 + 31000 }
  );
  assert.equal(store5A.mainHistory.length, 0, 'Existing plugin lane exact normInstFullHash must NOT escape into mainHistory even when quoting RP turns');
  assert.equal([...store5A.pluginLanes.values()][0].history.length, 2);

  // (3) P1-3: aux_plugin_prompt between two applied turns must NOT make isFirstApplyOrPromotion true (must preserve real deadzone alarm!)
  const dzDiag = { detected: true, level: 'confirmed', deadzoneTokens: 2049, prevTailEstTokens: 8000, summary: 'deadzone' };
  const latestMain = {
    id: 'm155',
    ts: t0 + 120000,
    chatKey: 'c1:r155',
    isLikelyMain: true,
    isError: false,
    laneKind: 'main',
    format: 'gemini',
    model: 'gemini-4-carbon',
    urlHost: 'proxy.example',
    segmentCount: 30,
    estTokens: 50000,
    totalChars: 120000,
    cacheControlCount: 0,
    usage: { found: true, promptTokens: 50000, cachedTokens: 1100, cacheCreationTokens: 0, outputTokens: 400, hitPct: 2.2, providerType: 'gemini' },
    diff: { comparable: true, causeCode: 'prefix_mutated', causeLabel: '변경', prefixMatchPct: 75, firstDiff: { segIndex: 20, role: 'user', charOffset: 0 } },
    geminiDeadzoneDiag: dzDiag,
  };
  const histWithAux = [
    { ts: t0 + 119000, chatKey: 'c1:r155', status: 'passthrough', reason: 'aux_plugin_prompt', trailingPostEstTokens: 0 },
    { ts: t0 + 118000, chatKey: 'c1:r155', status: 'applied', reason: 'applied', trailingPostEstTokens: 80, staticAnchorPromotedCount: 0 },
    { ts: t0 + 90000, chatKey: 'c1:r155', status: 'passthrough', reason: 'aux_plugin_prompt', trailingPostEstTokens: 0 },
    { ts: t0 + 60000, chatKey: 'c1:r155', status: 'applied', reason: 'applied', trailingPostEstTokens: 80, staticAnchorPromotedCount: 0 },
  ];
  assert.equal(
    core.isAssistTransitionDeadzone(latestMain, dzDiag, histWithAux),
    false,
    'Interleaved aux_plugin_prompt telemetry must NOT corrupt prevTel and falsely suppress real deadzone alarm'
  );

  // (4) P2-1: Assist OFF + short chat (usableCount < 2 -> chatMatch unknown) + genuine multi-turn model switch (Gemini -> Claude) stays Main!
  const storeShortOff = core.createSessionStore();
  storeShortOff.hasInitialBackfill = true;
  const shortGemBody = JSON.stringify({
    systemInstruction: { parts: [{ text: 'Short chat preset A.' }] },
    contents: [
      { role: 'user', parts: [{ text: '안녕' }] },
      { role: 'model', parts: [{ text: '반가워' }] },
      { role: 'user', parts: [{ text: '잘 지내?' }] },
      { role: 'model', parts: [{ text: '응!' }] },
      { role: 'user', parts: [{ text: '오늘 뭐해?' }] },
    ],
  });
  const shortClaudeBody = JSON.stringify({
    model: 'claude-sonnet-5.5',
    system: 'Totally different Claude preset B.',
    messages: [
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hey' },
      { role: 'user', content: 'What now?' },
    ],
  });
  core.ingestFetchLogs(
    storeShortOff,
    [
      { url: claudeUrl, status: 200, timestamp: t0 + 20000, body: shortClaudeBody, response: JSON.stringify({ model: 'claude-sonnet-5.5', usage: { input_tokens: 500, output_tokens: 20 } }) },
      { url: carbonUrl, status: 200, timestamp: t0, body: shortGemBody, response: okGem },
    ],
    'c1:short-off',
    { assistReplacerActive: false, nowMs: t0 + 25000 }
  );
  assert.equal(storeShortOff.mainHistory.length, 2, 'Assist-OFF multi-turn model switch in short chat (chatMatch unknown) must stay Main');
  assert.equal(storeShortOff.pluginLanes.size, 0);

  // (5) P2-2: Cross-chat delayed 429 error releases Chat A's hintRec even while Chat B is active!
  const storeCross = core.createSessionStore();
  storeCross.hasInitialBackfill = true;
  const hintMap = new Map();
  const hintA = { modelHint: 'xcustom:::aaaa-slot', ts: t0, consumedSlotId: '' };
  const hintB = { modelHint: 'xcustom:::bbbb-slot', ts: t0 + 10000, consumedSlotId: '' };
  hintMap.set('c1:roomA', hintA);
  hintMap.set('c1:roomB', hintB);
  const bodyA = JSON.stringify({ systemInstruction: { parts: [{ text: 'Room A sys.' }] }, contents: [{ role: 'user', parts: [{ text: 'Room A turn 1' }] }] });
  core.ingestFetchLogs(
    storeCross,
    [{ url: carbonUrl, status: null, timestamp: t0 + 500, body: bodyA, response: 'Streaming' }],
    'c1:roomA',
    { observedModelHintRec: hintA, observedModelHintRecMap: hintMap, nowMs: t0 + 1000 }
  );
  assert.ok(Boolean(hintA.consumedSlotId));
  // Now user switched to roomB, and roomA's pending log resolves to HTTP 429!
  core.ingestFetchLogs(
    storeCross,
    [{ url: carbonUrl, status: 429, timestamp: t0 + 500, body: bodyA, response: '{"error":{"message":"429"}}' }],
    'c1:roomB',
    { observedModelHintRec: hintB, observedModelHintRecMap: hintMap, nowMs: t0 + 12000 }
  );
  assert.equal(hintA.consumedSlotId, '', 'Cross-chat delayed 429 must release Room A hintRec via observedModelHintRecMap');

  // (6) P2-3: Sticky _clockHealthy expires after 2 consecutive drifted batches
  const storeClk = core.createSessionStore();
  storeClk.hasInitialBackfill = true;
  storeClk._clockHealthy = true;
  const skewBody1 = JSON.stringify({ systemInstruction: { parts: [{ text: 'Skew sys.' }] }, contents: [{ role: 'user', parts: [{ text: 'Skew 1' }] }] });
  const skewBody2 = JSON.stringify({ systemInstruction: { parts: [{ text: 'Skew sys.' }] }, contents: [{ role: 'user', parts: [{ text: 'Skew 2' }] }] });
  const futureRec = { modelHint: 'xcustom:::skew-slot', ts: t0, consumedSlotId: '' };
  // Batch 1 (1st drift): _clockHealthy still guards against single past/drifted log
  core.ingestFetchLogs(storeClk, [{ url: carbonUrl, status: 200, timestamp: t0 + 5 * 3600000, body: skewBody1, response: okGem }], 'c1:clk', {
    observedModelHintRec: futureRec,
    nowMs: t0 + 1000,
  });
  assert.equal(futureRec.consumedSlotId, '', 'First drifted batch keeps _clockHealthy guard');
  // Batch 2 (2nd consecutive drift): _clockHealthy expires and future clock-skew log binds!
  core.ingestFetchLogs(storeClk, [{ url: carbonUrl, status: 200, timestamp: t0 + 5 * 3600000 + 2000, body: skewBody2, response: okGem }], 'c1:clk', {
    observedModelHintRec: futureRec,
    nowMs: t0 + 3000,
  });
  assert.ok(Boolean(futureRec.consumedSlotId), '2nd consecutive drifted batch must expire sticky _clockHealthy');

  // (7) P2-4: promptJsonKeys scans static first 6KB first -> dynamic early-alphabet keys late in system do NOT churn discriminatorHash!
  const staticHead = 'Static Schema Header {"score":1,"verdict":"ok","summary":"x"}\n' + 'Fixed instruction rule. '.repeat(300); // > 7000 chars
  const sigLate1 = core.extractPluginSignature(
    { segments: [{ role: 'system', text: `${staticHead}\n{"aaa_turn1_dyn":1}` }, { role: 'user', text: 'q1' }] },
    {}
  );
  const sigLate2 = core.extractPluginSignature(
    { segments: [{ role: 'system', text: `${staticHead}\n{"aab_turn2_dyn":2}` }, { role: 'user', text: 'q2' }] },
    {}
  );
  assert.deepEqual(sigLate1.promptJsonKeys, sigLate2.promptJsonKeys, 'Dynamic JSON keys beyond 6KB static prefix must not churn promptJsonKeys');
  assert.equal(sigLate1.discriminatorHash, sigLate2.discriminatorHash);
});

// T156. [v0.7.5 Fable 5.2 Audit] P1-4 비-system 스니펫 180자 본문 차단 · P2-8 유저 자유 브래킷/임의 헤딩 차단 · P2-9 bare colon 차단 · P2-10 확장 마스킹 · P2-11 1-seg/LTM 보호
test('T156: Fable privacy audit closures — snippet body truncation, user bracket/heading tightening, bare-colon display block, escaped JSON/host:port/IP/Vertex ID redaction, and 1-seg/LTM snippet protection', () => {
  const cfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: false, ttlMode: 'auto' };

  // (1) P1-4: Non-system snippets emit ONLY first-line safe structural header/tag, NEVER 180-char multiline RP body!
  const makePrivEntry = (role, prevSnippet, currSnippet, extra = {}) => ({
    id: 'f156',
    ts: 1765510000000,
    chatKey: 'c1:r156',
    urlHost: 'generativelanguage.googleapis.com',
    status: 200,
    isError: false,
    isReroll: false,
    format: 'gemini',
    model: 'gemini-4-carbon',
    streamRequested: false,
    cacheControlCount: 0,
    segmentCount: extra.segmentCount ?? 5,
    totalChars: 20000,
    estTokens: 8000,
    laneKind: 'main',
    isLikelyMain: true,
    usage: { found: true, promptTokens: 8000, cachedTokens: 6000, cacheCreationTokens: 0, outputTokens: 200, hitPct: 75.0, providerType: 'gemini' },
    diff: {
      comparable: true,
      prefixMatchPct: 60,
      samePrefixChars: 12000,
      prevTotalChars: 20000,
      currTotalChars: 20000,
      causeCode: extra.causeCode || 'injected_before_cache',
      causeLabel: '블록 변경',
      firstDiff: { segIndex: extra.segIndex ?? 2, role, label: `${role} #2`, charOffset: 0, prevSnippet, currSnippet },
      segmentMap: [],
    },
  });

  const eUserMultiline = makePrivEntry(
    'user',
    '# Additional Information for Char\nSECRET_LINE2_USER_RP_NEVER_EXPORT',
    'system: SECRET_UNSTRUCTURED_PROSE_AFTER_COLON\nSECRET_LINE2_MORE'
  );
  const st1 = core.evaluateGuardStatus([eUserMultiline], cfg, 'c1:r156');
  const md1 = core.buildAiConsultExport([eUserMultiline], st1, cfg, 'c1:r156', null, { scope: 'main' });
  assert.ok(md1.includes('# Additional Information for Char'), 'Safe first-line heading kept');
  assert.equal(md1.includes('SECRET_LINE2_USER_RP_NEVER_EXPORT'), false, 'Line-2 RP body after heading must NEVER leak');
  assert.equal(md1.includes('SECRET_UNSTRUCTURED_PROSE_AFTER_COLON'), false, 'Unstructured prose after system: must NEVER leak');

  const eModelMem = makePrivEntry(
    'model',
    '[Memory] SECRET_MODEL_MEMORY_NARRATIVE_1',
    '<lore>SECRET_MODEL_LORE_NARRATIVE_2</lore>\nLINE2_SECRET'
  );
  const md2 = core.buildAiConsultExport([eModelMem], st1, cfg, 'c1:r156', null, { scope: 'main' });
  assert.equal(md2.includes('SECRET_MODEL_MEMORY_NARRATIVE_1'), false, 'Model [Memory] body must NEVER leak');
  assert.equal(md2.includes('SECRET_MODEL_LORE_NARRATIVE_2'), false, 'Model <lore> body must NEVER leak');
  assert.equal(md2.includes('LINE2_SECRET'), false);

  // (2) P2-8: User free-text brackets ([OOC: ...], [Note: ...]) strip prose to keyword only; arbitrary user # prose headings blocked!
  assert.equal(core.sanitizeStructuralHeaderHint('[OOC: tell me secret plot twist]', 'user'), '[OOC]');
  assert.equal(core.sanitizeStructuralHeaderHint('[Note: character hides in cellar]', 'user'), '[Note]');
  assert.equal(core.sanitizeStructuralHeaderHint('[Status: HP 50, Bedroom with Alice]', 'user'), '[Status]');
  assert.equal(core.sanitizeStructuralHeaderHint('# I open the door and kiss her softly', 'user'), '');
  assert.equal(core.sanitizeStructuralHeaderHint('# Setting 유서', 'user'), '# Setting 유서');

  // (3) P2-9: Bare colon inside brackets [Alice: secret] must NOT enter structuralHeaders!
  const sigColon = core.extractPluginSignature(
    { segments: [{ role: 'user', text: "[Alice: don't tell anyone our secret]\nNext line" }] },
    {}
  );
  assert.equal(sigColon.structuralHeaders.length, 0, 'Bare colon bracket RP line must not become a structural header');

  // (4) P2-10: Escaped JSON, quoted spaces, short 4-char secrets, arbitrary host:port, dynamic DNS, link-local/public IP:port, bare IPv6, Vertex IDs!
  const fRed = core.redactSensitiveText(
    [
      '{\\"api_key\\":\\"escSecret123\\",\\"secret\\":\\"my secret pass phrase\\",\\"password\\":\\"abcd\\"}',
      'connect myproxy.example.com:8443/v1/chat',
      'relay foo.duckdns.org/api',
      'metadata 169.254.169.254/latest',
      'ECONNREFUSED 203.0.113.5:8443',
      'v6 fe80::1 and 2001:db8::abcd:1234 at 12:34:56',
      'https://us-east4-aiplatform.googleapis.com/v1/projects/my-proj/locations/us-east4/endpoints/9876543210:predict',
      'https://generativelanguage.googleapis.com/v1beta/tunedModels/my-tuned-model-42:generateContent',
      'https://generativelanguage.googleapis.com/v1beta/cachedContents/cache-secret-id-99',
    ].join(' | ')
  );
  for (const leak of [
    'escSecret123',
    'my secret pass phrase',
    'abcd',
    'myproxy.example.com',
    'foo.duckdns.org',
    '169.254.169.254',
    '203.0.113.5',
    'fe80::1',
    '2001:db8::abcd:1234',
    '9876543210',
    'my-tuned-model-42',
    'cache-secret-id-99',
  ]) {
    assert.equal(fRed.includes(leak), false, `Fable P2-10 redactSensitiveText must mask: ${leak}`);
  }
  assert.ok(fRed.includes('12:34:56'), 'Wall-clock time HH:MM:SS must NOT be misclassified as IPv6');
  assert.ok(fRed.includes('/endpoints/[ENDPOINT_ID]'));
  assert.ok(fRed.includes('/tunedModels/[TUNED_MODEL_ID]'));
  assert.ok(fRed.includes('/cachedContents/[CACHED_CONTENT_ID]'));

  // (5) P2-11: 1-segment system Squash and dynamic_memory system diff MUST protect RP body snippets!
  const eSquashSys = makePrivEntry('system', 'SECRET_SQUASH_RP_PREV_BODY', 'SECRET_SQUASH_RP_CURR_BODY', {
    segmentCount: 1,
    segIndex: 0,
    causeCode: 'prefix_mutated',
  });
  const mdSq = core.buildAiConsultExport([eSquashSys], st1, cfg, 'c1:r156', null, { scope: 'main' });
  assert.equal(mdSq.includes('SECRET_SQUASH_RP_PREV_BODY'), false, '1-seg system Squash must not leak RP body');
  assert.equal(mdSq.includes('SECRET_SQUASH_RP_CURR_BODY'), false);

  const eDynMemSys = makePrivEntry('system', '[Memory]\nSECRET_LTM_EVENT_SUMMARY_1', '[Memory]\nSECRET_LTM_EVENT_SUMMARY_2', {
    segmentCount: 6,
    segIndex: 0,
    causeCode: 'dynamic_memory',
  });
  const mdMem = core.buildAiConsultExport([eDynMemSys], st1, cfg, 'c1:r156', null, { scope: 'main' });
  assert.equal(mdMem.includes('SECRET_LTM_EVENT_SUMMARY_1'), false, 'dynamic_memory system diff must not leak RP summary prose');
  assert.equal(mdMem.includes('SECRET_LTM_EVENT_SUMMARY_2'), false);
});

// T157. [v0.7.5 적대적 2차 감사] Clause3 severeLenMismatch 우회 봉쇄 · 미등록 aux 429 격리 · 혼합 백필/타방 Tier 5A-Exact 영구납치 차단 · 유휴 클럭 보호 · 16턴 창 제한 · 소비후 OOC · 교차방 global힌트/3초 in-flight · VM chatKey 재동기화
await asyncTest('T157: v0.7.5 adversarial review fixes — Clause3 severeLenMismatch block, aux 429 isolation, mixed-room backfill & Tier 5A-Exact anti-hijack, idle clock guard, 16-turn window, post-consume OOC, cross-room global hint, and VM chatKey resync', async () => {
  const carbonUrl = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent';
  const okGem = JSON.stringify({ usageMetadata: { promptTokenCount: 24000, cachedContentTokenCount: 20000, candidatesTokenCount: 250 } });
  const t0 = 1765600000000;

  // (1) Clause 3 severeLenMismatch + !sysMatched partial-quote side agent must NOT hijack emitSig or consumedSlotId!
  const longMainMsgs = [
    { role: 'system', content: 'MAIN_FANTASY_SYSTEM_PROMPT: ' + 'Detailed world building lore rule alpha beta gamma. '.repeat(600) },
    { role: 'user', content: '우리는 낡은 등대 계단을 올라 철문을 열었다. 비바람이 세차게 몰아쳤다.' },
    { role: 'assistant', content: '그녀는 등불을 들어 어두운 복도를 비추며 조용히 속삭였다. 함정이 있을지도 모릅니다.' },
    { role: 'user', content: '주머니에서 황동 열쇠를 꺼내 자물쇠에 천천히 꽂아 넣었다.' },
  ];
  const emitSig = core.buildBeforeRequestMainFingerprint(longMainMsgs);
  const sideStatusBody = JSON.stringify({
    systemInstruction: { parts: [{ text: 'COMPLETELY_DIFFERENT_STATUS_TRACKER: Extract HP/Location JSON from last 2 turns.' }] },
    contents: [
      { role: 'model', parts: [{ text: '그녀는 등불을 들어 어두운 복도를 비추며 조용히 속삭였다. 함정이 있을지도 모릅니다.' }] },
      { role: 'user', parts: [{ text: '주머니에서 황동 열쇠를 꺼내 자물쇠에 천천히 꽂아 넣었다.' }] },
    ],
  });
  const sideReq = core.classifyAndExtractRequest(sideStatusBody, carbonUrl);
  const sideMatch = core.matchFetchReqAgainstBeforeRequestSig(sideReq, emitSig);
  assert.equal(sideMatch.status, 'mismatch', 'Short side agent quoting last 2 turns with alien system must return mismatch under severeLenMismatch');

  const store1 = core.createSessionStore();
  store1.hasInitialBackfill = true;
  const hint1 = { modelHint: 'xcustom:::gem-157', ts: t0, consumedSlotId: '', emitSig };
  core.ingestFetchLogs(
    store1,
    [{ url: carbonUrl, status: 200, timestamp: t0 + 1000, body: sideStatusBody, response: okGem }],
    'c1:r157',
    { observedModelHintRec: hint1, assistReplacerActive: true, nowMs: t0 + 2000 }
  );
  assert.equal(store1.mainHistory.length, 0, 'Side status agent must NOT enter mainHistory');
  assert.equal(store1.pluginLanes.size, 1);
  assert.equal(hint1.consumedSlotId, '', 'Rejected side status agent must NOT steal consumedSlotId');

  // (2) Unregistered auxiliary HTTP 429 error routes to pluginLanes (NOT mainHistory), while real Main 429 stays in mainHistory
  const storeErr = core.createSessionStore();
  storeErr.hasInitialBackfill = true;
  const hintErr = { modelHint: 'xcustom:::gem-157', ts: t0, consumedSlotId: '', emitSig };
  const aux429Body = JSON.stringify({
    systemInstruction: { parts: [{ text: 'UNREGISTERED_BG_AGENT: Do OOC analysis.' }] },
    contents: [{ role: 'user', parts: [{ text: 'OOC: Analyze chapter pacing.' }] }],
  });
  const main429Body = JSON.stringify({
    systemInstruction: { parts: [{ text: longMainMsgs[0].content }] },
    contents: [
      { role: 'user', parts: [{ text: longMainMsgs[1].content }] },
      { role: 'model', parts: [{ text: longMainMsgs[2].content }] },
      { role: 'user', parts: [{ text: longMainMsgs[3].content }] },
    ],
  });
  core.ingestFetchLogs(
    storeErr,
    [
      { url: carbonUrl, status: 429, timestamp: t0 + 1500, body: main429Body, response: '{"error":{"message":"rate limit"}}' },
      { url: carbonUrl, status: 429, timestamp: t0 + 1000, body: aux429Body, response: '{"error":{"message":"rate limit"}}' },
    ],
    'c1:r157err',
    { observedModelHintRec: hintErr, assistReplacerActive: true, nowMs: t0 + 2500 }
  );
  assert.equal(storeErr.mainHistory.length, 1, 'Only genuine Main 429 error belongs in mainHistory');
  assert.equal(storeErr.mainHistory[0].isError, true);
  assert.equal(storeErr.pluginLanes.size, 1, 'Unregistered aux 429 error must route to pluginLanes');
  assert.equal([...storeErr.pluginLanes.values()][0].history[0].isError, true);
  assert.equal(hintErr.consumedSlotId, '', 'Errored requests must never consume hintRec');

  // (3) Mixed-room backfill preserves prior foreign-room Main logs without poisoning pluginLanes,
  //     AND even if a cross-chat delayed response enters pluginLanes via chat_context_mismatch, returning to Room A is NEVER hijacked by Tier 5A-Exact!
  const roomASys = '# Setting RoomA\nYou are the sci-fi captain narrator in Room A space station.';
  const roomABody1 = JSON.stringify({
    systemInstruction: { parts: [{ text: roomASys }] },
    contents: [
      { role: 'user', parts: [{ text: '우리는 안드로메다 정거장 도킹 게이트에 도착해 산소 압력을 점검했다.' }] },
      { role: 'model', parts: [{ text: '관제실 모니터에 녹색 신호가 점등되며 에어록이 서서히 열렸다.' }] },
    ],
  });
  const roomABody2 = JSON.stringify({
    systemInstruction: { parts: [{ text: roomASys }] },
    contents: [
      { role: 'user', parts: [{ text: '우리는 안드로메다 정거장 도킹 게이트에 도착해 산소 압력을 점검했다.' }] },
      { role: 'model', parts: [{ text: '관제실 모니터에 녹색 신호가 점등되며 에어록이 서서히 열렸다.' }] },
      { role: 'user', parts: [{ text: '엔진실로 내려가 반물질 코어 냉각 밸브를 직접 확인하자.' }] },
    ],
  });
  const roomABody3 = JSON.stringify({
    systemInstruction: { parts: [{ text: roomASys }] },
    contents: [
      { role: 'user', parts: [{ text: '우리는 안드로메다 정거장 도킹 게이트에 도착해 산소 압력을 점검했다.' }] },
      { role: 'model', parts: [{ text: '관제실 모니터에 녹색 신호가 점등되며 에어록이 서서히 열렸다.' }] },
      { role: 'user', parts: [{ text: '엔진실로 내려가 반물질 코어 냉각 밸브를 직접 확인하자.' }] },
      { role: 'model', parts: [{ text: '냉각수 게이지가 위험 수위를 가리키며 경고음이 울렸다.' }] },
      { role: 'user', parts: [{ text: '보조 냉각 펌프를 수동으로 가동하고 차단기를 내린다.' }] },
    ],
  });
  const roomBSys = '# Setting RoomB\nYou are the medieval detective narrator in Room B.';
  const roomBBody = JSON.stringify({
    systemInstruction: { parts: [{ text: roomBSys }] },
    contents: [
      { role: 'user', parts: [{ text: '시계탑 지하 서고의 청동 자물쇠를 열자 낡은 양피지 지도가 드러났다.' }] },
      { role: 'model', parts: [{ text: '그녀는 촛불을 가까이 대며 지도에 적힌 라틴어 암호를 천천히 읽어 내려갔다.' }] },
    ],
  });
  const roomBChatObj = {
    id: 'roomB',
    message: [
      { role: 'user', data: '시계탑 지하 서고의 청동 자물쇠를 열자 낡은 양피지 지도가 드러났다.' },
      { role: 'char', data: '<thought>internal</thought>그녀는 촛불을 가까이 대며 지도에 적힌 라틴어 암호를 천천히 읽어 내려갔다.' },
    ],
  };
  const roomAChatObj = {
    id: 'roomA',
    message: [
      { role: 'user', data: '우리는 안드로메다 정거장 도킹 게이트에 도착해 산소 압력을 점검했다.' },
      { role: 'char', data: '관제실 모니터에 녹색 신호가 점등되며 에어록이 서서히 열렸다.' },
      { role: 'user', data: '엔진실로 내려가 반물질 코어 냉각 밸브를 직접 확인하자.' },
    ],
  };
  const storeMix = core.createSessionStore();
  core.ingestFetchLogs(
    storeMix,
    [
      { url: carbonUrl, status: 200, timestamp: t0 + 300000, body: roomBBody, response: okGem },
      { url: carbonUrl, status: 200, timestamp: t0 + 60000, body: roomABody2, response: okGem },
      { url: carbonUrl, status: 200, timestamp: t0, body: roomABody1, response: okGem },
    ],
    'c1:roomB',
    { chatObj: roomBChatObj, assistReplacerActive: false, nowMs: t0 + 305000 }
  );
  assert.equal(storeMix.pluginLanes.size, 0, 'Prior foreign-room Main turns in mixed backfill must NOT pollute pluginLanes');

  // Even if non-backfill delayed Room A log lands while user is in Room B -> enters pluginLanes via chat_context_mismatch,
  // returning to Room A in Assist-OFF MUST still stay Main (never permanently hijacked by Tier 5A-Exact)!
  const storeDelayedCross = core.createSessionStore();
  storeDelayedCross.hasInitialBackfill = true;
  core.ingestFetchLogs(
    storeDelayedCross,
    [{ url: carbonUrl, status: 200, timestamp: t0 + 310000, body: roomABody2, response: okGem }],
    'c1:roomB',
    { chatObj: roomBChatObj, assistReplacerActive: false, nowMs: t0 + 315000 }
  );
  assert.equal(storeDelayedCross.pluginLanes.size, 1);
  core.ingestFetchLogs(
    storeDelayedCross,
    [{ url: carbonUrl, status: 200, timestamp: t0 + 360000, body: roomABody3, response: okGem }],
    'c1:roomA',
    { chatObj: roomAChatObj, assistReplacerActive: false, nowMs: t0 + 365000 }
  );
  assert.equal(
    storeDelayedCross.mainHistory.filter((h) => h.chatKey === 'c1:roomA').length,
    1,
    'Returning to Room A with matching chatObj must NOT be permanently hijacked by cross-room chat_context_mismatch plugin lane'
  );

  // (4) Idle rescans 2h after last log must NOT corrupt sticky _clockHealthy!
  const storeIdleClk = core.createSessionStore();
  storeIdleClk.hasInitialBackfill = true;
  core.ingestFetchLogs(storeIdleClk, [{ url: carbonUrl, status: 200, timestamp: t0, body: roomBBody, response: okGem }], 'c1:roomB', { nowMs: t0 + 1000 });
  assert.equal(storeIdleClk._clockHealthy, true);
  core.ingestFetchLogs(storeIdleClk, [{ url: carbonUrl, status: 200, timestamp: t0, body: roomBBody, response: okGem }], 'c1:roomB', { nowMs: t0 + 7200000 });
  core.ingestFetchLogs(storeIdleClk, [{ url: carbonUrl, status: 200, timestamp: t0, body: roomBBody, response: okGem }], 'c1:roomB', { nowMs: t0 + 7260000 });
  assert.equal(storeIdleClk._clockHealthy, true, 'Idle rescans of unchanged old fetchLogs must NOT break _clockHealthy');
  assert.equal(storeIdleClk._clockSkewStreak, 0);

  // (5) buildChatObjDialogueFingerprint caps scan to newest 16 messages (preventing ancient sliding-window messages from causing false mismatch on short recent chats)
  const ancientLongMsgs = [
    { role: 'user', data: '아주 오래전 슬라이딩 윈도우 밖으로 밀려난 첫 번째 장문 프롤로그 대사입니다.' },
    { role: 'char', data: '아주 오래전 슬라이딩 윈도우 밖으로 밀려난 두 번째 장문 응답 대사입니다.' },
  ];
  for (let i = 0; i < 16; i++) {
    ancientLongMsgs.push({ role: i % 2 === 0 ? 'user' : 'char', data: '응' });
  }
  const shortRecentSig = core.buildChatObjDialogueFingerprint({ id: 'short-win', message: ancientLongMsgs });
  assert.equal(shortRecentSig.usableCount, 0, 'Ancient messages beyond last 16 turns must not inflate usableCount');

  // (6) Assist ON post-consume same-model unknown multi-turn OOC agent (short room where chatMatch is unknown) is still isolated via before_request_mismatch!
  const storePostConsume = core.createSessionStore();
  storePostConsume.hasInitialBackfill = true;
  const hintPC = { modelHint: 'xcustom:::gem-pc', ts: t0, consumedSlotId: '', emitSig };
  core.ingestFetchLogs(
    storePostConsume,
    [{ url: carbonUrl, status: 200, timestamp: t0 + 1000, body: main429Body, response: okGem }],
    'c1:rPC',
    { observedModelHintRec: hintPC, assistReplacerActive: true, nowMs: t0 + 2000 }
  );
  assert.ok(Boolean(hintPC.consumedSlotId), 'Main turn consumes hintRec');
  const postConsumeOocBody = JSON.stringify({
    systemInstruction: { parts: [{ text: 'SILENT_OOC_CRITIC_V2: Discuss scene tension out of character.' }] },
    contents: [
      { role: 'user', parts: [{ text: 'OOC: How is the tension curve?' }] },
      { role: 'model', parts: [{ text: 'OOC: Tension is rising steadily.' }] },
      { role: 'user', parts: [{ text: 'OOC: Suggest next twist.' }] },
    ],
  });
  core.ingestFetchLogs(
    storePostConsume,
    [
      { url: carbonUrl, status: 200, timestamp: t0 + 8000, body: postConsumeOocBody, response: okGem },
      { url: carbonUrl, status: 200, timestamp: t0 + 1000, body: main429Body, response: okGem },
    ],
    'c1:rPC',
    { observedModelHintRec: hintPC, assistReplacerActive: true, nowMs: t0 + 10000 }
  );
  assert.equal(storePostConsume.mainHistory.length, 1, 'Post-consume same-model OOC agent must NOT pollute mainHistory');
  assert.equal(storePostConsume.pluginLanes.size, 1);
  assert.equal([...storePostConsume.pluginLanes.values()][0].history[0].auxReason, 'before_request_mismatch');

  // (7) Cross-room globalEntry hint isolation & 3s fast Flash in-flight transition deadzone guard
  const storeCrossGlobal = {
    mainHistory: [
      { isError: false, isLikelyMain: true, chatKey: 'c1:roomB', model: 'gemini-4-carbon', format: 'gemini', observedModelHint: '' },
      { isError: false, isLikelyMain: true, chatKey: 'c1:roomA', model: 'gemini-4-carbon', format: 'gemini', observedModelHint: 'xcustom:::roomA-only' },
    ],
  };
  const ctxCrossGlobal = core.resolveAssistModelContext(storeCrossGlobal, 'c1:roomC', null, { modelHint: 'xcustom:::roomC-new', formatHint: '' });
  assert.equal(ctxCrossGlobal.source, 'global_history', 'Room B unhinted globalEntry must not falsely inherit Room A slot ID and reject global_history');

  const dzDiag = { detected: true, level: 'confirmed', deadzoneTokens: 2049, prevTailEstTokens: 8000, summary: 'deadzone' };
  const fastFlashTurn = { id: 'ff-1', ts: t0 + 2000, chatKey: 'c1:rFF', isError: false };
  const fastFlashHist = [
    { ts: t0 + 5000, chatKey: 'c1:rFF', status: 'applied', trailingPostEstTokens: 3100, staticAnchorPromotedCount: 0 }, // Turn N+1 sent 3s later!
    { ts: t0 + 1000, chatKey: 'c1:rFF', status: 'applied', trailingPostEstTokens: 150, staticAnchorPromotedCount: 1 }, // Turn N transition!
  ];
  const matchedFast = core.findAssistTransitionMatch(fastFlashTurn, dzDiag, fastFlashHist);
  assert.ok(matchedFast && matchedFast.trailingPostEstTokens === 150, 'Fast 3s next-turn in-flight record must be skipped in favor of Turn N');

  // (8) VM Runtime E2E:
  //   (a) Same (ci, chi) chat delete+recreate (chat.id flips room1 -> chat-new while pair stays 0:0) MUST resync chatKey in scanFetchLogsNow
  //       so Turn 1 log binds under chat-new (not stale room1) and Turn 2 immediately resolves observedModelHint -> applied!
  //   (b) Interleaved aux_plugin_prompt through beforeRequest MUST NOT wipe lastAssistEmitSnapByChat (post-assist drift detection stays alive)!
  const origDateNow157 = Date.now;
  let fakeNow157 = t0;
  Date.now = () => fakeNow157;
  let hResync = null;
  try {
    hResync = createMockRuntimeHarness({
      startNow: t0,
      initialPluginStorage: {
        anchan_cache_guard_assist_v1: JSON.stringify({
          version: 1,
          config: {
            enabled: true,
            modelScope: 'gemini',
            modules: { lorebookAnchor: true, tailRelocation: true, quantizedWindow: false, systemFreeze: false, promoteStaticToSystem: false },
          },
          chatStates: {},
        }),
      },
      chatObj: {
        message: [
          { role: 'user', data: '새로운 채팅방에서 첫 번째 모험을 시작하며 낡은 지도를 펼쳤다.' },
          { role: 'char', data: '안내인은 지도에 표시된 북쪽 숲의 유적지를 가리키며 고개를 끄덕였다.' },
        ],
      },
      cbsVars: { model: 'xcustom:::slot-resync-157', format: '' },
    });
    await hResync.bootSettle();
    // 1) Initial scan caches cachedChatIdxPair = '0:0' with lastKnownChatKey = 'char1:room1'
    await hResync.triggerScanViaOutputHook();
    await hResync.advanceTime(400);

    // 2) Delete+recreate chat at the EXACT same (0, 0) index -> chat.id changes room1 -> chat-new!
    hResync.setActiveRoom(0, 0, 'char1', 'chat-new');

    const giantLore157 = 'Static World Codex Section: ' + 'Ancient fortress stone pillar lore entry. '.repeat(90);
    const makeResyncMsgs = (uText) => [
      { role: 'system', content: 'Fresh adventure narrator system rules.' },
      { role: 'user', content: '# Overall\n' + 'Stable character profile. '.repeat(120) },
      { role: 'assistant', removable: true, memo: 'm1', content: '안내인은 지도에 표시된 북쪽 숲의 유적지를 가리키며 고개를 끄덕였다.' },
      { role: 'user', removable: true, memo: 'm2', content: '새로운 채팅방에서 첫 번째 모험을 시작하며 낡은 지도를 펼쳤다.' },
      { role: 'assistant', removable: true, memo: 'm3', content: '유적지 입구의 이끼 낀 석문이 천천히 모습을 드러냈다.' },
      { role: 'system', content: giantLore157 },
      { role: 'user', removable: true, memo: 'm4', content: uText },
    ];

    // Turn 1 cold start on chat-new (stores hintRec under char1:chat-new, skips with model_unknown_wait)
    fakeNow157 = t0 + 10000;
    const outResync1 = await hResync.runBeforeRequest(makeResyncMsgs('우리는 횃불을 들고 유적지 입구로 향했다.'));
    assert.equal(outResync1.length, 7, 'Turn 1 cold start on xcustom slot skips cleanly');

    // Simulate scanFetchLogsNow running when cachedChatIdxPair='0:0' still had stale chatKey='char1:room1':
    // First switch back to stale cache simulation by priming room1 then flipping id right before scan!
    hResync.setFetchLogs([
      {
        url: carbonUrl,
        status: 200,
        timestamp: fakeNow157 + 1000,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: 'Fresh adventure narrator system rules.' }] },
          contents: [
            { role: 'user', parts: [{ text: '# Overall\n' + 'Stable character profile. '.repeat(120) }] },
            { role: 'model', parts: [{ text: '안내인은 지도에 표시된 북쪽 숲의 유적지를 가리키며 고개를 끄덕였다.' }] },
            { role: 'user', parts: [{ text: '새로운 채팅방에서 첫 번째 모험을 시작하며 낡은 지도를 펼쳤다.' }] },
            { role: 'model', parts: [{ text: '유적지 입구의 이끼 낀 석문이 천천히 모습을 드러냈다.' }] },
            { role: 'user', parts: [{ text: '우리는 횃불을 들고 유적지 입구로 향했다.' }] },
          ],
        }),
        response: okGem,
      },
    ]);
    await hResync.triggerScanViaOutputHook();
    await hResync.advanceTime(600);

    // Turn 2 on chat-new MUST resolve observedModelHint from chat-new and apply assist!
    fakeNow157 += 10000;
    const outResync2 = await hResync.runBeforeRequest(makeResyncMsgs('석문 안쪽의 룬 문자를 횃불로 비춰 보았다.'));
    const applied2 = outResync2.some((m) => typeof m.memo === 'string' && (m.memo.includes('static_anchor') || m.memo === 'anchan_assist_tail'));
    assert.equal(applied2, true, 'Turn 2 on recreated chat-new must apply assist (proving chatKey resynced & hintRec bound under chat-new)');

    // Interleaved aux_plugin_prompt via beforeRequest MUST NOT delete lastAssistEmitSnapByChat!
    await hResync.runBeforeRequest([
      { role: 'system', content: '<AD_IDENTITY version="1">Auxiliary director</AD_IDENTITY>' },
      { role: 'user', content: 'OOC aux check' },
    ]);
    const promoBefore = hResync.replacerEvents.filter((e) => e.op === 'add').length;
    // Now Turn 2's actual HTTP log arrives with a post-An-chan injected LTM block -> drift detector MUST still fire & promote replacer!
    hResync.setFetchLogs([
      {
        url: carbonUrl,
        status: 200,
        timestamp: fakeNow157 + 1000,
        body: JSON.stringify({
          systemInstruction: {
            parts: [
              {
                text:
                  'Fresh adventure narrator system rules.\n' +
                  '[Archive Center: records of earlier turns]\n' +
                  'Injected by a trailing LTM plugin after An-chan beforeRequest ran. '.repeat(20),
              },
            ],
          },
          contents: [
            { role: 'user', parts: [{ text: '# Overall\n' + 'Stable character profile. '.repeat(120) }] },
            { role: 'model', parts: [{ text: '안내인은 지도에 표시된 북쪽 숲의 유적지를 가리키며 고개를 끄덕였다.' }] },
            { role: 'user', parts: [{ text: '새로운 채팅방에서 첫 번째 모험을 시작하며 낡은 지도를 펼쳤다.' }] },
            { role: 'model', parts: [{ text: '유적지 입구의 이끼 낀 석문이 천천히 모습을 드러냈다.' }] },
            { role: 'user', parts: [{ text: '석문 안쪽의 룬 문자를 횃불로 비춰 보았다.' }] },
          ],
        }),
        response: okGem,
      },
    ]);
    await hResync.triggerScanViaOutputHook();
    await hResync.advanceTime(600);
    const promoAfter = hResync.replacerEvents.filter((e) => e.op === 'add').length;
    assert.ok(promoAfter > promoBefore, 'Interleaved aux_plugin_prompt must NOT wipe lastAssistEmitSnapByChat; post-assist LTM drift promotion must still fire');

    // Also test pure Assist-OFF/no-beforeRequest chat.id flip at same (0, 0) index before scanFetchLogsNow:
    hResync.setActiveRoom(0, 0, 'char1', 'chat-brand-new');
    hResync.setFetchLogs([
      {
        url: carbonUrl,
        status: 200,
        timestamp: fakeNow157 + 15000,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: 'Brand new chat at same index 0:0.' }] },
          contents: [
            { role: 'user', parts: [{ text: '새로운 채팅방에서 첫 번째 모험을 시작하며 낡은 지도를 펼쳤다.' }] },
            { role: 'model', parts: [{ text: '안내인은 지도에 표시된 북쪽 숲의 유적지를 가리키며 고개를 끄덕였다.' }] },
          ],
        }),
        response: okGem,
      },
    ]);
    await hResync.triggerScanViaOutputHook();
    await hResync.advanceTime(600);
    await hResync.openDashboard();
    await hResync.flushMicrotasks();
    const html = hResync.mockDocument.body.innerHTML;
    assert.ok(html.includes('gemini-4-carbon'), 'Recreated chat-brand-new at same (0, 0) index must resync chatKey inside scanFetchLogsNow');
    assert.equal(html.includes('다른 채팅방'), false, 'Recreated chat-brand-new must NOT show empty cross-chat fallback');
  } finally {
    Date.now = origDateNow157;
    if (hResync) await hResync.triggerUnload();
  }
});

// T158. [v0.7.5 적대적 2차 프라이버시 감사] 헤더/XML속성/브래킷/system RP 차단 + 플러그인 opt-in LTM effRole 강등 + 이스케이프URL/다중이스케이프JSON/IPv4-mapped IPv6/Punycode·비ASCII/risu-auth/단독token 마스킹
test('T158: v0.7.5 second-pass privacy red-team closures — MD/XML-attr/bracket/system RP sealing, plugin opt-in LTM effRole, escaped URL/nested JSON/IPv4-mapped IPv6/Punycode/risu-auth/token redaction', () => {
  // (1) sanitizeStructuralHeaderHint & sanitizeStructuralSnippetForExport seal all remaining RP prose leak paths
  assert.equal(core.sanitizeStructuralHeaderHint('## Memory: 어젯밤 민수가 아리아에게 비밀을 털어놓았다', 'user'), '## Memory');
  assert.equal(core.sanitizeStructuralHeaderHint('## User input: 비밀 실명 홍길동 010-1234-5678', 'user'), '## User input');
  assert.equal(core.sanitizeStructuralHeaderHint('### Note: 비밀번호와 개인 메모', 'user'), '### Note');
  assert.equal(core.sanitizeStructuralHeaderHint('<summary title="어젯밤 침실 비밀 밀회">본문', 'user'), '<summary>');
  assert.equal(core.sanitizeStructuralHeaderHint('<Past Events note="민수 배신 비밀 줄거리">본문', 'model'), '<Past Events>');
  assert.equal(core.sanitizeStructuralHeaderHint('"다시는 놓지 않을게." 민수가 아리아의 손을 잡았다.', 'system'), '');
  assert.equal(core.sanitizeStructuralHeaderHint('민수는 조용히 창문을 닫았다.', 'system'), '');
  assert.equal(core.sanitizeStructuralHeaderHint('Policy Rules', 'system'), 'Policy Rules');
  assert.equal(core.sanitizeStructuralHeaderHint('[Archive Center: 어젯밤 민수가 아리아와 키스한 비밀 기억]', 'user'), '[Archive Center]');
  assert.equal(
    core.sanitizeStructuralHeaderHint('[Archive Center: records of earlier turns | abc]', 'user'),
    '[Archive Center: records of earlier turns | abc]'
  );
  assert.equal(
    core.sanitizeStructuralSnippetForExport('<turn_reference id="5">민수가 아리아에게 비밀고백함</turn_reference>', 'user'),
    '<turn_reference>'
  );
  assert.equal(
    core.sanitizeStructuralSnippetForExport('<turn_reference id="5">summary</turn_reference>', 'user'),
    '<turn_reference id="5">summary</turn_reference>'
  );
  assert.equal(core.isSafeStructuralSnippet('system: 비밀 RP 본문이 여기에 있다', 'model'), false);
  assert.equal(core.isSafeStructuralSnippet('system: # Setting 유서', 'model'), true);

  // (2) Plugin opt-in includePluginDiffSnippets: true on dynamic_memory system diff & segmentCount: 0 main system diff must NEVER leak RP prose!
  const cfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: false, ttlMode: 'auto' };
  const pEntry = {
    id: 'p158',
    ts: 1765610000000,
    chatKey: 'c1:r158',
    urlHost: 'generativelanguage.googleapis.com',
    status: 200,
    isError: false,
    isReroll: false,
    format: 'gemini',
    model: 'gemini-4-hydrogen',
    streamRequested: false,
    cacheControlCount: 0,
    segmentCount: 6,
    totalChars: 10000,
    estTokens: 4000,
    laneKind: 'plugin',
    isLikelyMain: false,
    usage: { found: true, promptTokens: 4000, cachedTokens: 0, outputTokens: 100, hitPct: 0 },
    diff: {
      comparable: true,
      prefixMatchPct: 50,
      samePrefixChars: 5000,
      prevTotalChars: 10000,
      currTotalChars: 10000,
      causeCode: 'dynamic_memory',
      causeLabel: '동적 메모리 변경',
      firstDiff: {
        segIndex: 0,
        role: 'system',
        label: 'System Instruction',
        charOffset: 0,
        prevSnippet: '[Archive Center: SECRET_PLUGIN_SYS_LTM_PREV_RP]\nbody1',
        currSnippet: '# Memory: SECRET_PLUGIN_SYS_LTM_CURR_RP\nbody2',
      },
      segmentMap: [],
    },
  };
  const pLane = { laneId: 'plugin:aux:158', displayName: '플러그인', model: 'gemini-4-hydrogen', format: 'gemini', history: [pEntry] };
  const pSt = core.evaluateGuardStatus([pEntry], cfg, 'c1:r158', { scope: 'plugin', lane: pLane });
  const pMd = core.buildAiConsultExport([pEntry], pSt, cfg, 'c1:r158', null, {
    scope: pLane.laneId,
    lane: pLane,
    includePluginDiffSnippets: true,
  });
  assert.equal(pMd.includes('SECRET_PLUGIN_SYS_LTM_PREV_RP'), false, 'Plugin opt-in dynamic_memory system diff must not leak RP prose');
  assert.equal(pMd.includes('SECRET_PLUGIN_SYS_LTM_CURR_RP'), false);

  const zeroSegMain = {
    ...pEntry,
    id: 'm158-z',
    laneKind: 'main',
    isLikelyMain: true,
    segmentCount: 0,
    diff: {
      ...pEntry.diff,
      causeCode: 'prefix_mutated',
      firstDiff: { segIndex: 0, role: 'system', label: 'System', charOffset: 0, prevSnippet: 'SECRET_ZERO_SEG_PREV', currSnippet: 'SECRET_ZERO_SEG_CURR' },
    },
  };
  const mSt = core.evaluateGuardStatus([zeroSegMain], cfg, 'c1:r158');
  const mMd = core.buildAiConsultExport([zeroSegMain], mSt, cfg, 'c1:r158', null, { scope: 'main' });
  assert.equal(mMd.includes('SECRET_ZERO_SEG_PREV'), false, 'segmentCount 0/undefined must not bypass 1-seg system snippet protection');
  assert.equal(mMd.includes('SECRET_ZERO_SEG_CURR'), false);

  // (3) redactSensitiveText seals escaped URLs, multi-escaped JSON secrets, bare IPv4-mapped IPv6, Punycode & non-ASCII host:port, risu-auth, x-* headers, and standalone quoted token/auth while avoiding false positives
  const redIn = [
    'https:\\/\\/my-secret-proxy.com\\/v1\\/chat',
    'wss:\\/\\/secret-ws.example.org\\/stream',
    '\\\\\\"api_key\\\\\\":\\\\\\"superSecret9999\\\\\\"',
    'ECONNREFUSED ::ffff:203.0.113.5',
    'connect myproxy.xn--3e0b707e:8443/v1',
    'connect 내프록시.한국:8443/v1',
    'risu-auth: myRisuSecretToken999',
    '{"token":"secretOpaqueToken98765"}',
    'x-custom-api-key: customSecret8888',
    'SAFE_META {"token": 1024, "max-my-token": "keep_me_ok"}',
  ].join(' | ');
  const redOut = core.redactSensitiveText(redIn);
  for (const leak of [
    'my-secret-proxy.com',
    'secret-ws.example.org',
    'superSecret9999',
    '203.0.113.5',
    'xn--3e0b707e',
    '내프록시.한국',
    'myRisuSecretToken999',
    'secretOpaqueToken98765',
    'customSecret8888',
  ]) {
    assert.equal(redOut.includes(leak), false, `redactSensitiveText must mask: ${leak}`);
  }
  assert.ok(redOut.includes('"token": 1024'), 'Numeric token counts must not be mangled');
  assert.ok(redOut.includes('keep_me_ok'), 'Non-x-prefixed key max-my-token must not false-positive');

  // (4) summarizeUnrecognizedLog masks Vertex /endpoints/, /tunedModels/, /cachedContents/
  const unrecEp = core.summarizeUnrecognizedLog({
    url: 'https://us-east4-aiplatform.googleapis.com/v1/projects/sec-proj/locations/us-east4/endpoints/987654321:predict',
    status: 400,
    body: '{}',
  });
  assert.equal(unrecEp.includes('sec-proj'), false);
  assert.equal(unrecEp.includes('987654321'), false);
});

// T159. [v0.7.6] Vercel AI Gateway 등 OpenAI 호환 게이트웨이의 cache_creation_input_tokens 병기 시 sse_no_usage 오인 방지
test('T159: v0.7.6 OpenAI-compatible gateway usage with Anthropic cache_* fields routes to OpenAI branch cleanly', () => {
  // (1) Exact Vercel AI Gateway streaming final chunk reported in the field
  const vercelSse = [
    'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","model":"google/gemini-4-carbon","choices":[{"index":0,"delta":{"content":"hello"},"finish_reason":null}]}',
    'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","model":"google/gemini-4-carbon","choices":[],"usage":{"prompt_tokens":93799,"completion_tokens":3792,"total_tokens":97591,"prompt_tokens_details":{"cached_tokens":90350},"completion_tokens_details":{"reasoning_tokens":1116},"cache_creation_input_tokens":0}}',
    'data: [DONE]',
  ].join('\n');
  const uVercel = core.parseResponseUsage(vercelSse);
  assert.equal(uVercel.mode, 'measured_sse', 'Vercel AI Gateway SSE must NOT fall back to sse_no_usage');
  assert.equal(uVercel.found, true);
  assert.equal(uVercel.providerType, 'openai');
  assert.equal(uVercel.promptTokens, 93799);
  assert.equal(uVercel.cachedTokens, 90350);
  assert.equal(uVercel.cacheCreationTokens, 0);
  assert.equal(uVercel.outputTokens, 3792);
  assert.equal(uVercel.thoughtTokens, 1116);
  assert.equal(uVercel.hitPct, 96.3);

  // (2) OpenAI ChatCompletion proxy serving Claude with top-level cache_read_input_tokens + non-zero cache_creation_input_tokens
  const hybridProxyJson = JSON.stringify({
    model: 'anthropic/claude-sonnet-4-6',
    usage: {
      prompt_tokens: 50000,
      completion_tokens: 400,
      cache_read_input_tokens: 42000,
      cache_creation_input_tokens: 3000,
    },
  });
  const uHybrid = core.parseResponseUsage(hybridProxyJson);
  assert.equal(uHybrid.mode, 'measured_json');
  assert.equal(uHybrid.found, true);
  assert.equal(uHybrid.providerType, 'openai');
  assert.equal(uHybrid.promptTokens, 50000);
  assert.equal(uHybrid.cachedTokens, 42000);
  assert.equal(uHybrid.cacheCreationTokens, 3000);
  assert.equal(uHybrid.outputTokens, 400);
  assert.equal(uHybrid.hitPct, 84.0);

  // (3) OpenAI Responses API shape (input_tokens + input_tokens_details) with extra cache_creation_input_tokens: 0
  const responsesHybrid = JSON.stringify({
    model: 'gpt-5',
    response: {
      usage: {
        input_tokens: 50000,
        output_tokens: 500,
        input_tokens_details: { cached_tokens: 45000 },
        output_tokens_details: { reasoning_tokens: 120 },
        cache_creation_input_tokens: 0,
      },
    },
  });
  const uResp = core.parseResponseUsage(responsesHybrid);
  assert.equal(uResp.mode, 'measured_json');
  assert.equal(uResp.found, true);
  assert.equal(uResp.providerType, 'openai');
  assert.equal(uResp.promptTokens, 50000);
  assert.equal(uResp.cachedTokens, 45000);
  assert.equal(uResp.outputTokens, 500);
  assert.equal(uResp.thoughtTokens, 120);
  assert.equal(uResp.hitPct, 90.0);

  // (4) Pure Anthropic SSE regression guard (no OpenAI fields -> stays anthropic and sums base+read+create)
  const pureAnthSse = [
    'data: {"type":"message_start","message":{"model":"claude-sonnet-4-6","usage":{"input_tokens":500,"cache_creation_input_tokens":1500,"cache_read_input_tokens":8000,"output_tokens":1}}}',
    'data: {"type":"message_delta","usage":{"output_tokens":320}}',
  ].join('\n');
  const uAnth = core.parseResponseUsage(pureAnthSse);
  assert.equal(uAnth.mode, 'measured_sse');
  assert.equal(uAnth.providerType, 'anthropic');
  assert.equal(uAnth.promptTokens, 10000);
  assert.equal(uAnth.cachedTokens, 8000);
  assert.equal(uAnth.cacheCreationTokens, 1500);
  assert.equal(uAnth.outputTokens, 320);
  assert.equal(uAnth.hitPct, 80.0);
});

// T160. [v0.7.7] M4 외부 LTM(AC2 등) 대량 요약 컷 이중 절삭 + inferredCeilingTokens 오염 방지 및 진짜 네이티브 오버플로 보존
test('T160: v0.7.7 M4 protects against external LTM (AC2) bulk summary cuts without poisoning inferredCeilingTokens while preserving native overflow trims', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfgM4 = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: false, tailRelocation: false, quantizedWindow: true, systemFreeze: false },
  };
  const turnPad = 'Narrative scene detail for long roleplay continuity. '.repeat(130); // ~6890 chars (~1720 tok/turn)
  const fullChat = Array.from({ length: 64 }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'char',
    chatId: `ac2_m_${i}`,
    data: `Turn ${i}: ${turnPad}`,
  }));
  const toPromptMsgs = (slice) =>
    slice.map((m) => ({
      role: m.role === 'char' ? 'assistant' : 'user',
      memo: m.chatId,
      removable: true,
      content: m.data,
    }));

  // 1) Turn 1: 60 turns (~103K tokens) -> records prevTotalBeforeTokens without trimming
  const t1 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: 'Static System Prompt.' }, ...toPromptMsgs(fullChat.slice(0, 60))],
    {
      type: 'model',
      chatKey: 'c:ac2cut',
      assistConfig: cfgM4,
      chatState: core.createEmptyChatAssistState(),
      modelCtx: gem,
      chatObj: { id: 'ac2cut', message: fullChat.slice(0, 60) },
    }
  );
  assert.equal(t1.telemetry.windowTrimmedCount, 0);
  assert.ok(
    t1.nextChatState.prevTotalBeforeTokens >= 90000,
    `Expected Turn 1 prevTotalBeforeTokens >= 90K, got ${t1.nextChatState.prevTotalBeforeTokens}`
  );

  // 2) Turn 2: AC2 summarizes and cuts front 36 turns (60 -> 26 turns, ~103K -> ~48K) + injects AC2 block
  const ac2SummaryMsg = {
    role: 'system',
    content: '[Archive Center: records of earlier turns | T0-T35]\n- Summary of chapters 1 to 36.\n' + 'Summary detail. '.repeat(120),
  };
  const t2 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: 'Static System Prompt.' }, ac2SummaryMsg, ...toPromptMsgs(fullChat.slice(36, 62))],
    {
      type: 'model',
      chatKey: 'c:ac2cut',
      assistConfig: cfgM4,
      chatState: t1.nextChatState,
      modelCtx: gem,
      chatObj: { id: 'ac2cut', message: fullChat.slice(0, 62) },
    }
  );
  assert.equal(t2.telemetry.windowSkippedLtmCut, true, 'External LTM (AC2) bulk cut must set skippedLtmCut=true');
  assert.equal(t2.telemetry.windowTrimmedCount, 0, 'M4 must NOT double-trim after AC2 bulk summary cut');
  assert.equal(t2.telemetry.windowChunkStepFired, false, 'M4 must NOT fire reactive chunk step on AC2 bulk cut');
  assert.equal(t2.nextChatState.inferredCeilingTokens, null, 'M4 must NOT poison inferredCeilingTokens with post-cut lower token count');
  assert.ok(
    t2.nextChatState.prevTotalBeforeTokens >= 35000 && t2.nextChatState.prevTotalBeforeTokens < 75000,
    `prevTotalBeforeTokens should update to post-cut size (~45K), got ${t2.nextChatState.prevTotalBeforeTokens}`
  );

  // 3) Legacy state migration guard (prevTotalBeforeTokens === null, prevChatCount >= 12, bulk drop >= 5 turns)
  const legacyState = {
    ...t1.nextChatState,
    prevTotalBeforeTokens: null,
  };
  const tLegacy = core.applyImplicitCacheAssist(
    [{ role: 'system', content: 'Static System Prompt.' }, ...toPromptMsgs(fullChat.slice(36, 62))],
    {
      type: 'model',
      chatKey: 'c:ac2legacy',
      assistConfig: cfgM4,
      chatState: legacyState,
      modelCtx: gem,
      chatObj: { id: 'ac2legacy', message: fullChat.slice(0, 62) },
    }
  );
  assert.equal(tLegacy.telemetry.windowSkippedLtmCut, true, 'Legacy state without prevTotalBeforeTokens must still guard bulk front cut');
  assert.equal(tLegacy.telemetry.windowTrimmedCount, 0);
  assert.equal(tLegacy.nextChatState.inferredCeilingTokens, null);

  // 4) Subsequent genuine native RisuAI sliding overflow (front shifts by 1-2 turns, total tokens maintained/increased) MUST still trim normally!
  const t3Overflow = core.applyImplicitCacheAssist(
    [{ role: 'system', content: 'Static System Prompt.' }, ac2SummaryMsg, ...toPromptMsgs(fullChat.slice(37, 64))],
    {
      type: 'model',
      chatKey: 'c:ac2cut',
      assistConfig: cfgM4,
      chatState: t2.nextChatState,
      modelCtx: gem,
      chatObj: { id: 'ac2cut', message: fullChat.slice(0, 64) },
    }
  );
  assert.equal(t3Overflow.telemetry.windowSkippedLtmCut, false, 'Genuine 1-turn native overflow must NOT be skipped as LTM cut');
  assert.equal(t3Overflow.telemetry.windowChunkStepFired, true, 'Genuine native overflow must fire quantized chunk trim');
  assert.ok(t3Overflow.telemetry.windowTrimmedCount > 0, 'Genuine native overflow must trim oldest chunk');
  assert.ok(
    t3Overflow.nextChatState.inferredCeilingTokens >= 8000,
    `Genuine native overflow must learn inferredCeilingTokens, got ${t3Overflow.nextChatState.inferredCeilingTokens}`
  );
});

// T161. [v0.7.7] redactSensitiveText 브래킷 IPv6 정규식 오탐 차단([88276]/[11719]/[dead]/[18:44:07] 보존) + 실제 IPv6 전 유형 마스킹
test('T161: v0.7.7 redactSensitiveText preserves bracket numbers/hex/timestamps while masking all real bracket IPv6 formats', () => {
  const sample = [
    'lens: [88276]→[11719]',
    'tag=[dead]',
    'time=[18:44:07]',
    'a=[::1]',
    'b=[::1]:8080/v1',
    'c=[fe80::1%eth0]',
    'd=[2001:db8::1]',
    'e=[2001:db8::1]:8080/v1',
    'f=[::ffff:192.168.1.1]:443',
    'g=[::ffff:10.0.0.1]:443',
  ].join(' | ');
  const out = core.redactSensitiveText(sample);

  // Must preserve non-IPv6 bracket tokens and HH:MM:SS timestamps
  assert.ok(out.includes('lens: [88276]→[11719]'), `Numeric bracket lens corrupted: ${out}`);
  assert.ok(out.includes('tag=[dead]'), `Short hex word bracket corrupted: ${out}`);
  assert.ok(out.includes('time=[18:44:07]'), `Bracket timestamp corrupted: ${out}`);

  // Must mask all real bracket IPv6 addresses cleanly (without partial [REDACTED_PRIVATE_IP] or trailing :443 leaks)
  assert.ok(out.includes('a=[REDACTED_IPV6]'), `Failed to mask [::1]: ${out}`);
  assert.ok(out.includes('b=[REDACTED_IPV6]'), `Failed to mask [::1]:8080/v1: ${out}`);
  assert.ok(out.includes('c=[REDACTED_IPV6]'), `Failed to mask [fe80::1%eth0]: ${out}`);
  assert.ok(out.includes('d=[REDACTED_IPV6]'), `Failed to mask [2001:db8::1]: ${out}`);
  assert.ok(out.includes('e=[REDACTED_IPV6]'), `Failed to mask [2001:db8::1]:8080/v1: ${out}`);
  assert.ok(out.includes('f=[REDACTED_IPV6]'), `Failed to mask [::ffff:192.168.1.1]:443 cleanly: ${out}`);
  assert.ok(out.includes('g=[REDACTED_IPV6]'), `Failed to mask [::ffff:10.0.0.1]:443 cleanly: ${out}`);
  for (const leak of ['fe80::1', 'eth0', '2001:db8', '192.168.1.1', '10.0.0.1', ':8080/v1', ':443']) {
    assert.equal(out.includes(leak), false, `IPv6 redaction leaked substring "${leak}" in: ${out}`);
  }
});

// T162. [v0.7.7] skipped -> applied 보정 전환 첫 턴(prefixMatchPct < 60%, deadzoneDiag=null) 빨간 오경보 억제 + segIndex=0 systemInstruction 파손 비은폐
test('T162: v0.7.7 suppresses red prefix/lowStreak false alarm on skipped->applied transition (segIndex>=1, deadzoneDiag=null) while never hiding segIndex=0 system breaks', () => {
  const cfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: false, ttlMode: 'auto' };
  const tNow = 1765700000000;
  const makeLowPrev = (id, dt) => ({
    id,
    ts: tNow - dt,
    chatKey: 'c1:r162',
    isLikelyMain: true,
    isError: false,
    laneKind: 'main',
    format: 'gemini',
    model: 'gemini-4-carbon',
    urlHost: 'proxy.example',
    segmentCount: 54,
    estTokens: 92000,
    totalChars: 210000,
    cacheControlCount: 0,
    usage: { found: true, promptTokens: 92000, cachedTokens: 1400, cacheCreationTokens: 0, outputTokens: 800, hitPct: 1.5, providerType: 'gemini' },
    diff: { comparable: true, causeCode: 'depth_shifted', causeLabel: 'Depth 변동', prefixMatchPct: 82, firstDiff: { segIndex: 48, role: 'user', charOffset: 0 } },
    geminiDeadzoneDiag: null,
  });

  // Case A: skipped -> applied with [pre] static anchor first insertion at #2 user #1 (segIndex=1, offset=76588, prefixMatchPct=38.3%, deadzoneDiag=null)
  // Even with 2 prior low-hit turns (lowStreak=3 >= warnStreak=3), transition turn must show green transition guidance!
  const transitionPreTurn = {
    id: 't162-trans',
    ts: tNow,
    chatKey: 'c1:r162',
    isLikelyMain: true,
    isError: false,
    laneKind: 'main',
    format: 'gemini',
    model: 'gemini-4-carbon',
    urlHost: 'proxy.example',
    segmentCount: 55,
    estTokens: 93000,
    totalChars: 212000,
    cacheControlCount: 0,
    usage: { found: true, promptTokens: 93000, cachedTokens: 1390, cacheCreationTokens: 0, outputTokens: 900, hitPct: 1.5, providerType: 'gemini' },
    diff: {
      comparable: true,
      causeCode: 'prefix_mutated',
      causeLabel: 'user #1 앞부분 변동',
      prefixMatchPct: 38.3,
      firstDiff: { segIndex: 1, role: 'user', charOffset: 76588 },
    },
    geminiDeadzoneDiag: null,
  };
  const histSkippedToApplied = [
    { ts: tNow - 4000, chatKey: 'c1:r162', status: 'applied', trailingPostEstTokens: 64, staticAnchorPromotedCount: 0, staticAnchorReplayedCount: 9, systemPromotedCount: 0 },
    { ts: tNow - 65000, chatKey: 'c1:r162', status: 'skipped', reason: 'model_unknown_wait', trailingPostEstTokens: 0 },
  ];
  const stTrans = core.evaluateGuardStatus(
    [transitionPreTurn, makeLowPrev('t162-p1', 60000), makeLowPrev('t162-p2', 120000)],
    cfg,
    'c1:r162',
    { assistHistory: histSkippedToApplied }
  );
  assert.equal(stTrans.severity, 'ok', 'First skipped->applied transition with segIndex>=1 must suppress red prefix_break & lowStreak alarms');
  assert.equal(stTrans.mood, 'idle');
  assert.equal(stTrans.pillText, '전환');
  assert.equal(stTrans.deadzoneWarn, false);
  assert.ok(stTrans.deadzoneDiag && stTrans.deadzoneDiag.transitionSuppressed === true, 'Must populate transitionSuppressed=true even when rawDeadzoneDiag is null');
  assert.equal(stTrans.deadzoneDiag.detected, false);
  assert.equal(stTrans.deadzoneDiag.level, 'transition');
  assert.equal(stTrans.deadzoneDiag.currentTailEstTokens, 64);

  // Case B: Same skipped->applied transition, BUT segIndex === 0 (system_changed) with systemPromotedCount === 0 -> MUST NOT hide real systemInstruction break!
  const sysBreakTurn = {
    ...transitionPreTurn,
    id: 't162-sysbreak',
    diff: {
      comparable: true,
      causeCode: 'system_changed',
      causeLabel: 'System Instruction 변동',
      prefixMatchPct: 38.3,
      firstDiff: { segIndex: 0, role: 'system', charOffset: 120 },
    },
  };
  const stSysBreak = core.evaluateGuardStatus([sysBreakTurn, makeLowPrev('t162-p1', 60000)], cfg, 'c1:r162', {
    assistHistory: histSkippedToApplied,
  });
  assert.equal(stSysBreak.severity, 'warn', 'segIndex===0 systemInstruction break without systemPromotedCount must still raise red alarm');
  assert.equal(stSysBreak.mood, 'angry');
  assert.equal(stSysBreak.pillText, 'PF38');
  assert.equal(stSysBreak.deadzoneDiag, null);

  // Case C: segIndex === 0 WITH systemPromotedCount > 0 (checkpoint #1 promotion) -> transition suppression allowed!
  const histSysPromoted = [
    { ts: tNow - 4000, chatKey: 'c1:r162', status: 'applied', trailingPostEstTokens: 64, staticAnchorPromotedCount: 0, systemPromotedCount: 1 },
    { ts: tNow - 65000, chatKey: 'c1:r162', status: 'skipped', reason: 'model_unknown_wait', trailingPostEstTokens: 0 },
  ];
  const stSysPromo = core.evaluateGuardStatus([sysBreakTurn, makeLowPrev('t162-p1', 60000)], cfg, 'c1:r162', {
    assistHistory: histSysPromoted,
  });
  assert.equal(stSysPromo.severity, 'ok', 'Checkpoint #1 systemPromotedCount>0 transition may suppress segIndex===0 diff');
  assert.equal(stSysPromo.deadzoneDiag?.transitionSuppressed, true);

  // Case D: Already applied -> applied with no new promotion -> segIndex === 1 prefix break MUST still raise red alarm!
  const histSteadyApplied = [
    { ts: tNow - 4000, chatKey: 'c1:r162', status: 'applied', trailingPostEstTokens: 64, staticAnchorPromotedCount: 0, promotedLoreCount: 0, systemPromotedCount: 0 },
    { ts: tNow - 65000, chatKey: 'c1:r162', status: 'applied', trailingPostEstTokens: 64, staticAnchorPromotedCount: 0, promotedLoreCount: 0, systemPromotedCount: 0 },
  ];
  const stRealBreak = core.evaluateGuardStatus([transitionPreTurn, makeLowPrev('t162-p1', 60000)], cfg, 'c1:r162', {
    assistHistory: histSteadyApplied,
  });
  assert.equal(stRealBreak.severity, 'warn', 'Steady applied->applied prefix break must NOT be suppressed');
  assert.equal(stRealBreak.mood, 'angry');
  assert.equal(stRealBreak.pillText, 'PF38');
});

// T163. [v0.7.7] getFetchLogs URL 버그 배너 크로스브라우저(Chromium/Safari/Firefox) 감지 + 공식 RisuAI/PocketRisu v1.18.0+ 안내 정정
await asyncTest('T163: v0.7.7 detects Chromium/Safari/Firefox getFetchLogs URL bug errors and renders corrected official RisuAI / PocketRisu v1.18.0+ banner', async () => {
  // 1) Pure helper unit tests
  assert.equal(
    core.isGetFetchLogsUrlBugError("TypeError: Failed to construct 'URL': Invalid URL"),
    true,
    'Chromium URL error must match'
  );
  assert.equal(
    core.isGetFetchLogsUrlBugError("TypeError: 'plugin://[PM] foo' cannot be parsed as a URL."),
    true,
    'Safari URL error must match'
  );
  assert.equal(
    core.isGetFetchLogsUrlBugError('TypeError: URL constructor: plugin://[PM] foo is not a valid URL.'),
    true,
    'Firefox URL error must match'
  );
  for (const unrelated of ['NetworkError', 'fetchLogs 권한이 거부되었습니다.', '', null, undefined]) {
    assert.equal(
      core.isGetFetchLogsUrlBugError(unrelated),
      false,
      `Unrelated error (${String(unrelated)}) must not match URL bug helper`
    );
  }

  // 2) VM Dashboard E2E render verification (Safari + Firefox URL errors + unrelated non-match)
  const h = createMockRuntimeHarness({
    initialArgs: { show_floating: 'off' },
    fetchLogsError: new TypeError("'plugin://[PM] foo' cannot be parsed as a URL."),
  });
  try {
    await h.bootSettle();
    await h.openDashboard();
    await h.triggerScanViaOutputHook();
    await h.advanceTime(200);

    const safariHtml = h.mockDocument.body.innerHTML;
    assert.equal(safariHtml.includes('ag-banner ag-banner-danger'), true, 'Safari URL error must render danger banner');
    assert.equal(safariHtml.includes('getFetchLogs URL 버그 감지'), true, 'Safari URL error must render URL bug banner heading');
    assert.equal(safariHtml.includes('공식 RisuAI 본체는 아직 미패치 상태'), true, 'Corrected official RisuAI notice must be present');
    assert.equal(safariHtml.includes('새로고침'), true, 'Refresh workaround guidance must be present');
    assert.equal(safariHtml.includes('v1.18.0'), true, 'PocketRisu v1.18.0+ guidance must be present');
    assert.equal(
      safariHtml.includes('공식 RisuAI나 RisuAI 자체 모델 프리셋에서는 정상 동작하며'),
      false,
      'Old inaccurate official RisuAI notice must be removed'
    );

    // Switch to Firefox URL error and re-scan
    h.setFetchLogsError(new TypeError('URL constructor: plugin://[PM] foo is not a valid URL.'));
    await h.triggerScanViaOutputHook();
    await h.advanceTime(200);

    const firefoxHtml = h.mockDocument.body.innerHTML;
    assert.equal(firefoxHtml.includes('getFetchLogs URL 버그 감지'), true, 'Firefox URL error must render URL bug banner');
    assert.equal(firefoxHtml.includes('공식 RisuAI 본체는 아직 미패치 상태'), true);
    assert.equal(firefoxHtml.includes('새로고침'), true);
    assert.equal(firefoxHtml.includes('v1.18.0'), true);
    assert.equal(firefoxHtml.includes('공식 RisuAI나 RisuAI 자체 모델 프리셋에서는 정상 동작하며'), false);

    // Switch to unrelated error -> URL bug banner must NOT render
    h.setFetchLogsError(new Error('NetworkError'));
    await h.triggerScanViaOutputHook();
    await h.advanceTime(200);

    const unrelatedHtml = h.mockDocument.body.innerHTML;
    assert.equal(
      unrelatedHtml.includes('getFetchLogs URL 버그 감지'),
      false,
      'Unrelated scan error must not trigger getFetchLogs URL bug banner'
    );
  } finally {
    await h.triggerUnload();
  }
});

// T164. [v0.7.7] 방별 실측/비캐시 가정 지출 체감 비교 집계 · 수학 항등식 · 대시보드 4번째 카드 E2E · 상담/진단 Export 보강
await asyncTest('T164: v0.7.7 aggregates per-chat actual vs uncached spend with exact net-savings identity, dashboard cards E2E, and export reports', async () => {
  const cfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: false, ttlMode: 'auto' };
  const tNow = 1765710000000;

  // 1) Multi-room isolation & mathematical identity in evaluateGuardStatus
  const turnA1 = {
    id: 't164-a1',
    ts: tNow - 60000,
    chatKey: 'char1:roomA',
    isLikelyMain: true,
    isError: false,
    laneKind: 'main',
    format: 'gemini',
    model: 'gemini-4-carbon',
    urlHost: 'generativelanguage.googleapis.com',
    usage: { found: true, promptTokens: 100000, cachedTokens: 80000, cacheCreationTokens: 0, outputTokens: 1000, hitPct: 80, providerType: 'gemini' },
    diff: { comparable: true, causeCode: 'append_ok', causeLabel: '정상 추가', prefixMatchPct: 100 },
  };
  const turnA2 = {
    id: 't164-a2',
    ts: tNow - 10000,
    chatKey: 'char1:roomA',
    isLikelyMain: true,
    isError: false,
    laneKind: 'main',
    format: 'gemini',
    model: 'gemini-4-carbon',
    urlHost: 'generativelanguage.googleapis.com',
    usage: { found: true, promptTokens: 120000, cachedTokens: 100000, cacheCreationTokens: 0, outputTokens: 1200, hitPct: 83.3, providerType: 'gemini' },
    diff: { comparable: true, causeCode: 'append_ok', causeLabel: '정상 추가', prefixMatchPct: 100 },
  };
  const turnB1 = {
    id: 't164-b1',
    ts: tNow - 5000,
    chatKey: 'char1:roomB',
    isLikelyMain: true,
    isError: false,
    laneKind: 'main',
    format: 'anthropic',
    model: 'claude-sonnet-4-6',
    urlHost: 'api.anthropic.com',
    cacheControlCount: 2,
    usage: { found: true, promptTokens: 60000, cachedTokens: 40000, cacheCreationTokens: 10000, outputTokens: 800, hitPct: 66.7, providerType: 'anthropic' },
    diff: { comparable: true, causeCode: 'append_ok', causeLabel: '정상 추가', prefixMatchPct: 100 },
  };
  const mixedHistory = [turnB1, turnA2, turnA1];

  const stA = core.evaluateGuardStatus(mixedHistory, cfg, 'char1:roomA');
  const stB = core.evaluateGuardStatus(mixedHistory, cfg, 'char1:roomB');
  const stIdle = core.evaluateGuardStatus(mixedHistory, cfg, 'char1:roomEmpty');

  assert.equal(stA.chatMeasuredCount, 2, 'roomA must count only its 2 measured turns');
  assert.equal(stB.chatMeasuredCount, 1, 'roomB must count only its 1 measured turn');
  assert.equal(stIdle.chatMeasuredCount, 0, 'idle room must include chatMeasuredCount=0');
  assert.equal(stA.chatSavedTokens, 180000);
  assert.equal(stB.chatSavedTokens, 40000);
  assert.equal(stA.totalSavedTokens, 220000);
  assert.equal(stIdle.totalSavedTokens, 220000);
  assert.ok(stA.chatSpendUsd > 0 && stA.chatUncachedSpendUsd > stA.chatSpendUsd);
  assert.ok(stB.chatSpendUsd > 0 && stB.chatUncachedSpendUsd > stB.chatSpendUsd && stB.chatWriteExtraUsd > 0.0001);
  assert.equal(stIdle.chatSpendUsd, 0);
  assert.equal(stIdle.chatUncachedSpendUsd, 0);
  assert.ok(stIdle.totalUncachedSpendUsd > stIdle.totalSpendUsd);

  // Exact mathematical identity: uncachedSpendUsd - spendUsd === netSavedUsd
  assert.ok(
    Math.abs((stA.chatUncachedSpendUsd - stA.chatSpendUsd) - stA.chatNetSavedUsd) < 1e-12,
    'roomA identity failed: chatUncachedSpendUsd - chatSpendUsd === chatNetSavedUsd'
  );
  assert.ok(
    Math.abs((stB.chatUncachedSpendUsd - stB.chatSpendUsd) - stB.chatNetSavedUsd) < 1e-12,
    'roomB identity failed: chatUncachedSpendUsd - chatSpendUsd === chatNetSavedUsd'
  );
  assert.ok(
    Math.abs((stA.totalUncachedSpendUsd - stA.totalSpendUsd) - stA.totalNetSavedUsd) < 1e-12,
    'session identity failed: totalUncachedSpendUsd - totalSpendUsd === totalNetSavedUsd'
  );
  assert.ok(Math.abs((stA.chatSpendUsd + stB.chatSpendUsd) - stA.totalSpendUsd) < 1e-12);
  assert.ok(Math.abs((stA.chatUncachedSpendUsd + stB.chatUncachedSpendUsd) - stA.totalUncachedSpendUsd) < 1e-12);

  // 2) Plugin summary metrics totalUncachedSpendUsd & exports
  const fakeStore = core.createSessionStore();
  fakeStore.pluginLanes.set('lane:aux1', {
    laneId: 'lane:aux1',
    displayName: 'Memory Helper',
    familyLabel: 'Memory',
    model: 'gemini-4-carbon',
    format: 'gemini',
    history: [
      {
        id: 'p164-1',
        ts: tNow,
        _seq: 1,
        isError: false,
        format: 'gemini',
        model: 'gemini-4-carbon',
        usage: { found: true, promptTokens: 50000, cachedTokens: 40000, cacheCreationTokens: 0, outputTokens: 500, hitPct: 80, providerType: 'gemini' },
        diff: { comparable: true, causeCode: 'plugin_payload_changed', prefixMatchPct: 92 },
      },
    ],
  });
  const pSum = core.computePluginSummaryMetrics(fakeStore);
  assert.ok(pSum.totalUncachedSpendUsd > pSum.totalSpendUsd);
  assert.ok(Math.abs((pSum.totalUncachedSpendUsd - pSum.totalSpendUsd) - pSum.totalNetSavedUsd) < 1e-12);

  // 3) buildAiConsultExport & buildSafeDiagnosticReport checks
  const mdA = core.buildAiConsultExport(mixedHistory, stA, cfg, 'char1:roomA', null, { scope: 'main' });
  assert.ok(mdA.includes('이번 챗 누적 캐시 히트: 180,000 tok'), `Expected roomA scoped hit count in consult export: ${mdA}`);
  assert.ok(/지출: 실측 \$[0-9.]+ \/ 비캐시 가정 \$[0-9.]+ \(-[0-9]+%\)/.test(mdA), `Expected savings pct next to actual/uncached spend in consult export: ${mdA}`);
  assert.ok(mdA.includes('지출: 실측 $') && mdA.includes('/ 비캐시 가정 $'), `Expected actual/uncached spend in consult export: ${mdA}`);

  const mdB = core.buildAiConsultExport(mixedHistory, stB, cfg, 'char1:roomB', null, { scope: 'main' });
  assert.ok(mdB.includes('이번 챗 누적 캐시 히트: 40,000 tok') && mdB.includes('쓰기 추가 $') && mdB.includes('순절감 $'));

  const safeA = core.buildSafeDiagnosticReport(mixedHistory, stA, cfg, 'char1:roomA', null, { scope: 'main' });
  assert.ok(safeA.includes('세션 절감 추정: $') && safeA.includes('실측 $') && safeA.includes('/ 비캐시 $'), `Expected actual/uncached in safe report: ${safeA}`);

  const safePlug = core.buildSafeDiagnosticReport([], stA, cfg, 'char1:roomA', null, { scope: 'plugin_summary', store: fakeStore });
  const mdPlug = core.buildAiConsultExport([], stA, cfg, 'char1:roomA', null, { scope: 'plugin_summary', store: fakeStore });
  assert.ok(safePlug.includes('/ 비캐시 가정 $'), `Expected uncached spend in plugin summary safe report: ${safePlug}`);
  assert.ok(mdPlug.includes('/ 비캐시 가정 $'), `Expected uncached spend in plugin summary consult export: ${mdPlug}`);

  // 4) VM Dashboard E2E render verification (Gemini normal + Anthropic writeExtra 2nd sub line)
  const h = createMockRuntimeHarness({ initialArgs: { show_floating: 'off' } });
  try {
    await h.bootSettle();
    const gemReq = JSON.stringify({
      systemInstruction: { parts: [{ text: 'System World Lore ' + 'A'.repeat(2400) }] },
      contents: [
        { role: 'user', parts: [{ text: 'Hello protagonist in chapter one.' }] },
        { role: 'model', parts: [{ text: 'Greetings traveler, the rain falls softly.' }] },
        { role: 'user', parts: [{ text: 'Continue the adventure forward.' }] },
      ],
    });
    h.setFetchLogs([
      {
        url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent',
        status: 200,
        timestamp: h.getClock(),
        body: gemReq,
        response: JSON.stringify({
          usageMetadata: { promptTokenCount: 100000, cachedContentTokenCount: 85000, candidatesTokenCount: 900 },
        }),
      },
    ]);
    await h.openDashboard();
    await h.triggerScanViaOutputHook();
    await h.advanceTime(200);

    const gemHtml = h.mockDocument.body.innerHTML;
    assert.ok(gemHtml.includes('이번 챗 캐시 히트'), '3rd card label must switch to 이번 챗 캐시 히트');
    assert.ok(gemHtml.includes('이번 챗 실측 합계'), '3rd card sub must show 이번 챗 실측 합계');
    assert.ok(gemHtml.includes('이번 챗 캐시 절감'), '4th card label must switch to 이번 챗 캐시 절감');
    assert.ok(/\(-[0-9]+%\)/.test(gemHtml), '4th card must display net discount percentage (-XX%)');
    assert.ok(gemHtml.includes('실측 $') && gemHtml.includes('/ 비캐시 $'), '4th card must display actual vs uncached spend');
    assert.equal(gemHtml.includes('쓰기 +$'), false, 'Gemini turn with 0 write extra must not show 2nd sub line');

    // Now add an Anthropic turn with cacheCreationTokens > 0 -> 2nd sub line must appear!
    h.setFetchLogs([
      {
        url: 'https://api.anthropic.com/v1/messages',
        status: 200,
        timestamp: h.getClock() + 5000,
        body: JSON.stringify({
          model: 'claude-sonnet-4-6',
          system: [{ type: 'text', text: 'System Prompt ' + 'B'.repeat(2400), cache_control: { type: 'ephemeral' } }],
          messages: [
            { role: 'user', content: 'Hello protagonist in chapter one.' },
            { role: 'assistant', content: 'Greetings traveler, the rain falls softly.' },
            { role: 'user', content: 'Anthropic follow-up turn.' },
          ],
        }),
        response: JSON.stringify({
          usage: {
            input_tokens: 10000,
            cache_read_input_tokens: 45000,
            cache_creation_input_tokens: 8000,
            output_tokens: 700,
          },
        }),
      },
    ]);
    await h.triggerScanViaOutputHook();
    await h.advanceTime(200);

    const anthHtml = h.mockDocument.body.innerHTML;
    assert.ok(anthHtml.includes('이번 챗 캐시 절감'), '4th card label must remain 이번 챗 캐시 절감');
    assert.ok(anthHtml.includes('실측 $') && anthHtml.includes('/ 비캐시 $'), '4th card must keep actual vs uncached 1st sub line');
    assert.ok(anthHtml.includes('총할인 $') && anthHtml.includes('· 쓰기 +$'), 'Anthropic net>0 write extra must render gross+write 2nd sub line');
  } finally {
    await h.triggerUnload();
  }
});

// T165. [v0.7.8] 외부 리뷰 유효 결함 4건(Anthropic 순절감/할인율 회계 일치 · 브래킷 IPv6 정식 문법 검증 · prevTotalBeforeTokens <4000 완화 & 3-C 조임 · 비-Gemini 전환 안내 2049 제한 해제) 단위 + VM 대시보드 E2E 검증
await asyncTest('T165: v0.7.8 fixes Anthropic net-savings accounting (main + plugin summary + consult export), strict IPv6 syntax validation, <4000 prevTotalBeforeTokens + 3-C tightening, and non-Gemini transition guard', async () => {
  const cfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: false, ttlMode: 'auto' };
  const tNow = 1765720000000;

  // -------------------------------------------------------------------------
  // 1) [P1] Anthropic cache-write accounting consistency (Main, Plugin Summary, Consult Export)
  // -------------------------------------------------------------------------
  // 1-A) buildAiConsultExport places (-XX%) next to spend comparison, not gross savedUsd
  const anthTurnNetPos = {
    id: 't165-anth-pos',
    ts: tNow - 10000,
    chatKey: 'char165:roomPos',
    isLikelyMain: true,
    isError: false,
    laneKind: 'main',
    format: 'anthropic',
    model: 'claude-sonnet-4-6',
    urlHost: 'api.anthropic.com',
    cacheControlCount: 2,
    usage: { found: true, promptTokens: 100000, cachedTokens: 60000, cacheCreationTokens: 20000, outputTokens: 1000, hitPct: 60, providerType: 'anthropic' },
    diff: { comparable: true, causeCode: 'append_ok', causeLabel: '정상 추가', prefixMatchPct: 100 },
  };
  const stAnthPos = core.evaluateGuardStatus([anthTurnNetPos], cfg, 'char165:roomPos');
  assert.ok(stAnthPos.chatWriteExtraUsd > 0.0001 && stAnthPos.chatNetSavedUsd > 0 && stAnthPos.chatNetSavedUsd < stAnthPos.chatSavedUsd);
  const expectedNetPct = Math.round((stAnthPos.chatNetSavedUsd / stAnthPos.chatUncachedSpendUsd) * 100);
  const mdAnthPos = core.buildAiConsultExport([anthTurnNetPos], stAnthPos, cfg, 'char165:roomPos', null, { scope: 'main' });
  assert.equal(/추정 절감액: \$[0-9.]+ \(-[0-9]+%\)/.test(mdAnthPos), false, `effSavePct must NOT sit next to gross savedUsd: ${mdAnthPos}`);
  assert.ok(
    mdAnthPos.includes(`지출: 실측 ${core.formatUsd(stAnthPos.chatSpendUsd)} / 비캐시 가정 ${core.formatUsd(stAnthPos.chatUncachedSpendUsd)} (-${expectedNetPct}%)`),
    `effSavePct must sit next to actual/uncached spend comparison: ${mdAnthPos}`
  );
  assert.ok(
    mdAnthPos.includes(`(쓰기 추가 ${core.formatUsd(stAnthPos.chatWriteExtraUsd)} · 순절감 ${core.formatUsd(stAnthPos.chatNetSavedUsd)})`),
    `Consult export must keep write-extra and net-saved details: ${mdAnthPos}`
  );

  // 1-B) computePluginSummaryMetrics aggregates totalWriteExtraUsd & totalNetSavedUsd
  const plugStore = core.createSessionStore();
  plugStore.pluginLanes.set('lane:anth_mem', {
    laneId: 'lane:anth_mem',
    displayName: 'Anthropic Memory',
    familyLabel: 'Memory',
    model: 'claude-sonnet-4-6',
    format: 'anthropic',
    history: [
      {
        id: 'p165-1',
        ts: tNow,
        _seq: 1,
        isError: false,
        format: 'anthropic',
        model: 'claude-sonnet-4-6',
        usage: { found: true, promptTokens: 80000, cachedTokens: 50000, cacheCreationTokens: 15000, outputTokens: 600, hitPct: 62.5, providerType: 'anthropic' },
        diff: { comparable: true, causeCode: 'plugin_payload_changed', prefixMatchPct: 90 },
      },
    ],
  });
  const pSum165 = core.computePluginSummaryMetrics(plugStore);
  assert.ok(pSum165.totalWriteExtraUsd > 0.0001, `Expected plugin summary totalWriteExtraUsd > 0, got ${pSum165.totalWriteExtraUsd}`);
  assert.ok(pSum165.totalNetSavedUsd > 0 && pSum165.totalNetSavedUsd < pSum165.totalSavedUsd);
  assert.ok(Math.abs((pSum165.totalSavedUsd - pSum165.totalWriteExtraUsd) - pSum165.totalNetSavedUsd) < 1e-12);
  assert.ok(Math.abs((pSum165.totalUncachedSpendUsd - pSum165.totalSpendUsd) - pSum165.totalNetSavedUsd) < 1e-12);

  // 1-C) VM Dashboard E2E: (i) net>0 Anthropic headline = netSavedUsd + 2nd sub "총할인 · 쓰기 +",
  // (ii) plugin_summary view 4th card headline = pNetSavedUsd + 2nd sub "총할인 · 쓰기 +",
  // (iii) warmup-only net<=0 Anthropic headline = savedUsd ($0.00, no pct badge) + 2nd sub "순절감 -$ · 쓰기 +$"
  const hPos = createMockRuntimeHarness({ initialArgs: { show_floating: 'off' } });
  try {
    await hPos.bootSettle();
    const baseTime = hPos.getClock();
    hPos.setFetchLogs([
      {
        url: 'https://api.anthropic.com/v1/messages',
        status: 200,
        timestamp: baseTime,
        body: JSON.stringify({
          model: 'claude-sonnet-4-6',
          system: [{ type: 'text', text: 'Main Roleplay System ' + 'M'.repeat(2600), cache_control: { type: 'ephemeral' } }],
          messages: [
            { role: 'user', content: 'Hello protagonist in chapter one.' },
            { role: 'assistant', content: 'Greetings traveler, the rain falls softly.' },
            { role: 'user', content: 'Continue the Anthropic main turn.' },
          ],
        }),
        response: JSON.stringify({
          usage: {
            input_tokens: 20000,
            cache_read_input_tokens: 60000,
            cache_creation_input_tokens: 20000,
            output_tokens: 1000,
          },
        }),
      },
      {
        url: 'https://api.anthropic.com/v1/messages',
        status: 200,
        timestamp: baseTime + 2000,
        body: JSON.stringify({
          model: 'claude-sonnet-4-6',
          system: [{ type: 'text', text: 'Translate the following dialogue into Korean accurately. ' + 'T'.repeat(2200), cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content: 'Translate: The wind howls outside the tower.' }],
        }),
        response: JSON.stringify({
          usage: {
            input_tokens: 15000,
            cache_read_input_tokens: 50000,
            cache_creation_input_tokens: 15000,
            output_tokens: 600,
          },
        }),
      },
    ]);
    await hPos.openDashboard();
    await hPos.triggerScanViaOutputHook();
    await hPos.advanceTime(200);

    const mainHtml = hPos.mockDocument.body.innerHTML;
    const cmMain = core.estimateTurnCostMetrics(anthTurnNetPos, baseTime);
    const pctMain = Math.round((cmMain.netSavedUsd / (cmMain.uncachedInputCostUsd + cmMain.outputCostUsd)) * 100);
    assert.ok(
      mainHtml.includes(`${core.formatUsd(cmMain.netSavedUsd)}<span`) && mainHtml.includes(`(-${pctMain}%)`),
      `Main 4th card headline must display netSavedUsd (${core.formatUsd(cmMain.netSavedUsd)}) with (-${pctMain}%): ${mainHtml.slice(0, 400)}`
    );
    assert.ok(
      mainHtml.includes(`총할인 ${core.formatUsd(cmMain.savedUsd)} · 쓰기 +${core.formatUsd(cmMain.writeExtraUsd)}`),
      `Main 4th card 2nd sub must display gross saved + write extra when net>0`
    );

    // Switch to plugin_summary tab and verify 4th card accounting consistency!
    const plugPill = hPos.mockDocument.querySelectorAll('.ag-lane-pill').find((b) => b.getAttribute('data-lane-id') === 'plugin_summary');
    assert.ok(plugPill, 'Expected plugin_summary lane pill to be rendered');
    await plugPill.dispatch('click');
    await hPos.advanceTime(100);
    const plugHtml = hPos.mockDocument.body.innerHTML;
    const pctPlug = Math.round((pSum165.totalNetSavedUsd / pSum165.totalUncachedSpendUsd) * 100);
    assert.ok(
      plugHtml.includes(`${core.formatUsd(pSum165.totalNetSavedUsd)}<span`) && plugHtml.includes(`(-${pctPlug}%)`),
      `Plugin summary 4th card headline must display pNetSavedUsd (${core.formatUsd(pSum165.totalNetSavedUsd)}) with (-${pctPlug}%)`
    );
    assert.ok(
      plugHtml.includes(`총할인 ${core.formatUsd(pSum165.totalSavedUsd)} · 쓰기 +${core.formatUsd(pSum165.totalWriteExtraUsd)}`),
      'Plugin summary 4th card 2nd sub must display gross saved + write extra when net>0'
    );
  } finally {
    await hPos.triggerUnload();
  }

  // Warmup-only turn (netSavedUsd < 0): headline = cardSavedUsd ($0.00), no pct badge, 2nd sub = "순절감 -$ · 쓰기 +$"
  const hWarm = createMockRuntimeHarness({ initialArgs: { show_floating: 'off' } });
  try {
    await hWarm.bootSettle();
    hWarm.setFetchLogs([
      {
        url: 'https://api.anthropic.com/v1/messages',
        status: 200,
        timestamp: hWarm.getClock(),
        body: JSON.stringify({
          model: 'claude-sonnet-4-6',
          system: [{ type: 'text', text: 'Warmup System ' + 'W'.repeat(2600), cache_control: { type: 'ephemeral' } }],
          messages: [
            { role: 'user', content: 'Hello protagonist in chapter one.' },
            { role: 'assistant', content: 'Greetings traveler, the rain falls softly.' },
            { role: 'user', content: 'First warmup turn.' },
          ],
        }),
        response: JSON.stringify({
          usage: {
            input_tokens: 10000,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 40000,
            output_tokens: 500,
          },
        }),
      },
    ]);
    await hWarm.openDashboard();
    await hWarm.triggerScanViaOutputHook();
    await hWarm.advanceTime(200);
    const warmHtml = hWarm.mockDocument.body.innerHTML;
    assert.ok(warmHtml.includes('>$0.00</div>'), 'Warmup-only net<=0 turn must show $0.00 headline without negative pct badge');
    assert.equal(/\(-[0-9]+%\)/.test(warmHtml), false, 'Warmup-only net<=0 turn must not show discount percentage badge');
    assert.ok(warmHtml.includes('순절감 -$') && warmHtml.includes('· 쓰기 +$'), 'Warmup-only net<=0 turn must show 순절감 -$ · 쓰기 +$ in 2nd sub line');
  } finally {
    await hWarm.triggerUnload();
  }

  // -------------------------------------------------------------------------
  // 2) [P2] redactSensitiveText strict RFC IPv6 syntax validation
  // -------------------------------------------------------------------------
  const ipv6Sample = [
    'p1=[1:2:3]',
    'p2=[dead:beef:cafe]',
    'p3=[aa:bb:cc]',
    'p4=[09:5:32]',
    'p5=[18:44:07]',
    'p6=[:::]',
    'p7=[88276]',
    'p8=[1::2::3]',
    'p9=[1:2:3:4::5:6:7:8]',
    'm1=[::1]',
    'm2=[::]',
    'm3=[fe80::1%eth0]',
    'm4=[2001:db8::1]:8080/v1',
    'm5=[2001:0db8:85a3:0000:0000:8a2e:0370:7334]',
    'm6=[::ffff:10.0.0.1]:443',
  ].join(' | ');
  const ipv6Out = core.redactSensitiveText(ipv6Sample);
  for (const keep of ['p1=[1:2:3]', 'p2=[dead:beef:cafe]', 'p3=[aa:bb:cc]', 'p4=[09:5:32]', 'p5=[18:44:07]', 'p6=[:::]', 'p7=[88276]', 'p8=[1::2::3]', 'p9=[1:2:3:4::5:6:7:8]']) {
    assert.ok(ipv6Out.includes(keep), `Non-IPv6 bracket token "${keep}" must be preserved: ${ipv6Out}`);
  }
  for (const masked of ['m1=[REDACTED_IPV6]', 'm2=[REDACTED_IPV6]', 'm3=[REDACTED_IPV6]', 'm4=[REDACTED_IPV6]', 'm5=[REDACTED_IPV6]', 'm6=[REDACTED_IPV6]']) {
    assert.ok(ipv6Out.includes(masked), `Valid IPv6 "${masked}" must be redacted: ${ipv6Out}`);
  }
  for (const leak of ['fe80::1', 'eth0', '2001:db8', '0370:7334', '10.0.0.1', ':8080/v1', ':443']) {
    assert.equal(ipv6Out.includes(leak), false, `IPv6 redaction leaked "${leak}": ${ipv6Out}`);
  }

  // -------------------------------------------------------------------------
  // 3) [P2] prevTotalBeforeTokens < 4000 clamp removal + 3-C firstCurrInPrev < 0 tightening
  // -------------------------------------------------------------------------
  const normShort = core.normalizeChatAssistState({ prevTotalBeforeTokens: 1250 });
  assert.equal(normShort.prevTotalBeforeTokens, 1250, 'normalizeChatAssistState must preserve prevTotalBeforeTokens < 4000');
  assert.equal(core.normalizeChatAssistState({ prevTotalBeforeTokens: 0 }).prevTotalBeforeTokens, null);
  assert.equal(core.normalizeChatAssistState({ prevTotalBeforeTokens: -50 }).prevTotalBeforeTokens, null);

  const trimmedMap = core.trimAssistStateMapForStorage(new Map([['c:short', normShort]]), 60000);
  assert.equal(trimmedMap['c:short'].prevTotalBeforeTokens, 1250, 'Storage serialization must preserve prevTotalBeforeTokens < 4000');

  const gemCtx = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfgM4 = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: false, tailRelocation: false, quantizedWindow: true, systemFreeze: false },
  };
  const shortMsgs = [
    { role: 'system', content: 'Short system prompt.' },
    ...Array.from({ length: 6 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      memo: `short_${i}`,
      removable: true,
      content: `Short turn ${i} dialogue line.`,
    })),
  ];
  const resShort = core.applyImplicitCacheAssist(shortMsgs, {
    type: 'model',
    chatKey: 'c:short_room',
    assistConfig: cfgM4,
    chatState: core.createEmptyChatAssistState(),
    modelCtx: gemCtx,
  });
  assert.ok(
    resShort.nextChatState.prevTotalBeforeTokens > 0 && resShort.nextChatState.prevTotalBeforeTokens < 4000,
    `Rooms under 4000 tok must populate prevTotalBeforeTokens after Turn 1, got ${resShort.nextChatState.prevTotalBeforeTokens}`
  );

  // 3-C tightening: prevTotalBeforeTokens=null, prevChatCount>=12, drop>=5, BUT prevObjIdx==null && firstCurrInPrev<0 -> MUST NOT trigger skippedLtmCut!
  const legacyNoOverlapState = {
    ...core.createEmptyChatAssistState(),
    prevTotalBeforeTokens: null,
    prevChatCount: 16,
    prevFirstChatId: 'old_unmatched_0',
    prevLastChatId: 'old_unmatched_15',
    prevChatIds: Array.from({ length: 16 }, (_, i) => `old_unmatched_${i}`),
    windowStartChatId: 'old_unmatched_0',
  };
  const disjointChat = Array.from({ length: 10 }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    memo: `new_disjoint_${i}`,
    removable: true,
    content: `Disjoint message ${i} ` + 'D'.repeat(200),
  }));
  const res3C = core.applyImplicitCacheAssist([{ role: 'system', content: 'Sys' }, ...disjointChat], {
    type: 'model',
    chatKey: 'c:disjoint3c',
    assistConfig: cfgM4,
    chatState: legacyNoOverlapState,
    modelCtx: gemCtx,
  });
  assert.equal(
    res3C.telemetry.windowSkippedLtmCut,
    false,
    '3-C must NOT trigger LTM cut when prevObjIdx==null && firstCurrInPrev<0 (unmatched/replaced IDs)'
  );

  // -------------------------------------------------------------------------
  // 4) [P2] findAssistTransitionMatch lifts GEMINI4_DEADZONE_TOKENS cap for non-Gemini (!hasDeadzoneDiag)
  // -------------------------------------------------------------------------
  const makeTransitionTurn = (id, format, model) => ({
    id,
    ts: tNow,
    chatKey: 'c165:trans',
    isLikelyMain: true,
    isError: false,
    laneKind: 'main',
    format,
    model,
    urlHost: 'api.example.com',
    usage: { found: true, promptTokens: 80000, cachedTokens: 1000, cacheCreationTokens: 0, outputTokens: 600, hitPct: 1.3, providerType: format },
    diff: {
      comparable: true,
      causeCode: 'prefix_mutated',
      causeLabel: 'user #1 앞부분 변동',
      prefixMatchPct: 45,
      firstDiff: { segIndex: 1, role: 'user', charOffset: 4000 },
    },
    geminiDeadzoneDiag: null,
  });
  const histHighTail = [
    { ts: tNow - 3000, chatKey: 'c165:trans', status: 'applied', trailingPostEstTokens: 3200, staticAnchorPromotedCount: 0, staticAnchorReplayedCount: 4, systemPromotedCount: 0 },
    { ts: tNow - 60000, chatKey: 'c165:trans', status: 'skipped', reason: 'model_unknown_wait', trailingPostEstTokens: 0 },
  ];

  // OpenAI & Anthropic with trailingPostEstTokens >= 2049 and !hasDeadzoneDiag -> MUST suppress false red alarm!
  const stOai = core.evaluateGuardStatus([makeTransitionTurn('t165-oai', 'openai', 'gpt-5')], cfg, 'c165:trans', { assistHistory: histHighTail });
  assert.equal(stOai.severity, 'ok', 'OpenAI transition turn with trailingPostEstTokens>=2049 (!hasDeadzoneDiag) must show transition guidance');
  assert.equal(stOai.pillText, '전환');
  assert.equal(stOai.deadzoneDiag?.transitionSuppressed, true);

  const stAnthTrans = core.evaluateGuardStatus([makeTransitionTurn('t165-anth', 'anthropic', 'claude-sonnet-4-6')], cfg, 'c165:trans', { assistHistory: histHighTail });
  assert.equal(stAnthTrans.severity, 'ok', 'Anthropic transition turn with trailingPostEstTokens>=2049 (!hasDeadzoneDiag) must show transition guidance');
  assert.equal(stAnthTrans.pillText, '전환');
  assert.equal(stAnthTrans.deadzoneDiag?.transitionSuppressed, true);

  // Gemini with trailingPostEstTokens >= 2049 -> MUST STILL reject transition suppression!
  const stGemHighTail = core.evaluateGuardStatus([makeTransitionTurn('t165-gem', 'gemini', 'gemini-4-carbon')], cfg, 'c165:trans', { assistHistory: histHighTail });
  assert.equal(stGemHighTail.severity, 'warn', 'Gemini transition turn with trailingPostEstTokens>=2049 must still enforce GEMINI4_DEADZONE_TOKENS cap');
  assert.equal(stGemHighTail.pillText, 'PF45');
});

// ============================================================================
// v0.7.9 13건 결함 수정 회귀 테스트 (T166 ~ T175)
// ============================================================================

// T166. [High #1 / Fable H1] Checkpoint #1 영구 경보 실명 해소(newlyPromoted/systemPromotionChanged) 및 정상 applied->applied 턴 promotedLoreCount 오억제 제거
test('T166: v0.7.9 Checkpoint #1 emits systemPromotionChanged only on actual change and stops blinding steady applied->applied turns', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfgCp1 = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: false, tailRelocation: false, quantizedWindow: false, systemFreeze: false, promoteStaticToSystem: true },
  };
  const bigPreBlock = '# World Bible\n' + 'Immutable long lorebook paragraph for checkpoint #1 promotion.\n'.repeat(160);
  const mkTurn = (t) => [
    { role: 'system', content: 'Base static system policy.' },
    { role: 'user', content: bigPreBlock },
    { role: 'assistant', content: 'Greeting.' },
    { role: 'user', removable: true, memo: `u${t}`, content: `Turn ${t} prompt` },
  ];
  const mkChat = (t) => ({
    id: 'r166',
    message: Array.from({ length: t }, (_, i) => ({ role: 'user', chatId: `u${i + 1}`, data: `Turn ${i + 1} prompt` })),
  });

  // Turn 1: initial promotion -> systemPromotionChanged === true
  const r1 = core.applyImplicitCacheAssist(mkTurn(1), {
    type: 'model', chatKey: 'c:166', assistConfig: cfgCp1, chatState: core.createEmptyChatAssistState(), modelCtx: gem, chatObj: mkChat(1),
  });
  assert.equal(r1.telemetry.systemPromotedCount, 1);
  assert.equal(r1.telemetry.systemPromotionChanged, true, 'Initial CP#1 promotion must set systemPromotionChanged=true');
  assert.equal(core.compactAssistTelemetryForHistory(r1.telemetry).systemPromotionChanged, true);

  // Turn 2: unchanged steady CP#1 -> systemPromotedCount=1 BUT systemPromotionChanged === false!
  const r2 = core.applyImplicitCacheAssist(mkTurn(2), {
    type: 'model', chatKey: 'c:166', assistConfig: cfgCp1, chatState: r1.nextChatState, modelCtx: gem, chatObj: mkChat(2),
  });
  assert.equal(r2.telemetry.systemPromotedCount, 1);
  assert.equal(r2.telemetry.systemPromotionChanged, false, 'Unchanged steady CP#1 turn must set systemPromotionChanged=false');
  assert.equal(core.compactAssistTelemetryForHistory(r2.telemetry).systemPromotionChanged, false);

  const guardCfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: false, ttlMode: 'auto' };
  const tNow = 1765800000000;
  const sysBreakEntry = {
    id: 't166-sysbreak',
    ts: tNow,
    chatKey: 'c:166',
    isLikelyMain: true,
    isError: false,
    laneKind: 'main',
    format: 'gemini',
    model: 'gemini-4-carbon',
    urlHost: 'generativelanguage.googleapis.com',
    usage: { found: true, promptTokens: 80000, cachedTokens: 0, cacheCreationTokens: 0, outputTokens: 500, hitPct: 0, providerType: 'gemini' },
    diff: {
      comparable: true,
      causeCode: 'system_changed',
      causeLabel: 'System Instruction 변동',
      prefixMatchPct: 22,
      firstDiff: { segIndex: 0, role: 'system', charOffset: 50 },
    },
    geminiDeadzoneDiag: null,
  };
  const seg1BreakEntry = {
    ...sysBreakEntry,
    id: 't166-seg1break',
    diff: {
      comparable: true,
      causeCode: 'prefix_mutated',
      causeLabel: 'user #1 앞부분 변동',
      prefixMatchPct: 35,
      firstDiff: { segIndex: 1, role: 'user', charOffset: 400 },
    },
  };

  // Steady applied->applied with systemPromotedCount=1 & systemPromotionChanged=false MUST NOT hide segIndex=0 system break!
  const histSteadyCp1 = [
    { ...core.compactAssistTelemetryForHistory(r2.telemetry), ts: tNow - 2000, chatKey: 'c:166', trailingPostEstTokens: 80 },
    { ...core.compactAssistTelemetryForHistory(r1.telemetry), ts: tNow - 60000, chatKey: 'c:166', trailingPostEstTokens: 80 },
  ];
  const stSteadySysBreak = core.evaluateGuardStatus([sysBreakEntry], guardCfg, 'c:166', { assistHistory: histSteadyCp1 });
  assert.equal(stSteadySysBreak.severity, 'warn', 'Steady CP#1 turn (systemPromotionChanged=false) must NOT blind segIndex=0 system break!');
  assert.equal(stSteadySysBreak.pillText, 'PF22');

  // Legacy telemetry fallback (no systemPromotionChanged field): applied(sysPromo=1) -> applied(sysPromo=1) must ALSO NOT blind!
  const histLegacySteady = [
    { ts: tNow - 2000, chatKey: 'c:166', status: 'applied', trailingPostEstTokens: 80, systemPromotedCount: 1 },
    { ts: tNow - 60000, chatKey: 'c:166', status: 'applied', trailingPostEstTokens: 80, systemPromotedCount: 1 },
  ];
  const stLegacySteady = core.evaluateGuardStatus([sysBreakEntry], guardCfg, 'c:166', { assistHistory: histLegacySteady });
  assert.equal(stLegacySteady.severity, 'warn', 'Legacy steady applied->applied CP#1 must NOT blind segIndex=0 system break!');

  // Normal applied->applied turn with promotedLoreCount > 0 MUST NOT blindly suppress genuine prefix breaks!
  const histLoreNormal = [
    { ts: tNow - 2000, chatKey: 'c:166', status: 'applied', trailingPostEstTokens: 80, promotedLoreCount: 2, staticAnchorPromotedCount: 0, systemPromotedCount: 0, systemPromotionChanged: false },
    { ts: tNow - 60000, chatKey: 'c:166', status: 'applied', trailingPostEstTokens: 80, promotedLoreCount: 0, staticAnchorPromotedCount: 0, systemPromotedCount: 0, systemPromotionChanged: false },
  ];
  const stLoreBreak = core.evaluateGuardStatus([seg1BreakEntry], guardCfg, 'c:166', { assistHistory: histLoreNormal });
  assert.equal(stLoreBreak.severity, 'warn', 'promotedLoreCount > 0 on normal applied->applied turn must NOT suppress real prefix break!');
  assert.equal(stLoreBreak.pillText, 'PF35');
});

// T167. [High #2] 플로팅 위젯 · openDashboard · ackActiveWidgetBubble · evaluateTtlAlarmState의 assistHistory 통합 일치 검증
await asyncTest('T167: v0.7.9 unifies assistHistory across floating widget, openDashboard, ackActiveWidgetBubble, and evaluateTtlAlarmState', async () => {
  const cfg = { showFloating: true, alertBubble: true, cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: false, ttlMode: 'auto', ttlAlarmSec: 60 };
  const tNow = 1765810000000;
  const transitionTurn = {
    id: 't167-trans',
    ts: tNow - 260000, // 40s remaining on 5m Gemini TTL -> inside 60s alarm lead window!
    chatKey: 'char1:room1',
    isLikelyMain: true,
    isError: false,
    laneKind: 'main',
    format: 'gemini',
    model: 'gemini-4-carbon',
    urlHost: 'generativelanguage.googleapis.com',
    estTokens: 80000,
    usage: { found: true, promptTokens: 80000, cachedTokens: 1000, cacheCreationTokens: 0, outputTokens: 500, hitPct: 1.3, providerType: 'gemini' },
    diff: {
      comparable: true,
      causeCode: 'prefix_mutated',
      causeLabel: 'user #1 앞부분 변동',
      prefixMatchPct: 40,
      firstDiff: { segIndex: 1, role: 'user', charOffset: 1000 },
    },
    geminiDeadzoneDiag: null,
  };
  const assistHist = [
    { ts: transitionTurn.ts - 2000, chatKey: 'char1:room1', status: 'applied', trailingPostEstTokens: 80, staticAnchorPromotedCount: 0, systemPromotedCount: 0, systemPromotionChanged: false },
    { ts: transitionTurn.ts - 65000, chatKey: 'char1:room1', status: 'skipped', reason: 'model_unknown_wait', trailingPostEstTokens: 0 },
  ];

  // 1) evaluateTtlAlarmState without explicit guardStatus passes opts.assistHistory -> does NOT preempt as guard_warn_active!
  const store1 = core.createSessionStore();
  const ttlWithoutHist = core.evaluateTtlAlarmState(store1, [transitionTurn], cfg, 'char1:room1', tNow, null, { dryRun: true });
  assert.equal(ttlWithoutHist.reason, 'guard_warn_active', 'Without assistHistory, guard sees warn');
  const ttlWithHist = core.evaluateTtlAlarmState(store1, [transitionTurn], cfg, 'char1:room1', tNow, null, {
    dryRun: true,
    assistHistory: assistHist,
  });
  assert.notEqual(ttlWithHist.reason, 'guard_warn_active', 'With assistHistory, transition turn must not be treated as guard_warn_active');

  // 2) ackActiveWidgetBubble passes opts.assistHistory so suppressed transition does not write stale warn alertId
  const storeAck = core.createSessionStore();
  storeAck.activeBubbleKind = 'warn';
  core.ackActiveWidgetBubble(storeAck, [transitionTurn], cfg, 'char1:room1', { assistHistory: assistHist });
  assert.equal(storeAck.ackedAlertId, null, 'Transition turn with assistHistory has no red alertId to ack');

  // 3) VM runtime E2E: floating widget shows transition pill ('전환') and NO false red warn bubble on first skipped->applied transition!
  const h = createMockRuntimeHarness({
    startNow: tNow,
    chatObj: {
      id: 'room1',
      note: '',
      message: [
        { role: 'user', chatId: 'u1', data: 'Hello chapter 1', generationInfo: { model: 'gemini-4-carbon', maxContext: 100000 } },
        { role: 'char', chatId: 'a1', data: 'Welcome traveler', generationInfo: { model: 'gemini-4-carbon', maxContext: 100000 } },
        { role: 'user', chatId: 'u2', data: 'Next turn action', generationInfo: { model: 'gemini-4-carbon', maxContext: 100000 } },
      ],
    },
    initialPluginStorage: {
      anchan_cache_guard_assist_v1: JSON.stringify({
        schemaVersion: 1,
        config: {
          ...core.createDefaultAssistConfig(),
          enabled: true,
          modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false },
        },
        chatStates: {},
      }),
    },
  });
  try {
    await h.bootSettle();
    const t1Ts = h.getClock();
    const bigBase = 'Immutable world lore paragraph text for room 1.\n'.repeat(160);
    const prevLog = {
      url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent',
      status: 200,
      timestamp: t1Ts - 60000,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: 'Static System Prompt' }] },
        contents: [
          { role: 'user', parts: [{ text: bigBase + '\n\nHello chapter 1' }] },
          { role: 'model', parts: [{ text: 'Welcome traveler' }] },
        ],
      }),
      response: JSON.stringify({ usageMetadata: { promptTokenCount: 80000, cachedContentTokenCount: 0, candidatesTokenCount: 200 } }),
    };
    h.setFetchLogs([prevLog]);
    await h.triggerScanViaOutputHook();

    // Run beforeRequest (first applied turn!) -> populates assistTelemetryHistoryByChat
    await h.runBeforeRequest([
      { role: 'system', content: 'Static System Prompt' },
      { role: 'system', memo: 'supaMemory', content: '<Past Events Summary>\nEarlier event summary.\n</Past Events Summary>' },
      { role: 'user', memo: 'u1', removable: true, content: 'Hello chapter 1' },
      { role: 'assistant', memo: 'a1', removable: true, content: 'Welcome traveler' },
      { role: 'user', memo: 'u2', removable: true, content: 'Next turn action' },
    ], 'model');

    // Resulting fetchLog has segIndex=1 diff (prefix < 50%) right after beforeRequest applied!
    const currLog = {
      url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent',
      status: 200,
      timestamp: h.getClock() + 1000,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: 'Static System Prompt' }] },
        contents: [
          { role: 'user', parts: [{ text: 'REORDERED_PREFIX_ON_TRANSITION\n\n' + bigBase }] },
          { role: 'model', parts: [{ text: 'Welcome traveler' }] },
          { role: 'user', parts: [{ text: 'Next turn action' }] },
        ],
      }),
      response: JSON.stringify({ usageMetadata: { promptTokenCount: 80500, cachedContentTokenCount: 500, candidatesTokenCount: 200 } }),
    };
    h.setFetchLogs([currLog, prevLog]);
    await h.triggerScanViaOutputHook();

    const pill = h.getNode(['x-anchan-pill', '1']);
    const bubble = h.getNode(['x-anchan-bubble', '1']);
    assert.equal(pill.textContent, '전환', `Floating widget must share assistHistory and show '전환', got '${pill.textContent}'`);
    assert.equal(bubble.styles.display, 'none', 'Floating widget must NOT show false red alarm bubble on transition turn');
  } finally {
    await h.triggerUnload();
  }
});

// T168. [High #3 / Fable M5 & M2] buildLoreMatcher 정밀 필터 · $ 치환 버그 · CP#1 연속 접두사 순서 보존 · CP#1 {A}/empty/{A} 진동 자동 롤백
test('T168: v0.7.9 lorebook matcher filtering, $-safe replacement, alwaysActive cross-dedupe, CP#1 contiguous prefix order, and M2 oscillation rollback', () => {
  // 1) buildLoreMatcher exclusions: enabled:false, leading @@dont_activate, empty key dynamic entry
  assert.equal(
    core.buildLoreMatcher({ key: 'guild', enabled: false, alwaysActive: false, content: 'Disabled dynamic lore entry that is long enough to match.' }, 'A', 'U'),
    null,
    'enabled:false lorebook must be excluded'
  );
  assert.equal(
    core.buildLoreMatcher({ key: 'guild', alwaysActive: false, content: '@@dont_activate\nInactive decorated lore entry that is long enough.' }, 'A', 'U'),
    null,
    'Leading @@dont_activate dynamic lorebook must be excluded'
  );
  assert.equal(
    core.buildLoreMatcher({ alwaysActive: true, content: '@@dont_activate\nInactive decorated constant lore entry that is long enough.' }, 'A', 'U', { onlyAlwaysActive: true }),
    null,
    'Leading @@dont_activate constant lorebook must be excluded'
  );
  assert.equal(
    core.buildLoreMatcher({ key: '   ', alwaysActive: false, mode: 'normal', content: 'Empty-key dynamic lorebook entry that must not mis-extract.' }, 'A', 'U'),
    null,
    'Empty-key dynamic lorebook must be excluded'
  );

  // 2) $ replacement safety ($&, $$, $1, $') in charName / userName
  const dollarMatcher = core.buildLoreMatcher(
    { key: 'shop', alwaysActive: false, content: '[Market] {{char}} trades rare gems with {{user}} at midnight.' },
    'A$&$$$1',
    "B$'$$"
  );
  assert.ok(dollarMatcher && dollarMatcher.kind === 'exact');
  assert.equal(
    dollarMatcher.literal,
    "[Market] A$&$$$1 trades rare gems with B$'$$ at midnight.",
    'Function replacer must preserve literal $ sequences in charName/userName'
  );

  // 3) Cross-dedupe: dynamic matcher overlapping an active alwaysActive lorebook body must NOT extract the alwaysActive lorebook!
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const alwaysBody = 'The Silver Citadel stands atop the basalt ridge and enforces strict arcane neutrality across all wards.';
  const subDynBody = 'strict arcane neutrality across all wards.';
  const loreList = [
    { comment: 'Always Citadel', alwaysActive: true, mode: 'constant', content: alwaysBody },
    { comment: 'Duplicate Dyn', key: 'citadel', alwaysActive: false, mode: 'normal', content: subDynBody },
  ];
  const rCross = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: `Core Policy.\n\n${alwaysBody}` },
      { role: 'user', memo: 'u1', removable: true, content: 'Tell me about the citadel.' },
    ],
    {
      type: 'model',
      chatKey: 'c:168cross',
      assistConfig: { ...core.createDefaultAssistConfig(), enabled: true, modules: { lorebookAnchor: true, tailRelocation: false, quantizedWindow: false, systemFreeze: false } },
      chatState: core.createEmptyChatAssistState(),
      modelCtx: gem,
      lorebookEntries: loreList,
    }
  );
  assert.equal(rCross.modified, false, 'Dynamic matcher overlapping active alwaysActive body must be cross-deduped and never mutilate system prompt');
  assert.ok(rCross.messages[0].content.includes(alwaysBody));

  // 4) Checkpoint #1 contiguous prefix preservation: [sys0, smallBlock, bigBlock] must NOT invert order to [sys0+bigBlock, smallBlock]!
  const cfgCp1 = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: false, tailRelocation: false, quantizedWindow: false, systemFreeze: false, promoteStaticToSystem: true },
  };
  const bigBlockA = '# Big Setting A\n' + 'Immutable setting paragraph alpha.\n'.repeat(170);
  const bigBlockB = '# Big Setting B\n' + 'Immutable setting paragraph beta.\n'.repeat(170);
  const rOrder = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Base Sys0.' },
      { role: 'user', content: 'Small intervening pre block (must stay before Big Setting B).' },
      { role: 'user', content: bigBlockB },
      { role: 'assistant', content: 'Greeting.' },
      { role: 'user', memo: 'u1', removable: true, content: 'Hi' },
    ],
    {
      type: 'model', chatKey: 'c:168order', assistConfig: cfgCp1, chatState: core.createEmptyChatAssistState(), modelCtx: gem,
      chatObj: { id: 'r168o', message: [{ role: 'user', chatId: 'u1', data: 'Hi' }] },
    }
  );
  assert.equal(rOrder.telemetry.systemPromotedCount, 0, 'Must stop at first non-promoted surviving pre block to avoid order inversion');
  assert.equal(rOrder.messages[0].content, 'Base Sys0.');
  assert.ok(rOrder.messages[1].content.includes('Small intervening pre block'));
  assert.equal(rOrder.messages[2].content, bigBlockB);

  // Contiguous prefix [sys0, bigBlockA, smallBlock, bigBlockB] -> promotes ONLY bigBlockA, preserving order [sys0+bigBlockA, smallBlock, bigBlockB]
  const rPrefix = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Base Sys0.' },
      { role: 'user', content: bigBlockA },
      { role: 'user', content: 'Small middle pre block.' },
      { role: 'user', content: bigBlockB },
      { role: 'assistant', content: 'Greeting.' },
      { role: 'user', memo: 'u1', removable: true, content: 'Hi' },
    ],
    {
      type: 'model', chatKey: 'c:168pref', assistConfig: cfgCp1, chatState: core.createEmptyChatAssistState(), modelCtx: gem,
      chatObj: { id: 'r168p', message: [{ role: 'user', chatId: 'u1', data: 'Hi' }] },
    }
  );
  assert.equal(rPrefix.telemetry.systemPromotedCount, 1, 'Contiguous prefix promotion must promote only leading bigBlockA');
  assert.ok(rPrefix.messages[0].content.includes('Big Setting A') && !rPrefix.messages[0].content.includes('Big Setting B'));
  assert.ok(rPrefix.messages[1].content.includes('Small middle pre block'));
  assert.equal(rPrefix.messages[2].content, bigBlockB);

  // 5) Fable M2: {A} / empty / {A} / empty oscillation triggers auto_rolled_back within 4 turns!
  const mkOscMsgs = (withBig, t) => [
    { role: 'system', content: 'Base Sys0.' },
    ...(withBig ? [{ role: 'user', content: bigBlockA }] : []),
    { role: 'assistant', content: 'Greeting.' },
    { role: 'user', memo: `u${t}`, removable: true, content: `Turn ${t}` },
  ];
  const mkOscChat = (t) => ({
    id: 'r168osc',
    message: Array.from({ length: t }, (_, i) => ({ role: 'user', chatId: `u${i + 1}`, data: `Turn ${i + 1}` })),
  });
  const o1 = core.applyImplicitCacheAssist(mkOscMsgs(true, 1), {
    type: 'model', chatKey: 'c:168osc', assistConfig: cfgCp1, chatState: core.createEmptyChatAssistState(), modelCtx: gem, chatObj: mkOscChat(1),
  });
  assert.equal(o1.telemetry.systemPromotionStatus, 'promoted');
  const o2 = core.applyImplicitCacheAssist(mkOscMsgs(false, 2), {
    type: 'model', chatKey: 'c:168osc', assistConfig: cfgCp1, chatState: o1.nextChatState, modelCtx: gem, chatObj: mkOscChat(2),
  });
  assert.equal(o2.telemetry.systemPromotionStatus, 'no_large_block');
  assert.equal(o2.nextChatState.systemPromotionState?.mutCount, 1, 'Transition {A}->empty on new turn must increment mutCount to 1');
  const o3 = core.applyImplicitCacheAssist(mkOscMsgs(true, 3), {
    type: 'model', chatKey: 'c:168osc', assistConfig: cfgCp1, chatState: o2.nextChatState, modelCtx: gem, chatObj: mkOscChat(3),
  });
  assert.equal(o3.telemetry.systemPromotionStatus, 'auto_rolled_back', 'Oscillation {A}->empty->{A} must trigger auto_rolled_back within 3 turns (<= 4)');
  assert.equal(o3.nextChatState.systemPromotionState?.autoRolledBack, true);
});

// T169. [High #4] mainDom 거부 시 show_floating='off' 영구 저장 + 풀스크린 대시보드 내 getRootDocument / getFetchLogs withSafePermissionPrompt 래핑
await asyncTest('T169: v0.7.9 persists mainDom denial as show_floating=off and wraps modal getRootDocument/getFetchLogs with withSafePermissionPrompt', async () => {
  // 1) Boot-time getRootDocument() returning null -> persists show_floating='off' & config.showFloating=false
  const hNull = createMockRuntimeHarness({ returnNullGetRootDocument: true });
  try {
    await hNull.bootSettle();
    assert.equal(hNull.argsStore.show_floating, 'off', 'null getRootDocument() must persist show_floating=off');
    assert.ok(hNull.setArgCalls.some((c) => c.k === 'show_floating' && c.v === 'off'));
  } finally {
    await hNull.triggerUnload();
  }

  // 2) Boot-time getRootDocument() throwing -> persists show_floating='off'
  const hThrow = createMockRuntimeHarness({ failGetRootDocument: true });
  try {
    await hThrow.bootSettle();
    assert.equal(hThrow.argsStore.show_floating, 'off', 'Throwing getRootDocument() must persist show_floating=off');
  } finally {
    await hThrow.triggerUnload();
  }

  // 3) Fullscreen dashboard modal open: first getFetchLogs() and settings-tab getRootDocument() wrap with hide -> call -> show:fullscreen
  const hModal = createMockRuntimeHarness({ initialArgs: { show_floating: 'off' }, trackPermCalls: true });
  try {
    await hModal.bootSettle();
    hModal.containerEvents.length = 0;
    await hModal.openDashboard();
    await hModal.flushMicrotasks(60);
    // openDashboard shows fullscreen, then scanFetchLogsNow (permissionState.fetchLogs==='unknown') wraps getFetchLogs in hide/show!
    const flIdx = hModal.containerEvents.indexOf('getFetchLogs');
    assert.ok(flIdx >= 1, `Expected getFetchLogs in containerEvents: ${JSON.stringify(hModal.containerEvents)}`);
    assert.equal(hModal.containerEvents[flIdx - 1], 'hide', 'Initial getFetchLogs while modal open must hideContainer first');
    assert.equal(hModal.containerEvents[flIdx + 1], 'show:fullscreen', 'Initial getFetchLogs while modal open must restore showContainer');

    // Subsequent scan while modal open after fetchLogs==='granted' must NOT flicker hide/show!
    hModal.containerEvents.length = 0;
    await hModal.triggerScanViaOutputHook();
    assert.equal(hModal.containerEvents.includes('hide'), false, 'Already-granted getFetchLogs must NOT flicker hideContainer while modal open');

    // Toggling floating widget ON from settings tab while modal open -> getRootDocument wraps in hide/show!
    const setTab = hModal.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'settings');
    await setTab.dispatch('click');
    await hModal.flushMicrotasks();
    hModal.containerEvents.length = 0;
    await hModal.mockDocument.getElementById('ag-set-floating').dispatch('change', { checked: true });
    await hModal.flushMicrotasks();
    const rdIdx = hModal.containerEvents.indexOf('getRootDocument');
    assert.ok(rdIdx >= 1, `Expected getRootDocument in containerEvents: ${JSON.stringify(hModal.containerEvents)}`);
    assert.equal(hModal.containerEvents[rdIdx - 1], 'hide', 'getRootDocument while modal open must hideContainer first');
    assert.equal(hModal.containerEvents[rdIdx + 1], 'show:fullscreen', 'getRootDocument while modal open must restore showContainer');
  } finally {
    await hModal.triggerUnload();
  }
});

// T170. [High #5 / Fable H4 & M4] promoteAssistReplacerToTail catch/recovery split-brain 차단 + handleBeforeRequest saveAssistStorage 실패 내성
await asyncTest('T170: v0.7.9 closes promoteAssistReplacerToTail catch/recovery split-brain and handleBeforeRequest saveAssistStorage failure split-brain', async () => {
  const gemChat = {
    id: 'room170',
    note: '',
    message: [{ role: 'char', chatId: 'a1', data: 'hi', generationInfo: { model: 'gemini-4-carbon', maxContext: 64000 } }],
  };
  const initAssist = JSON.stringify({
    schemaVersion: 1,
    config: { ...core.createDefaultAssistConfig(), enabled: true, modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false } },
    chatStates: {},
  });

  // 1) promoteAssistReplacerToTail catch: initial add throws AND recovery add returns undefined with replacer permission denied -> must cleanly disable enabled=false!
  const h1 = createMockRuntimeHarness({
    chatObj: gemChat,
    initialArgs: { show_floating: 'off' },
    initialPluginStorage: { anchan_cache_guard_assist_v1: initAssist },
  });
  try {
    await h1.bootSettle();
    await h1.openDashboard();
    const assistTab = h1.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'assist');
    await assistTab.dispatch('click');
    await h1.flushMicrotasks();

    // First add throws -> enters catch; recovery add returns undefined + requestPluginPermission('replacer') returns false -> isRegDenied catches it!
    h1.setAddRisuReplacerThrowCount(1);
    h1.setReturnUndefinedOnAddReplacer(true);
    h1.setDenyReplacerPermission(true);
    await h1.mockDocument.getElementById('ag-assist-promote-tail').dispatch('click');
    await h1.flushMicrotasks();

    assert.equal(h1.getActiveReplacerCount(), 0, 'Lost hook must not leave phantom replacer');
    const savedAfter = JSON.parse(h1.pluginStorageMap.get('anchan_cache_guard_assist_v1') || '{}');
    assert.equal(savedAfter.config.enabled, false, 'Recovery denial in catch must persist assistConfig.enabled=false (no split-brain)');
    assert.equal(h1.mockDocument.getElementById('ag-assist-enabled').checked, false, 'Dashboard UI must reflect enabled=false immediately');
  } finally {
    await h1.triggerUnload();
  }

  // 2) handleBeforeRequest saveAssistStorage() throws -> warn only, STILL returns modified finalMessages (zero split-brain passthrough)!
  const h2 = createMockRuntimeHarness({
    chatObj: gemChat,
    initialArgs: { show_floating: 'off' },
    initialPluginStorage: { anchan_cache_guard_assist_v1: initAssist },
  });
  try {
    await h2.bootSettle();
    h2.setFailPluginStorageSetThrow(true);
    const out = await h2.runBeforeRequest([
      { role: 'system', content: 'Static Base' },
      { role: 'system', memo: 'supaMemory', content: 'Dynamic LTM payload to relocate.' },
      { role: 'user', memo: 'u1', removable: true, content: 'Hello!' },
    ], 'model');
    assert.equal(out.some((m) => m.memo === 'supaMemory'), false, 'saveAssistStorage throw must NOT revert already-modified finalMessages to raw passthrough!');
    assert.equal(out[out.length - 1].memo, 'anchan_assist_tail');
  } finally {
    await h2.triggerUnload();
  }
});

// T171. [Medium #9 / Fable M3] M4 핀 상대 좌표·핀 기준선 · last_user 인라인 LTM · 소규모(1~2턴) LTM 컷 inferredCeilingTokens 보호
test('T171: v0.7.9 M4 pinned relative coordinates, last_user inline LTM detection, and 1-2 turn LTM cut ceiling protection', () => {
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfgM4 = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    windowChunkPct: 20,
    modules: { lorebookAnchor: false, tailRelocation: false, quantizedWindow: true, systemFreeze: false },
  };
  const turnText = 'Steady narrative dialogue line for window tracking. '.repeat(35); // ~450 tok/turn
  const msgsAll = Array.from({ length: 34 }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'char',
    chatId: `p_${i}`,
    data: `T${i}: ${turnText}`,
  }));
  const toPrompt = (slice) =>
    slice.map((m) => ({
      role: m.role === 'char' ? 'assistant' : 'user',
      memo: m.chatId,
      removable: true,
      content: m.data,
    }));

  // 1) Pinned relative coords: pin at p_10 (prevIdxInHist=10), next turn native 1-turn overflow starts at p_11 (firstCurrInPrev=11, relJump=1)
  // Even with AC2 non-stock LTM present and total tokens steady/higher, relJump=1 MUST be treated as genuine native overflow (NOT false jumpedAtLeast3 LTM cut)!
  const pinnedState = {
    ...core.createEmptyChatAssistState(),
    windowStartChatId: 'p_10',
    windowStartChatIndex: 10,
    prevFirstChatId: 'p_0',
    prevLastChatId: 'p_29',
    prevChatCount: 30,
    prevChatIds: Array.from({ length: 30 }, (_, i) => `p_${i}`),
    prevTotalBeforeTokens: 9000,
  };
  const ac2Block = { role: 'system', content: '[Archive Center: records of earlier turns]\n- Summary line.' };
  const rPinnedOverflow = core.applyImplicitCacheAssist(
    [{ role: 'system', content: 'Sys' }, ac2Block, ...toPrompt(msgsAll.slice(11, 32))], // 21 msgs (> pinBaselineCount=20), ~9500 tok
    {
      type: 'model',
      chatKey: 'c:171pin',
      assistConfig: cfgM4,
      chatState: pinnedState,
      modelCtx: gem,
      chatObj: { id: 'r171p', message: msgsAll.slice(0, 32) },
    }
  );
  assert.equal(rPinnedOverflow.telemetry.windowSkippedLtmCut, false, '1-turn overflow past pin (relJump=1) must NOT be misclassified as >=3 jump LTM cut');
  assert.equal(rPinnedOverflow.telemetry.windowChunkStepFired, true, '1-turn overflow past pin must fire reactive chunk trim');

  // 2) Small (1-2 turn) LTM cut with last_user inline JevArchive LTM + >10% token drop -> skippedLtmCut=true, inferredCeilingTokens stays null!
  const heavyTurn = 'Very long detailed scene narration spanning multiple paragraphs. '.repeat(140); // ~2200 tok
  const smallCutChat = Array.from({ length: 12 }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'char',
    chatId: `sc_${i}`,
    data: i < 2 ? `Heavy ${i}: ${heavyTurn}` : `Short ${i}: Normal dialogue exchange.`,
  }));
  const rBase = core.applyImplicitCacheAssist(
    [{ role: 'system', content: 'Sys' }, ...toPrompt(smallCutChat.slice(0, 10))],
    {
      type: 'model', chatKey: 'c:171small', assistConfig: cfgM4, chatState: core.createEmptyChatAssistState(), modelCtx: gem,
      chatObj: { id: 'r171s', message: smallCutChat.slice(0, 10) },
    }
  );
  // Turn 2: JevArchive last_user mode summarizes & cuts just the 2 heavy front turns -> 2-turn jump, tokens drop > 40%!
  const promptAfterSmallCut = toPrompt(smallCutChat.slice(2, 12));
  const lastIdx = promptAfterSmallCut.length - 1;
  promptAfterSmallCut[lastIdx] = {
    ...promptAfterSmallCut[lastIdx],
    role: 'user',
    content: '[Memory]\nSummary of turns 0-1 in JevArchive last_user mode.\n[/Memory]\n\n' + promptAfterSmallCut[lastIdx].content,
  };
  const rSmallLtmCut = core.applyImplicitCacheAssist(
    [{ role: 'system', content: 'Sys' }, ...promptAfterSmallCut],
    {
      type: 'model', chatKey: 'c:171small', assistConfig: cfgM4, chatState: rBase.nextChatState, modelCtx: gem,
      chatObj: { id: 'r171s', message: smallCutChat.slice(0, 12) },
    }
  );
  assert.equal(rSmallLtmCut.telemetry.windowSkippedLtmCut, true, '1-2 turn LTM cut with last_user inline LTM & >10% token drop must set skippedLtmCut=true');
  assert.equal(rSmallLtmCut.telemetry.windowTrimmedCount, 0, 'Must NOT double-trim on 1-2 turn LTM cut');
  assert.equal(rSmallLtmCut.nextChatState.inferredCeilingTokens, null, 'Must NOT pollute inferredCeilingTokens on 1-2 turn LTM cut');
});

// T172. [Medium #10] OpenAI Responses API usage Anthropic 오분류 차단 및 가짜 BP0 경보 제거
test('T172: v0.7.9 prevents OpenAI Responses API usage from misclassifying as Anthropic or raising false BP0', () => {
  // 1) Responses API usage omitting input_tokens_details (has total_tokens & output_tokens_details)
  const respUsage = core.parseResponseUsage(
    JSON.stringify({
      usage: {
        input_tokens: 18000,
        output_tokens: 450,
        total_tokens: 18450,
        output_tokens_details: { reasoning_tokens: 120 },
      },
    }),
    200
  );
  assert.equal(respUsage.found, true);
  assert.equal(respUsage.providerType, 'openai', 'Responses API usage with total_tokens/output_tokens_details must route to OpenAI, not Anthropic');
  assert.equal(respUsage.promptTokens, 18000);
  assert.equal(respUsage.outputTokens, 450);
  assert.equal(respUsage.thoughtTokens, 120);

  // 2) Full ingestFetchLogs + evaluateGuardStatus on /v1/responses -> stays openai_responses and never triggers false BP0!
  const store = core.createSessionStore();
  const cfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, chibiTone: false, ttlMode: 'auto' };
  core.ingestFetchLogs(
    store,
    [
      {
        url: 'https://api.openai.com/v1/responses',
        status: 200,
        timestamp: 1765820000000,
        body: JSON.stringify({
          model: 'gpt-5',
          instructions: 'Static system instructions for roleplay.',
          input: [
            { role: 'user', content: 'Hello there, let us start chapter one.' },
            { role: 'assistant', content: 'Certainly, the gates open slowly.' },
            { role: 'user', content: 'I step inside the hall.' },
          ],
        }),
        response: JSON.stringify({
          id: 'resp_172',
          model: 'gpt-5',
          usage: {
            input_tokens: 24000,
            output_tokens: 320,
            total_tokens: 24320,
            output_tokens_details: { reasoning_tokens: 80 },
          },
        }),
      },
    ],
    'c172:r1',
    {}
  );
  assert.equal(store.mainHistory.length, 1);
  assert.equal(store.mainHistory[0].format, 'openai_responses', 'Format must remain openai_responses (never upgraded to anthropic)');
  const st = core.evaluateGuardStatus(store.mainHistory, cfg, 'c172:r1');
  assert.notEqual(st.mood, 'sleep', 'T172 must actually evaluate the ingested room turn (never idle/sleep false pass)');
  assert.equal(st.noCacheControlWarn, false, 'OpenAI Responses API must NEVER trigger false Anthropic BP0 warning');
});

// T173. [Medium #11] redactSensitiveText 241~4096자 장문 따옴표 시크릿 마스킹 및 RFC IPv6(7그룹+::, %zone, /cidr) 누출 차단
test('T173: v0.7.9 redactSensitiveText masks 241-4096 char quoted secrets and full RFC IPv6 variants while preserving T161/T165 non-IPv6 tokens', () => {
  const longSecret = 'S'.repeat(600);
  const longToken = 'T'.repeat(500);
  const sample = [
    `"api_key": "${longSecret}"`,
    `"token": "${longToken}"`,
    'b1=[1:2:3:4:5:6:7::]',
    'b2=::1:2:3:4:5:6:7',
    'b3=1:2:3:4:5:6:7::',
    'b4=1::2:3:4:5:6:7',
    'b5=fe80::1%eth0',
    'b6=2001:db8::/32',
    'b7=2001:db8::1/64',
    'keep1=[88276]',
    'keep2=[18:44:07]',
    'keep3=[dead:beef:cafe]',
  ].join(' | ');
  const out = core.redactSensitiveText(sample);

  assert.ok(out.includes('"api_key": "[REDACTED]"'), `600-char quoted api_key must be redacted: ${out}`);
  assert.ok(out.includes('"token": "[REDACTED]"'), `500-char quoted token must be redacted: ${out}`);
  assert.equal(out.includes(longSecret.slice(0, 30)), false);
  assert.equal(out.includes(longToken.slice(0, 30)), false);

  for (const tag of ['b1=[REDACTED_IPV6]', 'b2=[REDACTED_IPV6]', 'b3=[REDACTED_IPV6]', 'b4=[REDACTED_IPV6]', 'b5=[REDACTED_IPV6]', 'b6=[REDACTED_IPV6]', 'b7=[REDACTED_IPV6]']) {
    assert.ok(out.includes(tag), `RFC IPv6 variant ${tag} must be redacted: ${out}`);
  }
  for (const leak of ['1:2:3:4:5:6:7', 'fe80::1', 'eth0', '2001:db8']) {
    assert.equal(out.includes(leak), false, `IPv6 redaction leaked "${leak}": ${out}`);
  }
  for (const keep of ['keep1=[88276]', 'keep2=[18:44:07]', 'keep3=[dead:beef:cafe]']) {
    assert.ok(out.includes(keep), `Non-IPv6 bracket token ${keep} must remain intact: ${out}`);
  }
});

// T174. [Medium #12 & #14-Anchan] SafeElement.setStyle 0건 camelCase 검증 + 플로팅 위젯 드래그 dragSessionEpoch / isMountStale 레이스 방어
await asyncTest('T174: v0.7.9 enforces kebab-case SafeElement.setStyle and hardens floating widget drag against unmount/stale-session races', async () => {
  // 1) Static contract: zero camelCase property names passed to .setStyle(...)
  const setStyleMatches = [...rawSource.matchAll(/\.setStyle\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assert.ok(setStyleMatches.length >= 15, 'Expected SafeElement.setStyle calls in source');
  for (const prop of setStyleMatches) {
    assert.equal(/[A-Z]/.test(prop), false, `SafeElement.setStyle must use kebab-case, found camelCase: ${prop}`);
  }

  // 2) Drag race E2E: unmountFloatingWidget while pointerdown is awaiting rootDoc.addEventListener -> 0 leaked root listeners, 0 zombie openDashboard!
  const h = createMockRuntimeHarness({ startNow: 1765830000000 });
  try {
    await h.bootSettle();
    const avatar = h.getNode(['x-anchan-avatar', '1']);
    assert.ok(avatar, 'Floating widget avatar should mount');

    // Suspend the 2nd rootDoc.addEventListener ('pointercancel') mid-drag setup
    h.setDelayNextRootAddListenerCalls(1);
    const dragDownPromise = avatar.trigger('pointerdown', { clientX: 100, clientY: 100 });
    await h.flushMicrotasks(20);
    assert.equal(h.rootAddListenerGates.length, 1, 'pointerdown should suspend mid-registration');

    // Unmount widget (via settings toggle or unload) while pointerdown is still suspended!
    await h.triggerUnload();
    // Release suspended addEventListener -> stale drag must clean up immediately and never leak listeners or open dashboard!
    h.rootAddListenerGates.shift()();
    await dragDownPromise;
    await h.flushMicrotasks(20);
    assert.equal(h.getRootListenerCount(), 0, 'Stale drag after unmount must leave 0 rootDoc listeners');
    assert.equal(h.containerEvents.includes('show:fullscreen'), false, 'Stale drag after unmount must never trigger zombie openDashboard');
  } finally {
    await h.triggerUnload();
  }
});

// T175. [Medium #17 & Low] Lu-chan 리스 상수/15s TTL · plugin_summary totalWriteExtraUsd · STORAGE_KEY_DEVICE 손상 JSON 비파괴 가드 · dead code 정리 · 0.7.9 메타/500B 헤더 검증
await asyncTest('T175: v0.7.9 aligns Lu-chan lease TTL=15s, fixes plugin_summary totalWriteExtraUsd, guards corrupted device storage, removes dead code, and meets 500B header invariants', async () => {
  // 1) Lu-chan lease constants & 15,000ms boundary
  assert.equal(core.LUCHAN_LEASE_KEY_PREFIX, 'luchan_gcm_tab_lease_v1::');
  assert.equal(core.LUCHAN_LEASE_TTL_MS, 15000);

  const gemChat = {
    id: 'room175',
    note: '',
    message: [{ role: 'char', chatId: 'a1', data: 'hi', generationInfo: { model: 'gemini-4-carbon', maxContext: 64000 } }],
  };
  const hLease = createMockRuntimeHarness({
    startNow: 1765840000000,
    chatObj: gemChat,
    initialArgs: { show_floating: 'off' },
    initialPluginStorage: {
      anchan_cache_guard_assist_v1: JSON.stringify({
        schemaVersion: 1,
        config: { ...core.createDefaultAssistConfig(), enabled: true, modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false } },
        chatStates: {},
      }),
    },
  });
  try {
    await hLease.bootSettle();
    const baseMsgs = [
      { role: 'system', content: 'Static System' },
      { role: 'system', memo: 'supaMemory', content: 'Dynamic LTM payload' },
      { role: 'user', memo: 'u1', removable: true, content: 'Hello' },
    ];
    // 14s old lease (< 15s) -> conflict_luchan passthrough!
    hLease.safeLocalMap.set(
      `${core.LUCHAN_LEASE_KEY_PREFIX}room175`,
      JSON.stringify({ tabId: 'tab_a', chatId: 'room175', ts: hLease.getClock() - 14000 })
    );
    const out14s = await hLease.runBeforeRequest(baseMsgs, 'model');
    assert.equal(out14s.some((m) => m.memo === 'supaMemory'), true, '14s Lu-chan lease (<15s) must pause assist as conflict_luchan');

    // 16s old lease (>= 15s) -> expired, assist runs normally!
    hLease.safeLocalMap.set(
      `${core.LUCHAN_LEASE_KEY_PREFIX}room175`,
      JSON.stringify({ tabId: 'tab_a', chatId: 'room175', ts: hLease.getClock() - 16000 })
    );
    const out16s = await hLease.runBeforeRequest(baseMsgs, 'model');
    assert.equal(out16s.some((m) => m.memo === 'supaMemory'), false, '16s Lu-chan lease (>=15s) must be treated as expired');
  } finally {
    await hLease.triggerUnload();
  }

  // 2) plugin_summary buildSafeDiagnosticReport includes writeExtra + netSaved when Anthropic plugin lane has writeExtraUsd > 0
  const pStore = core.createSessionStore();
  pStore.pluginLanes.set('lane:anth_p', {
    laneId: 'lane:anth_p',
    displayName: 'Anthropic Aux',
    familyLabel: 'Aux',
    model: 'claude-sonnet-4-6',
    format: 'anthropic',
    history: [
      {
        id: 'p175-1',
        ts: 1765840000000,
        _seq: 1,
        isError: false,
        format: 'anthropic',
        model: 'claude-sonnet-4-6',
        usage: { found: true, promptTokens: 80000, cachedTokens: 50000, cacheCreationTokens: 15000, outputTokens: 500, hitPct: 62.5, providerType: 'anthropic' },
        diff: { comparable: true, causeCode: 'plugin_payload_changed', prefixMatchPct: 90 },
      },
    ],
  });
  const safePlugReport = core.buildSafeDiagnosticReport([], {}, { cacheWarnStreak: 3 }, 'c175', null, {
    scope: 'plugin_summary',
    store: pStore,
  });
  assert.ok(safePlugReport.includes('쓰기 추가 $') && safePlugReport.includes('순절감 $'), `plugin_summary safe report must include writeExtra & netSaved: ${safePlugReport}`);

  // 3) Corrupted STORAGE_KEY_DEVICE JSON guard: must NOT destructively overwrite corrupted raw string on saveDeviceState!
  const corruptedRaw = '{corrupted_device_json:::not_valid';
  const hCorrupt = createMockRuntimeHarness({
    initialArgs: { show_floating: 'off' },
    initialLocalStorage: { anchan_cache_guard_device_v3: corruptedRaw },
  });
  try {
    await hCorrupt.bootSettle();
    await hCorrupt.openDashboard();
    const setTab = hCorrupt.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'settings');
    await setTab.dispatch('click');
    await hCorrupt.flushMicrotasks();
    // Changing monitor_scope or resetting widget pos must NOT overwrite corruptedRaw!
    await hCorrupt.mockDocument.getElementById('ag-set-scope').dispatch('change', { value: 'main_only' });
    await hCorrupt.flushMicrotasks();
    await hCorrupt.mockDocument.getElementById('ag-reset-pos').dispatch('click');
    await hCorrupt.flushMicrotasks();
    assert.equal(
      hCorrupt.localMap.get('anchan_cache_guard_device_v3'),
      corruptedRaw,
      'Corrupted STORAGE_KEY_DEVICE JSON must be preserved non-destructively (never overwritten)'
    );
  } finally {
    await hCorrupt.triggerUnload();
  }

  // 4) Dead code & export contracts + dynamic header/version/arg/SafeElement invariants
  assert.equal(rawSource.includes('function bucketMatchesDialogueProbes'), false, 'Confirmed dead function bucketMatchesDialogueProbes must be removed');
  assert.equal(typeof core.isSafeStructuralHeaderHint, 'function', 'Exported isSafeStructuralHeaderHint must remain intact');
  const verMatch = rawSource.match(/^\/\/@version\s+([^\r\n]+)/m);
  assert.ok(verMatch, '//@version header line must exist');
  assert.equal(verMatch[1].trim(), core.PLUGIN_VERSION, '//@version header must match core.PLUGIN_VERSION dynamically');
  const verLineEnd = verMatch.index + verMatch[0].length;
  const updMatch = rawSource.match(/\/\/@update-url [^\r\n]+/);
  assert.ok(updMatch);
  const updLineEnd = updMatch.index + updMatch[0].length;
  const verEndBytes = Buffer.byteLength(rawSource.slice(0, verLineEnd), 'utf8');
  const updEndBytes = Buffer.byteLength(rawSource.slice(0, updLineEnd), 'utf8');
  assert.ok(verEndBytes <= 500, `verEndBytes must be <= 500, got ${verEndBytes}`);
  assert.ok(updEndBytes <= 500, `updEndBytes must be <= 500, got ${updEndBytes}`);
  const argLines = rawSource.match(/^\/\/@arg\s+[^\r\n]+/gm) || [];
  assert.equal(argLines.length, 9, `An-chan must preserve exactly 9 //@arg lines, got ${argLines.length}`);
  const codeWithoutComments = rawSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.equal(/setAttribute\s*\(\s*['"]src['"]/.test(codeWithoutComments), false, 'SafeElement setAttribute("src", ...) must never be used');
});

// =========================================================================
// v0.7.9 최종 실전 패치 회귀 테스트 (T176 ~ T180)
// =========================================================================

// T176. 후행 프롬프트 세그먼트(30~60개, 리제·사람인가 패턴) 메인 오분류 교정(최대 160세그먼트 역순 early-exit) + Export auxReason 표기(본문 0% 노출)
test('T176: v0.7.9 scans up to 160 trailing segments with early-exit for chatObj/beforeRequest whitelists and prints safe auxReason in exports', () => {
  const carbonUrl = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent';
  const t0 = 1765850000000;
  const okGem = JSON.stringify({
    usageMetadata: { promptTokenCount: 52000, cachedContentTokenCount: 44000, candidatesTokenCount: 300 },
  });

  const dialogueTurns = [
    { role: 'user', data: '안개 낀 항구의 오래된 시계탑 아래에서 낡은 열쇠 꾸러미를 주웠다. 자정이 다 되어 가고 있었다.' },
    { role: 'char', data: '리제는 붉은 외투 깃을 여미며 시계탑 꼭대기를 올려다보았다. "열쇠 번호가 47번이면 지하 보관실로 이어집니다."' },
    { role: 'user', data: '녹슨 철문을 밀고 내려가자 젖은 돌계단 끝에 희미한 가스등 불빛이 흔들리고 있었다.' },
    { role: 'char', data: '그녀가 손전등을 비추자 벽면 가득 항해 일지와 암호 지도들이 가지런히 꽂혀 있는 모습이 드러났다.' },
    { role: 'user', data: '가운데 책상 위의 가죽 노트를 펼치자 마지막 페이지에 오늘 날짜와 우리 이름이 적혀 있었다.' },
    { role: 'char', data: '리제의 표정이 굳어졌다. "누군가 우리가 이곳에 올 것을 미리 알고 함정을 파 둔 모양입니다."' },
  ];

  // 대화 뒤에 52개 후행 프롬프트 세그먼트가 붙는 리제·사람인가 패턴
  const contentsWithTrailing = [
    ...dialogueTurns.map((m) => ({ role: m.role === 'char' ? 'model' : 'user', parts: [{ text: m.data }] })),
  ];
  for (let i = 1; i <= 52; i++) {
    contentsWithTrailing.push({
      role: i % 2 === 1 ? 'user' : 'model',
      parts: [{ text: `[Trailing Preset Rule #${i}] Follow formatting guideline block ${i} strictly without repeating OOC notes.` }],
    });
  }

  const chatObj = { id: 'rize-room-176', message: dialogueTurns };
  const chatSig = core.buildChatObjDialogueFingerprint(chatObj);
  const reqBody = JSON.stringify({
    systemInstruction: { parts: [{ text: 'Main RP narrator system rules for harbor mystery story.' }] },
    contents: contentsWithTrailing,
  });
  const req = core.classifyAndExtractRequest(reqBody, carbonUrl);

  // 1) chatObj 2차 화이트리스트: 기존 24세그먼트 컷이라면 52개 후행 세그먼트 때문에 mismatch였으나 이제 100% matched!
  const chatMatch = core.matchFetchReqAgainstChatObjSig(req, chatSig);
  assert.equal(chatMatch.status, 'matched', `52 trailing segments must still match chatObj (got ${JSON.stringify(chatMatch)})`);
  assert.ok(chatMatch.matchedCount >= 2, `Expected >=2 matched buckets, got ${chatMatch.matchedCount}`);

  // 2) beforeRequest 1차 화이트리스트: 기존 16세그먼트 컷 제거 -> 52개 후행 세그먼트에도 100% matched!
  const emitMessages = [
    { role: 'system', content: 'Main RP narrator system rules for harbor mystery story.' },
    ...dialogueTurns.map((m) => ({ role: m.role === 'char' ? 'assistant' : 'user', content: m.data })),
  ];
  const emitSig = core.buildBeforeRequestMainFingerprint(emitMessages);
  const beforeMatch = core.matchFetchReqAgainstBeforeRequestSig(req, emitSig);
  assert.equal(beforeMatch.status, 'matched', `52 trailing segments must match beforeRequest emitSig (got ${JSON.stringify(beforeMatch)})`);
  assert.equal(beforeMatch.lastUserMatched, true, 'lastUserMatched must be found beyond trailing 3 segments');

  // 3) ingestFetchLogs E2E: 리제/사람인가 요청은 메인 유지 + 미등록 OOC 보조 챗은 여전히 chat_context_mismatch 격리
  const store = core.createSessionStore();
  const alienOocBody = JSON.stringify({
    systemInstruction: { parts: [{ text: 'Secret side character planner assistant for unrelated lore notes.' }] },
    contents: [
      { role: 'user', parts: [{ text: 'Summarize market prices of wheat and timber across northern provinces for chapter outline.' }] },
      { role: 'model', parts: [{ text: 'Northern timber rose by twelve percent while harbor grain tariffs remained flat.' }] },
      { role: 'user', parts: [{ text: 'Now list three merchant guild rivals with conflicting trade routes and debts.' }] },
    ],
  });
  core.ingestFetchLogs(
    store,
    [
      { url: carbonUrl, status: 200, body: alienOocBody, response: okGem, timestamp: t0 + 2000 },
      { url: carbonUrl, status: 200, body: reqBody, response: okGem, timestamp: t0 },
    ],
    'rize-room-176',
    { chatObj, nowMs: t0 + 3000 }
  );
  assert.equal(store.mainHistory.length, 1, 'Main RP with 52 trailing segments must remain in mainHistory');
  assert.equal(store.pluginLanes.size, 1, 'Unrelated multi-turn OOC call must still be isolated to pluginLanes');
  const isolatedLane = [...store.pluginLanes.values()][0];
  assert.equal(isolatedLane.history[0].auxReason, 'chat_context_mismatch');

  // 4) Export (AI Consult: main / plugin_summary / sub-lane + Safe Diagnostic Report) auxReason 표기 & RP 본문 0% 유출 검증
  const cfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, ttlMode: 'auto', chibiTone: false };
  const stMain = core.evaluateGuardStatus(store.history, cfg, 'rize-room-176');
  const consultMain = core.buildAiConsultExport(store.history, stMain, cfg, 'rize-room-176', store.diagnostics, {
    scope: 'main',
    store,
  });
  const consultPluginSum = core.buildAiConsultExport(store.history, stMain, cfg, 'rize-room-176', store.diagnostics, {
    scope: 'plugin_summary',
    store,
  });
  const stLane = core.evaluateGuardStatus(isolatedLane.history, cfg, 'rize-room-176', { scope: isolatedLane.laneId, lane: isolatedLane });
  const consultSubLane = core.buildAiConsultExport(isolatedLane.history, stLane, cfg, 'rize-room-176', store.diagnostics, {
    scope: isolatedLane.laneId,
    store,
    lane: isolatedLane,
  });
  const safePlugSum = core.buildSafeDiagnosticReport(store.history, stMain, cfg, 'rize-room-176', store.diagnostics, {
    scope: 'plugin_summary',
    store,
  });
  const safeSubLane = core.buildSafeDiagnosticReport(isolatedLane.history, stLane, cfg, 'rize-room-176', store.diagnostics, {
    scope: isolatedLane.laneId,
    store,
    lane: isolatedLane,
  });

  for (const [name, txt] of [
    ['consultMain', consultMain],
    ['consultPluginSum', consultPluginSum],
    ['consultSubLane', consultSubLane],
    ['safePlugSum', safePlugSum],
    ['safeSubLane', safeSubLane],
  ]) {
    assert.ok(txt.includes('chat_context_mismatch'), `${name} must include auxReason chat_context_mismatch`);
    assert.equal(txt.includes('지하 보관실'), false, `${name} must NOT leak main RP prose`);
    assert.equal(txt.includes('wheat and timber'), false, `${name} must NOT leak aux prose`);
  }
});

// T177. buildChatObjDialogueFingerprint CoT/style/HTML주석 선행 제거 + 선두 미닫힘/고아 닫는 태그 + 본문 중간 미닫힘 보존 + ReDoS 내성
test('T177: v0.7.9 strips <Thoughts>/<thinking>/<style>/HTML comments before 1200-char slicing with O(n) ReDoS immunity and unclosed-tag edge safety', () => {
  const carbonUrl = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent';
  const longCot = `<Thoughts>\n${'Internal chain-of-thought reasoning step about character pacing and foreshadowing. '.repeat(60)}\n</Thoughts>`;
  const longStyle = `<STYLE type="text/css">\n${'.status-panel-box { border: 1px solid #334155; padding: 8px; }\n'.repeat(55)}\n</STYLE>`;
  const htmlComment = `<!-- hidden tracker metadata ${'x'.repeat(1800)} -->`;

  const realLine1 = '나는 눈보라가 몰아치는 북쪽 관측소 지붕 위로 올라가 얼어붙은 안테나를 손으로 두드렸다.';
  const realLine2 = '설희는 뜨거운 보온병을 건네며 무전기 주파수를 142.8 메가헤르츠로 천천히 맞추었다.';
  const realLine3 = '잡음 너머로 남쪽 기지에서 보내는 모스 부호가 세 번 연속으로 또렷하게 울려 퍼졌다.';

  const chatObjWithHeavyMarkup = {
    id: 'cot-room-177',
    message: [
      { role: 'char', data: `${longCot}\n${realLine1}\n${longStyle}` },
      { role: 'char', data: `<THINKING>\n${'Plan emotional beat carefully. '.repeat(90)}\n</THINKING>\n${htmlComment}\n${realLine2}\n${longStyle}` },
      { role: 'char', data: `${longCot}\n${realLine3}` },
      // 선두 미닫힘 CoT 태그 -> 대사 지문 오염 금지 (버킷 미생성)
      { role: 'char', data: `<Thoughts>Unclosed interrupted stream reasoning only without any closing tag ${'alpha beta gamma '.repeat(40)}` },
    ],
  };

  const chatSig = core.buildChatObjDialogueFingerprint(chatObjWithHeavyMarkup);
  assert.equal(chatSig.usableCount, 3, 'All 3 real messages buried between >4KB CoT/style blocks must produce buckets, excluding unclosed leading CoT');

  // API 요청에는 CoT/style 없이 실제 대사만 전송 -> 100% matched!
  const apiReq = core.classifyAndExtractRequest(
    JSON.stringify({
      systemInstruction: { parts: [{ text: 'Arctic outpost story narrator.' }] },
      contents: [
        { role: 'model', parts: [{ text: realLine1 }] },
        { role: 'model', parts: [{ text: realLine2 }] },
        { role: 'model', parts: [{ text: realLine3 }] },
      ],
    }),
    carbonUrl
  );
  const m = core.matchFetchReqAgainstChatObjSig(apiReq, chatSig);
  assert.equal(m.status, 'matched', `API request without CoT/style must match markup-heavy chatObj (got ${JSON.stringify(m)})`);
  assert.equal(m.matchedCount, 3);

  // 엣지케이스: 선두 고아 닫는 태그(앞 CoT 폐기 + 뒤 본문 보존) & 본문 중간 미닫힘 <think>(뒤 본문 보존)
  const orphanCleaned = core.stripNonDialogueMarkupForProbe('leaked cot preamble</Thoughts>\n실제 대사가 여기부터 시작됩니다.');
  assert.equal(orphanCleaned.includes('leaked cot preamble'), false, 'Leading orphan </Thoughts> preamble must be dropped');
  assert.ok(orphanCleaned.includes('실제 대사가 여기부터 시작됩니다.'), 'Dialogue after orphan </Thoughts> must survive');

  const midUnclosed = core.stripNonDialogueMarkupForProbe('그녀가 물었다. What do you <think> about this? 나는 고개를 끄덕였다.');
  assert.ok(midUnclosed.includes('나는 고개를 끄덕였다.'), 'Unclosed <think> mid-prose must NOT wipe subsequent dialogue');

  const unclosedLeading = core.stripNonDialogueMarkupForProbe('   <thinking>only internal thoughts forever');
  assert.equal(unclosedLeading.trim(), '', 'Leading unclosed <thinking> must be stripped cleanly');

  // ReDoS 내성: 10,000개 미닫힘 <Thoughts> 태그도 선형 시간(<150ms) 완료
  const evilInput = '<Thoughts>'.repeat(10000) + 'tail_prose_marker';
  const tStart = Date.now();
  const evilOut = core.stripNonDialogueMarkupForProbe(evilInput);
  const elapsedMs = Date.now() - tStart;
  assert.equal(evilOut.trim(), '', 'Leading repeated unclosed <Thoughts> must strip in linear time');
  assert.ok(elapsedMs < 150, `stripNonDialogueMarkupForProbe must be O(n) ReDoS-safe, took ${elapsedMs}ms`);
});

// T178. PocketRisu 2MB 로그 절단 1단계 복구(repaired) + 홀수 백슬래시 경계 보정 + inlineData 불변 구간 해시(거짓 프리픽스 파손 0건)
test('T178: v0.7.9 repairs PocketRisu 2MB omitted-marker JSON (including odd-backslash boundary) and stabilizes inlineData hashes across turns', () => {
  const carbonUrl = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent';
  const t0 = 1765860000000;
  const okGem = JSON.stringify({
    usageMetadata: { promptTokenCount: 120000, cachedContentTokenCount: 108000, candidatesTokenCount: 350 },
  });

  // 1) 홀수 개 백슬래시 경계 이스케이프 보정 테스트
  const oddBsRaw = '{"model":"gemini-4-carbon","contents":[{"role":"user","parts":[{"text":"prefix\\\\\\\n\n...[950 KB omitted]...\n\nsuffix"}]}]}';
  const repairedOdd = core.repairPocketRisuTruncatedJson(oddBsRaw);
  assert.ok(repairedOdd && repairedOdd.parsed && Array.isArray(repairedOdd.parsed.contents), 'Odd-backslash omitted marker must repair cleanly');

  // 2) 대용량 inlineData (PDF) 절단 2턴 연속: 매 턴 omitted 바이트 수와 남은 길이가 변해도 프리픽스 100% 일치 (거짓 파손 경보 0건!)
  const pdfHead = 'JVBERi0xLjcK' + 'A'.repeat(400);
  const pdfTail = 'Z'.repeat(400) + 'JSVFT0YK';
  const makeTruncatedPdfBody = (omittedKb, midJunkLen, extraTurns) => {
    const dataWithMarker = `${pdfHead}${'M'.repeat(midJunkLen)}\n\n...[ ${omittedKb} KB omitted ]...\n\n${'N'.repeat(midJunkLen)}${pdfTail}`;
    const contents = [
      { role: 'user', parts: [{ inlineData: { mimeType: 'application/pdf', data: dataWithMarker } }, { text: '이 PDF 문서를 분석해 줘.' }] },
      { role: 'model', parts: [{ text: '문서 핵심 요약을 정리해 드리겠습니다.' }] },
      ...extraTurns,
    ];
    // raw JSON 문자열 안에 literal newline 마커가 그대로 들어간 PocketRisu 절단 상태 시뮬레이션
    return JSON.stringify({
      systemInstruction: { parts: [{ text: 'Document analyst assistant.' }] },
      contents,
    }).replace(/\\n\\n\.\.\.\[ (\d+) KB omitted \]\.\.\.\\n\\n/g, '\n\n...[$1 KB omitted]...\n\n');
  };

  const turn1Body = makeTruncatedPdfBody(1240, 300, []);
  const turn2Body = makeTruncatedPdfBody(1318, 120, [
    { role: 'user', parts: [{ text: '3장 결론 부분만 더 자세히 설명해 줘.' }] },
  ]);

  // 원본 rawBody는 literal newline 때문에 일반 JSON.parse 실패 상태임을 확인
  assert.throws(() => JSON.parse(turn1Body), 'Simulated PocketRisu truncated body must fail raw JSON.parse');

  const cls1 = core.classifyFetchLogEntry(turn1Body, carbonUrl);
  assert.equal(cls1.kind, 'llm');
  assert.equal(cls1.req.bodyTruncated, 'repaired');
  assert.equal(cls1.req.truncatedRawOnly, false);

  const store = core.createSessionStore();
  core.ingestFetchLogs(store, [{ url: carbonUrl, status: 200, body: turn1Body, response: okGem, timestamp: t0 }], 'pdf-room-178');
  core.ingestFetchLogs(
    store,
    [
      { url: carbonUrl, status: 200, body: turn2Body, response: okGem, timestamp: t0 + 15000 },
      { url: carbonUrl, status: 200, body: turn1Body, response: okGem, timestamp: t0 },
    ],
    'pdf-room-178'
  );

  assert.equal(store.mainHistory.length, 2);
  const latest = store.mainHistory[0];
  assert.equal(latest.bodyTruncated, 'repaired');
  assert.equal(latest.diff.comparable, true);
  assert.equal(latest.diff.prefixMatchPct, 100, `Repaired inlineData must keep 100% prefix match across varying omitted sizes (got ${latest.diff.prefixMatchPct}%)`);
  assert.equal(latest.rawMetaDiag, null, 'Repaired body must suppress false rawMetaDiag diffs');
  const st = core.evaluateGuardStatus(store.history, { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70 }, 'pdf-room-178');
  assert.notEqual(st.severity, 'warn', 'Repaired 2MB inlineData turn must NOT trigger false prefix break warning');
});

// T179. PocketRisu 2MB 구조적 절단 2단계 폴백(structural · 실측 전용) + lastMainByChat/화이트리스트/Tier5B 보호 + 비채팅 배제
test('T179: v0.7.9 handles structurally broken PocketRisu 2MB logs as measured-only without poisoning lastMainByChat or misclassifying as aux', () => {
  const carbonUrl = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent';
  const claudeUrl = 'https://api.anthropic.com/v1/messages';
  const t0 = 1765870000000;
  const okGem1 = JSON.stringify({
    usageMetadata: { promptTokenCount: 100000, cachedContentTokenCount: 80000, candidatesTokenCount: 250 },
  });
  const okGem2 = JSON.stringify({
    usageMetadata: { promptTokenCount: 140000, cachedContentTokenCount: 119000, candidatesTokenCount: 300 },
  });
  const okAnth = JSON.stringify({
    usage: { input_tokens: 10000, cache_read_input_tokens: 90000, cache_creation_input_tokens: 0, output_tokens: 200 },
  });

  const chatObj = {
    id: 'struct-room-179',
    message: [
      { role: 'user', data: '우리는 항구 창고에서 발견한 오래된 지도 두 장을 테이블에 나란히 펼쳐 놓았다.' },
      { role: 'char', data: '그녀는 돋보기로 등대 좌표와 해류 표시를 대조하며 숨겨진 암초 위치를 짚어냈다.' },
      { role: 'user', data: '이제 첨부한 항해 도면 PDF 두 권과 방금 찍은 사진까지 함께 대조해 보자.' },
    ],
  };

  const turn1Normal = JSON.stringify({
    systemInstruction: { parts: [{ text: 'Long harbor adventure narrator with full map lore.' }] },
    contents: [
      { role: 'user', parts: [{ text: chatObj.message[0].data }] },
      { role: 'model', parts: [{ text: chatObj.message[1].data }] },
    ],
  });

  // 2턴: 복수 PDF로 JSON 구조 괄호 자체가 중간 절단되어 1단계 치환 후에도 JSON.parse 실패하는 극단 케이스
  const turn2Structural =
    '{"systemInstruction":{"parts":[{"text":"Long harbor adventure narrator with full map lore."}]},"contents":[{"role":"user","parts":[{"inlineData":{"mimeType":"application/pdf","data":"JVBERi0xLjc' +
    '\n\n...[2450 KB omitted]...\n\n' +
    'broken_mid_object_without_closing_bracket"}]}';

  const turn3Normal = JSON.stringify({
    systemInstruction: { parts: [{ text: 'Long harbor adventure narrator with full map lore.' }] },
    contents: [
      { role: 'user', parts: [{ text: chatObj.message[0].data }] },
      { role: 'model', parts: [{ text: chatObj.message[1].data }] },
      { role: 'user', parts: [{ text: chatObj.message[2].data }] },
    ],
  });

  // 비채팅 구조적 절단(:embedContent)은 반드시 ignored_media로 배제!
  const embedStructural = '{"content":{"parts":[{"text":"abc\n\n...[1800 KB omitted]...\n\nxyz"}]';
  const embedRes = core.classifyFetchLogEntry(
    embedStructural,
    'https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:embedContent'
  );
  assert.equal(embedRes.kind, 'ignored_media');
  assert.equal(embedRes.mediaType, 'embedding');

  // 2단계 수용 검증
  const cls2 = core.classifyFetchLogEntry(turn2Structural, carbonUrl);
  assert.equal(cls2.kind, 'llm');
  assert.equal(cls2.req.bodyTruncated, 'structural');
  assert.equal(cls2.req.truncatedRawOnly, true);

  const store = core.createSessionStore();
  const cfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, ttlMode: 'auto', chibiTone: false };
  // Turn 1 (정상)
  core.ingestFetchLogs(
    store,
    [{ url: carbonUrl, status: 200, body: turn1Normal, response: okGem1, timestamp: t0 }],
    'struct-room-179',
    { chatObj, nowMs: t0 + 1000 }
  );
  // Turn 2 (10초 뒤 구조적 절단 -> Tier 5B post_main_oneshot & 2차 chat_context_mismatch 오강등 0%, 실측 85% 수집, lastMainByChat 보존!)
  core.ingestFetchLogs(
    store,
    [
      { url: carbonUrl, status: 200, body: turn2Structural, response: okGem2, timestamp: t0 + 10000 },
      { url: carbonUrl, status: 200, body: turn1Normal, response: okGem1, timestamp: t0 },
    ],
    'struct-room-179',
    { chatObj, nowMs: t0 + 11000 }
  );
  assert.equal(store.mainHistory.length, 2, 'Structural truncated turn must stay in mainHistory (never demoted to plugin)');
  assert.equal(store.pluginLanes.size, 0, 'Structural truncated turn must NOT create false plugin lane');
  const t2Entry = store.mainHistory[0];
  assert.equal(t2Entry.bodyTruncated, 'structural');
  assert.equal(t2Entry.truncatedRawOnly, true);
  assert.equal(t2Entry.usage.found, true);
  assert.equal(t2Entry.usage.hitPct, 85);
  assert.equal(t2Entry.diff.comparable, false);
  assert.equal(t2Entry.diff.causeCode, 'truncated_log_measured_only');
  assert.ok(t2Entry.diff.causeLabel.includes('PocketRisu 2MB 로그 절단'));

  const st2 = core.evaluateGuardStatus(store.history, cfg, 'struct-room-179', { nowMs: t0 + 15000 });
  assert.equal(st2.measuredHitPct, 85, 'Measured hit rate must aggregate on structural truncated turn');
  assert.ok(st2.totalSavedUsd > 0, 'Cost savings must aggregate on structural truncated turn');
  assert.ok(st2.ttlInfo !== null, 'TTL info must remain active on structural truncated turn');
  assert.equal(st2.severity, 'ok', 'Structural truncated turn must NOT trigger red prefix break warning');

  // Turn 3 (다시 정상 턴 -> 2턴이 lastMainByChat을 오염시키지 않아 1턴 대비 100% 정상 Diff 비교!)
  core.ingestFetchLogs(
    store,
    [
      { url: carbonUrl, status: 200, body: turn3Normal, response: okGem2, timestamp: t0 + 25000 },
      { url: carbonUrl, status: 200, body: turn2Structural, response: okGem2, timestamp: t0 + 10000 },
      { url: carbonUrl, status: 200, body: turn1Normal, response: okGem1, timestamp: t0 },
    ],
    'struct-room-179',
    { chatObj, nowMs: t0 + 26000 }
  );
  assert.equal(store.mainHistory.length, 3);
  assert.equal(store.mainHistory[0].diff.comparable, true, 'Turn 3 must compare against preserved Turn 1 baseline');
  assert.equal(store.mainHistory[0].diff.prefixMatchPct, 100, 'Turn 3 must get 100% prefix match against Turn 1');

  // Anthropic 구조적 절단 시 가짜 BP0 경보 차단
  const anthStore = core.createSessionStore();
  const anthStruct = '{"model":"claude-sonnet-4-6","messages":[{"role":"user","content":[{"type":"document","source":{"data":"JVBERi0\n\n...[2200 KB omitted]...\n\nbroken"}]';
  core.ingestFetchLogs(anthStore, [{ url: claudeUrl, status: 200, body: anthStruct, response: okAnth, timestamp: t0 }], 'anth-179');
  const stAnth = core.evaluateGuardStatus(anthStore.history, cfg, 'anth-179', { nowMs: t0 + 5000 });
  assert.equal(stAnth.noCacheControlWarn, false, 'Anthropic structural truncated log must NOT emit false BP0 warning');

  // Export 안전 표기 확인
  const consultTxt = core.buildAiConsultExport(store.history, st2, cfg, 'struct-room-179', store.diagnostics, { scope: 'main', store });
  assert.ok(consultTxt.includes('truncated_log_measured_only'), 'AI consult export must include truncated_log_measured_only');
  assert.ok(consultTxt.includes('로그절단=structural'), 'AI consult export must include 로그절단=structural');
});

// T180. summarizeUnrecognizedLog 7종 세분화(PRIVACY_HITS=0) + emptyBodySkippedCount/pipeFetchLogShiftSuspectCount + 빈 화면 진단/스트리밍 배너 VM E2E
await asyncTest('T180: v0.7.9 classifies non-json unrecognized shapes with zero body leakage, tracks emptyBodySkipped & pipeFetchLog shifts, and renders updated UI banners', async () => {
  const secretToken = 'SUPER_SECRET_RP_BODY_NEVER_EXPOSE_987654';
  const cases = [
    ['non-json:pocketrisu-truncated(', `not-json ${secretToken}\n\n...[1024 KB omitted]...\n\nend`],
    ['non-json:binary(', `%PDF-1.7\x00\x01${secretToken}`],
    ['non-json:truncated-json(', `{"broken":"${secretToken}`],
    ['non-json:null', 'null'],
    ['non-json:null', null],
    ['non-json:quoted-str(', `"${secretToken}"`],
    ['non-json:form(', `grant_type=token&secret=${secretToken}`],
    ['non-json(len=', `plain unexpected text ${secretToken}`],
  ];
  for (const [expectedShape, body] of cases) {
    const summary = core.summarizeUnrecognizedLog({ url: 'https://api.openai.com/v1/unknown', status: 200, body });
    assert.ok(summary.includes(expectedShape), `Expected ${expectedShape} in: ${summary}`);
    assert.equal(summary.includes(secretToken), false, `PRIVACY_HITS=0 violated in summarizeUnrecognizedLog: ${summary}`);
  }

  // emptyBodySkippedCount & pipeFetchLogShiftSuspectCount 감지 + 정상 OpenAI embedding 오탐 배제
  const store = core.createSessionStore();
  const gemUsage = JSON.stringify({
    usageMetadata: { promptTokenCount: 40000, cachedContentTokenCount: 32000, candidatesTokenCount: 150 },
  });
  const sseUsage = `data: ${JSON.stringify({ usage: { prompt_tokens: 30000, prompt_tokens_details: { cached_tokens: 25000 }, completion_tokens: 120 } })}\n\n`;
  const normalEmbedUsage = JSON.stringify({
    object: 'list',
    data: [{ embedding: [0.1, 0.2] }],
    usage: { prompt_tokens: 12, total_tokens: 12 },
  });
  core.ingestFetchLogs(
    store,
    [
      // 빈 바디 #1 (LLM usage 덮어쓰임 -> shift suspect +1)
      { url: 'https://example.com/ping', status: 200, body: '', response: gemUsage },
      // 빈 바디 #2 (일반 응답 -> emptyBodySkipped만 +1)
      { url: 'https://example.com/favicon.ico', status: 200, body: '   ', response: 'OK' },
      // 비채팅 image 슬롯에 LLM SSE usage 덮어쓰임 -> shift suspect +1
      { url: 'https://image.novelai.net/ai/generate-image', status: 200, body: JSON.stringify({ action: 'generate', input: 'cat' }), response: sseUsage },
      // 정상 OpenAI embedding 응답 -> 밀림 오탐 금지!
      { url: 'https://api.openai.com/v1/embeddings', status: 200, body: JSON.stringify({ model: 'text-embedding-3-small', input: ['hello'] }), response: normalEmbedUsage },
      // 미인식 non-json (일반 응답)
      { url: 'https://api.openai.com/v1/other', status: 200, body: 'not-json-plain-text', response: 'ok' },
    ],
    'diag-room-180'
  );
  assert.equal(store.diagnostics.emptyBodySkippedCount, 2, 'Must count 2 empty-body skipped logs');
  assert.equal(store.diagnostics.pipeFetchLogShiftSuspectCount, 2, 'Must detect 2 shifted LLM usages (1 empty + 1 image) without false-positiving normal OpenAI embeddings');

  const cfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, ttlMode: 'auto', chibiTone: false };
  const stEmpty = core.evaluateGuardStatus(store.history, cfg, 'diag-room-180');
  const consultEmpty = core.buildAiConsultExport(store.history, stEmpty, cfg, 'diag-room-180', store.diagnostics, { scope: 'main', store });
  assert.ok(consultEmpty.includes('빈 바디 스킵=2건'), `Export must show emptyBodySkippedCount: ${consultEmpty}`);
  assert.ok(consultEmpty.includes('pipeFetchLog 밀림 의심=2건'), `Export must show pipeFetchLogShiftSuspectCount: ${consultEmpty}`);

  // VM E2E: 빈 화면 진단 박스 + 스트리밍 환경 감지 배너 문구 확인
  const hEmpty = createMockRuntimeHarness({
    initialArgs: { show_floating: 'off' },
    fetchLogs: [
      { url: 'https://example.com/ping', status: 200, body: '', response: gemUsage },
      { url: 'https://example.com/health', status: 200, body: '', response: 'ok' },
    ],
  });
  try {
    await hEmpty.bootSettle();
    await hEmpty.openDashboard();
    await hEmpty.triggerScanViaOutputHook();
    await hEmpty.advanceTime(200);
    const emptyHtml = hEmpty.mockDocument.body.innerHTML;
    assert.ok(emptyHtml.includes('빈 바디 스킵: 2건'), 'Empty dashboard diagnostics box must show emptyBodySkippedCount');
    assert.ok(emptyHtml.includes('pipeFetchLog 밀림 의심: 1건'), 'Empty dashboard diagnostics box must show pipeFetchLogShiftSuspectCount');
  } finally {
    await hEmpty.triggerUnload();
  }

  const streamBody = JSON.stringify({
    model: 'gemini-4-carbon',
    stream: true,
    contents: [{ role: 'user', parts: [{ text: 'Streaming test message '.repeat(20) }] }],
  });
  const hStream = createMockRuntimeHarness({
    initialArgs: { show_floating: 'off' },
    fetchLogs: [
      { url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:streamGenerateContent', status: 200, body: streamBody, response: 'Streamed Fetch' },
      { url: 'https://example.com/ping', status: 200, body: '', response: gemUsage },
    ],
  });
  try {
    await hStream.bootSettle();
    await hStream.openDashboard();
    await hStream.triggerScanViaOutputHook();
    await hStream.advanceTime(200);
    const streamHtml = hStream.mockDocument.body.innerHTML;
    assert.ok(streamHtml.includes('Node 로컬리스'), 'Opaque stream banner must mention Node 로컬리스');
    assert.ok(streamHtml.includes('nativeFetch'), 'Opaque stream banner must mention nativeFetch');
    assert.ok(streamHtml.includes('pipeFetchLog'), 'Opaque stream banner must mention pipeFetchLog');
    assert.ok(streamHtml.includes('Streamed Fetch'), 'Opaque stream banner must mention Streamed Fetch');
    assert.ok(streamHtml.includes('비스트리밍'), 'Opaque stream banner must guide non-streaming 2~3 turn test');
  } finally {
    await hStream.triggerUnload();
  }
});

// =========================================================================
// v0.7.10 공식 RisuAI Tauri pipeFetchLog 밀림 복구(축 A) & 프리픽스 감시 모드(축 B) 회귀 테스트 (T181 ~ T185)
// =========================================================================

// T181. 축 A 정상 경로: Tauri pipeFetchLog 단일/다중 밀림(k=1, k=3, hasRealLogTs true/false), 지연 Wave 업그레이드, 멱등 재스캔, 윈도우 축출 불변, Export 표기
test('T181: v0.7.10 rescues shifted Tauri pipeFetchLog orphan responses safely (single/multi-shift, no-ts fallback, delayed wave, idempotent rescan, window eviction)', () => {
  const longPromptText = 'Long roleplay context block with stable lorebook rules and character sheet. '.repeat(120); // ~2,200 estTokens
  const gemBody = JSON.stringify({
    model: 'gemini-4-carbon',
    stream: true,
    contents: [
      { role: 'user', parts: [{ text: longPromptText }] },
      { role: 'model', parts: [{ text: 'Understood, continuing the scene naturally.' }] },
      { role: 'user', parts: [{ text: 'Proceed to the castle courtyard.' }] },
    ],
  });
  const gemSseOrphan = [
    `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'You step into the misty courtyard.' }] } }], modelVersion: 'gemini-4-carbon' })}`,
    `data: ${JSON.stringify({ candidates: [{ finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 2400, cachedContentTokenCount: 1920, candidatesTokenCount: 120 }, modelVersion: 'gemini-4-carbon' })}`,
    '',
  ].join('\n');

  const t0 = Date.now() - 20000;
  // 1) Multi-shift (k=3) + delayed Wave 1 -> Wave 2 upgrade + idempotent Wave 3 rescan + orphan eviction
  const store = core.createSessionStore();
  // Wave 1: LLM 아직 스트리밍 중(orphan 미도착)
  core.ingestFetchLogs(
    store,
    [
      { url: 'https://example.com/ping-a', status: 200, body: '', response: 'ok', date: new Date(t0 + 2000).toISOString() },
      { url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:streamGenerateContent', status: 200, body: gemBody, response: 'Streamed Fetch', date: new Date(t0).toISOString() },
    ],
    'rescue-room-181'
  );
  assert.equal(store.mainHistory.length, 1);
  assert.equal(store.mainHistory[0].usage.found, false);
  assert.equal(store.mainHistory[0].usage.mode, 'stream_opaque');
  assert.equal(store.diagnostics.pipeFetchLogRescuedCount, 0);

  // Wave 2: 2개 부가 요청이 더 unshift된 뒤 pipeFetchLog(0)이 fetchLog[0](빈 바디)에 LLM SSE를 덮어씀 (dist=3)
  const wave2Logs = [
    { url: 'https://example.com/ping-c', status: 200, body: '', response: gemSseOrphan, date: new Date(t0 + 8000).toISOString() },
    { url: 'https://example.com/ping-b', status: 200, body: '', response: 'ok', date: new Date(t0 + 5000).toISOString() },
    { url: 'https://example.com/ping-a', status: 200, body: '', response: 'ok', date: new Date(t0 + 2000).toISOString() },
    { url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:streamGenerateContent', status: 200, body: gemBody, response: 'Streamed Fetch', date: new Date(t0).toISOString() },
  ];
  const r2 = core.ingestFetchLogs(store, wave2Logs, 'rescue-room-181');
  assert.equal(r2.updated, 1, 'Delayed wave must upgrade existing stream_opaque entry in-place');
  assert.equal(store.mainHistory.length, 1, 'Must not duplicate entry on rescue');
  assert.equal(store.mainHistory[0].usage.found, true, 'Rescued turn must have usage.found === true');
  assert.equal(store.mainHistory[0].usage.cachedTokens, 1920);
  assert.equal(store.mainHistory[0].usage.promptTokens, 2400);
  assert.equal(store.mainHistory[0].usage.hitPct, 80);
  assert.equal(store.mainHistory[0].usageRescued, true, 'Rescued turn must be tagged usageRescued=true');
  assert.equal(store.mainHistory[0].usageSuspicious, false, 'Rescued turn within scale band must not be suspicious');
  assert.equal(store.diagnostics.pipeFetchLogRescuedCount, 1, 'pipeFetchLogRescuedCount must be 1');
  assert.equal(store.diagnostics.pipeFetchLogShiftSuspectCount, 0, 'Rescued orphan must not remain in unresolved suspect count');

  // Wave 3: 동일 로그 반복 스캔 -> 완전 멱등(중복 집계 0, 카운터 1->1 유지)
  const cfg = { cacheWarnPct: 30, cacheWarnStreak: 3, prefixWarnPct: 70, ttlMode: 'auto', chibiTone: false };
  const stBefore = core.evaluateGuardStatus(store.history, cfg, 'rescue-room-181');
  const r3 = core.ingestFetchLogs(store, wave2Logs, 'rescue-room-181');
  assert.equal(r3.added, 0);
  assert.equal(r3.updated, 0);
  assert.equal(store.diagnostics.pipeFetchLogRescuedCount, 1, 'Idempotent rescan must keep pipeFetchLogRescuedCount=1');
  assert.equal(store.diagnostics.pipeFetchLogShiftSuspectCount, 0);
  const stAfter = core.evaluateGuardStatus(store.history, cfg, 'rescue-room-181');
  assert.equal(stAfter.chatSavedTokens, stBefore.chatSavedTokens, 'Savings must never double-count across rescans');
  assert.equal(stAfter.hasOpaqueStream, false, 'Rescued turn must clear hasOpaqueStream');

  // Export & Safe Diagnostic Report에 [밀림 복구] 및 카운터 표기 확인
  const safeRep = core.buildSafeDiagnosticReport(store.history, stAfter, cfg, 'rescue-room-181', store.diagnostics, { scope: 'main', store });
  assert.ok(safeRep.includes('[밀림 복구]'), `Safe report must tag [밀림 복구]: ${safeRep}`);
  assert.ok(safeRep.includes('pipeFetchLog 밀림 복구=1건'), `Safe report must include rescue count: ${safeRep}`);
  const consultRep = core.buildAiConsultExport(store.history, stAfter, cfg, 'rescue-room-181', store.diagnostics, { scope: 'main', store });
  assert.ok(consultRep.includes('[밀림 복구]'), 'AI consult export must tag [밀림 복구]');
  assert.ok(consultRep.includes('pipeFetchLog 밀림 복구=1건'), 'AI consult export must include rescue count');

  // Wave 4: 고아 슬롯이 fetchLog 윈도우 밖으로 밀려나도 이미 복구된 턴의 실측치는 영구 보존
  core.ingestFetchLogs(
    store,
    [{ url: 'https://example.com/other', status: 200, body: '', response: 'ok', date: new Date(t0 + 25000).toISOString() }],
    'rescue-room-181'
  );
  assert.equal(store.mainHistory[0].usage.found, true, 'Rescued usage must persist after orphan leaves window');
  assert.equal(store.mainHistory[0].usageRescued, true);

  // 2) RisuAI toLocaleTimeString() (hasRealLogTs === false) 환경에서도 dist <= 3 & 단일 미해결이면 정상 복구
  const storeNoTs = core.createSessionStore();
  core.ingestFetchLogs(
    storeNoTs,
    [
      { url: 'https://image.novelai.net/ai/generate-image', status: 200, body: JSON.stringify({ action: 'generate', input: 'knight' }), response: gemSseOrphan, date: '5:30:12 PM' },
      { url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:streamGenerateContent', status: 200, body: gemBody, response: 'Streamed Fetch', date: '5:30:05 PM' },
    ],
    'rescue-nots-181'
  );
  assert.equal(storeNoTs.mainHistory.length, 1);
  assert.equal(storeNoTs.mainHistory[0].usage.found, true, 'Must rescue when hasRealLogTs===false and dist<=3 single unresolved');
  assert.equal(storeNoTs.mainHistory[0].usageRescued, true);
  assert.equal(storeNoTs.diagnostics.pipeFetchLogRescuedCount, 1);
});

// T182. 축 A 반례 1 & 2: 동시 다중 opaque ABORT, 완료 비스트리밍 보조 비차단, 다중 고아 ABORT, 방향성 역전, 토큰 규모 불일치, 포맷/모델 tier 불일치, 비스트리밍+SSE, 멀티모달, 백필 경계
test('T182: v0.7.10 blocks unsafe orphan rescues across concurrency ambiguity, direction inversion, token/format/model/stream mismatches, multimodal, and backfill boundary', () => {
  const mkMainBody = (model, repeatN, extra = {}) =>
    JSON.stringify({
      model,
      stream: extra.stream !== undefined ? extra.stream : true,
      messages: extra.oneshot
        ? [
            { role: 'system', content: 'Summarize the following text concisely.' },
            { role: 'user', content: extra.userText || 'Summarize.' },
          ]
        : [
            { role: 'system', content: 'Stable system prompt for roleplay worldbuilding. '.repeat(repeatN) },
            { role: 'user', content: 'Enter the gate.' },
            { role: 'assistant', content: 'The heavy iron gate creaks open.' },
            { role: 'user', content: extra.userText || 'Continue the adventure in the citadel.' },
          ],
    });
  const mkOpenAiSse = (model, promptTokens, cachedTokens) =>
    [
      `data: ${JSON.stringify({ id: 'chatcmpl-1', object: 'chat.completion.chunk', model, choices: [{ delta: { content: 'Reply' } }] })}`,
      `data: ${JSON.stringify({ id: 'chatcmpl-1', object: 'chat.completion.chunk', model, choices: [], usage: { prompt_tokens: promptTokens, prompt_tokens_details: { cached_tokens: cachedTokens }, completion_tokens: 90 } })}`,
      'data: [DONE]',
    ].join('\n');
  const t0 = Date.now() - 30000;

  // CE 1A: 동시 다중 stream_opaque LLM (메인 + 번역 스트리밍 플러그인 겹침) -> 100% ABORT
  const sConcurrent = core.createSessionStore();
  const mainBody = mkMainBody('gpt-4o', 120); // ~1,600 estTokens
  const auxStreamBody = mkMainBody('gpt-4o', 110, { userText: 'Translate the passage above into Korean.' });
  core.ingestFetchLogs(
    sConcurrent,
    [
      { url: 'https://example.com/ping', status: 200, body: '', response: mkOpenAiSse('gpt-4o', 1700, 1200), date: new Date(t0 + 4000).toISOString() },
      { url: 'https://api.openai.com/v1/chat/completions', status: 200, body: auxStreamBody, response: 'Streamed Fetch', date: new Date(t0 + 1500).toISOString() },
      { url: 'https://api.openai.com/v1/chat/completions', status: 200, body: mainBody, response: 'Streamed Fetch', date: new Date(t0).toISOString() },
    ],
    'ce-concurrent-182'
  );
  assert.equal(sConcurrent.diagnostics.pipeFetchLogRescuedCount, 0, 'Concurrent multiple stream_opaque LLMs must abort rescue');
  assert.equal(sConcurrent.diagnostics.pipeFetchLogShiftSuspectCount, 1, 'Unrescued orphan must remain counted as suspect');
  assert.ok(sConcurrent.history.every((h) => !h.usage?.found), 'Neither concurrent LLM may receive the orphan usage');

  // CE 1B: 이미 완료된 비스트리밍 보조 LLM이 L과 O 사이에 끼어 있어도 L 구출을 차단하지 않음
  const sSettledBetween = core.createSessionStore();
  const settledAuxResp = JSON.stringify({
    id: 'chatcmpl-aux',
    model: 'gpt-4o-mini',
    choices: [{ message: { role: 'assistant', content: 'Done' } }],
    usage: { prompt_tokens: 180, completion_tokens: 10 },
  });
  core.ingestFetchLogs(
    sSettledBetween,
    [
      { url: 'https://example.com/ping', status: 200, body: '', response: mkOpenAiSse('gpt-4o', 1700, 1360), date: new Date(t0 + 5000).toISOString() },
      { url: 'https://api.openai.com/v1/chat/completions', status: 200, body: mkMainBody('gpt-4o-mini', 8, { stream: false, oneshot: true, userText: 'Summarize.' }), response: settledAuxResp, date: new Date(t0 + 2000).toISOString() },
      { url: 'https://api.openai.com/v1/chat/completions', status: 200, body: mainBody, response: 'Streamed Fetch', date: new Date(t0).toISOString() },
    ],
    'ce-settled-between-182'
  );
  assert.equal(sSettledBetween.diagnostics.pipeFetchLogRescuedCount, 1, 'Settled non-streaming aux LLM between L and O must not block rescue');
  assert.equal(sSettledBetween.mainHistory[0].usageRescued, true);

  // CE 1C: L과 다음 LLM 사이에 구조 가능한 고아가 2건 이상이면 ABORT
  const sTwoOrphans = core.createSessionStore();
  core.ingestFetchLogs(
    sTwoOrphans,
    [
      { url: 'https://example.com/ping2', status: 200, body: '', response: mkOpenAiSse('gpt-4o', 1750, 1200), date: new Date(t0 + 5000).toISOString() },
      { url: 'https://example.com/ping1', status: 200, body: '', response: mkOpenAiSse('gpt-4o', 1700, 1200), date: new Date(t0 + 3000).toISOString() },
      { url: 'https://api.openai.com/v1/chat/completions', status: 200, body: mainBody, response: 'Streamed Fetch', date: new Date(t0).toISOString() },
    ],
    'ce-two-orphans-182'
  );
  assert.equal(sTwoOrphans.diagnostics.pipeFetchLogRescuedCount, 0, '>=2 orphans in single LLM gap must abort rescue');

  // CE 2A: 극단적 토큰 규모 불일치 (60k 메인에 600토큰 보조 응답, 또는 <500 하한) 거부
  const sTokenMismatch = core.createSessionStore();
  const hugeMainBody = mkMainBody('gpt-4o', 2200); // ~30k+ estTokens
  core.ingestFetchLogs(
    sTokenMismatch,
    [
      { url: 'https://example.com/ping', status: 200, body: '', response: mkOpenAiSse('gpt-4o', 600, 300), date: new Date(t0 + 3000).toISOString() },
      { url: 'https://api.openai.com/v1/chat/completions', status: 200, body: hugeMainBody, response: 'Streamed Fetch', date: new Date(t0).toISOString() },
    ],
    'ce-tok-mismatch-182'
  );
  assert.equal(sTokenMismatch.diagnostics.pipeFetchLogRescuedCount, 0, 'Extreme token-scale mismatch must reject rescue');
  assert.equal(sTokenMismatch.mainHistory[0].usage.found, false);

  // CE 2B: 모델 tier 불일치 (gpt-4o 요청 vs gpt-4o-mini 응답, claude-opus vs claude-haiku, gemini-pro vs gemini-flash) 거부
  assert.equal(core.isRescueModelCompatible('gpt-4o', 'gpt-4o-mini'), false);
  assert.equal(core.isRescueModelCompatible('claude-opus-4-6', 'claude-haiku-4-5'), false);
  assert.equal(core.isRescueModelCompatible('gemini-2.5-pro', 'gemini-2.5-flash'), false);
  assert.equal(core.isRescueModelCompatible('openai/gpt-4o', 'anthropic/claude-sonnet-4-5'), false);
  assert.equal(core.isRescueModelCompatible('openrouter/google/gemini-2.5-pro', 'gemini-2.5-pro-001'), true);

  const sTierMismatch = core.createSessionStore();
  core.ingestFetchLogs(
    sTierMismatch,
    [
      { url: 'https://example.com/ping', status: 200, body: '', response: mkOpenAiSse('gpt-4o-mini', 1700, 1200), date: new Date(t0 + 3000).toISOString() },
      { url: 'https://api.openai.com/v1/chat/completions', status: 200, body: mainBody, response: 'Streamed Fetch', date: new Date(t0).toISOString() },
    ],
    'ce-tier-mismatch-182'
  );
  assert.equal(sTierMismatch.diagnostics.pipeFetchLogRescuedCount, 0, 'Model tier mismatch (gpt-4o vs gpt-4o-mini) must reject rescue');

  // CE 2C: 포맷 불일치 (OpenAI 요청에 Gemini usageMetadata) 거부
  const sFmtMismatch = core.createSessionStore();
  const gemJson = JSON.stringify({
    candidates: [{ finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 1700, cachedContentTokenCount: 1200, candidatesTokenCount: 80 },
  });
  core.ingestFetchLogs(
    sFmtMismatch,
    [
      { url: 'https://example.com/ping', status: 200, body: '', response: gemJson, date: new Date(t0 + 3000).toISOString() },
      { url: 'https://api.openai.com/v1/chat/completions', status: 200, body: mainBody, response: 'Streamed Fetch', date: new Date(t0).toISOString() },
    ],
    'ce-fmt-mismatch-182'
  );
  assert.equal(sFmtMismatch.diagnostics.pipeFetchLogRescuedCount, 0, 'Format mismatch (openai vs gemini) must reject rescue');

  // CE 2D: 비스트리밍 요청(stream: false)에 SSE 응답 거부
  const sNonStreamSse = core.createSessionStore();
  core.ingestFetchLogs(
    sNonStreamSse,
    [
      { url: 'https://example.com/ping', status: 200, body: '', response: mkOpenAiSse('gpt-4o', 1700, 1200), date: new Date(t0 + 3000).toISOString() },
      { url: 'https://api.openai.com/v1/chat/completions', status: 200, body: mkMainBody('gpt-4o', 120, { stream: false }), response: 'Streamed Fetch', date: new Date(t0).toISOString() },
    ],
    'ce-nonstream-sse-182'
  );
  assert.equal(sNonStreamSse.diagnostics.pipeFetchLogRescuedCount, 0, 'Non-streaming request must reject SSE orphan');

  // CE 2E: 멀티모달 요청 스킵
  const sMultimodal = core.createSessionStore();
  const mmBody = JSON.stringify({
    model: 'gemini-4-carbon',
    stream: true,
    contents: [
      { role: 'user', parts: [{ text: 'Describe this scene. '.repeat(180) }, { inlineData: { mimeType: 'image/png', data: 'iVBORw0KGgo=' } }] },
    ],
  });
  core.ingestFetchLogs(
    sMultimodal,
    [
      { url: 'https://example.com/ping', status: 200, body: '', response: gemJson, date: new Date(t0 + 3000).toISOString() },
      { url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:streamGenerateContent', status: 200, body: mmBody, response: 'Streamed Fetch', date: new Date(t0).toISOString() },
    ],
    'ce-mm-182'
  );
  assert.equal(sMultimodal.diagnostics.pipeFetchLogRescuedCount, 0, 'Multimodal request must skip rescue');

  // CE 5A: 방향성 역전 (rawLogs[0]=LLM, rawLogs[1]=orphan -> orphan이 더 오래됨) 거부
  const sInverted = core.createSessionStore();
  core.ingestFetchLogs(
    sInverted,
    [
      { url: 'https://api.openai.com/v1/chat/completions', status: 200, body: mainBody, response: 'Streamed Fetch', date: new Date(t0 + 3000).toISOString() },
      { url: 'https://example.com/ping', status: 200, body: '', response: mkOpenAiSse('gpt-4o', 1700, 1200), date: new Date(t0).toISOString() },
    ],
    'ce-inverted-182'
  );
  assert.equal(sInverted.diagnostics.pipeFetchLogRescuedCount, 0, 'Inverted rawLogs direction (orphan older than LLM) must reject rescue');

  // CE 5B: 20건 이상 꽉 찬 백필 배치의 rawOrderIdx===0 경계 스킵
  const sBoundary = core.createSessionStore();
  const boundaryLogs = [];
  for (let i = 0; i < 18; i++) {
    boundaryLogs.push({ url: `https://example.com/idle-${i}`, status: 200, body: '', response: 'ok', date: new Date(t0 + 20000 - i * 500).toISOString() });
  }
  boundaryLogs.push({ url: 'https://example.com/ping-near', status: 200, body: '', response: mkOpenAiSse('gpt-4o', 1700, 1200), date: new Date(t0 + 2000).toISOString() });
  boundaryLogs.push({ url: 'https://api.openai.com/v1/chat/completions', status: 200, body: mainBody, response: 'Streamed Fetch', date: new Date(t0).toISOString() });
  core.ingestFetchLogs(sBoundary, boundaryLogs, 'ce-boundary-182');
  assert.equal(sBoundary.diagnostics.pipeFetchLogRescuedCount, 0, 'Backfill boundary slot rawOrderIdx===0 on >=20 logs must skip rescue');
});

// T183. 축 A 반례 3 & Clear 워터마크: 비채팅 정상 JSON(embedding, audio transcribe, gpt-image-1, moderation) 0% 간섭 + 완료 LLM 무간섭 + Clear 후 과거 고아 재부착 차단
test('T183: v0.7.10 maintains 0% interference on legitimate non-chat JSON (embeddings/audio/image/moderation) and blocks cleared orphans from attaching post-Clear', () => {
  const nonChatPayloads = [
    JSON.stringify({ object: 'list', data: [{ embedding: [0.1, 0.2, 0.3] }], usage: { prompt_tokens: 1800, total_tokens: 1800 } }),
    JSON.stringify({ text: 'Hello transcribed audio', usage: { type: 'tokens', input_tokens: 1800, output_tokens: 120, total_tokens: 1920 } }),
    JSON.stringify({ data: [{ b64_json: 'AAAA' }], usage: { input_tokens: 1800, output_tokens: 100, input_tokens_details: { text_tokens: 500, image_tokens: 1300 } } }),
    JSON.stringify({ id: 'modr-1', results: [{ flagged: false }], usage: { prompt_tokens: 1800, total_tokens: 1800 } }),
  ];
  for (const payload of nonChatPayloads) {
    assert.equal(core.isNonLlmSlotUsageShiftSuspect(payload, null), false, `Must not flag non-chat JSON as shift suspect: ${payload}`);
    assert.equal(core.isRescuableOrphanLlmResponse(payload, null), false, `Must not mark non-chat JSON as rescuable: ${payload}`);
  }

  // Clear 워터마크 이후 기존 고아 응답이 새 stream_opaque 턴에 절대 부착되지 않음
  const t0 = Date.now() - 20000;
  const oldBody = JSON.stringify({
    model: 'gpt-4o',
    stream: true,
    messages: [{ role: 'system', content: 'Old session system prompt. '.repeat(180) }, { role: 'user', content: 'Old turn' }],
  });
  const newBody = JSON.stringify({
    model: 'gpt-4o',
    stream: true,
    messages: [{ role: 'system', content: 'Fresh session system prompt after clear. '.repeat(180) }, { role: 'user', content: 'New turn' }],
  });
  const orphanSse = [
    `data: ${JSON.stringify({ id: 'chatcmpl-old', object: 'chat.completion.chunk', model: 'gpt-4o', choices: [{ delta: { content: 'Old' } }] })}`,
    `data: ${JSON.stringify({ id: 'chatcmpl-old', object: 'chat.completion.chunk', model: 'gpt-4o', choices: [], usage: { prompt_tokens: 1600, prompt_tokens_details: { cached_tokens: 1200 }, completion_tokens: 50 } })}`,
    'data: [DONE]',
  ].join('\n');

  const store = core.createSessionStore();
  const preClearLogs = [
    { url: 'https://example.com/old-orphan', status: 200, body: '', response: orphanSse, date: new Date(t0 + 4000).toISOString() },
    { url: 'https://api.openai.com/v1/chat/completions', status: 200, body: oldBody, response: 'Streamed Fetch', date: new Date(t0).toISOString() },
  ];
  core.ingestFetchLogs(store, preClearLogs, 'clear-room-183');
  assert.equal(store.mainHistory[0].usageRescued, true);

  core.markClearWatermark(store, preClearLogs);
  // Clear 후 새 턴이 들어왔으나 이전 고아가 아직 rawLogs에 남아 있는 경우(심지어 타임스탬프가 비슷해도)
  core.ingestFetchLogs(
    store,
    [
      { url: 'https://example.com/old-orphan', status: 200, body: '', response: orphanSse, date: new Date(t0 + 4000).toISOString() },
      { url: 'https://api.openai.com/v1/chat/completions', status: 200, body: newBody, response: 'Streamed Fetch', date: new Date(t0 + 3000).toISOString() },
      { url: 'https://api.openai.com/v1/chat/completions', status: 200, body: oldBody, response: 'Streamed Fetch', date: new Date(t0).toISOString() },
    ],
    'clear-room-183'
  );
  assert.equal(store.mainHistory.length, 1, 'Only post-clear turn should be ingested');
  assert.equal(store.mainHistory[0].usage.found, false, 'Pre-clear orphan must NEVER attach to post-clear turn');
  assert.equal(store.diagnostics.pipeFetchLogRescuedCount, 0);
});

// T184. 축 B 프리픽스 감시 모드 VM E2E: 공식 RisuAI 웹/Node 로컬리스 nativeFetch 0-실측 환경에서 4 KPI 격상 + 비실측 분리 + 배너/shortTitle 교정 검증
await asyncTest('T184: v0.7.10 elevates Prefix Watch Mode KPIs cleanly in 0-measured opaque stream environments with unambiguous non-measured labels and refined banner copy', async () => {
  const sysText = 'Stable world lore and roleplay instructions for An-chan prefix watch mode test. '.repeat(80);
  const turn1Body = JSON.stringify({
    model: 'gemini-4-carbon',
    stream: false,
    contents: [
      { role: 'user', parts: [{ text: sysText }] },
      { role: 'model', parts: [{ text: 'First response.' }] },
      { role: 'user', parts: [{ text: 'Turn 1 prompt.' }] },
    ],
  });
  const turn2Body = JSON.stringify({
    model: 'gemini-4-carbon',
    stream: false,
    contents: [
      { role: 'user', parts: [{ text: sysText }] },
      { role: 'model', parts: [{ text: 'First response.' }] },
      { role: 'user', parts: [{ text: 'Turn 1 prompt.' }] },
      { role: 'model', parts: [{ text: 'Second response.' }] },
      { role: 'user', parts: [{ text: 'Turn 2 prompt.' }] },
    ],
  });
  const t0 = Date.now() - 10000;
  const hWatch = createMockRuntimeHarness({
    initialArgs: { show_floating: 'off', chibi_tone: 'on' },
    fetchLogs: [
      { url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent', status: 200, body: turn2Body, response: 'Streamed Fetch', date: new Date(t0 + 4000).toISOString() },
      { url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent', status: 200, body: turn1Body, response: 'Streamed Fetch', date: new Date(t0).toISOString() },
    ],
  });
  try {
    await hWatch.bootSettle();
    await hWatch.openDashboard();
    await hWatch.triggerScanViaOutputHook();
    await hWatch.advanceTime(200);
    const html = hWatch.mockDocument.body.innerHTML;
    assert.ok(html.includes('ag-prefix-watch-bar'), 'Prefix Watch Mode bar must render in 0-measured opaque environment');
    assert.ok(html.includes('프리픽스 감시 모드 · 서버 실측 미기록'), 'Mode header must unambiguously distinguish non-measured mode');
    assert.ok(html.includes('프리픽스 일치율 (로컬 비교)'), 'Card 1 must show local prefix match rate label');
    assert.ok(html.includes('유지 프리픽스 (추정)'), 'Card 2 must show estimated preserved prefix label');
    assert.ok(html.includes('최근 분기 지점'), 'Card 3 must show recent divergence point label');
    assert.ok(html.includes('파손 없음'), 'Card 3 must show 파손 없음 on 100% intact append');
    assert.ok(html.includes('캐시 보정 상태'), 'Card 4 must show cache assist status');
    assert.ok(html.includes('최근 2턴 추이 (프리픽스 일치율)'), 'Sparkline must specify prefix match rate in Prefix Watch Mode');
    assert.equal(html.includes('최근 실측 캐시 적중률'), false, 'Prefix Watch Mode must not show empty server-measured hit rate KPI card');
    assert.ok(html.includes('스트리밍을 꺼도'), 'Refined banner must clarify official RisuAI nativeFetch leaves Streamed Fetch even when streaming is OFF');
    assert.ok(html.includes('PocketRisu 또는 RisuAI 내장 프로바이더 비스트리밍 경로'), 'Refined banner must replace misleading 2~3 turn non-streaming guidance');
    assert.ok(html.includes('실측 미기록 · 프리픽스 감시 중'), 'Chibi shortTitle must reflect prefix watch mode instead of misleading non-streaming test hint');
  } finally {
    await hWatch.triggerUnload();
  }
});

// T185. 축 B 반례 1 & 2 VM E2E: (1) 밀림 복구 성공 환경에서 정상 실측 KPI + 밀림 복구 배지 유지, (2) 혼합 세션(실측 턴>=1 + 최신 opaque)에서 프리픽스 감시 모드 미활성화 및 실측 KPI 보호
await asyncTest('T185: v0.7.10 keeps measured KPIs intact on rescued Tauri sessions (with 밀림 복구 badge) and never hides measured savings in mixed opaque sessions', async () => {
  const sysText = 'Stable world lore and roleplay instructions for mixed and rescued UI check. '.repeat(90);
  const mkBody = (extraTurns) =>
    JSON.stringify({
      model: 'gemini-4-carbon',
      stream: true,
      contents: [
        { role: 'user', parts: [{ text: sysText }] },
        ...extraTurns,
      ],
    });
  const t1Body = mkBody([{ role: 'model', parts: [{ text: 'A1' }] }, { role: 'user', parts: [{ text: 'U1' }] }]);
  const t2Body = mkBody([
    { role: 'model', parts: [{ text: 'A1' }] },
    { role: 'user', parts: [{ text: 'U1' }] },
    { role: 'model', parts: [{ text: 'A2' }] },
    { role: 'user', parts: [{ text: 'U2' }] },
  ]);
  const measuredResp = JSON.stringify({
    candidates: [{ finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 1900, cachedContentTokenCount: 1520, candidatesTokenCount: 110 },
    modelVersion: 'gemini-4-carbon',
  });
  const t0 = Date.now() - 15000;

  // 1) 밀림 복구 성공 환경 -> 정상 실측 KPI 유지 + 로그 행에 '밀림 복구' 배지 표시 + Prefix Watch Mode OFF
  const hRescued = createMockRuntimeHarness({
    initialArgs: { show_floating: 'off' },
    fetchLogs: [
      { url: 'https://example.com/ping', status: 200, body: '', response: measuredResp, date: new Date(t0 + 4000).toISOString() },
      { url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:streamGenerateContent', status: 200, body: t1Body, response: 'Streamed Fetch', date: new Date(t0).toISOString() },
    ],
  });
  try {
    await hRescued.bootSettle();
    await hRescued.openDashboard();
    await hRescued.triggerScanViaOutputHook();
    await hRescued.advanceTime(200);
    const rescuedHtml = hRescued.mockDocument.body.innerHTML;
    assert.equal(rescuedHtml.includes('ag-prefix-watch-bar'), false, 'Rescued measured session must NOT activate Prefix Watch Mode');
    assert.ok(rescuedHtml.includes('최근 실측 캐시 적중률'), 'Rescued session must keep normal measured KPI cards');
    assert.ok(rescuedHtml.includes('80.0%'), 'Rescued session must display rescued 80.0% hit rate');
    assert.ok(rescuedHtml.includes('밀림 복구'), 'Rescued turn row must display 밀림 복구 badge');
  } finally {
    await hRescued.triggerUnload();
  }

  // 2) 혼합 세션 (턴 1 실측 + 턴 2 stream_opaque, chatMeasuredCount >= 1) -> Prefix Watch Mode 비활성화 + 실측 절감액 보호 + 경고 배너 공존
  const hMixed = createMockRuntimeHarness({
    initialArgs: { show_floating: 'off' },
    fetchLogs: [
      { url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:streamGenerateContent', status: 200, body: t2Body, response: 'Streamed Fetch', date: new Date(t0 + 5000).toISOString() },
      { url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:streamGenerateContent', status: 200, body: t1Body, response: measuredResp, date: new Date(t0).toISOString() },
    ],
  });
  try {
    await hMixed.bootSettle();
    await hMixed.openDashboard();
    await hMixed.triggerScanViaOutputHook();
    await hMixed.advanceTime(200);
    const mixedHtml = hMixed.mockDocument.body.innerHTML;
    assert.equal(mixedHtml.includes('ag-prefix-watch-bar'), false, 'Mixed session with prior measured turn must NOT activate Prefix Watch Mode');
    assert.ok(mixedHtml.includes('최근 실측 캐시 적중률'), 'Mixed session must preserve real measured KPI cards');
    assert.ok(mixedHtml.includes('이번 챗 캐시 히트'), 'Mixed session must preserve real chat savings card');
    assert.ok(mixedHtml.includes('1,520'), 'Mixed session must keep 1,520 measured cached tokens visible');
    assert.ok(mixedHtml.includes('일부 턴 스트리밍 응답 미기록 감지:'), 'Mixed session must show warn banner coexisting cleanly');
  } finally {
    await hMixed.triggerUnload();
  }
});

// T186. 사후 Skeptic 검수 5건 마감: 순차 2턴 밀림 단일 스캔 결정론([M1,A1,M2,A2] vs 동시 [M1,M2,A1,A2]), Gemini Interactions/wrapped Responses JSON 고아, argon/hydrogen·o3-mini tier 분리, cross-room prefixOnly 스파크라인, benign rewind 색상
await asyncTest('T186: v0.7.10 closes post-review defects (sequential 2-turn single-pass rescue, Interactions/wrapped JSON orphans, argon/hydrogen/o3-mini tiers, cross-room prefixOnly sparkline, benign watch colors)', async () => {
  // 1) 순차 2턴 밀림 [M1, A1, M2, A2] 단일 스캔에서 둘 다 결정론적으로 복구 vs 동시 중첩 [M1, M2, A1, A2]는 둘 다 ABORT
  const t0 = Date.now() - 60000;
  const baseSys = 'Stable world lore for sequential shift determinism check. '.repeat(110);
  const m1Body = JSON.stringify({
    model: 'gemini-4-carbon',
    stream: true,
    contents: [
      { role: 'user', parts: [{ text: baseSys }] },
      { role: 'model', parts: [{ text: 'R1' }] },
      { role: 'user', parts: [{ text: 'Turn 1' }] },
    ],
  });
  const m2Body = JSON.stringify({
    model: 'gemini-4-carbon',
    stream: true,
    contents: [
      { role: 'user', parts: [{ text: baseSys }] },
      { role: 'model', parts: [{ text: 'R1' }] },
      { role: 'user', parts: [{ text: 'Turn 1' }] },
      { role: 'model', parts: [{ text: 'R2' }] },
      { role: 'user', parts: [{ text: 'Turn 2' }] },
    ],
  });
  const mkGemOrphan = (promptTok, cachedTok) =>
    JSON.stringify({
      candidates: [{ finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: promptTok, cachedContentTokenCount: cachedTok, candidatesTokenCount: 100 },
      modelVersion: 'gemini-4-carbon',
    });

  const sSeq = core.createSessionStore();
  core.ingestFetchLogs(
    sSeq,
    [
      // newest-first: A2(idx=3), M2(idx=2), A1(idx=1), M1(idx=0)
      { url: 'https://example.com/ping-2', status: 200, body: '', response: mkGemOrphan(2250, 1800), date: new Date(t0 + 25000).toISOString() },
      { url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:streamGenerateContent', status: 200, body: m2Body, response: 'Streamed Fetch', date: new Date(t0 + 20000).toISOString() },
      { url: 'https://example.com/ping-1', status: 200, body: '', response: mkGemOrphan(2100, 1680), date: new Date(t0 + 5000).toISOString() },
      { url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:streamGenerateContent', status: 200, body: m1Body, response: 'Streamed Fetch', date: new Date(t0).toISOString() },
    ],
    'seq-two-turn-186'
  );
  assert.equal(sSeq.diagnostics.pipeFetchLogRescuedCount, 2, 'Sequential 2-turn shift [M1,A1,M2,A2] must deterministically rescue BOTH turns in a single pass');
  assert.equal(sSeq.mainHistory.length, 2);
  assert.equal(sSeq.mainHistory[0].usageRescued, true);
  assert.equal(sSeq.mainHistory[1].usageRescued, true);

  // 진짜 동시 중첩 [M1, M2, A1, A2] -> 둘 다 ABORT 유지
  const sOverlap = core.createSessionStore();
  core.ingestFetchLogs(
    sOverlap,
    [
      { url: 'https://example.com/ping-2', status: 200, body: '', response: mkGemOrphan(2250, 1800), date: new Date(t0 + 8000).toISOString() },
      { url: 'https://example.com/ping-1', status: 200, body: '', response: mkGemOrphan(2100, 1680), date: new Date(t0 + 6000).toISOString() },
      { url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:streamGenerateContent', status: 200, body: m2Body, response: 'Streamed Fetch', date: new Date(t0 + 2000).toISOString() },
      { url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:streamGenerateContent', status: 200, body: m1Body, response: 'Streamed Fetch', date: new Date(t0).toISOString() },
    ],
    'overlap-two-turn-186'
  );
  assert.equal(sOverlap.diagnostics.pipeFetchLogRescuedCount, 0, 'True concurrent overlap [M1,M2,A1,A2] must remain 100% blocked');

  // 2) Gemini Interactions & wrapped OpenAI Responses JSON 고아 허용
  const interactionsJson = JSON.stringify({
    object: 'interaction',
    model: 'gemini-4-carbon',
    outputs: [{ type: 'text', text: 'Hello' }],
    usage: { total_input_tokens: 2100, total_cached_tokens: 1600, total_output_tokens: 80 },
  });
  const wrappedRespJson = JSON.stringify({
    response: {
      object: 'response',
      model: 'gpt-4o',
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'Hi' }] }],
      usage: { input_tokens: 1900, input_tokens_details: { cached_tokens: 1200 }, output_tokens: 60 },
    },
  });
  assert.equal(core.isRescuableOrphanLlmResponse(interactionsJson, null), true, 'Gemini Interactions JSON orphan must be rescuable');
  assert.equal(core.isRescuableOrphanLlmResponse(wrappedRespJson, null), true, 'Wrapped OpenAI Responses JSON orphan must be rescuable');

  // 3) Model tier 분리: argon/hydrogen 및 o3-mini vs gpt-4o-mini
  assert.equal(core.isRescueModelCompatible('gemini-4-carbon', 'gemini-4-argon'), false);
  assert.equal(core.isRescueModelCompatible('gemini-4-carbon', 'gemini-4-hydrogen'), false);
  assert.equal(core.isRescueModelCompatible('gpt-4o-mini', 'o3-mini'), false);
  assert.equal(core.isRescueModelCompatible('o3-mini', 'o4-mini'), false);
  assert.equal(core.isRescueModelCompatible('o3-mini', 'o3-mini-2025-01-31'), true);

  // 4) Cross-room prefixOnly sparkline (다른 방 실측 턴이 mainHistory에 있어도 프리픽스 감시 모드 스파크라인에 '실측' 툴팁 혼입 0%) + benign rewind_or_reroll 비적색 확인
  const longP = 'Consistent roleplay lorebook and world setting context. '.repeat(90);
  const roomA_t1 = JSON.stringify({
    model: 'gemini-4-carbon',
    stream: false,
    contents: [
      { role: 'user', parts: [{ text: longP }] },
      { role: 'model', parts: [{ text: 'Room A reply' }] },
      { role: 'user', parts: [{ text: 'Room A next' }] },
    ],
  });
  const roomB_t1 = JSON.stringify({
    model: 'gemini-4-carbon',
    stream: false,
    contents: [
      { role: 'user', parts: [{ text: 'Room B base. '.repeat(80) }] },
      { role: 'model', parts: [{ text: 'B1 long response text '.repeat(80) }] },
      { role: 'user', parts: [{ text: 'B2 long user message '.repeat(80) }] },
      { role: 'model', parts: [{ text: 'B3 reply' }] },
      { role: 'user', parts: [{ text: 'B4 prompt' }] },
    ],
  });
  const roomB_rewind = JSON.stringify({
    model: 'gemini-4-carbon',
    stream: false,
    contents: [
      { role: 'user', parts: [{ text: 'Room B base. '.repeat(80) }] },
      { role: 'model', parts: [{ text: 'B1 rewound' }] },
    ],
  });
  const hCross = createMockRuntimeHarness({
    initialArgs: { show_floating: 'off' },
    fetchLogs: [
      { url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent', status: 200, body: roomA_t1, response: mkGemOrphan(2100, 1700), date: new Date(t0).toISOString() },
    ],
  });
  try {
    await hCross.bootSettle();
    await hCross.triggerScanViaOutputHook();
    await hCross.advanceTime(150);
    // 방 B로 전환 (0-실측 opaque 2턴, 그중 2번째는 rewind_or_reroll으로 prefix < 70%)
    hCross.setChatObj({ id: 'room-b-186', note: '', message: [] });
    hCross.setFetchLogs([
      { url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent', status: 200, body: roomB_rewind, response: 'Streamed Fetch', date: new Date(t0 + 10000).toISOString() },
      { url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent', status: 200, body: roomB_t1, response: 'Streamed Fetch', date: new Date(t0 + 5000).toISOString() },
    ]);
    await hCross.openDashboard();
    await hCross.triggerScanViaOutputHook();
    await hCross.advanceTime(200);
    const html = hCross.mockDocument.body.innerHTML;
    assert.ok(html.includes('ag-prefix-watch-bar'), 'Room B with 0 measured turns must activate Prefix Watch Mode');
    assert.ok(html.includes('최근 3턴 추이 (프리픽스 일치율)'), 'Sparkline must show prefix-only label');
    const sparkCols = html.match(/class="ag-spark-col" title="[^"]*"/g) || [];
    assert.ok(sparkCols.length >= 2, 'Sparkline bars must render');
    assert.ok(
      sparkCols.every((c) => !c.includes('실측')),
      `prefixOnly sparkline must never mix measured tooltips from other rooms: ${sparkCols.join(' | ')}`
    );
    // rewind_or_reroll은 benign 원인이므로 Card 1/Card 3 값이 위험 빨강(#fca5a5)이 아니어야 함
    const cardVals = html.match(/<div class="ag-card-val"[^>]*>[\s\S]*?<\/div>/g) || [];
    assert.ok(
      cardVals.every((v) => !v.includes('#fca5a5')),
      `Benign rewind_or_reroll in Prefix Watch Mode must not paint KPI cards red: ${cardVals.join(' | ')}`
    );
  } finally {
    await hCross.triggerUnload();
  }
});

// =========================================================================
// v0.7.11 로렌 탄 결함 전량 봉합(S1~S10) & A2 저장소 복구 회귀 테스트 (T187 ~ T196)
// =========================================================================

// T187. [S1] extractInlineLtmSpans 미닫힘 안내 태그(<사실>/<Past Events Summary>/[Memory]/커스텀) 뒤 캐릭터 카드 삼킴 원천 차단
test('T187: v0.7.11 S1 extractInlineLtmSpans never swallows Character Card after unclosed guidance mentions across XML, HypaPlus, bracket, and custom rules', () => {
  const charCard = '# Character Card\nName: Angela\nPersonality: Sharp-tongued royal maid with platinum hair.\nLore: Protects the central clocktower.';
  // 1) HypaPlus <사실> guidance mention before Character Card + real <사실 time="day1"> block after
  const txtHp = `<사실> 태그의 기억을 자연스럽게 반영하세요.\n\n${charCard}\n\n<사실 time="day1" 아는_인물="안젤라">\n실제 기억: 시계탑 지하 열쇠를 발견했다.\n</사실>`;
  const spHp = core.extractInlineLtmSpans(txtHp);
  assert.equal(spHp.length, 1);
  assert.equal(spHp[0].text.includes('Character Card'), false, 'HypaPlus span must NOT swallow Character Card');
  assert.equal(spHp[0].text.startsWith('<사실 time="day1"'), true);

  // 2) pairedXmlRe <Past Events Summary> unclosed mention before Character Card + real block after
  const txtXml = `지침: <Past Events Summary> 블록을 우선 참고하세요.\n\n${charCard}\n\n<Past Events Summary>\n1일차: 항구에서 단서를 확보했다.\n</Past Events Summary>`;
  const spXml = core.extractInlineLtmSpans(txtXml);
  assert.equal(spXml.length, 1);
  assert.equal(spXml[0].text.includes('Character Card'), false, 'Past Events Summary span must NOT swallow Character Card');
  assert.equal(spXml[0].text.startsWith('<Past Events Summary>\n1일차'), true);

  // 3) pairedBracketSpecs [Memory] unclosed mention before Character Card + real block after
  const txtBr = `참고: [Memory] 구역의 사실과 모순되지 않게 서술하세요.\n\n${charCard}\n\n[Memory]\n#12 Alice: "We hid the key under the lantern."\n[/Memory]`;
  const spBr = core.extractInlineLtmSpans(txtBr);
  assert.equal(spBr.length, 1);
  assert.equal(spBr[0].text.includes('Character Card'), false, '[Memory] span must NOT swallow Character Card');
  assert.equal(spBr[0].text.startsWith('[Memory]\n#12 Alice'), true);

  // 4) Custom XML & Bracket unclosed mention before Character Card + real block after
  const txtCustom = `<my_mem> 안내 문장입니다.\n[MyBox] 안내 문장입니다.\n\n${charCard}\n\n<my_mem>\n커스텀 기억 본문 데이터입니다.\n</my_mem>\n\n[MyBox]\n커스텀 브래킷 기억 본문입니다.\n[/MyBox]`;
  const spCustom = core.extractInlineLtmSpans(txtCustom, { customRules: ['<my_mem>', '[MyBox]'] });
  assert.equal(spCustom.length, 2);
  assert.equal(spCustom.every((x) => !x.text.includes('Character Card')), true, 'Custom spans must NOT swallow Character Card');

  // 5) Mid-line bare inline mention without line-start boundary must NOT match
  const inlineOnly = '이 문장은 중간에 <사실> 인라인 언급만 있고 같은 줄에 </사실> 닫힘이 와도 추출 금지';
  assert.equal(core.extractInlineLtmSpans(inlineOnly).length, 0, 'Mid-line bare <사실> mention must not be extracted');
  const inlineBrOnly = '주의: 문장 중간에 [Memory] 인라인 예시만 있고 같은 줄 [/Memory] 닫힘은 무시';
  assert.equal(core.extractInlineLtmSpans(inlineBrOnly).length, 0, 'Mid-line bare [Memory] mention must not be extracted');
});

// T188. [S2] beforeRequest fullHashWithLen 적용 — 1.6KB 로어북/LTM/M3 시스템 중앙 사각지대(offset ~500) 1글자 편집 감지
test('T188: v0.7.11 S2 fullHashWithLen detects 1-char mid-body edits in 1.6KB lorebook, LTM smart_split, M3 systemFreeze, and post system blocks', () => {
  const mkBlindspotPair = (prefix, suffix) => {
    const head = 'H'.repeat(300);
    const blindA = 'A'.repeat(200);
    const blindB = 'A'.repeat(100) + 'X' + 'A'.repeat(99); // offset 400 (outside first 256, mid 256, last 256 of 1.6KB!)
    const mid = 'M'.repeat(400);
    const tail = 'T'.repeat(700);
    return [`${prefix}${head}${blindA}${mid}${tail}${suffix}`, `${prefix}${head}${blindB}${mid}${tail}${suffix}`];
  };
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };

  // 1) 1.6KB Lorebook mid-body edit (M1)
  const [loreV1, loreV2] = mkBlindspotPair('[World Rule: Clocktower] ', ' End.');
  assert.equal(loreV1.length, loreV2.length);
  const cfgM1 = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: true, tailRelocation: false, quantizedWindow: false, systemFreeze: false, promoteStaticToSystem: false },
  };
  const stM1 = core.createEmptyChatAssistState();
  const baseChat = [
    { role: 'user', memo: 'u1', removable: true, content: 'Start.' },
    { role: 'assistant', memo: 'a1', removable: true, content: 'Welcome.' },
    { role: 'user', memo: 'u2', removable: true, content: 'Tell me about the clocktower.' },
  ];
  const rLore1 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: `Static Sys.\n\n${loreV1}` }, ...baseChat],
    { type: 'model', chatKey: 'r188_lore', assistConfig: cfgM1, chatState: stM1, modelCtx: gem, lorebookEntries: [{ comment: 'Clocktower', content: loreV1, alwaysActive: false }] }
  );
  const rLore2 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: `Static Sys.\n\n${loreV2}` }, ...baseChat, { role: 'assistant', memo: 'a2', removable: true, content: 'It chimes.' }, { role: 'user', memo: 'u3', removable: true, content: 'More.' }],
    { type: 'model', chatKey: 'r188_lore', assistConfig: cfgM1, chatState: rLore1.nextChatState, modelCtx: gem, lorebookEntries: [{ comment: 'Clocktower', content: loreV2, alwaysActive: false }] }
  );
  const joinedLore2 = rLore2.messages.map((m) => m.content).join('\n');
  assert.equal(joinedLore2.includes(loreV2), true, 'M1 must detect 1-char mid-body edit in 1.6KB lorebook and emit updated text');

  // 2) 1.6KB LTM smart_split item mid-body edit (M2)
  const [ltmA1, ltmA2] = mkBlindspotPair('Event 1: ', ' Fin.');
  const ltm2 = 'Event 2: ' + 'B'.repeat(1600);
  const ltm3 = 'Event 3: ' + 'C'.repeat(1600);
  const wrapMem = (e1) => `<Past Events Summary>\n${e1}\n\n${ltm2}\n\n${ltm3}\n</Past Events Summary>`;
  const cfgM2 = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    ltmStrategy: 'smart_split',
    modules: { lorebookAnchor: false, tailRelocation: true, quantizedWindow: false, systemFreeze: false, promoteStaticToSystem: false },
  };
  const stM2 = core.createEmptyChatAssistState();
  const rLtm1 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: 'Base Sys.' }, { role: 'system', memo: 'supaMemory', content: wrapMem(ltmA1) }, ...baseChat],
    { type: 'model', chatKey: 'r188_ltm', assistConfig: cfgM2, chatState: stM2, modelCtx: gem }
  );
  const rLtm2 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: 'Base Sys.' }, { role: 'system', memo: 'supaMemory', content: wrapMem(ltmA2) }, ...baseChat, { role: 'assistant', memo: 'a2', removable: true, content: 'Ok.' }, { role: 'user', memo: 'u3', removable: true, content: 'Next.' }],
    { type: 'model', chatKey: 'r188_ltm', assistConfig: cfgM2, chatState: rLtm1.nextChatState, modelCtx: gem }
  );
  const tailM2 = rLtm2.messages.find((m) => m.memo === 'anchan_assist_tail')?.content || '';
  assert.equal(tailM2.includes(ltmA2), true, 'M2 smart_split must detect 1-char mid-body edit in 1.6KB LTM entry and emit delta to tail');

  // 3) 1.6KB M3 systemFreeze mid-body edit
  const [sysV1, sysV2] = mkBlindspotPair('System Status: ', ' End.');
  const cfgM3 = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: false, tailRelocation: false, quantizedWindow: false, systemFreeze: true, promoteStaticToSystem: false },
  };
  const stM3 = core.createEmptyChatAssistState();
  const rSys1 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: sysV1 }, ...baseChat],
    { type: 'model', chatKey: 'r188_sys', assistConfig: cfgM3, chatState: stM3, modelCtx: gem }
  );
  const rSys2 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: sysV2 }, ...baseChat, { role: 'assistant', memo: 'a2', removable: true, content: 'Ok.' }, { role: 'user', memo: 'u3', removable: true, content: 'Next.' }],
    { type: 'model', chatKey: 'r188_sys', assistConfig: cfgM3, chatState: rSys1.nextChatState, modelCtx: gem }
  );
  assert.equal(rSys2.messages[0].content, sysV1, 'M3 must keep frozen prefix intact');
  const tailM3 = rSys2.messages.find((m) => m.memo === 'anchan_assist_tail')?.content || '';
  assert.equal(tailM3.includes('X'), true, 'M3 must detect 1-char mid-body edit in 1.6KB system block and relay delta');

  // 4) 1.6KB post-history system block mid-body edit (M2 2D postChatSystemHashes -> must detect mutation and relocate to tail!)
  const [postSysV1, postSysV2] = mkBlindspotPair('[Post Directive] ', ' End.');
  const stPost = core.createEmptyChatAssistState();
  const rPost1 = core.applyImplicitCacheAssist(
    [{ role: 'system', content: 'Base Sys.' }, ...baseChat, { role: 'assistant', memo: 'a_wall', removable: false, content: 'Wall.' }, { role: 'system', content: postSysV1 }],
    { type: 'model', chatKey: 'r188_post', assistConfig: cfgM2, chatState: stPost, modelCtx: gem }
  );
  const rPost2 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: 'Base Sys.' },
      ...baseChat,
      { role: 'assistant', memo: 'a2', removable: true, content: 'Ok.' },
      { role: 'user', memo: 'u3', removable: true, content: 'Next.' },
      { role: 'assistant', memo: 'a_wall', removable: false, content: 'Wall.' },
      { role: 'system', content: postSysV2 },
    ],
    { type: 'model', chatKey: 'r188_post', assistConfig: cfgM2, chatState: rPost1.nextChatState, modelCtx: gem }
  );
  const tailPost2 = rPost2.messages.find((m) => m.memo === 'anchan_assist_tail')?.content || '';
  assert.equal(tailPost2.includes(postSysV2), true, 'M2 2D post-system block must detect 1-char mid-body edit via fullHashWithLen and relocate to tail');
});

// T189. [S3] 플로팅 위젯 연속 드래그 중 지연 getRootViewportSize() 완료가 새 드래그의 리스너/워치독을 파괴하지 않음
await asyncTest('T189: v0.7.11 S3 floating widget drag epoch protects new drag listeners/watchdog when previous drag getRootViewportSize resolves late', async () => {
  const h = createMockRuntimeHarness({ initialArgs: { show_floating: 'on' } });
  try {
    await h.bootSettle();
    const avatar = h.getNode(['x-anchan-avatar', '1']);
    assert.ok(avatar, 'Widget avatar must be mounted');

    // Drag #1 suspends inside getRootViewportSize() AFTER registering its 3 listeners
    h.setDelayNextRootRectCalls(1);
    const drag1Promise = avatar.trigger('pointerdown', { clientX: 200, clientY: 200 });
    await h.flushMicrotasks(20);
    assert.equal(h.rootRectGates.length, 1, 'Drag #1 must suspend on getRootViewportSize');
    assert.equal(h.getRootListenerCount(), 3, 'Drag #1 should have registered 3 listeners');

    // Drag #1 finishes via pointerup while its getRootViewportSize is STILL pending!
    await h.triggerRootEvent('pointerup', {});
    await h.flushMicrotasks(20);
    assert.equal(h.getRootListenerCount(), 0, 'Drag #1 pointerup must detach Drag #1 listeners');

    // Drag #2 starts immediately (normal fast getRootViewportSize)
    await avatar.trigger('pointerdown', { clientX: 300, clientY: 300 });
    await h.flushMicrotasks(20);
    assert.equal(h.getRootListenerCount(), 3, 'Drag #2 must hold 3 active listeners');

    // Now Drag #1's stale getRootViewportSize resolves late!
    h.rootRectGates.shift()();
    await drag1Promise;
    await h.flushMicrotasks(20);

    // Drag #2's 3 listeners MUST STILL BE ALIVE (never wiped by Drag #1's stale cleanup!)
    assert.equal(h.getRootListenerCount(), 3, 'Stale Drag #1 resolution must NEVER detach Drag #2 listeners');

    // Drag #2 moves and finishes cleanly -> 0 listeners left
    await h.triggerRootEvent('pointermove', { clientX: 240, clientY: 250, pointerType: 'mouse', buttons: 1 });
    await h.triggerRootEvent('pointerup', {});
    await h.flushMicrotasks(20);
    assert.equal(h.getRootListenerCount(), 0, 'Drag #2 finish must cleanly detach all listeners');
  } finally {
    await h.triggerUnload();
  }
});

// T190. [S4] redactSensitiveText 이중 이스케이프 JSON URL + 내부 \" 시크릿 완전 마스킹 + 50KB ReDoS 선형 시간 검증
test('T190: v0.7.11 S4 redactSensitiveText masks double-escaped JSON URLs, escaped-quote secret tails, and runs in linear time on 50KB adversarial inputs', () => {
  const input = [
    'url1=https:\\/\\/alice:superpass123@secret-relay.example.com\\/v1\\/chat',
    'url2=https:\\/\\/my-private-proxy.internal:8443\\/v1\\/completions?token=abc',
    'raw={"api_key": "sk_fake_head\\"still_secret_tail_999", "token": "tok_head\\"tok_secret_tail_888"}',
    'esc="{\\"api_key\\":\\"esc_head\\\\\\"esc_secret_tail_777\\",\\"auth\\":\\"auth_head\\\\\\"auth_tail_666\\"}"',
  ].join('\n');
  const out = core.redactSensitiveText(input);
  for (const leak of [
    'alice',
    'superpass123',
    'secret-relay.example.com',
    'my-private-proxy.internal',
    'still_secret_tail_999',
    'tok_secret_tail_888',
    'esc_secret_tail_777',
    'auth_tail_666',
  ]) {
    assert.equal(out.includes(leak), false, `S4 redaction must mask: ${leak} (got: ${out})`);
  }
  assert.equal(out.includes('[REDACTED_CRED_URL]'), true);
  assert.equal(out.includes('[사설 URL 마스킹됨]'), true);

  // 50KB adversarial ReDoS inputs (unclosed quotes, repeated escapes, double-escaped slashes)
  const samples = [
    '"api_key": "' + 'a'.repeat(50000),
    '"api_key": "' + '\\"'.repeat(25000),
    '\\"api_key\\":\\"' + '\\\\\\"'.repeat(12500),
    'https:\\/\\/user:pass@' + 'a'.repeat(40000) + '\\\\',
  ];
  const t0 = Date.now();
  for (const s of samples) {
    core.redactSensitiveText(s);
  }
  const elapsedMs = Date.now() - t0;
  assert.ok(elapsedMs < 300, `50KB ReDoS benchmark must finish quickly in linear time, took ${elapsedMs}ms`);
});

// T191. [S5] parseResponseUsage: LiteLLM/OneAPI Anthropic 응답 + total_tokens 정확 분류 및 OpenAI Responses 보존
test('T191: v0.7.11 S5 parseResponseUsage keeps Anthropic accounting when proxies append total_tokens while preserving OpenAI Responses classification', () => {
  const anthWithTotal = core.parseResponseUsage(
    JSON.stringify({
      id: 'msg_litellm_191',
      model: 'claude-sonnet-4-6',
      usage: {
        input_tokens: 120,
        cache_read_input_tokens: 9000,
        cache_creation_input_tokens: 480,
        output_tokens: 200,
        total_tokens: 9800,
      },
    })
  );
  assert.equal(anthWithTotal.found, true);
  assert.equal(anthWithTotal.providerType, 'anthropic', 'Anthropic usage with extra total_tokens must stay anthropic');
  assert.equal(anthWithTotal.promptTokens, 9600, 'Anthropic promptTokens must sum base + cache_read + cache_creation');
  assert.equal(anthWithTotal.cachedTokens, 9000);
  assert.equal(anthWithTotal.cacheCreationTokens, 480);

  // OpenAI Responses API without Anthropic cache fields still routes to openai
  const oaiResp = core.parseResponseUsage(
    JSON.stringify({
      id: 'resp_191',
      model: 'gpt-5',
      usage: { input_tokens: 5000, output_tokens: 150, total_tokens: 5150 },
    })
  );
  assert.equal(oaiResp.providerType, 'openai');
  assert.equal(oaiResp.promptTokens, 5000);
});

// T192. [S6] 장기 멀티턴 RP(assistantTurns >= 2) 끝 320자 미만 system 감정/출력 태그 지침 메인 레인 보존
test('T192: v0.7.11 S6 long multi-turn RP with trailing short system emotion/output rule stays in Main lane (not hijacked as tail_command)', () => {
  const msgs = [{ role: 'system', content: 'You are Angela, a loyal android maid in a gothic manor.' }];
  for (let i = 1; i <= 15; i++) {
    msgs.push({ role: 'user', content: `Turn ${i}: Master inspects the lantern near the corridor.` });
    msgs.push({ role: 'assistant', content: `Turn ${i} reply: Angela adjusts her ribbon and answers calmly.` });
  }
  msgs.push({ role: 'user', content: 'Let us head downstairs.' });
  msgs.push({ role: 'system', content: '[Output Rule] 응답 끝에 감정 태그만 출력하세요.' });

  const req = core.classifyAndExtractRequest(
    JSON.stringify({ model: 'gemini-4-carbon', messages: msgs }),
    'https://api.example-proxy.com/v1/chat/completions'
  );
  assert.equal(req.laneKind, 'main', `Long RP with trailing system emotion rule must stay main (got ${req.laneKind} / ${req.auxReason})`);

  // English trailing system emotion rule on multi-turn RP
  const msgsEn = [...msgs.slice(0, -1), { role: 'system', content: 'Always reply with one emotion tag at the end of your narrative.' }];
  const reqEn = core.classifyAndExtractRequest(
    JSON.stringify({ model: 'gemini-4-carbon', messages: msgsEn }),
    'https://api.example-proxy.com/v1/chat/completions'
  );
  assert.equal(reqEn.laneKind, 'main', `Long RP with English trailing system emotion rule must stay main (got ${reqEn.laneKind})`);

  // Standalone 0-turn emotion classifier MUST still be classified as plugin!
  const soloAux = core.classifyAndExtractRequest(
    JSON.stringify({
      model: 'gemini-4-carbon',
      messages: [
        { role: 'user', content: 'She smiled softly.' },
        { role: 'system', content: 'Return only the emotion tag for the message above.' },
      ],
    }),
    'https://api.example-proxy.com/v1/chat/completions'
  );
  assert.equal(soloAux.laneKind, 'plugin', 'Standalone 0-turn emotion classifier must remain plugin');
});

// T193. [S7] Tauri pipeFetchLog 고아 복구: 중간 해결 LLM 모호성 차단 + Streamed Fetch+Streaming 병합 시 더 이른 rawOrderIdx 보존
test('T193: v0.7.11 S7 blocks competing orphans across intervening resolved LLM and preserves earlier rawOrderIdx when merging Streamed Fetch + Streaming', () => {
  // 1) matchPipeFetchLogOrphans: [L_unresolved(0), O1(1), L_resolved(2), O2(3)] -> both O1 and O2 target L_unresolved(0) -> ABORT!
  const usage1 = { found: true, mode: 'measured_json', providerType: 'gemini', promptTokens: 2200, cachedTokens: 1800, outputTokens: 120, responseModel: 'gemini-4-carbon' };
  const usage2 = { found: true, mode: 'measured_json', providerType: 'gemini', promptTokens: 2300, cachedTokens: 1900, outputTokens: 140, responseModel: 'gemini-4-carbon' };
  const timeline = [
    { rawOrderIdx: 0, role: 'llm', slotId: 'slot_unres', isUnresolvedOpaque: true, hasRealLogTs: true, rawTs: 10000, estTokens: 2100, streamRequested: true, format: 'gemini', url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:streamGenerateContent', model: 'gemini-4-carbon' },
    { rawOrderIdx: 1, role: 'orphan_candidate', rescuable: true, orphanKey: 'o1', hasRealLogTs: true, rawTs: 11000, usage: usage1 },
    { rawOrderIdx: 2, role: 'llm', slotId: 'slot_resolved', isUnresolvedOpaque: false, hasRealLogTs: true, rawTs: 12000, estTokens: 2100, streamRequested: false, format: 'gemini', url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent', model: 'gemini-4-carbon' },
    { rawOrderIdx: 3, role: 'orphan_candidate', rescuable: true, orphanKey: 'o2', hasRealLogTs: true, rawTs: 13000, usage: usage2 },
  ];
  const matches = core.matchPipeFetchLogOrphans(timeline, { isBackfill: false, rawLogCount: 4 });
  assert.equal(matches.size, 0, 'Two eligible orphans competing for the same unresolved LLM across a resolved LLM must ABORT');

  // 2) collapseAdjacentDuplicateLogs preserves earlier rawOrderIdx so orphan between Streamed Fetch(idx 0) and Streaming(idx 2) is rescued!
  const store = core.createSessionStore();
  const gemUrl = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:streamGenerateContent';
  const reqBody = JSON.stringify({
    model: 'gemini-4-carbon',
    stream: true,
    contents: [{ role: 'user', parts: [{ text: 'Detailed roleplay prompt body for Tauri rescue test. '.repeat(120) }] }],
  });
  const orphanResp = JSON.stringify({
    modelVersion: 'gemini-4-carbon',
    usageMetadata: { promptTokenCount: 1600, cachedContentTokenCount: 1200, candidatesTokenCount: 90 },
  });
  // fetchLogs are newest-first: [idx2: Streaming, idx1: empty-body orphan, idx0: Streamed Fetch]
  const rawLogs = [
    { url: gemUrl, status: 200, body: reqBody, response: 'Streaming', date: new Date(1766000003000).toISOString() },
    { url: 'https://proxy.local/asset.png', status: 200, body: '', response: orphanResp, date: new Date(1766000002000).toISOString() },
    { url: gemUrl, status: undefined, body: reqBody, response: 'Streamed Fetch', date: new Date(1766000001000).toISOString() },
  ];
  core.ingestFetchLogs(store, rawLogs, 'c193:r1', {});
  assert.equal(store.mainHistory.length, 1);
  assert.equal(store.mainHistory[0].usage.found, true, 'Orphan between Streamed Fetch(idx 0) and Streaming(idx 2) must be rescued via earlier rawOrderIdx');
  assert.equal(store.mainHistory[0].usage.cachedTokens, 1200);
});

// T194. [S8] handleBeforeRequest 동시 보조 플러그인 요청이 pendingInFlightYield를 소비/비활성화하지 않음
await asyncTest('T194: v0.7.11 S8 passthrough auxiliary beforeRequest call never consumes or disables pendingInFlightYield during 2-Pass yield', async () => {
  const gemChat = {
    id: 'room194',
    note: '',
    message: [{ role: 'char', chatId: 'a1', data: 'hi', generationInfo: { model: 'gemini-4-carbon', maxContext: 64000 } }],
  };
  const h = createMockRuntimeHarness({
    startNow: 1766100000000,
    chatObj: gemChat,
    initialArgs: { show_floating: 'off' },
    initialPluginStorage: {
      anchan_cache_guard_assist_v1: JSON.stringify({
        schemaVersion: 1,
        config: { ...core.createDefaultAssistConfig(), enabled: true, ltmStrategy: 'tail', inFlightTailYield: true },
        chatStates: {},
      }),
    },
  });
  try {
    await h.bootSettle();
    const mainTurnMsgs = [
      { role: 'system', content: 'Static Main RP System.' },
      { role: 'user', memo: 'u1', removable: true, content: 'Open the heavy oak gate slowly.' },
    ];
    // Pass 1: arms pendingInFlightYield and returns raw messages
    const pass1Out = await h.runBeforeRequest(mainTurnMsgs, 'model');
    assert.equal(pass1Out.length, 2, 'Pass 1 should yield raw messages');

    // Concurrent background auxiliary plugin call (passthrough=true) arrives BEFORE Pass 2!
    const auxMsgs = [
      { role: 'system', content: 'Summarize the following conversation into bullet points.' },
      { role: 'user', content: 'Alice walked to the harbor.' },
    ];
    const auxOut = await h.runBeforeRequest(auxMsgs, 'model');
    assert.equal(auxOut, auxMsgs, 'Aux plugin prompt must pass through untouched');

    // Pass 2 of the main turn arrives with late LTM injected -> MUST still verify 2-Pass yield (NOT hostSnapshotIteration)!
    const pass2Msgs = [
      { role: 'system', content: 'Static Main RP System.\n\n[Memory]\nLate LTM memory injected during Pass 1.\n[/Memory]' },
      { role: 'user', memo: 'u1', removable: true, content: 'Open the heavy oak gate slowly.' },
    ];
    const pass2Out = await h.runBeforeRequest(pass2Msgs, 'model');
    assert.equal(pass2Out.some((m) => m.memo === 'anchan_assist_tail'), true, 'Pass 2 must relocate late LTM to tail');

    await h.openDashboard();
    const assistTab = h.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'assist');
    await assistTab.dispatch('click');
    await h.flushMicrotasks();
    const html = h.mockDocument.body.innerHTML;
    assert.equal(html.includes('2-Pass 양보 성공'), true, 'Priority status must record 2-Pass yield success (never poisoned by aux call)');
    assert.equal(html.includes('호스트 스냅샷 순회 감지'), false, 'Aux call must NOT falsely latch hostSnapshotIteration');
  } finally {
    await h.triggerUnload();
  }
});

// T195. [S10] parseResponseUsage PocketRisu 2MB 생략 마커 비-SSE JSON 응답 usage 복구
test('T195: v0.7.11 S10 parseResponseUsage recovers usage from PocketRisu 2MB omitted-marker non-SSE JSON responses', () => {
  const truncatedGemJson =
    '{"candidates":[{"content":{"parts":[{"text":"Long response start ' +
    '\n\n...[1950000 chars omitted]...\n\n' +
    ' end."}]}}],"modelVersion":"gemini-4-carbon","usageMetadata":{"promptTokenCount":42000,"cachedContentTokenCount":36000,"candidatesTokenCount":600}}';
  const uGem = core.parseResponseUsage(truncatedGemJson);
  assert.equal(uGem.mode, 'measured_json');
  assert.equal(uGem.found, true);
  assert.equal(uGem.promptTokens, 42000);
  assert.equal(uGem.cachedTokens, 36000);
  assert.equal(uGem.outputTokens, 600);

  const truncatedOaiJson =
    '{"id":"chatcmpl_195","model":"gpt-5","choices":[{"message":{"content":"Start' +
    '\r\n\r\n...[1500000 bytes omitted]...\r\n\r\n' +
    'End"}}],"usage":{"prompt_tokens":18000,"completion_tokens":300,"prompt_tokens_details":{"cached_tokens":12000}}}';
  const uOai = core.parseResponseUsage(truncatedOaiJson);
  assert.equal(uOai.mode, 'measured_json');
  assert.equal(uOai.found, true);
  assert.equal(uOai.promptTokens, 18000);
  assert.equal(uOai.cachedTokens, 12000);
});

// T196. [A2] deviceStorageLoadFailed UI 복구 배너 & forceReset 초기화 + collectionMode 단일 소유화 + loadAssistStorage schemaVersion 차단
await asyncTest('T196: v0.7.11 A2 renders deviceStorageLoadFailed recovery banner, supports forceReset without collectionMode duplication, and guards unsupported assist schemaVersion', async () => {
  const corruptedDevice = '{broken_device_json::!';
  const futureAssist = JSON.stringify({
    schemaVersion: 99,
    config: core.createDefaultAssistConfig(),
    chatStates: {},
  });
  const h = createMockRuntimeHarness({
    initialArgs: { show_floating: 'off', monitor_scope: 'all' },
    initialLocalStorage: { anchan_cache_guard_device_v3: corruptedDevice },
    initialPluginStorage: { anchan_cache_guard_assist_v1: futureAssist },
  });
  try {
    await h.bootSettle();
    await h.openDashboard();
    const html1 = h.mockDocument.body.innerHTML;
    assert.equal(html1.includes('ag-device-storage-banner'), true, 'Dashboard must render device storage protection banner');
    assert.equal(html1.includes('ag-device-reset-corrupt-storage'), true, 'Dashboard must render device storage reset button');

    // Attempt to reset pos while protected -> must preserve corruptedDevice & show hold toast
    const setTab = h.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'settings');
    await setTab.dispatch('click');
    await h.flushMicrotasks();
    await h.mockDocument.getElementById('ag-reset-pos').dispatch('click');
    await h.flushMicrotasks();
    assert.equal(h.localMap.get('anchan_cache_guard_device_v3'), corruptedDevice, 'Protected device storage must not be overwritten');
    const toastSlotHtml = h.mockDocument.getElementById('ag-toast-slot')?.innerHTML || '';
    assert.equal(toastSlotHtml.includes('저장이 보류되었습니다'), true, `Must show hold toast instead of silent failure (got: ${toastSlotHtml})`);

    // Click [장치 설정 저장소 초기화] -> forceReset clears flag, removes banner, writes clean payload WITHOUT collectionMode
    await h.mockDocument.getElementById('ag-device-reset-corrupt-storage').dispatch('click');
    await h.flushMicrotasks();
    const savedDevice = JSON.parse(h.localMap.get('anchan_cache_guard_device_v3'));
    assert.equal(savedDevice.posRight, 20);
    assert.equal(savedDevice.posBottom, 88);
    assert.equal('collectionMode' in savedDevice, false, 'Single-ownership: saveDeviceState must not duplicate collectionMode');
    assert.equal(h.mockDocument.body.innerHTML.includes('ag-device-storage-banner'), false, 'Banner must clear after successful forceReset');

    // Assist storage with unsupported schemaVersion=99 must stay locked and never overwrite
    const assistTab = h.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'assist');
    await assistTab.dispatch('click');
    await h.flushMicrotasks();
    assert.equal(h.mockDocument.body.innerHTML.includes('schemaVersion=99'), true, 'Unsupported assist schemaVersion must show protection banner');
    assert.equal(h.pluginStorageMap.get('anchan_cache_guard_assist_v1'), futureAssist, 'Unsupported schemaVersion assist payload must never be overwritten');
  } finally {
    await h.triggerUnload();
  }
});

// =========================================================================
// v0.7.11 사후 적대적 감사(#25) 6건 봉합 회귀 테스트 (T197 ~ T201)
// =========================================================================

// T197. [High 1 / S1] 자기 태그 언급 무손실 보존 + 크로스 태그 스킵 차단 + 속성 포함 mid-line 지침 삼킴 차단
test('T197: v0.7.11 S1 preserves self-mentioning LTM bodies, prevents cross-tag skipping, and blocks mid-line attr guidance swallows', () => {
  const charCard = '# Character Card\nName: Angela\nRole: Royal android maid guarding the clocktower.';

  // 1) Self-mention inside legitimate LTM body must NOT drop or truncate
  const selfXml = '<Past Events Summary>\n1일차: 유저가 시스템의 <Past Events Summary> 구조를 물어봤다.\n2일차: 시계탑 지하 열쇠를 찾았다.\n</Past Events Summary>';
  const spSelfXml = core.extractInlineLtmSpans(selfXml);
  assert.equal(spSelfXml.length, 1, 'Self-mention inside <Past Events Summary> must not drop span');
  assert.equal(spSelfXml[0].start, 0);

  const selfHp = '<사실 time="day1">\n안젤라가 "<사실> 태그를 확인했습니다."라고 답했다.\n</사실>';
  const spSelfHp = core.extractInlineLtmSpans(selfHp);
  assert.equal(spSelfHp.length, 1, 'Self-mention inside <사실 time=...> must not drop span');
  assert.equal(spSelfHp[0].start, 0);

  const selfMem = '[Memory]\nTurn 5: User asked Angela how [Memory] injection works.\n[/Memory]';
  const spSelfMem = core.extractInlineLtmSpans(selfMem);
  assert.equal(spSelfMem.length, 1, 'Self-mention inside [Memory] must not drop span');
  assert.equal(spSelfMem[0].start, 0);

  const selfCustomXml = '<my_mem>\n본문에서 <my_mem> 태그 구조를 설명했다.\n</my_mem>';
  assert.equal(core.extractInlineLtmSpans(selfCustomXml, { customRules: ['<my_mem>'] }).length, 1);

  const selfCustomBr = '[MyBox]\n본문에서 [MyBox] 포맷을 인용했다.\n[/MyBox]';
  assert.equal(core.extractInlineLtmSpans(selfCustomBr, { customRules: ['[MyBox]'], pairedOnly: true }).length, 1);

  const selfPair = '===LTM_START===\nTurn 1: First memory line.\nTurn 2: User mentioned ===LTM_START=== inside dialogue.\nTurn 3: Final clue.\n===LTM_END===';
  const spSelfPair = core.extractInlineLtmSpans(selfPair, { customRules: ['===LTM_START===::===LTM_END==='] });
  assert.equal(spSelfPair.length, 1);
  assert.equal(spSelfPair[0].start, 0, 'Custom pair rule must not truncate line-start opener onto mid-line self-mention');
  assert.equal(spSelfPair[0].text.includes('Turn 1: First memory line.'), true);

  // 2) Cross-tag skip prevention: unclosed <사건> + <사실> mentions before Character Card -> BOTH <사실> and <사건> blocks extracted!
  const crossHp = `지침: <사건> 및 <사실> 태그를 참고하세요.\n\n${charCard}\n\n<사실 time="day1">\n사실 기억 1번: 항구 창고 열쇠 위치.\n</사실>\n\n<사건 time="day2">\n사건 기억 2번: 자정 시계탑 침입.\n</사건>`;
  const spCrossHp = core.extractInlineLtmSpans(crossHp);
  const crossHpText = spCrossHp.map((x) => x.text).join('\n');
  assert.equal(crossHpText.includes('Character Card'), false, 'Cross-tag HypaPlus must not swallow Character Card');
  assert.equal(crossHpText.includes('사실 기억 1번'), true, 'Intervening <사실> block must NOT be skipped');
  assert.equal(crossHpText.includes('사건 기억 2번'), true, 'Following <사건> block must also be extracted');

  const crossLibra = `안내: <LIBRA_CLASSIC_RECALL> 와 <LIBRA_CURRENT_TURN_BRIEF> 를 따르세요.\n\n${charCard}\n\n<LIBRA_CURRENT_TURN_BRIEF>\n현재 턴 브리핑 내용입니다.\n</LIBRA_CURRENT_TURN_BRIEF>\n\n<LIBRA_CLASSIC_RECALL>\n장기 회상 기록 내용입니다.\n</LIBRA_CLASSIC_RECALL>`;
  const spCrossLibra = core.extractInlineLtmSpans(crossLibra);
  assert.equal(spCrossLibra.length, 2, 'Both LIBRA spans must be extracted without cross-tag skip');
  assert.equal(spCrossLibra.every((x) => !x.text.includes('Character Card')), true);

  // 3) Mid-line attr guidance mention must NOT swallow Character Card
  const midAttr = `지침: 기억은 <사실 time="예시"> 형식으로 시작합니다.\n\n${charCard}\n\n끝에는 </사실> 로 닫힙니다.`;
  assert.equal(core.extractInlineLtmSpans(midAttr).length, 0, 'Mid-line attr guidance <사실 time="예시"> must NOT swallow Character Card');
});

// T198. [High 2 / S3] 플로팅 위젯 cross-mount dragSessionEpoch 충돌 방지 + finishDrag dragMoved 스냅샷 레이스 차단
await asyncTest('T198: v0.7.11 S3 prevents cross-mount dragSessionEpoch collision deadlock and finishDrag dragMoved/openDashboard race', async () => {
  // 1) Cross-mount epoch collision test
  const h = createMockRuntimeHarness({ initialArgs: { show_floating: 'on' } });
  try {
    await h.bootSettle();
    const avatar1 = h.getNode(['x-anchan-avatar', '1']);
    assert.ok(avatar1, 'Mount #1 avatar must exist');

    h.setDelayNextRootRectCalls(1);
    const m1Drag = avatar1.trigger('pointerdown', { clientX: 100, clientY: 100 });
    await h.flushMicrotasks(20);
    assert.equal(h.rootRectGates.length, 1);

    // Toggle floating OFF -> ON via settings dashboard (forces unmount + Mount #2!)
    await h.openDashboard();
    const setTab = h.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'settings');
    await setTab.dispatch('click');
    await h.flushMicrotasks();
    await h.mockDocument.getElementById('ag-set-floating').dispatch('change', { checked: false });
    await h.flushMicrotasks(20);
    await h.mockDocument.getElementById('ag-set-floating').dispatch('change', { checked: true });
    await h.flushMicrotasks(20);

    const avatar2 = h.getNode(['x-anchan-avatar', '1']);
    assert.ok(avatar2 && avatar2 !== avatar1, 'Mount #2 must create a fresh avatar node');

    // Mount #2 starts Drag #1 -> must get a strictly higher global epoch than Mount #1's epoch!
    await avatar2.trigger('pointerdown', { clientX: 200, clientY: 200 });
    await h.flushMicrotasks(20);
    assert.equal(h.getRootListenerCount(), 3, 'Mount #2 drag should hold 3 listeners');

    // Now Mount #1's stale getRootViewportSize resolves!
    h.rootRectGates.shift()();
    await m1Drag;
    await h.flushMicrotasks(20);
    assert.equal(h.getRootListenerCount(), 3, 'Stale Mount #1 drag must NEVER wipe Mount #2 listeners or watchdog');

    // Mount #2 finishes cleanly -> 0 listeners
    await h.triggerRootEvent('pointerup', {});
    await h.flushMicrotasks(20);
    assert.equal(h.getRootListenerCount(), 0);
  } finally {
    await h.triggerUnload();
  }

  // 2) finishDrag dragMoved snapshot & mid-Drag2 openDashboard race
  const h2 = createMockRuntimeHarness({ initialArgs: { show_floating: 'on' } });
  try {
    await h2.bootSettle();
    const avatar = h2.getNode(['x-anchan-avatar', '1']);
    await avatar.trigger('pointerdown', { clientX: 200, clientY: 200 });
    await h2.flushMicrotasks(20);
    await h2.triggerRootEvent('pointermove', { clientX: 150, clientY: 160, pointerType: 'mouse', buttons: 1 });
    await h2.flushMicrotasks(20);

    // Suspend finishDrag inside detachDragListeners(closingEpoch)
    h2.setDelayNextRootRemoveListenerCalls(1);
    const finish1Promise = h2.triggerRootEvent('pointerup', {});
    await h2.flushMicrotasks(20);
    assert.equal(h2.rootRemoveListenerGates.length, 1, 'finishDrag must suspend in removeEventListener');

    // Start Drag #2 immediately (resets dragMoved = false, dragging = true)
    await avatar.trigger('pointerdown', { clientX: 300, clientY: 300 });
    await h2.flushMicrotasks(20);
    const beforeContainerEvents = h2.containerEvents.length;

    // Resume finishDrag #1 -> must use snapshotted wasMoved=true (saves device state!) and NEVER open dashboard mid-Drag2!
    h2.rootRemoveListenerGates.shift()();
    await finish1Promise;
    await h2.flushMicrotasks(20);

    assert.ok(h2.localMap.has('anchan_cache_guard_device_v3'), 'finishDrag #1 must still saveDeviceState using snapshotted wasMoved');
    assert.equal(
      h2.containerEvents.slice(beforeContainerEvents).includes('show:fullscreen'),
      false,
      'finishDrag #1 must NEVER open fullscreen dashboard mid-Drag #2'
    );

    // Finish Drag #2 cleanly
    await h2.triggerRootEvent('pointerup', {});
    await h2.flushMicrotasks(20);
    assert.equal(h2.getRootListenerCount(), 0);
  } finally {
    await h2.triggerUnload();
  }
});

// T199. [Medium 3 / A2] 레거시 STORAGE_KEY_DEVICE collectionMode 마이그레이션 즉시 monitor_scope 영속화
await asyncTest('T199: v0.7.11 A2 persists migrated legacy collectionMode into monitor_scope arg before subsequent saveDeviceState', async () => {
  const legacyDevice = JSON.stringify({ posRight: 32, posBottom: 96, ignoredModels: [], collectionMode: 'main_only', laneOverrides: {} });
  const h = createMockRuntimeHarness({
    initialArgs: { show_floating: 'off', monitor_scope: '' },
    initialLocalStorage: { anchan_cache_guard_device_v3: legacyDevice },
  });
  try {
    await h.bootSettle();
    assert.equal(h.argsStore.monitor_scope, 'main_only', 'Legacy collectionMode must be persisted to monitor_scope arg on boot');

    // Trigger unrelated saveDeviceState (reset pos) -> strips legacy collectionMode from device JSON while monitor_scope remains main_only
    await h.openDashboard();
    const setTab = h.mockDocument.querySelectorAll('.ag-tab').find((b) => b.getAttribute('data-tab') === 'settings');
    await setTab.dispatch('click');
    await h.flushMicrotasks();
    await h.mockDocument.getElementById('ag-reset-pos').dispatch('click');
    await h.flushMicrotasks();

    const saved = JSON.parse(h.localMap.get('anchan_cache_guard_device_v3'));
    assert.equal('collectionMode' in saved, false, 'Rewritten device storage must omit legacy collectionMode');
    assert.equal(h.argsStore.monitor_scope, 'main_only', 'monitor_scope arg must retain migrated main_only');
  } finally {
    await h.triggerUnload();
  }
});

// T200. [Medium 4 / S4] redactSensitiveText 삼중 JSON.stringify (L2, \\\\\\\") 이스케이프 따옴표 시크릿 꼬리 마스킹 + 50KB L2 ReDoS 선형성
test('T200: v0.7.11 S4 redactSensitiveText masks L2 double-stringified JSON escaped-quote tails and stays linear on 50KB L2 adversarial inputs', () => {
  const tripleJson = JSON.stringify(JSON.stringify(JSON.stringify({ api_key: 'head"SECRET_TAIL_Q', token: 'tok_head"TOK_TAIL_Q' })));
  const out = core.redactSensitiveText(tripleJson);
  assert.equal(out.includes('SECRET_TAIL_Q'), false, `L2 api_key tail leaked: ${out}`);
  assert.equal(out.includes('TOK_TAIL_Q'), false, `L2 token tail leaked: ${out}`);

  const advL2 = [
    '\\\\\\"api_key\\\\\\":\\\\\\"' + '\\\\\\\\\\\\\\"'.repeat(6000),
    '\\\\\\"api_key\\\\\\":\\\\\\"' + '\\'.repeat(50000),
    '\\\\\\"token\\\\\\":\\\\\\"' + '\\\\\\\\\\\\\\"'.repeat(6000),
  ];
  const t0 = Date.now();
  for (const s of advL2) core.redactSensitiveText(s);
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 200, `50KB L2 ReDoS benchmark must stay linear, took ${elapsed}ms`);
});

// T201. [Low 5 / S2] v0.7.10 -> v0.7.11 업그레이드 시 24-hex sampleHash loreLedger/frozenSystemBlocks 자동 재계산으로 Turn 1 무중복 보장
test('T201: v0.7.11 S2 upgrades legacy 24-hex sampleHash in persisted loreLedger & frozenSystemBlocks to fullHashWithLen without Turn-1 duplicates', () => {
  const loreText = '[Ancient Citadel] ' + 'L'.repeat(1350) + ' End.';
  const sysText = 'Static System Header. ' + 'S'.repeat(1350) + ' End.';
  const legacy24Hex = `${loreText.length}:202d4f0ef50d93ec47fd7761`;
  const normalized = core.normalizeChatAssistState({
    loreLedger: [{ anchorId: 'u1', position: 'before', key: 'lore:citadel', label: 'Citadel', hash: legacy24Hex, text: loreText }],
    frozenSystemBlocks: [{ hash: `${sysText.length}:abcdef0123456789abcdef01`, text: sysText }],
  });
  assert.match(normalized.loreLedger[0].hash, /^\d+:[0-9a-f]{8}$/, 'Legacy 24-hex loreLedger hash must upgrade to 8-hex fullHashWithLen');
  assert.match(normalized.frozenSystemBlocks[0].hash, /^\d+:[0-9a-f]{8}$/, 'Legacy 24-hex frozenSystemBlocks hash must upgrade to 8-hex fullHashWithLen');

  // Unchanged lorebook on Turn 1 must NOT append a duplicate loreLedger entry!
  const gem = { model: 'gemini-4-carbon', format: 'gemini', confidence: 'known_gemini', isGemini: true };
  const cfgM1 = {
    ...core.createDefaultAssistConfig(),
    enabled: true,
    modules: { lorebookAnchor: true, tailRelocation: false, quantizedWindow: false, systemFreeze: false, promoteStaticToSystem: false },
  };
  const r1 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: `Base Sys.\n\n${loreText}` },
      { role: 'user', memo: 'u1', removable: true, content: 'Hello.' },
    ],
    {
      type: 'model',
      chatKey: 'r201',
      assistConfig: cfgM1,
      chatState: normalized,
      modelCtx: gem,
      lorebookEntries: [{ comment: 'Citadel', content: loreText, alwaysActive: false }],
    }
  );
  // Note: buildLoreMatcher key is based on lorebook comment/content; check via same key directly!
  const actualKey = r1.nextChatState.loreLedger[r1.nextChatState.loreLedger.length - 1].key;
  const legacySameKey = core.normalizeChatAssistState({
    loreLedger: [{ anchorId: 'u1', position: 'before', key: actualKey, label: 'Citadel', hash: legacy24Hex, text: loreText }],
  });
  const r2 = core.applyImplicitCacheAssist(
    [
      { role: 'system', content: `Base Sys.\n\n${loreText}` },
      { role: 'user', memo: 'u1', removable: true, content: 'Hello.' },
    ],
    {
      type: 'model',
      chatKey: 'r201',
      assistConfig: cfgM1,
      chatState: legacySameKey,
      modelCtx: gem,
      lorebookEntries: [{ comment: 'Citadel', content: loreText, alwaysActive: false }],
    }
  );
  assert.equal(r2.nextChatState.loreLedger.length, 1, 'Upgraded loreLedger must deduplicate unchanged lorebook on Turn 1 (no duplicate entry)');
});

console.log(`\nALL ${passed} TESTS PASSED!`);
