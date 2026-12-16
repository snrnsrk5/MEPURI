// The original four records. Count in the audible pulse, not in milliseconds.
// Lo-fi's eighth-note pickup and the orchestral hit are in the site's cue map.
const measures={
  xopen:8,xfirst:10,xkill:12,xdays:12,xquiz:18,xtop5:12,xbusy:12,
  xmoney:8,xbuy:8,xeff:8,xbest:8,xstreak:8,xups:10,
  xdex:8,xloot:11,xrace:22,xchar:12,xmate:12,xtype:12,xtier:22,xsum:10
}
export function paperScore(cards,map,songs,{brief=false,still=false,raceStep}={}){
  const last=cards.at(-1)
  const selected=still?[last]:brief?highlights(cards):cards
  const cuts=[],tracks=[]
  let t=0
  for(const c of selected){
    const id=c.k
    const title=id==='cover'
    const part=title?'':map[id]
    const [key,section]=part.split('.')
    const song=songs[key],passage=song?.parts[section]
    if(!title&&!(passage&&measures[id]))throw Error('Missing music for '+id)
    const beat=song?60/song.bpm:60/songs.FK.bpm
    let beats=measures[id]
    if(id==='xrace'&&raceStep){
      const n=c.r6.ms.length
      const win=Math.ceil(1.5+(n-1)*raceStep(n))
      beats=Math.ceil((win+3.5+2.6/beat)/2)*2
    }
    if(brief){
      if(id==='xsum')beats=8
      if(id==='xtier')beats=18
      if(id==='xloot')beats=8
      if(id==='xopen')beats=6
      if(id==='xkill')beats=10
    }
    const length=title?1.78:beat*beats
    let first=0,hit=0
    if(!title){
      let track=tracks.at(-1)
      if(track?.part!==part){
        const intro=section==='end'?.5:0
        track={part,key,time:t-intro,src:passage.start,ls:passage.loopStart,le:passage.loopEnd,
          gain:song.vol*(passage.gain||1),end:0}
        tracks.push(track)
      }
      track.end=t+length
      const offset=track.time+song.beat0-track.src
      first=offset+Math.ceil((t+.160-offset)/beat-.001)*beat
      if(passage.hit)hit=track.time+passage.hit-track.src
    }
    cuts.push({id,c,time:t,beat,length,first,hit,part,
      reveal:id==='xquiz'?first+beat*10:id==='xloot'?first+beat*(brief?3:5):0})
    t+=length
  }
  return {cuts,tracks,duration:t,brief}
}
function highlights(cards){
  const ids=new Set(['cover','xopen','xkill','xtier','xsum'])
  // Keep one meaningful middle scene, even when income or loot is absent.
  const pick=['xloot','xups','xmoney','xbusy','xdays'].find(k=>cards.some(c=>c.k===k))
  if(pick)ids.add(pick)
  return cards.filter(c=>ids.has(c.k))
}

