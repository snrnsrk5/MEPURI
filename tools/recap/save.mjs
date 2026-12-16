import {renderPaper} from './frame.mjs'
import {encodeMovie} from './encode.mjs'
import {mixPaper} from './audio.mjs'

// Capture cues without rasterizing. Resolve them in an offline audio graph so
// slow image decoding cannot shift musical accents during video encoding.
export async function paperSound(V,options={}){
  const plan=await renderPaper(V,{...options,canvas:null})
  try{await plan.advance(plan.duration)}
  finally{plan.close()}
  try{return await mixPaper(plan,resources,options)}
  catch(e){options.signal?.throwIfAborted();throw Error('sound',{cause:e})}
}

export async function exportPaper(V,options={}){
  const {brief=false,still=false,sound=true,progress=()=>{},signal=new AbortController().signal}=options
  const canvas=options.canvas||document.createElement('canvas')
  if(!options.canvas){canvas.width=still?1080:720;canvas.height=still?1920:1280}
  let film,ctx
  signal.throwIfAborted()
  try{
    let music=null
    if(!still&&sound){
      // A MediaRecorder fallback needs a running context opened by the click.
      try{ctx=new AudioContext();ctx.resume().catch(()=>{})}catch{}
      progress('음악과 효과음 맞추는 중',0)
      music=await paperSound(V,{...options,signal})
    }
    signal.throwIfAborted()
    progress('장면 준비 중',.03)
    film=await renderPaper(V,{...options,canvas,signal,brief,still})
    if(still){
      await film.drawAt(film.duration-.24)
      const png=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'))
      if(!png?.size)throw Error('png')
      return png
    }
    let last=-1
    return await encodeMovie(canvas,film,music,ctx,resources.mux,signal,(f,live)=>{
      const n=Math.floor(f*100)
      if(last===n)return
      last=n
      progress((live?'화면을 열어 두세요 · ':'영상 만드는 중 · ')+n+'%',.04+.96*f)
    })
  }finally{
    film?.close()
    if(ctx)ctx.close().catch(()=>{})
  }
}
