-- 메푸리 D1 표 구조 (참고용 — Worker가 처음 로그인할 때 자동으로 만들어요)
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  google_sub TEXT NOT NULL UNIQUE,   -- 구글 계정 고유번호
  email TEXT, name TEXT, picture TEXT,
  created_at TEXT, last_login TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,       -- 로그인 쿠키 값의 해시 (원래 값은 저장 안 함)
  user_id INTEGER NOT NULL,
  created_at TEXT, expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS user_state (
  user_id INTEGER PRIMARY KEY,
  data TEXT NOT NULL,                -- 사이트 기록 전체 (JSON)
  rev INTEGER NOT NULL DEFAULT 0,    -- 저장 번호 (다른 기기와 겹침 확인용)
  updated_at TEXT
);

-- 물욕 시세 (억 메소). 날짜마다 템 시세를 통째로 저장
CREATE TABLE IF NOT EXISTS loot_prices (
  d TEXT NOT NULL,                   -- 'YYYY.MM.DD'
  item TEXT NOT NULL,
  price REAL NOT NULL,
  updated_at TEXT,
  PRIMARY KEY (d, item)
);
-- 관리 화면에서 정한 사이트 설정 (물욕 등급 기준 'tiers', 기본 물욕템 'lootOn'). 값은 JSON
CREATE TABLE IF NOT EXISTS site_conf (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL,
  updated_at TEXT
);
-- 관리 비밀번호를 틀린 횟수 (주소마다, 5번 틀리면 15분 막힘)
CREATE TABLE IF NOT EXISTS admin_fail (
  ip TEXT PRIMARY KEY,
  n INTEGER NOT NULL DEFAULT 0,
  until INTEGER NOT NULL DEFAULT 0   -- 막힌 게 풀리는 시각 (밀리초)
);

-- 캐릭터 조회 남발 방지 (계정·접속 주소마다 시간 칸별 횟수)
CREATE TABLE IF NOT EXISTS api_rate (
  k TEXT PRIMARY KEY,                -- 'u:계정번호:60:칸번호' 같은 모양
  n INTEGER NOT NULL,
  reset INTEGER NOT NULL             -- 이 칸이 끝나는 시각 (초)
);

-- 이름으로 찾은 결과를 12시간 기억 (손님 조회가 같은 이름이면 넥슨을 다시 안 부름). 누가 찾았는지는 저장 안 함
CREATE TABLE IF NOT EXISTS name_memo (
  k TEXT PRIMARY KEY,                -- 캐릭터 이름 (소문자)
  v TEXT NOT NULL,                   -- 찾은 결과 (JSON: ocid·이름·월드·레벨·직업·외형 주소)
  exp INTEGER NOT NULL               -- 이 시각(초)이 지나면 안 씀
);

-- 방문 통계 (익명). 날짜(한국 시간)마다 브라우저 하나에 한 줄. 180일 지난 날은 자동으로 지워요
CREATE TABLE IF NOT EXISTS stat_vis (
  d TEXT NOT NULL,                   -- 'YYYY.MM.DD'
  v TEXT NOT NULL,                   -- 사이트가 브라우저에 둔 무작위 번호의 해시 (원래 값·IP는 저장 안 함)
  li INTEGER NOT NULL DEFAULT 0,     -- 그날 로그인한 채로 열었나
  nw INTEGER NOT NULL DEFAULT 0,     -- 이 브라우저의 첫 방문이었나
  pv INTEGER NOT NULL DEFAULT 0,     -- 그날 화면을 연 횟수
  st INTEGER NOT NULL DEFAULT 0,     -- 그날 화면을 보고 있던 초 (하루 12시간까지)
  PRIMARY KEY (d, v)
);

-- 공유 링크 (연말 결산). 결산 카드에 쓰는 숫자 요약만 저장 (원래 기록·가린 이름은 안 받음). 만든 날부터 30일 뒤 지움
CREATE TABLE IF NOT EXISTS share_links (
  id TEXT PRIMARY KEY,               -- 링크 주소 /r/<id> (무작위 10자)
  user_id INTEGER,                   -- 로그인해서 만든 사람 (users.id) · 로그인 안 했으면 NULL
  dev TEXT,                          -- 로그인 안 하고 만든 기기의 키 해시 (사이트가 브라우저에 둔 무작위 키 — 키 자체는 저장 안 함)
  y INTEGER NOT NULL,                -- 결산 해
  o TEXT NOT NULL,                   -- 고른 옵션 (JSON: 이름 nm · 모습 lk · 파티원 mt)
  title TEXT NOT NULL,               -- 링크 미리보기 제목
  data TEXT NOT NULL,                -- 결산 요약 (JSON)
  at INTEGER NOT NULL,               -- 만든 시각 (밀리초)
  exp INTEGER NOT NULL,              -- 지워지는 시각 (밀리초) = 만든 시각 + 30일
  views INTEGER NOT NULL DEFAULT 0   -- 본 횟수 (링크 미리보기 봇 빼고)
);
CREATE INDEX IF NOT EXISTS share_user ON share_links(user_id);
CREATE INDEX IF NOT EXISTS share_dev ON share_links(dev);
CREATE INDEX IF NOT EXISTS share_exp ON share_links(exp);
-- 새 링크 만들기 설정은 site_conf의 k='share' 한 줄 ('off' 멈춤 · 'admin' 관리자만 · 'all' 모두, 없으면 'admin')

-- 건의함 (11.22). 이름은 몬스터+번호(nm)만 저장해서 보여 줌 · who = 'u:계정번호' 또는 'd:기기 키 해시' (진짜 이름·이메일·IP는 안 보여 줌)
CREATE TABLE IF NOT EXISTS board_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, who TEXT NOT NULL, uid INTEGER, nm TEXT NOT NULL,
  title TEXT NOT NULL, body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'got',   -- 'got' 받음 · 'review' 검토 중 · 'done' 반영됨
  hidden INTEGER NOT NULL DEFAULT 0,    -- 신고 3명이면 자동으로 1 (관리 화면에서 되살리기)
  hearts INTEGER NOT NULL DEFAULT 0, cmts INTEGER NOT NULL DEFAULT 0, reps INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS board_cmts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, pid INTEGER NOT NULL, who TEXT NOT NULL, uid INTEGER, nm TEXT NOT NULL,
  body TEXT NOT NULL, hidden INTEGER NOT NULL DEFAULT 0, hearts INTEGER NOT NULL DEFAULT 0, reps INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS board_cmts_pid ON board_cmts(pid);
CREATE TABLE IF NOT EXISTS board_hearts (kind TEXT NOT NULL, id INTEGER NOT NULL, uid INTEGER NOT NULL, PRIMARY KEY (kind, id, uid));
-- 신고: 신고한 사람은 who(해시)만 — 글쓴이에게 안 보여 줌
CREATE TABLE IF NOT EXISTS board_reports (kind TEXT NOT NULL, id INTEGER NOT NULL, who TEXT NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (kind, id, who));
-- 쓰기 막기: 금칙어 n번째 → 10분 · 1시간 · 1일
CREATE TABLE IF NOT EXISTS board_mute (who TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0, until INTEGER NOT NULL DEFAULT 0);

-- 넥슨 공지 등 사이트 전체가 같이 쓰는 응답 기억 (11.30 · 메이플 진행 중 이벤트, 3시간마다 새로) — Worker가 처음 쓸 때 만듦
CREATE TABLE IF NOT EXISTS nx_cache (k TEXT PRIMARY KEY, v TEXT NOT NULL, at INTEGER NOT NULL);
