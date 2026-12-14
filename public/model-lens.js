// The canvas fits the model control. The idle scene redraws only on input.
import {createActivityGlass, p7} from './activity-glass.mjs';

import {createOverdrive} from './overdrive.mjs';
import {createModelFinish} from './model-finishes.mjs';

const {sin, cos, PI, min, max, exp} = Math;
const tau = 2 * PI;
function halo(g, x, y, w, h, color, power) {
  g.save();
  g.translate(x,y);
  g.scale(w,h);
  const p = g.createRadialGradient(0,0,0,0,0,1);
  p.addColorStop(0,color);
  p.addColorStop(.24,color+'92');
  p.addColorStop(1,color+'00');
  g.globalAlpha *= min(1,power);
  g.fillStyle = p;
  g.fillRect(-1,-1,2,2);
  g.restore();
}

// Two ribbons of light meet at the lens. The section passing under
// its surface is sampled again with a radial displacement and tint.
function ribbons(g, half, r, t, intensity, inside, paper) {
  const lines = inside ? 14 : 34;
  const range = inside ? r : half;
  const steps = inside ? 80 : 160;
  const paint = g.createLinearGradient(-half,0,half,0);
  const stops = paper ? ['#1621c4','#3443dc','#4718be','#c40056','#9b002d']
    : ['#005aff','#0c81ff','#7423ff','#ff0065','#ff5726'];
  for (const [i,c] of stops.entries()) paint.addColorStop(i/4,c);
  g.save();
  g.globalCompositeOperation = paper && !inside ? 'source-over' : 'lighter';
  for(let k=0;k<lines;k++) {
    const depth = k/(lines-1);
    g.beginPath();
    for(let j=0;j<=steps;j++) {
      const dx = j*2/steps-1;
      const x = dx*range;
      const u = inside ? x/half*(1.75-.85*dx*dx) : dx;
      const envelope = (1-u*u)**2;
      const phi = 10*u+depth*1.87 + t;
      const ripple = .36*sin(phi) + .17*sin(16*u-3.8*depth-t*.48);
      const y = r*envelope*(ripple+.62*(depth-.5)*cos(u*6+t*.31));
      g.lineTo(x,inside ? .76*y-.12*r*(1-dx*dx) : y);
    }
    g.lineWidth = max(.7,r*.008);
    g.globalAlpha = min(1,intensity*((inside?.1:.21) + .52*exp(-k*.35)));
    g.strokeStyle = paint;
    g.stroke();
  }
  g.restore();
}
function glint(g,x,y,s,color,power) {
  halo(g,x,y,s*.54,s*.54,color,power*.88);
  halo(g,x,y,s*.26,s*.26,color,power);
  halo(g,x,y,s*.43,s*.016,'#fff9ff',power);
  halo(g,x,y,s*.017,s*.26,'#ffffff',power);
  halo(g,x,y,s*.062,s*.062,'#ffffff',power);
}

function softEdge(g,w,h){
  const m=min(w,h)
  g.save()
  g.globalCompositeOperation='destination-in'
  const fade=g.createRadialGradient(w/2,h/2,m*.44,w/2,h/2,m*.5)
  fade.addColorStop(0,'#fff')
  fade.addColorStop(1,'#fff0')
  g.fillStyle=fade
  g.fillRect(0,0,w,h)
  g.restore()
}

export function modelLens(g) {
  const overdrive = createOverdrive();
  const palettes = {
    original:['#3148ff','#ff0062'],undertow:['#1745ff','#00ffcb'],
    eclipse:['#ff1237','#ff8100'],echo:['#8b00ff','#00ff86'],
  };
  const face = createActivityGlass();
  const renderFinish = createModelFinish();
  return ({phase, time, progress, energy, tilt, paper, finish='original',
    bloom=1, intensity=1, ages=[], drive=0, spin=0, stage}) => {
    const {width:w,height:h} = g.canvas;
    const wide = !stage && w > 1.45*h;
    const r = stage?.radius ?? min(w,h)*(wide?.377:.424);
    const x = stage?.x ?? w/2;
    const y = stage?.y ?? h/2;
    const t = phase==='idle' ? .41+tilt+spin*2 : time;
    const finishPass = ()=>overdrive(g,{mode:drive,x,y,radius:r,
      span:Math.min(3.9,w/(2*r)),small:!wide,paper,energy,tilt,
      pair:palettes[finish],time:spin,bloom:bloom*intensity});
    const cool = phase==='processing' ? '#00c8ff' : '#4652ff';
    const hot = phase==='processing' ? '#ff5712' : '#ff1263';
    g.clearRect(0,0,w,h);
    if (finish!=='original') {
      renderFinish(g,{finish,phase,time,progress,energy,tilt,paper,spin,
        x,y,radius:r,small:!wide,bloom,intensity,ages});
      finishPass();
      if(!wide && !stage) softEdge(g,w,h);
      return;
    }
    g.save();
    try {
      g.translate(x,y);
      if (wide) {
        g.save();
        g.globalCompositeOperation = paper?'source-over':'lighter';
        for(const side of [-1,1]) {
          const c = side===1?hot:cool;
          const gain = (paper?.25:.85)*bloom;
          halo(g,side*r*.86,0,w*.36,r*1.14,c,gain*.44);
          halo(g,side*r*.91,side*r*.12,r*1.2,r*.58,c,gain*.74);
        }
        g.restore();
        ribbons(g,w/2,r,t,(paper?.43:1)*intensity,false,paper);
      }
      g.beginPath();g.arc(0,0,r,0,tau);
      g.fillStyle = '#020208';
      g.fill();
      g.save();
      g.clip();
      g.globalCompositeOperation = 'lighter';
      if(phase==='idle'){
        // A dark center, with transmitted light confined to the bevel.
        if (wide) ribbons(g,w/2,r,t,.72*intensity,true,false);
        halo(g,-r*.6,-r*.6,r*1.19,r*.92,cool,.37);
        halo(g,r*.86,r*.34,r*.83,r*.73,hot,.3);
      }
      g.restore();
      // Use a 4:3 trace so the beam crosses itself even at 48 px.
      if (phase==='generating') {
        g.save();
        g.globalCompositeOperation = 'lighter';
        g.scale(r,r);
        p7(g,time,.25,.34,energy,0);
        g.restore();
      }
      face(g,{x:0,y:0,radius:r,phase:phase==='generating'?'idle':phase,
        time,progress,energy,interior:true,
        tilt,cool,warm:hot});
      g.globalCompositeOperation = 'lighter';
      const angle = -.72+tilt*.4+sin(t)*.12;
      g.rotate(angle);
      const rim = g.createLinearGradient(-r,0,r,0);
      for (const [p,c] of [[0,'#e3f6ff'],[.055,cool],[.26,'#5952b0'],
        [.5,'#352b42'],[.8,'#823064'],[.96,hot],[1,'#fff0cc']]) {
        rim.addColorStop(p,c);
      }
      g.strokeStyle = rim;
      for(const [radius,width,power] of [[1,.012,.97],[.974,.043,.32],
        [.94,.005,.66],[1.014,.004,.55]]) {
        g.globalAlpha = power;
        g.lineWidth = max(1,r*width);
        g.beginPath();g.arc(0,0,radius*r,0,tau);g.stroke();
      }
      g.globalAlpha = 1;
      g.rotate(-angle*2);
      glint(g,-r,0,r,cool,bloom);
      glint(g,r,0,r,hot,bloom);
      if(wide) {
        g.globalCompositeOperation = 'destination-in';
        g.rotate(angle);
        const fade = g.createLinearGradient(-w/2,0,w/2,0);
        for(const [p,c] of [[0,'#0000'],[.22,'#000'],[.78,'#000'],[1,'#0000']])
          fade.addColorStop(p,c);
        g.fillStyle = fade;
        g.fillRect(-w/2,-h/2,w,h);
      }
    } finally { g.restore(); }
    finishPass();
    if(!wide && !stage) softEdge(g,w,h);
  };
}
