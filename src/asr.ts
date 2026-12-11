import { ProtocolError, record } from './errors.js';
import type { Transport } from './transport.js';
import type { RequestOptions, Uploadable } from './types.js';
import { Stream, events } from './stream.js';
import { multipart } from './upload.js';
import type {
  AudioEvent,
  AudioParams,
  Job,
  NativeEvent,
  NativeParams,
  Ticket,
  Transcription,
} from './asr-types.js';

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
    const init = await multipart(params.file, 'audio', {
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
    const init = await multipart(params.file, 'audio', {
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
    const init = await multipart(params.file, 'audio', { word_timestamps: params.word_timestamps });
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


export class ASR {
  readonly jobs: Jobs;
  readonly transcribe: Transcriptions['create'];
  readonly transcribeOpenAI: AudioTranscriptions['create'];

  constructor(http: Transport) {
    this.jobs = new Jobs(http);
    const native = new Transcriptions(http);
    const openai = new AudioTranscriptions(http);
    this.transcribe = native.create.bind(native);
    this.transcribeOpenAI = openai.create.bind(openai);
  }
}
