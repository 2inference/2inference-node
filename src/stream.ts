import { ProtocolError, record } from './errors.js';

type Frame = { name: string; data: Record<string, unknown> };
type Decode<T> = (frame: Frame) => { item: T; done: boolean };

async function* lines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const pieces: string[] = [];
  let afterCR = false;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for await (const bytes of body) {
    const chunk = decoder.decode(bytes, { stream: true });
    if (!chunk) continue;
    let start = afterCR && chunk.startsWith('\n') ? 1 : 0;
    afterCR = chunk.endsWith('\r');
    for (let i = start; i < chunk.length; i++) {
      if (chunk[i] !== '\r' && chunk[i] !== '\n') continue;
      pieces.push(chunk.slice(start, i));
      yield pieces.join('');
      pieces.length = 0;
      if (chunk[i] === '\r' && chunk[i + 1] === '\n') i++;
      start = i + 1;
    }
    if (start < chunk.length) pieces.push(chunk.slice(start));
  }
  decoder.decode();
  if (pieces.length) yield pieces.join('');
}

/** A single-use SSE response. Abort via controller, or break out of a for-await loop. */
export class Stream<T> implements AsyncIterable<T> {
  private used = false;
  constructor(
    readonly controller: AbortController,
    private readonly iterate: () => AsyncGenerator<T>,
  ) {}

  [Symbol.asyncIterator](): AsyncGenerator<T> {
    if (this.used) throw new ProtocolError('This stream has already been consumed');
    this.used = true;
    return this.iterate();
  }
}

export function events<T>(response: Response, controller: AbortController, decode: Decode<T>): Stream<T> {
  const body = response.body;
  if (
    !body ||
    response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'text/event-stream'
  ) {
    controller.abort();
    throw new ProtocolError('Expected text/event-stream');
  }
  return new Stream(controller, async function* () {
    let name = '';
    let data: string[] = [];
    try {
      for await (const line of lines(body)) {
        if (line === '') {
          if (data.length) {
            let item: unknown;
            try {
              item = JSON.parse(data.join('\n'));
            } catch (cause) {
              throw new ProtocolError('Malformed SSE JSON', { cause });
            }
            if (!record(item)) throw new ProtocolError('Expected a JSON object in SSE data');
            const event = decode({ name, data: item });
            yield event.item;
            if (event.done) return;
          }
          name = '';
          data = [];
          continue;
        }
        const colon = line.indexOf(':');
        const field = colon < 0 ? line : line.slice(0, colon);
        const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
        if (field === 'event') name = value;
        if (field === 'data') data.push(value);
      }
      throw new ProtocolError('Missing terminal SSE event');
    } finally {
      controller.abort();
    }
  });
}
