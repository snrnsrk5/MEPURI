// Compiled inside paperRuntime. Each render has its own private instance of
// the stage functions so it cannot pause, advance or unmask the live viewer.
function renderClock(V,root,options){
  const card=root.querySelector('.rc')
  const page=card.querySelector('.rc-page')
  const canvas=card.querySelector('canvas.r2-fx')
  const cards=rc6Cards(V,{mode:'view',hint:false},'b2')
  const story=paperScore(cards,RC2_BGM.map,RC2_BGM.songs,{...options,raceStep:r6RaceStep})
  const v={pm:'light',p:rc2Pal('start','light'),parts:[],fl:[],H:640,sc:2,t0:0,bl:560,fx:canvas,f:canvas.getContext('2d')}
  RC={V,app:false,ov:root,card,page,cards,v2:v,v4:1,v6:'b',v6s:'b2',v6x:true,stk60:false}
  const events=[]
  const now=()=>performance.now()/1000
  let active,prev=0,marks=[]
  Object.assign(rc2A,{
    live:()=>true,barOff:()=>0,
    hitIn:()=>active?.hit>now()?{ms:(active.hit-now())*1000,beat:active.beat*1000}:null,
    smp:(_,e)=>events.push({time:now()+.012+(e.w||0),...e}),
    soft:on=>events.push({time:now(),soft:on}),
    sfx:(name,a)=>{
      if(name==='qtick'&&marks[a]){
        marks[a].setAttribute('fill','#f6d6ae')
        marks[a].setAttribute('opacity','1')
      }
      if(name==='brk')events.push({time:now(),brake:a})
      else r6Snd(name,a)
    },ticks:r6Ticks,pops:r6Pops,grass:r6Grass
  })
  // The on-page sample player decodes the pack. Export records its exact
  // offsets, gains, pitches and pans for a single offline audio pass.
  R6SB=true
  const begin=cut=>{
    const c=cut.c
    r4Stop()
    if(RC.v6soft)r6Soft(false)
    const old=page.querySelector('.rc-body:not(.out)')
    if(old){
      page.querySelectorAll('.r6-ghost').forEach(e=>e.remove())
      old.classList.add('out','r6-ghost')
      setTimeout(()=>old.remove(),720)
      r6Snd('swish')
    }
    active=cut
    RC.i=cards.indexOf(c);RC.q={a:-1};RC.rev=false;RC.el=0
    v.bl=cut.beat*1000;v.t0=cut.first*1000
    card.dataset.k=c.k
    const b=document.createElement('div')
    b.className='rc-body';b.dataset.k=c.k;b.innerHTML=c.html
    page.appendChild(b)
    const sheet=b.querySelector('.r6')
    marks=[]
    if(c.k==='xquiz'){
      // A file has no tap target. Each audible tick fills one pencil circle
      // until the very same hand-drawn answer appears as in the site quiz.
      const row=sheet.querySelector('.r6-hint')
      const count=Math.max(1,Math.round((cut.reveal-cut.first)/cut.beat)-3)
      const width=count*23
      const strokes=Array.from({length:count},(_,i)=>
        '<path transform="translate('+(12+i*23)+' '+[11,12,10][i%3]+') rotate('+(i*67)+')" opacity=".52" fill="none" d="M1-7C-9-8-11 6-1 7C8 9 10-6 1-7L-2-7"/>')
      row.innerHTML='<svg width="'+width+'" height="24" viewBox="0 0 '+width+' 24" stroke="#fff1d8" stroke-width="1.65" stroke-linecap="round">'+strokes.join('')+'</svg>'
      marks=row.querySelectorAll('path')
    }
    if(!old)r6Frame(sheet,true)
    if(!old&&c.k==='cover'){
      r6P('paperT',{v:.75,w:.03})
      for(let i=0;i<4;i++)r6P('popT',{i,v:.69,r:1+.035*i,w:.27+i*.091,p:i%2?.11:-.11})
      r6P('tape',{w:.79,v:.71})
    }
    R4S[c.k](b,c)
    sheet.classList.add('r4-in')
  }
  const step=time=>{
    if(!active)return
    const {c,reveal}=active
    RC.el=(time-active.time)*1000
    if(c.k==='xloot'&&!RC.rev){
      const seal=page.querySelector('.rc-body:not(.out) .r6-env b')
      const beats=Math.ceil((reveal-time)/active.beat)
      const s=beats>0&&beats<=3?String(beats):'?'
      if(seal&&seal.textContent!==s)seal.textContent=s
    }
    if(reveal&&!RC.rev&&time>=reveal-.43*active.beat){
      RC.rev=true
      page.querySelector('.rc-body:not(.out)')?.classList.add('rev')
      R4R[c.k](c)
    }
    if(v.parts.length||v.fl.length||v.fxd)rc2Fx(time*1000,Math.max(0,time-prev))
    prev=time
  }
  const preload=async()=>{
    const p=V.priciest
    if(p&&ITEM_ICONS[p.n]){
      const t=rcTier(p.price)
      await r6Stk(p.n,R6_STKG[t]?t:'')
    }
    // Character API images can include a 180×180 transparent border. Use
    // the same trimmed art on the starting line, the podium and the summary.
    const art=V.cs.map(r6CoverArt)
    await Promise.all(art.filter(u=>u&&!rcOkLook(u)).map(u=>r6Trim(u)))
    if(R6_TRIM.size){
      const cs=V.cs.map((c,i)=>art[i]?{...c,img:R6_TRIM.get(art[i])||art[i],lkc:'',idl:null}:c)
      const updated=rc6Cards({...V,cs},{mode:'view',hint:false},'b2')
      for(const [i,c] of cards.entries())c.html=updated[i].html
      await Promise.all(R6_TRIMP.values())
    }
  }
  return {story,begin,step,preload,events,close(){r4Stop();RC=null}}
}
