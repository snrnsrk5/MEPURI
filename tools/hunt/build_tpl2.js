const fs=require('fs'),{PNG}=require('pngjs');const K=(process.env.HUNT_CAPS||(__dirname+'/caps/'));
const load=f=>{const p=PNG.sync.read(fs.readFileSync(K+f));return {w:p.width,h:p.height,d:p.data}};
globalThis.HUNT_T={};require('./core.js');const H=globalThis.HUNT;
const img=load('inv_small_full.png');
const LAB={'0,2':'18','0,3':'714','0,4':'28','0,5':'30','0,6':'14','0,7':'42','0,8':'39','0,10':'22','0,11':'15','1,0':'19','1,1':'2081','1,4':'100','1,7':'86','1,9':'6058','2,0':'265','2,1':'272','2,2':'19','2,3':'204','2,4':'21','2,5':'47','2,6':'89','2,7':'5856','3,0':'189','3,2':'269','3,3':'479','3,4':'104','3,5':'275','3,7':'50','4,0':'43','4,2':'34','4,3':'274','4,7':'25','5,0':'320','5,2':'343','5,3':'10','6,0':'9000','6,1':'9000','6,2':'7816','6,4':'14','6,7':'24','6,14':'34','7,1':'35','7,3':'40','7,4':'100','7,6':'19','7,15':'12','0,0':'1','1,2':'9','1,5':'8','7,0':'7','7,2':'3'}; // 12.16 (1,4)·(7,4)는 180이 아니라 100 — 보라 고리 아이템 그림의 검은 선이 0의 구멍을 가로질러 8처럼 보였음
// 덩어리 모양 뽑기 (readCount 내부를 다시 돌려 core·덩어리를 얻음)
function coreOf(x0,y0,W,Hh){const {w,d}=img,blk=new Uint8Array(W*Hh),lit=new Uint8Array(W*Hh);
 for(let y=0;y<Hh;y++)for(let x=0;x<W;x++){const i=((y0+y)*w+x0+x)*4,M=Math.max(d[i],d[i+1],d[i+2]),m=Math.min(d[i],d[i+1],d[i+2]);blk[y*W+x]=M<60?1:0;lit[y*W+x]=m>=245||(d[i+2]-d[i]>=25&&d[i+2]>=170)?1:0}
 const out=new Uint8Array(W*Hh),st=[];const push=p=>{if(!blk[p]&&!out[p]){out[p]=1;st.push(p)}};for(let x=0;x<W;x++){push(x);push((Hh-1)*W+x)}for(let y=0;y<Hh;y++){push(y*W);push(y*W+W-1)}
 while(st.length){const p=st.pop(),x=p%W;for(const r of [p-1,p+1,p-W,p+W]){if(r<0||r>=W*Hh)continue;if((r===p-1&&x===0)||(r===p+1&&x===W-1))continue;push(r)}}
 const core=new Uint8Array(W*Hh);for(let p=0;p<W*Hh;p++)core[p]=!blk[p]&&!out[p]&&lit[p]?1:0;
 let cs=H.mergeStack(H.comps(core,W,Hh,2,true)).filter(c=>c.y1-c.y0>=4).sort((a,b)=>a.x0-b.x0);return {core,blk,cs}}
const item={};let used=0;
for(const [k,lab] of Object.entries(LAB)){const [r,c]=k.split(',').map(Number);const {core,blk,cs}=coreOf(29+46*c-6,75+46*r+18,46,20);
 if(cs.length!==lab.length)continue;used++;cs.forEach((cc,i)=>{const f=H.itemFeat(core,blk,46,20,cc);const L=(item[lab[i]]=item[lab[i]]||[]);const key=f.w+'x'+f.h+':'+f.b.join('');if(!L.some(t=>t.k===key))L.push({k:key,w:f.w,h:f.h,b:f.b})})}
console.log('견본으로 쓴 칸',used,'숫자별 견본 수',Object.fromEntries(Object.entries(item).sort().map(([k,v])=>[k,v.length])));
// 조각 그림 견본: (7,15) 칸 (왼쪽 위 719,397) 42×42, 숫자 자리·회색 바탕·그림자 빼고 색 있는 곳만
const fx=719,fy=397,tw=42,th=42,m=[],cc=[];
for(let y=0;y<th;y++)for(let x=0;x<tw;x++){const i=((fy+y)*img.w+fx+x)*4,R=img.d[i],G=img.d[i+1],B=img.d[i+2];const sat=Math.max(R,G,B)-Math.min(R,G,B);
 const inDigit=y>=20&&x<26;m.push(!inDigit&&sat>35?1:0);cc.push(R,G,B)}
console.log('조각 그림 견본 점',m.filter(Boolean).length);
const meso=JSON.parse(fs.readFileSync(__dirname+'/tpl_meso.json','utf8'));
for(const L of Object.values(item))for(const t of L){t.b=t.b.join('');delete t.k}
const T={meso,item,frag:{w:tw,h:th,m,c:cc,dx:-6,dy:18,dw:46,dh:20}};
const old=fs.existsSync('tpl.js')?fs.readFileSync('tpl.js','utf8'):'',ok=old.indexOf('\n',old.indexOf('HUNT_T=')),tail=old.includes('HUNT_T=')&&ok>=0?old.slice(ok+1):''; // 12.16 뒤에 덧붙인 줄(메소 숫자 1 견본 등)은 그대로 남김 — 예전엔 다시 뽑으면 사라졌음
fs.writeFileSync('tpl.js','// 숫자·조각 견본 (build_tpl*.js 가 받은 캡처에서 뽑음)\n(typeof window!=="undefined"?window:globalThis).HUNT_T='+JSON.stringify(T)+';\n'+tail);
console.log('tpl.js',fs.statSync('tpl.js').size,'바이트');
