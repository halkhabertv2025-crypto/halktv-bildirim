import { publicConfig } from './config';

export interface ApiErrorPayload {
  readonly error?: {
    readonly code?: string;
    readonly message?: string;
    readonly requestId?: string;
    readonly details?: readonly { readonly field: string; readonly message: string }[];
  };
  readonly requestId?: string;
}

export class ApiError extends Error {
  public constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly requestId?: string,
    public readonly details: readonly { readonly field: string; readonly message: string }[] = [],
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface RequestOptions {
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  readonly idempotencyKey?: string;
  readonly ifMatchVersion?: number;
  readonly stepUpToken?: string;
  readonly retrySafeGet?: boolean;
  readonly skipRefresh?: boolean;
}

type Fetcher = typeof fetch;

export class AdminApiClient {
  private accessToken: string | null = null;
  private refreshPromise: Promise<boolean> | null = null;
  private readonly consumedStepUpTokens = new Set<string>();
  private authLossHandler: (() => void) | null = null;

  public constructor(
    private readonly baseUrl = publicConfig.apiBaseUrl.replace(/\/$/u, ''),
    private readonly fetcher: Fetcher = globalThis.fetch.bind(globalThis),
  ) {}

  public setAccessToken(token: string | null): void {
    this.accessToken = token;
  }

  public clear(): void {
    this.accessToken = null;
    this.refreshPromise = null;
    this.consumedStepUpTokens.clear();
  }

  public onAuthLoss(handler: () => void): void {
    this.authLossHandler = handler;
  }

  public get<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return this.request<T>('GET', path, { retrySafeGet: true, ...options });
  }

  public post<T>(path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
    return this.request<T>('POST', path, { ...options, body });
  }

  public patch<T>(path: string, body: unknown, options: RequestOptions = {}): Promise<T> {
    return this.request<T>('PATCH', path, { ...options, body });
  }

  public delete<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return this.request<T>('DELETE', path, options);
  }

  public async request<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    options: RequestOptions = {},
  ): Promise<T> {
    if (options.stepUpToken && this.consumedStepUpTokens.has(options.stepUpToken)) {
      throw new ApiError(
        409,
        'STEP_UP_TOKEN_ALREADY_USED',
        'Doğrulama kanıtı daha önce kullanıldı.',
      );
    }
    const execute = (token: string | null) =>
      this.execute<T>(method, path, options, token, options.retrySafeGet === true ? 1 : 0);
    try {
      const response = await execute(this.accessToken);
      if (options.stepUpToken) this.consumedStepUpTokens.add(options.stepUpToken);
      return response;
    } catch (error: unknown) {
      if (
        error instanceof ApiError &&
        error.status === 401 &&
        !options.skipRefresh &&
        !path.startsWith('/auth/')
      ) {
        const refreshed = await this.coordinatedRefresh();
        if (refreshed) {
          const response = await execute(this.accessToken);
          if (options.stepUpToken) this.consumedStepUpTokens.add(options.stepUpToken);
          return response;
        }
      }
      throw error;
    }
  }

  private async coordinatedRefresh(): Promise<boolean> {
    this.refreshPromise ??= this.executeRefresh().finally(() => {
      this.refreshPromise = null;
    });
    return this.refreshPromise;
  }

  private async executeRefresh(): Promise<boolean> {
    try {
      const response = await this.execute<{ readonly accessToken: string }>(
        'POST',
        '/auth/refresh',
        { skipRefresh: true },
        null,
        0,
      );
      this.accessToken = response.accessToken;
      return true;
    } catch (error: unknown) {
      this.clear();
      this.authLossHandler?.();
      if (
        error instanceof ApiError &&
        (error.code === 'AUTH_REFRESH_REUSED' || error.code === 'AUTH_SESSION_REVOKED')
      ) {
        return false;
      }
      return false;
    }
  }

  private async execute<T>(
    method: string,
    path: string,
    options: RequestOptions,
    accessToken: string | null,
    retries: number,
  ): Promise<T> {
    const headers = new Headers(options.headers);
    headers.set('accept', 'application/json');
    headers.set('x-request-id', crypto.randomUUID());
    if (options.body !== undefined) headers.set('content-type', 'application/json');
    if (accessToken) headers.set('authorization', `Bearer ${accessToken}`);
    if (options.idempotencyKey) headers.set('idempotency-key', options.idempotencyKey);
    if (options.ifMatchVersion !== undefined) {
      headers.set('if-match', `"version-${String(options.ifMatchVersion)}"`);
    }
    if (options.stepUpToken) headers.set('x-step-up-token', options.stepUpToken);
    try {
      const response = await this.fetcher(`${this.baseUrl}${path}`, {
        method,
        headers,
        credentials: 'include',
        cache: 'no-store',
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      });
      const requestId = response.headers.get('x-request-id') ?? undefined;
      const text = await response.text();
      const parsed: unknown = text ? JSON.parse(text) : {};
      if (!response.ok) throw mapApiError(response.status, parsed, requestId);
      return parsed as T;
    } catch (error: unknown) {
      if (
        retries > 0 &&
        method === 'GET' &&
        !(error instanceof ApiError) &&
        !options.signal?.aborted
      ) {
        return this.execute<T>(method, path, options, accessToken, retries - 1);
      }
      throw error;
    }
  }
}

export function mapApiError(status: number, value: unknown, fallbackRequestId?: string): ApiError {
  const payload =
    value && typeof value === 'object' && !Array.isArray(value) ? (value as ApiErrorPayload) : {};
  const code = payload.error?.code ?? statusCode(status);
  const message = payload.error?.message ?? statusMessage(status);
  const requestId = payload.error?.requestId ?? payload.requestId ?? fallbackRequestId;
  return new ApiError(status, code, message, requestId, payload.error?.details ?? []);
}

function statusCode(status: number): string {
  return (
    {
      401: 'AUTH_REQUIRED',
      403: 'PERMISSION_DENIED',
      409: 'CONFLICT',
      422: 'VALIDATION_ERROR',
      429: 'RATE_LIMITED',
    }[status] ?? 'API_ERROR'
  );
}

function statusMessage(status: number): string {
  return (
    {
      401: 'Oturum doğrulanamadı.',
      403: 'Bu işlem için yetkiniz yok.',
      409: 'İşlem güncel durumla çakıştı.',
      422: 'Gönderilen bilgiler doğrulanamadı.',
      429: 'Çok fazla istek gönderildi. Lütfen bekleyin.',
    }[status] ?? 'Sunucu isteği tamamlayamadı.'
  );
}

export function createIdempotencyKey(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

export const apiClient = new AdminApiClient();
