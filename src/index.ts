import { ASR } from './asr.js';
import { ProtocolError } from './errors.js';
import { Transport } from './transport.js';
import type { ClientOptions, InferenceRequest, RequestOptions } from './types.js';

export * from './types.js';
export * from './asr-types.js';
export { APIError, ProtocolError } from './errors.js';
export { Stream } from './stream.js';

export class ToInference {
  private readonly http: Transport;
  readonly asr: ASR;

  /** @deprecated Use asr.transcribe. */
  readonly transcriptions: { create: ASR['transcribe'] };
  /** @deprecated Use asr.transcribeOpenAI. */
  readonly audio: { readonly transcriptions: { create: ASR['transcribeOpenAI'] } };
  /** @deprecated Use asr.jobs. */
  readonly jobs: ASR['jobs'];

  constructor(options: ClientOptions = {}) {
    this.http = new Transport(options);
    this.asr = new ASR(this.http);
    this.transcriptions = { create: this.asr.transcribe };
    this.audio = { transcriptions: { create: this.asr.transcribeOpenAI } };
    this.jobs = this.asr.jobs;
  }

  /** Send an authenticated request to an API path and consume the response in its native format. */
  request(method: string, path: string, options?: InferenceRequest): Promise<Response> {
    return this.http.request(method, path, options);
  }

  async health(options: RequestOptions = {}): Promise<true> {
    const response = await this.request('GET', '/health', options);
    if (response.status !== 204) {
      await response.body?.cancel();
      throw new ProtocolError('Expected HTTP 204 from the health endpoint');
    }
    return true;
  }
}

export default ToInference;
