import { describe, expect, it } from 'vitest'
import { parseBrassB2BBulletins, parseBrassB2BRate, shouldAutoFetchTodayMarketRate } from './market-rate'

describe('BrassB2B market rate parsing', () => {
  it('selects the newest valid Brass channel bulletin instead of trusting feed order', () => {
    const xml = `
      <rss><channel>
        <item><description>Date : 15.07.2026 Jamnagar Brass Vilaity (Local): 832 Delhi</description></item>
        <item><description>Date : 16.07.2026 Jamnagar Brass Vilaity (Local): 845 Delhi</description></item>
      </channel></rss>`

    expect(parseBrassB2BRate(xml)).toEqual({ localRate: 845, date: '16.07.2026' })
  })

  it('extracts Honey Gulf, Honey Europe, and Brass Vilaity across all bulletins including &nbsp; padding', () => {
    const pad = '&nbsp;'.repeat(18)
    const xml = `
      <rss><channel>
        <item><description>Date : 22.12.2026 Jamnagar Honey Gulf.${pad}:${pad}795 Honey Europe/U.K. : 800 Brass Vilaity. (Local) : 748 Zinc Ingots</description></item>
        <item><description>Date : 23.12.2026 Jamnagar Honey Gulf.${pad}:${pad}802 Honey Europe/U.K. : 807 Brass Vilaity. (Local) : 750 Zinc Ingots</description></item>
      </channel></rss>`

    expect(parseBrassB2BBulletins(xml)).toEqual([
      { localRate: 750, honeyGulf: 802, honeyEurope: 807, date: '23.12.2026', isoDate: '2026-12-23' },
      { localRate: 748, honeyGulf: 795, honeyEurope: 800, date: '22.12.2026', isoDate: '2026-12-22' },
    ])
  })

  it('ignores bulletins without a valid local brass rate', () => {
    expect(parseBrassB2BRate('<rss><item><description>Brass channel unavailable</description></item></rss>')).toEqual({ localRate: null, date: '' })
  })

  it('auto-fetches today rate whenever today is missing even if historical rows exist', () => {
    expect(shouldAutoFetchTodayMarketRate({ requestedDate: '2026-12-23', todayIso: '2026-12-23', hasExactDayRecord: false })).toBe(true)
    expect(shouldAutoFetchTodayMarketRate({ requestedDate: '2026-12-23', todayIso: '2026-12-23', hasExactDayRecord: true })).toBe(false)
    expect(shouldAutoFetchTodayMarketRate({ requestedDate: '2026-12-21', todayIso: '2026-12-23', hasExactDayRecord: false })).toBe(false)
  })
})
