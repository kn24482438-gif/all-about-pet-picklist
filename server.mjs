import http from 'node:http';
import {createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import worker,{provisionAdmin} from './dist/server/index.js';
import {connectStorage} from './storage.mjs';
const env={...process.env,...await connectStorage()};
if(!env.PICKLIST_PASSWORD_PEPPER || env.PICKLIST_PASSWORD_PEPPER.length<32) throw new Error('Set PICKLIST_PASSWORD_PEPPER to a random secret of at least 32 characters');
env.PICKLIST_PASSWORD_PEPPER=createHash('sha256').update(env.PICKLIST_PASSWORD_PEPPER).digest('hex');
await provisionAdmin(env,env.PICKLIST_ADMIN_PASSWORD);
const port=Number(process.env.PORT||10000);
const server=http.createServer(async(req,res)=>{
  try {
    const secure=Boolean(process.env.RENDER_EXTERNAL_URL) || req.socket.encrypted;
    const requestHost=req.headers.host;
    if(!requestHost||!/^[a-z0-9.:-]+$/i.test(requestHost)){res.writeHead(400);res.end();return;}
    const headers=new Headers();
    for(const [key,value] of Object.entries(req.headers)) if(value!==undefined && !key.startsWith('oai-authenticated-')) headers.set(key,Array.isArray(value)?value.join(', '):value);
    const proxyAddress=String(req.headers['x-forwarded-for']||'').split(',').at(-1)?.trim();
    headers.set('CF-Connecting-IP',(secure&&proxyAddress)||req.socket.remoteAddress||'shared');
    const hasBody=!['GET','HEAD'].includes(req.method);
    let body;
    if(hasBody){
      const chunks=[];let size=0;
      for await(const chunk of req){size+=chunk.length;if(size>32_000_000){res.writeHead(413);res.end();return;}chunks.push(chunk);}
      body=Buffer.concat(chunks);
    }
    const url=new URL(req.url,(secure?'https://':'http://')+requestHost);
    const result=await worker.fetch(new Request(url,{method:req.method,headers,...(hasBody?{body}: {})}),env);
    for(const [key,value] of result.headers)res.setHeader(key,value);
    res.writeHead(result.status);
    if(result.body)Readable.fromWeb(result.body).pipe(res);
    else res.end();
  }catch(error){console.error('request failed',error.message);if(!res.headersSent)res.writeHead(500);res.end('Request failed');}
});
server.listen(port,'0.0.0.0',()=>console.log('Picklist listening on port '+port));
