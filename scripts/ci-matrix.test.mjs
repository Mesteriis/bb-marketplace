import {test} from 'node:test';
import assert from 'node:assert/strict';
import {jobsFor, selectPlugins, usesBun} from './ci-matrix.mjs';
const dirs=['plugins/mail','plugins/telegram'];
test('a dependency PR selects only its package',()=>assert.deepEqual(selectPlugins(dirs,['plugins/mail/package-lock.json']),['plugins/mail']));
test('renames select both packages',()=>assert.deepEqual(selectPlugins(dirs,['plugins/mail/a.ts','plugins/telegram/a.ts']),dirs));
test('catalog and workflow edits do not fan out 91 jobs',()=>assert.deepEqual(selectPlugins(dirs,['marketplace.json','.github/workflows/ci.yml']),[]));
test('a CI workflow change exercises the Source Control CSS build once',()=>{
 const packages=['plugins/mail','plugins/source-control','plugins/imperium'];
 assert.deepEqual(selectPlugins(packages,['.github/workflows/ci.yml']),['plugins/source-control']);
 assert.deepEqual(selectPlugins(packages,['.github/workflows/ci.yml','plugins/source-control/README.md','plugins/mail/a.ts']),['plugins/mail','plugins/source-control']);
 assert.deepEqual(selectPlugins(packages,['marketplace.json','.github/workflows/release.yml']),[]);
});
test('only Source Control needs the BB CLI in its test environment',()=>{
 const scripts={test:'vitest run',build:'bb plugin build'};
 assert.equal(jobsFor('plugins/source-control',scripts)[0].testWithBb,true);
 assert.ok(!jobsFor('plugins/mail',scripts)[0].testWithBb);
 assert.ok(jobsFor('plugins/imperium',scripts).every(job=>!job.testWithBb));
});
test('full audit selects all packages',()=>assert.deepEqual(selectPlugins(dirs,[],true),dirs));
test('a package whose scripts call bun needs Bun on the runner',()=>{
 assert.equal(usesBun({test:'bun test tests',check:'npm run typecheck && npm test'}),true);
 assert.equal(usesBun({check:'npm run typecheck&&bun run test'}),true);
 assert.equal(usesBun({test:'node a.mjs && bunx tsc'}),true);
});
test('a package that never calls bun does not get it',()=>{
 assert.equal(usesBun({build:'bb plugin build',test:'vitest run',bundle:'node scripts/bundle.mjs --bun-types'}),false);
 assert.equal(usesBun({test:'node scripts/bun.mjs'}),false);
 assert.equal(usesBun(undefined),false);
});
test('an ordinary package is one Linux job without a shard',()=>assert.deepEqual(jobsFor('plugins/mail',{test:'vitest run'}),[
 {directory:'plugins/mail',runner:'ubuntu-latest',bun:false,rust:false,shard:''}]));
test('a macOS package stays one job',()=>assert.deepEqual(jobsFor('plugins/launchd-jobs',{}),[
 {directory:'plugins/launchd-jobs',runner:'macos-latest',bun:false,rust:false,shard:''}]));
test('Imperium runs on macOS with Rust in five shards',()=>{
 const jobs=jobsFor('plugins/imperium',{test:'vitest run'});
 assert.deepEqual(jobs.map(job=>job.shard),['1/5','2/5','3/5','4/5','5/5']);
 assert.ok(jobs.every(job=>job.directory==='plugins/imperium'&&job.runner==='macos-latest'&&job.rust===true));
});
