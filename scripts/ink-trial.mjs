// Optional private components are read only by this local build. They are
// resolved against the app's Lit and Web Awesome versions, never a CDN.
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { mkdtemp, rm } from 'node:fs/promises';

const revision = '64b3e7646bcfed4d94e2ba42d084f2069de70ce2';
const path = 'packages/ink-glass/src';
const pins = {
  'controls.js': 'af69a750228ed95be0dcb8a91f02b0ae8d6d3bea842598294e54c0792a4924a0',
  'draw-glass-lens.mjs': '961fd5c28b90935df95305b60d12f9a5368b04078e43b4d92b7b59cbb2ba37c3',
  'index.js': 'ffb72c9f977ac70de542f66b5f419183199f805230ca515bd31d4cc0f93d9a0c',
  'ink.js': '345db01612344464d658839f982219ceba78549ee7a3f632c1604e44da4ea8a2',
  'signal.js': 'dc2d4aeb2a08f2664531fc2cf58bfa9b277587bfd6d915576637f83adb2346b9',
  'trace.js': '913c13abb4fbec4e8c7e7610ba010ca38789c7d4fd1709028e1a580a2258e741',
  'web-awesome.css': '7c513dea21f52a30642298fbd591d94a32ed70d912965b4c72774faa6097b5bb',
};

async function sources() {
  const folder = process.env.LUSTREWARE_DIR;
  let temp;
  const local = folder || '../design-system';
  const read = async file => {
    if (folder || existsSync(resolve(local,path,'ink.js'))) {
      return readFile(resolve(local,path,file));
    }
    if (!temp) {
      temp = await mkdtemp(resolve(tmpdir(),'tabrun-ink-'));
      const git = args=>execFileSync('git',['-C',temp,...args],{stdio:'inherit'});
      git(['init','-q']);
      git(['fetch','--quiet','--depth=1',process.env.LUSTREWARE_REMOTE ||
        'git@github.com:jeremysball/design-system.git',revision]);
    }
    return execFileSync('git',['-C',temp,'show',revision+':'+path+'/'+file]);
  };
  const files = new Map();
  try {
    for (const [name,pin] of Object.entries(pins)) {
      const bytes = await read(name);
      if (createHash('sha256').update(bytes).digest('hex')!==pin) {
        throw Error('Unexpected '+name+'. Use the component checkout at '+revision);
      }
      files.set(name,bytes.toString('utf8'));
    }
    return files;
  } finally {
    if (temp) await rm(temp,{force:true,recursive:true});
  }
}

export async function trialBuild(enabled = process.argv.includes('--ink-glass')) {
  if (!enabled) return {plugins:[],css:''};
  if (process.env.WEBLLM_PAGES_BASE) throw Error('Ink + Glass is local only');
  const files = await sources();
  return {
    css:files.get('web-awesome.css'),
    plugins:[{
      name:'ink-glass',
      setup(builder) {
        // ui.ts already registers wa-button. Keep that registration and
        // its dependent components in a single bundle.
        builder.onResolve({filter:/^\.\/reply-material\.js$/},()=>({
          path:'entry',namespace:'ink-glass',
        }));
        builder.onResolve({filter:/^\.\//,namespace:'ink-glass'},args=>({
          path:args.path.slice(2),namespace:'ink-glass',
        }));
        builder.onResolve({filter:/^@awesome\.me\//,namespace:'ink-glass'},()=>({
          path:'registered',namespace:'ink-glass',
        }));
        builder.onLoad({filter:/.*/,namespace:'ink-glass'},({path})=>({
          resolveDir:process.cwd(),loader:'js',
          contents:path==='entry'
            ? "import * as material from './index.js'; export {material}"
            : path==='registered' ? '' : files.get(path),
        }));
      },
    }],
  };
}
