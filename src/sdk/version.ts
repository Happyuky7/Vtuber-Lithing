import type { NetworkError } from './types';

/**
 * Version of the runtime contract described by this package. Put it in your
 * manifest as `"sdkVersion"`: the application refuses extensions that need a
 * newer contract than it provides, or a different major version.
 */
export const SDK_VERSION = '1.1.0';

/** Parses `major.minor.patch` (missing parts count as 0). Returns undefined for anything else. */
export function parseSdkVersion(version: string): [number, number, number] | undefined {
  const match = /^(\d{1,4})(?:\.(\d{1,4}))?(?:\.(\d{1,4}))?$/.exec(String(version).trim());
  return match ? [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)] : undefined;
}

/**
 * True when a host offering `available` can run an extension built for
 * `required`: same major version, and `available` is not older.
 */
export function sdkSatisfies(available: string, required: string): boolean {
  const host = parseSdkVersion(available);
  const wanted = parseSdkVersion(required);
  if (!host || !wanted || host[0] !== wanted[0]) return false;
  for (let index = 1; index < 3; index++) {
    if (host[index] !== wanted[index]) return host[index] > wanted[index];
  }
  return true;
}

/** Narrows an error thrown by `api.network.request()`. */
export function isNetworkError(error: unknown): error is NetworkError {
  return error instanceof Error && typeof (error as Partial<NetworkError>).code === 'string';
}
