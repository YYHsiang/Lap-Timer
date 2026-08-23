export type XYPoint = { x: number; y: number }

export type RansacLinearResult = {
  slope: number
  intercept: number
  inlierCount: number
  total: number
}

const DEFAULT_THRESHOLD_US = 50
const DEFAULT_MAX_ITER = 100
const MIN_POINTS = 3

function fitTwoPoints(a: XYPoint, b: XYPoint): { slope: number; intercept: number } {
  const dx = b.x - a.x
  if (Math.abs(dx) < 1e-12) {
    return { slope: 0, intercept: a.y }
  }
  const slope = (b.y - a.y) / dx
  return { slope, intercept: a.y - slope * a.x }
}

function residualUs(p: XYPoint, slope: number, intercept: number): number {
  return Math.abs(p.y - (slope * p.x + intercept))
}

function leastSquares(points: XYPoint[]): { slope: number; intercept: number } {
  const n = points.length
  if (n === 0) {
    return { slope: 0, intercept: 0 }
  }
  if (n === 1) {
    return { slope: 0, intercept: points[0].y }
  }
  let sumX = 0
  let sumY = 0
  let sumXX = 0
  let sumXY = 0
  for (const p of points) {
    sumX += p.x
    sumY += p.y
    sumXX += p.x * p.x
    sumXY += p.x * p.y
  }
  const denom = n * sumXX - sumX * sumX
  if (Math.abs(denom) < 1e-12) {
    return { slope: 0, intercept: sumY / n }
  }
  const slope = (n * sumXY - sumX * sumY) / denom
  const intercept = (sumY - slope * sumX) / n
  return { slope, intercept }
}

function pickIndex(len: number, exclude?: number): number {
  if (len <= 1) {
    return 0
  }
  let idx = Math.floor(Math.random() * len)
  while (exclude != null && idx === exclude && len > 1) {
    idx = Math.floor(Math.random() * len)
  }
  return idx
}

/** RANSAC linear fit; slope is µs/s when x is seconds and y is µs. */
export function ransacLinear(
  points: XYPoint[],
  thresholdUs = DEFAULT_THRESHOLD_US,
  maxIter = DEFAULT_MAX_ITER
): RansacLinearResult | null {
  if (points.length < MIN_POINTS) {
    return null
  }

  let bestInliers: XYPoint[] = []
  let bestCount = 0

  for (let iter = 0; iter < maxIter; iter++) {
    const i = pickIndex(points.length)
    let j = pickIndex(points.length, i)
    if (i === j) {
      continue
    }
    const { slope, intercept } = fitTwoPoints(points[i], points[j])
    const inliers: XYPoint[] = []
    for (const p of points) {
      if (residualUs(p, slope, intercept) <= thresholdUs) {
        inliers.push(p)
      }
    }
    if (inliers.length > bestCount) {
      bestCount = inliers.length
      bestInliers = inliers
    }
  }

  if (bestInliers.length < 2) {
    return null
  }

  const { slope, intercept } = leastSquares(bestInliers)
  return {
    slope,
    intercept,
    inlierCount: bestInliers.length,
    total: points.length
  }
}

/** Two endpoints for drawing a fit line across the x span. */
export function fitLineEndpoints(
  fit: RansacLinearResult,
  xMin: number,
  xMax: number
): XYPoint[] {
  if (xMax <= xMin) {
    const y = fit.slope * xMin + fit.intercept
    return [
      { x: xMin, y },
      { x: xMin + 1, y: fit.slope * (xMin + 1) + fit.intercept }
    ]
  }
  return [
    { x: xMin, y: fit.slope * xMin + fit.intercept },
    { x: xMax, y: fit.slope * xMax + fit.intercept }
  ]
}
