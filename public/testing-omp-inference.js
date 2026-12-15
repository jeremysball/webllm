import {createOmpK2Provider,ompModelBaseURL} from './components/omp-provider/k2.ts';
import {fixtureText} from './inference-contract.js';

const expected = 'blue';
const name = 'record_color';
const fixture = {
  model:'k2', messages:[{role:'user',content:fixtureText['omp-tool']}],
  max_tokens:64, temperature:0, seed:42, tool_choice:'required',
  tools:[{type:'function',function:{name,description:'Record a public fixture color.',
    parameters:{type:'object',properties:{color:{type:'string',enum:[expected]}},
      required:['color'],additionalProperties:false}}}],
};

function isExpected(call) {
  if (call?.name !== name || typeof call.arguments !== 'string') return false;
  try {
    const args = JSON.parse(call.arguments);
    return args !== null && Object.keys(args).length === 1 && args.color === expected;
  } catch { return false; }
}

// Test the engine adapter and the real SSE framing. This fixture validates
// the model's proposed call as data; it never runs an OMP tool.
export async function testOmpInference(engine, signal) {
  const fetchLocal = createOmpK2Provider(engine);
  const request = async stream => {
    const response = await fetchLocal(new Request(`${ompModelBaseURL}/chat/completions`,{
      signal,method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({...fixture,stream,...(stream && {stream_options:{include_usage:true}})}),
    }));
    if (!response.ok) throw new Error('OMP provider rejected fixture');
    return response;
  };
  const plain = await (await request(false)).json();
  const choice = plain.choices?.[0];
  const calls = choice?.message?.tool_calls ?? [];
  const start = performance.now();
  const response = await request(true);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const streaming = new Map();
  let first, stop, done = false, frames = 0, pending = '';
  try {
    for (;;) {
      signal.throwIfAborted();
      const part = await reader.read();
      if (part.done) break;
      pending += part.value;
      if (pending.length > 65_536) throw new Error('OMP fixture framing limit');
      let end;
      while ((end = pending.indexOf('\n\n')) >= 0) {
        const frame = pending.slice(0,end);
        pending = pending.slice(end + 2);
        if (done || !frame.startsWith('data: ') || ++frames > 512) throw new Error('Invalid OMP fixture frame');
        if (frame === 'data: [DONE]') { done = true; continue; }
        const update = JSON.parse(frame.slice(6)).choices?.[0];
        stop = update?.finish_reason ?? stop;
        for (const delta of update?.delta?.tool_calls ?? []) {
          first ??= performance.now() - start;
          const call = streaming.get(delta.index) ?? {name:'',arguments:''};
          call.name += delta.function?.name ?? '';
          call.arguments += delta.function?.arguments ?? '';
          streaming.set(delta.index,call);
        }
      }
    }
  } finally { await reader.cancel().catch(() => {}); }
  const plainMatches = choice?.finish_reason === 'tool_calls' && calls.length === 1 && isExpected(calls[0].function);
  const streamMatches = stop === 'tool_calls' && streaming.size === 1 && isExpected(streaming.get(0));
  return {transport:'browser-omp-provider', coldLabel:'fresh-engine', warmLabel:'reused-engine',
    plainMatches,streamMatches,
    parity:plainMatches && streamMatches && done && pending === '',done,frames,
    firstToolDeltaMs:first === undefined ? null : Math.round(first),
    promptTokens:plain.usage.prompt_tokens, generatedTokens:plain.usage.completion_tokens};
}
