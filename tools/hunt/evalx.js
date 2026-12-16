const fs=require('fs'),{PNG}=require('pngjs');const K=(process.env.HUNT_CAPS||(__dirname+'/caps/'));
const load=f=>{const p=PNG.sync.read(fs.readFileSync(K+f));return {w:p.width,h:p.height,d:p.data}};
require('./tpl.js');require('./core.js');const H=globalThis.HUNT;
// 1) 전체 캡처
const img=load('inv_small_full.png');const a=H.analyze(img);
console.log('전체 캡처: 배율',a.scale,'| 메소',a.meso.text,'=',a.meso.value,'| 조각 칸',a.frags.map(f=>f.text+'('+f.x+','+f.y+')').join(' '),'합',a.fragTotal);
// 2) 아이템 숫자 칸 전부
const LAB={'0,2':'18','0,3':'714','0,4':'28','0,5':'30','0,6':'14','0,7':'42','0,8':'39','0,10':'22','0,11':'15','1,0':'19','1,1':'2081','1,4':'100','1,7':'86','1,9':'6058','2,0':'265','2,1':'272','2,2':'19','2,3':'204','2,4':'21','2,5':'47','2,6':'89','2,7':'5856','3,0':'189','3,2':'269','3,3':'479','3,4':'104','3,5':'275','3,7':'50','4,0':'43','4,2':'34','4,3':'274','4,7':'25','5,0':'320','5,2':'343','5,3':'10','6,0':'9000','6,1':'9000','6,2':'7816','6,4':'14','6,7':'24','6,14':'34','7,1':'35','7,3':'40','7,4':'100','7,6':'19','7,15':'12','0,0':'1','1,2':'9','1,5':'8','7,0':'7','7,2':'3'}; // 12.16 (1,4)·(7,4)는 180이 아니라 100 — 보라 고리 아이템 그림의 검은 선이 0의 구멍을 가로질러 8처럼 보였음
let ok=0,wr=[];for(const [k,lab] of Object.entries(LAB)){const [r,c]=k.split(',').map(Number);const res=H.readCount(img,29+46*c-6,75+46*r+18,46,20);if(res.text===lab)ok++;else wr.push(lab+'→'+res.text)}
console.log('아이템 숫자',ok,'/',Object.keys(LAB).length,'맞음 · 틀림:',wr.join(', '));
// 3) 메소 잘라 온 캡처
for(const [f,v] of [['meso_small_1.png',34022685478],['meso_small_2.png',34022685478],['meso_big_sharp.png',34022685478],['meso_big_off.png',34022685478],['meso_big_smooth.png',34022685478],['meso_8448만7789.png',84487789],['meso_small_3_cut.png',null]]){const im=load(f),an=H.analyze(im),r=an.meso||{text:an.err||'못 읽음'}; /* 12.16 findCoin이 후보 목록을 돌려주게 바뀌어 readMeso에 바로 넣으면 멈췄음 → 사이트와 같은 analyze */console.log(' ',f,r.text,r.value===v?'✓':'✗ '+r.value)}
// 4) 큰 배율 조각 532 (잘라 온 것 → 절반으로 줄여 숫자 자리 읽기)
const big0=load('frag_532.png'),big=H.shrink(big0,2);const fr=H.findFrag(big,{x0:20,y0:big.h+HUNT_T.frag.h}) /* 12.16 가짜 동전을 그림 바로 아래에 (예전 +440은 찾는 범위가 그림 밖이었음) */;console.log('큰 배율 532: 찾은 조각',fr.map(f=>[f.x,f.y,f.e.toFixed(1)]));
for(const f of fr){const r=H.readCountAt(big0,2,f.x+HUNT_T.frag.dx,f.y+HUNT_T.frag.dy,HUNT_T.frag.dw,HUNT_T.frag.dh); /* 12.16 사이트처럼 원래 그림에서 2칸마다 뽑아 읽음 (줄인 그림은 흐려서 못 읽었음) */console.log('  숫자',r.text)}
