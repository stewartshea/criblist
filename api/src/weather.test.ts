// src/weather.test.ts
// The weather surface behind the My Day briefing + Day Planner: the migration
// and bootstrap exposure, the pure WMO/planner mapping, the household location
// update, the geocoding proxy, the 30-minute cache, and the graceful fallback
// when Open-Meteo is unreachable.
//
// No test touches the network: `setWeatherFetchForTests` injects a fake
// transport that answers both the forecast and geocoding endpoints.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import app from './server';
import { ensureRegistry, getFamilyClient } from './namespaces';
import { runMigrations } from './db-core';
import { FAMILY_MIGRATIONS } from './migrations';
import {
  conditionLabel,
  isWetCode,
  plannerCategory,
  shapeForecast,
  setWeatherFetchForTests,
  clearWeatherCache,
} from './weather';

interface ApiResult {
  status: number;
  body: any;
  text: string;
}

async function req(
  method: string,
  path: string,
  opts: { token?: string; body?: unknown } = {},
): Promise<ApiResult> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.token) headers['Authorization'] = `Bearer ${opts.token}`;
  const res = await app.fetch(
    new Request(`http://localhost${path}`, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }),
  );
  const text = await res.text();
  let body: any = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* leave as text */
  }
  return { status: res.status, body, text };
}

const FORECAST = {
  current: {
    temperature_2m: 72,
    apparent_temperature: 74,
    is_day: 1,
    weather_code: 1,
  },
  daily: {
    weather_code: [1],
    temperature_2m_max: [78],
    temperature_2m_min: [61],
    precipitation_probability_max: [12],
  },
};

const GEOCODE = {
  results: [
    { name: 'Springfield', admin1: 'Illinois', country: 'United States', latitude: 39.78, longitude: -89.65 },
    { name: 'Springfield', admin1: 'Missouri', country: 'United States', latitude: 37.21, longitude: -93.29 },
  ],
};

const fetchCalls: string[] = [];
let forecastShouldFail = false;

beforeAll(() => {
  setWeatherFetchForTests(async (input) => {
    const url = String(input);
    fetchCalls.push(url);
    if (url.includes('geocoding-api.open-meteo.com')) {
      return new Response(JSON.stringify(GEOCODE), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (forecastShouldFail) return new Response('nope', { status: 500 });
    return new Response(JSON.stringify(FORECAST), { status: 200, headers: { 'content-type': 'application/json' } });
  });
});

afterAll(() => setWeatherFetchForTests(null));

const A = {} as { token: string; userId: string; familyId: string };

beforeEach(() => {
  fetchCalls.length = 0;
  forecastShouldFail = false;
  clearWeatherCache();
});

describe('weather mapping (pure)', () => {
  it('labels known WMO codes and falls back for unknown ones', () => {
    expect(conditionLabel(0)).toBe('Clear sky');
    expect(conditionLabel(61)).toBe('Light rain');
    expect(conditionLabel(95)).toBe('Thunderstorm');
    expect(conditionLabel(1234)).toBe('Unsettled');
  });

  it('classifies wet codes', () => {
    for (const code of [45, 48, 51, 61, 71, 80, 95, 99]) expect(isWetCode(code), String(code)).toBe(true);
    for (const code of [0, 1, 2, 3]) expect(isWetCode(code), String(code)).toBe(false);
  });

  it('maps weather + temperature to a planner category', () => {
    // Clear, mild, dry -> outdoor friendly.
    expect(plannerCategory(0, 20, 10)).toBe('outdoor_friendly');
    expect(plannerCategory(2, 22, 0)).toBe('outdoor_friendly');
    // Rain, snow, fog, thunder -> indoor preferred.
    expect(plannerCategory(61, 20, 80)).toBe('indoor_preferred');
    expect(plannerCategory(71, 0, 90)).toBe('indoor_preferred');
    expect(plannerCategory(45, 15, 20)).toBe('indoor_preferred');
    // Extreme temperatures -> indoor preferred even when dry.
    expect(plannerCategory(0, -2, 0)).toBe('indoor_preferred');
    expect(plannerCategory(0, 38, 0)).toBe('indoor_preferred');
    // Overcast and unremarkable -> neutral.
    expect(plannerCategory(3, 20, 10)).toBe('neutral');
  });

  it('shapes a forecast and respects the display unit for category decisions', () => {
    const f = shapeForecast(FORECAST, 'fahrenheit');
    expect(f).toMatchObject({
      temperature: 72,
      high: 78,
      low: 61,
      precipitationProbability: 12,
      weatherCode: 1,
      condition: 'Mainly clear',
      category: 'outdoor_friendly',
      isDay: true,
    });

    // 35°F is ~1.7°C — cold enough to prefer indoor tasks.
    const cold = shapeForecast(
      { current: { temperature_2m: 35, weather_code: 0, is_day: 1 }, daily: { precipitation_probability_max: [0] } },
      'fahrenheit',
    );
    expect(cold.category).toBe('indoor_preferred');

    // The same reading in Celsius is not extreme.
    const coldC = shapeForecast(
      { current: { temperature_2m: 5, weather_code: 0, is_day: 1 }, daily: { precipitation_probability_max: [0] } },
      'celsius',
    );
    expect(coldC.category).toBe('neutral');
  });

  it('throws when the payload has no current temperature', () => {
    expect(() => shapeForecast({ daily: {} }, 'fahrenheit')).toThrow(/weather_unavailable/);
  });
});

describe('weather routes', () => {
  beforeAll(async () => {
    const reg = await req('POST', '/api/v1/auth/register', {
      body: { email: 'weather-owner@example.com', password: 'TestPass123!', firstName: 'Wanda', lastName: 'Weather' },
    });
    expect(reg.status).toBe(200);
    A.token = reg.body.token;
    A.userId = reg.body.user.id;
    A.familyId = (await req('GET', '/api/v1/auth/me', { token: A.token })).body.family.id;
  });

  it('adds the household weather columns in migration v8', async () => {
    const db = getFamilyClient(A.familyId);
    const version = (await db.execute({ sql: 'PRAGMA user_version' })).rows[0] as any;
    expect(Number(version.user_version)).toBeGreaterThanOrEqual(8);

    const cols = (await db.execute({ sql: 'PRAGMA table_info(households)' })).rows.map((r: any) =>
      String(r.name),
    );
    for (const col of ['weather_location_name', 'weather_latitude', 'weather_longitude', 'temperature_unit']) {
      expect(cols, col).toContain(col);
    }
    const row = (await db.execute({ sql: 'SELECT temperature_unit FROM households WHERE id = 1' })).rows[0] as any;
    expect(row.temperature_unit).toBe('fahrenheit');

    // Re-running the family migration set is a no-op, not an error.
    expect(() => runMigrations(db.raw, FAMILY_MIGRATIONS)).not.toThrow();
  });

  it('returns configured:false before a location is set, and no network call is made', async () => {
    const res = await req('GET', '/api/v1/weather', { token: A.token });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      configured: false,
      location: null,
      current: null,
      temperatureUnit: 'fahrenheit',
      error: null,
    });
    expect(fetchCalls).toHaveLength(0);
  });

  it('validates and persists the household location, exposing it on bootstrap', async () => {
    const bad = await req('PUT', '/api/v1/weather/location', {
      token: A.token,
      body: { name: 'Nowhere', latitude: 200, longitude: 0 },
    });
    expect(bad.status).toBe(400);

    const badUnit = await req('PUT', '/api/v1/weather/location', {
      token: A.token,
      body: { name: 'Nowhere', latitude: 40, longitude: -90, temperatureUnit: 'kelvin' },
    });
    expect(badUnit.status).toBe(400);

    const ok = await req('PUT', '/api/v1/weather/location', {
      token: A.token,
      body: { name: 'Springfield, Illinois', latitude: 39.78, longitude: -89.65, temperatureUnit: 'celsius' },
    });
    expect(ok.status).toBe(200);
    expect(ok.body.location).toEqual({ name: 'Springfield, Illinois', latitude: 39.78, longitude: -89.65 });
    expect(ok.body.temperatureUnit).toBe('celsius');

    const boot = await req('GET', '/api/v1/bootstrap', { token: A.token });
    expect(boot.body.family).toMatchObject({
      weatherLocationName: 'Springfield, Illinois',
      weatherLatitude: 39.78,
      weatherLongitude: -89.65,
      temperatureUnit: 'celsius',
      weatherConfigured: true,
    });

    // The change is recorded in the family activity stream.
    const activity = await req('GET', '/api/v1/activity?action=household.weather_location_changed', {
      token: A.token,
    });
    expect(activity.body.events.some((e: any) => e.action === 'household.weather_location_changed')).toBe(true);
  });

  it('returns the shaped forecast in the household unit and caches it for 30 minutes', async () => {
    const first = await req('GET', '/api/v1/weather', { token: A.token });
    expect(first.status).toBe(200);
    expect(first.body.configured).toBe(true);
    expect(first.body.current).toMatchObject({
      temperature: 72,
      high: 78,
      low: 61,
      precipitationProbability: 12,
      condition: 'Mainly clear',
    });
    // celsius is requested upstream.
    expect(fetchCalls.some((u) => u.includes('temperature_unit=celsius'))).toBe(true);
    const callsAfterFirst = fetchCalls.length;

    const second = await req('GET', '/api/v1/weather', { token: A.token });
    expect(second.status).toBe(200);
    expect(second.body.current.temperature).toBe(72);
    // Served from cache: no new upstream call.
    expect(fetchCalls.length).toBe(callsAfterFirst);
  });

  it('proxies geocoding and validates the query length', async () => {
    const short = await req('GET', '/api/v1/weather/locations?q=a', { token: A.token });
    expect(short.status).toBe(200);
    expect(short.body.locations).toEqual([]);

    const res = await req('GET', '/api/v1/weather/locations?q=Springfield', { token: A.token });
    expect(res.status).toBe(200);
    expect(res.body.locations).toHaveLength(2);
    expect(res.body.locations[0]).toMatchObject({
      name: 'Springfield',
      admin1: 'Illinois',
      country: 'United States',
      latitude: 39.78,
      longitude: -89.65,
    });

    const long = await req('GET', `/api/v1/weather/locations?q=${'x'.repeat(130)}`, { token: A.token });
    expect(long.status).toBe(400);
  });

  it('falls back gracefully when the forecast upstream fails', async () => {
    // A fresh location clears the cache and forces a fetch.
    await req('PUT', '/api/v1/weather/location', {
      token: A.token,
      body: { name: 'Shelbyville', latitude: 39.4, longitude: -88.8, temperatureUnit: 'fahrenheit' },
    });
    forecastShouldFail = true;
    const res = await req('GET', '/api/v1/weather', { token: A.token });
    expect(res.status).toBe(200);
    expect(res.body.configured).toBe(true);
    expect(res.body.location.name).toBe('Shelbyville');
    expect(res.body.current).toBeNull();
    expect(res.body.error).toBeTruthy();
  });

  it('reports a geocoding upstream failure as 502', async () => {
    setWeatherFetchForTests(async (input) => {
      const url = String(input);
      if (url.includes('geocoding-api.open-meteo.com')) return new Response('boom', { status: 500 });
      return new Response(JSON.stringify(FORECAST), { status: 200 });
    });
    const res = await req('GET', '/api/v1/weather/locations?q=Springfield', { token: A.token });
    expect(res.status).toBe(502);
  });
});
