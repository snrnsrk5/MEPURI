# 사냥 기록 판독 엔진 (tools/hunt)

베타 「사냥 · 채집」 칸에서 캡처를 붙여 넣으면 **메소**와 **솔 에르다 조각 개수**를 읽는 엔진이에요.
생성형 AI·서버 OCR 없이, 게임 숫자 모양(견본)과 맞춰 보는 방식이라 **브라우저 안에서만** 계산해요.

## 파일
| 파일 | 하는 일 |
|---|---|
| `core.js` | 판단 부분 (메소 칸 찾기 · 숫자 읽기 · 조각 칸 찾기 · 개수 읽기). `globalThis.HUNT` 로 내보냄 |
| `tpl.js` | 숫자 견본 (`build_tpl.js`·`build_tpl2.js`로 만든 결과) |
| `build_asset.py` | `tpl.js + core.js` → `public/assets/hunt.<해시>.js` |
| `synth.js` | 합성 시험: 실제 캡처 글자 조각을 이어 붙인 무작위 금액을 읽어 봄 |
| `heldout.js` · `evalx.js` | 실제 캡처 시험 |
| `build_tpl.js` · `build_tpl2.js` · `tpl_meso.json` | 견본 다시 뽑기 |
| `icons/` | 칸 깃발(돈주머니+단풍잎 SVG) · 솔 에르다 조각 · 갈퀴 원본 (사이트엔 data URI로 들어가 있음) |

## 엔진을 고쳤을 때
1. `python3 tools/hunt/build_asset.py` → 새 이름(`/assets/hunt.xxxxxxxxxx.js`)이 찍힘. 예전 `hunt.*.js`는 지워짐.
2. `beta/index.html` 의 `const HUNT_JS='/assets/hunt.….js'` 를 새 이름으로 바꾸기.
   - `/assets/`는 1년 캐시라 내용이 바뀌면 **이름(해시)도 바뀌어야** 해요.

## 시험 돌리기
```
cd tools/hunt && npm install          # pngjs
HUNT_CAPS=/내/캡처/폴더/ node synth.js 150                       # 작은 배율 캡처 기준
HUNT_CAPS=/내/캡처/폴더/ node synth.js 150 inv_big_full_1.png    # 큰 배율 캡처 기준
HUNT_CAPS=/내/캡처/폴더/ node heldout.js
```
- **캡처 이미지는 레포에 넣지 않아요** (공개 레포 · 캐릭터 정보가 보일 수 있음). `tools/hunt/caps/`에 두면 기본으로 읽고, 그 폴더는 `.gitignore`에 들어 있어요.
- 필요한 캡처: `keep_meso1.png`, `inv_big_full_1.png`, `inv_small_full.png`, `meso_*.png`, `frag_*.png` 등 (정환이 따로 보관).

## 지금 상태 (2026-11-25)
- 합성 시험: 작은 배율 · 큰 배율 · 1px 밀림 모두 100/100 (두 캡처 기준 각각).
- `heldout.js`: 처음 보는 큰 배율 인벤토리 숫자 62/67 (1→1?, 408→403, 100→180, 263→283 틀림) — 조각 개수 읽기 개선 여지.
- `evalx.js`: 뒤쪽 큰 배율 조각 칸 시험에서 `Invalid array length` 오류 (옮기기 전부터) — 고칠 것.
- 판독 개선 기록: 동전 잘린 캡처 → 흰 메소 칸으로 찾기, 큰 배율 반 칸 어긋남 보정, 가장자리 잘린 조각 칸 인식, 숫자 1 견본, 묶음 나눔 빈 칸 5줄, 1로 시작하는 묶음 칸 맞춤, 옆에 글자 남으면 감점, 숫자 줄 높이 8줄 고정, 배율 1·2배로 딱 맞춤.
