// The read-only player and the downloadable film use the application's actual
// paper templates, CSS, timing functions and sound cues. No second storyboard.
import {readFileSync} from 'node:fs'
const read=f=>readFileSync(new URL('../../'+f,import.meta.url),'utf8').replaceAll('\r\n','\n')
export function sourceOf(html){
  const line=key=>{
    const a=html.indexOf('\n'+key)
    if(a<0)throw Error('Missing line '+key)
    return html.slice(a+1,html.indexOf('\n',a+1))
  }
  const part=(a,b)=>{
    const i=html.indexOf(a),j=html.indexOf(b,i+a.length)
    if(i<0||j<0)throw Error('Check source boundary '+a+' / '+b)
    return html.slice(i,j)
  }
  const script=id=>part('<script id="'+id+'">','</script>').split('>').slice(1).join('>')
  const style=id=>part('<style id="'+id+'">','</style>').split('>').slice(1).join('>')
  return {line,part,style,script}
}
export function songs(beta){
  const {line}=sourceOf(beta)
  const bgm=JSON.parse(line('Object.assign(RC2_BGM,{"songs"').split('RC2_BGM,')[1].split(');')[0])
  const v5=JSON.parse(line('const R5_SONGS=').split('R5_SONGS=')[1].split(';')[0])
  const effects=JSON.parse(line('/*R6SFX*/const R6_SFX=').split('R6_SFX=')[1].split(';')[0])
  return {tracks:{FK:v5.FK,LF:v5.LF,N3:bgm.songs.N3,D:bgm.songs.D},effects}
}
export function paperSource(beta,worker){
  const {part,line,script,style}=sourceOf(beta)
  const url=worker.match(/const SHARE_VIEW = \{ js: '([^']+)', css: '([^']+)'/m)
  if(!url)throw Error('Missing legacy viewer')
  const legacy=sourceOf(read('public'+url[1]))
  const base=read('public'+url[2])
  const common=[
    legacy.part('const ymd=','/* ===== 연말 결산 ('),
    'const ASSETS=Object.fromEntries(Object.entries(BY).map(([id,b])=>["boss_"+id,b.img]));',
    line('const RC_RM='),part('const RC_I={','// (수익 관리의 큰 결산 띠'),
    part('const RC_LOOK=','function rcView('),
    part('const RC_HUE=','/* rcCards(V,'),
    // Only the external application can open a new link or write user data.
    'const RC_TEST=false, rcsEnd=()=>{}, rc3Ver=()=>"6b2";',
    'let RC=null,rcCards,rcMount,rcMates,rcShMini;',
    part('function rcClose(){','// 파티원 코디를 다 받은 뒤'),
    part('const RC_V2=true;','/* ---------- 카드 (v2)'),
    line('function rc2Shuf('),
    part('const rc2Sec=c=>','/* ---------- 결산 v3 ('),
    part('// 바꿔 끼우기 (v2가 이미','/* ---------- 결산 v4 연출판'),
    part('const r4Fx=','const R4_INK='),
    part('// 바꿔 끼우기 (v3가 바꿔','  // v4.2 녹음 효과음:'),
    part('  rcClose=function(){r4Stop();','/* ---------- 결산 v6 ('),
    part('const R6_PAL={','let R6_OPSRC='),
    part('function r6Big4(v)','const _r6Mount0='),
    part('/* ── v6 장면 도우미 ── */','/* ---------- 결산 v5 시안'),
    line('const R5_SONGS='),
    part('let R5_FONT=false;','// 시안마다 장 색'),
    script('ga-js')
  ].join('\n')
  // Unused pre-v6 runtime paths remain closed. The site does not execute this
  // copy during playback. It is used for isolated file export only.
  const css=[
    base,
    part('/* ── 결산 v3 (','/* ── 결산 v5 시안'),
    part('/* ── 결산 v6 (','/* 결산 빛 번짐·반짝임:'),
    style('rc-paper'),style('ga-css')
  ].join('\n').replace(/\/\*[\s\S]*?\*\//g,'').replace(/\n+/g,'\n')
  const safe=legacy.part('function rcSane(','// 시작: 테마')
  return {common,css,safe}
}

