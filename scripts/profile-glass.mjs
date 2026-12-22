import {chromium} from 'playwright-core'
import {strict as assert} from 'node:assert'
// node scripts/profile-glass.mjs URL [--live]
const live=process.argv.includes('--live')
const options={executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',
  args:['--no-sandbox']}
const b=await chromium.launch(options)
try{
const p=await b.newPage({viewport:{width:390,height:844},deviceScaleFactor:2,serviceWorkers:'block'})
const errors=[]
p.on('pageerror',e=>errors.push(e.message))
await p.goto(process.argv[2]+'#glass=undertow')
await p.locator('#prompt').waitFor()
await p.evaluate(()=>document.fonts.ready)
const surface=p.locator('lw-press .current')
assert.equal(await surface.count(),1,'the draft receives the model finish')
const pixels=()=>surface.evaluate(c=>c.toDataURL())
const idle=await pixels()
await p.locator('#prompt').fill(
  'Describe the way a standing wave forms in water. Use 150 words.')
await p.waitForTimeout(140)
assert.notEqual(await pixels(),idle)
if(live){
  await p.locator('#model-switch').click()
  await p.locator('#prepare-model').click()
  await p.locator('#prepare-status:is([data-receipt=done],[data-error])').waitFor({timeout:240000})
  assert.equal(await p.locator('#prepare-status').getAttribute('data-receipt'),'done',
    await p.locator('#prepare-status').textContent())
  await p.keyboard.press('Escape')
  await p.getByRole('button',{name:'Send',exact:true}).click()
  await p.locator('#model-activity[data-phase=generating]').waitFor({timeout:240000})
}else{
  await p.getByRole('button',{name:'Tune glass'}).click()
  await p.getByText('Preview reply',{exact:true}).click()
}
const cdp=await p.context().newCDPSession(p)
const frames=[]
cdp.on('Tracing.dataCollected',({value})=>{
  for(const event of value)if(event.name==='DrawFrame')frames.push(event.ts)
})
await cdp.send('Tracing.start',{
  categories:'disabled-by-default-devtools.timeline.frame',
  transferMode:'ReportEvents'
})
const sample=await p.evaluate(async live=>{
 const c=document.querySelector('lw-press').shadowRoot.querySelector('.current')
 const t=[], paints=[],phases=new Set([c.dataset.phase])
 const ctx=c.getContext('2d'),clear=ctx.clearRect
 ctx.clearRect=function(...args){
   paints.push(performance.now())
   return clear.apply(this,args)
 }
 await new Promise(done=>{
   function step(now){
     t.push(now)
     phases.add(c.dataset.phase)
     if(now-t[0]<(live?8000:3850)&&(!live||c.dataset.phase==="generating"))requestAnimationFrame(step)
     else done()
   }
   requestAnimationFrame(step)
 })
 ctx.clearRect=clear
 function stats(a){
   const d=a.slice(1).map((v,i)=>v-a[i]).sort((a,b)=>a-b)
   return {fps:1000*d.length/(a.at(-1)-a[0]),p95:d[Math.floor(.95*d.length)],over20:d.filter(n=>n>20).length,count:d.length}
 }
 return {raf:stats(t),draw:stats(paints),phases:[...phases]}
},live)
const done=new Promise(resolve=>cdp.once('Tracing.tracingComplete',resolve))
await cdp.send('Tracing.end')
await done
console.log(sample)
if(frames.length>1){
  frames.sort((a,b)=>a-b)
  console.log('Chromium DrawFrame events',frames.length,
    'per second',(frames.length-1)*1e6/(frames.at(-1)-frames[0]))
}
assert.ok(sample.phases.includes('generating'))
if(live){
  assert.ok(sample.draw.count>30)
  const stop=p.locator('#stop-chat')
  if(await stop.isEnabled())await stop.click()
  await p.locator('.message--assistant .arrival-trace').last().waitFor()
}else{
assert.ok(sample.phases.includes('complete'))
assert.match(await p.locator('#prompt').inputValue(),/standing wave/)
assert.equal(await p.locator('#model-activity').getAttribute('data-phase'),'idle')
await p.emulateMedia({reducedMotion:'reduce'})
await p.waitForTimeout(500)
const modelPixels=()=>p.locator('#model-activity').evaluate(c=>c.toDataURL())
const before=await modelPixels()
const still=await pixels()
await p.locator('lw-model-glass input[value=eclipse]').check()
await p.waitForTimeout(120)
const red=await pixels()
assert.notEqual(await modelPixels(),before,'finish changes the model')
assert.equal(red,still,'model finish preserves the ready palette')
await p.locator('#prompt').fill('   ')
await p.waitForTimeout(120)
const silver=await pixels()
assert.notEqual(silver,red,'empty draft returns to silver')
await p.waitForTimeout(230)
assert.equal(await pixels(),silver)
}
assert.deepEqual(errors,[])
}finally{await b.close()}
