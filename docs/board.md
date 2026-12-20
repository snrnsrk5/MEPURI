# 건의함 (베타, 2026-11-22)

## 화면 (`beta/index.html` — `boardView` · `bindBoard` · `bdApi`)
- 탭 「건의」 (보스 현황 · 보스 설정 · 수익 관리 옆). 캐릭터가 없어도 보임.
- 정렬 점 탭: 인기(하트×3+댓글) · 최신 · 반영됨.
- 글: **로그인만**, 하루 3개. 댓글: **비회원도** (20초에 1개). 하트(♥ 하나만): 로그인만, 글·댓글 둘 다.
- 이름 = 메이플 몬스터 + #번호 (계정/기기마다 고정, 서버가 붙임). 비회원은 회색 「비회원」 딱지. 진짜 이름·이메일은 안 보여 줌.
- 운영자 표시: 개발자 = 주황 체크 + 주황 말풍선, 관리자 = 파란 체크 + 파란 말풍선 (**서버만** 붙임).
- 상태 칩: 받음 / 검토 중 / 반영됨 ✓.
- 신고: 테두리 버튼 → 이유 4개(욕설·비하 / 도배·광고 / 개인정보 노출 / 기타). 3명이면 자동 가림. 신고자는 익명.
- 이미지 첨부 없음.
- 메푸리 서버가 아닐 때(내려받은 html 등)는 이 기기 안에서만 도는 연습판 + 「로그인한 것처럼 보기」.

## 서버 (`worker.js` — `boardApi` · `boardAdmin`)
- `POST /api/board/<list|post|comment|heart|report|delete>`, 베타 화면은 `/beta/api/board/…`. 헤더 `x-mepuri: 1`, 같은 사이트에서만.
- 열기: `site_conf` `boardMode` = `'all'`(처음 값 — v0.26.0 12.17부터 정식에서 엶) · `'admin'`(베타만) · `'off'`. 관리 화면 건의함 탭에서 바꿈.
- 금칙어(서버 목록 + 주소·광고 모양) → 저장 안 하고 쓰기 막기 10분 → 1시간 → 1일.
- 비회원 댓글: 비밀값 `TURNSTILE_SECRET` + 변수 `TURNSTILE_SITE` 를 넣으면 Turnstile 확인 (없으면 건너뜀). **화면 쪽 위젯은 키 받은 뒤 붙이기.**
- 관리: `POST /api/admin/board { act: list · hide · show · del · status · mute · mode · role · reply · edit }`
  - reply (12.21): 관리 화면 글마다 「답변」 칸 → 「MEPURI」 이름 댓글로 달림 · `board_cmts.who = 'op'`(계정 없음) · 사이트엔 늘 개발자 표시(주황 M · 주황 체크) · edit = 운영자 답변 고치기(사이트에 「수정됨」 표시 없음) · 관리 화면에서 글 아래 댓글 줄과 같이 보이고 고치기·지우기
  - `role`: 글/댓글 id로 그 계정에 `dev`(주황)/`admin`(파랑) 표시 + 보일 이름 → `site_conf boardRoles`.
- 표: `board_posts` · `board_cmts` · `board_hearts` · `board_reports` · `board_mute` (`schema.sql`).

## 남은 것
- `public/admin.html` 에 건의함 처리 화면 (지금은 서버 처리만 있음).
- Turnstile 키 → 비회원 댓글 위젯.
- ~~정식에 열 때~~ → v0.26.0에서 엶. 남은 것: Turnstile 키(비회원 댓글 도배 막기 — 지금은 같은 사람 20초에 1개뿐).
