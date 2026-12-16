// Record the same sample cues that the interactive paper player performs.
// The filter and gain envelopes are independent. A pencil or tick can still be
// heard while the music is muffled, and overlapping accents cannot pump it up.
export function musicCurves({events,duration}){
  const frames=Math.ceil(duration*200),hz=frames/duration
  const volume=new Float32Array(frames+1).fill(.8)
  const cutoff=new Float32Array(frames+1).fill(20000)
  const accents=new Float32Array(frames+1).fill(1)
  const cues=events.slice().sort((a,b)=>a.time-b.time)
  const clamp=n=>Math.min(1,Math.max(0,n))
  for(const e of cues){
    const i0=Math.max(0,Math.round(e.time*hz))
    if(i0>=frames)continue
    if(e.soft!=null){
      const step=e.soft?.4:.06,vol=e.soft?.47:.8,f=e.soft?1500:20000
      const from=volume[i0],ff=cutoff[i0]
      for(let i=i0;i<=frames;i++){
        const x=clamp((i-i0)/hz/step)
        volume[i]=from+x*(vol-from)
        cutoff[i]=ff*(f/ff)**x
      }
    }
    if(e.brake){
      const d=Math.max(.15,Math.min(2,e.brake))
      for(let i=i0;i<=frames&&i<=i0+(d+.06)*hz;i++){
        const t=(i-i0)/hz
        volume[i]*=1-.7*clamp(t/Math.min(.16,d*.4))*clamp((d+.05-t)/.05)
        cutoff[i]*=(600/20000)**(clamp(t/(d*.8))*clamp((d+.04-t)/.04))
      }
    }
    if(e.k){
      const release=e.kr||.4,depth=1-10**(-e.k/20)
      for(let i=i0;i<=frames&&i<=i0+(.07+release*2)*hz;i++){
        const t=(i-i0)/hz
        const dip=clamp(t/.02)*Math.exp(-3*Math.max(0,t-.07)/release)
        accents[i]=Math.min(accents[i],1-depth*dip)
      }
    }
  }
  for(let i=0;i<=frames;i++)volume[i]*=accents[i]
  return {volume,cutoff}
}

export async function mixPaper(plan,resources,{signal,files}={}){
  const rate=44100,{tracks,events,duration}=plan
  const ctx=new OfflineAudioContext(2,Math.ceil(duration*rate),rate)
  const check=()=>signal?.throwIfAborted()
  const bus=(gain,to)=>{
    const g=ctx.createGain()
    g.gain.value=gain;g.connect(to)
    return g
  }
  const read=async url=>{
    check()
    const res=await fetch(files?.[url]||url,{signal})
    if(!res.ok)throw Error('sound')
    const data=await ctx.decodeAudioData(await res.arrayBuffer())
    check()
    return data
  }
  const limiter=ctx.createDynamicsCompressor()
  limiter.threshold.value=-16;limiter.knee.value=10;limiter.ratio.value=3.5
  limiter.attack.value=.005;limiter.release.value=.18
  limiter.connect(ctx.destination)
  const master=bus(.88,limiter)
  const filter=ctx.createBiquadFilter()
  filter.type='lowpass';filter.Q.value=.4;filter.connect(master)
  const music=bus(.8,filter),fx=bus(.9,master)
  const {volume,cutoff}=musicCurves(plan)
  music.gain.setValueCurveAtTime(volume,0,duration)
  filter.frequency.setValueCurveAtTime(cutoff,0,duration)
  // The beginning of each passage stays on its original downbeat. Keep a
  // little of the previous bar underneath, including the pickup to the coda.
  const cross=t=>!t?0:t.part==='D.end'?1.35:t.part==='N3.tier'?.15:t.part==='LF.loot'?.16:.42
  for(const key of new Set(tracks.map(t=>t.key))){
    const buffer=await read(resources.tracks[key].src)
    for(const [i,cut] of tracks.entries()){
      if(cut.key!==key)continue
      const src=ctx.createBufferSource()
      src.buffer=buffer;src.loop=true;src.loopStart=cut.ls;src.loopEnd=cut.le
      const next=tracks[i+1]
      const level=bus(0,music),f=level.gain
      src.connect(level)
      const fadeIn=i?cross(cut):.022
      const fadeOut=next?cross(next):Math.min(2.35,(duration-cut.time)/3)
      const end=next?next.time+fadeOut:duration
      const up=new Float32Array(48),down=new Float32Array(48)
      for(let n=0;n<up.length;n++){
        const angle=Math.PI*.5*n/(up.length-1)
        up[n]=cut.gain*Math.sin(angle)
        down[n]=cut.gain*Math.cos(angle)
      }
      f.setValueCurveAtTime(up,cut.time,fadeIn)
      f.setValueCurveAtTime(down,end-fadeOut,fadeOut)
      src.start(cut.time,cut.src);src.stop(end)
    }
  }
  const pack=await read(resources.effects.file)
  for(const e of events){
    if(!e.d||e.time>=duration||e.o>=pack.duration)continue
    const sample=ctx.createBufferSource()
    sample.buffer=pack;sample.playbackRate.value=e.r||1
    let out=fx
    if(e.p&&ctx.createStereoPanner){
      out=ctx.createStereoPanner();out.pan.value=e.p;out.connect(fx)
    }
    const g=bus(0,out),v=e.v??1
    const next=!e.fx&&plan.cuts.find(c=>c.time>e.time+.001)
    const end=Math.min(e.time+e.d/(e.r||1),next?next.time+.04:duration,duration)
    const ramp=Math.min(.009,(end-e.time)*.3)
    g.gain.setValueAtTime(0,e.time)
    g.gain.linearRampToValueAtTime(v,e.time+Math.min(.001,ramp))
    g.gain.setValueAtTime(v,end-ramp)
    g.gain.linearRampToValueAtTime(0,end)
    sample.connect(g);sample.start(e.time,Math.max(0,e.o));sample.stop(end)
  }
  const result=await ctx.startRendering()
  check()
  // Leave headroom for the AAC encoder, even on the loudest bell or stamp.
  const left=result.getChannelData(0),right=result.getChannelData(1)
  const limit=x=>Math.abs(x)<=.73?x:Math.sign(x)*(.73+.145*Math.tanh((Math.abs(x)-.73)/.145))
  for(let i=0;i<left.length;i++){left[i]=limit(left[i]);right[i]=limit(right[i])}
  return result
}
