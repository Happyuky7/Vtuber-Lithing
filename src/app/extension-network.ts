import { invoke } from '@tauri-apps/api/core';
import type { NetworkError, NetworkErrorCode, NetworkMethod, NetworkRequest, NetworkResponse } from '../sdk/types';

/**
 * `api.network` for one extension. The request itself, and the authoritative
 * URL check, live in src-tauri/src/extension_net.rs; the check here only lets
 * extensions ask `isAllowed()` and fail fast with the same answer.
 */

const maxRequestBytes = 1024 * 1024;
const maxInFlight = 8;
const methods: readonly NetworkMethod[] = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

interface NativeResponse { status: number; headers: Array<[string, string]>; bodyBase64: string; }

export function networkError(code: NetworkErrorCode, message: string): NetworkError {
  return Object.assign(new Error(message), { code, name: 'NetworkError' }) as NetworkError;
}

export function isPrivateIpv4(host: string): boolean {
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b] = parts;
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function hostMatches(host: string, pattern: string): boolean {
  if (!pattern.startsWith('*.')) return host === pattern;
  const suffix = pattern.slice(1);
  return host.length > suffix.length && host.endsWith(suffix);
}

export function urlAllowed(raw: string, approved: readonly string[]): boolean {
  let url: URL;
  try { url = new URL(raw); } catch { return false; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[')) {
    const address = host.slice(1, -1);
    if (address === '::1') return true;
    // The URL parser writes IPv4-mapped addresses as ::ffff:7f00:1.
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(address);
    if (!mapped) return false;
    const high = parseInt(mapped[1], 16);
    const low = parseInt(mapped[2], 16);
    return isPrivateIpv4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  if (/^[\d.]+$/.test(host)) return isPrivateIpv4(host);
  return host === 'localhost' || (host.endsWith('.local') && host.length > 6) || approved.some((pattern) => hostMatches(host, pattern));
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

function decodeBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function createNetworkApi(approvedHosts: () => readonly string[]): { request(options: NetworkRequest): Promise<NetworkResponse>; isAllowed(url: string): boolean } {
  let inFlight = 0;
  return {
    isAllowed: (url) => urlAllowed(url, approvedHosts()),
    async request(options) {
      if (!options || typeof options.url !== 'string') throw networkError('invalid', 'request() needs a url.');
      if (!urlAllowed(options.url, approvedHosts())) throw networkError('blocked', `${options.url} is not on the local network or an approved host.`);
      const headers: Array<[string, string]> = Object.entries(options.headers ?? {}).map(([name, value]) => [name, String(value)]);
      let body: Uint8Array | undefined;
      if (options.body !== undefined && options.body !== null) {
        if (typeof options.body === 'string') body = new TextEncoder().encode(options.body);
        else if (options.body instanceof Uint8Array) body = options.body;
        else if (options.body instanceof ArrayBuffer) body = new Uint8Array(options.body);
        else {
          body = new TextEncoder().encode(JSON.stringify(options.body));
          if (!headers.some(([name]) => name.toLowerCase() === 'content-type')) headers.push(['Content-Type', 'application/json']);
        }
      }
      if (body && body.byteLength > maxRequestBytes) throw networkError('too-large', 'The request body exceeds 1 MiB.');
      const method = (options.method ?? (body ? 'POST' : 'GET')).toUpperCase() as NetworkMethod;
      if (!methods.includes(method)) throw networkError('invalid', `Unsupported method ${method}.`);
      if (!('__TAURI_INTERNALS__' in window)) throw networkError('unsupported', 'Native networking needs the desktop or Android application.');
      if (inFlight >= maxInFlight) throw networkError('busy', `At most ${maxInFlight} requests may run at once.`);
      inFlight++;
      try {
        const response = await invoke<NativeResponse>('extension_http_request', {
          request: { url: options.url, method, headers, bodyBase64: body ? encodeBase64(body) : undefined, timeoutMs: options.timeoutMs, allowedHosts: [...approvedHosts()] }
        });
        const bytes = decodeBase64(response.bodyBase64);
        const responseHeaders = Object.freeze(Object.fromEntries(response.headers.map(([name, value]) => [name.toLowerCase(), value])));
        return Object.freeze({
          url: options.url,
          status: response.status,
          ok: response.status >= 200 && response.status < 300,
          headers: responseHeaders,
          body: bytes,
          text: () => new TextDecoder().decode(bytes),
          json: <T = unknown>() => JSON.parse(new TextDecoder().decode(bytes)) as T
        });
      } catch (error) {
        if (error instanceof Error && 'code' in error) throw error;
        const text = String(error);
        const match = /^(blocked|invalid|too-large|timeout|unreachable): ([\s\S]*)$/.exec(text);
        throw match ? networkError(match[1] as NetworkErrorCode, match[2]) : networkError('unreachable', text);
      } finally {
        inFlight--;
      }
    }
  };
}
