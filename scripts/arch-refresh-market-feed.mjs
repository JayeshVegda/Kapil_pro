import { execFileSync } from 'node:child_process'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { parseBrassBulletinsFromRss } from './brass-bulletin.mjs'
import { fileURLToPath } from 'node:url'

const positional = process.argv.slice(2).filter((arg) => !arg.startsWith('--'))
const flags = new Set(process.argv.slice(2).filter((arg) => arg.startsWith('--')))
const [target] = positional
if (!target) throw new Error('Supply a target RSS cache path')
const force = flags.has('--force')

const indiaClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})
const now = new Date()
const parts = Object.fromEntries(indiaClock.formatToParts(now).map(({ type, value }) => [type, value]))
const secondsToday = Number(parts.hour) * 3600 + Number(parts.minute) * 60 + Number(parts.second)
const opens = 10 * 3600 + 30 * 60

const today = [parts.year, parts.month, parts.day].join('-')
const yesterdayDate = new Date(`${today}T00:00:00Z`)
yesterdayDate.setUTCDate(yesterdayDate.getUTCDate() - 1)
const yesterday = yesterdayDate.toISOString().slice(0, 10)

let cachedDates = []
try {
  cachedDates = parseBrassBulletinsFromRss(readFileSync(target, 'utf8')).map((bulletin) => bulletin.date)
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}

const hasToday = cachedDates.includes(today)
if (!force && hasToday) {
  console.log('Today’s bulletin is already saved. No upstream request.')
  process.exit(0)
}

const latestCachedDate = cachedDates.sort().at(-1) || ''
const missingYesterdayOrOlder = latestCachedDate < yesterday
if (!force && secondsToday < opens && !missingYesterdayOrOlder) {
  console.log('Before 10:30 IST and previous bulletin is already cached. No upstream request.')
  process.exit(0)
}

const helper = fileURLToPath(new URL('./brass-localhub.mjs', import.meta.url))
const feed = execFileSync(process.execPath, [helper], {
  encoding: 'utf8', timeout: 25000, maxBuffer: 8388608,
})
const freshBulletins = parseBrassBulletinsFromRss(feed)
const freshLatest = freshBulletins.map((b) => b.date).sort().at(-1) || ''
if (freshBulletins.length === 0 || (!force && freshLatest <= latestCachedDate)) {
  console.log('No newer BrassB2B bulletin available yet. Keeping the saved feed.')
  process.exit(0)
}

const temporary = target + '.next'
writeFileSync(temporary, feed, { mode: 0o600 })
renameSync(temporary, target)
console.log(`Saved BrassB2B feed through ${freshLatest}.`)
