import {readDrive,driveName} from './overdrive.mjs';
const key = 'tabrun-glass-v1';
export function glassSettings(saved, hash) {
  const options = ['original','undertow','eclipse','echo'];
  const params = new URLSearchParams(hash.slice(1));
  const link = params.get('glass');
  const drive = readDrive(params.get('drive')??saved?.drive);
  const finish = [link, saved?.finish].find(name=>options.includes(name));
  function level(name, min, max) {
    const n = saved?.[name];
    return Number.isFinite(n) ? Math.max(min,Math.min(max,n)) : 100;
  }
  return {drive,finish:finish??'original', bloom:level('bloom',0,150),
    intensity:level('intensity',25,150), motion:level('motion',0,100)};
}

export function bindGlass(picker, schedule) {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(key)); } catch {}
  const settings = glassSettings(saved, location.hash);
  function sync() {
    const {finish,...tuning} = settings;
    if (picker) Object.assign(picker, {finish,tuning});
    schedule();
  }
  picker?.addEventListener('lw-glass-change', e=>{
    Object.assign(settings, glassSettings(e.detail,''));
    try { localStorage.setItem(key, JSON.stringify(settings)); } catch {}
    if (location.hash.startsWith('#glass=')) {
      history.replaceState(history.state,'',location.pathname+
        location.search+'#glass='+settings.finish+'&drive='+driveName(settings.drive));
    }
    schedule();
  });
  window.addEventListener('hashchange',()=>{
    Object.assign(settings, glassSettings(settings, location.hash));
    sync();
  });
  sync();
  return settings;
}

// Isolated, user-triggered demonstration. No engine or chat state writes.
const previewPulses = [0,90,160,250,600,675,800,920,1350,1470,1710,1950];
export function previewFrame(ms) {
  if (ms<1100) return {phase:'processing',time:ms/1000,energy:0,ages:[]};
  if (ms>=3500) return {phase:'complete',time:0,energy:pulse(ms-3500),ages:[]};
  const elapsed=ms-1100;
  const ticks=previewPulses.filter(t=>t<=elapsed);
  return {phase:'generating',time:ticks.length*.31,
    energy:pulse(elapsed-ticks.at(-1)),ages:ticks.map(t=>(elapsed-t)/1000)};
}
function pulse(ms) { return Math.max(0,1-ms/480); }
