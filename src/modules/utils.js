// Pure utility functions with no Electron/Node-specific dependencies
// Safe to import in test environments

let id = 0

export function noop() {}

export function getId() {
  return ++id
}

export function hash(str) {
  let chr
  let hash = 0
  if (str.length == 0) return hash

  for (let i = 0; i < str.length; i++) {
    chr = str.charCodeAt(i)
    hash = (hash << 5) - hash + chr
    hash = hash & hash
  }

  return hash
}

export function equals(a, b) {
  if (a === b) return true
  if (a == null || b == null) return a == b

  let t = Object.prototype.toString.call(a)
  if (t !== Object.prototype.toString.call(b)) return false

  let aa = t === '[object Array]'
  let ao = t === '[object Object]'

  if (aa) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!equals(a[i], b[i])) return false
    return true
  } else if (ao) {
    let kk = Object.keys(a)
    if (kk.length !== Object.keys(b).length) return false
    for (let i = 0; i < kk.length; i++) {
      let k = kk[i]
      if (!(k in b)) return false
      if (!equals(a[k], b[k])) return false
    }
    return true
  }

  return false
}

export function shallowEquals(a, b) {
  return a == null || b == null
    ? a === b
    : a === b || (a.length === b.length && a.every((x, i) => x == b[i]))
}

export function vertexEquals([a, b], [c, d]) {
  return a === c && b === d
}

export function lexicalCompare(a, b) {
  if (!a.length || !b.length) return a.length - b.length
  return a[0] < b[0]
    ? -1
    : a[0] > b[0]
      ? 1
      : lexicalCompare(a.slice(1), b.slice(1))
}

export function typographer(input) {
  return input
    .replace(/\.{3}/g, '\u2026')
    .replace(/(\S)'/g, '$1\u2019')
    .replace(/(\S)"/g, '$1\u201d')
    .replace(/'(\S)/g, '\u2018$1')
    .replace(/"(\S)/g, '\u201c$1')
    .replace(/(\s)-(\s)/g, '$1\u2013$2')
}

export function normalizeEndings(input) {
  return input.replace(/\r/g, '')
}

export function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function isWebUrl(url) {
  try {
    return ['http:', 'https:'].includes(new URL(url).protocol)
  } catch (err) {
    return false
  }
}

export function getScore(board, areaMap, {komi = 0, handicap = 0} = {}) {
  let score = {
    area: [0, 0],
    territory: [0, 0],
    captures: [1, -1].map((sign) => board.getCaptures(sign)),
  }

  for (let x = 0; x < board.width; x++) {
    for (let y = 0; y < board.height; y++) {
      let z = areaMap[y][x]
      let index = z > 0 ? 0 : 1

      score.area[index] += Math.abs(Math.sign(z))
      if (board.get([x, y]) === 0)
        score.territory[index] += Math.abs(Math.sign(z))
    }
  }

  score.area = score.area.map(Math.round)
  score.territory = score.territory.map(Math.round)

  score.areaScore = score.area[0] - score.area[1] - komi - handicap
  score.territoryScore =
    score.territory[0] -
    score.territory[1] +
    score.captures[0] -
    score.captures[1] -
    komi

  return score
}

// Advance an area-map value -- -1 (white) / 0 (neutral) / 1 (black) -- by
// `steps` positions through the neutral -> black -> white cycle. Backs the
// manual territory overrides in scoring/estimator mode, where each overridden
// point stores how many steps it's been nudged from the estimate (1 or 2).
export function cycleAreaValue(value, steps) {
  return ((value + 1 + steps) % 3) - 1
}

// The number stored in an analysis property (SBKV win rate, SBKS score lead)
// of a node's data, or null when the property is missing or empty (`SBKV[]`),
// so the analysis graph shows the node as unanalysed instead of as 0. Other
// values are coerced with `+`, as before, so a malformed one is still NaN.
export function getAnalysisValue(data, property) {
  let values = data[property]
  if (values == null || values[0] == null) return null

  let value = values[0].trim()
  return value === '' ? null : +value
}

// The file to open that was passed on the command line at launch, or null.
// `argv[0]` is the binary; everything that isn't a file to open is filtered out:
// flags (any leading '-', so Chromium's '--no-sandbox' and macOS's '-psn_...'
// both go), the dev-mode entry '.', and the packaged-app entry ('*.asar'). Some
// Clean Markup category -> SGF properties. `label` covers both LB[] and
// old-style L[], both of which Sabaki renders.
export const markupCleanupProperties = {
  cross: ['MA'],
  triangle: ['TR'],
  square: ['SQ'],
  circle: ['CR'],
  line: ['LN'],
  arrow: ['AR'],
  label: ['LB', 'L'],
  comments: ['C', 'N'],
  annotations: ['DM', 'GB', 'GW', 'UC', 'BM', 'DO', 'IT', 'TE'],
  hotspots: ['HO'],
  winrate: ['SBKV', 'SBKS'],
}
