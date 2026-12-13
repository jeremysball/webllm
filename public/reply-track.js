// The model reports complete snapshots. Keep offsets and arrival times for
// the current answer only. Rewrites must never replay discarded text.
export function newTrack() {
  return { text: '', events: [], origin: undefined, duration: 0 };
}

export function record(track, text, now) {
  if (text === track.text) return;
  if (!text.startsWith(track.text)) Object.assign(track, newTrack());
  if (!text) return;
  track.origin ??= now - 100;
  const at = Math.max(0, Math.floor(now - track.origin));
  const tail = text.slice(track.text.length);
  track.text = text;
  track.duration = at + 650;
  const last = track.events.at(-1);
  const len = Array.from(tail).length;
  if (last && at - last.at < 25) {
    last.len += len;
    last.end = text.length;
  } else {
    track.events.push({at, len, end: text.length});
  }
  // Bound the replay index even for very long or very fast streams.
  if (track.events.length > 4096) {
    const compact = [];
    for (let i = 0; i < 2048; i += 2) {
      const first = track.events[i], second = track.events[i + 1];
      compact.push({...second, len:first.len + second.len});
    }
    track.events.splice(0, 2048, ...compact);
  }
}

export function activeRange(events, time) {
  let left = 0, right = events.length;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (events[mid].at <= time) left = mid + 1;
    else right = mid;
  }
  let first = left;
  while (first && time - events[first - 1].at < 590) first--;
  return {first, end:left};
}
