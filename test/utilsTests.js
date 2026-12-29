import assert from 'assert/strict'

import sgf from '@sabaki/sgf'

import {
  cycleAreaValue,
  getAnalysisValue,
  isWebUrl,
  markupCleanupProperties,
} from '../src/modules/utils.js'

// cycleAreaValue backs the manual territory overrides in scoring/estimator mode.
// Area values are -1 (white) / 0 (neutral) / 1 (black), and `steps` advances a
// point that many positions through neutral -> black -> white, relative to
// whatever the estimate currently shows there.
describe('cycleAreaValue', () => {
  it('cycles a neutral point through black, white, back to neutral', () => {
    assert.strictEqual(cycleAreaValue(0, 1), 1)
    assert.strictEqual(cycleAreaValue(0, 2), -1)
    assert.strictEqual(cycleAreaValue(0, 3), 0)
  })

  it('advances relative to the current estimate, not from neutral', () => {
    assert.strictEqual(cycleAreaValue(1, 1), -1) // black estimate -> white
    assert.strictEqual(cycleAreaValue(-1, 1), 0) // white estimate -> neutral
  })

  it('wraps every three steps back to the estimate', () => {
    for (let base of [-1, 0, 1]) {
      assert.strictEqual(cycleAreaValue(base, 3), base)
      assert.strictEqual(cycleAreaValue(base, 6), base)
    }
  })
})

// Backs Tools -> Clean markup. The label category must strip old-style L[]
// labels (FF[3]) as well as modern LB[], since Sabaki reads and renders both;
// see #881.
describe('markupCleanupProperties', () => {
  it('cleans both old-style L[] and modern LB[] labels', () => {
    assert.deepStrictEqual(markupCleanupProperties.label, ['LB', 'L'])
  })

  it('maps every category to a non-empty list of property idents', () => {
    for (let [category, props] of Object.entries(markupCleanupProperties)) {
      assert.ok(
        Array.isArray(props) && props.length > 0,
        `${category} should map to a non-empty array`,
      )
      assert.ok(
        props.every((p) => typeof p === 'string' && /^[A-Z]+$/.test(p)),
        `${category} props should be SGF idents`,
      )
    }
  })
})

describe('isWebUrl', () => {
  it('accepts http and https addresses', () => {
    assert.ok(isWebUrl('https://sabaki.yichuanshen.de/'))
    assert.ok(isWebUrl('http://example.com/theme?a=1#b'))
    assert.ok(isWebUrl('HTTPS://EXAMPLE.COM'))
  })

  it('rejects every other scheme', () => {
    for (let url of [
      'file:///Applications/Calculator.app',
      'file://server/share/run.exe',
      'javascript:alert(1)',
      'ms-msdt:/id',
      'mailto:someone@example.com',
      'ftp://example.com/theme.asar',
      'httpx://example.com',
    ]) {
      assert.ok(!isWebUrl(url), url)
    }
  })

  it('rejects what is not an absolute address', () => {
    for (let url of [
      '',
      'example.com',
      '/etc/passwd',
      ' https',
      null,
      undefined,
    ]) {
      assert.ok(!isWebUrl(url), String(url))
    }
  })
})

// getAnalysisValue reads the SBKV/SBKS series for the analysis graph, where
// null means "not analysed" and leaves a gap instead of plotting a point.
describe('getAnalysisValue', () => {
  it('reads an empty value as missing, not as 0', () => {
    assert.strictEqual(getAnalysisValue({SBKV: ['']}, 'SBKV'), null)
    assert.strictEqual(getAnalysisValue({SBKS: ['']}, 'SBKS'), null)
  })

  it('reads a whitespace-only value as missing', () => {
    assert.strictEqual(getAnalysisValue({SBKS: [' ']}, 'SBKS'), null)
  })

  it('reads an absent property as missing', () => {
    assert.strictEqual(getAnalysisValue({B: ['dd']}, 'SBKV'), null)
    assert.strictEqual(getAnalysisValue({SBKV: []}, 'SBKV'), null)
  })

  it('reads numbers, including 0 and negative values', () => {
    assert.strictEqual(getAnalysisValue({SBKV: ['55.5']}, 'SBKV'), 55.5)
    assert.strictEqual(getAnalysisValue({SBKS: ['0']}, 'SBKS'), 0)
    assert.strictEqual(getAnalysisValue({SBKS: ['-0.5']}, 'SBKS'), -0.5)
    assert.strictEqual(getAnalysisValue({SBKS: [' 2 ']}, 'SBKS'), 2)
  })

  it('still reads a malformed value as NaN', () => {
    assert.deepStrictEqual(getAnalysisValue({SBKS: ['x']}, 'SBKS'), NaN)
  })

  it('reads empty values in a parsed SGF as missing', () => {
    let [root] = sgf.parse(
      '(;GM[1]SZ[19];B[dd]SBKV[55]SBKS[];W[pp]SBKV[]SBKS[0];B[dp]SBKV[60]SBKS[1.5])',
    )
    let nodes = []
    for (let node = root; node != null; node = node.children[0]) {
      nodes.push(node)
    }

    assert.deepStrictEqual(
      nodes.map((node) => [
        getAnalysisValue(node.data, 'SBKV'),
        getAnalysisValue(node.data, 'SBKS'),
      ]),
      [
        [null, null],
        [55, null],
        [null, 0],
        [60, 1.5],
      ],
    )
  })
})
