# MA RisuAI Plugins

RisuAI 및 PocketRisu Plugin API v3.0 전용 단일 파일·오프라인 우선 플러그인 모음입니다.

## 수록 플러그인

| 파일 | 이름 | 버전 | 설명 |
| :--- | :--- | :--- | :--- |
| `anchan-cache-guard.js` | 캐시 감시관 안쨩 (An-chan Cache Guard) | `v0.8.0` | 오프라인 KV 캐시 감시관 + 하이브리드 CBS 로어북 매처(`1C` 안전 청크 평가·`1B` 정적 AST 폴백·RisuAI 176개 태그 정규화) + 데드존 인식 상시 동적 CBS 2-트랙 보호(`TAIL_STRIPPED`/`DELTA_FROZEN`·중립 사실형 스냅샷 델타·25턴/25% 자동 리베이스라인) + `@@depth 0` 랜덤 이벤트 즉시 꼬리 이관 + `mutated_cbs` 정밀 진단 + 공식 RisuAI Tauri `pipeFetchLog` 밀림 고아 응답 5중 가드 자동 회수(`밀림 복구`) + 웹·Node 로컬리스 `nativeFetch` `프리픽스 감시 모드` UX + 화이트리스트 2중 메인 채팅 판별 + PocketRisu 2MB 로그 절단 2단계 자동 복구 + Gemini 암시적 캐싱 보정(전체 해시·LTM 중첩/경계 보호·2,049 데드존 억제·정적 앵커 승격·체크포인트 #1 안전망·Step 0 저장소 보호·외부 LTM 이중 절삭 회피) + 프라이버시 전 경로 마스킹 및 범용 장기기억(LTM) 호환 엔진 |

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
- **옵트인 Gemini 암시적 캐싱 보조 (`beforeRequest`)**:
  - 동적 로어북 턴-앵커 승격(M1), Depth·장기기억 꼬리 재배치 및 대형 LTM 스마트 프리픽스+델타 분할(M2), 시스템 선두 미세변동 동결(M3, 실험), 올인원 청크 단위 슬라이딩 윈도우(M4 · `15~30%` · 자동 감지 및 수동 상한 `8,000~2,000,000 tok` · `assistant` 고아 정렬 · `cachePoint` 승계 · LTM 요약 컷 이중 절삭 자동 회피).
  - M1/M2 정적 꼬리·Depth 카드 1회 앞단 고정 앵커링으로 Gemini 4 `2,049` 토큰 데드존 자동 억제.
  - 선택형 체크포인트 #1 안전망(기본 OFF): `#2 user #1` 대형 정적 설정 블록을 `systemInstruction`으로 승격(변동 감지 시 자동 롤백).
  - Gemini 4 `2,049` 토큰 데드존 초과 자동 진단·대시보드 경보·AI 상담 로그 출력.
  - 순정 `HypaV3`/`HypaV2`/`SupaMemory`, `HypaPlus`, `JevArchive`, `Librarian`, `Archive Center 2`, 사용자 커스텀 규칙 및 미등록 LTM 자동 감지 지원.
  - 4계층 `beforeRequest` 맨 뒤 실행 순서 안정화 및 `fetchLogs` 폐루프 드리프트 감지.
  - **청크 윈도우(M4) 권장 세팅**: 자체 자동 커팅이 있는 하이파 계열(`HypaV3`·`HypaPlus`·`SupaMemory`)은 `OFF` 또는 수동 상한 `0 (자동)` 고정, 자체 커팅이 없는 외부 LTM(`AC2`·`JevArchive`·`Librarian` 등)이나 LTM 미사용 환경은 수동 상한(예: `100000`) + `20~30%` 절삭을 권장합니다. 별도 컨텍스트 커터 모듈과 병용할 경우 `OFF`가 깔끔하며, 켜 두어도 `v0.7.7`부터 외부 대량 컷 이중 절삭을 자동 회피합니다.
- **AI 상담용 로그 Export 및 턴별 보정 실행 이력**: API 키·사설 호스트·일반 대화 본문을 자동 마스킹해 진단 보고서를 생성하며, 채팅방별 최근 보정 실행 이력(세션 메모리 최대 10건 · 리포트 최근 5건 자동 포함)과 `[캐시 보정]` 탭 접이식 이력 뷰를 제공합니다.

### 사용 전 참고할 환경 조건 및 트레이드오프

- **프롬프트 캐싱 공통 전제 조건**: 단일 API 키·단일 프로젝트 기준, Gemini 4 암시적 캐시는 약 3~5분 TTL 내에 이어서 전송해야 유지되며, `2,049` 토큰 데드존 구조상 `15,000 tok` 이상 중장문 구간에서 80~96%대 절감 효과가 나타납니다.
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

Node.js v20+ 환경에서 외부 의존성 없이 바로 검증할 수 있습니다 (`224/224 PASS`).

```bash
node --check anchan-cache-guard.js && node anchan-cache-guard.test.mjs
```
