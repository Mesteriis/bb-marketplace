import {pathToFileURL} from 'node:url';
const m = await import(pathToFileURL(process.argv[2] ?? process.cwd()+'/src/core/storage/migrate.ts'));
const results = [];
const def=(logical, version,group='additive')=>({logical,version,group,statements:[m.schemaVersionStatement(version)]});
const a=def('0001',1), b=def('0010',2,'breaking'), lock=m.parseMigrationLock(m.buildMigrationLock([a]));
for(const defs of [[a,b],[def('x',1)],[def('1000',1)],[{...a, statements:['A;B']}],[{...a,statements:[]}],[],[b],[{...a, statements:['SELECT 1',...a.statements]}],[a,a],[a,b,def('0001',3)],[a,def('0101',2),def('0100',3)],[a,def('0100',0)],[a,def('0100',4)], [{...a,logical:'bad',statements:['A;B']}], [a,{...a,statements:['A;B']}], [b,b]]) results.push(m.verifyMigrationLock(defs,lock));
for(const initial of ['empty','existing','newer','invalid','expired','permit','quarantine','modified','failed','duplicate','multi','duplicate+invalid','multi+invalid','duplicate+multi','duplicate+multi+invalid+expired','invalid+expired','duplicate+expired','multi+expired']){
let version=initial==='empty'?0:initial==='newer'?8:1; const trace=[];
const port={get(sql){trace.push(['get',sql]);if(sql.includes('sqlite_master'))return sql.includes("name='meta'")&&version?{present:1}:undefined;if(sql.includes('schema_version')) return {value:initial.includes('invalid')?'bad':String(version)};},all(sql){trace.push(['all',sql]); if(sql.includes('pragma'))return [{name:'key'},{name:'value'}];return Object.entries({backup_verified_for_version:'2',backup_last_sha256:'a',backup_last_file:'f',backup_last_verified_at:'0'}).map(([key,value])=>({key,value}));},run(sql){trace.push(['run',sql]);}};
const host={appliedCount(){trace.push(['count']);return version?1:0},apply(sql){trace.push(['apply',sql]);if(['modified','failed'].includes(initial))throw new m.MigrationHostRejected(initial,'refused');version=sql.length;}};
const next = initial.includes('duplicate') ? a : b;
const defs = [a, initial.includes('multi') ? {...next, statements:['A; B']} : next];
const now=()=>{trace.push(['now']);return initial.includes('expired')?86400001:initial==='quarantine'?NaN:0};
results.push([initial,m.blockedBreakingGroup(defs,host,{reader:port,now,holdBreaking:false}),m.runMigrations({defs,host,port,now,holdBreaking:false}),version,trace]);
}
for(const sql of ["SELECT ';';","SELECT 1; SELECT 2","-- hi\nSELECT 1; /* ok */","CREATE TRIGGER t AFTER INSERT ON a BEGIN SELECT CASE WHEN 1 THEN 2 END; END;","CREATE TRIGGER t AFTER INSERT ON a BEGIN SELECT 1;"])results.push([sql,m.isSingleStatement(sql)]);
console.log(JSON.stringify(results, null, 2));
