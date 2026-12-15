// Isolated synthetic preview adapter for the unchanged production monitoring router.
// Uses new-stack credentials only. No shared project, no client-supplied identity/time.
import http from 'node:http';
import fs from 'node:fs';
import {handleRequest} from './monitor-router.mjs';
const cfg=JSON.parse(fs.readFileSync(new URL('./accounts.json',import.meta.url)));
const anon=fs.readFileSync(new URL('./anon.key',import.meta.url),'utf8').trim();
const service=fs.readFileSync(new URL('./service.key',import.meta.url),'utf8').trim();
const gateway='http://127.0.0.1:55903',rest='http://127.0.0.1:55902';
const deps={
 async verifyUser(token){const res=await fetch(gateway+'/auth/v1/user',{headers:{apikey:anon,authorization:'Bearer '+token}});const v=await res.json();return res.ok&&cfg.users.some(u=>u.id===v.id)?v.id:null;},
 async rpc(name,args){const res=await fetch(rest+'/rpc/'+name,{method:'POST',headers:{authorization:'Bearer '+service,'content-type':'application/json'},body:JSON.stringify(args)});const v=await res.json();return res.ok?{data:v,error:null}:{data:null,error:v};},
};
http.createServer(async(req,res)=>{try{
 const chunks=[];for await(const chunk of req)chunks.push(chunk);
 const response=await handleRequest(new Request('http://127.0.0.1:55905'+req.url,{method:req.method,headers:req.headers,body:['GET','HEAD'].includes(req.method)?undefined:Buffer.concat(chunks)}),deps);
 res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
}catch{res.writeHead(500,{'content-type':'application/json'});res.end('{"error":"isolated_preview_error"}');}}).listen(55905,'127.0.0.1');
