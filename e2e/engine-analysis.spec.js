const {expect} = require('@playwright/test')
const path = require('path')
const {test} = require('./fixtures/electron-app')
const {
  loadSgfAndWait,
  attachAndWaitForEngines,
  detachAndWait,
} = require('./helpers')

// End-to-end coverage of the analysis pipeline: attach an engine, start
// analysis, and confirm the engine's reported win rate and score lead are
// written onto the current node as the SBKV and SBKS properties.
//
// The engine here is test/engines/replayEngine.js, which replays a GOLDEN
// TRANSCRIPT — real `info ...` lines recorded from KataGo by
// scripts/engine-transcripts/capture.mjs. So this exercises the genuine
// attach → GTP analyze → parseAnalysis → SBKV path against real engine output,
// deterministically and without needing an engine (or GPU) at test time.

const RES = path.resolve(
  __dirname,
  '..',
  'test',
  'resources',
  'engine-transcripts',
)
const REPLAY_ENGINE = path.resolve(
  __dirname,
  '..',
  'test',
  'engines',
  'replayEngine.js',
)
// A decisive late 9x9 endgame (Black clearly winning, ~97%), so the SBKV the
// pipeline writes has a firm, directional value to assert against — unlike an
// opening, whose ~50% eval varies by engine/net and would make the check vacuous.
const SGF = path.join(RES, 'sgf', 'endgame-9.sgf')
const TRANSCRIPT = path.join(RES, 'katago-1.16.4', 'endgame-9.kata-analyze.txt')
const LZ_TRANSCRIPT = path.join(
  RES,
  'katago-1.16.4',
  'endgame-9.lz-analyze.txt',
)

test.describe('Engine Analysis Integration', () => {
  test('replayed KataGo analysis writes decisive SBKV and SBKS onto the current node', async ({
    page,
  }) => {
    await loadSgfAndWait(page, SGF)
    await page.evaluate(() => window.__sabaki.goToEnd())

    const [syncerId] = await attachAndWaitForEngines(page, [
      {
        name: 'ReplayEngine',
        path: process.execPath,
        args: `"${REPLAY_ENGINE}" --transcript "${TRANSCRIPT}" --analyze-command kata-analyze`,
      },
    ])

    // try/finally so a failed assertion still tears down the engine and child
    // process, instead of leaking them into later tests in the same worker.
    try {
      // The engine advertises kata-analyze, so Sabaki will choose it.
      const supportsAnalyze = await page.evaluate((id) => {
        const s = window.__sabaki.state.attachedEngineSyncers.find(
          (x) => x.id === id,
        )
        return s != null && s.commands.includes('kata-analyze')
      }, syncerId)
      expect(supportsAnalyze).toBe(true)

      await page.evaluate((id) => window.__sabaki.startAnalysis(id), syncerId)

      // Win rate from the replayed analysis should be written onto the node.
      await page.waitForFunction(
        () => {
          const s = window.__sabaki
          const tree = s.state.gameTrees[s.state.gameIndex]
          const node = tree.get(s.state.treePosition)
          return node != null && node.data != null && node.data.SBKV != null
        },
        {timeout: 15000},
      )

      const sbkv = await page.evaluate(() => {
        const s = window.__sabaki
        const tree = s.state.gameTrees[s.state.gameIndex]
        return tree.get(s.state.treePosition).data.SBKV[0]
      })

      // SBKV is Black's win rate (Sabaki normalizes to Black's perspective).
      // Black is decisively ahead in this endgame, so it must be a high, finite
      // percentage. This also pins the perspective: a wrong sign flip would
      // write ~2 instead, failing the assertion.
      const winrate = parseFloat(sbkv)
      expect(Number.isFinite(winrate)).toBe(true)
      expect(winrate).toBeGreaterThan(85)
      expect(winrate).toBeLessThanOrEqual(100)

      // SBKS is the score lead, written in the same update as SBKV and likewise
      // normalized to Black's perspective. Black is decisively ahead here, so it
      // must be a finite, clearly positive lead — this pins the score-lead
      // extraction and its sign (a wrong flip would go negative).
      const sbks = await page.evaluate(() => {
        const s = window.__sabaki
        const tree = s.state.gameTrees[s.state.gameIndex]
        return tree.get(s.state.treePosition).data.SBKS[0]
      })

      const scoreLead = parseFloat(sbks)
      expect(Number.isFinite(scoreLead)).toBe(true)
      expect(scoreLead).toBeGreaterThan(1)
      expect(scoreLead).toBeLessThan(50)
    } finally {
      await page.evaluate(() => window.__sabaki.stopAnalysis())
      await detachAndWait(page, [syncerId])
    }
  })

  test('re-analyzing with an engine without score lead removes the old SBKS', async ({
    page,
  }) => {
    await loadSgfAndWait(page, SGF)
    await page.evaluate(() => {
      const s = window.__sabaki
      s.goToEnd()

      const {gameTrees, gameIndex, treePosition} = s.state
      const newTree = gameTrees[gameIndex].mutate((draft) => {
        draft.updateProperty(treePosition, 'SBKV', ['1'])
        draft.updateProperty(treePosition, 'SBKS', ['-20'])
      })
      s.setCurrentTreePosition(newTree, treePosition)
    })

    const [syncerId] = await attachAndWaitForEngines(page, [
      {
        name: 'ReplayEngine',
        path: process.execPath,
        args: `"${REPLAY_ENGINE}" --transcript "${LZ_TRANSCRIPT}" --analyze-command lz-analyze`,
      },
    ])

    try {
      await page.evaluate((id) => window.__sabaki.startAnalysis(id), syncerId)

      const getData = () => {
        const s = window.__sabaki
        const tree = s.state.gameTrees[s.state.gameIndex]
        return tree.get(s.state.treePosition).data
      }

      await expect
        .poll(async () => (await page.evaluate(getData)).SBKV, {timeout: 15000})
        .not.toEqual(['1'])
      expect((await page.evaluate(getData)).SBKS).toBeUndefined()
    } finally {
      await page.evaluate(() => window.__sabaki.stopAnalysis())
      await detachAndWait(page, [syncerId])
    }
  })

  // #1154: every command to a slow engine waits for the ones before it, so
  // Sabaki asks for the next analysis while earlier requests are still queued.
  // Input stops a running analysis, so the engine only ever runs the last
  // command it was sent.
  test.describe('with an engine that is slow to answer', () => {
    const DELAY = 400
    let syncerId

    test.beforeEach(async ({page}) => {
      await page.evaluate(() =>
        window.sabaki.setting.set('game.navigation_analysis_delay', 20),
      )
      ;[syncerId] = await attachAndWaitForEngines(page, [
        {
          name: 'SlowEngine',
          path: process.execPath,
          args: `"${REPLAY_ENGINE}" --transcript "${TRANSCRIPT}" --delay ${DELAY}`,
        },
      ])

      await page.evaluate((id) => {
        const s = window.__sabaki
        const syncer = s.state.attachedEngineSyncers.find((x) => x.id === id)

        window.__sent = []
        syncer.controller.on('command-sent', ({command}) => {
          window.__sent.push([command.name, ...command.args].join(' '))
        })

        // Every result is saved on its node, even if a later one replaces it.
        window.__wrongSide = []
        syncer.on('analysis-update', () => {
          const {analysis, treePosition} = syncer

          if (
            analysis != null &&
            treePosition != null &&
            analysis.sign !== s.getPlayer(treePosition)
          ) {
            window.__wrongSide.push(treePosition)
          }
        })
        s.startAnalysis(id)
      }, syncerId)
      await expectAnalysis(page, 'B')
    })

    test.afterEach(async ({page}) => {
      await page.evaluate(() => window.__sabaki.stopAnalysis())
      await detachAndWait(page, [syncerId])
    })

    const getAnalysis = (page) =>
      page.evaluate(() => {
        const {analysis, analysisTreePosition, treePosition} =
          window.__sabaki.state
        const [name, color] = window.__sent.at(-1).split(' ')

        return {
          running: name === 'kata-analyze' ? color : null,
          shown:
            analysis != null && analysisTreePosition === treePosition
              ? analysis.sign > 0
                ? 'B'
                : 'W'
              : null,
        }
      })

    async function expectAnalysis(page, color) {
      const expected = {running: color, shown: color}

      await expect
        .poll(() => getAnalysis(page), {timeout: 10 * DELAY})
        .toEqual(expected)

      // Nothing else was waiting to be sent.
      await page.waitForTimeout(2 * DELAY)
      expect(await getAnalysis(page)).toEqual(expected)
      expect(await page.evaluate(() => window.__wrongSide)).toEqual([])
    }

    const waitForCommand = (page, name) =>
      page.waitForFunction(
        (name) => window.__sent.some((x) => x.split(' ')[0] === name),
        name,
      )

    async function playMoves(page, vertices) {
      for (const vertex of vertices) {
        await page.evaluate((v) => window.__sabaki.makeMove(v), vertex)
        await page.waitForTimeout(60)
      }
    }

    const toggleAnalysis = (page) =>
      page.evaluate((id) => {
        const s = window.__sabaki

        if (s.state.analyzingEngineSyncerId == null) s.startAnalysis(id)
        else s.stopAnalysis()
      }, syncerId)

    test('analyzes the last of several quick moves', async ({page}) => {
      await playMoves(page, [
        [3, 3],
        [15, 3],
        [3, 15],
      ])
      await expectAnalysis(page, 'W')
    })

    test('does not start an analysis that was turned off meanwhile', async ({
      page,
    }) => {
      await playMoves(page, [
        [3, 3],
        [15, 3],
      ])
      await toggleAnalysis(page)
      await page.waitForTimeout(6 * DELAY)

      expect(await getAnalysis(page)).toEqual({running: null, shown: null})
    })

    test('shows the analysis when it is turned off and on during a move', async ({
      page,
    }) => {
      await playMoves(page, [[3, 3]])
      await waitForCommand(page, 'play')
      await toggleAnalysis(page)
      await toggleAnalysis(page)
      await expectAnalysis(page, 'W')
    })

    test('follows the next move after being turned off and on repeatedly', async ({
      page,
    }) => {
      await playMoves(page, [[3, 3]])
      for (let i = 0; i < 4; i++) await toggleAnalysis(page)
      await expectAnalysis(page, 'W')

      await playMoves(page, [[15, 3]])
      await expectAnalysis(page, 'B')
    })

    const playAgainstEngine = (page) =>
      page.evaluate((id) => {
        const s = window.__sabaki

        s.setState({whiteEngineSyncerId: id})
        s.makeMove([3, 3], {generateEngineMove: true})
      }, syncerId)

    test('analyzes a move that the same engine generated', async ({page}) => {
      await playAgainstEngine(page)
      await waitForCommand(page, 'genmove')
      await page.waitForFunction(() => {
        const {gameTrees, gameIndex, treePosition} = window.__sabaki.state
        return gameTrees[gameIndex].get(treePosition).data.W != null
      })
      await expectAnalysis(page, 'B')
    })

    test('follows a step back while the same engine generates a move', async ({
      page,
    }) => {
      await playAgainstEngine(page)
      await waitForCommand(page, 'genmove')
      await page.evaluate(() => window.__sabaki.goStep(-1))
      await expectAnalysis(page, 'B')
    })
  })
})
