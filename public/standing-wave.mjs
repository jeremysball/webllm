// A shared optical surface for the model selector and the writing edge.
// All coordinates are normalized. The host supplies time and event ages.
import {cpuTank} from './water-state.mjs'
const {sin,cos,exp,min,max,PI}=Math
const colors={
  original:['#718699','#ff4915'],
  undertow:['#064eff','#00ffd9'],
  eclipse:['#ff133a','#ff9000'],
  echo:['#852aff','#00ffa7'],
}
const rgbCache=new Map()
const rgb=c=>{
  let v=rgbCache.get(c)
  if(!v){ v=[1,3,5].map(i=>parseInt(c.slice(i,i+2),16)/255); rgbCache.set(c,v) }
  return v
}
const lightGradients=new WeakMap()
export function spectrum(name){
  return colors[name]||colors.original
}
function light(g,x,y,w,h,color,power){
  if(power<=0)return
  let byColor=lightGradients.get(g)
  if(!byColor){ byColor=new Map(); lightGradients.set(g,byColor) }
  let fill=byColor.get(color)
  if(!fill){
    fill=g.createRadialGradient(0,0,0,0,0,1)
    fill.addColorStop(0,color)
    fill.addColorStop(.32,color+'76')
    fill.addColorStop(1,color+'00')
    byColor.set(color,fill)
  }
  g.save()
  g.translate(x,y)
  g.scale(w,h)
  g.globalAlpha=min(power,1)
  g.fillStyle=fill
  g.fillRect(-1,-1,2,2)
  g.restore()
}
function spectrumLine(g,w,a,b,pearl){
  const ramp=g.createLinearGradient(0,0,w,0)
  const stops=pearl?
    [[0,a+'00'],[.13,a],[.29,'#eeffff'],[.39,a],[.55,b],
     [.685,'#ffffff'],[.73,b],[.86,b],[1,b+'00']]:
    [[0,a+'00'],[.18,a],[.44,a],[.64,b],[.86,b],[1,b+'00']]
  for(const [x,c] of stops)ramp.addColorStop(x,c)
  return ramp
}

// Cubic sections share endpoints and tangents. Their crossings make
// bright folds as the two faces of the sheet turn toward the eye.
function cut(w,h,p,lean,clock){
  const path=new Path2D()
  const f=sin(p*PI)
  const crest=.66+lean*.065+.034*sin(clock+p)
  const y=.59+.14*(p-.5)
  const left=.43-.21*f+.12*p+.045*cos(clock+3*p)
  const top=.15+.44*p+.062*sin(clock+4*p)-.028*lean
  const low=.85-.28*p+.047*sin(clock+p*2)
  path.moveTo(0,h*.57)
  path.bezierCurveTo(w*.14,h*.58,w*.19,h*left,w*.3,h*left)
  path.bezierCurveTo(w*.42,h*left,w*(.38+.14*p),h*low,w*.49,h*low)
  path.bezierCurveTo(w*(.6+.145*f),h*low,w*(crest-.24+.32*f),h*top,w*crest,h*top)
  path.bezierCurveTo(w*(crest+.16-.085*f),h*top,w*.78,h*y,w*.88,h*y)
  path.bezierCurveTo(w*.93,h*y,w*.94,h*.54,w,h*.54)
  return path
}
export function createStandingWave(){
  let pigment,tank,previous=0,lastX=.5,signature,plate,maskGradient,maskSize
  return (target,{finish,tilt,spin,bloom,intensity,drive,paper,energy,
    phase,ages,time,still=false})=>{
    const {width:w,height:h}=target.canvas
    const [a,b]=spectrum(finish)
    const amount=intensity*(drive&2?1.5:1)
    const clock=spin*1.4+(phase==='idle'?0:time*.71)
    const t=({original:.1,undertow:.75,eclipse:2.45,echo:4.3}[finish]||0)
    const lean=drive&1?.56:0
    const progress=performance.now()/1000
    const dt=still||!previous?0:min(.035,progress-previous)
    previous=progress
    tank??=cpuTank(document.createElement('canvas'),105,64,true)
    const x=.5+.29*tilt
    tank.draw({dt,impact:ages.length&&ages.at(-1)<.017?1:0,
      time:clock,point:[x,.55],motion:[still?0:x-lastX,0],
      red:rgb(a),blue:rgb(b),radius:.4,bend:1,shine:1,bloom})
    lastX=x
    // Reflections are invariant in material space. Keep the full-density
    // plate and refract the moving pigment below it independently.
    const key=[w,h,finish,drive,bloom,intensity,paper].join()
    if(signature!==key){
      signature=key
      plate??=document.createElement('canvas')
      plate.width=w
      plate.height=h
      const g=plate.getContext('2d')
      g.clearRect(0,0,w,h)
      g.save()
      g.globalCompositeOperation=paper?'multiply':'lighter'
      const caustic=(x,y,w,h,c,alpha)=>light(g,x,y,w,h,c,
        alpha*bloom*(paper?.36:1)*amount)
      caustic(.32*w,.52*h,w*.3,h*.51,a,.36)
      caustic(.67*w,.5*h,w*.27,h*.48,b,.23)
      const ramp=spectrumLine(g,w,a,b,false)
      const ice=spectrumLine(g,w,a,b,true)
      const paths=Array.from({length:33},(_,i)=>cut(w,h,i/32,lean,t))
      const stroke=(path,paint,width,opacity)=>{
        g.globalAlpha=min(1,opacity*amount)
        g.lineWidth=max(.6,width)
        g.strokeStyle=paint
        g.stroke(path)
      }
      for(let i=0;i<paths.length;i++){
        const d=i/32
        const edge=min(d,1-d)
        const path=paths[i]
        const gloss=exp(-(((d-.19)*18)**2))+.7*exp(-(((d-.81)*26)**2))
        stroke(path,ramp,h*.044,.033+.04*gloss)
        stroke(path,i%8? ramp:ice,h*.004,.095+.3*gloss+.27*exp(-edge*24))
      }
      for(const i of [0,32,6,26]){
        const path=paths[i]
        stroke(path,ramp,.035*h,.14*bloom)
        stroke(path,ice,.010*h,.32)
        stroke(path,ice,.003*h,.9)
        if(drive&4){
          g.save()
          g.translate(0,h*.041)
          stroke(path,ice,h*.004,.56)
          g.restore()
        }
      }
      const cx=(.66+lean*.065+.034*sin(t))*w
      const cy=(.15+.062*sin(t)-.028*lean)*h
      caustic(cx,cy,.058*w,.15*h,b,.72)
      caustic(cx,cy,.1*w,.008*h,'#ffffff',.93)
      caustic(cx,cy,.006*w,.04*h,'#ffffff',.87)
      g.restore()
    }
    const g=target
    g.clearRect(0,0,w,h)
    g.save()
    g.globalCompositeOperation=paper?'multiply':'lighter'
    const motion=.056*tilt+.019*sin(clock*2)+.033*energy
    g.translate(.5*w,.52*h)
    g.transform(.998-.036*Math.abs(tilt),motion*h/w,tilt*.06,1+motion,0,h*motion*.36)
    if(!pigment){
      pigment=document.createElement('canvas')
      pigment.width=tank.canvas.width
      pigment.height=tank.canvas.height
    }
    const dye=pigment.getContext('2d')
    const pw=pigment.width,ph=pigment.height
    dye.globalCompositeOperation='copy'
    dye.drawImage(tank.canvas,0,0)
    dye.globalCompositeOperation='destination-in'
    dye.save()
    dye.scale(pw,ph)
    const maskKey=pw+'x'+ph
    if(!maskGradient||maskSize!==maskKey){
      maskSize=maskKey
      maskGradient=dye.createRadialGradient(.5,.43,.08,.5,.43,.38)
      maskGradient.addColorStop(0,'#fff')
      maskGradient.addColorStop(1,'#fff0')
    }
    dye.fillStyle=maskGradient
    dye.fillRect(0,0,1,1)
    dye.restore()
    g.globalAlpha=paper?.11:.44*min(1,amount)
    g.drawImage(pigment,-w*.4,-h*.44,w*.8,h*1.04)
    g.globalAlpha=1
    g.drawImage(plate,-.5*w,-.52*h)
    for(const age of ages.slice(-4)){
      if(age>.8)continue
      const dx=.5-age*1.25
      light(g,w*dx,h*.05*sin(10*dx),w*.11,h*.16,dx<0?a:b,
        bloom*(1-age/.8)*.55)
    }
    g.restore()
  }
}

// The narrow caustic in the composer follows real transfer progress,
// keyboard motion and successive arrivals. Keep the text plane dark.
const taperGradients=new WeakMap()
function rampTaper(g,a,b,paper){
  let byKey=taperGradients.get(g)
  if(!byKey){ byKey=new Map(); taperGradients.set(g,byKey) }
  const key=a+'|'+b+'|'+paper
  let ramp=byKey.get(key)
  if(ramp) return ramp
  ramp=g.createLinearGradient(-170,0,-10,0)
  ramp.addColorStop(0,'#92a6b500')
  ramp.addColorStop(.38,paper?'#425462':'#dce9f0')
  ramp.addColorStop(.56,paper?'#66757b':'#91a7af')
  ramp.addColorStop(.72,a)
  ramp.addColorStop(.9,b)
  ramp.addColorStop(1,a)
  byKey.set(key,ramp)
  return ramp
}
let band,bandKey
export function paintCurrent(g,o){
  const {width:w,height:h}=g.canvas
  const {ember,drive,phase,ages,progress,tilt,bloom,
    intensity,spin,paper,still,time}=o
  const [a,b]=ember ? ['#ffb34b','#ff4714'] : ['#bdcbd1','#70808a']
  const active=phase!=='idle'
  const clock=still?0:spin+time
  const gain=(active?.97:.66)*intensity*(drive&2?1.45:1)
  const pos=phase==='loading'&&progress!==null?progress:
    phase==='processing'?.5+.39*sin(clock*4):.47+tilt*.27
  g.clearRect(0,0,w,h)
  g.save()
  g.globalCompositeOperation=paper?'source-over':'lighter'
  const glow=gain*bloom*(paper?.48:1)
  // Use the canvas height as the scale so the glass stays beside Send
  // even on a wide desktop. The arrow centre is 30px from the end.
  // One filled band, not a fan of hairlines: subpixel strokes moire and
  // shimmer as tilt moves, and 19 strokes cost more than one fill.
  const scale=h/60
  g.save()
  g.translate(w,0)
  g.scale(scale,scale)
  light(g,-42,41,42,19,b,glow*.35)
  light(g,-84,53,70,7,b,glow*.28)
  const rim=rampTaper(g,a,b,paper)
  const q=Math.round(tilt*16)
  if(bandKey!==q){
    bandKey=q
    const t=q/16
    band=new Path2D()
    band.moveTo(-170,53)
    band.bezierCurveTo(-115,53,-162,53,-110,53)
    band.bezierCurveTo(-86,64,-55,50+t*3,-33,33)
    band.bezierCurveTo(-55,47+t*3,-86,50,-110,53)
    band.bezierCurveTo(-162,53,-115,53,-170,53)
    band.closePath()
  }
  g.fillStyle=rim
  g.globalAlpha=min(1,gain*.22)
  g.fill(band)
  g.strokeStyle=rim
  g.globalAlpha=min(1,gain*.82)
  g.lineWidth=Math.max(1.25/scale,.001)
  g.stroke(band)
  light(g,-60,48,17,1.3,a,glow)
  g.restore()
  if(active||tilt){
    light(g,w*pos,h*.944,.061*w,h*.05,paper?a:'#ffffff',glow*.93)
  }
  for(const age of ages.slice(-5)){
    if(age>.82)continue
    const px=(w-h*.48)*(1-age/.82)
    light(g,px,h*.915,h*.48,h*.08,px>w*.5?b:a,(1-age/.82)*glow)
    light(g,px,h*.935,h*.19,h*.035,'#ffffff',1-age/.82)
  }
  g.restore()
}

// A six-second strip of observed output arrivals. Do not retain content.
export function arrivalTrace(){
  const bins=new Uint16Array(48)
  let previous
  function sample(now){
    const slot=Math.floor(now/125)
    if(previous!==undefined){
      const steps=Math.max(0,Math.min(bins.length,slot-previous))
      bins.copyWithin(0,steps)
      bins.fill(0,bins.length-steps)
    }
    previous=slot
    bins[bins.length-1]++
    return [...bins]
  }
  return {sample,clear(){previous=undefined;bins.fill(0)}}
}

export function paintTrace(g,bins,finish,paper){
  const [a,b]=spectrum(finish)
  const w=g.canvas.width,h=g.canvas.height
  g.clearRect(0,0,w,h)
  const ink=g.createLinearGradient(0,0,w,0)
  ink.addColorStop(0,a)
  ink.addColorStop(1,b)
  g.strokeStyle=paper?'#283747':ink
  g.lineCap='round'
  g.lineWidth=w/78
  g.beginPath()
  for(const [i,n] of bins.entries()){
    const x=w*(i+.5)/bins.length
    const y=n?Math.min(.45,.12+.085*n):.01
    g.moveTo(x,h*(.5-y));g.lineTo(x,h*(.5+y))
  }
  g.stroke()
}
