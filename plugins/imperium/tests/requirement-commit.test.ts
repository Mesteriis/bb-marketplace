import { expect,it,vi,afterEach } from "vitest";
import { RUN_REQUIREMENTS_EXAMPLES } from "./support/requirements-examples.ts";
import * as views from "../src/core/application/view/pipeline-read.ts";
import * as projects from "../src/adapters/bb/project-handoff.ts";
import * as branches from "../src/adapters/bb/request-branch.ts";
import { pipelineReads } from "../src/adapters/bb/rpc-pipeline.ts";

afterEach(()=>vi.restoreAllMocks());
it("просмотр коммита берёт только разрешённую ссылку, повторно сверяет её после чтения",async()=>{
  let allowed=true;
  let mode="snapshot";
  const target={hostId:"host",repository:"repo",request:"mine"};
  const sha="a".repeat(40);
  const proof={sha,subject:"Поиск",parent:null,files:["search.ts"],truncated:false};
  const readProofCommit=vi.fn(async()=>({ok:true,value:proof}));
  vi.spyOn(views,"readRunView").mockImplementation((r,id,can)=>id==="mine" && can("p")?{requirements:{...RUN_REQUIREMENTS_EXAMPLES[1].requirements,mode},cards:[],run:{runId:id}} as never:undefined);
  vi.spyOn(projects,"choicePlace").mockResolvedValue({target} as never);
  vi.spyOn(branches,"createRequestBranch").mockReturnValue({readProofCommit} as never);
  const ctx={storage:{uow:{read:(fn:Function)=>fn({})}},clock:{now:()=>1}};
  const read=pipelineReads(ctx as never,()=>allowed)["view.run"] as (input:unknown)=>Promise<unknown>;
  const input={runId:"mine",proofKey:"whole-h-1"};
  for(const bad of [{...input,runId:"other"},{...input,proofKey:"other"},{...input,sha},{...input,proofKey:sha}]){
    expect(await read(bad)).toMatchObject({ok:false});
  }
  mode="live";
  for(const proofKey of ["whole-h-1","summary:result","summary:checked"]){
    expect(await read({...input,proofKey})).toEqual({ok:false,code:"not_found"});
  }
  mode="snapshot";
  expect(readProofCommit).not.toHaveBeenCalled();
  expect(await read(input)).toEqual({ok:true,value:proof});
  expect(readProofCommit).toHaveBeenCalledWith(target,sha);
  expect(await read({...input,proofKey:"summary:checked"})).toEqual({ok:true,value:proof});
  const result={...proof,sha:"b".repeat(40)};
  readProofCommit.mockResolvedValueOnce({ok:true,value:result});
  expect(await read({...input,proofKey:"summary:result"})).toEqual({ok:true,value:result});
  expect(readProofCommit).toHaveBeenLastCalledWith(target,result.sha);
  readProofCommit.mockImplementationOnce(async()=>{allowed=false;return {ok:true,value:proof};});
  expect(await read(input)).toEqual({ok:false,code:"not_found"});
});
