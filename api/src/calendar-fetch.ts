// calendar-fetch.ts
// SSRF-hardened fetch of a user-supplied ICS URL.
//
// A family member can point CribList at any calendar URL, so the fetch path is
// treated as untrusted: the scheme is restricted to https (webcal is normalised
// to https), every hostname is resolved and every resolved address is checked
// against the private/loopback/link-local/metadata ranges *before* a request is
// issued, and redirects are followed manually so each hop is re-validated.
//
// Two environment opt-ins relax the checks for self-hosters:
//   CALENDAR_ALLOW_INSECURE_HTTP=true  — allow http:// (e.g. a LAN Radicale)
//   CALENDAR_ALLOW_PRIVATE_URLS=true   — allow private/internal addresses
//
// The full ICS URL is a bearer secret and must never be logged. This module logs
// nothing; callers log only a feed id and the hostname.
import { promises as dns } from 'node:dns';
import net from 'node:net';

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface DnsRecord {
  address: string;
  family: number;
}
export type DnsLookup = (hostname: string, options: { all: true }) => Promise<DnsRecord[]>;

export class CalendarFetchError extends Error {
  readonly code: string;
  readonly status?: number;
  constructor(message: string, code: string, status?: number) {
    super(message);
    this.name = 'CalendarFetchError';
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

// ---------------------------------------------------------------------------
// Test injection. Production leaves these null and uses the globals.
// ---------------------------------------------------------------------------
let fetchOverride: FetchLike | null = null;
let dnsOverride: DnsLookup | null = null;

/** Replace the fetch/DNS transports (unit tests). Pass null to restore the defaults. */
export function setCalendarFetchForTests(overrides: {
  fetchImpl?: FetchLike | null;
  dnsLookup?: DnsLookup | null;
} | null): void {
  fetchOverride = overrides?.fetchImpl ?? null;
  dnsOverride = overrides?.dnsLookup ?? null;
}

async function defaultLookup(hostname: string): Promise<DnsRecord[]> {
  const records = await dns.lookup(hostname, { all: true });
  return records.map((r) => ({ address: r.address, family: r.family }));
}

// ---------------------------------------------------------------------------
// IP classification
// ---------------------------------------------------------------------------
function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = (n << 8) | v;
  }
  return n >>> 0;
}

function isPrivateIpv4Int(n: number): boolean {
  const a = (n >>> 24) & 0xff;
  const b = (n >>> 16) & 0xff;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // RFC 1918
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918
  if (a === 192 && b === 168) return true; // RFC 1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  return false;
}

/** Parse an IPv6 address into eight 16-bit groups, expanding `::` and any embedded IPv4. */
function ipv6Groups(ip: string): number[] | null {
  let s = ip;
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  if (s.includes('.')) {
    const lastColon = s.lastIndexOf(':');
    const v4 = s.slice(lastColon + 1);
    const n = ipv4ToInt(v4);
    if (n === null) return null;
    s = `${s.slice(0, lastColon + 1)}${((n >>> 16) & 0xffff).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const parse = (part: string): number[] =>
    part === '' ? [] : part.split(':').map((h) => Number.parseInt(h, 16));
  const head = parse(halves[0] ?? '');
  const tail = halves.length === 2 ? parse(halves[1] ?? '') : [];
  const groups = [...head, ...new Array(8 - head.length - tail.length).fill(0), ...tail];
  if (groups.length !== 8) return null;
  if (groups.some((g) => !Number.isInteger(g) || g < 0 || g > 0xffff)) return null;
  return groups;
}

/**
 * True for any address CribList must not reach unless the operator opts in:
 * loopback, RFC 1918 private, link-local (169.254.0.0/16 / fe80::/10), CGNAT
 * (100.64.0.0/10), 0.0.0.0/8, IPv6 ::1 / fc00::/7, and IPv4-mapped IPv6.
 */
export function isPrivateIp(ip: string): boolean {
  const trimmed = ip.trim();
  const version = net.isIP(trimmed);
  if (version === 4) {
    const n = ipv4ToInt(trimmed);
    return n === null ? true : isPrivateIpv4Int(n);
  }
  if (version === 6) {
    const g = ipv6Groups(trimmed);
    if (!g) return true;
    const [g0, g1, g2, g3, , g5, g6, g7] = g as number[];
    // IPv4-mapped ::ffff:0:0/96
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g[4] === 0 && g5 === 0xffff) {
      return isPrivateIpv4Int(((g6! << 16) | g7!) >>> 0);
    }
    if (g.every((x) => x === 0)) return true; // ::
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g[4] === 0 && g5 === 0 && g6 === 0 && g7 === 1) {
      return true; // ::1
    }
    if ((g0! & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
    if ((g0! & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    return false;
  }
  // Not an IP literal at all: refuse rather than guess.
  return true;
}

async function assertPublicHost(hostname: string, lookup: DnsLookup | undefined): Promise<void> {
  const literal = hostname.replace(/^\[/, '').replace(/\]$/, '');
  if (net.isIP(literal)) {
    if (isPrivateIp(literal)) {
      throw new CalendarFetchError('Private or internal calendar URLs are not allowed', 'private_address');
    }
    return;
  }
  const resolve = lookup ?? dnsOverride ?? defaultLookup;
  let records: DnsRecord[];
  try {
    records = await resolve(hostname, { all: true });
  } catch {
    throw new CalendarFetchError('The calendar host could not be resolved', 'dns_failure');
  }
  if (records.length === 0) {
    throw new CalendarFetchError('The calendar host could not be resolved', 'dns_failure');
  }
  for (const record of records) {
    if (isPrivateIp(record.address)) {
      throw new CalendarFetchError('Private or internal calendar URLs are not allowed', 'private_address');
    }
  }
}

export interface ValidateUrlOptions {
  dnsLookup?: DnsLookup;
  allowInsecureHttp?: boolean;
  allowPrivateUrls?: boolean;
}

/**
 * Normalise and validate a calendar URL, returning the canonical string. Throws
 * CalendarFetchError for a bad scheme, embedded credentials, an unresolvable
 * host, or a private/loopback/link-local address.
 */
export async function validateCalendarUrl(
  raw: string,
  options: ValidateUrlOptions = {},
): Promise<string> {
  const allowInsecure =
    options.allowInsecureHttp ?? process.env.CALENDAR_ALLOW_INSECURE_HTTP === 'true';
  const allowPrivate =
    options.allowPrivateUrls ?? process.env.CALENDAR_ALLOW_PRIVATE_URLS === 'true';

  let parsed: URL;
  try {
    // `webcal://` is a common alias for an https ICS feed. Normalise the scheme
    // textually: the URL protocol setter refuses non-special -> special swaps.
    let input = String(raw).trim();
    if (/^webcal:/i.test(input)) input = `https:${input.slice('webcal:'.length)}`;
    parsed = new URL(input);
  } catch {
    throw new CalendarFetchError('That calendar URL is not a valid URL', 'invalid_url');
  }
  const protocol = parsed.protocol;
  if (protocol === 'http:') {
    if (!allowInsecure) {
      throw new CalendarFetchError('Only https:// calendar URLs are allowed', 'insecure_scheme');
    }
  } else if (protocol !== 'https:') {
    throw new CalendarFetchError('Only https:// calendar URLs are allowed', 'unsupported_scheme');
  }
  if (!parsed.hostname) {
    throw new CalendarFetchError('That calendar URL is missing a host', 'invalid_url');
  }
  if (parsed.username || parsed.password) {
    throw new CalendarFetchError('Calendar URLs must not contain credentials', 'invalid_url');
  }
  if (!allowPrivate) {
    await assertPublicHost(parsed.hostname, options.dnsLookup);
  }
  return parsed.toString();
}

// ---------------------------------------------------------------------------
// Fetch
// ---------------------------------------------------------------------------
export interface CalendarFetchOptions {
  etag?: string | null;
  lastModified?: string | null;
  fetchImpl?: FetchLike;
  dnsLookup?: DnsLookup;
  timeoutMs?: number;
  maxRedirects?: number;
  maxBytes?: number;
  allowInsecureHttp?: boolean;
  allowPrivateUrls?: boolean;
}

export interface CalendarFetchResult {
  body: string | null;
  status: number;
  notModified: boolean;
  etag: string | null;
  lastModified: string | null;
  finalUrl: string;
}

export const DEFAULT_CALENDAR_TIMEOUT_MS = 10_000;
export const DEFAULT_CALENDAR_MAX_REDIRECTS = 3;
export const DEFAULT_CALENDAR_MAX_BYTES = 5 * 1024 * 1024;

async function readBodyCapped(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new CalendarFetchError('The calendar is too large to import', 'too_large');
    }
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // The stream is already past what we will keep.
        }
        throw new CalendarFetchError('The calendar is too large to import', 'too_large');
      }
      chunks.push(value);
    }
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Turn an HTTP status into an actionable, provider-agnostic message. The raw
 * status alone ("HTTP 404") leaves a user with no idea whether the link is
 * wrong, unshared, or temporarily broken.
 */
function httpStatusMessage(status: number): string {
  if (status === 401 || status === 403) {
    return "That calendar isn't shared publicly — publish it, or use the calendar's secret ICS / iCal link";
  }
  if (status === 404) {
    return 'The calendar link was not found (HTTP 404) — it may have been unpublished, or the URL is incomplete';
  }
  if (status === 410) {
    return 'This published calendar link is no longer available (HTTP 410)';
  }
  if (status === 429) {
    return 'The calendar server is rate-limiting CribList (HTTP 429); it will retry automatically';
  }
  if (status >= 500) {
    return `The calendar server had a problem (HTTP ${status}); CribList will retry automatically`;
  }
  return `The calendar server returned HTTP ${status}`;
}

/**
 * Fetch a calendar, following at most `maxRedirects` hops and re-validating the
 * scheme and DNS/IP on every hop. A 304 is returned as `notModified` with no
 * body so the caller can keep its cached rows.
 */
export async function fetchCalendarFeed(
  rawUrl: string,
  options: CalendarFetchOptions = {},
): Promise<CalendarFetchResult> {
  const fetchFn = options.fetchImpl ?? fetchOverride ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    throw new CalendarFetchError('No fetch implementation is available', 'no_fetch');
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_CALENDAR_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? DEFAULT_CALENDAR_MAX_REDIRECTS;
  const maxBytes = options.maxBytes ?? DEFAULT_CALENDAR_MAX_BYTES;
  const validateOptions: ValidateUrlOptions = {
    dnsLookup: options.dnsLookup,
    allowInsecureHttp: options.allowInsecureHttp,
    allowPrivateUrls: options.allowPrivateUrls,
  };

  let current = await validateCalendarUrl(rawUrl, validateOptions);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const headers: Record<string, string> = {
        Accept: 'text/calendar, text/plain;q=0.8, */*;q=0.1',
      };
      if (hop === 0) {
        if (options.etag) headers['If-None-Match'] = options.etag;
        if (options.lastModified) headers['If-Modified-Since'] = options.lastModified;
      }

      let res: Response;
      try {
        res = await fetchFn(current, {
          method: 'GET',
          redirect: 'manual',
          headers,
          signal: controller.signal,
        });
      } catch {
        if (controller.signal.aborted) {
          throw new CalendarFetchError('The calendar request timed out', 'timeout');
        }
        throw new CalendarFetchError('The calendar could not be fetched', 'fetch_failed');
      }

      if (res.status >= 300 && res.status < 400 && res.status !== 304) {
        const location = res.headers.get('location');
        if (!location) {
          throw new CalendarFetchError('The calendar server returned a redirect with no destination', 'bad_redirect');
        }
        if (hop === maxRedirects) {
          throw new CalendarFetchError('The calendar redirected too many times', 'too_many_redirects');
        }
        const next = new URL(location, current).toString();
        current = await validateCalendarUrl(next, validateOptions);
        continue;
      }

      if (res.status === 304) {
        return {
          body: null,
          status: 304,
          notModified: true,
          etag: res.headers.get('etag'),
          lastModified: res.headers.get('last-modified'),
          finalUrl: current,
        };
      }

      if (res.status < 200 || res.status >= 300) {
        throw new CalendarFetchError(
          httpStatusMessage(res.status),
          'http_error',
          res.status,
        );
      }

      const body = await readBodyCapped(res, maxBytes);
      return {
        body,
        status: res.status,
        notModified: false,
        etag: res.headers.get('etag'),
        lastModified: res.headers.get('last-modified'),
        finalUrl: current,
      };
    }
    throw new CalendarFetchError('The calendar redirected too many times', 'too_many_redirects');
  } finally {
    clearTimeout(timer);
  }
}
