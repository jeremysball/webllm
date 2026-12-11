import pinned from './k2-packed-manifest.json' with {type:'json'};

const serialized = JSON.stringify(pinned);
const entries = new Map(pinned.files.map(file => [file.path,file]));
const packedCache = 'k2-onnx-export-v1';
const label = 'Downloading prepacked INT4 model';
function sri(hex) {
  return 'sha256-' + btoa(Array.from(hex.match(/../g), byte=>String.fromCharCode(parseInt(byte,16))).join(''));
}
export const packedManifest = pinned;

// This source exists only if the app host explicitly offers the complete pinned bundle.
export async function publicPackedSource(source, signal, fetcher=fetch) {
  if (source.id!=='public') return;
  const base = new URL('./onnx-int4/'+pinned.version+'/',document.baseURI);
  if (base.origin!==location.origin) throw new Error('The prepacked model must come from this app.');
  const url = new URL('manifest.json',base);
  const cache = await caches.open(packedCache);
  let available = false;
  const signedShape = await cache.match(url);
  if (signedShape && await signedShape.text()===serialized) available = true;
  if (!available) {
    let response;
    try {
      response = await fetcher(url,{signal,credentials:'omit',redirect:'error',cache:'no-store'});
    } catch (error) {
      signal.throwIfAborted();
      // Existing offline installs may have an entirely cached legacy model.
      if (navigator.onLine===false) return;
      throw new Error('Could not check the prepacked INT4 model. Check your connection and retry.',{cause:error});
    }
    if (response.status===404) return;
    if (!response.ok) throw new Error('Could not check the prepacked INT4 model (HTTP '+response.status+').');
    const data = await response.text();
    if (data.trim()!==serialized) throw new Error('The prepacked INT4 manifest does not match this app build.');
    signal.throwIfAborted();
    await cache.put(url,new Response(serialized));
  }
  return {
    id:'public/'+pinned.version,
    label,
    async open(path, fileSignal) {
      const file=entries.get(path);
      if (!file) throw new Error('Unrecognized prepacked model file.');
      const target=new URL(path,base);
      let response;
      try {
        response=await fetcher(target,{signal:fileSignal,credentials:'omit',redirect:'error',integrity:sri(file.sha256)});
      } catch(error) {
        fileSignal.throwIfAborted();
        throw new Error(path+' could not be fetched or failed its prepacked integrity check.',{cause:error});
      }
      if(!response.ok) throw new Error(path+' returned HTTP '+response.status+'; retry the prepacked model when it is available.');
      return response;
    },
  };
}
