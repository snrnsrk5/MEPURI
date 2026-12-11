# 삼성 인터넷 「어둡게 보기」 대응 (2026-10-28~29 폰 실측 · v0.25.2부터 정식 + 베타)

## 삼성 인터넷이 하는 일 (기본값 「웹 콘텐츠에 어두운 화면 모드 강제 적용」 켜짐)
- 사이트에 늘 prefers-color-scheme **라이트**라고 알림. `meta color-scheme dark`, `color-scheme:only dark` 등 **선언을 전부 무시하고 덧칠**함.
- 덧칠 규칙 (실측):
  - 배경: 모든 색을 비례해서 어둡게 (흰색 → #1F1F1F).
  - 글자: 밝기(YIQ) 219 이상만 그대로, 나머지는 밝기를 뒤집음 (L' ≈ 100 − 0.65·L).
  - 테두리·box-shadow: 거의 다 #454851 근처. 주황은 어두운 주황.
  - 그림: img 약 70% 밝기 · 인라인 SVG·CSS SVG 배경 52~70%로 모음 · CSS PNG 배경 약 50% · **canvas 그대로**.
  - filter, will-change, isolation, contain 같은 걸로는 못 피함.

## 메푸리 대응 — CSS Paint API `paint()` (v0.25.2)
- `paint()`로 그린 칸은 삼성이 안 건드림 — 단, 그림이 **등록 안 한 CSS 변수만** 읽을 때(기본 속성·값 없는 변수를 읽으면 메인 스레드에서 그려져 다시 어둡게 칠해짐).
- 그림 4종 (`<head>` 앞쪽 스크립트가 Blob으로 `CSS.paintWorklet.addModule` → 되면 `html.pfok`):
  - `mp` 단색 · `mpt` 반투명 · `mpg` 그라데이션 · `mpdisc` 동전·원
- 읽는 변수: `--pf-c`(배경색, `@property`로 등록) · `--pf-fg`(글자색) · `--pf-g`(그라데이션) · `--pf-t`(반투명) · `--pf-x`(글자 없는 장식) · `--pf-f`(그라데이션 모드) · `--pf-off`. 모두 `:where(:root)`에 기본값.
- 글자는 paint로 못 그림 → 라이트에선 "원래 색으로 그려도 바뀐 글자가 읽히는 칠"만 그림(주황 칠·흰 글자 칠·진한 막대·동전). 다크·딥다크는 거의 전부.
- 다크·딥다크 회색 글자(--text2·sub·muted·faint·subgray·sort·dis-fg)는 흰색 + 투명도.

## 새 CSS를 쓸 때 (꼭)
- 배경: `background:X;background-image:paint(mp);--pf-c:X`
- 글자: `color:Y;--pf-fg:Y`
- 그라데이션: `background:G;background-image:paint(mpg),G;--pf-g:G;--pf-f:0`
- 스크립트가 style 속성으로 배경을 넣을 땐 `PFV(값)` 를 거침.
- 서서히 바뀌는 배경은 transition에 `--pf-c` 도 같이.
- 확인: 보통 크롬에서 전후 캡처 비교 + 가능하면 삼성 폰에서 직접.

## 알려진 문제
- 베타 CSS에 짝 없는 `}` 가 있음 (`.pp .fm-foot .cap{…}}}`) → 바로 뒤 `.pc-bulk .btn` 규칙이 버려짐. 원래부터 있던 문제.
