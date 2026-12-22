type Save = {p_learner:string; p_signature:string|null; p_version:string; p_enabled:boolean; p_revision:number};
type Source = {
  verify:(token:string)=>Promise<string|null>;
  student:(id:string)=>Promise<boolean>;
  file:()=>Promise<Blob>;
  write:(params:Save)=>Promise<{enabled:boolean;revision:number;reviewed:boolean;version:string}>;
};
const version = 'cu-2026-03-25';
const digest = 'bf6549a84139b5d9c24a5e13552ab654918efe0e821e31e8588d80ace7ca5907';
const headers = {'Cache-Control':'private, no-store','Access-Control-Allow-Origin':'*',
  'Access-Control-Allow-Headers':'authorization, apikey, x-client-info, content-type',
  'Access-Control-Allow-Methods':'POST, OPTIONS','X-Content-Type-Options':'nosniff'};
const denied = (status:number)=>Response.json({error:'Request unavailable'},{status,headers});
export async function handle(req:Request, source:Source):Promise<Response>{
  if(req.method==='OPTIONS') return new Response(null,{status:204,headers});
  if(req.method!=='POST')return denied(405);
  try{
    const token=/^Bearer (\S+)$/i.exec(req.headers.get('authorization')||'')?.[1];
    const actor=token&&await source.verify(token);
    if(!actor)return denied(401);
    const v=await req.json();
    if(v.account!==actor||!await source.student(actor))return denied(403);
    if(v.version!==version)return denied(409);
    if(v.action!=='document' && v.action!=='choose')return denied(400);
    if(v.action==='choose'){
      if(!Number.isSafeInteger(v.revision)||v.revision<0||typeof v.enabled!=='boolean')return denied(400);
      if(v.enabled && (v.attested!==true||typeof v.signature!=='string'||!v.signature.trim()||v.signature.length>160))return denied(400);
    }
    // Check the exact edition before opt-in. Withdrawal never depends on file availability.
    if(v.action==='document'||v.enabled){
      const file=await source.file();
      const actual=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer())))
        .map(x=>x.toString(16).padStart(2,'0')).join('');
      if(actual!==digest)return denied(409);
      if(v.action==='document')return new Response(file,{headers:{...headers,'Content-Type':'application/octet-stream',
        'Content-Disposition':'inline; filename="Creighton-Study-Information.pdf"'}});
    }
    const {enabled,revision,reviewed,version:stored}=await source.write({p_learner:actor,p_version:version,
      p_revision:v.revision,p_enabled:v.enabled,p_signature:v.enabled?v.signature.trim():null});
    if(stored!==version||enabled!==v.enabled||reviewed!==true||revision!==v.revision+1)return denied(409);
    return Response.json({enabled,revision,reviewed,version},{headers});
  }catch{return denied(503);}
}
