const {expect} = require('@playwright/test')
const path = require('path')
const {test} = require('./fixtures/electron-app')
const {
  loadSgfAndWait,
  loadSgfStringAndWait,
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
const EMPTY_TRANSCRIPT = path.join(
  RES,
  'katago-1.16.4',
  'empty-19.kata-analyze.txt',
)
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

  test('an engine that resigns stays on its position', async ({page}) => {
    const [syncerId] = await attachAndWaitForEngines(page, [
      {
        name: 'ResigningEngine',
        path: process.execPath,
        args: `"${REPLAY_ENGINE}" --transcript "${EMPTY_TRANSCRIPT}" --genmove-analyze-command kata-genmove_analyze --generated-move resign`,
      },
    ])

    try {
      const {before, after, engine} = await page.evaluate(async (id) => {
        const s = window.__sabaki
        const before = s.state.treePosition
        await s.generateMove(id, before)

        const syncer = s.state.attachedEngineSyncers.find((x) => x.id === id)
        return {
          before,
          after: s.state.treePosition,
          engine: syncer.treePosition,
        }
      }, syncerId)

      expect(after).not.toBe(before)
      expect(engine).toBe(before)
    } finally {
      await detachAndWait(page, [syncerId])
    }
  })

  test('editing the current node restarts the analysis', async ({page}) => {
    const [syncerId] = await attachAndWaitForEngines(page, [
      {
        name: 'EditedEngine',
        path: process.execPath,
        args: `"${REPLAY_ENGINE}" --transcript "${EMPTY_TRANSCRIPT}"`,
      },
    ])

    await page.evaluate((id) => {
      const s = window.__sabaki
      const syncer = s.state.attachedEngineSyncers.find((x) => x.id === id)

      window.sabaki.setting.set('game.navigation_analysis_delay', 20)
      window.__sent = []
      syncer.controller.on('command-sent', ({command}) => {
        window.__sent.push([command.name, ...command.args].join(' '))
      })
      s.startAnalysis(id)
    }, syncerId)

    const isAnalyzed = () =>
      page.waitForFunction(() => {
        const {analysis, analysisTreePosition, treePosition} =
          window.__sabaki.state

        return (
          window.__sent.at(-1)?.startsWith('kata-analyze') &&
          analysis != null &&
          analysisTreePosition === treePosition
        )
      })

    try {
      for (const [edit, command] of [
        [(s) => s.setGameInfo({komi: 0.5}), 'komi 0.5'],
        [(s) => s.setGameInfo({handicap: 2}), 'play B Q16'],
        [(s) => s.setPlayer(s.state.treePosition, 1), 'kata-analyze B 50'],
        [(s) => s.setGameInfo({handicap: 0, size: [21, 21]}), 'boardsize 21'],
      ]) {
        await isAnalyzed()
        await page.evaluate(`window.__sent = []; (${edit})(window.__sabaki)`)
        await isAnalyzed()
        expect(await page.evaluate(() => window.__sent)).toContain(command)
      }

      // Nothing else restarts it, not even the same game at another index.
      await page.evaluate(() => {
        const s = window.__sabaki
        const tree = s.inferredState.gameTree
        window.__sent = []
        s.setComment(s.state.treePosition, {comment: 'Hi'})
        s.setGameInfo({blackName: 'Black'})
        s.setState({
          gameTrees: [s.getEmptyGameTree(), s.inferredState.gameTree],
          gameCurrents: [{}, {}],
        })
        s.setCurrentTreePosition(s.state.gameTrees[1], tree.root.id)
      })
      await page.waitForTimeout(500)
      expect(await page.evaluate(() => window.__sent)).toEqual([])
    } finally {
      await page.evaluate(() => window.__sabaki.stopAnalysis())
      await detachAndWait(page, [syncerId])
    }
  })

  test('a stopped engine does not start again while it is detached', async ({
    page,
  }) => {
    const [syncerId] = await attachAndWaitForEngines(page, [
      {
        name: 'StoppedEngine',
        path: process.execPath,
        args: `"${REPLAY_ENGINE}" --transcript "${EMPTY_TRANSCRIPT}"`,
      },
    ])

    const running = await page.evaluate(async (id) => {
      const s = window.__sabaki
      const syncer = s.state.attachedEngineSyncers.find((x) => x.id === id)
      await syncer.stop()
      await Promise.all([
        s.detachEngines([id]),
        syncer.queueCommand({name: 'name'}).catch(() => {}),
      ])
      return syncer.controller.process != null
    }, syncerId)

    expect(running).toBe(false)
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
          args: `"${REPLAY_ENGINE}" --transcript "${EMPTY_TRANSCRIPT}" --genmove-analyze-command kata-genmove_analyze --delay ${DELAY}`,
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
            s.inferredState.gameTree.get(treePosition) != null &&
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
      await waitForCommand(page, 'kata-genmove_analyze')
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
      await waitForCommand(page, 'kata-genmove_analyze')
      await page.evaluate(() => window.__sabaki.goStep(-1))
      await expectAnalysis(page, 'B')
    })

    test('follows a step back before the same engine generates its move', async ({
      page,
    }) => {
      await playAgainstEngine(page)
      await waitForCommand(page, 'play')
      await page.evaluate(() => window.__sabaki.goStep(-1))
      await expectAnalysis(page, 'B')

      // The move was still generated for the position it was requested for.
      const sent = await page.evaluate(() =>
        window.__sent.filter((x) => x !== 'protocol_version'),
      )
      const index = sent.findIndex((x) => x.startsWith('kata-genmove_analyze'))
      expect(sent[index - 1]).toBe('play B D16')
    })

    test('shows a generated move while the engine goes on thinking', async ({
      page,
    }) => {
      await toggleAnalysis(page)
      await playAgainstEngine(page)
      await page.waitForFunction(() => {
        const {gameTrees, gameIndex, treePosition} = window.__sabaki.state
        return gameTrees[gameIndex].get(treePosition).data.W != null
      })

      // Nothing had to interrupt it.
      expect(await page.evaluate(() => window.__sent.at(-1))).toMatch(
        /^kata-genmove_analyze/,
      )

      await typeCommand(page, 'name')
      await page.waitForTimeout(3 * DELAY)

      const position = await page.evaluate(() => {
        const {attachedEngineSyncers, treePosition} = window.__sabaki.state
        return {engine: attachedEngineSyncers[0].treePosition, treePosition}
      })
      expect(position.engine).toBe(position.treePosition)
    })

    test('analyzes for the player that was changed during a sync', async ({
      page,
    }) => {
      await playMoves(page, [[3, 3]])
      await waitForCommand(page, 'play')
      await page.evaluate(() => {
        const s = window.__sabaki
        s.setPlayer(s.state.treePosition, 1)
      })
      await expectAnalysis(page, 'B')
    })

    test('stays out of a game that the same engine plays', async ({page}) => {
      await toggleAnalysis(page)
      await toggleAnalysis(page)
      await page.evaluate((id) => {
        const s = window.__sabaki

        window.__sent = []
        s.setState({blackEngineSyncerId: id, whiteEngineSyncerId: id})
        s.startEngineGame(s.state.treePosition)
      }, syncerId)

      // It ends after two passes.
      await page.waitForFunction(
        () => window.__sabaki.state.engineGameOngoing == null,
      )
      await page.waitForTimeout(4 * DELAY)

      const sent = await page.evaluate(() =>
        window.__sent.filter((x) => x !== 'protocol_version'),
      )
      expect(sent).toEqual([
        'clear_board',
        'kata-genmove_analyze B 50',
        'kata-genmove_analyze W 50',
      ])
    })

    // Boards are cached for each node, so syncing an outdated tree could bring
    // back an old one.
    test('keeps a stone that was added while a sync was waiting', async ({
      page,
    }) => {
      const hasStone = await page.evaluate(async (id) => {
        const s = window.__sabaki
        const synced = s.syncEngine(id, s.state.treePosition)

        s.setMode('edit')
        s.useTool('stone_1', [4, 4])
        s.setMode('play')
        s.makeMove([3, 3])
        await synced

        s.makeMove([15, 3])
        return s.inferredState.board.get([4, 4]) === 1
      }, syncerId)

      expect(hasStone).toBe(true)
    })

    test('does not start an analysis that was turned off during a generated move', async ({
      page,
    }) => {
      await playAgainstEngine(page)
      await waitForCommand(page, 'kata-genmove_analyze')
      await toggleAnalysis(page)
      await page.waitForTimeout(6 * DELAY)

      expect(await getAnalysis(page)).toEqual({running: null, shown: null})
    })

    const typeCommand = (page, name, ...args) =>
      page.evaluate(
        ([id, command]) => {
          window.__sabaki.state.attachedEngineSyncers
            .find((x) => x.id === id)
            .queueCommand(command)
        },
        [syncerId, {name, args}],
      )

    const getEngineMoves = (page) =>
      page.evaluate(() =>
        window.__sent.reduce((moves, command) => {
          if (command === 'clear_board') return []
          if (command === 'undo') return moves.slice(0, -1)
          if (command.startsWith('play ')) return [...moves, command]
          return moves
        }, []),
      )

    test('undoes a move typed in the console before it analyzes', async ({
      page,
    }) => {
      await playMoves(page, [[3, 3]])
      await waitForCommand(page, 'play')
      await typeCommand(page, 'play', 'W', 'Q16')
      await expectAnalysis(page, 'W')

      expect(await getEngineMoves(page)).toEqual(['play B D16'])
    })

    test('keeps a move typed in the console once it is turned off', async ({
      page,
    }) => {
      await playMoves(page, [[3, 3]])
      await waitForCommand(page, 'play')
      await typeCommand(page, 'play', 'W', 'Q16')
      await page.waitForFunction(() => window.__sent.includes('play W Q16'))
      await toggleAnalysis(page)
      await page.waitForTimeout(6 * DELAY)

      expect(await getAnalysis(page)).toEqual({running: null, shown: null})
      expect(await getEngineMoves(page)).toEqual(['play B D16', 'play W Q16'])
    })

    test('does not show an analysis of another board typed in the console', async ({
      page,
    }) => {
      await typeCommand(page, 'play', 'B', 'D16')
      await typeCommand(page, 'kata-analyze', 'B', '50')
      await page.waitForTimeout(6 * DELAY)

      expect(await getAnalysis(page)).toEqual({running: 'B', shown: null})
    })

    test('interrupts an analysis typed in the console for the next move', async ({
      page,
    }) => {
      await playMoves(page, [[3, 3]])
      await waitForCommand(page, 'play')
      await typeCommand(page, 'kata-analyze', 'W', '50')
      await playMoves(page, [[15, 3]])
      await expectAnalysis(page, 'B')
    })

    test('stops a stream that Sabaki does not know with the next command', async ({
      page,
    }) => {
      await toggleAnalysis(page)
      await page.evaluate(() => {
        window.sabaki.setting.set('engines.analyze_commands', ['lz-analyze'])
        window.__sent = []
      })

      await typeCommand(page, 'name')
      await typeCommand(page, 'kata-analyze', 'B', '50')
      await typeCommand(page, 'stop')
      await waitForCommand(page, 'stop')
    })

    async function expectQuietDetach(page, electronApp, {hangs = true} = {}) {
      await electronApp.evaluate(({dialog}) => {
        globalThis.__messages = []
        dialog.showMessageBox = async (...args) => {
          globalThis.__messages.push(args.at(-1).message)
          return {response: 0}
        }
      })
      await page.evaluate(
        ([id, hangs]) => {
          const {controller} = window.__sabaki.state.attachedEngineSyncers.find(
            (x) => x.id === id,
          )

          window.__startedAgain = false
          controller.on('started', () => {
            window.__startedAgain = true
          })

          // The engine is killed while Sabaki still waits for its answers.
          if (hangs) controller.process.stdout.pause()
        },
        [syncerId, hangs],
      )

      await detachAndWait(page, [syncerId])
      await page.waitForTimeout(2 * DELAY)

      expect(await page.evaluate(() => window.__startedAgain)).toBe(false)
      expect(await electronApp.evaluate(() => globalThis.__messages)).toEqual(
        [],
      )
    }

    test('does not start again when it is detached while commands wait', async ({
      page,
      electronApp,
    }) => {
      await playMoves(page, [[3, 3]])
      await typeCommand(page, 'name')
      await expectQuietDetach(page, electronApp)
    })

    test('does not start again when it is detached during a sync', async ({
      page,
      electronApp,
    }) => {
      await playMoves(page, [
        [3, 3],
        [15, 3],
        [3, 15],
      ])
      await expectAnalysis(page, 'W')
      await page.evaluate(() => window.__sabaki.goStep(-1))
      await waitForCommand(page, 'undo')
      await expectQuietDetach(page, electronApp)
    })

    test('gets no more commands when it is detached before the next sync', async ({
      page,
      electronApp,
    }) => {
      await playMoves(page, [
        [3, 3],
        [15, 3],
      ])
      await expectAnalysis(page, 'B')
      await page.evaluate(() => window.__sabaki.goStep(-1))
      await page.waitForTimeout(60)
      await page.evaluate(() => (window.__sent = []))
      await expectQuietDetach(page, electronApp, {hangs: false})
      expect(await page.evaluate(() => window.__sent)).toEqual(['quit'])
    })

    test('analyzes a removed stone after the board was reset in the console', async ({
      page,
    }) => {
      await toggleAnalysis(page)
      await loadSgfStringAndWait(page, '(;SZ[19];B[dd];AE[dd])')
      await page.evaluate(() => window.__sabaki.goToEnd())
      await typeCommand(page, 'boardsize', '19')
      await toggleAnalysis(page)
      await expectAnalysis(page, 'B')
    })

    test('does not replay the moves from a bigger board', async ({page}) => {
      await playMoves(page, [[15, 3]])
      await expectAnalysis(page, 'W')
      await toggleAnalysis(page)

      const sent = await page.evaluate(async (id) => {
        const s = window.__sabaki
        await s.loadContent('(;SZ[9];B[dd];AE[dd])', 'sgf', {
          suppressAskForSave: true,
        })
        s.goToEnd()

        window.__sent = []
        await s.syncEngine(id, s.state.treePosition)
        return window.__sent
      }, syncerId)

      expect(sent).toContain('boardsize 9')
      expect(sent.filter((x) => x.startsWith('play '))).toEqual([])
    })

    test('stays on the position it was turned on for', async ({page}) => {
      await page.evaluate(() =>
        window.sabaki.setting.set('game.navigation_analysis_delay', 500),
      )

      await playMoves(page, [[3, 3]])
      await toggleAnalysis(page)
      await page.evaluate(() => window.__sabaki.goStep(-1))
      await toggleAnalysis(page)
      await expectAnalysis(page, 'B')
    })
  })
})
