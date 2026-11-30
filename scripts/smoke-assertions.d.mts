export function assertEtagRevalidation(
  endpoint: string,
  initialEtag: string,
  fetchImplementation?: typeof fetch,
  wait?: (milliseconds: number) => Promise<void>,
  maxAttempts?: number,
): Promise<void>;
