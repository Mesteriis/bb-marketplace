import type { AdapterResult } from "./errors.ts";

export type HttpAuthMode = "local" | "token" | "none";

export interface HttpIngressRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export interface HttpIngressResponse {
  readonly status: number;
  readonly body: string;
}

export interface HttpIngressPort {
  route(
    method: string,
    path: string,
    handler: (request: HttpIngressRequest) => Promise<HttpIngressResponse>,
    options: { readonly auth: HttpAuthMode },
  ): AdapterResult<{ readonly dispose: () => void }>;
}
