export class ProtocolError extends Error {
  override name = 'ProtocolError';
}

export class APIError extends Error {
  override name = 'APIError';
  readonly status: number;
  readonly headers: Headers;
  readonly request_id: string | null;
  readonly code: string | undefined;

  constructor(response: Response, body: unknown) {
    const obj = record(body) ? body : {};
    const detail = record(obj.error) ? obj.error : obj;
    super(`${response.status} ${typeof detail.message === 'string' ? detail.message : response.statusText}`);
    this.status = response.status;
    this.headers = response.headers;
    this.request_id =
      response.headers.get('x-request-id') ?? (typeof obj.request_id === 'string' ? obj.request_id : null);
    this.code = typeof detail.code === 'string' ? detail.code : undefined;
  }
}

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
