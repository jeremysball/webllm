const {min,max,cos,sin,exp,floor}=Math
// The same code runs as a local fallback and as a module worker.
// Use a shared pigment coordinate so fine highlights travel with the folds.
export const density=Float32Array.from({length:2049},(_,i)=>{
  const c=i/1024
  return (1-exp(-c*2.15))*(.63+.29*cos(24*c)+.08*sin(72*c))
})
const veins=Float32Array.from(density,(v,i)=>{
  const c=i/1024,peak=.5+.5*cos(96*c+.87*sin(39*c))
  return Math.sqrt(v)*(.33*peak**8-.042)
})
const gauss=Float32Array.from({length:1024},(_,i)=>exp(-i/96))
const bell=x=>x>=10?0:gauss[x*96|0]

export function shadeRows(job,data,first=0,end=job.rows){
  const {W,H,s,width,rows,originX,originY,stepX,stepY,cx,cy,inv,fine,
    red,blue,slopeX,slopeY,curvature,bend,shine,bloom,R,B}=job
  function sample(a,i,x,y){
    return (1-y)*(a[i]+x*(a[i+1]-a[i]))+
      y*(a[i+W]+x*(a[i+W+1]-a[i+W]))
  }
  const startX=stepX*.5+originX*W-.5
  const [r0,r1,r2]=R,[b0,b1,b2]=B
  for(let row=first,p=0;row<end;row++){
    const y=(1-originY)*H-(row+.5)*stepY-.5
    const py=y-cy,fy2=3.7*((y-.59*H)/s)**2
    for(let col=0;col<width;col++,p+=4){
      const x=col*stepX+startX
      const px=x-cx
      const d=(px*px+py*py)*inv
      const warp=d<1?(.22+.28*d*d*d)*bend:0
      const u=max(1,min(W-3,x-px*warp)),v=max(1,min(H-3,y-py*warp))
      const i=(u|0)+(v|0)*W,fx=u-(u|0),fy=v-(v|0)
      const dx=sample(slopeX,i,fx,fy),dy=sample(slopeY,i,fx,fy)
      const lap=sample(curvature,i,fx,fy)
      const focus=max(.32,min(4,1/max(.25,1+.042*lap)))
      const a=max(0,min(W-2,u+dx*s*.047)),b=max(0,min(H-2,v+dy*s*.047))
      const j=(a|0)+(b|0)*W,ax=a-(a|0),ay=b-(b|0)
      const ri=sample(red,j,ax,ay)*1024|0,bi=sample(blue,j,ax,ay)*1024|0
      const rr=density[ri]+fine*veins[ri],bb=density[bi]+fine*veins[bi]
      const z=dx*1.44+dy*1.388
      const spec=bell(81*((dx-.19)**2+(dy+.15)**2))
      const strips=bell(1240*(z-.145)**2)+.6*bell(1480*(z+.19)**2)
      const light=shine*(spec*.83+.55*strips+.115*max(0,focus-1))
      const l=.94+focus*.44+.23*bloom
      const fade=255*bell(((x-.5*W)/s)**2+fy2)
      data[p]=fade*((r0*rr+b0*bb)*l+.58*light)
      data[p+1]=fade*((r1*rr+b1*bb)*l+.83*light)
      data[p+2]=3+fade*((r2*rr+b2*bb)*l+light)
      data[p+3]=255
    }
  }
}

if(typeof DedicatedWorkerGlobalScope!=='undefined'&&self instanceof DedicatedWorkerGlobalScope&&self.location.href===import.meta.url){
  self.onmessage=({data:{job,data,first,end,buffer}})=>{
    const n=job.W*job.H
    const view=i=>new Float32Array(buffer,i*4*n,n)
    shadeRows({...job,red:view(0),blue:view(1),slopeX:view(2),
      slopeY:view(3),curvature:view(4)},data,first,end)
    self.postMessage({data,buffer},[data.buffer,buffer])
  }
}

// A single frame can be in flight. Never accumulate stale pointer moves.
// Reassemble all strips before one upload to avoid visible tearing.
export function lightingPool(frame,paint){
  const count=min(4,(globalThis.navigator?.hardwareConcurrency||1)-1)
  const slots=[]
  let pending=0,latest,active,disabled=false,discard=false
  function local(job){
    shadeRows(job,frame.data)
    paint()
    job.ready()
  }
  function dispose(){
    disabled=true
    for(const slot of slots)slot.worker.terminate()
    slots.length=0
    latest=null
  }
  function fail(){
    if(disabled)return
    const job=latest
    dispose()
    if(job)local(job)
  }
  function run(job){
    if(disabled)return local(job)
    if(pending){latest=job;return}
    pending=count
    active=job
    latest=job
    discard=false
    try{
      // Recycle each worker's buffers instead of cloning five typed
      // arrays and allocating them again for every strip.
      const {red,blue,slopeX,slopeY,curvature,ready,...params}=job
      const fields=[red,blue,slopeX,slopeY,curvature]
      for(const slot of slots){
        const {worker,data,first,end}=slot
        const buffer=slot.buffer??=new ArrayBuffer(red.byteLength*5)
        const input=new Float32Array(buffer)
        for(let i=0;i<fields.length;i++)input.set(fields[i],i*red.length)
        worker.postMessage({job:params,data,first,end,buffer},[data.buffer,buffer])
      }
    }catch{fail()}
  }
  function cancel(){
    latest=null
    discard=true
  }
  if(count<2||typeof Worker==='undefined')disabled=true
  else try{
    for(let i=0;i<count;i++){
      const first=floor(i*frame.height/count),end=floor((i+1)*frame.height/count)
      const data=new Uint8ClampedArray((end-first)*frame.width*4)
      const worker=new Worker(new URL('./water-resolve.mjs',import.meta.url),{type:'module'})
      const slot={first,end,worker,data}
      slots.push(slot)
      worker.onerror=worker.onmessageerror=fail
      worker.onmessage=event=>{
        if(disabled)return
        slot.data=event.data.data
        slot.buffer=event.data.buffer
        if(!discard)frame.data.set(slot.data,first*frame.width*4)
        if(!--pending){
          if(!discard){paint();active.ready()}
          const next=latest
          latest=null
          if(next&&next!==active)run(next)
        }
      }
    }
  }catch{dispose()}
  return {run,cancel,dispose}
}
