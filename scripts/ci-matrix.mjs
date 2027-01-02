import {readFileSync, appendFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
// Source Control builds its stylesheet during tests. Exercise that setup on CI edits.
const TEST_WITH_BB=new Set(['plugins/source-control']);
export function selectPlugins(directories, paths, full=false) {
 const workflowChanged=paths.includes('.github/workflows/ci.yml');
 return directories.filter(dir=>full || (workflowChanged && TEST_WITH_BB.has(dir)) || paths.some(path=>path.startsWith(dir+'/')));
}
// The runner has Node only; a package whose scripts call bun (or bunx) gets Bun installed as well.
export function usesBun(scripts) {
 return Object.values(scripts ?? {}).some(script=>/(^|[\s;&|(])bunx?(\s|$)/.test(script));
}
const MAC=new Set(['launchd-jobs','read-aloud-local','dictation-shortcuts','imperium']);
// Imperium compiles its Rust core in tests and its suite does not fit one job.
const RUST=new Set(['imperium']);
const SHARDS={imperium:5};
export function jobsFor(directory, scripts) {
 const name=directory.split('/')[1];
 const job={directory,runner:MAC.has(name)?'macos-latest':'ubuntu-latest',bun:usesBun(scripts),rust:RUST.has(name)};
 if(TEST_WITH_BB.has(directory)) job.testWithBb=true;
 const count=SHARDS[name] ?? 1;
 return Array.from({length:count},(_,i)=>({...job,shard:count===1?'':`${i+1}/${count}`}));
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
 const dirs=JSON.parse(readFileSync('.bb/plugins.json','utf8')).plugins.map(p=>p.source.replace(/^\.\//,''));
 if(dirs.some(d=>!/^plugins\/[a-z0-9-]+$/.test(d))) throw new Error('Unsafe plugin directory');
 const full=process.env.FULL_AUDIT==='true';
 const base=process.env.BASE_SHA;
 const head=process.env.HEAD_SHA || 'HEAD';
 const paths=base && !/^0+$/.test(base) ? execFileSync('git',['diff','--name-only','--no-renames',base,head],{encoding:'utf8'}).trim().split('\n') : [];
 const include=selectPlugins(dirs,paths,full).flatMap(directory=>jobsFor(directory,JSON.parse(readFileSync(directory+'/package.json','utf8')).scripts));
 const output=`matrix=${JSON.stringify({include})}\nhas_plugins=${include.length>0}\n`;
 if(process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT,output);
 else process.stdout.write(output);
}
