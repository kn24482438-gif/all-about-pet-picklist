// Public, version-pinned open-source libraries. The Worker checks the package bytes before serving them.
const assets={
  '/assets/pdf-5.6.205.min.mjs': ['https://cdn.jsdelivr.net/npm/pdfjs-dist@5.6.205/legacy/build/pdf.min.mjs','0d29c4871eff0b72f3896825f2673ddf7dfbccf815a7095a5d14f5aa68fab0e5'],
  '/assets/pdf-worker-5.6.205.min.mjs': ['https://cdn.jsdelivr.net/npm/pdfjs-dist@5.6.205/legacy/build/pdf.worker.min.mjs','7fc442c268d107d656755252cf38c422a88e825b7f0caaac6a5f58364dff4179'],
  '/assets/pdf-lib-1.17.1.min.js': ['https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js','0f9a5cad07941f0826586c94e089d89b918c46e5c17cf2d5a3c6f666e3bc694f']
};
export function isPdfAsset(path){return Object.hasOwn(assets,path);}
export async function pdfAsset(request,ctx){
  const path=new URL(request.url).pathname;
  const [url,expected]=assets[path];
  const cache=globalThis.caches?.default;
  const key=new Request(new URL(path,request.url));
  const h={'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'public, max-age=31536000, immutable','X-Content-Type-Options':'nosniff'};
  try{
    const stored=cache?await cache.match(key):null;
    if(stored) return stored;
    const response=await fetch(url,{redirect:'manual'});
    if(!response.ok)throw Error('PDF library unavailable');
    const data=await response.arrayBuffer();
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),v=>v.toString(16).padStart(2,'0')).join('');
    if(hash!==expected)throw Error('PDF library integrity check failed');
    const result=new Response(data,{headers:h});
    if(cache&&ctx)ctx.waitUntil(cache.put(key,result.clone()).catch(()=>{}));
    return result;
  }catch(e){console.error('PDF library unavailable');return new Response('PDF library unavailable; please retry',{status:503,headers:{'Cache-Control':'no-store'}});}
}
