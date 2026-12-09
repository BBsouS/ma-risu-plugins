//@name anchan_cache_guard
//@display-name 캐시 감시관 안쨩 (An-chan Cache Guard)
//@api 3.0
//@version 0.8.3
//@update-url https://raw.githubusercontent.com/BBsouS/ma-risu-plugins/main/anchan-cache-guard.js
//@link https://github.com/BBsouS/ma-risu-plugins GitHub
//@arg show_floating string 플로팅 안쨩 머리 위젯 표시 (on / off, 기본 on)
//@arg alert_bubble string 경보 발생 시 말풍선 자동 표시 (on / off, 기본 on)
//@arg cache_warn_pct int 실측 캐시 적중률 경보 임계치 % (기본 30)
//@arg cache_warn_streak int 실측 저적중 연속 턴 경보 횟수 (기본 3)
//@arg prefix_warn_pct int 프리픽스 일치율 경보 임계치 % (기본 70)
//@arg chibi_tone string 안쨩 혀짧은 말투 사용 (on / off, 기본 on)
//@arg ttl_mode string 캐시 타이머 표시 및 주기 (auto / 5m / 1h / off, 기본 auto)
//@arg monitor_scope string 감시 범위 (all / main_only, 기본 all)
//@arg ttl_alarm string 캐시 만료 임박 알람 (on / off / 45s / 60s / 90s, 기본 on)

/**
 * 캐시 감시관 안쨩 (An-chan Cache Guard) v0.8.3
 *
 * Copyright (c) 2026 BBsouS. All Rights Reserved.
 * [이용 약관] 아카라이브 AI 채팅 채널(https://arca.live/b/characterai) 이용자의 개인적·비상업적 사용 및 개인 수정만 허용합니다.
 * 아카라이브 AI 채팅 채널 외 사용·외부 무단 재배포 및 일체의 상업적 이용(유료 판매·유료 서비스 편입 포함)을 절대 금합니다.
 *
 * - RisuAI Plugin API v3.0 전용 단일 파일 플러그인
 * - 외부 네트워크 통신 0회 (fetch / nativeFetch / risuFetch 일절 미사용, 100% 로컬 오프라인 분석)
 * - 최소 권한 설계:
 *   1) fetchLogs (1회): RisuAI 본체가 API 키·헤더·쿼리를 제거한 요청/응답 로그만 열람
 *   2) mainDom (선택, 1회): 플로팅 안쨩 머리 위젯을 켠 경우에만 메인 화면에 위젯 마운트
 *   3) replacer (선택, 기본 OFF): [캐시 보정] 탭에서 Gemini 암시적 캐싱 보조를 켠 경우에만
 *      beforeRequest 훅을 동적 등록 (OFF 상태에서는 replacer 권한 미요청 · 요청 무변조)
 * - 주요 기능:
 *   - 메인 채팅 vs 플러그인(장기기억·분석기·번역 등) 독립 레인 분리 감시 및 병렬 렌즈 프로파일링
 *   - 서버 실측 KV 캐시 적중률 감시 (Gemini / Anthropic / OpenAI / DeepSeek / OpenRouter JSON & SSE)
 *   - 요청 본문 프리픽스 Diff · 인라인 형광펜 강조 · 세그먼트 맵 시각화 · 범인 로어북 자동 특정
 *   - Anthropic cache_control 브레이크포인트 인식 · 웜업/반복쓰기 분리 · 5분/1시간 TTL 카운트다운
 *   - [NEW v0.6.0] 범용 장기기억(LTM) 호환 엔진 & 실행 순서(우선순위) 자동 안정화:
 *     순정 HypaV3/V2/Supa · HypaPlus · JevArchive · Librarian(LIBRA/Flashback/HAYAKU/GRADIA) · AC2 ·
 *     사용자 커스텀 태그/마커 + 미등록 LTM 자동 감지 · 대형 LTM 스마트 프리픽스+델타 분할 ·
 *     beforeRequest 맨 뒤 자동 재배치 & fetchLogs 역전 폐루프 감지
 *   - 모델 단가 기반 세션 캐시 절감액($) 계산 · 챈 질문글용 안전 진단서 · AI 상담용 로그 Export(.md/복사)
 */

(function () {
  'use strict';

  const PLUGIN_ID = 'anchan_cache_guard';
  const PLUGIN_VERSION = '0.8.3';
  const STORAGE_KEY_DEVICE = 'anchan_cache_guard_device_v3';
  const STORAGE_KEY_ASSIST = 'anchan_cache_guard_assist_v1';
  const LUCHAN_LEASE_KEY_PREFIX = 'luchan_gcm_tab_lease_v1::';
  const LUCHAN_LEASE_TTL_MS = 15000; // Lu-chan 12,000ms lease + 3,000ms grace
  const MAX_ASSIST_CHATS = 12;
  const MAX_ASSIST_TELEMETRY_HISTORY = 10;
  const MAX_LORE_ANCHORS = 200;
  const MAX_STATIC_ANCHORS = 40;
  const GEMINI4_DEADZONE_TOKENS = 2049;
  const GEMINI4_TAIL_SAFE_BUDGET_TOKENS = 1400;
  const STATIC_PROMOTE_TO_SYS_MIN_TOKENS = 1500;
  const ALWAYS_TAIL_STRIP_MAX_TOKENS = 600;
  const ALWAYS_DELTA_MAX_DIFF_PCT = 25;
  const ALWAYS_DELTA_MAX_TOKENS = 450;
  const ALWAYS_DELTA_MAX_CHANGES = 16;
  const ALWAYS_DELTA_MAX_TURNS = 25;
  const MAX_ALWAYS_TRACKER_SLOTS = 32;
  const MAX_FROZEN_ALWAYS_SLOTS = 2;
  const MAX_FROZEN_ALWAYS_SLOT_BYTES = 16000;
  const MAX_FROZEN_ALWAYS_TOTAL_BYTES = 24000;
  const MAX_RAM_ALWAYS_LORE_CHATS = 4;
  const MAX_RAM_ALWAYS_LORE_CHAT_BYTES = 64000;
  const CBS_EVAL_CHUNK_MAX_ITEMS = 6;
  const CBS_EVAL_CHUNK_MAX_CHARS = 20000;
  const MAX_ASSIST_ROOM_OVERRIDES = 30;
  const MAX_ASSIST_STORAGE_BYTES = 512000;
  const FALLBACK_ASSIST_STORAGE_BYTES = 60000;
  const MAX_CUSTOM_LTM_RULES = 20;
  const MAX_LTM_FROZEN_SLOTS = 6;
  const MAX_LTM_FROZEN_SLOT_BYTES = 96000;
  const MAX_LTM_FROZEN_ROOM_BYTES = 128000;
  const MAX_PRIORITY_PROMOTIONS_PER_SESSION = 12;
  const PRIORITY_PROMOTE_COOLDOWN_MS = 8000;
  const MAX_HISTORY_ITEMS = 30;
  const MAX_UNION_HISTORY = 120;
  const MAX_PLUGIN_LANES = 16;
  const MAX_PLUGIN_LANE_HISTORY = 24;
  const MAX_PLUGIN_CHATS_LRU = 3;
  const MAX_IGNORED_AUX_HISTORY = 24;
  const MAX_SEEN_SLOT_IDS = 250;
  const MAX_LANE_OVERRIDES = 30;
  const MAX_CHATS_LRU = 5;
  const MAX_LANES_PER_CHAT = 4;
  const MAX_FAST_CACHE = 120;
  const FIXED_BUTTON_ID = 'anchan_cache_guard_chat_btn';
  const FIXED_SETTING_ID = 'anchan_cache_guard_setting_btn';
  const TTL_ALARM_MIN_TOKENS = 15000;
  const MAX_TTL_ALARM_ENTRY_IDS = 32;

  // 인라인 안쨩 치비 머리 4종 WebP (오프라인 전용, 외부 요청 없음)
  const ANCHAN_HEADS = {
    idle: 'data:image/webp;base64,UklGRvAMAABXRUJQVlA4WAoAAAAQAAAATwAATwAAQUxQSLACAAABoMRqm2Fhqu77Y2zb9tq2bdu2bXNl27ZnZ9ueubnpVL58efMMu7uqRsuImIDwP3g1y1aXP/HF2/efteEs1d/CPK8i/lS8MkFZ1ZTzTBjGjYjRXO4WR2wbwhL7bDhbVcREO74N3654NsZfy5urThHivfUH2VVbGXITEq0FFqOJ9+bKbMKHsehC0ehgBuDRWS2r8R8QRVpvWDSn4xmRPHJ2Tvfj6Zxnx004Jotq6SN2bVA6xGc2XDWDwU04mUoyDk5W308To/LA5SN2TXUUDVmrYaE0cxHJXLw7SPIwnhuRVVLMjZG9c2uK7YglXJ9iFlzZRdZNMaWTn/PSJP2ti0T+EnP0NT0uSjSerno6gkiZkZn6qd9GxWzbz6SoFOf6fmbBKOb5fqbHy7m+n/pVVEhkj37CZsRCnFfrXqpX8EIw5utlEYxyTurlWrwY8cWgh2lwyjXm7GF/rKDIzt0Gn6GCnIe7LYxRsNBEnc4uC2OhLuOGqKjITl0WJ1K0c1OXY7GyxEd1u/pNVJiYvN0UqDAi87dbikhxa7TboTzj4HaXYaU5N7V7Gi/vqXYNUmHi53b8LbYzhrejv5MX+WTz4rzdBby0eFGSeLHdOrw0+TeoIIwr203Le4Nr8XKGT4hN24W7GKxGLEU8sjvM1mFmZhqPVIix9W68WncIW20TLsQKEdNcxmqhcxWmQSrCOG4cd1XdQgi7Y/kJORPO/fP40OvkSLlJNKwT6jr0fD+ekQB3G3FGSLgBMR85GM9fwPV1iklQNqYfG2M4x2PnViHpEVgm4s3NGt6dKkwcEk8cpSzE/RMexvFjQ4arMcrCWSjMPk3I83RGyuKxkG11BjED8f2YbEJYGVMGn9UZhVVplMo4LmR9EI2SnZFX2BtPhDNLXmG5b1CqGzILp2NpMPbL7H9UVlA4IBoKAACwKwCdASpQAFAAPjEUiEMiIQs1mu4QAYJZQDFC5NNvKGuDeGjx24vRTtyudp9LG8kegB0zf+qwRb+Mfg1+qvj5/Xfxu/ar1d/Efi/6b+QP5I+8HUBZmvpr9y/Kj8qve//OcAR+Rfxj+2/lt/X/249mHaT9A/kv+i/LXya/6L0R+p3+Q/G74Pfxn+//lR/af/p7gHhQd8ewF/Of5R/oP8N+3f+R+lP8x/6n7Af93/Ue1b8t/rH+g9w3+W/xj/O/rv/1P8F/+/+l90Xrk/ZL2Xv1kbMq+wmFb67q26QnBgaztBRtBKNoIczB7OBEWehFD3nvmAU9X1r4cudmJqr9UVowfvy1aKg3kwgvvlsEPwgociZLaTQyw/i8j1BQTBXuWXKrfDIUnF5R/UtJAquBzyf9TcSFsxq3KwzoN3ZrRVuNwErX9pGSAEZhdDqGy1+wfrl/pWiamHzxJ+54iNv9NDDUSQvxdLdAAP7/VB/x/wD//uwDtitjYMSd/hNJ6EQqWhNNNnPkHv6wqs303ZCTmntIEGO639ZQDtGSpxvSwrj1o4r7ZNTVS9S8TXmnVzGKn20h9pd8/9mMUBEbbeIDGv5wl8NxVQ1anOfo7rPfylR4GxX049pk3//DwM84VReHXRt2IuY7y0hXT82cWTzIJ2qzrtHaAH7A04QJGFgrIaB412YAoJ+wPkwTWuK1ekic4aK4AM8H6UgVK1T9ypTh8mU36aOoarztLC9GkYdhuSS/RsZmzjnzfY4zOIncVpqdcfZgD+3hm5tM+/49e7Mt8UpiJMGL2fBOhk4FQJ1eNmzgesDOasRdXHbLguJMHID0+A77Qsx5XiBDh/8SnBpxS7cOmRs5zqdymUtpubm/twLZHkfr2gtDu1z0rd0RdG5D8GlLrqptZAMU1mtG489jEGPfDLimLnJXMeVT5AAziU5oZ3U9KoiUY76C9H8yaxtv9ickkFxveeFLbb2n1p/g+oBjt3U+W4yH8c1rdp01aFD88bIndTUBmrkNMhgXugHtCSGG28hAFGZBAgeHc6aDnqEebEkw8o2xL+ktj5eHUbsXO+Xz6BnaXqNhxpOQI7LaoysnapaRWLUKN5jbPhI/FRGcPqDYbT0lGVP/0HsstPfuPNycu6aiIC75Kg3CmhLJyJQxlWgyWKjgS7DqMsVfuCbl5/v4rgH2+Z8QJDz+aQYgrHD+OMxxqVh+jlYGQBXPXMcDybPTEkf8b5Gl5yeGhGRKKLkg6t3VtyT8527O3H+X7XVSSVCoBdvY/fNplQ1rBbHrqTNeV/ehp5MnnM7AGQrWjdbCn9v1iAPGbJSb7haQrMHBzFSTxO6t1OM97Ehx3aqtU7xTQT1PsvoO0nurVfk9yPzjguV/dBTVuPcGGWTRW8PNf/LgFLQUDRrhu43Rv6bIKY4e0HUFsNqKOdhZ8/nqu9wgPeFluYCekPzgF8Vc04WxvZn6vMaW0EKwgMltT3k3wDUIw49l8w+L6J6+eePr728g8nx9LZu2wlSkMZuMqCPfuNe7pZjeMVIsBVgemWgmtwgO25F75OSa6cSikJ88jyyR/+vrGDWVwClu36LrRj6bKKc26z3r1DfEssEbpb4ZbPKlZVVClZYtULYId8pyhtcCfS+/UEI4qyx/s/bi5FJiR3tZulO5E1sUp+9WxOP95t3KVl2aNPrNVyR3DSv3+adRDD4aj/6YrW1ia2M7SmbpR6n3BjlpEtL/R1nFm9YShoFJHVlpJo146b3k8rVYtJlckvM+4nx6REj1rxfX62wAlYfmvlPdTGnlhD1A5rPljWY4Qy8ghDu/KnXgRrBnqDADol+awAm5hpZ4EgR0qhQlzpD8JYUTdBIaFg1MzGJfEp4DsgNYfKzzliuMi+vo6FO/AtxB3kcRmMdp/Mt7KDx4z6bpamnZGc341/ihDBphIDuQtyleRd9GeTGO2h6Oz6+K9RZjfUz+UuiUWPrHvfYcBYjd/7Eta7c3Sl6wOUSNXOrwwKnRkEivgAdyswQMTq/zWQ1UZ6IIG07iSUNoLKEyCOne/SgL7Mo6g6Mk2+Ll5X58oUCkp9q8BBdQDsEBuQxbtGtmsE7OQ+nI0b7uxg4GyKOm3dXH2FeMmKpFF3XFn2xPXTJDt9kt6LMOQw9H41SxSbLuVq/UmqrYchqIc+SUSiKBCC2Eq/nDf9En0qi3ZRnHKOzi5BQLyUEjUHyL6LgH2Gx2QwjOaY10n+Pkvbl8eusw6Ki1sKe4+loE/2LgsL+XOkLgMnnPgYy3B/KmcVyrZShrg4onjN//5QgJx2VNaDJm4Xkyo/kG3Q0/ou2Md0QxI37/AjFSdcsxxD2VWdvcC/E45pUVaz+vQS0G5WkhHCgdqeeceOuR6P18u/Dzc2PYzoi2EXvkOTFZ1Abms/8M9OCDloHxku2xCiQVZ0BmJ/awz/rAfklfpH0io9i/fx+DhXnB7bbmC04L6sT59mNizFDjsXR1Qt0W6wjBEL7joppWSA5eDeSi/KSC0kcXtVkv9SlUsWPD9DjCfIQgxS0MDEoUIBB0wWa3kU75L9DyVe3Aa2WOJ8fB8pUo58qU9aPsVslFNgb2/kpaJZlcvZraxXxJ/rtubD26GmpzzVDcfL1/5AO8kQU4Err7iIqoIa57pYQXrKuNFpOPwLF05Q4lOw72F7a6jPc5vb4n/HUo80CMstE/CUKHsoLR/tnameXEXCS58kf0J31P+6uW43ycp44ohOJIQz5S4WGe4re26PW1Ve47cBXL5qgR2yAes/k9RMlmq7dyz5zp5Jg730he/v0boWnwYbxm4LZv//TwHoNMsU+pFid/cGOxnnEUvCL3+s0l6LwyBYlkTLTnb9gNP4nFskRtpwX/ctvC7SEoZsNAQmGp2U0L3MMPF63y82D8LOnf3K8QyTgo8VdiYla9K2t7jxGijcqVqAYL5MZoyMNqur4kAkPm2O977QmEYV7/hMl251bvRKbAVo6RvfPYsQz0tONNotTqOGGgyc3ePz74Aw1QanXB3GtGxn3fUosvWVfLMOpi3S548LOmlTDtCb6+jrgmzjN2RpHaFFVKbF2Amw6KXcO5IZNa/sSEa4/VsIZZfWMkJaVGSiW0+Ot1SUEWJAZO5nW4Grm583vB/8UFdM+xdP3UH//wSFt96cped/o3fw79sGHYCmLy46s8XmyWCbxYLGQyNt+l1PT3sAFefpgbIwTEQSS79TacP83DeKIG06zIZQ2219JjEJBroQUHSb6zxfZBdsKrrIvZZ5LF1HEXYF8ANePNIXQQUQg/IGQRxltvh6TkIA7/u/6fQqzcDTD9KU197cVQiko2kQzIV78PEVeESwm25v1XYA7tL7wHUl/4EUhRL+ZwmKV8pzxCu1BS3aqT60EDoX+rXGg6YIxZz/2udd8wlIN2Ew6c0ql2NWzqj1Q8rXEdUkP+ud/8e/wB//zc5B8EjN88DWg5ooUAAAA=',
    angry: 'data:image/webp;base64,UklGRjANAABXRUJQVlA4WAoAAAAQAAAATwAATwAAQUxQSLkCAAABoMXYtmnbmmvtZ9u2bdu2bdu2bdu2bdu23ztYmZkZ6WmPC2M+fUbEBIT/wYvxNjr/oU8+uPvktSYo/hameBXxp+LpYfIqRpty2DB0RYrJJEtxgPVDmGPHtScushhus7fh28VOIIq/lFWXHCnEB6v23BUbJWRJSNQWpBiTeG8yZ8PeS4omFBMNUgKwaCzrapiPiKJbq5jR02EM0HnkZE93Y90ZTw413BAuigUO2KJC3SE+S31LOehdheFUkrFHZ+VtVDHKByar2KarfahwrYrpu5mMiHPxXq+L4j7MG5Flu5ichHvjxi42JuZwZRcTYHIXWamL0Qx/xnMjtrcqEv4lJm1rbEzkmHi0aGl/InlGxmunfBdls1E7I6FcjMvbmZBENk+2MxaWz+XtlK+jTCLbtBM2JGZivFq2Ur6AZUJiqlZmJJHPUa1chmUjvhqihTEx8k1M2sKupIwimzXrfYYyMu5sNh2JjIWGa3RMXkRmaDLk9yizzZvMTCRr45omB5HyEp/06pVvo8zEyPVGxTIjMk29OYhkt1y9TfNL7FHvbFJuxpX1HsXye6heBcpMfFOPv8V6kb470N/Jk3y0TnZVvdN4cmYsI0k8Xm9FnhnlG5QRiXPqjcl7vcuxfPruE2vWC7fQW46Yi7hve5iowQSMNzRSJokNt+WlskHYdKNwBikTY8yzWTo0LsIYKI/EYUNzS9EshLAzyZ+QMezk1dCh1VExeZOoWCmUvdDyfZgjAWap4vjQ4RpEPzJIPH0yV5ZdjIDcJP0cE32TPnRqETrdl+REvL5BxbujheFDx8NHyYW4c9h9OGTI4HA5BlwkZgwTjxF8HsuAHBgPBLfFsUQH4tsh3ISwFCYHfUM6CsuTOsM4qXQUdsY6Q7w5T+FnKqTOSMbjo3kZCYRDq/h+GCfLUeFzgEWd/M8KAFZQOCBQCgAA0CsAnQEqUABQAD4xFohDIiEhFSoFaCADBLKAYznq5m5OXOPfJ7O5OGo26/OsaaF6AHTF4AB/JfxA78/61+Mf7getf4V8k/TfyE/rf/i/x++p/0vkg+nH2P8oPy89yv9d4A8Av0b/bvyx/sn7i+y3/JdoUAP88/l/+c/Kn8u/WS/uuYA/kv8Y/vH5T/3j/6/Q3828Frtz2Bf6B/Jv8X+YH+A+l/82/43+x/LH2ifln9V/0f+D/If7Df5Z/Gv8j/iv7z/0v8D//P/B9w3rm9ET9VWhPL7Un153rin4ajNOyGfw7b0tMHXpRqHCD2fpb7incaBsXfbcAFZeX1HrmdTYlKvrhwxgu+06X46WyT8vNlMYvBwS67AQbSdOezBHDf2zF/IlNojSssl5KtFTWPY3cD2dHmJtlbkeeh3+CRn5BcpP9LNhTUjNrEDdwFccAg4XYDqbYu5tVqOmfRjm+q/XoTneA/FXuAAA/v9UH/H/AP/+7AVFbo2IHgZybdRDa/5aU64pF6f88lJfsu1ue77W3F27FYNoqtjnJ1eWcmMHURP/VU0Cpx7Xl/5q569sNXHrgyqGVXzR3n/5TpYfv2sxgAXx1ewAkYAvSIjORjBPgPRJlt3OheRA7N1aCzn1voS54ARw154sI+1BovwP3IcgsuYl4B6utuXp5NUTcNDmQ6qbpOi1RKrH6uYBkwsDp7iJpMHmmPN2p6Io2+NYKjFLIagZn1SEj44GZ0qMvmyme8z/BDB3IRcCU+vS20CsaB9Jb/gEi2m/xhoDGCEO+3AfIXAQliVU5rhcrtreApGr5Z8VzC0e0a12VuBPrTay7953xqk2pAt7UP9NlwW6PQirIRxeBTBmNqzN5B/OM0cghsc5OrjUxwrz2nLXQXFEcMH+O1HOyh0s0x1vdfTA5pJ2koNojVfNyKEPaR9f5RWs/bsUAeKKU//ikcBABo0ZOVXkocWCxnEJvR2/OjIl37KS58mLcjO5/9CwLKzwk+cs/yDjkShkvwPnzJy3KRahMp/XphbKiV7AAFhs9ThLKNPXOTtA0es0LM2uGFMpDyjVxxkwIyJrldkh/ziXZ16vbEUc8IVsXbr8GstnecrXDr+gSYfTNB2fsiyAm5w3X5A1prudyJ295mXYBeHlwSfA85gwGbpZK/EpOEMFp2hXRWHdiN+39VhxlJuBRKfWYsndOFEHPyb8G+2LQuiEuXH9HFUfoVd5MpvYxY5XtjSMH8oXDoACV41Z+RKm9j5ZjOdGKWIPUqb/zDcu1D/QQkc2AKrL7L7p5IttgVDZWSKEQl2oIm6krZpiHchyC+nulqktWZxj1afcU8bPo2s8q+cu/jCCjFZBTuKMW07U9AR0Fkd9n6+kCQ0gDBW4cV3AIMXFiUZYPjcPDOzIfeLd27Sqpybwahb7r3WjwDnUPsCxwXTFm3klZ+1We42Ak3wurHU454+okdcYImW4hK76eKo483S8dBZqheVkmnPwhYEz32pb3VqWEG0h4nhhSt08hG79PdH6juO6tr7AsWyflx566CnVs4XGb2Uaw5uN4fdd7bPNSyRrX6TeCWerG2ADec4AM9cvv2L0RNnq3HdHEeTn6ywwmqnWRL/1qZBTKmbJaINrDs0FYab3uJ7zH1yOrmVYBe74CNyrnHwSydVWLbiTyC4kcq/k80czBgAJ/Q6nzP1z0xSDeM6u3//uvwybh8+HjDDPIci0yBt02kj/2oRjm9662OyomqseUfFfnw7T+h8LeFTOh+B1h4AQhFnZJ/jAq0p5APzEyr1SxkomDEZJW1dxvnzpev6k5joI9bnqtgI8mGsC0SVCYJ89CBJr4vjZDrZC7SiODKQbV0FP7RvYWDEfo4ypFpw93Bq1/fUKgmS4JPvZeHcRa6f4krg9XB5qx1E+9Mnv/ZeTFQyr9tXUNjvkCfZdp+ta9B2JaTpvolo4VNRZBjt2Mx0BvI78NZYwxke3CLFR97NNJDrK8dSwYumljD4+Qs1s+lxaTnKcPeQPskVmQJl2X4hB762aeQa9tpnAzLF3f8lMhdZWKHh5yDnkbkiVA4iK1u+jIFEIcApe3iusY9//wTQrUN+eC9HIZsR7msfDXoIBadGW3I7pleP8yXWlDIoNL2xm0SA66drKMPXQIQt4oj8eaJwYLz8SsXlMzPxvSYiH5hO36Ftj+zWtouhh3uvuZ2+9OGd5/Oy8HssclITd/sSxWmub+GDvM9SV9NasVJ8VQ6dRMVOEn/2Ailjtvp4c2jcmSADkEGFTL5pcmJ+FiQZmtHl/iVcW/bS0fp6B64xsQrRUmXhyxfb273VBkUpOU4P50PjJsk6uQ/KsXJjfjkKt8QBOSb0E+kIRSsq57bf3IW4l+HVP27COflGJ1aVwI1iBc2Urrr2bNCff+UdFMFe69GgQ/aETctuOuwQy+n+fIE1c4xg8mfKBtrG6D3SGUWEjsIBMH6FKyfRMtIqE6rVP3OSBkXf+V+314o0Sd31EJZ/wcqinlFu5+23yLW+GxKgJLuVnelbwNQHpv+qTAPAPST55JquuE9nLXrnSNKQ5f0/axzhCxH3rHQmEfTcBtutJGYvQOcFbBwhgiKqYdXspRFe5sXDP29gUgaxmp25qF2HyWTV6mHU0FNfgpJa5NE6DlPpu43FHRr50dpfALq5q+rb4oGwQDY9J/037JV0mBSoKvtElG3sZ70DFXdUkaVPP+VAdKeN5guPuvTt8fzoP7rG626P3oKoRhg+8WizTRAlXqe0V3A9qaPB488I6ksDy2b52tsI4xeaNO7Kj8fhTGAI29LSDGM34VR8BRKjXnSv/3/Z0sK0j4Z9/+HW29WB0oB73vBV0xj+16v3wHF6Zpf5drsRVEmeXGVK4VLU5vzS9PK5DuKZE8xfBWFm++C4R7x+OB7CRj5qgZFfIKprn2z+e8ohPm3nd10MJWpo2sdUJ0lmjTjw8uTzkr62ECu6yxV2+36mwYtyHI8Njbw0ioTQFR5SCxbaTOGkS33YNC+cwWM03kPZf9lBubmGRRzg+Mrjp+DZo7v280ypfNRcSWVjNmr/MNJoUCBEE4/NwKjnk7bEplt3U2KXPfBecrQEIMmre3Cw4VX+qxZOqZeqdA74cyHoDR1XXfnz4UF1TQk9vfGOfWIIysDX4D23SOKBpb5YHU1A6q8BT73p6u+XY/7hrtj+xCamEGjX//W+bkDaTUgExf6IJErZMVLdE1m+f6aH4ur0av3KqkxNnraHkXM06/Or5nw0INKSMuei6Jc6ZLUbYuxXZvT8Cw82SLLoFFRuoGG82mv7algcarru7liRJN6FFJS9TuvTpiSWvtEGxWevIPV9km4uPvmVITo5WrBXkeqMAhX1ZeJXtJlA1PQChM8cgHoPQgQWnbZKMWeOp3HDjr8c8lcv4rXvQQm44P34PIbhPnJZV2iNfzBmLQHUgxOBeMmxhfMCfutHum37EzBd59sFO/aJNlPjxNTCTOe4goyGGfBj45/m/00E/j9//4sP/xNP/+j4hqqEyRbzO6xMVxAAA',
    think: 'data:image/webp;base64,UklGRgoNAABXRUJQVlA4WAoAAAAQAAAATwAATwAAQUxQSLYCAAABoAVtmyHJyqo+tm3bV7Zt27Zt27Zt27btc66WFRl//PHFe1hVmXl0GRETEP4Hr6ba4rKnf/z60XM3nKb6W5jtPcSfihfGKKuaYJYxw+gNFs0ltziCzUNYeI+NZqiLGGubD+CX5c4kir+UN1ecIMSX6wyyq7Y0JBMSrQUWo4lPZ8pszMex6ELR6GAG4NFZKasxviSKtN4wT07HMoLkkdNyeghP5zw3+lijZFEtesj2DUqH+N6HrJTB4EacTCU5+yer76WJUXkg+Qh2SnUwDVmrYZ40MxHJXHw+SpIH8NyIrJpiRozsnQdSbEks4dYU0+LKLrJWiolEfs7LY/e3JhL5S8zQ1+S4KNF4purpMCJlRqbqp/4EFbNFP+OhUpzr+pkOo5gX+pkcL+e6fur3UCGRHfsJmxALcd6se6lexQvBmK2XuTDKOaGXK/FixI+j9DARolxjxh52xwqK7Nht8C0qyHmk21wYBQuN1em0sojM3WW0IaiwnbrMT6Ro5+YuR2NliW8H7epPUGFi/HYT4oURmavdIkSKW73dNuUZ+7e7CCvNubndS6i8J9sZqDDxSzv+Fts5wx5Cfycv8/VmxVm7C3hufrwgSbzQbm1enuAXVBDGpe0m59PBdXg5wx4VG7QL9zJYiViKeHQ3mLbDNEw1OlIhxhY782bVIWyzZbgAK8SZ9CJWCp2rMClSEcaxo3NX1S2EsAeWn5Az5sxDRg+9ToCUm0TDGqGuQ8+P4hkJcLeGU0LC9Yn5yMF46UxuqFOMg7JxDYvGsBmfPKcKSQ/BMhGfbx/5dOIwTkg8tklZiEfGOoyjRw0Zrk6ThbFBmHGSkOcpjFAGIo4ecq1OIeYgxs0mhBXkSua8U2UUVqVJJjRpTuFwRigRzm1ZhX3wVBhTZBWW+hklimyeVzgRSyR+HjOv/1EBVlA4IC4KAAAQLACdASpQAFAAPjEUh0MiIQuFG0gQAYJZQDCs8eNvJju7bFDuwt9vdzr/4gdf/1J3oAdL7/qcEl/i3Yx/WvxF85fw34p+l/jx+8n+J90qpxzRfUT7N/Yv2o/Lf3p/yXgDwCPx/+Pf3L8nfy19i3bLU79ALtB/mfzW/o/m4/x35Ae5v0l9gL+Pfxr++/mR/Y///7ingDd4f3L3Bf5//Lv89/gv6x/wP8j9Lf5j/zP9X/d/2q9r/5T/T/9V7hv8q/jH+a/XD/q/3//9/+H7ePXJ6Kv61uUzK+HGCTdiQpMt4iiKxZmtjl259hjNaPFndiVZ2erOsg8JsoeWa4aVTi0/jgl4wQ3OwF0KZB7DX7qIW0N+15taJ6lwTwCuI3Dzfb97DBZYy+9vnXBnoAkS6+bWw5xj5v6lN41xBnPho/Z8hHTOZf9CpKLvKepr/Hxe+0iGZVXfr+AMLufeWi9f76xGnzht4lvakCwAAP7/Uh/zX9F3/+AAOC+jQsYA8K3ONsFFyIezmQO/H/zyQ2dmpZiRfpEovLf/GRYrYokWJhzAXioR8zaoF4AQdkhM/1RCZb8o9i98ZZ0CzO70GJVH1osDC1H1GEhPQ+ZfjMwrX7DcyymX4yEzJOn3WT4f3bM87z2wqhJmfoXZiTE2JpeF3Y3omjlEm7o3ZWzwfLtYNNSNfynM2EAbPScmvlHSPy9v59/uz7r38zh2YfhWZdlvMkZCAILUs4nrRj/69wzVBfP3YHKm+uEfId+gSALNaGVQvsZT6uch4uSMwd5R5ve8QPNz37e50YPBBBHysoLVk5+NBv+g7x+ze8UgzbCdsNr5QfDtEoPZVsiR5eXFTDA6/EtId2rszejfl8ScjoGi8Ety/ikBLxJreB7BOzCzvngwrc2u6u+5Jul8uSckK/3f2UAz5/1C4guiBDG4UuhQXwcctIT+n/wvLtVC5zUUhDT0qj7pWyri3V1HWuf7+gc+sft2Buqwi4XJZ3UWOlK0886h4DsTcS22RppoNPC3RUHx7+Xm8l+MTCVQdQohpVtcq2H8N4i74OZy1ddJGtY7ms7BlWyav8wGJwkDdv7Ny/XryHggtkEn/3bqmUU3gmFnCoEW2FAO7opGH42biXD8MEZfkgGsDwYtVc8QXvqandWe+0ZM9BakXsBGB6tOQeobcjFBI9edrAqqEPdUYbBIWzvxtDl5cCI6xoSMAIRkqbZ+YIU7HjpYqiXZs0YXRSwwk1iIge1eY5CkIvBRqRQuSF1omuBM/dOa89gRuvVovj6VnXi8SmjE3+GTim8wJ2VGkYzzhrTE3U5PWYLn5ck12gNTFuPwaQ12es00Hu4boKr5HsptKRMsC6ViFl6//xirjOD2hz9+WaDFIZ7WyvKz/hKZJHcEw/NXi2cU2h8Dy6e5BOJvgcZY751TQfTtmFKuqpJ/+N41Wbp6I9yCCB4sQYqYwh9+oFWIGCSdnN//oxx/QxCJwiqhUEHrKxI1h37kt+dderY3WaVzfUMoAGXja77xYNSNeNOEVtxMkNJp3UHO1b+CbRngUQpgaibsfe/drdKaFP19tJ4epRKq+iDfZSawZyn5sODgqTPixed4Zm8yD0XoWuLxRH/ZS/kGOwQfthd9FfevNlkLg8KPIqUNqW9uTyxw2cJOXmtGENxbmJrXkyPPnTDEDvx3BqnjycOKt/SwCgjvJ45F/gcPas1J6YzODvjyHfNEuFqBsR6jgGk93a1D7RZPxjU+akhw/k13OSYH2fb5cIwBuNJLcD8j9yju7eeWtVSn2bFdvovLj4wXYb58ZXTmkz6fb3XlTVB+UYdaShjqm0SBpgeREc5pozfiJdRr7h49FEUIhl3rh997/KO4w0ahE5Ujlah9V9F6Sb5b02ArzzNIIFe0YTfiY8TBjVK1HYZ02r0nzAg6NSqhmnqOepy8B8uccjTGtBV9+Cx4S+zXwYSlX97U7+H9WDpDOJO8xxexkjAorW2NFQwcKyHdyDYTMm8j8lsCOku+u64CNsap/1vEZlgXXoAgVklPH7oiJpAob7Eo/hOXHKZeX5tc1DoEyQAo9560dRRh8nkagFrPUozMOq00uubFyxyhpOL7JFzTPemLWRTozVJOBV/d7ILyVh23GLa20ukxXYKaaY1lPOTGytarZv4uHpexZr559U6NjvPS1W208UFdmWQLCT8E5tRgMCZsPAsonjlUj6c+urV3miWG5RzULtbtEezCAXQFrOutk4/9bAtm0MYbtc46S7KMcR9QibnCpEZ1oNIyL7YxPVDNy5B2UK4ngtTz9/rfcudhSoOfLjNcnLydTZLsgvWI8F5SqVKEdYH41sSNZV844tkPH/ZjLAXUAEXDiP1Am0r1H9d1djpoOe+nJPtYeAgoU4kHalAXM4aMjAkJWAeczzQez5+dObyaOn2pIpyMbhL5bZV6MJviBnIJg+0r4VhcHj9U9ClNbMdG3dw5fVdv6Bwbj//p/xc98HtY6fLIeyKmV/scM16by1FCC33VIOqTEpI/f2t0PmQCkQ7oTfAPR34kBmDbGBWXHDtJJnMAkSxeFgNcsstZlsezu55ffdRwkvNoGXAJlAFJv/P2hvzJR65k4a2tTGuOZ9rNsPMc9JjORyePS9TyoBILyqXFR5S9KB8v9RFyMjalrO84fERFjpugqzYWZerN1IQy4bzvbKFzX0DTl87jUVy+Me3YlAFyvVsWr1sLfKnC3Pwdaei07bxbEVmxS05G/2Z/SG2T32KBLezEK4hMrzMiHHJx5LpX36EUQoXjAbhXtZDgRu6SLIhyvvQCWa3gDrXcyfT/K/8Bwfgls/7EVFnGrYgzwdWzOqak8gDPaEcYTrRE0mBInL/wCpa+DxwgXAIoB49q52UmLanIb1btziHCqfDvkdTHHQXkS4rglNK9SJc8UB5ltImQYA9HPZ5Kb8489KLtZATA5wS/Rfu/FMMcdridgYu5/KqW7wHfXARF96j7SICL0Rk9c+CDyUpw6wzlC0YkZdmsrp+tm1scRqbxl8Y5yX5LbmgybiY/Rx3TczSmUD9WXv5S3nwkPRMe142JFAdfGZMrtSIpJCANGlaLu3NqG6bH3e3Xs+yfVKkPf6sALaJpFbq6+eigX2GXhHcs0mewD4dx7m7FAbMN0NMXy5Mc54TL6FP/wyM/GNI1/6j7HE9KvsBu6WnkcqL+VZetqFDzme37TIV8CZ0MRC2tSa9k6fDZc73nvcs2PpmJMUBpyG7E+xcBSY7XGxXkegF4wpiZwjmAe5RUknFAclb+p1OHSbhPDtQbhQbn1RSUy0mJV2fqlG+bKVZXFXqX7VFo0GOx31+h98J3SXRysdpMZ5cARodQSnezPyT1cH4kqlPixo9igTujQ5N7ogV9jsCR6eluooJzG+0fbjlq3hxDvv1z3+Tq6KdplKQ5naM3vkJlYJL5hsphhmGfAlsvzpH/U3//1en/yz//+qgdMHxfaOYwoHyXJe7DliAAAA==',
    sleep: 'data:image/webp;base64,UklGRvoMAABXRUJQVlA4WAoAAAAQAAAATwAATwAAQUxQSKYCAAABoMXYtmnbmhtXz7Zt27Zt27Zt27Zt27Ztr4yMjIy0x7nnnuPpMyImIP3/3Z5wo/Me/vq9O49bfbzW38I87+D8qfPq8LHaI4/RTuNgKmrupvIze6c0+hrLTtIJMfren8BlU16LkunNGZt/hvPl1oOrG3I8jhs4PZuIOj8uWNkUP6LqYGK9qDrgohzZqml2VOmz/8x+FQ3nZvRfGVLPlDRUaIyX2lV055liT6wG5/Vr39u8079xPsGp1TAeH9yvSaERq8XNG54a0J/hxI26hVP7cxlC7cLc/ZgeoXrnrU651n1YfQjTlBsdI8Ry5UbCPYAzYrl0MRbAmLRYZ5Mf8QBOs2ypE1FCujBVmTFoPAbKZWU2Q4jqDFPkLiyMMmuJ7id4GGGjEoN/DrV5ifZbgZTpS6Rl0EAzFpk+kHFtidYDWBiMkQtMjBJXWa3AKaGMO3sbHiewO8P3tA4SCWHeXlrP4KGUI3oZDyW083q7hx2j4YyY134TDybMkjcBSnBlm7wtkGjGtXkPYNGcD7o5QykeDWOEnIkQwiuT5izydyAsmLM9+newUc5JfwfK7jlXY/43cGrOXRjhjQtybsKu/jneeTmnIyt9Ee/snF2QqT/AI7kre+fMiY10SywQ1ssZ1hm8LRrpi3dg+px0NsNNgsQxjj4dhs0anTla3+KB5r+aq1P+hheljZEozssjf8AMPaQhaciPeBBlsVE5KxVcFo3hfNDa5vsBJTrv4fU5CNOnMYakogeg1ZnTsEkqPg1Sm3Lrc5yUynfewesSHliEg1t9SGsgNbnw/KCR5k99HfARXhPHd1Pf56apxvloilTjSTT1vNmuon0p4nXgDF1Fau+J1uF80q0jpUWQKnCWqiXtQlPJF91aWscjXsUH1aS0NTUoh6X/pwFWUDggLgoAAJAsAJ0BKlAAUAA+MRaIQyIhIRUqBhwgAwSzgGWR3KfULB1wNPt7OeR0xfecf8Zglf8A/ADv5/ln4w+c/gz8G+x/9N/Y/316z3+K/ID1O/UT7t+SP5j/Bf+X/FXz54BH5B/Kf7L+Tvne7bepH+q9QL2e+V/43+y/uP/Y/OD/c/yM8WD1b/xn+9flr8Lfy/wp+5v7l7gn88/jv+q/uv9o/6X+A98v/C/1n+P/6/+99rn5l/Xf9L/iv3U/wH2FfyX+N/5j/C/3r/o/4b///TZ7Bf2K9nP9fmdIkxi+YY1SAEn6jngyDKnOXKY3YTykn4mCbdYEP/PMoV1EnwnPeGN5foU09thVfj4RDYCz+QSomr0jz9UIyxbaPwVwq9gme89zHCgqeSONZLTX+mEv2n8E/Epukfu5qyMz95lqWZ/kl2a09JA7uUXKHPieF4qvDMu3y8NfLFmEy5eY1t+rbtmfn98rHMT61hlW8BIvPrTAAP79azoS3QxdFsQJJacqPM3++5KQV5QUt0D2BMahNPcKyf5yv5VUwoXAbFCmy0++DtgPkHZRNwQMUKhUbZL4Lsf/EihvkN+8qwcV4d438BrmJg0yRp/e7fu52eCTcmP2yxvgI1ueSaCJxk83hUoUpoGFJUC4hgGwDlNRF+aWRNchvJA/vyQD+4sH2yYFakAlHwwJ7sg+YDJGW786PwMFYutm7VNeCAzNFjgW8DUJUDHQtCp1dBtWd4dD+4E2Al2T7WGRf6ZdDTA1LAZ4t+kA6a8NhDXtK1ViBBOyR9CdqIAhoLIdois8g05ZKkEX+Anvpxqqp9kwi+p8klL4h432dD+7628dILN2DFVkZ3hhZDCvsiNWO3S/hyBcfAQKGBSP42owqPyOgdqmuwo9248SSnmRmgEGUoOy4c/6m/79eW3NMUiOe7sPvfHLG1hzShIAC8xK/onz5rLnYX7XRWavCTZoQ88bnNRtl7531PI7BIzQAyd8e1qa4flIBYb4V72HrcSLsQgN7MQ6PS7YHtqIq3UdAg23apgycpq3ylI8BjuRNtatJpILvKloCf08m+kPexFsiRylQXU1A7QYgz2N0KRTe1rZ6UeezEDDMzMS0OkIuK1jJgp5XmBKuecjBMAXCIQLrQ5UK8Xn2hCivixXkXs7envmdSqrVkPX+2FrkXgkOHLWL0egiITSL3tZ2UC7Hl04QmiKVL4Hx/Ppi2Y9RMy9X4frD923i8vMNmkrFQl8Y4yfjnx99unm3WWkUG4HfzECzd3W1VArI2Rdmvdk+0lXszzkmOjlzzyOhxpLpYH04ZLKhzD3027ODh+ksiWjDqeXUN7d3Q6S/WUZoeWZB5cNFqu9p7yWibGMILtbT0iSLqM0wuCspzz3wppmuI7d4fWcJ3YDL3E9PbrAlanmF/RZcNsuUalJa9A9c7GtyAFGVw3qb+s7Uso3t1WkRl0ftJxOfq+2P1FR2N41KmEi5MyQr+d69YdlgRKDFMrhqU6QW1q4EvqDqYBZFX7MNoEoxxB5ruEHIXCfATJOAXDV1rn6T9q0Brf1mgS9jM0lq3/KQY6vb+lKAX0d5l9DEWmta+Nhvo6B+n6rFpqM3+Y7ooc1k8MbIwnw9lD890GptcMoZTxbo2yS9jyUKyy/3xlSaSe1CF4ITM4QnCWJBdgFCQ72em64CxQ8T72WvwBdBNYbcp9OOYo+MaGx2FfX+nZptAsxv/zUXP4IvfMx6k0GwaluP9cTnD+qC8nMDfv9ZEncb/+35UV1W0qUb/tUpgZB4s+DV/g2YJlcHKZLCVoW3NQAhSMivstxThUW5oEVn8xfyuOM0DrY5lQlVV0qbLCoJU93+AEpQH2Zxs5qqoqFRJPrKdChGICwjCFYOi5FyWzS5VoWcQ5w7YtXLZkec751nh0SgKLcmle6Q93Nyzaq5QxqdUW7psxgv2dIqKQi0x/ANMF9CJeTnPtvsBXx4BZ2jjAJp7xYN9k/UkhQt1vZBF1cJS00QvxyCBUFpESn396gG3ACWQYTXM+J/JuS/QOSbH+QoJsMNl2GrQkwIHy43htWzxjfGfdbEmMcYJTa9KZQixfHcqML0sbetbd+FTjZ9t/VMJwMX8em2TvUQlBpuOtQRJKNjdH8Kd6Aq6oWrnYgwwIfkx4mHh/nLQruxegtB5KQLQkL575BR3e/81vkfm1i5Q57pWBl9F33pP16Cn/gsD6Ko+o+T2/RadFDXccgb/yis916tYZG2tp+1X7PZKP0AwXiUbxpAUrZe9D+Ss/9QAr2UlXc7gYnXcxOU1A2kv0CWcnbySZw/+se+412hvrMfLi0/D8nmwoY6Rw+M53Y2+N0hrFEK4f5Awi85mb/veOgd1eMhE9OcXFJLGqlENGzqZkzQI+FKaSyKDxNiMm5xympBTdo7MQSn6+ailIavHq3nMQD7W8FrAptkRWLBRCO35KMyHjbp16DmNal/S/PFIW0NDe/d67FPcMy2FdzhKGEYWthxJ+NwJTSEnZsmaisIq1Y8c7SwBMRM+oUfTxTiJxo2DCwys5/wgAo8rjMh35tgt3RXWIjn0CVVwOg3r5p5B9qpOG6TaZL2cym7K1K17T6J/NQRdX6rMsjyQTZrOpbs9kXrvYc62f/0OXjJ96QIkx551cQTeHRFI9DTuceNPy2VGwT8SbcWUg0iQWMVcTMYs17RblEQw5dAeOwH7pXwLBBzDdnCMb/gAeQovwcMquz05tZL7PnOZAnd8OL/vbiwr84zAc039g9j7GBD/bStP/r3hufDfuS4QNlsBCBsa2zIA1J83XMXESLngQUcx4oWaffkWdPOl+G16DqcH/2tQKNNLuAIXDtIsE9/vrr3LpvOcRJvEE6sEl2icatT/6JoW9WvmAuPuuTCpoKBrK73RscmwSerDHulkAck48Ut0bXLVZjlE7BxbafqL6/XyAVAZc3NLX690trcSPIfxPQXcQW4HyuwjIETkk9jAPUC7KJ9zKFyCvrQEatQnt9yh6v4bqgPZBnWT4xt10fUpiIMWvVJGm6EWiqB1aETPfzC5B8alHZ281qF3w/451tbTtpKlcHAdRoDDjK17eVJFGTF2EghtKIKlZFvHmL+GRCghEqiDMBJ+KmrN+WqaE016SDVtksbR71suV0UMlvpH40VS21p675XJ+AmpzqzI7ADOas+/29c2eyFS3Uiw59zOxuf1FwG/X7h/1QZ/DiJ5hBEppvNAfjRnvJK2SGyGo0+yhj6YVTrvBvEYzYgz1UaBmBs+JaBdUi+2spr7don3qcutxzHu74Y97cOwHf3E7uQzL2RmuwhNYtA1qrZ0HAAAHTRT4vJyt41L+56Iw5dzMFf+N5Gw+BvW7cHJGhLYLTHnD1mzBrwGf+nxc13FTEGMAfLMsArMg9nhCHBBVV7r9KGIuQJsEyQcsCM/VCZ66bmwTu4aYu4idmJfGjBiYl/yCv/9/J//fZ//+/L9fylD+RCJQ1WWGKNtzhZLr8AAAA',
  };

  const PROMO_END_GEMINI4_CARBON = Date.UTC(2026, 11, 1, 8, 0, 0);
  const PROMO_END_GEMINI38_FLASH = Date.UTC(2027, 0, 1, 8, 0, 0);

  // 주요 모델 입력 / 캐시 읽기 / 캐시 쓰기 / 출력·추론 단가 (USD per 1M tokens, 참고용 추정치)
  const MODEL_PRICING_RULES = [
    { re: /claude.*opus-?(?:4[.-][5-9]|5)|claude-?4[.-][5-9]-?opus|opus-?(?:4[.-][5-9]|5)/i, in: 5.0, read: 0.5, write: 6.25, write1h: 10.0, out: 25.0 },
    { re: /claude.*opus|opus-?4/i, in: 15.0, read: 1.5, write: 18.75, write1h: 30.0, out: 75.0 },
    { re: /claude.*sonnet|sonnet-?(?:3|4|5)/i, in: 3.0, read: 0.3, write: 3.75, write1h: 6.0, out: 15.0 },
    { re: /claude.*haiku|haiku-?(?:3|4|5)/i, in: 1.0, read: 0.1, write: 1.25, write1h: 2.0, out: 5.0 },
    {
      re: /gemini-?4(?:\.0)?[.-]?(?:carbon|argon)/i,
      in: 4.0,
      read: 0.2,
      write: 4.0,
      write1h: 4.0,
      out: 20.0,
      promoUntil: PROMO_END_GEMINI4_CARBON,
      promo: { in: 2.0, read: 0.1, write: 2.0, write1h: 2.0, out: 10.0 },
    },
    { re: /gemini-?4(?:\.0)?[.-]?neon/i, in: 3.0, read: 0.15, write: 3.0, write1h: 3.0, out: 15.0 },
    { re: /gemini-?4(?:\.0)?[.-]?hydrogen/i, in: 1.5, read: 0.075, write: 1.5, write1h: 1.5, out: 7.5 },
    { re: /gemini-?3(?:\.1)?-?pro/i, in: 2.0, read: 0.2, write: 2.0, write1h: 2.0, out: 12.0 },
    {
      re: /gemini-?3\.[5-8]-?flash/i,
      in: 1.5,
      read: 0.15,
      write: 1.5,
      write1h: 1.5,
      out: 7.5,
      promoUntil: PROMO_END_GEMINI38_FLASH,
      promo: { in: 0.75, read: 0.075, write: 0.75, write1h: 0.75, out: 3.75 },
    },
    { re: /gemini-?3(?:\.0)?-?flash/i, in: 0.5, read: 0.05, write: 0.5, write1h: 0.5, out: 3.0 },
    { re: /gemini-?2\.5-?pro|gemini-?(?:2\.5|3|4).*ultra/i, in: 1.25, read: 0.125, write: 1.25, write1h: 1.25, out: 10.0 },
    { re: /gemini-?(?:2\.0|2\.5).*(?:flash|lite)|flash-?lite/i, in: 0.3, read: 0.03, write: 0.3, write1h: 0.3, out: 2.5 },
    { re: /gemini/i, in: 1.5, read: 0.15, write: 1.5, write1h: 1.5, out: 9.0 },
    { re: /gpt-?5(?:\.\d+)?-?nano/i, in: 0.05, read: 0.005, write: 0.05, write1h: 0.05, out: 0.4 },
    { re: /gpt-?5(?:\.\d+)?-?mini/i, in: 0.25, read: 0.025, write: 0.25, write1h: 0.25, out: 2.0 },
    { re: /gpt-?5\b/i, in: 1.25, read: 0.125, write: 1.25, write1h: 1.25, out: 10.0 },
    { re: /\bo[13](?:-(?:mini|pro|high|low|preview))?\b/i, in: 2.0, read: 0.5, write: 2.0, write1h: 2.0, out: 8.0 },
    { re: /gpt-?4o-?mini/i, in: 0.15, read: 0.075, write: 0.15, write1h: 0.15, out: 0.6 },
    { re: /gpt-?4\.1-?mini/i, in: 0.4, read: 0.1, write: 0.4, write1h: 0.4, out: 1.6 },
    { re: /gpt-?4/i, in: 2.0, read: 0.5, write: 2.0, write1h: 2.0, out: 8.0 },
    { re: /deepseek/i, in: 0.28, read: 0.028, write: 0.28, write1h: 0.28, out: 0.42 },
  ];

  // =========================================================================
  // 1. 순수 유틸리티 · 해시 · 단가 · UTF-16 안전 Diff
  // =========================================================================

  function fnv1aHex(str) {
    const s = String(str || '');
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
  }

  function fullHashWithLen(str) {
    const s = String(str || '');
    return `${s.length}:${fnv1aHex(s)}`;
  }

  const POCKETRISU_OMITTED_TOKEN = '__POCKETRISU_OMITTED__';
  const POCKETRISU_OMITTED_TEST_RE = /\r?\n\r?\n\.\.\.\[[^\r\n\]]{1,64}\bomitted\b[^\r\n\]]{0,32}\]\.\.\.\r?\n\r?\n/i;
  const POCKETRISU_OMITTED_REPLACE_RE = /\r?\n\r?\n\.\.\.\[[^\r\n\]]{1,64}\bomitted\b[^\r\n\]]{0,32}\]\.\.\.\r?\n\r?\n/gi;

  function hasPocketRisuOmittedMarker(raw) {
    return typeof raw === 'string' && POCKETRISU_OMITTED_TEST_RE.test(raw);
  }

  function sampleHash(str) {
    const s = String(str || '');
    const len = s.length;
    if (len <= 768) return `${len}:${fnv1aHex(s)}`;
    const mid = Math.floor(len / 2) - 128;
    return `${len}:${fnv1aHex(s.slice(0, 256))}${fnv1aHex(s.slice(mid, mid + 256))}${fnv1aHex(s.slice(-256))}`;
  }

  function sampleInlinePayloadHash(str, mime) {
    const s = String(str || '');
    if (!s.includes(POCKETRISU_OMITTED_TOKEN)) return sampleHash(s);
    const firstIdx = s.indexOf(POCKETRISU_OMITTED_TOKEN);
    const lastIdx = s.lastIndexOf(POCKETRISU_OMITTED_TOKEN);
    const headRaw = firstIdx >= 0 ? s.slice(0, Math.min(256, firstIdx)) : s.slice(0, 256);
    const tailStart =
      lastIdx >= 0 ? Math.max(lastIdx + POCKETRISU_OMITTED_TOKEN.length, s.length - 256) : Math.max(0, s.length - 256);
    const tailRaw = s.slice(tailStart);
    const mimeTag = String(mime || 'bin').trim() || 'bin';
    return `omitted:${fnv1aHex(`${mimeTag}|${headRaw}`)}${fnv1aHex(tailRaw)}`;
  }

  function repairPocketRisuTruncatedJson(rawBody) {
    if (!hasPocketRisuOmittedMarker(rawBody)) return null;
    const replaced = rawBody.replace(POCKETRISU_OMITTED_REPLACE_RE, (match, offset, str) => {
      let bs = 0;
      for (let k = offset - 1; k >= 0 && str[k] === '\\'; k--) bs++;
      return (bs % 2 === 1 ? '\\' : '') + POCKETRISU_OMITTED_TOKEN;
    });
    const parsed = safeJsonParse(replaced);
    if (!parsed || typeof parsed !== 'object') return null;
    return { parsed, replaced };
  }

  function formatAuxReasonTag(reason) {
    const safe = String(reason || '')
      .trim()
      .replace(/[^a-zA-Z0-9_.:-]/g, '')
      .slice(0, 48);
    return safe || '';
  }

  function safeJsonParse(raw) {
    if (typeof raw !== 'string') return raw && typeof raw === 'object' ? raw : null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const first = trimmed[0];
    if (first !== '{' && first !== '[' && first !== '"') return null;
    try {
      const parsed = JSON.parse(trimmed);
      // 프록시/risuFetch 경로에서 이중 직렬화된 JSON 문자열 언랩
      if (typeof parsed === 'string') {
        const inner = parsed.trim();
        if (inner && (inner[0] === '{' || inner[0] === '[')) {
          try {
            return JSON.parse(inner);
          } catch {
            return null;
          }
        }
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  function safeNum(val, fallback) {
    if (val == null || val === '') return fallback;
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
  }

  function parseBoolArg(val, fallback) {
    if (typeof val === 'boolean') return val;
    const s = String(val ?? '').trim().toLowerCase();
    if (!s) return fallback;
    if (['on', 'true', '1', 'yes', 'y'].includes(s)) return true;
    if (['off', 'false', '0', 'no', 'n'].includes(s)) return false;
    return fallback;
  }

  function parseIntArg(val, fallback, min, max) {
    const n = Number.parseInt(String(val ?? ''), 10);
    // RisuAI의 int 인자는 미설정 초기값이 0으로 넘어오므로 0 이하 값은 기본값으로 처리
    if (!Number.isFinite(n) || n <= 0) return fallback;
    return Math.max(min, Math.min(max, n));
  }

  function parseTtlMode(val) {
    if (typeof val === 'boolean') return val ? 'auto' : 'off';
    const s = String(val ?? '').trim().toLowerCase();
    if (!s || s === 'auto' || s === 'on' || s === 'true' || s === '1' || s === 'yes') return 'auto';
    if (s === 'off' || s === 'false' || s === '0' || s === 'no') return 'off';
    if (s === '5m' || s === '1h') return s;
    return 'auto';
  }

  function parseTtlAlarmSec(val) {
    if (typeof val === 'boolean') return val ? 45 : 0;
    const s = String(val ?? '').trim().toLowerCase();
    if (!s || s === 'on' || s === 'true' || s === '1' || s === 'yes' || s === 'auto') return 45;
    if (s === 'off' || s === 'false' || s === '0' || s === 'no') return 0;
    const n = Number.parseInt(s.replace(/s$/i, ''), 10);
    if (n === 45 || n === 60 || n === 90) return n;
    return 45;
  }

  function serializeTtlAlarmArg(sec) {
    const n = Number(sec);
    if (!Number.isFinite(n) || n <= 0) return 'off';
    if (n === 60) return '60s';
    if (n === 90) return '90s';
    return '45s';
  }

  function normalizeCacheRetention(raw) {
    if (raw == null) return null;
    const s = String(raw).trim().toLowerCase().replace(/-/g, '_');
    if (s === '24h' || s === '1h' || s === '5m' || s === 'in_memory') return s;
    return null;
  }

  function formatTtlChipText(remainingMs, kind) {
    if (typeof remainingMs !== 'number' || !Number.isFinite(remainingMs) || remainingMs <= 0) return '';
    const tilde = kind === 'estimated' ? '~' : '';
    if (remainingMs > 3600000) return `${tilde}${Math.ceil(remainingMs / 3600000)}h`;
    if (remainingMs > 90000) return `${tilde}${Math.ceil(remainingMs / 60000)}m`;
    const sec = Math.ceil(remainingMs / 1000);
    return `${tilde}${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  }

  function computeNextWidgetTtlDelayMs(remainingMs, alarmLeadMs) {
    if (typeof remainingMs !== 'number' || !Number.isFinite(remainingMs) || remainingMs <= 0) return null;
    const JITTER_CUSHION_MS = 25;
    const leadMs = typeof alarmLeadMs === 'number' && Number.isFinite(alarmLeadMs) && alarmLeadMs > 0 ? alarmLeadMs : 0;
    const fastBandMs = leadMs > 0 ? Math.max(45000, leadMs) : 0;
    const mediumBandMs = Math.max(90000, fastBandMs);
    let nextTargetMs;
    if (remainingMs > 3600000) {
      nextTargetMs = Math.max(3600000, Math.floor((remainingMs - 1) / 3600000) * 3600000);
    } else if (remainingMs > mediumBandMs) {
      nextTargetMs = Math.max(mediumBandMs, Math.floor((remainingMs - 1) / 60000) * 60000);
    } else if (remainingMs > fastBandMs) {
      nextTargetMs = Math.max(fastBandMs, Math.floor((remainingMs - 1) / 10000) * 10000);
    } else {
      nextTargetMs = Math.max(0, Math.floor((remainingMs - 1) / 5000) * 5000);
    }
    return Math.max(50, Math.round(remainingMs - nextTargetMs + JITTER_CUSHION_MS));
  }

  function clampWidgetPos(posRight, posBottom, vpWidth, vpHeight) {
    const w = typeof vpWidth === 'number' && Number.isFinite(vpWidth) && vpWidth > 0 ? vpWidth : 1024;
    const h = typeof vpHeight === 'number' && Number.isFinite(vpHeight) && vpHeight > 0 ? vpHeight : 768;
    const maxRight = Math.max(8, Math.round(w - 66));
    const maxBottom = Math.max(8, Math.round(h - 74));
    const effRight = Math.max(8, Math.min(maxRight, Math.round(Number(posRight) || 0)));
    const effBottom = Math.max(8, Math.min(maxBottom, Math.round(Number(posBottom) || 0)));
    const flipBubbleBelow = h - effBottom - 54 < 128;
    return { effRight, effBottom, flipBubbleBelow };
  }

  function createEmptyWidgetSnap() {
    return {
      rootDisplay: null,
      headUri: null,
      ring: null,
      shadow: null,
      pillText: null,
      pillBorder: null,
      pillColor: null,
      ttlVisible: null,
      ttlText: null,
      ttlTone: null,
      bubbleVisible: null,
      bubbleKind: null,
      bubbleTitle: null,
      bubbleBody: null,
    };
  }

  function diffWidgetSnap(prevSnap, nextSnap) {
    const prev = prevSnap || createEmptyWidgetSnap();
    const next = nextSnap || {};
    const keys = [
      'rootDisplay',
      'headUri',
      'ring',
      'shadow',
      'pillText',
      'pillBorder',
      'pillColor',
      'ttlVisible',
      'ttlText',
      'ttlTone',
      'bubbleVisible',
      'bubbleKind',
      'bubbleTitle',
      'bubbleBody',
    ];
    const changed = [];
    for (const k of keys) {
      if (prev[k] !== next[k]) changed.push(k);
    }
    return changed;
  }

  function parseMonitorScope(val) {
    const s = String(val ?? '').trim().toLowerCase();
    if (s === 'main_only' || s === 'main') return 'main_only';
    return 'all';
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isHighSurrogate(code) {
    return code >= 0xd800 && code <= 0xdbff;
  }

  function isLowSurrogate(code) {
    return code >= 0xdc00 && code <= 0xdfff;
  }

  function adjustSurrogateStart(s, idx) {
    if (idx > 0 && idx < s.length && isLowSurrogate(s.charCodeAt(idx)) && isHighSurrogate(s.charCodeAt(idx - 1))) {
      return idx - 1;
    }
    return idx;
  }

  function adjustSurrogateEnd(s, idx) {
    if (idx > 0 && idx < s.length && isLowSurrogate(s.charCodeAt(idx)) && isHighSurrogate(s.charCodeAt(idx - 1))) {
      return idx + 1;
    }
    return idx;
  }

  function safeSlice(str, maxLen) {
    const s = String(str || '');
    if (s.length <= maxLen) return s;
    let end = adjustSurrogateEnd(s, maxLen);
    // [REDACTED...] 토큰 중간 절단 방지
    const lastOpen = s.lastIndexOf('[REDACTED', end);
    if (lastOpen >= 0) {
      const closeIdx = s.indexOf(']', lastOpen);
      if (closeIdx >= end && closeIdx < end + 32) {
        end = closeIdx + 1;
      }
    }
    return s.slice(0, end);
  }

  function formatMdInlineCode(str) {
    const clean = String(str ?? '').replace(/[\r\n]+/g, ' ');
    let maxTicks = 0;
    const matches = clean.match(/`+/g);
    if (matches) {
      for (const m of matches) {
        if (m.length > maxTicks) maxTicks = m.length;
      }
    }
    const fence = '`'.repeat(maxTicks + 1);
    const pad = clean.startsWith('`') || clean.endsWith('`') ? ' ' : '';
    return `${fence}${pad}${clean}${pad}${fence}`;
  }

  function highlightDiffPair(prevStr, currStr) {
    const a = String(prevStr ?? '');
    const b = String(currStr ?? '');
    if (!a || !b || a === b) {
      return { prevHtml: escapeHtml(a), currHtml: escapeHtml(b) };
    }
    let start = 0;
    const minLen = Math.min(a.length, b.length);
    while (start < minLen && a.charCodeAt(start) === b.charCodeAt(start)) {
      start++;
    }
    // UTF-16 서로게이트 페어 중간 분할 방지
    start = adjustSurrogateStart(a, start);
    start = adjustSurrogateStart(b, start);

    let endA = a.length;
    let endB = b.length;
    while (endA > start && endB > start && a.charCodeAt(endA - 1) === b.charCodeAt(endB - 1)) {
      endA--;
      endB--;
    }
    endA = adjustSurrogateEnd(a, endA);
    endB = adjustSurrogateEnd(b, endB);

    const prevMid = a.slice(start, endA);
    const currMid = b.slice(start, endB);
    return {
      prevHtml:
        escapeHtml(a.slice(0, start)) +
        (prevMid ? `<span class="ag-diff-del">${escapeHtml(prevMid)}</span>` : '') +
        escapeHtml(a.slice(endA)),
      currHtml:
        escapeHtml(b.slice(0, start)) +
        (currMid ? `<span class="ag-diff-ins">${escapeHtml(currMid)}</span>` : '') +
        escapeHtml(b.slice(endB)),
    };
  }

  function estimateTokens(text) {
    const s = String(text || '');
    if (!s) return 0;
    let cjk = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if ((c >= 0xac00 && c <= 0xd7a3) || (c >= 0x3040 && c <= 0x9fff) || (c >= 0x1100 && c <= 0x11ff)) {
        cjk++;
      }
    }
    const other = s.length - cjk;
    return Math.max(1, Math.round(cjk / 1.35 + other / 3.8));
  }

  function getMinCacheTokensForModel(model, format) {
    const m = String(model || '').toLowerCase();
    if (/opus-?4[.-][56]|claude-?4[.-][56]-?opus|haiku-?4[.-]5|claude-?4[.-]5-?haiku/.test(m)) return 4096;
    if (/gemini-?[34]/.test(m)) return 4096;
    if (/opus-?4[.-]7|claude-?4[.-]7-?opus|haiku-?3[.-]5/.test(m)) return 2048;
    if (format === 'gemini' || format === 'gemini_interactions' || /gemini/.test(m)) return 2048;
    return 1024;
  }

  function getPricingForModel(model, format, nowMs) {
    const m = String(model || '');
    const t = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
    for (const rule of MODEL_PRICING_RULES) {
      if (rule.re.test(m)) {
        if (rule.promo && rule.promoUntil && t < rule.promoUntil) {
          return rule.promo;
        }
        return rule;
      }
    }
    if (format === 'anthropic') return { in: 3.0, read: 0.3, write: 3.75, write1h: 6.0, out: 15.0 };
    if (format === 'gemini' || format === 'gemini_interactions') return { in: 1.5, read: 0.15, write: 1.5, write1h: 1.5, out: 9.0 };
    return { in: 1.5, read: 0.25, write: 1.5, write1h: 1.5, out: 6.0 };
  }

  const BENIGN_PREFIX_CODES = new Set([
    'rewind_or_reroll',
    'tail_edit',
    'after_breakpoint_ok',
    'append_ok',
    'baseline',
    'plugin_payload_changed',
    'stateful_chain',
    'truncated_log_measured_only',
  ]);

  function makeNonComparableDiff(currTotalChars, causeCode, causeLabel, segmentMap, prevTotalChars) {
    return {
      comparable: false,
      prefixMatchPct: null,
      samePrefixChars: 0,
      prevTotalChars: prevTotalChars || 0,
      currTotalChars: currTotalChars || 0,
      firstDiff: null,
      causeCode,
      causeLabel,
      culpritLorebook: null,
      afterBreakpoint: false,
      segmentMap: segmentMap || [],
    };
  }

  function estimateTurnCostMetrics(entry, nowMs) {
    const zero = {
      inputCostUsd: 0,
      uncachedInputCostUsd: 0,
      outputCostUsd: 0,
      totalCostUsd: 0,
      savedUsd: 0,
      netSavedUsd: 0,
      writeExtraUsd: 0,
      missedExtraUsd: 0,
    };
    const u = entry?.usage;
    if (!u || !u.found || !u.promptTokens) {
      return zero;
    }
    const effNow =
      typeof nowMs === 'number' && Number.isFinite(nowMs)
        ? nowMs
        : typeof entry.ts === 'number' && Number.isFinite(entry.ts)
          ? entry.ts
          : Date.now();
    const p = getPricingForModel(entry.model, entry.format, effNow);
    const promptTok = Math.max(0, Number(u.promptTokens) || 0);
    const cachedTok = Math.min(promptTok, Math.max(0, Number(u.cachedTokens) || 0));
    const createTok = Math.min(Math.max(0, promptTok - cachedTok), Math.max(0, Number(u.cacheCreationTokens) || 0));
    const uncachedTok = Math.max(0, promptTok - cachedTok - createTok);
    const thoughtIncludedInOutput =
      entry.format === 'openai' || (u.providerType === 'openai' && entry.format !== 'gemini');
    const outTok =
      Math.max(0, Number(u.outputTokens) || 0) +
      (thoughtIncludedInOutput ? 0 : Math.max(0, Number(u.thoughtTokens) || 0));

    const writeRate = entry.cacheControlTtl === '1h' ? p.write1h : p.write;
    const inputCostUsd = (uncachedTok * p.in + cachedTok * p.read + createTok * writeRate) / 1e6;
    const uncachedInputCostUsd = (promptTok * p.in) / 1e6;
    const outputCostUsd = (outTok * (p.out ?? p.in * 4)) / 1e6;
    const totalCostUsd = inputCostUsd + outputCostUsd;

    const savedUsd = Math.max(0, (cachedTok * Math.max(0, p.in - p.read)) / 1e6);
    const writeExtraUsd = Math.max(0, (createTok * Math.max(0, writeRate - p.in)) / 1e6);
    const netSavedUsd = savedUsd - writeExtraUsd;

    // 캐시가 깨져 새로 읽힌 입력에 대한 추정 기회비용 (정상 시 ~80% 적중 가정; 정상 편집·리롤·BP 뒤·플러그인 입력 갱신 제외)
    let missedExtraUsd = 0;
    if (
      entry.diff?.comparable &&
      !BENIGN_PREFIX_CODES.has(entry.diff.causeCode) &&
      entry.diff.prefixMatchPct < 70 &&
      (u.hitPct ?? 100) < 30
    ) {
      const potentialCached = Math.max(0, promptTok * 0.8 - cachedTok);
      missedExtraUsd = (potentialCached * Math.max(0, p.in - p.read)) / 1e6;
    }
    return {
      inputCostUsd,
      uncachedInputCostUsd,
      outputCostUsd,
      totalCostUsd,
      savedUsd,
      netSavedUsd,
      writeExtraUsd,
      missedExtraUsd,
    };
  }

  function formatNumber(n) {
    if (n == null || !Number.isFinite(Number(n))) return '-';
    return Math.round(Number(n)).toLocaleString('en-US');
  }

  function formatPct(n) {
    if (n == null || !Number.isFinite(Number(n))) return '-';
    return `${Number(n).toFixed(1)}%`;
  }

  function formatUsd(n) {
    if (n == null || !Number.isFinite(Number(n))) return '$0.00';
    const num = Number(n);
    const sign = num < 0 ? '-' : '';
    const abs = Math.abs(num);
    if (abs === 0) return '$0.00';
    if (abs < 0.01) return `${sign}$${abs.toFixed(4)}`;
    if (abs < 1) return `${sign}$${abs.toFixed(3)}`;
    return `${sign}$${abs.toFixed(2)}`;
  }

  function formatTimeLocal(ts) {
    if (ts == null) return '이전 로그';
    try {
      const d = new Date(ts);
      const hh = String(d.getHours()).padStart(2, '0');
      const mm = String(d.getMinutes()).padStart(2, '0');
      const ss = String(d.getSeconds()).padStart(2, '0');
      return `${hh}:${mm}:${ss}`;
    } catch {
      return '--:--:--';
    }
  }

  function formatCountdown(ms) {
    if (ms <= 0) return '만료됨';
    const sec = Math.ceil(ms / 1000);
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function maskHostForShare(host) {
    const h = String(host || '').trim();
    if (!h) return 'unknown';
    const knownPublic = [
      'api.openai.com',
      'api.anthropic.com',
      'generativelanguage.googleapis.com',
      'openrouter.ai',
      'api.deepseek.com',
    ];
    const hostNoPort = h.startsWith('[') ? h : h.replace(/:\d+$/, '');
    const lower = hostNoPort.toLowerCase();
    // Strict ASCII hostname validation so underscore/unicode spoof hosts never pass
    if (!/^[a-z0-9.-]+$/.test(lower)) {
      return '[커스텀 프록시/사설 호스트 마스킹됨]';
    }
    if (
      knownPublic.some((k) => lower === k || lower.endsWith('.' + k)) ||
      lower === 'aiplatform.googleapis.com' ||
      lower.endsWith('.aiplatform.googleapis.com') ||
      /^[a-z0-9-]+-aiplatform\.googleapis\.com$/.test(lower)
    ) {
      return h;
    }
    return '[커스텀 프록시/사설 호스트 마스킹됨]';
  }

  function isValidIpv6Address(rawAddr) {
    if (typeof rawAddr !== 'string' || !rawAddr) return false;
    const addr = rawAddr.split('%')[0];
    if (/^::ffff:(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/i.test(addr)) {
      return true;
    }
    if (addr.includes('::')) {
      const parts = addr.split('::');
      if (parts.length !== 2) return false;
      const left = parts[0] === '' ? [] : parts[0].split(':');
      const right = parts[1] === '' ? [] : parts[1].split(':');
      const groups = left.concat(right);
      if (groups.length > 7) return false;
      return groups.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g));
    }
    return /^[0-9a-fA-F]{1,4}(?::[0-9a-fA-F]{1,4}){7}$/.test(addr);
  }

  function redactSensitiveText(text) {
    let s = String(text || '');
    if (!s) return '';
    // PEM 개인키 (완결 및 잘린 미완결 헤더 모두 차단; 헤더 길이 상한으로 O(N^2) 역추적 방지)
    if (s.includes('PRIVATE KEY-----')) {
      s = s.replace(
        /-----BEGIN [A-Z0-9 ]{0,32}PRIVATE KEY-----(?:(?!-----BEGIN )[\s\S])*?-----END [A-Z0-9 ]{0,32}PRIVATE KEY-----/g,
        '[REDACTED_PRIVATE_KEY]'
      );
      s = s.replace(/-----BEGIN [A-Z0-9 ]{0,32}PRIVATE KEY-----[\s\S]*/g, '[REDACTED_PRIVATE_KEY]');
    }
    // JWT 토큰
    s = s.replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}\b/g, '[REDACTED_JWT]');
    // 주요 API 키 / OAuth / 클라우드 토큰 패턴
    s = s.replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED_GOOGLE_KEY]');
    s = s.replace(/\bya29\.[0-9A-Za-z._-]{16,}\b/g, '[REDACTED_OAUTH_TOKEN]');
    s = s.replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[REDACTED_AWS_KEY]');
    s = s.replace(/\bsk-(?:ant-|proj-|or-v1-|live-|test-)?[0-9A-Za-z_-]{16,}\b/g, '[REDACTED_API_KEY]');
    s = s.replace(/\bsk_(?:live|test)_[0-9A-Za-z]{16,}\b/g, '[REDACTED_API_KEY]');
    s = s.replace(/\b(?:xai-|gsk_|hf_|nvapi-|csk-|pplx-|vck_|pcsk_|cfat_|r8_|fw_)[0-9A-Za-z_-]{16,}\b/g, '[REDACTED_API_KEY]');
    s = s.replace(/\b(?:ghp|gho|ghu|ghs|github_pat)_[0-9A-Za-z_]{16,}\b/g, '[REDACTED_TOKEN]');
    // Bearer 단독 인증 값 및 Authorization 헤더의 Basic / Token / ApiKey 인증 값 (일반 영문 문장 "Basic setting", "token budget" 오탐 방지)
    s = s.replace(/\b(Bearer\s+)[^\s"',}\]\\]{10,}/gi, '$1[REDACTED]');
    s = s.replace(/((?:authorization(?:\\{0,4}["'])?\s*[:=]\s*(?:\\{0,4}["'])?\s*)(?:Bearer|Basic|Token|ApiKey)\s+)[^\s"',}\]\\]{6,}/gi, '$1[REDACTED]');
    // JSON/키-값 시크릿 (단일·다중 이스케이프된 JSON \"key\":\"val\", \\\"key\\\":\\\"val\\\" 및 따옴표 안 공백 포함 시크릿까지 차단, 일반 영문 문장 오탐 방지)
    const secretKeyAlt =
      '(?:\\bx-[a-z0-9_-]{0,24}(?:api[_-]?key|token|auth|secret|key)|\\brisu[_-]?auth|(?:anthropic|openai|proxy)[_-]?(?:api[_-]?key|key|token|secret|pass(?:word)?)|api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|id[_-]?token|session[_-]?token|bearer[_-]?token|client[_-]?secret|client[_-]?email|project[_-]?id|private[_-]?key(?:[_-]?id)?|set-cookie|cookie|secret|password|authorization)';
    // 1) 일반 따옴표(" / ')로 감싼 값(L0): 내부 이스케이프(\" / \\)를 원자적으로 소비(서로소 분기 O(n))하며 닫는 따옴표 직전까지 마스킹
    s = s.replace(
      new RegExp(`(${secretKeyAlt}(?:\\\\{0,4}["'])?\\s*[:=]\\s*(["']))(?!\\[REDACTED)(?:\\\\[^\\r\\n]|(?!\\2)[^\\\\\\r\\n]){4,4096}(\\2)`, 'gi'),
      '$1[REDACTED]$3'
    );
    // 1a) 1중 이스케이프 따옴표(\" / \', L1): 내부 이스케이프(\\\", \\\\)를 백슬래시 패리티 기준 서로소 분기로 선형 소비
    s = s.replace(
      new RegExp(
        `(${secretKeyAlt}(?:\\\\{0,4}["'])?\\s*[:=]\\s*(\\\\["']))(?!\\[REDACTED)(?:(?!\\2)(?:\\\\\\\\(?:\\\\\\\\|\\\\["']|[^\\\\\\r\\n])|\\\\(?![\\\\"'\\r\\n])[^\\r\\n]|[^\\\\\\r\\n])){4,4096}(\\2)`,
        'gi'
      ),
      '$1[REDACTED]$3'
    );
    // 1a-2) 다중 이스케이프 따옴표(\\\" 등, L2): 7-backslash 내부 따옴표(\\\\\\\")와 8-backslash(\\\\\\\\)를 원자 소비해 4+3 조기 종료 차단
    s = s.replace(
      new RegExp(
        `(${secretKeyAlt}(?:\\\\{0,4}["'])?\\s*[:=]\\s*(\\\\{2,4}["']))(?!\\[REDACTED)(?:(?!\\2)(?:\\\\{4}(?:\\\\{4}|\\\\{3}["']|[^\\\\\\r\\n])|(?!\\\\{4})\\\\{1,3}[^\\\\\\r\\n]|[^\\\\\\r\\n])){4,4096}(\\2)`,
        'gi'
      ),
      '$1[REDACTED]$3'
    );
    // 1b) 따옴표 감싼 단독 "token" / "auth" 비숫자 시크릿 값 (L0 / L1 / L2, 숫자 카운터 "token": 1024 나 일반 문장 token budget 오탐 방지)
    s = s.replace(
      /((?:\\{0,4}["'])(?:token|auth)(?:\\{0,4}["'])\s*:\s*(["']))(?!\[REDACTED|\d+\2)(?:\\[^\r\n]|(?!\2)[^\\\r\n]){6,4096}(\2)/gi,
      '$1[REDACTED]$3'
    );
    s = s.replace(
      /((?:\\{0,4}["'])(?:token|auth)(?:\\{0,4}["'])\s*:\s*(\\["']))(?!\[REDACTED|\d+\2)(?:(?!\2)(?:\\\\(?:\\\\|\\["']|[^\\\r\n])|\\(?![\\"'\r\n])[^\r\n]|[^\\\r\n])){6,4096}(\2)/gi,
      '$1[REDACTED]$3'
    );
    s = s.replace(
      /((?:\\{0,4}["'])(?:token|auth)(?:\\{0,4}["'])\s*:\s*(\\{2,4}["']))(?!\[REDACTED|\d+\2)(?:(?!\2)(?:\\{4}(?:\\{4}|\\{3}["']|[^\\\r\n])|(?!\\{4})\\{1,3}[^\\\r\n]|[^\\\r\n])){6,4096}(\2)/gi,
      '$1[REDACTED]$3'
    );
    // 2) 따옴표 없는 키-값 시크릿
    s = s.replace(
      new RegExp(`(${secretKeyAlt}\\s*[:=]\\s*)(?!\\[REDACTED|\\\\{0,4}["'])([^\\s"',}\\]\\\\]{4,})`, 'gi'),
      '$1[REDACTED]'
    );
    // 인증 정보(user@ 또는 user:pass@)가 포함된 HTTP/WS URL 마스킹 (단일·다중 JSON 이스케이프 슬래시 \/, \\/ 포함)
    s = s.replace(/(?:https?|wss?):\\{0,4}\/\\{0,4}\/[^/\s@\\]+@(?:\\{1,4}\/|[^\s"'<>\\])+/gi, '[REDACTED_CRED_URL]');
    // IPv6(IPv4-mapped/zone ID 포함)·언더스코어·유니코드·비표준 포트·다중 JSON 이스케이프 슬래시(\/, \\/) 포함 호스트별 사설 프록시 URL 마스킹 및 공식 API 쿼리 제거
    s = s.replace(
      /(https?|wss?):\\{0,4}\/\\{0,4}\/((?:\[[^\s/"'<>?#\[\]\\]+\]|[^\s/"'<>:?#\[\]\\]+)(?::[^\s/"'<>?#\[\]\\]+)?)(?:(?:\\{0,4}\/|[?#])(?:\\{1,4}\/|[^\s"'<>\\])*)?/gi,
      (whole, scheme, authority) => {
        if (/^wss?$/i.test(scheme)) return '[사설 URL 마스킹됨]';
        const masked = maskHostForShare(authority);
        return masked === authority ? whole.split(/[?#]/)[0] : '[사설 URL 마스킹됨]';
      }
    );
    // 스킴 없는 사설 터널·동적 DNS·프록시 호스트명 및 임의 비공식 host:port (Punycode TLD 및 비-ASCII 도메인 포함) 마스킹
    s = s.replace(
      /\b(?:[a-z0-9-]+\.)+(?:ts\.net|workers\.dev|trycloudflare\.com|ngrok(?:-free)?\.(?:io|app)|duckdns\.org|ddns\.net|nip\.io|sslip\.io|serveo\.net|loca\.lt|fly\.dev|onrender\.com|railway\.app|vercel\.app|pages\.dev|herokuapp\.com|local|internal|home\.arpa|code\.run)(?::\d{1,5})?(?:\/[^\s"'<>]*)?/gi,
      '[사설 호스트 마스킹됨]'
    );
    s = s.replace(
      /\b((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:[a-z]{2,24}|xn--[a-z0-9-]{2,24})):(\d{2,5})(?:\/[^\s"'<>]*)?/gi,
      (whole, host) => (maskHostForShare(host) === host ? whole : '[사설 호스트 마스킹됨]')
    );
    s = s.replace(
      /(^|[\s"'(\[=])((?:[a-z0-9\u00a1-\uffff-]+\.)+[a-z\u00a1-\uffff-]{2,24}):(\d{2,5})(?:\/[^\s"'<>]*)?/gi,
      (whole, lead, host) => (/[^\x00-\x7f]/.test(host) ? `${lead}[사설 호스트 마스킹됨]` : whole)
    );
    // 브래킷 IPv6 정식 IPv6 문법 검증 후 마스킹 -> [1:2:3]/[dead:beef:cafe]/[aa:bb:cc]/[09:5:32]/[18:44:07]/[:::]/[88276] 오탐 차단 및 ::ffff:사설IPv4 선행 손상 방지
    s = s.replace(
      /\[((?:[0-9a-fA-F]{0,4}:){2,8}[0-9a-fA-F]{0,4}|::ffff:(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d))(?:%[A-Za-z0-9._-]+)?\](?::\d{1,5})?(?:\/[^\s"'<>]*)?/gi,
      (whole, inner) => (isValidIpv6Address(inner) ? '[REDACTED_IPV6]' : whole)
    );
    // 베어 ::ffff:IPv4-mapped IPv6 (사설 IPv4 규칙보다 먼저 매칭해 ::ffff:[REDACTED_PRIVATE_IP] 찌꺼기 방지)
    s = s.replace(
      /(^|[\s"'(\[=])::ffff:(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?::\d{1,5})?(?:\/[^\s"'<>]*)?/gi,
      '$1[REDACTED_IPV6]'
    );
    // 사설/루프백/CGNAT/링크로컬 IPv4 + :port 또는 /path 동반 공인 IPv4 + 베어 IPv6 + localhost:port 마스킹
    s = s.replace(
      /\b(?:127(?:\.\d{1,3}){3}|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|169\.254(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])(?:\.\d{1,3}){2})(?::\d{1,5})?(?:\/[^\s"'<>]*)?\b/g,
      '[REDACTED_PRIVATE_IP]'
    );
    s = s.replace(
      /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?::\d{1,5}(?:\/[^\s"'<>]*)?|\/[^\s"'<>]+)/g,
      '[REDACTED_IP]'
    );
    s = s.replace(
      /(^|[\s"'(\[=])((?:[0-9a-fA-F]{1,4}:){2,7}[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){1,7}:(?:[0-9a-fA-F]{1,4}:){0,6}[0-9a-fA-F]{0,4}|::(?:[0-9a-fA-F]{1,4}:){0,6}[0-9a-fA-F]{1,4})(?:%[A-Za-z0-9._-]+)?(?:\/\d{1,3})?(?=$|[\s"',;)\]}]|\/)/g,
      (whole, lead, addr) => (isValidIpv6Address(addr) ? `${lead}[REDACTED_IPV6]` : whole)
    );
    s = s.replace(/\blocalhost:\d{1,5}(?:\/[^\s"'<>]*)?/gi, '[REDACTED_LOCALHOST]');
    // Vertex AI 등 GCP 프로젝트·엔드포인트·튜닝모델·명시적캐시 리소스 ID 경로 마스킹
    s = s.replace(/(\/projects\/)[^/\s"'<>]+(\/)/gi, '$1[PROJECT_ID]$2');
    s = s.replace(/(^|[\s"'(\[])(projects\/)[^/\s"'<>]+(\/)/gi, '$1$2[PROJECT_ID]$3');
    s = s.replace(/(\/endpoints\/)[^/\s"'<>?#]+/gi, '$1[ENDPOINT_ID]');
    s = s.replace(/(\/tunedModels\/)[^/\s"'<>?#]+/gi, '$1[TUNED_MODEL_ID]');
    s = s.replace(/(\/cachedContents\/)[^/\s"'<>?#]+/gi, '$1[CACHED_CONTENT_ID]');
    // 스니펫 절단으로 https:// 가 떨어져 나간 단독 쿼리 시크릿 마스킹
    s = s.replace(
      /([?&](?:key|api[_-]?key|apikey|token|access[_-]?token|auth|secret|password|sig|jwt|session)=)[^&\s"'<>]+/gi,
      '$1[REDACTED]'
    );
    return s;
  }

  // =========================================================================
  // 2. 요청 본문 분류 & 세그먼트 정규화 (URL 도메인 비의존)
  // =========================================================================

  function extractCacheControlMeta(obj) {
    if (!obj || typeof obj !== 'object') return { has: false, ttl: null };
    const cc = obj.cache_control || obj.cacheControl;
    if (!cc) return { has: false, ttl: null };
    const ttl = typeof cc === 'object' && cc.ttl ? String(cc.ttl) : '5m';
    return { has: true, ttl };
  }

  function flattenContentValue(val) {
    if (val == null) return { text: '', hasCachePoint: false, cacheTtl: null };
    if (typeof val === 'string') return { text: val, hasCachePoint: false, cacheTtl: null };
    if (Array.isArray(val)) {
      const parts = [];
      let hasCachePoint = false;
      let cacheTtl = null;
      for (const item of val) {
        if (item == null) continue;
        if (typeof item === 'string') {
          parts.push(item);
          continue;
        }
        if (typeof item === 'object') {
          const cc = extractCacheControlMeta(item);
          if (cc.has) {
            hasCachePoint = true;
            cacheTtl = cc.ttl || cacheTtl;
          }
          // Gemini thought 파트를 일반 text 분기보다 먼저 처리 (dead branch 해결)
          if (item.thought === true) {
            const sig = item.thoughtSignature ? `:sig=${fnv1aHex(String(item.thoughtSignature))}` : '';
            parts.push(`[thought${sig}:${String(item.text || '')}]`);
          } else if (typeof item.text === 'string') {
            const sig = item.thoughtSignature ? `[sig:${fnv1aHex(String(item.thoughtSignature))}]` : '';
            parts.push(`${item.text}${sig}`);
          } else if (typeof item.content === 'string') {
            parts.push(item.content);
          } else if (Array.isArray(item.content)) {
            const sub = flattenContentValue(item.content);
            if (sub.hasCachePoint) {
              hasCachePoint = true;
              cacheTtl = sub.cacheTtl || cacheTtl;
            }
            parts.push(sub.text);
          } else if (item.inlineData || item.inline_data) {
            const idata = item.inlineData || item.inline_data;
            const mime = idata.mimeType || idata.mime_type || 'bin';
            const dataStr = typeof idata.data === 'string' ? idata.data : '';
            parts.push(`[inlineData:${mime}:${sampleInlinePayloadHash(dataStr, mime)}]`);
          } else if (item.type === 'image_url' && item.image_url) {
            const u = typeof item.image_url === 'string' ? item.image_url : String(item.image_url.url || '');
            parts.push(`[image_url:${sampleInlinePayloadHash(u, 'image_url')}]`);
          } else if ((item.type === 'image' || item.type === 'document') && item.source) {
            const media = item.source.media_type || 'bin';
            const d = String(item.source.data || item.source.url || '');
            parts.push(`[${item.type}:${media}:${sampleInlinePayloadHash(d, media)}]`);
          } else if (item.functionCall || item.function_call) {
            parts.push(`[tool_call:${JSON.stringify(item.functionCall || item.function_call)}]`);
          } else if (item.functionResponse || item.function_response) {
            parts.push(`[tool_res:${JSON.stringify(item.functionResponse || item.function_response)}]`);
          } else if (item.type === 'tool_use' || item.type === 'tool_result') {
            parts.push(`[${item.type}:${JSON.stringify(item)}]`);
          } else {
            parts.push(JSON.stringify(item));
          }
        }
      }
      return { text: parts.join('\n'), hasCachePoint, cacheTtl };
    }
    if (typeof val === 'object') {
      const cc = extractCacheControlMeta(val);
      if (typeof val.text === 'string') return { text: val.text, hasCachePoint: cc.has, cacheTtl: cc.ttl };
      if (Array.isArray(val.parts)) {
        const sub = flattenContentValue(val.parts);
        return {
          text: sub.text,
          hasCachePoint: cc.has || sub.hasCachePoint,
          cacheTtl: cc.ttl || sub.cacheTtl,
        };
      }
      return { text: JSON.stringify(val), hasCachePoint: cc.has, cacheTtl: cc.ttl };
    }
    return { text: String(val), hasCachePoint: false, cacheTtl: null };
  }

  function extractModelFromUrl(url) {
    const s = String(url || '');
    const m = s.match(/\/models\/([^:/?]+)/i);
    return m ? m[1] : '';
  }

  function looksLikeLlmBody(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
    return Boolean(
      Array.isArray(obj.contents) ||
        (obj.contents && typeof obj.contents === 'object') ||
        Array.isArray(obj.messages) ||
        Array.isArray(obj.input) ||
        (typeof obj.input === 'string' && (obj.model || obj.instructions || obj.system_instruction))
    );
  }

  function unwrapPotentialProxyBody(parsed) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (looksLikeLlmBody(parsed)) return parsed;
    for (const key of ['payload', 'body', 'request', 'data', 'params', 'req']) {
      let sub = parsed[key];
      if (typeof sub === 'string') sub = safeJsonParse(sub);
      if (looksLikeLlmBody(sub)) return sub;
    }
    return null;
  }

  const KNOWN_PLUGIN_FAMILIES = [
    {
      slug: 'luchan',
      label: '그룹챗 루쨩',
      re: /\bneutral\s+discourse\s+turn-taking\s+router\b|\bextract\s+a\s+single\s+character\s+profile\s+from\s+a\s+multi-character\/simulation\s+card\b/i,
    },
    { slug: 'libra', label: 'LIBRA', re: /\blibra\b/i },
    { slug: 'gradia', label: 'GRADIA', re: /\bgradia\b/i },
    { slug: 'hayaku', label: 'HAYAKU', re: /\bhayaku\b/i },
    { slug: 'v5_analyzer', label: 'V5 분석기', re: /\bv\d+\s+analyzer\b|\banalyzer_catalog\b/i },
    { slug: 'dusk', label: 'Dusk', re: /\bdusk\b|\breturn\s+one\s+json\s+object\s+only\b/i },
    { slug: 'hypaplus', label: 'HypaPlus', re: /\bhypaplus\b|compress\s+and\s+summarize\s+the\s+log\s+into\s+structured\s+memory\s+records/i },
    { slug: 'jevarchive', label: 'JevArchive', re: /\bjevarchive\b/i },
    { slug: 'hypa', label: 'HypaMemory', re: /\bhypamemory\b/i },
    { slug: 'supa', label: 'SupaMemory', re: /\bsupamemory\b/i },
    { slug: 'hanurai', label: 'Hanurai', re: /\bhanurai\b/i },
    { slug: 'ac2_ad', label: 'AC2 AD', re: /<AD_IDENTITY\b/i },
    { slug: 'ac2', label: 'Archive Center', re: /\barchive\s*center\b/i },
    { slug: 'flashback', label: 'Flashback', re: /\bflashback\b/i },
    { slug: 'translate', label: '번역', re: /\btranslate\b|번역/i },
    { slug: 'emotion', label: '감정', re: /\bemotion\b|감정/i },
    { slug: 'summary', label: '요약', re: /\bsummariz|\bmemory\s+summar|요약|압축/i },
  ];

  function scrubDynamicTokens(str) {
    return String(str || '')
      .replace(/\r\n?/g, '\n')
      .replace(/\[Archive\s*Center:[^\n]*/gi, '[archive_center]')
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '#uuid')
      .replace(/\b[0-9a-f]{8,}\b/gi, (m) => (/[0-9]/.test(m) || m.length >= 12 ? '#h' : m))
      .replace(/\d+/g, '#')
      .toLowerCase()
      .replace(/[ \t]+/g, ' ')
      .trim();
  }

  function extractInstructionText(segments) {
    const segs = Array.isArray(segments) ? segments : [];
    const sysSegs = segs.filter((s) => s && s.role === 'system' && s.text);
    if (sysSegs.length > 0) {
      const fullSys = sysSegs.map((s) => s.text).join('\n');
      if (fullSys.length > 10000) {
        return `${fullSys.slice(0, 6000)}\n...\n${fullSys.slice(-4000)}`;
      }
      return fullSys;
    }
    const firstText = String(segs[0]?.text || '');
    const delimMatch = firstText.match(
      /\n\s*(?:---\s*\n\s*)?(?:#{1,3}\s*(?:conversation|chat\s*(?:log|history|transcript)|recent\s*(?:turns|dialogue)|대화\s*(?:내역|기록|로그)|최근\s*대화)|<(?:conversation|chat_history|transcript|recent_turns|dialogue)\b)/i
    );
    if (delimMatch && typeof delimMatch.index === 'number' && delimMatch.index > 0) {
      return firstText.slice(0, Math.min(2400, delimMatch.index));
    }
    // 1-seg 번역·요약 지시문이 "지시문:\n<대화 본문>" 형태인 경우 0번 줄 지시문까지만 추출 (RP 대사 분리 & 레인 파편화 방지)
    const directiveColonMatch = firstText.match(/^([^\n]{4,220}[:：])\r?\n/);
    if (directiveColonMatch) {
      return directiveColonMatch[1];
    }
    return firstText.slice(0, 2400);
  }

  function extractApiSchemaKeys(rawBodyObj) {
    if (!rawBodyObj || typeof rawBodyObj !== 'object') return [];
    const keys = new Set();
    const genCfg = rawBodyObj.generationConfig || rawBodyObj.generation_config || null;
    const rf = rawBodyObj.response_format || null;
    const schema =
      genCfg?.responseSchema ||
      genCfg?.response_schema ||
      genCfg?.responseJsonSchema ||
      genCfg?.response_json_schema ||
      rf?.json_schema?.schema ||
      rf?.json_schema ||
      null;
    if (schema && typeof schema === 'object') {
      if (typeof schema.name === 'string' && schema.name.trim()) {
        keys.add(`name:${schema.name.trim().slice(0, 32).toLowerCase()}`);
      }
      if (schema.properties && typeof schema.properties === 'object') {
        for (const k of Object.keys(schema.properties).sort().slice(0, 16)) {
          keys.add(String(k).trim().slice(0, 32).toLowerCase());
        }
      }
    }
    if (rawBodyObj.tool_choice && typeof rawBodyObj.tool_choice === 'object' && rawBodyObj.tool_choice.type === 'tool') {
      const tn = String(rawBodyObj.tool_choice.name || '').trim();
      if (tn) keys.add(`tool:${tn.slice(0, 32).toLowerCase()}`);
    }
    return [...keys].sort().slice(0, 16);
  }

  function extractPluginSignature(req, rawBodyObj) {
    const segs = Array.isArray(req?.segments) ? req.segments : [];
    const hasSystemSeg = segs.some((s) => s && s.role === 'system' && s.text);
    const firstSegText = String(segs[0]?.text || '');
    const instText = extractInstructionText(segs);
    const scrubbedInst = scrubDynamicTokens(instText);

    const familyProbe = instText.slice(0, 1200);
    let familySlug = 'aux';
    let familyLabel = '플러그인';
    for (const fam of KNOWN_PLUGIN_FAMILIES) {
      if (fam.re.test(familyProbe)) {
        familySlug = fam.slug;
        familyLabel = fam.label;
        break;
      }
    }

    const apiSchemaKeys = extractApiSchemaKeys(rawBodyObj);

    const structuralHeaders = [];
    const rawStructuralHeaders = [];
    const seenHdr = new Set();
    const allowStructuralBracketRe =
      /^(?:libra|lens|mode|task|category|schema|perspective|focus|analyzer|extractor|micro|v\d+|hypa|supa|hanurai|dusk|flashback|summary|translate|emotion|system|rule|contract|output|format|json|helper)\b/i;
    const scanLines = instText.split(/\r?\n/);
    for (let li = 0; li < scanLines.length; li++) {
      if (structuralHeaders.length >= 6) break;
      // user 전용(1-seg 등) 플러그인은 0번 줄 외 본문(RP 대화 발췌)에서 브래킷/헤딩 추출 전면 차단!
      if (!hasSystemSeg && li > 0) break;
      const line = scanLines[li].trim();
      if (line.length < 3 || line.length > 96) continue;
      if (/^\[(?:archive\s*center|cc:|thought|inlinedata|image|tool_|name:)/i.test(line)) continue;
      let extracted = '';
      let kind = 'hdr';
      let focusKey = '';
      const mFocus = line.match(
        /^(?:#{1,4}\s+)?(lens|mode|task|category|schema|perspective|focus|analyzer|target|domain|helper|역할|관점|렌즈)\s*[:：]\s*(.{2,64})/i
      );
      const mMd = !mFocus && line.match(/^#{1,4}\s+(.{2,72})/);
      const mBr = !mFocus && !mMd && line.match(/^\[([^\]\n]{2,72})\]/);
      const mXml = !mFocus && !mMd && !mBr && line.match(/^<([a-zA-Z][a-zA-Z0-9_-]{1,36})(?:\s[^>]*)?>/);
      if (mFocus) {
        focusKey = mFocus[1].trim().toLowerCase();
        extracted = mFocus[2].trim();
        kind = 'focus';
      } else if (mMd) {
        extracted = mMd[1].trim();
        kind = 'md';
      } else if (mBr && allowStructuralBracketRe.test(mBr[1].trim())) {
        extracted = mBr[1].trim();
        kind = 'bracket';
      } else if (mXml) {
        extracted = mXml[1].trim();
        kind = 'xml';
      }
      if (!extracted) continue;
      const norm = scrubDynamicTokens(extracted);
      if (!norm || seenHdr.has(norm)) continue;
      seenHdr.add(norm);
      structuralHeaders.push(norm);
      rawStructuralHeaders.push({ raw: extracted, norm, kind, focusKey });
    }

    const promptJsonKeys = [];
    if (apiSchemaKeys.length === 0 && hasSystemSeg) {
      const seenKeys = new Set();
      // 동적 <RP_REFERENCE> 참조 구간 제외 + 앞부분 정적 6KB에서 우선 수집(후미 동적 JSON 키로 인한 레인 파편화 방지) -> 정렬 후 상위 10개 고정!
      const jsonCleaned = instText.replace(/<RP_REFERENCE\b[\s\S]*?(?:<\/RP_REFERENCE>|$)/gi, ' ');
      const staticPrefix = jsonCleaned.slice(0, 6000);
      const collectKeysFrom = (src) => {
        const keyRe = /"([a-zA-Z_][a-zA-Z0-9_]{1,32})"\s*:/g;
        let m;
        while ((m = keyRe.exec(src)) !== null && seenKeys.size < 64) {
          const k = m[1].toLowerCase();
          if (!seenKeys.has(k)) seenKeys.add(k);
        }
      };
      collectKeysFrom(staticPrefix);
      if (seenKeys.size === 0 && jsonCleaned.length > 6000) {
        collectKeysFrom(jsonCleaned.slice(6000));
      }
      promptJsonKeys.push(...[...seenKeys].sort().slice(0, 10));
    }

    const segCount = segs.length;
    const segShapeClass = segCount <= 1 ? '1seg' : segCount === 2 ? '2seg' : 'multi';

    const hasDiscriminator =
      apiSchemaKeys.length > 0 || structuralHeaders.length > 0 || promptJsonKeys.length > 0;
    const hasUserDelim =
      !hasSystemSeg &&
      /\n\s*(?:---\s*\n\s*)?(?:#{1,3}\s*(?:conversation|chat\s*(?:log|history|transcript)|recent\s*(?:turns|dialogue)|대화\s*(?:내역|기록|로그)|최근\s*대화)|<(?:conversation|chat_history|transcript|recent_turns|dialogue)\b)/i.test(
        firstSegText
      );
    const hasUserColonDirective = !hasSystemSeg && /^([^\n]{4,220}[:：])\r?\n/.test(firstSegText);
    const isOneSegUserOnlyFallback =
      !hasSystemSeg && segCount <= 1 && !hasUserDelim && !hasUserColonDirective && !hasDiscriminator;
    let normInstFullHash;
    if (isOneSegUserOnlyFallback) {
      // 1-seg user-only fallback without delimiter/colon/header: cap hash input to first non-empty line (max 200 chars)
      const firstNonEmptyLine = firstSegText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.length > 0);
      normInstFullHash = fnv1aHex(scrubDynamicTokens((firstNonEmptyLine || firstSegText).slice(0, 200)));
    } else {
      normInstFullHash = fnv1aHex(scrubbedInst);
    }
    const discriminatorHash = fnv1aHex(
      JSON.stringify({
        f: familySlug,
        ak: apiSchemaKeys,
        sh: structuralHeaders,
        pk: promptJsonKeys,
        sc: segShapeClass,
      })
    );
    const templateKey = hasDiscriminator
      ? `tpl:${familySlug}:${discriminatorHash}`
      : `tpl:${familySlug}:${fnv1aHex(`${segShapeClass}|${normInstFullHash}`)}`;

    const staticChunks = new Set();
    for (const rawLine of scrubbedInst.split('\n')) {
      if (staticChunks.size >= 64) break;
      const pieces = rawLine.length > 200 ? rawLine.split(/(?<=[.!?。])\s+/) : [rawLine];
      for (const p of pieces) {
        if (staticChunks.size >= 64) break;
        const t = p.trim();
        if (t.length >= 18 && t.length <= 240) {
          staticChunks.add(fnv1aHex(t));
        }
      }
    }

    let payloadText = '';
    if (segCount >= 2) {
      for (let i = 1; i < segCount; i++) {
        const s = segs[i];
        if (!s || s.role === 'system' || s.role === 'tools' || s.role === 'explicit_cache') continue;
        const txt = String(s.text || '');
        if (txt.length >= payloadText.length) payloadText = txt;
      }
      if (!payloadText) payloadText = String(segs[segCount - 1]?.text || '');
    }
    const userContextHash = payloadText ? sampleHash(payloadText) : '';
    const userContextEstTokens = payloadText ? estimateTokens(payloadText) : 0;

    // 안전한 구조적 표시명 도출 (user-only 본문 및 임의 브래킷 RP 대사 절대 미사용!)
    let subLabel = '';
    const isGenericBanner = (raw) =>
      /^(?:libra\s+lens\s+analyzer|non-canonical\s+perspective|v\d+\s+analyzer|system|instructions?|rules?|guidelines?|output\s+format|response\s+contract)$/i.test(
        String(raw || '')
          .replace(/[—–\-|:/]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      );
    const cleanSub = (s) => {
      const cleaned = redactSensitiveText(String(s || ''))
        .replace(/^(?:lens|mode|task|category|schema|perspective|focus|analyzer|target|domain|helper|역할|관점|렌즈)\s*[:：-]\s*/i, '')
        .replace(/[#\[\]<>`]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      return safeSlice(cleaned, 24);
    };

    const isSafeStructuralFocusLabel = (raw, focusKey) => {
      const t = String(raw || '').trim();
      if (!t || t.length < 2 || t.length > 24) return false;
      if (/[.!?。,"'“”‘’()\[\]{};]/.test(t)) return false;
      if (
        /(?:너는|당신은|당신|나는|그녀는|그는|자네는|you\s+are|your\s+role|act\s+as|play\s+as|\bmaid\b|\bbutler\b|\bmaster\b|\blady\b|\blord\b|메이드|집사|주인님|소녀|소년|이다$|입니다$|한다$|하라$)/i.test(
          t
        )
      ) {
        return false;
      }
      const isSlashTaxonomy = /^[가-힣a-z0-9_-]{1,12}(?:[\/·][가-힣a-z0-9_-]{1,12}){1,2}$/i.test(t);
      const isStrictFocusKey =
        focusKey === '역할' || focusKey === 'target' || focusKey === 'domain' || focusKey === '관점';
      if (isStrictFocusKey) {
        // High-risk persona/setting keys: allow ONLY explicit slash taxonomy or single-token technical plugin keyword
        if (isSlashTaxonomy) return true;
        return (
          /^[a-z0-9][a-z0-9_.-]{2,23}$/i.test(t) &&
          /(?:analyzer|extractor|summarizer|lens|schema|contract|classifier|translator|tagger|memory|emotion|helper|micro)/i.test(
            t
          )
        );
      }
      const isShortAscii = /^[a-z0-9][a-z0-9_/:.-]{1,23}(?:\s+[a-z0-9_/:.-]{1,12})?$/i.test(t);
      if (isShortAscii) return true;
      const isKoreanTaxonomy = /^[가-힣a-z0-9][가-힣a-z0-9/_-]{0,15}(?:[\/·][가-힣a-z0-9/_-]{1,12}){0,2}$/i.test(t);
      return isKoreanTaxonomy;
    };

    if (hasSystemSeg) {
      const focusCand = rawStructuralHeaders.find(
        (h) => h.kind === 'focus' && !isGenericBanner(h.raw) && isSafeStructuralFocusLabel(h.raw, h.focusKey)
      );
      if (focusCand) {
        subLabel = cleanSub(focusCand.raw);
      } else if (familySlug === 'libra' && /\bmicro\b/i.test(instText.slice(0, 600))) {
        subLabel = '마이크로';
      } else if (apiSchemaKeys.length > 0) {
        subLabel = cleanSub(apiSchemaKeys.slice(0, 2).join(','));
      } else {
        const safeStructuralMd = rawStructuralHeaders.find(
          (h) =>
            h.kind === 'md' &&
            !isGenericBanner(h.raw) &&
            /^(?:[a-z0-9 _/:.-]{3,36})$/i.test(h.raw) &&
            /\b(?:analyzer|extractor|summarizer|lens|helper|schema|contract|mode|card|tagger|translator|classifier)\b/i.test(h.raw)
        );
        if (safeStructuralMd) {
          subLabel = cleanSub(safeStructuralMd.raw);
        }
      }
    } else if (apiSchemaKeys.length > 0) {
      subLabel = cleanSub(apiSchemaKeys.slice(0, 2).join(','));
    }

    const displayName = subLabel && subLabel.toLowerCase() !== familyLabel.toLowerCase() ? `${familyLabel} · ${subLabel}` : familyLabel;

    return {
      hasSystemSeg,
      instText,
      normInstFullHash,
      familySlug,
      familyLabel,
      subLabel,
      displayName,
      apiSchemaKeys,
      structuralHeaders,
      promptJsonKeys,
      segShapeClass,
      hasDiscriminator,
      discriminatorHash,
      templateKey,
      staticChunks,
      userContextHash,
      userContextEstTokens,
      subHash8: fnv1aHex(`${discriminatorHash}|${normInstFullHash}`).slice(0, 8),
    };
  }

  function detectExplicitPluginPrompt(segments, totalChars, assistantTurns, instText) {
    const hasSystemSeg = Array.isArray(segments) && segments.some((s) => s && s.role === 'system' && s.text);
    const head600 = String((hasSystemSeg ? instText : segments[0]?.text) || instText || '').slice(0, 600);
    const tailSeg = segments[segments.length - 1];
    const tailText = String(tailSeg?.text || '');
    const tailTrim = tailText.trim();
    const tailHead = tailTrim.slice(0, 320);
    const checkNegated = (s) => /번역\s*(?:하지\s*말|금지|기\s*(?:투|말투))|요약\s*(?:하지\s*말|금지)/i.test(s);

    // Tier 4A: 작업 지시 앵커가 포함된 명시적 플러그인 헤더 (길이 무관, bare HypaMemory/Archive Center/turn_reference 오탐 방지!)
    const byte0Patterns = [
      /^\s*you\s+are\s+a\s+neutral\s+discourse\s+turn-taking\s+router\s+for\s+a\s+multi-character\s+chat\b/i,
      /^\s*you\s+extract\s+a\s+single\s+character\s+profile\s+from\s+a\s+multi-character\/simulation\s+card\b/i,
      /^\s*you\s+are\s+executing\s+an\s+internal\s+libra\s+long-term-memory\s+analysis\s+pipeline\b/i,
      /^\s*\[?\s*libra\b[\s\S]{0,80}\b(?:lens|analyzer|micro|extractor|non-canonical|synthesizer)\b/i,
      /^\s*\[[^\]\n]{2,64}\b(?:lens\s+analyzer|non-canonical\s+perspective|scene\s+analyzer|memory\s+extractor|ltm\s+analyzer)\b/i,
      /^\s*#?\s*(?:v\d+\s+)?analyzer\b[\s\S]{0,160}(?:analyzer_catalog|response_contract|scene\s+evidence)/i,
      /^\s*#?\s*(?:image\s+prompt\s+generator|danbooru\s+tag\s+generator|illustration\s+prompt\s+analyzer)\b/i,
      /^\s*#{1,3}\s*(?:hypamemory|supamemory|hanurai|hypaplus)\s+(?:summarizer|summary|extractor|compressor)\b/i,
      /^\s*#\s*system\s+role[\s\S]{0,220}compress\s+and\s+summarize\s+the\s+log\s+into\s+structured\s+memory\s+records/i,
      /^\s*<AD_IDENTITY\b[^>]*>/i,
    ];
    for (const re of byte0Patterns) {
      if (re.test(head600)) {
        return { matched: true, atByte0: true, reason: 'explicit_header' };
      }
    }

    const anchoredHeaderPatterns = [
      /\banalyzer_catalog\s*\/\s*response_contract\b/i,
      /(?:summarize|extract|compress|condense|update\s+memory|요약|압축|기억\s*추출)[\s\S]{0,80}\b(?:hypamemory|supamemory|hanurai)\b/i,
      /\b(?:hypamemory|supamemory|hanurai)\b[\s\S]{0,40}(?:summarizer|summarize|extractor|compressor|요약기|요약\s*(?:하라|해\s*줘|해\s*주세요|하십시오))/i,
    ];
    for (const re of anchoredHeaderPatterns) {
      if (re.test(head600)) {
        return { matched: true, atByte0: false, reason: 'explicit_header' };
      }
    }

    // JSON-only 지시문은 멀티턴 JSON TRPG 메인 RP(assistantTurns >= 2) 보호를 위해 assistantTurns < 2 가드 적용
    if ((assistantTurns || 0) < 2) {
      const jsonOnlyPatterns = [
        /\breturn\s+(?:one\s+)?(?:valid\s+)?json\s+(?:object|array)?\s*only\b/i,
        /^\s*(?:output\s+only\s+valid\s+json|return\s+json\s+only|오직\s*json만)\b/i,
      ];
      for (const re of jsonOnlyPatterns) {
        if (re.test(head600)) {
          return { matched: true, atByte0: false, reason: 'explicit_header' };
        }
      }
    }

    // Tier 4B: 번역 / 요약 / 감정 작업 지시 패턴 (한국어 일상 RP 대사 오탐 차단을 위해 명시적 명령형 어미/프레이밍 요구)
    const strongAuxPatterns = [
      /^\s*(?:please\s+)?translate\s+(?:the\s+following|this|above|into)\b/i,
      /^\s*(?:다음(?:의)?\s*(?:텍스트|문장|대화|글)|아래\s*(?:텍스트|문장|대화)).{0,24}번역/i,
      /^\s*번역(?:해\s*줘|해\s*주세요|하십시오|하라| 결과만)/i,
      /^\s*(?:please\s+)?summarize\s+(?:the\s+)?(?:conversation|chat|following|previous|story)/i,
      /^\s*(?:다음\s*)?(?:대화|내용|스토리|기억|장기기억).{0,28}(?:요약|압축)(?:해\s*줘|해\s*주세요|하십시오|하라|해라|해서\s*출력)/i,
      /^\s*(?:장기기억\s*요약|대화\s*로그를.{0,24}(?:요약|압축)(?:해\s*줘|해\s*주세요|하십시오|하라|해라)?)/i,
      /(?:^|\n)\s*memory\s+summar(?:y|izer|ize)\b/i,
      /^\s*(?:choose\s+(?:one\s+)?emotion|return\s+only\s+(?:the\s+)?emotion|감정\s*(?:태그만|분류만))/i,
      /(?:output|return|reply|출력|응답|반환).{0,20}(?:one\s+emotion|감정\s*(?:태그만|분류만|하나만))/i,
    ];

    const allowHeadTaskCheck = assistantTurns === 0 || (segments.length <= 3 && totalChars < 18000);
    if (allowHeadTaskCheck && !checkNegated(head600)) {
      for (const re of strongAuxPatterns) {
        if (re.test(head600)) {
          return { matched: true, atByte0: false, reason: 'task_prompt' };
        }
      }
    }

    // 멀티턴 말미 명령 체크: assistantTurns >= 1일 때는 순수 명령형 요약/번역 지시문(인용 대화·서술 배제)만 포착
    // 안쨩 자신이 보정 주입한 꼬리/로어북 블록은 절대 보조 플러그인 tail_command로 오탐하지 않음!
    const isAnchanAssistTail =
      tailTrim.includes('[An-chan Context Reference') ||
      tailTrim.includes('[Lorebook Reference — world/character context anchored to this turn');
    const isStrictStandaloneTailCommand =
      !/["“”'‘’]/.test(tailTrim) &&
      /^(?:please\s+)?(?:translate|summarize)\b|^(?:다음|아래).{0,28}(?:번역|요약|압축)(?:해\s*줘|해\s*주세요|하십시오|하라|해라)|^(?:장기기억\s*요약|대화\s*로그를)|^(?:choose\s+(?:one\s+)?emotion\b|return\s+only\s+(?:the\s+)?emotion\b|감정\s*(?:태그만|분류만)\s*(?:출력|응답|반환))/i.test(
        tailHead
      );
    const isShortTailCommand =
      !isAnchanAssistTail &&
      tailSeg &&
      (tailSeg.role === 'user' || tailSeg.role === 'system') &&
      tailTrim.length > 0 &&
      tailTrim.length < 320 &&
      (assistantTurns === 0 ||
        (tailSeg.role === 'system' && assistantTurns < 2) ||
        isStrictStandaloneTailCommand);
    const allowTailTaskCheck = !isAnchanAssistTail && ((assistantTurns === 0 && segments.length <= 2) || isShortTailCommand);
    if (allowTailTaskCheck && !checkNegated(tailHead)) {
      for (const re of strongAuxPatterns) {
        if (re.test(tailHead)) {
          return { matched: true, atByte0: false, reason: 'tail_command' };
        }
      }
    }

    return { matched: false, atByte0: false, reason: null };
  }

  function detectApiStructuredContract(body, format, segmentCount) {
    if (!body || typeof body !== 'object') return false;
    if (
      body.response_format &&
      typeof body.response_format === 'object' &&
      (body.response_format.type === 'json_object' || body.response_format.type === 'json_schema')
    ) {
      return true;
    }
    const genCfg = body.generationConfig || body.generation_config || null;
    if (genCfg && typeof genCfg === 'object') {
      const mime = String(genCfg.responseMimeType || genCfg.response_mime_type || '').toLowerCase();
      if (
        mime === 'application/json' ||
        mime === 'text/x.enum' ||
        genCfg.responseSchema ||
        genCfg.response_schema ||
        genCfg.responseJsonSchema ||
        genCfg.response_json_schema
      ) {
        return true;
      }
    }
    if (
      format === 'anthropic' &&
      body.tool_choice &&
      typeof body.tool_choice === 'object' &&
      body.tool_choice.type === 'tool' &&
      segmentCount <= 4
    ) {
      return true;
    }
    return false;
  }

  function getLaneOverrideRole(laneOverrides, templateKey) {
    if (!laneOverrides || typeof laneOverrides !== 'object' || !templateKey) return null;
    const raw = laneOverrides[templateKey];
    if (!raw) return null;
    const role = typeof raw === 'string' ? raw : raw.role;
    return role === 'main' || role === 'plugin' ? role : null;
  }

  function resolveLaneClassification(req, ignoredModels, laneOverrides) {
    // Tier 0: Per-lane manual override (같은 모델에서도 레인 단위 지정 우선)
    const overrideRole = getLaneOverrideRole(laneOverrides, req.templateKey);
    if (overrideRole === 'main') {
      return {
        laneKind: 'main',
        isLikelyMain: true,
        isAutoAux: false,
        isIgnoredByUser: false,
        auxReason: 'manual_main',
        overrideRole: 'main',
      };
    }
    if (overrideRole === 'plugin') {
      return {
        laneKind: 'plugin',
        isLikelyMain: false,
        isAutoAux: true,
        isIgnoredByUser: false,
        auxReason: 'manual_plugin',
        overrideRole: 'plugin',
      };
    }

    // Tier 1: Legacy model-level ignoredModels (ignoredAuxHistory + causeCode: 'aux_call' 호환 유지)
    const isIgnoredByUser = Array.isArray(ignoredModels) && ignoredModels.includes(req.model);
    if (isIgnoredByUser) {
      return {
        laneKind: 'ignored_aux',
        isLikelyMain: false,
        isAutoAux: Boolean(req.explicitPluginMatch || (req.hasStructuredContract && req.assistantTurns < 2)),
        isIgnoredByUser: true,
        auxReason: 'ignored_model',
        overrideRole: null,
      };
    }

    // Tier 2: Hard stateful Main anchor (previous_interaction_id / previous_response_id)
    if (req.hasPrevResp && !req.explicitHeaderAtByte0) {
      return {
        laneKind: 'main',
        isLikelyMain: true,
        isAutoAux: false,
        isIgnoredByUser: false,
        auxReason: null,
        overrideRole: null,
      };
    }

    // Tier 3: API structured contract (assistantTurns < 2 가드로 멀티턴 JSON TRPG 메인 RP 보호)
    if (req.hasStructuredContract && (req.assistantTurns || 0) < 2) {
      return {
        laneKind: 'plugin',
        isLikelyMain: false,
        isAutoAux: true,
        isIgnoredByUser: false,
        auxReason: 'structured_contract',
        overrideRole: null,
      };
    }

    // Tier 4: Task-anchored explicit plugin headers & tail summary/translate commands
    if (req.explicitPluginMatch) {
      return {
        laneKind: 'plugin',
        isLikelyMain: false,
        isAutoAux: true,
        isIgnoredByUser: false,
        auxReason: req.explicitPluginReason || 'explicit_header',
        overrideRole: null,
      };
    }

    return {
      laneKind: 'main',
      isLikelyMain: true,
      isAutoAux: false,
      isIgnoredByUser: false,
      auxReason: null,
      overrideRole: null,
    };
  }

  const STD_LLM_URL_RE =
    /(?::(?:stream)?generateContent\b|\/v1(?:beta)?\/(?:chat\/completions|messages|responses|interactions)\b|\/models\/[^/?#]+:(?:stream)?generateContent\b)/i;

  function detectNonChatMediaType(parsed0, bodyCandidate, urlStr, model) {
    const u = String(urlStr || '');
    const m = String(model || '');
    // 1) URL 경로 기반 빠른 판별 (unwrapPotentialProxyBody보다 먼저 실행되어 :embedContent/:countTokens 등 오카운트 차단)
    if (/\/embeddings?\b|:embedContent\b|:batchEmbedContents\b/i.test(u)) return 'embedding';
    if (/\/rerank\b/i.test(u)) return 'rerank';
    if (/:countTokens\b|\/count_tokens\b/i.test(u)) return 'count_tokens';
    if (/image\.novelai\.net|\/generate-image\b|\/images\/(?:generations|edits|variations)\b/i.test(u)) return 'image';
    if (/\/audio\//i.test(u)) return 'audio';
    if (/\/moderations\b/i.test(u)) return 'moderation';

    // 2) 모델명 기반 판별
    if (/embedding|text-embedding|bge-|e5-|voyage-|jina-embed/i.test(m)) return 'embedding';
    if (/\brerank/i.test(m)) return 'rerank';
    if (/nai-diffusion|stable-diffusion|sdxl|dall-e|gpt-image|imagen|midjourney|flux/i.test(m)) return 'image';
    if (/whisper|tts-/i.test(m)) return 'audio';

    // 3) 요청 본문 형태 기반 판별 (프록시 경유 시 URL이 /relay여도 정확히 제외)
    const b = bodyCandidate && typeof bodyCandidate === 'object' ? bodyCandidate : parsed0 && typeof parsed0 === 'object' ? parsed0 : null;
    if (!b || Array.isArray(b)) return null;

    if (
      !Array.isArray(b.messages) &&
      !Array.isArray(b.contents) &&
      ((b.action && /^(?:generate|img2img|infill)$/i.test(String(b.action))) ||
        (b.parameters &&
          typeof b.parameters === 'object' &&
          ('sampler' in b.parameters || 'steps' in b.parameters || 'negative_prompt' in b.parameters || 'width' in b.parameters)))
    ) {
      return 'image';
    }
    if (
      Array.isArray(b.input) &&
      b.input.length > 0 &&
      b.input.every((x) => typeof x === 'string') &&
      !b.instructions &&
      !b.system_instruction &&
      !b.previous_response_id &&
      !b.previous_interaction_id
    ) {
      return 'embedding';
    }
    if (
      typeof b.input === 'string' &&
      !b.instructions &&
      !b.system_instruction &&
      !b.previous_response_id &&
      !b.previous_interaction_id &&
      (b.encoding_format !== undefined || b.dimensions !== undefined)
    ) {
      return 'embedding';
    }
    if (
      !b.contents &&
      !b.messages &&
      !b.input &&
      ((b.content && typeof b.content === 'object' && Array.isArray(b.content.parts) && (b.taskType || b.outputDimensionality || /embed/i.test(m))) ||
        (Array.isArray(b.requests) && b.requests.length > 0 && b.requests[0] && b.requests[0].content && /embed/i.test(String(b.requests[0].model || m))))
    ) {
      return 'embedding';
    }
    if (typeof b.query === 'string' && Array.isArray(b.documents)) {
      return 'rerank';
    }
    if (
      Array.isArray(b.prompt_chat) &&
      !Array.isArray(b.contents) &&
      !Array.isArray(b.messages) &&
      b.input === undefined &&
      (/^plugin:\/\//i.test(u) ||
        (!STD_LLM_URL_RE.test(u) &&
          (b.mode !== undefined || b.structured_output !== undefined || b.max_tokens !== undefined)))
    ) {
      return 'plugin_bridge';
    }
    if (
      !Array.isArray(b.contents) &&
      !Array.isArray(b.messages) &&
      Array.isArray(b.events) &&
      (typeof b.contract === 'string' || typeof b.plugin_version === 'string' || b.dropped_before !== undefined)
    ) {
      return 'plugin_telemetry';
    }
    return null;
  }

  function classifyPocketRisuStructuralFallback(rawBody, urlStr, ignoredModels, laneOverrides) {
    if (!hasPocketRisuOmittedMarker(rawBody)) return null;
    const trimmedStart = rawBody.trimStart();
    if (!trimmedStart.startsWith('{')) return null;

    const head = rawBody.slice(0, 8192);
    const tail = rawBody.length > 8192 ? rawBody.slice(-4096) : '';
    const modelMatch =
      head.match(/"model"\s*:\s*"([^"\r\n]{1,120})"/i) || tail.match(/"model"\s*:\s*"([^"\r\n]{1,120})"/i);
    const modelHint = String((modelMatch ? modelMatch[1] : '') || extractModelFromUrl(urlStr) || '').trim();

    const mediaType = detectNonChatMediaType(null, null, urlStr, modelHint);
    if (mediaType) {
      return { kind: 'ignored_media', mediaType };
    }

    const hasContentsKey = /"contents"\s*:\s*[\[{]/.test(head);
    const hasSysInstKey = /"(?:systemInstruction|system_instruction)"\s*:\s*[\[{"']/.test(head);
    const hasMessagesKey = /"messages"\s*:\s*\[/.test(head);
    const hasInputKey = /"input"\s*:\s*[\["]/.test(head);
    const hasAnthropicKey = /"anthropic_version"\s*:|"system"\s*:\s*[\["]/.test(head);

    // 헤드 기반 비채팅 구조 배제 (프록시 경유 시 URL이 일반 릴레이여도 오수용 차단)
    if (!hasContentsKey && !hasMessagesKey) {
      if (
        !hasInputKey &&
        /"prompt_chat"\s*:\s*\[/.test(head) &&
        (/^plugin:\/\//i.test(urlStr) ||
          (!STD_LLM_URL_RE.test(urlStr) &&
            /"(?:mode|structured_output|max_tokens)"\s*:/.test(`${head}\n${tail}`)))
      ) {
        return { kind: 'ignored_media', mediaType: 'plugin_bridge' };
      }
      if (/"query"\s*:\s*"/.test(head) && /"documents"\s*:\s*\[/.test(head)) {
        return { kind: 'ignored_media', mediaType: 'rerank' };
      }
      if (/"parameters"\s*:\s*\{/.test(head) && /"(?:sampler|steps|negative_prompt|width)"\s*:/.test(head)) {
        return { kind: 'ignored_media', mediaType: 'image' };
      }
      if (
        hasInputKey &&
        !/"(?:instructions|system_instruction|previous_response_id|previous_interaction_id)"\s*:/.test(head) &&
        /"(?:encoding_format|dimensions)"\s*:/.test(head)
      ) {
        return { kind: 'ignored_media', mediaType: 'embedding' };
      }
    }

    const isStdLlmUrl = STD_LLM_URL_RE.test(urlStr);
    const hasLlmModelHint = Boolean(
      modelHint &&
        /(?:gemini|claude|opus|sonnet|haiku|gpt-|o[134]-|deepseek|qwen|llama|mistral|grok|kimi|glm|minimax)/i.test(modelHint)
    );

    if (!hasContentsKey && !hasSysInstKey && !hasMessagesKey && !hasInputKey && !isStdLlmUrl && !hasLlmModelHint) {
      return null;
    }

    let format = 'unknown';
    if (hasContentsKey || hasSysInstKey || /generateContent/i.test(urlStr)) {
      format = 'gemini';
    } else if (hasMessagesKey || /\/chat\/completions\b|\/v1\/messages\b/i.test(urlStr)) {
      const isOpenAIChatEndpoint = /\/chat\/completions\b/i.test(urlStr);
      const isAnthropicEndpoint = /\/v1\/messages\b/i.test(urlStr);
      const looksAnthropic =
        !isOpenAIChatEndpoint &&
        (hasAnthropicKey || isAnthropicEndpoint || (/claude|opus|sonnet|haiku/i.test(modelHint) && !modelHint.includes('/')));
      format = looksAnthropic ? 'anthropic' : 'openai';
    } else if (hasInputKey || /\/responses\b|\/interactions\b/i.test(urlStr)) {
      const isGeminiInteractions =
        /\/interactions\b/i.test(urlStr) ||
        /"(?:system_instruction|previous_interaction_id|generation_config)"\s*:/.test(head);
      format = isGeminiInteractions ? 'gemini_interactions' : 'openai_responses';
    } else if (/gemini/i.test(modelHint)) {
      format = 'gemini';
    } else if (/claude|opus|sonnet|haiku/i.test(modelHint) && !modelHint.includes('/')) {
      format = 'anthropic';
    } else {
      format = 'openai';
    }

    const modelName = modelHint || 'unknown';
    const streamRequested =
      /"stream"\s*:\s*true\b/i.test(head) || /"stream"\s*:\s*true\b/i.test(tail) || /streamGenerateContent/i.test(urlStr);
    const hasExplicitCache = /"(?:cachedContent|cached_content)"\s*:/.test(head);
    const ccMatches = `${head}\n${tail}`.match(/"(?:cache_control|cacheControl)"\s*:/g);
    const cacheBreakpointCount = ccMatches ? ccMatches.length : 0;
    const cacheControlCount = cacheBreakpointCount + (hasExplicitCache ? 1 : 0);
    const hasPrevResp = /"(?:previous_response_id|previous_interaction_id)"\s*:/.test(head);
    const bodyHash = fnv1aHex(
      `${format}|${modelName}|truncated|${rawBody.length}|${fnv1aHex(head.slice(0, 1024))}|${fnv1aHex(tail.slice(-1024))}`
    );
    const systemHash = `truncated:${fnv1aHex(head.slice(0, 512))}`;
    const emptyPluginSig = {
      templateKey: '',
      displayName: '',
      familySlug: 'unknown',
      familyLabel: '',
      instText: '',
      normInstFullHash: '',
      hasDiscriminator: false,
      userContextHash: '',
      userContextEstTokens: 0,
    };

    const baseReq = {
      format,
      model: modelName,
      streamRequested,
      cacheControlCount,
      cacheBreakpointCount,
      hasExplicitCache,
      cacheRetention: null,
      cacheControlTtl: null,
      lastBpIdx: -1,
      segments: [],
      segmentCount: 0,
      totalChars: rawBody.length,
      estTokens: Math.max(1, Math.round(rawBody.length / 4)),
      systemHash,
      bodyHash,
      assistantTurns: 0,
      hasPrevResp,
      hasStructuredContract: false,
      explicitPluginMatch: false,
      explicitHeaderAtByte0: false,
      explicitPluginReason: null,
      templateKey: '',
      pluginSig: emptyPluginSig,
      rawMeta: null,
      bodyTruncated: 'structural',
      truncatedRawOnly: true,
    };

    const cls = resolveLaneClassification(baseReq, ignoredModels, laneOverrides);
    return {
      kind: 'llm',
      req: {
        ...baseReq,
        ...cls,
      },
    };
  }

  function isOAuth2TokenFormBody(rawBody) {
    if (typeof rawBody !== 'string') return false;
    const trimmed = rawBody.trim();
    if (!trimmed || trimmed.length < 12 || /\s/.test(trimmed) || !trimmed.includes('=')) return false;
    const pairs = trimmed.split('&');
    let hasOAuthGrantType = false;
    for (let i = 0; i < pairs.length; i++) {
      const part = pairs[i];
      const eqIdx = part.indexOf('=');
      if (eqIdx <= 0) return false;
      const rawKey = part.slice(0, eqIdx);
      const rawVal = part.slice(eqIdx + 1);
      if (!/^[A-Za-z0-9_.\-\[\]%]+$/.test(rawKey)) return false;
      if (rawKey.toLowerCase() === 'grant_type') {
        let decodedVal = rawVal;
        try {
          decodedVal = decodeURIComponent(rawVal.replace(/\+/g, ' '));
        } catch {
          decodedVal = rawVal;
        }
        const normVal = decodedVal.trim().toLowerCase();
        if (
          normVal === 'refresh_token' ||
          normVal === 'client_credentials' ||
          normVal === 'authorization_code' ||
          normVal === 'password' ||
          /^urn:ietf:params:oauth:grant-type:[a-z0-9._-]+$/.test(normVal)
        ) {
          hasOAuthGrantType = true;
        }
      }
    }
    return hasOAuthGrantType;
  }

  function classifyFetchLogEntry(rawBody, url, ignoredModels, laneOverrides) {
    const urlStr = String(url || '');
    let bodyTruncated = null;
    let parsed0 = safeJsonParse(rawBody);
    if (!parsed0 && hasPocketRisuOmittedMarker(rawBody)) {
      const repaired = repairPocketRisuTruncatedJson(rawBody);
      if (repaired) {
        parsed0 = repaired.parsed;
        bodyTruncated = 'repaired';
      } else {
        const structural = classifyPocketRisuStructuralFallback(rawBody, urlStr, ignoredModels, laneOverrides);
        if (structural) return structural;
      }
    }
    const body = unwrapPotentialProxyBody(parsed0);
    let innerCandidate = body;
    if (!innerCandidate && parsed0 && typeof parsed0 === 'object' && !Array.isArray(parsed0)) {
      for (const k of ['payload', 'body', 'request', 'data', 'params', 'req']) {
        let sub = parsed0[k];
        if (typeof sub === 'string') sub = safeJsonParse(sub);
        if (sub && typeof sub === 'object' && !Array.isArray(sub)) {
          innerCandidate = sub;
          break;
        }
      }
      if (!innerCandidate) innerCandidate = parsed0;
    }
    const modelHint = String((innerCandidate && innerCandidate.model) || extractModelFromUrl(urlStr) || '').trim();
    const mediaType = detectNonChatMediaType(parsed0, innerCandidate, urlStr, modelHint);
    if (mediaType) {
      return { kind: 'ignored_media', mediaType };
    }
    if (!body) {
      if (!parsed0 && isOAuth2TokenFormBody(rawBody)) {
        return { kind: 'ignored_media', mediaType: 'auth_token' };
      }
      return { kind: 'unrecognized' };
    }

    const segments = [];
    let format = 'unknown';
    const model = String(body.model || extractModelFromUrl(urlStr) || '').trim();
    const streamRequested = Boolean(body.stream) || /streamGenerateContent/i.test(urlStr);
    let cacheControlCount = 0;
    let hasExplicitCache = false;
    let detectedTtl = null;
    const cacheRetention = normalizeCacheRetention(body.prompt_cache_retention ?? body.promptCacheRetention);
    let rawMeta = null;

    // 1) Gemini / Vertex AI 포맷 (배열 또는 단일 content 객체)
    if (Array.isArray(body.contents) || (body.contents && typeof body.contents === 'object')) {
      format = 'gemini';
      const explicitCacheVal = body.cachedContent || body.cached_content;
      if (explicitCacheVal) {
        hasExplicitCache = true;
        segments.push({
          index: segments.length,
          role: 'explicit_cache',
          label: 'Explicit Cache',
          text: String(explicitCacheVal),
          hasCachePoint: true,
        });
        cacheControlCount++;
      }
      const sysInst = body.systemInstruction || body.system_instruction;
      if (sysInst) {
        const flat = flattenContentValue(sysInst.parts || sysInst);
        if (flat.hasCachePoint) {
          cacheControlCount++;
          detectedTtl = flat.cacheTtl || detectedTtl;
        }
        if (flat.text) {
          segments.push({
            index: segments.length,
            role: 'system',
            label: 'System Instruction',
            text: flat.text,
            hasCachePoint: flat.hasCachePoint,
          });
        }
      }
      if (Array.isArray(body.tools) && body.tools.length > 0) {
        segments.push({
          index: segments.length,
          role: 'tools',
          label: `Tools (${body.tools.length})`,
          text: JSON.stringify(body.tools),
          hasCachePoint: false,
        });
      }
      const contentsArr = Array.isArray(body.contents) ? body.contents : [body.contents];
      for (let i = 0; i < contentsArr.length; i++) {
        const item = contentsArr[i] || {};
        const role = String(item.role || 'user');
        const flat = flattenContentValue(item.parts ?? item.content ?? '');
        if (flat.hasCachePoint) {
          cacheControlCount++;
          detectedTtl = flat.cacheTtl || detectedTtl;
        }
        segments.push({
          index: segments.length,
          role,
          label: `${role} #${i + 1}`,
          text: flat.text,
          hasCachePoint: flat.hasCachePoint,
        });
      }
      const sortedTopKeys = Object.keys(body).sort();
      const knownTopKeySet = new Set([
        'contents',
        'systemInstruction',
        'system_instruction',
        'tools',
        'cachedContent',
        'cached_content',
        'generationConfig',
        'generation_config',
        'safetySettings',
        'safety_settings',
        'toolConfig',
        'tool_config',
        'model',
        'stream',
      ]);
      const otherTopKeysArr = sortedTopKeys.filter((k) => !knownTopKeySet.has(k));
      const otherTopObj = {};
      for (const k of otherTopKeysArr) otherTopObj[k] = body[k];
      const sysObj = sysInst || null;
      const sysParts = Array.isArray(sysObj?.parts) ? sysObj.parts : [];
      const c0Obj = contentsArr[0] || null;
      const c0Parts = Array.isArray(c0Obj?.parts) ? c0Obj.parts : [];
      const c1Obj = contentsArr[1] || null;
      const c1Parts = Array.isArray(c1Obj?.parts) ? c1Obj.parts : [];
      rawMeta = {
        format: 'gemini',
        bodyTruncated: bodyTruncated || null,
        topKeys: sortedTopKeys.join(','),
        genConfigHash: fullHashWithLen(JSON.stringify(body.generationConfig ?? body.generation_config ?? null)),
        safetyHash: fullHashWithLen(JSON.stringify(body.safetySettings ?? body.safety_settings ?? null)),
        toolConfigHash: fullHashWithLen(JSON.stringify(body.toolConfig ?? body.tool_config ?? null)),
        otherTopKeys: otherTopKeysArr.join(','),
        otherTopHash: fullHashWithLen(JSON.stringify(otherTopObj)),
        sysRawHash: fullHashWithLen(JSON.stringify(sysObj)),
        sysPartsCount: sysParts.length,
        c0RawHash: fullHashWithLen(JSON.stringify(c0Obj)),
        c0PartsCount: c0Parts.length,
        c0PartLens: c0Parts.map((p) => (typeof p?.text === 'string' ? p.text.length : -1)).slice(0, 12).join(','),
        c0PartKeys: c0Parts
          .map((p) => (p && typeof p === 'object' ? Object.keys(p).sort().join('+') : typeof p))
          .slice(0, 8)
          .join('|'),
        c1RawHash: fullHashWithLen(JSON.stringify(c1Obj)),
        c1PartsCount: c1Parts.length,
      };
    }
    // 2) Anthropic Messages 포맷 vs OpenAI Chat Completions (OpenRouter Claude 구분!)
    else if (Array.isArray(body.messages)) {
      const isOpenAIChatEndpoint = /\/chat\/completions\b/i.test(urlStr);
      const isAnthropicEndpoint = /\/v1\/messages\b/i.test(urlStr);
      const looksAnthropic =
        !isOpenAIChatEndpoint &&
        (body.system !== undefined ||
          body.anthropic_version !== undefined ||
          isAnthropicEndpoint ||
          (/claude|opus|sonnet|haiku/i.test(model) && !model.includes('/')));

      format = looksAnthropic ? 'anthropic' : 'openai';

      if (body.system !== undefined) {
        const flat = flattenContentValue(body.system);
        if (flat.hasCachePoint) {
          cacheControlCount++;
          detectedTtl = flat.cacheTtl || detectedTtl;
        }
        if (flat.text) {
          segments.push({
            index: segments.length,
            role: 'system',
            label: 'System',
            text: flat.text,
            hasCachePoint: flat.hasCachePoint,
          });
        }
      }
      if (Array.isArray(body.tools) && body.tools.length > 0) {
        const toolStr = JSON.stringify(body.tools);
        let toolCpCount = 0;
        for (const tool of body.tools) {
          const cc = extractCacheControlMeta(tool);
          if (cc.has) {
            toolCpCount++;
            detectedTtl = cc.ttl || detectedTtl;
          }
        }
        const hasCp = toolCpCount > 0;
        if (hasCp) cacheControlCount += toolCpCount;
        segments.push({
          index: segments.length,
          role: 'tools',
          label: `Tools (${body.tools.length})`,
          text: toolStr,
          hasCachePoint: hasCp,
        });
      }
      for (let i = 0; i < body.messages.length; i++) {
        const msg = body.messages[i] || {};
        const role = String(msg.role || 'user');
        const flat = flattenContentValue(msg.content);
        const extras = [];
        if (msg.name) extras.push(`[name:${msg.name}]`);
        if (msg.tool_call_id) extras.push(`[tool_call_id:${msg.tool_call_id}]`);
        if (msg.reasoning_content) extras.push(`[reasoning:${String(msg.reasoning_content)}]`);
        if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
          extras.push(`[tool_calls:${JSON.stringify(msg.tool_calls)}]`);
        }
        const combinedText = extras.length > 0 ? (flat.text ? `${flat.text}\n${extras.join('\n')}` : extras.join('\n')) : flat.text;
        const msgCc = extractCacheControlMeta(msg);
        const hasCp = msgCc.has || flat.hasCachePoint;
        if (hasCp) {
          cacheControlCount++;
          detectedTtl = msgCc.ttl || flat.cacheTtl || detectedTtl;
        }
        segments.push({
          index: segments.length,
          role,
          label: `${role} #${i + 1}`,
          text: combinedText,
          hasCachePoint: hasCp,
        });
      }
    }
    // 3) OpenAI Responses API & Gemini Interactions API (`input` 배열 또는 문자열)
    else if (Array.isArray(body.input) || typeof body.input === 'string') {
      const isGeminiInteractions =
        /\/interactions\b/i.test(urlStr) ||
        body.system_instruction !== undefined ||
        body.previous_interaction_id !== undefined ||
        body.generation_config !== undefined ||
        (Array.isArray(body.input) && body.input.some((x) => x && (x.type === 'user_input' || x.type === 'model_output')));
      format = isGeminiInteractions ? 'gemini_interactions' : 'openai_responses';
      if (body.previous_response_id || body.previous_interaction_id) {
        segments.push({
          index: segments.length,
          role: 'prev_resp',
          label: isGeminiInteractions ? 'Previous Interaction' : 'Previous Response',
          text: String(body.previous_response_id || body.previous_interaction_id),
          hasCachePoint: false,
        });
      }
      const sysBlock = body.instructions ?? body.system_instruction;
      if (sysBlock) {
        const flatSys = flattenContentValue(sysBlock);
        if (flatSys.hasCachePoint) {
          cacheControlCount++;
          detectedTtl = flatSys.cacheTtl || detectedTtl;
        }
        if (flatSys.text) {
          segments.push({
            index: segments.length,
            role: 'system',
            label: isGeminiInteractions ? 'System Instruction' : 'Instructions',
            text: flatSys.text,
            hasCachePoint: flatSys.hasCachePoint,
          });
        }
      }
      if (Array.isArray(body.tools) && body.tools.length > 0) {
        segments.push({
          index: segments.length,
          role: 'tools',
          label: `Tools (${body.tools.length})`,
          text: JSON.stringify(body.tools),
          hasCachePoint: false,
        });
      }
      const items = Array.isArray(body.input) ? body.input : [{ role: 'user', content: body.input }];
      for (let i = 0; i < items.length; i++) {
        const item = items[i] || {};
        const role = String(item.role || item.type || 'user');
        const flat = flattenContentValue(item.content ?? item.text ?? item);
        if (flat.hasCachePoint) {
          cacheControlCount++;
          detectedTtl = flat.cacheTtl || detectedTtl;
        }
        segments.push({
          index: segments.length,
          role,
          label: `${role} #${i + 1}`,
          text: flat.text,
          hasCachePoint: flat.hasCachePoint,
        });
      }
    } else {
      return { kind: 'unrecognized' };
    }

    if (segments.length === 0) return { kind: 'unrecognized' };

    const totalChars = segments.reduce((acc, s) => acc + s.text.length, 0);
    const estTokens = segments.reduce((acc, s) => acc + estimateTokens(s.text), 0);
    const sysText = segments[0]?.text || '';
    const systemHash = `${sysText.length}:${fnv1aHex(sysText.slice(0, 1500))}${fnv1aHex(sysText.slice(-1500))}`;
    const bodyHash = fnv1aHex(
      `${format}|${model}|${totalChars}|${segments.length}|${segments.map((s) => `${s.role}:${s.hasCachePoint ? 1 : 0}:${fnv1aHex(s.text)}`).join(',')}`
    );

    const lastBpIdx = (() => {
      for (let i = segments.length - 1; i >= 0; i--) {
        if (segments[i].hasCachePoint) return i;
      }
      return -1;
    })();

    const modelName = model || 'unknown';
    const assistantTurns = segments.filter(
      (s) => s.role === 'assistant' || s.role === 'model' || s.role === 'model_output'
    ).length;
    const hasPrevResp = Boolean(body.previous_response_id || body.previous_interaction_id);
    const hasStructuredContract = detectApiStructuredContract(body, format, segments.length);
    const pluginSig = extractPluginSignature({ format, model: modelName, segments, segmentCount: segments.length }, body);
    const explicitCheck = detectExplicitPluginPrompt(segments, totalChars, assistantTurns, pluginSig.instText);

    const cacheBreakpointCount = Math.max(0, cacheControlCount - (hasExplicitCache ? 1 : 0));

    const baseReq = {
      format,
      model: modelName,
      streamRequested,
      cacheControlCount,
      cacheBreakpointCount,
      hasExplicitCache,
      cacheRetention,
      cacheControlTtl: detectedTtl,
      lastBpIdx,
      segments,
      segmentCount: segments.length,
      totalChars,
      estTokens,
      systemHash,
      bodyHash,
      assistantTurns,
      hasPrevResp,
      hasStructuredContract,
      explicitPluginMatch: explicitCheck.matched,
      explicitHeaderAtByte0: explicitCheck.atByte0,
      explicitPluginReason: explicitCheck.reason,
      templateKey: pluginSig.templateKey,
      pluginSig,
      rawMeta: rawMeta || null,
      bodyTruncated,
      truncatedRawOnly: false,
    };

    const cls = resolveLaneClassification(baseReq, ignoredModels, laneOverrides);
    return {
      kind: 'llm',
      req: {
        ...baseReq,
        ...cls,
      },
    };
  }

  function classifyAndExtractRequest(rawBody, url, ignoredModels, laneOverrides) {
    const res = classifyFetchLogEntry(rawBody, url, ignoredModels, laneOverrides);
    return res && res.kind === 'llm' ? res.req : null;
  }

  // =========================================================================
  // 3. 응답 Usage 파서 (비스트리밍 JSON + SSE 스트림 + 에러 페이로드 통합)
  // =========================================================================

  function isOpaqueStreamMarker(rawResponse) {
    if (typeof rawResponse !== 'string') return false;
    const t = rawResponse.trim();
    return t === 'Streamed Fetch' || t === 'Streaming' || t === '"Streaming"' || t === '"Streamed Fetch"';
  }

  function normalizeResponseModelName(val) {
    if (typeof val !== 'string') return '';
    let s = val.trim();
    if (!s || s.length > 240) return '';
    s = s
      .replace(/^\/?(?:projects\/[^/]+\/locations\/[^/]+\/)?publishers\/[^/]+\/models\//i, '')
      .replace(/^models\//i, '')
      .replace(/:.*$/, '')
      .trim();
    if (!s || s.length > 120) return '';
    if (/^(?:unknown|auto|default|null|none|undefined)$/i.test(s)) return '';
    return s;
  }

  function extractUsageFromObject(obj, acc) {
    if (!obj || typeof obj !== 'object') return;
    if (Array.isArray(obj)) {
      for (const item of obj) extractUsageFromObject(item, acc);
      return;
    }

    // 응답 JSON에서 실제 실행된 모델명(modelVersion/model) 회수 (프록시 경로 unknown 보완)
    if (!acc.responseModel) {
      const cand =
        obj.modelVersion ||
        obj.model_version ||
        obj.model ||
        (obj.message && obj.message.model) ||
        (obj.response && (obj.response.modelVersion || obj.response.model)) ||
        (obj.interaction && obj.interaction.model);
      const norm = normalizeResponseModelName(cand);
      if (norm) acc.responseModel = norm;
    }

    // 에러 JSON 감지
    if (obj.error && !obj.usage && !obj.usageMetadata && !obj.usage_metadata) {
      const msg = typeof obj.error === 'string' ? obj.error : obj.error.message || obj.error.type || 'API Error';
      acc.errorMessage = String(msg).slice(0, 140);
    }

    // 1) Gemini / Vertex AI: usageMetadata / usage_metadata
    const um = obj.usageMetadata || obj.usage_metadata;
    if (um && typeof um === 'object') {
      const pt = safeNum(um.promptTokenCount ?? um.prompt_token_count, null);
      const rawCt = um.cachedContentTokenCount ?? um.cached_content_token_count;
      const ct = rawCt !== undefined ? safeNum(rawCt, null) : null;
      const ot = safeNum(um.candidatesTokenCount ?? um.candidates_token_count, null);
      const tt = safeNum(um.thoughtsTokenCount ?? um.thoughts_token_count, null);
      if ((pt != null && pt > 0) || (ct != null && ct > 0) || (ot != null && ot > 0)) {
        acc.found = true;
        acc.providerType = 'gemini';
        if (pt != null && pt > 0) acc.promptTokens = pt;
        // 후속 SSE 청크에서 cachedContentTokenCount가 생략된 경우 기존 적중치를 0으로 덮어쓰지 않음
        if (ct != null && ct >= 0) acc.cachedTokens = Math.max(acc.cachedTokens, ct);
        if (ot != null && ot > 0) acc.outputTokens = ot;
        if (tt != null && tt > 0) acc.thoughtTokens = tt;
      }
    }

    // 2) Anthropic SSE message_start: obj.message.usage
    if (obj.message && typeof obj.message === 'object' && obj.message.usage) {
      acc.providerType = 'anthropic';
      extractUsageFromObject({ usage: obj.message.usage }, acc);
    }

    // 3) Anthropic / OpenAI / OpenRouter / DeepSeek / Gemini Interactions: obj.usage, obj.response.usage, obj.interaction.usage
    const u = obj.usage || (obj.response && obj.response.usage) || (obj.interaction && obj.interaction.usage);
    if (u && typeof u === 'object') {
      const hasGeminiInteractionsFields =
        u.total_input_tokens !== undefined ||
        u.total_cached_tokens !== undefined ||
        u.total_output_tokens !== undefined ||
        u.total_thought_tokens !== undefined;

      // Vercel AI Gateway 등 OpenAI 호환 프록시가 cache_creation_input_tokens: 0 등을 병기하거나
      // OpenAI Responses API가 input_tokens_details를 생략해도 Anthropic 분기로 오인되지 않도록 차단하되,
      // LiteLLM/OneAPI 등이 Anthropic usage에 total_tokens만 덧붙인 경우는 Anthropic 분기를 보존
      const hasExplicitAnthropicCacheFields =
        u.cache_read_input_tokens !== undefined || u.cache_creation_input_tokens !== undefined;
      const hasStrictOpenAiShapeFields =
        u.prompt_tokens !== undefined ||
        u.prompt_tokens_details !== undefined ||
        u.completion_tokens !== undefined ||
        u.input_tokens_details !== undefined ||
        u.output_tokens_details !== undefined ||
        u.prompt_cache_hit_tokens !== undefined;
      const hasOpenAiShapeFields =
        hasStrictOpenAiShapeFields ||
        (u.total_tokens !== undefined && !hasExplicitAnthropicCacheFields && acc.providerType !== 'anthropic');

      const hasAnthropicFields =
        !hasGeminiInteractionsFields &&
        !hasOpenAiShapeFields &&
        (hasExplicitAnthropicCacheFields || acc.providerType === 'anthropic' || u.input_tokens !== undefined);

      if (hasGeminiInteractionsFields) {
        const pt = safeNum(u.total_input_tokens, null);
        const ct = u.total_cached_tokens !== undefined ? safeNum(u.total_cached_tokens, null) : null;
        const ot = safeNum(u.total_output_tokens, null);
        const tt = safeNum(u.total_thought_tokens, null);
        if ((pt != null && pt > 0) || (ct != null && ct > 0) || (ot != null && ot > 0)) {
          acc.found = true;
          acc.providerType = 'gemini';
          if (pt != null && pt > 0) acc.promptTokens = pt;
          if (ct != null && ct >= 0) acc.cachedTokens = Math.max(acc.cachedTokens, ct);
          if (ot != null && ot > 0) acc.outputTokens = ot;
          if (tt != null && tt > 0) acc.thoughtTokens = tt;
        }
      } else if (hasAnthropicFields) {
        const inp = safeNum(u.input_tokens, null);
        const cRead = safeNum(u.cache_read_input_tokens, null);
        const cCreate = safeNum(u.cache_creation_input_tokens, null);
        const out = safeNum(u.output_tokens, null);
        if ((inp != null && inp > 0) || (cRead != null && cRead > 0) || (cCreate != null && cCreate > 0) || (out != null && out > 0)) {
          acc.found = true;
          acc.providerType = 'anthropic';
          if (inp != null || cRead != null || cCreate != null) {
            const bi = inp != null && inp >= 0 ? Math.max(acc.baseInputTokens, inp) : acc.baseInputTokens;
            const cr = cRead != null && cRead >= 0 ? Math.max(acc.cachedTokens, cRead) : acc.cachedTokens;
            const cc = cCreate != null && cCreate >= 0 ? Math.max(acc.cacheCreationTokens, cCreate) : acc.cacheCreationTokens;
            acc.baseInputTokens = bi;
            acc.cachedTokens = cr;
            acc.cacheCreationTokens = cc;
            acc.promptTokens = bi + cr + cc;
          }
          if (out != null && out > 0) acc.outputTokens = out;
        }
      } else {
        // OpenAI / Responses / OpenRouter / DeepSeek
        const rawPt = u.prompt_tokens ?? u.input_tokens;
        const dsHit = safeNum(u.prompt_cache_hit_tokens, null);
        const dsMiss = safeNum(u.prompt_cache_miss_tokens, null);
        let pt = safeNum(rawPt, null);
        if ((pt == null || pt === 0) && (dsHit != null || dsMiss != null)) {
          pt = (dsHit || 0) + (dsMiss || 0);
        }
        const ot = safeNum(u.completion_tokens ?? u.output_tokens, null);
        const rawCached =
          u.prompt_tokens_details?.cached_tokens ??
          u.input_tokens_details?.cached_tokens ??
          u.prompt_cache_hit_tokens ??
          u.cached_tokens ??
          u.cache_read_input_tokens;
        const cached = rawCached !== undefined ? safeNum(rawCached, null) : null;
        const rawCreate =
          u.cache_creation_input_tokens ??
          u.prompt_tokens_details?.cache_write_tokens ??
          u.input_tokens_details?.cache_write_tokens;
        const cCreate = rawCreate !== undefined ? safeNum(rawCreate, null) : null;
        const thought = safeNum(
          u.completion_tokens_details?.reasoning_tokens ?? u.output_tokens_details?.reasoning_tokens,
          null
        );

        if ((pt != null && pt > 0) || (ot != null && ot > 0) || (cached != null && cached > 0)) {
          acc.found = true;
          acc.providerType = 'openai';
          if (pt != null && pt > 0) acc.promptTokens = pt;
          if (cached != null && cached >= 0) acc.cachedTokens = Math.max(acc.cachedTokens, cached);
          if (cCreate != null && cCreate >= 0) acc.cacheCreationTokens = Math.max(acc.cacheCreationTokens, cCreate);
          if (ot != null && ot > 0) acc.outputTokens = ot;
          if (thought != null && thought > 0) acc.thoughtTokens = thought;
        }
      }
    }
  }

  function parseResponseUsage(rawResponse) {
    if (rawResponse == null) return { mode: 'empty', found: false };
    const text = typeof rawResponse === 'string' ? rawResponse.trim() : JSON.stringify(rawResponse);
    if (!text) return { mode: 'empty', found: false };
    if (isOpaqueStreamMarker(text)) return { mode: 'stream_opaque', found: false };

    const acc = {
      found: false,
      providerType: 'unknown',
      promptTokens: 0,
      cachedTokens: 0,
      cacheCreationTokens: 0,
      baseInputTokens: 0,
      outputTokens: 0,
      thoughtTokens: 0,
      responseModel: '',
      errorMessage: null,
    };

    let direct = safeJsonParse(text);
    if (!direct && hasPocketRisuOmittedMarker(text)) {
      const repaired = repairPocketRisuTruncatedJson(text);
      if (repaired && repaired.parsed) direct = repaired.parsed;
    }
    if (direct) {
      extractUsageFromObject(direct, acc);
      if (acc.found) {
        const hitPct = acc.promptTokens > 0 ? Math.min(100, (acc.cachedTokens / acc.promptTokens) * 100) : null;
        return { mode: 'measured_json', ...acc, hitPct: hitPct != null ? Number(hitPct.toFixed(1)) : null };
      }
      if (acc.errorMessage) return { mode: 'api_error', found: false, responseModel: acc.responseModel, errorMessage: acc.errorMessage };
      return { mode: 'json_no_usage', found: false, responseModel: acc.responseModel };
    }

    if (text.includes('data:')) {
      const lines = text.split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        const obj = safeJsonParse(payload);
        if (obj) extractUsageFromObject(obj, acc);
      }
      if (acc.found) {
        const hitPct = acc.promptTokens > 0 ? Math.min(100, (acc.cachedTokens / acc.promptTokens) * 100) : null;
        return { mode: 'measured_sse', ...acc, hitPct: hitPct != null ? Number(hitPct.toFixed(1)) : null };
      }
      if (acc.errorMessage) return { mode: 'api_error', found: false, responseModel: acc.responseModel, errorMessage: acc.errorMessage };
      return { mode: 'sse_no_usage', found: false, responseModel: acc.responseModel };
    }

    return { mode: 'unparsed', found: false };
  }

  // =========================================================================
  // 4. 프리픽스 Diff · 브레이크포인트 인식 · 로어북 범인 특정 · 세그먼트 맵
  // =========================================================================

  function snippetAround(str, offset, radius) {
    const s = String(str || '');
    const r = radius || 76;
    const rawStart = Math.max(0, offset - Math.floor(r * 0.42));
    const rawEnd = Math.min(s.length, offset + r);
    const start = adjustSurrogateStart(s, rawStart);
    const end = adjustSurrogateEnd(s, rawEnd);
    const prefix = start > 0 ? '…' : '';
    const suffix = end < s.length ? '…' : '';
    return prefix + s.slice(start, end).replace(/\s+/g, ' ') + suffix;
  }

  function extractHeaderHint(text) {
    const lines = String(text || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length >= 3);
    if (lines.length === 0) return '';
    return safeSlice(lines[0].replace(/\s+/g, ' '), 48);
  }

  function looksLikeDynamicMemoryDiff(prevChunk, currChunk, customRules) {
    const combined = `${prevChunk} ${currChunk}`;
    if (
      /archive\s*center|earlier\s+turns\s+of\s+this\s+story|hypamemory|supamemory|past\s+events\s+(?:summary|details)|previous\s+conversation|<사건(?:\s|>)|<사실(?:\s|>)|\[기억:\s*time=|\[사실:\s*time=|\[memory\]|\[\/memory\]|\[flashback\s+evidence|\[active\s+continuity\s+evidence|\[vector\s+rag\s+memory|\[verbatim\s+past\s+evidence|\[hayaku\s+(?:continuity|active\s+scene|활성\s*장면|packet|raw\s+source|side-write)|hayaku_state_packet_|\[libra\s+(?:long-term|장기기억|turn\s+planner|classic\s+recall|sga\s+draft|current\s+stage|lens\s+memory)|<libra_(?:classic_recall|current_turn_brief)|<gradia_external_evidence|\[gradia\s+npc\/world\s+candidate|narrative\s+continuity:|relevant\s+narrative\s+memory:|current\s+narrative\s+baseline:|wiki\s+preset\s+response\s+guidance:|\[source\s+"narrative-memory:|\b[0-9a-f]{12,}\b.*(?:fact|memory|event)|\bfact\/|\(T\d+,\s*20\d{2}/i.test(
        combined
      )
    ) {
      return true;
    }
    if (Array.isArray(customRules) && customRules.length > 0) {
      const lower = combined.toLowerCase();
      for (const rule of parseCustomLtmRules(customRules)) {
        if (rule.probe && lower.includes(rule.probe.toLowerCase())) return true;
      }
    }
    return false;
  }

  function looksLikeDynamicMacroDiff(prevChunk, currChunk) {
    if (looksLikeDynamicMemoryDiff(prevChunk, currChunk)) return false;
    const normPrev = String(prevChunk || '').replace(/\d+/g, '#');
    const normCurr = String(currChunk || '').replace(/\d+/g, '#');
    if (normPrev === normCurr && prevChunk !== currChunk) return true;
    const combined = `${prevChunk} ${currChunk}`;
    const hasTimeOrDate =
      /\b20\d{2}[-/.년]\s*\d{1,2}[-/.월]\s*\d{1,2}|\b\d{1,2}:\d{2}(?::\d{2})?|\b(?:AM|PM|오전|오후|KST|UTC)\b|\b\d{10,13}\b/i.test(
        combined
      );
    if (!hasTimeOrDate) return false;
    // 날짜·숫자만 바뀌고 주변 문장 구조가 유사할 때만 동적 시간 매크로로 판정 (본문이 통째로 바뀐 장기기억과 구분)
    const strippedPrev = normPrev.replace(/[#:/.년월일시분초\s]+/g, '');
    const strippedCurr = normCurr.replace(/[#:/.년월일시분초\s]+/g, '');
    if (!strippedPrev || !strippedCurr) return true;
    let same = 0;
    const minL = Math.min(strippedPrev.length, strippedCurr.length);
    for (let i = 0; i < minL; i++) {
      if (strippedPrev[i] === strippedCurr[i]) same++;
    }
    return same / Math.max(1, minL) >= 0.45;
  }

  const RP_PROSE_HEADING_RE =
    /^#{1,6}\s+(?:response|reply|chapter|episode|act|scene|part|prologue|epilogue|interlude|side\s*story|story|narrative|dialogue|diary|letter|dream|오프닝|프롤로그|에필로그|챕터|장|화|에피소드|막간|인터루드|외전|장면|스토리|일기|편지|회상|제\s*\d+\s*장|\d+\s*화)(?=$|[\s:：.\-—(\[0-9])/i;

  const STRICT_MODEL_STRUCTURAL_RE =
    /^(?:system\s*:(?!\s*#{1,6}\s+(?:response|reply|chapter|episode|prologue|epilogue|오프닝|프롤로그|에필로그|챕터|제\s*\d+\s*장|\d+\s*화)(?=$|[\s:：.\-—(\[0-9]))|\[(?:An-chan\s+|Lorebook\s+Reference|Static\s+Context|Archive\s*Center:|Memory\]|FLASHBACK\s+EVIDENCE|ACTIVE\s+CONTINUITY|VECTOR\s+RAG|VERBATIM\s+PAST|HAYAKU\s+|LIBRA\s+|GRADIA\s+|기억:|사실:)|<<<\s*HAYAKU_STATE_PACKET_|<(?:turn_reference|lore|summary|extra|system_message|Past\s+Events|Previous\s+Conversation|LIBRA_|GRADIA_|사건|사실)\b)/i;

  const SAFE_USER_XML_OPEN_TAG_RE =
    /^<(system|system_message|rule|rules|instruction|instructions|lore|lorebook|world|char|character|persona|scenario|summary|memory|turn_reference|extra|Past\s+Events|Previous\s+Conversation|LIBRA_[a-zA-Z0-9_-]*|GRADIA_[a-zA-Z0-9_-]*|AD_IDENTITY|policy|prompt|module|author|note|context|setting|format|guidelines?)(?:\s[^>\r\n]{0,48})?>/i;

  const SAFE_USER_BRACKET_MARKER_RE =
    /^\[(An-chan\s+[^\]]{1,48}|Lorebook\s+Reference[^\]]{0,48}|Static\s+Context[^\]]{0,48}|Archive\s*Center:[^\]]{1,56}|FLASHBACK\s+EVIDENCE[^\]]{0,24}|ACTIVE\s+CONTINUITY[^\]]{0,24}|VECTOR\s+RAG[^\]]{0,24}|VERBATIM\s+PAST[^\]]{0,24}|HAYAKU\s+[^\]]{0,32}|LIBRA\s+[^\]]{0,32}|GRADIA\s+[^\]]{0,32})\]/i;

  const SAFE_USER_BRACKET_KEYWORD_RE =
    /^\[(System|Memory|Rule|Status|OOC|Note|Context|Lore|Setting|Instruction|Prompt|Module|Author|Character|World|Scenario|Summary|History|Guidelines?)(?=$|[\s:：\]])[^\]]*\]/i;

  const SAFE_USER_MD_HEADING_RE =
    /^(#{1,6}\s+(?:Additional\s+Information|Setting|System|Rules?|Lore(?:book)?|World|Overall|Character|Persona|Scenario|Author|Note|Context|Instruction|Guidelines?|Format|Prompt|Module|Summary|History|Memory|Policy|Post|User'?s?\s+input|Global|Profile|Info|Metadata|설정|규칙|로어북|세계관|캐릭터|시스템|지침|요약|기억|작가의\s*노트))(?=$|[\s:：.\-—(\[])/i;

  const DYNAMIC_PROSE_MD_KEYWORD_RE =
    /^#{1,6}\s+(?:Memory|Summary|Note|History|User'?s?\s+input|Context|요약|기억|작가의\s*노트)$/i;

  function sanitizeSafeUserMdHeading(str, maxLen) {
    const m = SAFE_USER_MD_HEADING_RE.exec(str);
    if (!m) return '';
    const headOnly = m[1].trim();
    const rest = str.slice(m[1].length).trim();
    if (!rest) return safeSlice(headOnly, maxLen);
    // 콜론 뒤 자유 텍스트(## Memory: ..., ## Note: ..., ## User input: ...)나 동적 서사 키워드 뒤 본문은 키워드 헤딩만 보존!
    if (/^[:：]/.test(rest) || DYNAMIC_PROSE_MD_KEYWORD_RE.test(headOnly) || /["“”'‘’]|[.!?。]/.test(rest)) {
      return safeSlice(headOnly, maxLen);
    }
    return safeSlice(str, maxLen);
  }

  function sanitizeSafeBracketMarker(str) {
    const mSys = SAFE_USER_BRACKET_MARKER_RE.exec(str);
    if (!mSys) return '';
    const full = mSys[0];
    const inner = mSys[1];
    if (/^Archive\s*Center:/i.test(inner)) {
      // 정형 AC2 메타 헤더(records of earlier turns 등)만 원문 유지, 자유 텍스트·비ASCII 본문은 [Archive Center]로 축약!
      if (/^Archive\s*Center:\s*(?:records\s+of\s+earlier\s+turns(?:\s*\|\s*[a-z0-9_-]{1,20})?|memory\s+summary|turn\s+\d+)$/i.test(inner.trim())) {
        return safeSlice(full, 64);
      }
      return '[Archive Center]';
    }
    if (/["“”'‘’]/.test(inner) || (/[가-힣]/.test(inner) && inner.length > 28)) {
      const prefixMatch = inner.match(/^(An-chan|Lorebook\s+Reference|Static\s+Context|FLASHBACK\s+EVIDENCE|ACTIVE\s+CONTINUITY|VECTOR\s+RAG|VERBATIM\s+PAST|HAYAKU|LIBRA|GRADIA)\b/i);
      return prefixMatch ? `[${prefixMatch[1]}]` : '';
    }
    return safeSlice(full, 64);
  }

  function sanitizeStructuralHeaderHint(rawHint, role) {
    const t = redactSensitiveText(String(rawHint || '').replace(/\s+/g, ' ').trim());
    if (!t) return '';
    if (role === 'explicit_cache') {
      return safeSlice(t, 64);
    }
    if (role === 'system' || role === 'tools') {
      if (RP_PROSE_HEADING_RE.test(t) || /["“”‘’]/.test(t)) return '';
      if (!/^[#<\[{]/.test(t) && /(?:었다|았다|였다|했다|는다|이다|습니다|해요)[.!?…]/.test(t)) return '';
      return safeSlice(t, 64);
    }
    if (role === 'assistant' || role === 'model') {
      if (!STRICT_MODEL_STRUCTURAL_RE.test(t)) return '';
      if (/^system\s*:/i.test(t)) {
        const afterSys = t.replace(/^system\s*:\s*/i, '').trim();
        if (RP_PROSE_HEADING_RE.test(afterSys) || /["“”'‘’]/.test(afterSys)) return '';
        const safeMd = sanitizeSafeUserMdHeading(afterSys, 54);
        if (safeMd) return safeSlice(`system: ${safeMd}`, 64);
        const mXml = SAFE_USER_XML_OPEN_TAG_RE.exec(afterSys);
        if (mXml) return safeSlice(`system: <${mXml[1]}>`, 64);
        const safeBr = sanitizeSafeBracketMarker(afterSys);
        if (safeBr) return safeSlice(`system: ${safeBr}`, 64);
        return 'system: (구조 블록)';
      }
      if (t[0] === '<') {
        const mModelXml = /^<(turn_reference|lore|summary|extra|system_message|Past\s+Events|Previous\s+Conversation|LIBRA_[a-zA-Z0-9_-]*|GRADIA_[a-zA-Z0-9_-]*|사건|사실)\b/i.exec(t);
        return mModelXml ? `<${mModelXml[1]}>` : '';
      }
      if (t[0] === '[') {
        const safeBr = sanitizeSafeBracketMarker(t);
        if (safeBr) return safeBr;
        const mKw = /^\[(Memory|기억|사실)(?=$|[\s:：\]])[^\]]*\]/i.exec(t);
        return mKw ? `[${mKw[1]}]` : '';
      }
      return safeSlice(t, 64);
    }
    // user 및 기타 비-system 세그먼트: RP 소설 헤딩·자유 텍스트 브래킷·XML 속성 본문·구분선 완전 차단!
    if (/^system\s*:/i.test(t)) {
      const afterSys = t.replace(/^system\s*:\s*/i, '').trim();
      if (RP_PROSE_HEADING_RE.test(afterSys) || /["“”'‘’]/.test(afterSys)) return '';
      const safeMd = sanitizeSafeUserMdHeading(afterSys, 54);
      if (safeMd) return safeSlice(`system: ${safeMd}`, 64);
      const mXml = SAFE_USER_XML_OPEN_TAG_RE.exec(afterSys);
      if (mXml) return safeSlice(`system: <${mXml[1]}>`, 64);
      const safeBr = sanitizeSafeBracketMarker(afterSys);
      if (safeBr) return safeSlice(`system: ${safeBr}`, 64);
      return 'system: (구조 블록)';
    }
    if (/^#{1,6}\s+/.test(t)) {
      if (RP_PROSE_HEADING_RE.test(t) || /["“”'‘’]/.test(t)) return '';
      return sanitizeSafeUserMdHeading(t, 48);
    }
    if (t[0] === '<') {
      const mXml = SAFE_USER_XML_OPEN_TAG_RE.exec(t);
      return mXml ? `<${mXml[1]}>` : '';
    }
    if (t[0] === '[') {
      const safeBr = sanitizeSafeBracketMarker(t);
      if (safeBr) return safeBr;
      const mKw = SAFE_USER_BRACKET_KEYWORD_RE.exec(t);
      // [OOC: 자유 텍스트], [Note: 자유 텍스트], [Status: 위치...] 등은 태그명([OOC]/[Note]/[Status])만 남겨 자유 텍스트 유출 원천 차단!
      return mKw ? `[${mKw[1]}]` : '';
    }
    if (/^<<<\s*HAYAKU_STATE_PACKET_/i.test(t)) {
      const mHayaku = /^<<<\s*(HAYAKU_STATE_PACKET_[A-Za-z0-9_.-]{0,32})/i.exec(t);
      return mHayaku ? `<<< ${mHayaku[1]}` : '<<< HAYAKU_STATE_PACKET';
    }
    return '';
  }

  function sanitizeStructuralSnippetForExport(rawSnippet, role) {
    const t = redactSensitiveText(String(rawSnippet || '').trim());
    if (!t) return '';
    const firstLine = t.split(/\r?\n/)[0].trim();
    if (!firstLine) return '';
    // <turn_reference id="..."> 단순 영숫자 메타 마커 보존 (T48 호환), 그 외 한글/자유 본문·임의 속성은 여는 태그(<turn_reference>)만 유지!
    if (/^<turn_reference(?:\s+id=["']?[a-zA-Z0-9_-]{1,24}["']?)?>[a-zA-Z0-9_\s.:/-]{0,24}<\/turn_reference>$/i.test(firstLine)) {
      return safeSlice(firstLine, 64);
    }
    const hdr = sanitizeStructuralHeaderHint(firstLine, role);
    if (hdr) return hdr;
    return '';
  }

  function isSafeStructuralHeaderHint(rawHint, role) {
    return Boolean(sanitizeStructuralHeaderHint(rawHint, role));
  }

  function extractStructuralHeaderHint(seg, isPluginLane) {
    if (!seg || typeof seg.text !== 'string') return '';
    // 플러그인 레인은 system 외 세그먼트(RP 대화 발췌 본문)의 헤더 힌트를 전면 차단
    if (isPluginLane && seg.role !== 'system' && seg.role !== 'explicit_cache') return '';
    const hint = extractHeaderHint(seg.text);
    if (!hint) return '';
    return sanitizeStructuralHeaderHint(hint, seg.role);
  }

  const ANCHAN_DYNAMIC_TAIL_LINE_RE = /(?:^|\n)\[An-chan Context Reference\s+—\s+apply\b/;

  function buildSegmentMapSummary(currSegs, diffSegIdx, isPluginLane) {
    return (currSegs || []).map((s, idx) => {
      let state = 'ok';
      if (diffSegIdx >= 0) {
        if (idx === diffSegIdx) state = 'broken';
        else if (idx > diffSegIdx) state = 'after';
      }
      const txt = typeof s.text === 'string' ? s.text : '';
      const dynTailMatch = ANCHAN_DYNAMIC_TAIL_LINE_RE.exec(txt);
      const hasDynamicTail = Boolean(dynTailMatch);
      const tailOffset = dynTailMatch ? dynTailMatch.index + (dynTailMatch[0].startsWith('\n') ? 1 : 0) : -1;
      const dynamicTailEstTokens = hasDynamicTail && tailOffset >= 0 ? estimateTokens(txt.slice(tailOffset)) : 0;
      return {
        idx,
        role: s.role,
        label: s.label,
        chars: txt.length,
        estTokens: estimateTokens(txt),
        hasCachePoint: Boolean(s.hasCachePoint),
        hasDynamicTail,
        dynamicTailEstTokens,
        headerHint: extractStructuralHeaderHint(s, Boolean(isPluginLane)),
        state,
      };
    });
  }

  function stripLoreDecorators(content) {
    const lines = String(content || '')
      .replace(/\r\n?/g, '\n')
      .split('\n');
    let i = 0;
    while (i < lines.length && lines[i].trim().startsWith('@@')) i++;
    return lines.slice(i).join('\n').trim();
  }

  function hasAlwaysActivateLoreDecorator(content) {
    const lines = String(content || '')
      .replace(/\r\n?/g, '\n')
      .split('\n');
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      if (!t.startsWith('@@')) break;
      if (/^@@activate(?:\s|$)/i.test(t)) return true;
    }
    return false;
  }

  function hasDontActivateLoreDecorator(content) {
    const lines = String(content || '')
      .replace(/\r\n?/g, '\n')
      .split('\n');
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      if (!t.startsWith('@@')) break;
      if (/^@@dont_activate(?:\s|$)/i.test(t)) return true;
    }
    return false;
  }

  function hasAdditionalKeysLoreDecorator(content) {
    const lines = String(content || '')
      .replace(/\r\n?/g, '\n')
      .split('\n');
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      if (!t.startsWith('@@')) break;
      if (/^@@additional_keys(?:\s|$)/i.test(t)) return true;
    }
    return false;
  }

  function isAlwaysActiveLorebook(lb) {
    if (!lb || typeof lb !== 'object') return false;
    return (
      lb.alwaysActive === true ||
      lb.constant === true ||
      lb.mode === 'constant' ||
      (typeof lb.content === 'string' && hasAlwaysActivateLoreDecorator(lb.content))
    );
  }

  function getLoreKeyString(lb) {
    if (!lb || typeof lb !== 'object') return '';
    if (typeof lb.key === 'string') return lb.key;
    if (Array.isArray(lb.keys)) return lb.keys.filter((k) => typeof k === 'string').join(',');
    return '';
  }

  function buildLoreEntryStableKey(lb, duplicateIdSet) {
    const keyStr = getLoreKeyString(lb);
    const label = safeSlice(String(lb?.comment || keyStr || '동적 로어북').trim(), 40) || '동적 로어북';
    const contentSig = fnv1aHex(stripLoreDecorators(lb?.content || '').slice(0, 120));
    if (lb?.id) {
      if (duplicateIdSet instanceof Set && duplicateIdSet.has(String(lb.id))) {
        return `lb:id:${lb.id}:${contentSig}`;
      }
      return `lb:id:${lb.id}`;
    }
    return `lb:${fnv1aHex(`${label}|${keyStr}|${stripLoreDecorators(lb?.content || '').slice(0, 120)}`)}`;
  }

  function collectDuplicateLoreIds(lorebookEntries) {
    const dupIds = new Set();
    if (!Array.isArray(lorebookEntries) || lorebookEntries.length < 2) return dupIds;
    const seen = new Set();
    for (const lb of lorebookEntries) {
      if (!lb || lb.mode === 'folder' || lb.enabled === false || !lb.id) continue;
      const idStr = String(lb.id);
      if (seen.has(idStr)) dupIds.add(idStr);
      else seen.add(idStr);
    }
    return dupIds;
  }

  function normalizeCbsTagName(raw) {
    return String(raw || '')
      .toLowerCase()
      .replace(/[\s_-]+/g, '');
  }

  const CBS_SIDE_EFFECT_OR_ABORT_MACROS = new Set([
    'return',
    'bkspc',
    'erase',
    'setvar',
    'addvar',
    'setdefaultvar',
    'settempvar',
    'tempvarset',
    'setglobalvar',
    'setstate',
    'resetvar',
    'clearvar',
    'delvar',
    'deletevar',
    'incvar',
    'decvar',
    'call',
    'trigger',
    'alert',
    'toast',
    'audio',
    'bgm',
    'bg',
    'video',
    'videoimg',
    'img',
    'image',
    'inlay',
    'inlayed',
    'inlayeddata',
    'raw',
    'moduleasset',
    'asset',
    'emotion',
    'path',
    'source',
    'button',
    'file',
    'position',
    'hiddenkey',
    'stop',
    'abort',
    'break',
    'continue',
    'eval',
    'exec',
    'lua',
    'js',
    'script',
    'func',
  ]);

  const CBS_NON_DET_MACROS = new Set([
    'roll',
    'rollp',
    'rollpick',
    'dice',
    'random',
    'pick',
    'rand',
    'randint',
    'shuffle',
    'time',
    'date',
    'isotime',
    'isodate',
    'unixtime',
    'timestamp',
    'now',
    'datetimeformat',
    'messagetime',
    'messagedate',
    'messageidleduration',
    'messageunixtimearray',
    'idleduration',
  ]);

  const CBS_CTX_MACROS = new Set([
    'lastmessage',
    'lastusermessage',
    'lastcharmessage',
    'previouscharchat',
    'previoususerchat',
    'previouschatlog',
    'chatindex',
    'firstmsgindex',
    'firstmessageindex',
    'history',
    'rawhistory',
    'messages',
    'userhistory',
    'usermessages',
    'charhistory',
    'charmessages',
    'persona',
    'userpersona',
    'description',
    'chardesc',
    'personality',
    'charpersona',
    'scenario',
    'exampledialogue',
    'examplemessage',
    'mainprompt',
    'systemprompt',
    'globalnote',
    'systemnote',
    'jb',
    'ujb',
    'jailbreak',
    'authorsnote',
    'authornote',
    'an',
    'lorebook',
    'worldinfo',
    'charprompt',
    'userprompt',
    'slot',
    'arg',
    'input',
    'role',
    'isfirstmsg',
    'isfirstmessage',
    'lastmessageid',
    'lastmessageindex',
    'triggerid',
    'tempvar',
    'gettempvar',
  ]);

  const CBS_STATIC_IDENTITY_MACROS = new Set(['char', 'bot', 'user']);

  function isMatchingCbsBlockClose(openTag, closeTag) {
    const o = normalizeCbsTagName(openTag);
    const c = normalizeCbsTagName(closeTag);
    if (!c) return true; // {{/}} closes any open block in RisuAI CBS
    if (o === c) return true;
    if ((o === 'if' || o === 'ifpure') && (c === 'if' || c === 'ifpure')) return true;
    return false;
  }

  function scanCbsTemplate(rawContent) {
    const body = stripLoreDecorators(rawContent);
    if (!body || (!body.includes('{{') && !body.includes('}}'))) {
      return {
        hasCbs: false,
        hasDynamicCbs: false,
        balanced: true,
        hasSideEffectOrAbort: false,
        hasNonDetCbs: false,
        hasCtxMacro: false,
        safeForBatchEval: false,
        blockCount: 0,
      };
    }

    const braceStack = [];
    const blockStack = [];
    let commentDepth = 0;
    let balanced = true;
    let hasCbs = false;
    let hasDynamicCbs = false;
    let hasSideEffectOrAbort = false;
    let hasNonDetCbs = false;
    let hasCtxMacro = false;
    let blockCount = 0;

    const classifyTag = (normTag) => {
      if (!normTag) return;
      if (CBS_SIDE_EFFECT_OR_ABORT_MACROS.has(normTag)) {
        hasSideEffectOrAbort = true;
      } else if (CBS_NON_DET_MACROS.has(normTag)) {
        hasNonDetCbs = true;
      } else if (CBS_CTX_MACROS.has(normTag)) {
        hasCtxMacro = true;
      }
    };

    const len = body.length;
    for (let i = 0; i < len; i++) {
      const ch = body.charCodeAt(i);
      if (ch === 123 && i + 1 < len && body.charCodeAt(i + 1) === 123) {
        // '{{'
        hasCbs = true;
        const isComment = i + 3 < len && body.charCodeAt(i + 2) === 47 && body.charCodeAt(i + 3) === 47;
        if (isComment) commentDepth++;
        braceStack.push({ start: i, isComment });
        i++;
        continue;
      }
      if (ch === 125 && i + 1 < len && body.charCodeAt(i + 1) === 125) {
        // '}}'
        hasCbs = true;
        if (braceStack.length === 0) {
          balanced = false;
          i++;
          continue;
        }
        const frame = braceStack.pop();
        const wasInComment = commentDepth > 0;
        if (frame.isComment) commentDepth = Math.max(0, commentDepth - 1);
        if (!wasInComment) {
          const inner = body.slice(frame.start + 2, i).trimStart();
          if (inner.startsWith('//')) {
            // comment macro
          } else if (inner.startsWith('/')) {
            const closeM = /^\/([a-zA-Z0-9_\s-]*)/.exec(inner);
            const closeTag = normalizeCbsTagName(closeM ? closeM[1] : '');
            if (blockStack.length === 0) {
              balanced = false;
            } else {
              const openTag = blockStack.pop();
              if (!isMatchingCbsBlockClose(openTag, closeTag)) {
                balanced = false;
              }
            }
            hasDynamicCbs = true;
          } else if (inner.startsWith(':')) {
            if (blockStack.length === 0) balanced = false;
            hasDynamicCbs = true;
          } else if (inner.startsWith('#')) {
            const sepIdx = inner.indexOf('::');
            const braceIdx = inner.indexOf('{{');
            let rawOpen = '';
            if (sepIdx > 1 && (braceIdx < 0 || sepIdx < braceIdx) && !/[\r\n]/.test(inner.slice(1, sepIdx))) {
              rawOpen = inner.slice(1, sepIdx);
            } else {
              const openM = /^#([a-zA-Z0-9_-]+)/.exec(inner);
              rawOpen = openM ? openM[1] : '';
            }
            const openTag = normalizeCbsTagName(rawOpen);
            if (!openTag) {
              balanced = false;
            } else {
              blockStack.push(openTag);
              blockCount++;
              hasDynamicCbs = true;
              classifyTag(openTag);
            }
          } else {
            const sepIdx = inner.indexOf('::');
            const braceIdx = inner.indexOf('{{');
            let rawHead = '';
            if (sepIdx > 0 && (braceIdx < 0 || sepIdx < braceIdx) && !/[\r\n]/.test(inner.slice(0, sepIdx))) {
              rawHead = inner.slice(0, sepIdx);
            } else {
              const upToBrace = braceIdx >= 0 ? inner.slice(0, braceIdx) : inner;
              const nlIdx = upToBrace.search(/[\r\n]/);
              rawHead = (nlIdx >= 0 ? upToBrace.slice(0, nlIdx) : upToBrace).trim();
            }
            const firstTokM = /^([^\s:{}\r\n]+)/.exec(inner);
            const fullNorm = normalizeCbsTagName(rawHead);
            const firstNorm = normalizeCbsTagName(firstTokM ? firstTokM[1] : '');
            const macroName = fullNorm || firstNorm;
            if (macroName) {
              if (!CBS_STATIC_IDENTITY_MACROS.has(macroName)) {
                hasDynamicCbs = true;
              }
              classifyTag(fullNorm);
              if (firstNorm && firstNorm !== fullNorm) {
                classifyTag(firstNorm);
              }
            }
          }
        }
        i++;
      }
    }

    if (braceStack.length > 0 || blockStack.length > 0) {
      balanced = false;
    }

    const safeForBatchEval =
      hasDynamicCbs && balanced && !hasSideEffectOrAbort && !hasNonDetCbs && !hasCtxMacro;

    return {
      hasCbs,
      hasDynamicCbs,
      balanced,
      hasSideEffectOrAbort,
      hasNonDetCbs,
      hasCtxMacro,
      safeForBatchEval,
      blockCount,
    };
  }

  function stripCbsTagsKeepingBranches(rawContent) {
    const body = stripLoreDecorators(rawContent);
    if (!body) return '';
    if (!body.includes('{{')) return body.replace(/\s+/g, ' ').trim();

    let out = '';
    const braceStack = [];
    const len = body.length;
    for (let i = 0; i < len; i++) {
      const ch = body.charCodeAt(i);
      if (ch === 123 && i + 1 < len && body.charCodeAt(i + 1) === 123) {
        if (braceStack.length === 0) out += ' ';
        braceStack.push(i);
        i++;
        continue;
      }
      if (ch === 125 && i + 1 < len && body.charCodeAt(i + 1) === 125 && braceStack.length > 0) {
        braceStack.pop();
        if (braceStack.length === 0) out += ' ';
        i++;
        continue;
      }
      if (braceStack.length === 0) {
        out += body[i];
      }
    }
    return out.replace(/\s+/g, ' ').trim();
  }

  function parseCbsToAst(rawBody) {
    const body = String(rawBody || '');
    if (!body) return { balanced: true, nodes: [] };

    const rootNodes = [];
    const frameStack = [{ tag: null, branches: [rootNodes], curBranchIdx: 0 }];
    let textBufStart = 0;
    let balanced = true;
    const len = body.length;

    const pushText = (endIdx) => {
      if (endIdx > textBufStart) {
        const curArr = frameStack[frameStack.length - 1].branches[frameStack[frameStack.length - 1].curBranchIdx];
        curArr.push({ type: 'text', value: body.slice(textBufStart, endIdx) });
      }
    };

    let i = 0;
    while (i < len) {
      if (body.charCodeAt(i) === 123 && i + 1 < len && body.charCodeAt(i + 1) === 123) {
        pushText(i);
        // Find matching closing '}}' accounting for nested '{{...}}'
        let depth = 1;
        let j = i + 2;
        while (j < len && depth > 0) {
          if (body.charCodeAt(j) === 123 && j + 1 < len && body.charCodeAt(j + 1) === 123) {
            depth++;
            j += 2;
          } else if (body.charCodeAt(j) === 125 && j + 1 < len && body.charCodeAt(j + 1) === 125) {
            depth--;
            if (depth === 0) break;
            j += 2;
          } else {
            j++;
          }
        }
        if (depth !== 0) {
          balanced = false;
          textBufStart = len;
          break;
        }
        const inner = body.slice(i + 2, j);
        const trimmed = inner.trimStart();
        const curFrame = frameStack[frameStack.length - 1];
        const curArr = curFrame.branches[curFrame.curBranchIdx];

        if (trimmed.startsWith('//')) {
          // comment: drop
        } else if (trimmed.startsWith('#')) {
          const openM = /^#([a-zA-Z0-9_]+)/.exec(trimmed);
          const openTag = openM ? openM[1].toLowerCase() : '';
          if (!openTag) {
            balanced = false;
          } else {
            const firstBranch = [];
            const blockNode = { type: 'block', tag: openTag, cond: trimmed, branches: [firstBranch] };
            curArr.push(blockNode);
            frameStack.push({ tag: openTag, branches: blockNode.branches, curBranchIdx: 0 });
          }
        } else if (trimmed.startsWith(':')) {
          if (frameStack.length <= 1) {
            balanced = false;
          } else {
            const nextBranch = [];
            curFrame.branches.push(nextBranch);
            curFrame.curBranchIdx = curFrame.branches.length - 1;
          }
        } else if (trimmed.startsWith('/')) {
          const closeM = /^\/([a-zA-Z0-9_]*)/.exec(trimmed);
          const closeTag = closeM ? closeM[1].toLowerCase() : '';
          if (frameStack.length <= 1) {
            balanced = false;
          } else {
            const popped = frameStack.pop();
            if (!isMatchingCbsBlockClose(popped.tag, closeTag)) {
              balanced = false;
            }
          }
        } else {
          curArr.push({ type: 'macro', raw: body.slice(i, j + 2), name: (trimmed.match(/^([^\s:{}\r\n]+)/) || [])[1]?.toLowerCase() || '' });
        }

        i = j + 2;
        textBufStart = i;
        continue;
      }
      i++;
    }
    if (textBufStart < len) pushText(len);
    if (frameStack.length > 1) balanced = false;

    return { balanced, nodes: rootNodes };
  }

  async function evaluateCbsLorebooksSafe(lorebookEntries, parseRisuChatFn, opts) {
    const evaluatedMap = new Map();
    const stats = {
      evaluatedMap,
      totalEntries: Array.isArray(lorebookEntries) ? lorebookEntries.length : 0,
      cbsEntries: 0,
      safeCount: 0,
      blockedCount: 0,
      nonDetCount: 0,
      unbalancedCount: 0,
      ctxMacroCount: 0,
      chunkCalls: 0,
      isolatedCalls: 0,
      fallbackCount: 0,
      supported: typeof parseRisuChatFn === 'function',
    };
    if (!Array.isArray(lorebookEntries) || lorebookEntries.length === 0) {
      return stats;
    }

    const candidates = [];
    const seenKeys = new Set();
    const dupIds = collectDuplicateLoreIds(lorebookEntries);
    for (const lb of lorebookEntries) {
      if (!lb || lb.mode === 'folder' || lb.enabled === false || typeof lb.content !== 'string') continue;
      if (hasDontActivateLoreDecorator(lb.content)) continue;
      const body = stripLoreDecorators(lb.content);
      if (!body || !body.includes('{{')) continue;
      const scan = scanCbsTemplate(lb.content);
      if (!scan.hasCbs) continue;
      stats.cbsEntries++;
      if (!scan.hasDynamicCbs) continue;
      if (!scan.balanced) {
        stats.unbalancedCount++;
        stats.fallbackCount++;
        continue;
      }
      if (scan.hasSideEffectOrAbort) {
        stats.blockedCount++;
        stats.fallbackCount++;
        continue;
      }
      if (scan.hasNonDetCbs) {
        stats.nonDetCount++;
        stats.fallbackCount++;
        continue;
      }
      if (scan.hasCtxMacro) {
        stats.ctxMacroCount++;
        stats.fallbackCount++;
        continue;
      }
      if (!scan.safeForBatchEval) {
        stats.fallbackCount++;
        continue;
      }
      const key = buildLoreEntryStableKey(lb, dupIds);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      stats.safeCount++;
      candidates.push({ key, body });
    }

    if (candidates.length === 0) return stats;
    if (typeof parseRisuChatFn !== 'function') {
      stats.fallbackCount += candidates.length;
      return stats;
    }

    const maxItems = Math.max(1, Math.min(8, Number(opts?.chunkMaxItems) || CBS_EVAL_CHUNK_MAX_ITEMS));
    const maxChars = Math.max(2048, Math.min(32768, Number(opts?.chunkMaxChars) || CBS_EVAL_CHUNK_MAX_CHARS));
    const chunks = [];
    let curChunk = [];
    let curChars = 0;
    for (const item of candidates) {
      if (curChunk.length > 0 && (curChunk.length >= maxItems || curChars + item.body.length > maxChars)) {
        chunks.push(curChunk);
        curChunk = [];
        curChars = 0;
      }
      curChunk.push(item);
      curChars += item.body.length;
    }
    if (curChunk.length > 0) chunks.push(curChunk);

    const makeSentinel = (chunkItems) => {
      for (let attempt = 0; attempt < 8; attempt++) {
        const rand = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}_${attempt}`;
        const sep = `\n\x1e<<ANCHAN_CBS_${rand}>>\x1e\n`;
        if (!chunkItems.some((it) => it.body.includes(sep) || it.body.includes(`ANCHAN_CBS_${rand}`))) {
          return sep;
        }
      }
      const fb = `\n\x1e<<ANCHAN_CBS_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}_FB>>\x1e\n`;
      return chunkItems.some((it) => it.body.includes(fb)) ? null : fb;
    };

    const runIsolated = async (chunkItems) => {
      for (const item of chunkItems) {
        try {
          stats.isolatedCalls++;
          const out = await parseRisuChatFn(item.body, { processRegex: false });
          if (typeof out === 'string') {
            evaluatedMap.set(item.key, out.replace(/\r\n?/g, '\n').trim());
          } else {
            stats.fallbackCount++;
          }
        } catch {
          stats.fallbackCount++;
        }
      }
    };

    for (const chunk of chunks) {
      if (chunk.length === 1) {
        try {
          stats.chunkCalls++;
          const out = await parseRisuChatFn(chunk[0].body, { processRegex: false });
          if (typeof out === 'string') {
            evaluatedMap.set(chunk[0].key, out.replace(/\r\n?/g, '\n').trim());
          } else {
            stats.fallbackCount++;
          }
        } catch {
          stats.fallbackCount++;
        }
        continue;
      }

      const sep = makeSentinel(chunk);
      if (!sep) {
        await runIsolated(chunk);
        continue;
      }
      const joined = chunk.map((it) => it.body).join(sep);
      try {
        stats.chunkCalls++;
        const raw = await parseRisuChatFn(joined, { processRegex: false });
        if (typeof raw !== 'string') {
          await runIsolated(chunk);
          continue;
        }
        const parts = raw.split(sep);
        if (parts.length !== chunk.length) {
          await runIsolated(chunk);
          continue;
        }
        for (let idx = 0; idx < chunk.length; idx++) {
          evaluatedMap.set(chunk[idx].key, parts[idx].replace(/\r\n?/g, '\n').trim());
        }
      } catch {
        await runIsolated(chunk);
      }
    }

    return stats;
  }

  const loreDiagCleanCache = new WeakMap();

  function getCleanedLoreDiagEntry(lb) {
    if (!lb || typeof lb.content !== 'string') return { cleaned: '', cleanedNoWs: '' };
    const cached = loreDiagCleanCache.get(lb);
    if (cached && cached.raw === lb.content) return cached;
    const cleaned = stripCbsTagsKeepingBranches(lb.content);
    const entry = { raw: lb.content, cleaned, cleanedNoWs: cleaned.replace(/\s+/g, '') };
    loreDiagCleanCache.set(lb, entry);
    return entry;
  }

  function getCleanedLoreForDiag(lb) {
    return getCleanedLoreDiagEntry(lb).cleaned;
  }

  function matchLorebookWithMacros(needle, rawNoDeco) {
    // {{char}}, {{user}}, 중첩 CBS 매크로가 렌더링되어 치환된 로어북도 고정 리터럴 청크로 매칭 (500자 절단 해제)
    const src = String(rawNoDeco || '');
    if (!src || !src.includes('{{')) return false;
    // O(n) 스택으로 최상위 {{...}} 경계에서 리터럴 세그먼트 추출 (중첩 CBS 포함)
    const staticParts = [];
    const stack = [];
    let segStart = 0;
    const len = src.length;
    for (let i = 0; i < len; i++) {
      const c = src.charCodeAt(i);
      if (c === 123 && i + 1 < len && src.charCodeAt(i + 1) === 123) {
        if (stack.length === 0 && i > segStart) {
          const part = src.slice(segStart, i).replace(/\s+/g, ' ').trim();
          if (part.length >= 14) staticParts.push(part);
        }
        stack.push(i);
        i++;
      } else if (c === 125 && i + 1 < len && src.charCodeAt(i + 1) === 125 && stack.length > 0) {
        stack.pop();
        if (stack.length === 0) segStart = i + 2;
        i++;
      }
    }
    if (stack.length === 0 && segStart < len) {
      const tailPart = src.slice(segStart).replace(/\s+/g, ' ').trim();
      if (tailPart.length >= 14) staticParts.push(tailPart);
    }
    if (staticParts.length === 0) return false;
    let hits = 0;
    for (const part of staticParts) {
      if (needle.includes(part.slice(0, 44))) {
        hits++;
        if (hits >= 2) return true;
      }
    }
    if (hits === 1 && staticParts[0].length >= 22 && needle.includes(staticParts[0].slice(0, 44))) return true;
    return false;
  }

  function identifyLorebookCulpritDetailed(diffText, lorebookEntries) {
    if (!diffText || !Array.isArray(lorebookEntries) || lorebookEntries.length === 0) return null;
    const needle = String(diffText).replace(/\s+/g, ' ').trim();
    if (needle.length < 14) return null;
    const probeA = needle.slice(0, 48);
    const probeB = needle.length > 64 ? needle.slice(16, 64) : '';
    const probeC = needle.length > 96 ? needle.slice(32, 80) : '';

    let bestNonAlways = null;
    let bestAlways = null;
    for (const lb of lorebookEntries) {
      if (!lb || lb.mode === 'folder' || typeof lb.content !== 'string') continue;
      const cleaned = getCleanedLoreForDiag(lb);
      if (cleaned.length < 14) continue;
      const headLb = cleaned.slice(0, 48);
      const hasCbs = lb.content.includes('{{');
      let score = 0;
      if (cleaned.includes(probeA)) score += 3;
      if (probeB && cleaned.includes(probeB)) score += 2;
      if (probeC && cleaned.includes(probeC)) score += 2;
      if (headLb.length >= 16 && needle.includes(headLb)) score += 4;
      if (score === 0 && hasCbs && matchLorebookWithMacros(needle, stripLoreDecorators(lb.content))) {
        score += 1;
      }
      if (score === 0) continue;
      const name = String(lb.comment || getLoreKeyString(lb) || '이름 없는 로어북').trim().slice(0, 48);
      const isAlways = isAlwaysActiveLorebook(lb);
      const hit = { name, lb, isAlways, hasCbs, cleanedLen: cleaned.length, score };
      if (!isAlways) {
        if (!bestNonAlways || hit.score > bestNonAlways.score) bestNonAlways = hit;
      } else {
        if (!bestAlways || hit.score > bestAlways.score) bestAlways = hit;
      }
    }
    if (bestNonAlways && bestAlways) {
      if (bestAlways.hasCbs && bestAlways.score > bestNonAlways.score) return bestAlways;
      return bestNonAlways;
    }
    return bestNonAlways || bestAlways;
  }

  function identifyLorebookCulprit(diffText, lorebookEntries) {
    return identifyLorebookCulpritDetailed(diffText, lorebookEntries)?.name || null;
  }

  function detectLorebookAction(prevText, currText, diffCharOffset, lorebookEntries) {
    if (!Array.isArray(lorebookEntries) || lorebookEntries.length === 0) {
      return { name: null, action: null };
    }
    const pAll = String(prevText || '');
    const cAll = String(currText || '');
    // 공통 프리픽스 경계에서 로어북 시작 헤더가 잘리지 않도록 24자 앞부터 포함
    const ctxStart = Math.max(0, diffCharOffset - 24);
    const currTail = cAll.slice(diffCharOffset, diffCharOffset + 240);
    const currAnchor = currTail.replace(/\s+/g, ' ').trim().slice(0, 32);
    const normPrevFromDiff = pAll.slice(diffCharOffset, diffCharOffset + 32768).replace(/\s+/g, ' ');
    const anchorPosInPrev = currAnchor.length >= 16 ? normPrevFromDiff.indexOf(currAnchor, 4) : -1;

    const isSameAlwaysContext = (matched, textBeforeDiff, textAfterDiff) => {
      if (!matched || !matched.isAlways || !matched.hasCbs) return false;
      const { cleaned, cleanedNoWs } = getCleanedLoreDiagEntry(matched.lb);
      if (cleaned.length < 32) return false;
      const beforeNorm = String(textBeforeDiff || '').replace(/\s+/g, ' ').trim();
      if (beforeNorm.length >= 20) {
        const tailProbe = beforeNorm.slice(-48);
        if (tailProbe.length >= 16 && cleaned.includes(tailProbe)) return true;
        const shortTail = beforeNorm.slice(-28);
        if (shortTail.length >= 16 && cleaned.includes(shortTail)) return true;
        if (beforeNorm.length >= 64) {
          const shiftedBefore = beforeNorm.slice(-96, -32);
          if (shiftedBefore.length >= 16 && cleaned.includes(shiftedBefore)) return true;
        }
        const beforeNoWs = beforeNorm.replace(/\s+/g, '');
        if (beforeNoWs.length >= 24) {
          const bNoWsProbe = beforeNoWs.slice(-36);
          if (bNoWsProbe.length >= 18 && cleanedNoWs.includes(bNoWsProbe)) return true;
          if (beforeNoWs.length >= 56) {
            const bNoWsShift = beforeNoWs.slice(-64, -20);
            if (bNoWsShift.length >= 18 && cleanedNoWs.includes(bNoWsShift)) return true;
          }
        }
      }
      const afterNorm = String(textAfterDiff || '').replace(/\s+/g, ' ').trim();
      if (afterNorm.length >= 20) {
        const headProbe = afterNorm.slice(0, 48);
        if (headProbe.length >= 16 && cleaned.includes(headProbe)) return true;
        const shortHead = afterNorm.slice(0, 28);
        if (shortHead.length >= 16 && cleaned.includes(shortHead)) return true;
        if (afterNorm.length >= 64) {
          const shiftedAfter = afterNorm.slice(32, 80);
          if (shiftedAfter.length >= 16 && cleaned.includes(shiftedAfter)) return true;
        }
        const afterNoWs = afterNorm.replace(/\s+/g, '');
        if (afterNoWs.length >= 24) {
          const aNoWsProbe = afterNoWs.slice(0, 36);
          if (aNoWsProbe.length >= 18 && cleanedNoWs.includes(aNoWsProbe)) return true;
          if (afterNoWs.length >= 56) {
            const aNoWsShift = afterNoWs.slice(16, 56);
            if (aNoWsShift.length >= 18 && cleanedNoWs.includes(aNoWsShift)) return true;
          }
        }
      }
      return false;
    };

    const resolveActionForMatch = (matched, baseAction, spanLen) => {
      if (
        matched.isAlways &&
        matched.hasCbs &&
        ((spanLen > 0 && spanLen < matched.cleanedLen * 0.85) ||
          isSameAlwaysContext(
            matched,
            pAll.slice(Math.max(0, diffCharOffset - 300), diffCharOffset),
            cAll.slice(diffCharOffset, diffCharOffset + 300)
          ))
      ) {
        return { name: matched.name, action: 'mutated_cbs' };
      }
      return { name: matched.name, action: baseAction };
    };

    if (anchorPosInPrev >= 4) {
      // 제거된 정확한 구간만 잘라내어 뒤따르는 무고한 로어북이 오매칭되지 않게 격리!
      const prefixLead = pAll.slice(ctxStart, diffCharOffset);
      const removedRaw = normPrevFromDiff.slice(0, anchorPosInPrev);
      const removedWithLead = (prefixLead + removedRaw).slice(0, 260);
      let matched = identifyLorebookCulpritDetailed(removedWithLead, lorebookEntries);
      if (!matched) {
        const removedPure = removedRaw.trim().slice(0, 260);
        matched = identifyLorebookCulpritDetailed(removedPure, lorebookEntries);
      }
      if (matched) return resolveActionForMatch(matched, 'removed', removedRaw.trim().length);
    }

    const prevTail = pAll.slice(diffCharOffset, diffCharOffset + 240);
    const prevAnchor = prevTail.replace(/\s+/g, ' ').trim().slice(0, 32);
    const normCurrFromDiff = cAll.slice(diffCharOffset, diffCharOffset + 32768).replace(/\s+/g, ' ');
    const anchorPosInCurr = prevAnchor.length >= 16 ? normCurrFromDiff.indexOf(prevAnchor, 4) : -1;
    if (anchorPosInCurr >= 4) {
      const prefixLead = cAll.slice(ctxStart, diffCharOffset);
      const insertedRaw = normCurrFromDiff.slice(0, anchorPosInCurr);
      const insertedWithLead = (prefixLead + insertedRaw).slice(0, 260);
      let matched = identifyLorebookCulpritDetailed(insertedWithLead, lorebookEntries);
      if (!matched) {
        const insertedPure = insertedRaw.trim().slice(0, 260);
        matched = identifyLorebookCulpritDetailed(insertedPure, lorebookEntries);
      }
      if (matched) return resolveActionForMatch(matched, 'inserted', insertedRaw.trim().length);
    }

    const currCtx = cAll.slice(ctxStart, diffCharOffset + 260);
    let insertedMatch = identifyLorebookCulpritDetailed(currCtx, lorebookEntries);
    if (!insertedMatch) {
      insertedMatch = identifyLorebookCulpritDetailed(cAll.slice(diffCharOffset, diffCharOffset + 260), lorebookEntries);
    }
    if (insertedMatch) return resolveActionForMatch(insertedMatch, 'inserted', 0);

    const prevCtx = pAll.slice(ctxStart, diffCharOffset + 260);
    let fallbackRemoved = identifyLorebookCulpritDetailed(prevCtx, lorebookEntries);
    if (!fallbackRemoved) {
      fallbackRemoved = identifyLorebookCulpritDetailed(pAll.slice(diffCharOffset, diffCharOffset + 260), lorebookEntries);
    }
    if (fallbackRemoved) return resolveActionForMatch(fallbackRemoved, 'removed', 0);

    return { name: null, action: null };
  }

  function computePrefixDiff(prevSegs, currSegs, opts) {
    const format = opts?.format || 'unknown';
    const lastBpIdx = typeof opts?.lastBpIdx === 'number' ? opts.lastBpIdx : -1;
    const laneKind = opts?.laneKind || 'main';
    const isPluginLane = laneKind === 'plugin';
    const lorebookEntries = isPluginLane ? null : opts?.lorebookEntries || null;

    // 서버 상태 체인 (previous_interaction_id / previous_response_id)은 서버 측에서 이전 프리픽스를 유지
    if (Array.isArray(currSegs) && currSegs[0]?.role === 'prev_resp') {
      return makeNonComparableDiff(
        currSegs.reduce((a, s) => a + s.text.length, 0),
        'stateful_chain',
        '서버 상태 체인 유지 (previous_interaction_id / previous_response_id)',
        buildSegmentMapSummary(currSegs, -1, isPluginLane),
        Array.isArray(prevSegs) ? prevSegs.reduce((a, s) => a + s.text.length, 0) : 0
      );
    }

    if (!Array.isArray(prevSegs) || prevSegs.length === 0) {
      return makeNonComparableDiff(
        Array.isArray(currSegs) ? currSegs.reduce((a, s) => a + s.text.length, 0) : 0,
        'baseline',
        '기준 턴 등록 (다음 턴부터 프리픽스 비교 시작)',
        buildSegmentMapSummary(currSegs, -1, isPluginLane)
      );
    }

    const prevTotalChars = prevSegs.reduce((a, s) => a + s.text.length, 0);
    const currTotalChars = currSegs.reduce((a, s) => a + s.text.length, 0);
    let sameChars = 0;
    const minLen = Math.min(prevSegs.length, currSegs.length);
    let diffSegIdx = -1;
    let diffCharOffset = 0;
    let roleChangedOnly = false;

    for (let i = 0; i < minLen; i++) {
      const a = prevSegs[i];
      const b = currSegs[i];
      if (a.role === b.role && a.text === b.text) {
        sameChars += a.text.length;
        continue;
      }
      diffSegIdx = i;
      if (a.role !== b.role && a.text === b.text) {
        roleChangedOnly = true;
        diffCharOffset = 0;
        break;
      }
      const limit = Math.min(a.text.length, b.text.length);
      let j = 0;
      while (j < limit && a.text.charCodeAt(j) === b.text.charCodeAt(j)) {
        j++;
      }
      j = adjustSurrogateStart(a.text, j);
      j = adjustSurrogateStart(b.text, j);
      diffCharOffset = j;
      sameChars += j;
      break;
    }

    // 앞 세그먼트가 전부 일치한 경우
    const prevSysSeg = prevSegs[0]?.role === 'system' ? prevSegs[0] : prevSegs[0]?.role === 'explicit_cache' && prevSegs[1]?.role === 'system' ? prevSegs[1] : null;
    const prevSysEstTokens = prevSysSeg ? estimateTokens(prevSysSeg.text) : 0;

    if (diffSegIdx === -1) {
      if (currSegs.length >= prevSegs.length) {
        const samePrefixEstTokens = prevSegs.reduce((acc, s) => acc + estimateTokens(s.text), 0);
        return {
          comparable: true,
          prefixMatchPct: 100.0,
          samePrefixChars: prevTotalChars,
          samePrefixEstTokens,
          prevTailEstTokens: 0,
          prevSysEstTokens,
          prevTotalChars,
          currTotalChars,
          firstDiff: null,
          causeCode: 'append_ok',
          causeLabel: '정상 누적 (직전 프롬프트 100% 유지)',
          culpritLorebook: null,
          afterBreakpoint: false,
          segmentMap: buildSegmentMapSummary(currSegs, -1, isPluginLane),
        };
      }
      let samePrefixEstTokens = 0;
      let prevTailEstTokens = 0;
      for (let i = 0; i < prevSegs.length; i++) {
        const est = estimateTokens(prevSegs[i].text);
        if (i < currSegs.length) samePrefixEstTokens += est;
        else prevTailEstTokens += est;
      }
      const pct = prevTotalChars > 0 ? Number(Math.min(100, (sameChars / prevTotalChars) * 100).toFixed(1)) : 100;
      return {
        comparable: true,
        prefixMatchPct: pct,
        samePrefixChars: sameChars,
        samePrefixEstTokens,
        prevTailEstTokens,
        prevSysEstTokens,
        prevTotalChars,
        currTotalChars,
        firstDiff: {
          segIndex: currSegs.length,
          role: prevSegs[currSegs.length]?.role || 'unknown',
          label: prevSegs[currSegs.length]?.label || `세그먼트 #${currSegs.length + 1}`,
          charOffset: 0,
          prevSnippet: snippetAround(prevSegs[currSegs.length]?.text || '', 0, 80),
          currSnippet: '(삭제됨 / 되감기)',
        },
        causeCode: isPluginLane ? 'plugin_payload_changed' : 'rewind_or_reroll',
        causeLabel: isPluginLane
          ? '플러그인 입력 컨텍스트 갱신 (앞쪽 시스템 캐시 유지)'
          : '대화 되감기·리롤 또는 뒤 메시지 축소',
        culpritLorebook: null,
        afterBreakpoint: lastBpIdx >= 0 && currSegs.length > lastBpIdx,
        segmentMap: buildSegmentMapSummary(currSegs, -1, isPluginLane),
      };
    }

    const pct = prevTotalChars > 0 ? Number(Math.min(100, (sameChars / prevTotalChars) * 100).toFixed(1)) : 0;
    const prevS = prevSegs[diffSegIdx];
    const currS = currSegs[diffSegIdx];
    const prevSnip = roleChangedOnly
      ? `[role: ${prevS.role}] ${snippetAround(prevS.text, 0, 64)}`
      : snippetAround(prevS.text, diffCharOffset, 80);
    const currSnip = roleChangedOnly
      ? `[role: ${currS.role}] ${snippetAround(currS.text, 0, 64)}`
      : snippetAround(currS.text, diffCharOffset, 80);

    // Anthropic cache_control 브레이크포인트 뒤쪽 변경 판별
    const afterBreakpoint = format === 'anthropic' && lastBpIdx >= 0 && diffSegIdx > lastBpIdx;
    const lbInfo =
      afterBreakpoint || isPluginLane
        ? { name: null, action: null }
        : detectLorebookAction(prevS.text, currS.text, diffCharOffset, lorebookEntries);
    const culpritLorebook = lbInfo.name;
    const culpritAction = lbInfo.action;

    let causeCode = 'prefix_mutated';
    let causeLabel = `${currS.label} 앞부분 변동`;
    let detectedCulprit = culpritLorebook;
    let detectedAction = culpritAction;
    let depthShiftTo = -1;

    const shiftDelta =
      currSegs[diffSegIdx + 1] && prevS.text === currSegs[diffSegIdx + 1].text
        ? 1
        : currSegs[diffSegIdx + 2] && prevS.text === currSegs[diffSegIdx + 2].text
          ? 2
          : 0;
    const isDepthShifted =
      shiftDelta > 0 &&
      currSegs.length > prevSegs.length &&
      currSegs.length - (diffSegIdx + shiftDelta) === prevSegs.length - diffSegIdx;

    let samePrefixEstTokens = 0;
    let prevTailEstTokens = 0;
    for (let i = 0; i < prevSegs.length; i++) {
      if (i < diffSegIdx) {
        samePrefixEstTokens += estimateTokens(prevSegs[i].text);
      } else if (i === diffSegIdx) {
        if (diffCharOffset > 0) samePrefixEstTokens += estimateTokens(prevS.text.slice(0, diffCharOffset));
        if (diffCharOffset < prevS.text.length) prevTailEstTokens += estimateTokens(prevS.text.slice(diffCharOffset));
      } else {
        prevTailEstTokens += estimateTokens(prevSegs[i].text);
      }
    }

    // 0) 브레이크포인트 뒤쪽 변경 (Anthropic 정석 세팅)
    if (afterBreakpoint) {
      causeCode = 'after_breakpoint_ok';
      causeLabel = `캐시 핀(#${lastBpIdx + 1}) 뒤쪽 변경 — 앞쪽 캐시 구간 100% 보호됨`;
    }
    // 0B) 플러그인 레인에서 앞쪽 system이 100% 일치하고 비-system 입력 페이로드 세그먼트(#1+)만 교체된 정상 갱신
    else if (isPluginLane && diffSegIdx > 0 && !roleChangedOnly && currS.role !== 'system' && prevS.role !== 'system') {
      causeCode = 'plugin_payload_changed';
      causeLabel = '플러그인 입력 컨텍스트 갱신 (앞쪽 시스템 캐시 유지)';
    }
    // 1A) Depth 고정 주입 이동 (끝에서 N칸 앞 로어북/작가의 노트가 대화 진행에 따라 뒤로 밀림!)
    else if (isDepthShifted) {
      depthShiftTo = diffSegIdx + shiftDelta;
      const shiftedName = identifyLorebookCulprit(prevS.text.slice(0, 600), lorebookEntries);
      if (shiftedName) {
        detectedCulprit = shiftedName;
        detectedAction = 'shifted';
      }
      const hint = extractHeaderHint(prevS.text);
      const isBenignSmallTailShift = !shiftedName && pct >= 95 && prevTailEstTokens < 500;
      causeCode = 'depth_shifted';
      causeLabel = shiftedName
        ? `로어북 [${shiftedName}] (Depth 주입)이 #${diffSegIdx + 1} → #${depthShiftTo + 1} 위치로 밀리며 뒤쪽 캐시가 끊김`
        : isBenignSmallTailShift
          ? `소형 후위 블록${hint ? ` [${hint}]` : ''}이 #${diffSegIdx + 1} → #${depthShiftTo + 1} 위치로 정상 이동 (앞단 ${pct}% 캐시 유지)`
          : `Depth 고정 주입 블록${hint ? ` [${hint}]` : ''}이 #${diffSegIdx + 1} → #${depthShiftTo + 1} 위치로 밀리며 뒤쪽 캐시가 끊김`;
    }
    // 1B) 중간 삽입 (로어북 / 장기기억 / 모듈): 직전 블록이 뒤로 밀려난 경우 (tail_edit보다 먼저 판정!)
    else if (shiftDelta > 0) {
      const insName = identifyLorebookCulprit(currS.text.slice(0, 600), lorebookEntries);
      if (insName) {
        detectedCulprit = insName;
        detectedAction = 'inserted';
      }
      const hint = extractHeaderHint(currS.text);
      causeCode = 'injected_before_cache';
      causeLabel = insName
        ? `로어북 [${insName}] 항목이 #${diffSegIdx + 1} 위치에 새로 끼어듦`
        : `로어북·장기기억·모듈 블록${hint ? ` [${hint}]` : ''}이 #${diffSegIdx + 1} 위치에 새로 끼어듦`;
    }
    // 2) 되감기/축소 직후 재전송 또는 직전 AI 메시지 리롤·수정 (세그먼트 #0 시스템 파손 제외!)
    else if (
      (currSegs.length < prevSegs.length && diffSegIdx >= currSegs.length - 1 && diffSegIdx > 0) ||
      (diffSegIdx > 0 && diffSegIdx === prevSegs.length - 2 && currSegs.length <= prevSegs.length)
    ) {
      causeCode = 'rewind_or_reroll';
      causeLabel = '직전 응답 리롤·수정 또는 대화 되감기';
    }
    // 3) 마지막 세그먼트 변경 (작가의 노트 이동·마지막 유저 메시지 수정 등; 단일 Squash 세그먼트 앞부분 파손·상시 CBS 로어북 변동 제외)
    else if (
      diffSegIdx === prevSegs.length - 1 &&
      (diffSegIdx > 0 || (pct >= 85 && !(detectedCulprit && detectedAction === 'mutated_cbs')))
    ) {
      causeCode = 'tail_edit';
      causeLabel = '마지막 메시지·작가의 노트 변동 (앞쪽 캐시는 유지)';
    }
    // 4) Role만 변경된 경우
    else if (roleChangedOnly) {
      causeCode = 'role_changed';
      causeLabel = `${currS.label} 역할(role) 변경 (${prevS.role} → ${currS.role})`;
    }
    // 5A) 장기기억·동적 검색 블록 (AC2 / Hypa / HypaPlus / JevArchive / Librarian / Custom 등이 System 앞부분에서 매 턴 변경)
    else if (diffSegIdx === 0 && looksLikeDynamicMemoryDiff(prevSnip, currSnip, opts?.customLtmRules)) {
      causeCode = 'dynamic_memory';
      causeLabel = '시스템 프롬프트 앞쪽에 주입된 장기기억·동적 검색 블록이 매 턴 바뀜';
    }
    // 5A-2) 시스템 프롬프트 맨 끝 순수 적층 (접두사 100% 일치 + 끝단 추가)
    else if (
      diffSegIdx === 0 &&
      diffCharOffset === prevS.text.length &&
      currS.text.length > prevS.text.length &&
      !detectedCulprit
    ) {
      causeCode = 'system_appended';
      causeLabel =
        '시스템 프롬프트 맨 끝에 새 내용이 적층됨 — 정적 시스템과 분리하지 않으면 Gemini 체크포인트 #1이 매 턴 갱신됨';
    }
    // 5B) 동적 시간/날짜/랜덤 매크로 (System — 상시 CBS 로어북 내부 변동이 확정된 경우는 8번으로 넘겨 정확 지목!)
    else if (
      diffSegIdx === 0 &&
      !(detectedCulprit && detectedAction === 'mutated_cbs') &&
      looksLikeDynamicMacroDiff(prevSnip, currSnip)
    ) {
      causeCode = 'dynamic_macro';
      causeLabel = '시스템 프롬프트 내 동적 시간·날짜·랜덤 매크로 변동 의심';
    }
    // 6) 앞쪽 대화 잘림 (슬라이딩 윈도우: user 1개 또는 user+model 2개 쌍 삭제 모두 감지!)
    else if (
      diffSegIdx >= 1 &&
      diffSegIdx <= 3 &&
      prevS.role !== 'system' &&
      prevSegs.length >= 6 &&
      ((prevSegs[diffSegIdx + 1] && currS.text === prevSegs[diffSegIdx + 1].text) ||
        (prevSegs[diffSegIdx + 2] && currS.text === prevSegs[diffSegIdx + 2].text))
    ) {
      causeCode = 'sliding_window';
      causeLabel = '컨텍스트 한도 도달로 오래된 앞 대화가 잘려 나감 (슬라이딩 윈도우)';
    }
    // 7) 중간 제거
    else if (
      (prevSegs[diffSegIdx + 1] && currS.text === prevSegs[diffSegIdx + 1].text) ||
      (prevSegs[diffSegIdx + 2] && currS.text === prevSegs[diffSegIdx + 2].text)
    ) {
      const remName = identifyLorebookCulprit(prevS.text.slice(0, 600), lorebookEntries);
      if (remName) {
        detectedCulprit = remName;
        detectedAction = 'removed';
      }
      const hint = extractHeaderHint(prevS.text);
      causeCode = 'removed_block';
      causeLabel = remName
        ? `로어북 [${remName}] 항목이 #${diffSegIdx + 1} 위치에서 비활성화(제거)됨`
        : `#${diffSegIdx + 1} 위치의 로어북·메시지 블록${hint ? ` [${hint}]` : ''}이 비활성화되며 뒤가 밀림`;
    }
    // 8) System 내부 변경 (상시 CBS 로어북 내부 변동 · 일반 로어북 삽입·제거 구분!)
    else if (diffSegIdx === 0) {
      if (detectedCulprit && detectedAction === 'mutated_cbs') {
        causeCode = 'lorebook_cbs_mutated';
        causeLabel = `상시 로어북 [${detectedCulprit}] 내부 CBS 동적 내용이 변동됨`;
      } else if (detectedCulprit && detectedAction === 'removed') {
        causeCode = 'removed_block';
        causeLabel = `시스템 프롬프트 내부에서 로어북 [${detectedCulprit}] 항목이 비활성화(제거)됨`;
      } else if (detectedCulprit) {
        causeCode = 'injected_before_cache';
        causeLabel = `시스템 프롬프트 내부에 로어북 [${detectedCulprit}] 항목이 새로 삽입됨`;
      } else {
        causeCode = 'system_changed';
        causeLabel = '시스템 프롬프트·프리셋·동적 삽입 내용이 앞부분에서 변경됨';
      }
    }
    // 9) 본문 내 장기기억 / 로어북 / 동적 매크로
    else if (looksLikeDynamicMemoryDiff(prevSnip, currSnip, opts?.customLtmRules)) {
      causeCode = 'dynamic_memory';
      causeLabel = `${currS.label} 내부의 장기기억·동적 검색 블록이 매 턴 바뀜`;
    } else if (detectedCulprit) {
      if (detectedAction === 'mutated_cbs') {
        causeCode = 'lorebook_cbs_mutated';
        causeLabel = `상시 로어북 [${detectedCulprit}] 내부 CBS 동적 내용이 변동됨`;
      } else {
        causeCode = detectedAction === 'removed' ? 'removed_block' : 'injected_before_cache';
        causeLabel =
          detectedAction === 'removed'
            ? `${currS.label} 내부에서 로어북 [${detectedCulprit}] 항목이 비활성화(제거)됨`
            : `${currS.label} 내부에 로어북 [${detectedCulprit}] 항목이 새로 반영됨`;
      }
    } else if (looksLikeDynamicMacroDiff(prevSnip, currSnip)) {
      causeCode = 'dynamic_macro';
      causeLabel = `${currS.label} 내부의 동적 매크로·숫자 변동 의심`;
    }

    return {
      comparable: true,
      prefixMatchPct: pct,
      samePrefixChars: sameChars,
      samePrefixEstTokens,
      prevTailEstTokens,
      prevSysEstTokens,
      prevTotalChars,
      currTotalChars,
      firstDiff: {
        segIndex: diffSegIdx,
        shiftTo: depthShiftTo,
        role: currS.role,
        label: currS.label,
        charOffset: diffCharOffset,
        prevSnippet: prevSnip,
        currSnippet: currSnip,
        prevCtxText: prevS.text.slice(Math.max(0, diffCharOffset - 24), diffCharOffset + 2000),
        currCtxText: currS.text.slice(Math.max(0, diffCharOffset - 24), diffCharOffset + 2000),
        ctxLocalOffset: Math.min(24, diffCharOffset),
      },
      causeCode,
      causeLabel,
      culpritLorebook: detectedCulprit,
      culpritAction: detectedAction,
      afterBreakpoint,
      segmentMap: buildSegmentMapSummary(currSegs, afterBreakpoint ? -1 : diffSegIdx, isPluginLane),
    };
  }

  function computeGemini4DeadzoneDiag(entry, prevPromptTokens) {
    if (!entry || entry.isError || entry.laneKind !== 'main' || entry.isReroll) return null;
    const isGemini4Fmt =
      entry.format === 'gemini' ||
      entry.format === 'gemini_interactions' ||
      entry.format === 'openai' ||
      entry.format === 'openai_responses';
    const isGemini4Model = /(?:^|[/:_\- ])gemini[-_. ]?4(?=$|[-_. /])/i.test(String(entry.model || ''));
    if (!isGemini4Fmt || !isGemini4Model) return null;

    const d = entry.diff;
    if (!d || !d.comparable || !d.firstDiff) return null;
    if (typeof d.firstDiff.segIndex !== 'number' || d.firstDiff.segIndex < 1) return null;
    const tailCauseOk =
      d.causeCode === 'depth_shifted' ||
      d.causeCode === 'tail_edit' ||
      (d.causeCode === 'prefix_mutated' && (d.prefixMatchPct ?? 0) >= 60);
    if (!tailCauseOk) return null;

    const prevTailEstTokens = Number(d.prevTailEstTokens) || 0;
    const samePrefixEstTokens = Number(d.samePrefixEstTokens) || 0;
    const sysEstTokens = Number(d.prevSysEstTokens) || 0;
    if (samePrefixEstTokens < 4096) return null;

    const prevPrompt = Number.isFinite(Number(prevPromptTokens)) && Number(prevPromptTokens) > GEMINI4_DEADZONE_TOKENS
      ? Math.round(Number(prevPromptTokens))
      : null;
    const expectedCheckpoint2Tokens = prevPrompt != null ? prevPrompt - GEMINI4_DEADZONE_TOKENS : null;

    const u = entry.usage;
    if (u && u.found && !entry.usageSuspicious) {
      const promptTokens = Math.max(0, Number(u.promptTokens) || 0);
      const cachedTokens = Math.max(0, Number(u.cachedTokens) || 0);
      if (promptTokens < 4096) return null;
      if (prevPrompt != null && cachedTokens > 0 && cachedTokens >= expectedCheckpoint2Tokens - 256) {
        return null;
      }
      const sysHitCeiling = sysEstTokens > 0 ? Math.max(Math.round(sysEstTokens * 1.45), sysEstTokens + 600) : 1024;
      const sysOnlyHit = (cachedTokens > 0 && cachedTokens <= sysHitCeiling) || (cachedTokens === 0 && sysEstTokens < 4096);
      const bigMissDespitePrefix =
        samePrefixEstTokens >= cachedTokens + 2000 &&
        (u.hitPct ?? 100) < 45 &&
        cachedTokens < promptTokens * 0.45;
      if (prevTailEstTokens >= 1800 && sysOnlyHit && bigMissDespitePrefix) {
        const isConfirmed = prevTailEstTokens >= GEMINI4_DEADZONE_TOKENS && cachedTokens > 0;
        const summary = isConfirmed
          ? `Gemini 4 2,049 토큰 데드존 초과 확정 — 뒤로 밀린 꼬리 ~${formatNumber(prevTailEstTokens)} tok (> 2,049)로 체크포인트 #2 무효화, systemInstruction(${formatNumber(cachedTokens)} tok, ${formatPct(u.hitPct)})만 적중`
          : prevTailEstTokens >= GEMINI4_DEADZONE_TOKENS
            ? `Gemini 4 2,049 토큰 데드존 초과 의심 — 뒤로 밀린 꼬리 ~${formatNumber(prevTailEstTokens)} tok (> 2,049) · 0% 적중 (TTL 만료 또는 체크포인트 #1/#2 동시 미적중)`
            : cachedTokens > 0
              ? `Gemini 4 2,049 토큰 데드존 근접 의심 — 뒤로 밀린 꼬리 ~${formatNumber(prevTailEstTokens)} tok (2,049 데드존 근접)으로 체크포인트 #2 미적중, systemInstruction(${formatNumber(cachedTokens)} tok, ${formatPct(u.hitPct)})만 적중`
              : `Gemini 4 2,049 토큰 데드존 근접 의심 — 뒤로 밀린 꼬리 ~${formatNumber(prevTailEstTokens)} tok (2,049 데드존 근접)으로 체크포인트 #2 미적중 (0% 적중)`;
        return {
          detected: true,
          level: isConfirmed ? 'confirmed' : 'suspected',
          deadzoneTokens: GEMINI4_DEADZONE_TOKENS,
          prevTailEstTokens,
          samePrefixEstTokens,
          sysEstTokens,
          cachedTokens,
          promptTokens,
          sysOnlyHit: true,
          expectedCheckpoint2Tokens,
          summary,
        };
      }
      return null;
    }

    // 스트리밍 등 usage 미측정 상태: 꼬리가 2,049 데드존을 명백히 초과한 경우 위험 경보
    if (prevTailEstTokens >= GEMINI4_DEADZONE_TOKENS && (d.prefixMatchPct ?? 0) >= 50) {
      return {
        detected: true,
        level: 'suspected',
        deadzoneTokens: GEMINI4_DEADZONE_TOKENS,
        prevTailEstTokens,
        samePrefixEstTokens,
        sysEstTokens,
        cachedTokens: null,
        promptTokens: null,
        sysOnlyHit: false,
        expectedCheckpoint2Tokens,
        summary: `Gemini 4 2,049 토큰 데드존 초과 위험 — 뒤로 밀린 꼬리 ~${formatNumber(prevTailEstTokens)} tok (> 2,049)로 체크포인트 #2 무효화(systemInstruction만 적중) 가능성 높음`,
      };
    }
    return null;
  }

  // =========================================================================
  // 5. 경보 판정 엔진 (채팅방별 격리 · 모델별 최소토큰 · 웜업/스트리밍 분리)
  // =========================================================================

  function addBoundedSetId(setObj, id, limit = MAX_TTL_ALARM_ENTRY_IDS) {
    if (!id || !(setObj instanceof Set)) return;
    if (setObj.has(id)) setObj.delete(id);
    setObj.add(id);
    while (setObj.size > limit) {
      const oldest = setObj.values().next().value;
      setObj.delete(oldest);
    }
  }

  function computeTtlInfo(latestMain, ttlMode, nowMs, alarmLeadSec) {
    const mode = parseTtlMode(ttlMode);
    if (!latestMain || latestMain.isError || mode === 'off') return null;
    if (typeof latestMain.ts !== 'number' || !Number.isFinite(latestMain.ts) || latestMain.ts <= 0) return null;

    const hasExplicitCache = Boolean(
      latestMain.hasExplicitCache ||
        latestMain._segments?.[0]?.role === 'explicit_cache' ||
        latestMain.diff?.segmentMap?.[0]?.role === 'explicit_cache'
    );
    const bpCount =
      typeof latestMain.cacheBreakpointCount === 'number'
        ? latestMain.cacheBreakpointCount
        : hasExplicitCache
          ? Math.max(0, (latestMain.cacheControlCount || 0) - 1)
          : latestMain.cacheControlCount || 0;
    const validUsage = latestMain.usage?.found && !latestMain.usageSuspicious ? latestMain.usage : null;
    const hasMeasuredCacheActivity = Boolean(
      validUsage && ((validUsage.cachedTokens || 0) > 0 || (validUsage.cacheCreationTokens || 0) > 0)
    );
    const effTokens =
      validUsage && validUsage.promptTokens > 0
        ? validUsage.promptTokens
        : Math.max(0, Number(latestMain.estTokens) || 0);
    const minCacheTokens = getMinCacheTokensForModel(latestMain.model, latestMain.format);

    let ttlMs = 0;
    let kind = 'strict';
    if (mode === '5m') {
      ttlMs = 5 * 60 * 1000;
      kind = 'manual';
    } else if (mode === '1h') {
      ttlMs = 60 * 60 * 1000;
      kind = 'manual';
    } else {
      if (hasExplicitCache) return null;
      if (latestMain.format === 'anthropic' || bpCount > 0) {
        if (validUsage ? !hasMeasuredCacheActivity : bpCount === 0) return null;
        ttlMs =
          latestMain.cacheControlTtl === '1h' || latestMain.cacheControlTtl === '3600s'
            ? 60 * 60 * 1000
            : 5 * 60 * 1000;
        kind = 'strict';
      } else if (latestMain.format === 'gemini' || latestMain.format === 'gemini_interactions') {
        if (effTokens < minCacheTokens && !hasMeasuredCacheActivity) return null;
        ttlMs = 5 * 60 * 1000;
        kind = 'estimated';
      } else if (latestMain.format === 'openai' || latestMain.format === 'openai_responses') {
        if (effTokens < minCacheTokens && !hasMeasuredCacheActivity) return null;
        ttlMs =
          latestMain.cacheRetention === '24h'
            ? 24 * 60 * 60 * 1000
            : latestMain.cacheRetention === '1h'
              ? 60 * 60 * 1000
              : 5 * 60 * 1000;
        kind = 'estimated';
      } else {
        return null;
      }
    }

    const effNow = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
    const elapsed = Math.max(0, effNow - latestMain.ts);
    const remainingMs = Math.max(0, ttlMs - elapsed);
    const expired = remainingMs <= 0;
    const leadSec =
      alarmLeadSec === undefined || alarmLeadSec === null
        ? 45
        : typeof alarmLeadSec === 'number' && Number.isFinite(alarmLeadSec)
          ? Math.max(0, alarmLeadSec)
          : 45;
    const leadMs = leadSec * 1000;
    const expiringSoon = leadMs > 0 && remainingMs > 0 && remainingMs <= leadMs;
    const countdown = formatCountdown(remainingMs);
    const label = expired
      ? kind === 'estimated'
        ? '캐시 만료 (추정)'
        : '캐시 TTL 만료됨'
      : kind === 'estimated'
        ? `캐시 ~${countdown} (추정)`
        : `캐시 TTL ${countdown}`;
    const chipText = formatTtlChipText(remainingMs, kind);
    const tooltip =
      kind === 'estimated'
        ? '암시적 캐시 유지 시간 추정치 (서버 부하에 따라 변동 가능)'
        : '캐시 TTL 카운트다운';

    return {
      ttlMs,
      remainingMs,
      expired,
      expiringSoon,
      kind,
      countdown,
      label,
      chipText,
      tooltip,
      effTokens,
    };
  }

  function buildTtlAlarmCopy(ttlInfo, effTokens, chibiTone) {
    const remMs = Math.max(0, Number(ttlInfo?.remainingMs) || 0);
    const remSec = Math.max(5, Math.ceil(remMs / 5000) * 5);
    const tokStr = formatNumber(effTokens);
    const isEst = ttlInfo?.kind === 'estimated';
    if (isEst) {
      if (chibiTone) {
        return {
          remSec,
          shortTitle: `삐삐! 캐시 식을 때 됨니다! (약 ${remSec}초 전 추정)`,
          bubbleText: `암시적 캐시 추정 시간임니다. 이어서 대화하실 거면 슬슬 보내주십쇼! (~${tokStr} tok)`,
        };
      }
      return {
        remSec,
        shortTitle: `암시적 캐시 만료 임박 (약 ${remSec}초 전 추정)`,
        bubbleText: `프로바이더 암시적 캐시 추정 유지 시간입니다. 대화를 이어가려면 곧 전송해 주세요. (~${tokStr} tok)`,
      };
    }
    if (chibiTone) {
      return {
        remSec,
        shortTitle: `삐삐! 캐시 식기 ${remSec}초 전임니다!`,
        bubbleText: `지금 한 턴 보내시면 캐시 타이머가 연장됨니다! (~${tokStr} tok)`,
      };
    }
    return {
      remSec,
      shortTitle: `캐시 만료 ${remSec}초 전`,
      bubbleText: `만료 전에 다음 요청을 전송하면 캐시 TTL이 갱신됩니다. (~${tokStr} tok)`,
    };
  }

  function evaluateTtlAlarmState(store, history, config, activeChatKey, nowMs, guardStatus, opts) {
    const empty = (reason, extra) => ({
      shouldShow: false,
      newlyFired: false,
      entryId: null,
      remSec: 0,
      effTokens: 0,
      ttlInfo: null,
      shortTitle: '',
      bubbleText: '',
      reason,
      ...(extra || {}),
    });

    const cfg = config || {};
    const alarmSec = typeof cfg.ttlAlarmSec === 'number' && Number.isFinite(cfg.ttlAlarmSec) ? cfg.ttlAlarmSec : 0;
    // 1. Config gate
    if (cfg.showFloating === false || !cfg.alertBubble || parseTtlMode(cfg.ttlMode) === 'off' || alarmSec <= 0) {
      return empty('disabled');
    }

    // 2. Main-only chat-scoped turn gate
    const allEligible = (history || []).filter((h) => h && h.isLikelyMain && h.laneKind !== 'plugin' && !h.isError);
    const hasScopedKey = Boolean(activeChatKey && activeChatKey !== 'default');
    const mainTurns = hasScopedKey ? allEligible.filter((h) => h.chatKey === activeChatKey) : allEligible;
    const latest = mainTurns[0] || null;
    if (!latest || typeof latest.ts !== 'number' || !Number.isFinite(latest.ts) || latest.ts <= 0) {
      return empty('no_eligible_turn');
    }

    const evalNow = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();

    // 3. Red/Guard preemption gate
    const st =
      guardStatus ||
      evaluateGuardStatus(history, cfg, activeChatKey, {
        nowMs: evalNow,
        ...(opts?.assistHistory ? { assistHistory: opts.assistHistory } : {}),
      });
    if (st.severity === 'warn' || st.noCacheControlWarn) {
      return empty('guard_warn_active', { entryId: latest.id });
    }

    // 4. Token floor gate
    const validUsage = latest.usage?.found && !latest.usageSuspicious ? latest.usage : null;
    const effTokens =
      validUsage && validUsage.promptTokens > 0
        ? validUsage.promptTokens
        : Math.max(0, Number(latest.estTokens) || 0);
    if (effTokens < TTL_ALARM_MIN_TOKENS) {
      return empty('below_token_floor', { entryId: latest.id, effTokens });
    }

    // 5. Viable cache & intact prefix gate
    const ttlInfo = computeTtlInfo(latest, cfg.ttlMode || 'auto', evalNow, alarmSec);
    if (!ttlInfo || ttlInfo.expired || ttlInfo.remainingMs <= 0) {
      return empty('ttl_unavailable_or_expired', { entryId: latest.id, effTokens, ttlInfo });
    }
    const hasExplicitCache = Boolean(
      latest.hasExplicitCache ||
        latest._segments?.[0]?.role === 'explicit_cache' ||
        latest.diff?.segmentMap?.[0]?.role === 'explicit_cache'
    );
    const bpCount =
      typeof latest.cacheBreakpointCount === 'number'
        ? latest.cacheBreakpointCount
        : hasExplicitCache
          ? Math.max(0, (latest.cacheControlCount || 0) - 1)
          : latest.cacheControlCount || 0;
    if (
      (latest.format === 'anthropic' || bpCount > 0) &&
      validUsage &&
      (validUsage.cachedTokens || 0) === 0 &&
      (validUsage.cacheCreationTokens || 0) === 0
    ) {
      return empty('anthropic_no_cache_activity', { entryId: latest.id, effTokens, ttlInfo });
    }
    const prefixWarnPct = cfg.prefixWarnPct ?? 70;
    if (
      latest.diff?.comparable &&
      latest.diff.prefixMatchPct < prefixWarnPct &&
      !BENIGN_PREFIX_CODES.has(latest.diff.causeCode)
    ) {
      return empty('prefix_broken', { entryId: latest.id, effTokens, ttlInfo });
    }

    // 6. Lead-window gate
    if (ttlInfo.remainingMs > alarmSec * 1000) {
      return empty('outside_lead_window', { entryId: latest.id, effTokens, ttlInfo });
    }

    // 7. Ack & non-repeating latch (bounded multi-room Sets + legacy scalar mirrors)
    if (store) {
      if (!(store.ttlAlarmAckedEntryIds instanceof Set)) store.ttlAlarmAckedEntryIds = new Set();
      if (!(store.ttlAlarmFiredEntryIds instanceof Set)) store.ttlAlarmFiredEntryIds = new Set();
    }
    if (store && (store.ttlAlarmAckedEntryIds.has(latest.id) || store.ttlAlarmAckedEntryId === latest.id)) {
      return empty('acked', { entryId: latest.id, effTokens, ttlInfo });
    }

    const newlyFired =
      !store || (!store.ttlAlarmFiredEntryIds.has(latest.id) && store.ttlAlarmFiredEntryId !== latest.id);
    if (store && !opts?.dryRun) {
      addBoundedSetId(store.ttlAlarmFiredEntryIds, latest.id);
      store.ttlAlarmFiredEntryId = latest.id;
    }

    const copy = buildTtlAlarmCopy(ttlInfo, effTokens, Boolean(cfg.chibiTone));
    return {
      shouldShow: true,
      newlyFired,
      entryId: latest.id,
      remSec: copy.remSec,
      effTokens,
      ttlInfo,
      shortTitle: copy.shortTitle,
      bubbleText: copy.bubbleText,
      reason: newlyFired ? 'fired' : 'active',
    };
  }

  function ackActiveWidgetBubble(store, history, config, activeChatKey, opts) {
    if (!store) return null;
    const kind = store.activeBubbleKind;
    if (kind === 'warn') {
      const st = evaluateGuardStatus(history, config || {}, activeChatKey, opts);
      if (st.alertId) store.ackedAlertId = st.alertId;
    } else if (kind === 'ttl') {
      const allEligible = (history || []).filter((h) => h && h.isLikelyMain && h.laneKind !== 'plugin' && !h.isError);
      const hasScopedKey = Boolean(activeChatKey && activeChatKey !== 'default');
      const mainTurns = hasScopedKey ? allEligible.filter((h) => h.chatKey === activeChatKey) : allEligible;
      const latestMain = mainTurns[0] || null;
      const ackId = latestMain?.id || store.ttlAlarmFiredEntryId || null;
      if (ackId) {
        if (!(store.ttlAlarmAckedEntryIds instanceof Set)) store.ttlAlarmAckedEntryIds = new Set();
        addBoundedSetId(store.ttlAlarmAckedEntryIds, ackId);
        store.ttlAlarmAckedEntryId = ackId;
      }
    }
    store.activeBubbleKind = null;
    return kind;
  }

  function evaluateGuardStatus(history, config, activeChatKey, opts) {
    const scope = opts?.scope || 'main';
    const isPluginScope = scope === 'plugin';
    const allEligible = isPluginScope
      ? (history || []).filter((h) => !h.isError)
      : (history || []).filter((h) => h.isLikelyMain && !h.isError);
    // 명시된 활성 채팅방(default 제외)이 있으면 메인 레인은 해당 방만 엄격 격리 -> 새 빈 방으로 옮겼을 때 이전 방 경보 누출 차단
    const hasScopedKey = Boolean(activeChatKey && activeChatKey !== 'default');
    let mainTurns = hasScopedKey ? allEligible.filter((h) => h.chatKey === activeChatKey) : allEligible;
    if (isPluginScope && mainTurns.length === 0 && allEligible.length > 0 && !opts?.strictChatScope) {
      mainTurns = allEligible;
    }

    const validMeasuredMain = allEligible.filter((t) => t.usage?.found && !t.usageSuspicious);
    const totalSavedTokens = validMeasuredMain.reduce((sum, t) => sum + (t.usage.cachedTokens || 0), 0);
    let totalSavedUsd = 0;
    let totalNetSavedUsd = 0;
    let totalWriteExtraUsd = 0;
    let totalSpendUsd = 0;
    let totalUncachedSpendUsd = 0;
    for (const t of validMeasuredMain) {
      const cm = estimateTurnCostMetrics(t);
      totalSavedUsd += cm.savedUsd;
      totalNetSavedUsd += cm.netSavedUsd;
      totalWriteExtraUsd += cm.writeExtraUsd;
      totalSpendUsd += cm.totalCostUsd;
      totalUncachedSpendUsd += cm.uncachedInputCostUsd + cm.outputCostUsd;
    }

    const validMeasuredChat = mainTurns.filter((t) => t.usage?.found && !t.usageSuspicious);
    const chatMeasuredCount = validMeasuredChat.length;
    const chatSavedTokens = validMeasuredChat.reduce((sum, t) => sum + (t.usage.cachedTokens || 0), 0);
    let chatSavedUsd = 0;
    let chatNetSavedUsd = 0;
    let chatWriteExtraUsd = 0;
    let chatSpendUsd = 0;
    let chatUncachedSpendUsd = 0;
    for (const t of validMeasuredChat) {
      const cm = estimateTurnCostMetrics(t);
      chatSavedUsd += cm.savedUsd;
      chatNetSavedUsd += cm.netSavedUsd;
      chatWriteExtraUsd += cm.writeExtraUsd;
      chatSpendUsd += cm.totalCostUsd;
      chatUncachedSpendUsd += cm.uncachedInputCostUsd + cm.outputCostUsd;
    }

    const costSummaryFields = {
      totalSavedTokens,
      totalSavedUsd,
      totalNetSavedUsd,
      totalWriteExtraUsd,
      totalSpendUsd,
      totalUncachedSpendUsd,
      chatMeasuredCount,
      chatSavedTokens,
      chatSavedUsd,
      chatNetSavedUsd,
      chatWriteExtraUsd,
      chatSpendUsd,
      chatUncachedSpendUsd,
    };

    if (mainTurns.length === 0) {
      return {
        mood: 'sleep',
        severity: 'idle',
        pillText: '--',
        alertId: null,
        shortTitle: config.chibiTone ? '안쨩 대기 중임니다...' : '대기 중',
        bubbleText: '',
        measuredHitPct: null,
        lowStreak: 0,
        lastPrefixPct: null,
        hasOpaqueStream: false,
        noCacheControlWarn: false,
        repeatedWriteWarn: false,
        deadzoneWarn: false,
        deadzoneDiag: null,
        ...costSummaryFields,
        ttlInfo: null,
      };
    }

    const latest = mainTurns[0];
    const warnPct = config.cacheWarnPct ?? 30;
    const warnStreak = config.cacheWarnStreak ?? 3;
    const prefixWarnPct = config.prefixWarnPct ?? 70;
    const evalNow = typeof opts?.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
    const ttlInfo = computeTtlInfo(latest, config.ttlMode || 'auto', evalNow, config.ttlAlarmSec);

    // 1) 실측 KV 캐시 연속 저적중 계산 (콜드 스타트 1턴 · 모델별 최소 토큰 · 의심 usage 제외 · baseline/모델 전환 시 연속성 차단)
    const measuredEligible = [];
    let prevEligibleModel = null;
    let prevEligibleFormat = null;
    for (const t of mainTurns) {
      if (measuredEligible.length >= 5) break;
      if (t.diff?.causeCode === 'baseline') break;
      if (!t.usage || !t.usage.found || t.usageSuspicious) continue;
      const minTok = getMinCacheTokensForModel(t.model, t.format);
      if (t.usage.promptTokens < minTok) continue;
      if (
        prevEligibleModel !== null &&
        (String(t.model || '') !== prevEligibleModel || String(t.format || '') !== prevEligibleFormat)
      ) {
        break;
      }
      prevEligibleModel = String(t.model || '');
      prevEligibleFormat = String(t.format || '');
      measuredEligible.push(t);
    }

    let lowStreak = 0;
    let streakSum = 0;
    for (const t of measuredEligible) {
      if ((t.usage.hitPct ?? 0) < warnPct) {
        lowStreak++;
        streakSum += t.usage.hitPct ?? 0;
      } else {
        break;
      }
    }

    // Anthropic 반복 캐시 쓰기(1.25x~2x 과금 낭비) 감지: 최근 2턴 연속 대량 write + 낮은 read
    const repeatedWriteWarn =
      measuredEligible.length >= 2 &&
      measuredEligible.slice(0, 2).every((t) => t.usage.cacheCreationTokens >= 1500 && (t.usage.hitPct ?? 0) < 30);

    const latestMeasured = mainTurns.find((t) => t.usage && t.usage.found && !t.usageSuspicious);
    const hasOpaqueStream = Boolean(
      latest.usage && (latest.usage.mode === 'stream_opaque' || latest.usage.mode === 'sse_no_usage')
    );
    const noCacheControlWarn = latest.format === 'anthropic' && latest.cacheControlCount === 0 && !latest.truncatedRawOnly;
    const rawDeadzoneDiag = !isPluginScope && latest.geminiDeadzoneDiag?.detected ? latest.geminiDeadzoneDiag : null;
    const transitionMatch = !isPluginScope ? findAssistTransitionMatch(latest, rawDeadzoneDiag, opts?.assistHistory) : null;
    const isAssistTransition = Boolean(transitionMatch);
    const curTransitionTailTok = transitionMatch
      ? Math.max(0, Math.round(Number(transitionMatch.trailingPostEstTokens) || 0))
      : 0;
    const deadzoneDiag = isAssistTransition
      ? {
          ...(rawDeadzoneDiag || {}),
          detected: false,
          transitionSuppressed: true,
          level: 'transition',
          currentTailEstTokens: curTransitionTailTok,
          summary: `보정 전환 첫 턴 적용 완료 — 현재 꼬리 ~${formatNumber(curTransitionTailTok)} tok (< ${formatNumber(GEMINI4_DEADZONE_TOKENS)})로 정리됨 (직전 미보정 턴과의 구조 전환 1회 분기 · 다음 턴부터 정상 캐시 적중 기대)`,
        }
      : rawDeadzoneDiag;
    const deadzoneWarn = Boolean(deadzoneDiag && deadzoneDiag.detected && deadzoneDiag.level === 'confirmed');
    const lastPrefixPct = latest.diff && latest.diff.comparable ? latest.diff.prefixMatchPct : null;
    const latestMeasuredHit = latest.usage && latest.usage.found && !latest.usageSuspicious ? latest.usage.hitPct : null;
    const isWarmupTurn =
      latest.usage?.found &&
      latest.usage.cacheCreationTokens > 0 &&
      latest.usage.cachedTokens === 0 &&
      (latest.diff?.causeCode === 'baseline' || mainTurns.length <= 1);

    const makeStatus = (fields) => ({
      measuredHitPct: latestMeasuredHit,
      lowStreak,
      lastPrefixPct,
      hasOpaqueStream,
      noCacheControlWarn,
      repeatedWriteWarn,
      deadzoneWarn,
      deadzoneDiag,
      ...costSummaryFields,
      ttlInfo,
      ...fields,
    });

    // 2) 경보 우선순위 판정
    // A. 방금 턴 프리픽스 파손 최우선 경보 (브레이크포인트 뒤쪽 변경 · 리롤 · 꼬리 편집 · 플러그인 입력 갱신 · 보정 전환 첫 턴 제외)
    const isRealPrefixBreak =
      !isAssistTransition && lastPrefixPct !== null && lastPrefixPct < prefixWarnPct && !BENIGN_PREFIX_CODES.has(latest.diff.causeCode);

    if (isRealPrefixBreak) {
      const loreHint = latest.diff.culpritLorebook ? ` [로어북: ${latest.diff.culpritLorebook}]` : '';
      return makeStatus({
        mood: 'angry',
        severity: 'warn',
        pillText: `PF${Math.round(lastPrefixPct)}`,
        alertId: `prefix_break:${latest.id}`,
        shortTitle: config.chibiTone
          ? `앞쪽 프롬프트 깨졌슴니다! (일치 ${lastPrefixPct}%)`
          : `프리픽스 파손 감지 (일치율 ${lastPrefixPct}%)`,
        bubbleText: config.chibiTone
          ? `삐삐! 프리픽스가 ${lastPrefixPct}%로 쪼개졌슴니다!${loreHint} 원인: ${latest.diff.causeLabel}`
          : `직전 턴 대비 프리픽스 일치율 ${lastPrefixPct}%${loreHint} — ${latest.diff.causeLabel}`,
        measuredHitPct: latestMeasuredHit ?? (latestMeasured ? latestMeasured.usage.hitPct : null),
      });
    }

    // B. 실측 KV 캐시 N연속 급락 (최신 턴이 실측 턴이고 baseline/보정 전환 첫 턴이 아닐 때만 발동 -> 스트리밍/새 세션/보정 전환 시 과거 경보 고착 방지!)
    if (latestMeasuredHit !== null && latest.diff?.causeCode !== 'baseline' && !isAssistTransition && lowStreak >= warnStreak) {
      const avgNum = streakSum / lowStreak;
      const avgPct = avgNum.toFixed(1);
      const causeHint = deadzoneDiag
        ? ` · ${deadzoneDiag.summary}`
        : latest.diff?.firstDiff
          ? ` · ${latest.diff.causeLabel}`
          : '';
      const writeHint = repeatedWriteWarn ? ' (캐시 반복 재생성 과금 주의)' : '';
      return makeStatus({
        mood: 'angry',
        severity: 'warn',
        pillText: `${Math.round(latestMeasuredHit)}%`,
        // alertId를 실제 원인 턴(latestMeasured.id)에 고정 -> 닫기 래치 영구 보장
        alertId: `kv_drop:${latestMeasured.id}`,
        shortTitle: deadzoneWarn
          ? config.chibiTone
            ? `꼬리 2,049 데드존 초과! system만 적중 (${avgPct}%, ${lowStreak}연속)`
            : `Gemini 4 데드존 초과 — systemInstruction만 적중 (${avgPct}%, ${lowStreak}턴 연속)`
          : config.chibiTone
            ? `캐시 파이프 새고 이씀니다! (${avgPct}%, ${lowStreak}연속)`
            : `KV 캐시 적중률 급락 (${avgPct}%, ${lowStreak}턴 연속)`,
        bubbleText: config.chibiTone
          ? `삐삐! 최근 ${lowStreak}턴 연속 캐시 적중률이 ${avgPct}%로 떨어졌슴니다!${writeHint}${causeHint}`
          : `최근 ${lowStreak}턴 연속 실측 캐시 적중률 ${avgPct}% (기준 ${warnPct}% 미만)${writeHint}${causeHint}`,
      });
    }

    // C. Anthropic cache_control 미설정 경고 (채팅방 단위 고정 alertId -> 닫으면 매 턴 부활 방지)
    if (noCacheControlWarn && mainTurns.length >= 2 && (latestMeasuredHit === null || latestMeasuredHit < 5)) {
      return makeStatus({
        mood: 'think',
        severity: 'info',
        pillText: 'BP0',
        alertId: `no_bp:${activeChatKey || 'global'}`,
        shortTitle: config.chibiTone
          ? '클로드 캐시 핀(cache_control)이 0개임니다!'
          : 'Anthropic cache_control 미설정 감지',
        bubbleText: config.chibiTone
          ? '삐삐! 클로드 요청인데 cache_control 핀이 하나도 없슴니다! 캐시 포인트 설정을 확인해 주십쇼!'
          : 'Anthropic 요청에 cache_control이 0개입니다. 프롬프트 캐싱 설정을 확인해 주세요.',
        measuredHitPct: latestMeasuredHit ?? (latestMeasured ? latestMeasured.usage.hitPct : null),
      });
    }

    // D. 콜드 스타트(첫 기준 턴) / 캐시 웜업 / 최소 캐시 토큰 미달 / 실측 단발 저적중
    if (isWarmupTurn) {
      return makeStatus({
        mood: 'think',
        severity: 'info',
        pillText: '생성',
        alertId: null,
        shortTitle: config.chibiTone
          ? `캐시 웜업 완료 (${formatNumber(latest.usage.cacheCreationTokens)}토큰 생성)! 다음 턴부터 적중됨니다!`
          : `캐시 웜업 완료 (${formatNumber(latest.usage.cacheCreationTokens)}토큰 생성)`,
        bubbleText: '',
      });
    }

    if (isPluginScope && latest.pluginDiag?.belowMinCacheTokens) {
      const minTok = latest.pluginDiag.minCacheTokens || getMinCacheTokensForModel(latest.model, latest.format);
      return makeStatus({
        mood: 'think',
        severity: 'info',
        pillText: '미달',
        alertId: null,
        shortTitle: `최소 캐시 토큰 미달 (${formatNumber(latest.usage?.promptTokens || 0)} < ${formatNumber(minTok)} tok — 프롬프트 파손 아님)`,
        bubbleText: '',
      });
    }

    // Gemini/OpenAI 첫 기준 턴(0% 콜드 스타트) 전용 안내 -> "실측 0% 빵빵함니다!" 오출력 방지
    if (latest.diff?.causeCode === 'baseline' && (latestMeasuredHit === null || latestMeasuredHit < warnPct)) {
      return makeStatus({
        mood: 'idle',
        severity: 'ok',
        pillText: '기준',
        alertId: null,
        shortTitle: config.chibiTone
          ? '기준 턴 기록 완료! (첫 턴 0%는 정상, 다음 턴부터 캐시 감시함니다!)'
          : '기준 턴 등록됨 (첫 턴 콜드 스타트 정상, 다음 턴부터 비교)',
        bubbleText: '',
      });
    }

    // 보정 전환 첫 턴 (직전 미보정/스킵 턴 → 첫 applied 전환으로 1회 분기 · 현재 꼬리 < 2,049 정리 완료)
    if (isAssistTransition) {
      return makeStatus({
        mood: 'idle',
        severity: 'ok',
        pillText: '전환',
        alertId: null,
        shortTitle: config.chibiTone
          ? `보정 전환 첫 턴 완료! (꼬리 ~${formatNumber(curTransitionTailTok)} tok · 다음 턴부터 적중 기대!)`
          : `보정 전환 첫 턴 완료 (꼬리 ~${formatNumber(curTransitionTailTok)} tok · 다음 턴부터 캐시 적중 기대)`,
        bubbleText: '',
        deadzoneWarn: false,
      });
    }

    const latestMinTok = getMinCacheTokensForModel(latest.model, latest.format);
    if (
      deadzoneWarn ||
      (latestMeasuredHit !== null &&
        latest.diff?.causeCode !== 'baseline' &&
        latest.usage.promptTokens >= latestMinTok &&
        latestMeasuredHit < warnPct)
    ) {
      const hitText = latestMeasuredHit !== null ? `${latestMeasuredHit}%` : '미측정';
      return makeStatus({
        mood: 'think',
        severity: deadzoneWarn ? 'warn' : 'info',
        pillText: latestMeasuredHit !== null ? `${Math.round(latestMeasuredHit)}%` : 'DZ',
        alertId: deadzoneWarn ? `deadzone:${latest.id}` : null,
        shortTitle: deadzoneWarn
          ? config.chibiTone
            ? `꼬리 2,049 데드존 초과! (~${formatNumber(deadzoneDiag.prevTailEstTokens)} tok · system만 ${hitText})`
            : `Gemini 4 2,049 데드존 초과 (~${formatNumber(deadzoneDiag.prevTailEstTokens)} tok · systemInstruction만 ${hitText})`
          : config.chibiTone
            ? `어라? 이번 턴 캐시가 쪼끔 낮슴니다 (${latestMeasuredHit}%, ${lowStreak}/${warnStreak})`
            : `이번 턴 실측 캐시 낮음 (${latestMeasuredHit}%, ${lowStreak}/${warnStreak}턴)`,
        bubbleText: deadzoneWarn
          ? config.chibiTone
            ? `삐삐! 꼬리가 ~${formatNumber(deadzoneDiag.prevTailEstTokens)} tok으로 2,049 데드존을 넘어서 system만 적중했슴니다! [캐시 보정] 정적 앵커를 확인해 주십쇼!`
            : deadzoneDiag.summary
          : '',
      });
    }

    // E. 정상 순항
    const pillText =
      latestMeasuredHit !== null
        ? `${Math.round(latestMeasuredHit)}%`
        : lastPrefixPct !== null
          ? `PF${Math.round(lastPrefixPct)}`
          : 'OK';

    return makeStatus({
      mood: hasOpaqueStream && latestMeasuredHit === null && lastPrefixPct === null ? 'think' : 'idle',
      severity: 'ok',
      pillText,
      alertId: null,
      shortTitle: config.chibiTone
        ? latestMeasuredHit !== null
          ? latestMeasuredHit >= 50
            ? `캐시 파이프 빵빵함니다! 실측 ${latestMeasuredHit}% 엣헴!`
            : `캐시 작동 중임니다 (실측 ${latestMeasuredHit}%)`
          : lastPrefixPct !== null
            ? latest.diff?.afterBreakpoint
              ? `캐시 핀 앞쪽 100% 보호됨! (뒤쪽만 변경)`
              : latest.diff?.causeCode === 'plugin_payload_changed'
                ? `플러그인 입력 갱신 (시스템 캐시 유지)`
                : `프리픽스 ${lastPrefixPct}% 탄탄함니다! (실측 미기록 · 프리픽스 감시 중)`
            : latest.diff?.causeCode === 'truncated_log_measured_only'
              ? 'PocketRisu 2MB 로그 절단 (실측 전용 · Diff 비교 생략)'
              : '기준 턴 기록 완료! 다음 턴부터 감시함니다!'
        : latestMeasuredHit !== null
          ? `캐시 정상 (실측 ${latestMeasuredHit}%)`
          : lastPrefixPct !== null
            ? `프리픽스 정상 (${lastPrefixPct}%)`
            : latest.diff?.causeCode === 'truncated_log_measured_only'
              ? 'PocketRisu 2MB 로그 절단 (실측 전용 · Diff 비교 생략)'
              : '기준 턴 등록됨',
      bubbleText: '',
      measuredHitPct: latestMeasuredHit ?? (latestMeasured ? latestMeasured.usage.hitPct : null),
    });
  }

  function computePluginSummaryMetrics(store) {
    const lanes = store?.pluginLanes instanceof Map ? [...store.pluginLanes.values()] : [];
    let totalCalls = 0;
    let totalPromptTokens = 0;
    let totalCachedTokens = 0;
    let totalSpendUsd = 0;
    let totalUncachedSpendUsd = 0;
    let totalSavedUsd = 0;
    let totalNetSavedUsd = 0;
    let totalWriteExtraUsd = 0;
    let belowMinTokenLanes = 0;
    const seenBursts = new Set();
    const parallelPrefixHints = [];
    const rows = [];

    for (const lane of lanes) {
      const turns = Array.isArray(lane.history) ? lane.history : [];
      const nonErr = turns.filter((t) => !t.isError);
      let lanePrompt = 0;
      let laneCached = 0;
      let laneSpend = 0;
      let laneUncached = 0;
      let laneSaved = 0;
      for (const t of nonErr) {
        if (t.usage?.found && !t.usageSuspicious) {
          lanePrompt += Math.max(0, t.usage.promptTokens || 0);
          laneCached += Math.max(0, t.usage.cachedTokens || 0);
          const cm = estimateTurnCostMetrics(t);
          laneSpend += cm.totalCostUsd;
          laneUncached += cm.uncachedInputCostUsd + cm.outputCostUsd;
          laneSaved += cm.savedUsd;
          totalNetSavedUsd += cm.netSavedUsd;
          totalWriteExtraUsd += cm.writeExtraUsd;
        }
      }
      totalCalls += turns.length;
      totalPromptTokens += lanePrompt;
      totalCachedTokens += laneCached;
      totalSpendUsd += laneSpend;
      totalUncachedSpendUsd += laneUncached;
      totalSavedUsd += laneSaved;

      const latest = nonErr[0] || turns[0] || null;
      const latestMeasured = nonErr.find((t) => t.usage?.found && !t.usageSuspicious) || null;
      const belowMin = Boolean(latest?.pluginDiag?.belowMinCacheTokens);
      if (belowMin) belowMinTokenLanes++;

      const pHint = latest?.pluginDiag?.parallelPrefixInverted ? latest.pluginDiag : null;
      if (pHint && pHint.burstGroupId && !seenBursts.has(pHint.burstGroupId)) {
        seenBursts.add(pHint.burstGroupId);
        parallelPrefixHints.push(pHint);
      }

      let keyDiag = '정상';
      if (!latest) keyDiag = '기록 없음';
      else if (latest.isError) keyDiag = `오류 (HTTP ${latest.status ?? '?'})`;
      else if (pHint) keyDiag = '병렬 프리픽스 역전 (공통 컨텍스트 후치)';
      else if (belowMin) {
        const minTok = latest.pluginDiag.minCacheTokens || getMinCacheTokensForModel(latest.model, latest.format);
        keyDiag = `최소 캐시 토큰 미달 (<${formatNumber(minTok)})`;
      } else if (latest.diff?.causeCode === 'plugin_payload_changed') {
        keyDiag = '시스템 캐시 유지 · 입력 갱신';
      } else if (latest.diff?.causeCode === 'dynamic_macro' || latest.diff?.causeCode === 'dynamic_memory') {
        keyDiag = '시스템 앞부분 동적 변동';
      } else if (latest.diff?.causeCode === 'baseline') {
        keyDiag = '기준 턴 (1회 호출)';
      } else if (latest.diff?.causeCode === 'truncated_log_measured_only') {
        keyDiag = 'PocketRisu 2MB 로그 절단 (실측 전용)';
      } else if (latest.diff?.comparable) {
        keyDiag = sanitizeCauseLabelForSafeReport(latest.diff);
      }

      const rawAuxReason = latest?.auxReason || turns.find((t) => t && t.auxReason)?.auxReason || null;
      const auxReason = formatAuxReasonTag(rawAuxReason) || null;

      rows.push({
        laneId: lane.laneId,
        displayName: lane.displayName,
        familyLabel: lane.familyLabel,
        model: lane.model || latest?.model || 'unknown',
        format: lane.format || latest?.format || 'unknown',
        callCount: turns.length,
        latestHitPct: latestMeasured ? latestMeasured.usage.hitPct : null,
        weightedHitPct: lanePrompt > 0 ? Number(((laneCached / lanePrompt) * 100).toFixed(1)) : null,
        latestPrefixPct: latest?.diff?.comparable ? latest.diff.prefixMatchPct : null,
        spendUsd: laneSpend,
        savedUsd: laneSaved,
        belowMinCacheTokens: belowMin,
        parallelPrefixInverted: Boolean(pHint),
        auxReason,
        keyDiag,
        latestSeq: latest?._seq || 0,
        latestTs: latest?.ts || null,
      });
    }

    rows.sort((a, b) => b.latestSeq - a.latestSeq);
    const weightedHitPct =
      totalPromptTokens > 0 ? Number(Math.min(100, (totalCachedTokens / totalPromptTokens) * 100).toFixed(1)) : null;

    return {
      laneCount: lanes.length,
      totalCalls,
      totalPromptTokens,
      totalCachedTokens,
      weightedHitPct,
      totalSpendUsd,
      totalUncachedSpendUsd,
      totalSavedUsd,
      totalNetSavedUsd,
      totalWriteExtraUsd,
      belowMinTokenLanes,
      parallelPrefixHints,
      rows,
    };
  }

  // =========================================================================
  // 6. 로그 인제스천 (빠른 지문 캐시 · 리롤 보존 · 429/500 분리 · Clear 워터마크)
  // =========================================================================

  function createSessionStore() {
    return {
      history: [], // 동기화된 통합 최신순 뷰 (최대 MAX_UNION_HISTORY, mainHistory 30건 항상 보존)
      mainHistory: [], // 메인 채팅 전용 링버퍼 (최대 MAX_HISTORY_ITEMS = 30)
      pluginLanes: new Map(), // LRU Map<laneId, PluginLaneState> (최대 MAX_PLUGIN_LANES = 16)
      ignoredAuxHistory: [], // config.ignoredModels 전용 링버퍼 (최대 MAX_IGNORED_AUX_HISTORY = 24)
      seenSlotIds: new Set(), // 이미 수집 완료된 slotId LRU 집합 (최대 MAX_SEEN_SLOT_IDS = 250, LRU 축출 시 재수집 스래싱 방지)
      rescuedOrphanKeys: new Set(), // pipeFetchLog 밀림 복구에 이미 소비된 고아 응답 키 LRU 집합
      rescuedSlotIds: new Set(), // pipeFetchLog 밀림 복구가 완료된 LLM slotId LRU 집합
      clearedOrphanKeys: new Set(), // Clear 워터마크 시점에 이미 존재하던 고아 응답 키 집합 (초기화 후 새 턴 부착 차단)
      lastMainByChat: new Map(), // LRU Map<chatKey, Array<LaneSignature>>
      mainTurnSeq: 0,
      _entrySeq: 0,
      fastParseCache: new Map(), // LRU Map<fastFp, { kind: 'llm', req } | { kind: 'ignored_media', mediaType }>
      clearWatermarkCounts: {}, // Clear 시점의 지문별 무시 카운트
      hasInitialBackfill: false,
      ackedAlertId: null,
      ttlAlarmFiredEntryId: null,
      ttlAlarmAckedEntryId: null,
      ttlAlarmFiredEntryIds: new Set(),
      ttlAlarmAckedEntryIds: new Set(),
      activeBubbleKind: null,
      lastScanAt: 0,
      permissionState: {
        mainDom: 'unknown',
        fetchLogs: 'unknown',
        replacer: 'not_requested',
      },
      diagnostics: {
        lastScanStatus: 'init',
        lastScanError: '',
        rawLogCount: 0,
        collapsedCount: 0,
        emptyBodySkippedCount: 0,
        pipeFetchLogShiftSuspectCount: 0,
        pipeFetchLogRescuedCount: 0,
        recognizedCount: 0,
        ignoredMediaCount: 0,
        skippedPluginCount: 0,
        unrecognizedCount: 0,
        unrecognizedSamples: [],
        hookStatus: 'init',
        hookMode: '',
        hookFireCount: 0,
        hookError: '',
      },
    };
  }

  function setLru(map, key, val, limit) {
    if (map.has(key)) map.delete(key);
    map.set(key, val);
    while (map.size > limit) {
      const oldest = map.keys().next().value;
      map.delete(oldest);
    }
  }

  function addBoundedSet(setObj, key, limit) {
    if (!(setObj instanceof Set) || !key) return;
    if (setObj.has(key)) setObj.delete(key);
    setObj.add(key);
    while (setObj.size > limit) {
      const oldest = setObj.values().next().value;
      setObj.delete(oldest);
    }
  }

  function markSeenSlotId(store, slotId) {
    if (!slotId) return;
    if (!(store.seenSlotIds instanceof Set)) store.seenSlotIds = new Set();
    addBoundedSet(store.seenSlotIds, slotId, MAX_SEEN_SLOT_IDS);
  }

  function rebuildSyncedHistory(store) {
    const mainList = Array.isArray(store.mainHistory) ? store.mainHistory : [];
    const others = [];
    if (store.pluginLanes instanceof Map) {
      for (const lane of store.pluginLanes.values()) {
        if (Array.isArray(lane.history)) {
          for (const item of lane.history) others.push(item);
        }
      }
    }
    if (Array.isArray(store.ignoredAuxHistory)) {
      for (const item of store.ignoredAuxHistory) others.push(item);
    }
    others.sort((a, b) => (b._seq || 0) - (a._seq || 0));
    const maxOther = Math.max(0, MAX_UNION_HISTORY - mainList.length);
    const merged = [...mainList, ...others.slice(0, maxOther)];
    merged.sort((a, b) => (b._seq || 0) - (a._seq || 0));
    store.history = merged;
  }

  function makeFastBodyKey(url, body) {
    const u = String(url || '');
    const b = String(body || '');
    return `${fnv1aHex(u)}:${u.length}|${b.length}:${fnv1aHex(b)}`;
  }

  function normalizeLogBodyString(rawBody) {
    if (typeof rawBody === 'string') return rawBody;
    if (rawBody && typeof rawBody === 'object') {
      try {
        return JSON.stringify(rawBody);
      } catch {
        return '';
      }
    }
    return '';
  }

  function collapseAdjacentDuplicateLogs(rawLogs, statsOut) {
    // RisuAI가 동일 1턴 요청을 fetchNative(status 없음, Streamed Fetch)와
    // 요청기(status 200, Streaming/JSON)로 연달아 2회 addFetchLog 하는 1쌍만 병합.
    // mergedPair 플래그로 이미 완료된 스트리밍 턴 뒤에 오는 동일 프롬프트 리롤을 절대 삼키지 않음!
    // 비-LLM 잡로그가 최신 20건을 밀어내는 경우를 방지해 최대 60건까지 스캔.
    if (statsOut && typeof statsOut === 'object') {
      statsOut.emptyBodySkippedCount = 0;
      statsOut.emptyBodyOrphans = [];
    }
    const ordered = rawLogs.slice(0, 60).reverse(); // 오래된 것 -> 최신 순
    const merged = [];
    for (let rawOrderIdx = 0; rawOrderIdx < ordered.length; rawOrderIdx++) {
      const raw = ordered[rawOrderIdx];
      if (!raw) continue;
      const bodyStr = normalizeLogBodyString(raw.body);
      if (!bodyStr || !bodyStr.trim()) {
        if (statsOut && typeof statsOut === 'object') {
          statsOut.emptyBodySkippedCount++;
          if (raw.response && isNonLlmSlotUsageShiftSuspect(raw.response, null)) {
            statsOut.emptyBodyOrphans.push({ rawOrderIdx, raw, bodyStr: '', mediaType: null });
          }
        }
        continue;
      }
      const log = bodyStr === raw.body ? raw : { ...raw, body: bodyStr };
      const fp = makeFastBodyKey(log.url, bodyStr);
      const prev = merged[merged.length - 1];
      if (prev && prev.fp === fp && !prev.mergedPair) {
        const prevOpaque = !prev.log.response || isOpaqueStreamMarker(prev.log.response);
        const currOpaque = !log.response || isOpaqueStreamMarker(log.response);
        const prevHasStatus = prev.log.status != null;
        const currHasStatus = log.status != null;
        // 1차 미완성 로그(status 없음 + 스트림 마커)와 바로 뒤 2차 로그(status 있음 또는 실응답) 1쌍만 병합
        if (!prevHasStatus && prevOpaque && (currHasStatus || !currOpaque)) {
          prev.log = {
            ...prev.log,
            status: log.status ?? prev.log.status,
            response: !currOpaque ? log.response : log.response || prev.log.response,
          };
          prev.mergedPair = true;
          continue;
        }
      }
      merged.push({ fp, log, mergedPair: false, rawOrderIdx });
    }
    return merged;
  }

  function markClearWatermark(store, rawLogs) {
    const safeRaw = Array.isArray(rawLogs) ? rawLogs : [];
    const clearStats = { emptyBodySkippedCount: 0, emptyBodyOrphans: [] };
    const collapsed = collapseAdjacentDuplicateLogs(safeRaw, clearStats);
    const counts = {};
    for (const item of collapsed) {
      counts[item.fp] = (counts[item.fp] || 0) + 1;
    }
    store.clearWatermarkCounts = counts;
    store.history = [];
    store.mainHistory = [];
    if (store.pluginLanes instanceof Map) store.pluginLanes.clear();
    store.ignoredAuxHistory = [];
    if (store.seenSlotIds instanceof Set) store.seenSlotIds.clear();
    if (store.rescuedOrphanKeys instanceof Set) store.rescuedOrphanKeys.clear();
    else store.rescuedOrphanKeys = new Set();
    if (store.rescuedSlotIds instanceof Set) store.rescuedSlotIds.clear();
    else store.rescuedSlotIds = new Set();
    if (store.clearedOrphanKeys instanceof Set) store.clearedOrphanKeys.clear();
    else store.clearedOrphanKeys = new Set();
    // Clear 시점에 이미 fetchLog에 남아 있던 고아 응답 키를 워터마킹해 Clear 이후 새 턴에 부착되는 오매칭 차단
    for (const eo of clearStats.emptyBodyOrphans || []) {
      const ts = parseLogTimestampMs(eo.raw?.timestamp ?? eo.raw?.date);
      addBoundedSet(store.clearedOrphanKeys, makeOrphanResponseKey(eo.raw?.url, '', eo.raw?.response, ts), MAX_SEEN_SLOT_IDS);
    }
    for (const item of collapsed) {
      const log = item?.log;
      if (!log || !log.response) continue;
      const cls = classifyFetchLogEntry(log.body, log.url, [], {});
      if (cls.kind !== 'llm' && isNonLlmSlotUsageShiftSuspect(log.response, cls.mediaType || null)) {
        const ts = parseLogTimestampMs(log.timestamp ?? log.date);
        addBoundedSet(store.clearedOrphanKeys, makeOrphanResponseKey(log.url, log.body, log.response, ts), MAX_SEEN_SLOT_IDS);
      }
    }
    store.lastMainByChat.clear();
    store.mainTurnSeq = 0;
    store.ackedAlertId = null;
    store.ttlAlarmFiredEntryId = null;
    store.ttlAlarmAckedEntryId = null;
    if (store.ttlAlarmFiredEntryIds instanceof Set) store.ttlAlarmFiredEntryIds.clear();
    if (store.ttlAlarmAckedEntryIds instanceof Set) store.ttlAlarmAckedEntryIds.clear();
    store.activeBubbleKind = null;
    store._clockSkewStreak = 0;
    store._lastObservedBatchMaxTs = null;
  }

  function compareRawMeta(prevMeta, currMeta) {
    if (!prevMeta || !currMeta || prevMeta.format !== 'gemini' || currMeta.format !== 'gemini') {
      return null;
    }
    if (prevMeta.bodyTruncated || currMeta.bodyTruncated) {
      return null;
    }
    const diffs = [];
    if (prevMeta.sysRawHash !== currMeta.sysRawHash) {
      diffs.push(`systemInstruction 원시 JSON 변동 (parts: ${prevMeta.sysPartsCount}→${currMeta.sysPartsCount})`);
    }
    if (prevMeta.c0RawHash !== currMeta.c0RawHash) {
      diffs.push(
        `contents[0] 원시 JSON 변동 (parts: ${prevMeta.c0PartsCount}→${currMeta.c0PartsCount}, lens: [${prevMeta.c0PartLens || '-'}]→[${currMeta.c0PartLens || '-'}], keys: ${prevMeta.c0PartKeys || '-'}→${currMeta.c0PartKeys || '-'})`
      );
    }
    if (prevMeta.genConfigHash !== currMeta.genConfigHash) {
      diffs.push('generationConfig 변동');
    }
    if (prevMeta.safetyHash !== currMeta.safetyHash) {
      diffs.push('safetySettings 변동');
    }
    if (prevMeta.toolConfigHash !== currMeta.toolConfigHash) {
      diffs.push('toolConfig 변동');
    }
    if (prevMeta.otherTopHash !== currMeta.otherTopHash) {
      diffs.push(`기타 최상위 키 변동 (${prevMeta.otherTopKeys || '-'}→${currMeta.otherTopKeys || '-'})`);
    }
    if (prevMeta.topKeys !== currMeta.topKeys) {
      diffs.push(`최상위 키 목록 변동 (${prevMeta.topKeys || '-'}→${currMeta.topKeys || '-'})`);
    }
    return {
      comparable: true,
      diffs,
      c1Changed: prevMeta.c1RawHash !== currMeta.c1RawHash,
      curr: currMeta,
    };
  }

  function buildLaneSignature(req) {
    const segs = req.segments || [];
    const sys = String(segs[0]?.text || '');
    const sysLen = sys.length;
    const sysHeadHash = sysLen >= 24 ? fnv1aHex(sys.slice(0, 120)) : '';
    const sysMidHash = sysLen >= 180 ? fnv1aHex(sys.slice(Math.floor(sysLen / 2) - 60, Math.floor(sysLen / 2) + 60)) : '';
    const sysTailHash = sysLen >= 60 ? fnv1aHex(sys.slice(-120)) : '';
    // 단일 세그먼트 Squash에서 맨 앞(동적 매크로/AC2)과 끝(새 턴)이 동시에 바뀌어도 매칭되도록 고정 오프셋 앵커 유지
    const sysAnchor512 = segs.length === 1 && sysLen >= 632 ? fnv1aHex(sys.slice(512, 632)) : '';
    const sysAnchor2048 = segs.length === 1 && sysLen >= 2168 ? fnv1aHex(sys.slice(2048, 2168)) : '';
    const segHashes = new Set();
    for (let i = 1; i < segs.length; i++) {
      const t = String(segs[i]?.text || '').trim();
      if (t.length >= 12) segHashes.add(fnv1aHex(`${segs[i].role}:${t.slice(0, 240)}`));
    }
    return {
      format: req.format || 'unknown',
      hasPrevResp: Boolean(req.hasPrevResp),
      assistantTurns: req.assistantTurns || 0,
      systemHash: req.systemHash,
      sysHeadHash,
      sysMidHash,
      sysTailHash,
      sysAnchor512,
      sysAnchor2048,
      segHashes,
      segmentCount: req.segmentCount,
      segments: segs,
      rawMeta: req.rawMeta || null,
    };
  }

  function findMatchingMainLane(lanes, sig) {
    if (!Array.isArray(lanes) || lanes.length === 0) return -1;
    // 0순위: 서버 상태 체인 (previous_interaction_id / previous_response_id)은 동일 포맷 메인 레인에 연속 체이닝
    if (sig.hasPrevResp) {
      for (let i = lanes.length - 1; i >= 0; i--) {
        if (lanes[i].format === sig.format) return i;
      }
    }
    // 1순위: 시스템 해시 완전 일치 (가장 최근 레인)
    for (let i = lanes.length - 1; i >= 0; i--) {
      if (lanes[i].systemHash === sig.systemHash) return i;
    }
    // 2순위: 시스템 앞·중·뒤 및 단일 세그먼트 고정 오프셋 앵커 일치
    for (let i = lanes.length - 1; i >= 0; i--) {
      const ln = lanes[i];
      if (
        (sig.sysHeadHash && ln.sysHeadHash === sig.sysHeadHash) ||
        (sig.sysMidHash && ln.sysMidHash === sig.sysMidHash) ||
        (sig.sysTailHash && ln.sysTailHash === sig.sysTailHash) ||
        (sig.sysAnchor512 && ln.sysAnchor512 === sig.sysAnchor512) ||
        (sig.sysAnchor2048 && ln.sysAnchor2048 === sig.sysAnchor2048)
      ) {
        return i;
      }
    }
    // 3순위: 대화 세그먼트(segments[1..]) 1개 이상 일치 (프리셋 전체 교체해도 같은 대화 연속성 포착!)
    if (sig.segHashes.size > 0) {
      for (let i = lanes.length - 1; i >= 0; i--) {
        const ln = lanes[i];
        if (!ln.segHashes || ln.segHashes.size === 0) continue;
        for (const h of sig.segHashes) {
          if (ln.segHashes.has(h)) return i;
        }
      }
    }
    // 시스템도 대화 세그먼트도 전혀 안 겹치면 이질적 별개 플러그인/도구 호출 -> 기존 메인 레인 보호!
    return -1;
  }

  function upsertMainLane(store, safeChatKey, sig, matchedIdx) {
    const prevList = store.lastMainByChat.get(safeChatKey);
    const lanes = Array.isArray(prevList) ? [...prevList] : [];
    if (matchedIdx >= 0 && matchedIdx < lanes.length) {
      lanes.splice(matchedIdx, 1);
    }
    lanes.push(sig);
    while (lanes.length > MAX_LANES_PER_CHAT) {
      lanes.shift();
    }
    setLru(store.lastMainByChat, safeChatKey, lanes, MAX_CHATS_LRU);
  }

  function rollbackCommittedLane(store, safeChatKey, slotId, displacedLane) {
    const lanes = store.lastMainByChat.get(safeChatKey);
    if (!Array.isArray(lanes)) return;
    const idx = lanes.findIndex((ln) => ln && ln.slotId === slotId);
    if (idx < 0) return;
    const next = [...lanes];
    if (displacedLane) {
      next.splice(idx, 1, displacedLane);
    } else {
      next.splice(idx, 1);
    }
    if (next.length === 0) store.lastMainByChat.delete(safeChatKey);
    else setLru(store.lastMainByChat, safeChatKey, next, MAX_CHATS_LRU);
  }

  function computeStaticChunksDice(setA, setB) {
    if (!(setA instanceof Set) || !(setB instanceof Set) || setA.size === 0 || setB.size === 0) return 0;
    let inter = 0;
    for (const h of setA) {
      if (setB.has(h)) inter++;
    }
    return (2 * inter) / (setA.size + setB.size);
  }

  function parseLogTimestampMs(val) {
    if (typeof val === 'number') {
      return Number.isFinite(val) && val > 0 ? val : null;
    }
    if (typeof val === 'string') {
      const s = val.trim();
      if (!s) return null;
      if (/^\d{10,13}$/.test(s)) {
        const n = Number(s);
        return Number.isFinite(n) && n > 0 ? n : null;
      }
      // ISO/날짜 포함 문자열만 허용 (시간만 있는 toLocaleTimeString 문자열 거부)
      if (s.length >= 10 && /\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(s)) {
        const ms = Date.parse(s);
        return Number.isFinite(ms) && ms > 0 ? ms : null;
      }
    }
    return null;
  }

  function formatsCompatible(fmtA, fmtB) {
    if (fmtA === fmtB) return true;
    return (
      (fmtA === 'openai' && fmtB === 'anthropic') ||
      (fmtA === 'anthropic' && fmtB === 'openai')
    );
  }

  function sliceHeadTailForProbe(str, halfLen) {
    const s = String(str || '');
    const lim = Math.max(256, Number(halfLen) || 1600);
    if (s.length <= lim * 2) return s;
    return `${s.slice(0, lim)}\n${s.slice(-lim)}`;
  }

  // 선형 O(n) 스캐너로 CoT(<Thoughts>/<thinking>/<thought>/<think>/<reasoning>), <style>, <!-- ... --> 제거
  // (ReDoS 0%, 선두 미닫힘 CoT·선두 고아 닫는 태그 안전 제거, 본문 중간 미닫힘 일반 태그 오탐 제거 차단)
  function stripNonDialogueMarkupForProbe(raw) {
    const s = String(raw || '');
    if (!s || s.indexOf('<') === -1) return s;
    const lower = s.toLowerCase();
    const len = s.length;
    const cotTags = ['thoughts', 'thinking', 'thought', 'think', 'reasoning', 'style'];
    const noCloseTag = new Set();
    let noCloseComment = false;
    const out = [];
    let pos = 0;

    const isOnlyWhitespaceBefore = (idx) => {
      for (let i = 0; i < out.length; i++) {
        if (out[i] && out[i].trim().length > 0) return false;
      }
      if (idx > pos && s.slice(pos, idx).trim().length > 0) return false;
      return true;
    };

    while (pos < len) {
      const lt = s.indexOf('<', pos);
      if (lt === -1) {
        out.push(s.slice(pos));
        break;
      }
      // 1) HTML 주석 <!-- ... -->
      if (lower.startsWith('<!--', lt)) {
        if (!noCloseComment) {
          const endCmt = s.indexOf('-->', lt + 4);
          if (endCmt !== -1) {
            out.push(s.slice(pos, lt), '\n');
            pos = endCmt + 3;
            continue;
          }
          noCloseComment = true;
        }
        if (isOnlyWhitespaceBefore(lt)) {
          out.push(s.slice(pos, lt));
          pos = len;
          break;
        }
        out.push(s.slice(pos, lt + 4));
        pos = lt + 4;
        continue;
      }

      // 2) 여는 CoT / <style> 태그
      let matchedTag = '';
      for (let ti = 0; ti < cotTags.length; ti++) {
        const tag = cotTags[ti];
        if (lower.startsWith(tag, lt + 1)) {
          const chAfter = lower[lt + 1 + tag.length];
          if (
            chAfter === '>' ||
            chAfter === ' ' ||
            chAfter === '\t' ||
            chAfter === '\n' ||
            chAfter === '\r' ||
            chAfter === '/'
          ) {
            matchedTag = tag;
            break;
          }
        }
      }
      if (matchedTag) {
        const gt = s.indexOf('>', lt + 1 + matchedTag.length);
        if (gt === -1) {
          if (isOnlyWhitespaceBefore(lt)) {
            out.push(s.slice(pos, lt));
            pos = len;
            break;
          }
          out.push(s.slice(pos, lt + 1));
          pos = lt + 1;
          continue;
        }
        // self-closing (<style/> 등)
        if (s[gt - 1] === '/') {
          out.push(s.slice(pos, lt), '\n');
          pos = gt + 1;
          continue;
        }
        let closeEnd = -1;
        if (!noCloseTag.has(matchedTag)) {
          const closeNeedle = `</${matchedTag}`;
          let searchFrom = gt + 1;
          while (searchFrom < len) {
            const ci = lower.indexOf(closeNeedle, searchFrom);
            if (ci === -1) break;
            let j = ci + closeNeedle.length;
            while (j < len && (s[j] === ' ' || s[j] === '\t' || s[j] === '\r' || s[j] === '\n')) j++;
            if (j < len && s[j] === '>') {
              closeEnd = j + 1;
              break;
            }
            searchFrom = ci + closeNeedle.length;
          }
          if (closeEnd === -1) {
            noCloseTag.add(matchedTag);
          }
        }
        if (closeEnd !== -1) {
          out.push(s.slice(pos, lt), '\n');
          pos = closeEnd;
          continue;
        }
        // 미닫힘 태그: 선두 CoT/style이면 끝까지 폐기, 본문 중간 미닫힘(예: "<think> about...")은 본문 보존
        if (isOnlyWhitespaceBefore(lt)) {
          out.push(s.slice(pos, lt));
          pos = len;
          break;
        }
        out.push(s.slice(pos, gt + 1));
        pos = gt + 1;
        continue;
      }

      // 3) 고아 닫는 CoT/style 태그 (여는 태그가 잘려나간 선두 CoT 잔재 정리)
      let handledOrphan = false;
      if (s[lt + 1] === '/') {
        for (let ti = 0; ti < cotTags.length; ti++) {
          const tag = cotTags[ti];
          if (lower.startsWith(tag, lt + 2)) {
            let j = lt + 2 + tag.length;
            while (j < len && (s[j] === ' ' || s[j] === '\t' || s[j] === '\r' || s[j] === '\n')) j++;
            if (j < len && s[j] === '>') {
              const prevAllEmpty = out.every((chunk) => !chunk || chunk.trim().length === 0);
              if (prevAllEmpty) {
                out.length = 0;
              } else {
                out.push(s.slice(pos, lt), '\n');
              }
              pos = j + 1;
              handledOrphan = true;
              break;
            }
          }
        }
      }
      if (handledOrphan) continue;

      out.push(s.slice(pos, lt + 1));
      pos = lt + 1;
    }
    return out.join('');
  }

  function extractDialogueProbeHashes(text, opts) {
    const lineHashes = new Set();
    const shingleHashes = new Set();
    const maxLines = Math.max(4, Number(opts?.maxLines) || 24);
    const maxShingles = Math.max(8, Number(opts?.maxShingles) || 40);
    const raw = String(text || '');
    if (!raw) return { lineHashes, shingleHashes, normChars: 0 };

    // 사고 블록·스타일·주석 제거 및 줄바꿈/따옴표/강조 정규화 (원문은 저장하지 않고 8자리 해시만 추출!)
    const cleaned = stripNonDialogueMarkupForProbe(raw)
      .replace(/\r\n?/g, '\n')
      .replace(/[“”]/g, '"')
      .replace(/[‘’]/g, "'");

    const lines = cleaned.split('\n');
    let normChars = 0;

    for (let li = 0; li < lines.length; li++) {
      if (lineHashes.size >= maxLines && shingleHashes.size >= maxShingles) break;
      const rawLine = lines[li].trim();
      if (!rawLine) continue;
      if (
        /^\[(?:An-chan\s+Context\s+Reference|Lorebook\s+Reference|Static\s+Context|Session\s+Start)\b/i.test(rawLine) ||
        rawLine === 'Continue.'
      ) {
        continue;
      }
      // {{...}} CBS 매크로를 경계로 리터럴 조각만 추출해 매크로 치환 전/후에도 동일 해시 유지
      const literalParts = rawLine.includes('{{') ? rawLine.split(/\{\{[^{}]{1,80}\}\}/g) : [rawLine];
      for (const part of literalParts) {
        if (lineHashes.size >= maxLines && shingleHashes.size >= maxShingles) break;
        const stripped = part
          .replace(/^(?:<\/?[a-zA-Z][a-zA-Z0-9_-]{0,24}(?:\s[^>]*)?>\s*)+/g, '')
          .replace(/(?:\s*<\/[a-zA-Z][a-zA-Z0-9_-]{0,24}>)+$/g, '')
          .replace(/^[A-Za-z가-힣0-9_\- ]{1,24}[:：]\s+/, '')
          .replace(/[*_~`]+/g, '')
          .replace(/[ \t]+/g, ' ')
          .trim()
          .toLowerCase();
        if (!stripped) continue;
        normChars += stripped.length;
        if (lineHashes.size < maxLines && stripped.length >= 18) {
          lineHashes.add(fnv1aHex(stripped));
        }
        if (shingleHashes.size < maxShingles) {
          const tokens = stripped
            .split(/\s+/)
            .map((w) => w.replace(/^[^a-z0-9가-힣ぁ-ゔァ-ヴー一-龥]+|[^a-z0-9가-힣ぁ-ゔァ-ヴー一-龥]+$/gi, ''))
            .filter((w) => w.length >= 1);
          if (tokens.length >= 3) {
            for (let ti = 0; ti <= tokens.length - 3 && shingleHashes.size < maxShingles; ti++) {
              const gram = `${tokens[ti]} ${tokens[ti + 1]} ${tokens[ti + 2]}`;
              if (gram.length >= 10) {
                shingleHashes.add(fnv1aHex(gram));
              }
            }
          } else if (stripped.length >= 24 && !/\s/.test(stripped)) {
            // 무공백 CJK(일본어/중국어) 문장 대비 10자 비겹침 청크 해시
            for (let ci = 0; ci + 10 <= stripped.length && shingleHashes.size < maxShingles; ci += 10) {
              shingleHashes.add(fnv1aHex(stripped.slice(ci, ci + 10)));
            }
          }
        }
      }
    }

    return { lineHashes, shingleHashes, normChars };
  }

  // 무제한 스트리밍 역순 매칭: 글로벌 maxLines/maxShingles 캡으로 최신 tail이 잘리는 tail-blindness를 원천 제거!
  // opts.baseScanCount / opts.stopAtAfterBase 지정 시 기본 창 이후 필요 매칭 수 달성 즉시 early-exit.
  function countMatchedBucketsInTexts(buckets, textsNewestFirst, opts) {
    if (!Array.isArray(buckets) || buckets.length === 0 || !Array.isArray(textsNewestFirst) || textsNewestFirst.length === 0) {
      return 0;
    }
    const wantedLines = new Set();
    const wantedShingles = new Set();
    const validBuckets = [];
    for (const b of buckets) {
      if (!b || (!(b.lineHashes instanceof Set) && !(b.shingleHashes instanceof Set))) continue;
      const hasL = b.lineHashes instanceof Set && b.lineHashes.size > 0;
      const hasS = b.shingleHashes instanceof Set && b.shingleHashes.size > 0;
      if (!hasL && !hasS) continue;
      validBuckets.push(b);
      if (hasL) for (const h of b.lineHashes) wantedLines.add(h);
      if (hasS) for (const h of b.shingleHashes) wantedShingles.add(h);
    }
    if (validBuckets.length === 0) return 0;

    const baseScanCount = Math.max(0, Number(opts?.baseScanCount) || 0);
    const stopAtAfterBase = Math.min(
      validBuckets.length,
      Math.max(1, Number(opts?.stopAtAfterBase) || validBuckets.length)
    );

    const hitLines = new Set();
    const hitShingles = new Set();
    let matchedCount = 0;
    const bucketDone = new Uint8Array(validBuckets.length);

    const recomputeBucketProgress = () => {
      for (let bi = 0; bi < validBuckets.length; bi++) {
        if (bucketDone[bi]) continue;
        const b = validBuckets[bi];
        let ok = false;
        if (b.lineHashes instanceof Set) {
          for (const h of b.lineHashes) {
            if (hitLines.has(h)) {
              ok = true;
              break;
            }
          }
        }
        if (!ok && b.shingleHashes instanceof Set && b.shingleHashes.size > 0) {
          const needed = b.shingleHashes.size >= 2 ? 2 : 1;
          let hits = 0;
          for (const h of b.shingleHashes) {
            if (hitShingles.has(h)) {
              hits++;
              if (hits >= needed) {
                ok = true;
                break;
              }
            }
          }
        }
        if (ok) {
          bucketDone[bi] = 1;
          matchedCount++;
        }
      }
    };

    for (let ti = 0; ti < textsNewestFirst.length && matchedCount < validBuckets.length; ti++) {
      if (ti >= baseScanCount && matchedCount >= stopAtAfterBase) break;
      const raw = String(textsNewestFirst[ti] || '');
      if (!raw) continue;
      const cleaned = stripNonDialogueMarkupForProbe(raw)
        .replace(/\r\n?/g, '\n')
        .replace(/[“”]/g, '"')
        .replace(/[‘’]/g, "'");
      const lines = cleaned.split('\n');
      let anyNewHit = false;
      // 최신 줄부터 역순 스트리밍 스캔 (글로벌 프로브 캡 0 -> 장문 RP 100턴에서도 tail 100% 포착!)
      for (let li = lines.length - 1; li >= 0; li--) {
        const rawLine = lines[li].trim();
        if (!rawLine) continue;
        if (
          /^\[(?:An-chan\s+Context\s+Reference|Lorebook\s+Reference|Static\s+Context|Session\s+Start)\b/i.test(rawLine) ||
          rawLine === 'Continue.'
        ) {
          continue;
        }
        const literalParts = rawLine.includes('{{') ? rawLine.split(/\{\{[^{}]{1,80}\}\}/g) : [rawLine];
        for (const part of literalParts) {
          const stripped = part
            .replace(/^(?:<\/?[a-zA-Z][a-zA-Z0-9_-]{0,24}(?:\s[^>]*)?>\s*)+/g, '')
            .replace(/(?:\s*<\/[a-zA-Z][a-zA-Z0-9_-]{0,24}>)+$/g, '')
            .replace(/^[A-Za-z가-힣0-9_\- ]{1,24}[:：]\s+/, '')
            .replace(/[*_~`]+/g, '')
            .replace(/[ \t]+/g, ' ')
            .trim()
            .toLowerCase();
          if (!stripped) continue;
          if (wantedLines.size > 0 && stripped.length >= 18) {
            const lh = fnv1aHex(stripped);
            if (wantedLines.has(lh) && !hitLines.has(lh)) {
              hitLines.add(lh);
              anyNewHit = true;
            }
          }
          if (wantedShingles.size > 0) {
            const tokens = stripped
              .split(/\s+/)
              .map((w) => w.replace(/^[^a-z0-9가-힣ぁ-ゔァ-ヴー一-龥]+|[^a-z0-9가-힣ぁ-ゔァ-ヴー一-龥]+$/gi, ''))
              .filter((w) => w.length >= 1);
            if (tokens.length >= 3) {
              for (let wi = 0; wi <= tokens.length - 3; wi++) {
                const gram = `${tokens[wi]} ${tokens[wi + 1]} ${tokens[wi + 2]}`;
                if (gram.length >= 10) {
                  const sh = fnv1aHex(gram);
                  if (wantedShingles.has(sh) && !hitShingles.has(sh)) {
                    hitShingles.add(sh);
                    anyNewHit = true;
                  }
                }
              }
            } else if (stripped.length >= 24 && !/\s/.test(stripped)) {
              for (let ci = 0; ci + 10 <= stripped.length; ci += 10) {
                const sh = fnv1aHex(stripped.slice(ci, ci + 10));
                if (wantedShingles.has(sh) && !hitShingles.has(sh)) {
                  hitShingles.add(sh);
                  anyNewHit = true;
                }
              }
            }
          }
        }
      }
      if (anyNewHit) recomputeBucketProgress();
    }
    return matchedCount;
  }

  function buildBeforeRequestMainFingerprint(messages) {
    const msgs = Array.isArray(messages) ? messages : [];
    if (msgs.length === 0) return null;
    let totalChars = 0;
    const sysChunks = [];
    const chatItems = [];

    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i];
      if (!m || typeof m !== 'object') continue;
      const text = typeof m.content === 'string' ? m.content : flattenContentValue(m.content).text;
      const normLen = text.replace(/\r\n?/g, '\n').length;
      totalChars += normLen;
      const isAnchanInjected = typeof m.memo === 'string' && m.memo.startsWith(ANCHAN_ASSIST_MEMO_PREFIX);
      const role = String(m.role || 'user').toLowerCase();
      if (role === 'system') {
        if (!isAnchanInjected && text.trim()) sysChunks.push(text);
      } else if (!isAnchanInjected && text.trim()) {
        chatItems.push({ role, text });
      }
    }

    const sysJoined = sysChunks.length > 0 ? sliceHeadTailForProbe(sysChunks.join('\n'), 3000) : '';
    const sysHashes = extractDialogueProbeHashes(sysJoined, { maxLines: 20, maxShingles: 32 });

    let lastUserText = '';
    for (let i = chatItems.length - 1; i >= 0; i--) {
      if (chatItems[i].role === 'user' && chatItems[i].text.trim() !== 'Continue.') {
        lastUserText = chatItems[i].text;
        break;
      }
    }
    const lastUserHashes = lastUserText
      ? extractDialogueProbeHashes(sliceHeadTailForProbe(lastUserText, 1600), { maxLines: 16, maxShingles: 24 })
      : null;

    const recentChatBuckets = [];
    for (let i = chatItems.length - 1; i >= 0 && recentChatBuckets.length < 6; i--) {
      const b = extractDialogueProbeHashes(sliceHeadTailForProbe(chatItems[i].text, 1600), { maxLines: 14, maxShingles: 24 });
      if (b.lineHashes.size > 0 || b.shingleHashes.size > 0) {
        recentChatBuckets.push(b);
      }
    }

    return {
      totalChars,
      msgCount: msgs.length,
      sysHashes,
      lastUserHashes,
      recentChatBuckets,
      usableChatBuckets: recentChatBuckets.length,
    };
  }

  function matchFetchReqAgainstBeforeRequestSig(req, emitSig) {
    const empty = { status: 'unknown', matchedBuckets: 0, lastUserMatched: false, sysMatched: false, charsInBand: false };
    if (!req || !Array.isArray(req.segments) || req.segments.length === 0 || !emitSig || typeof emitSig !== 'object') {
      return empty;
    }
    const emitChars = Number(emitSig.totalChars) || 0;
    const httpChars = Number(req.totalChars) || 0;
    const minBand = Math.max(0, Math.floor(emitChars * 0.72) - 900);
    const maxBand = Math.ceil(emitChars * 1.55) + 16000;
    const charsInBand = httpChars >= minBand && httpChars <= maxBand;
    const severeLenMismatch =
      emitChars >= 1200 && (httpChars < emitChars * 0.45 - 500 || httpChars > emitChars * 2.5 + 32000);

    const segs = req.segments;
    const sysSegs = segs.filter((s) => s && s.role === 'system' && s.text);
    const nonSysSegs = segs.filter(
      (s) => s && s.role !== 'system' && s.role !== 'tools' && s.role !== 'explicit_cache' && s.text
    );

    const httpSysTexts =
      sysSegs.length > 0
        ? sysSegs.map((s) => sliceHeadTailForProbe(s.text, 4000))
        : [String(segs[0]?.text || '').slice(0, 6000)];

    // 최신 세그먼트부터 역순 스트리밍 매칭 (최대 160세그먼트, 필요 매칭 수 달성 즉시 early-exit -> 후행 프롬프트 30~60개 오분류 제거!)
    const MAX_BEFORE_REQ_SCAN_SEGS = 160;
    const httpDlgTextsNewestFirst = [];
    const httpHeadSysFallbackTexts = [];
    if (nonSysSegs.length === 1) {
      const t = String(nonSysSegs[0].text || '');
      httpDlgTextsNewestFirst.push(t.length > 36000 ? t.slice(-32000) : t);
      if (t.length > 36000) httpDlgTextsNewestFirst.push(t.slice(0, 4000));
      httpHeadSysFallbackTexts.push(...httpDlgTextsNewestFirst.slice(-3));
    } else if (nonSysSegs.length > 1) {
      const scanStart = Math.max(0, nonSysSegs.length - MAX_BEFORE_REQ_SCAN_SEGS);
      for (let i = nonSysSegs.length - 1; i >= scanStart; i--) {
        httpDlgTextsNewestFirst.push(sliceHeadTailForProbe(nonSysSegs[i].text, 3000));
      }
      const headNonSysCount = Math.min(3, nonSysSegs.length);
      for (let i = 0; i < headNonSysCount; i++) {
        httpHeadSysFallbackTexts.push(sliceHeadTailForProbe(nonSysSegs[i].text, 3000));
      }
    } else {
      const t = String(segs[0]?.text || '');
      httpDlgTextsNewestFirst.push(t.length > 36000 ? t.slice(-32000) : t);
      if (t.length > 36000) httpDlgTextsNewestFirst.push(t.slice(0, 4000));
      httpHeadSysFallbackTexts.push(...httpDlgTextsNewestFirst.slice(-3));
    }

    const sysH = emitSig.sysHashes;
    const hasSysProbes = Boolean(sysH && (sysH.lineHashes.size > 0 || sysH.shingleHashes.size >= 2));
    const sysMatched =
      hasSysProbes &&
      (countMatchedBucketsInTexts([sysH], httpSysTexts) >= 1 ||
        countMatchedBucketsInTexts([sysH], httpHeadSysFallbackTexts) >= 1);

    const lastUserH = emitSig.lastUserHashes;
    const hasLastUserProbes = Boolean(lastUserH && (lastUserH.lineHashes.size > 0 || lastUserH.shingleHashes.size >= 1));
    const lastUserMatched =
      hasLastUserProbes &&
      countMatchedBucketsInTexts([lastUserH], httpDlgTextsNewestFirst, { baseScanCount: 3, stopAtAfterBase: 1 }) >= 1;

    const buckets = Array.isArray(emitSig.recentChatBuckets) ? emitSig.recentChatBuckets : [];
    const targetBucketsForWhitelist = Math.min(buckets.length, 2);
    const matchedBuckets =
      buckets.length > 0
        ? countMatchedBucketsInTexts(buckets, httpDlgTextsNewestFirst, {
            baseScanCount: 16,
            stopAtAfterBase: targetBucketsForWhitelist,
          })
        : 0;

    // 보조 요약기/상태창/번역기 대사 인용 우회 차단: severeLenMismatch 상태에서는 sysMatched 없이 다중 대화 인용만으로 절대 통과 금지!
    const isMatched =
      (charsInBand && (lastUserMatched || matchedBuckets >= 1) && (sysMatched || !hasSysProbes || matchedBuckets >= 2)) ||
      (sysMatched && lastUserMatched && httpChars >= minBand) ||
      ((!severeLenMismatch || sysMatched) && lastUserMatched && matchedBuckets >= 2) ||
      (!severeLenMismatch && matchedBuckets >= 2 && (sysMatched || !hasSysProbes || httpChars >= Math.floor(emitChars * 0.4))) ||
      (buckets.length === 0 && sysMatched && charsInBand);

    if (isMatched) {
      return { status: 'matched', matchedBuckets, lastUserMatched, sysMatched, charsInBand };
    }

    const isMismatch =
      (buckets.length >= 1 && matchedBuckets === 0 && !lastUserMatched) ||
      (hasSysProbes && !sysMatched && !lastUserMatched && matchedBuckets <= 1 && (severeLenMismatch || !charsInBand)) ||
      (hasSysProbes && !sysMatched && severeLenMismatch);

    return {
      status: isMismatch ? 'mismatch' : 'unknown',
      matchedBuckets,
      lastUserMatched,
      sysMatched,
      charsInBand,
    };
  }

  function buildChatObjDialogueFingerprint(chatObj) {
    if (!chatObj || typeof chatObj !== 'object' || chatObj._placeholder === true) return null;
    const msgs = Array.isArray(chatObj.message) ? chatObj.message : [];
    if (msgs.length === 0) return null;
    const buckets = [];
    // 최신 16개 메시지 창 내부만 스캔: 슬라이딩 윈도우 밖 고대 장문 메시지로 버킷이 채워져 최근 짧은 대화방이 mismatch 오탐 나는 현상 원천 차단!
    const minIdx = Math.max(0, msgs.length - 16);
    for (let i = msgs.length - 1; i >= minIdx && buckets.length < 10; i--) {
      const m = msgs[i];
      if (!m || m.disabled || typeof m.data !== 'string') continue;
      // sliceHeadTailForProbe(1200) 이전에 CoT(<Thoughts>/<thinking>)/<style>/HTML 주석을 선행 제거해 실제 대사 유실 방지!
      const cleaned = stripNonDialogueMarkupForProbe(m.data).trim();
      if (cleaned.length < 16) continue;
      const b = extractDialogueProbeHashes(sliceHeadTailForProbe(cleaned, 1200), { maxLines: 14, maxShingles: 24 });
      if (b.lineHashes.size >= 1 || b.shingleHashes.size >= 2) {
        buckets.push(b);
      }
    }
    return {
      chatId: typeof chatObj.id === 'string' ? chatObj.id : '',
      msgCount: msgs.length,
      buckets,
      usableCount: buckets.length,
    };
  }

  function matchFetchReqAgainstChatObjSig(req, chatSig) {
    const empty = { status: 'unknown', matchedCount: 0, usableCount: chatSig?.usableCount || 0 };
    if (!req || !Array.isArray(req.segments) || req.segments.length === 0) return empty;
    if (!chatSig || !Array.isArray(chatSig.buckets) || chatSig.usableCount < 2) return empty;

    const segs = req.segments;
    const nonSysSegs = segs.filter(
      (s) => s && s.role !== 'system' && s.role !== 'tools' && s.role !== 'explicit_cache' && s.text
    );
    const targetTextsNewestFirst = [];
    if (nonSysSegs.length === 1) {
      // 2-seg Squash 또는 1-seg user Squash: tail 36KB 우선 스캔 후 head 4KB 보강
      const t = String(nonSysSegs[0].text || '');
      if (t.trim().length >= 16) {
        targetTextsNewestFirst.push(t.length > 40000 ? t.slice(-36000) : t);
        if (t.length > 40000) targetTextsNewestFirst.push(t.slice(0, 4000));
      }
    } else if (nonSysSegs.length > 1) {
      // 멀티턴: system 세그먼트(AC2 <RP_REFERENCE> 인용 포함)는 의도적으로 제외하고 최신 대화 세그먼트부터 역순 최대 160세그먼트 스캔
      // (기본 24세그먼트 이후에는 화이트리스트 충족 즉시 early-exit -> 후행 프롬프트 30~60개 리제·사람인가 프리셋 오분류 원천 해결!)
      const MAX_CHAT_OBJ_SCAN_SEGS = 160;
      const scanStart = Math.max(0, nonSysSegs.length - MAX_CHAT_OBJ_SCAN_SEGS);
      for (let i = nonSysSegs.length - 1; i >= scanStart; i--) {
        const txt = String(nonSysSegs[i].text || '');
        if (txt.trim().length > 0) targetTextsNewestFirst.push(sliceHeadTailForProbe(txt, 3000));
      }
    } else if (segs.length === 1) {
      // 순수 1-seg system Squash 포맷 예외 대응
      const t = String(segs[0]?.text || '');
      if (t.trim().length >= 16) {
        targetTextsNewestFirst.push(t.length > 40000 ? t.slice(-36000) : t);
        if (t.length > 40000) targetTextsNewestFirst.push(t.slice(0, 4000));
      }
    } else {
      return empty;
    }

    if (targetTextsNewestFirst.length === 0) {
      return { status: 'mismatch', matchedCount: 0, usableCount: chatSig.usableCount };
    }

    // 대화 3턴 이상 쌓인 방에서 단 1건만 일치한 경우(1턴 인용 번역기/요약기 vs 초소형 윈도우)는 'ambiguous'(면죄부 차단 + 오탐 강등 방지)!
    const minMatchedForWhitelist = chatSig.usableCount >= 3 ? 2 : 1;
    const matchedCount = countMatchedBucketsInTexts(chatSig.buckets, targetTextsNewestFirst, {
      baseScanCount: 24,
      stopAtAfterBase: minMatchedForWhitelist,
    });
    const status = matchedCount >= minMatchedForWhitelist ? 'matched' : matchedCount === 0 ? 'mismatch' : 'ambiguous';
    return {
      status,
      matchedCount,
      usableCount: chatSig.usableCount,
    };
  }

  function releaseConsumedHintForSlot(hintRec, slotId, entry) {
    if (hintRec && typeof hintRec === 'object' && slotId && hintRec.consumedSlotId === slotId) {
      hintRec.consumedSlotId = '';
    }
    if (entry && entry.observedModelHint) {
      entry.observedModelHint = '';
    }
  }

  function matchOrCreatePluginLane(store, req, sig, meta) {
    const format = meta.format || req.format || 'unknown';
    const model = meta.model || req.model || 'unknown';
    const rawTs = meta.rawTs ?? null;
    const hasRealLogTs = Boolean(meta.hasRealLogTs);
    const skipBurstScan = Boolean(meta?.skipBurstScan);
    const lanesMap = store.pluginLanes;
    const allLanes = [...lanesMap.values()];

    // P2 선행 스캔: 동일 버스트의 병렬 형제 레인 식별 (veto 집합 + 공통 burstGroupId 연동)
    const vetoedLaneIds = new Set();
    const burstSiblings = [];
    let burstGroupId = null;
    if (!skipBurstScan) {
      for (const ln of allLanes) {
        if (ln.normInstFullHash === sig.normInstFullHash) continue;
        const bothHaveRealTs = hasRealLogTs && ln.hasRealLogTs && rawTs != null && ln.lastRawTs != null;
        const tsGapMs = bothHaveRealTs ? Math.abs(rawTs - ln.lastRawTs) : null;
        const farApartInTime = tsGapMs != null && tsGapMs > 15000;
        const sameTurnContext =
          !farApartInTime &&
          ln.lastMainSeq === store.mainTurnSeq &&
          Boolean(sig.userContextHash) &&
          ln.lastUserContextHash === sig.userContextHash;
        const closeRealTs = tsGapMs != null && tsGapMs <= 3000;
        if (sameTurnContext || closeRealTs) {
          vetoedLaneIds.add(ln.laneId);
          burstSiblings.push(ln);
        }
      }

      if (burstSiblings.length > 0) {
        // 이전 턴의 stale lastBurstGroupId가 아닌 현재 최신 엔트리(history[0])의 burstGroupId만 재사용!
        const existingBurst = burstSiblings.find((s) => s.history[0]?.burstGroupId);
        burstGroupId =
          existingBurst?.history[0]?.burstGroupId ||
          `burst:${store.mainTurnSeq}:${fnv1aHex(`${sig.userContextHash || ''}|${rawTs || Date.now()}`)}`;
        for (const sib of burstSiblings) {
          sib.lastBurstGroupId = burstGroupId;
          if (sib.history[0] && !sib.history[0].burstGroupId) {
            sib.history[0].burstGroupId = burstGroupId;
          }
        }
      }
    }

    // Rule P1: Exact normalized instruction hash match (타임스탬프·카운터 캐시 버그도 동일 레인에서 Diff 포착!)
    for (const ln of allLanes) {
      if (formatsCompatible(ln.format, format) && ln.familySlug === sig.familySlug && ln.normInstFullHash === sig.normInstFullHash) {
        setLru(lanesMap, ln.laneId, ln, MAX_PLUGIN_LANES);
        return { lane: ln, matchedBy: 'P1', burstGroupId };
      }
    }

    // Rule P3: Discriminator conflict veto + shift-invariant staticChunks Dice >= 0.65
    let bestLane = null;
    let bestDice = 0;
    for (const ln of allLanes) {
      if (vetoedLaneIds.has(ln.laneId)) continue;
      if (!formatsCompatible(ln.format, format) || ln.familySlug !== sig.familySlug) continue;
      if (ln.hasDiscriminator && sig.hasDiscriminator && ln.discriminatorHash !== sig.discriminatorHash) continue;
      const dice = computeStaticChunksDice(ln.staticChunks, sig.staticChunks);
      if (dice >= 0.65 && dice > bestDice) {
        bestDice = dice;
        bestLane = ln;
      }
    }
    if (bestLane) {
      setLru(lanesMap, bestLane.laneId, bestLane, MAX_PLUGIN_LANES);
      return { lane: bestLane, matchedBy: 'P3', burstGroupId };
    }

    // 신규 서브레인 생성 (안전한 구조적 표시명만 사용)
    const baseLaneId = `plugin:${sig.familySlug}:${sig.subHash8}`;
    let laneId = baseLaneId;
    let suffix = 2;
    while (lanesMap.has(laneId)) {
      laneId = `${baseLaneId}_${suffix++}`;
    }

    let displayName = sig.displayName;
    if (!sig.subLabel && model && model !== 'unknown') {
      displayName = `${sig.familyLabel} · ${safeSlice(model, 22)}`;
    }
    const usedNames = new Set(allLanes.map((l) => l.displayName));
    if (usedNames.has(displayName)) {
      let n = 2;
      while (usedNames.has(`${displayName} #${n}`)) n++;
      displayName = `${displayName} #${n}`;
    }

    const newLane = {
      laneId,
      templateKey: sig.templateKey,
      familySlug: sig.familySlug,
      familyLabel: sig.familyLabel,
      subLabel: sig.subLabel,
      displayName,
      model,
      format,
      normInstFullHash: sig.normInstFullHash,
      discriminatorHash: sig.discriminatorHash,
      hasDiscriminator: sig.hasDiscriminator,
      staticChunks: new Set(sig.staticChunks),
      baselineByChat: new Map(), // Map<chatKey, { slotId, segments }> (LRU cap MAX_PLUGIN_CHATS_LRU)
      history: [], // cap MAX_PLUGIN_LANE_HISTORY
      lastMainSeq: -1,
      lastUserContextHash: '',
      lastRawTs: null,
      hasRealLogTs: false,
      lastBurstGroupId: null,
      parallelPrefixHint: null,
    };
    setLru(lanesMap, laneId, newLane, MAX_PLUGIN_LANES);
    return { lane: newLane, matchedBy: 'new', burstGroupId };
  }

  function analyzeBurstParallelPrefix(store, burstGroupId) {
    if (!burstGroupId || !(store?.pluginLanes instanceof Map)) return null;
    const siblings = [];
    for (const lane of store.pluginLanes.values()) {
      const turn = lane.history.find((t) => !t.isError && t.burstGroupId === burstGroupId);
      if (turn) siblings.push({ lane, turn });
    }
    if (siblings.length < 2) return null;

    // 동일한 후행 user 컨텍스트(>= 1000 추정 토큰)를 공유하는 병렬 형제 그룹 탐색 (복수 버스트 그룹 모두 주석!)
    const byCtx = new Map();
    for (const s of siblings) {
      const h = s.turn.userContextHash;
      if (!h || (s.turn.userContextEstTokens || 0) < 1000) continue;
      if (!byCtx.has(h)) byCtx.set(h, []);
      byCtx.get(h).push(s);
    }

    let firstHint = null;
    for (const group of byCtx.values()) {
      if (group.length < 2) continue;
      const headTexts = group.map((g) => String(g.turn._prefixPreviewText || g.turn._headSeg0Text || ''));
      if (headTexts.some((t) => !t)) continue;
      let commonChars = headTexts[0].length;
      for (let i = 1; i < headTexts.length; i++) {
        let j = 0;
        const lim = Math.min(commonChars, headTexts[i].length);
        while (j < lim && headTexts[0].charCodeAt(j) === headTexts[i].charCodeAt(j)) j++;
        commonChars = j;
      }
      const commonPrefixEstTokens = commonChars > 0 ? estimateTokens(headTexts[0].slice(0, commonChars)) : 0;
      const refTurn = group[0].turn;
      const minTok = getMinCacheTokensForModel(refTurn.model, refTurn.format);
      if (commonPrefixEstTokens < minTok) {
        const hintObj = {
          burstGroupId,
          parallelPrefixInverted: true,
          siblingCount: group.length,
          sharedContextEstTokens: refTurn.userContextEstTokens,
          commonPrefixEstTokens,
          minCacheTokens: minTok,
          optimizationHint:
            '공통 대화 컨텍스트를 렌즈별 지시문 앞으로 배치하면 병렬 호출끼리 KV 캐시를 공유할 수 있습니다',
        };
        for (const g of group) {
          g.turn.pluginDiag = { ...(g.turn.pluginDiag || {}), ...hintObj };
          g.lane.parallelPrefixHint = hintObj;
        }
        if (!firstHint) firstHint = hintObj;
      }
    }
    return firstHint;
  }

  function applyBelowMinCacheTokenDiag(entry) {
    if (!entry || entry.laneKind !== 'plugin' || entry.isError || entry.usageSuspicious) return;
    const u = entry.usage;
    if (!u || !u.found || !u.promptTokens) return;
    const minTok = getMinCacheTokensForModel(entry.model, entry.format);
    if (u.promptTokens < minTok && (u.hitPct ?? 0) === 0) {
      entry.pluginDiag = {
        ...(entry.pluginDiag || {}),
        belowMinCacheTokens: true,
        minCacheTokens: minTok,
      };
    }
  }

  function shouldUpgradeToAnthropicFormat(currentFormat, urlStr, model, usageProviderType) {
    if (
      currentFormat === 'anthropic' ||
      currentFormat === 'gemini' ||
      currentFormat === 'gemini_interactions' ||
      currentFormat === 'openai_responses'
    ) {
      return false;
    }
    if (usageProviderType === 'anthropic') return true;
    const isOpenAIChatEndpoint = /\/chat\/completions\b/i.test(String(urlStr || ''));
    if (!isOpenAIChatEndpoint && /claude|opus|sonnet|haiku/i.test(String(model || '')) && !String(model || '').includes('/')) {
      return true;
    }
    return false;
  }

  function checkUsageSuspicious(usage, estTokens, hasMultimodalOrExplicit) {
    // pipeFetchLog 인덱스 밀림은 SSE 스트리밍 경로에서만 발생하며, 멀티모달/Explicit Cache는 텍스트 추정치와 괴리가 정상임
    if (!usage || !usage.found || usage.mode !== 'measured_sse') return false;
    if (hasMultimodalOrExplicit || estTokens < 1000) return false;
    return usage.promptTokens > estTokens * 10 || usage.promptTokens < estTokens / 10;
  }

  function summarizeUnrecognizedLog(log) {
    let hostPath = 'unknown';
    try {
      const u = new URL(String(log.url || ''));
      const maskedHost = maskHostForShare(u.host);
      if (maskedHost !== u.host) {
        const stdTailMatch = u.pathname.match(
          /(\/v1(?:beta)?\/(?:chat\/completions|messages|embeddings|responses|interactions|rerank))\/?$/i
        );
        hostPath = stdTailMatch ? `${maskedHost}${stdTailMatch[1]}` : maskedHost;
      } else {
        const safePath = u.pathname
          .replace(/\/projects\/[^/]+/gi, '/projects/[PROJECT_ID]')
          .replace(/\/endpoints\/[^/?#]+/gi, '/endpoints/[ENDPOINT_ID]')
          .replace(/\/tunedModels\/[^/?#]+/gi, '/tunedModels/[TUNED_MODEL_ID]')
          .replace(/\/cachedContents\/[^/?#]+/gi, '/cachedContents/[CACHED_CONTENT_ID]')
          .slice(0, 64);
        hostPath = `${maskedHost}${safePath}`;
      }
    } catch {
      hostPath = '[비표준 URL 마스킹됨]';
    }
    const parsed = safeJsonParse(log.body);
    let shape = 'non-json';
    if (Array.isArray(parsed)) {
      shape = `array(${parsed.length})`;
    } else if (parsed && typeof parsed === 'object') {
      const keys = Object.keys(parsed).slice(0, 8);
      shape = `keys:[${keys.join(',')}]`;
    } else {
      // 본문 내용 0글자 노출 원칙(PRIVACY_HITS=0) 유지하며 non-json 원인을 구조·길이 메타로만 세분화
      const rawVal = log?.body;
      if (rawVal == null) {
        shape = 'non-json:null';
      } else if (
        (typeof Uint8Array !== 'undefined' && rawVal instanceof Uint8Array) ||
        (typeof ArrayBuffer !== 'undefined' && rawVal instanceof ArrayBuffer)
      ) {
        const byteLen = rawVal.byteLength ?? rawVal.length ?? 0;
        shape = `non-json:binary(len=${byteLen})`;
      } else {
        const bodyStr = typeof rawVal === 'string' ? rawVal : normalizeLogBodyString(rawVal);
        const len = bodyStr.length;
        const trimmed = bodyStr.trim();
        if (!trimmed || trimmed === 'null' || trimmed === 'undefined') {
          shape = 'non-json:null';
        } else if (hasPocketRisuOmittedMarker(bodyStr)) {
          shape = `non-json:pocketrisu-truncated(len=${len})`;
        } else if (
          /[\x00-\x08\x0b\x0c\x0e-\x1f\ufffd]/.test(bodyStr.slice(0, 2048)) ||
          /^(?:%PDF-|\x89PNG|GIF8[79]a|PK\x03\x04|RIFF|OggS|ID3|data:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,)/i.test(
            trimmed.slice(0, 64)
          )
        ) {
          shape = `non-json:binary(len=${len})`;
        } else if (trimmed.startsWith('"')) {
          shape = `non-json:quoted-str(len=${len})`;
        } else if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
          shape = `non-json:truncated-json(len=${len})`;
        } else if (
          /^--[A-Za-z0-9._-]{4,}\r?\nContent-Disposition:/i.test(trimmed.slice(0, 256)) ||
          (!/\s/.test(trimmed) &&
            trimmed.includes('=') &&
            /^[A-Za-z0-9_.\-\[\]%]+=[^&\s]*(?:&[A-Za-z0-9_.\-\[\]%]+=[^&\s]*)*$/.test(trimmed.slice(0, 4096)))
        ) {
          shape = `non-json:form(len=${len})`;
        } else {
          shape = `non-json(len=${len})`;
        }
      }
    }
    return `${hostPath} (status=${log.status ?? '?'}, ${shape})`;
  }

  function buildNeutralCrossLaneDiff(entry, targetIsPlugin) {
    const segMap = Array.isArray(entry._segments)
      ? buildSegmentMapSummary(entry._segments, -1, targetIsPlugin)
      : Array.isArray(entry.diff?.segmentMap)
        ? entry.diff.segmentMap.map((s) => ({
            ...s,
            state: 'ok',
            headerHint: targetIsPlugin && s.role !== 'system' && s.role !== 'explicit_cache' ? '' : s.headerHint || '',
          }))
        : [];
    return makeNonComparableDiff(
      entry.totalChars || 0,
      'baseline',
      '기준 턴 등록 (레인 재분류로 비교 기준 초기화)',
      segMap
    );
  }

  function rebuildMainLanesForChat(store, chatKey) {
    const remaining = (store.mainHistory || [])
      .filter((h) => !h.isError && h.chatKey === chatKey && h._mainLaneSig)
      .sort((a, b) => (a._seq || 0) - (b._seq || 0));
    store.lastMainByChat.delete(chatKey);
    for (const h of remaining) {
      const existing = store.lastMainByChat.get(chatKey);
      const mIdx = Array.isArray(existing) && existing.length > 0 ? findMatchingMainLane(existing, h._mainLaneSig) : -1;
      upsertMainLane(store, chatKey, h._mainLaneSig, mIdx);
    }
  }

  function applyOverrideAndReroute(store, config, opts) {
    const ignoredModels = Array.isArray(config?.ignoredModels) ? config.ignoredModels : [];
    const laneOverrides = config?.laneOverrides && typeof config.laneOverrides === 'object' ? config.laneOverrides : {};
    const hintRecMap = opts?.hintRecMap instanceof Map ? opts.hintRecMap : null;
    const releaseHintForEntry = (entry) => {
      if (!entry) return;
      // 방 전환 후 지연 강등 시 현재 열려 있는 방이 아니라 entry.chatKey 소속 레코드에서 정확히 해제!
      const rec =
        (hintRecMap ? hintRecMap.get(entry.chatKey) : null) ||
        opts?.observedModelHintRec ||
        null;
      releaseConsumedHintForSlot(rec, entry.slotId, entry);
    };
    const affectedMainChats = new Set();

    // 1) mainHistory에서 plugin 또는 ignored_aux로 강등되어야 하는 엔트리 이동 + Main 베이스라인 복구
    const remainingMain = [];
    for (const e of store.mainHistory || []) {
      if (e.isError) {
        remainingMain.push(e);
        continue;
      }
      const overrideRole = getLaneOverrideRole(laneOverrides, e.templateKey);
      const isIgnored = !overrideRole && ignoredModels.includes(e.model);
      if (overrideRole === 'plugin') {
        releaseHintForEntry(e);
        e.laneKind = 'plugin';
        e.isLikelyMain = false;
        e.isAutoAux = true;
        e.isIgnoredByUser = false;
        e.auxReason = 'manual_plugin';
        e.pluginDiag = null;
        e.geminiDeadzoneDiag = null;
        e.diff = buildNeutralCrossLaneDiff(e, true);
        rollbackCommittedLane(store, e.chatKey, e.slotId, e._displacedLane);
        delete e._displacedLane;
        affectedMainChats.add(e.chatKey);
        const sig = e._pluginSig || {
          normInstFullHash: e.templateKey || e.logKey,
          familySlug: 'aux',
          familyLabel: '플러그인',
          subLabel: '',
          displayName: `플러그인 · ${safeSlice(e.model || 'unknown', 22)}`,
          discriminatorHash: e.templateKey || e.logKey,
          hasDiscriminator: Boolean(e.templateKey),
          templateKey: e.templateKey || `tpl:${e.logKey}`,
          staticChunks: new Set(),
          userContextHash: e.userContextHash || '',
          userContextEstTokens: e.userContextEstTokens || 0,
          subHash8: fnv1aHex(e.templateKey || e.logKey).slice(0, 8),
        };
        const { lane } = matchOrCreatePluginLane(store, e, sig, {
          format: e.format,
          model: e.model,
          rawTs: e.rawTs,
          hasRealLogTs: e.hasRealLogTs,
          skipBurstScan: true,
        });
        e.laneId = lane.laneId;
        e.laneLabel = lane.displayName;
        lane.history.unshift(e);
        lane.history.sort((a, b) => (b._seq || 0) - (a._seq || 0));
        if (lane.history.length > MAX_PLUGIN_LANE_HISTORY) lane.history.length = MAX_PLUGIN_LANE_HISTORY;
        applyBelowMinCacheTokenDiag(e);
      } else if (isIgnored) {
        releaseHintForEntry(e);
        e.laneKind = 'ignored_aux';
        e.isLikelyMain = false;
        e.isIgnoredByUser = true;
        e.auxReason = 'ignored_model';
        e.laneId = 'ignored_aux';
        e.laneLabel = '무시된 보조 모델';
        e.pluginDiag = null;
        e.geminiDeadzoneDiag = null;
        e.diff = makeNonComparableDiff(e.totalChars, 'aux_call', '사용자가 보조 모델로 지정한 요청 (메인 스트릭 제외)');
        rollbackCommittedLane(store, e.chatKey, e.slotId, e._displacedLane);
        delete e._displacedLane;
        affectedMainChats.add(e.chatKey);
        store.ignoredAuxHistory.unshift(e);
      } else {
        remainingMain.push(e);
      }
    }
    store.mainHistory = remainingMain;

    // 2) pluginLanes에서 main 승격 OR ignoredModels 강등 엔트리 이동
    if (store.pluginLanes instanceof Map) {
      for (const [laneId, lane] of [...store.pluginLanes.entries()]) {
        const laneOverrideRole =
          getLaneOverrideRole(laneOverrides, lane.templateKey) ||
          (lane.history || []).map((x) => getLaneOverrideRole(laneOverrides, x.templateKey)).find(Boolean) ||
          null;
        const keep = [];
        for (const e of lane.history || []) {
          const overrideRole = getLaneOverrideRole(laneOverrides, e.templateKey) || laneOverrideRole;
          const isIgnored = !overrideRole && ignoredModels.includes(e.model);
          if (overrideRole === 'main') {
            const curB = lane.baselineByChat.get(e.chatKey);
            if (curB && curB.slotId === e.slotId) lane.baselineByChat.delete(e.chatKey);
            e.laneKind = 'main';
            e.laneId = 'main';
            e.laneLabel = '메인 채팅';
            e.isLikelyMain = true;
            e.isAutoAux = false;
            e.isIgnoredByUser = false;
            e.auxReason = 'manual_main';
            e.pluginDiag = null;
            if (!e.isError) {
              e.diff = buildNeutralCrossLaneDiff(e, false);
            }
            store.mainHistory.unshift(e);
            affectedMainChats.add(e.chatKey);
          } else if (isIgnored) {
            const curB = lane.baselineByChat.get(e.chatKey);
            if (curB && curB.slotId === e.slotId) {
              if (e._displacedPluginBaseline) {
                setLru(lane.baselineByChat, e.chatKey, e._displacedPluginBaseline, MAX_PLUGIN_CHATS_LRU);
              } else {
                lane.baselineByChat.delete(e.chatKey);
              }
            }
            delete e._displacedPluginBaseline;
            e.laneKind = 'ignored_aux';
            e.laneId = 'ignored_aux';
            e.laneLabel = '무시된 보조 모델';
            e.isLikelyMain = false;
            e.isIgnoredByUser = true;
            e.auxReason = 'ignored_model';
            e.pluginDiag = null;
            if (!e.isError) {
              e.diff = makeNonComparableDiff(e.totalChars, 'aux_call', '사용자가 보조 모델로 지정한 요청 (메인 스트릭 제외)');
            }
            store.ignoredAuxHistory.unshift(e);
          } else {
            keep.push(e);
          }
        }
        lane.history = keep;
        if (lane.history.length === 0) {
          store.pluginLanes.delete(laneId);
        }
      }
    }

    // 3) ignoredAuxHistory에서 무시 해제되거나 main 지정된 엔트리 복귀
    const keepIgnored = [];
    for (const e of store.ignoredAuxHistory || []) {
      const overrideRole = getLaneOverrideRole(laneOverrides, e.templateKey);
      const stillIgnored = !overrideRole && ignoredModels.includes(e.model);
      if (stillIgnored) {
        keepIgnored.push(e);
      } else if (overrideRole === 'main' || (!e.isAutoAux && overrideRole !== 'plugin')) {
        e.laneKind = 'main';
        e.laneId = 'main';
        e.laneLabel = '메인 채팅';
        e.isLikelyMain = true;
        e.isIgnoredByUser = false;
        e.auxReason = overrideRole === 'main' ? 'manual_main' : null;
        e.pluginDiag = null;
        if (!e.isError) {
          e.diff = buildNeutralCrossLaneDiff(e, false);
        }
        store.mainHistory.unshift(e);
        affectedMainChats.add(e.chatKey);
      } else {
        e.laneKind = 'plugin';
        e.isLikelyMain = false;
        e.isIgnoredByUser = false;
        e.auxReason = overrideRole === 'plugin' ? 'manual_plugin' : e.auxReason || 'explicit_header';
        e.pluginDiag = null;
        if (!e.isError) {
          e.diff = buildNeutralCrossLaneDiff(e, true);
        }
        const sig = e._pluginSig || {
          normInstFullHash: e.templateKey || e.logKey,
          familySlug: 'aux',
          familyLabel: '플러그인',
          subLabel: '',
          displayName: `플러그인 · ${safeSlice(e.model || 'unknown', 22)}`,
          discriminatorHash: e.templateKey || e.logKey,
          hasDiscriminator: Boolean(e.templateKey),
          templateKey: e.templateKey || `tpl:${e.logKey}`,
          staticChunks: new Set(),
          userContextHash: e.userContextHash || '',
          userContextEstTokens: e.userContextEstTokens || 0,
          subHash8: fnv1aHex(e.templateKey || e.logKey).slice(0, 8),
        };
        const { lane } = matchOrCreatePluginLane(store, e, sig, {
          format: e.format,
          model: e.model,
          rawTs: e.rawTs,
          hasRealLogTs: e.hasRealLogTs,
          skipBurstScan: true,
        });
        e.laneId = lane.laneId;
        e.laneLabel = lane.displayName;
        lane.history.unshift(e);
        lane.history.sort((a, b) => (b._seq || 0) - (a._seq || 0));
        if (lane.history.length > MAX_PLUGIN_LANE_HISTORY) lane.history.length = MAX_PLUGIN_LANE_HISTORY;
        applyBelowMinCacheTokenDiag(e);
      }
    }
    store.ignoredAuxHistory = keepIgnored;
    store.ignoredAuxHistory.sort((a, b) => (b._seq || 0) - (a._seq || 0));
    if (store.ignoredAuxHistory.length > MAX_IGNORED_AUX_HISTORY) {
      store.ignoredAuxHistory.length = MAX_IGNORED_AUX_HISTORY;
    }

    store.mainHistory.sort((a, b) => (b._seq || 0) - (a._seq || 0));
    if (store.mainHistory.length > MAX_HISTORY_ITEMS) store.mainHistory.length = MAX_HISTORY_ITEMS;

    // 영향받은 채팅방의 lastMainByChat을 잔여 mainHistory 기준으로 정합 복구 (확정 턴 강등 시 메인 기준선 유실 방지!)
    for (const ck of affectedMainChats) {
      const lanes = store.lastMainByChat.get(ck);
      const hasMainLeft = store.mainHistory.some((h) => !h.isError && h.chatKey === ck);
      if (hasMainLeft && (!Array.isArray(lanes) || lanes.length === 0)) {
        rebuildMainLanesForChat(store, ck);
      }
    }

    rebuildSyncedHistory(store);
  }

  function isNegativeNonChatUsageObject(obj) {
    if (!obj || typeof obj !== 'object') return false;
    if (obj.object === 'list') return true;
    if (Array.isArray(obj.data) && obj.data.some((d) => d && (d.embedding != null || d.b64_json != null))) {
      return true;
    }
    if (obj.embedding != null || obj.embeddings != null) return true;
    if (
      Array.isArray(obj.results) &&
      obj.results.some((r) => r && (r.flagged !== undefined || r.relevance_score !== undefined))
    ) {
      return true;
    }
    if (obj.usage && typeof obj.usage === 'object') {
      if (obj.usage.type === 'tokens' || obj.usage.type === 'duration') return true;
      if (obj.usage.input_tokens_details && obj.usage.input_tokens_details.image_tokens !== undefined) return true;
    }
    return false;
  }

  function isPositiveLlmJsonPayload(obj) {
    if (!obj || typeof obj !== 'object' || isNegativeNonChatUsageObject(obj)) return false;
    if (Array.isArray(obj.choices)) return true;
    if (obj.type === 'message' || (obj.role === 'assistant' && Array.isArray(obj.content))) return true;
    if (obj.object === 'response' || Array.isArray(obj.output)) return true;
    if (
      obj.object === 'interaction' ||
      Array.isArray(obj.outputs) ||
      (obj.interaction && typeof obj.interaction === 'object' && (Array.isArray(obj.interaction.outputs) || Boolean(obj.interaction.usage)))
    ) {
      return true;
    }
    if (obj.response && typeof obj.response === 'object' && isPositiveLlmJsonPayload(obj.response)) return true;
    const um = obj.usageMetadata || obj.usage_metadata;
    if (um && typeof um === 'object') {
      const candTok = Number(um.candidatesTokenCount ?? um.candidates_token_count ?? 0);
      if (Array.isArray(obj.candidates) || Boolean(obj.modelVersion || obj.responseId) || candTok > 0) {
        return true;
      }
    }
    return false;
  }

  function isPositiveLlmSsePayload(text) {
    const str = String(text || '');
    if (!str.includes('data:')) return false;
    const lines = str.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      const obj = safeJsonParse(payload);
      if (!obj || typeof obj !== 'object') continue;
      if (isNegativeNonChatUsageObject(obj)) return false;
      if (
        Array.isArray(obj.candidates) ||
        Array.isArray(obj.choices) ||
        Boolean(obj.usageMetadata || obj.usage_metadata) ||
        Boolean(obj.message?.usage) ||
        obj.object === 'chat.completion.chunk' ||
        obj.object === 'response' ||
        Array.isArray(obj.output) ||
        obj.type === 'message_start' ||
        obj.type === 'message_delta' ||
        obj.type === 'response.completed' ||
        obj.type === 'interaction.completed'
      ) {
        return true;
      }
    }
    return false;
  }

  function isNonLlmSlotUsageShiftSuspect(rawResponse, mediaType) {
    if (!rawResponse) return false;
    const text = typeof rawResponse === 'string' ? rawResponse.trim() : JSON.stringify(rawResponse);
    if (!text) return false;
    const u = parseResponseUsage(text);
    if (!u.found) return false;
    if (u.mode === 'measured_json') {
      const direct = safeJsonParse(text);
      if (direct && isNegativeNonChatUsageObject(direct)) return false;
    }
    // OpenAI /v1/embeddings 정상 응답(JSON, output/cached/thought 모두 0)은 정상 임베딩 usage이므로 밀림 오탐 제외
    if (
      mediaType === 'embedding' &&
      u.mode === 'measured_json' &&
      u.providerType === 'openai' &&
      (u.outputTokens || 0) === 0 &&
      (u.cachedTokens || 0) === 0 &&
      (u.cacheCreationTokens || 0) === 0 &&
      (u.thoughtTokens || 0) === 0
    ) {
      return false;
    }
    return true;
  }

  function isRescuableOrphanLlmResponse(rawResponse, mediaType) {
    if (!isNonLlmSlotUsageShiftSuspect(rawResponse, mediaType)) return false;
    const text = typeof rawResponse === 'string' ? rawResponse.trim() : JSON.stringify(rawResponse);
    if (!text) return false;
    const u = parseResponseUsage(text);
    if (!u.found) return false;
    if (u.mode === 'measured_sse') {
      return isPositiveLlmSsePayload(text);
    }
    if (u.mode === 'measured_json') {
      const direct = safeJsonParse(text);
      return Boolean(direct && isPositiveLlmJsonPayload(direct));
    }
    return false;
  }

  function makeOrphanResponseKey(url, bodyStr, rawResponse, rawTs) {
    const respStr = typeof rawResponse === 'string' ? rawResponse : JSON.stringify(rawResponse || '');
    const tsPart = rawTs != null && rawTs > 0 ? String(rawTs) : 'nots';
    return `${makeFastBodyKey(url, bodyStr || '')}|${respStr.length}:${fnv1aHex(respStr)}|${tsPart}`;
  }

  function extractModelFamilyAndTier(modelName) {
    const raw = normalizeResponseModelName(modelName || '').toLowerCase();
    if (!raw || raw === 'unknown') return { vendor: '', tier: '' };
    const tail = raw.includes('/') ? raw.slice(raw.lastIndexOf('/') + 1) : raw;
    if (/gemini/.test(tail)) {
      let tier = '';
      if (/flash[-_.\s]?lite/.test(tail)) tier = 'flash-lite';
      else if (/flash/.test(tail)) tier = 'flash';
      else if (/ultra/.test(tail)) tier = 'ultra';
      else if (/carbon/.test(tail)) tier = 'carbon';
      else if (/neon/.test(tail)) tier = 'neon';
      else if (/argon/.test(tail)) tier = 'argon';
      else if (/hydrogen/.test(tail)) tier = 'hydrogen';
      else if (/(?:^|[-_.\s])pro(?=$|[-_.\s0-9])/.test(tail)) tier = 'pro';
      return { vendor: 'gemini', tier };
    }
    if (/claude|opus|sonnet|haiku/.test(tail)) {
      let tier = '';
      if (/haiku/.test(tail)) tier = 'haiku';
      else if (/sonnet/.test(tail)) tier = 'sonnet';
      else if (/opus/.test(tail)) tier = 'opus';
      return { vendor: 'claude', tier };
    }
    if (/(?:^|[-_.\s])(?:gpt|chatgpt|o[134](?=$|[-_.\s]))/.test(tail)) {
      let tier = 'base';
      if (/(?:^|[-_.\s])o1(?=$|[-_.\s])/.test(tail)) tier = /mini/.test(tail) ? 'o1-mini' : 'o1';
      else if (/(?:^|[-_.\s])o3(?=$|[-_.\s])/.test(tail)) tier = /mini/.test(tail) ? 'o3-mini' : 'o3';
      else if (/(?:^|[-_.\s])o4(?=$|[-_.\s])/.test(tail)) tier = /mini/.test(tail) ? 'o4-mini' : 'o4';
      else if (/nano/.test(tail)) tier = 'nano';
      else if (/mini/.test(tail)) tier = 'mini';
      return { vendor: 'openai', tier };
    }
    if (/deepseek/.test(tail)) {
      let tier = '';
      if (/reasoner|r1/.test(tail)) tier = 'reasoner';
      else if (/chat|v3/.test(tail)) tier = 'chat';
      return { vendor: 'deepseek', tier };
    }
    if (/grok/.test(tail)) return { vendor: 'grok', tier: /mini/.test(tail) ? 'mini' : '' };
    if (/qwen/.test(tail)) return { vendor: 'qwen', tier: '' };
    if (/llama/.test(tail)) return { vendor: 'llama', tier: '' };
    if (/mistral/.test(tail)) return { vendor: 'mistral', tier: '' };
    if (/glm/.test(tail)) return { vendor: 'glm', tier: '' };
    if (/kimi|moonshot/.test(tail)) return { vendor: 'kimi', tier: '' };
    return { vendor: '', tier: '' };
  }

  function isRescueFormatCompatible(reqFormat, usageProviderType, logUrl, reqModel) {
    const f = String(reqFormat || '').toLowerCase();
    const p = String(usageProviderType || '').toLowerCase();
    if (!p || p === 'unknown') return false;
    if (f === 'gemini' || f === 'gemini_interactions') return p === 'gemini';
    if (f === 'anthropic') return p === 'anthropic';
    if (f === 'openai' || f === 'openai_responses') {
      return p === 'openai' || (p === 'anthropic' && shouldUpgradeToAnthropicFormat(f, logUrl, reqModel, p));
    }
    return false;
  }

  function isRescueModelCompatible(reqModel, responseModel) {
    const aNorm = normalizeResponseModelName(reqModel || '').toLowerCase();
    const bNorm = normalizeResponseModelName(responseModel || '').toLowerCase();
    if (!aNorm || aNorm === 'unknown' || !bNorm || bNorm === 'unknown') return true;
    const a = extractModelFamilyAndTier(aNorm);
    const b = extractModelFamilyAndTier(bNorm);
    if (a.vendor && b.vendor) {
      if (a.vendor !== b.vendor) return false;
      if (a.tier && b.tier && a.tier !== b.tier) return false;
      return true;
    }
    if (a.vendor || b.vendor) {
      const aTail = aNorm.includes('/') ? aNorm.slice(aNorm.lastIndexOf('/') + 1) : aNorm;
      const bTail = bNorm.includes('/') ? bNorm.slice(bNorm.lastIndexOf('/') + 1) : bNorm;
      return aTail.includes(bTail) || bTail.includes(aTail);
    }
    return true;
  }

  function matchPipeFetchLogOrphans(timeline, opts) {
    // 순수 함수: RisuAI Tauri pipeFetchLog(0) 밀림으로 뒤쪽(최신) 비채팅/빈바디 슬롯에 덮어쓰인 고아 LLM 응답을
    // 앞쪽(과거) 미해결 stream_opaque LLM 턴으로 1:1 안전 복구 매칭.
    // timeline은 rawOrderIdx(오래된 것 -> 최신 순) 오름차순으로 정렬된 배열.
    const matchesBySlotId = new Map();
    if (!Array.isArray(timeline) || timeline.length === 0) return matchesBySlotId;

    const rescuedOrphanKeys = opts?.rescuedOrphanKeys instanceof Set ? opts.rescuedOrphanKeys : new Set();
    const clearedOrphanKeys = opts?.clearedOrphanKeys instanceof Set ? opts.clearedOrphanKeys : new Set();
    const isBackfill = Boolean(opts?.isBackfill);
    const rawLogCount = Number(opts?.rawLogCount) || timeline.length;

    const sorted = [...timeline].sort((a, b) => (a.rawOrderIdx || 0) - (b.rawOrderIdx || 0));
    const llmNodes = sorted.filter((n) => n && n.role === 'llm');
    const unresolvedLlms = llmNodes.filter((n) => n.isUnresolvedOpaque);
    const totalUnresolvedOpaqueInBatch = unresolvedLlms.length;
    if (totalUnresolvedOpaqueInBatch === 0) return matchesBySlotId;

    const eligibleOrphans = sorted.filter(
      (n) =>
        n &&
        n.role === 'orphan_candidate' &&
        n.rescuable &&
        n.usage?.found &&
        n.orphanKey &&
        !rescuedOrphanKeys.has(n.orphanKey) &&
        !clearedOrphanKeys.has(n.orphanKey)
    );
    if (eligibleOrphans.length === 0) return matchesBySlotId;

    const usedLlmOrphanIdx = new Map();

    for (const o of eligibleOrphans) {
      // 1) 방향성 가드: rawOrderIdx(오래된->최신) 기준으로 LLM L이 반드시 고아 O보다 엄격히 먼저 시작해야 함 (L < O)
      let nearestL = null;
      for (const l of unresolvedLlms) {
        if (l.rawOrderIdx < o.rawOrderIdx && !usedLlmOrphanIdx.has(l.slotId)) {
          if (!nearestL || l.rawOrderIdx > nearestL.rawOrderIdx) {
            nearestL = l;
          }
        }
      }
      if (!nearestL) continue;

      // 2) 백필 경계 보호: 20건 이상 꽉 찬 백필 배치의 맨 앞(rawOrderIdx===0)은 잘린 직전 턴 가능성으로 스킵
      if (rawLogCount >= 20 && nearestL.rawOrderIdx === 0 && isBackfill) continue;

      // 3) 거리·시간 창 가드 (RisuAI toLocaleTimeString으로 hasRealLogTs===false인 환경도 안전 지원)
      const dist = o.rawOrderIdx - nearestL.rawOrderIdx;
      if (nearestL.hasRealLogTs && o.hasRealLogTs) {
        if (dist < 1 || dist > 6) continue;
        const dt = o.rawTs - nearestL.rawTs;
        if (dt < -2000 || dt > 180000) continue;
      } else {
        if (dist < 1 || dist > 3) continue;
        if (isBackfill && totalUnresolvedOpaqueInBatch !== 1) continue;
      }

      // 4) Fail-closed 1:1 동시성 모호성 차단:
      //    [L.rawOrderIdx - 6, O.rawOrderIdx) 또는 L 이전 180초 이내에 다른 미해결 LLM이 있으면 교차 오매칭 방지를 위해 즉시 ABORT
      //    단, 같은 스캔 내 이미 nearestL 시작 이전에 완료(복구)된 순차 선행 턴(usedLlmOrphanIdx < nearestL.rawOrderIdx)은 제외해 단일 스캔 결정론 보장!
      let hasCompetingUnresolvedLlm = false;
      for (const l2 of unresolvedLlms) {
        if (l2.slotId === nearestL.slotId) continue;
        if (usedLlmOrphanIdx.has(l2.slotId) && usedLlmOrphanIdx.get(l2.slotId) < nearestL.rawOrderIdx) {
          continue;
        }
        if (l2.rawOrderIdx >= nearestL.rawOrderIdx - 6 && l2.rawOrderIdx < o.rawOrderIdx) {
          hasCompetingUnresolvedLlm = true;
          break;
        }
        if (
          nearestL.hasRealLogTs &&
          l2.hasRealLogTs &&
          l2.rawOrderIdx < o.rawOrderIdx &&
          l2.rawTs <= nearestL.rawTs &&
          nearestL.rawTs - l2.rawTs <= 180000
        ) {
          hasCompetingUnresolvedLlm = true;
          break;
        }
      }
      if (hasCompetingUnresolvedLlm) continue;

      // L과 다음 미해결 LLM(또는 타임라인 끝) 사이에 L을 타깃으로 경쟁하는 구조 가능 고아가 2건 이상이면 단일 pipeFetchLog 가설 위반 -> ABORT
      let nextUnresolvedLlmOrderIdx = Infinity;
      for (const lUnres of unresolvedLlms) {
        if (lUnres.rawOrderIdx > nearestL.rawOrderIdx && lUnres.rawOrderIdx < nextUnresolvedLlmOrderIdx) {
          nextUnresolvedLlmOrderIdx = lUnres.rawOrderIdx;
        }
      }
      let orphansInGap = 0;
      for (const o2 of eligibleOrphans) {
        if (
          o2.rawOrderIdx > nearestL.rawOrderIdx &&
          o2.rawOrderIdx < nextUnresolvedLlmOrderIdx &&
          o2.rawOrderIdx - nearestL.rawOrderIdx <= 6
        ) {
          orphansInGap++;
        }
      }
      if (orphansInGap >= 2) continue;

      // 5) 멀티모달/절단/스트림/토큰 규모/포맷/모델 정합성 가드
      if (nearestL.hasMultimodal || nearestL.truncatedRawOnly) continue;
      const promptTok = Number(o.usage.promptTokens);
      if (!Number.isFinite(promptTok) || promptTok <= 0) continue;
      if (!nearestL.streamRequested && o.usage.mode === 'measured_sse') continue;
      const estTok = Number(nearestL.estTokens) || 0;
      if (estTok < 500 || promptTok < 500) continue;
      const minBand = Math.max(1, Math.floor(estTok * 0.35) - 250);
      const maxBand = Math.ceil(estTok * 2.8) + 600;
      if (promptTok < minBand || promptTok > maxBand) continue;
      if (!isRescueFormatCompatible(nearestL.format, o.usage.providerType, nearestL.url, nearestL.model)) continue;
      if (!isRescueModelCompatible(nearestL.model, o.usage.responseModel)) continue;

      usedLlmOrphanIdx.set(nearestL.slotId, o.rawOrderIdx);
      matchesBySlotId.set(nearestL.slotId, {
        orphanKey: o.orphanKey,
        usage: o.usage,
        rawOrderIdx: o.rawOrderIdx,
      });
    }

    return matchesBySlotId;
  }

  function ingestFetchLogs(store, logs, chatKey, opts) {
    const diag = store.diagnostics || (store.diagnostics = {});
    if (!(store.rescuedOrphanKeys instanceof Set)) store.rescuedOrphanKeys = new Set();
    if (!(store.rescuedSlotIds instanceof Set)) store.rescuedSlotIds = new Set();
    if (!(store.clearedOrphanKeys instanceof Set)) store.clearedOrphanKeys = new Set();
    if (!Array.isArray(logs) || logs.length === 0) {
      diag.rawLogCount = 0;
      diag.collapsedCount = 0;
      diag.emptyBodySkippedCount = 0;
      diag.pipeFetchLogShiftSuspectCount = 0;
      diag.pipeFetchLogRescuedCount = 0;
      diag.recognizedCount = 0;
      diag.ignoredMediaCount = 0;
      diag.skippedPluginCount = 0;
      diag.unrecognizedCount = 0;
      diag.unrecognizedSamples = [];
      return { added: 0, addedMain: 0, updated: 0 };
    }
    const safeChatKey = String(chatKey || 'default');
    const ignoredModels = opts?.ignoredModels || [];
    const laneOverrides = opts?.laneOverrides || {};
    const collectionMode = parseMonitorScope(opts?.collectionMode);
    const lorebookEntries = opts?.lorebookEntries || null;
    const isBackfill = !store.hasInitialBackfill && store.history.length === 0 && logs.length > 1;
    let added = 0;
    let addedMain = 0;
    let updated = 0;
    let recognizedCount = 0;
    let ignoredMediaCount = 0;
    let skippedPluginCount = 0;
    let unrecognizedCount = 0;
    const unrecognizedSamples = [];

    const collapseStats = { emptyBodySkippedCount: 0, emptyBodyOrphans: [] };
    const collapsed = collapseAdjacentDuplicateLogs(logs, collapseStats);
    const nowMs = Number.isFinite(Number(opts?.nowMs)) ? Number(opts.nowMs) : Date.now();
    const chatDialogueSig =
      opts?.chatDialogueSig && typeof opts.chatDialogueSig === 'object'
        ? opts.chatDialogueSig
        : opts?.chatObj
          ? buildChatObjDialogueFingerprint(opts.chatObj)
          : null;

    // 배치 전체 타임스탬프 분포로 진짜 시계 오차(batchClockSkew) vs 단순 과거 1건 정확 분리!
    let batchMaxRawTs = null;
    for (const item of collapsed) {
      const tsCand = parseLogTimestampMs(item?.log?.timestamp ?? item?.log?.date);
      if (tsCand != null && tsCand > 0 && (batchMaxRawTs == null || tsCand > batchMaxRawTs)) {
        batchMaxRawTs = tsCand;
      }
    }
    let storeHasHealthyClock = Boolean(store._clockHealthy);
    if (!storeHasHealthyClock) {
      for (const h of store.mainHistory || []) {
        if (h?.hasRealLogTs && typeof h.rawTs === 'number' && Math.abs(nowMs - h.rawTs) <= 3600000) {
          storeHasHealthyClock = true;
          break;
        }
      }
    }
    if (batchMaxRawTs != null) {
      const batchHasNewMaxTs = batchMaxRawTs !== store._lastObservedBatchMaxTs;
      if (Math.abs(nowMs - batchMaxRawTs) <= 3600000) {
        storeHasHealthyClock = true;
        store._clockHealthy = true;
        store._clockSkewStreak = 0;
      } else if (batchHasNewMaxTs) {
        // 세션 도중 실제 시스템 시계/타임존 변경 시 신규 타임스탬프가 2연속 드리프트 배치로 관측될 때만 sticky _clockHealthy 만료!
        // (1시간 휴식 후 동일 과거 로그의 유휴 재스캔으로 _clockHealthy가 오염되는 현상 원천 차단)
        store._clockSkewStreak = (Number(store._clockSkewStreak) || 0) + 1;
        if (store._clockSkewStreak >= 2) {
          storeHasHealthyClock = false;
          store._clockHealthy = false;
        }
      }
      store._lastObservedBatchMaxTs = batchMaxRawTs;
    }
    const batchClockSkew = Boolean(
      batchMaxRawTs != null && Math.abs(nowMs - batchMaxRawTs) > 3600000 && !storeHasHealthyClock
    );
    const hintRecMap = opts?.observedModelHintRecMap instanceof Map ? opts.observedModelHintRecMap : null;
    const releaseExistingHint = (entry) => {
      if (!entry) return;
      const rec = (hintRecMap ? hintRecMap.get(entry.chatKey) : null) || opts?.observedModelHintRec || null;
      releaseConsumedHintForSlot(rec, entry.slotId, entry);
    };

    // 백필(새로고침 직후 다건 일괄 스캔)에서 현재 방 chatObj와 처음 일치하는 로그의 위치·시각을 사전 확인 -> 타 방 혼합 백필 시 과거 방 메인 로그의 pluginLanes 오염 0%!
    let hasChatObjMatchedInBatch = false;
    let firstMatchedChatObjIdx = -1;
    let firstMatchedChatObjTs = null;
    if (isBackfill && chatDialogueSig && chatDialogueSig.usableCount >= 2) {
      for (let preIdx = 0; preIdx < collapsed.length; preIdx++) {
        const { fp, log } = collapsed[preIdx];
        let ce = store.fastParseCache.get(fp);
        if (!ce) {
          const resPre = classifyFetchLogEntry(log.body, log.url, ignoredModels, laneOverrides);
          if (resPre.kind === 'ignored_media') {
            ce = { kind: 'ignored_media', mediaType: resPre.mediaType };
            setLru(store.fastParseCache, fp, ce, MAX_FAST_CACHE);
          } else if (resPre.kind === 'llm') {
            ce = { kind: 'llm', req: resPre.req };
            setLru(store.fastParseCache, fp, ce, MAX_FAST_CACHE);
          } else {
            ce = { kind: 'unrecognized' };
          }
        }
        if (ce.kind === 'llm' && ce.req) {
          const mPre = matchFetchReqAgainstChatObjSig(ce.req, chatDialogueSig);
          if (mPre.status === 'matched') {
            hasChatObjMatchedInBatch = true;
            firstMatchedChatObjIdx = preIdx;
            const tsPre = parseLogTimestampMs(log.timestamp ?? log.date);
            firstMatchedChatObjTs = tsPre != null && tsPre > 0 ? tsPre : null;
            break;
          }
        }
      }
    }

    const seenOrdinal = {};
    const existingBySlotId = new Map();
    for (const h of store.mainHistory || []) {
      if (h.slotId) existingBySlotId.set(h.slotId, { entry: h, container: 'main', lane: null });
    }
    if (store.pluginLanes instanceof Map) {
      for (const lane of store.pluginLanes.values()) {
        for (const h of lane.history || []) {
          if (h.slotId) existingBySlotId.set(h.slotId, { entry: h, container: 'plugin', lane });
        }
      }
    }
    for (const h of store.ignoredAuxHistory || []) {
      if (h.slotId) existingBySlotId.set(h.slotId, { entry: h, container: 'ignored_aux', lane: null });
    }

    // Pass 1: 전체 슬롯 타임라인 구축 + 공식 RisuAI Tauri pipeFetchLog 밀림 고아 응답 1:1 안전 회수 매칭
    const rescueTimeline = [];
    const batchSuspectOrphans = [];
    for (const eo of collapseStats.emptyBodyOrphans || []) {
      const eoTs = parseLogTimestampMs(eo.raw?.timestamp ?? eo.raw?.date);
      const eoHasRealTs = eoTs != null && eoTs > 0;
      const orphanKey = makeOrphanResponseKey(eo.raw?.url, '', eo.raw?.response, eoTs);
      if (store.clearedOrphanKeys.has(orphanKey)) continue;
      batchSuspectOrphans.push(orphanKey);
      const eoUsage = parseResponseUsage(eo.raw?.response);
      rescueTimeline.push({
        role: 'orphan_candidate',
        rawOrderIdx: eo.rawOrderIdx,
        rawTs: eoHasRealTs ? eoTs : null,
        hasRealLogTs: eoHasRealTs,
        orphanKey,
        rescuable: isRescuableOrphanLlmResponse(eo.raw?.response, null),
        usage: eoUsage,
      });
    }

    const preSeenOrdinal = {};
    for (let preIdx = 0; preIdx < collapsed.length; preIdx++) {
      const { fp, log, rawOrderIdx } = collapsed[preIdx];
      const ord = (preSeenOrdinal[fp] = (preSeenOrdinal[fp] || 0) + 1);
      if ((store.clearWatermarkCounts[fp] || 0) >= ord) continue;
      const slotId = `${fp}#${ord}`;
      const existingRef = existingBySlotId.get(slotId);
      const logTs = parseLogTimestampMs(log.timestamp ?? log.date);
      const logHasRealTs = logTs != null && logTs > 0;

      if (existingRef) {
        const ex = existingRef.entry;
        const directU = ex.usage?.found || ex.isError ? ex.usage : parseResponseUsage(log.response);
        const isDirectHttpErr = typeof log.status === 'number' && log.status >= 400;
        const isResolved = Boolean(ex.usage?.found || ex.isError || directU?.found || directU?.mode === 'api_error' || isDirectHttpErr);
        const curMode = directU?.mode || ex.usage?.mode || 'empty';
        rescueTimeline.push({
          role: 'llm',
          slotId,
          rawOrderIdx,
          rawTs: ex.hasRealLogTs ? ex.rawTs : logHasRealTs ? logTs : null,
          hasRealLogTs: Boolean(ex.hasRealLogTs || logHasRealTs),
          isResolved,
          isUnresolvedOpaque: !isResolved && (curMode === 'stream_opaque' || curMode === 'empty' || curMode === 'unparsed'),
          estTokens: ex.estTokens || 0,
          hasMultimodal: Boolean(ex.hasMultimodal),
          truncatedRawOnly: Boolean(ex.truncatedRawOnly),
          format: ex.format,
          model: ex.model,
          streamRequested: Boolean(ex.streamRequested),
          url: log.url,
        });
        continue;
      }
      if (store.seenSlotIds instanceof Set && store.seenSlotIds.has(slotId)) {
        rescueTimeline.push({
          role: 'llm',
          slotId,
          rawOrderIdx,
          rawTs: logHasRealTs ? logTs : null,
          hasRealLogTs: logHasRealTs,
          isResolved: true,
          isUnresolvedOpaque: false,
          estTokens: 0,
          hasMultimodal: false,
          truncatedRawOnly: false,
          format: 'unknown',
          model: 'unknown',
          streamRequested: false,
          url: log.url,
        });
        continue;
      }

      let cePre = store.fastParseCache.get(fp);
      if (!cePre) {
        const resPre = classifyFetchLogEntry(log.body, log.url, ignoredModels, laneOverrides);
        if (resPre.kind === 'ignored_media') {
          cePre = { kind: 'ignored_media', mediaType: resPre.mediaType };
          setLru(store.fastParseCache, fp, cePre, MAX_FAST_CACHE);
        } else if (resPre.kind === 'llm') {
          cePre = { kind: 'llm', req: resPre.req };
          setLru(store.fastParseCache, fp, cePre, MAX_FAST_CACHE);
        } else {
          cePre = { kind: 'unrecognized' };
        }
      }

      if (cePre.kind === 'llm' && cePre.req) {
        const directU = parseResponseUsage(log.response);
        const isDirectHttpErr = typeof log.status === 'number' && log.status >= 400;
        const isResolved = Boolean(directU.found || directU.mode === 'api_error' || isDirectHttpErr);
        const isTrunc = Boolean(cePre.req.truncatedRawOnly);
        const hasMm =
          isTrunc ||
          cePre.req.segments.some((s) => s.role === 'explicit_cache' || /\[(?:inlineData|image_url|image|document):/.test(s.text));
        rescueTimeline.push({
          role: 'llm',
          slotId,
          rawOrderIdx,
          rawTs: logHasRealTs ? logTs : null,
          hasRealLogTs: logHasRealTs,
          isResolved,
          isUnresolvedOpaque:
            !isResolved && (directU.mode === 'stream_opaque' || directU.mode === 'empty' || directU.mode === 'unparsed'),
          estTokens: cePre.req.estTokens || 0,
          hasMultimodal: hasMm,
          truncatedRawOnly: isTrunc,
          format: cePre.req.format,
          model: cePre.req.model,
          streamRequested: Boolean(cePre.req.streamRequested),
          url: log.url,
        });
      } else {
        const mt = cePre.kind === 'ignored_media' ? cePre.mediaType || 'other' : null;
        if (isNonLlmSlotUsageShiftSuspect(log.response, mt)) {
          const orphanKey = makeOrphanResponseKey(log.url, log.body, log.response, logTs);
          if (!store.clearedOrphanKeys.has(orphanKey)) {
            batchSuspectOrphans.push(orphanKey);
            rescueTimeline.push({
              role: 'orphan_candidate',
              rawOrderIdx,
              rawTs: logHasRealTs ? logTs : null,
              hasRealLogTs: logHasRealTs,
              orphanKey,
              rescuable: isRescuableOrphanLlmResponse(log.response, mt),
              usage: parseResponseUsage(log.response),
            });
          }
        }
      }
    }

    const rescueMatchesBySlotId = matchPipeFetchLogOrphans(rescueTimeline, {
      rescuedOrphanKeys: store.rescuedOrphanKeys,
      clearedOrphanKeys: store.clearedOrphanKeys,
      isBackfill,
      rawLogCount: logs.length,
    });

    let needsHistoryRebuild = false;

    for (let itemIdx = 0; itemIdx < collapsed.length; itemIdx++) {
      const { fp, log } = collapsed[itemIdx];
      const ord = (seenOrdinal[fp] = (seenOrdinal[fp] || 0) + 1);
      // Clear 워터마크 이하의 과거 로그는 영구 스킵 (초기화 후 부활 차단)
      if ((store.clearWatermarkCounts[fp] || 0) >= ord) continue;

      const slotId = `${fp}#${ord}`;
      const existingRef = existingBySlotId.get(slotId);
      if (existingRef) {
        const existing = existingRef.entry;
        recognizedCount++;
        // 이미 usage.found === true 또는 에러로 종결된 엔트리는 JSON/SSE 재파싱 0ms 스킵!
        if (existing.usage?.found || existing.isError) continue;
        let usage = parseResponseUsage(log.response);
        let rescuedHitForExisting = null;
        if (
          !usage.found &&
          usage.mode !== 'api_error' &&
          !(typeof log.status === 'number' && log.status >= 400) &&
          rescueMatchesBySlotId.has(slotId)
        ) {
          rescuedHitForExisting = rescueMatchesBySlotId.get(slotId);
          usage = rescuedHitForExisting.usage;
        }
        const prevIsLikelyMain = existing.isLikelyMain;
        const prevLaneKind = existing.laneKind;
        let changed = false;

        if (log.status != null && existing.status !== log.status) {
          existing.status = log.status;
          changed = true;
        }
        const shouldUpgradeExistingModel =
          Boolean(usage.responseModel) &&
          (!existing.model ||
            existing.model === 'unknown' ||
            (classifyModelFamilyForAssist(existing.model, existing.format).confidence === 'unknown' &&
              classifyModelFamilyForAssist(usage.responseModel, existing.format).confidence !== 'unknown'));
        if (shouldUpgradeExistingModel) {
          const prevExistingModel = existing.model;
          existing.model = usage.responseModel;
          const overrideRole = getLaneOverrideRole(laneOverrides, existing.templateKey);
          const isIgn = !overrideRole && ignoredModels.includes(existing.model);
          if (isIgn) {
            existing.isIgnoredByUser = true;
            existing.isLikelyMain = false;
            existing.laneKind = 'ignored_aux';
            existing.auxReason = 'ignored_model';
          } else if (
            existingRef.lane &&
            (!existingRef.lane.model ||
              existingRef.lane.model === 'unknown' ||
              existingRef.lane.model === prevExistingModel)
          ) {
            existingRef.lane.model = existing.model;
          }
          changed = true;
        }
        if (shouldUpgradeToAnthropicFormat(existing.format, log.url, existing.model, usage.providerType)) {
          existing.format = 'anthropic';
          if (existingRef.lane && existing.laneKind === 'plugin') existingRef.lane.format = 'anthropic';
          changed = true;
        }

        const isHttpErrorNow = typeof existing.status === 'number' && existing.status >= 400;
        const isApiErrorNow = usage.mode === 'api_error';
        const isErrorNow = isHttpErrorNow || isApiErrorNow;

        // 컨테이너 이관은 에러 분기보다 먼저 실행해 지연 ignoredModels + 에러 동시 도착 시 고착 방지
        if (existingRef.container === 'main' && prevIsLikelyMain && !existing.isLikelyMain) {
          releaseExistingHint(existing);
          if (!isErrorNow) {
            existing.diff = makeNonComparableDiff(
              existing.totalChars,
              'aux_call',
              '사용자가 보조 모델로 지정한 요청 (메인 스트릭 제외)'
            );
          }
          rollbackCommittedLane(store, existing.chatKey, existing.slotId, existing._displacedLane);
          delete existing._displacedLane;
          const idxM = store.mainHistory.indexOf(existing);
          if (idxM >= 0) store.mainHistory.splice(idxM, 1);
          existing.laneId = 'ignored_aux';
          existing.laneLabel = '무시된 보조 모델';
          existing.auxReason = 'ignored_model';
          existing.pluginDiag = null;
          existing.geminiDeadzoneDiag = null;
          store.ignoredAuxHistory.unshift(existing);
          store.ignoredAuxHistory.sort((a, b) => (b._seq || 0) - (a._seq || 0));
          if (store.ignoredAuxHistory.length > MAX_IGNORED_AUX_HISTORY) {
            store.ignoredAuxHistory.length = MAX_IGNORED_AUX_HISTORY;
          }
          existingRef.container = 'ignored_aux';
          existingRef.lane = null;
          needsHistoryRebuild = true;
          changed = true;
        } else if (existingRef.container === 'plugin' && prevLaneKind === 'plugin' && existing.laneKind === 'ignored_aux') {
          // 지연 모델 확정 시 pluginLanes -> ignoredAuxHistory 완전 이관 + baselineByChat 롤백 + 빈 레인 삭제
          const ln = existingRef.lane;
          if (ln) {
            const curB = ln.baselineByChat.get(existing.chatKey);
            if (curB && curB.slotId === existing.slotId) {
              if (existing._displacedPluginBaseline) {
                setLru(ln.baselineByChat, existing.chatKey, existing._displacedPluginBaseline, MAX_PLUGIN_CHATS_LRU);
              } else {
                ln.baselineByChat.delete(existing.chatKey);
              }
            }
            const idxP = ln.history.indexOf(existing);
            if (idxP >= 0) ln.history.splice(idxP, 1);
            if (ln.history.length === 0) store.pluginLanes.delete(ln.laneId);
          }
          delete existing._displacedPluginBaseline;
          existing.laneId = 'ignored_aux';
          existing.laneLabel = '무시된 보조 모델';
          existing.auxReason = 'ignored_model';
          existing.pluginDiag = null;
          if (!isErrorNow) {
            existing.diff = makeNonComparableDiff(
              existing.totalChars,
              'aux_call',
              '사용자가 보조 모델로 지정한 요청 (메인 스트릭 제외)'
            );
          }
          store.ignoredAuxHistory.unshift(existing);
          store.ignoredAuxHistory.sort((a, b) => (b._seq || 0) - (a._seq || 0));
          if (store.ignoredAuxHistory.length > MAX_IGNORED_AUX_HISTORY) {
            store.ignoredAuxHistory.length = MAX_IGNORED_AUX_HISTORY;
          }
          existingRef.container = 'ignored_aux';
          existingRef.lane = null;
          needsHistoryRebuild = true;
          changed = true;
        }

        if (isErrorNow) {
          existing.isError = true;
          existing.geminiDeadzoneDiag = null;
          if (usage.mode === 'api_error' || usage.found) existing.usage = usage;
          existing.diff = makeNonComparableDiff(
            existing.totalChars,
            'api_error',
            `API 오류 (HTTP ${existing.status ?? '?'}${usage.errorMessage ? ` · ${usage.errorMessage}` : ''}) — 캐시 통계에서 제외됨`,
            existing.diff?.segmentMap || []
          );
          if (existingRef.container === 'main') {
            releaseExistingHint(existing);
            rollbackCommittedLane(store, existing.chatKey, existing.slotId, existing._displacedLane);
            delete existing._displacedLane;
          } else if (existingRef.container === 'plugin' && existingRef.lane) {
            const bMap = existingRef.lane.baselineByChat;
            const curB = bMap.get(existing.chatKey);
            if (curB && curB.slotId === existing.slotId) {
              if (existing._displacedPluginBaseline) {
                setLru(bMap, existing.chatKey, existing._displacedPluginBaseline, MAX_PLUGIN_CHATS_LRU);
              } else {
                bMap.delete(existing.chatKey);
              }
            }
            delete existing._displacedPluginBaseline;
          }
          updated++;
          continue;
        }

        if (usage.found) {
          existing.usage = usage;
          if (rescuedHitForExisting) {
            existing.usageRescued = true;
            addBoundedSet(store.rescuedOrphanKeys, rescuedHitForExisting.orphanKey, MAX_SEEN_SLOT_IDS);
            addBoundedSet(store.rescuedSlotIds, slotId, MAX_SEEN_SLOT_IDS);
          }
          existing.usageSuspicious = checkUsageSuspicious(usage, existing.estTokens, existing.hasMultimodal);
          delete existing._displacedPluginBaseline;
          applyBelowMinCacheTokenDiag(existing);
          if (existingRef.container === 'main') {
            if (existing.prevPromptTokens == null && existing._displacedLane?.slotId) {
              const prevEntry = (store.mainHistory || []).find((h) => h && h.slotId === existing._displacedLane.slotId);
              if (prevEntry?.usage?.found && Number.isFinite(Number(prevEntry.usage.promptTokens))) {
                existing.prevPromptTokens = Number(prevEntry.usage.promptTokens);
              }
            }
            existing.geminiDeadzoneDiag = computeGemini4DeadzoneDiag(existing, existing.prevPromptTokens);
          }
          changed = true;
        } else if (
          (existing.usage?.mode === 'empty' || existing.usage?.mode === 'unparsed' || existing.usage?.mode === 'stream_opaque') &&
          (usage.mode === 'stream_opaque' || usage.mode === 'sse_no_usage' || usage.mode === 'api_error') &&
          usage.mode !== existing.usage?.mode
        ) {
          existing.usage = usage;
          changed = true;
        }
        if (changed) updated++;
        continue;
      } else if (store.seenSlotIds instanceof Set && store.seenSlotIds.has(slotId)) {
        // LRU 축출된 레인/버퍼의 과거 슬롯이 20-로그 윈도우에 남아 있어도 재수집·재축출 스래싱 차단
        recognizedCount++;
        continue;
      }

      // 빠른 요청 파싱 캐시 조회 (ignored_media 센티넬 포함 캐싱)
      let cachedEntry = store.fastParseCache.get(fp);
      if (!cachedEntry) {
        const res = classifyFetchLogEntry(log.body, log.url, ignoredModels, laneOverrides);
        if (res.kind === 'ignored_media') {
          cachedEntry = { kind: 'ignored_media', mediaType: res.mediaType };
          setLru(store.fastParseCache, fp, cachedEntry, MAX_FAST_CACHE);
        } else if (res.kind === 'llm') {
          cachedEntry = { kind: 'llm', req: res.req };
          setLru(store.fastParseCache, fp, cachedEntry, MAX_FAST_CACHE);
        } else {
          cachedEntry = { kind: 'unrecognized' };
        }
      }

      if (cachedEntry.kind === 'ignored_media') {
        ignoredMediaCount++;
        continue;
      }
      if (cachedEntry.kind !== 'llm' || !cachedEntry.req) {
        unrecognizedCount++;
        if (unrecognizedSamples.length < 3) {
          unrecognizedSamples.push(summarizeUnrecognizedLog(log));
        }
        continue;
      }

      let req = {
        ...cachedEntry.req,
        ...resolveLaneClassification(cachedEntry.req, ignoredModels, laneOverrides),
      };
      recognizedCount++;

      let usage = parseResponseUsage(log.response);
      let rescuedHitForNew = null;
      if (
        !usage.found &&
        usage.mode !== 'api_error' &&
        !(typeof log.status === 'number' && log.status >= 400) &&
        rescueMatchesBySlotId.has(slotId)
      ) {
        rescuedHitForNew = rescueMatchesBySlotId.get(slotId);
        usage = rescuedHitForNew.usage;
      }
      const usageRescued = Boolean(rescuedHitForNew && usage.found);
      const shouldUpgradeReqModel =
        Boolean(usage.responseModel) &&
        (!req.model ||
          req.model === 'unknown' ||
          (classifyModelFamilyForAssist(req.model, req.format).confidence === 'unknown' &&
            classifyModelFamilyForAssist(usage.responseModel, req.format).confidence !== 'unknown'));
      if (shouldUpgradeReqModel) {
        const withModel = { ...req, model: usage.responseModel };
        req = {
          ...withModel,
          ...resolveLaneClassification(withModel, ignoredModels, laneOverrides),
        };
      }
      if (shouldUpgradeToAnthropicFormat(req.format, log.url, req.model, usage.providerType)) {
        req = { ...req, format: 'anthropic' };
      }

      const isHttpError = typeof log.status === 'number' && log.status >= 400;
      const isError = isHttpError || usage.mode === 'api_error';
      const isReroll = ord > 1;
      const isTruncatedRawOnly = Boolean(req.truncatedRawOnly);
      const hasMultimodal =
        isTruncatedRawOnly ||
        req.segments.some((s) => s.role === 'explicit_cache' || /\[(?:inlineData|image_url|image|document):/.test(s.text));
      const usageSuspicious = checkUsageSuspicious(usage, req.estTokens, hasMultimodal);

      const rawTs = parseLogTimestampMs(log.timestamp ?? log.date);
      const hasRealLogTs = rawTs != null && rawTs > 0;
      const entryTs = hasRealLogTs ? rawTs : isBackfill ? null : Date.now();

      // Main 후보일 경우 기존 메인 레인 매칭 + 화이트리스트 2중 판별 + Tier 5 격리 판별 (에러 요청도 보조 플러그인 여부는 정확히 분리!)
      let prevMain = null;
      let matchedLaneIdx = -1;
      let laneSig = null;
      let emitMatch = { status: 'unknown', matchedBuckets: 0, lastUserMatched: false, sysMatched: false, charsInBand: false };
      let chatMatch = { status: 'unknown', matchedCount: 0, usableCount: chatDialogueSig?.usableCount || 0 };
      const anyValidHintRec =
        opts?.observedModelHintRec &&
        typeof opts.observedModelHintRec === 'object' &&
        Number.isFinite(Number(opts.observedModelHintRec.ts))
          ? opts.observedModelHintRec
          : null;
      const activeUnconsumedHintRec =
        anyValidHintRec && !anyValidHintRec.consumedSlotId ? anyValidHintRec : null;
      const hintRecTs = activeUnconsumedHintRec ? Number(activeUnconsumedHintRec.ts) : null;
      const hintTsWithinWindow = Boolean(
        activeUnconsumedHintRec &&
          (hasRealLogTs
            ? !batchClockSkew
              ? rawTs >= hintRecTs - 5000 && rawTs <= hintRecTs + 600000
              : batchMaxRawTs != null && batchMaxRawTs - rawTs <= 600000 && nowMs - hintRecTs <= 600000
            : nowMs - hintRecTs <= 600000)
      );

      if (req.laneKind === 'main') {
        if (!isTruncatedRawOnly) {
          const probeLaneSig = buildLaneSignature(req);
          probeLaneSig.slotId = slotId;
          const lanes = store.lastMainByChat.get(safeChatKey);
          if (Array.isArray(lanes) && lanes.length > 0) {
            matchedLaneIdx = findMatchingMainLane(lanes, probeLaneSig);
            if (!isError && matchedLaneIdx >= 0) prevMain = lanes[matchedLaneIdx];
          }
          if (!isError) {
            laneSig = probeLaneSig;
          }

          // 화이트리스트 1차 (보정 ON): beforeRequest(type='model')가 내보낸 finalMessages 경량 지문 대조
          if (activeUnconsumedHintRec?.emitSig && hintTsWithinWindow) {
            emitMatch = matchFetchReqAgainstBeforeRequestSig(req, activeUnconsumedHintRec.emitSig);
          }
          // 화이트리스트 2차 (보정 ON/OFF 공통): 무권한 chatObj.message의 최근 실제 대사 조각 교차 대조
          if (chatDialogueSig && chatDialogueSig.usableCount >= 2) {
            chatMatch = matchFetchReqAgainstChatObjSig(req, chatDialogueSig);
          }
        }
        const lanes = store.lastMainByChat.get(safeChatKey);

        const isBeforeReqWhitelisted = emitMatch.status === 'matched';
        const isLiveBeforeReqWindow = Boolean(
          activeUnconsumedHintRec &&
            (hasRealLogTs
              ? !batchClockSkew && rawTs >= hintRecTs - 5000 && rawTs <= hintRecTs + 600000
              : nowMs - hintRecTs <= 600000)
        );
        // 보정 ON에서 직전 메인 턴이 consumedSlotId를 정상 소비한 직후(5분 내) beforeRequest를 타지 않고 끼어든 미등록 OOC 보조 요청도 1차 지문 불일치로 격리!
        let isPostConsumeBeforeReqRejected = false;
        if (
          !isTruncatedRawOnly &&
          !activeUnconsumedHintRec &&
          anyValidHintRec &&
          anyValidHintRec.consumedSlotId &&
          anyValidHintRec.consumedSlotId !== slotId &&
          anyValidHintRec.emitSig &&
          Boolean(opts?.assistReplacerActive) &&
          !isBackfill &&
          matchedLaneIdx === -1 &&
          chatMatch.status !== 'matched' &&
          !batchClockSkew
        ) {
          const consumedRecTs = Number(anyValidHintRec.ts);
          const postConsumeWindow = hasRealLogTs
            ? rawTs >= consumedRecTs - 5000 && rawTs <= consumedRecTs + 300000
            : nowMs - consumedRecTs <= 300000;
          if (postConsumeWindow && matchFetchReqAgainstBeforeRequestSig(req, anyValidHintRec.emitSig).status === 'mismatch') {
            isPostConsumeBeforeReqRejected = true;
          }
        }
        // batchClockSkew(과거 1건 가능)에서는 consumedSlotId 소비만 차단하고, 실시간 시간창 내 불일치일 때만 플러그인 강등!
        const isBeforeReqRejected =
          !isTruncatedRawOnly && ((emitMatch.status === 'mismatch' && isLiveBeforeReqWindow) || isPostConsumeBeforeReqRejected);
        // 2차 화이트리스트 통과(Squash·프리셋 전면 교체·진짜 메인 모델 전환 오탐 0% 보호!)
        // 단, 보정 ON 1차 지문이 명백히 불일치(mismatch)하고 1개 대사만 우연히 인용된 단발 보조 요청은 1차 거절을 우선!
        const isChatObjWhitelisted =
          chatMatch.status === 'matched' && !(isBeforeReqRejected && matchedLaneIdx === -1 && chatMatch.matchedCount <= 1);
        // 혼합 채팅방 백필 보호: 현재 방 첫 매칭 로그(firstMatchedChatObjIdx) 이전에 찍힌 타 방 멀티턴 과거 로그는 pluginLanes로 강등하지 않음!
        const isPriorForeignRoomBackfill = Boolean(
          isBackfill &&
            hasChatObjMatchedInBatch &&
            firstMatchedChatObjIdx >= 0 &&
            itemIdx < firstMatchedChatObjIdx &&
            ((req.assistantTurns || 0) >= 1 ||
              (hasRealLogTs && firstMatchedChatObjTs != null && firstMatchedChatObjTs - rawTs > 30000))
        );
        const isChatObjRejected =
          !isTruncatedRawOnly &&
          chatMatch.status === 'mismatch' &&
          (!isBackfill || (hasChatObjMatchedInBatch && !isPriorForeignRoomBackfill));
        const isWhitelistedMain = isBeforeReqWhitelisted || isChatObjWhitelisted;

        // Tier 5A-Exact (최우선 플러그인 귀속): 이미 플러그인 레인으로 식별된 정확한 normInstFullHash는
        // 최근 RP 대화를 일부 인용하더라도 2차 chatObj 화이트리스트에 가로채이지 않도록 선행 평가!
        // (단, 수동 overrideRole·방금 beforeRequest 1차 지문 일치 요청·타 방 chat_context_mismatch 오등록 익명 레인·구조적 절단 요청 대비 현재 방 메인 보호)
        if (
          !isTruncatedRawOnly &&
          !isBeforeReqWhitelisted &&
          matchedLaneIdx === -1 &&
          !req.overrideRole &&
          !req.hasPrevResp &&
          store.pluginLanes instanceof Map &&
          store.pluginLanes.size > 0 &&
          req.pluginSig?.normInstFullHash
        ) {
          let exactPluginNormMatch = false;
          for (const ln of store.pluginLanes.values()) {
            if (!formatsCompatible(ln.format, req.format)) continue;
            const pBase = ln?.baselineByChat?.get(safeChatKey);
            const isCrossChatOnlyContextMismatch =
              !pBase &&
              ln.familySlug === 'aux' &&
              Array.isArray(ln.history) &&
              ln.history.length > 0 &&
              ln.history.every((h) => h && h.auxReason === 'chat_context_mismatch');
            if (isCrossChatOnlyContextMismatch && isChatObjWhitelisted) continue;
            if (ln.normInstFullHash && ln.normInstFullHash === req.pluginSig.normInstFullHash && (pBase || ln.hasDiscriminator)) {
              exactPluginNormMatch = true;
              break;
            }
          }
          if (exactPluginNormMatch) {
            req = {
              ...req,
              laneKind: 'plugin',
              isLikelyMain: false,
              isAutoAux: true,
              auxReason: 'plugin_lane_continuation',
            };
            laneSig = null;
          }
        }

        // Tier 5A: 기존 플러그인 레인의 멀티턴 후속 턴 자동 귀속 (예: AC2 평론가 2->4->6 세그먼트 연속 호출)
        if (
          !isTruncatedRawOnly &&
          req.laneKind === 'main' &&
          !isWhitelistedMain &&
          matchedLaneIdx === -1 &&
          !req.overrideRole &&
          !req.hasPrevResp &&
          store.pluginLanes instanceof Map &&
          store.pluginLanes.size > 0
        ) {
          let matchedExistingPlugin = false;
          for (const ln of store.pluginLanes.values()) {
            if (!formatsCompatible(ln.format, req.format)) continue;
            const pBase = ln?.baselineByChat?.get(safeChatKey);
            const seg0Text = String(pBase?.segments?.[0]?.text || '');
            const reqSeg0Text = String(req.segments?.[0]?.text || '');
            const seg1Text = String(pBase?.segments?.[1]?.text || '');
            const reqSeg1Text = String(req.segments?.[1]?.text || '');
            const segPrefixMatch = Boolean(
              pBase &&
                Array.isArray(pBase.segments) &&
                pBase.segments.length > 0 &&
                seg0Text.length >= 40 &&
                reqSeg0Text.length >= 40 &&
                seg0Text.slice(0, 240) === reqSeg0Text.slice(0, 240) &&
                (pBase.segments.length < 2 ||
                  (seg1Text.length >= 16 && reqSeg1Text.length >= 16 && seg1Text.slice(0, 240) === reqSeg1Text.slice(0, 240)))
            );
            if (segPrefixMatch) {
              matchedExistingPlugin = true;
              break;
            }
          }
          if (matchedExistingPlugin) {
            req = {
              ...req,
              laneKind: 'plugin',
              isLikelyMain: false,
              isAutoAux: true,
              auxReason: 'plugin_lane_continuation',
            };
            laneSig = null;
          }
        }

        // Tier 5W: 화이트리스트 2중 불일치 격리 (미등록 멀티턴 OOC 보조 챗·백그라운드 에이전트 이름 몰라도 자동 분리!)
        if (!isTruncatedRawOnly && req.laneKind === 'main' && !isWhitelistedMain && matchedLaneIdx === -1 && !req.overrideRole && !req.hasPrevResp) {
          let whitelistRejectReason = '';
          if (isBeforeReqRejected) {
            whitelistRejectReason = 'before_request_mismatch';
          } else if (isChatObjRejected) {
            whitelistRejectReason = 'chat_context_mismatch';
          }
          if (whitelistRejectReason) {
            req = {
              ...req,
              laneKind: 'plugin',
              isLikelyMain: false,
              isAutoAux: true,
              auxReason: whitelistRejectReason,
            };
            laneSig = null;
          }
        }

        // Tier 5B: 활성 멀티턴 Main 직후 0-overlap 백그라운드 플러그인/보조 모델 호출 격리 (chatObj 미확보 환경 폴백 포함)
        if (!isTruncatedRawOnly && req.laneKind === 'main' && !isWhitelistedMain && matchedLaneIdx === -1 && !req.overrideRole && !req.hasPrevResp) {
          const hasActiveMultiTurnMain =
            Array.isArray(lanes) && lanes.some((ln) => (ln.assistantTurns || 0) >= 1 || (ln.segmentCount || 0) >= 4);
          const latestMainEntry = (store.mainHistory || []).find((h) => !h.isError && h.chatKey === safeChatKey);
          if (
            hasActiveMultiTurnMain &&
            hasRealLogTs &&
            latestMainEntry &&
            latestMainEntry.hasRealLogTs &&
            rawTs >= latestMainEntry.rawTs
          ) {
            const deltaMs = rawTs - latestMainEntry.rawTs;
            const matchesUnconsumedBeforeReq = Boolean(
              activeUnconsumedHintRec &&
                hintTsWithinWindow &&
                (!activeUnconsumedHintRec.emitSig || emitMatch.status !== 'mismatch')
            );
            const isDifferentModel = Boolean(
              req.model &&
                req.model !== 'unknown' &&
                latestMainEntry.model &&
                latestMainEntry.model !== 'unknown' &&
                req.model.toLowerCase() !== latestMainEntry.model.toLowerCase()
            );
            const isZeroAssistant = (req.assistantTurns || 0) === 0;
            // 보정 OFF + 짧은 채팅방(chatMatch === 'unknown')에서 진짜 메인 멀티턴 모델 전환 오탐 방지:
            // 보조 모델 강등은 보정 ON(!matchesUnconsumedBeforeReq 증거) 또는 chatObj 불일치 또는 단발(assistantTurns===0)일 때만 발동!
            const hasPositiveAuxEvidence =
              Boolean(opts?.assistReplacerActive) || chatMatch.status === 'mismatch' || isZeroAssistant;
            let tier5Reason = '';
            if (isZeroAssistant && deltaMs <= 15000) {
              tier5Reason = 'post_main_oneshot';
            } else if (deltaMs <= 300000 && isDifferentModel && !matchesUnconsumedBeforeReq && hasPositiveAuxEvidence) {
              tier5Reason = 'post_main_aux_model';
            } else if (isZeroAssistant && deltaMs <= 300000 && Boolean(opts?.assistReplacerActive) && !matchesUnconsumedBeforeReq) {
              tier5Reason = 'post_main_oneshot';
            }
            if (tier5Reason) {
              req = {
                ...req,
                laneKind: 'plugin',
                isLikelyMain: false,
                isAutoAux: true,
                auxReason: tier5Reason,
              };
              laneSig = null;
            }
          }
        }
      }

      // main_only 모드: 플러그인 레인 추적 건너뛰기 (카운트만 집계)
      if (collectionMode === 'main_only' && req.laneKind === 'plugin') {
        skippedPluginCount++;
        continue;
      }

      let diff = null;
      let rawMetaDiag = null;
      let pluginLaneObj = null;
      let burstGroupId = null;
      let displacedPluginBaseline = null;

      if (isError) {
        if (req.laneKind === 'plugin') {
          const matchRes = matchOrCreatePluginLane(store, req, req.pluginSig, {
            safeChatKey,
            rawTs,
            hasRealLogTs,
            model: req.model,
            format: req.format,
            skipBurstScan: true,
          });
          pluginLaneObj = matchRes.lane;
        }
        diff = makeNonComparableDiff(
          req.totalChars,
          'api_error',
          `API 오류 (HTTP ${log.status ?? '?'}${usage.errorMessage ? ` · ${usage.errorMessage}` : ''}) — 캐시 통계에서 제외됨`,
          buildSegmentMapSummary(req.segments, -1, req.laneKind === 'plugin')
        );
      } else if (isTruncatedRawOnly) {
        if (req.laneKind === 'plugin') {
          const matchRes = matchOrCreatePluginLane(store, req, req.pluginSig, {
            safeChatKey,
            rawTs,
            hasRealLogTs,
            model: req.model,
            format: req.format,
            skipBurstScan: true,
          });
          pluginLaneObj = matchRes.lane;
        }
        diff = makeNonComparableDiff(
          req.totalChars,
          'truncated_log_measured_only',
          'PocketRisu 2MB 로그 절단 (실측 전용 · Diff 비교 생략)'
        );
      } else if (req.laneKind === 'main') {
        diff = computePrefixDiff(prevMain ? prevMain.segments : null, req.segments, {
          format: req.format,
          lastBpIdx: req.lastBpIdx,
          lorebookEntries,
          laneKind: 'main',
          customLtmRules: opts?.customLtmRules || null,
        });
        rawMetaDiag = compareRawMeta(prevMain ? prevMain.rawMeta : null, req.rawMeta);
      } else if (req.laneKind === 'plugin') {
        const matchRes = matchOrCreatePluginLane(store, req, req.pluginSig, {
          safeChatKey,
          rawTs,
          hasRealLogTs,
          model: req.model,
          format: req.format,
        });
        pluginLaneObj = matchRes.lane;
        burstGroupId = matchRes.burstGroupId;
        const prevBase = pluginLaneObj.baselineByChat.get(safeChatKey) || null;
        displacedPluginBaseline = prevBase;
        diff = computePrefixDiff(prevBase ? prevBase.segments : null, req.segments, {
          format: req.format,
          lastBpIdx: req.lastBpIdx,
          lorebookEntries: null,
          laneKind: 'plugin',
        });
      } else {
        // ignored_aux (Tier 1: legacy config.ignoredModels)
        diff = makeNonComparableDiff(req.totalChars, 'aux_call', '사용자가 보조 모델로 지정한 요청 (메인 스트릭 제외)');
      }

      let resolvedObservedModelHint = '';
      if (!isError && !isBackfill && req.laneKind === 'main') {
        const hintRec = opts?.observedModelHintRec;
        if (hintRec && typeof hintRec === 'object' && !hintRec.consumedSlotId && Number.isFinite(Number(hintRec.ts))) {
          const recTs = Number(hintRec.ts);
          const hasEmitSig = Boolean(hintRec.emitSig && typeof hintRec.emitSig === 'object');
          let canConsume = false;
          if (hasEmitSig) {
            // 지문이 있으면 지문 대조가 최우선: 불일치면 시계 오차·근접 타임스탬프여도 절대 소비 금지!
            if (emitMatch.status === 'matched') {
              canConsume = hintTsWithinWindow;
            } else if (emitMatch.status === 'unknown') {
              // 추출 프로브가 빈약한 초단문 턴만 정상 시간창(과거 >1h 클럭 스큐 제외) 허용
              const normalTsOk = hasRealLogTs
                ? !batchClockSkew && rawTs >= recTs - 5000 && rawTs <= recTs + 600000
                : nowMs - recTs <= 600000;
              canConsume = normalTsOk;
            }
          } else {
            // 레거시/지문 없음 경로: 과거 방향 >1h 단일 로그는 시계 오차로 오인 소비하지 않음!
            if (hasRealLogTs) {
              if (!batchClockSkew) {
                canConsume = rawTs >= recTs - 5000 && rawTs <= recTs + 600000;
              } else {
                const isFutureSkew = rawTs > nowMs + 3600000;
                const isLatestSkewWindow = batchMaxRawTs != null && batchMaxRawTs - rawTs <= 600000;
                canConsume = isFutureSkew && isLatestSkewWindow && nowMs - recTs <= 600000;
              }
            } else {
              canConsume = nowMs - recTs <= 600000;
            }
          }
          if (canConsume) {
            hintRec.consumedSlotId = slotId;
            if (typeof hintRec.modelHint === 'string' && hintRec.modelHint.trim()) {
              resolvedObservedModelHint = hintRec.modelHint.trim();
            }
          }
        } else if (!hintRec && typeof opts?.observedModelHint === 'string') {
          resolvedObservedModelHint = opts.observedModelHint.trim();
        }
      }

      const seq = ++store._entrySeq;
      const entry = {
        id: `${Date.now().toString(36)}_${fnv1aHex(slotId + Math.random())}`,
        _seq: seq,
        slotId,
        logKey: req.bodyHash,
        ts: entryTs,
        rawTs: hasRealLogTs ? rawTs : null,
        hasRealLogTs,
        chatKey: safeChatKey,
        urlHost: (() => {
          try {
            return new URL(log.url).host;
          } catch {
            return 'unknown';
          }
        })(),
        status: log.status ?? null,
        isError,
        isReroll,
        hasMultimodal,
        usageSuspicious,
        usageRescued,
        format: req.format,
        model: req.model,
        observedModelHint: resolvedObservedModelHint,
        streamRequested: req.streamRequested,
        cacheControlCount: req.cacheControlCount,
        cacheBreakpointCount: req.cacheBreakpointCount,
        hasExplicitCache: Boolean(req.hasExplicitCache),
        cacheRetention: req.cacheRetention || null,
        cacheControlTtl: req.cacheControlTtl,
        lastBpIdx: req.lastBpIdx,
        segmentCount: req.segmentCount,
        totalChars: req.totalChars,
        estTokens: req.estTokens,
        templateKey: pluginLaneObj ? pluginLaneObj.templateKey : req.templateKey,
        laneKind: req.laneKind,
        laneId: pluginLaneObj ? pluginLaneObj.laneId : req.laneKind === 'ignored_aux' ? 'ignored_aux' : 'main',
        laneLabel: pluginLaneObj ? pluginLaneObj.displayName : req.laneKind === 'ignored_aux' ? '무시된 보조 모델' : '메인 채팅',
        auxReason: req.auxReason || null,
        burstGroupId: burstGroupId || null,
        userContextHash: req.pluginSig?.userContextHash || '',
        userContextEstTokens: req.pluginSig?.userContextEstTokens || 0,
        _prefixPreviewText:
          req.laneKind === 'plugin'
            ? req.segments
                .map((s) => `[${s.role}]\n${s.text}`)
                .join('\n')
                .slice(0, 24000)
            : '',
        _pluginSig: req.pluginSig,
        _mainLaneSig: laneSig || null,
        isAutoAux: Boolean(req.isAutoAux),
        isLikelyMain: req.isLikelyMain,
        isIgnoredByUser: Boolean(req.isIgnoredByUser),
        pluginDiag: null,
        prevPromptTokens: null,
        geminiDeadzoneDiag: null,
        rawMeta: req.rawMeta || null,
        rawMetaDiag,
        bodyTruncated: req.bodyTruncated || null,
        truncatedRawOnly: isTruncatedRawOnly,
        usage,
        diff,
      };

      if (!isError && !isTruncatedRawOnly && req.laneKind === 'main' && prevMain) {
        entry._displacedLane = prevMain;
        const prevEntry = prevMain.slotId
          ? (store.mainHistory || []).find((h) => h && h.slotId === prevMain.slotId)
          : null;
        if (prevEntry?.usage?.found && Number.isFinite(Number(prevEntry.usage.promptTokens))) {
          entry.prevPromptTokens = Number(prevEntry.usage.promptTokens);
        }
        entry.geminiDeadzoneDiag = computeGemini4DeadzoneDiag(entry, entry.prevPromptTokens);
      }
      if (!usage.found && !isError && req.laneKind === 'plugin' && displacedPluginBaseline) {
        entry._displacedPluginBaseline = displacedPluginBaseline;
      }

      if (req.laneKind === 'plugin' && pluginLaneObj) {
        applyBelowMinCacheTokenDiag(entry);
        pluginLaneObj.history.unshift(entry);
        if (pluginLaneObj.history.length > MAX_PLUGIN_LANE_HISTORY) {
          pluginLaneObj.history.length = MAX_PLUGIN_LANE_HISTORY;
        }
        if (!isError) {
          if (!isTruncatedRawOnly) {
            setLru(pluginLaneObj.baselineByChat, safeChatKey, { slotId, segments: req.segments }, MAX_PLUGIN_CHATS_LRU);
          }
          pluginLaneObj.lastMainSeq = store.mainTurnSeq;
          pluginLaneObj.lastUserContextHash = req.pluginSig?.userContextHash || '';
          pluginLaneObj.lastRawTs = hasRealLogTs ? rawTs : null;
          pluginLaneObj.hasRealLogTs = hasRealLogTs;
          pluginLaneObj.lastBurstGroupId = burstGroupId || null;
          pluginLaneObj.parallelPrefixHint = null;
          if (req.model && req.model !== 'unknown') {
            pluginLaneObj.model = req.model;
          }
          if (req.format && !(pluginLaneObj.format === 'anthropic' && req.format === 'openai')) {
            pluginLaneObj.format = req.format;
          }
          if (burstGroupId) {
            analyzeBurstParallelPrefix(store, burstGroupId);
          }
        }
      } else if (req.laneKind === 'ignored_aux') {
        store.ignoredAuxHistory.unshift(entry);
        store.ignoredAuxHistory.sort((a, b) => (b._seq || 0) - (a._seq || 0));
        if (store.ignoredAuxHistory.length > MAX_IGNORED_AUX_HISTORY) {
          store.ignoredAuxHistory.length = MAX_IGNORED_AUX_HISTORY;
        }
      } else {
        store.mainHistory.unshift(entry);
        if (store.mainHistory.length > MAX_HISTORY_ITEMS) {
          store.mainHistory.length = MAX_HISTORY_ITEMS;
        }
        if (!isError && entry.isLikelyMain && entry.laneKind !== 'plugin') {
          addedMain++;
        }
        if (!isError && laneSig && !isTruncatedRawOnly) {
          store.mainTurnSeq++;
          upsertMainLane(store, safeChatKey, laneSig, matchedLaneIdx);
        } else if (!isError && isTruncatedRawOnly) {
          store.mainTurnSeq++;
        }
      }

      if (usageRescued && rescuedHitForNew) {
        addBoundedSet(store.rescuedOrphanKeys, rescuedHitForNew.orphanKey, MAX_SEEN_SLOT_IDS);
        addBoundedSet(store.rescuedSlotIds, slotId, MAX_SEEN_SLOT_IDS);
      }
      markSeenSlotId(store, slotId);
      needsHistoryRebuild = true;
      added++;
    }

    if (needsHistoryRebuild) {
      rebuildSyncedHistory(store);
    }

    // 배치 내 pipeFetchLog 밀림 의심 vs 복구 건수 멱등 집계 (복구된 고아는 미해결 의심 건수에서 제외)
    let pipeFetchLogShiftSuspectCount = 0;
    let pipeFetchLogRescuedCount = 0;
    for (const ok of batchSuspectOrphans) {
      if (store.rescuedOrphanKeys.has(ok)) {
        pipeFetchLogRescuedCount++;
      } else {
        pipeFetchLogShiftSuspectCount++;
      }
    }

    // Clear 워터마크 자동 감쇠: 20로그 윈도우 밖으로 밀려난 과거 지문은 정리해 나중 동일 프롬프트 영구 무시 방지
    const nextWm = {};
    for (const [k, v] of Object.entries(store.clearWatermarkCounts || {})) {
      const stillPresent = Math.min(v, seenOrdinal[k] || 0);
      if (stillPresent > 0) nextWm[k] = stillPresent;
    }
    store.clearWatermarkCounts = nextWm;

    store.hasInitialBackfill = true;
    store.lastScanAt = Date.now();
    diag.rawLogCount = logs.length;
    diag.collapsedCount = collapsed.length;
    diag.emptyBodySkippedCount = collapseStats.emptyBodySkippedCount || 0;
    diag.pipeFetchLogShiftSuspectCount = pipeFetchLogShiftSuspectCount;
    diag.pipeFetchLogRescuedCount = pipeFetchLogRescuedCount;
    diag.recognizedCount = recognizedCount;
    diag.ignoredMediaCount = ignoredMediaCount;
    diag.skippedPluginCount = skippedPluginCount;
    diag.unrecognizedCount = unrecognizedCount;
    diag.unrecognizedSamples = unrecognizedSamples;
    return { added, addedMain, updated };
  }

  function enrichEntryWithLorebooks(entry, lorebookEntries) {
    if (!entry || !entry.isLikelyMain || entry.laneKind === 'plugin') {
      return false;
    }
    if (!entry.diff || !entry.diff.firstDiff || entry.diff.afterBreakpoint || entry.diff.culpritLorebook) {
      return false;
    }
    if (!Array.isArray(lorebookEntries) || lorebookEntries.length === 0) return false;
    const fd = entry.diff.firstDiff;
    const prevCtx = fd.prevCtxText || fd.prevSnippet || '';
    const currCtx = fd.currCtxText || fd.currSnippet || '';
    const localOff = typeof fd.ctxLocalOffset === 'number' ? fd.ctxLocalOffset : 0;

    // Depth 이동 블록은 뒤로 밀려난 prevCtx가 진짜 범인 로어북!
    if (entry.diff.causeCode === 'depth_shifted') {
      const shiftedName = identifyLorebookCulprit(prevCtx, lorebookEntries);
      if (!shiftedName) return false;
      entry.diff.culpritLorebook = shiftedName;
      entry.diff.culpritAction = 'shifted';
      const toLabel = typeof fd.shiftTo === 'number' && fd.shiftTo >= 0 ? ` → #${fd.shiftTo + 1}` : '';
      entry.diff.causeLabel = `로어북 [${shiftedName}] (Depth 주입)이 #${fd.segIndex + 1}${toLabel} 위치로 밀리며 뒤쪽 캐시가 끊김`;
      return true;
    }

    const { name, action } = detectLorebookAction(prevCtx, currCtx, localOff, lorebookEntries);
    if (!name) return false;

    entry.diff.culpritLorebook = name;
    entry.diff.culpritAction = action;
    if (action === 'mutated_cbs') {
      entry.diff.causeCode = 'lorebook_cbs_mutated';
      entry.diff.causeLabel = `상시 로어북 [${name}] 내부 CBS 동적 내용이 변동됨`;
    } else if (action === 'removed') {
      entry.diff.causeCode = 'removed_block';
      entry.diff.causeLabel = `로어북 [${name}] 항목이 #${fd.segIndex + 1} 위치에서 비활성화(제거)됨`;
    } else {
      entry.diff.causeCode = 'injected_before_cache';
      entry.diff.causeLabel = `로어북 [${name}] 항목이 #${fd.segIndex + 1} 위치에 새로 반영됨`;
    }
    return true;
  }

  // =========================================================================
  // 7. 챈 질문글용 안전 마스킹 진단서 생성
  // =========================================================================

  function sanitizeCauseLabelForSafeReport(diff) {
    let label = String(diff?.causeLabel || '-');
    if (!diff?.culpritLorebook) {
      label = label.replace(
        /(Depth 고정 주입 블록|소형 후위 블록|로어북·장기기억·모듈 블록|로어북·메시지 블록)\s+\[.*\](?=이\s+#|이\s+비활성화|이\s+새로)/g,
        '$1 [생략됨]'
      );
    }
    return redactSensitiveText(label);
  }

  function formatElapsedGap(prevTs, currTs) {
    if (prevTs == null || currTs == null) return '';
    const diffMs = currTs - prevTs;
    if (!Number.isFinite(diffMs) || diffMs < 0) return '';
    const totalSec = Math.round(diffMs / 1000);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    if (h > 0) return `+${h}h ${m}m ${s}s`;
    if (m > 0) return `+${m}m ${s}s`;
    return `+${s}s`;
  }

  function formatScanDiagnosticsLines(diagnostics, opts) {
    if (!diagnostics) return [];
    const shiftTxt =
      ((diagnostics.pipeFetchLogShiftSuspectCount || 0) > 0
        ? `, pipeFetchLog 밀림 의심=${diagnostics.pipeFetchLogShiftSuspectCount}건`
        : '') +
      ((diagnostics.pipeFetchLogRescuedCount || 0) > 0
        ? `, pipeFetchLog 밀림 복구=${diagnostics.pipeFetchLogRescuedCount}건`
        : '');
    const prefix = opts?.consult ? '- fetchLogs 스캔' : '- 스캔 진단';
    const rawLabel = opts?.consult ? '원본' : '원본 fetchLog';
    const hookTxt = opts?.includeHook
      ? `, 훅=${diagnostics.hookStatus || '-'}(${diagnostics.hookMode || '-'}, ${opts?.consult ? '' : '발동 '}${diagnostics.hookFireCount ?? 0}회)`
      : '';
    const out = [
      `${prefix}: 상태=${diagnostics.lastScanStatus || '-'}, ${rawLabel}=${diagnostics.rawLogCount ?? 0}건, 병합=${diagnostics.collapsedCount ?? 0}건, 빈 바디 스킵=${diagnostics.emptyBodySkippedCount ?? 0}건, LLM인식=${diagnostics.recognizedCount ?? 0}건, 비채팅 제외: ${diagnostics.ignoredMediaCount ?? 0}건, 미인식=${diagnostics.unrecognizedCount ?? 0}건${shiftTxt}${hookTxt}`,
    ];
    if (opts?.includeExtras) {
      if (diagnostics.lastScanError) {
        out.push(`- 마지막 스캔 오류: ${redactSensitiveText(diagnostics.lastScanError)}`);
      }
      if (Array.isArray(diagnostics.unrecognizedSamples) && diagnostics.unrecognizedSamples.length > 0) {
        out.push(`- 미인식 로그 샘플: ${diagnostics.unrecognizedSamples.map((x) => redactSensitiveText(x)).join(' | ')}`);
      }
    }
    return out;
  }

  function buildSafeDiagnosticReport(history, status, config, activeChatKey, diagnostics, opts) {
    const scope = opts?.scope || 'main';
    const storeRef = opts?.store || null;
    const laneRef = opts?.lane || null;

    if (scope === 'plugin_summary' && storeRef) {
      const sum = computePluginSummaryMetrics(storeRef);
      const lines = [
        `[캐시 감시관 안쨩 v${PLUGIN_VERSION} 플러그인 요약 진단 (본문·사설 주소 마스킹됨)]`,
        `- 활성 플러그인 레인: ${sum.laneCount}개 · 누적 호출: ${sum.totalCalls}회`,
        `- 플러그인 가중 캐시 적중률: ${sum.weightedHitPct != null ? formatPct(sum.weightedHitPct) : '미측정'} (${formatNumber(sum.totalCachedTokens)} / ${formatNumber(sum.totalPromptTokens)} tok)`,
        `- 플러그인 추정 총지출: ${formatUsd(sum.totalSpendUsd)}${sum.totalUncachedSpendUsd > 0.00001 ? ` / 비캐시 가정 ${formatUsd(sum.totalUncachedSpendUsd)}` : ''} · 추정 절감: ${formatUsd(sum.totalSavedUsd)}${(sum.totalWriteExtraUsd || 0) > 0.0001 ? ` (쓰기 추가 ${formatUsd(sum.totalWriteExtraUsd)} · 순절감 ${formatUsd(sum.totalNetSavedUsd)})` : ''}`,
      ];
      lines.push(...formatScanDiagnosticsLines(diagnostics, { consult: false, includeHook: false, includeExtras: false }));
      if (sum.parallelPrefixHints.length > 0) {
        lines.push(`- 병렬 캐시 최적화 권고: ${redactSensitiveText(sum.parallelPrefixHints[0].optimizationHint)}`);
      }
      for (let i = 0; i < sum.rows.length; i++) {
        const r = sum.rows[i];
        const reasonTag = formatAuxReasonTag(r.auxReason);
        lines.push(
          `  ${i + 1}. [${redactSensitiveText(r.displayName)}] ${redactSensitiveText(r.model)} (${r.callCount}회${reasonTag ? `, 분류=${reasonTag}` : ''}) -> 실측 ${r.latestHitPct != null ? formatPct(r.latestHitPct) : '-'} / 프리픽스 ${r.latestPrefixPct != null ? formatPct(r.latestPrefixPct) : '-'} / 비용 ${formatUsd(r.spendUsd)} | ${redactSensitiveText(r.keyDiag)}`
        );
      }
      return lines.join('\n');
    }

    const isPluginLaneScope = scope !== 'main' && Boolean(laneRef);
    const sourceTurns = isPluginLaneScope
      ? Array.isArray(laneRef.history)
        ? laneRef.history
        : []
      : (history || []).filter((h) => h.isLikelyMain);
    const hasScopedKey = Boolean(activeChatKey && activeChatKey !== 'default');
    const scoped = hasScopedKey && !isPluginLaneScope ? sourceTurns.filter((h) => h.chatKey === activeChatKey) : sourceTurns;
    const isCrossChatFallback = hasScopedKey && !isPluginLaneScope && scoped.length === 0 && sourceTurns.length > 0;
    const mainTurns = (scoped.length > 0 ? scoped : sourceTurns).slice(0, 5);
    const scopeTitle = isPluginLaneScope ? `플러그인 레인 [${redactSensitiveText(laneRef.displayName)}] 진단 요약` : '진단 요약';
    const useChatScope = !isPluginLaneScope && (status.chatMeasuredCount || 0) > 0;
    const effSavedUsd = useChatScope ? (status.chatSavedUsd ?? status.totalSavedUsd ?? 0) : (status.totalSavedUsd ?? 0);
    const effNetSavedUsd = useChatScope ? (status.chatNetSavedUsd ?? status.totalNetSavedUsd ?? 0) : (status.totalNetSavedUsd ?? 0);
    const effWriteExtraUsd = useChatScope ? (status.chatWriteExtraUsd ?? status.totalWriteExtraUsd ?? 0) : (status.totalWriteExtraUsd ?? 0);
    const effSpendUsd = useChatScope ? (status.chatSpendUsd ?? status.totalSpendUsd ?? 0) : (status.totalSpendUsd ?? 0);
    const effUncachedUsd = useChatScope ? (status.chatUncachedSpendUsd ?? status.totalUncachedSpendUsd ?? 0) : (status.totalUncachedSpendUsd ?? 0);
    const lines = [
      `[캐시 감시관 안쨩 v${PLUGIN_VERSION} ${scopeTitle} (본문·사설 주소 마스킹됨)]`,
      `- 상태: ${redactSensitiveText(status.shortTitle)}`,
      `- 최근 실측 캐시 적중률: ${status.measuredHitPct != null ? formatPct(status.measuredHitPct) : '미측정(스트리밍)'}`,
      `- 최근 프리픽스 일치율: ${status.lastPrefixPct != null ? formatPct(status.lastPrefixPct) : '-'}`,
      `- 연속 저적중: ${status.lowStreak} / ${config.cacheWarnStreak}턴 · 세션 절감 추정: ${formatUsd(effSavedUsd)}${effWriteExtraUsd > 0.0001 ? ` (순절감 ${formatUsd(effNetSavedUsd)})` : ''}${effUncachedUsd > 0.00001 ? ` · 실측 ${formatUsd(effSpendUsd)} / 비캐시 ${formatUsd(effUncachedUsd)}` : ''}`,
    ];
    lines.push(...formatScanDiagnosticsLines(diagnostics, { consult: false, includeHook: true, includeExtras: true }));
    if (!isPluginLaneScope && opts?.assistSummary) {
      lines.push(`- 캐시 보정(안쨩): ${redactSensitiveText(opts.assistSummary)}`);
    }
    if (!isPluginLaneScope && Array.isArray(opts?.assistHistory) && opts.assistHistory.length > 0) {
      const histLines = formatAssistHistoryLines(opts.assistHistory, {
        limit: 5,
        activeChatKey,
        fallbackScopeNote: opts?.assistHistoryFallbackNote || '',
      });
      if (histLines.length > 0) {
        const hasFallbackScope =
          Boolean(opts?.assistHistoryFallbackNote) ||
          opts.assistHistory.some((h) => Boolean(h?.scopeFallbackLabel)) ||
          (Boolean(activeChatKey) &&
            opts.assistHistory.some((h) => h?.chatKey && h.chatKey !== activeChatKey));
        lines.push(
          `- 최근 보정 실행 이력 (최신순 ${histLines.length}건${hasFallbackScope ? ' · 다른 채팅 이력 폴백 포함' : ''}):`
        );
        for (const hl of histLines) lines.push(`  ${hl}`);
      }
    }
    lines.push(
      isCrossChatFallback
        ? `- 최근 ${mainTurns.length}턴 요약 (현재 채팅방 0건 — 다른 채팅방 최근 기록 참고):`
        : `- 최근 ${mainTurns.length}턴 요약:`
    );
    for (let i = 0; i < mainTurns.length; i++) {
      const t = mainTurns[i];
      const uTxt = t.isError
        ? `오류(HTTP ${t.status ?? '?'})`
        : t.usage?.found
          ? `실측 ${formatPct(t.usage.hitPct)} (${formatNumber(t.usage.cachedTokens)}/${formatNumber(t.usage.promptTokens)})${t.usageRescued ? ' [밀림 복구]' : ''}`
          : t.usage?.mode === 'stream_opaque'
            ? '스트리밍(응답 미기록)'
            : '실측 없음';
      const pTxt =
        t.diff?.causeCode === 'truncated_log_measured_only'
          ? '로그 절단(실측 전용)'
          : t.diff?.comparable
            ? `프리픽스 ${formatPct(t.diff.prefixMatchPct)}`
            : '기준 턴';
      const bpTxt = t.format === 'anthropic' ? `, cache_control=${t.cacheControlCount}` : '';
      const reasonTag = formatAuxReasonTag(t.auxReason);
      const reasonTxt = reasonTag ? ` | 분류: ${reasonTag}` : '';
      const diffLoc = t.diff?.firstDiff
        ? ` | 분기: #${t.diff.firstDiff.segIndex + 1}(${t.diff.firstDiff.role}) @${t.diff.firstDiff.charOffset}자`
        : '';
      const lbTxt = t.diff?.culpritLorebook ? ` | 로어북: [${redactSensitiveText(t.diff.culpritLorebook)}]` : '';
      const diagExtra = t.pluginDiag?.belowMinCacheTokens
        ? ` | 최소캐시토큰 미달(<${formatNumber(t.pluginDiag.minCacheTokens)})`
        : t.pluginDiag?.parallelPrefixInverted
          ? ' | 병렬 프리픽스 역전'
          : t.geminiDeadzoneDiag?.detected
            ? ` | Gemini4 데드존 초과(~${formatNumber(t.geminiDeadzoneDiag.prevTailEstTokens)} tok > ${t.geminiDeadzoneDiag.deadzoneTokens})`
            : '';
      lines.push(
        `  ${i + 1}. [${t.format}] ${redactSensitiveText(t.model)} (${maskHostForShare(t.urlHost)}${bpTxt}) -> ${uTxt} / ${pTxt} | ${sanitizeCauseLabelForSafeReport(t.diff)}${reasonTxt}${diffLoc}${lbTxt}${diagExtra}`
      );
    }
    if (!isPluginLaneScope && storeRef?.pluginLanes instanceof Map && storeRef.pluginLanes.size > 0) {
      const pSum = computePluginSummaryMetrics(storeRef);
      lines.push(
        `- 분리된 플러그인 레인: ${pSum.laneCount}개 (${pSum.totalCalls}회, 가중 적중률 ${pSum.weightedHitPct != null ? formatPct(pSum.weightedHitPct) : '미측정'}, 추정 지출 ${formatUsd(pSum.totalSpendUsd)})`
      );
    }
    return lines.join('\n');
  }

  function formatSegmentLayoutForExport(segMap) {
    if (!Array.isArray(segMap) || segMap.length === 0) return [];
    const out = [];
    let chatRun = null;

    const flushChatRun = () => {
      if (!chatRun) return;
      const range = chatRun.startIdx === chatRun.endIdx ? `#${chatRun.startIdx}` : `#${chatRun.startIdx}~#${chatRun.endIdx}`;
      const stateTag = chatRun.state === 'after' ? ' [깨짐 이후]' : '';
      out.push(
        `  - ${range} 일반 대화 (${chatRun.count}개 세그먼트 · ${[...chatRun.roles].join('/')}, ~${formatNumber(chatRun.estTokens)} tok, ${formatNumber(chatRun.chars)}자)${stateTag}`
      );
      chatRun = null;
    };

    for (const s of segMap) {
      const idx1 = (s.idx ?? 0) + 1;
      const est = s.estTokens ?? Math.max(1, Math.round((s.chars || 0) / 2.5));
      const safeHeaderHint =
        s.hasDynamicTail && s.role === 'user'
          ? ''
          : s.headerHint
            ? sanitizeStructuralHeaderHint(s.headerHint, s.role)
            : '';
      const isPlainChat =
        s.state !== 'broken' &&
        !s.hasCachePoint &&
        !s.hasDynamicTail &&
        !safeHeaderHint &&
        s.role !== 'system' &&
        s.role !== 'explicit_cache';
      if (isPlainChat) {
        if (chatRun && chatRun.state === s.state && chatRun.endIdx + 1 === idx1) {
          chatRun.endIdx = idx1;
          chatRun.count++;
          chatRun.chars += s.chars || 0;
          chatRun.estTokens += est;
          chatRun.roles.add(s.role);
        } else {
          flushChatRun();
          chatRun = {
            startIdx: idx1,
            endIdx: idx1,
            count: 1,
            chars: s.chars || 0,
            estTokens: est,
            state: s.state,
            roles: new Set([s.role]),
          };
        }
        continue;
      }
      flushChatRun();
      const flags = [];
      if (s.state === 'broken') flags.push('최초 분기');
      else if (s.state === 'after') flags.push('깨짐 이후');
      if (s.hasCachePoint) flags.push('cache_control BP');
      if (s.hasDynamicTail) {
        flags.push(
          Number(s.dynamicTailEstTokens) > 0
            ? `Dynamic Tail ~${formatNumber(s.dynamicTailEstTokens)} tok`
            : 'Dynamic Tail'
        );
      }
      const flagStr = flags.length > 0 ? ` [${flags.join(' · ')}]` : '';
      const hdrStr = safeHeaderHint ? ` | 헤더: ${formatMdInlineCode(safeSlice(safeHeaderHint, 64))}` : '';
      out.push(
        `  - #${idx1} ${redactSensitiveText(s.label || s.role)} (${s.role}, ~${formatNumber(est)} tok, ${formatNumber(s.chars || 0)}자)${flagStr}${hdrStr}`
      );
    }
    flushChatRun();
    return out;
  }

  function isSafeStructuralSnippet(s, role) {
    const t = String(s || '').trim();
    if (!t) return false;
    const firstLine = t.split(/\r?\n/)[0].trim();
    if (RP_PROSE_HEADING_RE.test(firstLine)) {
      return false;
    }
    const strictRole = role === 'assistant' || role === 'model';
    if (/^system\s*:/i.test(firstLine)) {
      const afterSys = firstLine.replace(/^system\s*:\s*/i, '').trim();
      if (RP_PROSE_HEADING_RE.test(afterSys) || /["“”'‘’]/.test(afterSys)) return false;
      if (strictRole) {
        return Boolean(
          SAFE_USER_MD_HEADING_RE.test(afterSys) ||
            SAFE_USER_XML_OPEN_TAG_RE.test(afterSys) ||
            SAFE_USER_BRACKET_MARKER_RE.test(afterSys)
        );
      }
      return true;
    }
    if (strictRole) {
      return STRICT_MODEL_STRUCTURAL_RE.test(t);
    }
    if (/^#{1,6}\s+/.test(firstLine)) {
      // user 마크다운 헤딩에 대화 따옴표나 비허용 자유 RP 서사 본문이 첫 줄에 붙은 경우 차단
      if (/["“”'‘’]/.test(firstLine)) return false;
      return SAFE_USER_MD_HEADING_RE.test(firstLine);
    }
    return /^(?:\[(?:An-chan\s+|Lorebook\s+Reference|Static\s+Context|Archive\s*Center:|Memory\]|FLASHBACK\s+EVIDENCE|ACTIVE\s+CONTINUITY|VECTOR\s+RAG|VERBATIM\s+PAST|HAYAKU\s+|LIBRA\s+|GRADIA\s+|기억:|사실:)|<<<\s*HAYAKU_STATE_PACKET_|<(?:turn_reference|lore|summary|extra|system_message|Past\s+Events|Previous\s+Conversation|LIBRA_|GRADIA_|사건|사실)\b)/i.test(
      t
    );
  }

  function buildAiConsultExport(history, status, config, activeChatKey, diagnostics, opts) {
    const scope = opts?.scope || 'main';
    const storeRef = opts?.store || null;
    const laneRef = opts?.lane || null;
    const includePluginDiffSnippets = Boolean(opts?.includePluginDiffSnippets);
    const benignNoSnippetCauses = new Set([
      'rewind_or_reroll',
      'tail_edit',
      'sliding_window',
      'after_breakpoint_ok',
      'plugin_payload_changed',
      'stateful_chain',
      'truncated_log_measured_only',
    ]);

    // 1) 전체 플러그인 요약 전용 감사 Export
    if (scope === 'plugin_summary' && storeRef) {
      const sum = computePluginSummaryMetrics(storeRef);
      const pSavePct =
        sum.totalUncachedSpendUsd > 0.00001 && sum.totalNetSavedUsd > 0
          ? Math.round((sum.totalNetSavedUsd / sum.totalUncachedSpendUsd) * 100)
          : 0;
      const lines = [
        `# 캐시 감시관 안쨩 v${PLUGIN_VERSION} — 플러그인 통합 캐시 효율 감사 로그`,
        '',
        '> **AI에게 요청**: 아래 RisuAI 백그라운드 플러그인(장기기억·렌즈 분석기·번역 등)별 KV 캐시 프로파일링 결과를 분석해',
        '> 1. 병렬 호출 간 프롬프트 순서 역전, 최소 캐시 토큰 미달, 동적 헤더 변동 등 캐시 미스 원인을 정리하고,',
        '> 2. 플러그인 프롬프트 구조·모델 선택·배치 순서 최적화 방안을 우선순위별로 제안해 주세요.',
        '> *(API 키·사설 프록시 주소·대화 본문은 자동 제외되었습니다.)*',
        '',
        '## 1. 플러그인 전체 요약',
        `- 활성 플러그인 레인: ${sum.laneCount}개 · 누적 호출: ${sum.totalCalls}회`,
        `- 플러그인 가중 캐시 적중률: ${sum.weightedHitPct != null ? formatPct(sum.weightedHitPct) : '미측정'} (cached ${formatNumber(sum.totalCachedTokens)} / prompt ${formatNumber(sum.totalPromptTokens)} tok)`,
        `- 플러그인 추정 총지출: ${formatUsd(sum.totalSpendUsd)}${sum.totalUncachedSpendUsd > 0.00001 ? ` / 비캐시 가정 ${formatUsd(sum.totalUncachedSpendUsd)}${pSavePct > 0 ? ` (-${pSavePct}%)` : ''}` : ''} · 추정 절감액: ${formatUsd(sum.totalSavedUsd)}${(sum.totalWriteExtraUsd || 0) > 0.0001 ? ` (쓰기 추가 ${formatUsd(sum.totalWriteExtraUsd)} · 순절감 ${formatUsd(sum.totalNetSavedUsd)})` : ''}`,
      ];
      lines.push(...formatScanDiagnosticsLines(diagnostics, { consult: true, includeHook: false, includeExtras: false }));
      if (sum.parallelPrefixHints.length > 0) {
        lines.push('', '## 2. 병렬 프리픽스 역전 감지 (핵심 최적화 포인트)');
        for (const h of sum.parallelPrefixHints) {
          lines.push(
            `- 동시 형제 ${h.siblingCount}개 · 공통 앞부분 ~${formatNumber(h.commonPrefixEstTokens)} tok (< 최소 ${formatNumber(h.minCacheTokens)} tok) / 공유 후행 컨텍스트 ~${formatNumber(h.sharedContextEstTokens)} tok`
          );
          lines.push(`  - 권고: ${redactSensitiveText(h.optimizationHint)}`);
        }
      }
      lines.push(
        '',
        '## 3. 플러그인 레인별 비교표',
        '| 레인명 | 모델 | 호출 | 분류 사유 | 최근 실측 | 프리픽스 | 추정 비용 | 핵심 진단 |',
        '| --- | --- | ---: | --- | ---: | ---: | ---: | --- |'
      );
      for (const r of sum.rows) {
        const reasonTag = formatAuxReasonTag(r.auxReason);
        lines.push(
          `| ${redactSensitiveText(r.displayName).replace(/\|/g, '/')} | ${formatMdInlineCode(redactSensitiveText(r.model))} | ${r.callCount} | ${reasonTag ? formatMdInlineCode(reasonTag) : '-'} | ${r.latestHitPct != null ? formatPct(r.latestHitPct) : '-'} | ${r.latestPrefixPct != null ? formatPct(r.latestPrefixPct) : '-'} | ${formatUsd(r.spendUsd)} | ${redactSensitiveText(r.keyDiag).replace(/\|/g, '/')} |`
        );
      }
      return lines.join('\n');
    }

    const isPluginLaneScope = scope !== 'main' && Boolean(laneRef);
    const allItems = Array.isArray(history) ? history : [];
    const allEligible = isPluginLaneScope
      ? (Array.isArray(laneRef.history) ? laneRef.history : []).filter((h) => !h.isError)
      : allItems.filter((h) => h.isLikelyMain && !h.isError);
    const hasScopedKey = Boolean(activeChatKey && activeChatKey !== 'default');
    const scoped = hasScopedKey && !isPluginLaneScope ? allEligible.filter((h) => h.chatKey === activeChatKey) : allEligible;
    const isCrossChatFallback = hasScopedKey && !isPluginLaneScope && scoped.length === 0 && allEligible.length > 0;
    const mainTurns = (scoped.length > 0 ? scoped : allEligible).slice(0, 5);
    const auxOrError = isPluginLaneScope ? [] : allItems.filter((h) => !h.isLikelyMain || h.isError).slice(0, 5);

    const useChatScope = !isPluginLaneScope && (status.chatMeasuredCount || 0) > 0;
    const effSavedTokens = useChatScope ? (status.chatSavedTokens ?? status.totalSavedTokens ?? 0) : (status.totalSavedTokens ?? 0);
    const effSavedUsd = useChatScope ? (status.chatSavedUsd ?? status.totalSavedUsd ?? 0) : (status.totalSavedUsd ?? 0);
    const effNetSavedUsd = useChatScope ? (status.chatNetSavedUsd ?? status.totalNetSavedUsd ?? 0) : (status.totalNetSavedUsd ?? 0);
    const effWriteExtraUsd = useChatScope ? (status.chatWriteExtraUsd ?? status.totalWriteExtraUsd ?? 0) : (status.totalWriteExtraUsd ?? 0);
    const effSpendUsd = useChatScope ? (status.chatSpendUsd ?? status.totalSpendUsd ?? 0) : (status.totalSpendUsd ?? 0);
    const effUncachedUsd = useChatScope ? (status.chatUncachedSpendUsd ?? status.totalUncachedSpendUsd ?? 0) : (status.totalUncachedSpendUsd ?? 0);
    const effSavePct =
      effUncachedUsd > 0.00001 && effNetSavedUsd > 0 ? Math.round((effNetSavedUsd / effUncachedUsd) * 100) : 0;

    const lines = [
      isPluginLaneScope
        ? `# 캐시 감시관 안쨩 v${PLUGIN_VERSION} — 플러그인 레인 [${redactSensitiveText(laneRef.displayName)}] KV 캐시 프로파일링 로그`
        : `# 캐시 감시관 안쨩 v${PLUGIN_VERSION} — AI 상담용 프롬프트 캐시 진단 로그`,
      '',
      isPluginLaneScope
        ? '> **AI에게 요청**: 아래 RisuAI 플러그인 서브레인의 KV 캐시 프로파일링 로그를 분석해 시스템 프롬프트 안정성, 최소 캐시 토큰 충족 여부, 프롬프트 배치 최적화 방안을 구체적으로 알려 주세요.'
        : '> **AI에게 요청**: 아래 RisuAI/PocketRisu 프롬프트 캐시 감시 로그를 분석해',
      ...(isPluginLaneScope
        ? []
        : [
            '> 1. 캐시가 깨지거나 적중률이 낮은 근본 원인,',
            '> 2. RisuAI 프롬프트 순서·프리셋·로어북(Depth/상시/키워드)·장기기억·프로바이더(Vertex/AI Studio/Anthropic/프록시) 설정에서 고쳐야 할 항목을 우선순위별로 구체적으로 알려 주세요.',
          ]),
      '> *(API 키·인증 토큰·사설 프록시 주소는 자동 마스킹되었고, 일반 대화 본문은 제외되었습니다.)*',
      '',
      '## 1. 세션 요약 및 스캔 진단',
      `- 현재 상태: ${redactSensitiveText(status.shortTitle)}`,
      `- 최근 실측 캐시 적중률: ${status.measuredHitPct != null ? formatPct(status.measuredHitPct) : '미측정 (스트리밍 응답 미기록 또는 기준 턴)'}`,
      `- 최근 프리픽스 일치율: ${status.lastPrefixPct != null ? formatPct(status.lastPrefixPct) : '-'}`,
      `- 연속 저적중 경보: ${status.lowStreak} / ${config.cacheWarnStreak}턴 (기준 ${config.cacheWarnPct}% 미만)`,
      `- ${useChatScope ? '이번 챗' : '세션'} 누적 캐시 히트: ${formatNumber(effSavedTokens)} tok · 추정 절감액: ${formatUsd(effSavedUsd)}${effUncachedUsd > 0.00001 ? ` · 지출: 실측 ${formatUsd(effSpendUsd)} / 비캐시 가정 ${formatUsd(effUncachedUsd)}${effSavePct > 0 ? ` (-${effSavePct}%)` : ''}` : ''}${effWriteExtraUsd > 0.0001 ? ` (쓰기 추가 ${formatUsd(effWriteExtraUsd)} · 순절감 ${formatUsd(effNetSavedUsd)})` : ''}`,
    ];

    if (status.noCacheControlWarn) {
      lines.push('- 주의 플래그: Anthropic 요청에 cache_control 브레이크포인트 0개');
    }
    if (status.repeatedWriteWarn) {
      lines.push('- 주의 플래그: 최근 2턴 연속 대량 cache_creation 발생 (반복 캐시 쓰기 과금 주의)');
    }
    if (status.hasOpaqueStream) {
      lines.push('- 주의 플래그: 스트리밍 응답 원문 미기록 (프리픽스 Diff 기반 감시 중)');
    }
    if (status.deadzoneDiag?.detected) {
      lines.push(`- 주의 플래그: ${redactSensitiveText(status.deadzoneDiag.summary)}`);
    } else if (status.deadzoneDiag?.transitionSuppressed) {
      lines.push(`- 보정 전환 안내: ${redactSensitiveText(status.deadzoneDiag.summary)}`);
    }
    const latestPluginNonErr = isPluginLaneScope ? (laneRef?.history || []).find((h) => !h.isError) : null;
    if (isPluginLaneScope && latestPluginNonErr?.pluginDiag?.parallelPrefixInverted) {
      lines.push(`- 병렬 프리픽스 최적화 권고: ${redactSensitiveText(latestPluginNonErr.pluginDiag.optimizationHint)}`);
    }

    lines.push(...formatScanDiagnosticsLines(diagnostics, { consult: true, includeHook: true, includeExtras: true }));
    if (!isPluginLaneScope && opts?.assistSummary) {
      lines.push(`- 캐시 보정(안쨩): ${redactSensitiveText(opts.assistSummary)}`);
    }
    if (!isPluginLaneScope && Array.isArray(opts?.assistHistory) && opts.assistHistory.length > 0) {
      const histLines = formatAssistHistoryLines(opts.assistHistory, {
        limit: 5,
        activeChatKey,
        fallbackScopeNote: opts?.assistHistoryFallbackNote || '',
      });
      if (histLines.length > 0) {
        const hasFallbackScope =
          Boolean(opts?.assistHistoryFallbackNote) ||
          opts.assistHistory.some((h) => Boolean(h?.scopeFallbackLabel)) ||
          (Boolean(activeChatKey) &&
            opts.assistHistory.some((h) => h?.chatKey && h.chatKey !== activeChatKey));
        lines.push(
          `- 최근 보정 실행 이력 (최신순 ${histLines.length}건${hasFallbackScope ? ' · 다른 채팅 이력 폴백 포함' : ''}):`
        );
        for (const hl of histLines) lines.push(`  ${hl}`);
      }
    }

    lines.push(
      '',
      isPluginLaneScope
        ? `## 2. 최근 [${redactSensitiveText(laneRef.displayName)}] 호출 상세 (최신순 ${mainTurns.length}회)`
        : isCrossChatFallback
          ? `## 2. 최근 메인 요청 상세 (현재 채팅방 기록 0건 — 다른 채팅방 최근 ${mainTurns.length}턴 참고 표시)`
          : `## 2. 최근 메인 요청 상세 (최신순 ${mainTurns.length}턴)`
    );
    if (isCrossChatFallback) {
      lines.push(
        '> *(안내: 현재 열려 있는 채팅방에는 아직 메인 요청 기록이 없어 위 세션 상태가 대기 중으로 표시됩니다. 아래 목록은 다른 채팅방의 최근 로그입니다.)*'
      );
    }
    if (mainTurns.length === 0) {
      lines.push('- 아직 수집된 요청이 없습니다.');
    }

    let layoutShownCount = 0;
    for (let i = 0; i < mainTurns.length; i++) {
      const t = mainTurns[i];
      const prevTurn = mainTurns[i + 1] || null;
      const cost = estimateTurnCostMetrics(t);
      const timeStr = t.ts ? formatTimeLocal(t.ts) : '이전 로그';
      const gapStr = prevTurn && prevTurn.ts != null && t.ts != null ? formatElapsedGap(prevTurn.ts, t.ts) : '';
      const u = t.usage || {};
      const minTok = getMinCacheTokensForModel(t.model, t.format);
      const uncachedTok = u.found
        ? Math.max(0, (u.promptTokens || 0) - (u.cachedTokens || 0) - (u.cacheCreationTokens || 0))
        : 0;
      const usageLine = u.found
        ? `실측 ${formatPct(u.hitPct)} (cached ${formatNumber(u.cachedTokens)} / uncached ${formatNumber(uncachedTok)} / creation ${formatNumber(u.cacheCreationTokens || 0)} / prompt ${formatNumber(u.promptTokens)}, output ${formatNumber(u.outputTokens || 0)}${u.thoughtTokens ? `, thought ${formatNumber(u.thoughtTokens)}` : ''} · provider=${u.providerType || 'unknown'} · 최소캐시토큰=${formatNumber(minTok)})${t.usageRescued ? ' [밀림 복구]' : ''}${t.usageSuspicious ? ' [의심 usage]' : ''}`
        : `미측정 (${u.mode || 'empty'} · 최소캐시토큰=${formatNumber(minTok)})`;
      const prefixLine =
        t.diff?.causeCode === 'truncated_log_measured_only'
          ? '비교 생략 (PocketRisu 2MB 로그 절단 · 실측 전용)'
          : t.diff?.comparable
            ? `${formatPct(t.diff.prefixMatchPct)} (일치 ${formatNumber(t.diff.samePrefixChars)} / 직전 ${formatNumber(t.diff.prevTotalChars)}자)`
            : '기준 턴 (비교 대상 없음)';

      let costText = '미측정';
      if (u.found) {
        const p = getPricingForModel(t.model, t.format, typeof t.ts === 'number' ? t.ts : undefined);
        const uncachedTotalUsd = cost.uncachedInputCostUsd + cost.outputCostUsd;
        const costParts = [
          `실측 총요금 ${formatUsd(cost.totalCostUsd)}`,
          `비캐시 가정 ${formatUsd(uncachedTotalUsd)}`,
          `출력·추론 비용 ${formatUsd(cost.outputCostUsd)}`,
          `절감 ${formatUsd(cost.savedUsd)}`,
          `순절감 ${formatUsd(cost.netSavedUsd)}`,
        ];
        if (cost.writeExtraUsd > 0) costParts.push(`쓰기 추가 ${formatUsd(cost.writeExtraUsd)}`);
        if (cost.missedExtraUsd > 0) costParts.push(`파손 추정 손실 ~${formatUsd(cost.missedExtraUsd)}`);
        costParts.push(`단가($/1M): in=${p.in}/read=${p.read}/out=${p.out}`);
        costText = costParts.join(' · ');
      }

      const switchNotes = [];
      if (prevTurn) {
        if (prevTurn.model !== t.model) {
          switchNotes.push(
            `모델 전환: ${formatMdInlineCode(redactSensitiveText(prevTurn.model))} → ${formatMdInlineCode(redactSensitiveText(t.model))}`
          );
        }
        if (prevTurn.format !== t.format) {
          switchNotes.push(`포맷 전환: ${prevTurn.format} → ${t.format}`);
        }
      }

      const isPluginEntry = t.laneKind === 'plugin' || isPluginLaneScope;
      const fd = t.diff?.firstDiff || null;
      // 시스템/비시스템 무관하게 항상 sanitizeCauseLabelForSafeReport 적용해 비-로어북 원시 브래킷 힌트·시크릿 유출 차단
      const safeCauseText = sanitizeCauseLabelForSafeReport(t.diff);
      const turnReasonTag = formatAuxReasonTag(t.auxReason);
      const turnTruncTag = t.bodyTruncated ? ` · 로그절단=${formatAuxReasonTag(t.bodyTruncated)}` : '';

      lines.push(
        '',
        `### 턴 ${i + 1} (${timeStr}${gapStr ? ` · 직전 턴 경과: ${gapStr}` : ''}) — ${formatMdInlineCode(redactSensitiveText(t.model))} (${t.format})`,
        `- 엔드포인트: ${formatMdInlineCode(maskHostForShare(t.urlHost))} · HTTP ${t.status ?? '?'} · 스트리밍 요청=${t.streamRequested ? 'Y' : 'N'} · 리롤=${t.isReroll ? 'Y' : 'N'} · 멀티모달=${t.hasMultimodal ? 'Y' : 'N'}${turnTruncTag}${turnReasonTag ? ` · 분류=${formatMdInlineCode(turnReasonTag)}` : ''} · 세그먼트=${t.segmentCount}개 (~${formatNumber(t.estTokens)} tok, ${formatNumber(t.totalChars)}자)`,
        `- 캐시 핀(cache_control): ${t.cacheControlCount}개${t.cacheControlTtl ? ` (TTL ${t.cacheControlTtl})` : ''}`,
        ...(switchNotes.length > 0 ? [`- 전환 감지: ${switchNotes.join(' / ')}`] : []),
        `- 서버 Usage: ${usageLine}`,
        `- 프리픽스 일치: ${prefixLine} · 비용 추정: ${costText}`,
        `- 안쨩 진단: \`${t.diff?.causeCode || '-'}\` — ${safeCauseText}${t.diff?.culpritLorebook ? ` | 범인 로어북: [${redactSensitiveText(t.diff.culpritLorebook)}] (${t.diff.culpritAction || 'detected'})` : ''}${t.diff?.afterBreakpoint ? ' | BP 뒤 변경(앞 캐시 보호)' : ''}`
      );
      if (
        !isPluginEntry &&
        t.rawMetaDiag?.comparable &&
        (t.rawMetaDiag.diffs.length > 0 ||
          (t.diff?.comparable && (t.diff.prefixMatchPct ?? 0) >= 70 && u.found && u.hitPct != null && u.hitPct < 20))
      ) {
        const rm = t.rawMetaDiag.curr || {};
        const metaSummary = `sysParts=${rm.sysPartsCount ?? 0}, c0Parts=${rm.c0PartsCount ?? 0}[${rm.c0PartLens || '-'}], keys=${rm.c0PartKeys || '-'}, top=[${rm.topKeys || '-'}]`;
        if (t.rawMetaDiag.diffs.length > 0) {
          lines.push(`- 원시 JSON 검사: 차이 감지 — ${redactSensitiveText(t.rawMetaDiag.diffs.join(' · '))} (${metaSummary})`);
        } else {
          lines.push(`- 원시 JSON 검사: 앞단 비-텍스트 구조 100% 동일 (${metaSummary})`);
        }
      }
      if (t.geminiDeadzoneDiag?.detected) {
        const dz = t.geminiDeadzoneDiag;
        const cp2Note =
          dz.expectedCheckpoint2Tokens != null ? `, 직전 체크포인트#2≈${formatNumber(dz.expectedCheckpoint2Tokens)} tok` : '';
        lines.push(
          `- Gemini 4 데드존 검사: [${dz.level === 'confirmed' ? '초과 확정' : '초과 위험'}] 뒤로 밀린 꼬리 ~${formatNumber(dz.prevTailEstTokens)} tok > ${formatNumber(dz.deadzoneTokens)} 데드존 (앞단 일치 ~${formatNumber(dz.samePrefixEstTokens)} tok, systemInstruction ~${formatNumber(dz.sysEstTokens)} tok${cp2Note}) — ${redactSensitiveText(dz.summary)}`
        );
      }
      if (t.pluginDiag?.belowMinCacheTokens) {
        lines.push(
          `- 플러그인 진단: 최소 캐시 토큰 미달 (${formatNumber(u.promptTokens)} < ${formatNumber(t.pluginDiag.minCacheTokens)} tok — 모델 최소 한계로 캐시 미적용, 프롬프트 파손 아님)`
        );
      }
      if (t.pluginDiag?.parallelPrefixInverted) {
        lines.push(
          `- 병렬 프리픽스 역전: 형제 ${t.pluginDiag.siblingCount}개 공통 앞부분 ~${formatNumber(t.pluginDiag.commonPrefixEstTokens)} tok / 공유 컨텍스트 ~${formatNumber(t.pluginDiag.sharedContextEstTokens)} tok — ${redactSensitiveText(t.pluginDiag.optimizationHint)}`
        );
      }

      if (fd) {
        lines.push(
          `- 최초 분기 지점: 세그먼트 #${fd.segIndex + 1} (${redactSensitiveText(fd.label || fd.role)}, role=${fd.role}) · 오프셋 ${formatNumber(fd.charOffset)}자${typeof fd.shiftTo === 'number' && fd.shiftTo >= 0 ? ` · 이동 위치 #${fd.shiftTo + 1}` : ''}`
        );
        if (t.diff?.causeCode === 'system_appended') {
          lines.push('  - *(시스템 후미 적층 구간 보호를 위해 스니펫 생략)*');
        } else if (isPluginEntry) {
          if (includePluginDiffSnippets && !benignNoSnippetCauses.has(t.diff.causeCode)) {
            const prevSafe = safeSlice(redactSensitiveText(fd.prevSnippet || ''), 180);
            const currSafe = safeSlice(redactSensitiveText(fd.currSnippet || ''), 180);
            if ((fd.role === 'system' || fd.role === 'tools') && (t.segmentCount || 0) > 1 && t.diff.causeCode !== 'dynamic_memory') {
              lines.push(`  - 직전 턴: ${formatMdInlineCode(prevSafe)}`, `  - 이번 턴: ${formatMdInlineCode(currSafe)}`);
            } else {
              const effRole = fd.role === 'system' ? 'user' : fd.role;
              const prevOut = isSafeStructuralSnippet(prevSafe, effRole) ? sanitizeStructuralSnippetForExport(prevSafe, effRole) : '';
              const currOut = isSafeStructuralSnippet(currSafe, effRole) ? sanitizeStructuralSnippetForExport(currSafe, effRole) : '';
              if (!prevOut && !currOut) {
                lines.push('  - *(플러그인 입력/동적 메모리 구간 보호를 위해 스니펫 생략)*');
              } else {
                lines.push(
                  `  - 직전 턴: ${prevOut ? formatMdInlineCode(prevOut) : '*(플러그인 입력/동적 메모리 구간 보호를 위해 스니펫 생략)*'}`,
                  `  - 이번 턴: ${currOut ? formatMdInlineCode(currOut) : '*(플러그인 입력/동적 메모리 구간 보호를 위해 스니펫 생략)*'}`
                );
              }
            }
          } else {
            lines.push('  - *(플러그인 입력/동적 메모리 구간 보호를 위해 스니펫 생략)*');
          }
        } else if (!benignNoSnippetCauses.has(t.diff.causeCode)) {
          const prevSafe = safeSlice(redactSensitiveText(fd.prevSnippet || ''), 180);
          const currSafe = safeSlice(redactSensitiveText(fd.currSnippet || ''), 180);
          const isPureSystemDiff =
            (fd.role === 'system' || fd.role === 'tools') &&
            (t.segmentCount || 0) > 1 &&
            t.diff.causeCode !== 'dynamic_memory';
          if (isPureSystemDiff) {
            lines.push(`  - 직전 턴: ${formatMdInlineCode(prevSafe)}`, `  - 이번 턴: ${formatMdInlineCode(currSafe)}`);
          } else {
            // 비-system / 1-seg Squash / 동적 LTM diff는 첫 줄 안전한 구조 헤더·여는 태그만 노출해 180자 본문 유출 원천 봉쇄!
            const effRole = fd.role === 'system' ? 'user' : fd.role;
            const prevOut = isSafeStructuralSnippet(prevSafe, effRole) ? sanitizeStructuralSnippetForExport(prevSafe, effRole) : '';
            const currOut = isSafeStructuralSnippet(currSafe, effRole) ? sanitizeStructuralSnippetForExport(currSafe, effRole) : '';
            if (!prevOut && !currOut) {
              lines.push('  - *(일반 대화 본문 보호를 위해 스니펫 생략)*');
            } else {
              lines.push(
                `  - 직전 턴: ${prevOut ? formatMdInlineCode(prevOut) : '*(일반 대화 본문 보호를 위해 스니펫 생략)*'}`,
                `  - 이번 턴: ${currOut ? formatMdInlineCode(currOut) : '*(일반 대화 본문 보호를 위해 스니펫 생략)*'}`
              );
            }
          }
        } else {
          lines.push('  - *(일반 대화 변동 구간이므로 대화 본문 스니펫 생략)*');
        }
      }

      const shouldShowLayout =
        Array.isArray(t.diff?.segmentMap) &&
        t.diff.segmentMap.length > 0 &&
        (i === 0 || (layoutShownCount < 2 && t.diff?.comparable && (t.diff.prefixMatchPct ?? 100) < 100));
      if (shouldShowLayout) {
        layoutShownCount++;
        const layoutLines = formatSegmentLayoutForExport(t.diff.segmentMap);
        if (layoutLines.length > 0) {
          lines.push('- 프롬프트 세그먼트 배치도:', ...layoutLines);
        }
      }
    }

    if (!isPluginLaneScope && storeRef?.pluginLanes instanceof Map && storeRef.pluginLanes.size > 0) {
      const pSum = computePluginSummaryMetrics(storeRef);
      lines.push(
        '',
        `## 3. 분리된 플러그인 레인 요약 (${pSum.laneCount}개 레인 · 총 지출 ${formatUsd(pSum.totalSpendUsd)})`
      );
      for (const r of pSum.rows) {
        const reasonTag = formatAuxReasonTag(r.auxReason);
        lines.push(
          `- [${redactSensitiveText(r.displayName)}] ${formatMdInlineCode(redactSensitiveText(r.model))} (${r.callCount}회${reasonTag ? ` · 분류=${formatMdInlineCode(reasonTag)}` : ''}) · 실측 ${r.latestHitPct != null ? formatPct(r.latestHitPct) : '-'} · 프리픽스 ${r.latestPrefixPct != null ? formatPct(r.latestPrefixPct) : '-'} · 비용 ${formatUsd(r.spendUsd)} — ${redactSensitiveText(r.keyDiag)}`
        );
      }
      const recentErrors = allItems.filter((h) => h.isError).slice(0, 5);
      if (recentErrors.length > 0) {
        lines.push('', `## 4. 최근 API 오류 요청 (${recentErrors.length}건)`);
        for (const a of recentErrors) {
          const tStr = a.ts ? formatTimeLocal(a.ts) : '이전';
          lines.push(
            `- [${tStr}] 오류(HTTP ${a.status ?? '?'}) · ${formatMdInlineCode(redactSensitiveText(a.model))} (${a.format}, ${maskHostForShare(a.urlHost)}, ~${formatNumber(a.estTokens)} tok) — ${sanitizeCauseLabelForSafeReport(a.diff)}`
          );
        }
      }
    } else if (auxOrError.length > 0) {
      lines.push('', `## 3. 최근 보조 모델 · 오류 요청 (${auxOrError.length}건)`);
      for (const a of auxOrError) {
        const tStr = a.ts ? formatTimeLocal(a.ts) : '이전';
        const kind = a.isError ? `오류(HTTP ${a.status ?? '?'})` : redactSensitiveText(a.laneLabel || '보조');
        const reasonTag = formatAuxReasonTag(a.auxReason);
        lines.push(
          `- [${tStr}] ${kind}${reasonTag ? ` · 분류=${formatMdInlineCode(reasonTag)}` : ''} · ${formatMdInlineCode(redactSensitiveText(a.model))} (${a.format}, ${maskHostForShare(a.urlHost)}, ~${formatNumber(a.estTokens)} tok) — ${sanitizeCauseLabelForSafeReport(a.diff)}`
        );
      }
    }

    return lines.join('\n');
  }

  // =========================================================================
  // 7.5. Gemini 암시적 캐싱 보조 엔진 (Opt-in beforeRequest · Strict Append-Only)
  // =========================================================================

  const MIN_KEEP_CHAT_MSGS = 4;
  const ANCHAN_ASSIST_MEMO_PREFIX = 'anchan_assist_';

  function normalizeCustomLtmRules(raw) {
    const arr = Array.isArray(raw)
      ? raw
      : typeof raw === 'string'
        ? raw.split(/\r?\n/)
        : [];
    const seen = new Set();
    const out = [];
    for (const item of arr) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (!trimmed || trimmed.length < 2) continue;
      const clipped = safeSlice(trimmed, 120);
      const dedupKey = clipped.toLowerCase();
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      out.push(clipped);
      if (out.length >= MAX_CUSTOM_LTM_RULES) break;
    }
    return out;
  }

  function createDefaultAssistConfig() {
    return {
      schemaVersion: 2,
      enabled: false,
      modelScope: 'gemini', // 'gemini' | 'all'
      modules: {
        lorebookAnchor: true,   // M1: 턴-앵커 기반 동적 로어북 Append-Only 승격
        tailRelocation: true,   // M2: Depth 고정 주입 · 동적 장기기억 꼬리 재배치 & 정적 앵커 2,049 억제
        quantizedWindow: true,  // M4: 무권한 청크 단위 슬라이딩 윈도우
        systemFreeze: false,    // M3: [실험적] 시스템 선두 미세변동 동결 + 꼬리 델타 패치
        promoteStaticToSystem: false, // 체크포인트 #1 안전망 (선택 · 기본 OFF): 대형 #2 user #1 정적 설정 -> systemInstruction 승격
      },
      ltmStrategy: 'auto',        // 'auto' | 'tail' | 'smart_split'
      autoDetectUnknownLtm: true, // 미등록 LTM 플러그인 자동 감지 (sys0 후행 추가 · 반복 변동 보조 system)
      customLtmRules: [],         // 사용자 커스텀 장기기억 태그·마커 목록 (줄 단위, 최대 20개)
      inFlightTailYield: false,   // [실험적] 공식 RisuAI live Set 2-Pass 즉시 양보 (기본 OFF)
      windowChunkPct: 20,         // 15 | 20 | 25 | 30
      windowMaxTokens: 0,         // 0 = auto (generationInfo.maxContext / 오버플로 자동 학습)
      systemFreezeMaxDiffPct: 15, // 3..35%
      roomOverrides: {},          // Map<chatKey, { mode: 'force_on' | 'force_off', label, ts }>
    };
  }

  function pruneAssistRoomOverrides(rawMap) {
    if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return {};
    const entries = Object.entries(rawMap)
      .filter(([k, v]) => {
        if (typeof k !== 'string' || !k || !v) return false;
        const mode = typeof v === 'string' ? v : v.mode;
        return mode === 'force_on' || mode === 'force_off';
      })
      .map(([k, v]) => {
        const mode = typeof v === 'string' ? v : v.mode;
        const label = typeof v === 'object' && v.label ? safeSlice(redactSensitiveText(String(v.label)), 40) : '';
        const ts = typeof v === 'object' && Number.isFinite(v.ts) ? v.ts : 0;
        return [k, { mode, label, ts }];
      })
      .sort((a, b) => (b[1].ts || 0) - (a[1].ts || 0))
      .slice(0, MAX_ASSIST_ROOM_OVERRIDES);
    return Object.fromEntries(entries);
  }

  function normalizeAssistConfig(raw) {
    const def = createDefaultAssistConfig();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return def;
    const rawMods = raw.modules && typeof raw.modules === 'object' ? raw.modules : {};
    const chunkRaw = Number.parseInt(String(raw.windowChunkPct ?? 20), 10);
    const windowChunkPct = [15, 20, 25, 30].includes(chunkRaw) ? chunkRaw : 20;
    const maxTokRaw = Number.parseInt(String(raw.windowMaxTokens ?? 0), 10);
    const windowMaxTokens = Number.isFinite(maxTokRaw) && maxTokRaw >= 8000 ? Math.min(2000000, maxTokRaw) : 0;
    const diffPctRaw = Number.parseInt(String(raw.systemFreezeMaxDiffPct ?? 15), 10);
    const systemFreezeMaxDiffPct = Number.isFinite(diffPctRaw) ? Math.max(3, Math.min(35, diffPctRaw)) : 15;
    const ltmStrategy =
      raw.ltmStrategy === 'tail' || raw.ltmStrategy === 'smart_split' || raw.ltmStrategy === 'auto'
        ? raw.ltmStrategy
        : 'auto';
    return {
      schemaVersion: 2,
      enabled: Boolean(raw.enabled),
      modelScope: raw.modelScope === 'all' ? 'all' : 'gemini',
      modules: {
        lorebookAnchor: rawMods.lorebookAnchor !== false,
        tailRelocation: rawMods.tailRelocation !== false,
        quantizedWindow: rawMods.quantizedWindow !== false,
        systemFreeze: Boolean(rawMods.systemFreeze),
        promoteStaticToSystem: Boolean(rawMods.promoteStaticToSystem),
      },
      ltmStrategy,
      autoDetectUnknownLtm: raw.autoDetectUnknownLtm !== false,
      customLtmRules: normalizeCustomLtmRules(raw.customLtmRules),
      inFlightTailYield: Boolean(raw.inFlightTailYield),
      windowChunkPct,
      windowMaxTokens,
      systemFreezeMaxDiffPct,
      roomOverrides: pruneAssistRoomOverrides(raw.roomOverrides),
    };
  }

  function createEmptyChatAssistState() {
    return {
      updatedAt: 0,
      loreLedger: [],
      volatileLoreKeys: [],
      loreKeyChangeCounts: {},
      staticAnchorLedger: [],
      volatileStaticAnchorKeys: [],
      staticAnchorChangeCounts: {},
      staticTailCandidates: {},
      systemPromotionState: null,
      baselinePreChatHashes: null,
      postChatSystemHashes: [],
      postSystemBaselined: false,
      frozenSystemBlocks: null,
      ltmFrozenSlots: {},
      alwaysLoreTracker: {},
      frozenAlwaysLore: {},
      bardWikiStability: {},
      preSysSlotTracker: [],
      sys0SuffixTracker: null,
      preUserSuffixTracker: null,
      lastObservedTurnId: null,
      windowStartChatId: null,
      windowStartChatIndex: null,
      inferredCeilingTokens: null,
      prevTotalBeforeTokens: null,
      prevChatIds: [],
      prevFirstChatId: null,
      prevChatCount: 0,
      prevLastChatId: null,
    };
  }

  const MAX_SMART_SPLIT_ITEMS = 500;

  function normalizeLtmFrozenSlots(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const sorted = Object.entries(raw)
      .filter(
        ([k, v]) =>
          typeof k === 'string' &&
          k &&
          v &&
          typeof v === 'object' &&
          typeof v.baselineText === 'string' &&
          v.baselineText.length > 0 &&
          Array.isArray(v.itemHashes)
      )
      .sort((a, b) => (Number(b[1].updatedAt) || 0) - (Number(a[1].updatedAt) || 0));

    const kept = [];
    let totalRoomBytes = 0;
    for (const [k, v] of sorted) {
      if (kept.length >= MAX_LTM_FROZEN_SLOTS) break;
      const baseText = String(v.baselineText);
      const bLen = utf8ByteLength(baseText);
      if (bLen <= 0 || bLen > MAX_LTM_FROZEN_SLOT_BYTES) continue;
      if (totalRoomBytes + bLen > MAX_LTM_FROZEN_ROOM_BYTES) continue;
      totalRoomBytes += bLen;
      const entry = {
        baselineText: baseText,
        itemHashes: v.itemHashes.filter((h) => typeof h === 'string' && h).slice(0, MAX_SMART_SPLIT_ITEMS),
        itemCount: Number.isInteger(v.itemCount) && v.itemCount > 0 ? v.itemCount : v.itemHashes.length,
        turnsSinceBaseline:
          Number.isInteger(v.turnsSinceBaseline) && v.turnsSinceBaseline >= 0
            ? Math.min(999, v.turnsSinceBaseline)
            : 0,
        updatedAt: Number.isFinite(v.updatedAt) ? v.updatedAt : 0,
      };
      if (typeof v.promotedToPre === 'boolean') entry.promotedToPre = v.promotedToPre;
      if (Number.isInteger(v.missCount) && v.missCount >= 0) entry.missCount = Math.min(99, v.missCount);
      if (typeof v.label === 'string' && v.label) entry.label = safeSlice(redactSensitiveText(v.label), 64);
      if (Number.isInteger(v.stableStreak) && v.stableStreak >= 0) entry.stableStreak = Math.min(99, v.stableStreak);
      if (typeof v.lastSeenHash === 'string' && v.lastSeenHash) entry.lastSeenHash = safeSlice(v.lastSeenHash, 64);
      kept.push([safeSlice(k, 64), entry]);
    }
    return Object.fromEntries(kept);
  }

  function normalizeBardWikiStability(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const entries = Object.entries(raw)
      .filter(
        ([k, v]) =>
          typeof k === 'string' &&
          k &&
          v &&
          typeof v === 'object' &&
          typeof v.hash === 'string' &&
          v.hash
      )
      .sort((a, b) => (Number(b[1].updatedAt) || 0) - (Number(a[1].updatedAt) || 0))
      .slice(0, 8)
      .map(([k, v]) => [
        safeSlice(k, 64),
        {
          hash: safeSlice(String(v.hash), 64),
          stableStreak:
            Number.isFinite(Number(v.stableStreak)) && Number(v.stableStreak) >= 0
              ? Math.min(99, Math.floor(Number(v.stableStreak)))
              : 1,
          updatedAt: Number.isFinite(v.updatedAt) ? v.updatedAt : 0,
        },
      ]);
    return Object.fromEntries(entries);
  }

  function normalizeAlwaysLoreTracker(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const validStates = new Set(['observed', 'tail_stripped', 'delta_frozen']);
    const entries = Object.entries(raw)
      .filter(
        ([k, v]) =>
          typeof k === 'string' &&
          k &&
          v &&
          typeof v === 'object' &&
          typeof v.baselineHash === 'string' &&
          v.baselineHash
      )
      .sort((a, b) => (Number(b[1].updatedAt) || 0) - (Number(a[1].updatedAt) || 0))
      .slice(0, MAX_ALWAYS_TRACKER_SLOTS)
      .map(([k, v]) => [
        safeSlice(k, 80),
        {
          state: validStates.has(v.state) ? v.state : 'observed',
          baselineHash: safeSlice(String(v.baselineHash), 64),
          lastHash: typeof v.lastHash === 'string' && v.lastHash ? safeSlice(v.lastHash, 64) : safeSlice(String(v.baselineHash), 64),
          label: safeSlice(redactSensitiveText(String(v.label || '상시 로어북')), 40),
          turnsSinceBaseline:
            Number.isInteger(v.turnsSinceBaseline) && v.turnsSinceBaseline >= 0
              ? Math.min(999, v.turnsSinceBaseline)
              : 0,
          estTokens:
            Number.isFinite(Number(v.estTokens)) && Number(v.estTokens) >= 0
              ? Math.min(100000, Math.round(Number(v.estTokens)))
              : 0,
          updatedAt: Number.isFinite(v.updatedAt) ? v.updatedAt : 0,
        },
      ]);
    return Object.fromEntries(entries);
  }

  function normalizeFrozenAlwaysLore(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const sorted = Object.entries(raw)
      .filter(
        ([k, v]) =>
          typeof k === 'string' &&
          k &&
          v &&
          typeof v === 'object' &&
          typeof v.baselineText === 'string' &&
          v.baselineText.length > 0 &&
          utf8ByteLength(v.baselineText) <= MAX_FROZEN_ALWAYS_SLOT_BYTES
      )
      .sort((a, b) => (Number(b[1].updatedAt) || 0) - (Number(a[1].updatedAt) || 0));
    const kept = [];
    let totalBytes = 0;
    for (const [k, v] of sorted) {
      if (kept.length >= MAX_FROZEN_ALWAYS_SLOTS) break;
      const bLen = utf8ByteLength(v.baselineText);
      if (totalBytes + bLen > MAX_FROZEN_ALWAYS_TOTAL_BYTES) continue;
      totalBytes += bLen;
      kept.push([
        safeSlice(k, 80),
        {
          baselineText: String(v.baselineText),
          baselineHash: fullHashWithLen(v.baselineText),
          label: safeSlice(redactSensitiveText(String(v.label || '상시 로어북')), 40),
          turnsSinceBaseline:
            Number.isInteger(v.turnsSinceBaseline) && v.turnsSinceBaseline >= 0
              ? Math.min(999, v.turnsSinceBaseline)
              : 0,
          updatedAt: Number.isFinite(v.updatedAt) ? v.updatedAt : 0,
        },
      ]);
    }
    return Object.fromEntries(kept);
  }

  function normalizePreSysSlotTracker(raw) {
    if (!Array.isArray(raw)) return [];
    return raw
      .slice(0, 16)
      .map((item) => {
        if (!item || typeof item !== 'object' || typeof item.hash !== 'string') return null;
        return {
          hash: item.hash,
          prevLen: Number.isFinite(item.prevLen) ? Math.max(0, Math.floor(item.prevLen)) : 0,
          prevHead: typeof item.prevHead === 'string' ? safeSlice(item.prevHead, 120) : '',
          mutCount: Number.isFinite(item.mutCount) ? Math.max(0, Math.min(50, Math.floor(item.mutCount))) : 0,
          stableStreak: Number.isFinite(item.stableStreak) ? Math.max(0, Math.min(10, Math.floor(item.stableStreak))) : 0,
          promoted: Boolean(item.promoted),
        };
      })
      .filter(Boolean);
  }

  function normalizeSys0SuffixTracker(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const prefixLen = Number.isInteger(raw.prefixLen) && raw.prefixLen >= 0 ? raw.prefixLen : 0;
    const prefixHash = typeof raw.prefixHash === 'string' ? raw.prefixHash : '';
    const prevSuffixHash = typeof raw.prevSuffixHash === 'string' ? raw.prevSuffixHash : '';
    const confirmCount = Number.isFinite(raw.confirmCount) ? Math.max(0, Math.min(99, Math.floor(raw.confirmCount))) : 0;
    const tailBaseLen = Number.isInteger(raw.tailBaseLen) && raw.tailBaseLen >= 0 ? raw.tailBaseLen : 0;
    const tailBaseHash = typeof raw.tailBaseHash === 'string' ? raw.tailBaseHash : '';
    const prevText = typeof raw.prevText === 'string' && raw.prevText.length <= 40000 ? raw.prevText : null;
    if (!prefixHash && !prevText) return null;
    return {
      prefixLen,
      prefixHash,
      prevSuffixHash,
      confirmCount,
      tailBaseLen,
      tailBaseHash,
      prevText,
    };
  }

  function normalizePreUserSuffixTracker(raw) {
    const base = normalizeSys0SuffixTracker(raw);
    if (!base) return null;
    const targetOrigIdx =
      Number.isInteger(raw.targetOrigIdx) && raw.targetOrigIdx >= 0 ? Math.min(1000, raw.targetOrigIdx) : -1;
    return {
      ...base,
      targetOrigIdx,
    };
  }

  function normalizeChatAssistState(raw) {
    const base = createEmptyChatAssistState();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
    const isFullHash = (h) => typeof h === 'string' && /^\d+:[0-9a-f]{8}$/.test(h);
    const loreLedger = Array.isArray(raw.loreLedger)
      ? raw.loreLedger
          .filter(
            (e) =>
              e &&
              typeof e === 'object' &&
              typeof e.anchorId === 'string' &&
              e.anchorId &&
              typeof e.key === 'string' &&
              e.key &&
              typeof e.text === 'string' &&
              e.text
          )
          .slice(0, MAX_LORE_ANCHORS)
          .map((e) => ({
            anchorId: String(e.anchorId),
            position: e.position === 'after' ? 'after' : 'before',
            key: String(e.key),
            label: safeSlice(redactSensitiveText(String(e.label || '')), 40),
            hash: isFullHash(e.hash) ? e.hash : fullHashWithLen(e.text),
            text: String(e.text),
            updatedFrom: typeof e.updatedFrom === 'string' ? e.updatedFrom : null,
          }))
      : [];
    const volatileLoreKeys = Array.isArray(raw.volatileLoreKeys)
      ? [...new Set(raw.volatileLoreKeys.filter((k) => typeof k === 'string' && k))].slice(-32)
      : [];
    const loreKeyChangeCounts = {};
    if (raw.loreKeyChangeCounts && typeof raw.loreKeyChangeCounts === 'object' && !Array.isArray(raw.loreKeyChangeCounts)) {
      let added = 0;
      for (const [k, v] of Object.entries(raw.loreKeyChangeCounts)) {
        if (!k || added >= 64) break;
        const n = Number.parseInt(String(v), 10);
        if (Number.isFinite(n) && n > 0) {
          loreKeyChangeCounts[k] = Math.min(99, n);
          added++;
        }
      }
    }
    const baselinePreChatHashes = Array.isArray(raw.baselinePreChatHashes)
      ? raw.baselinePreChatHashes.filter((h) => typeof h === 'string').slice(0, 32)
      : null;
    const postChatSystemHashes = Array.isArray(raw.postChatSystemHashes)
      ? raw.postChatSystemHashes
          .slice(0, 16)
          .map((item) => {
            if (typeof item === 'string') return { hash: item, isDynamic: false, stableStreak: 0 };
            if (item && typeof item === 'object' && typeof item.hash === 'string') {
              const streak = Number.isFinite(item.stableStreak) ? Math.max(0, Math.min(10, Math.floor(item.stableStreak))) : 0;
              return { hash: item.hash, isDynamic: Boolean(item.isDynamic), stableStreak: streak };
            }
            return null;
          })
          .filter(Boolean)
      : [];
    const frozenSystemBlocks = Array.isArray(raw.frozenSystemBlocks)
      ? raw.frozenSystemBlocks
          .filter((b) => b && typeof b === 'object' && typeof b.text === 'string')
          .slice(0, 8)
          .map((b) => ({
            hash: isFullHash(b.hash) ? b.hash : fullHashWithLen(b.text),
            text: String(b.text),
            ...(b.role === 'user' || b.role === 'system' ? { role: b.role } : {}),
            ...(Number.isInteger(b.origIdx) && b.origIdx >= 0 ? { origIdx: b.origIdx } : {}),
          }))
      : null;
    const staticAnchorLedger = Array.isArray(raw.staticAnchorLedger)
      ? raw.staticAnchorLedger
          .filter(
            (e) =>
              e &&
              typeof e === 'object' &&
              typeof e.key === 'string' &&
              e.key &&
              typeof e.text === 'string' &&
              e.text
          )
          .slice(-MAX_STATIC_ANCHORS)
          .map((e) => ({
            key: safeSlice(String(e.key), 96),
            label: safeSlice(redactSensitiveText(String(e.label || '정적 규칙')), 40),
            hash: typeof e.hash === 'string' && e.hash ? e.hash : fullHashWithLen(e.text),
            text: String(e.text),
            placement: e.placement === 'turn' ? 'turn' : 'pre',
            anchorId: typeof e.anchorId === 'string' && e.anchorId ? e.anchorId : null,
            position: e.position === 'after' ? 'after' : 'before',
            source: safeSlice(String(e.source || 'static'), 32),
            estTokens:
              Number.isFinite(Number(e.estTokens)) && Number(e.estTokens) > 0
                ? Math.round(Number(e.estTokens))
                : estimateTokens(e.text),
            missCount: Number.isFinite(Number(e.missCount)) ? Math.max(0, Math.min(99, Math.floor(Number(e.missCount)))) : 0,
            lastSeenTurnId: typeof e.lastSeenTurnId === 'string' && e.lastSeenTurnId ? safeSlice(e.lastSeenTurnId, 64) : null,
          }))
      : [];
    const volatileStaticAnchorKeys = Array.isArray(raw.volatileStaticAnchorKeys)
      ? [...new Set(raw.volatileStaticAnchorKeys.filter((k) => typeof k === 'string' && k))].slice(-32)
      : [];
    const staticAnchorChangeCounts = {};
    if (
      raw.staticAnchorChangeCounts &&
      typeof raw.staticAnchorChangeCounts === 'object' &&
      !Array.isArray(raw.staticAnchorChangeCounts)
    ) {
      let added = 0;
      for (const [k, v] of Object.entries(raw.staticAnchorChangeCounts)) {
        if (!k || added >= 64) break;
        const n = Number.parseInt(String(v), 10);
        if (Number.isFinite(n) && n > 0) {
          staticAnchorChangeCounts[k] = Math.min(99, n);
          added++;
        }
      }
    }
    const staticTailCandidates = {};
    if (
      raw.staticTailCandidates &&
      typeof raw.staticTailCandidates === 'object' &&
      !Array.isArray(raw.staticTailCandidates)
    ) {
      let added = 0;
      for (const [h, meta] of Object.entries(raw.staticTailCandidates)) {
        if (!h || added >= 32 || !meta || typeof meta !== 'object') continue;
        const cnt = Number.parseInt(String(meta.seenCount ?? 1), 10);
        staticTailCandidates[safeSlice(h, 64)] = {
          seenCount: Number.isFinite(cnt) && cnt > 0 ? Math.min(99, cnt) : 1,
          lastTurnId: typeof meta.lastTurnId === 'string' && meta.lastTurnId ? safeSlice(meta.lastTurnId, 64) : null,
        };
        added++;
      }
    }
    const rawSysPromo =
      raw.systemPromotionState && typeof raw.systemPromotionState === 'object' && !Array.isArray(raw.systemPromotionState)
        ? raw.systemPromotionState
        : null;
    const systemPromotionState = rawSysPromo
      ? {
          promotedHashes: Array.isArray(rawSysPromo.promotedHashes)
            ? rawSysPromo.promotedHashes.filter((h) => typeof h === 'string' && h).slice(0, 8)
            : [],
          promotedSig: typeof rawSysPromo.promotedSig === 'string' ? safeSlice(rawSysPromo.promotedSig, 64) : '',
          lastTurnId:
            typeof rawSysPromo.lastTurnId === 'string' && rawSysPromo.lastTurnId
              ? safeSlice(rawSysPromo.lastTurnId, 64)
              : null,
          mutCount: Number.isFinite(Number(rawSysPromo.mutCount))
            ? Math.max(0, Math.min(50, Math.floor(Number(rawSysPromo.mutCount))))
            : 0,
          stableStreak: Number.isFinite(Number(rawSysPromo.stableStreak))
            ? Math.max(0, Math.min(50, Math.floor(Number(rawSysPromo.stableStreak))))
            : 0,
          autoRolledBack: Boolean(rawSysPromo.autoRolledBack),
          rollbackReason:
            typeof rawSysPromo.rollbackReason === 'string' ? safeSlice(redactSensitiveText(rawSysPromo.rollbackReason), 120) : '',
          ...(Array.isArray(rawSysPromo.promotedOrigIndices)
            ? {
                promotedOrigIndices: rawSysPromo.promotedOrigIndices
                  .filter((n) => Number.isInteger(n) && n >= 0)
                  .slice(0, 8),
              }
            : {}),
          ...(Number.isFinite(Number(rawSysPromo.stabilizeResyncCount)) && Number(rawSysPromo.stabilizeResyncCount) > 0
            ? {
                stabilizeResyncCount: Math.max(0, Math.min(10, Math.floor(Number(rawSysPromo.stabilizeResyncCount)))),
              }
            : {}),
        }
      : null;
    return {
      updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
      loreLedger,
      volatileLoreKeys,
      loreKeyChangeCounts,
      staticAnchorLedger,
      volatileStaticAnchorKeys,
      staticAnchorChangeCounts,
      staticTailCandidates,
      systemPromotionState,
      baselinePreChatHashes,
      postChatSystemHashes,
      postSystemBaselined:
        typeof raw.postSystemBaselined === 'boolean' ? raw.postSystemBaselined : postChatSystemHashes.length > 0,
      frozenSystemBlocks: frozenSystemBlocks && frozenSystemBlocks.length > 0 ? frozenSystemBlocks : null,
      ltmFrozenSlots: normalizeLtmFrozenSlots(raw.ltmFrozenSlots),
      alwaysLoreTracker: normalizeAlwaysLoreTracker(raw.alwaysLoreTracker),
      frozenAlwaysLore: normalizeFrozenAlwaysLore(raw.frozenAlwaysLore),
      bardWikiStability: normalizeBardWikiStability(raw.bardWikiStability),
      preSysSlotTracker: normalizePreSysSlotTracker(raw.preSysSlotTracker),
      sys0SuffixTracker: normalizeSys0SuffixTracker(raw.sys0SuffixTracker),
      preUserSuffixTracker: normalizePreUserSuffixTracker(raw.preUserSuffixTracker),
      lastObservedTurnId: typeof raw.lastObservedTurnId === 'string' && raw.lastObservedTurnId ? raw.lastObservedTurnId : null,
      windowStartChatId: typeof raw.windowStartChatId === 'string' && raw.windowStartChatId ? raw.windowStartChatId : null,
      windowStartChatIndex: Number.isInteger(raw.windowStartChatIndex) && raw.windowStartChatIndex >= 0 ? raw.windowStartChatIndex : null,
      inferredCeilingTokens:
        Number.isFinite(raw.inferredCeilingTokens) && raw.inferredCeilingTokens >= 4000
          ? Math.round(raw.inferredCeilingTokens)
          : null,
      prevTotalBeforeTokens:
        Number.isFinite(raw.prevTotalBeforeTokens) && raw.prevTotalBeforeTokens > 0
          ? Math.round(raw.prevTotalBeforeTokens)
          : null,
      prevChatIds: Array.isArray(raw.prevChatIds)
        ? raw.prevChatIds.filter((x) => typeof x === 'string' && x).slice(-40)
        : [],
      prevFirstChatId: typeof raw.prevFirstChatId === 'string' && raw.prevFirstChatId ? raw.prevFirstChatId : null,
      prevChatCount: Number.isInteger(raw.prevChatCount) && raw.prevChatCount >= 0 ? raw.prevChatCount : 0,
      prevLastChatId: typeof raw.prevLastChatId === 'string' && raw.prevLastChatId ? raw.prevLastChatId : null,
    };
  }

  function cloneChatAssistState(st) {
    const s = normalizeChatAssistState(st);
    const ltmSlotsCopy = {};
    for (const [k, v] of Object.entries(s.ltmFrozenSlots || {})) {
      ltmSlotsCopy[k] = {
        ...v,
        itemHashes: Array.isArray(v.itemHashes) ? [...v.itemHashes] : [],
      };
    }
    const staticCandCopy = {};
    for (const [k, v] of Object.entries(s.staticTailCandidates || {})) {
      staticCandCopy[k] = { ...v };
    }
    const alwaysTrackerCopy = {};
    for (const [k, v] of Object.entries(s.alwaysLoreTracker || {})) {
      alwaysTrackerCopy[k] = { ...v };
    }
    const frozenAlwaysCopy = {};
    for (const [k, v] of Object.entries(s.frozenAlwaysLore || {})) {
      frozenAlwaysCopy[k] = { ...v };
    }
    const bwStabCopy = {};
    for (const [k, v] of Object.entries(s.bardWikiStability || {})) {
      bwStabCopy[k] = { ...v };
    }
    return {
      updatedAt: s.updatedAt,
      loreLedger: s.loreLedger.map((e) => ({ ...e })),
      volatileLoreKeys: [...s.volatileLoreKeys],
      loreKeyChangeCounts: { ...s.loreKeyChangeCounts },
      staticAnchorLedger: (s.staticAnchorLedger || []).map((e) => ({ ...e })),
      volatileStaticAnchorKeys: [...(s.volatileStaticAnchorKeys || [])],
      staticAnchorChangeCounts: { ...(s.staticAnchorChangeCounts || {}) },
      staticTailCandidates: staticCandCopy,
      systemPromotionState: s.systemPromotionState
        ? {
            ...s.systemPromotionState,
            promotedHashes: [...(s.systemPromotionState.promotedHashes || [])],
            ...(Array.isArray(s.systemPromotionState.promotedOrigIndices)
              ? { promotedOrigIndices: [...s.systemPromotionState.promotedOrigIndices] }
              : {}),
          }
        : null,
      baselinePreChatHashes: s.baselinePreChatHashes ? [...s.baselinePreChatHashes] : null,
      postChatSystemHashes: s.postChatSystemHashes.map((p) => ({ ...p })),
      postSystemBaselined: Boolean(s.postSystemBaselined),
      frozenSystemBlocks: s.frozenSystemBlocks ? s.frozenSystemBlocks.map((b) => ({ ...b })) : null,
      ltmFrozenSlots: ltmSlotsCopy,
      alwaysLoreTracker: alwaysTrackerCopy,
      frozenAlwaysLore: frozenAlwaysCopy,
      bardWikiStability: bwStabCopy,
      preSysSlotTracker: s.preSysSlotTracker.map((p) => ({ ...p })),
      sys0SuffixTracker: s.sys0SuffixTracker ? { ...s.sys0SuffixTracker } : null,
      preUserSuffixTracker: s.preUserSuffixTracker ? { ...s.preUserSuffixTracker } : null,
      lastObservedTurnId: s.lastObservedTurnId,
      windowStartChatId: s.windowStartChatId,
      windowStartChatIndex: s.windowStartChatIndex,
      inferredCeilingTokens: s.inferredCeilingTokens,
      prevTotalBeforeTokens: s.prevTotalBeforeTokens,
      prevChatIds: [...s.prevChatIds],
      prevFirstChatId: s.prevFirstChatId,
      prevChatCount: s.prevChatCount,
      prevLastChatId: s.prevLastChatId,
    };
  }

  function utf8ByteLength(str) {
    const s = String(str ?? '');
    let bytes = 0;
    for (let i = 0; i < s.length; i++) {
      const code = s.charCodeAt(i);
      if (code < 0x80) {
        bytes += 1;
      } else if (code < 0x800) {
        bytes += 2;
      } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) {
        const next = s.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          bytes += 4;
          i++;
          continue;
        }
        bytes += 3;
      } else {
        bytes += 3;
      }
    }
    return bytes;
  }

  function trimAssistStateMapForStorage(chatStatesMapOrObj, maxBytes) {
    const capBytes = typeof maxBytes === 'number' && maxBytes > 4096 ? maxBytes : MAX_ASSIST_STORAGE_BYTES;
    const rawEntries =
      chatStatesMapOrObj instanceof Map
        ? [...chatStatesMapOrObj.entries()]
        : chatStatesMapOrObj && typeof chatStatesMapOrObj === 'object'
          ? Object.entries(chatStatesMapOrObj)
          : [];
    let ordered = rawEntries
      .filter(([k, v]) => typeof k === 'string' && k && v && typeof v === 'object')
      .map(([k, v]) => {
        const cloned = cloneChatAssistState(v);
        // 저장소 비대화 방지: 확정된 sys0SuffixTracker / preUserSuffixTracker는 원문 prevText 제거(해시+길이만 영구 보존)
        if (cloned.sys0SuffixTracker && cloned.sys0SuffixTracker.confirmCount >= 2) {
          cloned.sys0SuffixTracker.prevText = null;
        }
        if (cloned.preUserSuffixTracker && cloned.preUserSuffixTracker.confirmCount >= 2) {
          cloned.preUserSuffixTracker.prevText = null;
        }
        return [k, cloned];
      })
      .sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0))
      .slice(0, MAX_ASSIST_CHATS);

    const measure = () => utf8ByteLength(JSON.stringify(Object.fromEntries(ordered)));
    if (measure() <= capBytes) return Object.fromEntries(ordered);

    // Step 0: 다른 방(i >= 1)의 frozenAlwaysLore / ltmFrozenSlots / 초대형 frozenSystemBlocks(> 20 KB) 먼저 정리하고,
    // 현재 방(index 0)은 초대형 frozenSystemBlocks(> 20 KB)와 suffixTracker.prevText만 정리 (활성 방 ltmFrozenSlots / frozenAlwaysLore는 타 방 축출 전까지 끝까지 보호!)
    for (let i = ordered.length - 1; i >= 1 && measure() > capBytes; i--) {
      ordered[i][1].frozenAlwaysLore = {};
      if (Array.isArray(ordered[i][1].frozenSystemBlocks) && ordered[i][1].frozenSystemBlocks.length > 0) {
        if (utf8ByteLength(JSON.stringify(ordered[i][1].frozenSystemBlocks)) > 20000) {
          ordered[i][1].frozenSystemBlocks = null;
        }
      }
      ordered[i][1].ltmFrozenSlots = {};
      ordered[i][1].staticTailCandidates = {};
      ordered[i][1].bardWikiStability = {};
      if (ordered[i][1].sys0SuffixTracker) ordered[i][1].sys0SuffixTracker.prevText = null;
      if (ordered[i][1].preUserSuffixTracker) ordered[i][1].preUserSuffixTracker.prevText = null;
    }
    if (ordered.length >= 1 && measure() > capBytes && Array.isArray(ordered[0][1].frozenSystemBlocks)) {
      if (utf8ByteLength(JSON.stringify(ordered[0][1].frozenSystemBlocks)) > 20000) {
        ordered[0][1].frozenSystemBlocks = null;
      }
    }
    if (ordered.length >= 1 && measure() > capBytes && ordered[0][1].sys0SuffixTracker) {
      ordered[0][1].sys0SuffixTracker.prevText = null;
    }
    if (ordered.length >= 1 && measure() > capBytes && ordered[0][1].preUserSuffixTracker) {
      ordered[0][1].preUserSuffixTracker.prevText = null;
    }
    // 1단계: 오래된 방(i >= 1)부터 loreLedger / staticAnchorLedger 축소 (현재 방 index 0 원장 보호 + 앞단 앵커 보존)
    for (let i = ordered.length - 1; i >= 1 && measure() > capBytes; i--) {
      ordered[i][1].staticAnchorLedger = [];
    }
    for (let i = ordered.length - 1; i >= 1 && measure() > capBytes; i--) {
      const st = ordered[i][1];
      if (st.loreLedger.length > 10) {
        st.loreLedger = st.loreLedger.slice(0, 10);
      }
    }
    // 2단계: 오래된 방의 frozenSystemBlocks 정리 (최신 1개 방은 보존 시도)
    for (let i = ordered.length - 1; i >= 1 && measure() > capBytes; i--) {
      ordered[i][1].frozenSystemBlocks = null;
      ordered[i][1].loreLedger = [];
    }
    // 3단계: 오래된 방 자체를 축출
    while (ordered.length > 1 && measure() > capBytes) {
      ordered.pop();
    }
    // 4단계: 단일 방(ordered.length === 1)이 한도를 초과하면 가장 오래된 슬롯부터 순차 축출 -> loreLedger / staticAnchorLedger pop() -> frozenSystemBlocks null
    if (ordered.length === 1 && measure() > capBytes) {
      const st = ordered[0][1];
      st.staticTailCandidates = {};
      st.bardWikiStability = {};
      if (measure() > capBytes && st.frozenAlwaysLore && typeof st.frozenAlwaysLore === 'object') {
        const alwaysByOldest = Object.entries(st.frozenAlwaysLore).sort(
          (a, b) => (Number(a[1]?.updatedAt) || 0) - (Number(b[1]?.updatedAt) || 0)
        );
        for (const [k] of alwaysByOldest) {
          if (measure() <= capBytes) break;
          delete st.frozenAlwaysLore[k];
        }
      }
      if (measure() > capBytes && st.ltmFrozenSlots && typeof st.ltmFrozenSlots === 'object') {
        const ltmByOldest = Object.entries(st.ltmFrozenSlots).sort(
          (a, b) => (Number(a[1]?.updatedAt) || 0) - (Number(b[1]?.updatedAt) || 0)
        );
        for (const [k] of ltmByOldest) {
          if (measure() <= capBytes) break;
          delete st.ltmFrozenSlots[k];
        }
      }
      while (st.loreLedger.length > 0 && measure() > capBytes) {
        st.loreLedger.pop();
      }
      while (Array.isArray(st.staticAnchorLedger) && st.staticAnchorLedger.length > 0 && measure() > capBytes) {
        st.staticAnchorLedger.pop();
      }
      if (measure() > capBytes) {
        st.frozenSystemBlocks = null;
      }
    }
    return Object.fromEntries(ordered);
  }

  function getAssistFixRecommendation(causeCode) {
    switch (String(causeCode || '')) {
      case 'lorebook_cbs_mutated':
        return {
          moduleKey: 'lorebookAnchor',
          moduleName: '턴-앵커 · 상시 동적 CBS 로어북 보정 (M1)',
          experimental: false,
          desc: '상시 로어북 내부의 CBS 변수 변동 구간을 크기에 따라 꼬리 분리 또는 스냅샷 델타로 자동 고정해 앞쪽 프리픽스 깨짐을 차단합니다.',
        };
      case 'injected_before_cache':
      case 'removed_block':
        return {
          moduleKey: 'lorebookAnchor',
          moduleName: '턴-앵커 로어북 Append-Only 승격',
          experimental: false,
          desc: '키워드/조건부 동적 로어북을 처음 발동한 턴 앵커에 고정해 앞쪽 프리픽스 깨짐을 차단합니다.',
        };
      case 'gemini_deadzone_overflow':
        return {
          moduleKey: 'tailRelocation',
          moduleName: '정적 앵커 승격 · 2,049 데드존 억제 (M2)',
          experimental: false,
          desc: '턴 간 불변인 정적 규칙·설정 카드를 최초 1회 앞단 고정 영역에 앵커링해 매 턴 꼬리를 2,049 토큰 미만으로 억제합니다. 대형 user #1 설정 블록이 있다면 체크포인트 #1 승격 옵션도 함께 검토하세요.',
        };
      case 'depth_shifted':
      case 'dynamic_memory':
        return {
          moduleKey: 'tailRelocation',
          moduleName: 'Depth 주입·장기기억 꼬리 재배치 & 정적 앵커',
          experimental: false,
          desc: '대화 중간을 밀고 다니는 Depth 블록·장기기억을 분리하고, 불변 정적 카드는 앞단에 1회 앵커링해 Gemini 4 2,049 토큰 데드존을 방지합니다.',
        };
      case 'sliding_window':
        return {
          moduleKey: 'quantizedWindow',
          moduleName: '청크 단위 슬라이딩 윈도우',
          experimental: false,
          desc: '매 턴 1~2개씩 잘려 캐시가 전멸하는 대신 청크 단위로 한 번에 정리해 15~20턴 캐시를 유지합니다.',
        };
      case 'dynamic_macro':
      case 'system_changed':
        return {
          moduleKey: 'systemFreeze',
          moduleName: '시스템 선두 미세변동 동결 [실험적]',
          experimental: true,
          desc: '선두 시스템의 소폭 변동(시간·변수 등)을 기준선에 동결하고 바뀐 값만 꼬리 델타 패치로 전달합니다.',
        };
      default:
        return null;
    }
  }

  function detectAssistConflict(messages, opts) {
    const type = opts?.type;
    if (type !== 'model') {
      return {
        passthrough: true,
        reason: 'non_model_type',
        label: `보조 요청(${String(type || 'unknown')}) 자동 패스스루`,
      };
    }
    if (!Array.isArray(messages) || messages.length === 0) {
      return { passthrough: true, reason: 'empty_messages', label: '빈 메시지 배열' };
    }

    const segments = [];
    let totalChars = 0;
    let assistantTurns = 0;
    let hasMainChatMarkers = false;

    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      if (!m || typeof m !== 'object') continue;
      const memo = typeof m.memo === 'string' ? m.memo : '';
      const text = typeof m.content === 'string' ? m.content : flattenContentValue(m.content).text;

      if (memo === 'NewChat' || m.removable === true) {
        hasMainChatMarkers = true;
      }

      if (memo.startsWith(ANCHAN_ASSIST_MEMO_PREFIX)) {
        return { passthrough: true, reason: 'already_assisted', label: '이미 보정된 요청 재진입 방지' };
      }

      if (
        memo === 'luchan_cast' ||
        memo === 'luchan_tail' ||
        memo === 'luchan_turn_sep' ||
        memo === 'luchan_prefill' ||
        text.includes('<!-- luchan:cast') ||
        text.includes('<!-- luchan:tail') ||
        text === '[Next speaker turn]' ||
        text.includes('[Knowledge Boundary]')
      ) {
        return {
          passthrough: true,
          reason: 'conflict_luchan',
          label: '그룹챗 매니저 루쨩 릴레이 감지 — 자동 패스스루',
        };
      }

      if (
        m.__tokensaverPdf ||
        Array.isArray(m.__tokensaverSourceMessageIndexes) ||
        /<turn_reference\s+id="\d+">/i.test(text) ||
        text.includes('<pm-pdf>') ||
        text.includes('<pdf_context version="1">') ||
        text.includes('[PDF document 1]')
      ) {
        return {
          passthrough: true,
          reason: 'conflict_tokensaver',
          label: 'TokenSaver 이어붙이기/PDF 감지 — 자동 패스스루',
        };
      }

      const role = String(m.role || 'user');
      if (role === 'assistant' || role === 'model') assistantTurns++;
      totalChars += text.length;
      // RisuAI 메인 채팅의 자체 supaMemory/hypaMemory 블록은 보조 플러그인 헤더 오탐에서 제외
      if (memo !== 'supaMemory' && memo !== 'hypaMemory') {
        segments.push({ index: i, role, text });
      }
    }

    if (opts?.luchanLeaseActive) {
      return {
        passthrough: true,
        reason: 'conflict_luchan',
        label: '그룹챗 매니저 루쨩 활성 리스 감지 — 자동 패스스루',
      };
    }

    if (opts?.hasActiveExplicitCache) {
      return {
        passthrough: true,
        reason: 'explicit_cache_active',
        label: '명시적 캐시(cachedContent) 활성 채팅 — 자동 패스스루',
      };
    }

    if (segments.length > 0) {
      const instText = extractInstructionText(segments);
      const explicitCheck = detectExplicitPluginPrompt(segments, totalChars, assistantTurns, instText);
      if (explicitCheck.matched && (!hasMainChatMarkers || explicitCheck.atByte0)) {
        return {
          passthrough: true,
          reason: 'aux_plugin_prompt',
          label: '보조 플러그인 프롬프트 감지 — 자동 패스스루',
        };
      }
    }

    return { passthrough: false, reason: null, label: '' };
  }

  function classifyModelFamilyForAssist(model, format) {
    const m = String(model || '').trim();
    const f = String(format || 'unknown').trim().toLowerCase();
    // 1) 명시적 non-Gemini 모델명(Vertex 위 Claude, gpt-4o, kimi, glm, gemma 등)을 format(vertex/google)보다 먼저 판별!
    const isKnownNonGemini =
      f === 'anthropic' ||
      /(?:^|[/:_.\s-])(?:claude|opus|sonnet|haiku|gpt[-_]?\d+[a-z0-9]*|o[134](?=$|[_.-])|chatgpt|deepseek|grok|llama|mistral|qwen|command-r|kimi|glm[-_]?\d|gemma[-_]?\d)(?=$|[0-9/:_.\s-])/i.test(
        m
      );
    if (isKnownNonGemini) {
      return { isGemini: false, isKnownNonGemini: true, confidence: 'known_non_gemini' };
    }
    // 2) RisuAI 내부 모델 ID (google_gemini_2_5_pro, vertex_gemini_3_pro, gemini_4_carbon 등 '_' 구분 포함) 지원
    // google/vertex 포맷은 모델명이 비어 있거나 gemini 패턴일 때만 Gemini로 분류
    const isGeminiModel = /(?:^|[/:_.\s-])gemini(?=$|[0-9/:_.\s-])/i.test(m);
    const isGemini =
      f === 'gemini' ||
      f === 'gemini_interactions' ||
      isGeminiModel ||
      ((f === 'google' || f === 'vertex') && !m);
    if (isGemini) {
      return { isGemini: true, isKnownNonGemini: false, confidence: 'known_gemini' };
    }
    return { isGemini: false, isKnownNonGemini: false, confidence: 'unknown' };
  }

  function resolveAssistModelContext(store, chatKey, chatObj, runtimeHints) {
    const safeKey = String(chatKey || 'default');
    const mainList = Array.isArray(store?.mainHistory) ? store.mainHistory : [];
    const chatEntry = mainList.find((h) => h && !h.isError && h.isLikelyMain && h.chatKey === safeKey) || null;
    const globalEntry = mainList.find((h) => h && !h.isError && h.isLikelyMain) || null;

    // chat.message의 generationInfo에서 model과 maxContext를 무권한(db 불필요)으로 추출
    let genInfoModel = '';
    let detectedMaxContext = null;
    const msgs = Array.isArray(chatObj?.message) ? chatObj.message : [];
    for (let i = msgs.length - 1; i >= Math.max(0, msgs.length - 16); i--) {
      const gi = msgs[i]?.generationInfo;
      if (!gi || typeof gi !== 'object') continue;
      if (!genInfoModel && typeof gi.model === 'string' && gi.model.trim()) {
        genInfoModel = gi.model.trim();
      }
      if (detectedMaxContext == null && Number.isFinite(Number(gi.maxContext)) && Number(gi.maxContext) >= 4096) {
        detectedMaxContext = Math.round(Number(gi.maxContext));
      }
      if (genInfoModel && detectedMaxContext != null) break;
    }

    const hintModel = typeof runtimeHints?.modelHint === 'string' ? runtimeHints.modelHint.trim() : '';
    const hintFormatRaw = typeof runtimeHints?.formatHint === 'string' ? runtimeHints.formatHint.trim().toLowerCase() : '';
    const hintMaxCtx =
      Number.isFinite(Number(runtimeHints?.maxContextHint)) && Number(runtimeHints.maxContextHint) >= 4096
        ? Math.round(Number(runtimeHints.maxContextHint))
        : null;
    if (detectedMaxContext == null && hintMaxCtx != null) {
      detectedMaxContext = hintMaxCtx;
    }

    const inferFormatFromHint = (modelStr, rawFmt) => {
      if (/(?:^|[/:_.\s-])(?:claude|opus|sonnet|haiku)(?=$|[0-9/:_.\s-])/i.test(modelStr)) return 'anthropic';
      if (/(?:^|[/:_.\s-])gemini(?=$|[0-9/:_.\s-])/i.test(modelStr)) return 'gemini';
      if (rawFmt === 'anthropic' || rawFmt === 'anthropiclegacy' || rawFmt.includes('claude')) return 'anthropic';
      if (rawFmt === 'gemini' || rawFmt.includes('gemini')) return 'gemini';
      if ((rawFmt === 'google' || rawFmt === 'googlecloud' || rawFmt === 'vertex') && !modelStr) return 'gemini';
      return 'unknown';
    };

    const hintFormat = inferFormatFromHint(hintModel, hintFormatRaw);
    const effectiveHintFormat = hintFormat !== 'unknown' ? hintFormat : hintFormatRaw;
    const hintFam = classifyModelFamilyForAssist(hintModel, effectiveHintFormat);
    const normModelKey = (s) => String(s || '').trim().toLowerCase();
    const isOpaqueCustomSlotId = /^(?:xcustom|custom|plugin|reverse[_-]?proxy|proxy|openrouter):::\S+$/i.test(hintModel);
    const isGenericModelPlaceholder =
      !isOpaqueCustomSlotId &&
      /^(?:custom(?:\d+|[\s(_:/-].*)?|plugin(?:[\s(_:/-].*)?|reverse[\s_-]?proxy(?:[\s(_:/-].*)?|openrouter(?:[\s(_:/-].*)?|proxy(?:[\s(_:/-].*)?|oai2?|unknown|default|auto|none|model|api)$/i.test(
        hintModel
      );
    const hasDefinitiveRuntimeHint =
      Boolean(hintModel || hintFormatRaw) &&
      !(isGenericModelPlaceholder && hintFormat === 'unknown') &&
      (hintFam.confidence === 'known_gemini' || hintFam.confidence === 'known_non_gemini');
    const normEntryModel = (m) => {
      const s = normalizeResponseModelName(m || '').toLowerCase();
      return s && s !== 'unknown' ? s : '';
    };
    const findInheritedObservedHint = (baseEntry, restrictChatKey) => {
      if (!baseEntry) return '';
      if (baseEntry.observedModelHint) return baseEntry.observedModelHint;
      const baseModelNorm = normEntryModel(baseEntry.model);
      if (!baseModelNorm) return '';
      let seenBase = false;
      for (const h of mainList) {
        if (!h || h.isError || !h.isLikelyMain) continue;
        if (restrictChatKey && h.chatKey !== restrictChatKey) continue;
        if (!seenBase) {
          if (h === baseEntry) seenBase = true;
          else continue;
        }
        const hModelNorm = normEntryModel(h.model);
        // 중간에 다른 모델/포맷으로 전환된 이력이 있으면 과거 힌트 계승을 즉시 중단!
        if (hModelNorm !== baseModelNorm || h.format !== baseEntry.format) {
          break;
        }
        if (h.observedModelHint) {
          return h.observedModelHint;
        }
      }
      return '';
    };
    const effectiveChatObservedHint = findInheritedObservedHint(chatEntry, safeKey);
    const effectiveGlobalObservedHint = findInheritedObservedHint(globalEntry, globalEntry?.chatKey || '');

    const matchesChatObservedHint = Boolean(
      hintModel && effectiveChatObservedHint && normModelKey(hintModel) === normModelKey(effectiveChatObservedHint)
    );
    const hasChatObservedHintMismatch = Boolean(
      hintModel && effectiveChatObservedHint && normModelKey(hintModel) !== normModelKey(effectiveChatObservedHint)
    );
    const hasDistinctUnclassifiedRuntimeModel =
      Boolean(hintModel) &&
      !isGenericModelPlaceholder &&
      !matchesChatObservedHint &&
      (hasChatObservedHintMismatch ||
        (!isOpaqueCustomSlotId &&
          Boolean(chatEntry?.model && chatEntry.model !== 'unknown') &&
          normModelKey(hintModel) !== normModelKey(chatEntry.model)));

    const genInfoFormat = genInfoModel ? inferFormatFromHint(genInfoModel, '') : 'unknown';
    const genInfoFam = genInfoModel ? classifyModelFamilyForAssist(genInfoModel, genInfoFormat) : { confidence: 'unknown' };
    const hasDefinitiveGenInfo =
      Boolean(genInfoModel) &&
      (genInfoFam.confidence === 'known_gemini' || genInfoFam.confidence === 'known_non_gemini');
    const hasDistinctUnclassifiedVsGenInfo =
      Boolean(hintModel) &&
      !isGenericModelPlaceholder &&
      Boolean(genInfoModel) &&
      normModelKey(hintModel) !== normModelKey(genInfoModel);

    const globalHasModel = Boolean(
      globalEntry && (globalEntry.format !== 'unknown' || (globalEntry.model && globalEntry.model !== 'unknown'))
    );
    const globalFam = globalHasModel
      ? classifyModelFamilyForAssist(
          globalEntry.model && globalEntry.model !== 'unknown' ? globalEntry.model : '',
          globalEntry.format || 'unknown'
        )
      : { confidence: 'unknown' };
    const matchesGlobalObservedHint = Boolean(
      hintModel && effectiveGlobalObservedHint && normModelKey(hintModel) === normModelKey(effectiveGlobalObservedHint)
    );
    const hasGlobalObservedHintMismatch = Boolean(
      hintModel && effectiveGlobalObservedHint && normModelKey(hintModel) !== normModelKey(effectiveGlobalObservedHint)
    );
    const hasDistinctUnclassifiedVsGlobal =
      Boolean(hintModel) &&
      !isGenericModelPlaceholder &&
      !matchesGlobalObservedHint &&
      (hasGlobalObservedHintMismatch ||
        (!isOpaqueCustomSlotId &&
          Boolean(globalEntry?.model && globalEntry.model !== 'unknown') &&
          normModelKey(hintModel) !== normModelKey(globalEntry.model)));
    const matchHintEntry = (h) =>
      Boolean(
        h &&
          !h.isError &&
          h.isLikelyMain &&
          h.observedModelHint &&
          normModelKey(h.observedModelHint) === normModelKey(hintModel) &&
          (h.format !== 'unknown' || (h.model && h.model !== 'unknown'))
      );
    // mainList는 최신순(unshift)이므로 커스텀 슬롯이 다른 모델로 재설정된 경우에도 가장 최신 관측 매핑을 즉시 반영!
    const hintMatchedEntry =
      hintModel && !isGenericModelPlaceholder ? mainList.find((h) => matchHintEntry(h)) || null : null;

    let model = '';
    let format = 'unknown';
    let source = 'none';

    // 실시간 CBS가 명확한 모델 패밀리(known_gemini / known_non_gemini) 또는 구 히스토리와 다른 새 모델명을 알려주면 즉시 우선 반영
    // 반대로 커스텀 프로바이더가 'reverse_proxy'/'custom'/'plugin', 불투명 커스텀 슬롯 ID(xcustom:::...), 또는 직전 턴과 동일한 커스텀 별칭을 반환하면 chat_history/hint_history/global_history로 안전 폴백
    if (hasDefinitiveRuntimeHint) {
      model = hintModel;
      format =
        hintFormat !== 'unknown'
          ? hintFormat
          : hintFam.isGemini
            ? 'gemini'
            : hintFormatRaw === 'anthropic'
              ? 'anthropic'
              : 'unknown';
      source = 'runtime_cbs';
    } else if (hasDistinctUnclassifiedRuntimeModel) {
      if (hintMatchedEntry) {
        model = hintMatchedEntry.model && hintMatchedEntry.model !== 'unknown' ? hintMatchedEntry.model : '';
        format = hintMatchedEntry.format || 'unknown';
        source = 'hint_history';
      } else {
        model = hintModel;
        format = hintFormat;
        source = 'runtime_cbs';
      }
    } else if (chatEntry && (chatEntry.format !== 'unknown' || (chatEntry.model && chatEntry.model !== 'unknown'))) {
      model = chatEntry.model && chatEntry.model !== 'unknown' ? chatEntry.model : '';
      format = chatEntry.format || 'unknown';
      source = 'chat_history';
    } else if (hintMatchedEntry) {
      model = hintMatchedEntry.model && hintMatchedEntry.model !== 'unknown' ? hintMatchedEntry.model : '';
      format = hintMatchedEntry.format || 'unknown';
      source = 'hint_history';
    } else if (
      globalHasModel &&
      (globalFam.confidence === 'known_gemini' || globalFam.confidence === 'known_non_gemini') &&
      !hasDistinctUnclassifiedVsGlobal
    ) {
      model = globalEntry.model && globalEntry.model !== 'unknown' ? globalEntry.model : '';
      format = globalEntry.format || 'unknown';
      source = 'global_history';
    } else if (hasDefinitiveGenInfo && !hasDistinctUnclassifiedVsGenInfo) {
      model = genInfoModel;
      format = genInfoFormat;
      source = 'generation_info';
    } else if (genInfoModel && !hasDistinctUnclassifiedVsGenInfo) {
      model = genInfoModel;
      format = genInfoFormat;
      source = 'generation_info';
    } else if (hintModel || hintFormatRaw) {
      model = hintModel;
      format = hintFormat;
      source = 'runtime_cbs';
    } else if (globalHasModel) {
      model = globalEntry.model && globalEntry.model !== 'unknown' ? globalEntry.model : '';
      format = globalEntry.format || 'unknown';
      source = 'global_history';
    }

    const fam = classifyModelFamilyForAssist(model, format);
    const prevModelNorm = chatEntry?.model ? normalizeResponseModelName(chatEntry.model).toLowerCase() : '';
    const currModelNorm = model ? normalizeResponseModelName(model).toLowerCase() : '';
    const switchedModelViaCbs =
      (source === 'runtime_cbs' || source === 'hint_history') &&
      Boolean(prevModelNorm && prevModelNorm !== 'unknown' && currModelNorm && currModelNorm !== prevModelNorm);
    const hasActiveExplicitCache = Boolean(chatEntry && chatEntry.hasExplicitCache && fam.isGemini && !switchedModelViaCbs);

    return {
      model,
      format,
      source,
      isGemini: fam.isGemini,
      isKnownNonGemini: fam.isKnownNonGemini,
      confidence: fam.confidence,
      hasActiveExplicitCache,
      detectedMaxContext,
    };
  }

  function evaluateAssistEligibility(assistConfig, chatKey, modelCtx) {
    const cfg = normalizeAssistConfig(assistConfig);
    const safeKey = String(chatKey || 'default');
    const override = cfg.roomOverrides && cfg.roomOverrides[safeKey] ? cfg.roomOverrides[safeKey] : null;
    const roomMode = override && (override.mode === 'force_on' || override.mode === 'force_off') ? override.mode : 'inherit';

    if (!cfg.enabled) {
      return { active: false, reason: 'master_off', label: '보정 OFF', roomMode };
    }
    if (roomMode === 'force_off') {
      return { active: false, reason: 'room_force_off', label: '이 방에서 꺼짐 (방별 설정)', roomMode };
    }
    if (roomMode === 'force_on') {
      return {
        active: true,
        reason: 'room_force_on',
        label: `이 방 강제 ON${modelCtx?.model ? ` (${safeSlice(modelCtx.model, 24)})` : ''}`,
        roomMode,
      };
    }
    if (cfg.modelScope === 'all') {
      return {
        active: true,
        reason: 'scope_all',
        label: `활성 · 모든 모델${modelCtx?.model ? ` (${safeSlice(modelCtx.model, 24)})` : ''}`,
        roomMode,
      };
    }
    // modelScope === 'gemini'
    if (modelCtx?.confidence === 'known_gemini') {
      return {
        active: true,
        reason: 'gemini_matched',
        label: `활성 · Gemini (${safeSlice(modelCtx.model || modelCtx.format || 'gemini', 24)})`,
        roomMode,
      };
    }
    if (modelCtx?.confidence === 'known_non_gemini') {
      return {
        active: false,
        reason: 'non_gemini_skipped',
        label: `비-Gemini 스킵 (${safeSlice(modelCtx.model || modelCtx.format || 'non-gemini', 24)})`,
        roomMode,
      };
    }
    return {
      active: false,
      reason: 'model_unknown_wait',
      label: '모델 감지 대기 (1턴 후 자동 판별 · 이 방 강제 ON 가능)',
      roomMode,
    };
  }

  function removeSpansPreservingSeam(text, rawSpans) {
    const src = String(text ?? '');
    if (!src || !Array.isArray(rawSpans) || rawSpans.length === 0) return src;
    const valid = rawSpans
      .filter((sp) => sp && Number.isFinite(sp.start) && Number.isFinite(sp.end) && sp.end > sp.start)
      .map((sp) => ({
        start: Math.max(0, Math.min(src.length, Math.floor(sp.start))),
        end: Math.max(0, Math.min(src.length, Math.floor(sp.end))),
      }))
      .sort((a, b) => a.start - b.start || a.end - b.end);
    if (valid.length === 0) return src;

    // 중첩 스팬 병합
    const merged = [valid[0]];
    for (let i = 1; i < valid.length; i++) {
      const cur = valid[i];
      const prev = merged[merged.length - 1];
      if (cur.start <= prev.end) {
        if (cur.end > prev.end) prev.end = cur.end;
      } else {
        merged.push(cur);
      }
    }

    const eol = src.includes('\r\n') ? '\r\n' : '\n';
    const countLineBreaks = (s) => {
      const m = s.match(/\r\n|\r|\n/g);
      return m ? m.length : 0;
    };

    let out = src;
    for (let i = merged.length - 1; i >= 0; i--) {
      const { start, end } = merged[i];
      const before = out.slice(0, start);
      const after = out.slice(end);
      // 줄바꿈과 함께 존재하는 들여쓰기 공백 전용 줄([ \t]*(?:\r\n|\r|\n))까지 일관되게 정리
      const bTrim = before.replace(/(?:(?:\r\n|\r|\n)[ \t]*)+$/, '');
      const aTrim = after.replace(/^(?:[ \t]*(?:\r\n|\r|\n))+/, '');
      const bNl = countLineBreaks(before.slice(bTrim.length));
      const aNl = countLineBreaks(after.slice(0, after.length - aTrim.length));
      if (!bTrim.trim()) {
        out = aTrim;
      } else if (!aTrim.trim()) {
        out = bTrim;
      } else if (bNl > 0 || aNl > 0) {
        // RisuAI 로어북 내부(\n)·인접 섹션(\n\n)·3줄 개행(\n\n\n) 경계 보존 (최대 3줄 캡)
        out = bTrim + eol.repeat(Math.min(3, Math.max(bNl, aNl))) + aTrim;
      } else {
        out = bTrim + aTrim;
      }
    }
    return out;
  }

  function escapeRegExpLiteral(str) {
    return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function parseCustomLtmRules(rawRules) {
    const normalized = normalizeCustomLtmRules(rawRules);
    const parsed = [];
    for (const raw of normalized) {
      // 1) 명시적 시작 :: 끝 구분자 쌍 (리터럴 indexOf 탐색 -> ReDoS 0%)
      const pairSepIdx = raw.indexOf('::');
      if (pairSepIdx > 0) {
        const startLit = raw.slice(0, pairSepIdx).trim();
        const endLit = raw.slice(pairSepIdx + 2).trim();
        if (startLit.length >= 2 && endLit.length >= 2) {
          parsed.push({
            kind: 'pair',
            raw,
            start: startLit,
            end: endLit,
            label: safeSlice(startLit.replace(/^[<\[#\s]+|[>\]\s]+$/g, '') || 'Custom LTM', 32),
            probe: startLit,
          });
          continue;
        }
      }
      // 2) XML 태그명 (<my_memory> 또는 <기억>)
      const xmlMatch = raw.match(/^<\s*([^\s<>\/"'=][^<>\/"'=]{0,48})\s*>(?:\s*\.\.\.\s*<\/\1\s*>)?$/);
      if (xmlMatch) {
        const tag = xmlMatch[1].trim();
        if (tag.length >= 2) {
          parsed.push({
            kind: 'xml',
            raw,
            tag,
            label: safeSlice(tag, 32),
            probe: `<${tag}`,
          });
          continue;
        }
      }
      // 3) 브래킷 태그 ([MyMemory] 또는 [Dusk.memory])
      const bracketMatch = raw.match(/^\[\s*([^\]\r\n]{2,64})\s*\]$/);
      if (bracketMatch && !bracketMatch[1].trim().startsWith('/')) {
        const inner = bracketMatch[1].trim();
        parsed.push({
          kind: 'bracket',
          raw,
          inner,
          open: `[${inner}]`,
          close: `[/${inner}]`,
          label: safeSlice(inner, 32),
          probe: `[${inner}`,
        });
        continue;
      }
      // 4) 일반 헤더 프리픽스 (예: ### Past Recall 또는 MEMORY_START:)
      parsed.push({
        kind: 'prefix',
        raw,
        prefix: raw,
        label: safeSlice(raw.replace(/^#+\s*/, ''), 32) || 'Custom LTM',
        probe: raw,
      });
    }
    return parsed;
  }

  function hasAc2PdfTransportMarker(text) {
    return /\[Archive\s*Center:\s*records\s+of\s+earlier\s+turns[^\r\n\]]*\|\s*ac2-pdf:[a-z0-9-]+\s*\]/i.test(String(text || ''));
  }

  function extractProtectedStaticSpans(text) {
    const s = String(text || '');
    if (!s) return [];
    const spans = [];
    const patterns = [
      /\[LIBRA PROMPT CACHE STABLE EVIDENCE START\][\s\S]*?\[LIBRA PROMPT CACHE STABLE EVIDENCE END\]/gi,
      /\[HAYAKU_CACHE_STATIC_START[^\r\n\]]*\][\s\S]*?\[HAYAKU_CACHE_STATIC_END\]/gi,
      /\[An-chan Static\][\s\S]*?\[\/An-chan Static\]/gi,
      /<!--\s*anchan:static\s*-->[\s\S]*?<!--\s*\/anchan:static\s*-->/gi,
    ];
    for (const re of patterns) {
      let m;
      while ((m = re.exec(s)) !== null) {
        spans.push({ start: m.index, end: m.index + m[0].length });
      }
    }
    // Archive Center 2 v1.5.0 PDF 전송 블록이 system[0] 중간에 삽입된 경우에도 섹션 전체 보호
    const ac2PdfRe = /(?:^|\n)([ \t]*\[Archive\s*Center:\s*records\s+of\s+earlier\s+turns[^\r\n\]]*\|\s*ac2-pdf:[a-z0-9-]+\s*\])/gi;
    let pm;
    while ((pm = ac2PdfRe.exec(s)) !== null) {
      const start = pm.index + (pm[0].length - pm[1].length);
      const afterHead = pm.index + pm[0].length;
      const tail = s.slice(afterHead);
      const nextStop = tail.match(/\n(?=(?:#{1,4}\s+|\[(?:LIBRA|HAYAKU|GRADIA|Memory|FLASHBACK|VERBATIM|An-chan|Archive\s*Center)\b|<[A-Za-z가-힣_][A-Za-z0-9가-힣 _-]*>))/i);
      const end = nextStop ? afterHead + nextStop.index : s.length;
      spans.push({ start, end });
    }
    return spans.sort((a, b) => a.start - b.start);
  }

  function isCachePinnedStaticText(text) {
    const trimmed = String(text || '').trim();
    if (!trimmed) return false;
    // Archive Center 2 v1.5.0 PDF 전송 블록은 bodyIntercepter가 markedText 원문 그대로 PDF로 치환해야 하므로 원형 보존
    if (/^\[Archive\s*Center:\s*records\s+of\s+earlier\s+turns[^\r\n\]]*\|\s*ac2-pdf:[a-z0-9-]+\s*\]/i.test(trimmed)) {
      return true;
    }
    const protectedSpans = extractProtectedStaticSpans(trimmed);
    if (protectedSpans.length > 0) {
      // 닫힌 보호 스팬 뒤에 다른 동적 LTM이 이어져 있으면 전체를 스킵하지 않고 2B 인라인 추출이 보호 스팬만 피해 처리하도록 false 반환!
      return !removeSpansPreservingSeam(trimmed, protectedSpans).trim();
    }
    // 닫힘 태그가 없는 단독 캐시 정적 헤더 폴백
    return /^\[(?:LIBRA PROMPT CACHE STABLE EVIDENCE START|HAYAKU_CACHE_STATIC_START)\b/i.test(trimmed);
  }

  function isLikelySystemDirectiveParagraph(para) {
    const t = String(para || '').trim();
    if (!t) return false;
    return /^(?:you\s+are\b|act\s+as\b|always\b|never\b|write\b|respond\b|follow\b|roleplay\b|describe\b|keep\b|do\s+not\b|maintain\b|narrate\b|your\s+(?:role|job|task|goal)\b|당신은\b|너는\b|항상\b|절대\b|규칙\b|지침\b|시스템\s*지시)/i.test(
      t
    );
  }

  function isLikelyStaticCardBlock(text) {
    const t = String(text || '').trim();
    if (!t) return false;
    if (isLikelySystemDirectiveParagraph(t)) return true;
    return /^(?:#{1,4}\s*)?(?:\[?(?:Character(?:\s+Description|\s+Profile|\s+Card|\s+Info)?|User\s+Persona|Persona|Scenario|World(?:\s+Info|\s+Setting)?|Main\s+Prompt|System\s+Prompt|Global\s+Note|Rules|Instructions|Guidelines|Style\s+Guide|캐릭터\s*(?:설명|프로필|설정)|페르소나|유저\s*페르소나|세계관|시나리오)\b)/i.test(
      t
    );
  }

  function isMutableLtmDirective(text, label) {
    const lbl = String(label || '').toLowerCase();
    if (
      /narrative\s+guide|turn\s+planner|current_turn_brief|sga\s+draft|current\s+stage|npc\/world\s+candidate|state_packet|active\s+scene\s+head|활성\s*장면\s*헤드|side-write|active\s+continuity|packet\s+(?:shape|write)|continuity\s+context/i.test(
        lbl
      )
    ) {
      return true;
    }
    const s = String(text || '');
    if (
      /^\[Archive\s*Center:\s*narrative\s+guide\b/i.test(s.trim()) ||
      /<LIBRA_CURRENT_TURN_BRIEF\b/i.test(s) ||
      /^<<<\s*HAYAKU_STATE_PACKET_START\s*>>>/i.test(s.trim()) ||
      /^\[(?:LIBRA\s+(?:TURN\s+PLANNER|SGA\s+DRAFT|CURRENT\s+STAGE)|GRADIA\s+NPC\/WORLD\s+CANDIDATE|HAYAKU\s+(?:ACTIVE\s+SCENE\s+HEAD|활성\s*장면\s*헤드|SIDE-WRITE\s+FINAL\s+REMINDER|CONTINUITY\s+CONTEXT|RUNTIME\s+PACKET\s+SHAPE|PACKET\s+WRITE)|ACTIVE\s+CONTINUITY\s+EVIDENCE)\b/i.test(
        s.trim()
      )
    ) {
      return true;
    }
    // JevArchive [Memory] 안에 Director 힌트나 Keep in the next reply 지시문이 있으면 턴 변동 지시로 분류
    if (/^\[Memory\]/i.test(s.trim()) && /(?:^|\n)(?:Director:|Keep in the next reply\b)/i.test(s)) {
      return true;
    }
    return false;
  }

  const BARDWIKI_LEAD_RE = /(?:^|\n)[ \t]*Narrative continuity:[ \t]*(?:\n|$)/;
  const BARDWIKI_BODY_ANCHOR_RE =
    /(?:^|\n)[ \t]*(?:-\s+Treat retrieved sources as evidence\b|Relevant narrative memory:[ \t]*(?:\n|$)|Current narrative baseline:[ \t]*(?:\n|$)|Wiki preset response guidance:[ \t]*(?:\n|$)|-\s+\[source\s+"narrative-memory:)/;
  const BARDWIKI_NARRATIVE_KIND_RE =
    /(?:^|\n)[ \t]*(?:Relevant narrative memory:[ \t]*(?:\n|$)|Current narrative baseline:[ \t]*(?:\n|$)|-\s+\[source\s+"narrative-memory:)/;

  function looksLikeBardWikiBlock(text) {
    const s = String(text || '').replace(/\r\n?/g, '\n');
    if (s.length < 32) return false;
    return BARDWIKI_LEAD_RE.test(s) && BARDWIKI_BODY_ANCHOR_RE.test(s);
  }

  function classifyBardWikiSlotKind(text) {
    const s = String(text || '').replace(/\r\n?/g, '\n');
    return BARDWIKI_NARRATIVE_KIND_RE.test(s) ? 'narrative' : 'required';
  }

  function splitLtmEntries(text, splittableKind) {
    const raw = String(text || '').trim();
    if (!raw) return [];
    const kind = splittableKind || 'auto';

    // 0) BardWiki / RisuBard 공개 와이어 포맷 (Narrative continuity + - [source "..."] 엔트리)
    if (kind === 'bardwiki_sources' || (kind === 'auto' && looksLikeBardWikiBlock(raw))) {
      const lines = raw.replace(/\r\n?/g, '\n').split('\n');
      const items = [];
      let cur = [];
      const topSecRe = /^(?:Narrative continuity:|Wiki preset response guidance:|Current narrative baseline:)\s*$/;
      const memHeaderRe = /^Relevant narrative memory:\s*$/;
      const sourceStartRe = /^-\s+\[source\s+"[^"\r\n]+"\]/;
      const flushCur = () => {
        const chunk = cur.join('\n').trim();
        if (chunk) items.push(chunk);
        cur = [];
      };
      for (let i = 0; i < lines.length; i++) {
        const ln = lines[i];
        const t = ln.trim();
        if (sourceStartRe.test(t)) {
          flushCur();
          cur = [ln];
          continue;
        }
        if (topSecRe.test(t)) {
          if (cur.length > 0) flushCur();
          cur = [ln];
          continue;
        }
        if (memHeaderRe.test(t)) {
          // 단독 서브헤더는 별도 아이템으로 카운트하지 않고 현재 헤더 섹션에 유지 (1-source 블록이 >=3으로 오분류되는 것 방지)
          cur.push(ln);
          continue;
        }
        cur.push(ln);
      }
      flushCur();
      if (items.length > 0) return items;
    }

    // 1) HypaPlus XML 노드 (<사건 ...>...</사건>, <사실 ...>...</사실>, 영문 속성형 <event time=...> / <facts ...>)
    if (
      kind === 'xml_nodes' ||
      (kind === 'auto' && /^<(?:(?:사건|사실)\b|(?:event|facts?)\s+(?:time|시간|location|장소|characters|인물|아는_인물)=)/i.test(raw))
    ) {
      const items = [];
      const re =
        /<(사건|사실)(?:\s[^>\r\n]*)?>[\s\S]*?<\/\1>|<(event|facts?)\s+(?:time|시간|location|장소|characters|인물|아는_인물)=[^>\r\n]*>[\s\S]*?<\/\2>/gi;
      let m;
      while ((m = re.exec(raw)) !== null) {
        const piece = m[0].trim();
        if (piece) items.push(piece);
      }
      if (items.length > 0) return items;
    }

    // 2) HypaPlus 레거시 브래킷 노드 ([기억: time=...], [사실: time=...]) — 선형 O(n) ReDoS-safe
    if (kind === 'hypaplus_legacy' || (kind === 'auto' && /^\[(?:기억|사실):\s*time=/i.test(raw))) {
      const items = [];
      const re = /\[(?:기억|사실):\s*time=[^\[\]]{1,4000}\]/gi;
      let m;
      while ((m = re.exec(raw)) !== null) {
        const piece = m[0].trim();
        if (piece) items.push(piece);
      }
      if (items.length > 0) return items;
    }

    // 3) Archive Center 2 records of earlier turns
    if (kind === 'ac2_lines' || (kind === 'auto' && /^\[Archive\s*Center:\s*records\s+of\s+earlier\s+turns\b/i.test(raw))) {
      const lines = raw.replace(/\r\n?/g, '\n').split('\n');
      const items = [];
      let cur = [];
      for (let i = 1; i < lines.length; i++) {
        const ln = lines[i];
        const t = ln.trim();
        if (!t) {
          if (cur.length > 0) {
            items.push(cur.join('\n').trim());
            cur = [];
          }
          continue;
        }
        if (/^(?:-\s*)?(?:\(T\d+\b|\[T\d+\b|<turn_reference\b)/i.test(t) && cur.length > 0) {
          items.push(cur.join('\n').trim());
          cur = [ln];
        } else {
          cur.push(ln);
        }
      }
      if (cur.length > 0) items.push(cur.join('\n').trim());
      return items.filter(Boolean);
    }

    // 4) XML/브래킷 쌍 태그 언랩 후 빈 줄(\n\n) 단락 분할 (순정 HypaV3/HypaV2 다중 XML · Prompt Template innerFormat 래핑 · LIBRA/JevArchive/HAYAKU 등)
    const splitParagraphOrList = (chunkStr) => {
      const t = String(chunkStr || '').trim();
      if (!t) return [];
      const ps = t
        .split(/(?:\r?\n)(?:[ \t]*\r?\n)+/)
        .map((p) => p.trim())
        .filter(Boolean);
      if (ps.length >= 2) return ps;
      const ls = t
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      if (ls.length >= 4 && ls.filter((l) => /^(?:[-*•·]\s|\d+[.)]\s|\[#?\d+\]|\(T\d+)/.test(l)).length >= 3) {
        return ls;
      }
      return ps;
    };

    const knownXmlRe =
      /<(Past\s+Events\s+Summary|Past\s+Events\s+Details|Previous\s+Conversation|hypamemory|supamemory|long_term_memory|memory_summary|archive_center|LIBRA_CLASSIC_RECALL|GRADIA_EXTERNAL_EVIDENCE)\b[^>]*>([\s\S]*?)<\/\1>/gi;
    // 순정 RisuAI(memory 카드 미사용)는 HypaV3/V2의 <Past Events Summary>를 <Previous Conversation>으로 이중 래핑함 -> 최대 2단 언랩!
    const unwrapKnownXml = (src, depth) => {
      const re = new RegExp(knownXmlRe.source, 'gi');
      const chunks = [];
      let xm;
      while ((xm = re.exec(src)) !== null) {
        const innerXml = String(xm[2] || '').trim();
        if (!innerXml) continue;
        if (depth < 2) {
          const nested = unwrapKnownXml(innerXml, depth + 1);
          if (nested.length > 0) {
            chunks.push(...nested);
            continue;
          }
        }
        chunks.push(innerXml);
      }
      return chunks;
    };
    const unwrappedXmlChunks = unwrapKnownXml(raw, 0);
    if (unwrappedXmlChunks.length > 0) {
      const xmlExtracted = [];
      for (const ch of unwrappedXmlChunks) {
        xmlExtracted.push(...splitParagraphOrList(ch));
      }
      if (xmlExtracted.length > 0) return xmlExtracted;
    }

    const knownBracketRe =
      /\[(Memory|FLASHBACK\s+EVIDENCE|VECTOR\s+RAG\s+MEMORY|VERBATIM\s+PAST\s+EVIDENCE|HAYAKU\s+PACKET\s+MEMORY|HAYAKU\s+RAW\s+SOURCE\s+(?:ATTACHMENT|TIMELINE))\]([\s\S]*?)\[\/\1\]/gi;
    const bracketExtracted = [];
    let bm;
    while ((bm = knownBracketRe.exec(raw)) !== null) {
      bracketExtracted.push(...splitParagraphOrList(bm[2]));
    }
    if (bracketExtracted.length > 0) return bracketExtracted;

    let inner = raw;
    const genericOuterXml = raw.match(/^<([^\s<>\/"'=][^<>\/"'=]{1,48})(?:\s[^>\r\n]*)?>([\s\S]*)<\/\1>$/);
    if (genericOuterXml && !genericOuterXml[2].includes(`</${genericOuterXml[1]}>`)) {
      inner = genericOuterXml[2].trim();
    }
    if (!inner) return [];
    return splitParagraphOrList(inner);
  }

  function scanHeaderSectionEnd(rest, continuationRe, sectionHeaderRe, hardLineStopRe) {
    let relEnd = rest.length;
    const blankRe = /(?:\r?\n)(?:[ \t]*\r?\n)+/g;
    let bm;
    while ((bm = blankRe.exec(rest)) !== null) {
      const beforeBlank = rest.slice(0, bm.index).trim();
      const afterBlank = rest.slice(bm.index + bm[0].length).replace(/^[ \t]+/, '');
      if (!afterBlank) {
        relEnd = bm.index;
        break;
      }
      if (!beforeBlank) {
        if (sectionHeaderRe.test(afterBlank) || isLikelySystemDirectiveParagraph(afterBlank)) {
          relEnd = bm.index;
          break;
        }
        continue;
      }
      if (!continuationRe || !continuationRe.test(afterBlank)) {
        relEnd = bm.index;
        break;
      }
    }
    const hardM = hardLineStopRe.exec(rest.slice(0, relEnd));
    if (hardM && hardM.index < relEnd) {
      relEnd = hardM.index;
    }
    return relEnd;
  }

  function extractInlineLtmSpans(text, opts) {
    const s = String(text || '');
    if (!s || s.length < 16) return [];
    const customRulesRaw = Array.isArray(opts) ? opts : opts?.customRules;
    const pairedOnly = Boolean(opts && !Array.isArray(opts) && opts.pairedOnly);
    const protectedSpans = extractProtectedStaticSpans(s);
    const spans = [];

    const overlapsProtectedOrExisting = (start, end) =>
      protectedSpans.some((p) => start < p.end && end > p.start) ||
      spans.some((sp) => start < sp.end && end > sp.start);

    const pushSpan = (sp) => {
      if (!sp || sp.end <= sp.start) return;
      if (overlapsProtectedOrExisting(sp.start, sp.end)) return;
      spans.push(sp);
    };

    const isAtLineStart = (idx) => {
      let p = idx - 1;
      while (p >= 0 && (s.charCodeAt(p) === 32 || s.charCodeAt(p) === 9)) p--;
      if (p < 0 || s.charCodeAt(p) === 10 || s.charCodeAt(p) === 13) return true;
      // RisuAI google.ts가 system 메시지를 user 세그먼트에 병합할 때 붙이는 줄 선두 "system:" 접두사 허용
      if (p >= 6 && s.charCodeAt(p) === 58 && s.slice(p - 6, p).toLowerCase() === 'system') {
        let q = p - 7;
        while (q >= 0 && (s.charCodeAt(q) === 32 || s.charCodeAt(q) === 9)) q--;
        return q < 0 || s.charCodeAt(q) === 10 || s.charCodeAt(q) === 13;
      }
      return false;
    };

    const isAtXmlTagStart = (idx) => {
      if (isAtLineStart(idx)) return true;
      // 인접 XML 태그 직후(예: <Previous Conversation><Past Events Summary>, </사건><사실 ...>) 허용
      let p = idx - 1;
      while (p >= 0 && (s.charCodeAt(p) === 32 || s.charCodeAt(p) === 9)) p--;
      return p >= 0 && s.charCodeAt(p) === 62; // '>'
    };

    const advanceToInnermostOpen = (innerRe, fromIdx, closeStart, initStart, initAttrs, acceptCandidate) => {
      let start = initStart;
      let attrs = initAttrs;
      innerRe.lastIndex = fromIdx;
      let innerM;
      while ((innerM = innerRe.exec(s)) !== null && innerM.index < closeStart) {
        const candAttrs = innerM[1] || '';
        if (!acceptCandidate || acceptCandidate(innerM.index, candAttrs)) {
          start = innerM.index;
          attrs = candAttrs;
        }
        if (innerM[0].length === 0) innerRe.lastIndex++;
      }
      return { start, attrs };
    };

    // 1) 명시적 XML 쌍 태그 장기기억 블록 (순정 HypaV3/V2/Supa + LIBRA/GRADIA)
    const pairedXmlRe =
      /<(Past\s+Events\s+Summary|Past\s+Events\s+Details|Previous\s+Conversation|hypamemory|supamemory|long_term_memory|memory_summary|archive_center|LIBRA_CLASSIC_RECALL|LIBRA_CURRENT_TURN_BRIEF|GRADIA_EXTERNAL_EVIDENCE)\b([^>]*)>[\s\S]*?<\/\1>/gi;
    let m;
    while ((m = pairedXmlRe.exec(s)) !== null) {
      const end = m.index + m[0].length;
      const openTagEnd = m.index + m[1].length + (m[2] || '').length + 2;
      const closeStart = end - (m[1].length + 3);
      const innerOpenRe = new RegExp(`<${escapeRegExpLiteral(m[1])}\\b([^>]*)>`, 'gi');
      const adj = advanceToInnermostOpen(innerOpenRe, openTagEnd, closeStart, m.index, m[2] || '', (idx) => isAtXmlTagStart(idx));
      if (!isAtXmlTagStart(adj.start)) {
        pairedXmlRe.lastIndex = openTagEnd;
        continue;
      }
      const chunk = s.slice(adj.start, end).trim();
      if (chunk.length >= 16) {
        const tagName = m[1].trim();
        const isBrief = /^LIBRA_CURRENT_TURN_BRIEF$/i.test(tagName);
        pushSpan({
          start: adj.start,
          end,
          label: tagName,
          text: chunk,
          splittableKind: isBrief ? null : 'paragraphs',
          isMutableDirective: isBrief,
          isPaired: true,
        });
      }
      if (adj.start > m.index) {
        pairedXmlRe.lastIndex = openTagEnd;
      }
    }

    // 2) HypaPlus v1.1.0 XML 노드 (<사건 ...>, <사실 ...>, 영문 속성형 <event time=...>, <facts ...>) 인접 연속 묶음
    const hypaPlusXmlRe =
      /<(사건|사실)(\s[^>\r\n]*)?>[\s\S]*?<\/\1>|<(event|facts?)(\s+(?:time|시간|location|장소|characters|인물|아는_인물)=[^>\r\n]*)>[\s\S]*?<\/\3>/gi;
    const hpNodes = [];
    while ((m = hypaPlusXmlRe.exec(s)) !== null) {
      const isKrTag = Boolean(m[1]);
      const tagName = m[1] || m[3];
      const initAttrs = (isKrTag ? m[2] : m[4]) || '';
      const end = m.index + m[0].length;
      const openTagEnd = m.index + tagName.length + initAttrs.length + 2;
      const closeStart = end - (tagName.length + 3);
      const innerRe = isKrTag
        ? new RegExp(`<${tagName}(\\s[^>\\r\\n]*)?>`, 'gi')
        : new RegExp(`<${tagName}(\\s+(?:time|시간|location|장소|characters|인물|아는_인물)=[^>\\r\\n]*)>`, 'gi');
      const adj = advanceToInnermostOpen(innerRe, openTagEnd, closeStart, m.index, initAttrs, (idx) => isAtXmlTagStart(idx));
      if (!isAtXmlTagStart(adj.start)) {
        hypaPlusXmlRe.lastIndex = openTagEnd;
        continue;
      }
      if (!overlapsProtectedOrExisting(adj.start, end) && !hpNodes.some((n) => adj.start < n.end && end > n.start)) {
        hpNodes.push({ start: adj.start, end });
      }
      if (adj.start > m.index) {
        hypaPlusXmlRe.lastIndex = openTagEnd;
      }
    }
    if (hpNodes.length > 0) {
      hpNodes.sort((a, b) => a.start - b.start);
      let runStart = hpNodes[0].start;
      let runEnd = hpNodes[0].end;
      const flushHpRun = () => {
        const chunk = s.slice(runStart, runEnd).trim();
        if (chunk.length >= 16) {
          pushSpan({
            start: runStart,
            end: runEnd,
            label: 'HypaPlus',
            text: chunk,
            splittableKind: 'xml_nodes',
            isMutableDirective: false,
            isPaired: true,
          });
        }
      };
      for (let i = 1; i < hpNodes.length; i++) {
        const gap = s.slice(runEnd, hpNodes[i].start);
        if (/^\s*$/.test(gap)) {
          runEnd = hpNodes[i].end;
        } else {
          flushHpRun();
          runStart = hpNodes[i].start;
          runEnd = hpNodes[i].end;
        }
      }
      flushHpRun();
    }

    // 3) 명시적 BBCode/브래킷 쌍 장기기억 블록 (JevArchive [Memory]...[/Memory], Librarian Flashback/HAYAKU)
    const pairedBracketSpecs = [
      { openRe: /\[Memory\]/gi, closeLit: '[/Memory]', label: 'JevArchive / Memory', splittableKind: 'paragraphs', directive: false },
      { openRe: /\[FLASHBACK EVIDENCE\]/gi, closeLit: '[/FLASHBACK EVIDENCE]', label: 'Flashback Memory', splittableKind: 'paragraphs', directive: false },
      { openRe: /\[ACTIVE CONTINUITY EVIDENCE\]/gi, closeLit: '[/ACTIVE CONTINUITY EVIDENCE]', label: 'Active Continuity', splittableKind: null, directive: true },
      { openRe: /\[VECTOR RAG MEMORY\]/gi, closeLit: '[/VECTOR RAG MEMORY]', label: 'Vector RAG Memory', splittableKind: 'paragraphs', directive: false },
      { openRe: /\[VERBATIM PAST EVIDENCE\]/gi, closeLit: '[/VERBATIM PAST EVIDENCE]', label: 'Verbatim Past Evidence', splittableKind: 'paragraphs', directive: false },
      { openRe: /\[PAST EVIDENCE RULES\]/gi, closeLit: '[/PAST EVIDENCE RULES]', label: 'Past Evidence Rules', splittableKind: null, directive: true },
      { openRe: /\[HAYAKU PACKET MEMORY\]/gi, closeLit: '[/HAYAKU PACKET MEMORY]', label: 'HAYAKU Packet Memory', splittableKind: 'paragraphs', directive: false },
      { openRe: /\[HAYAKU PACKET WRITE\]/gi, closeLit: '[/HAYAKU PACKET WRITE]', label: 'HAYAKU Packet Write', splittableKind: null, directive: true },
      { openRe: /\[HAYAKU SIDE-WRITE FINAL REMINDER\]/gi, closeLit: '[/HAYAKU SIDE-WRITE FINAL REMINDER]', label: 'HAYAKU Side-Write', splittableKind: null, directive: true },
      { openRe: /\[HAYAKU CONTINUITY CONTEXT\]/gi, closeLit: '[/HAYAKU CONTINUITY CONTEXT]', label: 'HAYAKU Continuity', splittableKind: null, directive: true },
      { openRe: /\[HAYAKU RAW SOURCE ATTACHMENT\]/gi, closeLit: '[/HAYAKU RAW SOURCE ATTACHMENT]', label: 'HAYAKU Raw Source', splittableKind: 'paragraphs', directive: false },
      { openRe: /\[HAYAKU RAW SOURCE TIMELINE\]/gi, closeLit: '[/HAYAKU RAW SOURCE TIMELINE]', label: 'HAYAKU Raw Timeline', splittableKind: 'paragraphs', directive: false },
      { openRe: /\[HAYAKU CONTINUITY EVIDENCE USE\]/gi, closeLit: '[/HAYAKU CONTINUITY EVIDENCE USE]', label: 'HAYAKU Evidence Use', splittableKind: null, directive: true },
      { openRe: /\[HAYAKU RUNTIME PACKET SHAPE\]/gi, closeLit: '[/HAYAKU RUNTIME PACKET SHAPE]', label: 'HAYAKU Packet Shape', splittableKind: null, directive: true },
      { openRe: /<<<\s*HAYAKU_STATE_PACKET_START\s*>>>/gi, closeLit: '<<< HAYAKU_STATE_PACKET_END >>>', label: 'HAYAKU State Packet', splittableKind: null, directive: true },
    ];
    const sLower = s.toLowerCase();
    const canUseLowerOffsets = sLower.length === s.length;
    const findInsensitiveLiteral = (needle, fromIdx) => {
      const startPos = Math.max(0, Number(fromIdx) || 0);
      if (!needle) return null;
      if (canUseLowerOffsets) {
        const needleLower = needle.toLowerCase();
        if (needleLower.length === needle.length) {
          const idx = sLower.indexOf(needleLower, startPos);
          return idx >= 0 ? { index: idx, length: needle.length } : null;
        }
      }
      const re = new RegExp(escapeRegExpLiteral(needle), 'gi');
      re.lastIndex = startPos;
      const hit = re.exec(s);
      return hit ? { index: hit.index, length: hit[0].length } : null;
    };
    const extractDelimitedPairs = ({ openRe, openLit, closeLit, minInnerLen, minChunkLen, requireLineStart, onMatch }) => {
      let cursor = 0;
      if (openRe) openRe.lastIndex = 0;
      while (cursor < s.length) {
        let openHit = null;
        if (openRe) {
          openRe.lastIndex = cursor;
          const om = openRe.exec(s);
          if (om) openHit = { index: om.index, length: om[0].length };
        } else {
          openHit = findInsensitiveLiteral(openLit, cursor);
        }
        if (!openHit) break;
        const closeHit = findInsensitiveLiteral(closeLit, openHit.index + openHit.length);
        if (!closeHit) break;
        const closeIdx = closeHit.index;
        const end = closeIdx + closeHit.length;
        cursor = end;
        // 미닫힘 안내 태그가 실제 블록을 삼키지 않도록 경계 조건을 충족하는 가장 안쪽 동일 여는 태그로만 전진
        let start = openHit.index;
        let afterOpen = start + openHit.length;
        let scanFrom = afterOpen;
        while (scanFrom < closeIdx) {
          let innerOpen = null;
          if (openRe) {
            openRe.lastIndex = scanFrom;
            const im = openRe.exec(s);
            if (im && im.index < closeIdx) innerOpen = { index: im.index, length: im[0].length };
          } else {
            const ih = findInsensitiveLiteral(openLit, scanFrom);
            if (ih && ih.index < closeIdx) innerOpen = ih;
          }
          if (!innerOpen) break;
          const canAdvance = requireLineStart
            ? isAtLineStart(innerOpen.index)
            : isAtLineStart(innerOpen.index) || !isAtLineStart(start);
          if (canAdvance) {
            start = innerOpen.index;
            afterOpen = start + innerOpen.length;
          }
          scanFrom = innerOpen.index + innerOpen.length;
        }
        if (requireLineStart && !isAtLineStart(start)) continue;
        const inner = s.slice(afterOpen, closeIdx).trim();
        const chunk = s.slice(start, end).trim();
        if (inner.length >= minInnerLen && chunk.length >= minChunkLen) {
          onMatch(start, end, chunk);
        }
      }
    };
    for (const spec of pairedBracketSpecs) {
      extractDelimitedPairs({
        openRe: spec.openRe,
        closeLit: spec.closeLit,
        minInnerLen: 12,
        minChunkLen: 20,
        requireLineStart: true,
        onMatch: (start, end, chunk) => {
          pushSpan({
            start,
            end,
            label: spec.label,
            text: chunk,
            splittableKind: spec.splittableKind,
            isMutableDirective: spec.directive || isMutableLtmDirective(chunk, spec.label),
            isPaired: true,
          });
        },
      });
    }

    // 4) 사용자 커스텀 LTM 규칙 (쌍 태그: pair / xml / 닫힘 있는 bracket)
    const customRules = parseCustomLtmRules(customRulesRaw);
    const pairedMatchedCustomRules = new Set();
    for (const rule of customRules) {
      if (rule.kind === 'pair' || (rule.kind === 'bracket' && findInsensitiveLiteral(rule.close, 0))) {
        const isBracketRule = rule.kind === 'bracket';
        extractDelimitedPairs({
          openLit: isBracketRule ? rule.open : rule.start,
          closeLit: isBracketRule ? rule.close : rule.end,
          minInnerLen: 8,
          minChunkLen: 16,
          requireLineStart: isBracketRule,
          onMatch: (start, end, chunk) => {
            pairedMatchedCustomRules.add(rule);
            pushSpan({
              start,
              end,
              label: rule.label,
              text: chunk,
              splittableKind: 'paragraphs',
              isMutableDirective: false,
              isPaired: true,
              isCustom: true,
            });
          },
        });
      } else if (rule.kind === 'xml') {
        const escTag = escapeRegExpLiteral(rule.tag);
        const cXmlRe = new RegExp(`<${escTag}(\\s[^>\\r\\n]*)?>[\\s\\S]*?<\\/${escTag}>`, 'gi');
        const cInnerRe = new RegExp(`<${escTag}(\\s[^>\\r\\n]*)?>`, 'gi');
        while ((m = cXmlRe.exec(s)) !== null) {
          const end = m.index + m[0].length;
          const openTagEnd = m.index + rule.tag.length + (m[1] || '').length + 2;
          const closeStart = end - (rule.tag.length + 3);
          const adj = advanceToInnermostOpen(cInnerRe, openTagEnd, closeStart, m.index, m[1] || '', (idx) => isAtXmlTagStart(idx));
          if (!isAtXmlTagStart(adj.start)) {
            cXmlRe.lastIndex = openTagEnd;
            continue;
          }
          const chunk = s.slice(adj.start, end).trim();
          if (chunk.length >= 16) {
            pairedMatchedCustomRules.add(rule);
            pushSpan({
              start: adj.start,
              end,
              label: rule.label,
              text: chunk,
              splittableKind: 'paragraphs',
              isMutableDirective: false,
              isPaired: true,
              isCustom: true,
            });
          }
          if (adj.start > m.index) {
            cXmlRe.lastIndex = openTagEnd;
          }
        }
      }
    }

    if (pairedOnly) {
      return spans.sort((a, b) => a.start - b.start);
    }

    // 5) HypaPlus 레거시 브래킷 노드 ([기억: time=...], [사실: time=...]) 인접 연속 묶음 — 선형 O(n) ReDoS-safe
    const hpLegacyRe = /\[(?:기억|사실):\s*time=[^\[\]]{1,4000}\]/gi;
    const hpLegNodes = [];
    while ((m = hpLegacyRe.exec(s)) !== null) {
      const start = m.index;
      const end = start + m[0].length;
      if (overlapsProtectedOrExisting(start, end)) continue;
      hpLegNodes.push({ start, end });
    }
    if (hpLegNodes.length > 0) {
      let runStart = hpLegNodes[0].start;
      let runEnd = hpLegNodes[0].end;
      const flushLegRun = () => {
        const chunk = s.slice(runStart, runEnd).trim();
        if (chunk.length >= 20) {
          pushSpan({
            start: runStart,
            end: runEnd,
            label: 'HypaPlus (Legacy)',
            text: chunk,
            splittableKind: 'hypaplus_legacy',
            isMutableDirective: false,
            isPaired: false,
          });
        }
      };
      for (let i = 1; i < hpLegNodes.length; i++) {
        const gap = s.slice(runEnd, hpLegNodes[i].start);
        if (/^\s*$/.test(gap)) {
          runEnd = hpLegNodes[i].end;
        } else {
          flushLegRun();
          runStart = hpLegNodes[i].start;
          runEnd = hpLegNodes[i].end;
        }
      }
      flushLegRun();
    }

    const sectionHeaderRe =
      /^(?:#{1,4}\s|(?:---+|===+)[ \t]*(?:\r?\n|$)|<(?!turn_reference\b|char>|user>|bot>)[a-zA-Z][\w-]*(?:\s+[^>\r\n]*)?>[ \t]*(?:\r?\n|$))/i;
    const hardLineStopRe =
      /\r?\n(?=(?:#{1,4}\s|(?:---+|===+)[ \t]*(?:\r?\n|$)|<(?!turn_reference\b|char>|user>|bot>)[a-zA-Z][\w-]*(?:\s+[^>\r\n]*)?>[ \t]*(?:\r?\n|$)))/i;

    const getMaxEnd = (start) => {
      let maxEnd = s.length;
      for (const sp of spans) {
        if (sp.start > start && sp.start < maxEnd) maxEnd = sp.start;
      }
      for (const p of protectedSpans) {
        if (p.start > start && p.start < maxEnd) maxEnd = p.start;
      }
      return maxEnd;
    };

    // 6) [Archive Center: records of earlier turns ... / narrative guide ...] 섹션 (LF / CRLF 모두 안전, ac2-pdf 전송 마커 보호!)
    const acRe = /\[Archive\s*Center:\s*(records\s+of\s+earlier\s+turns|narrative\s+guide)[^\r\n\]]*\]/gi;
    const acContinuationRe =
      /^(?:\[(?:Archive\s*Center:(?!\s*(?:records\s+of\s+earlier\s+turns|narrative\s+guide)\b)|Plan\s+for\s+this\s+reply|Narrative\s+notes|Narrative\s+guide|for\s+the\s+lines\s+below)|(?:-\s*)?(?:\(T\d+\b|\[T\d+\b)|<turn_reference\b)/i;
    const acHardLineStopRe =
      /\r?\n(?=(?:\[Archive\s*Center:\s*(?:records\s+of\s+earlier\s+turns|narrative\s+guide)\b|#{1,4}\s|(?:---+|===+)[ \t]*(?:\r?\n|$)|<(?!turn_reference\b|char>|user>|bot>)[a-zA-Z][\w-]*(?:\s+[^>\r\n]*)?>[ \t]*(?:\r?\n|$)))/i;
    while ((m = acRe.exec(s)) !== null) {
      if (/\|\s*ac2-pdf:[a-z0-9-]+/i.test(m[0])) continue;
      const start = m.index;
      if (overlapsProtectedOrExisting(start, start + m[0].length)) continue;
      const bodyStart = start + m[0].length;
      const rest = s.slice(bodyStart, getMaxEnd(start));
      const relEnd = scanHeaderSectionEnd(rest, acContinuationRe, sectionHeaderRe, acHardLineStopRe);
      const end = bodyStart + relEnd;
      const bodyChunk = s.slice(bodyStart, end).trim();
      const chunk = s.slice(start, end).trim();
      const isGuide = /narrative\s+guide/i.test(m[1] || '');
      if (bodyChunk.length > 0 && chunk.length >= 24) {
        pushSpan({
          start,
          end,
          label: isGuide ? 'Archive Center (Guide)' : 'Archive Center',
          text: chunk,
          splittableKind: isGuide ? null : 'ac2_lines',
          isMutableDirective: isGuide,
          isPaired: false,
        });
      }
    }

    // 7) Librarian 헤더형 인라인 블록 ([LIBRA LONG-TERM MEMORY], [LIBRA CLASSIC RECALL...], [HAYAKU ACTIVE SCENE HEAD], [GRADIA ...] 등)
    const libHeaderRe =
      /(?:^|(?<=\n))[ \t]*(\[(?:LIBRA\s+(?:LONG-TERM\s+MEMORY|장기기억[^\r\n\]]*|TURN\s+PLANNER[^\r\n\]]*|CLASSIC\s+RECALL[^\r\n\]]*|SGA\s+DRAFT[^\r\n\]]*|CURRENT\s+STAGE[^\r\n\]]*|LENS\s+MEMORY[^\r\n\]]*)|HAYAKU\s+(?:ACTIVE\s+SCENE\s+HEAD|활성\s*장면\s*헤드|PACKET\s+MEMORY[^\r\n\]]*|PACKET\s+WRITE|SIDE-WRITE\s+FINAL\s+REMINDER)|FLASHBACK\s+EVIDENCE\s+CONTRACT|GRADIA\s+(?:SHARED\s+REFERENCE|NPC\/WORLD\s+CANDIDATE[^\r\n\]]*))\])/gi;
    const libContinuationRe =
      /^(?:\[(?:CURRENT\s+STATE|ACTIVE\s+CONSTRAINTS[^\r\n\]]*|RECENT\s+CHANGES|RECORDED\s+HISTORY|RELATIONSHIPS|KNOWLEDGE|OPEN\s+THREADS|RELEVANT\s+HISTORY|SCENE\s+DETAILS|WORLD\s+CONTEXT|UNCERTAIN|EVIDENCE|LIBRA_|LIBRA\s+CURRENT\s+STAGE|HAYAKU\s+)|(?:[-*•]\s))/i;
    while ((m = libHeaderRe.exec(s)) !== null) {
      const start = m.index;
      if (overlapsProtectedOrExisting(start, start + m[0].length)) continue;
      const bodyStart = start + m[0].length;
      const rest = s.slice(bodyStart, getMaxEnd(start));
      const relEnd = scanHeaderSectionEnd(rest, libContinuationRe, sectionHeaderRe, hardLineStopRe);
      const end = bodyStart + relEnd;
      const bodyChunk = s.slice(bodyStart, end).trim();
      const chunk = s.slice(start, end).trim();
      const hdrLabel = safeSlice((m[1] || 'Librarian').replace(/^\[|\]$/g, ''), 36);
      if (bodyChunk.length > 0 && chunk.length >= 24) {
        pushSpan({
          start,
          end,
          label: hdrLabel,
          text: chunk,
          splittableKind: isMutableLtmDirective(chunk, hdrLabel) ? null : 'paragraphs',
          isMutableDirective: isMutableLtmDirective(chunk, hdrLabel),
          isPaired: false,
        });
      }
    }

    // 7.5) BardWiki / RisuBard 공개 와이어 블록 (Narrative continuity: ... — 연속 병합 불변성 보장을 위해 다음 Narrative continuity:/[An-chan /[Memory Baseline에서 강제 중단!)
    const bwStartRe = /(?:^|(?<=\n))[ \t]*Narrative continuity:[ \t]*(?:\r?\n|$)/g;
    const bwContinuationRe =
      /^(?:Relevant narrative memory:|Current narrative baseline:|Wiki preset response guidance:|-\s+\[source\s+"|-\s+|(?:  |\t))/;
    const bwHardLineStopRe = new RegExp(
      `(?:\\r?\\n(?=[ \\t]*(?:Narrative continuity:[ \\t]*(?:\\r?\\n|$)|\\[An-chan |\\[Memory Baseline)))|(?:${hardLineStopRe.source})`,
      'i'
    );
    while ((m = bwStartRe.exec(s)) !== null) {
      const start = m.index;
      if (overlapsProtectedOrExisting(start, start + m[0].length)) continue;
      const bodyStart = start + m[0].length;
      const rest = s.slice(bodyStart, getMaxEnd(start));
      const relEnd = scanHeaderSectionEnd(rest, bwContinuationRe, sectionHeaderRe, bwHardLineStopRe);
      const end = bodyStart + relEnd;
      const chunk = s.slice(start, end).trim();
      if (chunk.length >= 32 && looksLikeBardWikiBlock(chunk)) {
        pushSpan({
          start,
          end,
          label: 'BardWiki 장기기억',
          text: chunk,
          splittableKind: 'bardwiki_sources',
          isMutableDirective: false,
          isPaired: false,
          isBardWiki: true,
        });
      }
    }

    // 8) 사용자 커스텀 헤더형 규칙 (닫힘 없는 [Bracket] 또는 prefix — 섹션 4에서 실제 쌍 매칭된 규칙만 스킵)
    for (const rule of customRules) {
      if (rule.kind !== 'prefix' && rule.kind !== 'bracket') continue;
      if (rule.kind === 'bracket' && pairedMatchedCustomRules.has(rule)) continue;
      const needle = rule.kind === 'bracket' ? rule.open : rule.prefix;
      const escNeedle = escapeRegExpLiteral(needle);
      const hdrRe = new RegExp(`(?:^|(?<=\\n))[ \\t]*${escNeedle}[^\\r\\n]*`, 'gi');
      while ((m = hdrRe.exec(s)) !== null) {
        const start = m.index;
        if (overlapsProtectedOrExisting(start, start + m[0].length)) continue;
        const bodyStart = start + m[0].length;
        const rest = s.slice(bodyStart, getMaxEnd(start));
        const relEnd = scanHeaderSectionEnd(rest, /^(?:[-*•]\s|\(T\d+\b|\[T\d+\b)/i, sectionHeaderRe, hardLineStopRe);
        const end = bodyStart + relEnd;
        const bodyChunk = s.slice(bodyStart, end).trim();
        const chunk = s.slice(start, end).trim();
        if (bodyChunk.length > 0 && chunk.length >= 20) {
          pushSpan({
            start,
            end,
            label: rule.label,
            text: chunk,
            splittableKind: 'paragraphs',
            isMutableDirective: false,
            isPaired: false,
            isCustom: true,
          });
        }
      }
    }

    return spans.sort((a, b) => a.start - b.start);
  }

  function isStandaloneLtmMessage(msg, customRules) {
    if (!msg || typeof msg !== 'object') return false;
    if (msg.memo === 'supaMemory' || msg.memo === 'hypaMemory') return true;
    if (typeof msg.content !== 'string') return false;
    const trimmed = msg.content.trim();
    if (!trimmed) return false;
    if (isCachePinnedStaticText(trimmed)) return false;

    const spans = extractInlineLtmSpans(trimmed, { customRules });
    if (spans.length > 0 && !removeSpansPreservingSeam(trimmed, spans).trim()) {
      return true;
    }

    if (
      /^(?:#{1,3}\s*)?(?:\[?(?:HypaMemory|SupaMemory|Past\s+Events\s+Summary|Past\s+Events\s+Details|Long-?Term\s+Memory|Memory\s+Summary)\b[\]\s:-]*)/i.test(
        trimmed
      )
    ) {
      const paras = trimmed.split(/(?:\r?\n)(?:[ \t]*\r?\n)+/);
      if (paras.length <= 1) {
        const bodyAfterHdr = trimmed
          .replace(
            /^(?:#{1,3}\s*)?(?:\[?(?:HypaMemory|SupaMemory|Past\s+Events\s+Summary|Past\s+Events\s+Details|Long-?Term\s+Memory|Memory\s+Summary)\b[\]\s:-]*)/i,
            ''
          )
          .trim();
        if (!bodyAfterHdr) return false;
        if (isLikelySystemDirectiveParagraph(bodyAfterHdr) || isLikelyStaticCardBlock(bodyAfterHdr)) {
          return false;
        }
        return true;
      }
      const firstBodyLines = paras[0]
        .split(/\r?\n/)
        .slice(1)
        .map((l) => l.trim())
        .filter(Boolean);
      const firstWasBullets = firstBodyLines.length > 0 && firstBodyLines.every((l) => /^[-*•]\s/.test(l));
      for (let p = 1; p < paras.length; p++) {
        const para = paras[p].trim();
        if (!para) continue;
        if (
          /^(?:#{1,4}\s|<[a-zA-Z]|(?:---+|===+)[ \t]*(?:\r?\n|$)|\[(?:System|Character|Persona|Scenario|Rules|Instructions|Guidelines|Main|Author|World|Setting|Roleplay)\b)/i.test(
            para
          )
        ) {
          return false;
        }
        if (isLikelySystemDirectiveParagraph(para)) return false;
        if (firstWasBullets && !/^[-*•]\s/.test(para) && !/^(?:\(T\d+\b|\[T\d+\b|Turn\s+\d+)/i.test(para)) {
          return false;
        }
      }
      return true;
    }
    return false;
  }

  function processLtmBlockForAssist(rawText, meta, state, config, dynamicTailItems, nowMs) {
    const trimmed = String(rawText || '').trim();
    if (!trimmed) {
      return { action: 'noop', status: '', cachedCount: 0, deltaCount: 0 };
    }
    if (meta?.isPinnedStatic || isCachePinnedStaticText(trimmed)) {
      return { action: 'keep_static', status: 'static_pinned', cachedCount: 0, deltaCount: 0 };
    }

    const label = meta?.label || '장기기억 블록';
    const isDirective = Boolean(meta?.isMutableDirective) || isMutableLtmDirective(trimmed, label);
    const allowSmartSplit = meta?.allowSmartSplit !== false;
    const strategy = config?.ltmStrategy || 'auto';
    const splittableKind = meta?.splittableKind || 'auto';
    const isBardWiki = splittableKind === 'bardwiki_sources' || looksLikeBardWikiBlock(trimmed);
    const promoteToPreEligible = Boolean(meta?.promoteToPreEligible) && isBardWiki && strategy !== 'tail';
    const slotKey = safeSlice(String(meta?.slotKey || `ltm:${label}`), 64);
    const ts = Number.isFinite(nowMs) ? nowMs : Date.now();

    let useSmartSplit = false;
    let items = [];
    let bwDemotedToTail = false;
    if (allowSmartSplit && !isDirective && (strategy === 'smart_split' || strategy === 'auto')) {
      items = splitLtmEntries(trimmed, splittableKind);
      const strippedRawLen = trimmed
        .replace(/<\/?[A-Za-z가-힣_][A-Za-z0-9가-힣 _-]{0,40}(?:\s+[^>\r\n]{0,120})?>/g, '')
        .replace(/\[\/?[A-Za-z가-힣0-9 _:-]{2,64}\]/g, '')
        .replace(/\s+/g, '')
        .length;
      const itemsCharLen = items.reduce((acc, x) => acc + String(x || '').replace(/\s+/g, '').length, 0);
      const coverageOk = strippedRawLen === 0 || itemsCharLen >= strippedRawLen * 0.72;
      const withinItemCap = items.length <= MAX_SMART_SPLIT_ITEMS;
      if (coverageOk && withinItemCap) {
        const estTok = estimateTokens(trimmed);
        if (
          isBardWiki &&
          items.length >= 1 &&
          items.length <= 2 &&
          (estTok > GEMINI4_TAIL_SAFE_BUDGET_TOKENS || promoteToPreEligible)
        ) {
          // Fable R4a: 1~2 항목 대형 BardWiki 블록은 2턴 연속 동일 해시 안정성 게이트를 통과할 때만 고정/승격
          if (!state.bardWikiStability || typeof state.bardWikiStability !== 'object') {
            state.bardWikiStability = {};
          }
          const currWholeHash = fullHashWithLen(trimmed);
          const existingSlot = state.ltmFrozenSlots?.[slotKey] || null;
          if (existingSlot && existingSlot.baselineText) {
            if (existingSlot.baselineText.trim() === trimmed) {
              useSmartSplit = true;
              state.bardWikiStability[slotKey] = { hash: currWholeHash, stableStreak: 2, updatedAt: ts };
            } else {
              // 승격 후 재변이 -> pre 스래싱 방지를 위해 꼬리로 강등
              delete state.ltmFrozenSlots[slotKey];
              state.bardWikiStability[slotKey] = { hash: currWholeHash, stableStreak: 1, updatedAt: ts };
              useSmartSplit = false;
              bwDemotedToTail = true;
            }
          } else {
            const prevStab = state.bardWikiStability[slotKey];
            const isDistinct = meta?.isNewDistinctTurn !== false;
            const nextStreak =
              prevStab && prevStab.hash === currWholeHash
                ? isDistinct
                  ? Math.min(99, (prevStab.stableStreak || 1) + 1)
                  : prevStab.stableStreak || 1
                : 1;
            state.bardWikiStability[slotKey] = { hash: currWholeHash, stableStreak: nextStreak, updatedAt: ts };
            state.bardWikiStability = normalizeBardWikiStability(state.bardWikiStability);
            useSmartSplit = nextStreak >= 2;
          }
        } else if (isBardWiki && promoteToPreEligible && items.length >= 3) {
          useSmartSplit = true;
        } else if (strategy === 'smart_split') {
          useSmartSplit = items.length >= 2;
        } else {
          // auto: 대형 멀티-항목 LTM (>= 1,000 est tokens & >= 3 항목, 또는 >= 600 est tokens & >= 6 항목)만 스마트 프리픽스+델타 분할, 소형은 깨끗하게 꼬리 재배치
          useSmartSplit = (items.length >= 3 && estTok >= 1000) || (items.length >= 6 && estTok >= 600);
        }
      }
    }

    if (!useSmartSplit) {
      if (state.ltmFrozenSlots?.[slotKey]?.promotedToPre) {
        delete state.ltmFrozenSlots[slotKey];
      }
      dynamicTailItems.push({
        kind: 'memory',
        label,
        text: trimmed,
      });
      return { action: 'relocate_to_tail', status: bwDemotedToTail ? 'relocated_tail_demoted' : 'relocated_tail', cachedCount: 0, deltaCount: 0 };
    }

    if (!state.ltmFrozenSlots || typeof state.ltmFrozenSlots !== 'object') {
      state.ltmFrozenSlots = {};
    }
    const currHashes = items.map((x) => fullHashWithLen(x.trim()));
    const prevSlot = state.ltmFrozenSlots[slotKey] || null;
    const bwExtra = promoteToPreEligible
      ? {
          promotedToPre: true,
          missCount: 0,
          label: safeSlice(redactSensitiveText(label), 64),
          lastSeenHash: fullHashWithLen(trimmed),
          ...(items.length <= 2 ? { stableStreak: 2 } : {}),
        }
      : {};

    if (!prevSlot || !prevSlot.baselineText) {
      state.ltmFrozenSlots[slotKey] = {
        baselineText: rawText,
        itemHashes: currHashes.slice(0, MAX_SMART_SPLIT_ITEMS),
        itemCount: items.length,
        turnsSinceBaseline: 0,
        updatedAt: ts,
        ...bwExtra,
      };
      state.ltmFrozenSlots = normalizeLtmFrozenSlots(state.ltmFrozenSlots);
      if (promoteToPreEligible && !state.ltmFrozenSlots[slotKey]) {
        dynamicTailItems.push({
          kind: 'memory',
          label,
          text: trimmed,
        });
        return { action: 'relocate_to_tail', status: 'relocated_tail', cachedCount: 0, deltaCount: 0 };
      }
      return {
        action: promoteToPreEligible ? 'promoted_to_pre' : 'keep_in_place',
        status: 'baselined',
        cachedCount: items.length,
        deltaCount: 0,
        promotedToPre: promoteToPreEligible,
      };
    }

    if (prevSlot.baselineText === rawText || prevSlot.baselineText.trim() === trimmed) {
      prevSlot.updatedAt = ts;
      if (promoteToPreEligible) {
        prevSlot.promotedToPre = true;
        prevSlot.missCount = 0;
        prevSlot.label = safeSlice(redactSensitiveText(label), 64);
        prevSlot.lastSeenHash = fullHashWithLen(trimmed);
      }
      return {
        action: promoteToPreEligible ? 'promoted_to_pre' : 'keep_in_place',
        status: 'intact',
        cachedCount: items.length,
        deltaCount: 0,
        promotedToPre: promoteToPreEligible,
      };
    }

    const baseHashSet = new Set(prevSlot.itemHashes || []);
    let matchedCount = 0;
    const novelItems = [];
    for (let i = 0; i < items.length; i++) {
      if (baseHashSet.has(currHashes[i])) {
        matchedCount++;
      } else {
        novelItems.push(items[i]);
      }
    }

    const overlapRatio = matchedCount / Math.max(1, items.length);
    const baseTok = Math.max(1, estimateTokens(prevSlot.baselineText));
    const deltaTok = novelItems.reduce((acc, x) => acc + estimateTokens(x), 0);
    const turns = Number(prevSlot.turnsSinceBaseline) || 0;

    // 겹침률 < 45% 또는 델타가 기준선의 65% 초과 또는 25턴 경과 -> 안전 자동 재기준선!
    if (overlapRatio < 0.45 || deltaTok > baseTok * 0.65 || turns >= 25) {
      state.ltmFrozenSlots[slotKey] = {
        baselineText: rawText,
        itemHashes: currHashes.slice(0, MAX_SMART_SPLIT_ITEMS),
        itemCount: items.length,
        turnsSinceBaseline: 0,
        updatedAt: ts,
        ...bwExtra,
      };
      state.ltmFrozenSlots = normalizeLtmFrozenSlots(state.ltmFrozenSlots);
      if (promoteToPreEligible && !state.ltmFrozenSlots[slotKey]) {
        dynamicTailItems.push({
          kind: 'memory',
          label,
          text: trimmed,
        });
        return { action: 'relocate_to_tail', status: 'relocated_tail', cachedCount: 0, deltaCount: 0 };
      }
      return {
        action: promoteToPreEligible ? 'promoted_to_pre' : 'keep_in_place',
        status: 'rebaselined',
        cachedCount: items.length,
        deltaCount: 0,
        promotedToPre: promoteToPreEligible,
      };
    }

    prevSlot.turnsSinceBaseline = turns + 1;
    prevSlot.updatedAt = ts;
    if (promoteToPreEligible) {
      prevSlot.promotedToPre = true;
      prevSlot.missCount = 0;
      prevSlot.label = safeSlice(redactSensitiveText(label), 64);
      prevSlot.lastSeenHash = fullHashWithLen(trimmed);
    }
    if (novelItems.length > 0) {
      dynamicTailItems.push({
        kind: 'memory_delta',
        label: `${label} (신규 회상 +${novelItems.length})`,
        text: novelItems.join('\n\n'),
      });
    }
    return {
      action: promoteToPreEligible ? 'promoted_to_pre' : 'replace_with_baseline',
      replacementText: prevSlot.baselineText,
      status: 'split_delta',
      cachedCount: matchedCount,
      deltaCount: novelItems.length,
      promotedToPre: promoteToPreEligible,
    };
  }

  function splitTextToIndexedNonEmptyLines(text) {
    const s = String(text || '');
    const lines = [];
    let pos = 0;
    const len = s.length;
    while (pos < len) {
      let nl = s.indexOf('\n', pos);
      let rawEnd = nl >= 0 ? nl : len;
      let lineStr = s.slice(pos, rawEnd);
      if (lineStr.endsWith('\r')) {
        lineStr = lineStr.slice(0, -1);
        rawEnd--;
      }
      const trimmed = lineStr.trim();
      if (trimmed.length > 0) {
        lines.push({ rawStart: pos, rawEnd, trimmed });
      }
      if (nl < 0) break;
      pos = nl + 1;
    }
    return lines;
  }

  function findLineSequenceSpanInText(text, targetLines, occupiedSpans) {
    if (!text || !Array.isArray(targetLines) || targetLines.length === 0) return null;
    if (targetLines.length === 1 && targetLines[0].replace(/\s+/g, '').length < 16) return null;
    const docLines = splitTextToIndexedNonEmptyLines(text);
    if (docLines.length < targetLines.length) return null;
    const isOccupied = (start, end) =>
      Array.isArray(occupiedSpans) && occupiedSpans.some((sp) => start < sp.end && end > sp.start);

    const tLen = targetLines.length;
    const firstTarget = targetLines[0];
    for (let i = 0; i <= docLines.length - tLen; i++) {
      if (docLines[i].trimmed !== firstTarget) continue;
      let ok = true;
      for (let k = 1; k < tLen; k++) {
        if (docLines[i + k].trimmed !== targetLines[k]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        const start = docLines[i].rawStart;
        const end = docLines[i + tLen - 1].rawEnd;
        if (!isOccupied(start, end)) {
          return { start, end, text: text.slice(start, end) };
        }
      }
    }
    return null;
  }

  function matchAstLinePattern(trimmedLine, pat) {
    if (!trimmedLine || !pat) return false;
    if (pat.kind === 'exact') return trimmedLine === pat.text;
    if (pat.kind === 'parts' && Array.isArray(pat.parts) && pat.parts.length > 0) {
      let cur = 0;
      for (const p of pat.parts) {
        const idx = trimmedLine.indexOf(p, cur);
        if (idx < 0) return false;
        cur = idx + p.length;
      }
      return true;
    }
    return false;
  }

  function extractAstLinePatternsFromNodes(nodes, opts) {
    // Converts an AST node list into linear line patterns:
    // - mandatory: lines outside any nested conditional block (or top-level of this branch)
    // - all: all possible lines including nested conditional branches (for safe extension/skipping)
    const mandatory = [];
    const all = [];
    const prefixOpt = [];
    const suffixOpt = [];
    let seenMandatory = false;
    let curLineParts = [];
    let curLineHasDynamic = false;

    const flushLine = (targetMandatory) => {
      if (curLineParts.length === 0) {
        curLineHasDynamic = false;
        return;
      }
      const joined = curLineParts.join('');
      const trimmed = joined.trim();
      if (trimmed.length > 0) {
        let pat = null;
        if (!curLineHasDynamic) {
          pat = { kind: 'exact', text: trimmed, len: trimmed.replace(/\s+/g, '').length };
        } else {
          const parts = curLineParts.map((p) => p.trim()).filter((p) => p.length > 0);
          const staticLen = parts.reduce((acc, p) => acc + p.replace(/\s+/g, '').length, 0);
          if (parts.length > 0 && staticLen >= 6) {
            pat = { kind: 'parts', parts, len: staticLen };
          }
        }
        if (pat) {
          all.push(pat);
          if (targetMandatory) {
            mandatory.push(pat);
            seenMandatory = true;
            // F1: 이후 필수 줄이 플러시되면 중간 조건 블록 줄이 suffixOpt에 남지 않도록 초기화!
            suffixOpt.length = 0;
          }
        }
      }
      curLineParts = [];
      curLineHasDynamic = false;
    };

    const collectBranchAllLines = (bNodes, outArr, depth) => {
      if (depth > 8 || !Array.isArray(bNodes)) return;
      let partsBuf = [];
      let dyn = false;
      const flushB = () => {
        if (partsBuf.length === 0) {
          dyn = false;
          return;
        }
        const joined = partsBuf.join('').trim();
        if (joined.length > 0) {
          if (!dyn) {
            outArr.push({ kind: 'exact', text: joined, len: joined.replace(/\s+/g, '').length });
          } else {
            const pts = partsBuf.map((p) => p.trim()).filter((p) => p.length > 0);
            const sLen = pts.reduce((acc, p) => acc + p.replace(/\s+/g, '').length, 0);
            if (pts.length > 0 && sLen >= 6) {
              outArr.push({ kind: 'parts', parts: pts, len: sLen });
            }
          }
        }
        partsBuf = [];
        dyn = false;
      };
      for (const n of bNodes) {
        if (n.type === 'text') {
          const segs = n.value.replace(/\r\n?/g, '\n').split('\n');
          for (let s = 0; s < segs.length; s++) {
            if (segs[s].length > 0) partsBuf.push(segs[s]);
            if (s < segs.length - 1) flushB();
          }
        } else if (n.type === 'macro') {
          dyn = true;
        } else if (n.type === 'block') {
          const hasMultiLineBranch = n.branches.some((br) =>
            br.some((cn) => (cn.type === 'text' && cn.value.includes('\n')) || cn.type === 'block')
          );
          if (hasMultiLineBranch) {
            flushB();
            for (const br of n.branches) collectBranchAllLines(br, outArr, depth + 1);
          } else {
            dyn = true;
          }
        }
      }
      flushB();
    };

    const nodeList = Array.isArray(nodes) ? nodes : [];
    for (let ni = 0; ni < nodeList.length; ni++) {
      const n = nodeList[ni];
      if (n.type === 'text') {
        const segs = n.value.replace(/\r\n?/g, '\n').split('\n');
        for (let s = 0; s < segs.length; s++) {
          if (segs[s].length > 0) curLineParts.push(segs[s]);
          if (s < segs.length - 1) flushLine(true);
        }
      } else if (n.type === 'macro') {
        curLineHasDynamic = true;
      } else if (n.type === 'block') {
        const hasMultiLineBranch = n.branches.some((br) =>
          br.some((cn) => (cn.type === 'text' && cn.value.includes('\n')) || cn.type === 'block')
        );
        const isAtLineStart = curLineParts.length === 0;
        const nextNode = nodeList[ni + 1] || null;
        // F6+L1: col 0의 단일 줄 조건 블록이라도 같은 줄 텍스트(후행 수평 공백만 있는 개행 제외)/매크로/단일줄 블록이 바로 이어지면 인라인으로 처리!
        const nextContinuesSameLine = Boolean(
          nextNode &&
            ((nextNode.type === 'text' && !/^[ \t]*(?:\r\n|\r|\n|$)/.test(nextNode.value)) ||
              nextNode.type === 'macro' ||
              (nextNode.type === 'block' &&
                !nextNode.branches.some((br) =>
                  br.some((cn) => (cn.type === 'text' && cn.value.includes('\n')) || cn.type === 'block')
                )))
        );
        if (!hasMultiLineBranch && (!isAtLineStart || nextContinuesSameLine)) {
          // Inline conditional inside a line (e.g. "{{#if ...}}[TAG] {{/if}}Line..." or "{{#if ...}}Field A, {{/if}}Field B...")
          curLineHasDynamic = true;
        } else {
          if (!isAtLineStart) flushLine(true);
          const brLines = [];
          for (const br of n.branches) {
            collectBranchAllLines(br, brLines, 0);
          }
          for (const p of brLines) {
            all.push(p);
            if (!seenMandatory) prefixOpt.push(p);
            else suffixOpt.push(p);
          }
        }
      }
    }
    flushLine(true);

    return { mandatory, all, prefixOpt, suffixOpt };
  }

  function buildCbsAstBranchCandidates(nodes, depth) {
    if (depth > 4 || !Array.isArray(nodes) || nodes.length === 0) return [];
    const candidates = [];
    for (const n of nodes) {
      if (n.type !== 'block') continue;
      for (const br of n.branches) {
        const info = extractAstLinePatternsFromNodes(br);
        const mandLen = info.mandatory.reduce((acc, p) => acc + p.len, 0);
        if (info.mandatory.length > 0 && mandLen >= 16) {
          candidates.push(info);
        } else {
          const nested = buildCbsAstBranchCandidates(br, depth + 1);
          for (const nc of nested) candidates.push(nc);
        }
      }
    }
    return candidates;
  }

  function findAstAnchoredLinesInDoc(docLines, spec, text, maxSpan, occupiedSpans) {
    const mandatory = spec.mandatory;
    if (!Array.isArray(mandatory) || mandatory.length === 0) return null;
    const isOccupied = (start, end) =>
      Array.isArray(occupiedSpans) && occupiedSpans.some((sp) => start < sp.end && end > sp.start);
    const matchesAnyPattern = (lineTrim, patterns) => patterns.some((p) => matchAstLinePattern(lineTrim, p));

    // Anchor search: find first mandatory line, then match remaining mandatory lines in order
    const firstPat = mandatory[0];
    for (let i = 0; i < docLines.length; i++) {
      if (!matchAstLinePattern(docLines[i].trimmed, firstPat)) continue;
      let curIdx = i;
      let ok = true;
      for (let m = 1; m < mandatory.length; m++) {
        const target = mandatory[m];
        let foundIdx = -1;
        for (let k = curIdx + 1; k < docLines.length; k++) {
          if (docLines[k].rawEnd - docLines[i].rawStart > maxSpan) break;
          if (matchAstLinePattern(docLines[k].trimmed, target)) {
            foundIdx = k;
            break;
          }
          // Between mandatory lines, allow only lines that belong to this lorebook's known conditional branches
          if (!matchesAnyPattern(docLines[k].trimmed, spec.all)) {
            break;
          }
        }
        if (foundIdx < 0) {
          ok = false;
          break;
        }
        curIdx = foundIdx;
      }
      if (!ok) continue;

      let startIdx = i;
      if (spec.prefixOpt && spec.prefixOpt.length > 0) {
        while (
          startIdx > 0 &&
          docLines[curIdx].rawEnd - docLines[startIdx - 1].rawStart <= maxSpan &&
          matchesAnyPattern(docLines[startIdx - 1].trimmed, spec.prefixOpt)
        ) {
          startIdx--;
        }
      }

      let endIdx = curIdx;
      // F1: anchored 모드에서는 마지막 필수 줄 뒤에 명시된 suffixOpt만 허용 (spec.all 폴백 제거로 인접 섹션 오삭제 차단)
      const tailPatterns = Array.isArray(spec.suffixOpt) && spec.suffixOpt.length > 0 ? spec.suffixOpt : null;
      if (tailPatterns) {
        while (
          endIdx + 1 < docLines.length &&
          docLines[endIdx + 1].rawEnd - docLines[startIdx].rawStart <= maxSpan &&
          matchesAnyPattern(docLines[endIdx + 1].trimmed, tailPatterns)
        ) {
          endIdx++;
        }
      }

      const start = docLines[startIdx].rawStart;
      const end = docLines[endIdx].rawEnd;
      if (end - start <= maxSpan && !isOccupied(start, end)) {
        return { start, end, startIdx, endIdx, text: text.slice(start, end) };
      }
    }
    return null;
  }

  function buildLoreMatcher(lb, charName, userName, opts) {
    if (!lb || lb.mode === 'folder' || lb.enabled === false) return null;
    if (typeof lb.content !== 'string') return null;
    if (hasDontActivateLoreDecorator(lb.content)) return null;
    const isAlways = isAlwaysActiveLorebook(lb);
    const keyStr = getLoreKeyString(lb);
    if (opts?.onlyAlwaysActive) {
      if (!isAlways) return null;
    } else {
      if (isAlways) return null;
      const emptyKeyAllowed = lb.mode === 'child' || hasAdditionalKeysLoreDecorator(lb.content);
      if (typeof lb.key === 'string' && !lb.key.trim() && !emptyKeyAllowed) return null;
    }
    let body = stripLoreDecorators(lb.content);
    if (!body) return null;

    const label = safeSlice(String(lb.comment || keyStr || '동적 로어북').trim(), 40) || '동적 로어북';
    const key = buildLoreEntryStableKey(lb, opts?.duplicateIdSet);

    // 1순위: 안전 청크 평가본 (evaluated_exact, standaloneOnly: false, 공백허용 라인 시퀀스 폴백)
    const evalMap = opts?.evaluatedMap instanceof Map ? opts.evaluatedMap : null;
    if (evalMap && evalMap.has(key)) {
      const evalBody = String(evalMap.get(key) || '').replace(/\r\n?/g, '\n').trim();
      if (!evalBody) return null;
      if (!evalBody.includes('{{')) {
        if (evalBody.replace(/\s+/g, '').length < 16) return null;
        const lines = evalBody
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean);
        return {
          kind: 'evaluated_exact',
          key,
          label,
          literal: evalBody,
          lines,
          standaloneOnly: false,
          weight: evalBody.length,
          isAlways,
        };
      }
    }

    // CBS 주석 제거 및 char/user 로컬 치환
    body = body.replace(/\{\{\/\/[\s\S]*?\}\}/g, '').trim();
    if (!body) return null;
    if (charName) {
      body = body.replace(/\{\{(?:char|bot)\}\}|<(?:char|bot)>/gi, () => charName);
    }
    if (userName) {
      body = body.replace(/\{\{user\}\}|<user>/gi, () => userName);
    }

    // 2순위: 순수 정적 텍스트 (exact)
    if (!body.includes('{{')) {
      const lit = body.trim();
      if (lit.replace(/\s+/g, '').length < 16) return null;
      return {
        kind: 'exact',
        key,
        label,
        literal: lit,
        standaloneOnly: false,
        weight: lit.length,
        isAlways,
      };
    }

    // 3순위 (1B): 정적 균형 CBS AST 폴백 (조건 블록 {{#if_pure}}/{{#when}} 등 포함 시 병합 system[0] 추출 지원;
    // 조건 블록 없는 단순 치환 매크로로 시작/끝나는 문장은 기존 parts standaloneOnly 고아 방지 가드로 위임!)
    const ast = parseCbsToAst(body);
    const hasBlockNode = ast.nodes.some((n) => n.type === 'block');
    if (ast.balanced && ast.nodes.length > 0 && hasBlockNode) {
      const topSpec = extractAstLinePatternsFromNodes(ast.nodes);
      const mandLen = topSpec.mandatory.reduce((acc, p) => acc + p.len, 0);
      const maxSpan = Math.max(body.length * 3, 2400);
      if (topSpec.mandatory.length > 0 && mandLen >= 16) {
        return {
          kind: 'cbs_ast',
          astMode: 'anchored',
          key,
          label,
          spec: topSpec,
          allPatterns: topSpec.all,
          standaloneOnly: false,
          maxSpan,
          weight: mandLen,
          isAlways,
        };
      }
      const branches = buildCbsAstBranchCandidates(ast.nodes, 0);
      if (branches.length > 0) {
        const bestWeight = branches.reduce(
          (mx, b) => Math.max(mx, b.mandatory.reduce((a, p) => a + p.len, 0)),
          0
        );
        return {
          kind: 'cbs_ast',
          astMode: 'branches',
          key,
          label,
          branches,
          allPatterns: topSpec.all,
          standaloneOnly: false,
          maxSpan,
          weight: bestWeight,
          isAlways,
        };
      }
    }

    // 불균형 CBS 안전 폴백: 기존 parts + standaloneOnly 가드 유지
    const startsWithCbs = /^\{\{[^{}]{1,120}\}\}/.test(body);
    const endsWithCbs = /\{\{[^{}]{1,120}\}\}$/.test(body);
    const standaloneOnly = startsWithCbs || endsWithCbs;
    const parts = body
      .split(/\{\{[^{}]{1,120}\}\}/g)
      .map((p) => p.trim())
      .filter((p) => p.length > 0);
    const staticLen = parts.reduce((acc, p) => acc + p.replace(/\s+/g, '').length, 0);
    if (parts.length === 0 || staticLen < 20) return null;
    const first = parts[0];
    const last = parts[parts.length - 1];
    if (parts.length === 1 && first.length < 20) return null;
    if (parts.length >= 2 && (first.length < 8 || last.length < 8)) return null;

    return {
      kind: 'parts',
      key,
      label,
      parts,
      standaloneOnly,
      maxSpan: Math.max(body.length * 3, 2400),
      weight: staticLen,
      isAlways,
    };
  }

  function findLoreSpanInText(text, matcher, occupiedSpans, opts) {
    const s = String(text || '');
    if (!s || !matcher) return null;
    const isOccupied = (start, end) =>
      Array.isArray(occupiedSpans) && occupiedSpans.some((sp) => start < sp.end && end > sp.start);

    if (matcher.kind === 'evaluated_exact') {
      let from = 0;
      while (from < s.length) {
        const idx = s.indexOf(matcher.literal, from);
        if (idx < 0) break;
        const end = idx + matcher.literal.length;
        if (!isOccupied(idx, end)) {
          return { start: idx, end, text: s.slice(idx, end) };
        }
        from = end;
      }
      // LF·공백허용 라인 시퀀스 폴백
      if (Array.isArray(matcher.lines) && matcher.lines.length > 0) {
        const lineHit = findLineSequenceSpanInText(s, matcher.lines, occupiedSpans);
        if (lineHit) return lineHit;
      }
      return null;
    }

    if (matcher.kind === 'exact') {
      let from = 0;
      while (from < s.length) {
        const idx = s.indexOf(matcher.literal, from);
        if (idx < 0) return null;
        const end = idx + matcher.literal.length;
        if (!isOccupied(idx, end)) {
          return { start: idx, end, text: s.slice(idx, end) };
        }
        from = end;
      }
      return null;
    }

    if (matcher.kind === 'cbs_ast') {
      const docLines = splitTextToIndexedNonEmptyLines(s);
      if (docLines.length === 0) return null;
      if (matcher.astMode === 'anchored' && matcher.spec) {
        const hit = findAstAnchoredLinesInDoc(docLines, matcher.spec, s, matcher.maxSpan, occupiedSpans);
        if (hit) return { start: hit.start, end: hit.end, text: hit.text };
        return null;
      }
      if (matcher.astMode === 'branches' && Array.isArray(matcher.branches)) {
        const isSafeBranchExtendLine = (lineTrim) => {
          if (!lineTrim) return false;
          const compact = lineTrim.replace(/\s+/g, '');
          if (compact.length < 12) return false;
          if (/^[-=*_~#|•·.+:;/\\]+$/.test(compact)) return false;
          return true;
        };
        const safeExtendPats = Array.isArray(matcher.allPatterns)
          ? matcher.allPatterns.filter((p) => p && p.len >= 12)
          : [];
        for (const brSpec of matcher.branches) {
          const hit = findAstAnchoredLinesInDoc(docLines, brSpec, s, matcher.maxSpan, occupiedSpans);
          if (!hit) continue;
          let endIdx = hit.endIdx;
          if (safeExtendPats.length > 0) {
            while (
              endIdx + 1 < docLines.length &&
              docLines[endIdx + 1].rawEnd - docLines[hit.startIdx].rawStart <= matcher.maxSpan &&
              isSafeBranchExtendLine(docLines[endIdx + 1].trimmed) &&
              safeExtendPats.some((p) => matchAstLinePattern(docLines[endIdx + 1].trimmed, p))
            ) {
              endIdx++;
            }
          }
          const start = docLines[hit.startIdx].rawStart;
          const end = docLines[endIdx].rawEnd;
          if (!isOccupied(start, end)) {
            return { start, end, text: s.slice(start, end) };
          }
        }
        return null;
      }
      return null;
    }

    if (matcher.kind === 'parts') {
      const isStandalone = Boolean(opts && opts.isStandalone);
      if (matcher.standaloneOnly && !isStandalone) {
        return null;
      }
      const parts = matcher.parts;
      let searchFrom = 0;
      while (searchFrom < s.length) {
        const start = s.indexOf(parts[0], searchFrom);
        if (start < 0) return null;
        let cursor = start + parts[0].length;
        let ok = true;
        for (let k = 1; k < parts.length; k++) {
          const nextIdx = s.indexOf(parts[k], cursor);
          if (nextIdx < 0 || nextIdx + parts[k].length - start > matcher.maxSpan) {
            ok = false;
            break;
          }
          cursor = nextIdx + parts[k].length;
        }
        if (ok) {
          if (matcher.standaloneOnly) {
            const leadText = s.slice(0, start);
            const trailText = s.slice(cursor);
            // 다른 정적 문단(\n\n)과 섞여 있거나 앞/뒤 여분이 과도하면 정적 본문을 삼키지 않도록 스킵
            const hasExtraSection =
              leadText.includes('\n\n') ||
              trailText.includes('\n\n') ||
              leadText.trim().length > 160 ||
              trailText.trim().length > 160;
            if (!hasExtraSection && s.length <= matcher.maxSpan && !isOccupied(0, s.length)) {
              return { start: 0, end: s.length, text: s };
            }
          } else if (cursor - start <= matcher.maxSpan && !isOccupied(start, cursor)) {
            return { start, end: cursor, text: s.slice(start, cursor) };
          }
        }
        searchFrom = start + Math.max(1, parts[0].length);
      }
    }
    return null;
  }

  function stripEdgePairedLtm(rawStr, customRules) {
    if (typeof rawStr !== 'string' || rawStr.length < 16) return { cleaned: rawStr, edgeSpans: [] };
    const pairedSpans = extractInlineLtmSpans(rawStr, { customRules, pairedOnly: true });
    if (pairedSpans.length === 0) return { cleaned: rawStr, edgeSpans: [] };
    const edgeSpans = [];
    for (const sp of pairedSpans) {
      const isAtLead = !rawStr.slice(0, sp.start).trim();
      const isAtTrail = !rawStr.slice(sp.end).trim();
      if (isAtLead || isAtTrail) edgeSpans.push(sp);
    }
    if (edgeSpans.length === 0) return { cleaned: rawStr, edgeSpans: [] };
    const cleaned = removeSpansPreservingSeam(rawStr, edgeSpans);
    if (!cleaned.trim()) return { cleaned: rawStr, edgeSpans: [] };
    return { cleaned, edgeSpans };
  }

  function analyzePromptStructure(messages, chatObj, opts) {
    const customRules = opts?.customRules || null;
    const chatMsgs = Array.isArray(chatObj?.message) ? chatObj.message : [];
    const chatIdSet = new Set();
    const chatIdToIndex = new Map();
    const disabledChatIdSet = new Set();
    const chatDataSet = new Set();
    let allBeforeIdx = -1;
    for (let i = 0; i < chatMsgs.length; i++) {
      if (chatMsgs[i]?.disabled === 'allBefore') {
        allBeforeIdx = i;
      }
    }
    let lastActiveUserData = '';
    let lastActiveUserChatId = '';
    for (let i = 0; i < chatMsgs.length; i++) {
      const cm = chatMsgs[i];
      const cid = typeof cm?.chatId === 'string' ? cm.chatId.trim() : '';
      const isDis = cm?.disabled === true || cm?.disabled === 'allBefore' || (allBeforeIdx >= 0 && i < allBeforeIdx) || cm?.isComment === true;
      if (cid) {
        chatIdSet.add(cid);
        chatIdToIndex.set(cid, i);
        if (isDis) disabledChatIdSet.add(cid);
      }
      if (!isDis && typeof cm?.data === 'string' && cm.data.trim()) {
        const trimmedData = cm.data.trim();
        chatDataSet.add(trimmedData);
        if (cm?.role === 'user') {
          lastActiveUserData = trimmedData;
          lastActiveUserChatId = cid;
        }
      }
    }
    const chatNote = typeof chatObj?.note === 'string' ? chatObj.note.trim() : '';
    const rawHpCut =
      chatObj?.scriptstate && typeof chatObj.scriptstate === 'object'
        ? chatObj.scriptstate.$hypaplus_cut ?? chatObj.scriptstate.hypaplus_cut
        : null;
    const parsedHpCut = rawHpCut != null && rawHpCut !== 'null' ? Number.parseInt(String(rawHpCut), 10) : NaN;
    const hypaplusCut = Number.isInteger(parsedHpCut) && parsedHpCut >= 0 ? parsedHpCut : null;

    const hasExplicitRemovableOrIds = messages.some(
      (m) =>
        m &&
        (m.removable === true ||
          (typeof m.memo === 'string' && m.memo && chatIdSet.has(m.memo)))
    );

    let newChatIdx = -1;
    for (let i = 0; i < messages.length; i++) {
      if (messages[i] && messages[i].memo === 'NewChat') {
        newChatIdx = i;
        break;
      }
    }

    // 선두 system 구간 끝 추정 (removable/chatId 없는 환경 폴백용)
    let afterLeadingSys = 0;
    while (afterLeadingSys < messages.length && messages[afterLeadingSys]?.role === 'system') {
      afterLeadingSys++;
    }

    let greetingIdx = -1;
    const seenAnonCounts = new Map();

    const items = messages.map((orig, idx) => {
      const m = orig && typeof orig === 'object' ? { ...orig } : { role: 'user', content: String(orig ?? '') };
      const role = String(m.role || 'user');
      const memo = typeof m.memo === 'string' ? m.memo : '';
      const isNewChat = memo === 'NewChat';
      const isSupaMemory = memo === 'supaMemory' || memo === 'hypaMemory';
      const isExample = typeof m.name === 'string' && m.name.startsWith('example_');
      const hasMultimodals = Array.isArray(m.multimodals) && m.multimodals.length > 0;
      const contentStr = typeof m.content === 'string' ? m.content : flattenContentValue(m.content).text;

      let isChatMsg = false;
      if ((role === 'user' || role === 'assistant') && !isNewChat && !isSupaMemory && !isExample) {
        if (hasExplicitRemovableOrIds) {
          isChatMsg = Boolean(m.removable === true || (memo && chatIdSet.has(memo)));
        } else if (newChatIdx >= 0) {
          isChatMsg = idx > newChatIdx && !isStandaloneLtmMessage(m, customRules);
        } else if (messages.length >= 3 && idx >= afterLeadingSys) {
          isChatMsg = !isStandaloneLtmMessage(m, customRules);
        }
      }

      return {
        origIdx: idx,
        msg: m,
        role,
        memo,
        contentStr,
        estTokens: estimateTokens(contentStr),
        isNewChat,
        isSupaMemory,
        isExample,
        hasMultimodals,
        isChatMsg,
        isGreeting: false,
        isTrailingPrefill: false,
        anchorId: '',
        region: 'pre',
        removed: false,
      };
    });

    // 구제: hasExplicitRemovableOrIds 환경에서 방금 입력한 마지막 user 메시지만 removable/chatId가 누락된 경우 chatObj 마지막 user 본문으로 판별 (CRLF 정규화 포함)
    if (hasExplicitRemovableOrIds && lastActiveUserData) {
      const normLastUser = lastActiveUserData.replace(/\r\n?/g, '\n');
      let curLastChat = -1;
      for (let i = 0; i < items.length; i++) {
        if (items[i].isChatMsg) curLastChat = i;
      }
      const lastChatAlreadyHasLastUser =
        curLastChat >= 0 &&
        items[curLastChat].role === 'user' &&
        ((lastActiveUserChatId && items[curLastChat].memo === lastActiveUserChatId) ||
          items[curLastChat].contentStr.replace(/\r\n?/g, '\n').includes(normLastUser));
      if (!lastChatAlreadyHasLastUser) {
        const hasLineBoundedMatch = (haystack, needle) => {
          let pos = haystack.indexOf(needle);
          while (pos >= 0) {
            const end = pos + needle.length;
            if ((pos === 0 || haystack[pos - 1] === '\n') && (end === haystack.length || haystack[end] === '\n')) {
              return true;
            }
            pos = haystack.indexOf(needle, pos + 1);
          }
          return false;
        };
        for (let i = items.length - 1; i > curLastChat; i--) {
          const it = items[i];
          const normContent = it.contentStr.replace(/\r\n?/g, '\n');
          const normTrim = normContent.trim();
          if (
            it.role === 'user' &&
            !it.isChatMsg &&
            !it.isNewChat &&
            !it.isSupaMemory &&
            !it.isExample &&
            (normTrim === normLastUser ||
              stripEdgePairedLtm(normContent, customRules).cleaned.trim() === normLastUser ||
              (normLastUser.length >= 4 &&
                normTrim.length > normLastUser.length &&
                normTrim.endsWith(normLastUser) &&
                normTrim[normTrim.length - normLastUser.length - 1] === '\n') ||
              (normLastUser.length >= 6 &&
                normContent.length > normLastUser.length &&
                hasLineBoundedMatch(normContent, normLastUser)))
          ) {
            it.isChatMsg = true;
            break;
          }
        }
      }
    }

    // Greeting 식별: NewChat 바로 뒤 첫 비-chat assistant 메시지 (또는 removable 없을 때 NewChat 직후 첫 assistant)
    if (newChatIdx >= 0) {
      for (let i = newChatIdx + 1; i < items.length; i++) {
        const it = items[i];
        if (it.isChatMsg) {
          if (!hasExplicitRemovableOrIds && it.role === 'assistant' && i === newChatIdx + 1) {
            it.isChatMsg = false;
            it.isGreeting = true;
            greetingIdx = i;
          }
          break;
        }
        if (it.role === 'assistant' && !it.isExample && !it.isSupaMemory && !isStandaloneLtmMessage(it.msg, customRules)) {
          it.isGreeting = true;
          greetingIdx = i;
          break;
        }
      }
    }

    // 마지막 비-removable assistant prefill 판별
    let firstChatIdx = -1;
    let lastChatIdx = -1;
    for (let i = 0; i < items.length; i++) {
      if (items[i].isChatMsg) {
        if (firstChatIdx < 0) firstChatIdx = i;
        lastChatIdx = i;
      }
    }

    // NewChat 마커가 없는 프리셋에서도 firstChatIdx 앞쪽의 단독 비-chat assistant를 Greeting으로 인식
    // (사이에 끼어든 Depth 주입 system / supaMemory / 단독 LTM은 건너뛰되 few-shot user-assistant 페어는 제외)
    if (newChatIdx < 0 && greetingIdx < 0 && firstChatIdx > 0) {
      for (let candIdx = firstChatIdx - 1; candIdx >= 0; candIdx--) {
        const cand = items[candIdx];
        if (!cand || cand.isChatMsg) break;
        if (cand.role === 'system' || cand.isSupaMemory || isStandaloneLtmMessage(cand.msg, customRules)) {
          continue;
        }
        if (cand.role === 'assistant' && !cand.isExample) {
          const prev = candIdx > 0 ? items[candIdx - 1] : null;
          const prevIsLargeSettingBlock = Boolean(
            prev &&
              prev.role === 'user' &&
              (prev.estTokens >= STATIC_PROMOTE_TO_SYS_MIN_TOKENS || prev.contentStr.length >= 6000) &&
              !items.slice(0, candIdx - 1).some((x) => x && x.role === 'assistant' && !x.isExample)
          );
          const precededByFewShotUser = Boolean(
            prev &&
              prev.role === 'user' &&
              !prev.isExample &&
              !prev.isSupaMemory &&
              !prevIsLargeSettingBlock &&
              !isStandaloneLtmMessage(prev.msg, customRules)
          );
          if (!precededByFewShotUser) {
            cand.isGreeting = true;
            greetingIdx = candIdx;
          }
        }
        break;
      }
    }

    let trailingPrefillIdx = -1;
    if (lastChatIdx >= 0 && items.length - 1 > lastChatIdx) {
      const last = items[items.length - 1];
      if (last.role === 'assistant' && !last.isChatMsg && !last.isExample && !last.isSupaMemory) {
        last.isTrailingPrefill = true;
        trailingPrefillIdx = items.length - 1;
      }
    }

    // 안정 anchorId 부여 (마지막 user에 JevArchive 등 앞/뒤 쌍 태그 LTM이 붙어 있으면 순수 유저 대사 기준으로 해시해 다음 턴 앵커 일치 보장!)
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it.isChatMsg) continue;
      if (it.memo && it.memo !== 'NewChat' && it.memo !== 'supaMemory' && it.memo !== 'hypaMemory') {
        it.anchorId = it.memo;
      } else {
        let hashSource =
          i === lastChatIdx && it.role === 'user' && typeof it.msg.content === 'string'
            ? stripEdgePairedLtm(it.contentStr, customRules).cleaned
            : it.contentStr;
        if (
          i === lastChatIdx &&
          it.role === 'user' &&
          lastActiveUserData.length >= 4 &&
          typeof hashSource === 'string'
        ) {
          const normHashSrc = hashSource.replace(/\r\n?/g, '\n');
          const normLastUser = lastActiveUserData.replace(/\r\n?/g, '\n');
          let mIdx = -1;
          let sFrom = normHashSrc.length;
          while (sFrom >= 0) {
            const idx = normHashSrc.lastIndexOf(normLastUser, sFrom);
            if (idx < 0) break;
            const end = idx + normLastUser.length;
            if ((idx === 0 || normHashSrc[idx - 1] === '\n') && (end === normHashSrc.length || normHashSrc[end] === '\n')) {
              mIdx = idx;
              break;
            }
            if (idx === 0) break;
            sFrom = idx - 1;
          }
          if (mIdx < 0) mIdx = normHashSrc.lastIndexOf(normLastUser);
          if (mIdx >= 0) {
            const leadLen = normHashSrc.slice(0, mIdx).trim().length;
            const trailLen = normHashSrc.slice(mIdx + normLastUser.length).trim().length;
            if ((mIdx >= 48 && trailLen === 0) || (normLastUser.length >= 6 && leadLen + trailLen >= 12)) {
              hashSource = normLastUser;
            }
          }
        }
        const base = `anon:${it.role}:${fnv1aHex(hashSource)}`;
        const cnt = (seenAnonCounts.get(base) || 0) + 1;
        seenAnonCounts.set(base, cnt);
        it.anchorId = cnt === 1 ? base : `${base}#${cnt}`;
      }
    }

    const chatRegionStart =
      newChatIdx >= 0
        ? newChatIdx
        : greetingIdx >= 0
          ? greetingIdx
          : firstChatIdx >= 0
            ? firstChatIdx
            : items.length;

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.isTrailingPrefill) {
        it.region = 'prefill';
      } else if (i < chatRegionStart) {
        it.region = 'pre';
      } else if (lastChatIdx >= 0 && i > lastChatIdx) {
        it.region = 'post';
      } else {
        it.region = 'chat';
      }
    }

    return {
      items,
      chatIdSet,
      chatIdToIndex,
      disabledChatIdSet,
      chatDataSet,
      lastActiveUserData,
      chatNote,
      hypaplusCut,
      newChatIdx,
      greetingIdx,
      firstChatIdx,
      lastChatIdx,
      chatRegionStart,
      trailingPrefillIdx,
      hasExplicitRemovableOrIds,
    };
  }

  function buildPrevChatWindowIds(currentIds, startPos) {
    if (!Array.isArray(currentIds) || currentIds.length === 0) return [];
    if (currentIds.length <= 40) return [...currentIds];
    const head = currentIds.slice(0, 24);
    const out = [...head];
    const seen = new Set(head);
    const pinIdx = Number.isInteger(startPos) && startPos > 0 ? startPos : 24;
    for (let i = pinIdx; i < currentIds.length && out.length < 40; i++) {
      if (!seen.has(currentIds[i])) {
        seen.add(currentIds[i]);
        out.push(currentIds[i]);
      }
    }
    return out;
  }

  function applyQuantizedSlidingWindow(struct, state, config, modelCtx) {
    const chatItems = struct.items.filter((it) => it.isChatMsg && !it.removed);
    const totalBeforeTokens = struct.items.reduce((acc, it) => acc + (it.removed ? 0 : it.estTokens), 0);
    const currentIds = chatItems.map((it) => it.anchorId);

    const nextPrevTotalTokens =
      Number.isFinite(totalBeforeTokens) && totalBeforeTokens > 0 ? Math.round(totalBeforeTokens) : null;

    if (chatItems.length <= MIN_KEEP_CHAT_MSGS) {
      // 대화가 짧으면 기존 핀이 사라졌을 때만 리셋
      if (state.windowStartChatId && !currentIds.includes(state.windowStartChatId)) {
        state.windowStartChatId = null;
        state.windowStartChatIndex = null;
      }
      state.prevChatIds = buildPrevChatWindowIds(currentIds, 0);
      state.prevFirstChatId = currentIds[0] || null;
      state.prevChatCount = currentIds.length;
      state.prevLastChatId = currentIds[currentIds.length - 1] || null;
      state.prevTotalBeforeTokens = nextPrevTotalTokens;
      return { trimmedCount: 0, chunkStepFired: false, pinnedId: state.windowStartChatId };
    }

    const firstCurrId = currentIds[0];
    const lastCurrId = currentIds[currentIds.length - 1] || null;
    const firstCurrObjIdx = struct.chatIdToIndex.has(firstCurrId) ? struct.chatIdToIndex.get(firstCurrId) : null;
    const hasReliableChatObj = struct.chatIdSet.size > 0;
    const isDroppedManualDeleteOrDisable = (id) => {
      if (!id || id.startsWith('anon:') || !hasReliableChatObj) return false;
      return !struct.chatIdSet.has(id) || struct.disabledChatIdSet.has(id);
    };
    const grewAtTail =
      state.prevChatCount > 0 &&
      currentIds.length > state.prevChatCount &&
      Boolean(state.prevLastChatId) &&
      lastCurrId !== state.prevLastChatId;
    let startPos = 0;
    let needsReactiveChunkTrim = false;
    let skippedLtmCut = false;

    const customRules = config?.customLtmRules;
    const hasStockLtm = struct.items.some((it) => it && it.isSupaMemory && !it.removed);
    const hasCurrentTurnBardWiki = struct.items.some(
      (it) => it && !it.removed && typeof it.contentStr === 'string' && looksLikeBardWikiBlock(it.contentStr)
    );
    const hasNonStockLtm = struct.items.some((it, idx) => {
      if (!it || it.removed) return false;
      if (!it.isChatMsg) {
        return (
          isStandaloneLtmMessage(it.msg, customRules) ||
          (it.role === 'system' && extractInlineLtmSpans(it.contentStr, { customRules }).length > 0)
        );
      }
      return (
        idx === struct.lastChatIdx &&
        it.role === 'user' &&
        typeof it.contentStr === 'string' &&
        extractInlineLtmSpans(it.contentStr, { customRules, pairedOnly: true }).length > 0
      );
    });
    const isLtmManagedFrontCut = (prevObjIdx, firstCurrInPrev, baselineChatCount) => {
      const effBaselineCount = typeof baselineChatCount === 'number' ? baselineChatCount : state.prevChatCount;
      // 1) HypaPlus CBS process 핸들러($hypaplus_cut)로 요약 완료된 앞 대화가 숨겨진 경우
      if (
        Number.isInteger(struct.hypaplusCut) &&
        struct.hypaplusCut > 0 &&
        firstCurrObjIdx != null &&
        firstCurrObjIdx >= struct.hypaplusCut &&
        firstCurrObjIdx <= struct.hypaplusCut + 3
      ) {
        return true;
      }
      // 2) 순정 HypaV3/SupaMemory 요약 청크 절삭: supaMemory 블록이 있고 maxContext 대비 여유 있는 상태에서 다수 턴이 한꺼번에 점프
      if (
        hasStockLtm &&
        prevObjIdx != null &&
        firstCurrObjIdx != null &&
        firstCurrObjIdx - prevObjIdx >= 3 &&
        (modelCtx?.detectedMaxContext == null || totalBeforeTokens < Math.floor(modelCtx.detectedMaxContext * 0.85))
      ) {
        return true;
      }
      const jumpedAtLeast3 =
        (prevObjIdx != null && firstCurrObjIdx != null && firstCurrObjIdx - prevObjIdx >= 3) ||
        firstCurrInPrev >= 3 ||
        (effBaselineCount > 0 && currentIds.length <= effBaselineCount - 3);
      // 3-A) 외부 LTM 대량 요약 컷: 앞쪽 다수 턴(>=3) 점프 + 총 토큰 현저 감소(< 88%)
      if (
        state.prevTotalBeforeTokens != null &&
        state.prevTotalBeforeTokens >= 8000 &&
        totalBeforeTokens < Math.floor(state.prevTotalBeforeTokens * 0.88) &&
        jumpedAtLeast3
      ) {
        return true;
      }
      // 3-B) 비-순정 LTM 블록(AC2·JevArchive·Librarian·커스텀 등) 존재 시 요약 컷
      if (
        hasNonStockLtm &&
        jumpedAtLeast3 &&
        (modelCtx?.detectedMaxContext == null || totalBeforeTokens < Math.floor(modelCtx.detectedMaxContext * 0.85)) &&
        (state.prevTotalBeforeTokens == null || totalBeforeTokens < Math.floor(state.prevTotalBeforeTokens * 0.95))
      ) {
        return true;
      }
      // 3-C) 구 state 마이그레이션(prevTotalBeforeTokens == null) 방어: 12턴 이상에서 5턴 이상 대량 감소 + 앞쪽 5턴+ 점프
      const jumpedAtLeast5 =
        (prevObjIdx != null && firstCurrObjIdx != null && firstCurrObjIdx - prevObjIdx >= 5) ||
        firstCurrInPrev >= 5;
      if (
        state.prevTotalBeforeTokens == null &&
        effBaselineCount >= 12 &&
        currentIds.length <= effBaselineCount - 5 &&
        jumpedAtLeast5
      ) {
        return true;
      }
      // 3-D) 소규모(1~2턴) LTM 요약 컷: LTM 블록 존재 + 총 토큰 10%+ 급감 + maxContext 대비 여유 -> inferredCeilingTokens 오염 및 이중 절삭 차단
      if (
        (hasStockLtm || hasNonStockLtm) &&
        state.prevTotalBeforeTokens != null &&
        totalBeforeTokens < state.prevTotalBeforeTokens * 0.90 &&
        (modelCtx?.detectedMaxContext == null || totalBeforeTokens < modelCtx.detectedMaxContext * 0.90)
      ) {
        return true;
      }
      // 3-E) RisuBard/BardWiki 관리 앞단 컷: 현재 턴 메시지에 BardWiki 존재 + 실제 헤드룸 여유 증거 필수
      if (hasCurrentTurnBardWiki) {
        const maxCtx = modelCtx?.detectedMaxContext;
        if (Number.isFinite(maxCtx) && maxCtx > 0) {
          if (totalBeforeTokens < Math.floor(maxCtx * 0.90)) {
            return true;
          }
        } else {
          const underInferredCeiling =
            !state.inferredCeilingTokens || totalBeforeTokens < Math.floor(state.inferredCeilingTokens * 0.88);
          const droppedMessages =
            prevObjIdx != null && firstCurrObjIdx != null && firstCurrObjIdx > prevObjIdx
              ? firstCurrObjIdx - prevObjIdx
              : firstCurrInPrev > 0
                ? firstCurrInPrev
                : effBaselineCount > currentIds.length
                  ? effBaselineCount - currentIds.length
                  : 0;
          const mildOrShrunkTokens =
            state.prevTotalBeforeTokens == null ||
            totalBeforeTokens <= Math.floor(state.prevTotalBeforeTokens * 1.05);
          if (underInferredCeiling && (jumpedAtLeast3 || (droppedMessages >= 1 && mildOrShrunkTokens))) {
            return true;
          }
        }
      }
      return false;
    };

    if (state.windowStartChatId) {
      const pinPos = chatItems.findIndex((it) => it.anchorId === state.windowStartChatId);
      if (pinPos >= 0) {
        startPos = pinPos;
      } else {
        // 핀 사라짐 -> 사용자 수동 삭제/되감기 vs LTM 요약 컷 vs RisuAI 앞쪽 슬라이딩 오버플로 구별
        const pinManualDrop = isDroppedManualDeleteOrDisable(state.windowStartChatId);
        const prevIdxInHist = state.prevChatIds.indexOf(state.windowStartChatId);
        const firstCurrInPrev = state.prevChatIds.indexOf(firstCurrId);
        const effectiveJumpInPrev =
          prevIdxInHist >= 0 && firstCurrInPrev >= 0 ? firstCurrInPrev - prevIdxInHist : firstCurrInPrev;
        const prevFirstObjIdx =
          state.prevFirstChatId && struct.chatIdToIndex.has(state.prevFirstChatId)
            ? struct.chatIdToIndex.get(state.prevFirstChatId)
            : null;
        const pinOffset =
          prevIdxInHist >= 0
            ? prevIdxInHist
            : state.windowStartChatIndex != null && prevFirstObjIdx != null && state.windowStartChatIndex > prevFirstObjIdx
              ? state.windowStartChatIndex - prevFirstObjIdx
              : 0;
        const pinBaselineCount =
          pinOffset > 0 && state.prevChatCount > pinOffset ? state.prevChatCount - pinOffset : state.prevChatCount;
        const untrustedFrontDropOk = effectiveJumpInPrev >= 2 || (effectiveJumpInPrev === 1 && grewAtTail);
        const overflowByChatObj =
          !pinManualDrop &&
          state.windowStartChatIndex != null &&
          firstCurrObjIdx != null &&
          firstCurrObjIdx > state.windowStartChatIndex;
        const overflowByPrevList =
          !pinManualDrop && prevIdxInHist >= 0 && firstCurrInPrev > prevIdxInHist;
        const overflowByOverlap =
          !pinManualDrop &&
          !overflowByChatObj &&
          !overflowByPrevList &&
          state.prevFirstChatId &&
          state.prevFirstChatId !== firstCurrId &&
          (hasReliableChatObj ? effectiveJumpInPrev > 0 : untrustedFrontDropOk && totalBeforeTokens >= 4000);

        if (overflowByChatObj || overflowByPrevList || overflowByOverlap) {
          if (isLtmManagedFrontCut(state.windowStartChatIndex, effectiveJumpInPrev, pinBaselineCount)) {
            skippedLtmCut = true;
            state.windowStartChatId = null;
            state.windowStartChatIndex = null;
          } else {
            needsReactiveChunkTrim = true;
            if (hasReliableChatObj) {
              state.inferredCeilingTokens = Math.max(8000, totalBeforeTokens);
            }
            state.windowStartChatId = null;
            state.windowStartChatIndex = null;
          }
        } else {
          // 되감기 / 수동 삭제 / 채팅 초기화
          state.windowStartChatId = null;
          state.windowStartChatIndex = null;
        }
      }
    } else if (state.prevFirstChatId && state.prevFirstChatId !== firstCurrId) {
      const manualDrop = isDroppedManualDeleteOrDisable(state.prevFirstChatId);
      if (!manualDrop) {
        const firstCurrInPrev = state.prevChatIds.indexOf(firstCurrId);
        const untrustedFrontDropOk = firstCurrInPrev >= 2 || (firstCurrInPrev === 1 && grewAtTail);
        const prevFirstObjIdx = struct.chatIdToIndex.has(state.prevFirstChatId)
          ? struct.chatIdToIndex.get(state.prevFirstChatId)
          : null;
        const frontDropped =
          (prevFirstObjIdx != null && firstCurrObjIdx != null && firstCurrObjIdx > prevFirstObjIdx) ||
          (hasReliableChatObj ? firstCurrInPrev > 0 : untrustedFrontDropOk && totalBeforeTokens >= 4000);
        if (frontDropped) {
          if (isLtmManagedFrontCut(prevFirstObjIdx, firstCurrInPrev)) {
            skippedLtmCut = true;
          } else {
            needsReactiveChunkTrim = true;
            if (hasReliableChatObj) {
              state.inferredCeilingTokens = Math.max(8000, totalBeforeTokens);
            }
          }
        }
      }
    }

    // 더 큰 프롬프트가 앞쪽 탈락 없이 통과했다면 낡은 추정 상한 자동 만료
    if (
      !needsReactiveChunkTrim &&
      state.inferredCeilingTokens != null &&
      state.prevFirstChatId === firstCurrId &&
      totalBeforeTokens > Math.round(state.inferredCeilingTokens * 1.05)
    ) {
      state.inferredCeilingTokens = null;
    }

    // 유효 트리거 한도 결정 (수동 설정 > generationInfo/CBS maxContext * 0.92 > 학습된 오버플로 상한 * 0.95)
    let triggerTokens = null;
    if (config.windowMaxTokens >= 8000) {
      triggerTokens = config.windowMaxTokens;
    } else if (modelCtx?.detectedMaxContext >= 8000) {
      triggerTokens = Math.max(6000, Math.floor(modelCtx.detectedMaxContext * 0.92));
    } else if (state.inferredCeilingTokens >= 8000) {
      triggerTokens = Math.max(6000, Math.floor(state.inferredCeilingTokens * 0.95));
    }

    const maxStartPos = Math.max(0, chatItems.length - MIN_KEEP_CHAT_MSGS);
    if (startPos > maxStartPos) {
      startPos = maxStartPos;
      if (startPos > 0) {
        const clamped = chatItems[startPos];
        state.windowStartChatId = clamped.anchorId;
        state.windowStartChatIndex = struct.chatIdToIndex.has(clamped.anchorId)
          ? struct.chatIdToIndex.get(clamped.anchorId)
          : null;
      } else {
        state.windowStartChatId = null;
        state.windowStartChatIndex = null;
      }
    }

    // 현재 핀 이후 남은 토큰량 계산 (Module 1 생존 로어북 앵커 · 정적 앵커 토큰 포함)
    let droppedBeforePinTokens = 0;
    for (let i = 0; i < startPos; i++) droppedBeforePinTokens += chatItems[i].estTokens;
    const keptIdSet = new Set(currentIds.slice(startPos));
    const needRawInputScan =
      (config.modules?.lorebookAnchor && Array.isArray(state.loreLedger) && state.loreLedger.length > 0) ||
      (config.modules?.tailRelocation && Array.isArray(state.staticAnchorLedger) && state.staticAnchorLedger.length > 0);
    const rawNonChatHashes = new Set();
    const rawNonChatBodies = [];
    const rawTailTexts = [];
    if (needRawInputScan) {
      for (const it of struct.items) {
        if (!it || it.removed) continue;
        const body = it.contentStr.trim();
        if (!body) continue;
        if (!it.isChatMsg) {
          rawNonChatHashes.add(fullHashWithLen(body));
          rawNonChatBodies.push(body);
          if (it.region === 'post' && it.role === 'user' && body.length >= 400) {
            const lines = body.replace(/\r\n?/g, '\n').split('\n');
            const rest = lines.slice(1).join('\n').trim();
            if (rest.length >= 400) rawNonChatHashes.add(fullHashWithLen(rest));
          }
        } else if (it === struct.items[struct.lastChatIdx] && it.role === 'user') {
          rawTailTexts.push(body);
        }
      }
    }
    let survivingLoreTokens = 0;
    if (config.modules?.lorebookAnchor && Array.isArray(state.loreLedger) && state.loreLedger.length > 0) {
      for (const le of state.loreLedger) {
        if (le && keptIdSet.has(le.anchorId) && typeof le.text === 'string') {
          const lt = le.text.trim();
          const alreadyInInput =
            Boolean(lt) &&
            (rawNonChatHashes.has(fullHashWithLen(lt)) || rawNonChatBodies.some((b) => b.includes(lt)));
          if (!alreadyInInput) {
            survivingLoreTokens += estimateTokens(le.text);
          }
        }
      }
    }
    let survivingStaticAnchorTokens = 0;
    if (config.modules?.tailRelocation && Array.isArray(state.staticAnchorLedger) && state.staticAnchorLedger.length > 0) {
      // 이미 이번 턴 원본 struct.items에 그대로 들어 있는 정적 카드는 totalBeforeTokens에 포함돼 있으므로 이중 계상 방지!
      for (const se of state.staticAnchorLedger) {
        if (!se || typeof se.text !== 'string') continue;
        if (se.placement === 'pre' || (se.anchorId && keptIdSet.has(se.anchorId))) {
          const alreadyInInput =
            (se.hash && rawNonChatHashes.has(se.hash)) ||
            rawTailTexts.some((t) => t.includes(se.text));
          if (!alreadyInInput) {
            survivingStaticAnchorTokens += se.estTokens || estimateTokens(se.text);
          }
        }
      }
    }
    const postPinTotalTokens = Math.max(
      0,
      totalBeforeTokens - droppedBeforePinTokens + survivingLoreTokens + survivingStaticAnchorTokens
    );

    let chunkStepFired = false;
    if (needsReactiveChunkTrim || (triggerTokens != null && postPinTotalTokens > triggerTokens)) {
      let remChatTokens = 0;
      for (let i = startPos; i < chatItems.length; i++) remChatTokens += chatItems[i].estTokens;
      const pctDrop = Math.max(800, Math.round((remChatTokens * config.windowChunkPct) / 100));
      const budgetTargetAfter =
        triggerTokens != null ? Math.floor(triggerTokens * (1 - config.windowChunkPct / 100)) : null;
      const budgetDrop = budgetTargetAfter != null ? Math.max(0, postPinTotalTokens - budgetTargetAfter) : 0;
      const dropGoal = Math.max(pctDrop, budgetDrop);

      let newStart = startPos;
      let acc = 0;
      while (newStart < maxStartPos && acc < dropGoal) {
        acc += Math.max(1, chatItems[newStart].estTokens);
        newStart++;
      }
      // assistant 고아 방지: 바로 다음이 user이고 최소 유지 개수 내라면 user 경계에 정렬
      if (
        newStart < maxStartPos &&
        chatItems[newStart]?.role === 'assistant' &&
        chatItems[newStart + 1]?.role === 'user'
      ) {
        newStart++;
      }
      if (newStart > startPos || (needsReactiveChunkTrim && newStart > 0)) {
        startPos = newStart;
        const pinned = chatItems[startPos];
        state.windowStartChatId = pinned.anchorId;
        state.windowStartChatIndex = struct.chatIdToIndex.has(pinned.anchorId)
          ? struct.chatIdToIndex.get(pinned.anchorId)
          : null;
        chunkStepFired = true;
      }
    }

    let trimmedCount = 0;
    for (let i = 0; i < startPos; i++) {
      chatItems[i].removed = true;
      trimmedCount++;
    }

    state.prevChatIds = buildPrevChatWindowIds(currentIds, startPos);
    state.prevFirstChatId = firstCurrId || null;
    state.prevChatCount = currentIds.length;
    state.prevLastChatId = lastCurrId;
    state.prevTotalBeforeTokens = nextPrevTotalTokens;
    return {
      trimmedCount,
      chunkStepFired,
      pinnedId: state.windowStartChatId,
      skippedLtmCut,
    };
  }

  function matchesAuthorNoteText(text, chatNote, charName, userName) {
    if (!chatNote) return false;
    let expandedNote = stripLoreDecorators(chatNote).replace(/\{\{\/\/[\s\S]*?\}\}/g, '').trim();
    if (charName) expandedNote = expandedNote.replace(/\{\{(?:char|bot)\}\}|<(?:char|bot)>/gi, () => charName);
    if (userName) expandedNote = expandedNote.replace(/\{\{user\}\}|<user>/gi, () => userName);
    const normNote = expandedNote.replace(/\s+/g, ' ').trim();
    if (normNote.length < 8) return false;
    const normText = String(text || '').replace(/\s+/g, ' ').trim();
    if (!normText) return false;
    if (normText === normNote) return true;
    const head = normNote.slice(0, 64);
    if (head.length >= 8 && normText.includes(head) && normText.length <= normNote.length * 2.5 + 180) {
      return true;
    }
    return false;
  }

  function normalizeLoreBodyForOverlap(lb, charName, userName) {
    if (!lb || lb.mode === 'folder' || lb.enabled === false) return '';
    if (typeof lb.content !== 'string' || hasDontActivateLoreDecorator(lb.content)) return '';
    let body = stripLoreDecorators(lb.content);
    if (!body) return '';
    body = body.replace(/\{\{\/\/[\s\S]*?\}\}/g, '').trim();
    if (!body) return '';
    if (charName) body = body.replace(/\{\{(?:char|bot)\}\}|<(?:char|bot)>/gi, () => charName);
    if (userName) body = body.replace(/\{\{user\}\}|<user>/gi, () => userName);
    return body.trim();
  }

  function buildLoreMatchersList(lorebookEntries, charName, userName, opts) {
    const matchers = [];
    const evaluatedMap = opts?.evaluatedMap instanceof Map ? opts.evaluatedMap : null;
    const dupIds = collectDuplicateLoreIds(lorebookEntries);
    if (Array.isArray(lorebookEntries)) {
      const alwaysBodies = [];
      const alwaysMatchers = [];
      for (const lb of lorebookEntries) {
        if (!lb || lb.mode === 'folder' || lb.enabled === false || typeof lb.content !== 'string') continue;
        if (hasDontActivateLoreDecorator(lb.content)) continue;
        if (!isAlwaysActiveLorebook(lb)) continue;
        const lbKey = buildLoreEntryStableKey(lb, dupIds);
        if (evaluatedMap && evaluatedMap.has(lbKey)) {
          const evalBody = String(evaluatedMap.get(lbKey) || '').replace(/\r\n?/g, '\n').trim();
          if (evalBody && evalBody.replace(/\s+/g, '').length >= 16) {
            alwaysBodies.push(evalBody);
          }
        }
        const body = normalizeLoreBodyForOverlap(lb, charName, userName);
        if (body && body.replace(/\s+/g, '').length >= 16) alwaysBodies.push(body);
        const am = buildLoreMatcher(lb, charName, userName, { onlyAlwaysActive: true, evaluatedMap, duplicateIdSet: dupIds });
        if (am) alwaysMatchers.push(am);
      }

      const collectMatcherPatternLines = (matcher) => {
        if (!matcher) return [];
        if (matcher.kind === 'cbs_ast') {
          const pats =
            matcher.astMode === 'anchored' && matcher.spec?.mandatory
              ? matcher.spec.mandatory
              : matcher.astMode === 'branches' && Array.isArray(matcher.branches) && matcher.branches[0]?.mandatory
                ? matcher.branches[0].mandatory
                : [];
          return pats
            .map((p) => (p.kind === 'exact' ? p.text : Array.isArray(p.parts) ? p.parts.join(' ') : ''))
            .filter((s) => s.replace(/\s+/g, '').length >= 8);
        }
        if (matcher.kind === 'parts' && Array.isArray(matcher.parts)) {
          return matcher.parts.filter((s) => s.replace(/\s+/g, '').length >= 8);
        }
        return [];
      };

      const matcherCoversLine = (am, line) => {
        if (!am || !line) return false;
        if (am.kind === 'exact' || am.kind === 'evaluated_exact') return am.literal.includes(line);
        if (am.kind === 'parts' && Array.isArray(am.parts)) return am.parts.some((ap) => ap.includes(line) || line.includes(ap));
        if (am.kind === 'cbs_ast' && Array.isArray(am.allPatterns)) {
          return am.allPatterns.some((pat) => matchAstLinePattern(line, pat));
        }
        return false;
      };

      const overlapsActiveAlways = (m) => {
        if (m.kind === 'exact' || m.kind === 'evaluated_exact') {
          if (alwaysBodies.some((b) => b.includes(m.literal) || m.literal.includes(b))) return true;
          if (
            alwaysMatchers.some((am) => {
              if (am.kind === 'exact' || am.kind === 'evaluated_exact') {
                return am.literal.includes(m.literal) || m.literal.includes(am.literal);
              }
              return Boolean(findLoreSpanInText(m.literal, am, [], { isStandalone: true }));
            })
          ) {
            return true;
          }
          return false;
        }
        if (alwaysBodies.some((b) => Boolean(findLoreSpanInText(b, m, [], { isStandalone: true })))) return true;
        if (
          m.kind === 'parts' &&
          alwaysMatchers.some(
            (am) => am.kind === 'parts' && m.parts.every((mp) => am.parts.some((ap) => ap.includes(mp)))
          )
        ) {
          return true;
        }
        if (
          m.kind === 'cbs_ast' &&
          alwaysMatchers.some((am) => {
            if (am.kind === 'exact' || am.kind === 'evaluated_exact') {
              return Boolean(findLoreSpanInText(am.literal, m, [], { isStandalone: true }));
            }
            if (am.kind === 'cbs_ast' || am.kind === 'parts') {
              const mLines = collectMatcherPatternLines(m);
              if (mLines.length > 0 && mLines.every((ml) => matcherCoversLine(am, ml))) return true;
            }
            return false;
          })
        ) {
          return true;
        }
        return false;
      };

      for (const lb of lorebookEntries) {
        const m = buildLoreMatcher(lb, charName, userName, { evaluatedMap, duplicateIdSet: dupIds });
        if (m && !overlapsActiveAlways(m)) matchers.push(m);
      }
      matchers.sort((a, b) => b.weight - a.weight);
    }
    return matchers;
  }

  function propagateCachePointBackward(struct, removedItem) {
    if (!removedItem?.msg?.cachePoint) return;
    const idx = struct.items.indexOf(removedItem);
    for (let j = idx - 1; j >= 0; j--) {
      const prevIt = struct.items[j];
      if (!prevIt.removed && prevIt.region === removedItem.region) {
        prevIt.msg.cachePoint = true;
        return;
      }
    }
    for (let j = idx - 1; j >= 0; j--) {
      const prevIt = struct.items[j];
      if (!prevIt.removed && !prevIt.isNewChat) {
        prevIt.msg.cachePoint = true;
        return;
      }
    }
  }

  function isSimpleUserInputHeading(txt) {
    const t = String(txt || '').trim();
    return t.length <= 32 && /^#{1,4}\s+(?:user(?:'s)?\s*input|input|유저\s*입력)\s*:?\s*$/i.test(t);
  }

  function isPostItemBeforeAssistantWall(struct, idx) {
    if (!struct || struct.lastChatIdx < 0 || idx <= struct.lastChatIdx) return false;
    if (struct.items[struct.lastChatIdx]?.role !== 'user') return false;
    if (!struct.hasExplicitRemovableOrIds || struct.chatIdSet.size === 0) return false;
    for (let k = struct.lastChatIdx + 1; k < idx; k++) {
      const between = struct.items[k];
      if (between && !between.removed && (between.role === 'assistant' || between.role === 'model')) {
        return false;
      }
    }
    for (let k = idx + 1; k < struct.items.length; k++) {
      const x = struct.items[k];
      if (x && !x.removed && x.region === 'post' && !x.isTrailingPrefill && (x.role === 'assistant' || x.role === 'model')) {
        return true;
      }
    }
    return false;
  }

  function isAnchorableStaticBlock(text, ctx) {
    const body = String(text || '').trim();
    if (!body) return false;
    if (ctx?.isAuthorNote || ctx?.isDynLore) return false;
    if (isCachePinnedStaticText(body) || hasAc2PdfTransportMarker(body)) return false;
    if (isMutableLtmDirective(body, ctx?.label || '')) return false;
    const customRules = Array.isArray(ctx?.customRules) ? ctx.customRules : [];
    if (isStandaloneLtmMessage({ role: 'system', content: body }, customRules)) return false;
    if (extractInlineLtmSpans(body, { customRules }).length > 0) return false;
    if (ctx?.chatNote && matchesAuthorNoteText(body, ctx.chatNote, ctx.charName || '', ctx.userName || '')) return false;
    return true;
  }

  function isQualifyingStaticPreUserItem(struct, idx, customRules) {
    if (!struct || !Array.isArray(struct.items)) return false;
    const it = struct.items[idx];
    if (
      !it ||
      it.removed ||
      it.region !== 'pre' ||
      it.role !== 'user' ||
      it.isChatMsg ||
      it.isNewChat ||
      it.isGreeting ||
      it.isExample ||
      it.isSupaMemory ||
      it.hasMultimodals ||
      it.ltmManaged ||
      typeof it.msg?.content !== 'string'
    ) {
      return false;
    }
    const body = it.contentStr.trim();
    if (!body) return false;
    if (hasAc2PdfTransportMarker(body)) return false;
    if (isStandaloneLtmMessage(it.msg, customRules)) return false;
    const estTok = estimateTokens(body);
    if (estTok < STATIC_PROMOTE_TO_SYS_MIN_TOKENS && body.length < 6000) return false;

    // Closed few-shot guard: protect multi-turn user->assistant few-shot pairs (including >=2,000-tok final pair!)
    let nextPre = null;
    let nextPreIdx = -1;
    for (let k = idx + 1; k < struct.chatRegionStart; k++) {
      if (struct.items[k] && !struct.items[k].removed) {
        nextPre = struct.items[k];
        nextPreIdx = k;
        break;
      }
    }
    if (nextPre && nextPre.role === 'assistant' && !nextPre.isGreeting) {
      let hasPriorNonExamplePreAssistant = false;
      for (let k = 0; k < idx; k++) {
        const prevIt = struct.items[k];
        if (
          prevIt &&
          !prevIt.removed &&
          prevIt.region === 'pre' &&
          prevIt.role === 'assistant' &&
          !prevIt.isGreeting &&
          !prevIt.isExample
        ) {
          hasPriorNonExamplePreAssistant = true;
          break;
        }
      }
      let hasAnotherPreUserAfter = false;
      for (let k = nextPreIdx + 1; k < struct.chatRegionStart; k++) {
        const afterIt = struct.items[k];
        if (afterIt && !afterIt.removed && afterIt.role === 'user') {
          hasAnotherPreUserAfter = true;
          break;
        }
      }
      const looksStructuredSetting =
        isLikelyStaticCardBlock(body) ||
        /^(?:#{1,4}\s+\S|<[a-zA-Z_][a-zA-Z0-9_-]{1,32}(?:\s|>)|\[[^\]\r\n]{2,60}\])/.test(body);
      if (hasPriorNonExamplePreAssistant || hasAnotherPreUserAfter || (estTok < 2000 && !looksStructuredSetting)) {
        return false;
      }
    }
    return true;
  }

  function formatPreBardWikiMessage(slots) {
    if (!Array.isArray(slots) || slots.length === 0) return null;
    const parts = [];
    for (const sl of slots) {
      if (!sl || typeof sl.baselineText !== 'string') continue;
      const t = sl.baselineText.trim();
      if (t) parts.push(t);
    }
    if (parts.length === 0) return null;
    return {
      role: 'user',
      memo: `${ANCHAN_ASSIST_MEMO_PREFIX}ltm_anchor`,
      content: `[Memory Baseline — anchored once for prefix stability; not user dialogue]\n\n${parts.join('\n\n')}`,
    };
  }

  function applyTailRelocation(struct, state, dynamicTailItems, opts) {
    const charName = opts?.charName || '';
    const userName = opts?.userName || '';
    const loreMatchers = Array.isArray(opts?.loreMatchers) ? opts.loreMatchers : [];
    const staticLoreMatchers = Array.isArray(opts?.staticLoreMatchers) ? opts.staticLoreMatchers : [];
    const deferLoreToModule1 = Boolean(opts?.deferLoreToModule1);
    const config = opts?.config || createDefaultAssistConfig();
    const customRules = Array.isArray(config.customLtmRules) ? config.customLtmRules : [];
    const nowMs = Number.isFinite(opts?.nowMs) ? opts.nowMs : Date.now();

    // Split-Chat 프리셋(예: MILK의 챗 0~-1 -> <lore> 로어북 </lore> -> 챗 -1~end)에서
    // 마지막 채팅 직전 <lore>~</lore> 슬롯과 상시 로어북을 Depth 고정 주입으로 오인 납치하지 않도록 선계산
    let prevChatIdx = -1;
    if (struct.lastChatIdx > 0) {
      for (let k = struct.lastChatIdx - 1; k >= 0; k--) {
        if (struct.items[k]?.isChatMsg && !struct.items[k].removed) {
          prevChatIdx = k;
          break;
        }
      }
    }
    const loreWrapperIdxSet = new Set();
    const loreWrapperTagIdxSet = new Set();
    const loreWrapperPairs = [];
    if (struct.lastChatIdx > struct.chatRegionStart) {
      const openRe = /^(?:<(lore(?:book)?)>|\[(lore(?:book)?)\])$/i;
      const closeRe = /^(?:<\/(lore(?:book)?)>|\[\/(lore(?:book)?)\])$/i;
      let openIdx = -1;
      let openTag = '';
      for (let k = struct.chatRegionStart; k < struct.lastChatIdx; k++) {
        const it = struct.items[k];
        if (!it || it.removed) continue;
        if (it.isChatMsg || it.isNewChat || it.isGreeting || it.isExample) {
          openIdx = -1;
          openTag = '';
          continue;
        }
        const t = it.contentStr.trim();
        const om = openRe.exec(t);
        if (om) {
          openIdx = k;
          openTag = String(om[1] || om[2] || '').toLowerCase();
          continue;
        }
        if (openIdx >= 0) {
          const cm = closeRe.exec(t);
          if (cm && String(cm[1] || cm[2] || '').toLowerCase() === openTag) {
            loreWrapperTagIdxSet.add(openIdx);
            loreWrapperTagIdxSet.add(k);
            loreWrapperPairs.push({ openIdx, closeIdx: k });
            for (let mIdx = openIdx; mIdx <= k; mIdx++) {
              loreWrapperIdxSet.add(mIdx);
            }
            openIdx = -1;
            openTag = '';
          }
        }
      }
    }

    // Split-Chat 마지막 채팅 직전(splitWindowStart < i < lastChatIdx) 보존 대상 총 토큰 사전 합산:
    // Turn 1에서도 greetingIdx / newChatIdx를 기준으로 계산해 초대형(>1,400 est tok) 상시 로어북을 Turn 1에 pre로 승격!
    const splitWindowStart =
      prevChatIdx >= 0
        ? prevChatIdx
        : struct.greetingIdx >= 0 && struct.greetingIdx < struct.lastChatIdx
          ? struct.greetingIdx
          : struct.newChatIdx >= 0 && struct.newChatIdx < struct.lastChatIdx
            ? struct.newChatIdx
            : -1;
    let splitChatPreservedEstTokens = 0;
    if (splitWindowStart >= 0 && struct.lastChatIdx > splitWindowStart) {
      for (let k = splitWindowStart + 1; k < struct.lastChatIdx; k++) {
        const it = struct.items[k];
        if (!it || it.removed || it.isChatMsg || it.isNewChat || it.isGreeting || it.isExample || it.hasMultimodals) {
          continue;
        }
        const body = it.contentStr.trim();
        if (!body) continue;
        if (loreWrapperTagIdxSet.has(k)) continue;
        if (loreWrapperIdxSet.has(k)) {
          splitChatPreservedEstTokens += estimateTokens(body);
          continue;
        }
        if (
          staticLoreMatchers.length > 0 &&
          typeof it.msg.content === 'string' &&
          !matchesAuthorNoteText(body, struct.chatNote, charName, userName)
        ) {
          const normStaticBody = it.msg.content.replace(/\r\n?/g, '\n');
          if (staticLoreMatchers.some((m) => Boolean(findLoreSpanInText(normStaticBody, m, [], { isStandalone: true })))) {
            splitChatPreservedEstTokens += estimateTokens(body);
          }
        }
      }
    }
    const overflowSplitChatLore = splitChatPreservedEstTokens > GEMINI4_TAIL_SAFE_BUDGET_TOKENS;

    const survivingChats = struct.items.filter((it) => it.isChatMsg && !it.removed);
    const survivingChatIdSet =
      opts?.survivingChatIdSet instanceof Set
        ? opts.survivingChatIdSet
        : new Set(survivingChats.map((it) => it.anchorId));
    const currentTurnId = survivingChats.length > 0 ? survivingChats[survivingChats.length - 1].anchorId : null;
    const looksFullReset = Boolean(opts?.looksFullReset);
    const prevObservedTurnId = opts?.prevObservedTurnId ?? state.lastObservedTurnId;
    const isNewDistinctTurn = Boolean(currentTurnId && prevObservedTurnId && currentTurnId !== prevObservedTurnId);
    const prevChatIdsRef = Array.isArray(opts?.prevChatIdsBeforeWin)
      ? opts.prevChatIdsBeforeWin
      : Array.isArray(state.prevChatIds)
        ? state.prevChatIds
        : [];
    const isTrueRewind = Boolean(
      currentTurnId && prevChatIdsRef.length >= 2 && prevChatIdsRef.slice(0, -1).includes(currentTurnId)
    );

    // Track C 라이프사이클: 완전 리셋·되감기·tail 전략 시 기존 pre 승격 BardWiki 슬롯 즉시 정리
    if (state.ltmFrozenSlots && typeof state.ltmFrozenSlots === 'object') {
      if (looksFullReset || isTrueRewind || config?.ltmStrategy === 'tail') {
        for (const [k, sl] of Object.entries(state.ltmFrozenSlots)) {
          if (sl && sl.promotedToPre) {
            delete state.ltmFrozenSlots[k];
          }
        }
        if (looksFullReset || isTrueRewind) {
          state.bardWikiStability = {};
        }
      }
    }

    // 기존 staticAnchorLedger 해시 및 2c_split_lore 슬롯 키 선집계 (looksFullReset 시 완전 비움 + 사망 turn 앵커 선제 제외!)
    const anchoredStaticHashes = new Set();
    const anchoredSplitSlotKeys = new Set();
    const anchoredSplitSlotBases = new Set();
    if (!looksFullReset && Array.isArray(state?.staticAnchorLedger)) {
      for (const e of state.staticAnchorLedger) {
        if (!e) continue;
        if (e.placement === 'turn' && (!e.anchorId || !survivingChatIdSet.has(e.anchorId))) continue;
        if (e.hash) anchoredStaticHashes.add(e.hash);
        if (e.key && (e.source === '2c_split_lore' || String(e.key).startsWith('sa:2c_split_lore:'))) {
          anchoredSplitSlotKeys.add(e.key);
          anchoredSplitSlotBases.add(String(e.key).replace(/#\d+$/, ''));
        }
      }
    }
    const matchesAnchoredSplitLore = (bodyStr) => {
      if (!bodyStr || (anchoredStaticHashes.size === 0 && anchoredSplitSlotBases.size === 0)) return false;
      const h = fullHashWithLen(bodyStr);
      if (anchoredStaticHashes.has(h)) return true;
      if (anchoredSplitSlotBases.size > 0) {
        const hdr = extractHeaderHint(bodyStr) || bodyStr.slice(0, 48);
        const base = `sa:2c_split_lore:${fnv1aHex(hdr)}`;
        if (anchoredSplitSlotKeys.has(base) || anchoredSplitSlotBases.has(base)) return true;
      }
      return false;
    };

    let relocatedCount = 0;
    let ltmSplitStatus = '';
    let ltmSplitCachedCount = 0;
    let ltmSplitDeltaCount = 0;
    let ltmRebaselinedInPreSystem = false;
    let autoDetectedLtmCount = 0;
    let lastUserLtmRelocatedCount = 0;

    const recordSplitStatus = (res, inPreSys) => {
      if (!res) return;
      if (res.status === 'split_delta') {
        ltmSplitStatus = 'split_delta';
        ltmSplitCachedCount += res.cachedCount || 0;
        ltmSplitDeltaCount += res.deltaCount || 0;
      } else if (res.status === 'rebaselined') {
        if (!ltmSplitStatus || ltmSplitStatus === 'intact' || ltmSplitStatus === 'baselined') {
          ltmSplitStatus = 'rebaselined';
        }
        if (inPreSys) ltmRebaselinedInPreSystem = true;
      } else if (res.status === 'baselined') {
        if (!ltmSplitStatus) ltmSplitStatus = 'baselined';
        ltmSplitCachedCount += res.cachedCount || 0;
      } else if (res.status === 'intact') {
        if (!ltmSplitStatus) ltmSplitStatus = 'intact';
        ltmSplitCachedCount += res.cachedCount || 0;
      }
    };

    const prevPostList = Array.isArray(state.postChatSystemHashes) ? state.postChatSystemHashes : [];
    const prevStaticHashes = new Set(
      prevPostList
        .filter((p) => p && (typeof p === 'string' || !p.isDynamic))
        .map((p) => (typeof p === 'string' ? p : p.hash))
        .filter(Boolean)
    );
    const prevStaticBaselineCount = prevPostList.filter((p) => p && (typeof p === 'string' || !p.isDynamic)).length;
    const hadPriorTurn = Boolean(opts?.hadPriorTurn || state.lastObservedTurnId);
    const hasPostSystemBaseline = Boolean(state.postSystemBaselined || prevPostList.length > 0);
    const currPostSystemHashes = [];
    let postSysOrdinal = 0;
    const standaloneKindCounts = new Map();
    const bwKindCounts = new Map();
    const seenBwSlotKeys = new Set();
    const removedPromotedBwItems = [];
    const stabilizedPreOrigIndices = new Set();
    let sys0HadExplicitLtm = false;

    // Cache-friendly ON(chat/post BardWiki) 합산 토큰 선계산 (단독/합산 > 1,400 tok 판정용)
    let combinedNonPreBwTokens = 0;
    for (let k = 0; k < struct.items.length; k++) {
      const it = struct.items[k];
      if (
        !it ||
        it.removed ||
        it.region === 'pre' ||
        it.isChatMsg ||
        it.isNewChat ||
        it.isGreeting ||
        it.isExample ||
        it.hasMultimodals ||
        typeof it.contentStr !== 'string'
      ) {
        continue;
      }
      const t = it.contentStr.trim();
      if (t && looksLikeBardWikiBlock(t) && isStandaloneLtmMessage(it.msg, customRules)) {
        combinedNonPreBwTokens += estimateTokens(t);
      }
    }

    for (let i = 0; i < struct.items.length; i++) {
      const it = struct.items[i];
      if (it.removed) continue;

      // 캐시 고정 보호 마커([LIBRA PROMPT CACHE STABLE EVIDENCE START], [HAYAKU_CACHE_STATIC_START] 등)는 절대 재배치 금지
      if (!it.isChatMsg && !it.isNewChat && isCachePinnedStaticText(it.contentStr)) {
        it.ltmManaged = true;
        continue;
      }

      // 2A) 단독 장기기억(supaMemory / hypaMemory / HypaPlus / JevArchive / Librarian / AC2 / Custom) 메시지
      if (
        struct.items.length >= 2 &&
        !it.isChatMsg &&
        !it.isNewChat &&
        !it.isGreeting &&
        !it.isExample &&
        !it.hasMultimodals &&
        isStandaloneLtmMessage(it.msg, customRules)
      ) {
        const body = it.contentStr.trim();
        if (body) {
          const spans = extractInlineLtmSpans(body, { customRules });
          const primarySpan = spans.length === 1 ? spans[0] : null;
          const isBardWikiMsg = looksLikeBardWikiBlock(body);
          let label = it.isSupaMemory
            ? `장기기억 (${it.memo || 'supaMemory'})`
            : primarySpan?.label || '장기기억 블록';
          const multiSpanHomogeneousKind =
            spans.length > 1 &&
            spans.every((sp) => sp.splittableKind && sp.splittableKind === spans[0].splittableKind && !sp.isMutableDirective)
              ? spans[0].splittableKind
              : null;
          let splittableKind = primarySpan?.splittableKind || multiSpanHomogeneousKind || 'auto';
          const isDirective =
            Boolean(primarySpan?.isMutableDirective) ||
            (spans.length > 1 && spans.some((sp) => sp.isMutableDirective)) ||
            isMutableLtmDirective(body, label);
          let slotKey = '';
          let promoteToPreEligible = false;
          let allowSmartSplit = it.region === 'pre' && (spans.length <= 1 || Boolean(multiSpanHomogeneousKind));
          if (isBardWikiMsg) {
            const bwKind = classifyBardWikiSlotKind(body);
            const bwOrd = bwKindCounts.get(bwKind) || 0;
            bwKindCounts.set(bwKind, bwOrd + 1);
            slotKey = `bw:${bwKind}:${bwOrd}`;
            seenBwSlotKeys.add(slotKey);
            splittableKind = 'bardwiki_sources';
            label = bwKind === 'narrative' ? 'BardWiki 서사 기억' : 'BardWiki 필수 위키';
            const prevBwSlot = state.ltmFrozenSlots?.[slotKey] || null;
            if (it.region === 'pre') {
              // Mode-switch dedup (Cache-friendly ON -> OFF): pre에 직접 도달하면 promotedToPre 즉시 해제해 Step 8 이중 방출 차단!
              if (prevBwSlot && prevBwSlot.promotedToPre) {
                prevBwSlot.promotedToPre = false;
                prevBwSlot.missCount = 0;
              }
              allowSmartSplit = spans.length <= 1 || Boolean(multiSpanHomogeneousKind);
            } else {
              promoteToPreEligible =
                config?.ltmStrategy !== 'tail' &&
                (combinedNonPreBwTokens > GEMINI4_TAIL_SAFE_BUDGET_TOKENS || prevBwSlot?.promotedToPre === true);
              allowSmartSplit = promoteToPreEligible;
            }
          } else {
            const kindKey = String(it.memo || label || 'ltm');
            const kindIdx = standaloneKindCounts.get(kindKey) || 0;
            standaloneKindCounts.set(kindKey, kindIdx + 1);
            slotKey = `standalone:${kindKey}:${kindIdx}`;
          }
          const res = processLtmBlockForAssist(
            it.contentStr,
            {
              slotKey,
              label,
              splittableKind,
              isMutableDirective: isDirective,
              // smart_split 제자리 고정은 대화 앞 고정 위치(pre) + 단일 패밀리(또는 동종 멀티스팬) 또는 승격 대상 chat/post BardWiki에서 허용!
              allowSmartSplit,
              promoteToPreEligible,
              isNewDistinctTurn,
            },
            state,
            config,
            dynamicTailItems,
            nowMs
          );
          recordSplitStatus(res, it.region === 'pre' && (it.role === 'system' || isQualifyingStaticPreUserItem(struct, i, customRules)));
          if (res.action === 'promoted_to_pre') {
            propagateCachePointBackward(struct, it);
            it.removed = true;
            removedPromotedBwItems.push({ slotKey, label, text: body });
            relocatedCount++;
          } else if (res.action === 'relocate_to_tail') {
            propagateCachePointBackward(struct, it);
            it.removed = true;
            relocatedCount++;
          } else if (res.action === 'replace_with_baseline') {
            it.msg.content = res.replacementText;
            it.contentStr = res.replacementText;
            it.ltmManaged = true;
            relocatedCount++;
          } else if (res.action === 'keep_in_place' || res.action === 'keep_static') {
            it.ltmManaged = true;
          }
          continue;
        }
      }

      // 2B) 선두 system + 자격 있는 대형 정적 pre user 내부의 명시적 구분 장기기억 블록 추출 / 스마트 분할 (단일 메시지 Squash 제외 · LF/CRLF 모두 안전)
      if (
        it.region === 'pre' &&
        (it.role === 'system' || isQualifyingStaticPreUserItem(struct, i, customRules)) &&
        typeof it.msg.content === 'string' &&
        struct.items.length >= 2 &&
        !it.hasMultimodals
      ) {
        const ltmSpans = extractInlineLtmSpans(it.msg.content, { customRules });
        if (ltmSpans.length > 0) {
          it.hadExplicitLtm = true;
          if (it.origIdx === 0) sys0HadExplicitLtm = true;
          let curContent = it.msg.content;
          let mutThisMsg = false;
          // 형제 LTM 블록의 추가/삭제가 다른 종류의 slotKey를 밀지 않도록 정방향 기준 종류별 순번 선계산!
          const inlineKindCounts = new Map();
          const spanSlotKeys = ltmSpans.map((sp) => {
            if (sp.isBardWiki || sp.splittableKind === 'bardwiki_sources') {
              const bwKind = classifyBardWikiSlotKind(sp.text);
              const bwOrd = bwKindCounts.get(bwKind) || 0;
              bwKindCounts.set(bwKind, bwOrd + 1);
              const bwKey = `bw:${bwKind}:${bwOrd}`;
              seenBwSlotKeys.add(bwKey);
              if (state.ltmFrozenSlots?.[bwKey]?.promotedToPre) {
                state.ltmFrozenSlots[bwKey].promotedToPre = false;
                state.ltmFrozenSlots[bwKey].missCount = 0;
              }
              return bwKey;
            }
            const kKey = String(sp.label || 'ltm');
            const kIdx = inlineKindCounts.get(kKey) || 0;
            inlineKindCounts.set(kKey, kIdx + 1);
            return `inline:${it.origIdx}:${kKey}:${kIdx}`;
          });
          // 역순 처리: 뒤쪽 스팬 교체/제거가 앞쪽 스팬의 [start, end] 인덱스를 절대 밀지 않음!
          for (let sIdx = ltmSpans.length - 1; sIdx >= 0; sIdx--) {
            const sp = ltmSpans[sIdx];
            const rawSlice = curContent.slice(sp.start, sp.end);
            const slotKey = spanSlotKeys[sIdx];
            const res = processLtmBlockForAssist(
              rawSlice,
              {
                slotKey,
                label: sp.label || '장기기억',
                splittableKind: sp.splittableKind || 'auto',
                isMutableDirective: Boolean(sp.isMutableDirective),
                allowSmartSplit: true,
                isNewDistinctTurn,
              },
              state,
              config,
              dynamicTailItems,
              nowMs
            );
            recordSplitStatus(res, true);
            if (res.action === 'relocate_to_tail') {
              curContent = removeSpansPreservingSeam(curContent, [{ start: sp.start, end: sp.end }]);
              relocatedCount++;
              mutThisMsg = true;
            } else if (res.action === 'replace_with_baseline') {
              curContent = curContent.slice(0, sp.start) + res.replacementText + curContent.slice(sp.end);
              relocatedCount++;
              mutThisMsg = true;
            }
          }
          if (mutThisMsg) {
            it.msg.content = curContent;
            it.contentStr = curContent;
            stabilizedPreOrigIndices.add(it.origIdx);
            if (!curContent.trim()) {
              propagateCachePointBackward(struct, it);
              it.removed = true;
              continue;
            }
          }
        }
      }

      // 2B-lastUser) 마지막 user 채팅 메시지의 맨 앞/맨 뒤에 주입된 쌍 태그 LTM(JevArchive last_user 모드 등) 꼬리 분리
      // -> multimodals 배열은 그대로 보존하면서 문자열 content에서만 안전 분리해 User_N + Assistant_N 캐시 100% 적중!
      if (
        i === struct.lastChatIdx &&
        it.isChatMsg &&
        it.role === 'user' &&
        typeof it.msg.content === 'string' &&
        struct.items.length >= 2
      ) {
        const { cleaned, edgeSpans } = stripEdgePairedLtm(it.msg.content, customRules);
        if (edgeSpans.length > 0 && cleaned.trim().length > 0) {
          for (const sp of edgeSpans) {
            dynamicTailItems.push({
              kind: 'memory',
              label: sp.label || '장기기억',
              text: sp.text,
            });
            relocatedCount++;
            lastUserLtmRelocatedCount++;
          }
          it.msg.content = cleaned;
          it.contentStr = cleaned;
        }
      }

      // 2B-lastUser-wrap) 최신 유저 메시지에만 innerFormat으로 붙는 앞/뒤 래퍼(과거 유저 턴에 없는 블록) 꼬리 분리
      if (
        i === struct.lastChatIdx &&
        it.isChatMsg &&
        it.role === 'user' &&
        typeof it.msg.content === 'string' &&
        struct.items.length >= 2 &&
        struct.lastActiveUserData &&
        struct.lastActiveUserData.length >= 4
      ) {
        const rawContent = it.msg.content;
        const normRaw = rawContent.replace(/\r\n?/g, '\n');
        const normUser = struct.lastActiveUserData.replace(/\r\n?/g, '\n');
        let matchIdx = -1;
        let searchFrom = normRaw.length;
        while (searchFrom >= 0) {
          const idx = normRaw.lastIndexOf(normUser, searchFrom);
          if (idx < 0) break;
          const end = idx + normUser.length;
          if ((idx === 0 || normRaw[idx - 1] === '\n') && (end === normRaw.length || normRaw[end] === '\n')) {
            matchIdx = idx;
            break;
          }
          if (idx === 0) break;
          searchFrom = idx - 1;
        }
        if (matchIdx < 0) {
          matchIdx = normRaw.lastIndexOf(normUser);
        }
        if (matchIdx >= 0) {
          const leadWrapper = normRaw.slice(0, matchIdx).trim();
          const trailWrapper = normRaw.slice(matchIdx + normUser.length).trim();
          const hasLead = leadWrapper.length > 0;
          const hasTrail = trailWrapper.length > 0;
          const meetsWrapperThreshold =
            (hasTrail && trailWrapper.length >= 24) ||
            (hasLead && leadWrapper.length >= 48) ||
            (hasLead && leadWrapper.length >= 10 && /^(?:#{1,4}\s+\S|\[[^\]\n]{2,60}\]|<[a-zA-Z_])/.test(leadWrapper));
          if (
            meetsWrapperThreshold &&
            !isCachePinnedStaticText(leadWrapper) &&
            !isCachePinnedStaticText(trailWrapper) &&
            !hasAc2PdfTransportMarker(leadWrapper) &&
            !hasAc2PdfTransportMarker(trailWrapper)
          ) {
            const prevUsers = struct.items.filter(
              (x, idx) =>
                idx < struct.lastChatIdx &&
                x.isChatMsg &&
                !x.removed &&
                x.role === 'user' &&
                typeof x.contentStr === 'string'
            );
            const leadHead = (
              leadWrapper
                .split(/\r?\n/)
                .map((l) => l.trim())
                .find(Boolean) || ''
            ).slice(0, 40);
            const trailHead = (
              trailWrapper
                .split(/\r?\n/)
                .map((l) => l.trim())
                .find(Boolean) || ''
            ).slice(0, 40);
            const leadUnique =
              !hasLead ||
              (leadHead.length >= 6 && !prevUsers.some((u) => u.contentStr.trimStart().startsWith(leadHead)));
            const trailUnique =
              !hasTrail ||
              (trailHead.length >= 8 && !prevUsers.some((u) => u.contentStr.includes(trailHead)));
            if (prevUsers.length >= 1 && leadUnique && trailUnique) {
              const anchorCtx = { customRules, chatNote: struct.chatNote, charName, userName };
              if (hasLead && !isSimpleUserInputHeading(leadWrapper)) {
                dynamicTailItems.push({
                  kind: 'post_note',
                  label: '최신 입력 래퍼',
                  text: leadWrapper,
                  anchorEligible: isAnchorableStaticBlock(leadWrapper, anchorCtx),
                  anchorSource: '2b_wrap_lead',
                });
              }
              if (hasTrail) {
                dynamicTailItems.push({
                  kind: 'post_note',
                  label: '최신 입력 후위 지시',
                  text: trailWrapper,
                  anchorEligible: isAnchorableStaticBlock(trailWrapper, anchorCtx),
                  anchorSource: '2b_wrap_trail',
                });
              }
              const cleanedUser = normRaw.slice(matchIdx, matchIdx + normUser.length);
              it.msg.content = cleanedUser;
              it.contentStr = cleanedUser;
              relocatedCount++;
            }
          }
        }
      }

      // 2C) 대화 구간(chatRegionStart <= i < lastChatIdx)에 끼어든 Depth 고정 주입 블록 (비-system은 신뢰 chatObj + 명시 매칭 시만 이동)
      if (
        struct.lastChatIdx >= 0 &&
        i >= struct.chatRegionStart &&
        i < struct.lastChatIdx &&
        !it.isChatMsg &&
        !it.isNewChat &&
        !it.isGreeting &&
        !it.isExample &&
        !it.hasMultimodals
      ) {
        let isSplitChatOverflowLore = false;
        const inSplitWindow = splitWindowStart >= 0 && i > splitWindowStart;
        const body = it.contentStr.trim();
        if (loreWrapperIdxSet.has(i)) {
          if (!inSplitWindow) {
            continue;
          }
          if (loreWrapperTagIdxSet.has(i)) {
            continue;
          }
          if (!overflowSplitChatLore && !matchesAnchoredSplitLore(body)) {
            continue;
          }
          isSplitChatOverflowLore = true;
        }
        const isAuthorNote = body ? matchesAuthorNoteText(body, struct.chatNote, charName, userName) : false;
        // Split-Chat 프리셋에서 <lore> 래퍼 없이 마지막 채팅 직전(splitWindowStart < i < lastChatIdx)에 배치된 상시 활성 로어북:
        // 소형(<= 1,400 tok)은 제자리 보존, 데드존 초과 초대형 또는 기승격 정적 앵커 매칭 항목은 2C 정적 앵커 경로로 라우팅!
        if (
          !isSplitChatOverflowLore &&
          !isAuthorNote &&
          it.role === 'system' &&
          inSplitWindow &&
          staticLoreMatchers.length > 0 &&
          typeof it.msg.content === 'string' &&
          body
        ) {
          const normStaticBody = it.msg.content.replace(/\r\n?/g, '\n');
          if (staticLoreMatchers.some((m) => Boolean(findLoreSpanInText(normStaticBody, m, [], { isStandalone: true })))) {
            if (!overflowSplitChatLore && !matchesAnchoredSplitLore(body)) {
              continue;
            }
            isSplitChatOverflowLore = true;
          }
        }
        let canRelocateDepth = it.role === 'system' || isSplitChatOverflowLore;
        let preLatestUserInject = false;
        let isDynLore2C = false;
        if (body && loreMatchers.length > 0 && typeof it.msg.content === 'string') {
          const normBody = it.msg.content.replace(/\r\n?/g, '\n');
          isDynLore2C = loreMatchers.some((m) => Boolean(findLoreSpanInText(normBody, m, [], { isStandalone: true })));
        }
        if (!canRelocateDepth && body && struct.chatIdSet.size > 0) {
          if (isAuthorNote) {
            canRelocateDepth = true;
          } else if (isDynLore2C) {
            canRelocateDepth = true;
          }
          // 대화 구간(chatRegionStart <= i < lastChatIdx)에 끼어든 비-채팅 role:'user' 구조적 Depth 주입 카드(예: # Additional Information/Rule, # User's input)
          if (
            !canRelocateDepth &&
            it.role === 'user' &&
            struct.hasExplicitRemovableOrIds &&
            !(struct.chatDataSet && struct.chatDataSet.has(body)) &&
            !isCachePinnedStaticText(body) &&
            !hasAc2PdfTransportMarker(body) &&
            body.length >= 8 &&
            (/^#{1,4}\s+\S/m.test(body) || /^\s*(?:\[[^\]\n]{2,60}\]|<[a-zA-Z_][a-zA-Z0-9_-]{1,32}>)/m.test(body))
          ) {
            const isStaticLoreCard =
              staticLoreMatchers.length > 0 &&
              typeof it.msg.content === 'string' &&
              staticLoreMatchers.some((m) => Boolean(findLoreSpanInText(it.msg.content.replace(/\r\n?/g, '\n'), m, [], { isStandalone: true })));
            if (!isStaticLoreCard || (inSplitWindow && (overflowSplitChatLore || matchesAnchoredSplitLore(body)))) {
              canRelocateDepth = true;
              preLatestUserInject = inSplitWindow;
              if (isStaticLoreCard) isSplitChatOverflowLore = true;
            }
          }
        }
        if (canRelocateDepth && body) {
          const isSimpleInputLabel = preLatestUserInject && isSimpleUserInputHeading(body);
          if (!isSimpleInputLabel) {
            dynamicTailItems.push({
              kind: preLatestUserInject ? 'post_note' : 'depth',
              label: isAuthorNote
                ? '작가의 노트 (Depth)'
                : isSplitChatOverflowLore
                  ? '대형 Split-Chat 로어북'
                  : preLatestUserInject
                    ? '최신 입력 직전 주입'
                    : 'Depth 고정 주입',
              text: body,
              anchorEligible: isAnchorableStaticBlock(body, {
                isAuthorNote,
                isDynLore: isDynLore2C,
                customRules,
                chatNote: struct.chatNote,
                charName,
                userName,
              }),
              anchorSource: isSplitChatOverflowLore ? '2c_split_lore' : preLatestUserInject ? '2c_pre_user' : '2c_depth',
            });
          }
          propagateCachePointBackward(struct, it);
          it.removed = true;
          relocatedCount++;
          continue;
        }
      }

      // 2D) 대화 직전 Author's Note system 블록 또는 대화 뒤(post) 동적 system 블록 -> Gemini systemInstruction 호이스팅 차단!
      if (
        it.region === 'pre' &&
        it.role === 'system' &&
        !it.isNewChat &&
        !it.hasMultimodals &&
        matchesAuthorNoteText(it.contentStr, struct.chatNote, charName, userName)
      ) {
        const body = it.contentStr.trim();
        if (body) {
          dynamicTailItems.push({ kind: 'post_note', label: '작가의 노트', text: body });
          propagateCachePointBackward(struct, it);
          it.removed = true;
          relocatedCount++;
          continue;
        }
      }

      const tryRelocatePostUserMerge = (body, anchorSource) => {
        if (
          body.length >= 16 &&
          !isCachePinnedStaticText(body) &&
          !hasAc2PdfTransportMarker(body) &&
          !(struct.chatDataSet && struct.chatDataSet.has(body)) &&
          isPostItemBeforeAssistantWall(struct, i)
        ) {
          dynamicTailItems.push({
            kind: 'post_note',
            label: '최신 입력 직후 주입',
            text: body,
            anchorEligible: isAnchorableStaticBlock(body, { customRules, chatNote: struct.chatNote, charName, userName }),
            anchorSource,
          });
          propagateCachePointBackward(struct, it);
          it.removed = true;
          relocatedCount++;
          return true;
        }
        return false;
      };

      if (it.region === 'post' && it.role === 'system' && !it.isChatMsg && !it.isExample && !it.hasMultimodals) {
        const body = it.contentStr.trim();
        // Author's Note는 슬롯 순서(postSysOrdinal)를 밀지 않도록 즉시 꼬리로 분리!
        if (matchesAuthorNoteText(body, struct.chatNote, charName, userName)) {
          if (body) {
            dynamicTailItems.push({ kind: 'post_note', label: '작가의 노트', text: body });
            propagateCachePointBackward(struct, it);
            it.removed = true;
            relocatedCount++;
          }
          continue;
        }
        // post 구간의 @@depth 0 동적 로어북 판별 (M1 ON이면 M1에 앵커 승격 위임, M1 OFF면 M2가 꼬리로 분리!)
        if (loreMatchers.length > 0 && typeof it.msg.content === 'string' && body) {
          const normBody = it.msg.content.replace(/\r\n?/g, '\n');
          const matchedDynLore = loreMatchers.find((m) => Boolean(findLoreSpanInText(normBody, m, [], { isStandalone: true })));
          if (matchedDynLore) {
            if (deferLoreToModule1) {
              continue;
            }
            dynamicTailItems.push({ kind: 'depth', label: matchedDynLore.label || 'Depth 0 로어북', text: body, fromLorebook: true });
            propagateCachePointBackward(struct, it);
            it.removed = true;
            relocatedCount++;
            continue;
          }
        }

        // 2D-postUserMerge) 마지막 user 채팅 직후 post 구간에서 비-프리필 assistant/model 벽 전에 인접 병합되는 role:'system' 카드 꼬리/정적 앵커 분리
        if (tryRelocatePostUserMerge(body, '2d_post_sys')) continue;

        const bodyHash = body ? fullHashWithLen(body) : '';
        if (bodyHash && anchoredStaticHashes.has(bodyHash)) {
          // 이미 staticAnchorLedger에 앵커링된 post system은 postChatSystemHashes에 섞지 않고 Step 6.5 1A에서 확정 중복 제거
          continue;
        }
        const h = fullHashWithLen(it.contentStr);
        const wasKnownStatic = prevStaticHashes.has(h);
        const prevMeta = prevPostList[postSysOrdinal] || null;
        const prevHash = typeof prevMeta === 'string' ? prevMeta : prevMeta?.hash || null;
        const wasDynamic = Boolean(prevMeta && typeof prevMeta === 'object' && prevMeta.isDynamic);
        const prevStableStreak =
          prevMeta && typeof prevMeta === 'object' && Number.isFinite(prevMeta.stableStreak)
            ? Math.max(0, Math.floor(prevMeta.stableStreak))
            : 0;
        const mutatedFromPrev = Boolean(prevHash && prevHash !== h);
        const newlyAppearedBeyondBaseline = hasPostSystemBaseline && hadPriorTurn && postSysOrdinal >= prevStaticBaselineCount;
        // 이전 턴의 정적 post system 해시와 바이트 동일하면 순서가 밀려도 납치 금지;
        // Turn 2+에서 Turn-1 정적 베이스라인 개수를 넘어 새로 출현한 post system(@@depth 0 {{roll::500}} 등)은 즉시 꼬리 이관!
        // 1회 편집 후 1턴 유지(리롤 비플래핑) -> 연속 2턴 동일 해시 안정화 시 정적 system으로 자동 복귀!
        let isDynamicNow = false;
        let nextStableStreak = 0;
        if (wasKnownStatic) {
          isDynamicNow = false;
          nextStableStreak = 0;
        } else if (wasDynamic) {
          if (prevHash && prevHash === h) {
            nextStableStreak = prevStableStreak + 1;
            if (nextStableStreak >= 2) {
              isDynamicNow = false;
              nextStableStreak = 0;
            } else {
              isDynamicNow = true;
            }
          } else {
            isDynamicNow = true;
            nextStableStreak = 0;
          }
        } else {
          isDynamicNow = mutatedFromPrev || newlyAppearedBeyondBaseline;
          nextStableStreak = 0;
        }
        currPostSystemHashes.push({ hash: h, isDynamic: isDynamicNow, stableStreak: nextStableStreak });
        postSysOrdinal++;
        if (isDynamicNow && body) {
          dynamicTailItems.push({
            kind: newlyAppearedBeyondBaseline ? 'depth' : 'post_note',
            label: newlyAppearedBeyondBaseline ? '동적 후위 시스템 (신규 출현)' : '동적 후위 지시',
            text: body,
          });
          propagateCachePointBackward(struct, it);
          it.removed = true;
          relocatedCount++;
        }
      }

      // 2D-postUserMerge) 마지막 user 채팅 직후 post 구간에서 비-프리필 assistant 벽 전에 인접 병합되는 role:'user' 주입 카드 꼬리/정적 앵커 분리
      if (it.region === 'post' && it.role === 'user' && !it.isChatMsg && !it.isExample && !it.hasMultimodals) {
        if (tryRelocatePostUserMerge(it.contentStr.trim(), '2d_post_user')) continue;
      }
    }

    // 2C-wrapCleanup) <lore>~</lore> 래퍼 쌍 내부 비-태그 항목이 모두 제거되었으면 래퍼 태그도 깨끗이 제거
    if (loreWrapperPairs.length > 0 && splitWindowStart >= 0) {
      for (const pair of loreWrapperPairs) {
        if (pair.openIdx <= splitWindowStart) continue;
        let hasInner = false;
        let allInnerRemoved = true;
        for (let mIdx = pair.openIdx + 1; mIdx < pair.closeIdx; mIdx++) {
          const mIt = struct.items[mIdx];
          if (!mIt || loreWrapperTagIdxSet.has(mIdx)) continue;
          if (!mIt.contentStr.trim()) continue;
          hasInner = true;
          if (!mIt.removed) {
            allInnerRemoved = false;
            break;
          }
        }
        if ((hasInner && allInnerRemoved) || (overflowSplitChatLore && allInnerRemoved)) {
          const openIt = struct.items[pair.openIdx];
          const closeIt = struct.items[pair.closeIdx];
          if (openIt && !openIt.removed) {
            propagateCachePointBackward(struct, openIt);
            openIt.removed = true;
            relocatedCount++;
          }
          if (closeIt && !closeIt.removed) {
            propagateCachePointBackward(struct, closeIt);
            closeIt.removed = true;
            relocatedCount++;
          }
        }
      }
    }

    // Track C 교차 슬롯 동턴 퇴출 안전망: 같은 턴 뒷슬롯 재기준선으로 앞슬롯이 128KB/6슬롯 상한에 밀려 퇴출되면 꼬리로 즉시 복구 (0회 증발 차단)
    for (const rm of removedPromotedBwItems) {
      if (!state.ltmFrozenSlots?.[rm.slotKey]?.promotedToPre) {
        dynamicTailItems.push({
          kind: 'memory',
          label: rm.label,
          text: rm.text,
        });
      }
    }

    // Track C: forward distinct turn에서 미출현 promotedToPre BardWiki 슬롯 2턴 유예 후 축출 (1턴 빈 검색·호스트 컷 보존)
    if (!looksFullReset && !isTrueRewind && isNewDistinctTurn && state.ltmFrozenSlots && typeof state.ltmFrozenSlots === 'object') {
      for (const [k, sl] of Object.entries(state.ltmFrozenSlots)) {
        if (!sl || !sl.promotedToPre) continue;
        if (!seenBwSlotKeys.has(k)) {
          const nextMiss = (Number(sl.missCount) || 0) + 1;
          sl.missCount = Math.min(99, nextMiss);
          if (nextMiss >= 2) {
            delete state.ltmFrozenSlots[k];
          }
        }
      }
    }

    state.postChatSystemHashes = currPostSystemHashes;
    state.postSystemBaselined = true;
    return {
      relocatedCount,
      ltmSplitStatus,
      ltmSplitCachedCount,
      ltmSplitDeltaCount,
      ltmRebaselinedInPreSystem,
      autoDetectedLtmCount,
      lastUserLtmRelocatedCount,
      sys0HadExplicitLtm,
      stabilizedPreOrigIndices,
    };
  }

  // Step 6.2: 2B-auto 미등록·커스텀 LTM 플러그인 제로설정 자동 감지 (M1 후행 실행 + alwaysActive 로어북 제외)
  function applyAutoDetectUnknownLtm(struct, state, dynamicTailItems, opts) {
    const config = opts?.config || createDefaultAssistConfig();
    const emptyAuto = {
      relocatedCount: 0,
      autoDetectedLtmCount: 0,
      newlyConfirmedPreSuffix: false,
      stabilizedOrigIndices: new Set(),
    };
    if (config.autoDetectUnknownLtm === false || struct.items.length < 2) {
      return emptyAuto;
    }
    const loreMatchers = Array.isArray(opts?.loreMatchers) ? opts.loreMatchers : [];
    const staticLoreMatchers = Array.isArray(opts?.staticLoreMatchers) ? opts.staticLoreMatchers : [];
    const allKnownLoreMatchers = [...loreMatchers, ...staticLoreMatchers];
    const sys0HadExplicitLtm = Boolean(opts?.sys0HadExplicitLtm);
    const prevObservedTurnId = opts?.prevObservedTurnId ?? state.lastObservedTurnId;
    const survivingChats = struct.items.filter((it) => it.isChatMsg && !it.removed);
    const currentTurnId = survivingChats.length > 0 ? survivingChats[survivingChats.length - 1].anchorId : null;
    const isNewDistinctTurn = Boolean(currentTurnId && prevObservedTurnId && currentTurnId !== prevObservedTurnId);

    let relocatedCount = 0;
    let autoDetectedLtmCount = 0;
    let newlyConfirmedPreSuffix = false;
    const stabilizedOrigIndices = new Set();

    // GLM M2: Step 6b 상시 로어북 항목이 이미 꼬리에 들어간 경우 누적 꼬리 예산(1,400 tok) 초과 여부 확인
    const hasAlwaysLoreInTail = dynamicTailItems.some((x) => x && (x.kind === 'lore_delta' || x.fromAlwaysLore === true));
    const postNonSysEstTokens = struct.items.reduce(
      (acc, it) => (it.removed || it.region !== 'post' || it.role === 'system' ? acc : acc + estimateTokens(it.contentStr)),
      0
    );
    const existingAutoTailMsg = formatDynamicTailMessage(dynamicTailItems);
    let autoProjectedTailEstTokens = postNonSysEstTokens + (existingAutoTailMsg ? estimateTokens(existingAutoTailMsg.content) : 0);
    const fitsAutoTailBudget = (txt) => {
      if (!hasAlwaysLoreInTail) return true;
      return autoProjectedTailEstTokens + estimateTokens(txt) + 16 <= GEMINI4_TAIL_SAFE_BUDGET_TOKENS;
    };

    const SYS0_TAIL_WIN = 16000;
    const matchesAnyKnownLore = (txt) => {
      if (!txt || allKnownLoreMatchers.length === 0) return false;
      const norm = txt.replace(/\r\n?/g, '\n');
      return allKnownLoreMatchers.some((m) => Boolean(findLoreSpanInText(norm, m, [], { isStandalone: true })));
    };
    const runSuffixTrackerOnItem = (targetItem, prevTracker, trackerOpts) => {
      const currTxt = targetItem.msg.content;
      const isPreUser = Boolean(trackerOpts?.isPreUser);
      const makeSeedTracker = (txt) => {
        const extra = isPreUser ? { targetOrigIdx: targetItem.origIdx } : {};
        if (txt.length <= 40000) {
          return {
            prefixLen: 0,
            prefixHash: '',
            prevSuffixHash: '',
            confirmCount: 0,
            tailBaseLen: 0,
            tailBaseHash: '',
            prevText: txt,
            ...extra,
          };
        }
        const baseLen = txt.length - SYS0_TAIL_WIN;
        return {
          prefixLen: 0,
          prefixHash: '',
          prevSuffixHash: '',
          confirmCount: 0,
          tailBaseLen: baseLen,
          tailBaseHash: fullHashWithLen(txt.slice(0, baseLen)),
          prevText: txt.slice(baseLen),
          ...extra,
        };
      };
      const tr =
        prevTracker && (!isPreUser || prevTracker.targetOrigIdx === targetItem.origIdx) ? prevTracker : null;
      const tailLabel = isPreUser ? '자동 감지 장기기억 (Pre-User 후미)' : '자동 감지 장기기억 (System 후미)';

      if (tr && tr.confirmCount >= 2 && tr.prefixLen >= 200 && tr.prefixHash) {
        if (currTxt.length >= tr.prefixLen && fullHashWithLen(currTxt.slice(0, tr.prefixLen)) === tr.prefixHash) {
          const suffixRaw = currTxt.slice(tr.prefixLen).trim();
          if (
            suffixRaw.length >= 24 &&
            !isLikelySystemDirectiveParagraph(suffixRaw) &&
            !isCachePinnedStaticText(suffixRaw) &&
            !hasAc2PdfTransportMarker(suffixRaw) &&
            !matchesAnyKnownLore(suffixRaw) &&
            fitsAutoTailBudget(suffixRaw)
          ) {
            const cleanPrefix = currTxt.slice(0, tr.prefixLen).replace(/(?:\r\n|\r|\n)+$/, '');
            targetItem.msg.content = cleanPrefix;
            targetItem.contentStr = cleanPrefix;
            tr.prevSuffixHash = fullHashWithLen(suffixRaw);
            dynamicTailItems.push({
              kind: 'memory',
              label: tailLabel,
              text: suffixRaw,
            });
            autoProjectedTailEstTokens += estimateTokens(suffixRaw) + 16;
            relocatedCount++;
            autoDetectedLtmCount++;
            stabilizedOrigIndices.add(targetItem.origIdx);
          }
          return tr;
        }
        // 프리셋/캐릭터 카드 편집 등으로 선두 프리픽스가 바뀜 -> 즉시 안전 초기화!
        return makeSeedTracker(currTxt);
      }
      if (!tr || !tr.prevText) {
        return makeSeedTracker(currTxt);
      }
      if (isNewDistinctTurn) {
        const baseLen = Number.isInteger(tr.tailBaseLen) && tr.tailBaseLen > 0 ? tr.tailBaseLen : 0;
        const baseStillIntact =
          baseLen === 0 || (currTxt.length >= baseLen && fullHashWithLen(currTxt.slice(0, baseLen)) === tr.tailBaseHash);
        if (!baseStillIntact) {
          return makeSeedTracker(currTxt);
        }
        const prevSlice = tr.prevText;
        const currSlice = baseLen > 0 ? currTxt.slice(baseLen) : currTxt;
        if (prevSlice !== currSlice) {
          let lcp = 0;
          const minLen = Math.min(prevSlice.length, currSlice.length);
          while (lcp < minLen && prevSlice.charCodeAt(lcp) === currSlice.charCodeAt(lcp)) lcp++;
          // diff 앞의 가장 가까운 빈 줄(\n\n 또는 \r\n\r\n) 경계 탐색
          const headSlice = prevSlice.slice(0, lcp);
          const blankMatches = [...headSlice.matchAll(/(?:\r\n|\n)[ \t]*(?:\r\n|\n)+/g)];
          const lastBlank = blankMatches.length > 0 ? blankMatches[blankMatches.length - 1] : null;
          const localBoundaryEnd = lastBlank ? lastBlank.index + lastBlank[0].length : 0;
          const boundaryEnd = localBoundaryEnd > 0 ? baseLen + localBoundaryEnd : 0;
          const minRequired = Math.max(200, Math.floor(Math.min(baseLen + prevSlice.length, currTxt.length) * 0.4));
          const prevSuffix = boundaryEnd >= minRequired ? prevSlice.slice(localBoundaryEnd).trim() : '';
          const currSuffix = boundaryEnd >= minRequired ? currTxt.slice(boundaryEnd).trim() : '';

          const validSuffixCandidate =
            boundaryEnd >= minRequired &&
            prevSuffix.length >= 48 &&
            currSuffix.length >= 48 &&
            !isLikelySystemDirectiveParagraph(currSuffix) &&
            !isLikelyStaticCardBlock(currSuffix) &&
            !isCachePinnedStaticText(currSuffix) &&
            !hasAc2PdfTransportMarker(currSuffix) &&
            !hasAc2PdfTransportMarker(prevSuffix) &&
            !matchesAnyKnownLore(currSuffix) &&
            !matchesAnyKnownLore(prevSuffix);

          if (validSuffixCandidate) {
            const candPrefixHash = fullHashWithLen(currTxt.slice(0, boundaryEnd));
            const currSuffixHash = fullHashWithLen(currSuffix);
            if (
              tr.confirmCount >= 1 &&
              tr.prefixLen === boundaryEnd &&
              tr.prefixHash === candPrefixHash &&
              tr.prevSuffixHash !== currSuffixHash &&
              fitsAutoTailBudget(currSuffix)
            ) {
              // 2연속 서로 다른 턴에서 동일 정적 프리픽스 + 변동 접미사 입증 -> 확정 분리!
              const cleanPrefix = currTxt.slice(0, boundaryEnd).replace(/(?:\r\n|\r|\n)+$/, '');
              targetItem.msg.content = cleanPrefix;
              targetItem.contentStr = cleanPrefix;
              dynamicTailItems.push({
                kind: 'memory',
                label: tailLabel,
                text: currSuffix,
              });
              autoProjectedTailEstTokens += estimateTokens(currSuffix) + 16;
              relocatedCount++;
              autoDetectedLtmCount++;
              newlyConfirmedPreSuffix = true;
              stabilizedOrigIndices.add(targetItem.origIdx);
              return {
                prefixLen: boundaryEnd,
                prefixHash: candPrefixHash,
                prevSuffixHash: currSuffixHash,
                confirmCount: 2,
                tailBaseLen: 0,
                tailBaseHash: '',
                prevText: null,
                ...(isPreUser ? { targetOrigIdx: targetItem.origIdx } : {}),
              };
            }
            const seed = makeSeedTracker(currTxt);
            return {
              ...seed,
              prefixLen: boundaryEnd,
              prefixHash: candPrefixHash,
              prevSuffixHash: currSuffixHash,
              confirmCount: 1,
            };
          }
          return makeSeedTracker(currTxt);
        }
      }
      return tr;
    };

    // (a) system[0] 맨 끝에 빈 줄(\n\n) 경계로 매 턴 덧붙여지는 동적 LTM 접미사 감지 (sys0SuffixTracker 전용!)
    const sys0 = struct.items[0];
    if (
      sys0 &&
      !sys0.removed &&
      !sys0.ltmManaged &&
      !sys0HadExplicitLtm &&
      !sys0.hadExplicitLtm &&
      sys0.region === 'pre' &&
      sys0.role === 'system' &&
      typeof sys0.msg.content === 'string' &&
      !sys0.hasMultimodals &&
      !isCachePinnedStaticText(sys0.msg.content) &&
      !hasAc2PdfTransportMarker(sys0.msg.content)
    ) {
      state.sys0SuffixTracker = runSuffixTrackerOnItem(sys0, state.sys0SuffixTracker, { isPreUser: false });
    }

    // (a-2) 자격 있는 대형 정적 pre user 본체(예: #2 user #1) 맨 끝 동적 LTM 접미사 독립 추적 (preUserSuffixTracker 전용!)
    const customRules = Array.isArray(config.customLtmRules) ? config.customLtmRules : [];
    let qualifyingPreUser = null;
    for (let idx = 0; idx < struct.chatRegionStart; idx++) {
      if (isQualifyingStaticPreUserItem(struct, idx, customRules)) {
        const cand = struct.items[idx];
        if (
          !cand.hadExplicitLtm &&
          !isCachePinnedStaticText(cand.msg.content) &&
          !hasAc2PdfTransportMarker(cand.msg.content)
        ) {
          qualifyingPreUser = cand;
          break;
        }
      }
    }
    if (qualifyingPreUser) {
      state.preUserSuffixTracker = runSuffixTrackerOnItem(qualifyingPreUser, state.preUserSuffixTracker, {
        isPreUser: true,
      });
    }

    // (b) 미등록 단독 보조 pre system 슬롯(origIdx > 0)이 서로 다른 턴마다 대폭 교체되는 동적 LTM 자동 감지
    const eligibleAutoPre = struct.items.filter((it) => {
      if (
        it.removed ||
        it.ltmManaged ||
        it.region !== 'pre' ||
        it.role !== 'system' ||
        it.origIdx <= 0 ||
        it.isNewChat ||
        it.isGreeting ||
        it.isExample ||
        it.hasMultimodals ||
        typeof it.msg.content !== 'string'
      ) {
        return false;
      }
      const body = it.contentStr.trim();
      if (body.length < 32) return false;
      if (isLikelyStaticCardBlock(body) || isCachePinnedStaticText(body) || hasAc2PdfTransportMarker(body)) return false;
      if (allKnownLoreMatchers.length > 0) {
        const norm = body.replace(/\r\n?/g, '\n');
        if (allKnownLoreMatchers.some((m) => Boolean(findLoreSpanInText(norm, m, [], { isStandalone: true })))) {
          return false;
        }
      }
      return true;
    });

    const prevSlots = Array.isArray(state.preSysSlotTracker) ? state.preSysSlotTracker : [];
    const nextSlots = [];
    const slotsAligned = prevSlots.length === eligibleAutoPre.length;
    for (let k = 0; k < eligibleAutoPre.length; k++) {
      const it = eligibleAutoPre[k];
      const body = it.contentStr.trim();
      const currHash = fullHashWithLen(body);
      const currHead = safeSlice(body.replace(/\s+/g, ' '), 120);
      const prevSlot = slotsAligned ? prevSlots[k] : null;
      let mutCount = prevSlot ? prevSlot.mutCount || 0 : 0;
      let stableStreak = prevSlot ? prevSlot.stableStreak || 0 : 0;
      let promoted = prevSlot ? Boolean(prevSlot.promoted) : false;

      if (prevSlot && isNewDistinctTurn) {
        if (prevSlot.hash !== currHash) {
          // 소폭 1줄 변수 틱과 구분: 길이 20%+ 또는 48자+ 변동, 또는 앞 120자 본문 상당 변동
          const lenDiff = Math.abs(body.length - (prevSlot.prevLen || 0));
          let sameHeadChars = 0;
          const minH = Math.min(currHead.length, (prevSlot.prevHead || '').length);
          for (let c = 0; c < minH; c++) {
            if (currHead.charCodeAt(c) === prevSlot.prevHead.charCodeAt(c)) sameHeadChars++;
          }
          const headChangedRatio = minH > 0 ? 1 - sameHeadChars / minH : 1;
          const substantialChange =
            lenDiff >= 48 ||
            lenDiff / Math.max(1, prevSlot.prevLen || 1) >= 0.18 ||
            headChangedRatio >= 0.25;
          if (substantialChange) {
            mutCount = Math.min(50, mutCount + 1);
            stableStreak = 0;
            if (mutCount >= 2) promoted = true;
          }
        } else if (promoted) {
          stableStreak++;
          if (stableStreak >= 3) {
            promoted = false;
            mutCount = 0;
            stableStreak = 0;
          }
        }
      }

      nextSlots.push({
        hash: currHash,
        prevLen: body.length,
        prevHead: currHead,
        mutCount,
        stableStreak,
        promoted,
      });

      if (promoted && fitsAutoTailBudget(body)) {
        const hdr = extractHeaderHint(body) || '자동 감지 동적 블록';
        dynamicTailItems.push({
          kind: 'memory',
          label: `자동 감지 LTM (${safeSlice(redactSensitiveText(hdr), 28)})`,
          text: body,
        });
        autoProjectedTailEstTokens += estimateTokens(body) + 16;
        propagateCachePointBackward(struct, it);
        it.removed = true;
        relocatedCount++;
        autoDetectedLtmCount++;
      }
    }
    state.preSysSlotTracker = nextSlots;

    return { relocatedCount, autoDetectedLtmCount, newlyConfirmedPreSuffix, stabilizedOrigIndices };
  }

  const observedAlwaysLoreRamCache = new Map();

  function clearObservedAlwaysLoreRamCache() {
    observedAlwaysLoreRamCache.clear();
  }

  function getRamAlwaysLoreMap(cacheRoot, chatKey) {
    const root = cacheRoot instanceof Map ? cacheRoot : observedAlwaysLoreRamCache;
    const ck = String(chatKey || 'default');
    let m = root.get(ck);
    if (!m) return null;
    // LRU touch
    root.delete(ck);
    root.set(ck, m);
    return m;
  }

  function setRamAlwaysLoreEntry(cacheRoot, chatKey, loreKey, text, hash, nowMs) {
    const root = cacheRoot instanceof Map ? cacheRoot : observedAlwaysLoreRamCache;
    const ck = String(chatKey || 'default');
    const normText = String(text || '');
    const entryBytes = utf8ByteLength(normText);
    if (!normText || entryBytes > MAX_RAM_ALWAYS_LORE_CHAT_BYTES) return false;

    let chatMap = root.get(ck);
    if (!chatMap) {
      chatMap = new Map();
    } else {
      root.delete(ck);
    }
    chatMap.delete(loreKey);
    chatMap.set(loreKey, { text: normText, hash, bytes: entryBytes, updatedAt: Number(nowMs) || Date.now() });

    let totalBytes = 0;
    for (const v of chatMap.values()) totalBytes += v.bytes || utf8ByteLength(v.text);
    while (totalBytes > MAX_RAM_ALWAYS_LORE_CHAT_BYTES && chatMap.size > 1) {
      const oldestKey = chatMap.keys().next().value;
      const oldestVal = chatMap.get(oldestKey);
      totalBytes -= oldestVal?.bytes || utf8ByteLength(oldestVal?.text || '');
      chatMap.delete(oldestKey);
    }

    root.set(ck, chatMap);
    while (root.size > MAX_RAM_ALWAYS_LORE_CHATS) {
      const oldestChat = root.keys().next().value;
      root.delete(oldestChat);
    }
    return true;
  }

  function deleteRamAlwaysLoreEntry(cacheRoot, chatKey, loreKey) {
    const root = cacheRoot instanceof Map ? cacheRoot : observedAlwaysLoreRamCache;
    const ck = String(chatKey || 'default');
    const chatMap = root.get(ck);
    if (chatMap) {
      chatMap.delete(loreKey);
      if (chatMap.size === 0) root.delete(ck);
    }
  }

  function formatLoreDeltaLines(label, changes) {
    const safeLabel = String(label || 'Lorebook').trim() || 'Lorebook';
    const added = [];
    const omitted = [];
    const updated = [];
    for (const ch of Array.isArray(changes) ? changes : []) {
      if (!ch || typeof ch !== 'object') continue;
      if (ch.type === 'add' && ch.newText) {
        added.push(`- ${ch.newText}`);
      } else if (ch.type === 'remove' && ch.oldText) {
        omitted.push(`- ${ch.oldText}`);
      } else if (ch.type === 'replace' && (ch.oldText || ch.newText)) {
        updated.push(`- ${ch.oldText} -> ${ch.newText}`);
      }
    }
    if (added.length === 0 && omitted.length === 0 && updated.length === 0) return [];
    const lines = [`[Lorebook Snapshot Delta: ${safeLabel}]`];
    if (added.length > 0) {
      lines.push('Added to current snapshot:');
      for (const l of added) lines.push(l);
    }
    if (omitted.length > 0) {
      lines.push('Omitted from current snapshot (refer to active scene/profiles if superseded):');
      for (const l of omitted) lines.push(l);
    }
    if (updated.length > 0) {
      lines.push('Updated in current snapshot:');
      for (const l of updated) lines.push(l);
    }
    return lines;
  }

  function applyAlwaysDynamicLoreEngine(struct, state, lorebookEntries, dynamicTailItems, opts) {
    const emptyRes = {
      observedCount: 0,
      strippedCount: 0,
      deltaFrozenCount: 0,
      blankRestoredCount: 0,
      rebaselinedCount: 0,
      clearedCount: 0,
      m1StructuralAlwaysChanged: false,
      stabilizedOrigIndices: new Set(),
    };
    if (!Array.isArray(lorebookEntries) || lorebookEntries.length === 0) return emptyRes;
    const survivingChats = struct.items.filter((it) => it.isChatMsg && !it.removed);
    if (survivingChats.length === 0) return emptyRes;

    const charName = opts?.charName || '';
    const userName = opts?.userName || '';
    const chatKey = opts?.chatKey || 'default';
    const nowMs = Number.isFinite(opts?.nowMs) ? opts.nowMs : Date.now();
    const evaluatedMap = opts?.evaluatedMap instanceof Map ? opts.evaluatedMap : null;
    const ramCacheRoot = opts?.ramAlwaysLoreCache instanceof Map ? opts.ramAlwaysLoreCache : observedAlwaysLoreRamCache;
    const prevObservedTurnId = opts?.prevObservedTurnId ?? state.lastObservedTurnId;
    const currentTurnId = survivingChats[survivingChats.length - 1].anchorId;
    const isNewDistinctTurn = Boolean(currentTurnId && prevObservedTurnId && currentTurnId !== prevObservedTurnId);

    if (!state.alwaysLoreTracker || typeof state.alwaysLoreTracker !== 'object' || Array.isArray(state.alwaysLoreTracker)) {
      state.alwaysLoreTracker = {};
    }
    if (!state.frozenAlwaysLore || typeof state.frozenAlwaysLore !== 'object' || Array.isArray(state.frozenAlwaysLore)) {
      state.frozenAlwaysLore = {};
    }

    const customRules = Array.isArray(opts?.customRules) ? opts.customRules : [];
    const preSysItems = struct.items.filter(
      (it, idx) =>
        !it.removed &&
        !it.ltmManaged &&
        it.region === 'pre' &&
        (it.role === 'system' || isQualifyingStaticPreUserItem(struct, idx, customRules)) &&
        !it.isNewChat &&
        !it.isGreeting &&
        !it.isExample &&
        !it.hasMultimodals &&
        typeof it.msg.content === 'string' &&
        it.msg.content.trim().length > 0
    );

    const alwaysCbsEntries = [];
    const seenKeys = new Set();
    const dupIds = collectDuplicateLoreIds(lorebookEntries);
    for (const lb of lorebookEntries) {
      if (!lb || lb.mode === 'folder' || lb.enabled === false || typeof lb.content !== 'string') continue;
      if (hasDontActivateLoreDecorator(lb.content)) continue;
      if (!isAlwaysActiveLorebook(lb)) continue;
      const key = buildLoreEntryStableKey(lb, dupIds);
      if (seenKeys.has(key)) continue;
      const scan = scanCbsTemplate(lb.content);
      const alreadyTracked = Boolean(state.alwaysLoreTracker[key] || state.frozenAlwaysLore[key]);
      if (!scan.hasDynamicCbs && !alreadyTracked) continue;
      seenKeys.add(key);
      alwaysCbsEntries.push({ lb, key, scan });
    }

    if (alwaysCbsEntries.length === 0) return emptyRes;

    // 각 pre system 메시지의 정규화 텍스트 및 점유 스팬 추적
    const itemNormMap = new Map();
    const occupiedByItem = new Map();
    for (const it of preSysItems) {
      itemNormMap.set(it, it.msg.content.replace(/\r\n?/g, '\n'));
      occupiedByItem.set(it, []);
    }

    let observedCount = 0;
    let strippedCount = 0;
    let deltaFrozenCount = 0;
    let blankRestoredCount = 0;
    let rebaselinedCount = 0;
    let clearedCount = 0;
    let m1StructuralAlwaysChanged = false;

    const matchedItems = [];
    const activeKeysThisTurn = new Set();

    for (const entry of alwaysCbsEntries) {
      const { lb, key } = entry;
      const isExplicitEmptyEval =
        Boolean(evaluatedMap && evaluatedMap.has(key)) && !String(evaluatedMap.get(key) || '').trim();
      if (isExplicitEmptyEval) {
        const prevTr = state.alwaysLoreTracker[key];
        const hadFrozen = Boolean(state.frozenAlwaysLore[key]);
        if (prevTr || hadFrozen) {
          if (prevTr?.state === 'delta_frozen' || prevTr?.state === 'tail_stripped' || hadFrozen) {
            m1StructuralAlwaysChanged = true;
          }
          delete state.frozenAlwaysLore[key];
          delete state.alwaysLoreTracker[key];
          deleteRamAlwaysLoreEntry(ramCacheRoot, chatKey, key);
          clearedCount++;
        }
        continue;
      }

      const matcher = buildLoreMatcher(lb, charName, userName, { onlyAlwaysActive: true, evaluatedMap, duplicateIdSet: dupIds });
      if (!matcher) continue;

      let foundItem = null;
      let foundHit = null;
      for (const it of preSysItems) {
        const normText = itemNormMap.get(it);
        const occ = occupiedByItem.get(it);
        const hit = findLoreSpanInText(normText, matcher, occ, { isStandalone: it.origIdx > 0 });
        if (hit && hit.text && hit.text.trim().length > 0) {
          foundItem = it;
          foundHit = hit;
          occ.push({ start: hit.start, end: hit.end });
          break;
        }
      }

      if (foundItem && foundHit) {
        const currText = foundHit.text;
        activeKeysThisTurn.add(key);
        matchedItems.push({
          key,
          label: matcher.label,
          item: foundItem,
          start: foundHit.start,
          end: foundHit.end,
          currText,
          currHash: fullHashWithLen(currText),
          currEstTokens: estimateTokens(currText),
        });
      }
    }

    // 이전 턴에 추적/동결 중이던 상시 CBS 로어북이 pre system에서 완전히 사라진 경우(빈 평가/조건 OFF) 자동 해제
    if (preSysItems.length > 0) {
      for (const key of Object.keys(state.alwaysLoreTracker)) {
        if (activeKeysThisTurn.has(key)) continue;
        if (!seenKeys.has(key)) continue;
        const prevTr = state.alwaysLoreTracker[key];
        const hadFrozen = Boolean(state.frozenAlwaysLore[key]);
        if (prevTr?.state === 'delta_frozen' || prevTr?.state === 'tail_stripped' || hadFrozen) {
          m1StructuralAlwaysChanged = true;
        }
        delete state.frozenAlwaysLore[key];
        delete state.alwaysLoreTracker[key];
        deleteRamAlwaysLoreEntry(ramCacheRoot, chatKey, key);
        clearedCount++;
      }
    }

    // 소형 로어북을 먼저 처리해 꼬리 예산(1,400 tok) 내 TAIL_STRIPPED 우선 배정, 초대형은 DELTA_FROZEN 분기
    matchedItems.sort((a, b) => a.currEstTokens - b.currEstTokens);

    // Gemini에서 post 구간의 정적 role:'system'(@@depth 0 상태창 등)은 systemInstruction으로 호이스트되므로
    // 꼬리 예산(1,400 tok) 계산은 실제 contents 꼬리(비-system post + dynamicTailItems)만 합산!
    const postNonSysEstTokens = struct.items.reduce(
      (acc, it) => (it.removed || it.region !== 'post' || it.role === 'system' ? acc : acc + estimateTokens(it.contentStr)),
      0
    );
    const existingTailMsg = formatDynamicTailMessage(dynamicTailItems);
    let projectedTailEstTokens = postNonSysEstTokens + (existingTailMsg ? estimateTokens(existingTailMsg.content) : 0);

    const opsByItem = new Map();
    const pushOp = (item, op) => {
      if (!opsByItem.has(item)) opsByItem.set(item, []);
      opsByItem.get(item).push(op);
    };

    const canStoreFrozenAlways = (loreKey, text) => {
      const bLen = utf8ByteLength(text);
      if (bLen <= 0 || bLen > MAX_FROZEN_ALWAYS_SLOT_BYTES) return false;
      // 고아 슬롯 정리
      for (const fk of Object.keys(state.frozenAlwaysLore)) {
        if (fk !== loreKey && !state.alwaysLoreTracker[fk]) {
          delete state.frozenAlwaysLore[fk];
        }
      }
      let otherCount = 0;
      let otherBytes = 0;
      for (const [fk, fv] of Object.entries(state.frozenAlwaysLore)) {
        if (fk === loreKey) continue;
        otherCount++;
        otherBytes += utf8ByteLength(fv?.baselineText || '');
      }
      return otherCount < MAX_FROZEN_ALWAYS_SLOTS && otherBytes + bLen <= MAX_FROZEN_ALWAYS_TOTAL_BYTES;
    };

    for (const m of matchedItems) {
      const { key, label, item, start, end, currText, currHash, currEstTokens } = m;
      const tr = state.alwaysLoreTracker[key] || null;
      const ramMap = getRamAlwaysLoreMap(ramCacheRoot, chatKey);
      const ramSeed = ramMap ? ramMap.get(key) : null;

      if (!tr) {
        // Turn 1: OBSERVED — system[0] 무변조, 소형 메타만 저장, 원문은 RAM LRU 시드
        state.alwaysLoreTracker[key] = {
          state: 'observed',
          baselineHash: currHash,
          lastHash: currHash,
          label,
          turnsSinceBaseline: 0,
          estTokens: currEstTokens,
          updatedAt: nowMs,
        };
        setRamAlwaysLoreEntry(ramCacheRoot, chatKey, key, currText, currHash, nowMs);
        observedCount++;
        continue;
      }

      if (tr.state === 'observed') {
        if (currHash === tr.baselineHash) {
          // 정적 상시 로어북(변화 없음): 무변조 유지, RAM 시드 미존재 시 보강 (64KB 초과 시 무한 재시드 방지)
          if ((!ramSeed || ramSeed.hash !== currHash) && utf8ByteLength(currText) <= MAX_RAM_ALWAYS_LORE_CHAT_BYTES) {
            setRamAlwaysLoreEntry(ramCacheRoot, chatKey, key, currText, currHash, nowMs);
          }
          tr.lastHash = currHash;
          tr.estTokens = currEstTokens;
          tr.updatedAt = nowMs;
          observedCount++;
          continue;
        }

        // 첫 변이 감지! 크기 분기 2-트랙
        const fitsTailStrip =
          currEstTokens <= ALWAYS_TAIL_STRIP_MAX_TOKENS &&
          projectedTailEstTokens + currEstTokens + 16 <= GEMINI4_TAIL_SAFE_BUDGET_TOKENS;

        if (fitsTailStrip) {
          pushOp(item, { start, end, mode: 'strip' });
          dynamicTailItems.push({
            kind: 'depth',
            label,
            text: currText,
            fromAlwaysLore: true,
          });
          projectedTailEstTokens += currEstTokens + 16;
          tr.state = 'tail_stripped';
          tr.lastHash = currHash;
          tr.estTokens = currEstTokens;
          tr.updatedAt = nowMs;
          delete state.frozenAlwaysLore[key];
          deleteRamAlwaysLoreEntry(ramCacheRoot, chatKey, key);
          strippedCount++;
          m1StructuralAlwaysChanged = true;
          continue;
        }

        // 초대형(> 600 tok) 또는 꼬리 예산(1,400 tok) 초과 -> DELTA_FROZEN (기본 ON)
        if (ramSeed && ramSeed.hash === tr.baselineHash && canStoreFrozenAlways(key, ramSeed.text)) {
          const delta = computeSystemDelta(ramSeed.text, currText, { maxLineLen: 600 });
          const deltaLines = formatLoreDeltaLines(label, delta.changes);
          const deltaEstTokens = deltaLines.length > 0 ? estimateTokens(deltaLines.join('\n')) : 0;
          const isMajorReorg =
            delta.diffPct > ALWAYS_DELTA_MAX_DIFF_PCT ||
            deltaEstTokens > ALWAYS_DELTA_MAX_TOKENS ||
            delta.changes.length > ALWAYS_DELTA_MAX_CHANGES ||
            Boolean(delta.truncated) ||
            (deltaEstTokens > 0 && projectedTailEstTokens + deltaEstTokens + 16 > GEMINI4_TAIL_SAFE_BUDGET_TOKENS);

          if (isMajorReorg) {
            // 단발 전면 개편(> 25%) 또는 누적 꼬리 예산(1,400 tok) 초과 -> 1회 리베이스라인으로 안전 종료
            tr.baselineHash = currHash;
            tr.lastHash = currHash;
            tr.turnsSinceBaseline = 0;
            tr.estTokens = currEstTokens;
            tr.updatedAt = nowMs;
            if (utf8ByteLength(currText) <= MAX_RAM_ALWAYS_LORE_CHAT_BYTES) {
              setRamAlwaysLoreEntry(ramCacheRoot, chatKey, key, currText, currHash, nowMs);
            }
            rebaselinedCount++;
            continue;
          }

          if (delta.identical || deltaLines.length === 0) {
            // F9: 빈 줄/공백 줄만 달라진 경우 Turn-1 원문을 인플레이스 복원해 system[0] 바이트 100% 일관성 유지 (빈 델타 미주입)
            pushOp(item, { start, end, mode: 'replace', replacement: ramSeed.text });
            tr.lastHash = tr.baselineHash;
            tr.updatedAt = nowMs;
            blankRestoredCount++;
            observedCount++;
            continue;
          }

          // DELTA_FROZEN 진입: Turn-1 원문 인플레이스 복원 + 중립 사실형 lore_delta 꼬리 주입
          pushOp(item, { start, end, mode: 'replace', replacement: ramSeed.text });
          state.frozenAlwaysLore[key] = {
            baselineText: ramSeed.text,
            baselineHash: tr.baselineHash,
            label,
            turnsSinceBaseline: 1,
            updatedAt: nowMs,
          };
          tr.state = 'delta_frozen';
          tr.lastHash = currHash;
          tr.turnsSinceBaseline = 1;
          tr.estTokens = currEstTokens;
          tr.updatedAt = nowMs;
          dynamicTailItems.push({
            kind: 'lore_delta',
            label,
            changes: delta.changes,
          });
          projectedTailEstTokens += deltaEstTokens + 16;
          deltaFrozenCount++;
          continue;
        }

        // RAM 시드 없음(새로고침 직후) 또는 16KB/24KB/64KB 한도 초과 -> 안전 리시드
        tr.baselineHash = currHash;
        tr.lastHash = currHash;
        tr.turnsSinceBaseline = 0;
        tr.estTokens = currEstTokens;
        tr.updatedAt = nowMs;
        if (utf8ByteLength(currText) <= MAX_RAM_ALWAYS_LORE_CHAT_BYTES) {
          setRamAlwaysLoreEntry(ramCacheRoot, chatKey, key, currText, currHash, nowMs);
        }
        observedCount++;
        continue;
      }

      if (tr.state === 'tail_stripped') {
        const stillFitsTailStrip =
          currEstTokens <= ALWAYS_TAIL_STRIP_MAX_TOKENS &&
          projectedTailEstTokens + currEstTokens + 16 <= GEMINI4_TAIL_SAFE_BUDGET_TOKENS;
        if (stillFitsTailStrip) {
          pushOp(item, { start, end, mode: 'strip' });
          dynamicTailItems.push({
            kind: 'depth',
            label,
            text: currText,
            fromAlwaysLore: true,
          });
          projectedTailEstTokens += currEstTokens + 16;
          tr.lastHash = currHash;
          tr.estTokens = currEstTokens;
          tr.updatedAt = nowMs;
          strippedCount++;
        } else {
          // 본문이 커져 꼬리 예산 초과 -> OBSERVED 리베이스라인(다음 변이 시 DELTA_FROZEN 승격)
          tr.state = 'observed';
          tr.baselineHash = currHash;
          tr.lastHash = currHash;
          tr.turnsSinceBaseline = 0;
          tr.estTokens = currEstTokens;
          tr.updatedAt = nowMs;
          if (utf8ByteLength(currText) <= MAX_RAM_ALWAYS_LORE_CHAT_BYTES) {
            setRamAlwaysLoreEntry(ramCacheRoot, chatKey, key, currText, currHash, nowMs);
          }
          rebaselinedCount++;
          m1StructuralAlwaysChanged = true;
        }
        continue;
      }

      if (tr.state === 'delta_frozen') {
        const frozen = state.frozenAlwaysLore[key];
        if (!frozen || typeof frozen.baselineText !== 'string' || !frozen.baselineText) {
          // 스토리지 Step 0 정리 등으로 동결 원문이 비워진 경우 -> OBSERVED 안전 리시드
          tr.state = 'observed';
          tr.baselineHash = currHash;
          tr.lastHash = currHash;
          tr.turnsSinceBaseline = 0;
          tr.estTokens = currEstTokens;
          tr.updatedAt = nowMs;
          if (utf8ByteLength(currText) <= MAX_RAM_ALWAYS_LORE_CHAT_BYTES) {
            setRamAlwaysLoreEntry(ramCacheRoot, chatKey, key, currText, currHash, nowMs);
          }
          rebaselinedCount++;
          m1StructuralAlwaysChanged = true;
          continue;
        }

        const nextTurns = isNewDistinctTurn ? (frozen.turnsSinceBaseline || 0) + 1 : frozen.turnsSinceBaseline || 1;
        if (currHash === frozen.baselineHash) {
          if (nextTurns >= ALWAYS_DELTA_MAX_TURNS) {
            frozen.turnsSinceBaseline = 0;
            tr.turnsSinceBaseline = 0;
          } else {
            frozen.turnsSinceBaseline = nextTurns;
            tr.turnsSinceBaseline = nextTurns;
          }
          frozen.updatedAt = nowMs;
          tr.lastHash = currHash;
          tr.estTokens = currEstTokens;
          tr.updatedAt = nowMs;
          continue;
        }

        const delta = computeSystemDelta(frozen.baselineText, currText, { maxLineLen: 600 });
        const deltaLines = formatLoreDeltaLines(label, delta.changes);
        const deltaEstTokens = deltaLines.length > 0 ? estimateTokens(deltaLines.join('\n')) : 0;
        const driftExceeded =
          delta.diffPct > ALWAYS_DELTA_MAX_DIFF_PCT ||
          deltaEstTokens > ALWAYS_DELTA_MAX_TOKENS ||
          delta.changes.length > ALWAYS_DELTA_MAX_CHANGES ||
          Boolean(delta.truncated) ||
          nextTurns >= ALWAYS_DELTA_MAX_TURNS ||
          (deltaEstTokens > 0 && projectedTailEstTokens + deltaEstTokens + 16 > GEMINI4_TAIL_SAFE_BUDGET_TOKENS);

        if (driftExceeded) {
          // 누적 드리프트 상한, 25턴 도달, 또는 누적 꼬리 예산(1,400 tok) 초과 -> 자동 리베이스라인!
          delete state.frozenAlwaysLore[key];
          state.alwaysLoreTracker[key] = {
            state: 'observed',
            baselineHash: currHash,
            lastHash: currHash,
            label,
            turnsSinceBaseline: 0,
            estTokens: currEstTokens,
            updatedAt: nowMs,
          };
          if (utf8ByteLength(currText) <= MAX_RAM_ALWAYS_LORE_CHAT_BYTES) {
            setRamAlwaysLoreEntry(ramCacheRoot, chatKey, key, currText, currHash, nowMs);
          }
          rebaselinedCount++;
          m1StructuralAlwaysChanged = true;
          continue;
        }

        // Turn-1 원문 인플레이스 복원 + 중립 스냅샷 델타 주입
        pushOp(item, { start, end, mode: 'replace', replacement: frozen.baselineText });
        frozen.turnsSinceBaseline = nextTurns;
        frozen.updatedAt = nowMs;
        tr.turnsSinceBaseline = nextTurns;
        tr.lastHash = currHash;
        tr.estTokens = currEstTokens;
        tr.updatedAt = nowMs;
        if (deltaLines.length > 0) {
          dynamicTailItems.push({
            kind: 'lore_delta',
            label,
            changes: delta.changes,
          });
          projectedTailEstTokens += deltaEstTokens + 16;
        }
        deltaFrozenCount++;
      }
    }

    // 수집된 스트립/인플레이스 복원을 각 메시지별 역순(인덱스 내림차순)으로 안전 적용
    const stabilizedOrigIndices = new Set();
    for (const [item, ops] of opsByItem.entries()) {
      ops.sort((a, b) => b.start - a.start);
      const hadCrlf = item.msg.content.includes('\r\n');
      let cur = itemNormMap.get(item);
      for (const op of ops) {
        if (op.mode === 'strip') {
          cur = removeSpansPreservingSeam(cur, [{ start: op.start, end: op.end }]);
        } else if (op.mode === 'replace') {
          cur = cur.slice(0, op.start) + op.replacement + cur.slice(op.end);
        }
      }
      const restored = hadCrlf ? cur.replace(/\n/g, '\r\n') : cur;
      if (restored !== item.msg.content) {
        stabilizedOrigIndices.add(item.origIdx);
      }
      item.msg.content = restored;
      item.contentStr = restored;
      if (!restored.trim()) {
        propagateCachePointBackward(struct, item);
        item.removed = true;
      }
    }

    // alwaysLoreTracker 크기 상한 유지
    const trackerEntries = Object.entries(state.alwaysLoreTracker);
    if (trackerEntries.length > MAX_ALWAYS_TRACKER_SLOTS) {
      trackerEntries.sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
      state.alwaysLoreTracker = Object.fromEntries(trackerEntries.slice(0, MAX_ALWAYS_TRACKER_SLOTS));
    }

    return {
      observedCount,
      strippedCount,
      deltaFrozenCount,
      blankRestoredCount,
      rebaselinedCount,
      clearedCount,
      m1StructuralAlwaysChanged,
      stabilizedOrigIndices,
    };
  }

  function applyLorebookAnchorPromotion(struct, state, lorebookEntries, charName, userName, prebuiltMatchers, dynamicTailItems) {
    const survivingChats = struct.items.filter((it) => it.isChatMsg && !it.removed);
    if (survivingChats.length === 0) {
      return {
        promotedCount: 0,
        replayedCount: 0,
        strippedCount: 0,
        volatileTailCount: 0,
        replayBeforeMap: new Map(),
        replayAfterMap: new Map(),
        strippedPreOrigIndices: new Set(),
      };
    }

    const survivingIdSet = new Set(survivingChats.map((it) => it.anchorId));
    const lastChat = survivingChats[survivingChats.length - 1];
    const currentAnchorId = lastChat.anchorId;
    const currentAnchorPos = lastChat.role === 'assistant' ? 'after' : 'before';

    // 생존한 앵커에 속한 기존 레저만 유지 (되감기·윈도우 절삭 턴 자동 정리)
    state.loreLedger = (state.loreLedger || []).filter((e) => survivingIdSet.has(e.anchorId));

    // 키워드 -> 상시(alwaysActive) 전환된 로어북은 #1(system) 상시 경로 및 Step 6b로 이관되므로 기존 loreLedger 중복 주입 정리
    if (Array.isArray(lorebookEntries) && lorebookEntries.length > 0 && state.loreLedger.length > 0) {
      const dupIds = collectDuplicateLoreIds(lorebookEntries);
      const activeAlwaysKeySet = new Set();
      for (const lb of lorebookEntries) {
        if (!lb || lb.mode === 'folder' || lb.enabled === false) continue;
        if (typeof lb.content === 'string' && hasDontActivateLoreDecorator(lb.content)) continue;
        if (!isAlwaysActiveLorebook(lb)) continue;
        activeAlwaysKeySet.add(buildLoreEntryStableKey(lb, dupIds));
      }
      if (activeAlwaysKeySet.size > 0) {
        state.loreLedger = state.loreLedger.filter((e) => !activeAlwaysKeySet.has(e.key));
      }
    }

    if (state.loreLedger.length > MAX_LORE_ANCHORS) {
      state.loreLedger = state.loreLedger.slice(0, MAX_LORE_ANCHORS);
    }

    // 동적 로어북 매처 구축 (긴 항목 우선)
    const matchers = Array.isArray(prebuiltMatchers) ? prebuiltMatchers : buildLoreMatchersList(lorebookEntries, charName, userName);

    const extracted = [];
    let strippedCount = 0;
    const strippedPreOrigIndices = new Set();
    // pre 구간 + post 구간의 role:'system'(@@depth 0 동적 로어북) 모두 스캔해 Gemini systemInstruction 호이스팅 원천 차단!
    const scanItems = struct.items.filter(
      (it) =>
        !it.removed &&
        (it.region === 'pre' || (it.region === 'post' && it.role === 'system')) &&
        !it.isNewChat &&
        !it.isGreeting &&
        !it.isExample &&
        !it.hasMultimodals
    );

    // 1) 로어북 메타 기반 선두/후위 system 동적 로어북 추출 (단독 메시지 & system 내 인라인 모두 지원)
    if (matchers.length > 0) {
      for (const it of scanItems) {
        if (typeof it.msg.content !== 'string' || !it.msg.content.trim()) continue;
        const normText = it.msg.content.replace(/\r\n?/g, '\n');
        const isStandaloneCandidate = it.origIdx > 0 || it.region === 'post';
        const foundSpans = [];

        for (const matcher of matchers) {
          const hit = findLoreSpanInText(normText, matcher, foundSpans, { isStandalone: isStandaloneCandidate });
          if (hit) {
            foundSpans.push({
              start: hit.start,
              end: hit.end,
              key: matcher.key,
              label: matcher.label,
              text: hit.text.trim(),
            });
          }
        }

        if (foundSpans.length > 0) {
          foundSpans.sort((a, b) => a.start - b.start);
          for (const sp of foundSpans) {
            if (sp.text) extracted.push({ key: sp.key, label: sp.label, text: sp.text });
          }
          const hadCrlf = it.msg.content.includes('\r\n');
          const cleaned = removeSpansPreservingSeam(normText, foundSpans);
          const restored = hadCrlf ? cleaned.replace(/\n/g, '\r\n') : cleaned;
          it.msg.content = restored;
          it.contentStr = restored;
          strippedCount += foundSpans.length;
          if (it.region === 'pre') strippedPreOrigIndices.add(it.origIdx);
          if (!restored.trim()) {
            propagateCachePointBackward(struct, it);
            it.removed = true;
          }
        }
      }
    }

    // 2) 미등록 모듈 로어북 등 2턴+ 신규 삽입된 보조 선두 단독 system 블록(index > 0) 자동 승격 + 순수 축소 수렴
    const allSecondaryPre = struct.items.filter(
      (it) =>
        !it.removed &&
        !it.ltmManaged &&
        !it.isSupaMemory &&
        it.region === 'pre' &&
        it.role === 'system' &&
        it.origIdx > 0 &&
        !it.isNewChat &&
        !it.isGreeting &&
        !it.isExample &&
        !it.hasMultimodals &&
        !isCachePinnedStaticText(it.contentStr) &&
        it.contentStr.trim().length >= 16
    );
    const hasBaseline = Array.isArray(state.baselinePreChatHashes);
    const baseCounts = new Map();
    if (hasBaseline) {
      for (const h of state.baselinePreChatHashes) {
        baseCounts.set(h, (baseCounts.get(h) || 0) + 1);
      }
    }
    // 이전 턴에 이미 동적 선두 블록(dynblk:)으로 승격되어 앵커링된 해시는 정적 블록 변조와 동시에 남아 있어도 선제 제거해 이중 중복·M3 붕괴 방지
    const knownDynBlkByHash = new Map();
    for (const entry of state.loreLedger) {
      if (entry && typeof entry.key === 'string' && entry.key.startsWith('dynblk:') && entry.hash) {
        knownDynBlkByHash.set(entry.hash, entry);
      }
    }
    const secondaryPre = [];
    const currSecHashes = [];
    const reservedBaseCounts = new Map(baseCounts);
    for (const it of allSecondaryPre) {
      const body = it.contentStr.trim();
      const h = fullHashWithLen(body);
      const remBase = reservedBaseCounts.get(h) || 0;
      if (remBase > 0) {
        reservedBaseCounts.set(h, remBase - 1);
        secondaryPre.push(it);
        currSecHashes.push(h);
        continue;
      }
      if (hasBaseline && knownDynBlkByHash.has(h)) {
        const known = knownDynBlkByHash.get(h);
        extracted.push({ key: known.key, label: known.label, text: body });
        propagateCachePointBackward(struct, it);
        it.removed = true;
        strippedCount++;
        strippedPreOrigIndices.add(it.origIdx);
        continue;
      }
      secondaryPre.push(it);
      currSecHashes.push(h);
    }

    if (hasBaseline) {
      // 멀티셋 교집합으로 중복 해시가 있는 프리셋에서도 생존 베이스라인 개수를 정확히 판정
      const remCurrCounts = new Map();
      for (const h of currSecHashes) {
        remCurrCounts.set(h, (remCurrCounts.get(h) || 0) + 1);
      }
      const survivingBaseline = [];
      for (const h of state.baselinePreChatHashes) {
        const cnt = remCurrCounts.get(h) || 0;
        if (cnt > 0) {
          remCurrCounts.set(h, cnt - 1);
          survivingBaseline.push(h);
        }
      }
      const allBaselineIntact = survivingBaseline.length === state.baselinePreChatHashes.length;
      if (allBaselineIntact && secondaryPre.length > state.baselinePreChatHashes.length) {
        const remBaseForPromote = new Map(baseCounts);
        for (let k = 0; k < secondaryPre.length; k++) {
          const it = secondaryPre[k];
          const h = currSecHashes[k];
          const bCnt = remBaseForPromote.get(h) || 0;
          if (bCnt > 0) {
            remBaseForPromote.set(h, bCnt - 1);
            continue;
          }
          const body = it.contentStr.trim();
          const hdr = extractHeaderHint(body) || '동적 선두 블록';
          extracted.push({
            key: `dynblk:${fnv1aHex(hdr)}:${body.length > 64 ? fnv1aHex(body.slice(0, 64)) : h}`,
            label: safeSlice(redactSensitiveText(hdr), 40),
            text: body,
          });
          propagateCachePointBackward(struct, it);
          it.removed = true;
          strippedCount++;
          strippedPreOrigIndices.add(it.origIdx);
        }
      } else if (!allBaselineIntact) {
        const isPureSubsetRemoval =
          survivingBaseline.length === currSecHashes.length &&
          currSecHashes.length < state.baselinePreChatHashes.length;
        if (isPureSubsetRemoval) {
          // Turn 1에 있던 동적 블록이 순수하게 꺼진 경우(알 수 없거나 변조된 블록 0건): 살아남은 정적 멀티셋 교집합으로 베이스라인 수렴
          state.baselinePreChatHashes = survivingBaseline.slice(0, 32);
        } else {
          // 정적 보조 system 블록 제자리 수정/변조(Character Description 스탯, Persona 편집 등) 또는 전면 교체 -> 납치·삭제 없이 안전 재기준선
          state.baselinePreChatHashes = currSecHashes.slice(0, 32);
        }
      }
    } else {
      state.baselinePreChatHashes = currSecHashes.slice(0, 32);
    }

    // 3) Append-Only 레저 갱신 (중복 방지 · 기존 앵커 바이트 불변 · 매 턴 변동 로어북은 volatile 승격 후 꼬리 라우팅!)
    const volatileSet = new Set(Array.isArray(state.volatileLoreKeys) ? state.volatileLoreKeys : []);
    const changeCounts =
      state.loreKeyChangeCounts && typeof state.loreKeyChangeCounts === 'object' && !Array.isArray(state.loreKeyChangeCounts)
        ? state.loreKeyChangeCounts
        : (state.loreKeyChangeCounts = {});
    const latestByKey = new Map();
    for (const entry of state.loreLedger) {
      latestByKey.set(entry.key, entry);
    }

    let promotedCount = 0;
    let volatileTailCount = 0;
    const seenThisTurn = new Set();
    const routeVolatileToTail = (ex) => {
      if (state.loreLedger.some((e) => e.key === ex.key)) {
        state.loreLedger = state.loreLedger.filter((e) => e.key !== ex.key);
      }
      latestByKey.delete(ex.key);
      if (Array.isArray(dynamicTailItems)) {
        dynamicTailItems.push({
          kind: 'depth',
          label: ex.label || '변동 로어북',
          text: ex.text,
          fromLorebook: true,
        });
      }
      volatileTailCount++;
    };

    for (const ex of extracted) {
      const hash = fullHashWithLen(ex.text);
      const dedupSig = `${ex.key}|${hash}`;
      if (seenThisTurn.has(dedupSig)) continue;
      seenThisTurn.add(dedupSig);

      if (volatileSet.has(ex.key)) {
        routeVolatileToTail(ex);
        continue;
      }

      const prev = latestByKey.get(ex.key);
      if (prev && prev.hash === hash) {
        // 이미 생존 턴 앵커에 동일 내용 고정됨 -> 중복 삽입 없음!
        continue;
      }
      if (prev && prev.anchorId === currentAnchorId && prev.position === currentAnchorPos) {
        // 같은 턴 리롤/편집 중 로어북 본문만 미세 변경 -> 현재 턴 앵커 제자리 갱신
        prev.text = ex.text;
        prev.hash = hash;
        prev.label = ex.label;
        promotedCount++;
        continue;
      }
      if (prev) {
        // 서로 다른 턴 앵커에서 2회 이상 변동 -> 매 턴 바뀌는 상태형/시간형 로어북으로 분류해 무한 누적 차단!
        const nextCount = (Number(changeCounts[ex.key]) || 0) + 1;
        changeCounts[ex.key] = Math.min(99, nextCount);
        if (nextCount >= 2) {
          volatileSet.add(ex.key);
          state.volatileLoreKeys = [...volatileSet].slice(-32);
          routeVolatileToTail(ex);
          continue;
        }
      }
      if (state.loreLedger.length >= MAX_LORE_ANCHORS) {
        // 상한 도달 시 앞단 캐시 앵커는 절대 축출하지 않고 초과 항목만 동적 꼬리로 우회 (무한 회전초밥 차단)
        if (Array.isArray(dynamicTailItems)) {
          dynamicTailItems.push({
            kind: 'depth',
            label: ex.label || '초과 로어북',
            text: ex.text,
            fromLorebook: true,
          });
        }
        volatileTailCount++;
        continue;
      }
      const newEntry = {
        anchorId: currentAnchorId,
        position: currentAnchorPos,
        key: ex.key,
        label: ex.label,
        hash,
        text: ex.text,
        updatedFrom: prev ? prev.hash : null,
      };
      state.loreLedger.push(newEntry);
      latestByKey.set(ex.key, newEntry);
      promotedCount++;
    }

    if (state.loreLedger.length > MAX_LORE_ANCHORS) {
      state.loreLedger = state.loreLedger.slice(0, MAX_LORE_ANCHORS);
    }

    // 4) 생존 레저를 각 (anchorId, position)별로 결정론적 재생 맵으로 구축
    const replayBeforeMap = new Map();
    const replayAfterMap = new Map();
    let replayedCount = 0;
    for (const entry of state.loreLedger) {
      if (!survivingIdSet.has(entry.anchorId)) continue;
      const targetMap = entry.position === 'after' ? replayAfterMap : replayBeforeMap;
      if (!targetMap.has(entry.anchorId)) targetMap.set(entry.anchorId, []);
      targetMap.get(entry.anchorId).push(entry);
      replayedCount++;
    }

    return {
      promotedCount,
      replayedCount,
      strippedCount,
      volatileTailCount,
      replayBeforeMap,
      replayAfterMap,
      strippedPreOrigIndices,
    };
  }

  function computeInlineSpanChange(oldLine, newLine, maxLineLenOpt) {
    const lineCap =
      Number.isFinite(Number(maxLineLenOpt)) && Number(maxLineLenOpt) >= 80
        ? Math.min(2000, Math.floor(Number(maxLineLenOpt)))
        : 220;
    const a = String(oldLine ?? '');
    const b = String(newLine ?? '');
    let s = 0;
    const minL = Math.min(a.length, b.length);
    while (s < minL && a.charCodeAt(s) === b.charCodeAt(s)) s++;
    s = adjustSurrogateStart(a, s);
    s = adjustSurrogateStart(b, s);
    let eA = a.length;
    let eB = b.length;
    while (eA > s && eB > s && a.charCodeAt(eA - 1) === b.charCodeAt(eB - 1)) {
      eA--;
      eB--;
    }
    eA = adjustSurrogateEnd(a, eA);
    eB = adjustSurrogateEnd(b, eB);
    const diffLen = Math.max(eA - s, eB - s);

    if (a.length <= lineCap && b.length <= lineCap) {
      return { diffChars: diffLen, oldText: a.trim(), newText: b.trim() };
    }
    // 긴 단일 문단 줄은 변경 지점 ±36자 스니펫으로 압축
    const padStart = Math.max(0, s - 36);
    const padEndA = Math.min(a.length, eA + 36);
    const padEndB = Math.min(b.length, eB + 36);
    const oldSnip =
      (padStart > 0 ? '…' : '') +
      a.slice(adjustSurrogateStart(a, padStart), adjustSurrogateEnd(a, padEndA)).trim() +
      (padEndA < a.length ? '…' : '');
    const newSnip =
      (padStart > 0 ? '…' : '') +
      b.slice(adjustSurrogateStart(b, padStart), adjustSurrogateEnd(b, padEndB)).trim() +
      (padEndB < b.length ? '…' : '');
    return { diffChars: diffLen, oldText: oldSnip, newText: newSnip };
  }

  function myersLineDiff(a, b, maxD) {
    const n = a.length;
    const m = b.length;
    if (Math.abs(n - m) > maxD) return null;
    const offset = maxD + 1;
    const size = 2 * maxD + 3;
    const v = new Int32Array(size);
    v.fill(-1);
    const trace = [];
    let foundD = -1;

    // d = 0 선두 스네이크
    trace.push(v.slice());
    let x0 = 0;
    let y0 = 0;
    while (x0 < n && y0 < m && a[x0] === b[y0]) {
      x0++;
      y0++;
    }
    v[offset] = x0;
    if (x0 === n && y0 === m) {
      foundD = 0;
    }

    for (let d = 1; d <= maxD && foundD < 0; d++) {
      trace.push(v.slice());
      for (let k = -d; k <= d; k += 2) {
        const downCand = k < d ? v[k + 1 + offset] : -1;
        const validDown = downCand >= 0 && downCand <= n && downCand - k <= m;
        const rightPrev = k > -d ? v[k - 1 + offset] : -1;
        const rightCand = rightPrev >= 0 ? rightPrev + 1 : -1;
        const validRight = rightCand >= 0 && rightCand <= n && rightCand - k <= m;
        if (!validDown && !validRight) {
          v[k + offset] = -1;
          continue;
        }
        let x = !validRight || (validDown && downCand >= rightCand) ? downCand : rightCand;
        let y = x - k;
        while (x < n && y < m && a[x] === b[y]) {
          x++;
          y++;
        }
        v[k + offset] = x;
        if (x === n && y === m) {
          foundD = d;
          break;
        }
      }
    }

    if (foundD < 0) return null;

    const revOps = [];
    let x = n;
    let y = m;
    for (let d = foundD; d > 0; d--) {
      const prevV = trace[d];
      const k = x - y;
      const downCand = k < d ? prevV[k + 1 + offset] : -1;
      const validDown = downCand >= 0 && downCand <= n && downCand - k <= m;
      const rightPrev = k > -d ? prevV[k - 1 + offset] : -1;
      const rightCand = rightPrev >= 0 ? rightPrev + 1 : -1;
      const validRight = rightCand >= 0 && rightCand <= n && rightCand - k <= m;
      const choseDown = !validRight || (validDown && downCand >= rightCand);
      const prevK = choseDown ? k + 1 : k - 1;
      const prevX = prevV[prevK + offset];
      const prevY = prevX - prevK;

      while (x > prevX && y > prevY) {
        revOps.push({ op: 'eq', ai: x - 1, bi: y - 1 });
        x--;
        y--;
      }
      if (choseDown) {
        revOps.push({ op: 'add', bi: prevY });
      } else {
        revOps.push({ op: 'del', ai: prevX });
      }
      x = prevX;
      y = prevY;
    }
    while (x > 0 && y > 0) {
      revOps.push({ op: 'eq', ai: x - 1, bi: y - 1 });
      x--;
      y--;
    }
    revOps.reverse();
    return revOps;
  }

  function computeSystemDelta(frozenText, currText, opts) {
    const maxLineLen =
      Number.isFinite(Number(opts?.maxLineLen)) && Number(opts.maxLineLen) >= 80
        ? Math.min(2000, Math.floor(Number(opts.maxLineLen)))
        : 220;
    const fStr = String(frozenText ?? '').replace(/\r\n?/g, '\n');
    const cStr = String(currText ?? '').replace(/\r\n?/g, '\n');
    if (fStr === cStr) {
      return { identical: true, changedChars: 0, totalChars: Math.max(1, fStr.length), diffPct: 0, changes: [] };
    }

    const fLines = fStr.split('\n');
    const cLines = cStr.split('\n');
    let head = 0;
    const minLines = Math.min(fLines.length, cLines.length);
    while (head < minLines && fLines[head] === cLines[head]) head++;

    let tail = 0;
    while (
      tail < fLines.length - head &&
      tail < cLines.length - head &&
      fLines[fLines.length - 1 - tail] === cLines[cLines.length - 1 - tail]
    ) {
      tail++;
    }

    const fMid = fLines.slice(head, fLines.length - tail);
    const cMid = cLines.slice(head, cLines.length - tail);
    const totalChars = Math.max(1, fStr.length, cStr.length);
    const changes = [];
    let changedChars = 0;
    let anyLineTruncated = false;

    const emitLinePairOrSingle = (oldLine, newLine) => {
      const oldTrim = String(oldLine ?? '').trim();
      const newTrim = String(newLine ?? '').trim();
      if (!oldTrim && !newTrim) return;
      if (oldTrim === newTrim) return;
      if (!oldTrim) {
        if (newTrim.length > maxLineLen) anyLineTruncated = true;
        changedChars += String(newLine ?? '').length;
        changes.push({ type: 'add', oldText: '', newText: safeSlice(newTrim, maxLineLen), rawLen: String(newLine ?? '').length });
        return;
      }
      if (!newTrim) {
        if (oldTrim.length > maxLineLen) anyLineTruncated = true;
        changedChars += String(oldLine ?? '').length;
        changes.push({ type: 'remove', oldText: safeSlice(oldTrim, maxLineLen), newText: '', rawLen: String(oldLine ?? '').length });
        return;
      }
      const sc = computeInlineSpanChange(oldLine, newLine, maxLineLen);
      if (sc.oldText === sc.newText) return;
      changedChars += sc.diffChars;
      changes.push({ type: 'replace', oldText: sc.oldText, newText: sc.newText, rawLen: sc.diffChars });
    };

    // 1) 동일 줄 수 단일 변경 빠른 경로: 1줄만 다르면 절대 삽입+삭제 쉬프트가 아니므로 O(N) 즉시 산출
    let fastPathDone = false;
    if (fMid.length === cMid.length) {
      let diffIdx = -1;
      let diffCount = 0;
      for (let i = 0; i < fMid.length; i++) {
        if (fMid[i] === cMid[i]) continue;
        diffIdx = i;
        diffCount++;
        if (diffCount > 1) break;
      }
      if (diffCount === 1) {
        emitLinePairOrSingle(fMid[diffIdx], cMid[diffIdx]);
        fastPathDone = true;
      }
    }

    if (!fastPathDone) {
      // 2) Bounded Myers O(ND) Diff (MAX_D = 64): 200~500+줄 대형 시스템 프롬프트의 소폭 삽입·삭제·다중 수정·쉬프트(2~N줄 모두!) 정확 추적
      const ops = myersLineDiff(fMid, cMid, 64);
      if (!ops) {
        // 편집 거리 > 64 -> 주요 프롬프트 교체로 판단해 안전 재기준선
        changedChars = fMid.reduce((a, l) => a + l.length, 0) + cMid.reduce((a, l) => a + l.length, 0);
        return {
          identical: false,
          changedChars,
          totalChars,
          diffPct: Number(((changedChars / totalChars) * 100).toFixed(2)),
          changes: [],
          truncated: true,
        };
      }

      const pendingDel = [];
      const pendingAdd = [];
      const flushPending = () => {
        // 공백/빈 줄은 페어링 전에 제거해 빈 줄과 실질 줄의 오페어링 및 유령 Old==New 패치 차단
        const cleanDel = pendingDel.filter((l) => String(l ?? '').trim().length > 0);
        const cleanAdd = pendingAdd.filter((l) => String(l ?? '').trim().length > 0);
        const pairCount = Math.min(cleanDel.length, cleanAdd.length);
        for (let p = 0; p < pairCount; p++) {
          emitLinePairOrSingle(cleanDel[p], cleanAdd[p]);
        }
        for (let p = pairCount; p < cleanDel.length; p++) {
          emitLinePairOrSingle(cleanDel[p], '');
        }
        for (let p = pairCount; p < cleanAdd.length; p++) {
          emitLinePairOrSingle('', cleanAdd[p]);
        }
        pendingDel.length = 0;
        pendingAdd.length = 0;
      };

      for (const step of ops) {
        if (step.op === 'eq') {
          flushPending();
        } else if (step.op === 'del') {
          pendingDel.push(fMid[step.ai]);
        } else {
          pendingAdd.push(cMid[step.bi]);
        }
      }
      flushPending();
    }

    // 이동된 줄의 동일 텍스트 add/remove 쌍 상쇄 + cLines에 여전히 존재하는 중복 줄의 remove 모순 방지
    let finalChanges = changes;
    if (changes.length > 0) {
      const addIndicesByText = new Map();
      const cancelled = new Set();
      for (let idx = 0; idx < changes.length; idx++) {
        const ch = changes[idx];
        if (ch.type === 'add' && ch.newText) {
          if (!addIndicesByText.has(ch.newText)) addIndicesByText.set(ch.newText, []);
          addIndicesByText.get(ch.newText).push(idx);
        }
      }
      for (let idx = 0; idx < changes.length; idx++) {
        const ch = changes[idx];
        if (ch.type === 'remove' && ch.oldText) {
          const pool = addIndicesByText.get(ch.oldText);
          if (pool && pool.length > 0) {
            const matchedAddIdx = pool.shift();
            cancelled.add(idx);
            cancelled.add(matchedAddIdx);
          }
        }
      }
      const currTrimmedLineSet = new Set(cLines.map((l) => String(l ?? '').trim()).filter(Boolean));
      finalChanges = [];
      let adjustedChangedChars = 0;
      for (let idx = 0; idx < changes.length; idx++) {
        if (cancelled.has(idx)) continue;
        const ch = changes[idx];
        if (ch.type === 'remove' && ch.oldText && currTrimmedLineSet.has(ch.oldText)) {
          continue;
        }
        adjustedChangedChars += ch.rawLen || 0;
        finalChanges.push({ type: ch.type, oldText: ch.oldText, newText: ch.newText });
      }
      changedChars = adjustedChangedChars;
    }

    const diffPct = (changedChars / totalChars) * 100;
    const truncated = finalChanges.length > 24 || anyLineTruncated;
    return {
      identical: false,
      changedChars,
      totalChars,
      diffPct: Number(diffPct.toFixed(2)),
      changes: finalChanges.slice(0, 24),
      truncated,
    };
  }

  function applySystemLeadingFreeze(struct, state, config, dynamicTailItems) {
    // 문자열 content이며 멀티모달·AC2 PDF 전송 마커가 아닌 선두 system + 자격 있는 대형 정적 pre user 블록만 안전하게 동결
    const customRules = Array.isArray(config?.customLtmRules) ? config.customLtmRules : [];
    const leadingSys = struct.items.filter(
      (it, idx) =>
        !it.removed &&
        it.region === 'pre' &&
        typeof it.msg.content === 'string' &&
        !it.hasMultimodals &&
        !hasAc2PdfTransportMarker(it.contentStr) &&
        (it.role === 'system' || isQualifyingStaticPreUserItem(struct, idx, customRules))
    );
    const hasNonSysAfter = struct.items.some((it) => !it.removed && it.region !== 'pre');
    if (leadingSys.length === 0 || !hasNonSysAfter) {
      return { status: 'skipped_no_boundary', frozenDiffChars: 0, frozenDiffPct: 0 };
    }

    const currSnap = leadingSys.map((it) => ({
      role: it.role,
      origIdx: it.origIdx,
      hash: fullHashWithLen(it.contentStr),
      text: it.contentStr,
    }));

    const snapshotMatchesShape =
      Array.isArray(state.frozenSystemBlocks) &&
      state.frozenSystemBlocks.length === currSnap.length &&
      state.frozenSystemBlocks.every((frozen, k) => {
        if (!frozen || typeof frozen.text !== 'string') return false;
        const curr = currSnap[k];
        if (frozen.role !== undefined && frozen.role !== curr.role) return false;
        if (Number.isInteger(frozen.origIdx) && frozen.origIdx !== curr.origIdx) return false;
        if (frozen.role === undefined && curr.role !== 'system') return false;
        return true;
      });

    if (!snapshotMatchesShape) {
      state.frozenSystemBlocks = currSnap;
      return { status: 'baselined', frozenDiffChars: 0, frozenDiffPct: 0 };
    }

    let totalChars = 0;
    let totalChangedChars = 0;
    const allChanges = [];
    let anyDiff = false;
    let anyTruncated = false;
    let onlyLineEndingDiff = false;

    for (let k = 0; k < currSnap.length; k++) {
      const frozen = state.frozenSystemBlocks[k];
      const curr = currSnap[k];
      totalChars += Math.max(frozen.text.length, curr.text.length);
      if (frozen.text === curr.text) continue;
      const delta = computeSystemDelta(frozen.text, curr.text);
      if (delta.identical) {
        onlyLineEndingDiff = true;
        continue;
      }
      anyDiff = true;
      totalChangedChars += delta.changedChars;
      if (delta.truncated || allChanges.length + delta.changes.length > 24) {
        anyTruncated = true;
      }
      for (const ch of delta.changes) {
        if (allChanges.length < 24) allChanges.push(ch);
      }
    }

    if (!anyDiff) {
      if (onlyLineEndingDiff) {
        for (let k = 0; k < leadingSys.length; k++) {
          const frozenText = state.frozenSystemBlocks[k].text;
          leadingSys[k].msg.content = frozenText;
          leadingSys[k].contentStr = frozenText;
        }
        return { status: 'frozen_line_ending', frozenDiffChars: 0, frozenDiffPct: 0 };
      }
      return { status: 'intact', frozenDiffChars: 0, frozenDiffPct: 0 };
    }

    // 빈 줄/공백 줄만 달라진 경우(실질 내용 변동 0) -> 기준선을 깨지 않고 동결 원문 유지!
    if (!anyTruncated && totalChangedChars === 0 && allChanges.length === 0) {
      for (let k = 0; k < leadingSys.length; k++) {
        const frozenText = state.frozenSystemBlocks[k].text;
        leadingSys[k].msg.content = frozenText;
        leadingSys[k].contentStr = frozenText;
      }
      return { status: 'frozen_whitespace', frozenDiffChars: 0, frozenDiffPct: 0 };
    }

    const totalDiffPct = totalChars > 0 ? (totalChangedChars / totalChars) * 100 : 100;
    if (anyTruncated || totalDiffPct > config.systemFreezeMaxDiffPct || totalChangedChars > 1800 || allChanges.length === 0) {
      // 대폭 변경(프리셋·캐릭터 카드 교체 또는 24건 초과 대규모 변수 변동) -> 데이터 증발 없이 안전 자동 재기준선!
      state.frozenSystemBlocks = currSnap;
      return {
        status: 'rebaselined_major_change',
        frozenDiffChars: totalChangedChars,
        frozenDiffPct: Number(totalDiffPct.toFixed(1)),
      };
    }

    // 소폭 변동 -> 선두 system을 동결 원문으로 복원하고 바뀐 값만 꼬리 델타 패치 주입!
    for (let k = 0; k < leadingSys.length; k++) {
      const frozenText = state.frozenSystemBlocks[k].text;
      leadingSys[k].msg.content = frozenText;
      leadingSys[k].contentStr = frozenText;
    }
    dynamicTailItems.push({
      kind: 'system_delta',
      label: '시스템 미세변동 패치',
      changes: allChanges,
    });

    return {
      status: 'frozen_with_delta',
      frozenDiffChars: totalChangedChars,
      frozenDiffPct: Number(totalDiffPct.toFixed(1)),
    };
  }

  function formatStaticAnchorMessage(entries, memo) {
    const blocks = [];
    for (const e of entries) {
      const tag = `[Static Reference: ${e.label || 'Rule'}]`;
      blocks.push(`${tag}\n${e.text}`);
    }
    return {
      role: 'user',
      memo: memo || `${ANCHAN_ASSIST_MEMO_PREFIX}static_anchor`,
      content:
        '[An-chan Static Reference — persistent rules/settings anchored once for prefix stability; not user dialogue]\n\n' +
        blocks.join('\n\n'),
    };
  }

  function applyStaticAnchorGovernance(struct, state, dynamicTailItems, opts) {
    const emptyRes = {
      promotedCount: 0,
      replayedCount: 0,
      dedupedCount: 0,
      postLargeExtractedCount: 0,
      trailingPostEstTokens: 0,
      preEntries: [],
      turnBeforeMap: new Map(),
      turnAfterMap: new Map(),
    };
    const survivingChats = struct.items.filter((it) => it.isChatMsg && !it.removed);
    if (survivingChats.length === 0) return emptyRes;

    const charName = opts?.charName || '';
    const userName = opts?.userName || '';
    const hadPriorTurn = Boolean(opts?.hadPriorTurn);
    const isNewDistinctTurn = Boolean(opts?.isNewDistinctTurn);
    const customRules = Array.isArray(opts?.customRules) ? opts.customRules : [];

    const survivingIdSet =
      opts?.survivingChatIdSet instanceof Set
        ? opts.survivingChatIdSet
        : new Set(survivingChats.map((it) => it.anchorId));
    const lastChat = survivingChats[survivingChats.length - 1];
    const currentAnchorId = lastChat.anchorId;
    const currentAnchorPos = lastChat.role === 'assistant' ? 'after' : 'before';

    if (!Array.isArray(state.staticAnchorLedger)) state.staticAnchorLedger = [];
    if (!Array.isArray(state.volatileStaticAnchorKeys)) state.volatileStaticAnchorKeys = [];
    if (!state.staticAnchorChangeCounts || typeof state.staticAnchorChangeCounts !== 'object') {
      state.staticAnchorChangeCounts = {};
    }
    if (!state.staticTailCandidates || typeof state.staticTailCandidates !== 'object') {
      state.staticTailCandidates = {};
    }

    // 채팅이 사실상 완전히 새 방/새 대화로 초기화된 경우(이전 4턴 이상 -> 1턴 & 첫 턴 ID 소멸)만 pre 앵커·휘발/승격 상태 정리
    const prevChatCountRef = Number.isInteger(opts?.prevChatCount) ? opts.prevChatCount : state.prevChatCount || 0;
    const prevFirstIdRef = opts?.prevFirstChatId !== undefined ? opts.prevFirstChatId : state.prevFirstChatId;
    const looksFullReset =
      typeof opts?.looksFullReset === 'boolean'
        ? opts.looksFullReset
        : survivingChats.length <= 1 &&
          prevChatCountRef >= 4 &&
          Boolean(prevFirstIdRef) &&
          !survivingIdSet.has(prevFirstIdRef);
    if (looksFullReset) {
      state.staticAnchorLedger = [];
      state.volatileStaticAnchorKeys = [];
      state.staticAnchorChangeCounts = {};
      state.staticTailCandidates = {};
      state.systemPromotionState = null;
    } else {
      state.staticAnchorLedger = state.staticAnchorLedger.filter(
        (e) => e && (e.placement !== 'turn' || (e.anchorId && survivingIdSet.has(e.anchorId)))
      );
    }

    const volatileSet = new Set(state.volatileStaticAnchorKeys);
    const changeCounts = state.staticAnchorChangeCounts;
    const ledgerByHash = new Map();
    const ledgerByKey = new Map();
    for (const e of state.staticAnchorLedger) {
      if (e.hash) ledgerByHash.set(e.hash, e);
      if (e.key) ledgerByKey.set(e.key, e);
    }

    const slotOrdCounts = new Map();
    const makeStableSlotKey = (source, text) => {
      const trimmed = String(text || '').trim();
      const hdr = extractHeaderHint(trimmed) || trimmed.slice(0, 48);
      const base = `sa:${source || 'static'}:${fnv1aHex(hdr)}`;
      const ord = slotOrdCounts.get(base) || 0;
      slotOrdCounts.set(base, ord + 1);
      return ord === 0 ? base : `${base}#${ord}`;
    };

    const recordSlotMutation = (slotKey) => {
      if (!isNewDistinctTurn) return;
      const nextCount = (Number(changeCounts[slotKey]) || 0) + 1;
      changeCounts[slotKey] = Math.min(99, nextCount);
      if (nextCount >= 2) {
        volatileSet.add(slotKey);
        state.volatileStaticAnchorKeys = [...volatileSet].slice(-32);
      }
    };

    const hasPostAssistantWall = struct.items.some(
      (x) => !x.removed && x.region === 'post' && !x.isTrailingPrefill && (x.role === 'assistant' || x.role === 'model')
    );
    const isOnlyPostUserAfterAssistantWall = (idx) => {
      const it = struct.items[idx];
      if (!hasPostAssistantWall || !it || it.role !== 'user' || it.region !== 'post') return false;
      let afterAsst = false;
      for (let k = struct.lastChatIdx + 1; k < idx; k++) {
        const b = struct.items[k];
        if (b && !b.removed && !b.isTrailingPrefill && (b.role === 'assistant' || b.role === 'model')) {
          afterAsst = true;
          break;
        }
      }
      if (!afterAsst) return false;
      let seenAsst = false;
      let cnt = 0;
      for (const x of struct.items) {
        if (x.removed || x.region !== 'post') continue;
        if (!x.isTrailingPrefill && (x.role === 'assistant' || x.role === 'model')) seenAsst = true;
        else if (seenAsst && x.role === 'user') cnt++;
      }
      return cnt <= 1;
    };

    let promotedCount = 0;
    let dedupedCount = 0;
    let postLargeExtractedCount = 0;
    const matchedHashes = new Set();
    const matchedSlotKeys = new Set();

    const isEligibleStaticAnchorItem = (it) =>
      Boolean(
        it &&
          !it.removed &&
          it.region === 'post' &&
          !it.isChatMsg &&
          !it.isTrailingPrefill &&
          !it.isExample &&
          !it.hasMultimodals &&
          (it.role === 'user' || it.role === 'system')
      );

    // 1A) 이미 staticAnchorLedger에 앵커링된 대형/구조적 post 항목은 매 턴 즉시 중복 제거 (이중 전송 방지 · 유일한 post user는 Continue.로 보존!)
    if (ledgerByHash.size > 0) {
      for (let i = 0; i < struct.items.length; i++) {
        const it = struct.items[i];
        if (!isEligibleStaticAnchorItem(it)) continue;
        const body = it.contentStr.trim();
        if (!body) continue;
        const h = fullHashWithLen(body);
        if (ledgerByHash.has(h)) {
          matchedHashes.add(h);
          matchedSlotKeys.add(ledgerByHash.get(h).key);
          if (isOnlyPostUserAfterAssistantWall(i)) {
            it.msg.content = 'Continue.';
            it.contentStr = 'Continue.';
          } else {
            propagateCachePointBackward(struct, it);
            it.removed = true;
          }
          dedupedCount++;
          continue;
        }
        if (it.role === 'user' && body.length >= 400) {
          const lines = body.replace(/\r\n?/g, '\n').split('\n');
          const firstLine = (lines[0] || '').trim();
          const restBody = lines.slice(1).join('\n').trim();
          const restHash = restBody.length >= 400 ? fullHashWithLen(restBody) : '';
          if (
            firstLine.length > 0 &&
            firstLine.length <= 80 &&
            !/^(?:#{1,4}\s|\[|<)/.test(firstLine) &&
            restHash &&
            ledgerByHash.has(restHash)
          ) {
            matchedHashes.add(restHash);
            matchedSlotKeys.add(ledgerByHash.get(restHash).key);
            it.msg.content = firstLine;
            it.contentStr = firstLine;
            dedupedCount++;
          }
        }
      }
    }

    // 1B) dynamicTailItems의 기앵커링 해시 우선 제거(non-delta 전수) + anchorEligible 슬롯 변동 감지 (LTM/작가의노트/변동지시 2중 차단)
    const anchorGuardCtx = { customRules, chatNote: struct.chatNote, charName, userName };
    const keptTailItems = [];
    const eligiblePool = [];
    for (const item of dynamicTailItems) {
      if (
        item &&
        item.kind !== 'lore_delta' &&
        item.kind !== 'system_delta' &&
        item.kind !== 'memory_delta' &&
        typeof item.text === 'string' &&
        item.text.trim() &&
        ledgerByHash.size > 0
      ) {
        const dupHash = fullHashWithLen(item.text.trim());
        if (ledgerByHash.has(dupHash)) {
          matchedHashes.add(dupHash);
          matchedSlotKeys.add(ledgerByHash.get(dupHash).key);
          dedupedCount++;
          continue;
        }
      }
      if (
        !item ||
        !item.anchorEligible ||
        typeof item.text !== 'string' ||
        !item.text.trim() ||
        !isAnchorableStaticBlock(item.text, anchorGuardCtx)
      ) {
        keptTailItems.push(item);
        continue;
      }
      const body = item.text.trim();
      const hash = fullHashWithLen(body);
      const slotKey = makeStableSlotKey(item.anchorSource || item.kind, body);

      if (ledgerByHash.has(hash)) {
        matchedHashes.add(hash);
        matchedSlotKeys.add(ledgerByHash.get(hash).key);
        dedupedCount++;
        continue;
      }
      if (volatileSet.has(slotKey)) {
        matchedSlotKeys.add(slotKey);
        keptTailItems.push(item);
        continue;
      }
      if (ledgerByKey.has(slotKey)) {
        matchedSlotKeys.add(slotKey);
        // 앞단 앵커에 등록된 슬롯과 동일 헤더인데 본문이 달라짐 -> 앞단 캐시는 불변 유지, 최신 값만 꼬리로 갱신 전달!
        recordSlotMutation(slotKey);
        keptTailItems.push({
          ...item,
          anchorEligible: false,
          label: item.label && !item.label.includes('(갱신)') ? `${item.label} (갱신)` : item.label || '규칙 갱신',
        });
        continue;
      }
      eligiblePool.push({
        item,
        body,
        hash,
        slotKey,
        estTokens: estimateTokens(body),
      });
    }

    // 2) 현재 예상 꼬리 총량(post 잔여 + dynamicTail) 계산
    const computePostFixedTokens = () =>
      struct.items.reduce(
        (acc, it) => (it.removed || it.region !== 'post' ? acc : acc + estimateTokens(it.contentStr)),
        0
      );

    const previewTail = formatDynamicTailMessage([...keptTailItems, ...eligiblePool.map((e) => e.item)]);
    let postFixedTokens = computePostFixedTokens();
    let tailTokens = previewTail ? estimateTokens(previewTail.content) : 0;
    let projectedTrailingTokens = postFixedTokens + tailTokens;

    // 3) 데드존 예산(1,400 est tok) 초과 시 post 구간에 남아 있는 정적 카드(대형 >= 300 tok, 또는 구조적 정적 카드 3건+/500+ tok 묶음) 추가 추출
    if (projectedTrailingTokens > GEMINI4_TAIL_SAFE_BUDGET_TOKENS) {
      const isStructuredPostCard = (txt) =>
        isLikelyStaticCardBlock(txt) ||
        /^(?:#{1,4}\s+\S|\[[^\]\r\n]{2,60}\]|<[a-zA-Z_][a-zA-Z0-9_-]{1,32}(?:\s|>))/.test(txt);

      let medStructuredCount = 0;
      let medStructuredTokens = 0;
      for (let i = 0; i < struct.items.length; i++) {
        const it = struct.items[i];
        if (!isEligibleStaticAnchorItem(it)) continue;
        const body = it.contentStr.trim();
        if (!body) continue;
        const estTok = estimateTokens(body);
        if (estTok >= 100 && estTok < 300 && isStructuredPostCard(body) && isAnchorableStaticBlock(body, anchorGuardCtx)) {
          medStructuredCount++;
          medStructuredTokens += estTok;
        }
      }
      const allowMediumStructuredPost = medStructuredCount >= 3 || medStructuredTokens >= 500;

      for (let i = 0; i < struct.items.length; i++) {
        const it = struct.items[i];
        if (!isEligibleStaticAnchorItem(it)) continue;
        const body = it.contentStr.trim();
        if (!body) continue;
        const estTok = estimateTokens(body);
        const eligibleSize = estTok >= 300 || (allowMediumStructuredPost && estTok >= 100 && isStructuredPostCard(body));
        if (!eligibleSize) continue;
        if (!isAnchorableStaticBlock(body, anchorGuardCtx)) {
          continue;
        }

        const onlyPostUser = isOnlyPostUserAfterAssistantWall(i);
        const anchorSrc = it.role === 'system' ? '2d_post_large_sys' : '2d_post_large_user';

        if (onlyPostUser) {
          // post assistant 벽 뒤 유일한 role:'user' 블록 -> 마지막이 assistant로 끝나지 않도록 짧은 트리거 줄 또는 'Continue.' 유지
          const lines = body.replace(/\r\n?/g, '\n').split('\n');
          const firstLine = (lines[0] || '').trim();
          const restBody = lines.slice(1).join('\n').trim();
          const hasShortTriggerLead =
            firstLine.length > 0 &&
            firstLine.length <= 80 &&
            !/^(?:#{1,4}\s|\[|<)/.test(firstLine) &&
            restBody.length >= 400 &&
            estimateTokens(restBody) >= 250;
          const promoteText = hasShortTriggerLead ? restBody : body;
          const keepTrigger = hasShortTriggerLead ? firstLine : 'Continue.';
          const pHash = fullHashWithLen(promoteText);
          const pSlotKey = makeStableSlotKey(anchorSrc, promoteText);
          if (ledgerByHash.has(pHash)) {
            matchedHashes.add(pHash);
            matchedSlotKeys.add(ledgerByHash.get(pHash).key);
            it.msg.content = keepTrigger;
            it.contentStr = keepTrigger;
            dedupedCount++;
            continue;
          }
          if (volatileSet.has(pSlotKey)) {
            matchedSlotKeys.add(pSlotKey);
            continue;
          }
          if (ledgerByKey.has(pSlotKey)) {
            matchedSlotKeys.add(pSlotKey);
            recordSlotMutation(pSlotKey);
            continue;
          }
          eligiblePool.push({
            item: {
              kind: 'post_note',
              label: extractHeaderHint(promoteText) || '후위 대형 정적 규칙',
              text: promoteText,
              anchorEligible: true,
              anchorSource: anchorSrc,
            },
            body: promoteText,
            hash: pHash,
            slotKey: pSlotKey,
            estTokens: estimateTokens(promoteText),
          });
          it.msg.content = keepTrigger;
          it.contentStr = keepTrigger;
          postLargeExtractedCount++;
        } else {
          const hash = fullHashWithLen(body);
          const slotKey = makeStableSlotKey(anchorSrc, body);
          if (ledgerByHash.has(hash)) {
            matchedHashes.add(hash);
            matchedSlotKeys.add(ledgerByHash.get(hash).key);
            propagateCachePointBackward(struct, it);
            it.removed = true;
            dedupedCount++;
            continue;
          }
          if (volatileSet.has(slotKey)) {
            matchedSlotKeys.add(slotKey);
            continue;
          }
          if (ledgerByKey.has(slotKey)) {
            matchedSlotKeys.add(slotKey);
            recordSlotMutation(slotKey);
            continue;
          }
          eligiblePool.push({
            item: {
              kind: 'post_note',
              label: extractHeaderHint(body) || '후위 대형 정적 규칙',
              text: body,
              anchorEligible: true,
              anchorSource: anchorSrc,
            },
            body,
            hash,
            slotKey,
            estTokens: estTok,
          });
          propagateCachePointBackward(struct, it);
          it.removed = true;
          postLargeExtractedCount++;
        }
      }
      if (postLargeExtractedCount > 0) {
        postFixedTokens = computePostFixedTokens();
        const nextPrev = formatDynamicTailMessage([...keptTailItems, ...eligiblePool.map((e) => e.item)]);
        tailTokens = nextPrev ? estimateTokens(nextPrev.content) : 0;
        projectedTrailingTokens = postFixedTokens + tailTokens;
      }
    }

    // 3.5) 삭제·비활성화된 유령 pre 앵커 자동 퇴출 (2개 이상의 새 턴 연속 입력에 원본 해시·슬롯 모두 미등장 시 제거)
    if (isNewDistinctTurn && state.staticAnchorLedger.length > 0) {
      const survived = [];
      for (const e of state.staticAnchorLedger) {
        if (!e) continue;
        if (matchedHashes.has(e.hash) || matchedSlotKeys.has(e.key)) {
          e.missCount = 0;
          e.lastSeenTurnId = currentAnchorId;
          survived.push(e);
        } else {
          e.missCount = Math.min(99, (Number(e.missCount) || 0) + 1);
          if (e.placement === 'pre' && e.missCount >= 2) {
            ledgerByHash.delete(e.hash);
            if (ledgerByKey.get(e.key) === e) ledgerByKey.delete(e.key);
            continue;
          }
          survived.push(e);
        }
      }
      state.staticAnchorLedger = survived;
    }

    // 4) 신규 정적 앵커 승격 트리거 판정
    const eligibleTokens = eligiblePool.reduce((acc, e) => acc + e.estTokens, 0);
    // 2턴 연속 불변 확인된 대형 단일 정적 카드 체크
    const confirmedRepeatLarge = new Set();
    for (const cand of eligiblePool) {
      const prevCand = state.staticTailCandidates[cand.hash];
      if (prevCand) {
        const nextSeen = isNewDistinctTurn && prevCand.lastTurnId !== currentAnchorId
          ? Math.min(99, (prevCand.seenCount || 1) + 1)
          : prevCand.seenCount || 1;
        state.staticTailCandidates[cand.hash] = { seenCount: nextSeen, lastTurnId: currentAnchorId };
        if (nextSeen >= 2 && cand.estTokens >= 450 && projectedTrailingTokens >= 900) {
          confirmedRepeatLarge.add(cand.hash);
        }
      } else {
        state.staticTailCandidates[cand.hash] = { seenCount: 1, lastTurnId: currentAnchorId };
      }
    }
    // staticTailCandidates 상한(32개) 유지
    const candKeys = Object.keys(state.staticTailCandidates);
    if (candKeys.length > 32) {
      for (const oldK of candKeys.slice(0, candKeys.length - 32)) {
        delete state.staticTailCandidates[oldK];
      }
    }

    const triggerDeadzone = projectedTrailingTokens > GEMINI4_TAIL_SAFE_BUDGET_TOKENS && eligiblePool.length > 0;
    const triggerMultiStatic = eligiblePool.length >= 3 && eligibleTokens >= 500;
    const triggerLargeRepeat = confirmedRepeatLarge.size > 0;
    const shouldPromoteAll = triggerDeadzone || triggerMultiStatic;

    // 콜드 스타트(첫 관측 턴 또는 완전 리셋 직후 새 대화)는 pre 끝 고정 영역에 1회 고정 -> Turn 2부터 0손실 적중 + M4/되감기 영구 보존!
    // 이미 따뜻한 세션(hadPriorTurn && !looksFullReset)에서 뒤늦게 등장한 카드는 currentAnchorId 직전에 Append-Only 고정 -> 기존 캐시 100% 보존!
    const placement = !hadPriorTurn || looksFullReset ? 'pre' : 'turn';
    const promotedHashesNow = new Set();

    for (const cand of eligiblePool) {
      const promoteThis = shouldPromoteAll || (triggerLargeRepeat && confirmedRepeatLarge.has(cand.hash));
      if (promoteThis && state.staticAnchorLedger.length >= MAX_STATIC_ANCHORS) {
        const volIdx = state.staticAnchorLedger.findIndex(
          (e) => e && volatileSet.has(e.key) && !matchedHashes.has(e.hash)
        );
        if (volIdx >= 0) {
          const [evicted] = state.staticAnchorLedger.splice(volIdx, 1);
          if (evicted) {
            ledgerByHash.delete(evicted.hash);
            if (ledgerByKey.get(evicted.key) === evicted) ledgerByKey.delete(evicted.key);
          }
        }
      }
      if (promoteThis && state.staticAnchorLedger.length < MAX_STATIC_ANCHORS) {
        if (!ledgerByHash.has(cand.hash) && !promotedHashesNow.has(cand.hash)) {
          const entry = {
            key: cand.slotKey,
            label: safeSlice(redactSensitiveText(cand.item.label || extractHeaderHint(cand.body) || '정적 규칙'), 40),
            hash: cand.hash,
            text: cand.body,
            placement,
            anchorId: placement === 'turn' ? currentAnchorId : null,
            position: currentAnchorPos,
            source: safeSlice(String(cand.item.anchorSource || 'static'), 32),
            estTokens: cand.estTokens,
            missCount: 0,
            lastSeenTurnId: currentAnchorId,
          };
          state.staticAnchorLedger.push(entry);
          ledgerByHash.set(entry.hash, entry);
          ledgerByKey.set(entry.key, entry);
          promotedHashesNow.add(cand.hash);
          delete state.staticTailCandidates[cand.hash];
          promotedCount++;
        }
      } else {
        keptTailItems.push(cand.item);
      }
    }

    // dynamicTailItems 배열을 제자리 교체 (승격/중복제거된 정적 항목 제외!)
    dynamicTailItems.length = 0;
    for (const k of keptTailItems) dynamicTailItems.push(k);

    // 5) 재생 맵 구축 + 최종 꼬리 토큰량 측정
    const preEntries = [];
    const turnBeforeMap = new Map();
    const turnAfterMap = new Map();
    let replayedCount = 0;
    for (const entry of state.staticAnchorLedger) {
      if (entry.placement === 'pre') {
        preEntries.push(entry);
        replayedCount++;
      } else if (entry.anchorId && survivingIdSet.has(entry.anchorId)) {
        const targetMap = entry.position === 'after' ? turnAfterMap : turnBeforeMap;
        if (!targetMap.has(entry.anchorId)) targetMap.set(entry.anchorId, []);
        targetMap.get(entry.anchorId).push(entry);
        replayedCount++;
      }
    }

    const finalTailMsg = formatDynamicTailMessage(dynamicTailItems);
    const finalTailTokens = finalTailMsg ? estimateTokens(finalTailMsg.content) : 0;
    const finalPostFixedTokens = computePostFixedTokens();
    const trailingPostEstTokens = finalPostFixedTokens + finalTailTokens;

    return {
      promotedCount,
      replayedCount,
      dedupedCount,
      postLargeExtractedCount,
      trailingPostEstTokens,
      preEntries,
      turnBeforeMap,
      turnAfterMap,
    };
  }

  function applyCheckpoint1SystemPromotion(struct, state, config, modelCtx, opts) {
    const noop = (status, extra) => ({
      status,
      promotedCount: 0,
      promotedEstTokens: 0,
      needsUserLeadStub: false,
      rollbackReason: '',
      newlyRolledBack: false,
      newlyPromoted: false,
      ...(extra || {}),
    });

    if (!config?.modules?.promoteStaticToSystem) return noop('off');
    if (!modelCtx?.isGemini) return noop('skipped_non_gemini');

    if (state.systemPromotionState?.autoRolledBack) {
      return noop('auto_rolled_back', {
        rollbackReason: state.systemPromotionState.rollbackReason || '블록 변동 감지로 자동 롤백됨',
      });
    }

    const sys0 = struct.items[0];
    if (
      !sys0 ||
      sys0.removed ||
      sys0.region !== 'pre' ||
      sys0.role !== 'system' ||
      typeof sys0.msg.content !== 'string' ||
      sys0.hasMultimodals ||
      hasAc2PdfTransportMarker(sys0.contentStr)
    ) {
      return noop('skipped_no_sys0');
    }

    const customRules = Array.isArray(config.customLtmRules) ? config.customLtmRules : [];
    const survivingChats = struct.items.filter((it) => it.isChatMsg && !it.removed);
    const currentTurnId = survivingChats.length > 0 ? survivingChats[survivingChats.length - 1].anchorId : null;
    const candidates = [];

    // 상대 순서 보존: i = 1부터 연속 접두사(contiguous prefix)만 승격하고, 첫 비승격 생존 pre 블록에서 즉시 중단!
    for (let i = 1; i < struct.chatRegionStart; i++) {
      const it = struct.items[i];
      if (!it || it.removed) continue;
      if (
        it.region !== 'pre' ||
        it.isChatMsg ||
        it.isNewChat ||
        it.isGreeting ||
        it.isExample ||
        it.isSupaMemory ||
        it.hasMultimodals ||
        it.ltmManaged ||
        typeof it.msg.content !== 'string'
      ) {
        break;
      }
      if (it.role !== 'user' && it.role !== 'system') break;
      const body = it.contentStr.trim();
      if (!body) continue;
      if (it.role === 'user') {
        if (!isQualifyingStaticPreUserItem(struct, i, customRules)) break;
        if (extractInlineLtmSpans(body, { customRules }).length > 0) break;
      } else {
        const estTokSys = estimateTokens(body);
        if (estTokSys < STATIC_PROMOTE_TO_SYS_MIN_TOKENS && body.length < 6000) break;
        if (hasAc2PdfTransportMarker(body)) break;
        if (isStandaloneLtmMessage(it.msg, customRules)) break;
        if (extractInlineLtmSpans(body, { customRules }).length > 0) break;
      }
      const estTok = estimateTokens(body);

      candidates.push({ it, body, estTok, hash: fullHashWithLen(body) });
    }

    const prevPromo = state.systemPromotionState;
    const isNewTurn = Boolean(currentTurnId && prevPromo?.lastTurnId && currentTurnId !== prevPromo.lastTurnId);
    const stabilizedPreOrigIndices =
      opts?.stabilizedPreOrigIndices instanceof Set ? opts.stabilizedPreOrigIndices : null;
    const prevOrigIndices = Array.isArray(prevPromo?.promotedOrigIndices) ? prevPromo.promotedOrigIndices : [];
    const prevResyncCount = Number(prevPromo?.stabilizeResyncCount) || 0;

    if (candidates.length === 0) {
      const emptySig = '__empty__';
      const prevHasSig = Boolean(
        prevPromo &&
          (prevPromo.promotedSig || (Array.isArray(prevPromo.promotedHashes) && prevPromo.promotedHashes.length > 0))
      );
      if (prevHasSig && isNewTurn) {
        let mutCount = prevPromo.mutCount || 0;
        let stableStreak = prevPromo.stableStreak || 0;
        let nextResyncCount = prevResyncCount;
        const targetStabilized = Boolean(
          stabilizedPreOrigIndices &&
            stabilizedPreOrigIndices.size > 0 &&
            prevOrigIndices.some((idx) => stabilizedPreOrigIndices.has(idx))
        );
        if (prevPromo.promotedSig !== emptySig) {
          if (targetStabilized && prevResyncCount < 2) {
            nextResyncCount = prevResyncCount + 1;
            stableStreak = 0;
          } else {
            mutCount = Math.min(50, mutCount + 1);
            stableStreak = 0;
            if (mutCount >= 2) {
              const reason = '승격 대상 대형 블록이 2턴 이상 변동(소실/재출현 진동 포함)되어 원본 위치로 자동 롤백됨';
              state.systemPromotionState = {
                promotedHashes: [],
                promotedOrigIndices: [],
                promotedSig: emptySig,
                lastTurnId: currentTurnId,
                mutCount,
                stableStreak: 0,
                stabilizeResyncCount: nextResyncCount,
                autoRolledBack: true,
                rollbackReason: reason,
              };
              return noop('auto_rolled_back', { rollbackReason: reason, newlyRolledBack: true });
            }
          }
        }
        state.systemPromotionState = {
          promotedHashes: [],
          promotedOrigIndices: [],
          promotedSig: emptySig,
          lastTurnId: currentTurnId,
          mutCount,
          stableStreak,
          stabilizeResyncCount: nextResyncCount,
          autoRolledBack: false,
          rollbackReason: '',
        };
      }
      return noop('no_large_block');
    }

    const currHashes = candidates.map((c) => c.hash);
    const currOrigIndices = candidates.map((c) => c.it.origIdx);
    let mutCount = prevPromo?.mutCount || 0;
    let stableStreak = prevPromo?.stableStreak || 0;
    let nextResyncCount = prevResyncCount;
    const currFullSig = fullHashWithLen(currHashes.join('|'));
    const hasPrevFullSig = Boolean(prevPromo?.promotedSig);
    const prevHashSig = hasPrevFullSig
      ? prevPromo.promotedSig
      : Array.isArray(prevPromo?.promotedHashes)
        ? prevPromo.promotedHashes.join('|')
        : '';
    const cmpCurrSig = hasPrevFullSig ? currFullSig : currHashes.slice(0, 8).join('|');
    const targetStabilized = Boolean(
      stabilizedPreOrigIndices &&
        stabilizedPreOrigIndices.size > 0 &&
        (currOrigIndices.some((idx) => stabilizedPreOrigIndices.has(idx)) ||
          prevOrigIndices.some((idx) => stabilizedPreOrigIndices.has(idx)))
    );

    if (prevPromo && prevHashSig && isNewTurn) {
      if (prevHashSig !== cmpCurrSig) {
        if (targetStabilized && prevResyncCount < 2) {
          nextResyncCount = prevResyncCount + 1;
          stableStreak = 0;
        } else {
          mutCount = Math.min(50, mutCount + 1);
          stableStreak = 0;
          if (mutCount >= 2) {
            const reason = '승격 대상 대형 블록이 2턴 이상 변동되어 원본 위치로 자동 롤백됨';
            state.systemPromotionState = {
              promotedHashes: currHashes.slice(0, 8),
              promotedOrigIndices: currOrigIndices.slice(0, 8),
              promotedSig: currFullSig,
              lastTurnId: currentTurnId,
              mutCount,
              stableStreak: 0,
              stabilizeResyncCount: nextResyncCount,
              autoRolledBack: true,
              rollbackReason: reason,
            };
            return noop('auto_rolled_back', { rollbackReason: reason, newlyRolledBack: true });
          }
        }
      } else {
        stableStreak = Math.min(50, stableStreak + 1);
        nextResyncCount = 0;
        if (stableStreak >= 3) {
          mutCount = 0;
        }
      }
    }

    const newlyPromoted = Boolean(!prevPromo?.promotedSig || prevPromo.promotedSig !== currFullSig || prevPromo.autoRolledBack);

    state.systemPromotionState = {
      promotedHashes: currHashes.slice(0, 8),
      promotedOrigIndices: currOrigIndices.slice(0, 8),
      promotedSig: currFullSig,
      lastTurnId: currentTurnId || prevPromo?.lastTurnId || null,
      mutCount,
      stableStreak,
      stabilizeResyncCount: nextResyncCount,
      autoRolledBack: false,
      rollbackReason: '',
    };

    const promotedBodies = [];
    let promotedEstTokens = 0;
    for (const c of candidates) {
      promotedBodies.push(c.body);
      promotedEstTokens += c.estTok;
      propagateCachePointBackward(struct, c.it);
      c.it.removed = true;
    }

    const joined = `${sys0.msg.content.replace(/(?:\r\n|\r|\n)+$/, '')}\n\n${promotedBodies.join('\n\n')}`;
    sys0.msg.content = joined;
    sys0.contentStr = joined;

    // 승격 후 첫 생존 non-system 메시지가 assistant이면 Gemini contents[0] role:'model' 방지를 위한 user 스텁 필요 여부 판정
    let firstNonSys = null;
    for (const it of struct.items) {
      if (it.removed || it.isTrailingPrefill) continue;
      if (it.role === 'system') continue;
      firstNonSys = it;
      break;
    }
    const hasPreStaticAnchor = Boolean(opts?.hasPreStaticAnchor);
    const needsUserLeadStub = Boolean(!hasPreStaticAnchor && firstNonSys && firstNonSys.role === 'assistant');

    return {
      status: 'promoted',
      promotedCount: candidates.length,
      promotedEstTokens,
      needsUserLeadStub,
      rollbackReason: '',
      newlyRolledBack: false,
      newlyPromoted,
    };
  }

  function formatLoreAnchorMessage(entries, anchorId, position) {
    const blocks = [];
    for (const e of entries) {
      const tag = e.updatedFrom ? `[Updated Lorebook: ${e.label}]` : `[Lorebook: ${e.label}]`;
      blocks.push(`${tag}\n${e.text}`);
    }
    return {
      role: 'user',
      memo: `${ANCHAN_ASSIST_MEMO_PREFIX}lore_${position}:${anchorId}`,
      content:
        '[Lorebook Reference — world/character context anchored to this turn; not user dialogue]\n' +
        blocks.join('\n\n'),
    };
  }

  function formatDynamicTailMessage(tailItems) {
    if (!Array.isArray(tailItems) || tailItems.length === 0) return null;
    const order = { memory: 1, memory_delta: 1.5, depth: 2, lore_delta: 2.5, post_note: 3, system_delta: 4 };
    const sorted = tailItems
      .filter((x) => x && typeof x === 'object')
      .sort((a, b) => (order[a.kind] || 9) - (order[b.kind] || 9));
    const sections = [];

    for (const item of sorted) {
      if (item.kind === 'lore_delta' && Array.isArray(item.changes) && item.changes.length > 0) {
        const lines = formatLoreDeltaLines(item.label, item.changes);
        if (lines.length > 0) sections.push(lines.join('\n'));
      } else if (item.kind === 'system_delta' && Array.isArray(item.changes) && item.changes.length > 0) {
        const lines = [
          '[Updated System Values — these supersede earlier system prompt values for this turn]',
        ];
        for (const ch of item.changes) {
          if (ch.type === 'replace') {
            lines.push(`- Old: ${ch.oldText}  →  New: ${ch.newText}`);
          } else if (ch.type === 'add') {
            lines.push(`+ Added: ${ch.newText}`);
          } else if (ch.type === 'remove') {
            lines.push(`- Removed (no longer active): ${ch.oldText}`);
          }
        }
        sections.push(lines.join('\n'));
      } else if (typeof item.text === 'string' && item.text.trim()) {
        const hdr =
          item.kind === 'memory_delta'
            ? `[Memory Delta — newly recalled or updated memories for this turn; takes precedence over earlier summary entries if updated: ${item.label || 'Long-Term Memory'}]`
            : item.kind === 'memory'
              ? `[Memory Reference: ${item.label || 'Long-Term Memory'}]`
              : item.kind === 'depth'
                ? `[Scene Note: ${item.label || 'Depth Injection'}]`
                : `[Turn Instruction: ${item.label || 'Note'}]`;
        sections.push(`${hdr}\n${item.text.trim()}`);
      }
    }

    if (sections.length === 0) return null;
    return {
      role: 'user',
      memo: `${ANCHAN_ASSIST_MEMO_PREFIX}tail`,
      content:
        '[An-chan Context Reference — apply for this turn without echoing this metadata wrapper]\n\n' +
        sections.join('\n\n'),
    };
  }

  function classifyDynamicTailItemCategory(item) {
    if (!item || typeof item !== 'object') return '기타';
    const kind = String(item.kind || '');
    const lbl = typeof item.label === 'string' ? item.label.trim() : '';
    if (kind === 'memory_delta') return 'LTM 델타';
    if (kind === 'memory') return 'LTM 본문';
    if (kind === 'lore_delta') return '로어북 델타';
    if (kind === 'system_delta') return '시스템 델타';
    if (kind === 'post_note') {
      return /^작가의 노트(?:\s*\(Depth\))?$/.test(lbl) ? '작가의 노트' : '후위 지시';
    }
    if (kind === 'depth') {
      if (/^작가의 노트(?:\s*\(Depth\))?$/.test(lbl)) return '작가의 노트';
      if (
        item.fromAlwaysLore ||
        item.fromLorebook ||
        item.anchorSource === '2c_split_lore' ||
        /^(?:Depth 0 로어북|변동 로어북|초과 로어북|대형 Split-Chat 로어북)$/.test(lbl)
      ) {
        return '동적 로어북';
      }
      return 'Depth 주입';
    }
    return '기타';
  }

  function summarizeDynamicTailBreakdown(tailItems) {
    if (!Array.isArray(tailItems) || tailItems.length === 0) return '';
    const totals = new Map();
    for (const item of tailItems) {
      if (!item || typeof item !== 'object') continue;
      let tok = 0;
      if (item.kind === 'lore_delta' && Array.isArray(item.changes) && item.changes.length > 0) {
        const lines = formatLoreDeltaLines(item.label, item.changes);
        if (lines.length === 0) continue;
        tok = estimateTokens(lines.join('\n'));
      } else if (item.kind === 'system_delta' && Array.isArray(item.changes) && item.changes.length > 0) {
        const lines = [];
        for (const ch of item.changes) {
          if (ch.type === 'replace') lines.push(`- Old: ${ch.oldText}  →  New: ${ch.newText}`);
          else if (ch.type === 'add') lines.push(`+ Added: ${ch.newText}`);
          else if (ch.type === 'remove') lines.push(`- Removed (no longer active): ${ch.oldText}`);
        }
        if (lines.length === 0) continue;
        tok = estimateTokens(lines.join('\n'));
      } else if (typeof item.text === 'string' && item.text.trim()) {
        tok = estimateTokens(item.text.trim());
      } else {
        continue;
      }
      if (tok <= 0) tok = 1;
      const cat = classifyDynamicTailItemCategory(item);
      totals.set(cat, (totals.get(cat) || 0) + tok);
    }
    if (totals.size === 0) return '';
    const sorted = [...totals.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const top = sorted.slice(0, 4).map(([cat, tok]) => `${cat} ~${formatNumber(tok)}`);
    if (sorted.length > 4) {
      top.push(`외 ${sorted.length - 4}종`);
    }
    return top.join(' + ');
  }

  function stripAnchanTailAc2GuideSection(tailContent) {
    const raw = String(tailContent || '').replace(/\r\n?/g, '\n');
    const lines = raw.split('\n');
    const wrapperLineRe = /^\[An-chan Context Reference\s+—\s+apply\b/;
    const topSectionHeaderRe =
      /^(?:\[Memory Reference: |\[Memory Delta — |\[Scene Note: |\[Turn Instruction: |\[Updated System Values — |\[Lorebook Snapshot Delta: )/;
    const ac2GuideHeaderRe = /^\[Memory Reference:\s*Archive Center \(Guide\)\]\s*$/;

    let headerLine = '';
    const keptLines = [];
    let skippingGuide = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!headerLine && wrapperLineRe.test(line)) {
        headerLine = line;
        continue;
      }
      if (ac2GuideHeaderRe.test(line)) {
        skippingGuide = true;
        continue;
      }
      if (skippingGuide) {
        if (topSectionHeaderRe.test(line)) {
          skippingGuide = false;
          keptLines.push(line);
        }
        continue;
      }
      keptLines.push(line);
    }

    const bodyRest = keptLines
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return {
      headerLine:
        headerLine || '[An-chan Context Reference — apply for this turn without echoing this metadata wrapper]',
      bodyRest,
    };
  }

  function reconcileAlreadyAssistedAc2Guide(messages) {
    if (!Array.isArray(messages) || messages.length === 0) return null;
    const quickGuideRe = /\[Archive\s*Center:\s*narrative\s+guide\b/i;
    const out = [];
    const extractedGuides = [];
    const seenGuideTexts = new Set();

    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      if (!m || typeof m !== 'object') {
        out.push(m);
        continue;
      }
      const memo = typeof m.memo === 'string' ? m.memo : '';
      const hasMultimodals = Array.isArray(m.multimodals) && m.multimodals.length > 0;
      const isAnchanMsg = memo.startsWith(ANCHAN_ASSIST_MEMO_PREFIX);
      const isEligibleHostMsg =
        !isAnchanMsg &&
        !hasMultimodals &&
        typeof m.content === 'string' &&
        !m.removable &&
        memo !== 'NewChat' &&
        m.role !== 'assistant' &&
        quickGuideRe.test(m.content) &&
        !isCachePinnedStaticText(m.content) &&
        (m.role === 'system' ||
          memo === 'supaMemory' ||
          memo === 'hypaMemory' ||
          /^\[Archive\s*Center:\s*narrative\s+guide\b/i.test(m.content.trim()));

      if (!isEligibleHostMsg) {
        out.push(m);
        continue;
      }

      const guideSpans = extractInlineLtmSpans(m.content).filter((sp) => sp && sp.label === 'Archive Center (Guide)');
      if (guideSpans.length === 0) {
        out.push(m);
        continue;
      }

      for (const sp of guideSpans) {
        const gText = String(sp.text || '').trim();
        if (gText && !seenGuideTexts.has(gText)) {
          seenGuideTexts.add(gText);
          extractedGuides.push(gText);
        }
      }

      const cleaned = removeSpansPreservingSeam(m.content, guideSpans);
      if (!cleaned.trim()) {
        if (m.cachePoint && out.length > 0 && out[out.length - 1] && typeof out[out.length - 1] === 'object') {
          out[out.length - 1] = { ...out[out.length - 1], cachePoint: true };
        }
        continue;
      }
      out.push({ ...m, content: cleaned });
    }

    if (extractedGuides.length === 0) return null;

    const newGuideSections = extractedGuides.map((g) => `[Memory Reference: Archive Center (Guide)]\n${g}`);
    const tailMemo = `${ANCHAN_ASSIST_MEMO_PREFIX}tail`;
    const tailIdx = out.findIndex((m) => m && typeof m === 'object' && m.memo === tailMemo && typeof m.content === 'string');

    if (tailIdx >= 0) {
      const { headerLine, bodyRest } = stripAnchanTailAc2GuideSection(out[tailIdx].content);
      const mergedSections = [...newGuideSections];
      if (bodyRest) mergedSections.push(bodyRest);
      out[tailIdx] = {
        ...out[tailIdx],
        content: `${headerLine}\n\n${mergedSections.join('\n\n')}`,
      };
    } else {
      const tailMsg = formatDynamicTailMessage(
        extractedGuides.map((g) => ({ kind: 'memory', label: 'Archive Center (Guide)', text: g }))
      );
      if (tailMsg) {
        const lastMsg = out[out.length - 1];
        const isTrailingPrefill =
          Boolean(lastMsg) &&
          typeof lastMsg === 'object' &&
          lastMsg.role === 'assistant' &&
          !lastMsg.removable &&
          !(typeof lastMsg.memo === 'string' && lastMsg.memo.startsWith(ANCHAN_ASSIST_MEMO_PREFIX));
        if (isTrailingPrefill) {
          out.splice(out.length - 1, 0, tailMsg);
        } else {
          out.push(tailMsg);
        }
      }
    }

    return {
      modified: true,
      messages: out,
      syncedCount: extractedGuides.length,
    };
  }

  function buildAssistEmitFingerprint(messages, opts) {
    const msgs = Array.isArray(messages) ? messages : [];
    const customRules = Array.isArray(opts?.customRules) ? opts.customRules : [];
    let outChars = 0;
    let systemChars = 0;
    let sys0Chars = 0;
    let leadingSystemChars = 0;
    let leadingSystemCount = 0;
    let inLeadingSys = true;
    let hasLeadingSys0 = false;
    let hadAnchanTail = false;
    let tailIdx = -1;
    let tailLen = 0;
    let charsAfterTail = 0;
    let postTailSystemCount = 0;
    let unrelocatedLtmCount = 0;

    for (let idx = 0; idx < msgs.length; idx++) {
      const m = msgs[idx];
      if (!m || typeof m !== 'object') continue;
      const text = typeof m.content === 'string' ? m.content : flattenContentValue(m.content).text;
      const role = String(m.role || 'user');
      outChars += text.length;
      if (inLeadingSys) {
        if (role === 'system') {
          leadingSystemChars += text.length + (leadingSystemCount > 0 ? 2 : 0);
          leadingSystemCount++;
        } else {
          inLeadingSys = false;
        }
      }
      if (role === 'system') {
        systemChars += text.length;
        if (idx === 0) {
          hasLeadingSys0 = true;
          sys0Chars = text.length;
        }
      }
      const isTail = m.memo === `${ANCHAN_ASSIST_MEMO_PREFIX}tail`;
      if (isTail) {
        hadAnchanTail = true;
        tailIdx = idx;
        tailLen = text.replace(/\r\n?/g, '\n').trim().length;
        continue;
      }
      if (hadAnchanTail) {
        charsAfterTail += text.replace(/\r\n?/g, '\n').trim().length;
        if (role === 'system' && text.trim().length >= 24) {
          postTailSystemCount++;
        }
      }
      if (!isCachePinnedStaticText(text)) {
        const spans = extractInlineLtmSpans(text, { customRules });
        if (spans.length > 0) {
          unrelocatedLtmCount += spans.length;
        } else if (m.memo === 'supaMemory' || m.memo === 'hypaMemory') {
          unrelocatedLtmCount += 1;
        }
      }
    }

    return {
      ts: Number.isFinite(opts?.ts) ? opts.ts : Date.now(),
      chatKey: String(opts?.chatKey || 'default'),
      outSegments: msgs.length,
      outChars,
      systemChars,
      sys0Chars,
      leadingSystemChars,
      hasLeadingSys0,
      hadAnchanTail,
      tailIsLast: hadAnchanTail && tailIdx === msgs.length - 1,
      tailLen,
      charsAfterTail,
      postTailSystemCount,
      unrelocatedLtmCount,
    };
  }

  function detectPostAssistOrderDrift(emitSnap, fetchEntry, customRules) {
    const clean = { drifted: false, reason: '', detail: '', detectedLabel: '' };
    if (!emitSnap || !fetchEntry || fetchEntry.isError || !fetchEntry.isLikelyMain) return clean;
    if (emitSnap.chatKey && fetchEntry.chatKey && emitSnap.chatKey !== 'default' && emitSnap.chatKey !== fetchEntry.chatKey) {
      return clean;
    }
    if (typeof fetchEntry.ts === 'number' && typeof emitSnap.ts === 'number') {
      if (fetchEntry.ts < emitSnap.ts - 5000 || fetchEntry.ts > emitSnap.ts + 90000) {
        return clean;
      }
    }
    const segs = Array.isArray(fetchEntry.segments)
      ? fetchEntry.segments
      : Array.isArray(fetchEntry._mainLaneSig?.segments)
      ? fetchEntry._mainLaneSig.segments
      : [];
    if (segs.length === 0) return clean;

    let httpSystemChars = 0;
    let httpTotalChars = 0;
    let anchanTailIdx = -1;
    let anchanTailMarkerStart = -1;
    let httpNonTailLtmCount = 0;
    let postTailSysSeen = 0;
    let firstDetectedLabel = '';
    let postTailInjectedLabel = '';
    const tailMarkerRe = /(?:^|\n|system\s*:\s*)(\[An-chan Context Reference\s+—\s+apply\b[^\r\n]*\]\r?\n)/;

    if (emitSnap.hadAnchanTail) {
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        if (!s || typeof s.text !== 'string') continue;
        const tm = tailMarkerRe.exec(s.text);
        if (tm) {
          anchanTailIdx = i;
          anchanTailMarkerStart = tm.index + (tm[0].length - tm[1].length);
        }
      }
    }

    const expectedAfterTail =
      Number.isFinite(emitSnap.charsAfterTail) && emitSnap.charsAfterTail > 0 ? emitSnap.charsAfterTail : 0;
    const expectedPostTailSys =
      Number.isInteger(emitSnap.postTailSystemCount) && emitSnap.postTailSystemCount > 0
        ? emitSnap.postTailSystemCount
        : 0;

    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (!s || typeof s.text !== 'string') continue;
      httpTotalChars += s.text.length;
      if (s.role === 'system') {
        httpSystemChars += s.text.length;
      }
      // Gemini google.ts는 연속된 user/system 메시지를 마지막 user 세그먼트 하나에 병합하므로
      // anchanTailIdx 세그먼트를 통째로 스킵하지 않고 꼬리 앞(User_N/system:)·뒤(후행 주입)로 분할 검사!
      if (i === anchanTailIdx && anchanTailMarkerStart >= 0) {
        const beforeTail = s.text.slice(0, anchanTailMarkerStart).trim();
        if (beforeTail && !isCachePinnedStaticText(beforeTail)) {
          const beforeSpans = extractInlineLtmSpans(beforeTail, { customRules });
          if (beforeSpans.length > 0) {
            httpNonTailLtmCount += beforeSpans.length;
            if (!firstDetectedLabel) firstDetectedLabel = beforeSpans[0].label || 'LTM';
          }
        }
        const afterMarker = s.text.slice(anchanTailMarkerStart).replace(/\r\n?/g, '\n');
        const expectedTailLen = Number.isInteger(emitSnap.tailLen) && emitSnap.tailLen > 0 ? emitSnap.tailLen : 0;
        if (expectedTailLen > 0 && afterMarker.trim().length > expectedTailLen + 12) {
          const trailingAfterTail = afterMarker.slice(expectedTailLen).trim();
          if (trailingAfterTail && !isCachePinnedStaticText(trailingAfterTail)) {
            const postSpans = extractInlineLtmSpans(trailingAfterTail, { customRules });
            if (postSpans.length > 0) {
              httpNonTailLtmCount += postSpans.length;
              if (!firstDetectedLabel) firstDetectedLabel = postSpans[0].label || 'LTM';
              if (httpNonTailLtmCount > emitSnap.unrelocatedLtmCount && !postTailInjectedLabel) {
                postTailInjectedLabel = postSpans[0].label || 'LTM';
              }
            } else if (/^system\s*:/i.test(trailingAfterTail)) {
              postTailSysSeen++;
              if (postTailSysSeen > expectedPostTailSys && trailingAfterTail.length > expectedAfterTail + 12 && !postTailInjectedLabel) {
                postTailInjectedLabel = 'System 블록';
              }
            } else if (trailingAfterTail.length >= Math.max(24, expectedAfterTail + 24)) {
              if (!postTailInjectedLabel) postTailInjectedLabel = '후행 주입 블록';
            }
          }
        }
        continue;
      }

      if (!isCachePinnedStaticText(s.text)) {
        const spans = extractInlineLtmSpans(s.text, { customRules });
        if (spans.length > 0) {
          httpNonTailLtmCount += spans.length;
          if (!firstDetectedLabel) firstDetectedLabel = spans[0].label || 'LTM';
          if (anchanTailIdx >= 0 && i > anchanTailIdx && httpNonTailLtmCount > emitSnap.unrelocatedLtmCount && !postTailInjectedLabel) {
            postTailInjectedLabel = spans[0].label || 'LTM';
          }
        } else if (anchanTailIdx >= 0 && i > anchanTailIdx && s.role === 'system' && s.text.trim().length >= 24) {
          postTailSysSeen++;
          if (postTailSysSeen > expectedPostTailSys && !postTailInjectedLabel) {
            postTailInjectedLabel = 'System 블록';
          }
        }
      }
    }

    // Gemini는 formated[0]만 systemInstruction으로 분리하므로 명시적 Gemini 포맷일 때만 sys0Chars 기준 비교!
    const isGeminiLike = fetchEntry.format === 'gemini' || fetchEntry.format === 'gemini_interactions';
    const baseSysChars =
      isGeminiLike && emitSnap.hasLeadingSys0 && Number.isFinite(emitSnap.sys0Chars)
        ? emitSnap.sys0Chars
        : emitSnap.systemChars;

    if (emitSnap.hadAnchanTail && anchanTailIdx >= 0 && postTailInjectedLabel) {
      return {
        drifted: true,
        reason: 'post_tail_injection',
        detectedLabel: postTailInjectedLabel,
        detail: `안쨩 꼬리 뒤에 다른 플러그인(${postTailInjectedLabel})이 후행 주입됨`,
      };
    }

    if (httpNonTailLtmCount > emitSnap.unrelocatedLtmCount && httpSystemChars >= baseSysChars + 40) {
      return {
        drifted: true,
        reason: 'system_ltm_after_anchan',
        detectedLabel: firstDetectedLabel || 'LTM',
        detail: `안쨩 실행 후 다른 LTM 플러그인(${firstDetectedLabel || 'LTM'})이 system 앞부분에 +${httpSystemChars - baseSysChars}자 추가`,
      };
    }

    if (httpNonTailLtmCount > emitSnap.unrelocatedLtmCount && httpTotalChars >= emitSnap.outChars + 20) {
      return {
        drifted: true,
        reason: 'ltm_injected_after_anchan',
        detectedLabel: firstDetectedLabel || 'LTM',
        detail: `안쨩 실행 후 다른 LTM 플러그인(${firstDetectedLabel || 'LTM'})이 +${httpTotalChars - emitSnap.outChars}자 후행 주입`,
      };
    }

    const matchesMergedLeadingSys =
      isGeminiLike &&
      Number.isFinite(emitSnap.leadingSystemChars) &&
      emitSnap.leadingSystemChars > emitSnap.sys0Chars &&
      Math.abs(httpSystemChars - emitSnap.leadingSystemChars) <= 48;
    const matchesMergedAllSys =
      isGeminiLike &&
      Number.isFinite(emitSnap.systemChars) &&
      emitSnap.systemChars > emitSnap.sys0Chars &&
      Math.abs(httpSystemChars - emitSnap.systemChars) <= 48;

    if (httpSystemChars >= baseSysChars + 320 && !matchesMergedLeadingSys && !matchesMergedAllSys) {
      return {
        drifted: true,
        reason: 'system_grew_after_anchan',
        detectedLabel: firstDetectedLabel || '미등록 플러그인',
        detail: `안쨩 실행 후 미등록 플러그인(또는 request 트리거)이 system에 +${httpSystemChars - baseSysChars}자 후행 주입`,
      };
    }

    return clean;
  }

  function applyImplicitCacheAssist(messages, ctx) {
    const nowMs = Number.isFinite(ctx?.nowMs) ? ctx.nowMs : Date.now();
    const chatKey = String(ctx?.chatKey || 'default');
    const safeOrigState = cloneChatAssistState(ctx?.chatState);
    const baseTelemetry = {
      ts: nowMs,
      chatKey,
      status: 'passthrough',
      reason: '',
      label: '',
      model: ctx?.modelCtx?.model || '',
      format: ctx?.modelCtx?.format || 'unknown',
      modelDiag: {
        source: ctx?.modelCtx?.source || 'none',
        model: safeSlice(ctx?.modelCtx?.model || '', 40),
        format: ctx?.modelCtx?.format || 'unknown',
        confidence: ctx?.modelCtx?.confidence || 'unknown',
      },
      appliedModules: [],
      promotedLoreCount: 0,
      replayedLoreCount: 0,
      alwaysObservedCount: 0,
      alwaysStrippedCount: 0,
      alwaysDeltaFrozenCount: 0,
      alwaysRebaselinedCount: 0,
      cbsEvaluatedCount: ctx?.cbsEvalStats?.evaluatedMap ? ctx.cbsEvalStats.evaluatedMap.size : ctx?.evaluatedLoreMap instanceof Map ? ctx.evaluatedLoreMap.size : 0,
      cbsChunkCalls: Number(ctx?.cbsEvalStats?.chunkCalls) || 0,
      relocatedTailCount: 0,
      staticAnchorPromotedCount: 0,
      staticAnchorReplayedCount: 0,
      staticAnchorDedupedCount: 0,
      staticAnchorPlacement: '',
      trailingPostEstTokens: 0,
      tailBreakdown: '',
      systemPromotedCount: 0,
      systemPromotedTokens: 0,
      systemPromotionStatus: '',
      systemPromotionChanged: false,
      ltmSplitStatus: '',
      ltmSplitCachedCount: 0,
      ltmSplitDeltaCount: 0,
      autoDetectedLtmCount: 0,
      lastUserLtmRelocatedCount: 0,
      windowTrimmedCount: 0,
      windowChunkStepFired: false,
      windowSkippedLtmCut: false,
      windowPinnedId: safeOrigState.windowStartChatId,
      frozenDiffChars: 0,
      frozenDiffPct: 0,
      systemFreezeStatus: '',
      beforeEstTokens: 0,
      afterEstTokens: 0,
      error: '',
    };

    // 최상위 fail-safe try/catch: 어떤 예외에서도 원본 messages 100% 무변조 패스스루!
    try {
      const config = normalizeAssistConfig(ctx?.assistConfig);
      if (!Array.isArray(messages) || messages.length === 0) {
        return {
          messages,
          modified: false,
          nextChatState: safeOrigState,
          telemetry: { ...baseTelemetry, status: 'passthrough', reason: 'empty_messages', label: '빈 메시지' },
        };
      }

      const beforeEstTokens = messages.reduce(
        (acc, m) => acc + estimateTokens(typeof m?.content === 'string' ? m.content : flattenContentValue(m?.content).text),
        0
      );
      baseTelemetry.beforeEstTokens = beforeEstTokens;
      baseTelemetry.afterEstTokens = beforeEstTokens;

      // 1) 활성화 / 방별 오버라이드 / 모델 스코프 판정
      const elig = evaluateAssistEligibility(config, chatKey, ctx?.modelCtx);
      if (!elig.active) {
        return {
          messages,
          modified: false,
          nextChatState: safeOrigState,
          telemetry: { ...baseTelemetry, status: 'skipped', reason: elig.reason, label: elig.label },
        };
      }

      // 2) 충돌 플러그인 · 비-model 요청 · Explicit Cache 자동 패스스루
      const conflict = detectAssistConflict(messages, {
        type: ctx?.type,
        hasActiveExplicitCache: Boolean(ctx?.modelCtx?.hasActiveExplicitCache),
        luchanLeaseActive: Boolean(ctx?.luchanLeaseActive),
      });
      if (conflict.passthrough) {
        if (conflict.reason === 'already_assisted' && config.modules.tailRelocation) {
          const ac2Sync = reconcileAlreadyAssistedAc2Guide(messages);
          if (ac2Sync && ac2Sync.modified) {
            const afterEstTokens = ac2Sync.messages.reduce(
              (acc, m) => acc + estimateTokens(typeof m?.content === 'string' ? m.content : flattenContentValue(m?.content).text),
              0
            );
            return {
              messages: ac2Sync.messages,
              modified: true,
              nextChatState: safeOrigState,
              telemetry: {
                ...baseTelemetry,
                afterEstTokens,
                status: 'applied',
                reason: 'already_assisted_ac2_guide_sync',
                label: `재진입 AC2 가이드 최신 교체 ${ac2Sync.syncedCount}건`,
                appliedModules: ['tailRelocation'],
                relocatedTailCount: ac2Sync.syncedCount,
              },
            };
          }
        }
        return {
          messages,
          modified: false,
          nextChatState: safeOrigState,
          telemetry: { ...baseTelemetry, status: 'passthrough', reason: conflict.reason, label: conflict.label },
        };
      }

      // 3) 프롬프트 구조 분석 (원본 객체 불변 clone)
      const nextState = cloneChatAssistState(safeOrigState);
      nextState.updatedAt = nowMs;
      const hadPriorTurn = Boolean(nextState.lastObservedTurnId);
      const prevObservedTurnId = nextState.lastObservedTurnId;
      const prevFirstChatIdBeforeWin = nextState.prevFirstChatId;
      const prevChatCountBeforeWin = nextState.prevChatCount || 0;
      const prevChatIdsBeforeWin = Array.isArray(nextState.prevChatIds) ? [...nextState.prevChatIds] : [];
      const struct = analyzePromptStructure(messages, ctx?.chatObj, { customRules: config.customLtmRules });
      const dynamicTailItems = [];
      const appliedModules = [];
      const charName = ctx?.charName || '';
      const userName = ctx?.userName || '';
      const evaluatedLoreMap =
        ctx?.evaluatedLoreMap instanceof Map
          ? ctx.evaluatedLoreMap
          : ctx?.cbsEvalStats?.evaluatedMap instanceof Map
            ? ctx.cbsEvalStats.evaluatedMap
            : null;
      const loreMatchers =
        (config.modules.lorebookAnchor || config.modules.tailRelocation) && Array.isArray(ctx?.lorebookEntries)
          ? buildLoreMatchersList(ctx.lorebookEntries, charName, userName, { evaluatedMap: evaluatedLoreMap })
          : [];
      const dupIds = collectDuplicateLoreIds(ctx?.lorebookEntries);
      const staticLoreMatchers =
        (config.modules.tailRelocation || config.modules.lorebookAnchor) && Array.isArray(ctx?.lorebookEntries)
          ? ctx.lorebookEntries
              .map((lb) => buildLoreMatcher(lb, charName, userName, { onlyAlwaysActive: true, evaluatedMap: evaluatedLoreMap, duplicateIdSet: dupIds }))
              .filter(Boolean)
          : [];

      // 4) Module 4: 청크 단위 슬라이딩 윈도우
      let winRes = { trimmedCount: 0, chunkStepFired: false, skippedLtmCut: false, pinnedId: nextState.windowStartChatId };
      if (config.modules.quantizedWindow) {
        winRes = applyQuantizedSlidingWindow(struct, nextState, config, ctx?.modelCtx);
        if (winRes.trimmedCount > 0 || winRes.chunkStepFired) {
          appliedModules.push('quantizedWindow');
        }
      }

      // Step 4 직후 단일 진실 원천으로 survivingChatIdSet + looksFullReset 산출 (Step 5 · Track C · Step 6.5 공유!)
      const survivingChatsAfterWin = struct.items.filter((it) => it.isChatMsg && !it.removed);
      const survivingChatIdSet = new Set(survivingChatsAfterWin.map((it) => it.anchorId));
      const looksFullReset =
        survivingChatsAfterWin.length <= 1 &&
        prevChatCountBeforeWin >= 4 &&
        Boolean(prevFirstChatIdBeforeWin) &&
        !survivingChatIdSet.has(prevFirstChatIdBeforeWin);

      // 5) Module 2: Depth 고정 주입 & 범용 장기기억 꼬리 재배치 / 스마트 분할 (2B-auto는 Step 6.2로 후행 이동!)
      let tailRes = {
        relocatedCount: 0,
        ltmSplitStatus: '',
        ltmSplitCachedCount: 0,
        ltmSplitDeltaCount: 0,
        ltmRebaselinedInPreSystem: false,
        autoDetectedLtmCount: 0,
        lastUserLtmRelocatedCount: 0,
        sys0HadExplicitLtm: false,
        stabilizedPreOrigIndices: new Set(),
      };
      if (config.modules.tailRelocation) {
        tailRes = applyTailRelocation(struct, nextState, dynamicTailItems, {
          charName,
          userName,
          loreMatchers,
          staticLoreMatchers,
          deferLoreToModule1: config.modules.lorebookAnchor,
          hadPriorTurn,
          prevObservedTurnId,
          prevChatIdsBeforeWin,
          survivingChatIdSet,
          looksFullReset,
          config,
          nowMs,
        });
        if (tailRes.relocatedCount > 0) {
          appliedModules.push('tailRelocation');
        }
      }

      // 6) Module 1: 턴-앵커 기반 Append-Only 동적 로어북 승격
      let loreRes = {
        promotedCount: 0,
        replayedCount: 0,
        strippedCount: 0,
        volatileTailCount: 0,
        replayBeforeMap: new Map(),
        replayAfterMap: new Map(),
        strippedPreOrigIndices: new Set(),
      };
      let alwaysLoreRes = {
        observedCount: 0,
        strippedCount: 0,
        deltaFrozenCount: 0,
        blankRestoredCount: 0,
        rebaselinedCount: 0,
        clearedCount: 0,
        m1StructuralAlwaysChanged: false,
        stabilizedOrigIndices: new Set(),
      };
      if (config.modules.lorebookAnchor) {
        loreRes = applyLorebookAnchorPromotion(
          struct,
          nextState,
          ctx?.lorebookEntries || null,
          charName,
          userName,
          loreMatchers,
          dynamicTailItems
        );
        // 6b) 상시 동적 CBS 로어북 3-상태 머신 (OBSERVED / TAIL_STRIPPED / DELTA_FROZEN)
        alwaysLoreRes = applyAlwaysDynamicLoreEngine(
          struct,
          nextState,
          ctx?.lorebookEntries || null,
          dynamicTailItems,
          {
            charName,
            userName,
            chatKey,
            nowMs,
            evaluatedMap: evaluatedLoreMap,
            ramAlwaysLoreCache: ctx?.ramAlwaysLoreCache || null,
            prevObservedTurnId,
            customRules: config.customLtmRules,
          }
        );
        if (
          loreRes.promotedCount > 0 ||
          loreRes.replayedCount > 0 ||
          loreRes.strippedCount > 0 ||
          loreRes.volatileTailCount > 0 ||
          alwaysLoreRes.strippedCount > 0 ||
          alwaysLoreRes.deltaFrozenCount > 0 ||
          alwaysLoreRes.blankRestoredCount > 0
        ) {
          appliedModules.push('lorebookAnchor');
        }
      }

      // 6.2) M2 2B-auto 미등록·커스텀 LTM 자동 감지 (M1 후행 실행 + alwaysActive 로어북 보호!)
      let autoRes = {
        relocatedCount: 0,
        autoDetectedLtmCount: 0,
        newlyConfirmedPreSuffix: false,
        stabilizedOrigIndices: new Set(),
      };
      if (config.modules.tailRelocation && config.autoDetectUnknownLtm !== false) {
        autoRes = applyAutoDetectUnknownLtm(struct, nextState, dynamicTailItems, {
          config,
          loreMatchers,
          staticLoreMatchers,
          sys0HadExplicitLtm: tailRes.sys0HadExplicitLtm,
          prevObservedTurnId,
        });
        if (autoRes.relocatedCount > 0 || autoRes.autoDetectedLtmCount > 0) {
          tailRes.relocatedCount += autoRes.relocatedCount;
          tailRes.autoDetectedLtmCount += autoRes.autoDetectedLtmCount;
          if (!appliedModules.includes('tailRelocation')) {
            appliedModules.push('tailRelocation');
          }
        }
      }

      // 6.5) M1/M2 통합 정적 앵커 승격 & Gemini 4 2,049 데드존 억제 거버너
      let staticRes = {
        promotedCount: 0,
        replayedCount: 0,
        dedupedCount: 0,
        postLargeExtractedCount: 0,
        trailingPostEstTokens: 0,
        preEntries: [],
        turnBeforeMap: new Map(),
        turnAfterMap: new Map(),
      };
      if (config.modules.tailRelocation) {
        const survivingNow = struct.items.filter((it) => it.isChatMsg && !it.removed);
        const curTurnNow = survivingNow.length > 0 ? survivingNow[survivingNow.length - 1].anchorId : null;
        const isNewDistinctForStatic = Boolean(curTurnNow && prevObservedTurnId && curTurnNow !== prevObservedTurnId);
        staticRes = applyStaticAnchorGovernance(struct, nextState, dynamicTailItems, {
          charName,
          userName,
          hadPriorTurn,
          isNewDistinctTurn: isNewDistinctForStatic,
          prevFirstChatId: prevFirstChatIdBeforeWin,
          prevChatCount: prevChatCountBeforeWin,
          survivingChatIdSet,
          looksFullReset,
          customRules: config.customLtmRules,
        });
        if (
          (staticRes.promotedCount > 0 ||
            staticRes.replayedCount > 0 ||
            staticRes.dedupedCount > 0 ||
            staticRes.postLargeExtractedCount > 0) &&
          !appliedModules.includes('tailRelocation')
        ) {
          appliedModules.push('tailRelocation');
        }
      }

      // Track C: pre 승격 BardWiki 기준선 메시지 준비 (Step 6.8 스텁 연동 및 Step 8 조립에 공유)
      const activePreBwSlots =
        config.modules.tailRelocation && config.ltmStrategy !== 'tail'
          ? Object.entries(nextState.ltmFrozenSlots || {})
              .filter(
                ([, sl]) =>
                  sl && sl.promotedToPre === true && typeof sl.baselineText === 'string' && sl.baselineText.trim()
              )
              .sort(([ka], [kb]) => {
                const pa = ka.startsWith('bw:required:') ? 0 : ka.startsWith('bw:narrative:') ? 1 : 2;
                const pb = kb.startsWith('bw:required:') ? 0 : kb.startsWith('bw:narrative:') ? 1 : 2;
                if (pa !== pb) return pa - pb;
                return ka.localeCompare(kb);
              })
              .map(([, sl]) => sl)
          : [];
      const preBardWikiMsg = formatPreBardWikiMessage(activePreBwSlots);
      if (preBardWikiMsg && !appliedModules.includes('tailRelocation')) {
        appliedModules.push('tailRelocation');
      }

      // 6.8) 체크포인트 #1 안전망 (선택 · 기본 OFF · Gemini 전용): 대형 pre 정적 블록 systemInstruction 승격
      let sysPromoRes = {
        status: 'off',
        promotedCount: 0,
        promotedEstTokens: 0,
        needsUserLeadStub: false,
        rollbackReason: '',
        newlyRolledBack: false,
        newlyPromoted: false,
      };
      if (config.modules.promoteStaticToSystem) {
        const stabilizedPreOrigIndices = new Set();
        if (tailRes.stabilizedPreOrigIndices instanceof Set) {
          for (const o of tailRes.stabilizedPreOrigIndices) stabilizedPreOrigIndices.add(o);
        }
        if (alwaysLoreRes.stabilizedOrigIndices instanceof Set) {
          for (const o of alwaysLoreRes.stabilizedOrigIndices) stabilizedPreOrigIndices.add(o);
        }
        if (autoRes.stabilizedOrigIndices instanceof Set) {
          for (const o of autoRes.stabilizedOrigIndices) stabilizedPreOrigIndices.add(o);
        }
        if (loreRes.strippedPreOrigIndices instanceof Set) {
          for (const o of loreRes.strippedPreOrigIndices) stabilizedPreOrigIndices.add(o);
        }
        sysPromoRes = applyCheckpoint1SystemPromotion(struct, nextState, config, ctx?.modelCtx, {
          hasPreStaticAnchor: staticRes.preEntries.length > 0 || Boolean(preBardWikiMsg),
          stabilizedPreOrigIndices,
        });
        if (sysPromoRes.status === 'promoted') {
          appliedModules.push('promoteStaticToSystem');
        }
      } else if (nextState.systemPromotionState) {
        nextState.systemPromotionState = null;
        nextState.frozenSystemBlocks = null;
      }

      // 7) Module 3: [실험적] 시스템 선두 미세변동 동결 + 꼬리 델타 패치
      // M2 스마트 분할 재기준선, M1 상시 로어북 구조 변경, 6.2 신규 접미사 확정, 또는 체크포인트 #1 신규 자동 롤백 시 M3 기준선 동기화!
      if (
        tailRes.ltmRebaselinedInPreSystem ||
        sysPromoRes.newlyRolledBack ||
        alwaysLoreRes.m1StructuralAlwaysChanged ||
        autoRes.newlyConfirmedPreSuffix
      ) {
        nextState.frozenSystemBlocks = null;
      }
      let sysRes = { status: '', frozenDiffChars: 0, frozenDiffPct: 0 };
      if (config.modules.systemFreeze) {
        sysRes = applySystemLeadingFreeze(struct, nextState, config, dynamicTailItems);
        if (
          sysRes.status === 'frozen_with_delta' ||
          sysRes.status === 'frozen_line_ending' ||
          sysRes.status === 'frozen_whitespace'
        ) {
          appliedModules.push('systemFreeze');
        }
      }

      // 8) 최종 메시지 배열 조립 (재배치·정적 앵커·BardWiki pre 앵커·로어북 앵커는 모두 role:'user'!)
      const out = [];
      let prefillMsg = null;
      let preAnchorEmitted = false;
      let preBardWikiEmitted = false;
      let userLeadStubEmitted = false;
      let seenNonSysInOut = false;
      const preStaticMsg =
        staticRes.preEntries.length > 0
          ? formatStaticAnchorMessage(staticRes.preEntries, `${ANCHAN_ASSIST_MEMO_PREFIX}static_anchor`)
          : null;

      for (const it of struct.items) {
        if (it.removed) continue;
        if (it.isTrailingPrefill) {
          prefillMsg = it.msg;
          continue;
        }
        // 체크포인트 #1 승격으로 첫 non-system이 assistant가 된 경우(Gemini contents[0] role:'model' 방지):
        // 앞단 정적 앵커 / BardWiki 기준선(role:'user')을 먼저 배치하고, 둘 다 없을 때만 user 스텁 삽입!
        if (!seenNonSysInOut && it.role === 'assistant') {
          if (preStaticMsg && !preAnchorEmitted) {
            out.push(preStaticMsg);
            preAnchorEmitted = true;
            seenNonSysInOut = true;
          }
          if (preBardWikiMsg && !preBardWikiEmitted) {
            out.push(preBardWikiMsg);
            preBardWikiEmitted = true;
            seenNonSysInOut = true;
          }
          if (!preStaticMsg && !preBardWikiMsg && sysPromoRes.needsUserLeadStub && !userLeadStubEmitted) {
            out.push({
              role: 'user',
              memo: `${ANCHAN_ASSIST_MEMO_PREFIX}sys_promoted_stub`,
              content: '[Session Start]',
            });
            userLeadStubEmitted = true;
            seenNonSysInOut = true;
          }
        }
        if (it.region !== 'pre' && !it.isNewChat) {
          if (preStaticMsg && !preAnchorEmitted) {
            out.push(preStaticMsg);
            preAnchorEmitted = true;
            seenNonSysInOut = true;
          }
          if (preBardWikiMsg && !preBardWikiEmitted) {
            out.push(preBardWikiMsg);
            preBardWikiEmitted = true;
            seenNonSysInOut = true;
          }
        }
        if (it.isChatMsg && staticRes.turnBeforeMap.has(it.anchorId)) {
          out.push(
            formatStaticAnchorMessage(
              staticRes.turnBeforeMap.get(it.anchorId),
              `${ANCHAN_ASSIST_MEMO_PREFIX}static_turn_before:${it.anchorId}`
            )
          );
          seenNonSysInOut = true;
        }
        if (it.isChatMsg && loreRes.replayBeforeMap.has(it.anchorId)) {
          out.push(formatLoreAnchorMessage(loreRes.replayBeforeMap.get(it.anchorId), it.anchorId, 'before'));
          seenNonSysInOut = true;
        }
        out.push(it.msg);
        if (it.role !== 'system') seenNonSysInOut = true;
        if (it.isChatMsg && loreRes.replayAfterMap.has(it.anchorId)) {
          out.push(formatLoreAnchorMessage(loreRes.replayAfterMap.get(it.anchorId), it.anchorId, 'after'));
          seenNonSysInOut = true;
        }
        if (it.isChatMsg && staticRes.turnAfterMap.has(it.anchorId)) {
          out.push(
            formatStaticAnchorMessage(
              staticRes.turnAfterMap.get(it.anchorId),
              `${ANCHAN_ASSIST_MEMO_PREFIX}static_turn_after:${it.anchorId}`
            )
          );
          seenNonSysInOut = true;
        }
      }
      if (preStaticMsg && !preAnchorEmitted) {
        out.push(preStaticMsg);
        preAnchorEmitted = true;
      }
      if (preBardWikiMsg && !preBardWikiEmitted) {
        out.push(preBardWikiMsg);
        preBardWikiEmitted = true;
      }

      const tailMsg = formatDynamicTailMessage(dynamicTailItems);
      if (tailMsg) out.push(tailMsg);
      // post assistant 벽 뒤 정적 system/user 카드가 승격·제거되어 의도치 않게 assistant/model로 끝나게 된 경우 안전 user 스텁 추가
      if (!prefillMsg && out.length > 0) {
        const lastOutRole = String(out[out.length - 1]?.role || '');
        if (lastOutRole === 'assistant' || lastOutRole === 'model') {
          let origLastNonEmptyRole = '';
          for (let k = messages.length - 1; k >= 0; k--) {
            const m = messages[k];
            if (!m) continue;
            const txt = typeof m.content === 'string' ? m.content.trim() : '';
            if (txt || (Array.isArray(m.multimodals) && m.multimodals.length > 0)) {
              origLastNonEmptyRole = String(m.role || '');
              break;
            }
          }
          if (origLastNonEmptyRole !== 'assistant' && origLastNonEmptyRole !== 'model') {
            out.push({
              role: 'user',
              memo: `${ANCHAN_ASSIST_MEMO_PREFIX}post_tail_stub`,
              content: 'Continue.',
            });
          }
        }
      }
      if (prefillMsg) out.push(prefillMsg);

      // 최종 꼬리 추정 토큰 계산 (M3 델타가 추가되었을 수도 있으므로 최종 재계산)
      const finalPostFixedTok = struct.items.reduce(
        (acc, it) => (it.removed || it.region !== 'post' ? acc : acc + estimateTokens(it.contentStr)),
        0
      );
      const finalTailTok = tailMsg ? estimateTokens(tailMsg.content) : 0;
      const finalTrailingPostEstTokens = finalPostFixedTok + finalTailTok;

      // 안전망: 출력이 비어 버렸으면 원본 패스스루
      if (out.length === 0) {
        return {
          messages,
          modified: false,
          nextChatState: safeOrigState,
          telemetry: { ...baseTelemetry, status: 'passthrough', reason: 'empty_output_guard', label: '안전망 패스스루' },
        };
      }

      // 모든 모듈 실행 후 마지막 관측 턴 ID 갱신 (tailRelocation/quantizedWindow OFF 구간에서도 Warm·되감기 경계 정확 유지!)
      const finalSurvivingChats = struct.items.filter((it) => it.isChatMsg && !it.removed);
      if (finalSurvivingChats.length > 0) {
        nextState.lastObservedTurnId = finalSurvivingChats[finalSurvivingChats.length - 1].anchorId;
        if (!config.modules.quantizedWindow) {
          const finalIds = finalSurvivingChats.map((it) => it.anchorId).filter(Boolean);
          nextState.prevChatIds = finalIds.slice(-40);
          nextState.prevFirstChatId = finalIds[0] || null;
          nextState.prevChatCount = finalIds.length;
          nextState.prevLastChatId = finalIds[finalIds.length - 1] || null;
        }
      }

      const modified = appliedModules.length > 0;
      const afterEstTokens = modified
        ? out.reduce(
            (acc, m) => acc + estimateTokens(typeof m?.content === 'string' ? m.content : flattenContentValue(m?.content).text),
            0
          )
        : beforeEstTokens;

      const summaryParts = [];
      if (loreRes.promotedCount > 0 || loreRes.replayedCount > 0) {
        summaryParts.push(`로어북 앵커 ${loreRes.replayedCount}건${loreRes.promotedCount > 0 ? `(+${loreRes.promotedCount})` : ''}`);
      }
      if (alwaysLoreRes.strippedCount > 0) {
        summaryParts.push(`상시 동적 꼬리 분리 ${alwaysLoreRes.strippedCount}건`);
      }
      if (alwaysLoreRes.deltaFrozenCount > 0) {
        summaryParts.push(`상시 로어북 스냅샷 델타 ${alwaysLoreRes.deltaFrozenCount}건`);
      }
      if (alwaysLoreRes.rebaselinedCount > 0) {
        summaryParts.push(`상시 로어북 자동 리베이스라인 ${alwaysLoreRes.rebaselinedCount}건`);
      }
      if (staticRes.replayedCount > 0 || staticRes.promotedCount > 0) {
        summaryParts.push(
          `정적 앵커 ${staticRes.replayedCount}건${staticRes.promotedCount > 0 ? `(+${staticRes.promotedCount})` : ''} · 꼬리 ~${formatNumber(finalTrailingPostEstTokens)} tok`
        );
      }
      if (sysPromoRes.status === 'promoted') {
        summaryParts.push(`체크포인트#1 승격 ${sysPromoRes.promotedCount}건(~${formatNumber(sysPromoRes.promotedEstTokens)} tok)`);
      } else if (sysPromoRes.status === 'auto_rolled_back') {
        summaryParts.push('체크포인트#1 자동 롤백됨');
      }
      if (tailRes.ltmSplitStatus === 'split_delta') {
        summaryParts.push(`LTM 스마트 분할(캐시 ${tailRes.ltmSplitCachedCount} · 신규 +${tailRes.ltmSplitDeltaCount})`);
      } else if (tailRes.ltmSplitStatus === 'baselined') {
        summaryParts.push(`LTM 기준선 고정(${tailRes.ltmSplitCachedCount}항목)`);
      } else if (tailRes.ltmSplitStatus === 'rebaselined') {
        summaryParts.push('LTM 자동 재기준선');
      }
      if (tailRes.relocatedCount > 0 && tailRes.ltmSplitStatus !== 'split_delta' && staticRes.replayedCount === 0) {
        summaryParts.push(`꼬리 재배치 ${tailRes.relocatedCount}건`);
      }
      if (tailRes.autoDetectedLtmCount > 0) {
        summaryParts.push(`미등록 LTM 자동 감지 ${tailRes.autoDetectedLtmCount}건`);
      }
      if (sysRes.status === 'frozen_with_delta') summaryParts.push(`시스템 동결 패치 ${sysRes.frozenDiffChars}자`);
      else if (sysRes.status === 'rebaselined_major_change') summaryParts.push('시스템 대폭 변경 자동 재기준선');
      if (winRes.trimmedCount > 0) {
        summaryParts.push(`청크 윈도우 -${winRes.trimmedCount}턴${winRes.chunkStepFired ? ' (신규 절삭)' : ' (핀 유지)'}`);
      } else if (winRes.skippedLtmCut) {
        summaryParts.push('LTM 요약 컷 감지(이중 절삭 방지)');
      }

      const hasPreStatic = staticRes.preEntries.length > 0;
      const hasTurnStatic = staticRes.turnBeforeMap.size > 0 || staticRes.turnAfterMap.size > 0;
      const staticAnchorPlacement =
        hasPreStatic && hasTurnStatic ? 'mixed' : hasPreStatic ? 'pre' : hasTurnStatic ? 'turn' : '';

      return {
        messages: modified ? out : messages,
        modified,
        nextChatState: nextState,
        telemetry: {
          ...baseTelemetry,
          status: modified ? 'applied' : 'noop',
          reason: modified ? 'applied' : 'no_mutation_needed',
          label: modified
            ? summaryParts.join(' · ')
            : summaryParts.length > 0
              ? `원본 유지 (${summaryParts.join(' · ')})`
              : '변경 불필요 (프리픽스 이미 안정)',
          appliedModules,
          promotedLoreCount: loreRes.promotedCount,
          replayedLoreCount: loreRes.replayedCount,
          alwaysObservedCount: alwaysLoreRes.observedCount,
          alwaysStrippedCount: alwaysLoreRes.strippedCount,
          alwaysDeltaFrozenCount: alwaysLoreRes.deltaFrozenCount,
          alwaysRebaselinedCount: alwaysLoreRes.rebaselinedCount,
          relocatedTailCount: tailRes.relocatedCount,
          staticAnchorPromotedCount: staticRes.promotedCount,
          staticAnchorReplayedCount: staticRes.replayedCount,
          staticAnchorDedupedCount: staticRes.dedupedCount,
          staticAnchorPlacement,
          trailingPostEstTokens: finalTrailingPostEstTokens,
          tailBreakdown: tailMsg ? summarizeDynamicTailBreakdown(dynamicTailItems) : '',
          systemPromotedCount: sysPromoRes.promotedCount,
          systemPromotedTokens: sysPromoRes.promotedEstTokens,
          systemPromotionStatus: sysPromoRes.status,
          systemPromotionChanged: Boolean(sysPromoRes.newlyPromoted),
          ltmSplitStatus: tailRes.ltmSplitStatus,
          ltmSplitCachedCount: tailRes.ltmSplitCachedCount,
          ltmSplitDeltaCount: tailRes.ltmSplitDeltaCount,
          autoDetectedLtmCount: tailRes.autoDetectedLtmCount,
          lastUserLtmRelocatedCount: tailRes.lastUserLtmRelocatedCount,
          windowTrimmedCount: winRes.trimmedCount,
          windowChunkStepFired: winRes.chunkStepFired,
          windowSkippedLtmCut: Boolean(winRes.skippedLtmCut),
          windowPinnedId: winRes.pinnedId,
          frozenDiffChars: sysRes.frozenDiffChars,
          frozenDiffPct: sysRes.frozenDiffPct,
          systemFreezeStatus: sysRes.status,
          afterEstTokens,
        },
      };
    } catch (err) {
      const msg = err && err.message ? String(err.message) : String(err || 'unknown error');
      return {
        messages,
        modified: false,
        nextChatState: safeOrigState,
        telemetry: {
          ...baseTelemetry,
          status: 'error',
          reason: 'exception_passthrough',
          label: '예외 발생 — 원본 100% 패스스루',
          error: safeSlice(redactSensitiveText(msg), 160),
        },
      };
    }
  }

  function formatAssistExportSummary(cfg, prioState, tel) {
    if (!cfg || !cfg.enabled) return '';
    const mods = [];
    if (cfg.modules?.lorebookAnchor) mods.push('로어북앵커');
    if (cfg.modules?.tailRelocation) mods.push(`꼬리재배치(LTM:${cfg.ltmStrategy || 'auto'})`);
    if (cfg.modules?.quantizedWindow) mods.push(`청크윈도우(${cfg.windowChunkPct}%)`);
    if (cfg.modules?.systemFreeze) mods.push('시스템동결[실험]');
    if (cfg.modules?.promoteStaticToSystem) mods.push('체크포인트#1승격');
    const labelPart = tel?.label ? ` · ${safeSlice(redactSensitiveText(tel.label), 96)}` : '';
    const diagPart =
      tel && tel.status === 'skipped' && tel.modelDiag
        ? ` [판별=${tel.modelDiag.source || 'none'}:${safeSlice(redactSensitiveText(tel.modelDiag.model || '-'), 32)}/${tel.modelDiag.format || 'unknown'}]`
        : '';
    const lastPart = tel ? `, 최근=${tel.status}(${tel.reason || '-'}${labelPart}${diagPart})` : '';
    const prioPart =
      prioState && prioState.status && prioState.status !== 'idle'
        ? `, 순서=${prioState.status}(재배치 ${prioState.promotions || 0}회)`
        : '';
    return `ON (범위=${cfg.modelScope || 'gemini'}, 모듈=${mods.join('/') || '없음'}${prioPart}${lastPart})`;
  }

  function compactAssistTelemetryForHistory(tel) {
    if (!tel || typeof tel !== 'object') return null;
    const md = tel.modelDiag && typeof tel.modelDiag === 'object'
      ? {
          source: String(tel.modelDiag.source || 'none'),
          model: safeSlice(redactSensitiveText(String(tel.modelDiag.model || '')), 40),
          format: String(tel.modelDiag.format || 'unknown'),
          confidence: String(tel.modelDiag.confidence || 'unknown'),
        }
      : null;
    return {
      ts: Number.isFinite(Number(tel.ts)) ? Number(tel.ts) : Date.now(),
      chatKey: String(tel.chatKey || 'default'),
      status: String(tel.status || 'passthrough'),
      reason: String(tel.reason || ''),
      label: safeSlice(redactSensitiveText(String(tel.label || '')), 120),
      model: safeSlice(redactSensitiveText(String(tel.model || '')), 40),
      format: String(tel.format || 'unknown'),
      modelDiag: md,
      appliedModules: Array.isArray(tel.appliedModules) ? tel.appliedModules.slice(0, 8) : [],
      promotedLoreCount: Number(tel.promotedLoreCount) || 0,
      replayedLoreCount: Number(tel.replayedLoreCount) || 0,
      alwaysStrippedCount: Number(tel.alwaysStrippedCount) || 0,
      alwaysDeltaFrozenCount: Number(tel.alwaysDeltaFrozenCount) || 0,
      alwaysRebaselinedCount: Number(tel.alwaysRebaselinedCount) || 0,
      relocatedTailCount: Number(tel.relocatedTailCount) || 0,
      staticAnchorPromotedCount: Number(tel.staticAnchorPromotedCount) || 0,
      staticAnchorReplayedCount: Number(tel.staticAnchorReplayedCount) || 0,
      staticAnchorDedupedCount: Number(tel.staticAnchorDedupedCount) || 0,
      staticAnchorPlacement: String(tel.staticAnchorPlacement || ''),
      trailingPostEstTokens: Number.isFinite(Number(tel.trailingPostEstTokens)) ? Number(tel.trailingPostEstTokens) : 0,
      tailBreakdown: tel.tailBreakdown ? safeSlice(redactSensitiveText(String(tel.tailBreakdown)), 160) : '',
      systemPromotedCount: Number(tel.systemPromotedCount) || 0,
      systemPromotedTokens: Number(tel.systemPromotedTokens) || 0,
      systemPromotionStatus: String(tel.systemPromotionStatus || ''),
      ...(typeof tel.systemPromotionChanged === 'boolean' ? { systemPromotionChanged: tel.systemPromotionChanged } : {}),
      ltmSplitStatus: String(tel.ltmSplitStatus || ''),
      windowChunkStepFired: Boolean(tel.windowChunkStepFired),
      beforeEstTokens: Number(tel.beforeEstTokens) || 0,
      afterEstTokens: Number(tel.afterEstTokens) || 0,
      error: tel.error ? safeSlice(redactSensitiveText(String(tel.error)), 160) : '',
    };
  }

  function formatAssistHistoryLines(entries, opts) {
    if (!Array.isArray(entries) || entries.length === 0) return [];
    const limit = Math.max(1, Number(opts?.limit) || 5);
    const activeCk = typeof opts?.activeChatKey === 'string' ? opts.activeChatKey : '';
    const fallbackNote = typeof opts?.fallbackScopeNote === 'string' ? opts.fallbackScopeNote : '';
    const out = [];
    for (const raw of entries.slice(0, limit)) {
      if (!raw || typeof raw !== 'object') continue;
      const e = raw;
      const timeStr = e.ts ? formatTimeLocal(e.ts) : '-';
      const statusPart =
        e.status === 'applied'
          ? '`applied`'
          : `\`${e.status || '-'}\`${e.reason ? ` (\`${e.reason}\`)` : ''}`;
      let scopeTag = '';
      if (typeof e.scopeFallbackLabel === 'string' && e.scopeFallbackLabel.trim()) {
        scopeTag = ` [${redactSensitiveText(safeSlice(e.scopeFallbackLabel.trim(), 48))}]`;
      } else if (fallbackNote) {
        scopeTag = ` [${redactSensitiveText(safeSlice(fallbackNote, 48))}]`;
      } else if (activeCk && e.chatKey && e.chatKey !== activeCk) {
        scopeTag = ` [다른 채팅 이력 폴백:${redactSensitiveText(safeSlice(String(e.chatKey), 24))}]`;
      }
      const labelPart = redactSensitiveText(safeSlice(e.label || '-', 110));
      const placePart =
        (Number(e.staticAnchorReplayedCount) || 0) > 0 && e.staticAnchorPlacement
          ? ` [${e.staticAnchorPlacement}]`
          : '';
      const beforeTok = Number(e.beforeEstTokens) || 0;
      const afterTok = Number(e.afterEstTokens) || 0;
      const tailTok = Number(e.trailingPostEstTokens) || 0;
      const tokPieces = [];
      if (beforeTok > 0 || afterTok > 0) {
        tokPieces.push(`~${formatNumber(beforeTok)}→${formatNumber(afterTok)} tok`);
      }
      if (tailTok > 0) {
        tokPieces.push(`꼬리 ~${formatNumber(tailTok)} tok`);
      }
      const tokPart = tokPieces.length > 0 ? ` · ${tokPieces.join(', ')}` : '';
      const tailBreakdownStr =
        typeof e.tailBreakdown === 'string' && e.tailBreakdown.trim()
          ? safeSlice(redactSensitiveText(e.tailBreakdown.trim()), 160)
          : '';
      const tailBreakdownPart = tailBreakdownStr ? ` · 꼬리 내역: ${tailBreakdownStr}` : '';
      const errPart = e.error ? ` · 오류=${redactSensitiveText(safeSlice(e.error, 80))}` : '';
      const diagPart = e.modelDiag
        ? ` | 판별=${e.modelDiag.source || 'none'}:${safeSlice(redactSensitiveText(e.modelDiag.model || '-'), 32)}/${e.modelDiag.format || 'unknown'}`
        : '';
      out.push(
        `- \`${timeStr}\` | ${statusPart}${scopeTag} | ${labelPart}${placePart}${tokPart}${tailBreakdownPart}${errPart}${diagPart}`
      );
    }
    return out;
  }

  function findAssistTransitionMatch(latest, deadzoneDiag, assistHistory) {
    if (!latest || latest.isError) return null;
    const hasDeadzoneDiag = Boolean(deadzoneDiag?.detected);
    if (!hasDeadzoneDiag) {
      if (latest.laneKind === 'plugin' || latest.isLikelyMain === false) return null;
      if (
        !latest.diff?.comparable ||
        typeof latest.diff.prefixMatchPct !== 'number' ||
        latest.diff.prefixMatchPct >= 80 ||
        !latest.diff.firstDiff
      ) {
        return null;
      }
    }
    if (!Array.isArray(assistHistory) || assistHistory.length === 0) return null;
    // 백필(무타임스탬프 과거 로그)은 현재 세션 보정 이력과 시간 매칭 불가 -> 거짓 전환 억제 차단
    if (latest.ts == null || !Number.isFinite(Number(latest.ts))) return null;
    const latestTs = Number(latest.ts);
    const latestChatKey = latest.chatKey && latest.chatKey !== 'default' ? String(latest.chatKey) : '';

    // 다음 턴 in-flight beforeRequest가 assistHistory[0]에 먼저 쌓여도 latest.ts에 대응하는 정확한 턴(최대 600초 비스트리밍 대응)을 탐색!
    // 보조 플러그인 패스스루(aux_plugin_prompt / conflict_luchan)는 양쪽 루프에서 제외해 전환 판별·경보 억제 오염 차단!
    const isIgnoredAuxTel = (e) => e?.reason === 'aux_plugin_prompt' || e?.reason === 'conflict_luchan';
    let matchedIdx = -1;
    for (let i = 0; i < assistHistory.length; i++) {
      const cand = assistHistory[i];
      if (!cand || typeof cand !== 'object' || isIgnoredAuxTel(cand)) continue;
      if (latestChatKey && cand.chatKey && cand.chatKey !== 'default' && String(cand.chatKey) !== latestChatKey) {
        continue;
      }
      if (cand.ts != null && Number.isFinite(Number(cand.ts))) {
        const candTs = Number(cand.ts);
        if (candTs > latestTs + 1500) continue; // 다음 턴 in-flight 보정 기록 건너뛰기 (빠른 2~3초 Flash 연속 턴 오매칭 방지)
        if (latestTs - candTs > 600000) break; // 10분 초과 과거 이력은 중단
      }
      matchedIdx = i;
      break;
    }
    if (matchedIdx < 0) return null;

    const curTel = assistHistory[matchedIdx];
    if (!curTel || curTel.status !== 'applied') return null;
    const isGeminiFormat = latest.format === 'gemini' || latest.format === 'gemini_interactions';
    if (
      (hasDeadzoneDiag || isGeminiFormat) &&
      (typeof curTel.trailingPostEstTokens !== 'number' || curTel.trailingPostEstTokens >= GEMINI4_DEADZONE_TOKENS)
    ) {
      return null;
    }
    let prevTel = null;
    for (let j = matchedIdx + 1; j < assistHistory.length; j++) {
      const p = assistHistory[j];
      if (!p || typeof p !== 'object' || isIgnoredAuxTel(p)) continue;
      if (latestChatKey && p.chatKey && p.chatKey !== 'default' && String(p.chatKey) !== latestChatKey) {
        continue;
      }
      prevTel = p;
      break;
    }
    const sysPromoChanged =
      typeof curTel.systemPromotionChanged === 'boolean'
        ? curTel.systemPromotionChanged === true
        : (Number(curTel.systemPromotedCount) || 0) > 0 &&
          (!prevTel || prevTel.status !== 'applied' || !(Number(prevTel.systemPromotedCount) > 0));
    if (!hasDeadzoneDiag) {
      // 데드존 진단 없는 프리픽스 전환 억제 시 실제 systemInstruction 파손(segIndex === 0) 은폐 방지
      const diffSegIdx = Number(latest.diff.firstDiff.segIndex);
      if (!(Number.isFinite(diffSegIdx) && diffSegIdx >= 1) && !sysPromoChanged) {
        return null;
      }
    }
    const isFirstApplyOrPromotion =
      !prevTel ||
      prevTel.status !== 'applied' ||
      (Number(curTel.staticAnchorPromotedCount) || 0) > 0 ||
      sysPromoChanged;
    return isFirstApplyOrPromotion ? curTel : null;
  }

  function isAssistTransitionDeadzone(latest, deadzoneDiag, assistHistory) {
    return Boolean(findAssistTransitionMatch(latest, deadzoneDiag, assistHistory));
  }

  function isGetFetchLogsUrlBugError(errMsg) {
    return /Invalid URL|Failed to construct 'URL'|cannot be parsed as a URL|is not a valid URL/i.test(
      String(errMsg || '')
    );
  }

  // Node.js 단위 테스트용 export (RisuAI 브라우저 iframe에서는 무시됨)
  const CoreAPI = {
    PLUGIN_VERSION,
    LUCHAN_LEASE_KEY_PREFIX,
    LUCHAN_LEASE_TTL_MS,
    classifyFetchLogEntry,
    classifyAndExtractRequest,
    formatAssistExportSummary,
    compactAssistTelemetryForHistory,
    formatAssistHistoryLines,
    findAssistTransitionMatch,
    isAssistTransitionDeadzone,
    isGetFetchLogsUrlBugError,
    sanitizeCauseLabelForSafeReport,
    sanitizeStructuralHeaderHint,
    sanitizeStructuralSnippetForExport,
    isSafeStructuralHeaderHint,
    formatSegmentLayoutForExport,
    extractPluginSignature,
    stripNonDialogueMarkupForProbe,
    repairPocketRisuTruncatedJson,
    buildBeforeRequestMainFingerprint,
    matchFetchReqAgainstBeforeRequestSig,
    buildChatObjDialogueFingerprint,
    matchFetchReqAgainstChatObjSig,
    parseResponseUsage,
    computePrefixDiff,
    evaluateGuardStatus,
    computePluginSummaryMetrics,
    createSessionStore,
    ingestFetchLogs,
    applyOverrideAndReroute,
    markClearWatermark,
    highlightDiffPair,
    enrichEntryWithLorebooks,
    getMinCacheTokensForModel,
    getPricingForModel,
    estimateTurnCostMetrics,
    formatUsd,
    safeSlice,
    formatMdInlineCode,
    makeFastBodyKey,
    normalizeResponseModelName,
    summarizeUnrecognizedLog,
    maskHostForShare,
    isSafeStructuralSnippet,
    formatsCompatible,
    redactSensitiveText,
    buildSafeDiagnosticReport,
    buildAiConsultExport,
    computeTtlInfo,
    TTL_ALARM_MIN_TOKENS,
    parseTtlMode,
    parseTtlAlarmSec,
    serializeTtlAlarmArg,
    normalizeCacheRetention,
    formatTtlChipText,
    computeNextWidgetTtlDelayMs,
    clampWidgetPos,
    buildTtlAlarmCopy,
    evaluateTtlAlarmState,
    ackActiveWidgetBubble,
    createEmptyWidgetSnap,
    diffWidgetSnap,
    parseIntArg,
    parseLogTimestampMs,
    ANCHAN_HEADS,
    // v0.5.0 ~ v0.6.0 Gemini 암시적 캐싱 보조 & 범용 LTM/우선순위 Pure API
    createDefaultAssistConfig,
    normalizeCustomLtmRules,
    normalizeAssistConfig,
    createEmptyChatAssistState,
    normalizeChatAssistState,
    trimAssistStateMapForStorage,
    getAssistFixRecommendation,
    detectAssistConflict,
    classifyModelFamilyForAssist,
    resolveAssistModelContext,
    evaluateAssistEligibility,
    removeSpansPreservingSeam,
    extractProtectedStaticSpans,
    isCachePinnedStaticText,
    looksLikeDynamicMemoryDiff,
    isStandaloneLtmMessage,
    extractInlineLtmSpans,
    buildLoreMatcher,
    analyzePromptStructure,
    computeSystemDelta,
    buildAssistEmitFingerprint,
    detectPostAssistOrderDrift,
    applyImplicitCacheAssist,
    // v0.7.0 Gemini 4 2,049 데드존 감지 · 정적 앵커 · 체크포인트 #1 안전망 Pure API
    GEMINI4_DEADZONE_TOKENS,
    computeGemini4DeadzoneDiag,
    // v0.7.10+ 공식 RisuAI Tauri pipeFetchLog 밀림 고아 응답 안전 복구 Pure API
    isNonLlmSlotUsageShiftSuspect,
    isRescuableOrphanLlmResponse,
    isRescueModelCompatible,
    matchPipeFetchLogOrphans,
    // v0.8.0 하이브리드 CBS 매처 · 상시 동적 3-상태 엔진 · 동기 진단 Pure API
    stripLoreDecorators,
    scanCbsTemplate,
    stripCbsTagsKeepingBranches,
    parseCbsToAst,
    evaluateCbsLorebooksSafe,
    buildLoreMatchersList,
    findLoreSpanInText,
    identifyLorebookCulprit,
    detectLorebookAction,
    formatLoreDeltaLines,
    clearObservedAlwaysLoreRamCache,
    // v0.8.2 RisuBard/BardWiki · 대형 pre user · 스토리지/스냅샷 Pure API
    cloneChatAssistState,
    looksLikeBardWikiBlock,
    classifyBardWikiSlotKind,
    splitLtmEntries,
    isAnchorableStaticBlock,
    isQualifyingStaticPreUserItem,
    applyStaticAnchorGovernance,
    // v0.8.3 슬라이딩 cache_control · 꼬리 내역 요약 · OAuth2 form 비채팅 분류 Pure API
    flattenContentValue,
    classifyDynamicTailItemCategory,
    summarizeDynamicTailBreakdown,
    isOAuth2TokenFormBody,
  };
  CoreAPI.__TEST_EXPORTS__ = CoreAPI;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = CoreAPI;
  }

  // =========================================================================
  // 8. RisuAI API v3.0 런타임 부트스트랩
  // =========================================================================

  const Risu = typeof globalThis !== 'undefined' ? globalThis.Risuai || globalThis.risuai : null;
  if (!Risu) return;

  (async function boot() {
    const store = createSessionStore();
    const uiPartIds = [];
    const pendingTimers = new Set();
    let ttlIntervalId = null;
    let widgetTtlTimerId = null;
    let ttlPulseTimers = [];
    let ttlPulseEpoch = 0;
    let ttlPulseActive = false;
    let docVisibilityHandler = null;
    let rootDoc = null;
    let widgetRoot = null;
    let widgetAvatar = null;
    let widgetPill = null;
    let widgetTtlChip = null;
    let widgetBubble = null;
    let widgetBubbleTitle = null;
    let widgetBubbleBody = null;
    let widgetListeners = []; // { target, type, id } 완전 해제 추적
    let activeDragListeners = []; // 드래그 중에만 rootDoc에 동적 등록되는 리스너 (유휴 시 0개 유지)
    let dragWatchdogTimer = null;
    let dragWatchdogEpoch = null;
    let dragSessionEpoch = 0;
    const activeBlobUrls = new Set(); // 다운로드 Blob URL onUnload 정리 추적
    let lastWidgetSnap = createEmptyWidgetSnap();
    let widgetMountEpoch = 0;
    let mountInFlight = null;
    let widgetUpdateInFlight = false;
    let widgetUpdateDirty = false;
    let lastNonOffTtlMode = 'auto';
    let lastNonOffAlarmSec = 45;
    let outputScriptHandler = null;
    let inputScriptHandler = null;
    let registeredHookMode = '';
    let assistConfig = createDefaultAssistConfig();
    let assistChatStates = new Map();
    let assistStorageLoadFailed = false;
    let assistStorageError = '';
    let assistSaveChain = Promise.resolve();
    let assistReplacerFn = null;
    let assistRegisterInFlight = null;
    let assistRegisterInFlightEpoch = -1;
    let assistToggleEpoch = 0;
    let assistFocusModule = '';
    let assistLastTelemetry = null;
    let assistLastTelemetryByChat = new Map();
    let assistTelemetryHistoryByChat = new Map();
    const lastAssistEmitSnapByChat = new Map();
    let lastDriftCheckedEntryId = '';
    let prioritySettleTimers = [];
    let priorityPromoteInFlight = null;
    let assistReplacerActiveCount = 0;
    let pendingInFlightYield = null;
    let inFlightYieldArmed = false;
    const assistPriorityState = {
      status: 'idle', // 'idle' | 'settled' | 'yield_verified' | 'promoted_on_drift' | 'persistent_conflict' | 'unavailable'
      promotions: 0,
      lastPromotedAt: 0,
      lastReason: '',
      driftCount: 0,
      unconfirmedGrowthPromotions: 0,
      overtookOtherPlugins: false,
      hostSnapshotIteration: false,
      lastDetail: '',
    };
    let lastKnownCharName = '';
    let lastKnownChatObj = null;
    let lastKnownChatObjKey = '';
    let lastKnownRuntimeHints = { userName: '', modelHint: '', formatHint: '', maxContextHint: null };
    const lastBeforeRequestHintByChat = new Map();
    let isDashboardOpen = false;
    let expandedEntryId = null;
    let activeLaneId = 'main'; // 'main' | 'plugin_summary' | 'plugin:...'
    let showIgnoredAuxLogs = false;
    let showConsultExport = false;
    let includePluginDiffSnippets = false;
    let activeTab = 'logs';
    let copyToastText = '';
    let toastTimerId = null;
    let mainDomDeniedNotice = false;
    let deviceStorageLoadFailed = false;
    let deviceStorageError = '';
    let scanDebounceTimer = null;
    let postTurnSweepTimers = [];
    let isUnloaded = false;

    const config = {
      showFloating: true,
      alertBubble: true,
      cacheWarnPct: 30,
      cacheWarnStreak: 3,
      prefixWarnPct: 70,
      chibiTone: true,
      ttlMode: 'auto',
      ttlAlarmSec: 45,
      collectionMode: 'all', // 'all' | 'main_only'
      // 기기 전용 UI 상태 (//@arg와 분리해 설정 덮어쓰기 방지!)
      posRight: 20,
      posBottom: 88,
      ignoredModels: [],
      laneOverrides: {}, // bounded LRU max MAX_LANE_OVERRIDES (30)
    };

    function scheduleTimer(fn, ms) {
      if (isUnloaded) return null;
      const id = setTimeout(() => {
        pendingTimers.delete(id);
        if (isUnloaded) return;
        Promise.resolve().then(fn).catch(() => {});
      }, ms);
      pendingTimers.add(id);
      return id;
    }

    function clearPostTurnSweeps() {
      for (const id of postTurnSweepTimers.splice(0)) {
        clearTimeout(id);
        pendingTimers.delete(id);
      }
    }

    function stopTtlInterval() {
      if (ttlIntervalId != null) {
        clearInterval(ttlIntervalId);
        ttlIntervalId = null;
      }
    }

    function stopWidgetTtlTimer() {
      if (widgetTtlTimerId != null) {
        clearTimeout(widgetTtlTimerId);
        pendingTimers.delete(widgetTtlTimerId);
        widgetTtlTimerId = null;
      }
    }

    function cancelTtlPulse() {
      ttlPulseEpoch++;
      ttlPulseActive = false;
      for (const id of ttlPulseTimers.splice(0)) {
        clearTimeout(id);
        pendingTimers.delete(id);
      }
      lastWidgetSnap.ring = null;
      lastWidgetSnap.shadow = null;
    }

    function startTtlRingPulse(mountEpoch) {
      for (const id of ttlPulseTimers.splice(0)) {
        clearTimeout(id);
        pendingTimers.delete(id);
      }
      const myPulseEpoch = ++ttlPulseEpoch;
      const myMountEpoch = mountEpoch ?? widgetMountEpoch;
      ttlPulseActive = true;

      const isStillValid = () =>
        !isUnloaded &&
        ttlPulseActive &&
        myPulseEpoch === ttlPulseEpoch &&
        myMountEpoch === widgetMountEpoch &&
        Boolean(widgetAvatar) &&
        !isDashboardOpen &&
        !(typeof document !== 'undefined' && document.hidden) &&
        store.activeBubbleKind === 'ttl';

      const applyStep = async (ringVal, shadowVal) => {
        if (!isStillValid() || widgetUpdateInFlight) return;
        try {
          await widgetAvatar.setStyle('border-color', ringVal);
          if (!isStillValid()) {
            lastWidgetSnap.ring = null;
            lastWidgetSnap.shadow = null;
            if (!isUnloaded && widgetRoot && !isDashboardOpen && !(typeof document !== 'undefined' && document.hidden)) {
              updateFloatingWidget();
            }
            return;
          }
          lastWidgetSnap.ring = ringVal;
          await widgetAvatar.setStyle('box-shadow', shadowVal);
          if (!isStillValid()) {
            lastWidgetSnap.ring = null;
            lastWidgetSnap.shadow = null;
            if (!isUnloaded && widgetRoot && !isDashboardOpen && !(typeof document !== 'undefined' && document.hidden)) {
              updateFloatingWidget();
            }
            return;
          }
          lastWidgetSnap.shadow = shadowVal;
        } catch {}
      };

      const t1 = scheduleTimer(() => {
        applyStep('#d97706', '0 6px 18px rgba(0,0,0,0.45)');
      }, 350);
      const t2 = scheduleTimer(() => {
        applyStep('#fbbf24', '0 0 0 4px rgba(245,158,11,0.42), 0 8px 22px rgba(245,158,11,0.48)');
      }, 700);
      const t3 = scheduleTimer(async () => {
        if (isUnloaded || myPulseEpoch !== ttlPulseEpoch || myMountEpoch !== widgetMountEpoch) return;
        ttlPulseTimers.length = 0;
        ttlPulseActive = false;
        ttlPulseEpoch++;
        await updateFloatingWidget();
      }, 1050);

      if (t1 != null) ttlPulseTimers.push(t1);
      if (t2 != null) ttlPulseTimers.push(t2);
      if (t3 != null) ttlPulseTimers.push(t3);
    }

    function syncWidgetTtlTimer(ttlInfo) {
      stopWidgetTtlTimer();
      const isDocHidden = typeof document !== 'undefined' && Boolean(document.hidden);
      if (
        isUnloaded ||
        isDashboardOpen ||
        !config.showFloating ||
        config.ttlMode === 'off' ||
        !widgetRoot ||
        isDocHidden ||
        !ttlInfo ||
        ttlInfo.expired
      ) {
        return;
      }
      const alarmLeadMs = config.alertBubble && config.ttlAlarmSec > 0 ? config.ttlAlarmSec * 1000 : 0;
      const delayMs = computeNextWidgetTtlDelayMs(ttlInfo.remainingMs, alarmLeadMs);
      if (delayMs == null) return;
      widgetTtlTimerId = scheduleTimer(async () => {
        widgetTtlTimerId = null;
        if (isUnloaded || isDashboardOpen || !widgetRoot) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        try {
          await getCurrentChatKey();
        } catch {}
        if (isUnloaded || isDashboardOpen || !widgetRoot) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        await updateFloatingWidget();
      }, delayMs);
    }

    function evaluateMainGuardStatus(nowMs) {
      const opts = { assistHistory: getScopedAssistTelemetryHistory(lastKnownChatKey) };
      if (typeof nowMs === 'number' && Number.isFinite(nowMs)) opts.nowMs = nowMs;
      return evaluateGuardStatus(store.mainHistory, config, lastKnownChatKey, opts);
    }

    function evaluateActiveScopeStatus() {
      if (activeLaneId === 'plugin_summary') {
        const sum = computePluginSummaryMetrics(store);
        return {
          mood: sum.parallelPrefixHints.length > 0 ? 'think' : sum.laneCount > 0 ? 'idle' : 'sleep',
          severity: sum.parallelPrefixHints.length > 0 ? 'info' : sum.laneCount > 0 ? 'ok' : 'idle',
          pillText: sum.weightedHitPct != null ? `${Math.round(sum.weightedHitPct)}%` : '--',
          alertId: null,
          shortTitle: `플러그인 ${sum.laneCount}개 독립 감시 중 (가중 적중 ${sum.weightedHitPct != null ? formatPct(sum.weightedHitPct) : '미측정'} · 추정 지출 ${formatUsd(sum.totalSpendUsd)})`,
          bubbleText: '',
          measuredHitPct: sum.weightedHitPct,
          lowStreak: 0,
          lastPrefixPct: null,
          hasOpaqueStream: false,
          noCacheControlWarn: false,
          repeatedWriteWarn: false,
          totalSavedTokens: sum.totalCachedTokens,
          totalSavedUsd: sum.totalSavedUsd,
          totalNetSavedUsd: sum.totalNetSavedUsd,
          totalWriteExtraUsd: sum.totalWriteExtraUsd || 0,
          totalSpendUsd: sum.totalSpendUsd,
          totalUncachedSpendUsd: sum.totalUncachedSpendUsd,
          ttlInfo: null,
        };
      }
      if (activeLaneId !== 'main' && store.pluginLanes.has(activeLaneId)) {
        const lane = store.pluginLanes.get(activeLaneId);
        return evaluateGuardStatus(lane.history, config, lastKnownChatKey, { scope: 'plugin', lane });
      }
      return evaluateMainGuardStatus();
    }

    function ensureTtlInterval() {
      if (isUnloaded || ttlIntervalId != null) return;
      ttlIntervalId = setInterval(() => {
        if (isUnloaded || !isDashboardOpen || activeLaneId === 'plugin_summary') {
          stopTtlInterval();
          return;
        }
        const el = document.getElementById('ag-ttl-live');
        if (!el) return;
        const st = evaluateActiveScopeStatus();
        if (!st.ttlInfo) {
          el.textContent = '';
          stopTtlInterval();
          return;
        }
        el.textContent = st.ttlInfo.label;
        el.title = st.ttlInfo.tooltip || '';
        el.className = `ag-badge ${st.ttlInfo.expired ? 'ag-badge-dim' : st.ttlInfo.expiringSoon ? 'ag-badge-amber' : 'ag-badge-info'}`;
        if (st.ttlInfo.expired) stopTtlInterval();
      }, 1000);
    }

    // 부팅 최상단에 onUnload 선등록 (권한 팝업 중 리로드 시에도 누수 없이 정리)
    try {
      await Risu.onUnload(async () => {
        isUnloaded = true;
        stopTtlInterval();
        stopWidgetTtlTimer();
        cancelTtlPulse();
        if (docVisibilityHandler && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
          try {
            document.removeEventListener('visibilitychange', docVisibilityHandler);
          } catch {}
          docVisibilityHandler = null;
        }
        clearPostTurnSweeps();
        if (scanDebounceTimer != null) clearTimeout(scanDebounceTimer);
        if (toastTimerId != null) clearTimeout(toastTimerId);
        for (const tid of pendingTimers) clearTimeout(tid);
        pendingTimers.clear();
        for (const bUrl of activeBlobUrls) {
          try {
            URL.revokeObjectURL(bUrl);
          } catch {}
        }
        activeBlobUrls.clear();
        lastBeforeRequestHintByChat.clear();
        assistTelemetryHistoryByChat.clear();
        assistLastTelemetryByChat.clear();
        assistLastTelemetry = null;
        await unmountFloatingWidget();
        if (isDashboardOpen) {
          try {
            await Risu.hideContainer();
          } catch {}
        }
        for (const id of uiPartIds) {
          try {
            await Risu.unregisterUIPart(id);
          } catch {}
        }
        if (outputScriptHandler && registeredHookMode && typeof Risu.removeRisuScriptHandler === 'function') {
          try {
            await Risu.removeRisuScriptHandler(registeredHookMode, outputScriptHandler);
          } catch {}
        }
        if (inputScriptHandler && typeof Risu.removeRisuScriptHandler === 'function') {
          try {
            await Risu.removeRisuScriptHandler('input', inputScriptHandler);
          } catch {}
        }
        assistToggleEpoch++;
        await unregisterAssistReplacer();
      });
    } catch {}
    if (isUnloaded) return;

    async function loadLocalStore() {
      try {
        if (typeof Risu.getLocalPluginStorage === 'function') {
          return await Risu.getLocalPluginStorage();
        }
      } catch {}
      return Risu.safeLocalStorage || null;
    }

    function pruneLaneOverrides(rawMap) {
      if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return {};
      const entries = Object.entries(rawMap)
        .filter(([k, v]) => typeof k === 'string' && k && v && (v === 'main' || v === 'plugin' || v.role === 'main' || v.role === 'plugin'))
        .map(([k, v]) => {
          if (typeof v === 'string') {
            return [k, { role: v, modelHint: '', headerPreview: '', ts: 0 }];
          }
          return [
            k,
            {
              role: v.role,
              modelHint: safeSlice(String(v.modelHint || ''), 40),
              headerPreview: safeSlice(redactSensitiveText(String(v.headerPreview || '')), 40),
              ts: Number.isFinite(v.ts) ? v.ts : 0,
            },
          ];
        })
        .sort((a, b) => (b[1].ts || 0) - (a[1].ts || 0))
        .slice(0, MAX_LANE_OVERRIDES);
      return Object.fromEntries(entries);
    }

    async function loadConfig() {
      let argScopeRaw = '';
      // 1) //@arg 단일 진실 공급원에서 플러그인 설정 로드
      try {
        config.showFloating = parseBoolArg(await Risu.getArgument('show_floating'), true);
        config.alertBubble = parseBoolArg(await Risu.getArgument('alert_bubble'), true);
        config.cacheWarnPct = parseIntArg(await Risu.getArgument('cache_warn_pct'), 30, 5, 95);
        config.cacheWarnStreak = parseIntArg(await Risu.getArgument('cache_warn_streak'), 3, 1, 10);
        config.prefixWarnPct = parseIntArg(await Risu.getArgument('prefix_warn_pct'), 70, 20, 99);
        config.chibiTone = parseBoolArg(await Risu.getArgument('chibi_tone'), true);
        config.ttlMode = parseTtlMode(await Risu.getArgument('ttl_mode'));
        if (config.ttlMode !== 'off') lastNonOffTtlMode = config.ttlMode;
        config.ttlAlarmSec = parseTtlAlarmSec(await Risu.getArgument('ttl_alarm'));
        if (config.ttlAlarmSec > 0) lastNonOffAlarmSec = config.ttlAlarmSec;
        argScopeRaw = String((await Risu.getArgument('monitor_scope')) ?? '').trim();
        config.collectionMode = parseMonitorScope(argScopeRaw);
      } catch {}

      // 2) 기기별 UI 좌표 · 무시 모델 · 레인 수동 지정 목록을 로컬 스토리지에서 로드 (//@arg 절대 덮어쓰지 않음!)
      try {
        const ls = await loadLocalStore();
        if (ls && typeof ls.getItem === 'function') {
          const raw = await ls.getItem(STORAGE_KEY_DEVICE);
          if (raw == null || raw === '') {
            deviceStorageLoadFailed = false;
            deviceStorageError = '';
          } else {
            let saved = null;
            if (typeof raw === 'string') {
              try {
                saved = JSON.parse(raw);
              } catch {
                deviceStorageLoadFailed = true;
                deviceStorageError = '장치 설정 저장소 JSON이 손상되어 자동 덮어쓰기를 차단했습니다.';
                saved = null;
              }
            } else if (typeof raw === 'object' && !Array.isArray(raw)) {
              saved = raw;
            } else {
              deviceStorageLoadFailed = true;
              deviceStorageError = '장치 설정 저장소 형식이 올바르지 않아 자동 덮어쓰기를 차단했습니다.';
            }
            if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
              deviceStorageLoadFailed = false;
              deviceStorageError = '';
              if (Number.isFinite(saved.posRight)) {
                config.posRight = Math.max(8, Math.min(3000, Math.round(saved.posRight)));
              }
              if (Number.isFinite(saved.posBottom)) {
                config.posBottom = Math.max(8, Math.min(2000, Math.round(saved.posBottom)));
              }
              if (Array.isArray(saved.ignoredModels)) {
                config.ignoredModels = saved.ignoredModels.filter((m) => typeof m === 'string').slice(0, 30);
              }
              if (!argScopeRaw && typeof saved.collectionMode === 'string') {
                config.collectionMode = parseMonitorScope(saved.collectionMode);
                if (typeof Risu.setArgument === 'function') {
                  try {
                    await Risu.setArgument('monitor_scope', config.collectionMode);
                  } catch {}
                }
              }
              if (saved.laneOverrides && typeof saved.laneOverrides === 'object') {
                config.laneOverrides = pruneLaneOverrides(saved.laneOverrides);
              }
            } else if (raw != null && raw !== '') {
              deviceStorageLoadFailed = true;
              if (!deviceStorageError) {
                deviceStorageError = '장치 설정 저장소 구조가 손상되어 자동 덮어쓰기를 차단했습니다.';
              }
            }
          }
        }
      } catch (err) {
        deviceStorageLoadFailed = true;
        deviceStorageError = safeSlice(
          redactSensitiveText(err && err.message ? String(err.message) : '장치 설정 저장소 읽기 실패'),
          140
        );
      }
    }

    async function saveDeviceState(opts) {
      if (deviceStorageLoadFailed && !opts?.forceReset) return false;
      try {
        config.laneOverrides = pruneLaneOverrides(config.laneOverrides);
        const ls = await loadLocalStore();
        if (!ls || typeof ls.setItem !== 'function') return false;
        const written = await ls.setItem(
          STORAGE_KEY_DEVICE,
          JSON.stringify({
            posRight: config.posRight,
            posBottom: config.posBottom,
            ignoredModels: config.ignoredModels,
            laneOverrides: config.laneOverrides,
          })
        );
        if (written === false) return false;
        if (opts?.forceReset) {
          deviceStorageLoadFailed = false;
          deviceStorageError = '';
        }
        return true;
      } catch {
        return false;
      }
    }

    async function savePluginArgs() {
      try {
        if (typeof Risu.setArgument === 'function') {
          await Risu.setArgument('show_floating', config.showFloating ? 'on' : 'off');
          await Risu.setArgument('alert_bubble', config.alertBubble ? 'on' : 'off');
          await Risu.setArgument('cache_warn_pct', config.cacheWarnPct);
          await Risu.setArgument('cache_warn_streak', config.cacheWarnStreak);
          await Risu.setArgument('prefix_warn_pct', config.prefixWarnPct);
          await Risu.setArgument('chibi_tone', config.chibiTone ? 'on' : 'off');
          await Risu.setArgument('ttl_mode', config.ttlMode);
          await Risu.setArgument('ttl_alarm', serializeTtlAlarmArg(config.ttlAlarmSec));
          await Risu.setArgument('monitor_scope', config.collectionMode);
        }
      } catch {}
    }

    let lastKnownChatKey = 'default';
    let lastKnownChatKeyHasStableId = false;
    let cachedChatIdxPair = '';
    const ephemeralAssistChatKeys = new Set();
    function addEphemeralAssistChatKey(k) {
      if (!k) return;
      if (ephemeralAssistChatKeys.has(k)) ephemeralAssistChatKeys.delete(k);
      ephemeralAssistChatKeys.add(k);
      const maxKeys = MAX_ASSIST_CHATS * 2;
      while (ephemeralAssistChatKeys.size > maxKeys) {
        const oldest = ephemeralAssistChatKeys.values().next().value;
        ephemeralAssistChatKeys.delete(oldest);
      }
    }

    function getScopedChatObj() {
      return lastKnownChatObj && lastKnownChatObjKey === lastKnownChatKey ? lastKnownChatObj : null;
    }

    async function getCurrentChatKey(opts) {
      try {
        const ci = typeof Risu.getCurrentCharacterIndex === 'function' ? await Risu.getCurrentCharacterIndex() : -1;
        // selectedCharID < 0일 때 getCurrentChatIndex() 호출 방지
        if (typeof ci !== 'number' || ci < 0) {
          cachedChatIdxPair = '';
          lastKnownChatKey = 'default';
          lastKnownChatKeyHasStableId = false;
          lastKnownCharName = '';
          lastKnownChatObj = null;
          lastKnownChatObjKey = '';
          return 'default';
        }
        const chi = typeof Risu.getCurrentChatIndex === 'function' ? await Risu.getCurrentChatIndex() : -1;
        const pair = `${ci}:${chi}`;
        const forceRefresh = Boolean(opts && opts.forceRefresh);
        // 캐릭터/채팅 인덱스가 안 바뀌었고 강제 갱신이 아니면 대형 객체(getCharacter) 복제 IPC 생략
        if (!forceRefresh && pair === cachedChatIdxPair && lastKnownChatKey !== 'default') {
          return lastKnownChatKey;
        }
        let charStable = String(ci);
        let chatStable = String(chi);
        let hasStableCharId = false;
        let hasStableChatId = false;
        let ch = null;
        if (typeof Risu.getCharacter === 'function') {
          try {
            ch = await Risu.getCharacter();
          } catch {}
        }
        if (!ch && typeof Risu.getCharacterFromIndex === 'function') {
          try {
            ch = await Risu.getCharacterFromIndex(ci);
          } catch {}
        }
        if (ch && (ch.chaId || ch.name)) {
          charStable = String(ch.chaId || fnv1aHex(ch.name));
          hasStableCharId = true;
          lastKnownCharName = String(ch.nickname || ch.name || '').trim();
        } else if (!ch) {
          lastKnownCharName = '';
        }
        if (ch && Array.isArray(ch.chats) && chi >= 0 && ch.chats[chi] && ch.chats[chi].id) {
          chatStable = String(ch.chats[chi].id);
          hasStableChatId = true;
        }
        if (!hasStableChatId && chi >= 0 && typeof Risu.getChatFromIndex === 'function') {
          try {
            const fetchedChat = await Risu.getChatFromIndex(ci, chi);
            if (fetchedChat && typeof fetchedChat === 'object' && fetchedChat.id) {
              chatStable = String(fetchedChat.id);
              hasStableChatId = true;
            }
          } catch {}
        }
        const nextKey = `${charStable}:${chatStable}`;
        const hasStableKey = hasStableCharId && hasStableChatId;
        if (nextKey !== lastKnownChatKey) {
          lastKnownChatObj = null;
          lastKnownChatObjKey = '';
        }
        cachedChatIdxPair = hasStableCharId ? pair : '';
        lastKnownChatKey = nextKey;
        lastKnownChatKeyHasStableId = hasStableKey;
        if (!hasStableKey) {
          addEphemeralAssistChatKey(nextKey);
        } else {
          ephemeralAssistChatKeys.delete(nextKey);
        }
        return lastKnownChatKey;
      } catch {
        return lastKnownChatKey || 'default';
      }
    }

    async function fetchLorebookEntriesSafe() {
      try {
        if (typeof Risu.getCurrentLorebookEntries === 'function') {
          const list = await Risu.getCurrentLorebookEntries();
          return Array.isArray(list) ? list : null;
        }
      } catch {}
      return null;
    }

    async function fetchCurrentChatObjSafe() {
      try {
        const ci = typeof Risu.getCurrentCharacterIndex === 'function' ? await Risu.getCurrentCharacterIndex() : -1;
        if (typeof ci !== 'number' || ci < 0) {
          lastKnownChatObj = null;
          lastKnownChatObjKey = '';
          return null;
        }
        const chi = typeof Risu.getCurrentChatIndex === 'function' ? await Risu.getCurrentChatIndex() : -1;
        if (typeof chi !== 'number' || chi < 0) {
          lastKnownChatObj = null;
          lastKnownChatObjKey = '';
          return null;
        }
        const curPair = `${ci}:${chi}`;
        // 방 전환 직후 getCurrentChatKey() 갱신 전에 호출된 경우 이전 방 요청으로 타 캐릭터 chatObj·이름이 새지 않도록 즉시 차단
        if (cachedChatIdxPair && cachedChatIdxPair !== curPair) {
          return null;
        }
        let chat = null;
        if (typeof Risu.getChatFromIndex === 'function') {
          try {
            const fetched = await Risu.getChatFromIndex(ci, chi);
            if (fetched && typeof fetched === 'object') {
              chat = fetched;
            }
          } catch {}
        }
        if (!chat) {
          let ch = null;
          if (typeof Risu.getCharacter === 'function') {
            try {
              ch = await Risu.getCharacter();
            } catch {}
          }
          if (!ch && typeof Risu.getCharacterFromIndex === 'function') {
            try {
              ch = await Risu.getCharacterFromIndex(ci);
            } catch {}
          }
          if (ch) {
            if (ch.nickname || ch.name) lastKnownCharName = String(ch.nickname || ch.name).trim();
            if (Array.isArray(ch.chats) && ch.chats[chi] && typeof ch.chats[chi] === 'object') {
              chat = ch.chats[chi];
            }
          }
        }
        if (chat) {
          // PocketRisu 미열람 채팅 _placeholder: true 는 불완전 객체이므로 chatKey·히스토리 소스로 오염시키지 않음
          if (chat._placeholder === true) {
            return null;
          }
          // 같은 (ci, chi) 인덱스에서 채팅 삭제/신규 생성으로 chat.id가 바뀐 경우만 chatKey 즉시 재동기화!
          if (cachedChatIdxPair === curPair && lastKnownChatKey && lastKnownChatKey !== 'default') {
            if (chat.id) {
              const colonIdx = lastKnownChatKey.indexOf(':');
              const curChatStable = colonIdx >= 0 ? lastKnownChatKey.slice(colonIdx + 1) : '';
              if (curChatStable !== String(chat.id)) {
                const charStable = colonIdx >= 0 ? lastKnownChatKey.slice(0, colonIdx) : String(ci);
                lastKnownChatKey = `${charStable}:${String(chat.id)}`;
                cachedChatIdxPair = curPair;
                lastKnownChatObj = null;
                lastKnownChatObjKey = '';
              }
              lastKnownChatKeyHasStableId = true;
              ephemeralAssistChatKeys.delete(lastKnownChatKey);
            } else {
              lastKnownChatKeyHasStableId = false;
              addEphemeralAssistChatKey(lastKnownChatKey);
            }
          }
          if (cachedChatIdxPair === curPair) {
            lastKnownChatObj = chat;
            lastKnownChatObjKey = lastKnownChatKey;
          }
          return chat;
        }
      } catch {}
      // 방 전환 후 실패 시 절대 이전 방의 chatObj를 반환하지 않음!
      return getScopedChatObj();
    }

    async function fetchRuntimeCbsHintsSafe() {
      const empty = { userName: '', modelHint: '', formatHint: '', maxContextHint: null };
      if (typeof Risu.parseRisuChat !== 'function') return empty;
      try {
        const sep = '\x1e';
        const raw = await Risu.parseRisuChat(
          `{{user}}${sep}{{model}}${sep}{{metadata::modelname}}${sep}{{metadata::modelformat}}${sep}{{maxcontext}}`
        );
        if (typeof raw !== 'string' || !raw.includes(sep)) return empty;
        const cleanVal = (v) => {
          const t = String(v ?? '').trim();
          if (!t || /^\{\{[^}]+\}\}$/.test(t)) return '';
          return t;
        };
        const parts = raw.split(sep);
        const userName = cleanVal(parts[0]);
        const modelId = cleanVal(parts[1]);
        const modelName = cleanVal(parts[2]);
        const formatHint = cleanVal(parts[3]);
        const maxCtxRaw = Number.parseInt(cleanVal(parts[4]), 10);
        const maxContextHint = Number.isFinite(maxCtxRaw) && maxCtxRaw >= 4096 ? maxCtxRaw : null;
        const nameFam = modelName ? classifyModelFamilyForAssist(modelName, 'unknown') : { confidence: 'unknown' };
        const idFam = modelId ? classifyModelFamilyForAssist(modelId, 'unknown') : { confidence: 'unknown' };
        const nameDefinitive = nameFam.confidence === 'known_gemini' || nameFam.confidence === 'known_non_gemini';
        const idDefinitive = idFam.confidence === 'known_gemini' || idFam.confidence === 'known_non_gemini';
        const hints = {
          userName,
          modelHint: nameDefinitive ? modelName : idDefinitive ? modelId : modelName || modelId,
          formatHint,
          maxContextHint,
        };
        lastKnownRuntimeHints = hints;
        return hints;
      } catch {
        return lastKnownRuntimeHints || empty;
      }
    }

    async function checkLuchanLeaseActiveSafe(chatObj) {
      const chatId = typeof chatObj?.id === 'string' ? chatObj.id.trim() : '';
      if (!chatId || !Risu.safeLocalStorage || typeof Risu.safeLocalStorage.getItem !== 'function') {
        return false;
      }
      try {
        const raw = await Risu.safeLocalStorage.getItem(`${LUCHAN_LEASE_KEY_PREFIX}${chatId}`);
        const lease = safeJsonParse(raw);
        if (lease && typeof lease === 'object' && lease.tabId && Number.isFinite(Number(lease.ts))) {
          return Date.now() - Number(lease.ts) < LUCHAN_LEASE_TTL_MS;
        }
      } catch {}
      return false;
    }

    function hasAssistStateChanged(prevState, nextState) {
      if (!prevState) return true;
      const stripTs = (s) => ({
        loreLedger: s.loreLedger || [],
        volatileLoreKeys: s.volatileLoreKeys || [],
        loreKeyChangeCounts: s.loreKeyChangeCounts || {},
        staticAnchorLedger: s.staticAnchorLedger || [],
        volatileStaticAnchorKeys: s.volatileStaticAnchorKeys || [],
        staticAnchorChangeCounts: s.staticAnchorChangeCounts || {},
        staticTailCandidates: s.staticTailCandidates || {},
        systemPromotionState: s.systemPromotionState || null,
        baselinePreChatHashes: s.baselinePreChatHashes || null,
        postChatSystemHashes: s.postChatSystemHashes || [],
        postSystemBaselined: Boolean(s.postSystemBaselined),
        frozenSystemBlocks: s.frozenSystemBlocks || null,
        ltmFrozenSlots: Object.fromEntries(
          Object.entries(s.ltmFrozenSlots || {}).map(([k, v]) => [
            k,
            {
              baselineHash: fullHashWithLen(v?.baselineText || ''),
              itemCount: v?.itemCount || 0,
              turnsSinceBaseline: v?.turnsSinceBaseline || 0,
            },
          ])
        ),
        alwaysLoreTracker: Object.fromEntries(
          Object.entries(s.alwaysLoreTracker || {}).map(([k, v]) => [
            k,
            {
              state: v?.state || 'observed',
              baselineHash: v?.baselineHash || '',
              lastHash: v?.lastHash || '',
              turnsSinceBaseline: v?.turnsSinceBaseline || 0,
              estTokens: v?.estTokens || 0,
            },
          ])
        ),
        frozenAlwaysLore: Object.fromEntries(
          Object.entries(s.frozenAlwaysLore || {}).map(([k, v]) => [
            k,
            {
              baselineHash: v?.baselineHash || fullHashWithLen(v?.baselineText || ''),
              turnsSinceBaseline: v?.turnsSinceBaseline || 0,
            },
          ])
        ),
        preSysSlotTracker: s.preSysSlotTracker || [],
        sys0SuffixTracker: s.sys0SuffixTracker
          ? {
              prefixLen: s.sys0SuffixTracker.prefixLen || 0,
              prefixHash: s.sys0SuffixTracker.prefixHash || '',
              prevSuffixHash: s.sys0SuffixTracker.prevSuffixHash || '',
              confirmCount: s.sys0SuffixTracker.confirmCount || 0,
              tailBaseLen: s.sys0SuffixTracker.tailBaseLen || 0,
              tailBaseHash: s.sys0SuffixTracker.tailBaseHash || '',
              prevTextHash: s.sys0SuffixTracker.prevText ? fullHashWithLen(s.sys0SuffixTracker.prevText) : '',
            }
          : null,
        lastObservedTurnId: s.lastObservedTurnId || null,
        windowStartChatId: s.windowStartChatId || null,
        windowStartChatIndex: s.windowStartChatIndex ?? null,
        inferredCeilingTokens: s.inferredCeilingTokens ?? null,
        prevTotalBeforeTokens: s.prevTotalBeforeTokens ?? null,
        prevChatIds: s.prevChatIds || [],
        prevFirstChatId: s.prevFirstChatId || null,
        prevChatCount: s.prevChatCount || 0,
        prevLastChatId: s.prevLastChatId || null,
      });
      return JSON.stringify(stripTs(prevState)) !== JSON.stringify(stripTs(nextState));
    }

    async function withSafePermissionPrompt(fn) {
      const wasOpen = isDashboardOpen;
      if (wasOpen && typeof Risu.hideContainer === 'function') {
        try {
          await Risu.hideContainer();
        } catch {}
      }
      try {
        return await fn();
      } finally {
        if (wasOpen && isDashboardOpen && !isUnloaded && typeof Risu.showContainer === 'function') {
          try {
            await Risu.showContainer('fullscreen');
          } catch {}
        }
      }
    }

    async function getAssistStorageBackend() {
      if (Risu.pluginStorage && typeof Risu.pluginStorage.getItem === 'function' && typeof Risu.pluginStorage.setItem === 'function') {
        return Risu.pluginStorage;
      }
      return await loadLocalStore();
    }

    async function loadAssistStorage() {
      try {
        const stg = await getAssistStorageBackend();
        if (!stg || typeof stg.getItem !== 'function') {
          assistStorageLoadFailed = false;
          assistStorageError = '';
          return;
        }
        const raw = await stg.getItem(STORAGE_KEY_ASSIST);
        if (raw == null || raw === '') {
          assistStorageLoadFailed = false;
          assistStorageError = '';
          return;
        }
        let parsed = null;
        if (typeof raw === 'string') {
          try {
            parsed = JSON.parse(raw);
          } catch (parseErr) {
            assistStorageLoadFailed = true;
            assistStorageError = '보정 저장소 JSON이 손상되어 자동 덮어쓰기를 차단했습니다.';
            assistConfig = createDefaultAssistConfig();
            return;
          }
        } else if (typeof raw === 'object' && !Array.isArray(raw)) {
          parsed = raw;
        } else {
          assistStorageLoadFailed = true;
          assistStorageError = '보정 저장소 형식이 올바르지 않아 자동 덮어쓰기를 차단했습니다.';
          assistConfig = createDefaultAssistConfig();
          return;
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          assistStorageLoadFailed = true;
          assistStorageError = '보정 저장소 구조가 손상되어 자동 덮어쓰기를 차단했습니다.';
          assistConfig = createDefaultAssistConfig();
          return;
        }
        if (
          parsed.schemaVersion !== undefined &&
          (typeof parsed.schemaVersion !== 'number' ||
            !Number.isInteger(parsed.schemaVersion) ||
            parsed.schemaVersion < 1 ||
            parsed.schemaVersion > 2)
        ) {
          assistStorageLoadFailed = true;
          assistStorageError = `지원하지 않는 보정 저장소 버전(schemaVersion=${safeSlice(String(parsed.schemaVersion), 16)})이 감지되어 자동 덮어쓰기를 차단했습니다.`;
          assistConfig = createDefaultAssistConfig();
          return;
        }
        const invalidConfigField =
          parsed.config !== undefined && (!parsed.config || typeof parsed.config !== 'object' || Array.isArray(parsed.config));
        const invalidStatesField =
          parsed.chatStates !== undefined &&
          (!parsed.chatStates || typeof parsed.chatStates !== 'object' || Array.isArray(parsed.chatStates));
        if (invalidConfigField || invalidStatesField) {
          assistStorageLoadFailed = true;
          assistStorageError = '보정 저장소 내부 구조(config/chatStates)가 손상되어 자동 덮어쓰기를 차단했습니다.';
          assistConfig = createDefaultAssistConfig();
          return;
        }
        assistConfig = normalizeAssistConfig(parsed.config || parsed);
        assistChatStates = new Map();
        const rawStates = parsed.chatStates && typeof parsed.chatStates === 'object' ? parsed.chatStates : {};
        for (const [k, v] of Object.entries(rawStates)) {
          if (k && v && typeof v === 'object') {
            setLru(assistChatStates, k, normalizeChatAssistState(v), MAX_ASSIST_CHATS);
          }
        }
        assistStorageLoadFailed = false;
        assistStorageError = '';
      } catch (err) {
        assistStorageLoadFailed = true;
        assistStorageError = safeSlice(
          redactSensitiveText(err && err.message ? String(err.message) : '보정 저장소 읽기 실패'),
          140
        );
        assistConfig = createDefaultAssistConfig();
      }
    }

    function saveAssistStorage(opts) {
      if (assistStorageLoadFailed && !opts?.forceReset) {
        return Promise.resolve(false);
      }
      const run = async () => {
        try {
          const stg = await getAssistStorageBackend();
          if (!stg || typeof stg.setItem !== 'function') return false;
          const persistableStates = new Map();
          for (const [k, v] of assistChatStates.entries()) {
            if (!ephemeralAssistChatKeys.has(k)) {
              persistableStates.set(k, v);
            }
          }
          const normalizedCfg = normalizeAssistConfig(assistConfig);
          const overheadBytes = utf8ByteLength(
            JSON.stringify({ schemaVersion: 1, config: normalizedCfg, chatStates: {} })
          );
          let ok = false;
          for (const capBytes of [MAX_ASSIST_STORAGE_BYTES, FALLBACK_ASSIST_STORAGE_BYTES]) {
            const payload = {
              schemaVersion: 1,
              config: normalizedCfg,
              chatStates: trimAssistStateMapForStorage(persistableStates, Math.max(8192, capBytes - overheadBytes)),
            };
            try {
              const written = await stg.setItem(STORAGE_KEY_ASSIST, JSON.stringify(payload));
              if (written !== false) { ok = true; break; }
            } catch {}
          }
          if (!ok) return false;
          if (opts?.forceReset) {
            assistStorageLoadFailed = false;
            assistStorageError = '';
          }
          return true;
        } catch {
          return false;
        }
      };
      assistSaveChain = assistSaveChain.then(run, run);
      return assistSaveChain;
    }

    function recordAssistTelemetry(chatKey, tel) {
      if (!tel || typeof tel !== 'object') return;
      const ck = String(chatKey || tel.chatKey || lastKnownChatKey || 'default');
      assistLastTelemetry = tel;
      setLru(assistLastTelemetryByChat, ck, tel, MAX_ASSIST_CHATS);
      const compact = compactAssistTelemetryForHistory({ ...tel, chatKey: ck });
      if (compact) {
        const prev = assistTelemetryHistoryByChat.get(ck) || [];
        const next = [compact, ...prev].slice(0, MAX_ASSIST_TELEMETRY_HISTORY);
        setLru(assistTelemetryHistoryByChat, ck, next, MAX_ASSIST_CHATS);
      }
    }

    function getScopedAssistTelemetry(chatKey) {
      const ck = String(chatKey || lastKnownChatKey || 'default');
      if (assistLastTelemetryByChat.has(ck)) return assistLastTelemetryByChat.get(ck);
      if (assistLastTelemetry && assistLastTelemetry.chatKey === ck) return assistLastTelemetry;
      return null;
    }

    function getScopedAssistTelemetryHistory(chatKey) {
      const ck = String(chatKey || lastKnownChatKey || 'default');
      const list = assistTelemetryHistoryByChat.get(ck);
      if (Array.isArray(list) && list.length > 0) return list;
      const single = getScopedAssistTelemetry(ck);
      if (single) {
        const compact = compactAssistTelemetryForHistory(single);
        return compact ? [compact] : [];
      }
      // 현재 키가 default이거나 이력이 비어 있으면 최신 다른 채팅 이력을 명시적 스코프 라벨과 함께 폴백 반환
      let bestKey = '';
      let bestList = null;
      let bestTs = -1;
      for (const [k, arr] of assistTelemetryHistoryByChat.entries()) {
        if (!Array.isArray(arr) || arr.length === 0) continue;
        const ts = Number(arr[0]?.ts) || 0;
        if (ts > bestTs) {
          bestTs = ts;
          bestKey = k;
          bestList = arr;
        }
      }
      if (bestList && bestList.length > 0) {
        const scopeLabel = `다른 채팅 이력 폴백:${bestKey}`;
        return bestList.map((item) => ({ ...item, scopeFallbackLabel: scopeLabel }));
      }
      if (assistLastTelemetry) {
        const compact = compactAssistTelemetryForHistory(assistLastTelemetry);
        if (compact) {
          return [{ ...compact, scopeFallbackLabel: `다른 채팅 이력 폴백:${compact.chatKey || 'unknown'}` }];
        }
      }
      return [];
    }

    function buildAssistExportSummary() {
      return formatAssistExportSummary(assistConfig, assistPriorityState, getScopedAssistTelemetry(lastKnownChatKey));
    }

    function clearPrioritySettleTimers() {
      for (const id of prioritySettleTimers.splice(0)) {
        clearTimeout(id);
        pendingTimers.delete(id);
      }
    }

    async function promoteAssistReplacerToTail(reason, opts) {
      if (isUnloaded || !assistConfig.enabled || !assistReplacerFn) {
        return { ok: false, reason: 'inactive' };
      }
      if (store.permissionState.replacer !== 'granted') {
        return { ok: false, reason: 'no_permission' };
      }
      if (typeof Risu.removeRisuReplacer !== 'function' || typeof Risu.addRisuReplacer !== 'function') {
        assistPriorityState.status = 'unavailable';
        assistPriorityState.lastDetail = '현재 호스트가 removeRisuReplacer를 지원하지 않습니다.';
        return { ok: false, reason: 'unavailable' };
      }
      const force = Boolean(opts?.force);
      const maxCap = force ? MAX_PRIORITY_PROMOTIONS_PER_SESSION + 8 : MAX_PRIORITY_PROMOTIONS_PER_SESSION;
      if (assistPriorityState.promotions >= maxCap) {
        return { ok: false, reason: 'cap_reached' };
      }
      const now = Date.now();
      if (!force && assistPriorityState.lastPromotedAt > 0 && now - assistPriorityState.lastPromotedAt < PRIORITY_PROMOTE_COOLDOWN_MS) {
        return { ok: false, reason: 'cooldown' };
      }
      if (priorityPromoteInFlight) {
        if (reason === 'inflight_tail_yield') {
          return { ok: false, reason: 'busy' };
        }
        return await priorityPromoteInFlight;
      }
      if (reason !== 'inflight_tail_yield' && assistReplacerActiveCount > 0) {
        return { ok: false, reason: 'request_in_flight' };
      }

      const myEpoch = assistToggleEpoch;
      let taskRef = null;
      taskRef = (async () => {
        // 마이크로태스크 경계로 넘겨 priorityPromoteInFlight 할당이 첫 호스트 IPC보다 항상 선행되도록 보장
        await Promise.resolve();
        const fn = assistReplacerFn;
        if (!fn || isUnloaded || !assistConfig.enabled || myEpoch !== assistToggleEpoch) {
          return { ok: false, reason: 'aborted' };
        }
        let removedFromHost = false;
        const isAborted = () => isUnloaded || !assistConfig.enabled || myEpoch !== assistToggleEpoch;
        const cleanupAbortedRegistration = async (resVal) => {
          if (resVal !== false && resVal !== null) {
            try {
              await Risu.removeRisuReplacer('beforeRequest', fn);
            } catch {}
          }
          removedFromHost = false;
          if (assistReplacerFn === fn) assistReplacerFn = null;
          return { ok: false, reason: 'aborted' };
        };
        const isRegDenied = async (resVal) => {
          if (resVal === false || resVal === null) return true;
          if (resVal === undefined && typeof Risu.requestPluginPermission === 'function') {
            try {
              const reqPerm = () => Risu.requestPluginPermission('replacer');
              const granted = isDashboardOpen ? await withSafePermissionPrompt(reqPerm) : await reqPerm();
              if (granted === false) return true;
            } catch {}
          }
          return false;
        };
        const disableAssistOnHookLoss = async (detail, lossOpts) => {
          if (assistReplacerFn === fn) assistReplacerFn = null;
          if (lossOpts?.denied) store.permissionState.replacer = 'denied';
          assistPriorityState.status = 'unavailable';
          assistPriorityState.lastDetail = detail;
          assistConfig.enabled = false;
          clearPrioritySettleTimers();
          pendingInFlightYield = null;
          inFlightYieldArmed = false;
          lastAssistEmitSnapByChat.clear();
          lastBeforeRequestHintByChat.clear();
          try {
            await saveAssistStorage();
          } catch {}
          if (isDashboardOpen) renderDashboard();
        };
        try {
          // 공식 RisuAI v3.0 factory.ts는 동일 함수 객체(fn)에 동일 callback ID & 호스트 wrapper를 매핑하므로
          // removeRisuReplacer(fn) -> addRisuReplacer(fn)은 Set(pluginV2.replacerbeforeRequest)의 맨 끝으로 결정론적 이동!
          await Risu.removeRisuReplacer('beforeRequest', fn);
          removedFromHost = true;
          if (isAborted()) {
            if (assistReplacerFn === fn) assistReplacerFn = null;
            return { ok: false, reason: 'aborted' };
          }
          let regRes = await Risu.addRisuReplacer('beforeRequest', fn);
          if (isAborted()) {
            return await cleanupAbortedRegistration(regRes);
          }
          let regDenied = await isRegDenied(regRes);
          if (isAborted()) {
            return await cleanupAbortedRegistration(regDenied ? false : regRes);
          }
          if (regDenied) {
            // 1회 재시도 후에도 거부되면 좀비 enabled 상태 즉시 정리!
            try {
              regRes = await Risu.addRisuReplacer('beforeRequest', fn);
              if (isAborted()) {
                return await cleanupAbortedRegistration(regRes);
              }
              regDenied = await isRegDenied(regRes);
              if (isAborted()) {
                return await cleanupAbortedRegistration(regDenied ? false : regRes);
              }
            } catch {
              if (isAborted()) {
                return await cleanupAbortedRegistration(false);
              }
              regDenied = true;
            }
          }
          if (regDenied) {
            await disableAssistOnHookLoss('재배치 중 replacer 권한이 거부되어 캐시 보정이 안전 중지되었습니다.', {
              denied: true,
            });
            return { ok: false, reason: 'denied' };
          }
          removedFromHost = false;
          if (isAborted()) {
            return await cleanupAbortedRegistration(regRes);
          }
          assistPriorityState.promotions += 1;
          assistPriorityState.lastPromotedAt = Date.now();
          assistPriorityState.lastReason = String(reason || 'manual');
          if (reason === 'fetchlog_drift') {
            assistPriorityState.status = 'promoted_on_drift';
          } else if (assistPriorityState.status !== 'yield_verified') {
            assistPriorityState.status = 'settled';
          }
          return { ok: true, promotions: assistPriorityState.promotions };
        } catch (err) {
          const errDetail = safeSlice(
            redactSensitiveText(err && err.message ? String(err.message) : '우선순위 재배치 실패'),
            120
          );
          let recoveryDenied = false;
          // remove 이후 add 실패 시 좀비 상태(훅 증발) 차단: 1회 복구 시도(isRegDenied 포함) 후 실패하면 안전 중지!
          if (removedFromHost && !isAborted()) {
            try {
              const recovered = await Risu.addRisuReplacer('beforeRequest', fn);
              if (isAborted()) {
                return await cleanupAbortedRegistration(recovered);
              }
              recoveryDenied = await isRegDenied(recovered);
              if (isAborted()) {
                return await cleanupAbortedRegistration(recoveryDenied ? false : recovered);
              }
              if (!recoveryDenied) {
                removedFromHost = false;
              }
            } catch {
              if (isAborted()) {
                return await cleanupAbortedRegistration(false);
              }
            }
          }
          if (removedFromHost) {
            const detail = recoveryDenied
              ? '재배치 복구 중 replacer 권한이 거부되어 캐시 보정이 안전 중지되었습니다.'
              : `${errDetail} — 훅 복구에 실패해 캐시 보정이 안전 중지되었습니다.`;
            await disableAssistOnHookLoss(detail, { denied: recoveryDenied });
            return { ok: false, reason: recoveryDenied ? 'denied' : 'error' };
          }
          assistPriorityState.lastDetail = errDetail;
          return { ok: false, reason: 'error' };
        } finally {
          if (priorityPromoteInFlight === taskRef) {
            priorityPromoteInFlight = null;
          }
        }
      })();
      priorityPromoteInFlight = taskRef;
      return await taskRef;
    }

    function scheduleStartupPrioritySettle() {
      clearPrioritySettleTimers();
      if (isUnloaded || !assistConfig.enabled || !assistReplacerFn) return;
      if (typeof Risu.removeRisuReplacer !== 'function') {
        assistPriorityState.status = 'unavailable';
        return;
      }
      const delays = [2500, 6500];
      for (let i = 0; i < delays.length; i++) {
        const idx = i + 1;
        const tid = scheduleTimer(async () => {
          if (isUnloaded || !assistConfig.enabled || !assistReplacerFn) return;
          const res = await promoteAssistReplacerToTail(`startup_settle_${idx}`, { force: idx === 2 });
          if (res.ok) {
            assistPriorityState.lastDetail = `부팅 안정화 #${idx} 완료 — 다른 LTM 플러그인 뒤에 배치됨`;
            if (isDashboardOpen && activeTab === 'assist') renderDashboard();
          }
        }, delays[i]);
        if (tid != null) prioritySettleTimers.push(tid);
      }
    }

    async function unregisterAssistReplacer() {
      clearPrioritySettleTimers();
      pendingInFlightYield = null;
      inFlightYieldArmed = false;
      lastAssistEmitSnapByChat.clear();
      lastBeforeRequestHintByChat.clear();
      if (!assistReplacerFn) return;
      const fn = assistReplacerFn;
      assistReplacerFn = null;
      if (typeof Risu.removeRisuReplacer === 'function') {
        try {
          await Risu.removeRisuReplacer('beforeRequest', fn);
        } catch {}
      }
    }

    async function handleBeforeRequest(messages, type) {
      // 최상위 fail-safe passthrough: 어떤 예외·비활성 상태에서도 원본 messages 100% 그대로 반환!
      if (isUnloaded || !assistConfig.enabled || type !== 'model' || !Array.isArray(messages) || messages.length === 0) {
        return messages;
      }
      assistReplacerActiveCount++;
      let reqChatKey = lastKnownChatKey || 'default';
      let prevHadState = false;
      let prevChatState = null;
      let stateCommitted = false;
      try {
        // [옵트인 실험적] 공식 RisuAI live Set 2-Pass 즉시 양보:
        // 다른 LTM 플러그인이 안쨩 뒤에 있으면 1회 remove->add로 맨 뒤로 양보해 같은 턴 Pass 2에서 후행 LTM 결과까지 처리!
        // 단, 백그라운드 보조 플러그인 등 passthrough 요청은 pendingInFlightYield를 소비·장전하지 않음!
        const earlyConflict = detectAssistConflict(messages, { type });
        if (!earlyConflict.passthrough) {
          const rawCharsNow = messages.reduce(
            (acc, m) => acc + (typeof m?.content === 'string' ? m.content.length : flattenContentValue(m?.content).text.length),
            0
          );
          let curLastUserMemo = '';
          let curLastUserText = '';
          for (let i = messages.length - 1; i >= 0; i--) {
            if (messages[i] && messages[i].role === 'user') {
              curLastUserMemo = typeof messages[i].memo === 'string' ? messages[i].memo : '';
              curLastUserText =
                typeof messages[i].content === 'string'
                  ? messages[i].content
                  : flattenContentValue(messages[i].content).text;
              break;
            }
          }
          const curLastUserTail = curLastUserText.trim().slice(-80);
          if (pendingInFlightYield) {
            const prevYield = pendingInFlightYield;
            pendingInFlightYield = null;
            const elapsed = Date.now() - prevYield.ts;
            const sameUserMemo = Boolean(prevYield.lastUserMemo && curLastUserMemo && prevYield.lastUserMemo === curLastUserMemo);
            const sameUserTail = Boolean(prevYield.lastUserTail && curLastUserText.includes(prevYield.lastUserTail));
            // 느린 LTM 플러그인(HypaPlus/JevArchive/LIBRA 임베딩·리랭킹 최대 40~60초)의 Pass 2를 허용하되,
            // 새 턴은 sameUserMemo/Tail 불일치로, 빠른 리롤은 output/input 훅의 pendingInFlightYield 확정으로 즉시 스냅샷 판별!
            const sameTurnPass2 = elapsed <= 60000 && (sameUserMemo || sameUserTail || (!prevYield.lastUserMemo && !prevYield.lastUserTail));
            if (sameTurnPass2) {
              // Pass 2 동일 턴 즉시 도착 -> live Set 2-Pass 동작 확인!
              const changedBetweenPasses = messages.length !== prevYield.len || rawCharsNow !== prevYield.chars;
              if (changedBetweenPasses) {
                assistPriorityState.overtookOtherPlugins = true;
                assistPriorityState.lastDetail = `2-Pass 양보 성공 — 후행 LTM 플러그인(+${Math.max(0, rawCharsNow - prevYield.chars)}자) 실행 후 보정 완료`;
              } else {
                assistPriorityState.lastDetail = '2-Pass 양보 검증 완료 — 현재 맨 뒤 실행 순서 유지 중';
              }
              assistPriorityState.status = 'yield_verified';
            } else {
              // 직전 양보에서 같은 턴 Pass 2가 호출되지 않음(새 턴 진입 또는 15초 초과) -> 호스트가 스냅샷 복사 순회 방식임 -> 자동 비활성화!
              assistPriorityState.hostSnapshotIteration = true;
              assistPriorityState.lastDetail = '호스트 스냅샷 순회 감지 — 지연 재배치 모드로 자동 전환됨';
            }
          } else if (
            assistConfig.inFlightTailYield &&
            inFlightYieldArmed &&
            !assistPriorityState.hostSnapshotIteration &&
            assistReplacerFn &&
            store.permissionState.replacer === 'granted' &&
            typeof Risu.removeRisuReplacer === 'function' &&
            assistPriorityState.promotions < MAX_PRIORITY_PROMOTIONS_PER_SESSION
          ) {
            inFlightYieldArmed = false;
            const yRes = await promoteAssistReplacerToTail('inflight_tail_yield', { force: true });
            if (yRes.ok) {
              lastAssistEmitSnapByChat.clear();
              const baselineMain = store.mainHistory.find((e) => e && e.isLikelyMain && e.laneKind !== 'plugin' && !e.isError);
              pendingInFlightYield = {
                ts: Date.now(),
                len: messages.length,
                chars: rawCharsNow,
                lastUserMemo: curLastUserMemo,
                lastUserTail: curLastUserTail,
                baselineMainId: baselineMain?.id || '',
              };
              return messages;
            }
          }
        }

        // 전송당 1회 forceRefresh로 동일 (ci, chi) 인덱스 내 캐릭터 삭제·재배치 시 charStable/lastKnownCharName 즉시 동기화
        const refreshedKey = await getCurrentChatKey({ forceRefresh: true });
        if (isUnloaded || !assistConfig.enabled) return messages;
        reqChatKey = refreshedKey || lastKnownChatKey || 'default';
        const reqChatIdxPair = cachedChatIdxPair;
        const reqCharPrefix = reqChatKey.includes(':') ? reqChatKey.slice(0, reqChatKey.indexOf(':')) : '';
        let reqCharName = lastKnownCharName;
        let reqHasStableId = Boolean(lastKnownChatKeyHasStableId);
        let chatObj = await fetchCurrentChatObjSafe();
        if (isUnloaded || !assistConfig.enabled) return messages;
        // 동일 캐릭터·채팅 인덱스 내 chat.id 갱신만 반영(다른 방 전환 재진입 오염 차단)
        if (
          reqChatIdxPair &&
          cachedChatIdxPair === reqChatIdxPair &&
          lastKnownChatKey &&
          lastKnownChatKey !== 'default' &&
          (!reqCharPrefix || lastKnownChatKey.startsWith(`${reqCharPrefix}:`))
        ) {
          reqChatKey = lastKnownChatKey;
          reqCharName = lastKnownCharName;
          reqHasStableId = Boolean(lastKnownChatKeyHasStableId);
        } else if (reqChatIdxPair && cachedChatIdxPair !== reqChatIdxPair) {
          chatObj = null;
        }
        const cbsHints = await fetchRuntimeCbsHintsSafe();
        if (isUnloaded || !assistConfig.enabled) return messages;
        const luchanLeaseActive = await checkLuchanLeaseActiveSafe(chatObj);
        if (isUnloaded || !assistConfig.enabled) return messages;
        const modelCtx = resolveAssistModelContext(store, reqChatKey, chatObj, cbsHints);
        const needLore = Boolean(assistConfig.modules.lorebookAnchor || assistConfig.modules.tailRelocation);
        const lorebookEntries = needLore ? await fetchLorebookEntriesSafe() : null;
        if (isUnloaded || !assistConfig.enabled) return messages;
        const parseRisuChatBound =
          typeof Risu.parseRisuChat === 'function' ? (t, o) => Risu.parseRisuChat(t, o) : null;
        const cbsEvalStats =
          needLore && Array.isArray(lorebookEntries) && lorebookEntries.length > 0
            ? await evaluateCbsLorebooksSafe(lorebookEntries, parseRisuChatBound, {
                charName: reqCharName,
                userName: cbsHints.userName || '',
              })
            : null;
        if (isUnloaded || !assistConfig.enabled) return messages;

        prevHadState = assistChatStates.has(reqChatKey);
        prevChatState = prevHadState ? assistChatStates.get(reqChatKey) : createEmptyChatAssistState();
        const res = applyImplicitCacheAssist(messages, {
          type,
          chatKey: reqChatKey,
          assistConfig,
          chatState: prevChatState,
          modelCtx,
          chatObj,
          lorebookEntries,
          evaluatedLoreMap: cbsEvalStats?.evaluatedMap || null,
          cbsEvalStats,
          charName: reqCharName,
          userName: cbsHints.userName || '',
          luchanLeaseActive,
          nowMs: Date.now(),
        });

        const finalMessages = res.modified ? res.messages : messages;
        // 보조 플러그인 프롬프트(aux_plugin_prompt)는 메인 텔레메트리·링 버퍼·화이트리스트 힌트를 오염시키지 않도록 완전 격리!
        if (res.telemetry.reason !== 'aux_plugin_prompt') {
          recordAssistTelemetry(reqChatKey, res.telemetry);
          const emitSig = buildBeforeRequestMainFingerprint(finalMessages);
          const hintStr = cbsHints && typeof cbsHints.modelHint === 'string' ? cbsHints.modelHint.trim() : '';
          if (hintStr || emitSig) {
            setLru(
              lastBeforeRequestHintByChat,
              reqChatKey,
              {
                modelHint: hintStr,
                formatHint: cbsHints?.formatHint || '',
                ts: Date.now(),
                consumedSlotId: '',
                emitSig,
              },
              MAX_ASSIST_CHATS
            );
          } else {
            lastBeforeRequestHintByChat.delete(reqChatKey);
          }
        }
        if (res.telemetry.status === 'applied' || res.telemetry.status === 'noop') {
          const emitSnap = buildAssistEmitFingerprint(finalMessages, {
            ts: Date.now(),
            chatKey: reqChatKey,
            customRules: assistConfig.customLtmRules,
          });
          setLru(lastAssistEmitSnapByChat, reqChatKey, emitSnap, 4);
          const stateChanged = !prevHadState || hasAssistStateChanged(prevChatState, res.nextChatState);
          setLru(assistChatStates, reqChatKey, res.nextChatState, MAX_ASSIST_CHATS);
          stateCommitted = true;
          if (stateChanged && reqHasStableId) {
            try {
              await saveAssistStorage();
            } catch (saveErr) {
              console.warn(`[${PLUGIN_ID}] saveAssistStorage failed:`, saveErr);
            }
          }
        } else if (res.telemetry.reason !== 'aux_plugin_prompt') {
          lastAssistEmitSnapByChat.delete(reqChatKey);
        }
        return finalMessages;
      } catch (err) {
        if (stateCommitted) {
          if (prevHadState) {
            setLru(assistChatStates, reqChatKey, prevChatState, MAX_ASSIST_CHATS);
          } else {
            assistChatStates.delete(reqChatKey);
          }
        }
        const errTel = {
          ts: Date.now(),
          chatKey: reqChatKey || 'default',
          status: 'error',
          reason: 'runtime_exception_passthrough',
          label: '런타임 예외 발생 — 원본 100% 패스스루',
          error: safeSlice(redactSensitiveText(err && err.message ? String(err.message) : String(err || '')), 160),
        };
        lastAssistEmitSnapByChat.delete(errTel.chatKey);
        recordAssistTelemetry(errTel.chatKey, errTel);
        return messages;
      } finally {
        assistReplacerActiveCount = Math.max(0, assistReplacerActiveCount - 1);
      }
    }

    async function registerAssistReplacer(opts) {
      if (isUnloaded || !assistConfig.enabled) {
        return { ok: false, reason: 'disabled' };
      }
      if (assistReplacerFn) {
        store.permissionState.replacer = 'granted';
        return { ok: true, already: true };
      }
      while (assistRegisterInFlight) {
        if (assistRegisterInFlightEpoch === assistToggleEpoch) {
          return await assistRegisterInFlight;
        }
        // 이전 에포크(ON -> OFF -> ON)의 만료 등록이 끝나길 기다린 뒤 현재 에포크로 새 등록 진행
        try {
          await assistRegisterInFlight;
        } catch {}
        if (isUnloaded || !assistConfig.enabled) {
          return { ok: false, reason: 'disabled' };
        }
        if (assistReplacerFn) {
          store.permissionState.replacer = 'granted';
          return { ok: true, already: true };
        }
      }
      if (typeof Risu.addRisuReplacer !== 'function') {
        store.permissionState.replacer = 'unavailable';
        return { ok: false, reason: 'unavailable' };
      }

      const myEpoch = assistToggleEpoch;
      const doRegister = async () => {
        if (typeof Risu.requestPluginPermission === 'function') {
          const perm = await Risu.requestPluginPermission('replacer');
          if (perm === false || perm === null) {
            store.permissionState.replacer = 'denied';
            return { ok: false, reason: 'denied' };
          }
        }
        if (isUnloaded || !assistConfig.enabled || myEpoch !== assistToggleEpoch) {
          return { ok: false, reason: 'aborted' };
        }
        const fn = (messages, type) => handleBeforeRequest(messages, type);
        const regRes = await Risu.addRisuReplacer('beforeRequest', fn);
        if (regRes === false || regRes === null) {
          store.permissionState.replacer = 'denied';
          return { ok: false, reason: 'denied' };
        }
        if (isUnloaded || !assistConfig.enabled || myEpoch !== assistToggleEpoch || assistReplacerFn) {
          if (typeof Risu.removeRisuReplacer === 'function') {
            try {
              await Risu.removeRisuReplacer('beforeRequest', fn);
            } catch {}
          }
          return assistReplacerFn && assistConfig.enabled && myEpoch === assistToggleEpoch
            ? { ok: true, already: true }
            : { ok: false, reason: 'aborted' };
        }
        assistReplacerFn = fn;
        store.permissionState.replacer = 'granted';
        if (assistPriorityState.status === 'idle') {
          assistPriorityState.status = 'settled';
          assistPriorityState.lastDetail = 'beforeRequest 훅이 현재 대기열 맨 뒤에 등록됨';
        }
        return { ok: true };
      };

      const task = (async () => {
        try {
          return opts?.interactive ? await withSafePermissionPrompt(doRegister) : await doRegister();
        } catch (err) {
          store.permissionState.replacer = 'denied';
          return {
            ok: false,
            reason: 'denied',
            error: safeSlice(redactSensitiveText(err && err.message ? String(err.message) : ''), 140),
          };
        } finally {
          if (assistRegisterInFlight === task) {
            assistRegisterInFlight = null;
            assistRegisterInFlightEpoch = -1;
          }
        }
      })();
      assistRegisterInFlightEpoch = myEpoch;
      assistRegisterInFlight = task;
      return await task;
    }

    async function setAssistMasterEnabled(nextEnabled, opts) {
      if (nextEnabled) {
        if (assistStorageLoadFailed) {
          showTempToast('보정 저장소가 손상 상태입니다. 먼저 [손상된 보정 저장소 초기화]를 눌러 주세요.');
          renderDashboard();
          return false;
        }
        const myEpoch = assistToggleEpoch;
        assistConfig.enabled = true;
        if (opts?.enableModule && Object.prototype.hasOwnProperty.call(assistConfig.modules, opts.enableModule)) {
          assistConfig.modules[opts.enableModule] = true;
        }
        const reg = await registerAssistReplacer({ interactive: opts?.interactive !== false });
        if (myEpoch !== assistToggleEpoch || isUnloaded) {
          return false;
        }
        if (!reg.ok) {
          assistConfig.enabled = false;
          await saveAssistStorage();
          renderDashboard({ resetScroll: Boolean(opts?.resetScroll) });
          if (reg.reason !== 'aborted') {
            showTempToast(
              reg.reason === 'unavailable'
                ? '현재 환경에서 beforeRequest(addRisuReplacer) API를 지원하지 않습니다.'
                : 'replacer 권한이 거부되어 캐시 보정을 켤 수 없습니다. 감시 기능은 계속 정상 작동합니다.'
            );
          }
          return false;
        }
        if (assistConfig.inFlightTailYield && !assistPriorityState.hostSnapshotIteration) {
          inFlightYieldArmed = true;
        }
        await saveAssistStorage();
        try {
          await getCurrentChatKey({ forceRefresh: true });
          await fetchCurrentChatObjSafe();
          await fetchRuntimeCbsHintsSafe();
        } catch {}
        if (myEpoch !== assistToggleEpoch || isUnloaded) return false;
        renderDashboard({ resetScroll: Boolean(opts?.resetScroll) });
        return true;
      }

      assistToggleEpoch++;
      assistConfig.enabled = false;
      await unregisterAssistReplacer();
      await saveAssistStorage();
      renderDashboard();
      return true;
    }

    // -----------------------------------------------------------------------
    // 플로팅 안쨩 치비 머리 위젯 (메인 DOM, ON/OFF 가능 · 모바일 터치/뷰포트 안전)
    // -----------------------------------------------------------------------

    const RING_COLORS = {
      ok: '#22c55e',
      info: '#f59e0b',
      warn: '#ef4444',
      idle: '#64748b',
    };

    async function unmountFloatingWidget() {
      widgetMountEpoch++;
      stopWidgetTtlTimer();
      cancelTtlPulse();
      lastWidgetSnap = createEmptyWidgetSnap();
      store.activeBubbleKind = null;
      dragSessionEpoch++;
      if (dragWatchdogTimer != null) {
        clearTimeout(dragWatchdogTimer);
        dragWatchdogTimer = null;
        dragWatchdogEpoch = null;
      }
      for (const item of activeDragListeners.splice(0)) {
        try {
          if (item.target && typeof item.target.removeEventListener === 'function') {
            await item.target.removeEventListener(item.type, item.id);
          }
        } catch {}
      }
      for (const item of widgetListeners.splice(0)) {
        try {
          if (item.target && typeof item.target.removeEventListener === 'function') {
            await item.target.removeEventListener(item.type, item.id);
          }
        } catch {}
      }
      try {
        if (widgetRoot && typeof widgetRoot.remove === 'function') {
          await widgetRoot.remove();
        }
      } catch {}
      widgetRoot = null;
      widgetAvatar = null;
      widgetPill = null;
      widgetTtlChip = null;
      widgetBubble = null;
      widgetBubbleTitle = null;
      widgetBubbleBody = null;
    }

    async function getRootViewportSize() {
      try {
        if (rootDoc) {
          const body = await rootDoc.querySelector('body');
          if (body && typeof body.getBoundingClientRect === 'function') {
            const r = await body.getBoundingClientRect();
            if (r && r.width > 100 && r.height > 100) {
              return { width: r.width, height: r.height };
            }
          }
        }
      } catch {}
      return { width: 1024, height: 768 };
    }

    async function applyWidgetPositionStyles(vpOverride) {
      if (isUnloaded || !widgetRoot) return;
      const vp = vpOverride || (await getRootViewportSize());
      if (isUnloaded || !widgetRoot) return;
      const clamped = clampWidgetPos(config.posRight, config.posBottom, vp.width, vp.height);

      await widgetRoot.setStyle('right', `clamp(8px, ${clamped.effRight}px, calc(100vw - 66px))`);
      if (isUnloaded || !widgetRoot) return;
      await widgetRoot.setStyle('bottom', `clamp(8px, ${clamped.effBottom}px, calc(100dvh - 74px))`);

      // widgetRoot는 54x54 고정, widgetBubble은 absolute로 띄워 좌측 끝에서도 아바타·말풍선 텔레포트 원천 차단
      if (!isUnloaded && widgetBubble) {
        const isLeftHalf = clamped.effRight > vp.width / 2 - 27;
        if (isLeftHalf) {
          await widgetBubble.setStyle('left', '0px');
          if (isUnloaded || !widgetBubble) return;
          await widgetBubble.setStyle('right', 'auto');
        } else {
          await widgetBubble.setStyle('right', '0px');
          if (isUnloaded || !widgetBubble) return;
          await widgetBubble.setStyle('left', 'auto');
        }
        if (isUnloaded || !widgetBubble) return;
        if (clamped.flipBubbleBelow) {
          await widgetBubble.setStyle('top', '62px');
          if (isUnloaded || !widgetBubble) return;
          await widgetBubble.setStyle('bottom', 'auto');
        } else {
          await widgetBubble.setStyle('bottom', '62px');
          if (isUnloaded || !widgetBubble) return;
          await widgetBubble.setStyle('top', 'auto');
        }
      }
    }

    async function markMainDomDenied() {
      store.permissionState.mainDom = 'denied';
      mainDomDeniedNotice = true;
      config.showFloating = false;
      try {
        if (typeof Risu.setArgument === 'function') {
          await Risu.setArgument('show_floating', 'off');
        }
      } catch {}
    }

    async function mountFloatingWidget() {
      if (isUnloaded) return;
      if (!config.showFloating) {
        await unmountFloatingWidget();
        return;
      }
      while (mountInFlight) {
        await mountInFlight;
        if (isUnloaded) return;
        if (!config.showFloating) {
          await unmountFloatingWidget();
          return;
        }
        if (widgetRoot) {
          await updateFloatingWidget();
          return;
        }
      }
      if (widgetRoot) {
        await updateFloatingWidget();
        return;
      }

      const myEpoch = ++widgetMountEpoch;
      const p = (async () => {
        const localListeners = [];
        let elRoot = null;
        const isMountStale = () => isUnloaded || myEpoch !== widgetMountEpoch;
        const cleanupAbortedMount = async () => {
          for (const item of localListeners.splice(0)) {
            try {
              if (item.target && typeof item.target.removeEventListener === 'function') {
                await item.target.removeEventListener(item.type, item.id);
              }
            } catch {}
          }
          try {
            if (elRoot && typeof elRoot.remove === 'function') {
              await elRoot.remove();
            }
          } catch {}
          elRoot = null;
        };
        const addLocalListener = async (target, type, fn) => {
          if (isMountStale()) return false;
          const id = await target.addEventListener(type, fn);
          if (id) localListeners.push({ target, type, id });
          return !isMountStale();
        };

        try {
          if (!rootDoc) {
            rootDoc = await withSafePermissionPrompt(() => Risu.getRootDocument());
          }
          if (isMountStale()) return;
          if (!rootDoc) {
            await markMainDomDenied();
            return;
          }
          store.permissionState.mainDom = 'granted';
          mainDomDeniedNotice = false;

          const stale = await rootDoc.querySelector('[x-anchan-root="1"]');
          if (isMountStale()) return;
          if (stale && typeof stale.remove === 'function') {
            await stale.remove();
          }
          if (isMountStale()) return;

          const body = await rootDoc.querySelector('body');
          if (!body || isMountStale()) return;

          elRoot = await rootDoc.createElement('div');
          if (isMountStale()) {
            await cleanupAbortedMount();
            return;
          }
          await elRoot.setAttribute('x-anchan-root', '1');
          if (isMountStale()) {
            await cleanupAbortedMount();
            return;
          }
          await elRoot.setStyleAttribute(
            `position:fixed;right:clamp(8px,${config.posRight}px,calc(100vw - 66px));` +
              `bottom:clamp(8px,${config.posBottom}px,calc(100dvh - 74px));z-index:9990;` +
              `width:54px;height:54px;display:${isDashboardOpen ? 'none' : 'block'};` +
              'pointer-events:none;user-select:none;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;'
          );
          if (isMountStale()) {
            await cleanupAbortedMount();
            return;
          }

          // 1) 경보 말풍선 (absolute 배치로 아바타 위치 불변 + 좌/우·상/하 자동 정렬)
          const elBubble = await rootDoc.createElement('div');
          if (isMountStale()) {
            await cleanupAbortedMount();
            return;
          }
          await elBubble.setAttribute('x-anchan-bubble', '1');
          await elBubble.setStyleAttribute(
            'display:none;position:absolute;bottom:62px;right:0px;left:auto;pointer-events:auto;' +
              'width:max-content;max-width:min(276px,calc(100vw - 24px));min-width:190px;' +
              'background:rgba(17,22,33,0.96);color:#f8fafc;' +
              'border:1px solid rgba(248,113,113,0.62);border-radius:14px;' +
              'padding:10px 12px;box-shadow:0 10px 28px rgba(0,0,0,0.48);' +
              'cursor:pointer;line-height:1.42;'
          );
          if (isMountStale()) {
            await cleanupAbortedMount();
            return;
          }

          const elBubbleHead = await rootDoc.createElement('div');
          await elBubbleHead.setStyleAttribute(
            'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;'
          );

          const elBubbleTitle = await rootDoc.createElement('div');
          await elBubbleTitle.setStyleAttribute('font-size:12px;font-weight:700;color:#fca5a5;');

          const elBubbleClose = await rootDoc.createElement('button');
          await elBubbleClose.setStyleAttribute(
            'background:transparent;border:none;color:#94a3b8;font-size:15px;line-height:1;' +
              'cursor:pointer;padding:2px 5px;border-radius:4px;'
          );
          await elBubbleClose.setTextContent('×');

          const elBubbleBody = await rootDoc.createElement('div');
          await elBubbleBody.setStyleAttribute('font-size:11.5px;color:#e2e8f0;word-break:keep-all;');

          const elBubbleHint = await rootDoc.createElement('div');
          await elBubbleHint.setStyleAttribute('font-size:10.5px;color:#93c5fd;margin-top:6px;font-weight:600;');
          await elBubbleHint.setTextContent('클릭해서 상세 로그·Diff 보기 →');
          if (isMountStale()) {
            await cleanupAbortedMount();
            return;
          }

          await elBubbleHead.appendChild(elBubbleTitle);
          await elBubbleHead.appendChild(elBubbleClose);
          await elBubble.appendChild(elBubbleHead);
          await elBubble.appendChild(elBubbleBody);
          await elBubble.appendChild(elBubbleHint);
          if (isMountStale()) {
            await cleanupAbortedMount();
            return;
          }

          // 2) 안쨩 머리 아바타 (touch-action:none 으로 모바일 터치 드래그 보호)
          const elAvatarWrap = await rootDoc.createElement('div');
          await elAvatarWrap.setStyleAttribute('position:relative;pointer-events:auto;width:54px;height:54px;touch-action:none;');

          const elAvatar = await rootDoc.createElement('div');
          await elAvatar.setAttribute('x-anchan-avatar', '1');
          await elAvatar.setStyleAttribute(
            'width:54px;height:54px;border-radius:9999px;cursor:grab;touch-action:none;' +
              'border:2.5px solid #64748b;background-color:#161b26;' +
              `background-image:url("${ANCHAN_HEADS.sleep}");background-size:cover;background-position:center;` +
              'box-shadow:0 6px 18px rgba(0,0,0,0.45);transition:border-color 0.2s,box-shadow 0.2s;'
          );

          const elPill = await rootDoc.createElement('div');
          await elPill.setAttribute('x-anchan-pill', '1');
          await elPill.setStyleAttribute(
            'position:absolute;right:-4px;bottom:-4px;padding:1px 6px;border-radius:9999px;' +
              'background:#0f172a;color:#f8fafc;border:1.5px solid #64748b;' +
              'font-size:10px;font-weight:700;line-height:14px;pointer-events:none;' +
              'box-shadow:0 2px 6px rgba(0,0,0,0.45);'
          );
          await elPill.setTextContent('--');

          const elTtlChip = await rootDoc.createElement('div');
          await elTtlChip.setAttribute('x-anchan-ttl', '1');
          await elTtlChip.setStyleAttribute(
            'display:none;position:absolute;top:-8px;left:50%;transform:translateX(-50%);padding:1px 5px;' +
              'border-radius:9999px;background:rgba(15,23,42,0.94);color:#bae6fd;border:1px solid rgba(56,189,248,0.55);' +
              'font-size:9px;font-weight:700;line-height:13px;white-space:nowrap;pointer-events:none;' +
              'box-shadow:0 2px 6px rgba(0,0,0,0.45);font-variant-numeric:tabular-nums;'
          );
          if (isMountStale()) {
            await cleanupAbortedMount();
            return;
          }

          await elAvatarWrap.appendChild(elAvatar);
          await elAvatarWrap.appendChild(elPill);
          await elAvatarWrap.appendChild(elTtlChip);
          await elRoot.appendChild(elBubble);
          await elRoot.appendChild(elAvatarWrap);
          if (isMountStale()) {
            await cleanupAbortedMount();
            return;
          }
          await body.appendChild(elRoot);
          if (isMountStale()) {
            await cleanupAbortedMount();
            return;
          }

          let justClosedBubble = false;
          if (
            !(await addLocalListener(elBubbleClose, 'click', async () => {
              if (isUnloaded || !widgetRoot) return;
              justClosedBubble = true;
              cancelTtlPulse();
              ackActiveWidgetBubble(store, store.mainHistory, config, lastKnownChatKey, {
                assistHistory: getScopedAssistTelemetryHistory(lastKnownChatKey),
              });
              await updateFloatingWidget();
              scheduleTimer(() => {
                justClosedBubble = false;
              }, 80);
            }))
          ) {
            await cleanupAbortedMount();
            return;
          }

          if (
            !(await addLocalListener(elBubble, 'click', async () => {
              if (isUnloaded || !widgetRoot || justClosedBubble) return;
              await openDashboard({ resetToMain: true });
            }))
          ) {
            await cleanupAbortedMount();
            return;
          }

          // 모바일·데스크톱 공통 드래그 (유휴 시 document 리스너 0개 · pointerup/pointercancel 선등록 · 60초 워치독)
          let dragging = false;
          let dragMoved = false;
          let startX = 0;
          let startY = 0;
          let startRight = config.posRight;
          let startBottom = config.posBottom;
          let dragVp = { width: 1024, height: 768 };
          let lastMoveSentAt = 0;

          const removeSingleListener = async (target, type, id) => {
            try {
              if (target && typeof target.removeEventListener === 'function') {
                await target.removeEventListener(type, id);
              }
            } catch {}
          };

          const detachDragListeners = async (expectedEpoch) => {
            if (expectedEpoch === undefined || dragWatchdogEpoch === expectedEpoch) {
              if (dragWatchdogTimer != null) {
                clearTimeout(dragWatchdogTimer);
                dragWatchdogTimer = null;
              }
              if (expectedEpoch === undefined || dragWatchdogEpoch === expectedEpoch) {
                dragWatchdogEpoch = null;
              }
            }
            const toRemove = [];
            if (expectedEpoch === undefined) {
              toRemove.push(...activeDragListeners.splice(0));
            } else {
              for (let i = activeDragListeners.length - 1; i >= 0; i--) {
                if (activeDragListeners[i].epoch === expectedEpoch) {
                  toRemove.push(activeDragListeners.splice(i, 1)[0]);
                }
              }
            }
            for (const item of toRemove) {
              await removeSingleListener(item.target, item.type, item.id);
            }
          };

          const finishDrag = async (cancelled, expectedEpoch) => {
            if (!dragging) return;
            if (expectedEpoch != null && expectedEpoch !== dragSessionEpoch) return;
            const closingEpoch = dragSessionEpoch;
            const wasMoved = dragMoved;
            const snapVp = { width: dragVp.width, height: dragVp.height };
            dragSessionEpoch++;
            dragging = false;
            await detachDragListeners(closingEpoch);
            if (isMountStale()) return;
            if (!dragging && widgetAvatar) await widgetAvatar.setStyle('cursor', 'grab');
            if (isMountStale()) return;
            if (wasMoved) {
              if (!dragging) await applyWidgetPositionStyles(snapVp);
              await saveDeviceState();
            } else if (!cancelled) {
              if (isMountStale() || dragging) return;
              await openDashboard();
            }
          };

          if (
            !(await addLocalListener(elAvatar, 'pointerdown', async (ev) => {
              if (isMountStale() || !widgetAvatar || dragging || !rootDoc) return;
              const myDragEpoch = ++dragSessionEpoch;
              const isDragStale = () => isMountStale() || !dragging || myDragEpoch !== dragSessionEpoch;
              dragging = true;
              dragMoved = false;
              startX = Number(ev.clientX) || 0;
              startY = Number(ev.clientY) || 0;
              // 첫 await 전 동기 시점에 기준 좌표를 고정해 비동기 viewport 조회 중 점프/재기준선 왜곡 방지
              startRight = config.posRight;
              startBottom = config.posBottom;
              try {
                // pointerup/pointercancel을 pointermove보다 먼저 등록해 고착 원천 방지
                const upId = await rootDoc.addEventListener('pointerup', () => finishDrag(false, myDragEpoch));
                if (isDragStale()) {
                  await removeSingleListener(rootDoc, 'pointerup', upId);
                  await detachDragListeners(myDragEpoch);
                  return;
                }
                activeDragListeners.push({ target: rootDoc, type: 'pointerup', id: upId, epoch: myDragEpoch });
                const cancelId = await rootDoc.addEventListener('pointercancel', () => finishDrag(true, myDragEpoch));
                if (isDragStale()) {
                  await removeSingleListener(rootDoc, 'pointercancel', cancelId);
                  await detachDragListeners(myDragEpoch);
                  return;
                }
                activeDragListeners.push({ target: rootDoc, type: 'pointercancel', id: cancelId, epoch: myDragEpoch });
                const moveId = await rootDoc.addEventListener('pointermove', async (mvEv) => {
                  if (isDragStale() || !widgetRoot) return;
                  // 빠른 탭으로 pointerup 리스너 등록 직전에 손을 뗀 경우 비터치 buttons===0으로 즉시 복구
                  if (mvEv && mvEv.pointerType !== 'touch' && typeof mvEv.buttons === 'number' && mvEv.buttons === 0) {
                    await finishDrag(false, myDragEpoch);
                    return;
                  }
                  const dx = (Number(mvEv.clientX) || 0) - startX;
                  const dy = (Number(mvEv.clientY) || 0) - startY;
                  if (Math.abs(dx) > 5 || Math.abs(dy) > 5) dragMoved = true;
                  if (!dragMoved) return;
                  // 좌표는 매 이벤트 즉시 갱신해 finishDrag 시 마지막 <30ms 이동 스냅백 방지
                  const c = clampWidgetPos(Math.round(startRight - dx), Math.round(startBottom - dy), dragVp.width, dragVp.height);
                  config.posRight = c.effRight;
                  config.posBottom = c.effBottom;
                  const now = Date.now();
                  if (now - lastMoveSentAt < 30) return;
                  lastMoveSentAt = now;
                  await applyWidgetPositionStyles(dragVp);
                });
                if (isDragStale()) {
                  await removeSingleListener(rootDoc, 'pointermove', moveId);
                  await detachDragListeners(myDragEpoch);
                  return;
                }
                activeDragListeners.push({ target: rootDoc, type: 'pointermove', id: moveId, epoch: myDragEpoch });
                if (dragWatchdogTimer != null && dragWatchdogEpoch === myDragEpoch) {
                  clearTimeout(dragWatchdogTimer);
                }
                dragWatchdogEpoch = myDragEpoch;
                dragWatchdogTimer = setTimeout(() => {
                  finishDrag(true, myDragEpoch);
                }, 60000);
                const nextVp = await getRootViewportSize();
                if (isDragStale() || !widgetAvatar) {
                  await detachDragListeners(myDragEpoch);
                  if (myDragEpoch === dragSessionEpoch) dragging = false;
                  return;
                }
                dragVp = nextVp;
                await widgetAvatar.setStyle('cursor', 'grabbing');
              } catch {
                await detachDragListeners(myDragEpoch);
                if (myDragEpoch === dragSessionEpoch) {
                  dragSessionEpoch++;
                  dragging = false;
                }
              }
            }))
          ) {
            await cleanupAbortedMount();
            return;
          }

          // 모든 DOM/리스너가 정상 완료된 시점에만 전역 참조를 일괄 커밋
          widgetRoot = elRoot;
          widgetAvatar = elAvatar;
          widgetPill = elPill;
          widgetTtlChip = elTtlChip;
          widgetBubble = elBubble;
          widgetBubbleTitle = elBubbleTitle;
          widgetBubbleBody = elBubbleBody;
          widgetListeners.push(...localListeners.splice(0));
          lastWidgetSnap = createEmptyWidgetSnap();

          try {
            await applyWidgetPositionStyles();
          } catch {}
          if (isMountStale()) return;
          await updateFloatingWidget();
        } catch {
          if (elRoot && widgetRoot === elRoot) {
            await unmountFloatingWidget();
          } else {
            await cleanupAbortedMount();
          }
          if (!isMountStale()) {
            await markMainDomDenied();
          }
        }
      })();
      mountInFlight = p;
      try {
        await p;
      } finally {
        if (mountInFlight === p) mountInFlight = null;
      }
    }

    const TTL_TONE_STYLES = {
      soon: { color: '#fde68a', borderColor: 'rgba(245,158,11,0.75)', backgroundColor: 'rgba(28,20,10,0.95)' },
      estimated: { color: '#cbd5e1', borderColor: 'rgba(148,163,184,0.5)', backgroundColor: 'rgba(15,23,42,0.94)' },
      strict: { color: '#bae6fd', borderColor: 'rgba(56,189,248,0.55)', backgroundColor: 'rgba(15,23,42,0.94)' },
    };

    async function doUpdateFloatingWidgetOnce(epoch) {
      const isStale = () => isUnloaded || epoch !== widgetMountEpoch || !widgetRoot || !widgetAvatar || !widgetPill || !widgetBubble;
      if (isStale()) return;

      const evalNow = Date.now();
      // 플로팅 위젯 & 경보 말풍선은 항상 메인 채팅(store.mainHistory)만 단독 판정 (보정 전환 억제 이력 포함)
      const scopedAssistHist = getScopedAssistTelemetryHistory(lastKnownChatKey);
      const st = evaluateMainGuardStatus(evalNow);
      const isWidgetHidden = isDashboardOpen || (typeof document !== 'undefined' && Boolean(document.hidden));

      const shouldShowWarn = Boolean(
        config.alertBubble &&
          (st.severity === 'warn' || (st.noCacheControlWarn && st.alertId)) &&
          st.bubbleText &&
          st.alertId !== store.ackedAlertId
      );

      let ttlAlarm = null;
      if (shouldShowWarn) {
        if (ttlPulseActive) cancelTtlPulse();
      } else {
        ttlAlarm = evaluateTtlAlarmState(store, store.mainHistory, config, lastKnownChatKey, evalNow, st, {
          dryRun: isWidgetHidden,
          assistHistory: scopedAssistHist,
        });
      }

      const showTtlBubble = Boolean(!shouldShowWarn && !isWidgetHidden && ttlAlarm && ttlAlarm.shouldShow);
      if (!showTtlBubble && ttlPulseActive) {
        cancelTtlPulse();
      }

      const triggerPulseNow = showTtlBubble && Boolean(ttlAlarm?.newlyFired) && !isWidgetHidden;
      const baseRing = RING_COLORS[st.severity] || RING_COLORS.idle;
      const baseShadow =
        st.severity === 'warn'
          ? '0 0 0 3px rgba(239,68,68,0.32), 0 8px 22px rgba(239,68,68,0.42)'
          : '0 6px 18px rgba(0,0,0,0.45)';

      let ring = baseRing;
      let shadow = baseShadow;
      if (!shouldShowWarn && showTtlBubble) {
        if (triggerPulseNow) {
          ring = '#fbbf24';
          shadow = '0 0 0 4px rgba(245,158,11,0.42), 0 8px 22px rgba(245,158,11,0.48)';
        } else if (ttlPulseActive && lastWidgetSnap.ring && lastWidgetSnap.shadow) {
          ring = lastWidgetSnap.ring;
          shadow = lastWidgetSnap.shadow;
        } else {
          ring = '#f59e0b';
          shadow = '0 6px 18px rgba(0,0,0,0.45)';
        }
      }

      const ttlInfo = st.ttlInfo;
      const ttlVisible = Boolean(config.ttlMode !== 'off' && ttlInfo && !ttlInfo.expired && ttlInfo.chipText);
      const ttlText = ttlVisible ? ttlInfo.chipText : (lastWidgetSnap.ttlText ?? '');
      const ttlTone = ttlVisible
        ? ttlInfo.expiringSoon
          ? 'soon'
          : ttlInfo.kind === 'estimated'
            ? 'estimated'
            : 'strict'
        : lastWidgetSnap.ttlTone;

      const bubbleVisible = shouldShowWarn || showTtlBubble;
      const bubbleKind = shouldShowWarn ? 'warn' : showTtlBubble ? 'ttl' : null;
      const bubbleTitle = shouldShowWarn
        ? st.shortTitle
        : showTtlBubble
          ? ttlAlarm.shortTitle
          : (lastWidgetSnap.bubbleTitle ?? '');
      const bubbleBody = shouldShowWarn
        ? st.bubbleText
        : showTtlBubble
          ? ttlAlarm.bubbleText
          : (lastWidgetSnap.bubbleBody ?? '');

      store.activeBubbleKind = bubbleKind;

      const nextSnap = {
        rootDisplay: isDashboardOpen ? 'none' : 'block',
        headUri: ANCHAN_HEADS[st.mood] || ANCHAN_HEADS.sleep,
        ring,
        shadow,
        pillText: st.pillText,
        pillBorder: baseRing,
        pillColor: st.severity === 'warn' ? '#fecaca' : '#f8fafc',
        ttlVisible,
        ttlText,
        ttlTone,
        bubbleVisible,
        bubbleKind,
        bubbleTitle,
        bubbleBody,
      };

      const changedKeys = diffWidgetSnap(lastWidgetSnap, nextSnap);
      const changed = new Set(changedKeys);

      try {
        // 숨김 전환('none')은 자식 변경 전 선반영, 표시 전환('block')은 칩·말풍선 정리 후 맨 마지막에 반영 (잔상 깜빡임 방지)
        if (changed.has('rootDisplay') && nextSnap.rootDisplay === 'none') {
          await widgetRoot.setStyle('display', 'none');
          if (isStale()) return;
          lastWidgetSnap.rootDisplay = 'none';
        }
        if (changed.has('headUri')) {
          await widgetAvatar.setStyle('background-image', `url("${nextSnap.headUri}")`);
          if (isStale()) return;
          lastWidgetSnap.headUri = nextSnap.headUri;
        }
        if (changed.has('ring')) {
          await widgetAvatar.setStyle('border-color', nextSnap.ring);
          if (isStale()) return;
          lastWidgetSnap.ring = nextSnap.ring;
        }
        if (changed.has('shadow')) {
          await widgetAvatar.setStyle('box-shadow', nextSnap.shadow);
          if (isStale()) return;
          lastWidgetSnap.shadow = nextSnap.shadow;
        }
        if (changed.has('pillBorder')) {
          await widgetPill.setStyle('border-color', nextSnap.pillBorder);
          if (isStale()) return;
          lastWidgetSnap.pillBorder = nextSnap.pillBorder;
        }
        if (changed.has('pillColor')) {
          await widgetPill.setStyle('color', nextSnap.pillColor);
          if (isStale()) return;
          lastWidgetSnap.pillColor = nextSnap.pillColor;
        }
        if (changed.has('pillText')) {
          await widgetPill.setTextContent(nextSnap.pillText);
          if (isStale()) return;
          lastWidgetSnap.pillText = nextSnap.pillText;
        }

        if (widgetTtlChip) {
          if (nextSnap.ttlVisible) {
            if (changed.has('ttlText')) {
              await widgetTtlChip.setTextContent(nextSnap.ttlText);
              if (isStale()) return;
              lastWidgetSnap.ttlText = nextSnap.ttlText;
            }
            if (changed.has('ttlTone') && nextSnap.ttlTone) {
              const toneStyle = TTL_TONE_STYLES[nextSnap.ttlTone] || TTL_TONE_STYLES.strict;
              await widgetTtlChip.setStyle('color', toneStyle.color);
              if (isStale()) return;
              await widgetTtlChip.setStyle('border-color', toneStyle.borderColor);
              if (isStale()) return;
              await widgetTtlChip.setStyle('background-color', toneStyle.backgroundColor);
              if (isStale()) return;
              lastWidgetSnap.ttlTone = nextSnap.ttlTone;
            }
            if (changed.has('ttlVisible')) {
              await widgetTtlChip.setStyle('display', 'block');
              if (isStale()) return;
              lastWidgetSnap.ttlVisible = true;
            }
          } else {
            if (changed.has('ttlVisible')) {
              await widgetTtlChip.setStyle('display', 'none');
              if (isStale()) return;
              lastWidgetSnap.ttlVisible = false;
            }
            if (lastWidgetSnap.ttlText === null) lastWidgetSnap.ttlText = '';
          }
        }

        if (nextSnap.bubbleVisible) {
          if (!lastWidgetSnap.bubbleVisible) {
            await applyWidgetPositionStyles();
            if (isStale()) return;
          }
          if (changed.has('bubbleKind')) {
            if (nextSnap.bubbleKind === 'warn') {
              await widgetBubble.setStyle('border-color', 'rgba(248,113,113,0.62)');
              if (isStale()) return;
              await widgetBubbleTitle.setStyle('color', '#fca5a5');
              if (isStale()) return;
            } else {
              await widgetBubble.setStyle('border-color', 'rgba(245,158,11,0.65)');
              if (isStale()) return;
              await widgetBubbleTitle.setStyle('color', '#fde68a');
              if (isStale()) return;
            }
            lastWidgetSnap.bubbleKind = nextSnap.bubbleKind;
          }
          if (changed.has('bubbleTitle')) {
            await widgetBubbleTitle.setTextContent(nextSnap.bubbleTitle);
            if (isStale()) return;
            lastWidgetSnap.bubbleTitle = nextSnap.bubbleTitle;
          }
          if (changed.has('bubbleBody')) {
            await widgetBubbleBody.setTextContent(nextSnap.bubbleBody);
            if (isStale()) return;
            lastWidgetSnap.bubbleBody = nextSnap.bubbleBody;
          }
          if (changed.has('bubbleVisible')) {
            await widgetBubble.setStyle('display', 'block');
            if (isStale()) return;
            lastWidgetSnap.bubbleVisible = true;
          }
        } else {
          if (changed.has('bubbleVisible')) {
            await widgetBubble.setStyle('display', 'none');
            if (isStale()) return;
            lastWidgetSnap.bubbleVisible = false;
          }
          lastWidgetSnap.bubbleKind = null;
          if (lastWidgetSnap.bubbleTitle === null) lastWidgetSnap.bubbleTitle = '';
          if (lastWidgetSnap.bubbleBody === null) lastWidgetSnap.bubbleBody = '';
        }

        if (changed.has('rootDisplay') && nextSnap.rootDisplay === 'block') {
          await widgetRoot.setStyle('display', 'block');
          if (isStale()) return;
          lastWidgetSnap.rootDisplay = 'block';
        }

        if (triggerPulseNow && !isStale()) {
          startTtlRingPulse(epoch);
        }
      } finally {
        if (!isStale()) {
          syncWidgetTtlTimer(st.ttlInfo);
        }
      }
    }

    async function updateFloatingWidget() {
      if (isUnloaded || !widgetRoot || !widgetAvatar || !widgetPill || !widgetBubble) return;
      if (widgetUpdateInFlight) {
        widgetUpdateDirty = true;
        return;
      }
      widgetUpdateInFlight = true;
      try {
        do {
          widgetUpdateDirty = false;
          const epoch = widgetMountEpoch;
          try {
            await doUpdateFloatingWidgetOnce(epoch);
          } catch {}
        } while (widgetUpdateDirty && !isUnloaded && widgetRoot);
      } finally {
        widgetUpdateInFlight = false;
      }
    }

    // -----------------------------------------------------------------------
    // 로그 스캔 엔진 (동시성 락 · 다중 웨이브 백그라운드 스위프 · 로어북 Lazy 조회)
    // -----------------------------------------------------------------------

    let scanInFlight = false;
    let scanQueued = false;

    async function scanFetchLogsNow(opts) {
      if (isUnloaded) return { ok: false, reason: 'unloaded' };
      if (scanInFlight) {
        scanQueued = true;
        return { ok: true, queued: true };
      }
      scanInFlight = true;
      const silent = Boolean(opts && opts.silent);
      const wave = opts && typeof opts.wave === 'number' ? opts.wave : 0;
      try {
        const logs =
          store.permissionState.fetchLogs !== 'granted'
            ? await withSafePermissionPrompt(() => Risu.getFetchLogs())
            : await Risu.getFetchLogs();
        if (isUnloaded) return { ok: false, reason: 'unloaded' };
        if (logs === null) {
          store.permissionState.fetchLogs = 'denied';
          store.diagnostics.lastScanStatus = 'denied';
          store.diagnostics.lastScanError = 'fetchLogs 권한이 거부되었습니다.';
          if (isDashboardOpen) renderDashboard();
          return { ok: false, reason: 'denied' };
        }
        if (!Array.isArray(logs)) {
          store.permissionState.fetchLogs = 'granted';
          store.diagnostics.lastScanStatus = 'error';
          store.diagnostics.lastScanError = `getFetchLogs 반환 형식이 배열이 아닙니다 (${typeof logs}).`;
          if (isDashboardOpen) renderDashboard();
          return { ok: false, reason: 'invalid_logs' };
        }
        store.permissionState.fetchLogs = 'granted';
        store.diagnostics.lastScanStatus = logs.length === 0 ? 'empty' : 'ok';
        store.diagnostics.lastScanError = '';
        let chatKey = await getCurrentChatKey();
        if (isUnloaded) return { ok: false, reason: 'unloaded' };
        const scanChatIdxPair = cachedChatIdxPair;
        const scanCharPrefix = chatKey.includes(':') ? chatKey.slice(0, chatKey.indexOf(':')) : '';
        // 보정 OFF 순수 감시 모드 포함: 무권한 chatObj.message의 최근 실제 대사 경량 해시 지문을 2차 화이트리스트로 전달
        let scanChatObj = logs.length > 0 ? await fetchCurrentChatObjSafe() : null;
        if (isUnloaded) return { ok: false, reason: 'unloaded' };
        // 동일 (ci, chi) 인덱스 내 채팅 삭제·신규 생성으로 chat.id가 갱신된 경우 chatKey를 즉시 동기화해 hintRec 불일치·구방 오염 차단!
        if (
          scanChatIdxPair &&
          cachedChatIdxPair === scanChatIdxPair &&
          lastKnownChatKey &&
          lastKnownChatKey !== 'default' &&
          (!scanCharPrefix || lastKnownChatKey.startsWith(`${scanCharPrefix}:`))
        ) {
          chatKey = lastKnownChatKey;
        } else if (scanChatIdxPair && cachedChatIdxPair !== scanChatIdxPair) {
          scanChatObj = null;
        }
        const chatDialogueSig = buildChatObjDialogueFingerprint(scanChatObj);
        const hintRec = lastBeforeRequestHintByChat.get(chatKey);
        const nowScanMs = Date.now();
        // 이미 소비된(consumedSlotId) 레코드도 만료 전이면 그대로 전달 -> 지연 429/500 에러나 ignored_model 강등 시 소비 해제(롤백) 가능!
        const observedModelHintRec =
          hintRec &&
          ((typeof hintRec.modelHint === 'string' && hintRec.modelHint.trim()) || hintRec.emitSig) &&
          Number.isFinite(hintRec.ts) &&
          nowScanMs - hintRec.ts <= 1800000
            ? hintRec
            : null;
        const res = ingestFetchLogs(store, logs, chatKey, {
          ignoredModels: config.ignoredModels,
          laneOverrides: config.laneOverrides,
          collectionMode: config.collectionMode,
          lorebookEntries: null,
          customLtmRules: assistConfig.customLtmRules,
          observedModelHint: '',
          observedModelHintRec,
          observedModelHintRecMap: lastBeforeRequestHintByChat,
          chatDialogueSig,
          assistReplacerActive: Boolean(assistReplacerFn),
          nowMs: nowScanMs,
        });
        if (logs.length === 0) {
          store.lastScanAt = Date.now();
        }

        // 폐루프 플러그인 실행 순서(우선순위) 검증:
        // beforeRequest 직후 실제 HTTP 요청(fetchLogs)에 다른 LTM이 후행 주입되었으면 자동으로 맨 뒤 재배치!
        if (res.added > 0 && assistConfig.enabled) {
          const latestMain = store.mainHistory.find((e) => e && e.isLikelyMain && e.laneKind !== 'plugin' && !e.isError);
          if (
            res.addedMain > 0 &&
            latestMain &&
            pendingInFlightYield &&
            latestMain.id &&
            latestMain.id !== lastDriftCheckedEntryId &&
            latestMain.id !== pendingInFlightYield.baselineMainId &&
            Number.isFinite(latestMain.ts) &&
            latestMain.ts >= pendingInFlightYield.ts - 1000
          ) {
            // Pass 1 양보 후 Pass 2 없이 실제 HTTP 요청이 발송됨 -> 호스트 스냅샷 순회 확정, 원문 요청 드리프트 오탐 차단!
            pendingInFlightYield = null;
            assistPriorityState.hostSnapshotIteration = true;
            assistPriorityState.lastDetail = '호스트 스냅샷 순회 감지(fetchLogs) — 지연 재배치 모드로 자동 전환됨';
            lastDriftCheckedEntryId = latestMain.id;
          } else if (lastAssistEmitSnapByChat.size > 0 && latestMain) {
            const emitSnap =
              latestMain.chatKey && latestMain.chatKey !== 'default'
                ? lastAssistEmitSnapByChat.get(latestMain.chatKey) || null
                : lastAssistEmitSnapByChat.get('default') || null;
            if (emitSnap && latestMain.id && latestMain.id !== lastDriftCheckedEntryId) {
              lastDriftCheckedEntryId = latestMain.id;
              const drift = detectPostAssistOrderDrift(emitSnap, latestMain, assistConfig.customLtmRules);
              if (drift.drifted) {
                // 비-LTM 미확인 system 성장(+320자)은 실제 성공한 프로모션 1회만 허용 (비-LTM bodyIntercepter 과프로모션 방지)
                if (drift.reason === 'system_grew_after_anchan' && assistPriorityState.unconfirmedGrowthPromotions >= 1) {
                  assistPriorityState.lastDetail = `${drift.detail} (1회 재배치 후에도 유지됨 — LTM이 아닌 후처리 플러그인일 수 있어 추가 재배치 생략)`;
                } else {
                  assistPriorityState.driftCount += 1;
                  assistPriorityState.lastDetail = drift.detail;
                  if (assistConfig.inFlightTailYield && !assistPriorityState.hostSnapshotIteration && !pendingInFlightYield) {
                    inFlightYieldArmed = true;
                  }
                  const promo = await promoteAssistReplacerToTail('fetchlog_drift');
                  if (promo.ok && drift.reason === 'system_grew_after_anchan') {
                    assistPriorityState.unconfirmedGrowthPromotions += 1;
                  }
                  const transientFail =
                    promo.reason === 'cooldown' ||
                    promo.reason === 'request_in_flight' ||
                    promo.reason === 'aborted' ||
                    promo.reason === 'busy';
                  if (!promo.ok && !transientFail && assistPriorityState.driftCount >= 2) {
                    assistPriorityState.status = 'persistent_conflict';
                    assistPriorityState.lastDetail = `${drift.detail} (다른 플러그인이 bodyIntercepter 또는 매 턴 재등록을 사용 중일 수 있음)`;
                  } else if (promo.ok && assistPriorityState.driftCount >= 3) {
                    assistPriorityState.status = 'persistent_conflict';
                    assistPriorityState.lastDetail = `${drift.detail} — 재배치 후에도 반복 감지됨 (상대 플러그인의 bodyIntercepter/재등록 확인)`;
                  }
                }
              }
            }
          }
        }

        // 실제 비정상 메인 프리픽스 Diff가 새로 생겼을 때만 로어북 지연 조회 (플러그인 레인은 스킵!)
        if (res.added > 0) {
          const needsLore = store.mainHistory
            .slice(0, Math.min(store.mainHistory.length, Math.max(1, res.added)))
            .filter(
              (e) =>
                e.isLikelyMain &&
                e.laneKind !== 'plugin' &&
                !e.isError &&
                e.diff?.firstDiff &&
                !e.diff.culpritLorebook &&
                !BENIGN_PREFIX_CODES.has(e.diff.causeCode)
            );
          if (needsLore.length > 0) {
            const lorebookEntries = await fetchLorebookEntriesSafe();
            if (isUnloaded) return { ok: false, reason: 'unloaded' };
            if (lorebookEntries) {
              for (const e of needsLore) enrichEntryWithLorebooks(e, lorebookEntries);
            }
          }
        }

        if (isUnloaded) return { ok: false, reason: 'unloaded' };
        if (isDashboardOpen) {
          renderDashboard();
        } else {
          await updateFloatingWidget();
        }
        if (isUnloaded) return { ok: false, reason: 'unloaded' };

        const hasRecentOpaque = logs.slice(0, 2).some((l) => l && isOpaqueStreamMarker(l.response));
        if (!isUnloaded && opts && opts.retryIfOpaque && hasRecentOpaque) {
          scheduleTimer(() => scanFetchLogsNow({ silent: true, retryIfOpaque: false, wave: 1 }), 450);
          scheduleTimer(() => scanFetchLogsNow({ silent: true, retryIfOpaque: false, wave: 1 }), 1100);
        }

        // Wave 3(+11s)에서도 미완료 스트리밍(status == null + opaque)이 남아있을 때만 조건부 Wave 4(+22s) 1회 예약
        if (!isUnloaded && wave === 3) {
          const hasUnsettledOpaque = logs
            .slice(0, 6)
            .some((l) => l && l.status == null && isOpaqueStreamMarker(l.response));
          if (hasUnsettledOpaque) {
            const w4 = scheduleTimer(() => scanFetchLogsNow({ silent: true, retryIfOpaque: false, wave: 4 }), 11000);
            if (w4 != null) postTurnSweepTimers.push(w4);
          }
        }
        return { ok: true, ...res };
      } catch (err) {
        const msg = err && err.message ? String(err.message) : String(err || 'unknown error');
        store.diagnostics.lastScanStatus = 'error';
        store.diagnostics.lastScanError = msg.slice(0, 220);
        store.lastScanAt = Date.now();
        if (!silent) console.warn(`[${PLUGIN_ID}] getFetchLogs failed:`, err);
        if (!isUnloaded && isDashboardOpen) renderDashboard();
        return { ok: false, reason: 'error', error: msg };
      } finally {
        scanInFlight = false;
        if (scanQueued) {
          scanQueued = false;
          if (!isUnloaded) {
            scheduleTimer(() => scanFetchLogsNow({ silent: true, retryIfOpaque: false, wave: 0 }), 120);
          }
        }
      }
    }

    function scheduleDebouncedScan() {
      if (isUnloaded) return;
      if (scanDebounceTimer != null) clearTimeout(scanDebounceTimer);
      clearPostTurnSweeps();
      // Wave 1: 350ms 디바운스 직후 메인 RP 확보 (+ opaque 시 450ms/1100ms 재스캔)
      scanDebounceTimer = setTimeout(() => {
        scanDebounceTimer = null;
        if (isUnloaded) return;
        scanFetchLogsNow({ silent: true, retryIfOpaque: true, wave: 1 });
        // Wave 2 (+4.2s) & Wave 3 (+11s): 후속 백그라운드 플러그인(LTM·렌즈·임베딩) 정착 포착 (무폴링 유한 타이머)
        const w2 = scheduleTimer(() => scanFetchLogsNow({ silent: true, retryIfOpaque: false, wave: 2 }), 4200);
        const w3 = scheduleTimer(() => scanFetchLogsNow({ silent: true, retryIfOpaque: false, wave: 3 }), 11000);
        if (w2 != null) postTurnSweepTimers.push(w2);
        if (w3 != null) postTurnSweepTimers.push(w3);
      }, 350);
    }

    // -----------------------------------------------------------------------
    // 상세 대시보드 UI (세그먼트 맵 · 스파크라인 · TTL · 절감액 · 안전 진단서 복사)
    // -----------------------------------------------------------------------

    function ensureDashboardStyles() {
      if (document.getElementById('anchan-guard-style')) return;
      const style = document.createElement('style');
      style.id = 'anchan-guard-style';
      style.textContent = `
        * { box-sizing: border-box; }
        html, body {
          margin: 0; padding: 0; width: 100%; height: 100%;
          background: rgba(9, 12, 20, 0.82);
          color: #e2e8f0;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Malgun Gothic", sans-serif;
          font-size: 13px;
        }
        .ag-backdrop {
          width: 100%; height: 100%; display: flex; align-items: center; justify-content: center;
          padding: 14px;
        }
        .ag-modal {
          width: 100%; max-width: 860px; max-height: 92vh; min-width: 0;
          background: #111726; color: #e2e8f0; color-scheme: dark;
          border: 1px solid #263147; border-radius: 16px;
          display: flex; flex-direction: column; overflow: hidden;
          box-shadow: 0 24px 60px rgba(0, 0, 0, 0.6);
        }
        .ag-header {
          flex-shrink: 0;
          display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
          padding: 14px 18px; border-bottom: 1px solid #1f293d; background: #0d1320;
        }
        .ag-brand { display: flex; align-items: center; gap: 12px; min-width: 0; }
        .ag-head-img {
          width: 44px; height: 44px; border-radius: 9999px; flex: 0 0 auto;
          background-color: #161b26; background-size: cover; background-position: center;
          border: 2px solid #22c55e;
        }
        .ag-title { font-size: 15px; font-weight: 700; color: #f8fafc; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
        .ag-sub { font-size: 12px; color: #94a3b8; margin-top: 2px; word-break: keep-all; }
        .ag-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
        .ag-btn {
          border: 1px solid #334155; background: #1e293b; color: #e2e8f0;
          border-radius: 8px; padding: 6px 10px; font-size: 12px; font-weight: 600;
          cursor: pointer; transition: background 0.15s;
        }
        .ag-btn:hover { background: #293548; }
        .ag-btn:disabled { opacity: 0.45; cursor: not-allowed; }
        .ag-btn-sm { padding: 3px 8px; font-size: 11px; }
        .ag-btn-primary { background: #2563eb; border-color: #3b82f6; color: #fff; }
        .ag-btn-primary:hover { background: #1d4ed8; }
        .ag-btn-accent { background: rgba(14,165,233,0.16); border-color: rgba(56,189,248,0.5); color: #bae6fd; }
        .ag-btn-accent:hover { background: rgba(14,165,233,0.28); }
        .ag-export-box {
          background: #0f1729; border: 1px solid rgba(56,189,248,0.45); border-radius: 12px;
          padding: 12px; display: flex; flex-direction: column; gap: 8px;
        }
        .ag-export-head {
          display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
        }
        .ag-export-ta {
          width: 100%; height: 176px; resize: vertical; padding: 9px 10px;
          background: #080d18; border: 1px solid #24314a; border-radius: 8px;
          color: #cbd5e1; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
          font-size: 11px; line-height: 1.48;
        }
        .ag-tabs {
          flex-shrink: 0;
          display: flex; gap: 4px; padding: 8px 18px 0; background: #0d1320; border-bottom: 1px solid #1f293d;
          overflow-x: auto; overflow-y: hidden; flex-wrap: nowrap; scrollbar-width: thin;
        }
        .ag-tab {
          flex: 0 0 auto; white-space: nowrap; display: inline-flex; align-items: center; gap: 5px;
          background: transparent; border: none; color: #94a3b8; padding: 8px 13px;
          font-size: 12.5px; font-weight: 600; cursor: pointer; border-bottom: 2px solid transparent;
        }
        .ag-tab.active { color: #f8fafc; border-bottom-color: #38bdf8; }
        .ag-tab-pill {
          display: inline-block; padding: 1px 6px; border-radius: 9999px; font-size: 10px; font-weight: 700;
          line-height: 14px;
        }
        .ag-tab-pill-on { background: rgba(34,197,94,0.2); color: #86efac; border: 1px solid rgba(34,197,94,0.45); }
        .ag-tab-pill-wait { background: rgba(245,158,11,0.2); color: #fde68a; border: 1px solid rgba(245,158,11,0.45); }
        .ag-tab-pill-off { background: rgba(148,163,184,0.12); color: #94a3b8; border: 1px solid rgba(148,163,184,0.28); }
        .ag-fix-card {
          display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
          padding: 9px 12px; border-radius: 10px; background: rgba(14, 165, 233, 0.08);
          border: 1px solid rgba(56, 189, 248, 0.35); color: #e0f2fe; font-size: 11.5px; line-height: 1.45;
        }
        .ag-assist-card {
          display: flex; flex-direction: column; gap: 8px; min-width: 0; max-width: 100%;
          padding: 12px 14px; background: #151d2f; border: 1px solid #233048; border-radius: 10px;
          color: #e2e8f0;
          transition: border-color 0.2s, box-shadow 0.2s;
        }
        .ag-assist-card.focused {
          border-color: #38bdf8;
          box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.28);
        }
        .ag-assist-card.master {
          background: linear-gradient(135deg, rgba(22,31,50,0.98), rgba(14,26,46,0.98));
          border-color: rgba(56, 189, 248, 0.42);
        }
        .ag-assist-row {
          display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
          min-width: 0; max-width: 100%;
        }
        .ag-assist-row > div:first-child { min-width: 0 !important; max-width: 100%; }
        .ag-assist-subcontrols {
          display: flex; align-items: center; gap: 10px; flex-wrap: wrap; min-width: 0;
          padding-top: 8px; border-top: 1px solid #202c44; font-size: 11.5px; color: #94a3b8;
        }
        .ag-assist-subcontrols label {
          display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; max-width: 100%;
        }
        .ag-assist-stat-grid {
          display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px;
        }
        @media (max-width: 640px) {
          .ag-backdrop { padding: 6px; }
          .ag-header { padding: 10px 12px; }
          .ag-body { padding: 12px; }
          .ag-tabs { padding: 6px 10px 0; }
          .ag-tab { padding: 8px 10px; font-size: 12px; }
          .ag-assist-stat-grid { grid-template-columns: 1fr; }
          .ag-setting-row { flex-wrap: wrap; }
        }
        #ag-toast-slot { flex-shrink: 0; }
        .ag-body { flex: 1; min-height: 0; overflow-y: auto; padding: 16px 18px; display: flex; flex-direction: column; gap: 12px; }
        .ag-banner {
          border-radius: 10px; padding: 10px 13px; font-size: 12px; line-height: 1.5;
          border: 1px solid #334155; background: #172033; color: #cbd5e1;
        }
        .ag-banner-warn { border-color: rgba(245,158,11,0.5); background: rgba(245,158,11,0.1); color: #fde68a; }
        .ag-banner-danger { border-color: rgba(239,68,68,0.55); background: rgba(239,68,68,0.12); color: #fecaca; }
        .ag-banner-safe { border-color: rgba(34,197,94,0.35); background: rgba(34,197,94,0.08); color: #bbf7d0; }
        .ag-watch-bar {
          display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
          padding: 7px 11px; border-radius: 9px;
          background: rgba(56, 189, 248, 0.08); border: 1px solid rgba(56, 189, 248, 0.32);
          font-size: 11.5px; color: #bae6fd;
        }
        .ag-watch-bar-note { font-size: 11px; color: #94a3b8; }
        .ag-cards { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
        @media (max-width: 640px) { .ag-cards { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
        .ag-card {
          background: #161f32; border: 1px solid #24314a; border-radius: 10px; padding: 10px 12px; min-width: 0;
        }
        .ag-card-label { font-size: 11px; color: #94a3b8; }
        .ag-card-val { font-size: 17px; font-weight: 700; color: #f8fafc; margin-top: 4px; overflow-wrap: break-word; }
        .ag-card-sub { font-size: 10.5px; color: #64748b; margin-top: 2px; line-height: 1.35; overflow-wrap: break-word; }
        .ag-spark-wrap {
          display: flex; align-items: flex-end; gap: 5px; height: 34px; padding: 6px 10px;
          background: #131b2c; border: 1px solid #222e46; border-radius: 10px;
        }
        .ag-spark-col {
          flex: 1; max-width: 36px; display: flex; flex-direction: column; align-items: center; gap: 2px; height: 100%; justify-content: flex-end;
        }
        .ag-spark-bar { width: 100%; border-radius: 3px 3px 1px 1px; min-height: 3px; }
        .ag-list { display: flex; flex-direction: column; gap: 8px; }
        .ag-item { background: #151d2f; border: 1px solid #233048; border-radius: 10px; overflow: hidden; }
        .ag-item-head {
          display: flex; align-items: center; justify-content: space-between; gap: 10px;
          padding: 10px 12px; cursor: pointer; flex-wrap: wrap;
        }
        .ag-item-head:hover { background: #1a243a; }
        .ag-badges { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
        .ag-badge {
          display: inline-block; padding: 2px 7px; border-radius: 9999px; font-size: 11px; font-weight: 600;
          background: #1e293b; color: #cbd5e1; border: 1px solid #334155;
        }
        .ag-badge-ok { background: rgba(34,197,94,0.15); color: #86efac; border-color: rgba(34,197,94,0.4); }
        .ag-badge-warn { background: rgba(239,68,68,0.16); color: #fca5a5; border-color: rgba(239,68,68,0.45); }
        .ag-badge-info { background: rgba(56,189,248,0.14); color: #7dd3fc; border-color: rgba(56,189,248,0.4); }
        .ag-badge-amber { background: rgba(245,158,11,0.15); color: #fde68a; border-color: rgba(245,158,11,0.45); }
        .ag-badge-dim { background: rgba(148,163,184,0.12); color: #94a3b8; border-color: rgba(148,163,184,0.3); }
        .ag-detail {
          border-top: 1px solid #233048; padding: 12px; background: #0f1626;
          display: flex; flex-direction: column; gap: 10px;
        }
        .ag-segmap {
          display: flex; gap: 1.5px; width: 100%; height: 18px; border-radius: 6px;
          overflow: hidden; background: #090e1a; border: 1px solid #233048; padding: 2px;
        }
        .ag-seg {
          height: 100%; border-radius: 3px; min-width: 2px; position: relative;
          display: flex; align-items: center; justify-content: center;
          font-size: 9px; font-weight: 700; color: #0b1120; overflow: hidden;
        }
        .ag-seg-ok { background: #22c55e; }
        .ag-seg-broken { background: #ef4444; color: #fff; }
        .ag-seg-after { background: #475569; color: #e2e8f0; }
        .ag-diff-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
        @media (max-width: 640px) { .ag-diff-grid { grid-template-columns: 1fr; } }
        .ag-codebox {
          background: #090e1a; border: 1px solid #233048; border-radius: 8px; padding: 8px 10px;
          font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
          font-size: 11.5px; line-height: 1.45; white-space: pre-wrap; word-break: break-all; color: #94a3b8;
        }
        .ag-diff-del {
          background: rgba(239, 68, 68, 0.28); color: #fecaca; border-radius: 3px;
          padding: 0 3px; font-weight: 700; text-decoration: underline rgba(248, 113, 113, 0.7);
        }
        .ag-diff-ins {
          background: rgba(250, 204, 21, 0.24); color: #fef08a; border-radius: 3px;
          padding: 0 3px; font-weight: 700; text-decoration: underline rgba(250, 204, 21, 0.7);
        }
        .ag-setting-row {
          display: flex; align-items: center; justify-content: space-between; gap: 12px;
          padding: 10px 12px; background: #151d2f; border: 1px solid #233048; border-radius: 10px;
        }
        .ag-setting-row > div:first-child { flex: 1 1 190px; min-width: 0; }
        .ag-setting-desc { font-size: 11.5px; color: #94a3b8; margin-top: 2px; overflow-wrap: anywhere; word-break: break-word; }
        .ag-setting-desc code { overflow-wrap: anywhere; word-break: break-all; }
        .ag-input, .ag-select, .ag-textarea {
          width: 86px; max-width: 100%; padding: 5px 8px; border-radius: 6px; border: 1px solid #334155;
          background: #0b1120; color: #f8fafc; font-size: 12.5px;
        }
        .ag-input { text-align: right; }
        .ag-textarea {
          width: 100%; min-height: 62px; resize: vertical; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
          font-size: 11.5px; line-height: 1.45; text-align: left;
        }
        .ag-empty {
          text-align: center; padding: 36px 16px; color: #94a3b8; line-height: 1.65;
          background: #131b2c; border: 1px dashed #2a3954; border-radius: 12px;
        }
        .ag-lane-rail {
          display: flex; flex-wrap: nowrap; align-items: center; gap: 6px;
          flex-shrink: 0; min-width: 0; width: 100%;
          overflow-x: auto; -webkit-overflow-scrolling: touch; padding-bottom: 4px;
          scrollbar-width: thin;
        }
        .ag-lane-pill {
          flex: 0 0 auto; max-width: 168px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
          padding: 5px 10px; border-radius: 9999px; font-size: 11.5px; font-weight: 600;
          background: #161f32; color: #94a3b8; border: 1px solid #26344d; cursor: pointer;
          transition: background 0.15s, color 0.15s, border-color 0.15s;
        }
        .ag-lane-pill:hover { background: #1e2940; color: #e2e8f0; }
        .ag-lane-pill.active {
          background: rgba(37, 99, 235, 0.24); color: #e0f2fe; border-color: #38bdf8;
        }
        .ag-plugin-table-wrap {
          flex-shrink: 0; min-width: 0;
          overflow-x: auto; border: 1px solid #233048; border-radius: 10px; background: #131b2c;
        }
        .ag-plugin-table {
          width: 100%; border-collapse: collapse; font-size: 11.5px; min-width: 560px;
        }
        .ag-plugin-table th {
          text-align: left; padding: 8px 10px; color: #94a3b8; font-weight: 600;
          background: #0e1524; border-bottom: 1px solid #233048; white-space: nowrap;
        }
        .ag-plugin-table td {
          padding: 8px 10px; border-bottom: 1px solid #1e293d; color: #e2e8f0; vertical-align: middle;
        }
        .ag-plugin-table tr.ag-plugin-row { cursor: pointer; transition: background 0.12s; }
        .ag-plugin-table tr.ag-plugin-row:hover { background: #1a243a; }
        .ag-link-chip {
          display: inline-flex; align-items: center; gap: 4px; padding: 4px 10px; border-radius: 9999px;
          font-size: 11.5px; font-weight: 600; cursor: pointer;
          background: rgba(56, 189, 248, 0.12); color: #7dd3fc; border: 1px solid rgba(56, 189, 248, 0.35);
        }
        .ag-link-chip:hover { background: rgba(56, 189, 248, 0.24); }
        .ag-assist-history {
          margin-top: 8px; border: 1px solid #24314a; border-radius: 8px; background: #131b2c;
          overflow: hidden; min-width: 0;
        }
        .ag-assist-history > summary {
          cursor: pointer; list-style: none; padding: 7px 10px; font-size: 11.5px; font-weight: 600;
          color: #93c5fd; display: flex; align-items: center; justify-content: space-between; gap: 6px;
          user-select: none;
        }
        .ag-assist-history > summary::-webkit-details-marker { display: none; }
        .ag-assist-history > summary::after { content: '▾'; font-size: 11px; color: #64748b; }
        .ag-assist-history[open] > summary::after { content: '▴'; }
        .ag-assist-history-list {
          border-top: 1px solid #202c44; padding: 6px 10px; display: flex; flex-direction: column; gap: 6px;
          min-width: 0;
        }
        .ag-assist-history-row {
          display: flex; flex-wrap: wrap; align-items: baseline; gap: 5px 6px; font-size: 11px; line-height: 1.45;
          color: #cbd5e1; border-bottom: 1px dashed #1e293d; padding-bottom: 5px;
          min-width: 0; word-break: break-word; overflow-wrap: anywhere;
        }
        .ag-assist-history-row:last-child { border-bottom: none; padding-bottom: 0; }
        .ag-assist-history-time { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10.5px; color: #94a3b8; white-space: nowrap; }
        .ag-assist-history-diag { font-size: 10.5px; color: #64748b; word-break: break-all; }
      `;
      document.head.appendChild(style);
    }

    function renderSparklineHtml(turns, opts) {
      const prefixOnly = Boolean(opts?.prefixOnly);
      const recent = (turns || [])
        .filter((t) => !t.isError)
        .slice(0, 10)
        .reverse();
      if (recent.length < 2) return '';
      const bars = recent
        .map((t) => {
          const useMeasured = !prefixOnly && Boolean(t.usage?.found);
          const val = useMeasured ? t.usage.hitPct ?? 0 : t.diff?.comparable ? t.diff.prefixMatchPct ?? 100 : 100;
          const h = Math.max(12, Math.min(100, Math.round(val)));
          const color = val >= 70 ? '#22c55e' : val >= 30 ? '#f59e0b' : '#ef4444';
          const tip = `${formatTimeLocal(t.ts)} · ${useMeasured ? '실측' : '프리픽스'} ${formatPct(val)}`;
          return `<div class="ag-spark-col" title="${escapeHtml(tip)}"><div class="ag-spark-bar" style="height:${h}%;background:${color};"></div></div>`;
        })
        .join('');
      const sparkLabel = prefixOnly ? `최근 ${recent.length}턴 추이 (프리픽스 일치율)` : `최근 ${recent.length}턴 추이`;
      return `
        <div style="display:flex;align-items:center;gap:10px;">
          <span style="font-size:11px;color:#94a3b8;white-space:nowrap;">${escapeHtml(sparkLabel)}</span>
          <div class="ag-spark-wrap" style="flex:1;">${bars}</div>
        </div>`;
    }

    function renderSegmentMapHtml(segMap) {
      if (!Array.isArray(segMap) || segMap.length === 0) return '';
      // 24개 초과 장기 대화에서는 연속된 일반 ok/after 블록을 자동 병합해 BP 핀과 깨짐 구간이 잘리지 않게 유지
      let items = segMap;
      if (segMap.length > 24) {
        items = [];
        for (const s of segMap) {
          const prev = items[items.length - 1];
          const canMerge =
            prev &&
            !prev.hasCachePoint &&
            !s.hasCachePoint &&
            prev.state === s.state &&
            (s.state === 'ok' || s.state === 'after') &&
            prev.idx > 0;
          if (canMerge) {
            prev.chars += s.chars;
            prev.mergedCount = (prev.mergedCount || 1) + 1;
            prev.label = `${prev.startLabel}..#${s.idx + 1} (${prev.mergedCount}개)`;
          } else {
            items.push({ ...s, startLabel: `#${s.idx + 1}`, mergedCount: 1 });
          }
        }
      }
      const total = Math.max(1, items.reduce((a, s) => a + Math.max(40, s.chars), 0));
      const blocks = items
        .map((s) => {
          const w = Math.max(2, (Math.max(40, s.chars) / total) * 100);
          const cls = s.state === 'broken' ? 'ag-seg-broken' : s.state === 'after' ? 'ag-seg-after' : 'ag-seg-ok';
          const bpMark = s.hasCachePoint ? 'BP' : '';
          const tip =
            s.mergedCount > 1
              ? `${s.label} (${formatNumber(s.chars)}자)`
              : `#${s.idx + 1} ${s.label} (${formatNumber(s.chars)}자${s.hasCachePoint ? ' · cache_control' : ''})`;
          return `<div class="ag-seg ${cls}" style="flex:${w.toFixed(2)} 1 0%;" title="${escapeHtml(tip)}">${bpMark}</div>`;
        })
        .join('');
      return `
        <div>
          <div style="font-size:11px;color:#94a3b8;margin-bottom:4px;">프롬프트 세그먼트 맵 (초록=캐시 일치 · 빨강=최초 깨짐 · BP=캐시 핀)</div>
          <div class="ag-segmap">${blocks}</div>
        </div>`;
    }

    function renderToastSlot() {
      const slot = document.getElementById('ag-toast-slot');
      if (!slot) return;
      slot.innerHTML = copyToastText
        ? `<div class="ag-banner ag-banner-safe" style="margin:8px 18px 0;">${escapeHtml(copyToastText)}</div>`
        : '';
    }

    function showTempToast(msg) {
      copyToastText = msg;
      if (toastTimerId != null) {
        clearTimeout(toastTimerId);
        pendingTimers.delete(toastTimerId);
        toastTimerId = null;
      }
      renderToastSlot();
      toastTimerId = scheduleTimer(() => {
        toastTimerId = null;
        copyToastText = '';
        if (isDashboardOpen) renderToastSlot();
      }, 3200);
    }

    function renderDashboard(opts) {
      ensureDashboardStyles();
      const prevScrollTop = opts && opts.resetScroll ? 0 : document.querySelector('.ag-body')?.scrollTop || 0;

      // 활성 레인이 초기화·만료되었으면 메인으로 자동 복귀
      if (activeLaneId !== 'main' && activeLaneId !== 'plugin_summary' && !store.pluginLanes.has(activeLaneId)) {
        activeLaneId = 'main';
      }
      if (activeLaneId === 'plugin_summary' && store.pluginLanes.size === 0) {
        activeLaneId = 'main';
      }

      const activePluginLane =
        activeLaneId !== 'main' && activeLaneId !== 'plugin_summary' ? store.pluginLanes.get(activeLaneId) || null : null;
      const isPluginSummaryView = activeLaneId === 'plugin_summary';
      const isPluginSubLaneView = Boolean(activePluginLane);
      const st = evaluateActiveScopeStatus();
      const ring = RING_COLORS[st.severity] || RING_COLORS.idle;
      const headUri = ANCHAN_HEADS[st.mood] || ANCHAN_HEADS.sleep;
      const pluginSummary = computePluginSummaryMetrics(store);
      const activeMainModels = new Set((store.mainHistory || []).filter((h) => !h.isError).map((h) => h.model));

      const buildScopeExportOpts = () => ({
        scope: activeLaneId,
        store,
        lane: activePluginLane,
        includePluginDiffSnippets,
        assistSummary: buildAssistExportSummary(),
        assistHistory: getScopedAssistTelemetryHistory(lastKnownChatKey),
      });

      const getScopeFileSlug = () => {
        if (activeLaneId === 'main') return 'main';
        if (activeLaneId === 'plugin_summary') return 'plugins';
        const slug = String(activePluginLane?.familySlug || 'plugin')
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, '-')
          .slice(0, 24);
        return slug || 'plugin';
      };

      const visibleLogs = isPluginSummaryView
        ? []
        : isPluginSubLaneView
          ? activePluginLane.history
          : showIgnoredAuxLogs
            ? [...store.mainHistory, ...store.ignoredAuxHistory].sort((a, b) => (b._seq || 0) - (a._seq || 0))
            : store.mainHistory;

      const deviceStorageBannerHtml = deviceStorageLoadFailed
        ? `<div class="ag-banner ag-banner-danger" id="ag-device-storage-banner" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
            <div><b>장치 설정 저장소 보호 모드:</b> ${escapeHtml(deviceStorageError || '손상된 장치 설정 데이터 감지')} 기존 데이터를 보호하기 위해 자동 저장이 잠겨 있습니다.</div>
            <button class="ag-btn ag-btn-sm" id="ag-device-reset-corrupt-storage" style="flex-shrink:0;">장치 설정 저장소 초기화</button>
          </div>`
        : '';
      let bannersHtml = '';
      if (showConsultExport) {
        const consultText = buildAiConsultExport(
          isPluginSubLaneView ? activePluginLane.history : store.history,
          st,
          config,
          lastKnownChatKey,
          store.diagnostics,
          buildScopeExportOpts()
        );
        const pluginSnipToggleHtml = isPluginSubLaneView
          ? `<label style="display:flex;align-items:center;gap:6px;font-size:11.5px;color:#fde68a;cursor:pointer;">
               <input type="checkbox" id="ag-export-plugin-snips" ${includePluginDiffSnippets ? 'checked' : ''} />
               플러그인 Diff 스니펫 포함 (대화 발췌 주의)
             </label>`
          : '';
        bannersHtml += `
          <div class="ag-export-box">
            <div class="ag-export-head">
              <div>
                <div style="font-weight:700;color:#e0f2fe;font-size:12.5px;">AI 상담용 로그 Export (Gemini · Claude · ChatGPT 복붙용)</div>
                <div style="font-size:11px;color:#94a3b8;margin-top:2px;">
                  API 키·토큰·사설 프록시 주소는 자동 마스킹되며, 플러그인 레인의 대화 입력 스니펫은 기본 제외됩니다.
                </div>
              </div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button class="ag-btn ag-btn-primary ag-btn-sm" id="ag-consult-copy-btn">클립보드 복사</button>
                <button class="ag-btn ag-btn-sm" id="ag-consult-select-btn">전체 선택</button>
                <button class="ag-btn ag-btn-sm" id="ag-consult-dl-btn">.md 파일 저장</button>
                <button class="ag-btn ag-btn-sm" id="ag-consult-close-btn">접기</button>
              </div>
            </div>
            ${pluginSnipToggleHtml}
            <textarea class="ag-export-ta" id="ag-consult-ta" readonly>${escapeHtml(consultText)}</textarea>
          </div>`;
      }
      if (store.permissionState.fetchLogs === 'denied') {
        bannersHtml += `
          <div class="ag-banner ag-banner-danger">
            <strong>fetchLogs 권한이 거부되어 있습니다.</strong>
            위쪽 <b>[지금 스캔]</b>을 눌러 <code>fetchLogs</code> 권한을 허용해 주세요.
            외부 통신 코드가 0줄인 100% 오프라인 분석기이며, API 키와 헤더는 RisuAI 본체가 제거해 전달합니다.
          </div>`;
      }
      if (store.diagnostics?.lastScanError && isGetFetchLogsUrlBugError(store.diagnostics.lastScanError)) {
        bannersHtml += `
          <div class="ag-banner ag-banner-danger">
            <strong>RisuAI / PocketRisu 본체 getFetchLogs URL 버그 감지:</strong>
            요청 로그에 <code>plugin://[PM] ...</code>처럼 대괄호나 공백이 들어간 비표준 주소가 기록되면 RisuAI 내부 <code>new URL(log.url)</code>이 예외를 던져 로그 조회가 막힙니다.
            공식 RisuAI 본체는 아직 미패치 상태이므로 RisuAI 자체 모델 프리셋을 사용하거나 해당 플러그인 프로바이더 호출 뒤 페이지를 1회 새로고침해 우회할 수 있으며, PocketRisu는 <code>v1.18.0</code> 이상으로 업데이트하면 정상 동작합니다.
          </div>`;
      }
      if (st.noCacheControlWarn) {
        bannersHtml += `
          <div class="ag-banner ag-banner-warn">
            <strong>Anthropic cache_control 미설정 감지:</strong>
            클로드 요청에 <code>cache_control</code> 핀이 0개입니다. 프리픽스가 유지되어도 서버 캐시 할인이 적용되지 않을 수 있으니 프롬프트 캐시 포인트를 확인해 주세요.
          </div>`;
      }
      if (st.repeatedWriteWarn) {
        bannersHtml += `
          <div class="ag-banner ag-banner-danger">
            <strong>반복 캐시 쓰기(1.25x~2x 과금) 주의:</strong>
            최근 2턴 연속으로 캐시가 새로 생성(<code>cache_creation</code>)되고 있습니다. 캐시가 매 턴 깨져 추가 비용이 나가고 있을 가능성이 높습니다.
          </div>`;
      }
      if (activeLaneId === 'main' && st.deadzoneDiag?.detected) {
        const dz = st.deadzoneDiag;
        const cls = dz.level === 'confirmed' ? 'ag-banner-danger' : 'ag-banner-warn';
        const dzDetail = String(dz.summary || '').replace(/^(?:Gemini 4 2,049 토큰 데드존 (?:초과|근접) (?:확정|위험|의심)\s*—\s*)/, '');
        bannersHtml += `
          <div class="ag-banner ${cls}">
            <strong>Gemini 4 2,049 토큰 데드존 초과 ${dz.level === 'confirmed' ? '확정' : '위험'}:</strong>
            ${escapeHtml(dzDetail)}.
            <b>[캐시 보정]</b> 탭의 정적 앵커 억제(M2)를 켜면 불변 규칙 카드를 앞단에 1회 고정해 꼬리를 2,049 미만으로 유지하며, 대형 <code>user #1</code> 블록이 있다면 체크포인트 #1 승격(선택)도 함께 사용할 수 있습니다.
          </div>`;
      } else if (activeLaneId === 'main' && st.deadzoneDiag?.transitionSuppressed) {
        bannersHtml += `
          <div class="ag-banner ag-banner-safe">
            <strong>보정 전환 첫 턴 완료:</strong>
            ${escapeHtml(st.deadzoneDiag.summary)}
          </div>`;
      }
      const isPrefixWatchMode =
        activeLaneId === 'main' &&
        Boolean(st.hasOpaqueStream) &&
        st.measuredHitPct == null &&
        (st.chatMeasuredCount || 0) === 0;
      if (st.hasOpaqueStream) {
        const shiftSuspectCount = Number(store.diagnostics?.pipeFetchLogShiftSuspectCount) || 0;
        const shiftRescuedCount = Number(store.diagnostics?.pipeFetchLogRescuedCount) || 0;
        const shiftNotes = [];
        if (shiftSuspectCount > 0) {
          shiftNotes.push(`비채팅·빈 바디 슬롯으로 응답이 밀린 흔적 ${shiftSuspectCount}건 감지`);
        }
        if (shiftRescuedCount > 0) {
          shiftNotes.push(`밀림 응답 ${shiftRescuedCount}건 자동 복구`);
        }
        const shiftNote = shiftNotes.length > 0 ? ` (${shiftNotes.join(' · ')})` : '';
        const opaqueBannerCls = isPrefixWatchMode ? '' : ' ag-banner-warn';
        const opaqueBannerTitle = isPrefixWatchMode
          ? '프리픽스 감시 모드 (서버 응답 미기록 환경):'
          : '일부 턴 스트리밍 응답 미기록 감지:';
        bannersHtml += `
          <div class="ag-banner${opaqueBannerCls}">
            <strong>${opaqueBannerTitle}</strong>
            공식 RisuAI Node 로컬리스·웹리스에서 서드파티 프로바이더(<code>nativeFetch</code>)를 쓰면 스트리밍을 꺼도 본체가 응답을 <code>Streamed Fetch</code>로 남겨 서버 실측 <code>cached_tokens</code>가 비어 있으며, Tauri에서는 부가 요청으로 <code>pipeFetchLog</code> 인덱스가 밀릴 수 있습니다${escapeHtml(shiftNote)}.
            현재 환경에서도 <b>프리픽스 파손 추적</b>과 <b>캐시 보정</b>은 정상 동작하며, 서버 실측 확인이 필요하면 PocketRisu 또는 RisuAI 내장 프로바이더 비스트리밍 경로에서 확인해 주세요.
          </div>`;
      }
      const latestActivePluginTurn = isPluginSubLaneView
        ? (activePluginLane.history || []).find((h) => !h.isError) || null
        : null;
      if (isPluginSubLaneView && latestActivePluginTurn?.pluginDiag?.parallelPrefixInverted) {
        const ph = latestActivePluginTurn.pluginDiag;
        bannersHtml += `
          <div class="ag-banner ag-banner-warn">
            <strong>병렬 프리픽스 역전 감지 (동시 형제 ${ph.siblingCount}개):</strong>
            앞쪽 공통 구간(~${formatNumber(ph.commonPrefixEstTokens)} tok)이 최소 캐시 토큰(${formatNumber(ph.minCacheTokens)}) 미만에서 분기되지만 뒤쪽 대화 컨텍스트(~${formatNumber(ph.sharedContextEstTokens)} tok)는 동일합니다.
            ${escapeHtml(ph.optimizationHint)}
          </div>`;
      }

      const ttlBadgeHtml = st.ttlInfo
        ? `<span id="ag-ttl-live" class="ag-badge ${st.ttlInfo.expired ? 'ag-badge-dim' : st.ttlInfo.expiringSoon ? 'ag-badge-amber' : 'ag-badge-info'}" title="${escapeHtml(st.ttlInfo.tooltip || '')}">${escapeHtml(st.ttlInfo.label)}</span>`
        : '';
      const effAlarmOn = config.ttlAlarmSec > 0 && config.alertBubble;
      const ttlAlarmLabel =
        config.ttlAlarmSec > 0
          ? config.alertBubble
            ? `만료알람 ${config.ttlAlarmSec}s`
            : '만료알람 OFF(말풍선꺼짐)'
          : '만료알람 OFF';
      const ttlAlarmToggleHtml =
        activeLaneId === 'main' && config.ttlMode !== 'off'
          ? `<button type="button" id="ag-ttl-alarm-toggle" class="ag-badge ${effAlarmOn ? 'ag-badge-amber' : 'ag-badge-dim'}" style="cursor:pointer;" title="클릭해 캐시 만료 임박 알람 켜기/끄기">${escapeHtml(ttlAlarmLabel)}</button>`
          : '';

      let tabBodyHtml = '';
      if (activeTab === 'logs') {
        // Progressive-disclosure: 플러그인 레인이 1개 이상일 때만 .ag-body 내부 단일 행 가로 스크롤 스위처 노출
        let laneSwitcherHtml = '';
        if (store.pluginLanes.size > 0) {
          const pluginPills = pluginSummary.rows
            .map(
              (r) =>
                `<button class="ag-lane-pill ${activeLaneId === r.laneId ? 'active' : ''}" data-lane-id="${escapeHtml(r.laneId)}" title="${escapeHtml(`${r.displayName} (${r.model}, ${r.callCount}회)`)}">${escapeHtml(r.displayName)} (${r.callCount})</button>`
            )
            .join('');
          laneSwitcherHtml = `
            <div class="ag-lane-rail" id="ag-lane-rail">
              <button class="ag-lane-pill ${activeLaneId === 'main' ? 'active' : ''}" data-lane-id="main">메인 채팅 (${store.mainHistory.length})</button>
              <button class="ag-lane-pill ${activeLaneId === 'plugin_summary' ? 'active' : ''}" data-lane-id="plugin_summary">플러그인 요약 (${store.pluginLanes.size})</button>
              ${pluginPills}
            </div>`;
        }

        const pWriteExtraUsd = pluginSummary ? (pluginSummary.totalWriteExtraUsd || 0) : 0;
        const pNetSavedUsd = pluginSummary ? (pluginSummary.totalNetSavedUsd || 0) : 0;
        const pSavedUsd = pluginSummary ? (pluginSummary.totalSavedUsd || 0) : 0;
        const pHasWriteExtra = pWriteExtraUsd > 0.0001;
        const pShowNet = pHasWriteExtra && pNetSavedUsd > 0;
        const pHeadlineUsd = pShowNet ? pNetSavedUsd : pSavedUsd;
        const pSavePct =
          pluginSummary &&
          pluginSummary.totalUncachedSpendUsd > 0.00001 &&
          pNetSavedUsd > 0
            ? Math.round((pNetSavedUsd / pluginSummary.totalUncachedSpendUsd) * 100)
            : 0;
        const useChatScope = !isPluginSubLaneView && (st.chatMeasuredCount || 0) > 0;
        const cardSavedTokens = useChatScope ? (st.chatSavedTokens || 0) : (st.totalSavedTokens || 0);
        const cardSavedUsd = useChatScope ? (st.chatSavedUsd || 0) : (st.totalSavedUsd || 0);
        const cardNetSavedUsd = useChatScope ? (st.chatNetSavedUsd || 0) : (st.totalNetSavedUsd || 0);
        const cardWriteExtraUsd = useChatScope ? (st.chatWriteExtraUsd || 0) : (st.totalWriteExtraUsd || 0);
        const cardSpendUsd = useChatScope ? (st.chatSpendUsd || 0) : (st.totalSpendUsd || 0);
        const cardUncachedUsd = useChatScope ? (st.chatUncachedSpendUsd || 0) : (st.totalUncachedSpendUsd || 0);
        const hasWriteExtra = cardWriteExtraUsd > 0.0001;
        const showNetHeadline = hasWriteExtra && cardNetSavedUsd > 0;
        const headlineUsd = showNetHeadline ? cardNetSavedUsd : cardSavedUsd;
        const savePct =
          cardUncachedUsd > 0.00001 && cardNetSavedUsd > 0
            ? Math.round((cardNetSavedUsd / cardUncachedUsd) * 100)
            : 0;

        let prefixWatchCardsHtml = '';
        if (isPrefixWatchMode) {
          const mainPool = (store.mainHistory || []).filter((h) => h && !h.isError && h.isLikelyMain);
          const hasScopedKey = Boolean(lastKnownChatKey && lastKnownChatKey !== 'default');
          const scopedMainPool = hasScopedKey ? mainPool.filter((h) => h.chatKey === lastKnownChatKey) : mainPool;
          const latestWatchTurn = (scopedMainPool.length > 0 ? scopedMainPool : mainPool)[0] || null;
          const ld = latestWatchTurn?.diff || null;

          const isBenignWatch = BENIGN_PREFIX_CODES.has(ld?.causeCode);
          const pfValText = st.lastPrefixPct != null ? formatPct(st.lastPrefixPct) : '기준 턴';
          const pfValColor =
            st.lastPrefixPct != null
              ? st.lastPrefixPct >= 95 || ld?.afterBreakpoint
                ? '#86efac'
                : st.lastPrefixPct < config.prefixWarnPct && !isBenignWatch
                  ? '#fca5a5'
                  : '#7dd3fc'
              : '#cbd5e1';

          let keptValText = '-';
          let keptSubText = '로컬 프롬프트 추정치 · 서버 실측 아님';
          if (ld?.comparable && typeof ld.samePrefixEstTokens === 'number') {
            keptValText = `~${formatNumber(ld.samePrefixEstTokens)} tok`;
            keptSubText = `전체 ~${formatNumber(latestWatchTurn?.estTokens || 0)} tok 중 일치 · 추정치`;
          } else if (ld?.causeCode === 'baseline') {
            keptValText = `기준 ~${formatNumber(latestWatchTurn?.estTokens || 0)} tok`;
            keptSubText = '첫 기준 턴 · 다음 턴부터 비교';
          } else if (ld?.causeCode === 'stateful_chain') {
            keptValText = '상태 체인';
            keptSubText = '서버 상태 체인 유지 · 추정치';
          } else if (ld?.causeCode === 'truncated_log_measured_only') {
            keptValText = '비교 불가';
            keptSubText = '2MB 로그 절단 · 비교 생략';
          } else if (latestWatchTurn) {
            keptValText = `~${formatNumber(latestWatchTurn.estTokens || 0)} tok`;
            keptSubText = '로컬 프롬프트 기준 · 추정치';
          }

          let breakValText = '대기 (기준 턴)';
          let breakValColor = '#cbd5e1';
          let breakSubText = '다음 턴부터 파손 지점 추적';
          if (ld?.comparable) {
            if (ld.afterBreakpoint) {
              breakValText = 'BP 뒤 변경';
              breakValColor = '#86efac';
              breakSubText = `캐시 핀(#${(latestWatchTurn?.lastBpIdx ?? 0) + 1}) 앞 100% 보호`;
            } else if (!ld.firstDiff) {
              breakValText = '파손 없음';
              breakValColor = '#86efac';
              breakSubText = '직전 턴 앞부분 100% 유지';
            } else {
              const fd = ld.firstDiff;
              breakValText = `#${fd.segIndex + 1} (${fd.role})`;
              breakValColor = (ld.prefixMatchPct ?? 100) < config.prefixWarnPct && !isBenignWatch ? '#fca5a5' : '#fde68a';
              breakSubText = ld.culpritLorebook
                ? `로어북: ${ld.culpritLorebook}`
                : sanitizeCauseLabelForSafeReport(ld);
            }
            if (st.deadzoneDiag?.detected) {
              breakSubText = `${breakSubText} · 데드존 주의`;
            }
          }

          const watchModelCtx = resolveAssistModelContext(store, lastKnownChatKey, getScopedChatObj(), lastKnownRuntimeHints);
          const watchElig = evaluateAssistEligibility(assistConfig, lastKnownChatKey, watchModelCtx);
          const watchTel = getScopedAssistTelemetry(lastKnownChatKey);
          let assistValText = '보정 OFF';
          let assistValColor = '#94a3b8';
          let assistSubText = '[캐시 보정] 탭에서 Gemini 보정 가능';
          if (assistConfig.enabled && watchElig.active) {
            assistValText = '보정 활성';
            assistValColor = '#86efac';
            assistSubText =
              watchTel?.status === 'applied' ? '최근 턴 보정 적용됨 · 프리픽스 보호' : '현재 방 보정 적용 대기';
          } else if (assistConfig.enabled) {
            assistValText = '대기';
            assistValColor = '#fde68a';
            assistSubText = watchElig.label || '현재 방 적용 대상 외';
          }

          prefixWatchCardsHtml = `
            <div class="ag-watch-bar" id="ag-prefix-watch-bar">
              <span><strong>프리픽스 감시 모드 · 서버 실측 미기록</strong></span>
              <span class="ag-watch-bar-note">로컬 프롬프트 비교 기준 (서버 cached_tokens 실측과 별도)</span>
            </div>
            <div class="ag-cards">
              <div class="ag-card">
                <div class="ag-card-label">프리픽스 일치율 (로컬 비교)</div>
                <div class="ag-card-val" style="color:${pfValColor};">${escapeHtml(pfValText)}</div>
                <div class="ag-card-sub">기준 ${config.prefixWarnPct}% 미만 경보 · 서버 실측 아님</div>
              </div>
              <div class="ag-card">
                <div class="ag-card-label">유지 프리픽스 (추정)</div>
                <div class="ag-card-val">${escapeHtml(keptValText)}</div>
                <div class="ag-card-sub">${escapeHtml(keptSubText)}</div>
              </div>
              <div class="ag-card">
                <div class="ag-card-label">최근 분기 지점</div>
                <div class="ag-card-val" style="color:${breakValColor};">${escapeHtml(breakValText)}</div>
                <div class="ag-card-sub">${escapeHtml(breakSubText)}</div>
              </div>
              <div class="ag-card">
                <div class="ag-card-label">캐시 보정 상태</div>
                <div class="ag-card-val" style="color:${assistValColor};">${escapeHtml(assistValText)}</div>
                <div class="ag-card-sub">${escapeHtml(assistSubText)}</div>
              </div>
            </div>`;
        }

        const cardsHtml = isPluginSummaryView
          ? `
            <div class="ag-cards">
              <div class="ag-card">
                <div class="ag-card-label">플러그인 가중 적중률</div>
                <div class="ag-card-val">${pluginSummary.weightedHitPct != null ? formatPct(pluginSummary.weightedHitPct) : '미측정'}</div>
                <div class="ag-card-sub">총 ${pluginSummary.totalCalls}회 호출 합산</div>
              </div>
              <div class="ag-card">
                <div class="ag-card-label">독립 플러그인 레인</div>
                <div class="ag-card-val">${pluginSummary.laneCount}개</div>
                <div class="ag-card-sub">${pluginSummary.belowMinTokenLanes > 0 ? `최소토큰 미달 ${pluginSummary.belowMinTokenLanes}개` : '메인 채팅과 완전 분리'}</div>
              </div>
              <div class="ag-card">
                <div class="ag-card-label">플러그인 추정 총지출</div>
                <div class="ag-card-val" style="color:#fde68a;">${formatUsd(pluginSummary.totalSpendUsd)}</div>
                <div class="ag-card-sub">${pluginSummary.totalUncachedSpendUsd > 0.00001 ? `비캐시 가정 ${formatUsd(pluginSummary.totalUncachedSpendUsd)}` : '백그라운드 실측 비용 합계'}</div>
              </div>
              <div class="ag-card">
                <div class="ag-card-label">플러그인 추정 절감액</div>
                <div class="ag-card-val" style="color:#86efac;">${formatUsd(pHeadlineUsd)}${pSavePct > 0 ? `<span style="font-size:12px;font-weight:700;opacity:0.88;margin-left:4px;white-space:nowrap;">(-${pSavePct}%)</span>` : ''}</div>
                <div class="ag-card-sub">캐시 히트 ${formatNumber(pluginSummary.totalCachedTokens)} tok</div>
                ${pHasWriteExtra ? `<div class="ag-card-sub">${pShowNet ? `총할인 ${formatUsd(pSavedUsd)} · 쓰기 +${formatUsd(pWriteExtraUsd)}` : `순절감 ${formatUsd(pNetSavedUsd)} · 쓰기 +${formatUsd(pWriteExtraUsd)}`}</div>` : ''}
              </div>
            </div>`
          : isPrefixWatchMode
            ? prefixWatchCardsHtml
            : `
            <div class="ag-cards">
              <div class="ag-card">
                <div class="ag-card-label">최근 실측 캐시 적중률</div>
                <div class="ag-card-val">${st.measuredHitPct != null ? formatPct(st.measuredHitPct) : '미측정'}</div>
                <div class="ag-card-sub">저적중 연속 ${st.lowStreak} / ${config.cacheWarnStreak}턴</div>
              </div>
              <div class="ag-card">
                <div class="ag-card-label">최근 프리픽스 일치율</div>
                <div class="ag-card-val">${st.lastPrefixPct != null ? formatPct(st.lastPrefixPct) : '-'}</div>
                <div class="ag-card-sub">기준 ${config.prefixWarnPct}% 미만 경보</div>
              </div>
              <div class="ag-card">
                <div class="ag-card-label">${useChatScope ? '이번 챗 캐시 히트' : '누적 캐시 히트 토큰'}</div>
                <div class="ag-card-val">${formatNumber(cardSavedTokens)}</div>
                <div class="ag-card-sub">${isPluginSubLaneView ? '이 레인 실측 합계' : useChatScope ? '이번 챗 실측 합계' : '이 세션 실측 합계'}</div>
              </div>
              <div class="ag-card">
                <div class="ag-card-label">${useChatScope ? '이번 챗 캐시 절감' : '추정 캐시 절감액'}</div>
                <div class="ag-card-val" style="color:#86efac;">${formatUsd(headlineUsd)}${savePct > 0 ? `<span style="font-size:12px;font-weight:700;opacity:0.88;margin-left:4px;white-space:nowrap;">(-${savePct}%)</span>` : ''}</div>
                <div class="ag-card-sub">${cardUncachedUsd > 0.00001 ? `실측 ${formatUsd(cardSpendUsd)} / 비캐시 ${formatUsd(cardUncachedUsd)}` : '주요 모델 단가 기준'}</div>
                ${hasWriteExtra ? `<div class="ag-card-sub">${showNetHeadline ? `총할인 ${formatUsd(cardSavedUsd)} · 쓰기 +${formatUsd(cardWriteExtraUsd)}` : `순절감 ${formatUsd(cardNetSavedUsd)} · 쓰기 +${formatUsd(cardWriteExtraUsd)}`}</div>` : ''}
              </div>
            </div>`;

        if (isPluginSummaryView) {
          const hintBanners = pluginSummary.parallelPrefixHints
            .map(
              (ph) => `
                <div class="ag-banner ag-banner-warn">
                  <strong>병렬 프리픽스 역전 감지 (동시 형제 ${ph.siblingCount}개):</strong>
                  공통 앞부분 ~${formatNumber(ph.commonPrefixEstTokens)} tok (&lt; 최소 ${formatNumber(ph.minCacheTokens)} tok) / 공유 후행 대화 ~${formatNumber(ph.sharedContextEstTokens)} tok.<br/>
                  ${escapeHtml(ph.optimizationHint)}
                </div>`
            )
            .join('');
          const minTokBanner =
            pluginSummary.belowMinTokenLanes > 0
              ? `<div class="ag-banner"><b>최소 캐시 토큰 미달 레인 ${pluginSummary.belowMinTokenLanes}개:</b> 프롬프트 파손이 아니라 모델의 최소 캐시 토큰 하한 미만이라 0%로 표시됩니다.</div>`
              : '';
          const rowsHtml = pluginSummary.rows
            .map(
              (r) => `
                <tr class="ag-plugin-row" data-jump-lane="${escapeHtml(r.laneId)}">
                  <td style="font-weight:600;color:#e0f2fe;">${escapeHtml(r.displayName)}</td>
                  <td style="font-family:monospace;color:#cbd5e1;">${escapeHtml(safeSlice(r.model, 24))}</td>
                  <td>${r.callCount}회</td>
                  <td>${r.latestHitPct != null ? formatPct(r.latestHitPct) : '-'}</td>
                  <td>${r.latestPrefixPct != null ? formatPct(r.latestPrefixPct) : '기준'}</td>
                  <td>${formatUsd(r.spendUsd)}</td>
                  <td style="color:${r.parallelPrefixInverted ? '#fde68a' : r.belowMinCacheTokens ? '#93c5fd' : '#cbd5e1'};">${escapeHtml(r.keyDiag)}</td>
                </tr>`
            )
            .join('');
          const summaryTableHtml = `
            <div style="font-size:11.5px;color:#94a3b8;">행 클릭 시 해당 플러그인 레인의 상세 Diff·세그먼트 맵으로 이동합니다.</div>
            <div class="ag-plugin-table-wrap">
              <table class="ag-plugin-table">
                <thead>
                  <tr>
                    <th>레인명</th>
                    <th>모델</th>
                    <th>호출</th>
                    <th>최근 실측</th>
                    <th>프리픽스</th>
                    <th>추정 비용</th>
                    <th>핵심 진단</th>
                  </tr>
                </thead>
                <tbody>${rowsHtml}</tbody>
              </table>
            </div>`;
          tabBodyHtml = `${laneSwitcherHtml}${bannersHtml}${cardsHtml}${hintBanners}${minTokBanner}${summaryTableHtml}`;
        } else {
          const sparkHtml = renderSparklineHtml(visibleLogs, { prefixOnly: isPrefixWatchMode });
          const diag = store.diagnostics || {};
          const mediaNote =
            (diag.ignoredMediaCount || 0) > 0 ? ` · 비채팅 제외: ${diag.ignoredMediaCount}건` : '';
          const skippedPluginNote =
            config.collectionMode === 'main_only' && (diag.skippedPluginCount || 0) > 0
              ? ` · 플러그인 생략: ${diag.skippedPluginCount}건`
              : '';
          const rightControls = !isPluginSubLaneView
            ? `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                 ${
                   store.pluginLanes.size > 0
                     ? `<button class="ag-link-chip" id="ag-jump-plugins-chip">분리된 플러그인 레인 ${store.pluginLanes.size}개 보기 →</button>`
                     : ''
                 }
                 ${
                   store.ignoredAuxHistory.length > 0
                     ? `<label style="display:flex;align-items:center;gap:5px;font-size:11.5px;color:#94a3b8;cursor:pointer;">
                          <input type="checkbox" id="ag-toggle-ignored-aux" ${showIgnoredAuxLogs ? 'checked' : ''} />
                          수동 무시 모델 (${store.ignoredAuxHistory.length})
                        </label>`
                     : ''
                 }
               </div>`
            : `<div style="font-size:11.5px;color:#94a3b8;">서브레인: <b style="color:#e0f2fe;">${escapeHtml(activePluginLane.displayName)}</b></div>`;

          const filterBar = `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <div style="font-size:12px;color:#94a3b8;">
                기록 ${visibleLogs.length}건 · 마지막 스캔 ${store.lastScanAt ? formatTimeLocal(store.lastScanAt) : '없음'}${escapeHtml(mediaNote)}${escapeHtml(skippedPluginNote)}
              </div>
              ${rightControls}
            </div>`;

          let listHtml = '';
          if (visibleLogs.length === 0) {
            const diagParts = [
              `스캔상태: ${diag.lastScanStatus || '-'}`,
              `원본 fetchLog: ${diag.rawLogCount ?? 0}건`,
              `병합: ${diag.collapsedCount ?? 0}건`,
              `빈 바디 스킵: ${diag.emptyBodySkippedCount ?? 0}건`,
              `LLM인식: ${diag.recognizedCount ?? 0}건`,
              `비채팅 제외: ${diag.ignoredMediaCount ?? 0}건`,
              `미인식: ${diag.unrecognizedCount ?? 0}건`,
              ...((diag.pipeFetchLogShiftSuspectCount || 0) > 0
                ? [`pipeFetchLog 밀림 의심: ${diag.pipeFetchLogShiftSuspectCount}건`]
                : []),
              ...((diag.pipeFetchLogRescuedCount || 0) > 0
                ? [`pipeFetchLog 밀림 복구: ${diag.pipeFetchLogRescuedCount}건`]
                : []),
              `훅: ${diag.hookStatus || '-'}${diag.hookMode ? `(${diag.hookMode})` : ''} ${diag.hookFireCount ?? 0}회`,
            ];
            const errHtml =
              diag.lastScanError || diag.hookError
                ? `<div style="margin-top:8px;color:#fca5a5;font-size:11.5px;font-family:monospace;word-break:break-all;">${
                    diag.lastScanError ? `스캔 오류: ${escapeHtml(diag.lastScanError)}` : ''
                  }${diag.lastScanError && diag.hookError ? ' / ' : ''}${
                    diag.hookError ? `훅 오류: ${escapeHtml(diag.hookError)}` : ''
                  }</div>`
                : '';
            const sampleHtml =
              Array.isArray(diag.unrecognizedSamples) && diag.unrecognizedSamples.length > 0
                ? `<div style="margin-top:6px;color:#fde68a;font-size:11px;font-family:monospace;word-break:break-all;">미인식 샘플: ${escapeHtml(diag.unrecognizedSamples.join(' | '))}</div>`
                : '';
            const pluginHintHtml =
              !isPluginSubLaneView && store.pluginLanes.size > 0
                ? `<div style="margin-top:6px;color:#7dd3fc;font-size:11.5px;">분리된 플러그인 레인 ${store.pluginLanes.size}개가 수집되어 있습니다. 위 레인 스위처에서 확인해 주세요.</div>`
                : '';
            listHtml = `
              <div class="ag-empty">
                아직 감지된 LLM 채팅 로그가 없습니다.<br/>
                채팅을 한두 턴 진행하거나 위쪽의 <b>[지금 스캔]</b> 버튼을 눌러 최근 로그를 읽어 오십시오.<br/>
                <span style="font-size:11.5px;color:#64748b;">
                  참고: 자체 프록시와 별도 프로바이더도 RisuAI의 nativeFetch · risuFetch를 쓰면 자동 포착됩니다.
                </span>
                <div style="margin-top:10px;padding:8px 10px;border-radius:8px;background:#0d1424;border:1px solid #22304a;font-size:11px;color:#94a3b8;text-align:left;">
                  <div style="font-family:monospace;color:#cbd5e1;">${escapeHtml(diagParts.join(' · '))}</div>
                  ${errHtml}
                  ${sampleHtml}
                  ${pluginHintHtml}
                </div>
              </div>`;
          } else {
            listHtml = `<div class="ag-list">${visibleLogs
              .map((item) => {
                const isExpanded = expandedEntryId === item.id;
                const u = item.usage || {};
                const d = item.diff || {};
                const costM = estimateTurnCostMetrics(item);

                let usageBadge = `<span class="ag-badge ag-badge-dim">실측 없음</span>`;
                if (item.isError) {
                  usageBadge = `<span class="ag-badge ag-badge-warn">HTTP ${escapeHtml(item.status ?? 'ERR')} 오류</span>`;
                } else if (u.found) {
                  if (item.usageSuspicious) {
                    usageBadge = `<span class="ag-badge ag-badge-amber">실측 ${formatPct(u.hitPct)} (응답 매칭 의심)</span>`;
                  } else if (item.pluginDiag?.belowMinCacheTokens) {
                    usageBadge = `<span class="ag-badge ag-badge-info">실측 0.0% (최소토큰 미달 ${formatNumber(u.promptTokens)}/${formatNumber(item.pluginDiag.minCacheTokens)})</span>`;
                  } else if (u.cacheCreationTokens > 0 && u.cachedTokens === 0) {
                    usageBadge = `<span class="ag-badge ag-badge-amber">캐시 생성 ${formatNumber(u.cacheCreationTokens)} tok</span>`;
                  } else {
                    const minTok = getMinCacheTokensForModel(item.model, item.format);
                    const cls =
                      d.causeCode === 'baseline' && (u.hitPct ?? 0) === 0
                        ? 'ag-badge-dim'
                        : d.causeCode !== 'baseline' && u.promptTokens >= minTok && (u.hitPct ?? 0) < config.cacheWarnPct
                          ? 'ag-badge-warn'
                          : 'ag-badge-ok';
                    usageBadge = `<span class="ag-badge ${cls}">실측 ${formatPct(u.hitPct)} (${formatNumber(u.cachedTokens)}/${formatNumber(u.promptTokens)})</span>`;
                  }
                } else if (u.mode === 'stream_opaque') {
                  usageBadge = `<span class="ag-badge ag-badge-info">스트리밍(응답 미기록)</span>`;
                } else if (u.mode === 'sse_no_usage') {
                  usageBadge = `<span class="ag-badge ag-badge-dim">SSE(usage 미포함)</span>`;
                }

                const benignCause = BENIGN_PREFIX_CODES.has(d.causeCode);
                let pfBadge = `<span class="ag-badge ag-badge-dim">기준 턴</span>`;
                if (item.isError) {
                  pfBadge = `<span class="ag-badge ag-badge-dim">통계 제외</span>`;
                } else if (d.causeCode === 'truncated_log_measured_only') {
                  pfBadge = `<span class="ag-badge ag-badge-info">2MB 절단(실측 전용)</span>`;
                } else if (d.causeCode === 'stateful_chain') {
                  pfBadge = `<span class="ag-badge ag-badge-ok">상태 체인</span>`;
                } else if (d.causeCode === 'plugin_payload_changed') {
                  pfBadge = `<span class="ag-badge ag-badge-ok">시스템 유지</span>`;
                } else if (d.comparable) {
                  const pfCls =
                    d.prefixMatchPct < config.prefixWarnPct && !benignCause
                      ? 'ag-badge-warn'
                      : d.prefixMatchPct >= 95 || d.afterBreakpoint
                        ? 'ag-badge-ok'
                        : 'ag-badge-info';
                  pfBadge = `<span class="ag-badge ${pfCls}">${d.afterBreakpoint ? 'BP앞 100%' : `프리픽스 ${formatPct(d.prefixMatchPct)}`}</span>`;
                } else if (item.laneKind === 'ignored_aux') {
                  pfBadge = `<span class="ag-badge ag-badge-dim">무시 모델</span>`;
                }

                const rerollTag = item.isReroll ? `<span class="ag-badge ag-badge-info">리롤</span>` : '';
                const repairedTag =
                  item.bodyTruncated === 'repaired' ? `<span class="ag-badge ag-badge-dim">2MB 복구</span>` : '';
                const rescuedTag = item.usageRescued
                  ? `<span class="ag-badge ag-badge-info" title="RisuAI Tauri pipeFetchLog 인덱스 밀림으로 비채팅·빈 바디 슬롯에 기록된 서버 실측 usage를 안전 가드 검증 후 복구했습니다.">밀림 복구</span>`
                  : '';
                const isIgnored = config.ignoredModels.includes(item.model);
                const modelInMainWarn = !isIgnored && activeMainModels.has(item.model);
                const targetRole = item.laneKind === 'main' ? 'plugin' : 'main';
                const overrideBtnLabel =
                  item.laneKind === 'main' ? '이 레인을 플러그인으로 분리' : '이 레인을 메인 채팅으로 지정';
                const safeOverrideHeader =
                  item.laneKind === 'main'
                    ? item._pluginSig?.displayName || item.model || ''
                    : item.laneLabel || item.model || '';

                const detailHtml = isExpanded
                  ? `
                    <div class="ag-detail">
                      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;">
                        <div style="display:flex;flex-wrap:wrap;gap:10px;font-size:12px;color:#cbd5e1;">
                          <span><b>포맷:</b> ${escapeHtml(item.format)}</span>
                          <span><b>모델:</b> ${escapeHtml(item.model)}</span>
                          <span><b>호스트:</b> ${escapeHtml(item.urlHost)}</span>
                          <span><b>세그먼트:</b> ${item.segmentCount}개 (~${formatNumber(item.estTokens)} tok)</span>
                          <span><b>cache_control:</b> ${item.cacheControlCount}개${item.cacheControlTtl ? ` (${escapeHtml(item.cacheControlTtl)})` : ''}</span>
                          ${
                            u.found
                              ? `<span><b>생성:</b> ${formatNumber(u.cacheCreationTokens)} · <b>출력:</b> ${formatNumber(u.outputTokens)}${u.thoughtTokens ? ` (추론 ${formatNumber(u.thoughtTokens)})` : ''} · <b>실측 요금:</b> ~${formatUsd(costM.totalCostUsd)} (출력·추론 ~${formatUsd(costM.outputCostUsd)}) · <b>절감:</b> ${formatUsd(costM.savedUsd)}${costM.writeExtraUsd > 0.0001 ? ` (순 ${formatUsd(costM.netSavedUsd)})` : ''}${costM.missedExtraUsd > 0.001 ? ` · <span style="color:#fca5a5;">파손 손실 ~${formatUsd(costM.missedExtraUsd)}</span>` : ''}</span>`
                              : ''
                          }
                        </div>
                        <div style="display:flex;gap:6px;flex-wrap:wrap;">
                          ${
                            item.templateKey
                              ? `<button class="ag-btn ag-btn-sm ag-btn-accent ag-lane-override-btn" data-template-key="${escapeHtml(item.templateKey)}" data-target-role="${targetRole}" data-model="${escapeHtml(item.model)}" data-header="${escapeHtml(safeOverrideHeader)}">${overrideBtnLabel}</button>`
                              : ''
                          }
                          <button class="ag-btn ag-btn-sm ag-ignore-model-btn" data-model="${escapeHtml(item.model)}" ${item.model === 'unknown' ? 'disabled title="모델명이 확인되지 않은 요청은 무시 목록에 추가할 수 없습니다."' : modelInMainWarn ? 'title="주의: 이 모델은 메인 채팅에서도 사용 중입니다. 레인 단위 분리를 권장합니다."' : ''}>
                            ${item.model === 'unknown' ? '모델 미확인' : isIgnored ? '보조 무시 해제' : '이 모델 보조로 무시'}
                          </button>
                        </div>
                      </div>
                      <div class="ag-banner ${d.comparable && d.prefixMatchPct < config.prefixWarnPct && !benignCause ? 'ag-banner-danger' : ''}">
                        <b>진단:</b> ${escapeHtml(d.causeLabel || '-')}
                        ${d.culpritLorebook ? ` <span class="ag-badge ag-badge-amber">로어북: ${escapeHtml(d.culpritLorebook)}</span>` : ''}
                      </div>
                      ${
                        item.geminiDeadzoneDiag?.detected
                          ? `<div class="ag-banner ${item.geminiDeadzoneDiag.level === 'confirmed' ? 'ag-banner-danger' : 'ag-banner-warn'}">
                               <b>Gemini 4 데드존:</b> ${escapeHtml(item.geminiDeadzoneDiag.summary)}
                             </div>`
                          : ''
                      }
                      ${(() => {
                        if (isPluginSubLaneView || item.laneKind === 'plugin' || item.isError) return '';
                        const isBenignDepthShiftHit =
                          d.causeCode === 'depth_shifted' &&
                          !d.culpritLorebook &&
                          (d.prefixMatchPct ?? 0) >= 95 &&
                          (d.prevTailEstTokens ?? 9999) < 500 &&
                          u.found &&
                          (u.hitPct ?? 0) >= 80 &&
                          !item.geminiDeadzoneDiag?.detected;
                        if (isBenignDepthShiftHit) return '';
                        const fix = getAssistFixRecommendation(
                          item.geminiDeadzoneDiag?.detected ? 'gemini_deadzone_overflow' : d.causeCode
                        );
                        if (!fix) return '';
                        const isModOn = Boolean(assistConfig.enabled && assistConfig.modules[fix.moduleKey]);
                        const curElig = evaluateAssistEligibility(
                          assistConfig,
                          lastKnownChatKey,
                          resolveAssistModelContext(store, lastKnownChatKey, getScopedChatObj(), lastKnownRuntimeHints)
                        );
                        const activeHere = isModOn && curElig.active;
                        const statusNote = activeHere
                          ? '<span class="ag-badge ag-badge-ok">보정 활성</span>'
                          : isModOn
                            ? `<span class="ag-badge ag-badge-amber">${escapeHtml(curElig.label)}</span>`
                            : fix.experimental
                              ? '<span class="ag-badge ag-badge-amber">실험적 보정</span>'
                              : '<span class="ag-badge ag-badge-info">안쨩 보정 추천</span>';
                        const actionBtn = activeHere
                          ? `<button class="ag-btn ag-btn-sm ag-diag-jump-assist-btn" data-module="${escapeHtml(fix.moduleKey)}">캐시 보정 상태 보기 →</button>`
                          : isModOn
                            ? `<button class="ag-btn ag-btn-sm ag-btn-accent ag-diag-jump-assist-btn" data-module="${escapeHtml(fix.moduleKey)}">보정 탭에서 적용 범위 확인 →</button>`
                            : fix.experimental
                              ? `<button class="ag-btn ag-btn-sm ag-btn-accent ag-diag-jump-assist-btn" data-module="${escapeHtml(fix.moduleKey)}">보정 탭에서 확인 (실험적) →</button>`
                              : `<button class="ag-btn ag-btn-sm ag-btn-primary ag-diag-enable-assist-btn" data-module="${escapeHtml(fix.moduleKey)}">이 보정 바로 켜기</button>`;
                        return `
                          <div class="ag-fix-card">
                            <div style="flex:1;min-width:180px;">
                              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:2px;">
                                ${statusNote}
                                <b>${escapeHtml(fix.moduleName)}</b>
                              </div>
                              <div style="color:#cbd5e1;">${escapeHtml(fix.desc)}</div>
                            </div>
                            <div style="display:flex;gap:6px;flex-wrap:wrap;">
                              ${actionBtn}
                            </div>
                          </div>`;
                      })()}
                      ${renderSegmentMapHtml(d.segmentMap)}
                      ${(() => {
                        if (!d.firstDiff) return '';
                        const hl = highlightDiffPair(d.firstDiff.prevSnippet, d.firstDiff.currSnippet);
                        return `
                            <div style="font-size:11.5px;color:#94a3b8;">
                              최초 분기 지점: <b>세그먼트 #${d.firstDiff.segIndex + 1} (${escapeHtml(d.firstDiff.label)})</b> · 오프셋 ${formatNumber(d.firstDiff.charOffset)}자
                            </div>
                            <div class="ag-diff-grid">
                              <div>
                                <div style="font-size:11px;color:#fca5a5;margin-bottom:4px;">직전 턴 (달라진 지점 강조)</div>
                                <div class="ag-codebox">${hl.prevHtml}</div>
                              </div>
                              <div>
                                <div style="font-size:11px;color:#fde047;margin-bottom:4px;">이번 턴 (달라진 지점 강조)</div>
                                <div class="ag-codebox">${hl.currHtml}</div>
                              </div>
                            </div>`;
                      })()}
                    </div>`
                  : '';

                return `
                  <div class="ag-item">
                    <div class="ag-item-head" data-entry-id="${escapeHtml(item.id)}">
                      <div class="ag-badges">
                        <span style="color:#94a3b8;font-size:11.5px;font-family:monospace;">${escapeHtml(formatTimeLocal(item.ts))}</span>
                        <span class="ag-badge">${escapeHtml(item.format)}</span>
                        <span style="font-weight:600;color:#f1f5f9;">${escapeHtml(item.model.slice(0, 34))}</span>
                        ${rerollTag}
                        ${repairedTag}
                      </div>
                      <div class="ag-badges">
                        ${usageBadge}
                        ${rescuedTag}
                        ${pfBadge}
                        <span style="color:#64748b;font-size:11px;">${isExpanded ? '▲' : '▼'}</span>
                      </div>
                    </div>
                    ${detailHtml}
                  </div>`;
              })
              .join('')}</div>`;
          }

          tabBodyHtml = `${laneSwitcherHtml}${bannersHtml}${cardsHtml}${sparkHtml}${filterBar}${listHtml}`;
        }
      } else if (activeTab === 'assist') {
        const curModelCtx = resolveAssistModelContext(store, lastKnownChatKey, getScopedChatObj(), lastKnownRuntimeHints);
        const curElig = evaluateAssistEligibility(assistConfig, lastKnownChatKey, curModelCtx);
        const curChatState = assistChatStates.get(lastKnownChatKey) || null;
        const curTel = getScopedAssistTelemetry(lastKnownChatKey);
        const curTelHistory = getScopedAssistTelemetryHistory(lastKnownChatKey);
        const assistHistoryHtml =
          curTelHistory.length > 0
            ? `<details class="ag-assist-history">
                 <summary>최근 보정 실행 이력 (${curTelHistory.length}건 · 세션 메모리)</summary>
                 <div class="ag-assist-history-list">
                   ${curTelHistory
                     .map((h) => {
                       const hTime = h.ts ? formatTimeLocal(h.ts) : '-';
                       const hBadgeCls =
                         h.status === 'applied'
                           ? 'ag-badge-ok'
                           : h.status === 'noop'
                             ? 'ag-badge-info'
                             : h.status === 'error'
                               ? 'ag-badge-warn'
                               : 'ag-badge-dim';
                       const hStatusText =
                         h.status === 'applied' ? 'applied' : `${h.status || '-'}${h.reason ? ` (${h.reason})` : ''}`;
                       const hPlace =
                         (Number(h.staticAnchorReplayedCount) || 0) > 0 && h.staticAnchorPlacement
                           ? ` [${h.staticAnchorPlacement}]`
                           : '';
                       const hDiag = h.modelDiag
                         ? `${h.modelDiag.source || 'none'}:${h.modelDiag.model || '-'}/${h.modelDiag.format || 'unknown'}`
                         : '';
                       return `<div class="ag-assist-history-row">
                         <span class="ag-assist-history-time">${escapeHtml(hTime)}</span>
                         <span class="ag-badge ${hBadgeCls}">${escapeHtml(hStatusText)}</span>
                         <span>${escapeHtml(h.label || '-')}${escapeHtml(hPlace)}${h.error ? ` · 오류=${escapeHtml(h.error)}` : ''}</span>
                         ${hDiag ? `<span class="ag-assist-history-diag">판별=${escapeHtml(hDiag)}</span>` : ''}
                       </div>`;
                     })
                     .join('')}
                 </div>
               </details>`
            : '';
        const roomOverrideMode = curElig.roomMode;
        const storageLockedAttr = assistStorageLoadFailed ? 'disabled' : '';

        const roomOverrideEntries = Object.entries(assistConfig.roomOverrides || {});
        const roomOverrideChips =
          roomOverrideEntries.length > 0
            ? roomOverrideEntries
                .map(([ck, meta]) => {
                  const mLabel = meta.mode === 'force_on' ? '강제 ON' : 'OFF';
                  const desc = meta.label || ck.slice(0, 18);
                  return `<span class="ag-badge" style="margin:2px 4px 2px 0;">[${mLabel}] ${escapeHtml(desc)} <button class="ag-btn ag-btn-sm ag-assist-remove-room-override-btn" data-chat-key="${escapeHtml(ck)}" style="border:none;padding:0 3px;background:transparent;color:#fca5a5;" ${storageLockedAttr}>×</button></span>`;
                })
                .join('')
            : '<span style="font-size:11.5px;color:#64748b;">없음 (모든 채팅방이 전역 설정을 따릅니다)</span>';

        const telTime = curTel?.ts ? formatTimeLocal(curTel.ts) : '-';
        const telStatusBadge = !curTel
          ? '<span class="ag-badge ag-badge-dim">아직 보정 실행 이력 없음</span>'
          : curTel.status === 'applied'
            ? '<span class="ag-badge ag-badge-ok">보정 적용됨</span>'
            : curTel.status === 'noop'
              ? '<span class="ag-badge ag-badge-info">변경 불필요 (안정)</span>'
              : curTel.status === 'error'
                ? '<span class="ag-badge ag-badge-warn">예외 패스스루</span>'
                : '<span class="ag-badge ag-badge-dim">자동 패스스루 / 스킵</span>';

        const stateStatsParts = [];
        if (curChatState) {
          stateStatsParts.push(`고정 로어북 앵커 ${curChatState.loreLedger?.length || 0}개`);
          const staticAnchorCount = curChatState.staticAnchorLedger?.length || 0;
          if (staticAnchorCount > 0) stateStatsParts.push(`정적 규칙 앵커 ${staticAnchorCount}개`);
          const frozenLtmCount = Object.keys(curChatState.ltmFrozenSlots || {}).length;
          if (frozenLtmCount > 0) stateStatsParts.push(`LTM 스마트 분할 ${frozenLtmCount}슬롯`);
          const alwaysFrozenCount = Object.keys(curChatState.frozenAlwaysLore || {}).length;
          if (alwaysFrozenCount > 0) stateStatsParts.push(`상시 로어북 스냅샷 델타 ${alwaysFrozenCount}개`);
          const alwaysTrackedCount = Object.keys(curChatState.alwaysLoreTracker || {}).length;
          if (alwaysTrackedCount > 0) stateStatsParts.push(`상시 CBS 감시 ${alwaysTrackedCount}개`);
          if (curChatState.sys0SuffixTracker?.confirmCount >= 2) stateStatsParts.push(`미등록 LTM 후미 감지 활성`);
          if (curChatState.windowStartChatId) stateStatsParts.push(`윈도우 핀 활성`);
          if (curChatState.frozenSystemBlocks) stateStatsParts.push(`시스템 기준선 동결 중`);
          if (curChatState.systemPromotionState?.autoRolledBack) {
            stateStatsParts.push(`체크포인트#1 자동 롤백됨`);
          } else if (assistConfig.modules.promoteStaticToSystem && curChatState.systemPromotionState?.promotedHashes?.length > 0) {
            stateStatsParts.push(`체크포인트#1 승격 활성`);
          }
          if (curChatState.inferredCeilingTokens) {
            stateStatsParts.push(`학습 상한 ~${formatNumber(curChatState.inferredCeilingTokens)} tok`);
          }
        }
        const prioBadgeMap = {
          idle: '<span class="ag-badge ag-badge-dim">대기 (보정 OFF)</span>',
          settled: '<span class="ag-badge ag-badge-ok">맨 뒤 배치 완료</span>',
          yield_verified: '<span class="ag-badge ag-badge-ok">2-Pass 검증 완료</span>',
          promoted_on_drift: '<span class="ag-badge ag-badge-info">역전 감지 → 맨 뒤 재배치됨</span>',
          persistent_conflict: '<span class="ag-badge ag-badge-warn">후행 충돌 지속 주의</span>',
          unavailable: '<span class="ag-badge ag-badge-amber">호스트 미지원</span>',
        };
        const prioBadgeHtml = prioBadgeMap[assistPriorityState.status] || prioBadgeMap.idle;
        const prioDetailText =
          assistPriorityState.lastDetail ||
          (assistConfig.enabled
            ? '부팅 시 +2.5초/+6.5초 지연 재배치와 fetchLogs 역전 자동 감지로 다른 LTM 플러그인 뒤에 실행됩니다.'
            : '캐시 보정을 켜면 beforeRequest 대기열 맨 뒤 배치가 자동으로 활성화됩니다.');
        const customLtmText = (assistConfig.customLtmRules || []).join('\n');
        const customLtmCount = (assistConfig.customLtmRules || []).length;
        const modelDetectLabel = curModelCtx.model
          ? `${curModelCtx.model} (${curModelCtx.format})`
          : curModelCtx.format !== 'unknown'
            ? curModelCtx.format
            : '미감지 (1턴 전송 후 자동 판별)';
        const maxCtxNote = curModelCtx.detectedMaxContext
          ? `감지된 maxContext: ${formatNumber(curModelCtx.detectedMaxContext)} tok`
          : 'maxContext 미감지 (오버플로 자동 학습)';

        const disabledAttr = !assistConfig.enabled || assistStorageLoadFailed ? 'disabled' : '';
        const focusCls = (key) => (assistFocusModule === key ? ' focused' : '');

        tabBodyHtml = `
          ${
            assistStorageLoadFailed
              ? `<div class="ag-banner ag-banner-danger" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
                   <div><b>보정 저장소 보호 모드:</b> ${escapeHtml(assistStorageError || '손상된 저장소 데이터 감지')} 기존 데이터를 보호하기 위해 자동 저장이 잠겨 있습니다.</div>
                   <button class="ag-btn ag-btn-sm" id="ag-assist-reset-corrupt-storage">손상된 보정 저장소 초기화</button>
                 </div>`
              : ''
          }
          ${
            store.permissionState.replacer === 'denied'
              ? `<div class="ag-banner ag-banner-danger">
                   <b>replacer 권한이 거부되어 있습니다.</b> 캐시 보정을 사용하려면 아래 마스터 스위치를 다시 켜서 RisuAI의 <code>replacer</code> 권한을 허용해 주세요.
                   (끄기 상태에서는 권한을 전혀 요청하지 않습니다.)
                 </div>`
              : ''
          }
          <div class="ag-assist-card master">
            <div class="ag-assist-row">
              <div style="flex:1;min-width:200px;">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-weight:700;font-size:13.5px;color:#f8fafc;">
                  <span>Gemini 암시적 캐싱 보정 (Opt-in)</span>
                  <span class="ag-badge ${curElig.active ? 'ag-badge-ok' : assistConfig.enabled ? 'ag-badge-amber' : 'ag-badge-dim'}">${escapeHtml(curElig.label)}</span>
                </div>
                <div class="ag-setting-desc" style="margin-top:4px;line-height:1.5;">
                  기본값은 <b>OFF</b>입니다. 켤 때만 <code>beforeRequest</code>(<code>replacer</code> 권한)를 동적으로 등록해 Token 0부터 <b>Strict Append-Only</b> 구조를 유지합니다.
                  재배치·주입되는 모든 동적 블록은 Gemini가 <code>systemInstruction</code>으로 끌어올리지 못하도록 항상 <code>role: 'user'</code>로 직렬화됩니다.
                </div>
              </div>
              <label style="display:inline-flex;align-items:center;gap:8px;font-weight:700;cursor:pointer;white-space:nowrap;">
                <input type="checkbox" id="ag-assist-enabled" ${assistConfig.enabled ? 'checked' : ''} />
                <span>${assistConfig.enabled ? 'ON' : 'OFF'}</span>
              </label>
            </div>
          </div>

          <div class="ag-assist-card">
            <div class="ag-assist-row">
              <div style="font-weight:600;color:#e0f2fe;">현재 방 보정 상태 & 최근 실행 결과</div>
              <button class="ag-btn ag-btn-sm" id="ag-assist-reset-room" ${storageLockedAttr}>이 방 기준선·앵커 초기화</button>
            </div>
            <div class="ag-assist-stat-grid">
              <div class="ag-card">
                <div class="ag-card-label">감지 모델 · 방 상태</div>
                <div style="font-size:12.5px;font-weight:700;color:#f8fafc;margin-top:3px;word-break:break-all;">${escapeHtml(modelDetectLabel)}</div>
                <div class="ag-card-sub">${escapeHtml(stateStatsParts.length > 0 ? stateStatsParts.join(' · ') : '아직 저장된 보정 상태 없음')}</div>
              </div>
              <div class="ag-card">
                <div class="ag-card-label">최근 beforeRequest 실행 (${escapeHtml(telTime)})</div>
                <div style="margin-top:4px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  ${telStatusBadge}
                  <span style="font-size:11.5px;color:#cbd5e1;">${escapeHtml(curTel?.label || '보정 ON 후 메시지를 전송하면 여기에 표시됩니다.')}</span>
                </div>
                ${
                  curTel?.error
                    ? `<div class="ag-card-sub" style="color:#fca5a5;">오류: ${escapeHtml(curTel.error)}</div>`
                    : curTel && curTel.beforeEstTokens > 0
                      ? `<div class="ag-card-sub">추정 토큰: ~${formatNumber(curTel.beforeEstTokens)} → ~${formatNumber(curTel.afterEstTokens)} tok${
                          typeof curTel.trailingPostEstTokens === 'number' && curTel.trailingPostEstTokens > 0
                            ? ` · 꼬리 <span style="color:${curTel.trailingPostEstTokens >= GEMINI4_DEADZONE_TOKENS ? '#fca5a5' : curTel.trailingPostEstTokens > GEMINI4_TAIL_SAFE_BUDGET_TOKENS ? '#fde68a' : '#86efac'};">~${formatNumber(curTel.trailingPostEstTokens)}/${formatNumber(GEMINI4_DEADZONE_TOKENS)} tok</span>`
                            : ''
                        }</div>`
                      : ''
                }
              </div>
            </div>
            ${assistHistoryHtml}
          </div>

          <div class="ag-setting-row">
            <div>
              <div style="font-weight:600;">모델 적용 범위</div>
              <div class="ag-setting-desc">Gemini 암시적 캐싱 전용(권장) 또는 모든 모델(프록시·OpenAI 등)에 적용할지 선택합니다.</div>
            </div>
            <select class="ag-select" id="ag-assist-model-scope" style="width:154px;" ${storageLockedAttr}>
              <option value="gemini" ${assistConfig.modelScope === 'gemini' ? 'selected' : ''}>Gemini만 (권장)</option>
              <option value="all" ${assistConfig.modelScope === 'all' ? 'selected' : ''}>모든 모델</option>
            </select>
          </div>

          <div class="ag-setting-row">
            <div>
              <div style="font-weight:600;">현재 채팅방별 보정 오버라이드</div>
              <div class="ag-setting-desc">특정 채팅방만 강제로 켜거나(비-Gemini·첫 턴 즉시 적용) 끌 수 있습니다.</div>
            </div>
            <select class="ag-select" id="ag-assist-room-override" style="width:154px;" ${storageLockedAttr}>
              <option value="inherit" ${roomOverrideMode === 'inherit' ? 'selected' : ''}>전역 설정 따름</option>
              <option value="force_on" ${roomOverrideMode === 'force_on' ? 'selected' : ''}>이 방 강제 ON</option>
              <option value="force_off" ${roomOverrideMode === 'force_off' ? 'selected' : ''}>이 방 OFF</option>
            </select>
          </div>

          <div class="ag-assist-card${focusCls('lorebookAnchor')}" data-assist-module="lorebookAnchor">
            <div class="ag-assist-row">
              <div style="flex:1;min-width:200px;">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-weight:600;">
                  <span>1. 턴-앵커 기반 동적 로어북 Append-Only 승격 · 상시 CBS 보호</span>
                  <span class="ag-badge ag-badge-info">injected_before_cache</span>
                  <span class="ag-badge ag-badge-info">removed_block</span>
                  <span class="ag-badge ag-badge-info">lorebook_cbs_mutated</span>
                </div>
                <div class="ag-setting-desc">
                  키워드·조건부 동적 로어북(중첩 CBS 포함)은 처음 발동한 턴 앵커에 <code>role: 'user'</code>로 영구 고정하고, 내부 CBS 변수가 매 턴 바뀌는 상시 활성(<code>alwaysActive</code>) 로어북은 크기와 꼬리 예산에 따라 꼬리 분리 또는 중립 스냅샷 델타로 자동 보호합니다.
                </div>
              </div>
              <input type="checkbox" id="ag-assist-mod-lorebook" ${assistConfig.modules.lorebookAnchor ? 'checked' : ''} ${disabledAttr} />
            </div>
          </div>

          <div class="ag-assist-card">
            <div class="ag-assist-row">
              <div style="flex:1;min-width:200px;">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-weight:600;color:#e0f2fe;">
                  <span>플러그인 실행 순서 (beforeRequest 맨 뒤 우선순위)</span>
                  ${prioBadgeHtml}
                  ${assistPriorityState.promotions > 0 ? `<span class="ag-badge ag-badge-dim">재배치 ${assistPriorityState.promotions}회</span>` : ''}
                  ${assistPriorityState.driftCount > 0 ? `<span class="ag-badge ag-badge-amber">역전 감지 ${assistPriorityState.driftCount}회</span>` : ''}
                </div>
                <div class="ag-setting-desc" style="margin-top:3px;line-height:1.45;">
                  ${escapeHtml(prioDetailText)}
                </div>
              </div>
              <button class="ag-btn ag-btn-sm" id="ag-assist-promote-tail" ${disabledAttr}>지금 맨 뒤로 밀기</button>
            </div>
            <div class="ag-assist-subcontrols">
              <label style="cursor:pointer;">
                <input type="checkbox" id="ag-assist-inflight-yield" ${assistConfig.inFlightTailYield ? 'checked' : ''} ${disabledAttr} />
                <span>2-Pass 즉시 양보 [실험적 · 공식 RisuAI Set 전용]</span>
              </label>
              <span>다른 LTM 플러그인이 뒤늦게 등록됐을 때 같은 턴 안에서 즉시 맨 뒤로 양보</span>
            </div>
          </div>

          <div class="ag-assist-card${focusCls('tailRelocation')}" data-assist-module="tailRelocation">
            <div class="ag-assist-row">
              <div style="flex:1;min-width:200px;">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-weight:600;">
                  <span>2. Depth 고정 주입 · 범용 장기기억(LTM) 꼬리 재배치 & 스마트 분할</span>
                  <span class="ag-badge ag-badge-info">depth_shifted</span>
                  <span class="ag-badge ag-badge-info">dynamic_memory</span>
                </div>
                <div class="ag-setting-desc">
                  순정 <b>HypaV3/V2/Supa</b> · <b>HypaPlus</b> · <b>JevArchive</b> · <b>Librarian(LIBRA·Flashback·HAYAKU·GRADIA)</b> · <b>Archive Center 2</b> 및 커스텀 LTM 블록을 범용 인식합니다.
                  턴 간 불변인 정적 규칙·설정 카드는 매 턴 꼬리에 재부착하지 않고 최초 1회 앞단 고정 영역에 앵커링해 <b>Gemini 4 2,049 토큰 데드존</b>을 자동 억제하며, 동적 기억·작가의 노트만 <code>role: 'user'</code> 꼬리로 분리합니다.
                </div>
              </div>
              <input type="checkbox" id="ag-assist-mod-tail" ${assistConfig.modules.tailRelocation ? 'checked' : ''} ${disabledAttr} />
            </div>
            <div class="ag-assist-subcontrols">
              <label>
                <span>LTM 처리 전략</span>
                <select class="ag-select" id="ag-assist-ltm-strategy" style="width:176px;" ${disabledAttr || !assistConfig.modules.tailRelocation ? 'disabled' : ''}>
                  <option value="auto" ${assistConfig.ltmStrategy === 'auto' ? 'selected' : ''}>스마트 자동 (권장)</option>
                  <option value="tail" ${assistConfig.ltmStrategy === 'tail' ? 'selected' : ''}>항상 전체 꼬리 재배치</option>
                  <option value="smart_split" ${assistConfig.ltmStrategy === 'smart_split' ? 'selected' : ''}>스마트 프리픽스+델타 분할</option>
                </select>
              </label>
              <label style="cursor:pointer;">
                <input type="checkbox" id="ag-assist-auto-unknown-ltm" ${assistConfig.autoDetectUnknownLtm !== false ? 'checked' : ''} ${disabledAttr || !assistConfig.modules.tailRelocation ? 'disabled' : ''} />
                <span>미등록 LTM 플러그인 자동 감지</span>
              </label>
            </div>
            <div style="display:flex;flex-direction:column;gap:6px;padding-top:8px;border-top:1px solid #202c44;">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                <span style="font-size:11.5px;color:#cbd5e1;font-weight:600;">커스텀 장기기억 태그 · 마커 (선택, 한 줄에 하나 · 현재 ${customLtmCount}개)</span>
                <div style="display:flex;gap:6px;">
                  <button class="ag-btn ag-btn-sm" id="ag-assist-save-custom-ltm" ${storageLockedAttr}>마커 저장</button>
                  ${customLtmCount > 0 ? `<button class="ag-btn ag-btn-sm" id="ag-assist-clear-custom-ltm" ${storageLockedAttr}>비우기</button>` : ''}
                </div>
              </div>
              <textarea class="ag-textarea" id="ag-assist-custom-ltm" placeholder="예시 (줄바꿈 구분):&#10;&lt;my_memory&gt;&#10;[CustomRecall]&#10;&lt;!-- MEM_START --&gt; :: &lt;!-- MEM_END --&gt;&#10;### Past Recall" ${storageLockedAttr}>${escapeHtml(customLtmText)}</textarea>
            </div>
          </div>

          <div class="ag-assist-card${focusCls('quantizedWindow')}" data-assist-module="quantizedWindow">
            <div class="ag-assist-row">
              <div style="flex:1;min-width:200px;">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-weight:600;">
                  <span>3. 청크 단위 슬라이딩 윈도우 (<code>db</code> 권한 불필요)</span>
                  <span class="ag-badge ag-badge-info">sliding_window</span>
                </div>
                <div class="ag-setting-desc">
                  컨텍스트 상한 도달 시 매 턴 1~2개씩 잘려 캐시가 전멸하는 현상을 막기 위해 청크 비율만큼 한 번에 정리하고 시작 앵커를 고정합니다. (${escapeHtml(maxCtxNote)})
                </div>
              </div>
              <input type="checkbox" id="ag-assist-mod-window" ${assistConfig.modules.quantizedWindow ? 'checked' : ''} ${disabledAttr} />
            </div>
            <div class="ag-assist-subcontrols">
              <label>
                <span>청크 절삭 비율</span>
                <select class="ag-select" id="ag-assist-window-chunk" style="width:94px;" ${disabledAttr || !assistConfig.modules.quantizedWindow ? 'disabled' : ''}>
                  <option value="15" ${assistConfig.windowChunkPct === 15 ? 'selected' : ''}>15%</option>
                  <option value="20" ${assistConfig.windowChunkPct === 20 ? 'selected' : ''}>20% (권장)</option>
                  <option value="25" ${assistConfig.windowChunkPct === 25 ? 'selected' : ''}>25%</option>
                  <option value="30" ${assistConfig.windowChunkPct === 30 ? 'selected' : ''}>30%</option>
                </select>
              </label>
              <label>
                <span>토큰 상한 (0=자동)</span>
                <input type="number" min="0" max="2000000" step="1000" class="ag-input" id="ag-assist-window-budget" style="width:104px;" value="${assistConfig.windowMaxTokens}" ${disabledAttr || !assistConfig.modules.quantizedWindow ? 'disabled' : ''} />
              </label>
            </div>
          </div>

          <div class="ag-assist-card${focusCls('systemFreeze')}" data-assist-module="systemFreeze">
            <div class="ag-assist-row">
              <div style="flex:1;min-width:200px;">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-weight:600;">
                  <span>4. 시스템 선두 미세변동 동결 + 꼬리 델타 패치</span>
                  <span class="ag-badge ag-badge-amber">실험적 · 기본 OFF</span>
                  <span class="ag-badge ag-badge-info">dynamic_macro</span>
                </div>
                <div class="ag-setting-desc">
                  선두 시스템 프롬프트의 시간·날짜·상태 변수 등 소폭 변동을 기준선에 동결하고 달라진 항목만 <code>role: 'user'</code> 꼬리 패치로 전달합니다. 변동 폭이 허용 상한을 넘으면(프리셋/카드 교체 등) 자동으로 새 기준선에 맞춥니다.
                </div>
              </div>
              <input type="checkbox" id="ag-assist-mod-sysfreeze" ${assistConfig.modules.systemFreeze ? 'checked' : ''} ${disabledAttr} />
            </div>
            <div class="ag-assist-subcontrols">
              <label>
                <span>자동 재기준선 임계치 (%)</span>
                <input type="number" min="3" max="35" class="ag-input" id="ag-assist-sysfreeze-pct" style="width:74px;" value="${assistConfig.systemFreezeMaxDiffPct}" ${disabledAttr || !assistConfig.modules.systemFreeze ? 'disabled' : ''} />
              </label>
              <span>초과 변동 시 동결하지 않고 새 시스템 프롬프트를 즉시 반영</span>
            </div>
          </div>

          <div class="ag-assist-card${focusCls('promoteStaticToSystem')}" data-assist-module="promoteStaticToSystem">
            <div class="ag-assist-row">
              <div style="flex:1;min-width:200px;">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-weight:600;">
                  <span>5. 체크포인트 #1 안전망: 대형 정적 블록 systemInstruction 승격</span>
                  <span class="ag-badge ag-badge-amber">선택 · 기본 OFF</span>
                  <span class="ag-badge ag-badge-info">Gemini 전용</span>
                </div>
                <div class="ag-setting-desc">
                  <code>#2 user #1</code> 등 대화 앞단에 위치한 대형 정적 설정 블록(6KB+ / 1,500+ tok)을 <code>systemInstruction</code>으로 승격합니다.
                  꼬리가 2,049 토큰을 초과해 체크포인트 #2가 깨져도 체크포인트 #1에서 70%+ 캐시를 방어합니다.
                  승격 블록이 2턴 이상 변동되면 자동으로 원본 위치로 안전 롤백되며, 토글을 끄면 즉시 원복됩니다. (Anthropic·OpenAI에는 적용되지 않으며, 일부 프리셋에서 system 권한이 강해져 응답 톤이 미세하게 달라질 수 있습니다.)
                </div>
                ${
                  curChatState?.systemPromotionState?.autoRolledBack
                    ? `<div style="margin-top:6px;font-size:11.5px;color:#fde68a;"><b>자동 롤백됨:</b> ${escapeHtml(curChatState.systemPromotionState.rollbackReason || '승격 블록 변동 감지')} — [이 방 기준선·앵커 초기화] 또는 토글 OFF→ON으로 재시도할 수 있습니다.</div>`
                    : ''
                }
              </div>
              <input type="checkbox" id="ag-assist-mod-promote-sys" ${assistConfig.modules.promoteStaticToSystem ? 'checked' : ''} ${disabledAttr} />
            </div>
          </div>

          <div class="ag-setting-row">
            <div>
              <div style="font-weight:600;">방별 오버라이드 저장 목록</div>
              <div class="ag-setting-desc">${roomOverrideChips}</div>
            </div>
          </div>

          <div class="ag-banner ag-banner-safe">
            <b>자동 충돌 회피 & 무변조 안전망:</b>
            보조 요청(<code>type !== 'model'</code>), <b>그룹챗 매니저 루쨩</b> 릴레이, <b>TokenSaver</b> 이어붙이기/PDF, <b>Explicit Cache(cachedContent)</b>, 보조 플러그인 프롬프트가 감지되면 자동으로 100% 패스스루합니다. 예외 발생 시에도 최상위 <code>try/catch</code>로 원본 요청을 그대로 전송합니다.
          </div>`;
      } else {
        const ignoredChips =
          config.ignoredModels.length > 0
            ? config.ignoredModels
                .map(
                  (m) =>
                    `<span class="ag-badge" style="margin-right:4px;">${escapeHtml(m)} <button class="ag-btn ag-btn-sm ag-unignore-btn" data-model="${escapeHtml(m)}" style="border:none;padding:0 3px;background:transparent;color:#fca5a5;">×</button></span>`
                )
                .join('')
            : '<span style="font-size:11.5px;color:#64748b;">없음</span>';

        const overrideEntries = Object.entries(config.laneOverrides || {});
        const overrideChips =
          overrideEntries.length > 0
            ? overrideEntries
                .map(([tk, meta]) => {
                  const roleLabel = meta.role === 'main' ? '메인' : '플러그인';
                  const desc = meta.headerPreview || meta.modelHint || tk.slice(0, 14);
                  return `<span class="ag-badge" style="margin:2px 4px 2px 0;">[${roleLabel}] ${escapeHtml(desc)} <button class="ag-btn ag-btn-sm ag-remove-override-btn" data-template-key="${escapeHtml(tk)}" style="border:none;padding:0 3px;background:transparent;color:#fca5a5;">×</button></span>`;
                })
                .join('')
            : '<span style="font-size:11.5px;color:#64748b;">없음</span>';

        tabBodyHtml = `
          <div class="ag-banner ag-banner-safe">
            <b>100% 오프라인 로컬 분석기 · 최소 권한:</b> 외부 통신 코드가 0줄이며, [캐시 보정]을 켜지 않는 한 <code>replacer</code> 권한을 전혀 요청하지 않습니다.
            플로팅 위젯을 끄면 메인 DOM에도 접근하지 않으며, 채팅·설정 메뉴 버튼으로 언제든 수동 스캔할 수 있습니다.
          </div>
          ${
            mainDomDeniedNotice
              ? `<div class="ag-banner ag-banner-danger">메인 DOM(<code>mainDom</code>) 권한이 거부되어 플로팅 위젯을 띄울 수 없습니다. 권한을 허용한 뒤 다시 켜 주세요.</div>`
              : ''
          }
          <div class="ag-setting-row">
            <div>
              <div style="font-weight:600;">감시 범위 (모니터링 스코프)</div>
              <div class="ag-setting-desc">메인 + 플러그인 독립 추적(all) 또는 메인 채팅만 단독 수집(main_only)을 선택합니다.</div>
            </div>
            <select class="ag-select" id="ag-set-scope" style="width:136px;">
              <option value="all" ${config.collectionMode === 'all' ? 'selected' : ''}>전체 (독립 레인)</option>
              <option value="main_only" ${config.collectionMode === 'main_only' ? 'selected' : ''}>메인만 단독</option>
            </select>
          </div>
          <div class="ag-setting-row">
            <div>
              <div style="font-weight:600;">플로팅 안쨩 머리 위젯</div>
              <div class="ag-setting-desc">화면 구석에 안쨩 치비 머리 배지를 띄웁니다. PC·모바일 모두 드래그 이동을 지원합니다.</div>
            </div>
            <input type="checkbox" id="ag-set-floating" ${config.showFloating ? 'checked' : ''} />
          </div>
          <div class="ag-setting-row">
            <div>
              <div style="font-weight:600;">경보 말풍선 자동 팝업</div>
              <div class="ag-setting-desc">메인 채팅의 캐시 급락 또는 프리픽스 파손 감지 시 안쨩 머리 위로 말풍선을 띄웁니다.</div>
            </div>
            <input type="checkbox" id="ag-set-bubble" ${config.alertBubble ? 'checked' : ''} />
          </div>
          <div class="ag-setting-row">
            <div>
              <div style="font-weight:600;">안쨩 치비 말투 사용</div>
              <div class="ag-setting-desc">끄면 깔끔한 중립 기술 경보 문구로 표시합니다.</div>
            </div>
            <input type="checkbox" id="ag-set-tone" ${config.chibiTone ? 'checked' : ''} />
          </div>
          <div class="ag-setting-row">
            <div>
              <div style="font-weight:600;">캐시 타이머 표시</div>
              <div class="ag-setting-desc">자동(auto)은 프로바이더별 캐시 주기(클로드 엄격 · 제미나이/OpenAI 추정)를 표시합니다.</div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;">
              <input type="checkbox" id="ag-set-ttl-on" ${config.ttlMode !== 'off' ? 'checked' : ''} />
              <select class="ag-select" id="ag-set-ttl" ${config.ttlMode === 'off' ? 'disabled' : ''}>
                <option value="auto" ${config.ttlMode === 'auto' ? 'selected' : ''}>자동</option>
                <option value="5m" ${config.ttlMode === '5m' ? 'selected' : ''}>5분</option>
                <option value="1h" ${config.ttlMode === '1h' ? 'selected' : ''}>1시간</option>
                <option value="off" ${config.ttlMode === 'off' ? 'selected' : ''}>끄기</option>
              </select>
            </div>
          </div>
          <div class="ag-setting-row">
            <div>
              <div style="font-weight:600;">캐시 만료 임박 알람</div>
              <div class="ag-setting-desc">
                15,000토큰 이상 메인 채팅의 캐시가 만료되기 전에 플로팅 말풍선과 링 펄스로 알려줍니다.
                ${!config.alertBubble && config.ttlAlarmSec > 0 ? '<span style="color:#94a3b8;"> (경보 말풍선 자동 팝업이 꺼져 있어 비활성 상태입니다)</span>' : ''}
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;">
              <input type="checkbox" id="ag-set-ttl-alarm-on" ${config.ttlAlarmSec > 0 ? 'checked' : ''} ${config.ttlMode === 'off' ? 'disabled' : ''} />
              <select class="ag-select" id="ag-set-ttl-alarm" ${config.ttlAlarmSec === 0 || config.ttlMode === 'off' ? 'disabled' : ''}>
                <option value="45s" ${config.ttlAlarmSec === 45 ? 'selected' : ''}>45초 전</option>
                <option value="60s" ${config.ttlAlarmSec === 60 ? 'selected' : ''}>60초 전</option>
                <option value="90s" ${config.ttlAlarmSec === 90 ? 'selected' : ''}>90초 전</option>
                <option value="off" ${config.ttlAlarmSec === 0 ? 'selected' : ''}>끄기</option>
              </select>
            </div>
          </div>
          <div class="ag-setting-row">
            <div>
              <div style="font-weight:600;">실측 캐시 적중률 경보 기준 (%)</div>
              <div class="ag-setting-desc">모델 최소 캐시 토큰 이상 턴에서 이 수치 미만이면 저적중으로 카운트합니다.</div>
            </div>
            <input type="number" min="5" max="95" class="ag-input" id="ag-set-warn-pct" value="${config.cacheWarnPct}" />
          </div>
          <div class="ag-setting-row">
            <div>
              <div style="font-weight:600;">실측 저적중 연속 경보 턴 수</div>
              <div class="ag-setting-desc">기본 3턴 연속 저적중 시 경보를 울립니다.</div>
            </div>
            <input type="number" min="1" max="10" class="ag-input" id="ag-set-warn-streak" value="${config.cacheWarnStreak}" />
          </div>
          <div class="ag-setting-row">
            <div>
              <div style="font-weight:600;">프리픽스 일치율 경보 기준 (%)</div>
              <div class="ag-setting-desc">직전 턴 대비 앞부분 일치율이 이 수치 미만으로 깨지면 즉시 경보합니다.</div>
            </div>
            <input type="number" min="20" max="99" class="ag-input" id="ag-set-pf-pct" value="${config.prefixWarnPct}" />
          </div>
          <div class="ag-setting-row">
            <div>
              <div style="font-weight:600;">수동 레인 지정 목록 (같은 모델 분리)</div>
              <div class="ag-setting-desc">${overrideChips}</div>
            </div>
          </div>
          <div class="ag-setting-row">
            <div>
              <div style="font-weight:600;">보조 호출로 수동 무시된 모델</div>
              <div class="ag-setting-desc">${ignoredChips}</div>
            </div>
          </div>
          <div class="ag-setting-row">
            <div>
              <div style="font-weight:600;">플로팅 위젯 위치 초기화</div>
              <div class="ag-setting-desc">드래그한 안쨩 머리 위치를 오른쪽 하단 기본 자리로 되돌립니다.</div>
            </div>
            <button class="ag-btn" id="ag-reset-pos">위치 초기화</button>
          </div>`;
      }

      const assistTabElig = evaluateAssistEligibility(
        assistConfig,
        lastKnownChatKey,
        resolveAssistModelContext(store, lastKnownChatKey, getScopedChatObj(), lastKnownRuntimeHints)
      );
      const assistTabPill = assistTabElig.active
        ? '<span class="ag-tab-pill ag-tab-pill-on">ON</span>'
        : assistConfig.enabled
          ? '<span class="ag-tab-pill ag-tab-pill-wait">대기</span>'
          : '<span class="ag-tab-pill ag-tab-pill-off">OFF</span>';

      document.body.innerHTML = `
        <div class="ag-backdrop" id="ag-backdrop">
          <div class="ag-modal">
            <div class="ag-header">
              <div class="ag-brand">
                <div class="ag-head-img" style="border-color:${ring};background-image:url('${headUri}');"></div>
                <div>
                  <div class="ag-title">
                    캐시 감시관 안쨩
                    <span style="font-size:11px;color:#64748b;font-weight:500;">v${PLUGIN_VERSION}</span>
                    ${ttlBadgeHtml}
                    ${ttlAlarmToggleHtml}
                  </div>
                  <div class="ag-sub">${escapeHtml(st.shortTitle)}</div>
                </div>
              </div>
              <div class="ag-actions">
                <button class="ag-btn ag-btn-primary" id="ag-scan-btn">지금 스캔</button>
                <button class="ag-btn ${showConsultExport ? 'ag-btn-accent' : ''}" id="ag-consult-toggle-btn">AI 상담 Export</button>
                <button class="ag-btn" id="ag-copy-report-btn">진단서 복사</button>
                <button class="ag-btn" id="ag-clear-btn">기록 초기화</button>
                <button class="ag-btn" id="ag-close-btn">닫기</button>
              </div>
            </div>
            <div class="ag-tabs">
              <button class="ag-tab ${activeTab === 'logs' ? 'active' : ''}" data-tab="logs">감시 로그 · Diff</button>
              <button class="ag-tab ${activeTab === 'assist' ? 'active' : ''}" data-tab="assist">캐시 보정 ${assistTabPill}</button>
              <button class="ag-tab ${activeTab === 'settings' ? 'active' : ''}" data-tab="settings">위젯 · 경보 설정</button>
            </div>
            <div id="ag-toast-slot"></div>
            <div class="ag-body">${deviceStorageBannerHtml}${tabBodyHtml}</div>
          </div>
        </div>`;

      renderToastSlot();

      // 스크롤 위치 보존 또는 리셋 (+ 진단 카드 점프 시 포커스 모듈 카드 자동 스크롤)
      const bodyEl = document.querySelector('.ag-body');
      if (bodyEl) bodyEl.scrollTop = prevScrollTop;
      if (activeTab === 'assist' && assistFocusModule) {
        try {
          const focusedCard = document.querySelector(`[data-assist-module="${assistFocusModule}"]`);
          if (focusedCard && typeof focusedCard.scrollIntoView === 'function') {
            focusedCard.scrollIntoView({ block: 'nearest' });
          }
        } catch {}
      }

      if (st.ttlInfo && !st.ttlInfo.expired && !isPluginSummaryView) ensureTtlInterval();
      else stopTtlInterval();

      // 이벤트 바인딩
      const backdrop = document.getElementById('ag-backdrop');
      if (backdrop) {
        backdrop.addEventListener('click', (e) => {
          if (e.target === backdrop) closeDashboard();
        });
      }
      document.getElementById('ag-close-btn')?.addEventListener('click', () => closeDashboard());
      document.getElementById('ag-scan-btn')?.addEventListener('click', () => scanFetchLogsNow({ retryIfOpaque: false }));

      const copyTextToClipboard = async (text) => {
        let ok = false;
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text);
            ok = true;
          }
        } catch {}
        if (!ok) {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.cssText = 'position:fixed;opacity:0;';
          document.body.appendChild(ta);
          ta.focus();
          ta.select();
          try {
            ta.setSelectionRange(0, text.length);
          } catch {}
          try {
            ok = document.execCommand('copy');
          } catch {}
          ta.remove();
        }
        return ok;
      };

      const selectConsultTextarea = () => {
        const ta = document.getElementById('ag-consult-ta');
        if (!ta) return false;
        ta.focus();
        ta.select();
        try {
          ta.setSelectionRange(0, ta.value.length);
        } catch {}
        return true;
      };

      document.getElementById('ag-consult-toggle-btn')?.addEventListener('click', () => {
        if (activeTab !== 'logs') {
          activeTab = 'logs';
          showConsultExport = true;
          renderDashboard({ resetScroll: true });
          return;
        }
        showConsultExport = !showConsultExport;
        renderDashboard({ resetScroll: showConsultExport });
      });

      document.getElementById('ag-consult-close-btn')?.addEventListener('click', () => {
        showConsultExport = false;
        includePluginDiffSnippets = false;
        renderDashboard();
      });

      document.getElementById('ag-export-plugin-snips')?.addEventListener('change', (e) => {
        includePluginDiffSnippets = Boolean(e.target.checked);
        renderDashboard();
      });

      document.getElementById('ag-consult-select-btn')?.addEventListener('click', () => {
        if (selectConsultTextarea()) {
          showTempToast('텍스트를 전체 선택했습니다. Ctrl+C (모바일은 길게 눌러 복사)를 이용해 주세요.');
        }
      });

      document.getElementById('ag-consult-copy-btn')?.addEventListener('click', async () => {
        const curSt = evaluateActiveScopeStatus();
        const curLane =
          activeLaneId !== 'main' && activeLaneId !== 'plugin_summary' ? store.pluginLanes.get(activeLaneId) || null : null;
        const text = buildAiConsultExport(
          curLane ? curLane.history : store.history,
          curSt,
          config,
          lastKnownChatKey,
          store.diagnostics,
          { scope: activeLaneId, store, lane: curLane, includePluginDiffSnippets, assistSummary: buildAssistExportSummary(), assistHistory: getScopedAssistTelemetryHistory(lastKnownChatKey) }
        );
        const ok = await copyTextToClipboard(text);
        if (!ok) selectConsultTextarea();
        showTempToast(
          ok
            ? 'AI 상담용 로그를 복사했습니다. Gemini · Claude · ChatGPT 등에 그대로 붙여넣으세요.'
            : '클립보드 복사에 실패했습니다. 아래 선택된 텍스트 상자에서 직접 복사(Ctrl+C)해 주세요.'
        );
      });

      document.getElementById('ag-consult-dl-btn')?.addEventListener('click', async () => {
        try {
          const curSt = evaluateActiveScopeStatus();
          const curLane =
            activeLaneId !== 'main' && activeLaneId !== 'plugin_summary' ? store.pluginLanes.get(activeLaneId) || null : null;
          const text = buildAiConsultExport(
            curLane ? curLane.history : store.history,
            curSt,
            config,
            lastKnownChatKey,
            store.diagnostics,
            { scope: activeLaneId, store, lane: curLane, includePluginDiffSnippets, assistSummary: buildAssistExportSummary(), assistHistory: getScopedAssistTelemetryHistory(lastKnownChatKey) }
          );
          const now = new Date();
          const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
          const filename = `anchan-cache-consult-${getScopeFileSlug()}-${stamp}.md`;
          if (typeof Risu.downloadFile === 'function') {
            await Risu.downloadFile(filename, new TextEncoder().encode(text));
            showTempToast(
              `파일 다운로드를 요청했습니다(${filename}). RisuAI 샌드박스에서 차단된 경우 [클립보드 복사] 또는 [전체 선택]을 이용해 주세요.`
            );
            return;
          }
          const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
          const url = URL.createObjectURL(blob);
          activeBlobUrls.add(url);
          const a = document.createElement('a');
          a.href = url;
          a.download = filename;
          document.body.appendChild(a);
          a.click();
          a.remove();
          scheduleTimer(() => {
            activeBlobUrls.delete(url);
            try {
              URL.revokeObjectURL(url);
            } catch {}
          }, 20000);
          showTempToast(
            `파일 다운로드를 요청했습니다(${filename}). RisuAI 샌드박스에서 차단된 경우 [클립보드 복사] 또는 [전체 선택]을 이용해 주세요.`
          );
        } catch {
          showTempToast('파일 저장에 실패했습니다. [클립보드 복사] 또는 [전체 선택]을 이용해 주세요.');
        }
      });

      document.getElementById('ag-copy-report-btn')?.addEventListener('click', async () => {
        const curSt = evaluateActiveScopeStatus();
        const curLane =
          activeLaneId !== 'main' && activeLaneId !== 'plugin_summary' ? store.pluginLanes.get(activeLaneId) || null : null;
        const text = buildSafeDiagnosticReport(
          curLane ? curLane.history : store.history,
          curSt,
          config,
          lastKnownChatKey,
          store.diagnostics,
          { scope: activeLaneId, store, lane: curLane, assistSummary: buildAssistExportSummary(), assistHistory: getScopedAssistTelemetryHistory(lastKnownChatKey) }
        );
        const ok = await copyTextToClipboard(text);
        showTempToast(
          ok
            ? '안전 마스킹된 진단서를 복사했습니다 (채팅 본문·사설 프록시 주소 제외, 감지된 로어북명은 포함).'
            : '클립보드 복사에 실패했습니다. [AI 상담 Export] 패널에서 직접 선택·복사해 주세요.'
        );
      });

      document.getElementById('ag-clear-btn')?.addEventListener('click', async () => {
        let currentLogs = [];
        try {
          const fetched =
            store.permissionState.fetchLogs !== 'granted'
              ? await withSafePermissionPrompt(() => Risu.getFetchLogs())
              : await Risu.getFetchLogs();
          if (Array.isArray(fetched)) currentLogs = fetched;
        } catch {}
        cancelTtlPulse();
        stopWidgetTtlTimer();
        markClearWatermark(store, currentLogs);
        lastDriftCheckedEntryId = '';
        if (assistReplacerActiveCount === 0) {
          lastBeforeRequestHintByChat.clear();
        }
        expandedEntryId = null;
        activeLaneId = 'main';
        await updateFloatingWidget();
        renderDashboard({ resetScroll: true });
        showTempToast('전체 기록(메인 + 플러그인)을 초기화했습니다.');
      });

      document.getElementById('ag-ttl-alarm-toggle')?.addEventListener('click', async () => {
        if (config.ttlAlarmSec > 0) {
          lastNonOffAlarmSec = config.ttlAlarmSec;
          config.ttlAlarmSec = 0;
          cancelTtlPulse();
        } else {
          config.ttlAlarmSec = lastNonOffAlarmSec || 45;
        }
        await savePluginArgs();
        await updateFloatingWidget();
        renderDashboard();
        showTempToast(
          config.ttlAlarmSec > 0
            ? config.alertBubble
              ? `캐시 만료 임박 알람을 켰습니다 (${config.ttlAlarmSec}초 전).`
              : `캐시 만료 임박 알람을 ${config.ttlAlarmSec}초 전으로 켰지만, 경보 말풍선이 꺼져 있어 팝업은 표시되지 않습니다.`
            : '캐시 만료 임박 알람을 껐습니다.'
        );
      });

      document.querySelectorAll('.ag-tab').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const nextTab = btn.getAttribute('data-tab') || 'logs';
          const changed = nextTab !== activeTab;
          activeTab = nextTab;
          if (nextTab !== 'assist') assistFocusModule = '';
          if (nextTab === 'assist') {
            try {
              await getCurrentChatKey({ forceRefresh: true });
              await fetchCurrentChatObjSafe();
              await fetchRuntimeCbsHintsSafe();
            } catch {}
          }
          renderDashboard({ resetScroll: changed });
        });
      });

      // 진단 원인 카드 -> 대응 캐시 보정 모듈 직결 CTA
      document.querySelectorAll('.ag-diag-jump-assist-btn').forEach((btn) => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const mod = btn.getAttribute('data-module') || '';
          assistFocusModule = mod;
          activeTab = 'assist';
          try {
            await getCurrentChatKey({ forceRefresh: true });
            await fetchCurrentChatObjSafe();
            await fetchRuntimeCbsHintsSafe();
          } catch {}
          renderDashboard({ resetScroll: true });
        });
      });

      document.querySelectorAll('.ag-diag-enable-assist-btn').forEach((btn) => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const mod = btn.getAttribute('data-module') || '';
          assistFocusModule = mod;
          activeTab = 'assist';
          const ok = await setAssistMasterEnabled(true, { enableModule: mod, interactive: true, resetScroll: true });
          if (ok) {
            showTempToast('캐시 보정과 해당 모듈을 켰습니다. 다음 턴부터 자동 적용됩니다.');
          }
        });
      });

      // 레인 스위처 & 플러그인 요약 테이블 행 점프
      const switchLane = (nextLaneId) => {
        if (!nextLaneId || nextLaneId === activeLaneId) return;
        activeLaneId = nextLaneId;
        expandedEntryId = null;
        includePluginDiffSnippets = false;
        renderDashboard({ resetScroll: true });
      };

      document.querySelectorAll('.ag-lane-pill').forEach((btn) => {
        btn.addEventListener('click', () => {
          switchLane(btn.getAttribute('data-lane-id') || 'main');
        });
      });

      document.querySelectorAll('.ag-plugin-row').forEach((row) => {
        row.addEventListener('click', () => {
          switchLane(row.getAttribute('data-jump-lane') || 'main');
        });
      });

      document.getElementById('ag-jump-plugins-chip')?.addEventListener('click', () => {
        switchLane('plugin_summary');
      });

      document.getElementById('ag-toggle-ignored-aux')?.addEventListener('change', (e) => {
        showIgnoredAuxLogs = Boolean(e.target.checked);
        renderDashboard();
      });

      document.querySelectorAll('.ag-item-head').forEach((el) => {
        el.addEventListener('click', () => {
          const id = el.getAttribute('data-entry-id');
          expandedEntryId = expandedEntryId === id ? null : id;
          renderDashboard();
        });
      });

      document.getElementById('ag-device-reset-corrupt-storage')?.addEventListener('click', async () => {
        config.posRight = 20;
        config.posBottom = 88;
        config.ignoredModels = [];
        config.laneOverrides = {};
        const ok = await saveDeviceState({ forceReset: true });
        applyOverrideAndReroute(store, config, { hintRecMap: lastBeforeRequestHintByChat });
        await applyWidgetPositionStyles();
        await updateFloatingWidget();
        renderDashboard();
        showTempToast(
          ok
            ? '손상된 장치 설정 저장소를 안전하게 초기화했습니다.'
            : '장치 설정 저장소 초기화 쓰기에 실패했습니다. 보호 모드를 유지합니다.'
        );
      });

      document.querySelectorAll('.ag-lane-override-btn').forEach((btn) => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const tk = btn.getAttribute('data-template-key');
          const role = btn.getAttribute('data-target-role');
          const modelHint = btn.getAttribute('data-model') || '';
          const headerPreview = btn.getAttribute('data-header') || '';
          if (!tk || (role !== 'main' && role !== 'plugin')) return;
          config.laneOverrides = pruneLaneOverrides({
            ...(config.laneOverrides || {}),
            [tk]: { role, modelHint, headerPreview, ts: Date.now() },
          });
          applyOverrideAndReroute(store, config, { hintRecMap: lastBeforeRequestHintByChat });
          const saved = await saveDeviceState();
          await updateFloatingWidget();
          expandedEntryId = null;
          renderDashboard();
          if (!saved && deviceStorageLoadFailed) {
            showTempToast('화면에는 반영되었으나 장치 설정 저장소 보호 모드로 저장이 보류되었습니다. 상단에서 장치 설정 저장소를 초기화해 주세요.');
            return;
          }
          showTempToast(
            role === 'plugin'
              ? '이 레인을 플러그인으로 분리하고 메인 기준선을 보호했습니다.'
              : '이 레인을 메인 채팅으로 지정했습니다.'
          );
        });
      });

      document.querySelectorAll('.ag-remove-override-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const tk = btn.getAttribute('data-template-key');
          if (!tk || !config.laneOverrides) return;
          const next = { ...config.laneOverrides };
          delete next[tk];
          config.laneOverrides = next;
          const saved = await saveDeviceState();
          renderDashboard();
          if (!saved && deviceStorageLoadFailed) {
            showTempToast('화면에는 반영되었으나 장치 설정 저장소 보호 모드로 저장이 보류되었습니다. 상단에서 장치 설정 저장소를 초기화해 주세요.');
            return;
          }
          showTempToast('수동 레인 지정을 해제했습니다. 다음 스캔부터 자동 분류가 적용됩니다.');
        });
      });

      document.querySelectorAll('.ag-ignore-model-btn').forEach((btn) => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const m = btn.getAttribute('data-model');
          if (!m || m === 'unknown') return;
          const wasIgnored = config.ignoredModels.includes(m);
          const warnSameModel = !wasIgnored && activeMainModels.has(m);
          if (wasIgnored) {
            config.ignoredModels = config.ignoredModels.filter((x) => x !== m);
          } else {
            config.ignoredModels = [...config.ignoredModels, m].slice(-30);
          }
          applyOverrideAndReroute(store, config, { hintRecMap: lastBeforeRequestHintByChat });
          const saved = await saveDeviceState();
          await updateFloatingWidget();
          renderDashboard();
          if (!saved && deviceStorageLoadFailed) {
            showTempToast('화면에는 반영되었으나 장치 설정 저장소 보호 모드로 저장이 보류되었습니다. 상단에서 장치 설정 저장소를 초기화해 주세요.');
            return;
          }
          if (warnSameModel) {
            showTempToast(
              `주의: [${m}] 모델이 메인 채팅에도 사용 중입니다. 특정 플러그인만 분리하려면 [이 레인을 플러그인으로 분리]를 이용해 주세요.`
            );
          }
        });
      });

      document.querySelectorAll('.ag-unignore-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const m = btn.getAttribute('data-model');
          config.ignoredModels = config.ignoredModels.filter((x) => x !== m);
          applyOverrideAndReroute(store, config, { hintRecMap: lastBeforeRequestHintByChat });
          const saved = await saveDeviceState();
          await updateFloatingWidget();
          renderDashboard();
          if (!saved && deviceStorageLoadFailed) {
            showTempToast('화면에는 반영되었으나 장치 설정 저장소 보호 모드로 저장이 보류되었습니다. 상단에서 장치 설정 저장소를 초기화해 주세요.');
          }
        });
      });

      // 설정 변경 핸들러 (범위 클램프 + 화면 입력값 즉시 동기화)
      document.getElementById('ag-set-scope')?.addEventListener('change', async (e) => {
        const prevMode = config.collectionMode;
        config.collectionMode = parseMonitorScope(e.target.value);
        await savePluginArgs();
        if (prevMode === 'main_only' && config.collectionMode === 'all') {
          await scanFetchLogsNow({ silent: true, retryIfOpaque: false });
          showTempToast('플러그인 독립 레인 감시를 다시 켰습니다.');
        } else if (prevMode === 'all' && config.collectionMode === 'main_only') {
          renderDashboard();
          showTempToast('이제부터 새 플러그인 호출을 건너뜁니다. 기존 플러그인 레인은 초기화 전까지 유지됩니다.');
        } else {
          renderDashboard();
        }
      });
      document.getElementById('ag-set-floating')?.addEventListener('change', async (e) => {
        config.showFloating = Boolean(e.target.checked);
        await savePluginArgs();
        if (config.showFloating) await mountFloatingWidget();
        else await unmountFloatingWidget();
        renderDashboard();
      });
      document.getElementById('ag-set-bubble')?.addEventListener('change', async (e) => {
        config.alertBubble = Boolean(e.target.checked);
        if (!config.alertBubble) cancelTtlPulse();
        await savePluginArgs();
        await updateFloatingWidget();
        renderDashboard();
      });
      document.getElementById('ag-set-tone')?.addEventListener('change', async (e) => {
        config.chibiTone = Boolean(e.target.checked);
        await savePluginArgs();
        await updateFloatingWidget();
        renderDashboard();
      });
      document.getElementById('ag-set-ttl-on')?.addEventListener('change', async (e) => {
        if (e.target.checked) {
          config.ttlMode = lastNonOffTtlMode || 'auto';
        } else {
          if (config.ttlMode !== 'off') lastNonOffTtlMode = config.ttlMode;
          config.ttlMode = 'off';
          cancelTtlPulse();
          stopWidgetTtlTimer();
        }
        await savePluginArgs();
        await updateFloatingWidget();
        renderDashboard();
      });
      document.getElementById('ag-set-ttl')?.addEventListener('change', async (e) => {
        config.ttlMode = parseTtlMode(e.target.value);
        if (config.ttlMode !== 'off') {
          lastNonOffTtlMode = config.ttlMode;
        } else {
          cancelTtlPulse();
          stopWidgetTtlTimer();
        }
        await savePluginArgs();
        await updateFloatingWidget();
        renderDashboard();
      });
      document.getElementById('ag-set-ttl-alarm-on')?.addEventListener('change', async (e) => {
        if (e.target.checked) {
          config.ttlAlarmSec = lastNonOffAlarmSec || 45;
        } else {
          if (config.ttlAlarmSec > 0) lastNonOffAlarmSec = config.ttlAlarmSec;
          config.ttlAlarmSec = 0;
          cancelTtlPulse();
        }
        await savePluginArgs();
        await updateFloatingWidget();
        renderDashboard();
      });
      document.getElementById('ag-set-ttl-alarm')?.addEventListener('change', async (e) => {
        config.ttlAlarmSec = parseTtlAlarmSec(e.target.value);
        if (config.ttlAlarmSec > 0) {
          lastNonOffAlarmSec = config.ttlAlarmSec;
        } else {
          cancelTtlPulse();
        }
        await savePluginArgs();
        await updateFloatingWidget();
        renderDashboard();
      });
      document.getElementById('ag-set-warn-pct')?.addEventListener('change', async (e) => {
        config.cacheWarnPct = parseIntArg(e.target.value, 30, 5, 95);
        e.target.value = String(config.cacheWarnPct);
        await savePluginArgs();
        await updateFloatingWidget();
      });
      document.getElementById('ag-set-warn-streak')?.addEventListener('change', async (e) => {
        config.cacheWarnStreak = parseIntArg(e.target.value, 3, 1, 10);
        e.target.value = String(config.cacheWarnStreak);
        await savePluginArgs();
        await updateFloatingWidget();
      });
      document.getElementById('ag-set-pf-pct')?.addEventListener('change', async (e) => {
        config.prefixWarnPct = parseIntArg(e.target.value, 70, 20, 99);
        e.target.value = String(config.prefixWarnPct);
        await savePluginArgs();
        await updateFloatingWidget();
      });
      document.getElementById('ag-reset-pos')?.addEventListener('click', async () => {
        config.posRight = 20;
        config.posBottom = 88;
        const saved = await saveDeviceState();
        await applyWidgetPositionStyles();
        if (!saved && deviceStorageLoadFailed) {
          showTempToast('위치만 임시 초기화되었습니다. 장치 설정 저장소 보호 모드로 저장이 보류되었습니다.');
        }
      });

      const guardAssistEdit = (opts) => {
        if (!assistStorageLoadFailed) return false;
        if (opts?.toast !== false) {
          showTempToast('보정 저장소 보호 모드입니다. 먼저 손상된 보정 저장소를 초기화해 주세요.');
        }
        if (opts?.rerender) renderDashboard();
        return true;
      };

      // 캐시 보정 탭 이벤트 바인딩
      document.getElementById('ag-assist-enabled')?.addEventListener('change', async (e) => {
        const nextOn = Boolean(e.target.checked);
        const ok = await setAssistMasterEnabled(nextOn, { interactive: true });
        if (ok) {
          showTempToast(
            nextOn
              ? 'Gemini 암시적 캐싱 보정을 켰습니다. 다음 메인 요청부터 적용됩니다.'
              : '캐시 보정을 껐습니다. beforeRequest 훅을 해제해 요청을 100% 무변조 통과시킵니다.'
          );
        }
      });

      document.getElementById('ag-assist-reset-corrupt-storage')?.addEventListener('click', async () => {
        assistConfig = createDefaultAssistConfig();
        assistChatStates.clear();
        assistLastTelemetryByChat.clear();
        assistTelemetryHistoryByChat.clear();
        assistLastTelemetry = null;
        await unregisterAssistReplacer();
        const ok = await saveAssistStorage({ forceReset: true });
        renderDashboard();
        showTempToast(
          ok
            ? '손상된 보정 저장소를 안전하게 초기화했습니다.'
            : '저장소 초기화 쓰기에 실패했습니다. 보호 모드를 유지합니다.'
        );
      });

      document.getElementById('ag-assist-reset-room')?.addEventListener('click', async () => {
        if (guardAssistEdit()) return;
        await getCurrentChatKey({ forceRefresh: true });
        await fetchCurrentChatObjSafe();
        const ck = lastKnownChatKey || 'default';
        assistChatStates.delete(ck);
        assistLastTelemetryByChat.delete(ck);
        assistTelemetryHistoryByChat.delete(ck);
        lastAssistEmitSnapByChat.delete(ck);
        lastBeforeRequestHintByChat.delete(ck);
        if (assistLastTelemetry && assistLastTelemetry.chatKey === ck) {
          assistLastTelemetry = null;
        }
        await saveAssistStorage();
        renderDashboard();
        showTempToast('현재 채팅방의 로어북 앵커·시스템 동결 기준선·윈도우 핀을 초기화했습니다.');
      });

      document.getElementById('ag-assist-model-scope')?.addEventListener('change', async (e) => {
        if (guardAssistEdit({ rerender: true })) return;
        assistConfig.modelScope = e.target.value === 'all' ? 'all' : 'gemini';
        await saveAssistStorage();
        renderDashboard();
        showTempToast(
          assistConfig.modelScope === 'all'
            ? '모델 적용 범위를 [모든 모델]로 변경했습니다.'
            : '모델 적용 범위를 [Gemini만]으로 변경했습니다.'
        );
      });

      document.getElementById('ag-assist-room-override')?.addEventListener('change', async (e) => {
        if (guardAssistEdit({ rerender: true })) return;
        const mode = String(e.target.value || 'inherit');
        await getCurrentChatKey({ forceRefresh: true });
        await fetchCurrentChatObjSafe();
        const ck = lastKnownChatKey || 'default';
        const nextMap = { ...(assistConfig.roomOverrides || {}) };
        if (mode === 'force_on' || mode === 'force_off') {
          const roomLabel = lastKnownCharName ? `${lastKnownCharName} (${ck.slice(-8)})` : ck.slice(0, 24);
          nextMap[ck] = { mode, label: safeSlice(redactSensitiveText(roomLabel), 40), ts: Date.now() };
        } else {
          delete nextMap[ck];
        }
        assistConfig.roomOverrides = pruneAssistRoomOverrides(nextMap);
        await saveAssistStorage();
        renderDashboard();
        showTempToast(
          mode === 'force_on'
            ? '현재 채팅방에서 캐시 보정을 강제 ON으로 설정했습니다.'
            : mode === 'force_off'
              ? '현재 채팅방에서 캐시 보정을 OFF(패스스루)로 설정했습니다.'
              : '현재 채팅방 오버라이드를 해제했습니다.'
        );
      });

      document.querySelectorAll('.ag-assist-remove-room-override-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (guardAssistEdit()) return;
          const ck = btn.getAttribute('data-chat-key');
          if (!ck || !assistConfig.roomOverrides) return;
          const nextMap = { ...assistConfig.roomOverrides };
          delete nextMap[ck];
          assistConfig.roomOverrides = nextMap;
          await saveAssistStorage();
          renderDashboard();
          showTempToast('방별 보정 오버라이드를 해제했습니다.');
        });
      });

      const bindAssistModuleToggle = (elemId, modKey, label) => {
        document.getElementById(elemId)?.addEventListener('change', async (e) => {
          if (guardAssistEdit({ rerender: true })) return;
          assistConfig.modules[modKey] = Boolean(e.target.checked);
          await saveAssistStorage();
          renderDashboard();
          showTempToast(`${label}: ${assistConfig.modules[modKey] ? 'ON' : 'OFF'}`);
        });
      };
      bindAssistModuleToggle('ag-assist-mod-lorebook', 'lorebookAnchor', '턴-앵커 로어북 승격');
      bindAssistModuleToggle('ag-assist-mod-tail', 'tailRelocation', 'Depth·장기기억 꼬리 재배치 & 정적 앵커');
      bindAssistModuleToggle('ag-assist-mod-window', 'quantizedWindow', '청크 단위 슬라이딩 윈도우');
      bindAssistModuleToggle('ag-assist-mod-sysfreeze', 'systemFreeze', '시스템 미세변동 동결 [실험적]');
      document.getElementById('ag-assist-mod-promote-sys')?.addEventListener('change', async (e) => {
        if (guardAssistEdit({ rerender: true })) return;
        const nextOn = Boolean(e.target.checked);
        assistConfig.modules.promoteStaticToSystem = nextOn;
        // 토글 전환 시 모든 방의 체크포인트 #1 승격 상태·M3 동결 기준선을 안전 초기화해 즉시 롤백/재적용 보장
        for (const st of assistChatStates.values()) {
          if (!st || typeof st !== 'object') continue;
          st.systemPromotionState = null;
          st.frozenSystemBlocks = null;
        }
        await saveAssistStorage();
        renderDashboard();
        showTempToast(
          nextOn
            ? '체크포인트 #1 안전망(대형 정적 블록 systemInstruction 승격)을 켰습니다. Gemini 전용이며 변동 감지 시 자동 롤백됩니다.'
            : '체크포인트 #1 안전망을 껐습니다. 다음 턴부터 원본 #2 user #1 위치로 즉시 원복됩니다.'
        );
      });

      document.getElementById('ag-assist-window-chunk')?.addEventListener('change', async (e) => {
        if (guardAssistEdit({ toast: false, rerender: true })) return;
        const v = Number.parseInt(String(e.target.value), 10);
        assistConfig.windowChunkPct = [15, 20, 25, 30].includes(v) ? v : 20;
        await saveAssistStorage();
        renderDashboard();
      });

      document.getElementById('ag-assist-window-budget')?.addEventListener('change', async (e) => {
        if (guardAssistEdit({ toast: false, rerender: true })) return;
        const raw = Number.parseInt(String(e.target.value ?? '0'), 10);
        assistConfig.windowMaxTokens = Number.isFinite(raw) && raw >= 8000 ? Math.min(2000000, raw) : 0;
        e.target.value = String(assistConfig.windowMaxTokens);
        await saveAssistStorage();
        renderDashboard();
      });

      document.getElementById('ag-assist-sysfreeze-pct')?.addEventListener('change', async (e) => {
        if (guardAssistEdit({ toast: false, rerender: true })) return;
        const raw = Number.parseInt(String(e.target.value ?? '15'), 10);
        assistConfig.systemFreezeMaxDiffPct = Number.isFinite(raw) ? Math.max(3, Math.min(35, raw)) : 15;
        e.target.value = String(assistConfig.systemFreezeMaxDiffPct);
        await saveAssistStorage();
        renderDashboard();
      });

      document.getElementById('ag-assist-promote-tail')?.addEventListener('click', async () => {
        if (!assistConfig.enabled || !assistReplacerFn) {
          showTempToast('먼저 캐시 보정 마스터 스위치를 켜 주세요.');
          return;
        }
        const res = await withSafePermissionPrompt(() => promoteAssistReplacerToTail('manual_btn', { force: true }));
        if (res.ok) {
          assistPriorityState.lastDetail = `수동으로 beforeRequest 대기열 맨 뒤에 재배치 완료 (${formatTimeLocal(Date.now())})`;
          if (assistConfig.inFlightTailYield && !assistPriorityState.hostSnapshotIteration) {
            inFlightYieldArmed = true;
          }
          renderDashboard();
          showTempToast('안쨩의 beforeRequest 훅을 대기열 맨 뒤로 재배치했습니다. 다른 LTM 플러그인 뒤에 실행됩니다.');
        } else {
          renderDashboard();
          showTempToast(
            res.reason === 'unavailable'
              ? '현재 호스트가 removeRisuReplacer를 지원하지 않습니다.'
              : res.reason === 'cap_reached'
                ? '이번 세션의 재배치 상한에 도달했습니다. 페이지를 새로고침하면 초기화됩니다.'
                : '우선순위 재배치를 수행하지 못했습니다.'
          );
        }
      });

      document.getElementById('ag-assist-inflight-yield')?.addEventListener('change', async (e) => {
        if (guardAssistEdit({ toast: false, rerender: true })) return;
        assistConfig.inFlightTailYield = Boolean(e.target.checked);
        inFlightYieldArmed = assistConfig.inFlightTailYield;
        if (!assistConfig.inFlightTailYield) pendingInFlightYield = null;
        await saveAssistStorage();
        renderDashboard();
        showTempToast(
          assistConfig.inFlightTailYield
            ? '2-Pass 즉시 양보 [실험적]을 켰습니다. 다음 턴에서 live Set 순서를 즉시 검증합니다.'
            : '2-Pass 즉시 양보를 껐습니다. 기본 지연 재배치+드리프트 자동 감지 모드로 동작합니다.'
        );
      });

      document.getElementById('ag-assist-ltm-strategy')?.addEventListener('change', async (e) => {
        if (guardAssistEdit({ toast: false, rerender: true })) return;
        const v = String(e.target.value || 'auto');
        assistConfig.ltmStrategy = v === 'tail' || v === 'smart_split' ? v : 'auto';
        await saveAssistStorage();
        renderDashboard();
        const msgMap = {
          auto: 'LTM 전략을 [스마트 자동]으로 변경했습니다 (대형 LTM은 분할 캐싱, 소형·지시문은 꼬리 재배치).',
          tail: 'LTM 전략을 [항상 전체 꼬리 재배치]로 변경했습니다.',
          smart_split: 'LTM 전략을 [스마트 프리픽스+델타 분할]로 변경했습니다.',
        };
        showTempToast(msgMap[assistConfig.ltmStrategy]);
      });

      document.getElementById('ag-assist-auto-unknown-ltm')?.addEventListener('change', async (e) => {
        if (guardAssistEdit({ toast: false, rerender: true })) return;
        assistConfig.autoDetectUnknownLtm = Boolean(e.target.checked);
        await saveAssistStorage();
        renderDashboard();
        showTempToast(`미등록 LTM 플러그인 자동 감지: ${assistConfig.autoDetectUnknownLtm ? 'ON' : 'OFF'}`);
      });

      document.getElementById('ag-assist-save-custom-ltm')?.addEventListener('click', async () => {
        if (guardAssistEdit()) return;
        const ta = document.getElementById('ag-assist-custom-ltm');
        const rawVal = ta ? String(ta.value || '') : '';
        assistConfig.customLtmRules = normalizeCustomLtmRules(rawVal);
        await saveAssistStorage();
        renderDashboard();
        showTempToast(
          assistConfig.customLtmRules.length > 0
            ? `커스텀 장기기억 마커 ${assistConfig.customLtmRules.length}개를 저장했습니다.`
            : '커스텀 장기기억 마커를 비웠습니다.'
        );
      });

      document.getElementById('ag-assist-clear-custom-ltm')?.addEventListener('click', async () => {
        if (guardAssistEdit({ toast: false })) return;
        assistConfig.customLtmRules = [];
        await saveAssistStorage();
        renderDashboard();
        showTempToast('커스텀 장기기억 마커를 모두 삭제했습니다.');
      });
    }

    async function openDashboard(openOpts) {
      if (isUnloaded) return;
      isDashboardOpen = true;
      activeTab = openOpts?.tab || 'logs';
      if (activeTab !== 'assist') assistFocusModule = '';
      stopWidgetTtlTimer();
      cancelTtlPulse();
      if (store.activeBubbleKind === 'ttl') {
        ackActiveWidgetBubble(store, store.mainHistory, config, lastKnownChatKey, {
          assistHistory: getScopedAssistTelemetryHistory(lastKnownChatKey),
        });
      }
      if (openOpts && openOpts.resetToMain) {
        activeLaneId = 'main';
        expandedEntryId = null;
      }
      if (widgetRoot) {
        try {
          await widgetRoot.setStyle('display', 'none');
          lastWidgetSnap.rootDisplay = 'none';
        } catch {}
      }
      if (isUnloaded) return;
      try {
        await Risu.showContainer('fullscreen');
      } catch {
        isDashboardOpen = false;
        if (!isUnloaded) await updateFloatingWidget();
        return;
      }
      if (isUnloaded) return;
      renderDashboard();
      try {
        await getCurrentChatKey({ forceRefresh: true });
        await fetchCurrentChatObjSafe();
        await fetchRuntimeCbsHintsSafe();
      } catch {}
      if (isUnloaded || !isDashboardOpen) return;
      await scanFetchLogsNow({ silent: true, retryIfOpaque: false });
      if (isUnloaded || !isDashboardOpen) return;
      const st = evaluateMainGuardStatus();
      // 대시보드 열람 시 현재 메인 경보 자동 확인(ack) -> 닫을 때 방금 본 말풍선 재팝업 방지
      if (st.alertId) store.ackedAlertId = st.alertId;
      if (activeLaneId === 'main' && st.severity === 'warn') {
        const hasScopedKey = Boolean(lastKnownChatKey && lastKnownChatKey !== 'default');
        const latestMain =
          store.mainHistory.find(
            (h) => h.isLikelyMain && !h.isError && (!hasScopedKey || h.chatKey === lastKnownChatKey)
          ) || store.mainHistory.find((h) => h.isLikelyMain && !h.isError);
        if (latestMain) {
          expandedEntryId = latestMain.id;
        }
      }
      renderDashboard();
    }

    async function closeDashboard() {
      isDashboardOpen = false;
      includePluginDiffSnippets = false;
      stopTtlInterval();
      try {
        await Risu.hideContainer();
      } catch {}
      if (isUnloaded || isDashboardOpen) return;
      await updateFloatingWidget();
    }

    // -----------------------------------------------------------------------
    // 초기화 & 이벤트 등록 (고정 ID · 무권한 output/input 스크립트 핸들러)
    // -----------------------------------------------------------------------

    await loadConfig();
    if (isUnloaded) return;

    await loadAssistStorage();
    if (isUnloaded) return;
    if (assistConfig.enabled) {
      const regBoot = await registerAssistReplacer({ interactive: false });
      if (isUnloaded) {
        await unregisterAssistReplacer();
        return;
      }
      if (!regBoot.ok) {
        assistConfig.enabled = false;
      } else {
        assistPriorityState.status = 'settled';
        if (assistConfig.inFlightTailYield) inFlightYieldArmed = true;
        scheduleStartupPrioritySettle();
      }
    }

    try {
      const btn = await Risu.registerButton(
        {
          id: FIXED_BUTTON_ID,
          name: '캐시 감시관 안쨩',
          icon: ANCHAN_HEADS.idle,
          iconType: 'img',
          location: 'chat',
        },
        () => {
          openDashboard();
        }
      );
      if (isUnloaded) {
        if (btn && btn.id) {
          try {
            await Risu.unregisterUIPart(btn.id);
          } catch {}
        }
        return;
      }
      if (btn && btn.id) uiPartIds.push(btn.id);
    } catch {}
    if (isUnloaded) return;

    try {
      const setting = await Risu.registerSetting(
        '캐시 감시관 안쨩',
        () => {
          openDashboard();
        },
        ANCHAN_HEADS.idle,
        'img',
        FIXED_SETTING_ID
      );
      if (isUnloaded) {
        if (setting && setting.id) {
          try {
            await Risu.unregisterUIPart(setting.id);
          } catch {}
        }
        return;
      }
      if (setting && setting.id) uiPartIds.push(setting.id);
    } catch {}
    if (isUnloaded) return;

    if (config.showFloating) {
      await mountFloatingWidget();
      if (isUnloaded) {
        await unmountFloatingWidget();
        return;
      }
    }

    // 무권한 output 스크립트 핸들러 사용 (return undefined -> 스트리밍 청크당 문자열 복귀 복사 0회 & 무변조 보장!)
    outputScriptHandler = () => {
      try {
        if (!isUnloaded) {
          if (pendingInFlightYield && assistReplacerActiveCount === 0 && Date.now() - pendingInFlightYield.ts >= 200) {
            pendingInFlightYield = null;
            assistPriorityState.hostSnapshotIteration = true;
            assistPriorityState.lastDetail = '호스트 스냅샷 순회 감지(Pass 2 미호출 완료) — 지연 재배치 모드로 자동 전환됨';
          }
          store.diagnostics.hookFireCount = (store.diagnostics.hookFireCount || 0) + 1;
          scheduleDebouncedScan();
        }
      } catch {}
      return undefined;
    };
    // 무권한 input 사전 턴 스위프 (새 턴 요청이 20건 fetchLog를 밀어내기 전에 직전 턴 지연 플러그인 회수 — 예외 시에도 content 원문 무변조 반환!)
    inputScriptHandler = (content) => {
      try {
        if (!isUnloaded) {
          if (pendingInFlightYield && assistReplacerActiveCount === 0 && Date.now() - pendingInFlightYield.ts >= 200) {
            pendingInFlightYield = null;
            assistPriorityState.hostSnapshotIteration = true;
            assistPriorityState.lastDetail = '호스트 스냅샷 순회 감지(새 입력 전 Pass 2 미호출) — 지연 재배치 모드로 자동 전환됨';
          }
          scheduleTimer(() => scanFetchLogsNow({ silent: true, retryIfOpaque: false, wave: 0 }), 0);
        }
      } catch {}
      return content;
    };

    if (typeof Risu.addRisuScriptHandler === 'function') {
      let registered = false;
      let lastHookErr = '';
      for (const mode of ['output', 'editoutput']) {
        if (isUnloaded) return;
        try {
          await Risu.addRisuScriptHandler(mode, outputScriptHandler);
          if (isUnloaded) {
            if (typeof Risu.removeRisuScriptHandler === 'function') {
              try {
                await Risu.removeRisuScriptHandler(mode, outputScriptHandler);
              } catch {}
            }
            return;
          }
          registeredHookMode = mode;
          store.diagnostics.hookStatus = 'registered';
          store.diagnostics.hookMode = mode;
          store.diagnostics.hookError = '';
          registered = true;
          break;
        } catch (err) {
          lastHookErr = err && err.message ? String(err.message) : String(err || '');
        }
      }
      if (isUnloaded) return;
      if (!registered) {
        store.diagnostics.hookStatus = 'failed';
        store.diagnostics.hookError = lastHookErr.slice(0, 160);
      }
      try {
        await Risu.addRisuScriptHandler('input', inputScriptHandler);
        if (isUnloaded) {
          if (typeof Risu.removeRisuScriptHandler === 'function') {
            try {
              await Risu.removeRisuScriptHandler('input', inputScriptHandler);
            } catch {}
          }
          return;
        }
      } catch {}
    } else {
      store.diagnostics.hookStatus = 'missing';
    }

    if (!isUnloaded && typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      docVisibilityHandler = async () => {
        if (isUnloaded) return;
        if (document.hidden) {
          stopWidgetTtlTimer();
          cancelTtlPulse();
        } else if (!isDashboardOpen && config.showFloating && widgetRoot) {
          try {
            await getCurrentChatKey();
          } catch {}
          if (isUnloaded || isDashboardOpen || !config.showFloating || !widgetRoot || document.hidden) return;
          await updateFloatingWidget();
        }
      };
      document.addEventListener('visibilitychange', docVisibilityHandler);
    }
  })();
})();
