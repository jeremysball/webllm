import hashlib,base64,json,sys,re,stat
from pathlib import Path
base=Path('onnx-export'); packed=base/'k2-horizon-0.9b-int4'; raw=base/'k2-horizon-0.9b-fp16'
layout=json.loads((packed/'layout.json').read_text()); index=json.loads(Path('public/k2-tensors.json').read_text())
pin='6b4f28e81b8a77c8b44465a93a452eea198d4ceb'
assert pin in Path('public/k2-checkpoint.js').read_text()
assert len(layout['weights'])==197 and index['block']==1048576
version='k2-horizon-09b-int4-v1'
manifest={'schema':1,'version':version,'checkpoint':pin,'files':[]}
files={}; grouped={'common':0,'projection':0}
for key,(r,c,expected) in layout['weights'].items():
 assert re.fullmatch(r'model\.[a-z0-9_.]+\.weight',key) and c%32==0
 files[key+'.q4']=(r*c*18//32,expected,'projection')
common=sorted(p.name for p in raw.iterdir() if p.is_file() and re.fullmatch(r'(?:model\.[a-z0-9_.]+\.weight|tokenizer(?:_config)?\.json)',p.name) and p.name not in layout['weights'])
assert all(re.fullmatch(r'(?:model\.[a-z0-9_.]+\.weight|tokenizer(?:_config)?\.json)',n) for n in common)
for key in common: files[key]=((raw/key).stat().st_size,None,'common')
assert len(common)==60 and set(p.name for p in packed.iterdir())==set(files)|{'model.onnx','layout.json'}
for name,(size,want,kind) in sorted(files.items()):
 p=packed/name; assert stat.S_ISREG(p.lstat().st_mode) and p.stat().st_size==size
 h=hashlib.sha256()
 if kind=='common' and name.endswith('.weight'):
  start,end,hashes=index['tensors'][name]
  assert end-start==size
  with p.open('rb') as f:
   for expected in hashes:
    block=f.read(index['block']); assert block
    assert base64.b64encode(hashlib.sha256(block).digest()).decode()==expected,name
    h.update(block)
   assert not f.read(1)
 else:
  with p.open('rb') as f:
   for block in iter(lambda:f.read(1024*1024),b''): h.update(block)
  if kind=='common': assert h.hexdigest()==hashlib.sha256((raw/name).read_bytes()).hexdigest(),name
 if want: assert h.hexdigest()==want,name
 manifest['files'].append({'path':name,'bytes':size,'sha256':h.hexdigest(),'kind':kind})
 grouped[kind]+=size
assert sum(grouped.values())==753487285
manifest['total']=sum(grouped.values())
Path('public/k2-packed-manifest.json').write_text(json.dumps(manifest,separators=(',',':'))+'\n')
print('MANIFEST_VERIFIED',len(manifest['files']),grouped)
