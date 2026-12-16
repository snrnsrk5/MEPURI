// WebCodecs writes deterministic frames regardless of the device's playback
// speed. The real-time fallback also works on browsers without an AAC encoder.
export async function encodeMovie(node,movie,music,ctx,library,signal,report){
  const {width,height}=node,fps=12
  // Aim under 8 MiB for a typical share clip without penalizing the full film.
  const bitrate=movie.brief?Math.round(Math.min(3700000,58e6/movie.duration-160000)):width>=1080?5200000:3000000
  const vc={codec:width>=1080?'avc1.420028':'avc1.42001f',width,height,bitrate,framerate:fps,avc:{format:'avc'}}
  const ac=music&&{codec:'mp4a.40.2',sampleRate:music.sampleRate,numberOfChannels:2,bitrate:160000}
  const count=Math.ceil(movie.duration*fps)
  const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
  const check=()=>signal.throwIfAborted()

  async function offline(){
    const {ArrayBufferTarget,Muxer}=await import(library)
    check()
    const target=new ArrayBufferTarget()
    const mux=new Muxer({target,video:{codec:'avc',width,height,frameRate:fps},
      ...(ac?{audio:{codec:'aac',numberOfChannels:2,sampleRate:ac.sampleRate}}:{}),
      fastStart:'in-memory',firstTimestampBehavior:'offset'})
    let fault=null,vid,aud
    const error=e=>{fault=e}
    const valid=()=>{check();if(fault)throw fault}
    const output=f=>(chunk,meta)=>{try{f.call(mux,chunk,meta)}catch(e){error(e)}}
    try{
      vid=new VideoEncoder({output:output(mux.addVideoChunk),error})
      vid.configure(vc)
      if(ac){
        aud=new AudioEncoder({output:output(mux.addAudioChunk),error})
        aud.configure(ac)
        const l=music.getChannelData(0),r=music.getChannelData(1)
        for(let i=0;i<l.length;i+=1024){
          valid()
          const samples=new Float32Array(2048)
          samples.set(l.subarray(i,i+1024));samples.set(r.subarray(i,i+1024),1024)
          const a=new AudioData({format:'f32-planar',numberOfChannels:2,numberOfFrames:1024,
            sampleRate:ac.sampleRate,timestamp:Math.round(i*1e6/ac.sampleRate),data:samples})
          try{aud.encode(a)}finally{a.close()}
          while(!fault&&aud.encodeQueueSize>28){valid();await delay(5)}
        }
        await aud.flush();valid()
      }
      for(let i=0;i<count;i++){
        valid()
        await movie.drawAt(i/fps)
        const f=new VideoFrame(node,{timestamp:Math.round(i*1e6/fps),duration:Math.round(1e6/fps)})
        try{vid.encode(f,{keyFrame:i%(2*fps)===0})}finally{f.close()}
        while(!fault&&vid.encodeQueueSize>5){valid();await delay(5)}
        if(i%5===0){report(i/count);await delay(1)}
      }
      await vid.flush();valid()
      mux.finalize()
      if(target.buffer.byteLength<10000)throw Error('encode')
      return new Blob([target.buffer],{type:'video/mp4'})
    }finally{
      for(const encoder of [vid,aud])if(encoder&&encoder.state!=='closed')encoder.close()
    }
  }

  async function live(){
    const types=['video/mp4;codecs=avc1.42001f,mp4a.40.2','video/mp4','video/webm;codecs=vp9,opus','video/webm']
    const mimeType=types.find(m=>window.MediaRecorder&&MediaRecorder.isTypeSupported(m))
    if(!mimeType||!node.captureStream||music&&(!ctx||ctx.state!=='running'))throw Error('unsupported')
    await movie.drawAt(0)
    const video=node.captureStream(fps)
    let source,bus,recorder
    const pieces=[]
    try{
      if(music){
        source=ctx.createBufferSource()
        source.buffer=music
        bus=ctx.createMediaStreamDestination()
        source.connect(bus)
      }
      const stream=new MediaStream([...video.getVideoTracks(),...(bus?.stream.getAudioTracks()||[])])
      recorder=new MediaRecorder(stream,{mimeType,videoBitsPerSecond:bitrate,audioBitsPerSecond:160000})
      let failed=false
      const stop=new Promise(resolve=>{
        recorder.ondataavailable=e=>{if(e.data.size)pieces.push(e.data)}
        recorder.onstop=resolve
        recorder.onerror=()=>{failed=true;resolve()}
      })
      const clock=()=>music?ctx.currentTime:performance.now()/1000
      report(0,true)
      recorder.start()
      const start=clock()
      source?.start()
      let last=-1
      for(;;){
        check()
        if(document.hidden||music&&ctx.state!=='running')throw Error('hidden')
        if(failed)throw Error('encode')
        const elapsed=clock()-start
        if(elapsed>=movie.duration)break
        const i=Math.floor(elapsed*fps)
        if(i!==last){await movie.drawAt(elapsed);last=i;report(elapsed/movie.duration,true)}
        await delay(9)
      }
      recorder.stop()
      await stop
      check()
      if(!pieces.length||failed)throw Error('encode')
      return new Blob(pieces,{type:recorder.mimeType.split(';')[0]})
    }finally{
      if(recorder?.state==='recording')recorder.stop()
      if(source){try{source.stop()}catch{}source.disconnect()}
      for(const track of [...video.getTracks(),...(bus?.stream.getTracks()||[])])track.stop()
    }
  }

  let canEncode=false
  if(window.VideoEncoder&&window.VideoFrame&&(!ac||window.AudioEncoder&&window.AudioData)){
    try{
      canEncode=(await VideoEncoder.isConfigSupported(vc)).supported&&(!ac||(await AudioEncoder.isConfigSupported(ac)).supported)
    }catch{check()}
  }
  if(canEncode)return offline()
  return live()
}
