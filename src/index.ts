import { APIError, ProtocolError, record } from './errors.js';
import { Stream, events } from './stream.js';
import { multipart } from './upload.js';
import type {
  AudioEvent,
  AudioParams,
  ClientOptions,
  Job,
  NativeEvent,
  NativeParams,
  RequestOptions,
  Ticket,
  Transcription,
  Uploadable,
} from './types.js';

export * from './types.js';
export { APIError, ProtocolError, Stream };

class Transport {
  private readonly base: string;
  private readonly key: string;
  private readonly fetcher: typeof fetch;
  constructor(private readonly options: ClientOptions) {
    const key = options.apiKey ?? process.env.TOINFERENCE_API_KEY ?? process.env.API_KEY;
    if (!key) throw new TypeError('Supply apiKey or set TOINFERENCE_API_KEY');
    this.key = key;
    this.base = (options.baseURL ?? 'https://api.2inference.com').replace(/\/+$/, '');
    this.fetcher = options.fetch ?? globalThis.fetch;
  }

  async send(path: string, init: RequestInit, options: RequestOptions) {
    const controller = new AbortController();
    const timeout = options.timeout ?? this.options.timeout ?? (path === '/health' ? 10000 : 3600000);
    const signals = [controller.signal, AbortSignal.timeout(timeout)];
    if (options.signal) signals.push(options.signal);
    const headers = new Headers(init.headers);
    headers.set('Authorization', 'Bearer ' + this.key);
    if (this.options.endUserId !== undefined) headers.set('X-End-User-Id', this.options.endUserId);
    const response = await this.fetcher(this.base + path, {
      ...init,
      headers,
      signal: AbortSignal.any(signals),
      redirect: 'error',
    });
    if (!response.ok) {
      const body = await response.text();
      let error: unknown;
      try {
        error = JSON.parse(body);
      } catch {
        /* Non-JSON errors use the HTTP status. */
      }
      throw new APIError(response, error);
    }
    return { response, controller };
  }
}

class Transcriptions {
  constructor(private readonly http: Transport) {}

  create(params: NativeParams & { stream: true }, options?: RequestOptions): Promise<Stream<NativeEvent>>;
  create(
    params: NativeParams & { stream?: false; allow_queue_fallback?: false },
    options?: RequestOptions,
  ): Promise<Transcription>;
  create(
    params: NativeParams & { stream?: false },
    options?: RequestOptions,
  ): Promise<Transcription | Ticket>;
  create(
    params: NativeParams,
    options?: RequestOptions,
  ): Promise<Transcription | Ticket | Stream<NativeEvent>>;
  async create(params: NativeParams, options: RequestOptions = {}) {
    const init = await multipart(params.file, {
      word_timestamps: params.word_timestamps,
      allow_queue_fallback: params.allow_queue_fallback,
      output: params.stream ? 'sse' : 'json',
    });
    const { response, controller } = await this.http.send(
      '/v1/transcriptions',
      { ...init, method: 'POST' },
      options,
    );
    if (!params.stream) return response.json() as Promise<Transcription | Ticket>;
    if (response.status === 202) {
      const ticket = (await response.json()) as Ticket;
      return new Stream<NativeEvent>(controller, async function* () {
        yield { event: 'queued', data: ticket };
      });
    }
    return events<NativeEvent>(response, controller, ({ name, data }) => {
      if (name === 'delta' && typeof data.delta === 'string' && typeof data.request_id === 'string') {
        return {
          item: { event: 'delta', data: { request_id: data.request_id, delta: data.delta } },
          done: false,
        };
      }
      if (name === 'final' && typeof data.text === 'string' && data.status === 'completed') {
        return { item: { event: 'final', data: data as unknown as Transcription }, done: true };
      }
      if (name === 'error' && typeof data.code === 'string' && typeof data.message === 'string') {
        return {
          item: { event: 'error', data: { ...data, code: data.code, message: data.message } },
          done: true,
        };
      }
      throw new ProtocolError('Unexpected native SSE event: ' + name);
    });
  }
}

class AudioTranscriptions {
  constructor(private readonly http: Transport) {}

  create(params: AudioParams & { stream: true }, options?: RequestOptions): Promise<Stream<AudioEvent>>;
  create(params: AudioParams & { stream?: false }, options?: RequestOptions): Promise<{ text: string }>;
  create(params: AudioParams, options?: RequestOptions): Promise<{ text: string } | Stream<AudioEvent>>;
  async create(params: AudioParams, options: RequestOptions = {}) {
    const init = await multipart(params.file, {
      model: params.model ?? 'gigaam-v4',
      language: params.language,
      response_format: params.response_format,
      temperature: params.temperature,
      stream: params.stream,
    });
    const { response, controller } = await this.http.send(
      '/v1/audio/transcriptions',
      { ...init, method: 'POST' },
      options,
    );
    if (!params.stream) return response.json() as Promise<{ text: string }>;
    return events<AudioEvent>(response, controller, ({ data }) => {
      if (data.type === 'transcript.text.delta' && typeof data.delta === 'string')
        return { item: { type: data.type, delta: data.delta }, done: false };
      if (data.type === 'transcript.text.done' && typeof data.text === 'string')
        return { item: { type: data.type, text: data.text }, done: true };
      if (
        data.type === 'error' &&
        record(data.error) &&
        typeof data.error.code === 'string' &&
        typeof data.error.message === 'string'
      )
        return {
          item: {
            type: 'error',
            error: { ...data.error, code: data.error.code, message: data.error.message },
          },
          done: true,
        };
      throw new ProtocolError('Unexpected OpenAI-compatible SSE event: ' + data.type);
    });
  }
}

class Jobs {
  constructor(private readonly http: Transport) {}
  async create(
    params: { file: Uploadable; word_timestamps?: boolean },
    options: RequestOptions = {},
  ): Promise<Ticket> {
    const init = await multipart(params.file, { word_timestamps: params.word_timestamps });
    const { response } = await this.http.send('/v1/jobs', { ...init, method: 'POST' }, options);
    return response.json() as Promise<Ticket>;
  }
  async retrieve(
    id: string,
    query: { wait_seconds?: number } = {},
    options: RequestOptions = {},
  ): Promise<Job> {
    const wait = query.wait_seconds ?? 0;
    if (!Number.isInteger(wait) || wait < 0 || wait > 30)
      throw new RangeError('wait_seconds must be an integer from 0 to 30');
    if (!/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) throw new TypeError('Invalid request ID');
    const { response } = await this.http.send(`/v1/jobs/${id}?wait_seconds=${wait}`, {}, options);
    return response.json() as Promise<Job>;
  }
}

export class ToInference {
  private readonly http: Transport;
  readonly transcriptions: Transcriptions;
  readonly audio: { readonly transcriptions: AudioTranscriptions };
  readonly jobs: Jobs;

  constructor(options: ClientOptions = {}) {
    this.http = new Transport(options);
    this.transcriptions = new Transcriptions(this.http);
    this.audio = { transcriptions: new AudioTranscriptions(this.http) };
    this.jobs = new Jobs(this.http);
  }

  async health(options: RequestOptions = {}): Promise<true> {
    const { response } = await this.http.send('/health', {}, options);
    if (response.status !== 204) {
      await response.body?.cancel();
      throw new ProtocolError('Expected HTTP 204 from the health endpoint');
    }
    return true;
  }
}

export default ToInference;
