import { expect, it, vi } from "vitest"
import { streamText, stepCountIs, tool } from "ai"
import { z } from "zod"
import { compatibleLanguageModel, compatibleError, compatibleHistory } from "./runtime"
const config = { id: "openai:test", baseUrl: "http://localhost:1234/v1/", apiKey: "synthetic-secret" }
function response(deltas: unknown[], finish_reason = "stop") {
 const chunks = [...deltas.map(delta=>({id:"s",object:"chat.completion.chunk",created:1,model:"test",choices:[{index:0,delta,finish_reason:null}]})),{id:"s",object:"chat.completion.chunk",created:1,model:"test",choices:[{index:0,delta:{},finish_reason}]}]
 return new Response(chunks.map(c=>`data: ${JSON.stringify(c)}\n\n`).join("")+"data: [DONE]\n\n",{headers:{"content-type":"text/event-stream"}})
}
it("streams exact model and forbids redirects without exposing the key in messages",async()=>{
 const fetcher=vi.fn(async()=>response([{role:"assistant",content:"Hello"},{content:" world"}]))
 const result=streamText({model:compatibleLanguageModel(config,"custom/model",fetcher),prompt:"synthetic",maxRetries:0})
 expect(await result.text).toBe("Hello world")
 const [url,init]=fetcher.mock.calls[0] as unknown as [string,RequestInit]
 expect(String(url)).toBe("http://localhost:1234/v1/chat/completions")
 expect(init.redirect).toBe("error")
 const body=JSON.parse(String(init.body));expect(body.model).toBe("custom/model");expect(JSON.stringify(body)).not.toContain(config.apiKey)
})
it("executes one tool and streams its follow-up answer",async()=>{
 const execute=vi.fn(async({value}:{value:number})=>({value:value+1}))
 const fetcher=vi.fn().mockResolvedValueOnce(response([{role:"assistant",tool_calls:[{index:0,id:"call",type:"function",function:{name:"increment",arguments:'{"value":2}'}}]}],"tool_calls")).mockResolvedValueOnce(response([{role:"assistant",content:"3"}]))
 const result=streamText({model:compatibleLanguageModel(config,"test",fetcher),prompt:"increment",tools:{increment:tool({inputSchema:z.object({value:z.number()}),execute})},stopWhen:stepCountIs(3),maxRetries:0})
 expect(await result.text).toBe("3");expect(execute).toHaveBeenCalledTimes(1)
 expect(JSON.parse(fetcher.mock.calls[1][1].body).messages.some((m:any)=>m.role==="tool"&&m.content.includes('3'))).toBe(true)
})
it("propagates abort to the network request",async()=>{
 const abort=new AbortController();let started!:()=>void;const ready=new Promise<void>(resolve=>started=resolve)
 const fetcher:typeof fetch=async(_url,init)=>new Promise((_resolve,reject)=>{started();init?.signal?.addEventListener("abort",()=>reject(new DOMException("Aborted","AbortError")),{once:true})})
 const result=streamText({model:compatibleLanguageModel(config,"test",fetcher),prompt:"test",abortSignal:abort.signal,maxRetries:0})
 const consume=(async()=>{try{for await(const _ of result.fullStream){}}catch{}})();await ready;abort.abort();await consume;expect(abort.signal.aborted).toBe(true)
})
it("redacts authentication and echoed bearer errors",async()=>{
 let failure:unknown
 const result=streamText({model:compatibleLanguageModel(config,"test",async()=>new Response(JSON.stringify({error:{message:config.apiKey}}),{status:401,headers:{"content-type":"application/json"}})),prompt:"test",maxRetries:0,onError:({error})=>{failure=error}})
 for await(const _ of result.fullStream){}
 expect(compatibleError(failure,config.apiKey)).toContain("Проверьте ключ")
 expect(compatibleError(new Error('Bearer '+config.apiKey),config.apiKey)).not.toContain(config.apiKey)
})
it("converts foreign history to source text without foreign native sessions or tool calls",()=>{
 const history=compatibleHistory([{role:"assistant",metadata:{provider:"kimi",sessionId:"session_foreign"},parts:[{type:"text",text:"answer"},{type:"tool-x",toolCallId:"foreign",input:{secret:"input"},output:{ok:true}}]},{role:"user",content:"question"}])
 expect(history).toHaveLength(2);expect(JSON.stringify(history)).not.toContain("session_foreign");expect(JSON.stringify(history)).not.toContain('"toolCallId"');expect(history[1]).toEqual({role:"user",content:"question"})
})
it("reads image attachments from pipeline data-image parts and legacy data-URL file parts",()=>{
 const history=compatibleHistory([
  {role:"user",parts:[{type:"text",text:"new"},{type:"data-image",data:{base64Data:"AA==",mediaType:"image/png"}}]},
  {role:"user",parts:[{type:"text",text:"old"},{type:"file",mediaType:"image/png",url:"data:image/png;base64,BB=="}]},
 ])
 const latest=compatibleHistory([
  {role:"user",parts:[{type:"text",text:"new"},{type:"data-image",data:{base64Data:"AA==",mediaType:"image/png"}}]},
 ])
 expect(latest[0]).toMatchObject({role:"user",content:[{type:"text",text:"new"},{type:"image",image:"data:image/png;base64,AA==",mediaType:"image/png"}]})
 expect(history[1]).toMatchObject({role:"user",content:[{type:"text",text:"old"},{type:"image",image:"data:image/png;base64,BB=="}]})
})
it("sends images only with the latest user message; earlier ones become a note",()=>{
 const history=compatibleHistory([
  {role:"user",parts:[{type:"text",text:"look"},{type:"data-image",data:{base64Data:"AA==",mediaType:"image/png"}}]},
  {role:"assistant",parts:[{type:"text",text:"seen"}]},
  {role:"user",parts:[{type:"data-image",data:{base64Data:"CC==",mediaType:"image/jpeg"}},{type:"data-image",data:{base64Data:"DD==",mediaType:"image/jpeg"}}]},
  {role:"assistant",parts:[{type:"text",text:"ok"}]},
  {role:"user",parts:[{type:"text",text:"now text only"}]},
 ])
 expect(JSON.stringify(history)).not.toContain('"type":"image"')
 expect(history[0]).toEqual({role:"user",content:"look\n[В этом сообщении было изображение; повторно не передаётся]"})
 expect(history[2]).toEqual({role:"user",content:"[В этом сообщении было изображений: 2; повторно не передаются]"})
 expect(history[4]).toEqual({role:"user",content:"now text only"})
})
it("explains an image refusal from a text-only server instead of «HTTP 500»",()=>{
 const failure=Object.assign(new Error("Internal Server Error"),{statusCode:500,responseBody:'{"error":{"code":500,"message":"image input is not supported - hint: if this is unexpected, you may need to provide the mmproj","type":"server_error"}}'})
 expect(compatibleError(failure)).toContain("не видит картинки")
 expect(compatibleError(Object.assign(new Error("boom"),{statusCode:502}))).toContain("HTTP 502")
})
it("SDK UI stream finishes with partial text after abort when reader keeps draining",async()=>{
 const abort=new AbortController();let persisted:any
 const fetcher:typeof fetch=async(_url,init)=>new Response(new ReadableStream({start(controller){
  const chunk={id:"s",object:"chat.completion.chunk",created:1,model:"test",choices:[{index:0,delta:{role:"assistant",content:"partial answer"},finish_reason:null}]}
  controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\n`))
  init?.signal?.addEventListener("abort",()=>controller.error(new DOMException("Aborted","AbortError")),{once:true})
 }}),{headers:{"content-type":"text/event-stream"}})
 const result=streamText({model:compatibleLanguageModel(config,"test",fetcher),prompt:"test",abortSignal:abort.signal,maxRetries:0})
 const reader=result.toUIMessageStream({onFinish:({responseMessage})=>{persisted=responseMessage}}).getReader()
 while(true){const {done,value}=await reader.read();if(done)break;if(value.type==="text-delta")abort.abort()}
 expect(persisted.parts.some((p:any)=>p.type==='text'&&p.text==='partial answer')).toBe(true)
})
it("uses real localhost HTTP with exact auth/path/model and closes the server", async()=>{
 const {createServer}=await import("node:http")
 const requests:Array<{path:string|undefined;auth:string|undefined;body:any}>=[]
 const server=createServer(async(req,res)=>{
  let body="";for await(const chunk of req)body+=chunk
  requests.push({path:req.url,auth:req.headers.authorization,body:body?JSON.parse(body):null})
  if(req.url==='/v1/models'){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({data:[{id:'localhost/model'}]}));return}
  res.writeHead(200,{'content-type':'text/event-stream'})
  res.end(await response([{role:'assistant',content:'LOCAL_SYNTHETIC_OK'}]).text())
 })
 await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
 try{
  const address=server.address();if(!address||typeof address==='string')throw Error('Missing ephemeral port')
  const baseUrl=`http://127.0.0.1:${address.port}/v1`
  const discovery=await fetch(baseUrl+'/models',{headers:{Authorization:'Bearer synthetic-local-key'}})
  expect((await discovery.json()).data[0].id).toBe('localhost/model')
  const result=streamText({model:compatibleLanguageModel({id:'openai:local',baseUrl,apiKey:'synthetic-local-key'},'localhost/model'),prompt:'synthetic probe',maxRetries:0})
  expect(await result.text).toBe('LOCAL_SYNTHETIC_OK')
  expect(requests.map(r=>r.path)).toEqual(['/v1/models','/v1/chat/completions'])
  expect(requests.every(r=>r.auth==='Bearer synthetic-local-key')).toBe(true)
  expect(requests[1].body.model).toBe('localhost/model')
 }finally{server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))}
})
