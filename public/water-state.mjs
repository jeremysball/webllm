import {density,lightingPool,shadeRows} from './water-resolve.mjs'
const {min,max,exp,sin,cos,floor}=Math
export function dimensions(w,h,short,long){
  const scale=min(short/min(w,h),long/max(w,h))
  return [max(8,Math.round(w*scale)),max(8,Math.round(h*scale))]
}

// Two twisting dye filaments and an initial counter-rotating current.
// Bottom-left texture coordinates are shared by both solvers.
export function seed(w,h,kind){
  const out=new Float32Array(w*h*2),s=min(w,h)
  for(let j=0,k=0;j<h;j++)for(let i=0;i<w;i++,k+=2){
    const x=(i+.5-w*.5)/s,y=(j+.5-h*.59)/s
    if(kind==='wave'){
      out[k]=.0017*sin(x*38+sin(y*25))*cos(y*29-x*8)*exp(-4*(x*x+y*y))
      continue
    }
    let u=x,v=y
    for(let a=0;a<6;a++){
      const dx=u-(a%2?1:-1)*(.1+.098*floor(a/2)),dy=v-.1*sin(a*2.7)
      const angle=(a%2?-1:1)*3.5*exp(-(dx*dx+dy*dy)*(54+a*12))
      if(kind==='flow'){
        out[k]-=dy*angle*s*1.7
        out[k+1]+=dx*angle*s*1.7
      }else if(Math.abs(angle)>.0001){
        const c=cos(angle),b=sin(angle)
        u+=dx*(c-1)-dy*b
        v+=dy*(c-1)+dx*b
      }
    }
    if(kind==='ink'){
      const q=v+.072*sin(u*12)+.013*cos(u*52+v*21)
      const z=v-.096*cos(u*9)+.022*sin(u*44-v*18)
      const veil=t=>exp(-98*t*t)*(.54+.36*cos(132*t)+.09*sin(308*t))
      out[k]=veil(q)*exp(-14*(u+.2)**2)
      out[k+1]=veil(z)*exp(-14*(u-.2)**2)
    }
  }
  return out
}

// Typed-array fallback for missing float targets and software GL.
// Semi-Lagrangian advection and pressure projection follow Dobryakov.
// The second-order damped height update follows Wallace (water-kernels.mjs).
export function cpuTank(canvas,w,h,tiny=false){
  const [W,H]=dimensions(w,h,tiny?128:174,tiny?216:368)
  canvas.width=W;canvas.height=H
  const s=min(W,H),n=W*H
  const ctx=canvas.getContext('2d',{alpha:false})
  const frame=ctx.createImageData(W,H),pixels=frame.data
  const array=()=>new Float32Array(n)
  const parts=kind=>{
    const data=seed(W,H,kind),a=array(),b=array()
    for(let i=0;i<n;i++){a[i]=data[2*i];b[i]=data[2*i+1]}
    return [a,b]
  }
  let [red,blue]=parts('ink'),[u,v]=parts('flow')
  const [height,speed]=parts('wave')
  let r2=array(),b2=array(),u2=array(),v2=array()
  const pressure=array(),div=array(),falloff=array(),jet=array(),jet2=array()
  const gauss=Float32Array.from({length:1024},(_,i)=>exp(-i/96))
  const bell=x=>x>=10?0:gauss[x*96|0]
  for(let i=0;i<n;i++){
    const x=i%W/W,y=floor(i/W)/H
    jet[i]=bell(640*(((x-.29)*W/s)**2+((y-.59)*H/s)**2))
    jet2[i]=bell(640*(((x-.71)*W/s)**2+((y-.59)*H/s)**2))
    falloff[i]=bell(((x-.5)*W/s)**2+3.7*((y-.59)*H/s)**2)
  }
  function sample(a,i,x,y){
    return (1-y)*(a[i]+x*(a[i+1]-a[i]))+
      y*(a[i+W]+x*(a[i+W+1]-a[i+W]))
  }
  const curl=array()
  let carry=0
  function step({point:[px,py],motion:[mx,my],dt,impact,time}){
    const dx=mx*s*1.8,dy=my*s*1.8
    const force=dt*s*.94
    const strength=impact*.22+Math.hypot(mx,my)*2.4
    const moving=mx!==0||my!==0
    const a=sin(6*time),b=sin(4.8*time)
    for(let y=1;y<H-1;y++)for(let x=1,i=y*W+1;x<W-1;x++,i++){
      const rx=(x-px*W)/s,ry=(y-py*H)/s
      const q=rx*rx+ry*ry
      const weight=moving?bell(64*q):0
      const emit=strength?bell(640*q):0
      const l=jet[i],r=jet2[i]
      u[i]+=dx*weight+force*(l-r)
      v[i]+=dy*weight+force*(r-l)
      red[i]=min(1.5,red[i]+dt*l*2.4+emit*strength*(1-px))
      blue[i]=min(1.5,blue[i]+dt*r*2.4+emit*strength*px)
      height[i]+=dt*.055*(a*l+b*r)+impact*.058*emit+
        (moving&&q<.18?(rx*mx+ry*my)*2.65*bell(138*(Math.sqrt(q)-.125)**2):0)
    }
    // Confinement restores small vortices lost to bilinear advection.
    for(let y=1;y<H-1;y++)for(let i=y*W+1;i<(y+1)*W-1;i++)
      curl[i]=.5*(v[i+1]-v[i-1]-u[i+W]+u[i-W])
    for(let y=1;y<H-1;y++)for(let i=y*W+1;i<(y+1)*W-1;i++){
      const a=Math.abs(curl[i+W])-Math.abs(curl[i-W])
      const b=Math.abs(curl[i+1])-Math.abs(curl[i-1])
      const scale=dt*12*curl[i]/(Math.sqrt(a*a+b*b)+.0001)
      u[i]=max(-180,min(180,u[i]+a*scale))
      v[i]=max(-180,min(180,v[i]-b*scale))
    }
    carry+=dt*60
    while(carry>=1){
      for(let y=1;y<H-1;y++)for(let i=y*W+1;i<(y+1)*W-1;i++){
        const lap=height[i-1]+height[i+1]+height[i-W]+height[i+W]-4*height[i]
        speed[i]=(speed[i]+.455*lap)*.989
      }
      for(let i=0;i<n;i++)height[i]+=speed[i]
      carry--
    }
    for(let y=1;y<H-1;y++)for(let i=y*W+1;i<(y+1)*W-1;i++){
      div[i]=(u[i+1]-u[i-1]+v[i+W]-v[i-W])*.5
      pressure[i]*=.78
    }
    for(let j=0;j<5;j++)
      for(let y=1;y<H-1;y++)for(let i=y*W+1;i<(y+1)*W-1;i++)
        pressure[i]=.25*(pressure[i-1]+pressure[i+1]+pressure[i-W]+pressure[i+W]-div[i])
    for(let y=1;y<H-1;y++)for(let i=y*W+1;i<(y+1)*W-1;i++){
      u[i]-=pressure[i+1]-pressure[i-1]
      v[i]-=pressure[i+W]-pressure[i-W]
    }
    for(let y=1;y<H-1;y++)for(let x=1,i=y*W+1;x<W-1;x++,i++){
      const a=max(.5,min(W-1.5,x-u[i]*dt)),b=max(.5,min(H-1.5,y-v[i]*dt))
      const k=(a|0)+(b|0)*W,fx=a-(a|0),fy=b-(b|0)
      u2[i]=sample(u,k,fx,fy)*(1-.42*dt)
      v2[i]=sample(v,k,fx,fy)*(1-.42*dt)
      r2[i]=sample(red,k,fx,fy)*(1-.105*dt)
      b2[i]=sample(blue,k,fx,fy)*(1-.105*dt)
    }
    ;[u,u2]=[u2,u];[v,v2]=[v2,v];[red,r2]=[r2,red];[blue,b2]=[b2,blue]
  }
  // Resolve the visible window from the simulation, including fractional
  // height gradients. Interpolating shaded RGB would stretch highlights.
  let detail,slopeX,slopeY,curvature,pool
  function closeup({camera,red:R,blue:B,radius,point,bend,shine,bloom,dt,ready}){
    if(!detail){
      const [width,height]=dimensions(w,h,390,844)
      detail=ctx.createImageData(width,height)
      slopeX=array();slopeY=array();curvature=array()
    }
    const {width,height:rows,data}=detail
    const entering=canvas.width!==width||canvas.height!==rows
    if(entering){canvas.width=width;canvas.height=rows}
    const {left:originX,top:originY,zoom}=camera
    const stepX=W/width/zoom,stepY=H/rows/zoom
    // These linear stencils commute with bilinear sampling. Compute them
    // once per simulation cell, independent of the output pixel count.
    for(let i=W+1;i<n-W-1;i++){
      slopeX[i]=(height[i+1]-height[i-1])*s*.5
      slopeY[i]=(height[i+W]-height[i-W])*s*.5
      curvature[i]=(height[i+1]+height[i-1]+height[i+W]+height[i-W]-4*height[i])*s*s
    }
    const inv=1/max(.001,(radius*s)**2)
    const cx=point[0]*W,cy=point[1]*H
    const fine=min(1,max(0,(zoom-1.5)/4))
    const job={W,H,s,width,rows,originX,originY,stepX,stepY,cx,cy,inv,fine,
      red,blue,slopeX,slopeY,curvature,bend,shine,bloom,R,B}
    if(ready&&dt>0&&canvas.isConnected&&!tiny&&!entering){
      pool??=lightingPool(detail,()=>ctx.putImageData(detail,0,0))
      pool.run({...job,ready})
      return true
    }else{
      pool?.cancel()
      shadeRows(job,data)
      ctx.putImageData(detail,0,0)
    }
  }
  return {canvas,mode:'cpu',dispose(){pool?.dispose()},draw(o){
    if(o.dt>0||o.impact)step(o)
    if(o.camera?.zoom>1)return closeup(o)
    pool?.cancel()
    if(canvas.width!==W||canvas.height!==H){canvas.width=W;canvas.height=H}
    const {red:R,blue:B,radius,point,bend,shine,bloom}=o
    const k=radius*s,inv=1/max(.001,k*k)
    for(let y=1;y<H-1;y++)for(let x=1,i=y*W+1;x<W-1;x++,i++){
      const dx=(height[i+1]-height[i-1])*s*.5,dy=(height[i+W]-height[i-W])*s*.5
      const lap=(height[i+1]+height[i-1]+height[i+W]+height[i-W]-4*height[i])*s*s
      const px=x-point[0]*W,py=y-point[1]*H
      const d=(px*px+py*py)*inv
      const warp=d<1?(.22+.28*d*d*d)*bend:0
      const a=max(0,min(W-2,x+dx*s*.047-px*warp))
      const b=max(0,min(H-2,y+dy*s*.047-py*warp))
      const j=(a|0)+(b|0)*W,fx=a-(a|0),fy=b-(b|0)
      const r=sample(red,j,fx,fy),c=sample(blue,j,fx,fy)
      const focus=max(.32,min(4,1/max(.25,1+.042*lap)))
      const spec=bell(81*((dx-.19)**2+(dy+.15)**2))
      const z=dx*1.44+dy*1.388
      const strips=bell(1240*(z-.145)**2)+.6*bell(1480*(z+.19)**2)
      const light=shine*(spec*.83+.55*strips+.115*max(0,focus-1))
      const l=(.94+focus*.44+.23*bloom)*falloff[i]
      const p=((H-1-y)*W+x)*4
      const rr=density[r*1024|0]*l,bb=density[c*1024|0]*l,glow=light*falloff[i]
      pixels[p]=255*(R[0]*rr+B[0]*bb+.58*glow)
      pixels[p+1]=255*(R[1]*rr+B[1]*bb+.83*glow)
      pixels[p+2]=3+255*(R[2]*rr+B[2]*bb+glow)
      pixels[p+3]=255
    }
    ctx.putImageData(frame,0,0)
  }}
}
