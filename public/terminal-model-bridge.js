const encoder = new TextEncoder();
const readParameters = {type:'object',properties:{path:{type:'string'}}, required:['path'],additionalProperties:false};
const readTool = {type:'function', function:{name:'read',description:'Read one project-relative text file inside the guest snapshot.', parameters:readParameters}};
const require = (ok,error) => {if(!ok) throw new Error(error)};
const choices = reply => {
  const c=reply?.choices?.[0];
  require(c?.finish_reason==='stop' && typeof c.message?.content==='string' && !c.message.tool_calls?.length,'Browser K2 did not complete valid OMP output.');
  return c;
};
export function createOMPReadBridge(model, paths, {retain=async()=>{},progress=()=>{}, signal}) {
  let phase=0, expectedCall;
  function readCall(message) {
    let args;
    try { args=JSON.parse(message?.function?.arguments); } catch {}
    require(message?.type==='function' && message.function.name==='read' && args?.path && Object.keys(args).length===1 &&
      paths.has(args.path) && typeof message.id==='string' && /^[A-Za-z0-9_-]{1,32}$/.test(message.id), 'Read is not anchored to a selected file.');
    return {id:message.id,path:args.path};
  }
  return async ompRequest=>{
    signal?.throwIfAborted();
    const messages=ompRequest?.messages;
    const tools=ompRequest?.tools;
    require(Array.isArray(messages) && messages.length>0 && messages.length<=16 &&
      messages.every(m=>['system','developer','user','assistant','tool'].includes(m?.role) && !m.function_call), 'Unrecognized OMP message history.');
    const advertised=tools?.[0];
    require(Array.isArray(tools) && tools.length===1 && advertised?.type==='function' &&
      advertised.function?.name==='read' && advertised.function.parameters?.properties?.path?.type==='string', 'Expected only OMP read tool.');
    require(phase===0||phase===2,'OMP tool round trip is out of order.');
    const first=phase===0;
    phase += 1;
    const currentTurn=messages.slice(messages.findLastIndex(m=>m.role==="user"));
    const calls=currentTurn.flatMap(m=>m.role==='assistant'?m.tool_calls??[]:[]);
    const results=currentTurn.filter(m=>m.role==='tool');
    if(first) require(!calls.length&&!results.length,'Unexpected initial OMP history.');
    else {
      require(calls.length===1 && results.length===1,'Expected a single guest read result.');
      const actual=readCall(calls[0]);
      require(actual.id===expectedCall.id && actual.path===expectedCall.path && results[0].tool_call_id===expectedCall.id,
        'OMP replay does not match the original read call.');
      progress({kind:'result',label:'Guest read',value:{path:actual.path}});
    }
    const parameters={messages:[...messages, {role:'user',content:first
      ? 'Choose exactly one file to read from the user request, using the supplied JSON tool-call form. Use the relative project path. Do not answer until the read result is returned.'
      : 'Answer the original user request using the guest read result. Follow its output format exactly. If the user asks for exact text or a specific value only, return that text or value alone, with no extra formatting, prefix, or explanation.'}],
      stream:false, max_tokens:256, temperature:0, seed:42, parallel_tool_calls:false};
    if(first) parameters.response_format={type:'json_schema',json_schema:{name:'read_call',strict:true,schema:{
      type:'object',properties:{id:{type:'string',pattern:'^[A-Za-z0-9_-]{1,32}$'},name:{type:'string',enum:['read']},arguments:readParameters},
      required:['id','name','arguments'],additionalProperties:false}}};
    else Object.assign(parameters,{tools:[readTool],tool_choice:'none'});
    await retain({kind:'request',first,ompRequest,parameters});
    progress({kind:'phase',label:first?'K2 selecting a guest read':'K2 answering from the guest'});
    const response=await model.createChatCompletion({...parameters,abortSignal:signal});
    await retain({kind:'response',first,response});
    signal?.throwIfAborted();
    const c=choices(response);
    const {reasoning_content}=c.message;
    if(reasoning_content) progress({kind:'reasoning',label:'Model reasoning',value:reasoning_content});
    const base={id:response.id??'omp-local-k2',object:'chat.completion.chunk',created:response.created??0,model:'k2'};
    let delta={role:'assistant',content:c.message.content};
    if(first) {
      let json;
      try {json=JSON.parse(c.message.content)} catch {}
      require(json && Object.keys(json).length===3,'Invalid generated read call.');
      const call={id:json.id,type:'function',function:{name:json.name,arguments:JSON.stringify(json.arguments)}};
      expectedCall=readCall(call);
      progress({kind:'call',label:'OMP read',value:{path:expectedCall.path}});
      delta={role:'assistant',content:null,tool_calls:[{...call,index:0}]};
    } else require(delta.content.length>0,'K2 returned an empty final answer.');
    phase=first?2:0;
    const chunks=[{...base,choices:[{index:0,delta,finish_reason:null}]},{...base,choices:[{index:0,delta:{},finish_reason:first?'tool_calls':c.finish_reason}]}];
    return encoder.encode(chunks.map(chunk=>'data: '+JSON.stringify(chunk)+'\n\n').join('')+'data: [DONE]\n\n');
  };
}
