const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const React = require("react");
const {act,create} = require("react-test-renderer");
const ts = require("typescript");
const path = require("node:path");
const OpenAI = require("openai");
global.IS_REACT_ACT_ENVIRONMENT = true;

const repo = path.resolve(__dirname, "../..");
// Load application TypeScript with only platform dependencies replaced. The
// provider's cancellation logic and OpenAI SDK are not mocked.
function load(file, dependencies) {
  const fullPath = path.join(repo, file);
  const compiled = ts.transpileModule(fs.readFileSync(fullPath, "utf8"), {
    fileName: fullPath,
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  const requireDependency = id => Object.hasOwn(dependencies, id) ? dependencies[id] : require(id);
  new Function("require", "module", "exports", compiled)(requireDependency, mod, mod.exports);
  return mod.exports;
}

const { createOpenAIClient } = load("context/language-model/openai.ts", {
  "expo/fetch": { fetch: globalThis.fetch },
  "./types": {},
});
const sleep=n=>new Promise(r=>setTimeout(r,n));
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}
async function bounded(p,label){
 let timer;
 try {return await Promise.race([p,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("Timed out: "+label)),2700)})]);}
 finally{clearTimeout(timer);}
}
const evt=t=>`data: ${JSON.stringify({id:"test",object:"chat.completion.chunk",created:1,model:"fixture",choices:[{index:0,delta:{content:t},finish_reason:null}]})}\n\n`;
(async()=>{
 let n=0, requests=[], closures=[];
 const arrived=[deferred(),deferred(),deferred()], closed=[deferred(),deferred(),deferred()];
 const server=http.createServer((req,res)=>{
  if(req.method==="GET" && req.url==="/v1/models"){res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({object:"list",data:[]}));return;}
  const idx=n++;
  if(idx>=3){res.writeHead(500).end();return;}
  req.setEncoding("utf8");let body="";
  req.on("data",x=>body+=x);
  res.on("close",()=>{closures[idx]=!res.writableEnded;closed[idx].resolve();});
  req.on("end",()=>{
   requests[idx]={path:req.url,body:JSON.parse(body)};
   arrived[idx].resolve();
   if(idx>0){res.writeHead(200,{"content-type":"text/event-stream"});res.write(evt(idx===1?"first":"finished"));}
   if(idx===2)res.end("data: [DONE]\n\n");
  });
 });
 await new Promise((ok,fail)=>{server.once("error",fail);server.listen(0,"127.0.0.1",ok);});
 let tree;
 try {
  const baseURL="http://127.0.0.1:"+server.address().port+"/v1";
  const client=createOpenAIClient(new OpenAI({baseURL,apiKey:"loopback-fixture",fetch:globalThis.fetch,timeout:5000}));
  const definition={settings:["modelKey"],connectWith:["modelKey"],connect:async()=>client};
  const { LanguageModelProvider, useLLM } = load("context/language-model/index.tsx", {
    "@react-native-async-storage/async-storage": { getItem: async () => "Llama", setItem: async () => {} },
    "./providers": { LanguageModelDefinitions: { Llama: definition } },
    "./settings": { useLanguageModelSettings: () => ({ loaded: true, values: { modelKey: "fixture", parameters: {} } }) },
    "./types": { LanguageModelTypes: ["Llama"] },
    "./llama": {},
  });
  let value;
  function Child(){value=useLLM();return null;}
  await act(async()=>{tree=create(React.createElement(LanguageModelProvider,null,React.createElement(Child)));});
  await act(async()=>{await sleep(340);});
  assert.equal(value.ready,true);
  for (const [idx,root] of ["before","during","after"].entries()){
   const chunks=[], gotFirst=deferred();
   let done;
   const messages=[{id:root,role:"user",root,content:root}];
   await act(async()=>{done=value.prompt(messages,part=>{chunks.push(part);gotFirst.resolve();},root);});
   await act(async () => {
    await bounded(arrived[idx].promise, root+" arrival");
    if(idx>0) await bounded(gotFirst.promise, root+" first chunk");
   });
   if(idx<2){
    await act(async()=>{await value.stopForChat("not-"+root);});
    await sleep(100);
    assert.equal(closures[idx],undefined,"wrong chat was aborted");
    await act(async()=>{await value.stopForChat(root);await bounded(done,root+" provider completion");});
    await bounded(closed[idx].promise,root+" peer closed");
    assert.equal(closures[idx],true);
   } else {
    await act(async()=>{await bounded(done,"next chat completion");});
   }
   assert.deepEqual(chunks,idx===0?[]:idx===1?["first"]:["finished"]);
   assert.equal(requests[idx].path,"/v1/chat/completions");assert.equal(requests[idx].body.messages[0].content,root);
  }
  assert.equal(n,3,"cancelled requests must not be retried");
  console.log("Actual provider + OpenAI SDK 5.23.2 + Node fetch/local HTTP: peer closed before headers and during SSE; wrong chat unaffected; next generation completed; no retries.");
 } finally {
  if(tree)await act(async()=>tree.unmount());
  server.closeAllConnections();
  await new Promise(r=>server.close(r));
 }
})().catch(err=>{console.error(err);process.exitCode=1;});
