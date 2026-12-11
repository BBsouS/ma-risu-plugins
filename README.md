# MA RisuAI Plugins

RisuAI 및 PocketRisu Plugin API v3.0 전용 단일 파일·오프라인 우선 플러그인 모음입니다.

## 수록 플러그인

| 파일 | 이름 | 버전 | 설명 |
| :--- | :--- | :--- | :--- |
| `anchan-cache-guard.js` | 캐시 감시관 안쨩 (An-chan Cache Guard) | `v0.9.5` | 오프라인 KV 캐시 감시관 + `[내 AI로 바로 분석]` 300초 무응답 타임아웃·스트림 청크 리셋·안전 마크다운 렌더링·호스트 앞단 system 격리 + 대형 봇 저상한 캡 일괄 상향(`baselinePreChatHashes` 256·`frozenSystemBlocks`/`postChatSystemHashes`/`preSysSlotTracker` 128·`prevChatIds` 80 시간순 정렬) + `looksFullReset` 중앙 초기화·`pre` 기준선 보호·다문단 BardWiki 보강·대시보드 구조 정리(`v0.9.5`) + `[내 AI로 바로 분석]` 수동 1회 진단·RisuBard 마크다운(`##`/`###`) 복구·암시적 캐시 경과 시간 전환·외부 원인 직설 처방 배너 3종·문자/토큰 병기·OpenRouter 실청구(`v0.9.0`) + 슬라이딩 `cache_control` 핀 diff 오탐 봉합·꼬리 내역 Export·OAuth2 폼 정리(`v0.8.3`) + RisuBard·BardWiki 풀 호환·대형 `pre user` 보호·하이브리드 CBS 로어북 매처·상시 동적 CBS 2-트랙 보호·선택 기능 Gemini 암시적 캐싱 보정 및 프라이버시 전 경로 마스킹 |

---

## 설치 및 자동 업데이트

1. 원하는 플러그인 `.js` 파일을 다운로드해 RisuAI 또는 PocketRisu의 **설정 → 플러그인 → Import Plugin**으로 최초 1회 설치합니다.
2. 파일 상단에 `//@update-url` 메타데이터가 포함되어 있으므로, 최초 1회 설치 이후에는 RisuAI / PocketRisu 플러그인 목록에서 **원클릭 자체 업데이트**를 사용할 수 있습니다.
   - Raw 직링크: `https://raw.githubusercontent.com/BBsouS/ma-risu-plugins/main/anchan-cache-guard.js`

---

## 캐시 감시관 안쨩 주요 기능

- **100% 로컬 오프라인 분석**: 외부 네트워크 통신(`fetch` / `nativeFetch` / `risuFetch`) `0`회, `db` 권한(`getDatabase`) `0`회.
- **최소 권한 설계**:
  - `fetchLogs` (1회): 호스트가 API 키·헤더·쿼리를 제거한 요청/응답 로그만 열람.
  - `mainDom` (선택, 1회): 플로팅 안쨩 위젯(`show_floating` 기본 `on`)을 켠 경우에만 메인 화면에 위젯 마운트. 권한을 거부하면 자동으로 `show_floating = off`로 영구 저장해 반복 팝업을 막습니다(대시보드 `[설정]`에서 다시 켤 수 있음).
  - `replacer` (선택, 기본 OFF): `[캐시 보정]` 탭에서 Gemini 암시적 캐싱 보조를 켠 경우에만 `beforeRequest` 훅 동적 등록.
- **메인 채팅 vs 플러그인 레인 분리 감시 (화이트리스트 2중 판별)**:
  - 보정 ON 시 `beforeRequest(type='model')` 경량 해시 지문 대조, 보정 OFF 순수 감시 모드에서도 무권한 `chatObj.message`의 최근 실제 대사 조각을 뒤에서부터 최대 `160`세그먼트 역순 교차 대조(`<Thoughts>`·`<thinking>`·`<style>`·HTML 주석 선행 제거)해 후행 프롬프트 세그먼트가 `30~60`개 붙는 프리셋(리제·사람인가 등)·Squash·프리셋 전면 교체·진짜 메인 모델 전환 오탐 0%를 유지하면서 미등록 멀티턴 OOC 보조 챗 및 백그라운드 에이전트를 자동으로 플러그인 레인에 분리합니다.
  - Gemini, Anthropic, OpenAI(Chat Completions & Responses API), DeepSeek, OpenRouter, Vercel AI Gateway의 JSON 및 SSE 실측 캐시 적중률과 프리픽스 Diff, 범인 로어북 자동 특정, 이번 챗 실측/비캐시 지출 비교 및 Anthropic 쓰기 추가금 순절감·할인율 회계 산출.
  - **PocketRisu 2MB 로그 절단 자동 복구 (`v0.7.9`)**: PDF 변환(`inlineData`) 등으로 요청 본문이 2MB를 넘어 PocketRisu 본체에서 `...[N KB omitted]...`로 잘린 로그도 1단계 JSON 복구 + 앞·뒤 256자 불변 해시로 정상 감시하며, 복수 PDF·중간 구조 절단 케이스에서도 `response` 기반 서버 실측 적중률·절감액·TTL을 거짓 파손 경보 없이 정상 수집합니다.
  - **공식 RisuAI Tauri 밀림 자동 회수 & 웹·Node 프리픽스 감시 모드 (`v0.7.10`)**: Tauri 데스크톱 앱에서 `pipeFetchLog` 인덱스 `0` 고정 버그로 앞쪽 비채팅·빈바디 슬롯에 잘못 덮어쓰인 고아 LLM 응답을 방향·유일성·토큰 규모(`0.35x..2.8x`)·포맷·모델 티어 5중 가드로 검증해 뒤쪽 `Streamed Fetch` 턴으로 자동 복구(`밀림 복구` 배지)합니다. 또한 공식 RisuAI 웹·Node 로컬리스 `nativeFetch`처럼 서버 실측이 0건인 환경에서는 `프리픽스 감시 모드`로 전환해 로컬 프리픽스 일치율·유지 프리픽스(추정)·최근 분기 지점·캐시 보정 상태를 전면 KPI로 표시합니다.
  - **대규모 무결성·정확도·저장소 안정화 (`v0.7.11`)**: `beforeRequest` 캐시 보정의 인라인 LTM 중첩·줄 시작 경계 보호 및 전체 해시(`fullHashWithLen`) 전환으로 1KB 초과 로어북·LTM·상태창 편집 반영 누락과 안내 태그 캐릭터 카드 오추출을 원천 차단했습니다. 플로팅 위젯 드래그 `epoch` 격리, 이중·삼중 이스케이프 JSON URL·`\"` 시크릿 선형 마스킹, 장치 설정 저장소 손상 시 보호 모드 복구 배너·초기화 버튼 신설, Anthropic + `total_tokens` 게이트웨이 및 장기 RP 말미 감정 지침·PocketRisu 2MB 비-SSE 응답 정확도까지 보강했습니다.
  - **동적 CBS · 상시 가변 로어북 완전 자동 보정 (`v0.8.0`)**: 선두 `@@` 제거 + O(n) 균형 CBS 스캐너(RisuAI 공식 대소문자·`_`·`-`·공백 무시 정규화 및 인라인·블록형 위험 매크로 차단)와 소형 청크 난수 센티넬 평가(`1C`) + 정적 AST 폴백(`1B`)으로 중첩 CBS 키워드 로어북과 `mode: 'child'`/`@@additional_keys`를 구출합니다. Turn 1 무변조 관측으로 정적 설정 로어북 오탐을 `0%`로 막은 뒤 실제 변동이 감지된 상시(`alwaysActive`) CBS 로어북을 크기·누적 꼬리 예산(`<= 1,400 tok`)에 따라 `TAIL_STRIPPED` 또는 `DELTA_FROZEN`(Turn-1 인플레이스 복원 + 중립 사실형 스냅샷 델타 + 25턴/25% 자동 리베이스라인)으로 자동 보호하고, Turn 2+ 신규 `post` `role: 'system'`(`@@depth 0` `{{roll}}` 등)은 즉시 꼬리로 이관합니다. 보정 OFF 상태에서도 `WeakMap` 기반 32KB 앵커 진단으로 상시 CBS 내부 변동(`mutated_cbs`)을 정확히 지목하며, 저장소 Step 0 우선 정리·`2B-auto` Step 6.2 재배치·M3 동기화까지 함께 봉합했습니다.
  - **대형 로어북 앵커 앞단 불변 보호 · 512KB 2단계 저장 핫픽스 (`v0.8.1`)**: 동적 로어북이 60건을 초과할 때 앞단 앵커를 `slice(-60)`으로 잘라내며 매 턴 첫 앵커가 밀려나던 무한 회전초밥 버그를 근본 수정했습니다. `MAX_LORE_ANCHORS`를 `200`건으로 상향하고, 상한 도달 시에도 기존 앞단 앵커를 절대 삭제하지 않고 초과 항목만 꼬리로 무유실 우회합니다. 또한 보정 저장소 한도를 `512 KB`로 확장(`QuotaExceededError` 시 `60 KB` 안전 폴백 1회 재시도)하고, 용량 축소 시 타 채팅방을 우선 정리하며 단일 방 축소에서도 `pop()`으로 뒤쪽부터 줄여 앞단 캐시 프리픽스를 보호합니다. 키워드 로어북을 나중에 상시(`alwaysActive`)로 전환했을 때 기존 `loreLedger`와 중복 주입되는 문제도 함께 정리했습니다.
  - **RisuBard·BardWiki 풀 호환 · 대형 `pre user` 본체 보호 · 정적 앵커/AC2 중복 봉합 (`v0.8.2`)**:
    - **RisuBard + BardWiki 호환**: 공개 와이어 포맷 기반 BardWiki LTM 공식 인식 및 `isAnchorableStaticBlock` 정적 앵커 오탐 차단, `bardwiki_sources` 항목 분할, `캐싱 친화적 구조` ON 대형(`> 1,400 tok`) 위키의 `pre` 기준선 승격(신규 항목만 꼬리 델타 `< 2,049 tok` · 1~2항목 2턴 안정성 게이트 · 교차 슬롯/용량 거절 시 무유실 꼬리 복구 · 진성 되감기/ON→OFF 정리), RisuBard 호스트 절삭 시 M4 이중 절삭 자동 회피, 비표준 URL `prompt_chat` 브리지 로그 정리(`미인식` 노이즈 제거), 저장소 활성 방 LTM/상시 슬롯 최후 보존(`MAX_LTM_FROZEN_SLOTS=6`, 방당 `128 KB`).
    - **대형 `pre user` 본체(`#2 user #1`) 지원 & Export 보강**: `#1 system`이 짧고 진짜 본체(3만+ 토큰)가 `#2 user #1`에 들어가는 프리셋에서도 상시 동적 CBS 보호(Step 6b)·인라인/미등록 LTM(Step 2B/6.2)·시스템 미세변동 동결(M3)이 작동하도록 공통 Few-shot 안전 가드로 확장하고 Step 6.8 `체크포인트 #1 승격` 거짓 롤백을 차단했습니다. `AI 상담 Export`에도 최근 보정 실행 이력 토큰·꼬리 지표와 병합된 `[Dynamic Tail ~X tok]` 표기(유저 대화 원문 0유출)를 보강했습니다.
    - **정적 앵커 vs 꼬리 중복 & AC2 재진입 가이드 중복 봉합**: 기승격 `post system`이 `anchan_assist_tail`에 이중 출력되던 버그 3지점(1B non-delta 우선 중복 제거·2D→1A 이관·Stage 4 동턴 퇴출 차단)과 `Archive Center 2` 병용 시 `beforeRequest` 재진입(`already_assisted`)에서 `narrative guide`가 구버전+신버전 2개로 중복 출력되던 문제를 최신 1개 꼬리 교체(`records` 인라인 합본 분리 포함)로 완전 봉합했습니다.
    - **진단 정밀도 보강**: OpenRouter Responses API(`openai_responses`) Gemini 4 `2,049` 데드존 진단 추가 및 `#1(system)` 순수 꼬리 적층(`system_appended`) 분리(프라이버시 마스킹·`systemFreeze` 오추천 차단).
  - **슬라이딩 캐시 핀 오탐 봉합 · 꼬리 내역 진단 · OAuth2 폼 정리 (`v0.8.3`)**:
    - **`[cc:5m]` diff 오탐 근본 수정**: `flattenContentValue`가 평탄화 텍스트 끝에 붙이던 `[cc:${cc.ttl}]` 접미사를 제거해 Anthropic·OpenRouter 등 슬라이딩 `cache_control` 핀이 턴마다 이동할 때 `assistant #N 앞부분 변동`으로 오탐되던 문제를 해결했습니다(`hasCachePoint`·`cacheControlCount`·`cacheControlTtl`·`BP` 배지 및 핑거프린트 핀 구분은 그대로 유지).
    - **꼬리(`Dynamic Tail`) 카테고리별 토큰 내역 Export**: 보정 실행 이력(`진단서 복사`·`AI 상담 Export`)에 `꼬리 내역` 상위 4개 안전 고정 카테고리(`LTM 본문`, `LTM 델타`, `동적 로어북`, `Depth 주입`, `후위 지시` 등, 원문·로어북명 0유출)를 토큰 내림차순으로 출력해 대형 꼬리 데드존 초과 주범을 즉시 특정할 수 있습니다.
    - **OAuth2 인증 폼 노이즈 정리**: Vertex OAuth2 토큰 발급 등 표준 `grant_type=` URL-encoded form 요청을 `미인식(non-json:form)` 대신 `비채팅 제외`로 자동 분류합니다.
  - **전수 감사 대규모 안정화 · `[내 AI로 바로 분석]` 타임아웃/마크다운 개선 · 대형 봇 상한 상향 (`v0.9.5`)**:
    - **`[내 AI로 바로 분석]` 300초 무응답 타임아웃 & 안전 마크다운 렌더링**: Carbon 등 고추론 모델이 120초 고정 컷에 걸려 끊기던 문제를 해결해 **무응답(Idle) 300초 타임아웃**(스트리밍 청크 수신 시 자동 리셋, 절대 상한 900초)으로 전환하고, 취소 시 대기 중 요청·스트림을 즉시 정리하도록 보강했습니다. 분석 결과 박스에 날것 마크다운(`**`·`*`·`` ` ``)이 그대로 보이던 현상을 `escapeHtml()` 선적용 + 선형 `O(N)` 안전 인라인 포맷(굵게·인라인 코드 칩·코드 블록·다크/라이트 대응, XSS 0%)으로 정리했으며, 호스트가 앞에 자체 `system` 메시지를 덧붙여도 `[ANCHAN_SELF_DIAG_V1]` 비채팅 격리가 유지됩니다.
    - **대형 봇 숨은 저상한 캡 일괄 상향 & `looksFullReset`·`pre` 보호**: 상시 로어북·지침 블록이 33개 이상인 봇에서 2턴째 앞단 캐시가 깨지던 `baselinePreChatHashes` 32개 상한 버그를 `256` + 2중 절단 가드로 봉인하고, 전수 감사에서 확인된 숨은 저상한 캡(`frozenSystemBlocks` 8→128, `postChatSystemHashes` 16→128, `preSysSlotTracker` 16→128, `systemPromotionState` 8→64, `volatileLoreKeys` 32→128, `prevChatIds` 40→80 시간순 정렬)을 일괄 상향했습니다. 또한 `looksFullReset` 중앙 일괄 초기화(호스트/LTM 1메시지 프론트컷 오발화 방어 포함), 정적 앵커 40개 상한 퇴출 시 `pre` 기준선 보호, 배너 3 연속 2턴 엄격 판정, 다문단·헤딩-빈줄-본문 BardWiki 인식 보강(꼬리 일반 산문 과흡수 차단), M4 활성 핀 유지 중 배너 1 오발화 방지까지 함께 적용했습니다.
    - **대시보드 내부 구조 정리 & UI 정돈**: 거대한 대시보드 렌더러를 섹션 빌더 4개와 이벤트 바인더 4개로 행위 동치 분해하고, UI 잔존 영문 `(Opt-in)` 제거·다크모드 보조 텍스트 대비 개선·카드 압축 방지(`flex-shrink: 0`)를 반영했습니다.
  - **`[내 AI로 바로 분석]` · 코어 앵커 안정성 · RisuBard 마크다운 복구 · 암시적 캐시 경과 시간 전환 (`v0.9.0`)**:
    - **대시보드 `[내 AI로 바로 분석]`**: 별도 API 키 입력·저장이나 추가 권한 팝업 없이, 버튼 클릭 시 본인 RisuAI의 `보조 모델` 또는 `메인 모델`(`Risuai.runLLMModel`)로 1회 수동 진단 분석을 실행합니다. 전송 시 대화 본문·키·플러그인 스니펫을 강제 제외하며, 추론 모델 사고 과정 접기/펼치기와 `[ANCHAN_SELF_DIAG_V1]` 자기 오염 0% 격리를 기본 적용합니다(자동 호출 0회, 미지원 환경은 기존 `[클립보드 복사]` 폴백).
    - **코어 캐시 보정 안정성 및 RisuBard v1.0.2 실전 복구**: 사라진 단발 `turn` 앵커 2턴 유령 퇴출, `staticAnchorLedger` Keep-Front 보존, Warm 세션 신규 `turn` 앵커 2턴 안정성 게이트(32개 후보 기아 방지 포함), M4 절삭 탈락 `turn` 앵커 0턴 지연 재앵커링(`pre` 불변)을 적용했습니다. 또한 실전 RisuBard v1.0.2의 `##`/`###` 마크다운 소제목·`[Story time:]`·`[Change ledger:]`·`[[위키링크]]` 포함 대형 BardWiki가 중간 절단되던 버그를 해결하고, `(this reply only)` · `(this turn only)` · 소형 `message #N` 1회성 턴 지시의 정적 앵커 1차 오염을 차단했습니다.
    - **암시적 캐시 경과 시간 전환 · 외부 원인 직설 처방 배너 3종 · 단위 병기 · OpenRouter 실청구**: 변동이 심한 Gemini·기본 OpenAI 암시적 캐시의 5분 추정 카운트다운과 헛알람을 제거하고 100% 사실인 경과 시간(`경과 Xm Ys`)만 표시합니다(Anthropic `5m`/`1h`·OpenAI Explicit `1h`/`24h`·수동 `5m`/`1h` 타이머는 유지). 호스트 앞단 슬라이딩·후행 플러그인 순서 드리프트 고착·보정 후 꼬리 `2,049 tok` 초과 주범을 짚어 주는 직설 처방 배너 3종, `프리픽스 X% (문자) · ~Z% (토큰)` vs `실측 Y% (토큰)` 단위 병기, OpenRouter `usage.cost` 실청구 금액(`실청구`) 반영까지 함께 적용했습니다.
- **선택 기능(기본 OFF) Gemini 암시적 캐싱 보조 (`beforeRequest`)**:
  - 동적 로어북 턴-앵커 승격(M1), Depth·장기기억 꼬리 재배치 및 대형 LTM 스마트 프리픽스+델타 분할(M2), 시스템 선두 미세변동 동결(M3, 실험), 올인원 청크 단위 슬라이딩 윈도우(M4 · `15~30%` · 자동 감지 및 수동 상한 `8,000~2,000,000 tok` · `assistant` 고아 정렬 · `cachePoint` 승계 · LTM 요약 컷 이중 절삭 자동 회피).
  - M1/M2 정적 꼬리·Depth 카드 1회 앞단 고정 앵커링으로 Gemini 4 `2,049` 토큰 데드존 자동 억제.
  - 선택형 체크포인트 #1 안전망(기본 OFF): `#2 user #1` 대형 정적 설정 블록을 `systemInstruction`으로 승격(변동 감지 시 자동 롤백).
  - Gemini 4 `2,049` 토큰 데드존 초과 자동 진단·대시보드 경보·AI 상담 로그 출력.
  - 순정 `HypaV3`/`HypaV2`/`SupaMemory`, `HypaPlus`, `JevArchive`, `Librarian`, `Archive Center 2`, `RisuBard (BardWiki)`, 사용자 커스텀 규칙 및 미등록 LTM 자동 감지 지원.
  - 4계층 `beforeRequest` 맨 뒤 실행 순서 안정화 및 `fetchLogs` 폐루프 드리프트 감지.
  - **RisuBard + BardWiki 권장 세팅**: RisuBard 쪽은 `캐싱 친화적 구조 ON` · `항상 활성화 로어 채팅 앞 배치 ON` · `대화 뒤쪽 시스템 제자리 유지 ON`, 안쨩 쪽은 `LTM 전략: auto (권장)` · **`청크 윈도우(M4) OFF`**를 권장합니다(`LTM: tail`은 대형 위키가 2,049 데드존을 넘어 체크포인트 #2가 꺼지므로 비권장).
  - **청크 윈도우(M4) 권장 세팅**: 자체 자동 커팅이 있는 하이파 계열(`HypaV3`·`HypaPlus`·`SupaMemory`) 및 `RisuBard`는 `OFF` 또는 수동 상한 `0 (자동)` 고정, 자체 커팅이 없는 외부 LTM(`AC2`·`JevArchive`·`Librarian` 등)이나 LTM 미사용 환경은 수동 상한(예: `100000`) + `20~30%` 절삭을 권장합니다. 별도 컨텍스트 커터 모듈과 병용할 경우 `OFF`가 깔끔하며, 켜 두어도 외부 대량 컷 이중 절삭을 자동 회피합니다.
- **AI 상담용 로그 Export 및 턴별 보정 실행 이력**: API 키·사설 호스트·일반 대화 본문을 자동 마스킹해 진단 보고서를 생성하며, 채팅방별 최근 보정 실행 이력(세션 메모리 최대 10건 · 리포트 최근 5건 자동 포함)과 `[캐시 보정]` 탭 접이식 이력 뷰를 제공합니다.

### 사용 전 참고할 환경 조건 및 트레이드오프

- **프롬프트 캐싱 공통 전제 조건**: 단일 API 키·단일 프로젝트 기준, Gemini 4 암시적 캐시 유지 시간은 서버 부하·라우팅에 따라 변동되며, `2,049` 토큰 데드존 구조상 `15,000 tok` 이상 중장문 구간에서 80~96%대 절감 효과가 나타납니다.
- **GitHub Copilot 경유 · 우회 프록시 주의**: GitHub Copilot을 통해 Gemini를 서빙받는 환경은 번역 계층·샤딩 구조 때문에 암시적 캐시 적중이 보장되지 않습니다. 또한 래퍼·스트리밍 응답에서 `cached_tokens` 필드가 생략되거나 `0`으로 반환되는 경우가 많아, 실제 첫 토큰 응답 속도(TTFT)가 빨라졌더라도 안쨩 대시보드에는 `0%`로 표기될 수 있습니다. 구독 과금 구조상 토큰 비용 절감보다는 TTFT·TPM 완화 목적에 가깝습니다.
- **멀티키 라운드로빈 프록시 및 서버 변동성**: 여러 API 키·프로젝트를 턴마다 순환하는 프록시는 캐시가 계정·프로젝트 단위로 격리되어 적중이 어렵습니다. Vertex AI `global` 엔드포인트에서도 간헐적 샤드 분산으로 단발 `0%`가 발생할 수 있습니다.
- **타 프로바이더·프록시 자동 캐싱 기능 중복 OFF**: 사용 중인 다른 프로바이더나 프록시 플러그인에 내장된 '자동 캐싱 보조' 기능이 켜져 있으면 프롬프트가 이중 재배치되어 오히려 캐시가 깨질 수 있으므로 한쪽만 활성화하세요.
- **동적 꼬리 `role: 'user'` 배치 트레이드오프**: 동적 LTM·Depth 블록은 Gemini `systemInstruction` 호이스팅을 막기 위해 마지막 `role: 'user'` 꼬리로 배치됩니다. 카드·프롬프트 원작자 배치 대비 미세한 뉘앙스 변화나 유저 발화 경계 혼동·래퍼 에코가 발생할 수 있습니다.
- **`LTM 전략` 선택**: 기본값 `auto`는 기준선 앞부분을 고정하고 신규 항목만 꼬리로 보냅니다. 기존 항목을 제자리에서 덮어쓰는 LTM 플러그인을 쓰는 경우 `tail` 전략이 더 안정적입니다.
- **웹리스 · Node 로컬리스 `Streamed Fetch` 및 Tauri `pipeFetchLog` 주의**: 공식 RisuAI의 Node 로컬리스·웹리스에서 서드파티 프로바이더가 `nativeFetch`로 요청하면 본체 제약상 스트리밍 설정을 꺼도 응답 본문이 기록되지 않고 `Streamed Fetch`로 고정됩니다. 이 환경에서는 자동으로 `프리픽스 감시 모드`가 활성화되어 프리픽스 파손 추적과 캐시 보정이 정상 작동하며, 서버 실측 `cached_tokens` 수치 확인이 필요하면 **PocketRisu** 또는 **RisuAI 내장 프로바이더 비스트리밍 경로**를 사용해 주세요. Tauri 데스크톱 앱의 `pipeFetchLog` 인덱스 밀림은 `v0.7.10`부터 5중 안전 가드를 통과한 고아 응답에 한해 자동 회수(`밀림 복구`)합니다.
- **공식 RisuAI `getFetchLogs` 비표준 URL 버그 주의**: 이름에 대괄호나 공백이 들어간 플러그인 프로바이더 호출이 로그에 남으면 공식 RisuAI 본체의 `new URL(log.url)` 예외로 조회가 막힐 수 있습니다(페이지 1회 새로고침 또는 자체 프리셋으로 우회 가능, PocketRisu `v1.18.0+` 정상 동작).
- **보정 범위 외 영역**: `bodyIntercepter` 단계에서 프롬프트를 변형하는 플러그인이나 매 턴 PDF 파일을 교체 첨부하는 PDF 변환·`ac2-pdf` 모드는 `beforeRequest` 이후 단계이므로 구조상 캐시 보정 범위 밖입니다(PDF 변환 사용 시 `[캐시 보정]`은 OFF로 두고 순수 캐시 감시 모드로 사용해 주세요).

---

## 로컬 회귀 테스트

Node.js v20+ 환경에서 외부 의존성 없이 바로 검증할 수 있습니다 (`266/266 PASS`).

```bash
node --check anchan-cache-guard.js && node anchan-cache-guard.test.mjs
```

---

## 라이선스 및 이용 약관 (`All Rights Reserved`)

Copyright (c) 2026 BBsouS. All Rights Reserved. (상세 전문: [`LICENSE`](./LICENSE))

- **허용 범위**: 아카라이브 AI 채팅 채널(`https://arca.live/b/characterai`) 이용자의 **개인적·비상업적 사용 및 개인 수정**만 허용합니다.
- **절대 금지**: 저작권자의 사전 서면 동의 없는 **AI 채팅 채널 외 사용·외부 무단 재배포** 및 **일체의 상업적 이용**(유료 판매·유료 구독 번들·상용 서비스/프록시 편입 등)을 절대 금합니다. 본 약관은 라이선스 전환 커밋 시점 및 이후 코드부터 적용됩니다.
