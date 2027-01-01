const {expect} = require('@playwright/test')
const path = require('path')
const {test} = require('./fixtures/electron-app')
const {
  loadSgfAndWait,
  loadSgfStringAndWait,
  gotoChildPath,
  getTreeDepth,
  attachAndWaitForEngines,
  detachAndWait,
  enginePath,
} = require('./helpers')

test.describe('GTP Engine Integration Tests', () => {
  test('attach and start engine', async ({page}) => {
    // In the page, process.execPath would be Electron instead of Node.
    const syncerInfo = await page.evaluate(
      (engine) => {
        const syncers = window.__sabaki.attachEngines([engine])
        return syncers.map((s) => ({id: s.id, name: s.engine.name}))
      },
      {name: 'ResignEngine', path: process.execPath, args: enginePath},
    )

    expect(syncerInfo).toHaveLength(1)
    expect(syncerInfo[0].name).toBe('ResignEngine')

    // Verify it appears in state
    const attached = await page.evaluate(() => {
      return window.__sabaki.state.attachedEngineSyncers.map((s) => s.id)
    })
    expect(attached).toContain(syncerInfo[0].id)

    // Wait for engine to be started (process is running)
    await page.waitForFunction(
      (syncerId) => {
        const syncer = window.__sabaki.state.attachedEngineSyncers.find(
          (s) => s.id === syncerId,
        )
        return syncer && !syncer._suspended
      },
      syncerInfo[0].id,
      {timeout: 10000},
    )

    // Clean up
    await detachAndWait(page, attached)
  })

  test('detach engine cleanly', async ({page}) => {
    const syncerIds = await attachAndWaitForEngines(page, [
      {name: 'ResignEngine', path: process.execPath, args: enginePath},
    ])

    expect(syncerIds).toHaveLength(1)

    await detachAndWait(page, syncerIds)

    const remaining = await page.evaluate(() => {
      return window.__sabaki.state.attachedEngineSyncers.length
    })
    expect(remaining).toBe(0)
  })

  test('engine responds to genmove', async ({page}) => {
    const syncerIds = await attachAndWaitForEngines(page, [
      {name: 'ResignEngine', path: process.execPath, args: enginePath},
    ])

    const initialNodeId = await page.evaluate(() => {
      return window.__sabaki.state.treePosition
    })

    const result = await page.evaluate(async (syncerId) => {
      try {
        const r = await window.__sabaki.generateMove(
          syncerId,
          window.__sabaki.state.treePosition,
        )
        return r
          ? {ok: true, treePosition: r.treePosition, resign: r.resign}
          : {ok: false, reason: 'generateMove returned null'}
      } catch (e) {
        return {ok: false, reason: e.message}
      }
    }, syncerIds[0])

    expect(result.ok).toBe(true)

    const newNodeId = await page.evaluate(() => {
      return window.__sabaki.state.treePosition
    })
    expect(newNodeId).not.toBe(initialNodeId)

    // Clean up
    await detachAndWait(page, syncerIds)
  })

  test('engine responds to a human pass (#857)', async ({page}) => {
    const syncerIds = await attachAndWaitForEngines(page, [
      {name: 'WhiteEngine', path: process.execPath, args: enginePath},
    ])

    // Assign the engine to white, so a black pass should draw a white response.
    await page.evaluate((id) => {
      window.__sabaki.setState({whiteEngineSyncerId: id})
    }, syncerIds[0])

    // Black passes through the same code path the Pass button and menu use.
    await page.evaluate(() => window.__sabaki.makePass())

    // The engine must generate a move in response: the pass is depth 1 and the
    // engine's reply is depth 2. Before the fix, passing never triggered it.
    await page.waitForFunction(
      () => {
        const s = window.__sabaki
        const tree = s.state.gameTrees[s.state.gameIndex]
        let pos = s.state.treePosition
        let depth = 0
        while (pos !== tree.root.id) {
          pos = tree.get(pos).parentId
          depth++
        }
        return depth >= 2
      },
      {timeout: 10000},
    )

    expect(await getTreeDepth(page)).toBeGreaterThanOrEqual(2)

    await detachAndWait(page, syncerIds)
  })

  test('bot-vs-bot game completes', async ({page}) => {
    const syncerIds = await attachAndWaitForEngines(page, [
      {name: 'BlackEngine', path: process.execPath, args: enginePath},
      {name: 'WhiteEngine', path: process.execPath, args: enginePath},
    ])

    expect(syncerIds).toHaveLength(2)

    // Assign engines to black and white
    await page.evaluate((ids) => {
      window.__sabaki.setState({
        blackEngineSyncerId: ids[0],
        whiteEngineSyncerId: ids[1],
      })
    }, syncerIds)

    // startEngineGame is async and resolves when the game ends (resign
    // or two consecutive passes), so we can await it directly.
    const result = await page.evaluate(async () => {
      try {
        await window.__sabaki.startEngineGame(
          window.__sabaki.state.treePosition,
        )
        return {ok: true}
      } catch (e) {
        return {ok: false, reason: e.message}
      }
    })

    expect(result.ok).toBe(true)

    // The resign engine plays 3 moves then resigns, so with 2 engines
    // we expect at least 3 total moves before one resigns
    expect(await getTreeDepth(page)).toBeGreaterThanOrEqual(3)

    // Clean up
    await detachAndWait(page, syncerIds)
  })

  test('board state sync after loading SGF', async ({page}) => {
    const sgfPath = path.resolve(__dirname, '..', 'test', 'sgf', 'pro_game.sgf')

    await loadSgfAndWait(page, sgfPath)

    // Navigate to move 5
    await page.evaluate(() => {
      for (let i = 0; i < 5; i++) {
        window.__sabaki.goStep(1)
      }
    })

    const positionBeforeEngine = await page.evaluate(() => {
      return window.__sabaki.state.treePosition
    })

    const syncerIds = await attachAndWaitForEngines(page, [
      {name: 'ResignEngine', path: process.execPath, args: enginePath},
    ])

    // Verify the treePosition hasn't changed from attaching the engine
    const positionAfterEngine = await page.evaluate(() => {
      return window.__sabaki.state.treePosition
    })
    expect(positionAfterEngine).toBe(positionBeforeEngine)

    // Clean up
    await detachAndWait(page, syncerIds)
  })

  // A setup node can take a stone off the board, and an engine can't be told
  // to remove one: its board has to be cleared and set up again. What the
  // engine holds is worked out from the commands it was sent before. Those
  // were all read as passes, so its board looked empty, the missing stone was
  // "added", and the engine went on with the erased stone still in place.
  test('engine board follows a stone removed by a setup node', async ({
    page,
  }) => {
    await loadSgfStringAndWait(page, '(;GM[1]SZ[19];B[dd];AE[dd]AB[pp])')

    const syncerIds = await attachAndWaitForEngines(page, [
      {name: 'ResignEngine', path: process.execPath, args: enginePath},
    ])
    const syncAt = async (childPath) => {
      await gotoChildPath(page, childPath)

      return page.evaluate(async (id) => {
        const sabaki = window.__sabaki
        await sabaki.syncEngine(id, sabaki.state.treePosition)

        return sabaki.state.attachedEngineSyncers
          .find((syncer) => syncer.id === id)
          .state.history.map(({name, args}) => ({name, args}))
      }, syncerIds[0])
    }

    expect(await syncAt([0])).toEqual([{name: 'play', args: ['B', 'D16']}])
    expect(await syncAt([0, 0])).toEqual([{name: 'play', args: ['B', 'Q4']}])

    await detachAndWait(page, syncerIds)
  })

  // Regression coverage for #1083. A launch that fails used to surface only as
  // an uncaught exception in the renderer: no dialog, no console entry, and an
  // engine row that just sat there marked "Stopped".
  test('reports an engine that cannot be spawned', async ({page}) => {
    const pageErrors = []
    page.on('pageerror', (err) => pageErrors.push(err.message))

    const missingPath = path.join(__dirname, 'fixtures', 'no-such-engine')

    const syncerId = await page.evaluate((enginePath) => {
      const [syncer] = window.__sabaki.attachEngines([
        {name: 'MissingEngine', path: enginePath, args: ''},
      ])
      return syncer.id
    }, missingPath)

    await page.waitForFunction(
      (id) => {
        const syncer = window.__sabaki.state.attachedEngineSyncers.find(
          (s) => s.id === id,
        )
        return syncer != null && syncer.error != null
      },
      syncerId,
      {timeout: 10000},
    )

    const {error, suspended} = await page.evaluate((id) => {
      const syncer = window.__sabaki.state.attachedEngineSyncers.find(
        (s) => s.id === id,
      )
      return {error: syncer.error, suspended: syncer.suspended}
    }, syncerId)

    expect(error).toContain('Could not find the engine executable.')
    expect(suspended).toBe(true)

    // The reason has to reach the GTP console, not just DevTools.
    const loggedError = await page.evaluate(() =>
      window.__sabaki.state.consoleLog.some(
        (entry) =>
          entry.response != null &&
          typeof entry.response.content === 'string' &&
          entry.response.content.includes(
            'Could not find the engine executable.',
          ),
      ),
    )
    expect(loggedError).toBe(true)

    expect(pageErrors).toEqual([])

    await detachAndWait(page, [syncerId])
  })

  test('reports an engine that exits immediately', async ({page}) => {
    const pageErrors = []
    page.on('pageerror', (err) => pageErrors.push(err.message))

    // Spawned directly rather than through process.execPath: that runs the
    // Electron binary, whose sandbox startup races an immediate exit on Linux
    // and kills the process by signal before it can return its own code.
    const failingEnginePath = path.resolve(
      __dirname,
      '..',
      'test',
      'engines',
      'failingEngine.sh',
    )

    const syncerId = await page.evaluate((enginePath) => {
      const [syncer] = window.__sabaki.attachEngines([
        {name: 'QuittingEngine', path: enginePath, args: ''},
      ])
      return syncer.id
    }, failingEnginePath)

    await page.waitForFunction(
      (id) => {
        const syncer = window.__sabaki.state.attachedEngineSyncers.find(
          (s) => s.id === id,
        )
        return syncer != null && syncer.error != null
      },
      syncerId,
      {timeout: 10000},
    )

    const error = await page.evaluate(
      (id) =>
        window.__sabaki.state.attachedEngineSyncers.find((s) => s.id === id)
          .error,
      syncerId,
    )

    expect(error).toContain('exit code 3')

    // The engine's own stderr is what actually explains a failure like this, so
    // it has to make it into the console too. It can arrive either side of the
    // exit, hence the separate wait.
    await page.waitForFunction(
      () =>
        window.__sabaki.state.consoleLog.some(
          (entry) =>
            entry.response != null &&
            typeof entry.response.content === 'string' &&
            entry.response.content.includes('simulated startup failure'),
        ),
      undefined,
      {timeout: 10000},
    )

    expect(pageErrors).toEqual([])

    await detachAndWait(page, [syncerId])
  })

  test('reports an engine killed by a signal', async ({page}) => {
    const pageErrors = []
    page.on('pageerror', (err) => pageErrors.push(err.message))

    const crashingEnginePath = path.resolve(
      __dirname,
      '..',
      'test',
      'engines',
      'crashingEngine.sh',
    )

    const syncerId = await page.evaluate((enginePath) => {
      const [syncer] = window.__sabaki.attachEngines([
        {name: 'CrashingEngine', path: enginePath, args: ''},
      ])
      return syncer.id
    }, crashingEnginePath)

    await page.waitForFunction(
      (id) => {
        const syncer = window.__sabaki.state.attachedEngineSyncers.find(
          (s) => s.id === id,
        )
        return syncer != null && syncer.error != null
      },
      syncerId,
      {timeout: 10000},
    )

    const error = await page.evaluate(
      (id) =>
        window.__sabaki.state.attachedEngineSyncers.find((s) => s.id === id)
          .error,
      syncerId,
    )

    // A crash has no exit code, so the signal is the only thing identifying it.
    expect(error).toContain('SIGSEGV')
    expect(pageErrors).toEqual([])

    await detachAndWait(page, [syncerId])
  })
})
