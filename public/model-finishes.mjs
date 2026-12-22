// Host supplies time, output pulse ages in seconds, and a canvas in backing pixels.
// No timers, DOM subscriptions or model data. Coordinates are in lens radii.
import {createActivityGlass} from './activity-glass.mjs';

const {PI, sin, cos, exp, min, max, sqrt} = Math;
const tau = PI*2;
const colors = {
  undertow: ['#125bff','#00ffe0'],
  eclipse: ['#ff4005','#ffad24'],
  echo: ['#943bff','#00ff99'],
};

function ramp(fill, stops) {
  for (const [p, c] of stops) fill.addColorStop(p, c);
  return fill;
}
function spot(g,x,y,w,h,c,power) {
  if (power<=0) return;
  g.save();
  g.translate(x,y);
  g.scale(w,h);
  g.fillStyle=ramp(g.createRadialGradient(0,0,0,0,0,1),
    [[0,c],[.27,c+'80'],[.62,c+'26'],[1,c+'00']]);
  g.globalAlpha*=min(1,power);
  g.fillRect(-1,-1,2,2);
  g.restore();
}
function flare(g,x,y,c,gain,scale=1) {
  g.save();
  g.translate(x,y);
  g.rotate(-.68);
  g.scale(scale,scale);
  spot(g,0,0,.48,.48,c,gain*.72);
  spot(g,0,0,.18,.16,c,gain);
  spot(g,0,0,.36,.012,'#fffffa',gain);
  spot(g,0,0,.014,.24,'#ffffff',gain);
  spot(g,0,0,.047,.047,'#ffffff',.95);
  g.restore();
}
function circle(r) {
  const p=new Path2D();
  p.arc(0,0,r,0,tau);
  return p;
}
function stroke(g,path,paint,width,alpha=1) {
  g.save();
  g.globalAlpha*=min(1,alpha);
  g.strokeStyle=paint;
  g.lineWidth=width;
  g.stroke(path);
  g.restore();
}
function beam(g,path,c,w,power,glow) {
  stroke(g,path,c,w*10,power*.07*glow);
  stroke(g,path,c,w*4,power*.23*glow);
  stroke(g,path,c,w,power);
}
function tide(g,{t,lean,energy,glow,small,progress}) {
  g.save();
  const shift=.14*sin(t*1.3)+.18*lean;
  const height=.05+.07*sin(t*1.7)-.09*energy;
  g.translate(0,progress==null ? 0 : .74-1.48*progress);
  g.rotate(.16*lean);
  const sea=ramp(g.createLinearGradient(-1,0,.82,0),
    [[0,'#1168ff'],[.53,'#008bff'],[.92,'#00ffe5'],[1,'#acfffa']]);
  // Trapped swell with a turning lip and a separate return current.
  function surface(f) {
    const p=new Path2D();
    p.moveTo(-1.2,.08);
    p.bezierCurveTo(-.7,-.16+f*.18,.08,.65+height-f*.16,.56+shift,.08+height*.3);
    p.bezierCurveTo(.82+shift,-.22-f*.16,.55+shift,-.24-f*.08,
      .38+shift,-.08+height*.42);
    p.bezierCurveTo(.71+shift,-.5-f*.07,.84,.09,1.12,.05);
    return p;
  }
  const water=surface(.35);
  water.lineTo(1.2,1.8);
  water.lineTo(-1.2,1.8);
  water.closePath();
  g.save();
  g.clip(water);
  g.fillStyle=ramp(g.createLinearGradient(0,-.1,0,1),
    [[0,'#006077'],[.34,'#002a62'],[.7,'#00073e'],[1,'#003ccc']]);
  g.fillRect(-1,-1.2,2,3);
  spot(g,.55+shift,.02,.59,.46,'#00daca',.86);
  spot(g,-.36,.84,.85,.31,'#0762ff',.92);
  for(let side of [-1,1]) {
    for(let i=-5;i<=6;i++) {
      const p=new Path2D();
      for(let j=0;j<=52;j++) {
        const u=j/26-1;
        const z=.59+i*.164+side*.42*u+.09*sin(u*5+i*2+t*1.3);
        const y=z+.043*sin(z*11+u*6-t*1.7)+.09*cos(u*3+t*.5);
        p.lineTo(u,y);
      }
      beam(g,p,sea,small?.019:.007,.43+.19*cos(i*9+t),glow);
    }
  }
  for (let i=0;i<8;i++) {
    const x=.76*sin(i*5+.32*t), y=.56+.24*cos(i*2.38+t*.63);
    const gain=.6+.4*sin(t+i);
    spot(g,x,y,.18,.078,'#007aff',gain*glow);
    spot(g,x,y,.034,.032,'#55faff',gain);
  }
  g.restore();
  for(let i=0;i<(small?5:15);i++) {
    const p=surface(i/(small?5:15));
    stroke(g,p,sea,.008,.22);
  }
  beam(g,surface(.5),sea,small?.035:.014,.91,glow);
  stroke(g,surface(.48),'#d2ffff',.005,.89);
  spot(g,.60+shift,-.12,.36,.25,'#00ffea',.74*glow);
  spot(g,.32,.27,.56,.16,'#008aff',.58*glow);
  if (!small) for(let i=1;i<23;i++) {
    const x=.41+shift+.18*sin(i*8.32+t*.59);
    const y=-.12-.22*(.5+.5*cos(11*i+t))+.044*sin(i);
    const size=.0035+.004*cos(i)**2;
    spot(g,x,y,size*2,size*2,'#7affff',.61+.26*sin(i+t));
  }
  g.restore();
}
function eclipse(g,{t,lean,energy,glow,small,complete}) {
  g.save();
  g.rotate(-.25+.15*lean+.054*sin(t*1.6));
  const radius=.59+.023*sin(t)+energy*.03;
  const corona=ramp(g.createRadialGradient(0,0,radius-.01,0,0,1),
    [[0,'#fffdd5'],[.02,'#ffb223'],[.1,'#ff5004ba'],[.35,'#ff41001d'],
      [1,'#ff310000']]);
  g.fillStyle=corona;
  g.fill(circle(1));
  spot(g,.3,-.56,.56,.25,'#ff5c05',.96*glow);
  for(let i=0;i<(small?7:28);i++) {
    const a=t*.42+i*2.4;
    const p=new Path2D();
    p.arc(.13*cos(a),.13*sin(a),.65+.08*sin(i*8+t),a-2.3,a+1.2);
    stroke(g,p,'#ff6006',.005,.14);
  }
  function disk(front) {
    const count=small?9:32;
    for(let i=0;i<count;i++) {
      const f=i/count, a=t*.7+i*5.1;
      const p=new Path2D();
      p.ellipse(0,.215+.04*sin(a),.81+.37*f,.165+.08*f,.045*sin(a),
        front?0:PI,front?PI:tau);
      const bright=exp(-((f-.52)**2)*55);
      stroke(g,p,i%6?'#ff4603':'#ffb22c',small?.026:.008,
        .1+bright*.27);
    }
    const p=new Path2D();
    p.ellipse(0,.22,1.02,.21+.04*sin(t),0,front?0:PI,front?PI:tau);
    beam(g,p,'#ff6c05',small?.051:.023,1,glow);
    stroke(g,p,'#ffeb96',small?.027:.008,.95);
  }
  disk(false);
  g.globalCompositeOperation='source-over';
  g.fillStyle='#040203';
  g.fill(circle(radius));
  g.globalCompositeOperation='lighter';
  const arc=new Path2D();
  arc.arc(0,0,radius,PI*1.14,PI*1.99);
  beam(g,arc,'#ff8711',.014,.9,glow);
  spot(g,.34,-.49,.32,.14,'#ffab14',glow*(.58+energy*.4));
  disk(true);
  spot(g,-.44,.4,.52,.17,'#ff5c00',.77*glow);
  if(complete) flare(g,.34,-.49,'#ffc531',glow*energy,1+energy);
  g.restore();
}
function echo(g,{t,energy,lean,glow,small,ages}) {
  const field=ramp(g.createLinearGradient(0,-1,0,1),
    [[0,'#9a2bff'],[.46,'#00e4ab'],[1,'#6631ff']]);
  const rings=small?4:9;
  for(let i=0;i<rings;i++) {
    const r=.14+.78*i/(rings-1);
    const p=new Path2D();
    p.ellipse(0,0,r*(.59+.36*r),r,lean*.25,0,tau);
    beam(g,p,field,small?.015:.006,.24+.17*r,glow);
  }
  for (const age of ages) {
    if (age<0 || age>=1) continue;
    beam(g,circle(.09+.88*sqrt(age)),'#20ffad',.014,
      .68*(1-age)**2,glow);
  }
  const m=small?6:17;
  for(let i=0;i<m;i++) {
    const f=i/(m-1), p=new Path2D();
    for(let j=0;j<=96;j++) {
      const x=j/48-1;
      const y=sin(PI*x)*(1-x*x)*(.49+.13*energy)*cos(t*.78+f*PI*1.2+x*1.6);
      p.lineTo(x,y+lean*.15*sin(x*PI));
    }
    stroke(g,p,i%5?'#00ff89':'#b0ffcc',small?.021:.008,
      i%5?.37:.89);
  }
  spot(g,0,0,1,.22,'#00ff85',glow*(.47+energy*.32));
  spot(g,0,0,.18,.09,'#a4ffba',.72);
  spot(g,0,-.84,.69,.27,'#8129ff',glow*.41);
}

const finishes={undertow:tide,eclipse,echo};
export function createModelFinish() {
  const glass=createActivityGlass();
  return (g, {finish,x,y,radius:r,time=0,tilt=0,phase='idle',progress=null,
    energy=0,bloom=1,intensity=1,ages=[],paper=false,small=false,spin=0}) => {
    if (!Object.hasOwn(finishes,finish) || r<=0 ||
      ![x,y,r,time,tilt,energy,bloom,intensity].every(Number.isFinite))
      throw new RangeError('Invalid model finish');
    const [cool,hot]=colors[finish];
    const complete=phase==='complete';
    const t=(phase==='idle'?tilt*1.62:time)+spin*1.84;
    const glow=min(1.6,max(0,bloom*intensity));
    g.save();
    try {
      g.translate(x,y);
      g.scale(r,r);
      g.globalCompositeOperation=paper?'source-over':'lighter';
      const strength=glow*(paper?.25:1);
      spot(g,-.76,.14,1.36,.88,cool,.44*strength);
      spot(g,.74,-.16,1.17,.87,hot,.38*strength);
      if(!small && finish!=='eclipse') {
        spot(g,0,.04,2.48,.044,hot,.63*strength);
        spot(g,0,.04,2.22,.26,cool,.24*strength);
      }
      g.globalCompositeOperation='source-over';
      const outline=circle(1);
      g.fillStyle='#020308';
      g.fill(outline);
      g.globalCompositeOperation='lighter';
      g.save();
      g.clip(outline);
      spot(g,-.7,.4,.72,.8,cool,.29*glow);
      spot(g,.85,-.25,.68,.73,hot,.17*glow);
      g.globalAlpha=min(1,max(.15,intensity));
      finishes[finish](g,{t,lean:tilt,energy,glow,small,ages,complete,progress});
      if (intensity>1) {
        g.globalAlpha=min(.5,intensity-1);
        finishes[finish](g,{t,lean:tilt,energy,glow,small,ages,complete,progress});
      }
      g.restore();
      glass(g,{x:0,y:0,radius:1,interior:true,phase:'idle',time,tilt});
      if (phase==='loading' || phase==='processing') {
        const arc=new Path2D();
        const start=progress==null ? t*2.74-PI/2 : -PI/2;
        arc.arc(0,0,.888,start,start+(progress??.23)*tau);
        beam(g,arc,'#ffffff',small?.068:.028,.96,glow);
      }
      if(complete) stroke(g,circle(.902),'#fff8df',small?.05:.016,.85);
      const angle=-.79+.13*tilt+.046*sin(t);
      g.rotate(angle);
      const edge=ramp(g.createLinearGradient(-1,0,1,0),
        [[0,'#fffbea'],[.09,cool],[.37,'#333756'],[.6,'#35304c'],
          [.9,hot],[1,'#fffee1']]);
      stroke(g,outline,edge,small?.036:.014,.96);
      stroke(g,circle(.97),edge,.023,.34);
      stroke(g,circle(.945),edge,.007,.6);
      g.rotate(-2*angle);
      flare(g,-1,0,cool,glow,.86);
      flare(g,1,0,hot,glow*(complete?1+energy:1),1);
    } finally {g.restore()}
  };
}
