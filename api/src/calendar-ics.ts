// calendar-ics.ts
// Inbound iCalendar parsing (ical.js) and outbound RFC 5545 serialisation.
//
// Inbound: a feed's VEVENTs are expanded — RRULE / RDATE / EXDATE /
// RECURRENCE-ID overrides — within a rolling window, dropped if CANCELLED, and
// reduced to one row per occurrence with UTC instants plus inclusive local
// dates in the household timezone. The result feeds calendar-sync's cache.
//
// Outbound: the `GET /api/cal/:token.ics` subscription is a minimal all-day
// VCALENDAR of the caller's due tasks, escaped and folded to RFC 5545.
import ICAL from 'ical.js';

export class IcsParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IcsParseError';
  }
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const DEFAULT_WINDOW_PAST_DAYS = 30;
export const DEFAULT_WINDOW_FUTURE_DAYS = 180;
export const DEFAULT_MAX_EVENTS = 2000;
/** How many VEVENT components to look at before giving up on a feed. */
export const DEFAULT_MAX_SCAN = 50_000;
/** A hard per-event iteration cap so a pathological (e.g. secondly) RRULE cannot spin forever. */
const MAX_ITERATIONS_PER_EVENT = 20_000;

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function dateFormatter(timezone: string): Intl.DateTimeFormat {
  const cached = formatterCache.get(timezone);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  formatterCache.set(timezone, formatter);
  return formatter;
}

/** True when `timezone` is a timezone Intl understands. */
export function isValidTimezone(timezone: string): boolean {
  if (!timezone || timezone.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/** A validated IANA timezone, falling back to UTC. */
export function normalizeTimezone(timezone: string | null | undefined): string {
  return timezone && isValidTimezone(timezone) ? timezone : 'UTC';
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** `YYYY-MM-DD` for an instant, rendered in an IANA timezone. */
function localDate(date: Date, timezone: string): string {
  const parts = dateFormatter(timezone).formatToParts(date);
  let year = '';
  let month = '';
  let day = '';
  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
  }
  return `${year}-${month}-${day}`;
}

/** Add (possibly negative) days to a `YYYY-MM-DD` string, in UTC. */
function shiftDate(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y as number, (m as number) - 1, (d as number) + days));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export interface ParsedIcsEvent {
  uid: string;
  title: string;
  location: string | null;
  description: string | null;
  /** ISO-8601 UTC instant. */
  startsAt: string;
  /** ISO-8601 UTC instant. */
  endsAt: string;
  /** Inclusive `YYYY-MM-DD` in the household timezone. */
  startDate: string;
  /** Inclusive `YYYY-MM-DD` in the household timezone. */
  endDate: string;
  allDay: boolean;
  status: string;
  busy: boolean;
}

export interface ParseIcsOptions {
  timezone?: string;
  now?: Date;
  windowPastDays?: number;
  windowFutureDays?: number;
  maxEvents?: number;
  /** Hard cap on VEVENT components examined, so a huge feed cannot pin the CPU. */
  maxScan?: number;
}

function componentStatus(component: ICAL.Component): string {
  const raw = component.getFirstPropertyValue('status');
  return raw == null ? '' : String(raw).toUpperCase();
}

function componentBusy(component: ICAL.Component): boolean {
  const raw = component.getFirstPropertyValue('transp');
  return String(raw ?? '').toUpperCase() !== 'TRANSPARENT';
}

interface OccurrenceInput {
  uid: string;
  title: string;
  location: string | null;
  description: string | null;
  start: ICAL.Time;
  end: ICAL.Time;
  component: ICAL.Component;
  timezone: string;
}

function occurrenceFrom(input: OccurrenceInput): ParsedIcsEvent {
  const status = componentStatus(input.component);
  const busy = componentBusy(input.component);
  if (input.start.isDate) {
    const startDate = `${input.start.year}-${pad2(input.start.month)}-${pad2(input.start.day)}`;
    const hasEnd = input.component.hasProperty('dtend') || input.component.hasProperty('duration');
    const endExclusive = `${input.end.year}-${pad2(input.end.month)}-${pad2(input.end.day)}`;
    let endDate = hasEnd ? shiftDate(endExclusive, -1) : startDate;
    if (endDate < startDate) endDate = startDate;
    return {
      uid: input.uid,
      title: input.title,
      location: input.location,
      description: input.description,
      startsAt: `${startDate}T00:00:00.000Z`,
      endsAt: `${shiftDate(endDate, 1)}T00:00:00.000Z`,
      startDate,
      endDate,
      allDay: true,
      status: status ? status.toLowerCase() : 'confirmed',
      busy,
    };
  }

  const startsAt = input.start.toJSDate().toISOString();
  const endMs = Math.max(input.end.toJSDate().getTime(), Date.parse(startsAt));
  const endsAt = new Date(endMs).toISOString();
  const startDate = localDate(new Date(startsAt), input.timezone);
  // An event ending exactly at local midnight does not occupy the next day.
  let endDate = localDate(new Date(endMs - 1), input.timezone);
  if (endDate < startDate) endDate = startDate;
  return {
    uid: input.uid,
    title: input.title,
    location: input.location,
    description: input.description,
    startsAt,
    endsAt,
    startDate,
    endDate,
    allDay: false,
    status: status ? status.toLowerCase() : 'confirmed',
    busy,
  };
}

/**
 * Expand a feed's events within `[now - windowPastDays, now + windowFutureDays]`.
 * CANCELLED events are skipped; recurring events are expanded (with
 * RECURRENCE-ID overrides applied) and capped at `maxEvents` total.
 */
export function parseIcsEvents(icsText: string, options: ParseIcsOptions = {}): ParsedIcsEvent[] {
  const timezone = normalizeTimezone(options.timezone);
  const now = options.now ?? new Date();
  const windowStart = new Date(now.getTime() - (options.windowPastDays ?? DEFAULT_WINDOW_PAST_DAYS) * MS_PER_DAY);
  const windowEnd = new Date(now.getTime() + (options.windowFutureDays ?? DEFAULT_WINDOW_FUTURE_DAYS) * MS_PER_DAY);
  const maxEvents = options.maxEvents ?? DEFAULT_MAX_EVENTS;
  const maxScan = options.maxScan ?? DEFAULT_MAX_SCAN;

  if (!icsText || !icsText.trim()) return [];

  // A wrong link is the most common setup mistake: an HTML page (a calendar's
  // share/embed URL, or a login screen) instead of the ICS/iCal address. Say so
  // specifically rather than failing later with an opaque parse error.
  const head = icsText.slice(0, 1024).trimStart().toLowerCase();
  if (head.startsWith('<!doctype html') || head.startsWith('<html') || head.includes('<head>')) {
    throw new IcsParseError(
      "That link opens a web page, not an ICS calendar — use the calendar's ICS / iCal address instead",
    );
  }
  if (!/BEGIN:VCALENDAR/i.test(icsText)) {
    throw new IcsParseError('That link is not an ICS calendar feed — check that you copied the full iCal URL');
  }

  let root: ICAL.Component;
  try {
    root = new ICAL.Component(ICAL.parse(icsText));
  } catch {
    throw new IcsParseError('The calendar could not be parsed');
  }

  // Register the feed's VTIMEZONE definitions, remembering only the ones we add
  // so we can remove them again and not leak global timezone state between feeds.
  const addedTzids: string[] = [];
  for (const tzComponent of root.getAllSubcomponents('vtimezone')) {
    const tzid = tzComponent.getFirstPropertyValue('tzid');
    if (typeof tzid !== 'string' || !tzid) continue;
    try {
      if (!ICAL.TimezoneService.has(tzid)) {
        ICAL.TimezoneService.register(tzComponent);
        addedTzids.push(tzid);
      }
    } catch {
      // A malformed VTIMEZONE must not fail the whole feed.
    }
  }

  try {
    const out: ParsedIcsEvent[] = [];
    let scanned = 0;
    for (const vevent of root.getAllSubcomponents('vevent')) {
      if (out.length >= maxEvents) break;
      if (++scanned > maxScan) break;

      // Cheap pre-filter: a one-off event clearly outside the window can be
      // dropped by reading DTSTART/DTEND alone, without paying to construct a
      // full ICAL.Event for it. A feed with years of single events would
      // otherwise build (and discard) thousands of them on every sync.
      const isRecurringComponent = vevent.hasProperty('rrule') || vevent.hasProperty('rdate');
      if (!isRecurringComponent) {
        const rawStart = vevent.getFirstPropertyValue('dtstart') as ICAL.Time | null;
        if (rawStart) {
          const rawEnd = vevent.getFirstPropertyValue('dtend') as ICAL.Time | null;
          const rawStartMs = rawStart.toJSDate().getTime();
          const rawEndMs = rawEnd ? rawEnd.toJSDate().getTime() : rawStartMs;
          if (rawEndMs < windowStart.getTime() || rawStartMs > windowEnd.getTime()) continue;
        }
      }

      let event: ICAL.Event;
      try {
        event = new ICAL.Event(vevent);
      } catch {
        continue;
      }
      // Standalone exceptions are surfaced through their master's expansion.
      if (event.isRecurrenceException()) continue;
      // A cancelled master (with no surviving override) is skipped entirely.
      if (componentStatus(vevent) === 'CANCELLED') continue;

      if (!event.isRecurring()) {
        // A one-off event still has to fall in the rolling window, exactly like
        // an expanded recurrence. Without this the cache keeps the feed's entire
        // history and future, bloating the encrypted DB and slowing every sync.
        const startMs = event.startDate.toJSDate().getTime();
        const endMs = event.endDate.toJSDate().getTime();
        if (endMs < windowStart.getTime() || startMs > windowEnd.getTime()) continue;
        out.push(
          occurrenceFrom({
            uid: event.uid,
            title: safeText(event.summary) ?? event.uid,
            location: safeText(event.location),
            description: safeText(event.description),
            start: event.startDate,
            end: event.endDate,
            component: vevent,
            timezone,
          }),
        );
        continue;
      }

      let iterator: ICAL.RecurExpansion;
      try {
        iterator = event.iterator();
      } catch {
        continue;
      }
      let iterations = 0;
      let next: ICAL.Time | null;
      while ((next = iterator.next() as ICAL.Time | null) && iterations < MAX_ITERATIONS_PER_EVENT) {
        iterations++;
        const startMs = next.toJSDate().getTime();
        if (startMs > windowEnd.getTime()) break;
        if (startMs < windowStart.getTime()) continue;
        if (out.length >= maxEvents) break;

        let start: ICAL.Time = next;
        let end: ICAL.Time = event.endDate;
        let item: ICAL.Event = event;
        try {
          const details = event.getOccurrenceDetails(next);
          start = details.startDate;
          end = details.endDate;
          item = details.item;
        } catch {
          // Fall back to the master's bounds when an override cannot be resolved.
        }
        const occurrenceComponent = item.component ?? vevent;
        // A RECURRENCE-ID override may itself be cancelled.
        if (componentStatus(occurrenceComponent) === 'CANCELLED') continue;
        out.push(
          occurrenceFrom({
            uid: item.uid || event.uid,
            title: safeText(item.summary) ?? item.uid ?? event.uid,
            location: safeText(item.location),
            description: safeText(item.description),
            start,
            end,
            component: occurrenceComponent,
            timezone,
          }),
        );
      }
    }
    return out;
  } finally {
    for (const tzid of addedTzids) {
      try {
        ICAL.TimezoneService.remove(tzid);
      } catch {
        // Removing an unknown/duplicate id is harmless.
      }
    }
  }
}

/** ical.js returns a plain `string` for a missing property; normalise the empties to null. */
function safeText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value);
  return text.length > 0 ? text : null;
}

// ---------------------------------------------------------------------------
// Outbound serialisation
// ---------------------------------------------------------------------------
export interface IcsTask {
  id: number;
  title: string;
  notes?: string | null;
  /** `YYYY-MM-DD`. */
  dueDate: string;
  priority?: string | null;
  visibility?: string | null;
  completed?: boolean;
  updatedAt?: string | null;
  createdAt?: string | null;
  containerTitle?: string | null;
}

export interface SerializeIcsOptions {
  calendarName: string;
  now?: Date;
}

/** Escape a value for an RFC 5545 text property. */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/** Fold one logical content line to <= 75 octets, continuing with a single space. */
export function foldIcsLine(line: string): string {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;
  const segments: string[] = [];
  let start = 0;
  while (start < bytes.length) {
    // Continuation lines carry a leading space, so they hold 74 octets of content.
    const limit = segments.length === 0 ? 75 : 74;
    let end = Math.min(start + limit, bytes.length);
    // Never split inside a multi-byte UTF-8 sequence.
    while (end > start && end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
    segments.push(bytes.subarray(start, end).toString('utf8'));
    start = end;
  }
  return segments.join('\r\n ');
}

function icsDate(date: string): string {
  return date.replace(/-/g, '');
}

function icsTimestamp(value: Date): string {
  const y = value.getUTCFullYear();
  const mo = pad2(value.getUTCMonth() + 1);
  const d = pad2(value.getUTCDate());
  const h = pad2(value.getUTCHours());
  const mi = pad2(value.getUTCMinutes());
  const s = pad2(value.getUTCSeconds());
  return `${y}${mo}${d}T${h}${mi}${s}Z`;
}

function titleCase(value: string): string {
  return value.length === 0 ? value : value[0]!.toUpperCase() + value.slice(1);
}

function buildDescription(task: IcsTask): string {
  const lines: string[] = [];
  lines.push(`Priority: ${titleCase(task.priority ?? 'normal')}`);
  if (task.containerTitle) lines.push(`List: ${task.containerTitle}`);
  lines.push(`Visibility: ${titleCase(task.visibility ?? 'family')}`);
  if (task.notes && task.notes.trim()) {
    lines.push('');
    lines.push(task.notes.trim());
  }
  return lines.join('\n');
}

function eventLines(task: IcsTask, now: Date): string[] {
  const start = icsDate(task.dueDate);
  const end = icsDate(shiftDate(task.dueDate, 1));
  const summary = (task.completed ? '✓ ' : '') + task.title + (task.containerTitle ? ` (${task.containerTitle})` : '');
  const stampSource = task.updatedAt ?? task.createdAt ?? null;
  const stamp = stampSource && !Number.isNaN(Date.parse(stampSource)) ? new Date(stampSource) : now;
  return [
    'BEGIN:VEVENT',
    `UID:task-${task.id}@criblist`,
    `DTSTAMP:${icsTimestamp(stamp)}`,
    `DTSTART;VALUE=DATE:${start}`,
    `DTEND;VALUE=DATE:${end}`,
    `SUMMARY:${escapeIcsText(summary)}`,
    `DESCRIPTION:${escapeIcsText(buildDescription(task))}`,
    `STATUS:${task.completed ? 'COMPLETED' : 'CONFIRMED'}`,
    'TRANSP:TRANSPARENT',
    'END:VEVENT',
  ];
}

/** Serialise tasks as an all-day VCALENDAR. Lines are folded and `\r\n`-terminated. */
export function serializeTasksToIcs(tasks: IcsTask[], options: SerializeIcsOptions): string {
  const now = options.now ?? new Date();
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//CribList//Tasks Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(options.calendarName)}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
  ];
  for (const task of tasks) {
    lines.push(...eventLines(task, now));
  }
  lines.push('END:VCALENDAR');
  return lines.map(foldIcsLine).join('\r\n') + '\r\n';
}
