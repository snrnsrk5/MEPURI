// The renderer is scoped to a detached copy of the paper player. The input
// consists solely of a filtered recap snapshot (never the surrounding page).
function timeline(){
  let t=0,key=0,seed=31086
  const frames=new Map(),timers=new Map()
  const random=()=>{seed=Math.imul(seed,1664525)+1013904223>>>0;return seed/4294967296}
  return {
    Math:Object.assign(Object.create(Math),{random}),
    performance:{now:()=>t},
    requestAnimationFrame:fn=>{frames.set(++key,fn);return key},
    cancelAnimationFrame:id=>frames.delete(id),
    setTimeout:(fn,ms)=>{timers.set(++key,{fn,at:t+ms});return key},
    clearTimeout:id=>timers.delete(id),
    advance(time){
      t=time*1000
      const tasks=[...frames.values()]
      frames.clear()
      for(const [id,obj] of timers)if(t>=obj.at){timers.delete(id);obj.fn()}
      for(const fn of tasks)fn(t)
    }
  }
}

const fileCSS=':host{display:block}'+
  '#rc-ov,#rc-ov .rc-stage,#rc-ov .rc,#rc-ov .rc-top,#rc-ov .rc-foot{animation:none!important;opacity:1!important}'+
  '#rc-ov .r6c-cover .r6-yr span{animation:paperSet .4166667s steps(5,end) both;animation-delay:calc(.08s + var(--j)*.091s);transform-origin:50% 75%}'+
  '@keyframes paperSet{0%{transform:none}40%{transform:translateY(-10px) rotate(-4deg) scale(1.06)}60%{transform:translateY(3px) scale(1.04,.92)}80%{transform:translateY(-1px) scale(.99,1.02)}100%{transform:none}}'+
  '#rc-ov{position:relative!important;inset:auto!important;margin:0!important;width:360px!important;height:640px!important;overflow:hidden;visibility:visible;background:transparent!important;backdrop-filter:none!important;color-scheme:light;font:600 14px/1.4 RCPaper,"Noto Sans KR",sans-serif}'+
  '#rc-ov,#rc-ov *{box-sizing:border-box}#rc-ov .rc{box-shadow:none!important;width:360px!important;height:640px!important;border-radius:0!important;margin:0;zoom:1!important}'+
  '#rc-ov .rc-top,#rc-ov .rc-foot{background:none!important}#rc-ov .rc-top{height:40px;display:flex;justify-content:space-between}#rc-ov .rc-top small{opacity:.89;font:700 10px MepuriNum,sans-serif;letter-spacing:.055em}'+
  '#rc-ov .r6-go,#rc-ov .rc-endb,#rc-ov .rc-asof,#rc-ov .r6-press-hint,#rc-ov .r6-mys small{display:none!important}'+
  '#rc-ov .rc-foot{padding-bottom:17px}#rc-ov .r6c-cover .r6-in{justify-content:center}#rc-ov .r6c-xsum .r6-in{justify-content:center}'+
  '#rc-ov .r6-ck,#rc-ov .r6-in,#rc-ov .r6-shd b,#rc-ov .r6-q,#rc-ov .r6 .r6-say{font-synthesis:weight}'+
  '#rc-ov .r6 img.ava{object-fit:contain}#rc-ov .r6 .num{font-family:MepuriNum,RCPaper,"Noto Sans KR",sans-serif}'

const mimeBase64=blob=>new Promise((resolve,reject)=>{
  const r=new FileReader()
  r.onerror=()=>reject(r.error)
  r.onload=()=>resolve(r.result)
  r.readAsDataURL(blob)
})
const xml=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
function archiveAssets(options){
  const memory=new Map()
  return url=>{
    if(!url)return Promise.resolve('')
    if(/^data:image\/(png|webp|gif|jpeg);base64,/i.test(url))return Promise.resolve(url)
    if(!memory.has(url))memory.set(url,(async()=>{
      // Only packaged fonts and existing app pictures. An outside character
      // URL is never sent to an image service or a proxy during file export.
      if(!/^\/(?:assets|r\/a)\/[A-Za-z0-9./_-]+$/.test(url))return ''
      if(options.files?.[url])return options.files[url]
      const r=await fetch(url,{signal:options.signal,credentials:'same-origin'})
      if(!r.ok)throw Error('asset '+r.status+' '+url)
      return mimeBase64(await r.blob())
    })())
    return memory.get(url)
  }
}

// Keep the animated values of the actual CSS and Web Animations keyframes.
// A stopped animation gets an explicit time, never a start time tied to how
// long decoding that particular image took on the user's hardware.
function animationFrames(root){
  const active=new Map()
  const seek=time=>{
    const animations=root.getAnimations({subtree:true})
    for(const a of animations){
      if(!active.has(a)){
        const effect=a.effect
        if(!effect?.target)continue
        const props=new Set()
        for(const k of effect.getKeyframes())for(const p of Object.keys(k)){
          if(!['easing','offset','computedOffset','composite'].includes(p))props.add(p)
        }
        active.set(a,{start:time,props,el:effect.target,pseudo:effect.pseudoElement||''})
        a.pause()
      }
      a.currentTime=Math.max(0,(time-active.get(a).start)*1000)
    }
    for(const [a,item] of active)if(!item.el.isConnected||a.playState==='idle')active.delete(a)
  }
  const bake=(live,clone)=>{
    let pseudo=''
    const styles=new Map()
    for(const [a,{el,props,pseudo:p}] of active){
      const i=live.indexOf(el)
      if(i<0||!clone[i]||a.effect.getComputedTiming().progress===null)continue
      const key=i+p
      if(!styles.has(key))styles.set(key,getComputedStyle(el,p||null))
      const actual=styles.get(key)
      const target=clone[i]
      if(p)target.setAttribute('data-still',String(i))
      for(const prop of props){
        const name=prop.startsWith('--')?prop:prop.replace(/[A-Z]/g,l=>'-'+l.toLowerCase())
        const value=actual.getPropertyValue(name)
        if(!value)continue
        if(p)pseudo+='#rc-ov [data-still="'+i+'"]'+p+'{'+name+':'+value+'!important}'
        else target.style.setProperty(name,value,'important')
      }
    }
    return pseudo
  }
  return {seek,bake}
}

function sceneNode(V){
  const host=document.createElement('div')
  host.style.cssText='position:fixed;left:-4096px;top:0;width:360px;height:640px;pointer-events:none;contain:strict;overflow:hidden'
  host.inert=true;host.setAttribute('aria-hidden','true')
  const shadow=host.attachShadow({mode:'closed'})
  const sheet=document.createElement('style')
  sheet.textContent=paperCSS+'\n'+fileCSS
  const el=document.createElement('div')
  el.id='rc-ov';el.className='ph v2 v3 v4 v6 v6b v6b2 v6x'
  el.innerHTML='<div class="rc-stage"><div class="rc v2 pm-light v3 v4 v6 v6b v6b2 v6x">'+
    '<div class="rc-top"><span>'+Number(V.Y)+' 메푸리 결산</span><small></small></div>'+
    '<div class="rc-page"></div><div class="rc-foot"><b>MEPURI</b><span>mepuri.bosslog.workers.dev</span></div>'+
    '<canvas class="r2-fx" width="720" height="1280"></canvas></div></div>'
  shadow.append(sheet,el)
  document.body.appendChild(host)
  return {host,el,shadow,sheet}
}

export async function renderPaper(V,options={}){
  const check=()=>options.signal?.throwIfAborted()
  check()
  const {host,el,sheet}=sceneNode(V)
  const assets=archiveAssets(options)
  const tape=timeline(),animation=animationFrames(el)
  let stage
  try{
    stage=paperRuntime(tape)(V,el,options)
    const {story,events}=stage
    const context=options.canvas?.getContext('2d',{alpha:false})
    const sheetText=sheet.textContent
    const fontURLs=[...new Set([...sheetText.matchAll(/url\(["']?(\/assets\/recap\/[^"')]+\.woff2)/g)].map(m=>m[1]))]
    const fonts=new Map()
    await Promise.all([stage.preload(),...fontURLs.map(async key=>fonts.set(key,await assets(key)))])
    check()
    let css=sheetText
    for(const [key,data] of fonts)css=css.replaceAll(key,data)
    // Never re-run an animation inside the exported SVG. All assets, including
    // fonts and sprite cutouts, are local data URLs by this point.
    const allCSS=xml(css+'\n#rc-ov *,#rc-ov *::before,#rc-ov *::after{animation:none!important;transition:none!important}')
    const serializer=new XMLSerializer()
    const fx=el.querySelector('canvas.r2-fx')
    let cursor=0,current=null,now=0,lastImage='',lastSVG=''
    const attach=async cut=>{
      stage.begin(cut)
      current=cut
      const label=el.querySelector('.rc-top small'),startIndex=story.cuts[0].id==='cover'?0:1
      label.textContent=cut.id==='cover'||cut.id==='xsum'?'':String(cursor+startIndex).padStart(2,'0')+' / '+String(story.cuts.length-1+startIndex).padStart(2,'0')
      const imgs=[...el.querySelectorAll('.rc-body:not(.out) img')]
      await Promise.all(imgs.map(async im=>{
        const u=im.getAttribute('src')
        if(!u)return
        const resolved=await assets(u)
        if(resolved)im.src=resolved
        else im.removeAttribute('src')
        if(resolved)try{await im.decode()}catch{}
      }))
      check()
      await document.fonts.ready
      animation.seek(now)
    }
    const advance=async t=>{
      check()
      if(t+.001<now)throw Error('Cannot replay a previous frame in-place')
      if(!current)await attach(story.cuts[0])
      while(now<t-.00001){
        const next=story.cuts[cursor+1]
        const at=Math.min(now+1/60,t,next?.time??Infinity)
        now=at;tape.advance(now)
        if(next&&now>=next.time-.00001){cursor++;await attach(next)}
        stage.step(now)
        if(context)animation.seek(now)
      }
    }
    const draw=async()=>{
      const {width,height}=options.canvas
      const copy=el.cloneNode(true)
      const live=[el,...el.querySelectorAll('*')],cloned=[copy,...copy.querySelectorAll('*')]
      const extra=animation.bake(live,cloned)
      for(const im of copy.querySelectorAll('img')){
        im.removeAttribute('data-src')
        im.removeAttribute('data-fr')
        im.removeAttribute('loading')
        const val=await assets(im.getAttribute('src'))
        if(val)im.src=val
        else im.removeAttribute('src')
      }
      for(const c of copy.querySelectorAll('canvas'))c.remove()
      const body=serializer.serializeToString(copy)
      const key=extra+body
      if(lastSVG!==key){
        const svg='<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="'+height+'" viewBox="0 0 360 640">'+
          '<foreignObject width="360" height="640"><div xmlns="http://www.w3.org/1999/xhtml"><style>'+allCSS+xml(extra)+'</style>'+body+'</div></foreignObject></svg>'
        const pic=new Image()
        pic.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg)
        await pic.decode()
        check()
        lastSVG=key;lastImage=pic
      }
      context.fillStyle='#94683f';context.fillRect(0,0,width,height)
      context.drawImage(lastImage,0,0,width,height)
      context.drawImage(fx,0,0,width,height)
    }
    return {...story,events,advance,async drawAt(t){await advance(t);await draw()},
      close(){stage.close();host.remove();lastImage=lastSVG=''}}
  }catch(error){stage?.close();host.remove();throw error}
}
