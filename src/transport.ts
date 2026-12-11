import { APIError } from './errors.js';
import type { ClientOptions, InferenceRequest, RequestOptions } from './types.js';

export class Transport {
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

  async request(method: string, path: string, options: InferenceRequest = {}): Promise<Response> {
    const headers = new Headers(options.headers);
    const init: RequestInit & { duplex?: 'half' } = { method, headers };
    if (options.json !== undefined) {
      if (options.body !== undefined) throw new TypeError('Choose either json or body');
      headers.set('Content-Type', 'application/json');
      init.body = JSON.stringify(options.json);
    } else if (options.body !== undefined) {
      init.body = options.body;
      if (options.body instanceof ReadableStream) init.duplex = 'half';
    }
    const { response } = await this.send(path, init, options);
    return response;
  }

  async send(path: string, init: RequestInit, options: RequestOptions) {
    if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\'))
      throw new TypeError('Expected an API path starting with a single slash');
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
