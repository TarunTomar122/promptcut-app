export type SpeechProgress = { file: string; message: string };

export async function readLines<T>(project: string, request: { files: string[] } | { timeline: true; wordsOnly?: boolean } | { levels: true }, signal: AbortSignal, progress: (p: SpeechProgress) => void) {
  const res = await fetch('/api/plugins/autocut/projects/' + encodeURIComponent(project) + '/review-lines', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request), signal,
  });
  if (!res.ok || !res.body) throw new Error('levels' in request ? 'Couldn’t start audio analysis. Check that Auto Cut is enabled.' : 'Couldn’t start speech search. Check that Auto Cut is enabled.');
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) throw new Error('levels' in request ? 'Audio analysis stopped. Try again.' : 'Search was interrupted. Try again to resume from the saved recordings.');
      buffer += part.value;
      const events = buffer.split('\n');
      buffer = events.pop()!;
      for (const event of events) {
        const data = JSON.parse(event);
        if (data.error) throw new Error(data.error);
        if (data.result) return data.result as T;
        if (data.progress) progress(data.progress);
      }
    }
  } finally { void reader.cancel().catch(() => {}); }
}
