import type { XYPoint } from '@/lib/ransacLinear'
import { ransacLinear } from '@/lib/ransacLinear'

export type DriftFitStats = {
  slope: number
  intercept: number
  slopeSe: number
  inlierCount: number
  total: number
  ready3dp: boolean
  readyQuick: boolean
}

const SE_PRECISE = 0.0005 // half LSB @ 0.001 µs/s
const QUICK_MIN_N = 50
const FALLBACK_SIGMA_US = 40

/**
 * Approximate SE(slope) for equally spaced samples (Δt seconds).
 * SE ≈ σ √12 / (Δt √(n(n²−1)))
 */
export function slopeSeApprox(n: number, deltaTSec: number, sigmaUs = FALLBACK_SIGMA_US): number {
  if (n < 3 || deltaTSec <= 0) {
    return Number.POSITIVE_INFINITY
  }
  const denom = deltaTSec * Math.sqrt(n * (n * n - 1))
  if (denom < 1e-12) {
    return Number.POSITIVE_INFINITY
  }
  return (sigmaUs * Math.sqrt(12)) / denom
}

function rmsResidualUs(points: XYPoint[], slope: number, intercept: number): number {
  if (points.length === 0) {
    return FALLBACK_SIGMA_US
  }
  let sumSq = 0
  for (const p of points) {
    const r = p.y - (slope * p.x + intercept)
    sumSq += r * r
  }
  return Math.sqrt(sumSq / points.length)
}

export function computeDriftFitStats(
  points: { tSec: number; deltaUs: number }[],
  intervalSec = 3
): DriftFitStats | null {
  const xy = points.map((p) => ({ x: p.tSec, y: p.deltaUs }))
  const fit = ransacLinear(xy)
  if (!fit) {
    return null
  }

  // Rebuild inlier set with same threshold as ransac (50 µs) for σ estimate.
  const inliers: XYPoint[] = []
  for (const p of xy) {
    if (Math.abs(p.y - (fit.slope * p.x + fit.intercept)) <= 50) {
      inliers.push(p)
    }
  }
  const sigma = Math.max(5, rmsResidualUs(inliers.length >= 2 ? inliers : xy, fit.slope, fit.intercept))
  const slopeSe = slopeSeApprox(fit.total, intervalSec, sigma)

  return {
    slope: fit.slope,
    intercept: fit.intercept,
    slopeSe,
    inlierCount: fit.inlierCount,
    total: fit.total,
    ready3dp: fit.total >= 150 && slopeSe <= SE_PRECISE,
    readyQuick: fit.total >= QUICK_MIN_N
  }
}

export function formatDriftRate1000(rate1000: number): string {
  const v = rate1000 / 1000
  return `${v >= 0 ? '+' : ''}${v.toFixed(3)} µs/s`
}

/** Observed Δ(slave−master) slope → rate1000 for display / host command (same sign as the plot).
 * Teensy firmware converts to soft-clock correction = −rate at sync drift pending/set. */
export function slopeToRate1000(slope: number): number {
  return Math.round(slope * 1000)
}
