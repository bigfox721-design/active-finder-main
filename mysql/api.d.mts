export function authenticatedRequest(
  input: RequestInfo | URL,
  init?: RequestInit,
  peer?: string,
): Promise<Response>;
export const internalRequest: typeof fetch;
export function accountTransaction<
  T extends { status: number; body: { code?: string; error?: string } },
>(
  token: string,
  run: (local: typeof fetch) => Promise<T>,
): Promise<T | { status: 403; body: { code: string; error: string } }>;
