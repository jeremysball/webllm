// Wllama streams answer text and optional reasoning as separate deltas.
export async function completeChat(engine, options, report = () => {}) {
  let answer = '';
  let finish;
  await engine.createChatCompletion({
    ...options, stream: true, return_progress: true, timings_per_token: true,
    onData(chunk) {
      const choice = chunk.choices?.[0];
      const delta = choice?.delta ?? {};
      const reasoningDelta = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : undefined;
      answer += delta.content ?? '';
      finish = choice?.finish_reason ?? finish;
      const phase = delta.content ? 'Writing answer' : reasoningDelta ? 'Thinking' : undefined;
      report({ prompt: chunk.prompt_progress, tokens: chunk.timings?.predicted_n ?? chunk.usage?.completion_tokens,
        run: chunk.run, phase: chunk.phase ?? phase, text: answer, reasoningDelta });
    },
  });
  options.abortSignal?.throwIfAborted();
  if (!finish) throw new Error('The generation stream ended before the model finished.');
  if (!answer.trim()) {
    throw new Error(finish === 'length' ? 'The model reached its token limit before producing an answer.' : 'The model finished without an answer.');
  }
  report({ stopReason: finish });
  return { choices: [{ finish_reason: finish, message: { role: 'assistant', content: answer } }] };
}

// Keep elapsed time moving during initialization, prefill and generation.
export function trackGeneration(label, metrics, activity, { phaseInMetrics = true, showThinking } = {}) {
  const started = performance.now();
  let phase = 'Starting', prompt, tokens, rate, firstToken;
  let firstCount, firstCountTime, run;
  const list = activity.querySelector('ol');
  const eventKinds = {call: 'Tool call', result: 'Tool result', phase: 'Phase', stop: 'Model stop', error: 'Error'};
  const maxRows = 120;
  const maxChars = 4000;
  let reasoningText = '', reasoningBody;
  let disposed = false;
  list.replaceChildren();
  activity.hidden = false;
  activity.open = false;
  function makeRow(text) {
    const row = document.createElement('li');
    if (text) row.textContent = seconds(performance.now() - started) + ' · ' + clip(String(text), 200);
    list.append(row);
    if (list.childElementCount > maxRows) list.firstElementChild.remove();
    return row;
  }
  function log(text) { makeRow(text); }
  function clip(text, limit) {
    return text.length > limit ? text.slice(0, limit) + '… [excerpt]' : text;
  }
  function excerpt(value) {
    if (typeof value === 'string') return clip(value, maxChars);
    try { return clip(JSON.stringify(value, null, 2) ?? '', maxChars); }
    catch { return '[details unavailable]'; }
  }
  function bodyFor(label) {
    const row = makeRow('');
    const details = document.createElement('details');
    details.className = 'generation-detail';
    const summary = document.createElement('summary');
    summary.textContent = seconds(performance.now() - started) + ' · ' + clip(String(label), 160);
    const body = document.createElement('pre');
    details.append(summary, body);
    row.append(details);
    return body;
  }
  function record(kind, label, value) {
    if (disposed) return;
    if (kind === 'reasoning') {
      if (typeof value === 'string') showReasoning(value, false);
      return;
    }
    if (!Object.hasOwn(eventKinds, kind)) return;
    const title = eventKinds[kind] + (typeof label === 'string' && label ? ' · ' + label : '');
    if (value === undefined) log(title);
    else bodyFor(title).textContent = excerpt(value);
  }
  function showReasoning(text, delta) {
    if (!text) return;
    const combined = delta ? reasoningText + text : text;
    const first = !reasoningText;
    reasoningText = clip(combined, maxChars);
    if (showThinking) {
      if (first) showThinking(reasoningText);
    } else reasoningBody ??= bodyFor('Thinking · local model');
  }
  function paintReasoning() {
    if (showThinking && reasoningText) showThinking(reasoningText);
    if (reasoningBody && reasoningBody.textContent !== reasoningText) reasoningBody.textContent = reasoningText;
  }
  function clearReasoning() {
    paintReasoning();
    reasoningBody = undefined;
    reasoningText = '';
  }
  function seconds(ms) { return (ms / 1000).toFixed(1) + ' s'; }
  function runDetail(run) {
    const fields = [run.stage + ' ' + Math.round(run.ms) + ' ms'];
    if (run.capacity) fields.push(run.capacity + ' KV slots');
    if (run.setup) return fields.join(' · ');
    if (run.calls !== undefined) fields.push(run.calls + ' WebNN dispatch' + (run.calls === 1 ? '' : 'es'));
    else fields.push('WebNN dispatch count unavailable');
    if (run.devices?.length) fields.push('Reported device ' + run.devices.join(', '));
    else if (run.calls > 0) fields.push('Device unreported');
    if (run.deviceCacheBytes > 0) fields.push((run.deviceCacheBytes / 1024 ** 2).toFixed(1) + ' MiB KV in WebNN tensors');
    if (run.cacheDevices?.length) fields.push('KV graph device ' + run.cacheDevices.join(', '));
    if (run.cacheReads !== undefined) fields.push(run.cacheReads + ' KV-sized host reads');
    if (run.layerRuns) fields.push(run.layerRuns + ' serial sessions ' + Math.round(run.layersMs) + ' ms · logits head ' + Math.round(run.headMs) + ' ms');
    if (run.hostCacheBytes > 0) fields.push((run.hostCacheBytes / 1024 ** 2).toFixed(1) + ' MiB cache in CPU memory');
    return fields.join(' · ');
  }
  function render() {
    const fields = [label, seconds(performance.now() - started) + ' elapsed'];
    if (phaseInMetrics) fields.push(phase);
    if (prompt?.total > 0) fields.push('Prompt ' + Math.min(prompt.total, (prompt.cache || 0) + (prompt.processed || 0)) + '/' + prompt.total);
    if (tokens !== undefined) fields.push(tokens + ' tokens generated');
    if (Number.isFinite(rate) && rate > 0) fields.push(rate.toFixed(1) + ' tok/s');
    if (firstToken !== undefined) fields.push('First token ' + seconds(firstToken));
    if (run) fields.push(runDetail(run));
    if (run?.steady) fields.push('WebNN decode median ' + Math.round(run.steady.medianMs) + ' ms · ' + run.steady.samples + ' tokens');
    metrics.textContent = fields.join(' · ');
  }
  const timer = setInterval(() => {
    paintReasoning();
    render();
  }, 300);
  log(label);
  render();
  return {
    record,
    phase(value) { if (value !== phase) { phase = value; log(value); render(); } },
    update(data) {
      if (typeof data.reasoning === 'string') showReasoning(data.reasoning, false);
      else if (typeof data.reasoningDelta === 'string') showReasoning(data.reasoningDelta, true);
      if (typeof data.stopReason === 'string') record('stop', data.stopReason);
      if (data.prompt) prompt = data.prompt;
      if (data.run) {
        if (data.run.stage !== run?.stage) log(runDetail(data.run));
        run = data.run;
      }
      // Measure delivered tokens with the same wall clock for every backend.
      // Exclude loading and prompt processing, and ignore repeated final counts.
      if (Number.isFinite(data.tokens) && data.tokens !== tokens) {
        tokens = data.tokens;
        if (tokens > 0) {
          const now = performance.now();
          firstCount ??= tokens;
          firstCountTime ??= now;
          if (now > firstCountTime && tokens > firstCount) rate = 1000 * (tokens - firstCount) / (now - firstCountTime);
        }
      }
      if (firstToken === undefined && (tokens > 0 || data.text || (data.phase === 'Generating' || data.phase === 'Thinking'))) firstToken = performance.now() - started;
      if (data.phase && phase !== data.phase) { phase = data.phase; log(phase); }
      render();
    },
    finish(value) {
      if (disposed) return;
      disposed = true;
      clearInterval(timer);
      clearReasoning();
      if (run?.steady) log('WebNN decode median ' + Math.round(run.steady.medianMs) + ' ms across ' + run.steady.samples + ' tokens');
      if (phase !== value) log(value);
      phase = value; render();
    },
  };
}
