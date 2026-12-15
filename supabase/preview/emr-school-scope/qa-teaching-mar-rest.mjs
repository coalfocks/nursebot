// Isolated p95emr only. No writes; credentials never printed.
import fs from 'node:fs';
const cfg = JSON.parse(fs.readFileSync(process.env.HOME + '/p95emr-backend/accounts.json'));
const anon = fs.readFileSync(process.env.HOME + '/p95emr-backend/anon.key','utf8').trim();
const base='http://127.0.0.1:55863'; let checks=0;
const expected = [[53,'201','published'],[50,'L&D 04 A','published'],[51,'L&D 04 B','published'],[52,'L&D 04 C','published'],[59,'L&D 05 A','manual'],[60,'L&D 05 B','saved-unpublished'],[61,'L&D 05 C','published']];
for (const key of ['admin.a','admin.b']) {
 const user=cfg.users.find(u=>u.email===`p95emr.${key}@example.test`);
 const auth=await fetch(base+'/auth/v1/token?grant_type=password',{method:'POST',headers:{apikey:anon,'content-type':'application/json'},body:JSON.stringify({email:user.email,password:user.password})});
 const session=await auth.json(); if(!auth.ok || !session.access_token) throw Error('Synthetic login failed');
 const headers={apikey:anon,Authorization:'Bearer '+session.access_token,'content-type':'application/json'};
 const rr=await fetch(base+'/rest/v1/rooms?select=id,patient_id,room_number',{headers});
 const rooms=await rr.json(); if(!rr.ok)throw Error('Room read failed');
 for(const [id,label,source] of expected){
  const room=rooms.find(r=>r.id===id&&r.room_number===label); if(!room)throw Error('Expected exact synthetic room missing');
  const res=await fetch(base+'/rest/v1/rpc/get_school_teaching_mar',{method:'POST',headers,body:JSON.stringify({p_patient_id:room.patient_id,p_room_id:id})});const value=await res.json();
  if(!res.ok || value.status!=='ready'||value.source!==source||value.events.length!==1||value.events[0].medicationName!==`Synthetic teaching marker ${label}`)throw Error('Teaching source/marker mismatch for '+label);
  if(value.events.some(e=>'assignmentId'in e||'assignment_id'in e||'orderId'in e||'order_id'in e))throw Error('Attempt/order identifiers leaked');
  checks++;
 }
 const wrong=await fetch(base+'/rest/v1/rpc/get_school_teaching_mar',{method:'POST',headers,body:JSON.stringify({p_patient_id:rooms.find(r=>r.id===50).patient_id,p_room_id:53})});
 if(wrong.status!==403)throw Error('Patient mismatch allowed');checks++;
 console.log('PASS',key,'seven exact teaching stages, source precedence, and patient mismatch');
}
console.log('Teaching MAR REST:',checks,'checks passed');
