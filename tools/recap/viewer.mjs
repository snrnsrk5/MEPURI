// The legacy snapshot reader handles characters, images and user strings.
// The new fields are numeric series and indexes only, never supplied markup.
export function readPaper(raw,readBase,bosses,difficulties){
  if(raw?.film!==7)return null
  const V=readBase(raw)
  if(!V||V.nK<1||!V.span?.length)return null
  const x=raw.x3||{}
  const positive=(n,max=1e7)=>Number.isSafeInteger(n)&&n>0&&n<=max?n:0
  const idx=n=>Number.isInteger(n)&&n>=0&&n<V.cs.length?n:-1
  const boss=z=>z&&typeof z.id==='string'&&Object.hasOwn(bosses,z.id)
  const date=s=>{
    if(typeof s!=='string'||!/^\d{4}\.\d\d\.\d\d$/.test(s))return false
    const iso=s.replaceAll('.','-'),ms=Date.parse(iso)
    return Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===iso
  }
  const diff=s=>typeof s==='string'&&Object.hasOwn(difficulties,s)
  const rows=(r,n)=>Array.isArray(r)?r.slice(0,n):[]
  const names=(r,n)=>rows(r,n).filter(z=>boss(z)&&diff(z.diff)&&positive(z.n))
    .map(({id,diff,n})=>({id,diff,n}))
  const upgrades=r=>rows(r,3).filter(u=>boss(u)&&diff(u.from)&&diff(u.to)&&date(u.d))
    .map(u=>({id:u.id,ci:idx(u.ci),d:u.d,from:u.from,to:u.to,fp:positive(u.fp,6),tp:positive(u.tp,6),g:raw.hideCost?0:positive(u.g,1e15)}))
  const months=rows(x.race?.ms,14)
  const ms=months.every((s,i)=>typeof s==='string'&&/^\d{4}\.(0[1-9]|1[012])$/.test(s)&&(!i||s>months[i-1]))?months:[]
  const race=rows(x.race?.rows,4).filter(r=>idx(r?.ci)>=0&&Array.isArray(r.v)&&r.v.length===ms.length)
    .map(r=>({ci:r.ci,v:r.v.map(v=>positive(v,1e15))}))
    .filter(r=>r.v.at(-1)>0&&r.v.every((v,i,a)=>!i||v>=a[i-1]))
  const first=x.y1
  V.film=7
  V.hideCost=!!raw.hideCost
  V.x3={
    bw:!V.hideCost&&positive(x.bw?.kw)?{kw:x.bw.kw}:null,
    days:positive(x.days,400),top5:names(x.top5,5),mb:V.mt.length?names(x.mb,1):[],
    y1:boss(first)&&date(first.d)&&diff(first.diff)?{id:first.id,diff:first.diff,d:first.d,ci:idx(first.ci)}:null,
    ups:upgrades(x.ups),ups2:upgrades(x.ups2),race:V.hideCost?null:{ms,rows:race}
  }
  if(V.hideCost){
    V.tot=V.cTot=V.crys=V.loot=0;V.series=V.buy=V.eff=[];V.best={};V.priciest=null
    V.chars=V.chars.map(({ci})=>({ci}))
  }
  return V
}
