// Intersect service-role report rows with the current authorizations, including
// after a long-running timeline read. A failed check cannot fall back to raw rows.
export async function eligibleRows<T extends {id:string}>(rows:T[],
  read:(ids:string[])=>PromiseLike<{data:unknown;error:unknown}>):Promise<T[]> {
  const ids=Array.from(new Set(rows.map(r=>r.id)));
  const keep=new Set<string>();
  for(let i=0;i<ids.length;i+=250){
    const batch=ids.slice(i,i+250);
    const {data,error}=await read(batch);
    if(error||!Array.isArray(data)||data.some(id=>typeof id!=='string'||!batch.includes(id)))
      throw Error('Report eligibility unavailable');
    for(const id of data)keep.add(id);
  }
  return rows.filter(row=>keep.has(row.id));
}
