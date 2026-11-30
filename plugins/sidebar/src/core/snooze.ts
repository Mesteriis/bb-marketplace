export function branchDeadlines(rows: readonly {id:string;parentThreadId:string|null}[], saved:Record<string,number>) {
 const deadlines=new Map<string,number>();
 const children=new Map<string,string[]>();
 for(const row of rows){
  if(row.parentThreadId===null)continue;
  const siblings=children.get(row.parentThreadId)??[];
  siblings.push(row.id);
  children.set(row.parentThreadId,siblings);
 }
 for(const [root,until] of Object.entries(saved).sort((a,b)=>b[1]-a[1])){
  const pending=[root];
  while(pending.length){
   const id=pending.pop()!;
   if(deadlines.has(id))continue;
   deadlines.set(id,until);
   for(const child of children.get(id)??[])pending.push(child);
  }
 }
 return deadlines;
}
