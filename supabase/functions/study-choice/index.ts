import {createClient} from 'https://esm.sh/@supabase/supabase-js@2.38.4';
import {handle} from './handler.ts';
const api=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  {auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
Deno.serve(req=>handle(req,{
  async verify(token){
    const {data,error}=await api.auth.getUser(token);
    return error?null:data.user?.id??null;
  },
  async student(id){
    const {data,error}=await api.from('profiles').select('role').eq('id',id).single();
    return !error&&data?.role==='student';
  },
  async file(){
    const {data,error}=await api.storage.from('private-study-forms').download('cu-2026-03-25.pdf');
    if(error||!data)throw Error('Form unavailable');
    return data;
  },
  async write(params){
    const {data,error}=await api.rpc('choose_study_feedback',params);
    if(error||!data)throw Error('Choice unavailable');
    return data;
  },
}));
