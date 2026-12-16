// node --test tests/recap.test.mjs
// Local fixtures only. Exercise the real site projection, worker and read-only
// viewer together without needing browser storage, a database or an account.
import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import {registerHooks} from 'node:module'
import {makeD1} from './d1-shim.mjs'
import {existsSync,readFileSync} from 'node:fs'
import {paperScore} from '../tools/recap/score.mjs'
import {musicCurves} from '../tools/recap/audio.mjs'
import {buildRecap,parts} from '../tools/recap/build.mjs'

const addDay=(s,n)=>new Date(Date.parse(s.replaceAll('.','-'))+n*86400000).toISOString().slice(0,10).replaceAll('-','.')
const built=buildRecap()
const beta=built['beta/index.html'],worker=built['worker.js']
const main=Object.keys(built).find(k=>k.startsWith('public/assets/'))
const viewer=Object.keys(built).find(k=>k.startsWith('public/r/a/'))
const line=(src,prefix)=>{
  const row=src.split('\n').find(l=>l.startsWith(prefix))
  assert.ok(row,prefix)
  return row
}
function part(src,start,end){
  const p=src.indexOf(start),q=src.indexOf(end,p+start.length)
  assert.ok(p>=0&&q>p,start)
  return src.slice(p,q)
}
const dates=['const ymd=','const sxD=','const sxAdd=','const sxWeek='].map(k=>line(beta,k))
const names={gloom:'더스크',will:'윌',darknell:'듄켈',lucid:'루시드',lotus:'스우',bellum:'벨룸'}
const BY=Object.fromEntries(Object.entries(names).map(([id,name])=>[id,{name,diffs:{normal:id==='bellum'?'D':'W',hard:'W',chaos:'W',extreme:'W'}}]))
const projection=new vm.Script([
  ...dates, 'const SX_TIERS=[],rcYear=()=>2026,sxWYR=()=>({from:"2026.01.01",to:"2026.12.30"});',
  'const nm=c=>c.name,cimg=c=>c.img,lkc=()=>"",vis=()=>[],sxCollect=()=>records,sxSlotAt=(c,id,d)=>slots.get(c.id+id+d);',
  'const isOn=()=>true,lootList=()=>["몽환의 벨트"],lootBase=()=>3;',
  part(beta,'const RC_BUY=','/* ---------- 카드 ----------'),
  part(beta,'const RC3_ORD=','// #칭호 (MVP'),
  part(beta,'function rc2TierOf(V)','// 등급 색:'),
  part(beta,'function rcShareView(o)','function rcFileReset('),
  part(beta,'function rcOpen(){','function rcMount('),
  'const rc3Ver=()=>"6b2",rcSoon=()=>false,maskOf=()=>({}),mlCan=()=>false,rcMount=(V,ro,R)=>{RC={R,V}},toast=()=>{};',
  'let RC=null;rcOpen();const R=RC?.R;',
  'function project(){if(!R)return null;const app=RC.V,share=rcShareView(options);',
  'return {app,share,caption:RC.caption(share),file:rcFileView(share,options),tier:rc2TierOf(app).t,masked:rc7Private(rcView(R,{mode:"app",film:7,lk:"job"}),true,true)}}',
  'project()'
].join('\n'))
const helper=[
  ...['const SHARE_OG =','const SHARE_VIEW =','const SHARE_RECAP =','const SHARE_LOOK =','const escH ='].map(k=>line(worker,k)),
  part(worker,'const SHARE_NICK =','let shareSchemaReady'),
  part(worker,'function shareHtml(row,','function shareGoneHtml()'),
  '({shareClean,shareTitle,shareHtml,shareOpts,shareDescription})'
].join('\n')
const server=vm.runInNewContext(helper,{HttpError:Error})
const reader=built[viewer]
const doc={fonts:{addEventListener(){}},addEventListener(){},querySelectorAll(){return []},
  createElement(){return {style:{},getContext(){return null}}}}
const globals={window:null,location:{search:'',protocol:'https:'},document:doc,console,
  matchMedia(){return {matches:false}},Image:class{}}
globals.window=globals
const stage=vm.runInNewContext(reader.slice(0,reader.lastIndexOf('const style=document.createElement("style")'))+
  'return {decode:r=>readPaper(r,rcSane,BY,DKO),cards:v=>rcCards(v,{mode:"view"}),music:RC2_BGM,step:r6RaceStep}})()',globals)
const safe=data=>structuredClone(stage.decode(data))
const roundTrip=data=>safe(server.shareClean(JSON.parse(JSON.stringify(data))))
const cards=v=>structuredClone(stage.cards(v))
const ids=v=>cards(v).map(c=>c.k)
const score=(v,options)=>paperScore(cards(v),stage.music.map,stage.music.songs,{...options,raceStep:stage.step})
const show={tn:'none',nm:'hide',mt:'hide',lk:'job',cost:'show'}
function project(counts=[7,6,5],settings={}){
  const records={clears:[],loots:[]},slots=new Map()
  const bosses=settings.bosses||['gloom','will','darknell']
  for(let i=0;i<counts.length;i++){
    const c={id:'private-id-'+i,name:'개인닉'+i,job:'비숍',img:settings.avatar||'private-file-'+i,
      lookUrl:'https://open.api.nexon.com/static/maplestory/character/look/sample'+i}
    const id=bosses[i%bosses.length]
    for(let k=0;k<counts[i];k++){
      const d=addDay('2026.09.03',7*k+i%3+(settings.offset||0))
      const pt=settings.size?.(i,k)||1
      const diff=settings.diff||'hard'
      const sl={party:pt,diff,mates:pt===1?[]:['동료닉']}
      slots.set(c.id+id+d,sl)
      const v=Math.round((settings.value?.(i,k)??60000000)/pt)
      records.clears.push({id,c,pt,d,diff,v})
      if(settings.loot&&k===2&&i===0)records.loots.push({c,id,d,n:'몽환의 벨트',price:4376543210,v:4098765432,sl})
    }
  }
  records.clears.reverse()
  const result=projection.runInNewContext({REAL:'2026.12.16',BY,records,slots,options:{...show,...settings.share}},{timeout:3000})
  return result&&structuredClone(result)
}
test('the same entry builds a different edit from each account and leaves an empty account alone',()=>{
  assert.equal(project([]),null)
  const a=project(),b=project([1])
  assert.equal(a.app.nK,18)
  assert.match(cards(a.app).find(c=>c.k==='xquiz').html,/2위와는 <b>1번/)
  assert.match(cards(roundTrip(a.share))[0].html,/r6-cvb/)
  assert.match(cards(roundTrip(a.share))[0].html,/r6-cvi/)
  assert.equal(roundTrip(a.share).x3.bw.kw,a.app.x3.bw.kw)
  assert.equal(b.app.nK,1)
  assert.equal(a.app.topBoss[0].id,'gloom')
  assert.equal(project([5,8,5]).app.topBoss[0].id,'will')
  assert.ok(a.app.film===7&&a.share.film===7)
  assert.ok(ids(a.app).includes('xquiz'))
  assert.ok(!ids(project([7,7,4]).app).includes('xquiz'),'no arbitrary winner in a tie')
  assert.deepEqual(ids(b.app),['cover','xopen','xkill','xdays','xmoney','xsum'])
  assert.equal(cards(b.app).find(c=>c.k==='xkill').r6.n,1)
  const saturday=project([5],{offset:2})
  assert.match(cards(saturday.app).find(c=>c.k==='xopen').html,/토요일마다/)
  for(const account of [a,b,saturday]){
    assert.deepEqual(ids(account.app),ids(roundTrip(account.share)))
    for(const {html} of cards(account.file))assert.doesNotMatch(html,/undefined|NaN/)
  }
})

test('an account that only tracks daily bosses gets actual days, no invented weekly streak or type',()=>{
  const r=project([6],{bosses:['bellum'],diff:'normal',value:()=>0})
  for(const v of [r.app,r.file,roundTrip(r.share)]){
    const c=cards(v)
    assert.equal(v.nDays,6)
    assert.equal(v.kills.W,0)
    assert.ok(!c.some(c=>['xtype','xups','xquiz','xstreak','xmoney'].includes(c.k)))
    assert.match(c.find(c=>c.k==='xsum').html,/보스 잡은 주/)
    assert.doesNotMatch(c.map(k=>k.html).join(''),/목요일마다|0주<|NaN|undefined/)
  }
})

test('the monthly race uses accumulated payouts, the leaderboard and quiz count clears',()=>{
  const r=project([7,6,5],{value:i=>100000000*(i+1)})
  assert.equal(r.app.cs[0].n,'개인닉2')
  assert.equal(r.app.topBoss[0].id,'gloom')
  const {ms,rows}=r.app.x3.race
  assert.deepEqual(ms,['2026.09','2026.10','2026.11','2026.12'])
  assert.deepEqual(rows.map(row=>row.v.at(-1)),[1500000000,1200000000,700000000])
  for(const v of [r.app,r.file,roundTrip(r.share)]){
    assert.deepEqual(cards(v).find(c=>c.k==='xrace').r6,{ms,rows:rows.map(row=>row.v)})
    assert.deepEqual(v.x3.top5.map(b=>b.n),[7,6,5])
  }
  const many=project(Array.from({length:16},(_,i)=>15-i),{value:i=>2**i*1000})
  assert.ok(many.share.cs.length<=12)
  assert.equal(cards(roundTrip(many.share)).find(c=>c.k==='xrace').r6.rows.length,4)
})

test('a busy day shows the exact remainder if the board reaches its sticker limit',()=>{
  const r=project(Array(85).fill(1))
  for(const v of [r.app,r.file,roundTrip(r.share)]){
    const busy=cards(v).find(c=>c.k==='xbusy')
    assert.equal(v.busy.n,29)
    assert.equal(busy.r6.m,24)
    assert.match(busy.html,/r6-leftover">\+6</)
    assert.match(cards(v)[0].html,/외 82/)
  }
})

test('first date, same-difficulty solo clear and shared drops survive the full projection',()=>{
  const r=project([8,5,3],{size:(i,k)=>i===0&&k<4?2:1,loot:true,share:{mt:'anon'}})
  for(const v of [r.app,r.file,roundTrip(r.share)]){
    const u=v.x3.ups2[0]
    assert.equal(v.x3.y1.d,'2026.09.03')
    assert.equal(u.from,u.to)
    assert.equal(u.fp,2)
    assert.equal(u.tp,1)
    assert.equal(u.d,'2026.10.01')
    assert.equal(v.priciest.price,4376543210)
    assert.equal(v.loot,4098765432)
    assert.equal(v.eff[0].avg,(4*30000000+4*60000000+4098765432)/8)
    assert.equal(v.mt[0].k,4)
    assert.equal(v.x3.mb[0].id,'gloom')
    assert.match(cards(v).find(c=>c.k==='xups').html,/첫 솔로 격파/)
    for(const k of ['xloot','xdex','xmate'])assert.ok(ids(v).includes(k),k)
  }
})

test('a sustained solo change counts with zero crystal sales, a single outlier does not',()=>{
  const size=(_,k)=>k<3?2:1
  for(const value of [(_,k)=>size(0,k)*30000000,()=>0]){
    const r=project([8],{size,value})
    for(const v of [r.app,roundTrip(r.share)]){
      assert.equal(v.x3.ups2[0].d,'2026.09.24')
      assert.ok(ids(v).includes('xups'))
    }
  }
  for(const size of [(_,k)=>k===3?1:2,(_,k)=>k===3?2:1,()=>1,()=>2]){
    assert.ok(!ids(project([8],{size,value:()=>0}).app).includes('xups'))
  }
})

test('file and link privacy excludes names, outside images, party details and hidden earnings',()=>{
  const full=project([8,6,4],{size:()=>2,loot:true})
  const hidden=project([8,6,4],{size:(_,k)=>k<4?2:1,loot:true,share:{cost:'hide',mt:'anon'}})
  for(const v of [full.share,roundTrip(full.share),full.file]){
    assert.doesNotMatch(JSON.stringify(v),/private-|동료닉|개인닉|look\/sample|data:image|clears|lootMeta/)
    assert.ok(!ids(v).includes('xmate'))
    assert.equal(v.x3.mb.length,0)
    assert.equal(v.tot,full.app.tot)
  }
  assert.equal(hidden.masked.mt[0].n,'파티원 1')
  assert.ok(hidden.masked.cs.every(c=>!c.img&&!c.n.includes('개인닉')))
  for(const v of [hidden.share,roundTrip(hidden.share),hidden.file]){
    assert.doesNotMatch(JSON.stringify(v),/4098765432|4376543210|30000000|private-|동료닉|개인닉|look\/sample|data:image/)
    assert.equal(v.mt[0].n,'파티원 1')
    assert.ok(v.hideCost&&!v.tot&&!v.priciest&&!v.x3.race)
    assert.ok(v.chars.every(c=>!c.v))
    assert.ok(!v.x3.bw)
    const c=cards(v)
    assert.ok(c.some(o=>o.k==='xmate'))
    assert.ok(!c.some(o=>['xmoney','xrace','xchar','xloot','xbest','xbuy','xeff'].includes(o.k)))
    assert.match(c.find(o=>o.k==='xsum').html,/보스 잡은 날/)
    assert.doesNotMatch(c.map(o=>o.html).join(''),/한 번에 <b class="num">\+|번 돈|시세|undefined|NaN/)
  }
  const avatar='data:image/png;base64,iVBORw0KGgo='
  const visible=project([8,6],{avatar,share:{nm:'show',lk:'show'}})
  assert.match(visible.share.cs[0].u,/^https:\/\/open\.api\.nexon\.com/)
  assert.equal(visible.file.cs[0].img,avatar)
  assert.doesNotMatch(JSON.stringify(visible.file),/https:|private-/)
  assert.doesNotMatch(JSON.stringify(visible.share),/data:image/)
  assert.equal(project([5],{avatar}).file.cs[0].img,null)
})

test('the reader discards unknown bosses and outfits, impossible dates and invalid monthly series',()=>{
  const {share}=project()
  const x=share.x3
  x.y1={id:'will',diff:'hard',d:'2026.02.31',ci:0}
  x.top5.push({id:'constructor',diff:'hard',n:19},{id:'gloom',diff:'???',n:2})
  x.race.rows.unshift({ci:20,v:[1,2,3,4]},{ci:1,v:[1,3,2,4]},{ci:0,v:[3]})
  share.cs[0].u='https://example.org/not-an-avatar'
  const v=safe(share)
  assert.equal(v.x3.y1,null)
  assert.equal(v.x3.top5.length,3)
  assert.equal(v.x3.race.rows.length,1)
  assert.equal(v.cs[0].u,null)
  assert.throws(()=>server.shareClean(share))
  x.race.ms[1]='2026.13'
  assert.equal(safe(share).x3.race.rows.length,0)
  assert.equal(safe({v:1,Y:2026,cs:[],film:7}),null)
  assert.equal(safe({...share,film:undefined}),null)
})

test('chat captions agree in the app and the worker and only use the selected summary',()=>{
  const a=project(),b=project([10,6],{size:(_,k)=>k<3?2:1}),c=project([1])
  assert.match(a.caption,/주간 보스 7주 연속/)
  assert.match(b.caption,/2인에서 솔로 격파까지/)
  assert.equal(c.caption,'보스 1마리 · 1주의 기록')
  assert.equal(server.shareDescription({...a.share,film:undefined}),'보스 18마리 · 7주의 기록')
  for(const {share,caption} of [a,b,c]){
    assert.equal(server.shareDescription(share),caption)
    const page=server.shareHtml({id:'abcdef0123',title:'결산',data:JSON.stringify(share)},new URL('https://example.org/'))
    assert.ok(page.includes('property="og:description" content="'+caption+'"'))
    const og=page.match(/\/r\/a\/recap2026\.[a-f0-9]+\.jpg/)[0]
    assert.ok(beta.includes(og))
    assert.ok(existsSync(new URL('../public'+og,import.meta.url)))
  }
})

test('old links retain their player, new links escape both the page and inner card text',()=>{
  const r=project()
  const page=data=>server.shareHtml({data:JSON.stringify(data),title:'<피드>',id:'1234567890'},new URL('https://example.org/'))
  const url=viewer.slice('public'.length)
  assert.ok(page(r.share).includes(url))
  const old=page({...r.share,film:undefined})
  assert.ok(old.includes('/r/a/view.'))
  assert.ok(!old.includes(url))
  assert.equal(server.shareTitle(r.share,server.shareOpts({...show,tn:'char'})),'2026 메푸리 결산')
  const html=page({...r.share,cs:[{n:'</script><div>Injected'}]})
  assert.ok(!html.includes('</script><div>Injected'))
  assert.match(html,/&lt;피드&gt;/)
  r.share.cs[0].n='<b>이름</b>'
  const cover=cards(safe(r.share))[0].html
  assert.ok(cover.includes('&lt;b&gt;이름&lt;/b&gt;'))
  assert.ok(!cover.includes('<b>이름</b>'))
})

test('the climax and jazz pickup stay on cue for different edit lengths and costs',()=>{
  const long=project([13,8,5,4,3],{loot:true,size:(i,k)=>i===0&&k<4?2:1,share:{mt:'anon'}})
  const quiet=project([6],{value:()=>0})
  const hidden=project([12,8,3],{loot:true,share:{cost:'hide'}})
  const onsets=new Set()
  for(const v of [long.file,hidden.file,quiet.file]){
    for(const brief of [true,false]){
      const {duration,cuts,tracks}=score(v,{brief})
      const tier=cuts.find(c=>c.id==='xtier'),coda=cuts.at(-1)
      assert.ok(tier&&coda.id==='xsum'&&cuts[0].id==='cover')
      assert.ok(Math.abs(tier.hit-tier.time-4.6397)<1e-6)
      assert.ok(tier.hit+1.5*tier.beat<coda.time)
      assert.equal(tracks.at(-1).part,'D.end')
      assert.equal(coda.time-tracks.at(-1).time,.5)
      onsets.add(tier.time)
      for(const cut of cuts.slice(1)){
        assert.ok(cut.first>cut.time&&cut.first<cut.time+cut.length)
        if(cut.reveal)assert.ok(cut.reveal>cut.first&&cut.reveal<cut.time+cut.length)
      }
      if(brief)assert.ok(duration>20&&duration<38&&cuts.length<=6)
    }
    const still=score(v,{still:true})
    assert.deepEqual(still.cuts.map(c=>c.id),['xsum'])
  }
  assert.ok(onsets.size>=4)
  const full=score(long.file)
  assert.deepEqual(full.tracks.map(t=>t.part),['FK.boss','LF.mid','LF.loot','N3.ppl','N3.tier','D.end'])
  assert.deepEqual(score(long.file,{brief:true}).cuts.map(c=>c.id),['cover','xopen','xkill','xloot','xtier','xsum'])
  assert.ok(!score(hidden.file,{brief:true}).cuts.some(c=>c.id==='xloot'))
  assert.ok(!score(project([1]).file,{brief:true}).cuts.some(c=>c.id==='xtier'))
})

test('quiz, envelope and overlapping hits duck music independently without silencing the effect channel',()=>{
  const events=[{time:1.5,k:6,kr:.2},{time:1.5,k:3},{time:.3,soft:true},{time:2,soft:false},{time:3,brake:.6}]
  const {volume,cutoff}=musicCurves({events,duration:5})
  const close=(value,expected)=>assert.ok(Math.abs(value-expected)<.001,value+' ≈ '+expected)
  close(volume[0],.8)
  close(volume[200],.47)
  close(cutoff[200],1500)
  close(volume[305],.47*10**(-6/20))
  close(volume[500],.8)
  close(cutoff[500],20000)
  assert.ok(volume[700]<.3&&cutoff[700]<1000)
  close(volume.at(-1),.8)
  close(cutoff.at(-1),20000)
  assert.ok(volume.every(v=>v>0&&v<=.801))
  assert.ok(cutoff.every(v=>v>0&&v<=20001))
})

test('both builds use packaged fonts, real music, the paper stage and the same effect kit',()=>{
  const {data}=parts(beta,worker)
  assert.ok(beta.includes(main.slice(6)))
  assert.doesNotMatch(built[main],/localStorage|record[0-9]\.json|\/api\/|\/Downloads\//)
  const url=file=>new URL('../public'+file,import.meta.url)
  for(const js of [built[viewer],built[main]]){
    assert.match(js,/function rc6Cards\(/)
    assert.match(js,/function r6Rip\(/)
    const paths=new Set(js.match(/\/(?:assets|r\/a)\/[\w/.-]+\.(?:webp|png|woff2|mp3|js|txt)/g))
    for(const file of paths)assert.ok(existsSync(url(file)),file)
    assert.ok(paths.has(data.effects.file))
    for(const t of Object.values(data.tracks))assert.ok(paths.has(t.src))
    assert.ok([...paths].filter(p=>p.endsWith('.woff2')).length>=8)
  }
  // The bundled CBR MP3s are MPEG-1 Layer III at 44.1 kHz. Read the number
  // of frames from their Info header, excluding encoder delay and padding.
  function seconds(file){
    const bytes=readFileSync(url(file)),idx=bytes.indexOf('Info')
    assert.ok(idx>=0&&idx<1024)
    assert.equal(bytes.readUInt32BE(idx+4),15)
    const trim=bytes.readUIntBE(idx+141,3)
    return (bytes.readUInt32BE(idx+8)*1152-(trim>>12)-(trim&4095))/44100
  }
  for(const [key,t] of Object.entries(data.tracks)){
    const duration=seconds(t.src)
    for(const part of Object.values(t.parts)){
      assert.ok(part.start>=0&&part.start<duration,key)
      assert.ok(part.loopStart<part.loopEnd&&part.loopEnd<=duration+.01,key+' '+duration)
    }
  }
  const end=seconds(data.effects.file)
  for(const key of ['tear','tape','scribble','qtick','photo','printL','stampT','register','paperT']){
    assert.ok(data.effects.map[key].length>0,key)
  }
  for(const [key,clips] of Object.entries(data.effects.map))for(const [offset,duration] of clips){
    assert.ok(offset>=0&&duration>0&&offset+duration<end+.002,key)
  }
})

test('release window is based on the actual date, with local and beta previews and a legacy switch',()=>{
  function check(today,hostname='mepuri.example',betaMode=false,search=''){
    const code=[...dates,...['const sxMid=','const sxWYR=','const RC_TEST=','const rcYear=','function rcWin()','const RC3_DEF=','function rc3Ver()'].map(s=>line(beta,s)),
      "[rcSoon(),rcWin().Y,rc3Ver()]"].join('\n')
    return structuredClone(vm.runInNewContext(code,{REAL:today,BETA:betaMode,location:{hostname,protocol:'https:',search},URLSearchParams}))
  }
  assert.deepEqual(check('2026.12.15'),[true,2026,'6b2'])
  assert.deepEqual(check('2026.12.16'),[false,2026,'6b2']) // 2026은 12.16에 일찍 엶 (v0.26)
  assert.deepEqual(check('2027.12.16'),[true,2027,'6b2'])
  assert.deepEqual(check('2026.12.24'),[false,2026,'6b2'])
  assert.deepEqual(check('2027.01.30'),[false,2026,'6b2'])
  assert.deepEqual(check('2026.12.15','127.0.0.1'),[false,2026,'6b2'])
  assert.deepEqual(check('2026.12.15','mepuri.example',true,'?rc=4'),[false,2026,'4'])
})


test('worker and in-memory D1 round trip a private recap, allow a public view, then remove it',async()=>{
  const entry=new URL('../worker.js',import.meta.url)
  const html=new URL('../beta/index.html',import.meta.url)
  const hook=registerHooks({
    load(url,context,next){
      if(url===entry.href)return {format:'module',source:worker,shortCircuit:true}
      if(url===html.href)return {format:'module',source:"export default ''",shortCircuit:true}
      return next(url,context)
    }
  })
  const DB=makeD1()
  const tasks=[]
  try{
    const {default:service}=await import(entry.href)
    const origin='https://example.test'
    const state={DB,ASSETS:{fetch:req=>new Response(built['public'+new URL(req.url).pathname]||'missing')}}
    const request=(path,body)=>service.fetch(new Request(origin+path,{
      method:body?'POST':'GET',
      headers:{Origin:origin,'x-mepuri':'1','content-type':'application/json','CF-Connecting-IP':'127.0.0.1'},
      body:body?JSON.stringify({dk:'sample'.repeat(6),...body}):undefined
    }),state,{waitUntil:p=>tasks.push(p)})
    await DB.exec("CREATE TABLE site_conf (k TEXT PRIMARY KEY, v TEXT NOT NULL, updated_at TEXT)\nINSERT INTO site_conf (k,v) VALUES ('share','all')")
    const o={...show,cost:'hide',mt:'anon'}
    const data=project([9,5,4],{size:()=>3,loot:true,share:o}).share
    const created=await request('/api/share/create',{o,data})
    const made=await created.json()
    assert.equal(created.status,200,JSON.stringify(made))
    assert.match(made.id,/^[a-zA-Z0-9]{10}$/)
    const url='/r/'+made.id
    const res=await request(url)
    assert.equal(res.status,200)
    const page=await res.text()
    assert.ok(page.includes(viewer.slice(6)))
    assert.ok(page.includes('recap2026.'))
    assert.doesNotMatch(page,/4098765432|4376543210|private-|동료닉|개인닉/)
    assert.equal(await (await request(viewer.slice(6))).text(),built[viewer])
    await Promise.all(tasks)
    const results=await (await request('/api/share/list',{})).json()
    assert.equal(results.links[0].o.cost,'hide')
    assert.equal(results.links[0].views,1)
    assert.equal(results.links[0].y,data.Y)
    // 12.16: 결산을 다시 열면 같은 주소의 데이터가 새 집계로 바뀜 (옵션·주소 그대로, 같으면 안 씀, 다른 해·남의 기기는 안 됨)
    const data2=project([9,5,4,3],{size:()=>3,loot:true,share:o}).share
    const up=await request('/api/share/update',{id:made.id,data:data2})
    assert.equal(up.status,200,await up.clone().text())
    assert.equal((await (await request('/api/share/update',{id:made.id,data:data2})).json()).same,true)
    assert.equal((await request('/api/share/update',{id:made.id,data:{...data2,Y:data2.Y+1}})).status,400)
    const other=await service.fetch(new Request(origin+'/api/share/update',{method:'POST',headers:{Origin:origin,'x-mepuri':'1','content-type':'application/json','CF-Connecting-IP':'127.0.0.2'},body:JSON.stringify({dk:'other0'.repeat(6),id:made.id,data:data2})}),state,{waitUntil:p=>tasks.push(p)})
    assert.equal(other.status,404)
    const row=await DB.prepare('SELECT data FROM share_links WHERE id = ?1').bind(made.id).first()
    assert.equal(JSON.parse(row.data).nK,data2.nK)
    assert.equal((await request('/api/share/delete',{id:made.id})).status,200)
    assert.equal((await request(url)).status,404)
  }finally{
    hook.deregister()
    DB.sqlite.close()
  }
})

