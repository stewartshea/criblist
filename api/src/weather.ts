// weather.ts
// The weather service behind the My Day briefing and the weather-aware Day
// Planner. It talks to Open-Meteo, which needs no API key, and keeps a short
// per-family in-memory cache so a page that re-renders (or a household with
// several devices) does not hammer the upstream.
//
// Two upstreams are used:
//   - https://api.open-meteo.com/v1/forecast       (current + today high/low)
//   - https://geocoding-api.open-meteo.com/v1/search (place-name lookup)
//
// Everything network-facing is injectable (`setWeatherFetchForTests`) so the
// test suite never touches the network, and the mapping from a WMO code + a
// temperature band to a planner category is a pure function that is unit-tested
// on its own.

import { log } from './logger';

export type TemperatureUnit = 'fahrenheit' | 'celsius';

/**
 * How the current weather should bias the Day Planner:
 *   - `outdoor_friendly` — clear, mild, dry: boost outdoor / errand / yard tasks
 *   - `indoor_preferred` — wet, snowy, foggy, or extreme: boost indoor tasks
 *   - `neutral`          — overcast or otherwise unremarkable
 */
export type PlannerCategory = 'outdoor_friendly' | 'indoor_preferred' | 'neutral';

export interface WeatherLocation {
  name: string;
  latitude: number;
  longitude: number;
}

export interface WeatherCurrent {
  /** The current temperature, in the household's chosen unit. */
  temperature: number;
  apparentTemperature: number | null;
  /** Today's forecast high, in the household's chosen unit. */
  high: number | null;
  /** Today's forecast low, in the household's chosen unit. */
  low: number | null;
  /** Today's maximum chance of precipitation, 0–100, or null when unknown. */
  precipitationProbability: number | null;
  weatherCode: number;
  condition: string;
  category: PlannerCategory;
  isDay: boolean;
}

export interface WeatherSnapshot {
  location: WeatherLocation;
  temperatureUnit: TemperatureUnit;
  current: WeatherCurrent;
  fetchedAt: string;
}

export interface GeocodeResult {
  name: string;
  admin1: string | null;
  country: string | null;
  latitude: number;
  longitude: number;
}

export const WEATHER_CACHE_TTL_MS = 30 * 60 * 1000;
export const WEATHER_FETCH_TIMEOUT_MS = 8000;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

let injectedFetch: FetchLike | null = null;

/** Point the weather client at a fake transport (tests); pass null to restore. */
export function setWeatherFetchForTests(impl: FetchLike | null): void {
  injectedFetch = impl;
}

function transport(explicit?: FetchLike): FetchLike {
  return explicit ?? injectedFetch ?? ((input, init) => fetch(input, init));
}

// ---------------------------------------------------------------------------
// WMO weather-code mapping
// ---------------------------------------------------------------------------

/**
 * The Open-Meteo `weather_code` values (WMO 4677). Kept as an explicit table so
 * a condition label is stable and testable rather than guessed.
 */
export const WMO_CONDITIONS: Record<number, string> = {
  0: 'Clear sky',
  1: 'Mainly clear',
  2: 'Partly cloudy',
  3: 'Overcast',
  45: 'Fog',
  48: 'Rime fog',
  51: 'Light drizzle',
  53: 'Drizzle',
  55: 'Heavy drizzle',
  56: 'Freezing drizzle',
  57: 'Freezing drizzle',
  61: 'Light rain',
  63: 'Rain',
  65: 'Heavy rain',
  66: 'Freezing rain',
  67: 'Freezing rain',
  71: 'Light snow',
  73: 'Snow',
  75: 'Heavy snow',
  77: 'Snow grains',
  80: 'Light showers',
  81: 'Showers',
  82: 'Violent showers',
  85: 'Snow showers',
  86: 'Heavy snow showers',
  95: 'Thunderstorm',
  96: 'Thunderstorm with hail',
  99: 'Thunderstorm with hail',
};

export function conditionLabel(code: number): string {
  return WMO_CONDITIONS[code] ?? 'Unsettled';
}

/** Fog, drizzle, rain, snow, showers, and thunderstorms are all "wet". */
export function isWetCode(code: number): boolean {
  return code === 45 || code === 48 || code >= 51;
}

function toCelsius(temperature: number, unit: TemperatureUnit): number {
  return unit === 'celsius' ? temperature : ((temperature - 32) * 5) / 9;
}

/**
 * Classify the day for planning. Wet weather or an extreme temperature reads as
 * indoor; a clear, mild, dry day reads as outdoor-friendly; everything else is
 * neutral. Thresholds are expressed in Celsius so the caller's display unit
 * never changes the decision.
 */
export function plannerCategory(
  weatherCode: number,
  temperatureC: number,
  precipitationProbability: number,
): PlannerCategory {
  const extreme = temperatureC <= 4 || temperatureC >= 35;
  if (isWetCode(weatherCode) || extreme) return 'indoor_preferred';
  const clear = weatherCode <= 2;
  const mild = temperatureC >= 10 && temperatureC <= 30;
  if (clear && mild && precipitationProbability < 40) return 'outdoor_friendly';
  return 'neutral';
}

// ---------------------------------------------------------------------------
// Forecast shaping (pure)
// ---------------------------------------------------------------------------

function numberOrNull(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function firstNumber(value: unknown): number | null {
  if (Array.isArray(value)) return numberOrNull(value[0]);
  return numberOrNull(value);
}

/**
 * Turn an Open-Meteo `/v1/forecast` payload into the wire shape the web app
 * consumes. Throws when the current temperature is missing, so the caller can
 * fall back gracefully rather than serving a half-empty reading.
 */
export function shapeForecast(data: unknown, unit: TemperatureUnit): WeatherCurrent {
  const root = (data ?? {}) as Record<string, unknown>;
  const current = (root.current ?? {}) as Record<string, unknown>;
  const daily = (root.daily ?? {}) as Record<string, unknown>;

  const temperature = numberOrNull(current.temperature_2m);
  if (temperature === null) throw new Error('weather_unavailable');

  const weatherCode = Number(current.weather_code ?? firstNumber(daily.weather_code) ?? 0) || 0;
  const high = firstNumber(daily.temperature_2m_max);
  const low = firstNumber(daily.temperature_2m_min);
  const precipitationProbability = firstNumber(daily.precipitation_probability_max);

  return {
    temperature,
    apparentTemperature: numberOrNull(current.apparent_temperature),
    high,
    low,
    precipitationProbability,
    weatherCode,
    condition: conditionLabel(weatherCode),
    category: plannerCategory(
      weatherCode,
      toCelsius(temperature, unit),
      precipitationProbability ?? 0,
    ),
    isDay: Number(current.is_day ?? 1) === 1,
  };
}

// ---------------------------------------------------------------------------
// Upstream calls
// ---------------------------------------------------------------------------

export interface WeatherFetchOptions {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

async function getJson(url: string, options: WeatherFetchOptions): Promise<unknown> {
  const fetchImpl = transport(options.fetchImpl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? WEATHER_FETCH_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: { accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`weather_upstream_${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** Fetch the current reading and today's high/low for one location. */
export async function fetchForecast(
  location: WeatherLocation,
  unit: TemperatureUnit,
  options: WeatherFetchOptions = {},
): Promise<WeatherCurrent> {
  const params = new URLSearchParams({
    latitude: String(location.latitude),
    longitude: String(location.longitude),
    current: 'temperature_2m,apparent_temperature,is_day,weather_code',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
    timezone: 'auto',
    forecast_days: '1',
    temperature_unit: unit,
  });
  const data = await getJson(
    `https://api.open-meteo.com/v1/forecast?${params.toString()}`,
    options,
  );
  return shapeForecast(data, unit);
}

/** Resolve a place name to candidate coordinates via Open-Meteo geocoding. */
export async function geocodeLocation(
  query: string,
  options: WeatherFetchOptions = {},
): Promise<GeocodeResult[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const params = new URLSearchParams({ name: q, count: '8', language: 'en', format: 'json' });
  const data = (await getJson(
    `https://geocoding-api.open-meteo.com/v1/search?${params.toString()}`,
    options,
  )) as Record<string, unknown>;
  const results = Array.isArray(data?.results) ? (data.results as Record<string, unknown>[]) : [];
  return results
    .map((row) => ({
      name: String(row.name ?? ''),
      admin1: row.admin1 == null ? null : String(row.admin1),
      country: row.country == null ? null : String(row.country),
      latitude: Number(row.latitude),
      longitude: Number(row.longitude),
    }))
    .filter((row) => row.name && Number.isFinite(row.latitude) && Number.isFinite(row.longitude));
}

// ---------------------------------------------------------------------------
// Per-family cache
// ---------------------------------------------------------------------------

interface CacheEntry {
  snapshot: WeatherSnapshot;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();

/** A still-fresh cached snapshot for a family, or null. */
export function getCachedWeather(familyId: string, now = Date.now()): WeatherSnapshot | null {
  const entry = cache.get(familyId);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    cache.delete(familyId);
    return null;
  }
  return entry.snapshot;
}

export function setCachedWeather(familyId: string, snapshot: WeatherSnapshot, now = Date.now()): void {
  cache.set(familyId, { snapshot, expiresAt: now + WEATHER_CACHE_TTL_MS });
}

/** Drop one family's cached reading (after its location or unit changes). */
export function clearWeatherCache(familyId?: string): void {
  if (familyId === undefined) cache.clear();
  else cache.delete(familyId);
}

/** Log a weather failure without leaking coordinates or an upstream URL. */
export function logWeatherFailure(scope: string, error: unknown): void {
  log.warn('weather request failed', { event: 'weather_failed', scope, err: error });
}
