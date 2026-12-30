/** Session log files: list, read, saved timer tags and CSV export. The NDJSON log itself is never rewritten. */

import { createReadStream, createWriteStream, existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import { createInterface } from 'readline'
import { Readable } from 'stream'
import { pipeline } from 'stream/promises'
import { createCsvRowWriter, CSV_HEADER, type LogFilter } from '../../src/lib/logExport'
import type { TimerTag, TimerTagMap } from '../../src/lib/timerTags'

/** Same limit as the live list on the Logs page. */
export const READ_EVENT_LIMIT = 100_000

const SESSION_NAME = /^\d{4}-\d{2}-\d{2}_\d{6}(_\d+)?\.ndjson$/

export type SessionInfo = { name: string; sizeBytes: number }

export type SessionContent = {
  events: Record<string, unknown>[]
  /** Events in the file. More than `events.length` when only the newest are returned. */
  total: number
  tags: TimerTagMap
}

/** Full path of a session file. Throws for any name that is not a session log in `dir`. */
export function sessionPath(dir: string, name: string): string {
  if (typeof name !== 'string' || !SESSION_NAME.test(name)) {
    throw new Error('Unknown log session')
  }
  return join(dir, name)
}

function tagsPath(logPath: string): string {
  return logPath.replace(/\.ndjson$/, '.tags.json')
}

/** Newest first. Empty files are left out, they hold no events. */
export function listSessions(dir: string): SessionInfo[] {
  if (!existsSync(dir)) {
    return []
  }
  return readdirSync(dir)
    .filter((name) => SESSION_NAME.test(name))
    .map((name) => ({ name, sizeBytes: statSync(join(dir, name)).size }))
    .filter((item) => item.sizeBytes > 0)
    .sort((a, b) => b.name.localeCompare(a.name, 'en', { numeric: true }))
}

/** Temp file, then rename, so a crash leaves the previous tags readable. */
export function writeTags(logPath: string, tags: TimerTagMap): void {
  const path = tagsPath(logPath)
  const temp = `${path}.tmp`
  writeFileSync(temp, JSON.stringify({ version: 1, tags }), 'utf8')
  renameSync(temp, path)
}

function isTimerTag(value: unknown): value is TimerTag {
  const tag = value as Partial<TimerTag> | null
  return (
    tag != null &&
    typeof tag === 'object' &&
    (tag.mode === 'skidpad' || tag.mode === 'autox') &&
    typeof tag.lap === 'number' &&
    typeof tag.tag === 'string'
  )
}

/** Logs from before tags were saved have no tags file and give an empty map. */
export function readTags(logPath: string): TimerTagMap {
  const path = tagsPath(logPath)
  if (!existsSync(path)) {
    return {}
  }
  const raw = JSON.parse(readFileSync(path, 'utf8')) as { tags?: Record<string, unknown> }
  const tags: TimerTagMap = {}
  for (const [key, value] of Object.entries(raw.tags ?? {})) {
    if (isTimerTag(value)) {
      tags[key] = value
    }
  }
  return tags
}

async function* logLines(path: string): AsyncGenerator<string> {
  const lines = createInterface({ input: createReadStream(path, 'utf8'), crlfDelay: Infinity })
  for await (const line of lines) {
    if (line.trim()) {
      yield line
    }
  }
}

export async function readSession(logPath: string): Promise<SessionContent> {
  let kept: string[] = []
  let total = 0
  for await (const line of logLines(logPath)) {
    kept.push(line)
    total += 1
    if (kept.length >= READ_EVENT_LIMIT * 2) {
      kept = kept.slice(-READ_EVENT_LIMIT)
    }
  }
  const events: Record<string, unknown>[] = []
  for (const line of kept.slice(-READ_EVENT_LIMIT)) {
    try {
      const evt: unknown = JSON.parse(line)
      if (evt && typeof evt === 'object' && !Array.isArray(evt)) {
        events.push(evt as Record<string, unknown>)
      }
    } catch {
      // A line cut short by a crash stays in the file and in the CSV, but has no columns to show.
      total -= 1
    }
  }
  return { events, total, tags: readTags(logPath) }
}

/** Reads the whole file, so rows past the on-screen limit are included. Returns the number of rows written. */
export async function exportCsv(
  logPath: string,
  outPath: string,
  filter: LogFilter,
  tags: TimerTagMap
): Promise<number> {
  const toRow = createCsvRowWriter(tags, filter)
  const temp = `${outPath}.tmp`
  let rows = 0
  async function* csv(): AsyncGenerator<string> {
    yield `${CSV_HEADER}\r\n`
    for await (const line of logLines(logPath)) {
      const row = toRow(line)
      if (row != null) {
        rows += 1
        yield `${row}\r\n`
      }
    }
  }
  try {
    await pipeline(Readable.from(csv()), createWriteStream(temp, 'utf8'))
    renameSync(temp, outPath)
  } catch (err) {
    rmSync(temp, { force: true })
    throw err
  }
  return rows
}
