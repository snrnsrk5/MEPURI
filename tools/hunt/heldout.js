const fs=require('fs'),{PNG}=require('pngjs');const K=(process.env.HUNT_CAPS||(__dirname+'/caps/'));
const load=f=>{const p=PNG.sync.read(fs.readFileSync(K+f));return {w:p.width,h:p.height,d:p.data}};
require('./tpl.js');require('./core.js');const H=globalThis.HUNT;
const BIG=load('inv_etc_1.png'),sm=H.shrink(BIG,2);
// 빈 칸 바탕(225~231) 가로·세로 줄로 칸 격자 찾기
const Lm=(x,y)=>H.L(sm.d,(y*sm.w+x)*4);
const runs=(get,n)=>{const o=[];let st=-1;for(let i=0;i<n;i++){const v=get(i),ok=v>=222&&v<=232;if(ok&&st<0)st=i;if(!ok&&st>=0){if(i-st>15)o.push([st,i-1]);st=-1}}return o};
const rowY=Math.round(sm.h*0.3),colX=Math.round(sm.w*0.9);
console.log('줄인 크기',sm.w,sm.h,'가로 빈칸',JSON.stringify(runs(x=>Lm(x,rowY),sm.w)),'세로 빈칸',JSON.stringify(runs(y=>Lm(colX,y),sm.h)));
const ROWS=[['9','1','1','9','2','2','110','55','1','862','10'],['29','20','22','408','16','15','54','14'],['22','12','104','87','5','20','20','25'],['16','5','3','10','20','25','50','51'],['152','2','29','48','41','60','100','100'],['117','230','72','392','1','1','734','29'],['594','1','1744','706','92','178','53','1'],['283','28','1141','18','1','1','19','20']]; // 12.16 (7,0)은 263이 아니라 283 — 확대해 보면 가운데가 잘록한 8
let ok=0,n=0,wr=[];
for(let r=0;r<ROWS.length;r++)for(let c=0;c<ROWS[r].length;c++){const lab=ROWS[r][c];n++;
  const res=H.readCountAt(BIG,2,4+46*c,[55,101,147,191,239,285,329,375][r]-16,46,21);if(res.text===lab)ok++;else wr.push(`(${r},${c}) ${lab}→${res.text||'없음'}`)}
console.log('큰 배율(처음 보는 캡처):',ok,'/',n,'맞음');console.log('틀림:',wr.join(' · '));
