import assert from 'assert/strict'
import {readFileSync, existsSync} from 'fs'
import {join} from 'path'
import {fromDimensions as newBoard} from '@sabaki/go-board'

import {
  parseAnalysis,
  summarizeAnalysis,
  getAnalysisProperties,
  getAnalysisHeatMapCell,
} from '../src/modules/analysis.js'
import * as gametree from '../src/modules/gametree.js'

// These tests verify the GTP analysis parser (the SBKV / scoreLead extraction
// path) against GOLDEN TRANSCRIPTS  (real `info ...` lines recorded from real
// engines by scripts/engine-transcripts/capture.mjs). The fixtures are replayed
// here so we test the exact output dialects engines emit, deterministically and
// without an engine at test time.
//
// Regenerate the fixtures with `npm run gen:engine-transcripts` after adding an engine
// version or SGF to scripts/engine-transcripts/engines.config.mjs.

const RES = join(__dirname, 'resources', 'engine-transcripts')
const manifestPath = join(RES, 'manifest.json')

// The last `info` line of a transcript is the most-settled analysis update —
// the one whose values ultimately get written to the node as SBKV/SBKS.
function lastInfoLine(file) {
  let lines = readFileSync(join(RES, file), 'utf8')
    .split('\n')
    .filter((l) => l.startsWith('info '))
  return lines[lines.length - 1]
}

if (!existsSync(manifestPath)) {
  describe('parseAnalysis (golden engine transcripts)', () => {
    it('requires generated transcripts — run `npm run gen:engine-transcripts`', () => {
      assert.fail(`missing ${manifestPath}`)
    })
  })
} else {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))

  describe('parseAnalysis (golden engine transcripts)', () => {
    it('has at least one captured transcript', () => {
      assert(manifest.cells.length > 0, 'no transcript cells in manifest')
    })

    for (const cell of manifest.cells) {
      describe(`${cell.engineId} · ${cell.sgf} · ${cell.command}`, () => {
        const board = newBoard(cell.boardSize, cell.boardSize)
        const winrateFormat =
          cell.command === 'kata-analyze' ? 'float' : 'integer'
        // Parse inside before() (not at collection time) so a parser throw on a
        // bad fixture fails this block's tests, not the whole suite's collection.
        let variations
        before(() => {
          variations = parseAnalysis(
            lastInfoLine(cell.file),
            board,
            winrateFormat,
          )
        })

        it('parses at least one variation', () => {
          assert(Array.isArray(variations) && variations.length > 0)
        })

        it('extracts winrate as a percentage in [0, 100] (the SBKV domain)', () => {
          for (const v of variations) {
            assert(
              typeof v.winrate === 'number' && Number.isFinite(v.winrate),
              `non-finite winrate: ${v.winrate}`,
            )
            assert(
              v.winrate >= 0 && v.winrate <= 100,
              `winrate out of range: ${v.winrate}`,
            )
          }
        })

        it('extracts visits as non-negative integers', () => {
          // Engines legitimately report moves with `visits 0` (evaluated by
          // policy prior only, no playouts), as observed in real lz-analyze
          // output, so the invariant is non-negative, not strictly positive.
          for (const v of variations) {
            assert(
              Number.isInteger(v.visits) && v.visits >= 0,
              `bad visits: ${v.visits}`,
            )
          }
        })

        it('extracts a legal top-move vertex and a pv move list', () => {
          for (const v of variations) {
            assert(
              v.vertex == null ||
                (Array.isArray(v.vertex) && v.vertex.length === 2),
              `bad vertex: ${JSON.stringify(v.vertex)}`,
            )
            assert(Array.isArray(v.moves), 'pv moves should be an array')
          }
        })

        if (cell.command === 'kata-analyze') {
          it('extracts scoreLead as a finite number (KataGo dialect → SBKS)', () => {
            for (const v of variations) {
              assert(
                typeof v.scoreLead === 'number' && Number.isFinite(v.scoreLead),
                `expected numeric scoreLead, got: ${v.scoreLead}`,
              )
            }
          })
        } else if (cell.command === 'lz-analyze') {
          it('reports scoreLead as null (Leela-Zero dialect has no score)', () => {
            for (const v of variations) {
              assert.strictEqual(
                v.scoreLead,
                null,
                `expected null scoreLead, got: ${v.scoreLead}`,
              )
            }
          })
        }
      })
    }
  })
}

// Focused unit cases for the parser's own normalization logic. These use minimal
// hand-written lines (not engine-format assumptions) to pin specific branches
// that a captured snapshot may not deterministically contain.
describe('parseAnalysis (parser logic)', () => {
  const board = newBoard(19, 19)

  it('returns [] when the line carries no info segments', () => {
    assert.deepStrictEqual(parseAnalysis('= ', board), [])
  })

  it('normalizes integer (Leela-Zero) winrate ten-thousandths to a percentage', () => {
    let [v] = parseAnalysis(
      'info move Q16 visits 10 winrate 5213 pv Q16 D4',
      board,
    )
    assert(Math.abs(v.winrate - 52.13) < 1e-9, `got ${v.winrate}`)
    assert.strictEqual(v.scoreLead, null)
  })

  it('normalizes float (KataGo) winrate and reads scoreLead', () => {
    let [v] = parseAnalysis(
      'info move Q16 visits 10 winrate 0.5213 scoreLead 1.5 pv Q16 D4',
      board,
    )
    assert(Math.abs(v.winrate - 52.13) < 1e-9, `got ${v.winrate}`)
    assert(Math.abs(v.scoreLead - 1.5) < 1e-9, `got ${v.scoreLead}`)
  })

  it('parses multiple variations from one line', () => {
    let vs = parseAnalysis(
      'info move Q16 visits 20 winrate 0.55 scoreLead 2 pv Q16 D4 ' +
        'info move D4 visits 10 winrate 0.45 scoreLead -1 pv D4 Q16',
      board,
    )
    assert.strictEqual(vs.length, 2)
    assert(Math.abs(vs[0].winrate - 55) < 1e-9)
    assert(Math.abs(vs[1].scoreLead - -1) < 1e-9)
  })

  it('truncates the principal variation at a pass', () => {
    let [v] = parseAnalysis(
      'info move Q16 visits 10 winrate 0.5 pv Q16 pass D4',
      board,
    )
    assert.strictEqual(v.moves.length, 1)
  })

  it('keeps a move reported with visits 0 (policy-prior only, no playouts)', () => {
    let [v] = parseAnalysis('info move Q16 visits 0 winrate 0.5 pv Q16', board)
    assert.strictEqual(v.visits, 0)
  })

  it('uses the known float dialect to normalize an integer-valued winrate', () => {
    // KataGo can print a float winrate without a decimal point (e.g. a forced
    // win as `winrate 1`). The decimal-point heuristic misreads it as 0.01%;
    // passing the known dialect normalizes it correctly to 100%.
    let line = 'info move Q16 visits 10 winrate 1 pv Q16'
    let [heuristic] = parseAnalysis(line, board)
    assert(
      Math.abs(heuristic.winrate - 0.01) < 1e-9,
      `got ${heuristic.winrate}`,
    )
    let [float] = parseAnalysis(line, board, 'float')
    assert(Math.abs(float.winrate - 100) < 1e-9, `got ${float.winrate}`)
  })

  it('uses the known integer dialect to normalize ten-thousandths', () => {
    let [v] = parseAnalysis(
      'info move Q16 visits 10 winrate 9998 pv Q16',
      board,
      'integer',
    )
    assert(Math.abs(v.winrate - 99.98) < 1e-9, `got ${v.winrate}`)
  })

  it('skips an info segment missing its move field instead of throwing', () => {
    let vs = parseAnalysis(
      'info move Q16 visits 10 winrate 0.5 pv Q16 ' +
        'info visits 5 winrate 0.4 pv D4',
      board,
    )
    assert.strictEqual(vs.length, 1)
    assert.deepStrictEqual(vs[0].vertex, board.parseVertex('Q16'))
  })

  it('skips an info segment missing its winrate field instead of throwing', () => {
    assert.deepStrictEqual(
      parseAnalysis('info move Q16 visits 10 pv Q16', board),
      [],
    )
  })
})

// The position-level summary enginesyncer.js stores as `analysis` and Sabaki
// writes to the node as SBKV/SBKS.
describe('summarizeAnalysis', () => {
  const board = newBoard(19, 19)

  it('takes the score lead from the variation with the highest win rate', () => {
    assert.deepStrictEqual(
      summarizeAnalysis([
        {winrate: 55, scoreLead: 2},
        {winrate: 45, scoreLead: 7},
      ]),
      {winrate: 55, scoreLead: 2},
    )
  })

  it('finds the highest win rate when it is not the first variation', () => {
    assert.deepStrictEqual(
      summarizeAnalysis([
        {winrate: 40, scoreLead: 1},
        {winrate: 60, scoreLead: 2},
        {winrate: 50, scoreLead: 9},
      ]),
      {winrate: 60, scoreLead: 2},
    )
  })

  it('keeps the score lead when another variation has none', () => {
    assert.deepStrictEqual(
      summarizeAnalysis([
        {winrate: 60, scoreLead: 3.5},
        {winrate: 40, scoreLead: null},
      ]),
      {winrate: 60, scoreLead: 3.5},
    )
  })

  it('takes the first variation on a win rate tie', () => {
    assert.deepStrictEqual(
      summarizeAnalysis([
        {winrate: 50, scoreLead: -2},
        {winrate: 50, scoreLead: 1},
      ]),
      {winrate: 50, scoreLead: -2},
    )
  })

  it('keeps a negative score lead of the best variation', () => {
    assert.deepStrictEqual(
      summarizeAnalysis([
        {winrate: 30, scoreLead: -4.5},
        {winrate: 20, scoreLead: -1},
      ]),
      {winrate: 30, scoreLead: -4.5},
    )
  })

  it('reports NaN when the best variation has no score lead', () => {
    assert.deepStrictEqual(
      summarizeAnalysis([
        {winrate: 52, scoreLead: null},
        {winrate: 48, scoreLead: 1},
      ]),
      {winrate: 52, scoreLead: NaN},
    )
  })

  it('reports NaN for Leela-Zero output, which has no score lead', () => {
    let variations = parseAnalysis(
      'info move Q16 visits 20 winrate 5500 pv Q16 D4 ' +
        'info move D4 visits 10 winrate 4500 pv D4 Q16',
      board,
      'integer',
    )
    assert.deepStrictEqual(summarizeAnalysis(variations), {
      winrate: 55,
      scoreLead: NaN,
    })
  })

  it('summarizes parsed kata-analyze output', () => {
    let variations = parseAnalysis(
      'info move D4 visits 10 winrate 0.25 scoreLead 3 pv D4 Q16 ' +
        'info move Q16 visits 20 winrate 0.75 scoreLead -0.5 pv Q16 D4',
      board,
      'float',
    )
    assert.deepStrictEqual(summarizeAnalysis(variations), {
      winrate: 75,
      scoreLead: -0.5,
    })
  })
})

describe('getAnalysisProperties', () => {
  it('keeps and rounds the values when Black is to move', () => {
    assert.deepStrictEqual(
      getAnalysisProperties({sign: 1, winrate: 55.126, scoreLead: 1.234}),
      {SBKV: ['55.13'], SBKS: ['1.23']},
    )
  })

  it("converts to Black's perspective when White is to move", () => {
    assert.deepStrictEqual(
      getAnalysisProperties({sign: -1, winrate: 55.126, scoreLead: 1.234}),
      {SBKV: ['44.87'], SBKS: ['-1.23']},
    )
  })

  it('keeps a score lead of 0', () => {
    for (let sign of [1, -1]) {
      assert.deepStrictEqual(
        getAnalysisProperties({sign, winrate: 50, scoreLead: 0}),
        {SBKV: ['50'], SBKS: ['0']},
      )
    }
  })

  it('removes an old SBKS from the node when there is no score lead', () => {
    let {SBKV, SBKS} = getAnalysisProperties({
      sign: -1,
      winrate: 45,
      scoreLead: NaN,
    })
    let tree = gametree.new({root: {data: {SBKV: ['60'], SBKS: ['3.5']}}})
    let newTree = tree.mutate((draft) => {
      draft.updateProperty(draft.root.id, 'SBKV', SBKV)
      draft.updateProperty(draft.root.id, 'SBKS', SBKS)
    })

    assert.deepStrictEqual(tree.root.data, {SBKV: ['60'], SBKS: ['3.5']})
    assert.deepStrictEqual(newTree.root.data, {SBKV: ['55']})
  })
})

// Focused unit cases for the heatmap cell builder used by the board overlay
// (Goban.js). `formatNumber` is stubbed to plain `String` since locale
// formatting isn't this function's concern.
describe('getAnalysisHeatMapCell', () => {
  const formatNumber = (n) => String(n)
  // A large maxVisitsWin keeps `strength` in the <=3 branch (Math.floor, no
  // decimal) unless a test deliberately shrinks it to exercise the >3 branch.
  const maxVisitsWin = 100000

  it('shows the absolute winrate with a % suffix on whole numbers', () => {
    let cell = getAnalysisHeatMapCell(
      {visits: 10, winrate: 60, scoreLead: 2},
      {winrate: 60, scoreLead: 2},
      maxVisitsWin,
      {analysisType: 'winrate', analysisValueType: 'absolute'},
      formatNumber,
    )
    assert.strictEqual(cell.text, '60%\n10')
  })

  it('shows the absolute scoreLead with a leading + when non-negative', () => {
    let cell = getAnalysisHeatMapCell(
      {visits: 10, winrate: 60, scoreLead: 2.34},
      {winrate: 60, scoreLead: 2.34},
      maxVisitsWin,
      {analysisType: 'scoreLead', analysisValueType: 'absolute'},
      formatNumber,
    )
    assert.strictEqual(cell.text, '+2.3\n10')
  })

  it('shows a negative absolute scoreLead without a + prefix', () => {
    let cell = getAnalysisHeatMapCell(
      {visits: 10, winrate: 40, scoreLead: -1.27},
      {winrate: 60, scoreLead: 5},
      maxVisitsWin,
      {analysisType: 'scoreLead', analysisValueType: 'absolute'},
      formatNumber,
    )
    assert.strictEqual(cell.text, '-1.3\n10')
  })

  it('shows – when scoreLead is null (Leela-Zero dialect)', () => {
    let cell = getAnalysisHeatMapCell(
      {visits: 10, winrate: 60, scoreLead: null},
      {winrate: 60, scoreLead: null},
      maxVisitsWin,
      {analysisType: 'scoreLead', analysisValueType: 'absolute'},
      formatNumber,
    )
    assert.strictEqual(cell.text, '–\n10')
  })

  it('shows an empty label when visits are below the display threshold', () => {
    let cell = getAnalysisHeatMapCell(
      {visits: 5, winrate: 60, scoreLead: 1},
      {winrate: 60, scoreLead: 1},
      maxVisitsWin,
      {analysisType: 'winrate', analysisValueType: 'absolute'},
      formatNumber,
    )
    assert.strictEqual(cell.text, '')
  })

  it('shows 0 for the best move’s winrate in relative mode', () => {
    // The reference `analysis.winrate` is the max across variations (the
    // best move), so the best move's own delta is always 0.
    let cell = getAnalysisHeatMapCell(
      {visits: 10, winrate: 65, scoreLead: 5},
      {winrate: 65, scoreLead: 5},
      maxVisitsWin,
      {analysisType: 'winrate', analysisValueType: 'relative'},
      formatNumber,
    )
    assert.strictEqual(cell.text, '0%\n10')
  })

  it('shows a negative winrate delta for an inferior move in relative mode', () => {
    let cell = getAnalysisHeatMapCell(
      {visits: 10, winrate: 50, scoreLead: 2},
      {winrate: 65, scoreLead: 5},
      maxVisitsWin,
      {analysisType: 'winrate', analysisValueType: 'relative'},
      formatNumber,
    )
    assert.strictEqual(cell.text, '-15%\n10')
  })

  it('shows +0 for the best move’s scoreLead in relative mode', () => {
    let cell = getAnalysisHeatMapCell(
      {visits: 10, winrate: 65, scoreLead: 5},
      {winrate: 65, scoreLead: 5},
      maxVisitsWin,
      {analysisType: 'scoreLead', analysisValueType: 'relative'},
      formatNumber,
    )
    assert.strictEqual(cell.text, '+0\n10')
  })

  it('shows a negative scoreLead delta for an inferior move in relative mode', () => {
    let cell = getAnalysisHeatMapCell(
      {visits: 10, winrate: 50, scoreLead: 2},
      {winrate: 65, scoreLead: 5},
      maxVisitsWin,
      {analysisType: 'scoreLead', analysisValueType: 'relative'},
      formatNumber,
    )
    assert.strictEqual(cell.text, '-3\n10')
  })

  it('normalizes a -0 scoreLead delta to 0 instead of printing "-0"', () => {
    // Math.round(-0.4) === -0 in JS, so a small negative delta that rounds to
    // zero can surface as -0 without the explicit guard in the implementation.
    let cell = getAnalysisHeatMapCell(
      {visits: 10, winrate: 60, scoreLead: 4.996},
      {winrate: 60, scoreLead: 5},
      maxVisitsWin,
      {analysisType: 'scoreLead', analysisValueType: 'relative'},
      formatNumber,
    )
    assert.strictEqual(cell.text, '+0\n10')
  })

  it('computes strength from the absolute winrate regardless of analysisValueType', () => {
    let variation = {visits: 50, winrate: 80, scoreLead: 3}
    let analysis = {winrate: 90, scoreLead: 10}

    let absoluteCell = getAnalysisHeatMapCell(
      variation,
      analysis,
      maxVisitsWin,
      {analysisType: 'winrate', analysisValueType: 'absolute'},
      formatNumber,
    )
    let relativeCell = getAnalysisHeatMapCell(
      variation,
      analysis,
      maxVisitsWin,
      {analysisType: 'winrate', analysisValueType: 'relative'},
      formatNumber,
    )

    assert.strictEqual(absoluteCell.strength, relativeCell.strength)
  })
})
