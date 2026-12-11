// 받은 캡처에서 숫자 견본 뽑기 → tpl.js
const fs=require('fs'),{PNG}=require('pngjs');const K=(process.env.HUNT_CAPS||(__dirname+'/caps/'));
const load=f=>{const p=PNG.sync.read(fs.readFileSync(K+f));return {w:p.width,h:p.height,d:p.data}};
globalThis.HUNT_T={};require('./core.js');const H=globalThis.HUNT;
const T={meso:{},item:{},frag:null};
// 1) 메소 견본
const MS=[['inv_small_full.png','34022685478'],['meso_small_1.png','34022685478'],['meso_small_2.png','34022685478'],['meso_big_sharp.png','34022685478'],['meso_big_off.png','34022685478'],['meso_big_smooth.png','34022685478'],['meso_8448만7789.png','84487789']];
for(const [f,lab] of MS){const img=load(f),coin=H.findCoin(img);if(!coin){console.log('동전 없음',f);continue}
  globalThis.HUNT_COLLECT=[];const r=H.readMeso(img,coin);const cs=globalThis.HUNT_COLLECT;globalThis.HUNT_COLLECT=null;
  console.log(f,'배율',coin.s.toFixed(2),'글자칸',cs.length,'정답',lab.length,'읽은 모양',r.text);
  if(cs.length!==lab.length)continue;cs.forEach((c,i)=>{(T.meso[lab[i]]=T.meso[lab[i]]||[]).push({h:c.h,v:c.v.map(x=>+x.toFixed(2))})})}
// 2) 아이템 숫자 견본 (작은 배율 기타 탭, 칸 왼쪽 위 = (29+46c, 75+46r))
const img=load('inv_small_full.png');
const LAB={'0,2':'18','0,3':'714','0,4':'28','0,5':'30','0,6':'14','0,7':'42','0,8':'39','0,10':'22','0,11':'15','1,0':'19','1,1':'2081','1,4':'180','1,7':'86','1,9':'6058','2,0':'265','2,1':'272','2,2':'19','2,3':'204','2,4':'21','2,5':'47','2,6':'89','2,7':'5856','3,0':'189','3,2':'269','3,3':'479','3,4':'104','3,5':'275','3,7':'50','4,0':'43','4,2':'34','4,3':'274','4,7':'25','5,0':'320','5,2':'343','5,3':'10','6,0':'9000','6,1':'9000','6,2':'7816','6,4':'14','6,7':'24','6,14':'34','7,1':'35','7,3':'40','7,4':'180','7,6':'19','7,15':'12','0,0':'1','1,2':'9','1,5':'8','7,0':'7','7,2':'3'};
let ok=0,bad=[];
for(const [k,lab] of Object.entries(LAB)){const [r,c]=k.split(',').map(Number),x=29+46*c-6,y=75+46*r+18;
  const res=H.readCount(img,x,y,46,20);
  if(res.comps.length!==lab.length){bad.push(k+'='+lab+' 덩어리'+res.comps.length);continue}ok++;
  // 덩어리별 모양 저장
  const W=38,Hh=18,core=new Uint8Array(W*Hh);/* 다시 계산 */}
console.log('아이템 숫자 칸',ok,'개 분리 OK, 안 맞음:',bad.join(' | '));
fs.writeFileSync('tpl_meso.json',JSON.stringify(T.meso));
