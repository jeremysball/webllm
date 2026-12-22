// The compact face works on a solid field. The host owns motion and time.
const {PI,cos,sin,sqrt,min,max,exp,abs}=Math
const tau=PI*2
export const phases=['idle','loading','processing','generating','complete']
function ramp(p,stops){
 for(const [t,color] of stops)p.addColorStop(t,color)
 return p
}
function spot(g,x,y,w,h,color,power){
 g.save();g.globalAlpha*=min(1,power)
 g.translate(x,y);g.scale(w,h)
 g.fillStyle=ramp(g.createRadialGradient(0,0,0,0,0,1),
  [[0,color],[.4,color+'62'],[1,color+'00']])
 g.fillRect(-1,-1,2,2);g.restore()
}
// Ridged pigment trapped in differently rotating shells of nacre.
function nacre(n,seed){
 const c=document.createElement('canvas')
 c.width=c.height=n
 const g=c.getContext('2d'),img=g.createImageData(n,n),d=img.data
 for(let j=0,p=0;j<n;j++)for(let i=0;i<n;i++,p+=4){
  const x=2*i/n-1,y=2*j/n-1,r=x*x+y*y
  if(r>1)continue
  let u=x,v=y
  for(let k=1;k<=6;k++){
   u+=sin((k*3)*v+seed+k*.71)*.23/k
   v+=sin(k*3*u-seed+k*.91)*.23/k
  }
  const z=cos(6*v+2*u+seed)+.45*sin(12*u+5*v)
  const vein=exp(-abs(z)*5)+.63*exp(-abs(z-.18)*21)+.29*exp(-abs(z+.2)*32)
  const mist=(1+sin(u*7+v*3))*.21
  const light=(vein+mist)*(.6+.4*sin(u*5-3*y+seed))+.07
  const shift=.5+.5*cos(seed+3*x-3*y+u*2)
  const grain=((i*79+j*29+i*j*3)%29)/29
  d[p]=36+210*shift+max(0,light-.67)*176
  d[p+1]=15+112*(1-shift)+max(0,light-.38)*140
  d[p+2]=230-144*shift+max(0,light-.4)*100
  d[p+3]=min(255,light*260+grain*13)*min(1,(1-r)*4)
 }
 g.putImageData(img,0,0)
 return c
}
function tides(g,t,tilt,energy,cool,warm){
 const colors=[cool,warm]
 for(let side=0;side<2;side++){
  const sign=side?1:-1
  const phase=side?1.62*t:-1.09*t
  const path=new Path2D()
  for(let j=0;j<=112;j++){
   const x=j/56-1
   const fall=(1-x*x)
   const y=.32*tilt*x+sign*(.015+fall*((.22+energy*.13)*sin(x*4+phase)+
    .115*sin(x*5.9-phase*1.51)+.08))
   path.lineTo(x,y)
  }
  const col=colors[side]
  const sheet=new Path2D(path)
  sheet.lineTo(1,sign);sheet.lineTo(-1,sign);sheet.closePath()
  g.fillStyle=ramp(g.createLinearGradient(0,-sign*.3,0,sign*.87),
    [[0,col+'ff'],[.4,col+'ca'],[.72,col+'52'],[1,col+'06']])
  g.fill(sheet)
  for(let k=0;k<6;k++){
   g.save();g.translate(0,k*k*.006*sign)
   g.lineWidth=k?.009+k*.009:.013
   g.globalAlpha*=k?.18:.75;g.strokeStyle=k?col:'#fff8e9'
   g.stroke(path);g.restore()
  }
  spot(g,.43*sin(phase),.2*sign,.66,.32,col,.81)
 }
 spot(g,.4*cos(t*.8),0,.41,.104,'#fffade',.68)
}
export function p7(g,t,x,y,energy=0,detail=1){
 const freq=3+Math.round(x*4)
 const ratio=2+Math.round(y*3)
 const count=detail?540:128
 const layers=detail?14:5
 for(let k=layers;k>=0;k--){
  const age=k/layers,s=t-.41*age
  g.beginPath()
  for(let i=0;i<=count;i++){
   const a=tau*i/count
   const dx=sin(a*freq+s*.91),dy=sin(a*ratio+s*.28)
   const rot=sin(s*.34)*.47
   const px=dx*.73*cos(rot)-dy*.56*sin(rot)
   const py=dx*.73*sin(rot)+dy*.56*cos(rot)
   g.lineTo(px,py)
  }
  g.save()
  g.globalAlpha*=k?exp(-age*3)*.39:.8
  g.lineWidth=k?(detail?.009:.036):(detail?.012:.041)
  g.strokeStyle=k?'#ff9229':'#38baff'
  g.stroke()
  if(!k){
   g.strokeStyle='#ecfcff';g.lineWidth=detail?.0045:.018;g.stroke()
   spot(g,0,0,.83,.74,'#097eff',.1+energy*.31)
  }
  g.restore()
 }
}
export function createActivityGlass(){
 let layers
 return function draw(g,{x,y,radius:r,phase='idle',time=0,tilt=0,
  progress=null,energy=0,light=1,shine=1,interior=false,
  cool='#00bfff',warm='#ff420e'}){
  if(!phases.includes(phase)||![x,y,r,time,tilt,energy,shine,light].every(Number.isFinite)||
    r<=0||energy<0||energy>1||abs(tilt)>1||light<0||shine<0||
    (progress!==null&&(!Number.isFinite(progress)||progress<0||progress>1)))
    throw new RangeError('Invalid activity glass options')
  g.save()
  try{
   g.translate(x,y);g.scale(r,r)
   const face=new Path2D();face.arc(0,0,1,0,tau)
   if(!interior){
    g.fillStyle='#03030a';g.fill(face)
   }
   g.clip(face);g.globalCompositeOperation='lighter'
   const gain=g.globalAlpha
   g.globalAlpha=gain*min(1,.22+.78*light)
   const t=time
   if(phase==='loading'){
    const n=r>72?384:96
    if(layers?.[0].width!==n)layers=[nacre(n,1.27),nacre(n,4.2)]
    for(let j=0;j<2;j++){
     g.save();g.rotate((j?-.24:.16)*t+tilt*.36)
     g.globalAlpha*=(j?.56:.82)*(progress==null?1:.32+.68*progress)
     g.drawImage(layers[j],-1,-1,2,2);g.restore()
    }
    spot(g,.38*sin(t*.72),.45*cos(t*.46),.71,.46,cool,.28)
    spot(g,-.46*cos(t*.53),-.4*sin(t*.49),.44,.44,warm,.32)
    if(progress!==null&&progress>0){
     g.beginPath();g.arc(0,0,.88,-PI/2,tau*progress-PI/2)
     g.lineWidth=.048;g.strokeStyle='#fff5d9';g.stroke()
    }
   }
   if(phase==='processing')tides(g,t,tilt,energy,cool,warm)
   if(phase==='generating')p7(g,t,.23,.55,energy,r>72)
   if(phase==='complete')spot(g,0,.11,1,.74,'#9bdfff',energy*.82)
   g.globalAlpha=gain
   g.globalCompositeOperation='source-over'
   g.fillStyle=ramp(g.createRadialGradient(0,0,.55,0,0,1),[
    [0,'#00000000'],[.74,'#03041350'],[.94,'#030213af'],[1,'#00000000']])
   g.fill(face)
   g.globalCompositeOperation='lighter'
   g.globalAlpha=gain*min(1,shine)
   g.fillStyle=ramp(g.createRadialGradient(.38,1,0,.38,1,2.18),[
    [0,'#bbc5ff00'],[.7,'#b4cdff00'],[.81,'#bbc5ff26'],[.814,'#bdceff04'],[1,'#bbc5ff00']])
   g.fill(face)
   if(!interior){
    g.strokeStyle=ramp(g.createLinearGradient(-.73,-.73,.73,.73),
     [[0,'#f1dcff'],[.16,'#624fc8'],[.44,'#232236'],[.7,'#514562'],[.91,'#ff4e91'],[1,'#fff5db']])
    g.lineWidth=.106;g.stroke(face)
    spot(g,-.64,-.69,.42,.32,'#8274ff',.85)
    spot(g,.66,.68,.37,.31,'#ff347b',.82)
   }
  }finally{g.restore()}
 }
}
