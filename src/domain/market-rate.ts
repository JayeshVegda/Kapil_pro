import { useCallback, useEffect, useState } from 'react'
import { getMarketRateUrl } from '@/app/env'
import { pb } from '@/data/pocketbase'
import { formatFullDate, getLocalIsoDate } from '@/lib/date'

const MARKET_RATE_CACHE_KEY = 'billing.marketRate.cache.v1'
const MARKET_RATE_URL = getMarketRateUrl()

export type MarketRateState = {
  rate: number
  rateDate: string
  status: string
  source: string
  previousRate: number | null
  change: number | null
}

function getTodayLocalIso() {
  return getLocalIsoDate()
}

function normalizeFeedDate(rawDate: string) {
  if (!rawDate) return getTodayLocalIso()
  const m = rawDate.match(/^(\d{2})\.(\d{2})\.(\d{4})$/)
  if (!m) return getTodayLocalIso()
  return `${m[3]}-${m[2]}-${m[1]}`
}

function dayRange(dateIso: string) {
  const day = String(dateIso || getTodayLocalIso()).slice(0, 10)
  const next = new Date(`${day}T00:00:00`)
  next.setDate(next.getDate() + 1)
  return {
    start: day,
    end: getLocalIsoDate(next),
  }
}

export type ParsedBrassBulletin = {
  localRate: number
  honeyGulf: number
  honeyEurope: number
  date: string
  isoDate: string
}

export function shouldAutoFetchTodayMarketRate({
  requestedDate,
  todayIso,
  hasExactDayRecord,
}: {
  requestedDate: string
  todayIso: string
  hasExactDayRecord: boolean
}) {
  return requestedDate === todayIso && !hasExactDayRecord
}

export function parseBrassB2BBulletins(xmlText: string): ParsedBrassBulletin[] {
  const items = xmlText.match(/<item>[\s\S]*?<\/item>/gi) ?? [xmlText]
  const localPatterns = [
    /Brass\s+Vilaity[\s\S]{0,80}?:\s*[^0-9]*(\d{3,4})/i,
    /Brass\s+Vilality[\s\S]{0,80}?:\s*[^0-9]*(\d{3,4})/i,
    /Local[\s\S]{0,40}?:\s*[^0-9]*(\d{3,4})/i,
  ]
  const parsedItems = items
    .map((item) => {
      const normalizedItem = item.replace(/&nbsp;/gi, ' ')
      const jamnagarBlock = (normalizedItem.match(/Jamnagar[\s\S]*?(?:Delhi|Zinc|Copper|MCX|Disclaimer)/i) || [normalizedItem])[0]
      let localRate: number | null = null
      for (const pattern of localPatterns) {
        const m = jamnagarBlock.match(pattern)
        if (m) {
          localRate = Number(m[1])
          break
        }
      }
      const gulfMatch = jamnagarBlock.match(/Honey\s+Gulf\.?[\s\S]{0,160}?:\s*[^0-9]*(\d{3,4})/i)
      const europeMatch = jamnagarBlock.match(/Honey\s+Europe(?:\/U\.?K\.?)?\.?[\s\S]{0,160}?:\s*[^0-9]*(\d{3,4})/i)
      const dateMatch = normalizedItem.match(/Date\s*:\s*(\d{2}\.\d{2}\.\d{4})/i)
      const date = dateMatch ? dateMatch[1] : ''
      return {
        localRate: localRate ?? 0,
        honeyGulf: gulfMatch ? Number(gulfMatch[1]) : 0,
        honeyEurope: europeMatch ? Number(europeMatch[1]) : 0,
        date,
        isoDate: normalizeFeedDate(date),
      }
    })
    .filter((item) => item.localRate > 0)
  parsedItems.sort((a, b) => b.isoDate.localeCompare(a.isoDate))
  return parsedItems
}

export function parseBrassB2BRate(xmlText: string) {
  const latest = parseBrassB2BBulletins(xmlText)[0]
  if (!latest) return { localRate: null, date: '' }
  return { localRate: latest.localRate, date: latest.date }
}

async function fetchMarketRateViaProxy() {
  const separator = MARKET_RATE_URL.includes('?') ? '&' : '?'
  const url = `${MARKET_RATE_URL}${separator}_=${Date.now()}`
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 10_000)
  try {
    const res = await fetch(url, {
      cache: 'no-store',
      headers: {
        Accept: 'application/rss+xml,application/xml,text/xml,*/*',
        'Cache-Control': 'no-cache',
      },
      signal: controller.signal,
    })
    const txt = await res.text()
    if (!res.ok) {
      return { text: '', source: MARKET_RATE_URL, error: `Proxy returned ${res.status}` }
    }
    if (!txt || txt.length < 50) {
      return { text: '', source: MARKET_RATE_URL, error: 'Proxy returned empty/short body' }
    }
    const lower = txt.toLowerCase()
    if (!lower.includes('<rss') && !lower.includes('<feed')) {
      return { text: '', source: MARKET_RATE_URL, error: 'Proxy did not return RSS/XML response' }
    }
    return { text: txt, source: MARKET_RATE_URL, error: '' }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'unknown fetch error'
    return { text: '', source: MARKET_RATE_URL, error: msg }
  } finally {
    clearTimeout(timeout)
  }
}

async function saveMarketRateDayRecord(
  rate: number,
  rateDate: string,
  extra?: { honeyGulf?: number; honeyEurope?: number },
) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(rateDate)
    ? rateDate
    : getLocalIsoDate()
  const honeyGulf = extra?.honeyGulf ?? 0
  const honeyEurope = extra?.honeyEurope ?? 0
  const payload = {
    date: day,
    vilaity: rate,
    honey_gulf: honeyGulf,
    honey_europe: honeyEurope,
    source: 'rss_auto',
    note: 'Jamnagar local rate',
  }
  const range = dayRange(day)
  const existing = await pb.collection('brass_rates').getFirstListItem(`date >= "${range.start}" && date < "${range.end}"`).catch(() => null)
  if (existing) {
    const patch: Record<string, unknown> = { vilaity: rate }
    if (honeyGulf > 0 && Number(existing.honey_gulf ?? 0) === 0) patch.honey_gulf = honeyGulf
    if (honeyEurope > 0 && Number(existing.honey_europe ?? 0) === 0) patch.honey_europe = honeyEurope
    await pb.collection('brass_rates').update(existing.id, patch)
    return
  }
  await pb.collection('brass_rates').create(payload)
}

async function backfillMissingFeedRates(bulletins: ParsedBrassBulletin[]) {
  if (bulletins.length === 0) return
  const oldestIso = bulletins[bulletins.length - 1].isoDate
  const existingRows = await pb.collection('brass_rates').getFullList({
    filter: `date >= "${oldestIso}"`,
    fields: 'id,date,vilaity,honey_gulf,honey_europe',
  }).catch(() => null)
  if (!existingRows) return
  const byDay = new Map(existingRows.map((row) => [String(row.date || '').slice(0, 10), row]))
  for (const bulletin of bulletins) {
    const existing = byDay.get(bulletin.isoDate)
    if (!existing) {
      await pb.collection('brass_rates').create({
        date: bulletin.isoDate,
        vilaity: bulletin.localRate,
        honey_gulf: bulletin.honeyGulf,
        honey_europe: bulletin.honeyEurope,
        source: 'rss_auto',
        note: 'Jamnagar local rate',
      })
      continue
    }
    const patch: Record<string, unknown> = {}
    if (Number(existing.vilaity ?? 0) !== bulletin.localRate) patch.vilaity = bulletin.localRate
    if (bulletin.honeyGulf > 0 && Number(existing.honey_gulf ?? 0) === 0) patch.honey_gulf = bulletin.honeyGulf
    if (bulletin.honeyEurope > 0 && Number(existing.honey_europe ?? 0) === 0) patch.honey_europe = bulletin.honeyEurope
    if (Object.keys(patch).length > 0) {
      await pb.collection('brass_rates').update(existing.id, patch)
    }
  }
}

async function loadMarketRateDayRecord(dateIso: string) {
  try {
    const range = dayRange(dateIso)
    const record = await pb.collection('brass_rates').getFirstListItem(`date >= "${range.start}" && date < "${range.end}"`)
    const amount = Number(record.vilaity ?? 0)
    if (!Number.isFinite(amount) || amount <= 0) return null
    return {
      rate: amount,
      rateDate: formatFullDate(String(record.date || dateIso)),
    }
  } catch {
    return null
  }
}

export async function loadSavedMarketRateForDate(dateIso: string) {
  return (await loadMarketRateDayRecord(dateIso)) ?? (await loadNearestMarketRateRecord(dateIso))
}

async function loadPreviousMarketRateRecord(dateIso: string) {
  try {
    const range = dayRange(dateIso)
    const page = await pb.collection('brass_rates').getList(1, 1, {
      filter: `date < "${range.start}"`,
      sort: '-date',
    })
    const record = page.items[0]
    if (!record) return null
    const amount = Number(record.vilaity ?? 0)
    if (!Number.isFinite(amount) || amount <= 0) return null
    return amount
  } catch {
    return null
  }
}

async function loadNearestMarketRateRecord(dateIso: string) {
  try {
    const range = dayRange(dateIso)
    const page = await pb.collection('brass_rates').getList(1, 1, {
      filter: `date < "${range.start}"`,
      sort: '-date',
    })
    const record = page.items[0]
    if (!record) return null
    const amount = Number(record.vilaity ?? 0)
    if (!Number.isFinite(amount) || amount <= 0) return null
    return {
      rate: amount,
      rateDate: formatFullDate(String(record.date || '')),
    }
  } catch {
    return null
  }
}

function loadCachedMarketRate(setState: (v: MarketRateState) => void) {
  try {
    const raw = localStorage.getItem(MARKET_RATE_CACHE_KEY)
    if (!raw) return false
    const parsed = JSON.parse(raw)
    if (!Number.isFinite(Number(parsed.localRate))) return false
    setState({
      rate: Number(parsed.localRate),
      rateDate: String(parsed.rateDate || ''),
      status: String(parsed.status || 'Using cached market rate'),
      source: String(parsed.source || 'cache'),
      previousRate: Number.isFinite(Number(parsed.previousRate)) ? Number(parsed.previousRate) : null,
      change: Number.isFinite(Number(parsed.change)) ? Number(parsed.change) : null,
    })
    return true
  } catch {
    return false
  }
}

function saveCachedMarketRate(next: MarketRateState) {
  try {
    localStorage.setItem(
      MARKET_RATE_CACHE_KEY,
      JSON.stringify({
        localRate: next.rate,
        rateDate: next.rateDate,
        status: next.status,
        source: next.source,
        previousRate: next.previousRate,
        change: next.change,
        savedAt: new Date().toISOString(),
      }),
    )
  } catch {
    // ignore storage errors
  }
}

export function useMarketRate(targetDate = getTodayLocalIso()) {
  const [state, setState] = useState<MarketRateState>({
    rate: 0,
    rateDate: 'Not refreshed yet',
    status: 'Market rate not fetched yet.',
    source: '',
    previousRate: null,
    change: null,
  })
  const refresh = useCallback(async (options?: { isAuto?: boolean; targetDate?: string }) => {
    const isAuto = Boolean(options?.isAuto)
    const requestedDate = options?.targetDate || targetDate || getTodayLocalIso()
    setState((prev) => ({
      ...prev,
      status: prev.rate > 0 ? prev.status : isAuto ? 'Auto update in progress...' : 'Refreshing...',
    }))
    const fetched = await fetchMarketRateViaProxy()
    if (!fetched.text) {
      const nearest = await loadNearestMarketRateRecord(requestedDate)
      if (nearest) {
        const previousRate = await loadPreviousMarketRateRecord(requestedDate)
        const fallback: MarketRateState = {
          rate: nearest.rate,
          rateDate: nearest.rateDate,
          status: `Using saved rate for ${nearest.rateDate}`,
          source: 'db-fallback',
          previousRate,
          change: previousRate == null ? null : nearest.rate - previousRate,
        }
        setState(fallback)
        saveCachedMarketRate(fallback)
        return false
      }
      setState((prev) => ({ ...prev, status: `Fetch failed: ${fetched.error || 'unknown error'}` }))
      return false
    }
    const bulletins = parseBrassB2BBulletins(fetched.text)
    const latest = bulletins[0]
    if (!latest) {
      const nearest = await loadNearestMarketRateRecord(requestedDate)
      if (nearest) {
        const fallback: MarketRateState = {
          rate: nearest.rate,
          rateDate: nearest.rateDate,
          status: `Using saved rate for ${nearest.rateDate} (BrassB2B feed had no valid rate)`,
          source: 'db-fallback',
          previousRate: null,
          change: null,
        }
        setState(fallback)
        saveCachedMarketRate(fallback)
        return false
      }
      if (loadCachedMarketRate(setState)) return false
      setState((prev) => ({ ...prev, status: 'BrassB2B feed fetched but no valid local rate was found.' }))
      return false
    }
    const matchingDay = bulletins.find((item) => item.isoDate === requestedDate)
    const chosen = matchingDay ?? latest
    const normalizedDate = chosen.isoDate
    const feedPrev = bulletins.find((item) => item.isoDate < normalizedDate)?.localRate ?? null
    const previousRate = feedPrev ?? (await loadPreviousMarketRateRecord(normalizedDate))
    const hasRequestedDay = chosen.isoDate === requestedDate
    const next: MarketRateState = {
      rate: chosen.localRate,
      rateDate: chosen.date || formatFullDate(normalizedDate),
      status: hasRequestedDay
        ? isAuto ? 'Daily rate loaded' : 'Rate refreshed'
        : `Using saved rate for ${chosen.date || formatFullDate(normalizedDate)}`,
      source: fetched.source,
      previousRate,
      change: previousRate == null ? null : chosen.localRate - previousRate,
    }
    setState(next)
    if (requestedDate === getTodayLocalIso()) {
      saveCachedMarketRate(next)
    }
    void (async () => {
      try {
        if (bulletins.length > 1) {
          await backfillMissingFeedRates(bulletins)
        } else {
          await saveMarketRateDayRecord(chosen.localRate, normalizedDate, {
            honeyGulf: chosen.honeyGulf,
            honeyEurope: chosen.honeyEurope,
          })
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'database save failed'
        setState((prev) => ({ ...prev, status: `Rate loaded from BrassB2B; database save failed: ${message}` }))
      }
    })()
    return true
  }, [targetDate])

  useEffect(() => {
    const requestedDate = targetDate || getTodayLocalIso()
    const todayIso = getTodayLocalIso()
    if (requestedDate === todayIso) {
      loadCachedMarketRate(setState)
    }
    let cancelled = false
    let lastAutoAttemptAt = 0

    const syncStartupOrFocus = async () => {
      const exactDay = await loadMarketRateDayRecord(requestedDate)
      if (cancelled) return
      if (exactDay) {
        const previousRate = await loadPreviousMarketRateRecord(requestedDate)
        if (cancelled) return
        const next: MarketRateState = {
          rate: exactDay.rate,
          rateDate: exactDay.rateDate,
          status: `Loaded for ${formatFullDate(requestedDate)}`,
          source: 'db',
          previousRate,
          change: previousRate == null ? null : exactDay.rate - previousRate,
        }
        setState(next)
        if (requestedDate === todayIso) saveCachedMarketRate(next)
        return
      }
      const nearest = await loadNearestMarketRateRecord(requestedDate)
      if (cancelled) return
      if (nearest) {
        const next: MarketRateState = {
          rate: nearest.rate,
          rateDate: nearest.rateDate,
          status: `Loaded nearest saved rate (${nearest.rateDate})`,
          source: 'db',
          previousRate: null,
          change: null,
        }
        setState(next)
        if (requestedDate === todayIso) saveCachedMarketRate(next)
      }
      if (shouldAutoFetchTodayMarketRate({ requestedDate, todayIso, hasExactDayRecord: false })) {
        lastAutoAttemptAt = Date.now()
        void refresh({ isAuto: true, targetDate: requestedDate })
        return
      }
      if (!nearest) {
        setState({
          rate: 0,
          rateDate: requestedDate,
          status: `No saved market rate found for ${formatFullDate(requestedDate)}`,
          source: 'db',
          previousRate: null,
          change: null,
        })
      }
    }

    void syncStartupOrFocus()

    if (typeof window === 'undefined' || requestedDate !== todayIso) {
      return () => {
        cancelled = true
      }
    }

    const handleWakeOrFocus = () => {
      if (document.visibilityState === 'hidden') return
      if (Date.now() - lastAutoAttemptAt < 60_000) return
      void syncStartupOrFocus()
    }
    window.addEventListener('focus', handleWakeOrFocus)
    document.addEventListener('visibilitychange', handleWakeOrFocus)
    return () => {
      cancelled = true
      window.removeEventListener('focus', handleWakeOrFocus)
      document.removeEventListener('visibilitychange', handleWakeOrFocus)
    }
  }, [refresh, targetDate])

  return { marketRate: state, refreshMarketRate: refresh }
}
