# 판독 엔진(숫자 견본 tpl.js + 판단 core.js)을 사이트 파일 하나로 → public/assets/hunt.<해시>.js
# 사용: python3 tools/hunt/build_asset.py  →  새 이름이 찍히면 beta/index.html 의 HUNT_JS='/assets/hunt.…js' 를 그 이름으로 바꾸기
#  (/assets/ 는 1년 캐시라 내용이 바뀌면 이름(해시)도 바뀌어야 함. 예전 hunt.*.js 는 지움)
import hashlib,glob,os
D=os.path.dirname(os.path.abspath(__file__));R=os.path.normpath(os.path.join(D,'..','..','public','assets'))
js='/* MEPURI 사냥 기록 판독 엔진 — 캡처에서 메소·솔 에르다 조각 개수 읽기 (브라우저 안에서만 계산) */\n'+open(f'{D}/tpl.js',encoding='utf-8').read()+'\n'+open(f'{D}/core.js',encoding='utf-8').read()
h=hashlib.sha256(js.encode()).hexdigest()[:10];name=f'hunt.{h}.js'
for old in glob.glob(f'{R}/hunt.*.js'):
    if os.path.basename(old)!=name:os.remove(old)
open(f'{R}/{name}','w',encoding='utf-8',newline='\n').write(js)  # 12.16 윈도우에서도 LF 그대로 (해시를 낸 내용과 같은 바이트)
print('/assets/'+name,len(js))
