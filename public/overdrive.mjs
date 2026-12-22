// Optional, composable finish pass. Draw after the host renders the lens.
// Geometry is in backing pixels. The host owns time and reduced motion.
export const drives = ['motion', 'color', 'glass'];
export const MOTION = 1, COLOR = 2, GLASS = 4, ALL = 7;
const {sin,cos,PI,min,max,sqrt,abs} = Math;
const tau = 2*PI;

export function readDrive(value) {
  if (Number.isInteger(value) && value>=0 && value<=ALL) return value;
  if (value==='all') return ALL;
  const names = String(value).split(',');
  return drives.reduce((n,name,i)=>names.includes(name) ? n | (1<<i) : n,0);
}
export function driveName(mode) {
  return mode===ALL ? 'all' : drives.filter((_,i)=>mode & (1<<i)).join(',') || 'off';
}
export function toggleDrive(mode,option) {
  return option===ALL ? (mode===ALL ? 0 : ALL) : mode^option;
}

function glow(g,x,y,w,h,color,power) {
  if (power<=0) return;
  g.save();
  g.translate(x,y);
  g.scale(w,h);
  const fill=g.createRadialGradient(0,0,0,0,0,1);
  fill.addColorStop(0,color);
  fill.addColorStop(.24,color+'99');
  fill.addColorStop(.61,color+'29');
  fill.addColorStop(1,color+'00');
  g.fillStyle=fill;
  g.globalAlpha*=min(1,power);
  g.fillRect(-1,-1,2,2);
  g.restore();
}
function line(g,path,style,w,power) {
  g.save();
  g.lineWidth=w;
  g.strokeStyle=style;
  g.globalAlpha*=min(1,power);
  g.stroke(path);
  g.restore();
}
function spark(g,x,y,c,size,gain) {
  g.save();
  g.translate(x,y);
  g.rotate(-.24);
  g.scale(size,size);
  glow(g,0,0,.48,.42,c,gain);
  glow(g,0,0,.22,.15,c,gain);
  glow(g,0,0,.53,.012,'#fff5ee',.91);
  glow(g,0,0,.012,.29,'#ffffff',.83);
  glow(g,0,0,.052,.052,'#ffffff',1);
  g.restore();
}
function shell(r,b) {
  const path=new Path2D();
  path.roundRect(-r,-b*r,2*r,2*b*r,b*r);
  return path;
}
function outside(g,b,span) {
  const mask=shell(1,b);
  mask.rect(-span-1,-2,2*span+2,4);
  g.clip(mask,'evenodd');
}

// A split stream of hot filaments. Vary the density where the rays fold.
function corona(g,{pair,b,t,span,small,gain,energy,tilt}) {
  g.save();
  outside(g,b,span);
  for(let side=0;side<2;side++) {
    const c=pair[side], other=pair[1-side];
    g.save();
    if (!side) g.scale(-1,-1);
    glow(g,.92,.04,span*.69,.82,c,.88*gain);
    glow(g,1.06,.02,1.09,.31,c,(.9+energy*.2)*gain);
    if(!small) {
      const beams=g.createLinearGradient(.8,0,span,0);
      beams.addColorStop(0,other);
      beams.addColorStop(.21,c);
      beams.addColorStop(.67,c+'72');
      beams.addColorStop(1,c+'00');
      const n=24;
      for(let i=0;i<n;i++) {
        const f=i/(n-1);
        const p=new Path2D();
        for(let j=0;j<=60;j++) {
          const u=j/60, x=.7+(span-.7)*u;
          const a=t*1.5+side*.65+u*7+f*2.7+tilt;
          const y=(1-u)*(.26*sin(a)+.28*sin(u*11-f*3-t)+
            (.6+energy*.18)*(f-.5)*cos(a*.62))+.07*sin(t+side);
          p.lineTo(x,y*b);
        }
        line(g,p,beams,i%6?.009:.024,i%6?.25:.54);
      }
    }
    g.restore();
  }
  g.restore();
  g.save();
  g.clip(shell(1,b));
  for(let i=0;i<2;i++) {
    const a=t*.83+i*PI+.53+tilt*.28;
    glow(g,cos(a)*.93,sin(a)*b*.93,.84,.83*b,pair[i],.86*gain);
  }
  g.restore();
}

// The bevel samples the finished lens through concentric displacements.
// Keep the center untouched, including progress arcs and reply traces.
function cut(g,snapshot,{b,t,tilt,pair,small,gain,shine}) {
  const turn=.43*sin(t*.93)+tilt*.42;
  const steps=small?4:10;
  const outer=shell(1,b);
  g.save();
  g.clip(outer);
  g.globalCompositeOperation='source-over';
  for(let i=0;i<steps;i++) {
    const f=i/steps;
    const band=shell(.996-.187*f,b);
    band.addPath(shell(.994-.187*(i+1)/steps,b));
    const zoom=1.02+.36*sin(PI*f)**2;
    g.save();
    g.clip(band,'evenodd');
    g.globalAlpha=.69;
    g.translate(.055*cos(turn+4*f),.06*sin(turn+5*f));
    g.rotate(.19*sin(t+f*5+tilt));
    g.drawImage(snapshot,-zoom,-zoom*b,zoom*2,zoom*b*2);
    g.restore();
  }
  g.globalCompositeOperation='lighter';
  const rim=g.createConicGradient(turn-.24,0,0);
  for (const [p,c] of [[0,'#1e2134'],[.07,pair[0]],[.102,'#ffffff'],
    [.145,'#295184'],[.23,'#07112a'],[.34,pair[1]],[.38,'#fffbef'],
    [.49,'#121725'],[.57,'#385ec3'],[.615,'#fcfeff'],[.68,pair[0]],
    [.79,'#0b0e18'],[.91,pair[1]],[.935,'#ffffff'],[1,'#1e2134']])
    rim.addColorStop(p,c);
  for(const [r,w,a] of [[.994,.028,.97],[.953,.052,.52],[.919,.009,.8],
    [.875,.054,.23],[.83,.009,.75]]) line(g,shell(r,b),rim,w,a*shine);
  g.save();
  g.scale(1,b);
  g.rotate(turn-.32);
  const gloss=g.createLinearGradient(-.2,-1,.3,-.15);
  gloss.addColorStop(0,'#ffffffa0');
  gloss.addColorStop(.29,'#bddfff37');
  gloss.addColorStop(.89,'#cdfaff00');
  const window=new Path2D();
  window.ellipse(0,-.61,.78,.285,0,0,tau);
  g.globalAlpha=.76*shine;
  g.fillStyle=gloss;
  g.fill(window);
  line(g,window,gloss,.008,.6);
  g.restore();
  g.restore();
  if (shine>0) {
    const a=turn+.38;
    spark(g,.934*cos(a),.934*b*sin(a),pair[0],.87*shine,gain);
    spark(g,-.961*cos(a),-.961*b*sin(a),pair[1],.62*shine,gain);
  }
}

// Comets pass behind the optic, then emerge in front. The flowing arc
// follows an inclined ellipse with precessing axes and a tapered tail.
function orbit(g,{t,b,pair,small,span,gain,energy,tilt}) {
  const count=small?2:4;
  for(let i=0;i<count;i++) {
    const c=pair[i%2], sign=i%2?-1:1;
    const a=t*sign*(1.62+i*.26)+i*2.23+tilt*.5;
    const angle=.42*sin(t*.65+i*.82)+.16*tilt;
    const width=min(span*.92,1.67+.24*sin(i+t*.6)+energy*.19);
    const height=(.48+.16*cos(i+t*.8))*b;
    g.save();
    const n=small?12:28;
    let behind;
    // Split the path at the orbital plane, not at the current head.
    for(let j=n-1;j>=0;j--) {
      const f=1-j/n, u=a-sign*j*2.4/n;
      const back=sin(u)<0;
      if (back!==behind) {
        if(behind!==undefined) g.restore();
        g.save();
        if(back) outside(g,b,span);
        g.rotate(angle);
        behind=back;
      }
      const p=new Path2D();
      p.ellipse(0,0,width,height,0,u-sign*2.48/n,u,sign<0);
      line(g,p,c,.047*f,.17*f*gain);
      line(g,p,c,(small?.034:.015)*f,.94*f);
      if(f>.68) line(g,p,'#f1faff',.006,(f-.68)*2.4);
    }
    g.restore();
    if(behind) outside(g,b,span);
    g.rotate(angle);
    const x=cos(a)*width,y=sin(a)*height;
    spark(g,x,y,c,small?.45:.54+.24*energy,gain);
    for(let j=1;j<=(small?4:18);j++) {
      const u=a-sign*(j*.066+.025*sin(j*24));
      if(sin(u)<0) continue;
      const d=.012*(1-j/21);
      g.fillStyle=c;
      g.fillRect(cos(u)*width+sin(j*5)*.005*j,
        sin(u)*height+.008*j*cos(j*4.3),d,d);
    }
    g.restore();
  }
}

export function createOverdrive() {
  let tile;
  return (g,{mode=0,x,y,radius:r,aspect:b=1,time=0,tilt=0,
    pair=['#334aff','#ff005b'],energy=0,bloom=1,shine=1,
    paper=false,small=false,span=2.9})=>{
    if (!mode) return;
    if (!Number.isInteger(mode) || mode<0 || mode>ALL ||
      ![x,y,r,b,time,tilt,energy,bloom,shine,span].every(Number.isFinite) ||
      r<=0 || b<=0 || b>1 || span<=0) throw RangeError('Invalid overdrive');
    const opts={b,pair,small,span,energy,tilt,shine,
      t:mode&MOTION?time:0,gain:bloom*(paper?.48:1)};
    if(mode&GLASS) {
      tile ??= document.createElement('canvas');
      const size=Math.min(1024,Math.ceil(2*r));
      const h=Math.ceil(size*b);
      if(tile.width!==size || tile.height!==h) {
        tile.width=size;
        tile.height=h;
      }
      const copy=tile.getContext('2d');
      copy.clearRect(0,0,size,h);
      copy.drawImage(g.canvas,x-r,y-r*b,r*2,r*2*b,0,0,size,h);
    }
    g.save();
    try {
      g.resetTransform();
      g.translate(x,y);
      g.scale(r,r);
      g.globalCompositeOperation=paper?'source-over':'lighter';
      if(mode&COLOR) corona(g,opts);
      if(mode&GLASS) cut(g,tile,opts);
      if(mode&MOTION) orbit(g,opts);
    } finally {g.restore()}
  };
}
