import { execFileSync } from 'node:child_process'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { parseBrassBulletinsFromRss } from './brass-bulletin.mjs'
import { fileURLToPath } from 'node:url'

const [target] = process.argv.slice(2)
if (!target) throw new Error('Supply a target RSS cache path')

const indiaClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})
const now = new Date()
const parts = Object.fromEntries(indiaClock.formatToParts(now).map(({ type, value }) => [type, value]))
const secondsToday = Number(parts.hour) * 3600 + Number(parts.minute) * 60 + Number(parts.second)
const opens = 10 * 3600 + 30 * 60
const closes = 11 * 3600
if (secondsToday < opens || secondsToday >= closes) {
  console.log('Outside the 10:30–11:00 IST feed window. No upstream request.')
  process.exit(0)
}

const today = [parts.year, parts.month, parts.day].join('-')
const containsToday = (feed) => parseBrassBulletinsFromRss(feed).some((bulletin) => bulletin.date === today)
try {
  if (containsToday(readFileSync(target, 'utf8'))) {
    console.log('Today’s bulletin is already saved. No upstream request.')
    process.exit(0)
  }
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}

const helper = fileURLToPath(new URL('./brass-localhub.mjs', import.meta.url))
const remainingMs = (closes - secondsToday) * 1000 - now.getMilliseconds()
const feed = execFileSync(process.execPath, [helper], {
  encoding: 'utf8', timeout: Math.min(25000, remainingMs), maxBuffer: 8388608,
})
if (!containsToday(feed)) {
  console.log('Today’s bulletin is not available. Keeping the saved feed.')
  process.exit(0)
}

const temporary = target + '.next'
writeFileSync(temporary, feed, { mode: 0o600 })
renameSync(temporary, target)
console.log('Saved today’s BrassB2B bulletin.')
