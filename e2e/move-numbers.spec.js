const {expect} = require('@playwright/test')
const {test} = require('./fixtures/electron-app')
const {
  loadSgfStringAndWait,
  gotoChildPath,
  waitForRender,
} = require('./helpers')

// Tests for the move-numbering view options (number from game start, from the
// current variation, or from the most recent hotspot).
//
// These drive the real Goban rendering and read the move-number labels that
// @sabaki/shudan paints onto each vertex (the text of a label marker, so a
// vertex numbered "3" shows "3"). Move numbers overwrite only the numbered
// move vertices; other SGF markup (triangles, labels, ...) is preserved -- see
// the #965 test below.

// --- move-number helpers ---------------------------------------------------

async function setMoveNumbers(page, type) {
  await page.evaluate(async (t) => {
    await window.sabaki.setting.set('view.show_move_numbers', true)
    await window.sabaki.setting.set('view.move_numbers_type', t)
  }, type)

  await page.waitForFunction(
    (t) =>
      window.__sabaki.state.showMoveNumbers === true &&
      window.__sabaki.state.moveNumbersType === t,
    type,
  )
  await waitForRender(page)
}

// The text of every label drawn on the board.
function boardLabels(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('.shudan-marker_label .shudan-marker')].map(
      (m) => m.textContent,
    ),
  )
}

// The sorted set of numeric move-number labels currently shown on the board.
async function moveNumberLabels(page) {
  return (await boardLabels(page))
    .filter((t) => /^\d+$/.test(t))
    .map(Number)
    .sort((a, b) => a - b)
}

// --- SGF fixtures ----------------------------------------------------------

// Linear game, four moves.
const LINEAR = '(;GM[1]FF[4]CA[UTF-8]SZ[19];B[dd];W[pp];B[dp];W[pd])'

// Branch at the second move (W[pp] has two children).
//   main:      root → dd → pp → dp → pd
//   variation: root → dd → pp → pd → dp
const MIDTREE_BRANCH =
  '(;GM[1]FF[4]CA[UTF-8]SZ[19];B[dd];W[pp]' +
  '(;B[dp];W[pd])' +
  '(;B[pd];W[dp]))'

// Hotspot (HO) on the second move (W[pp]).
const HOTSPOT = '(;GM[1]FF[4]CA[UTF-8]SZ[19];B[dd];W[pp]HO[1];B[dp];W[pd])'

// Two variations branching directly at the ROOT node.
//   main:      root → dd → pp
//   variation: root → pd → dp   (second child of root)
const ROOT_BRANCH =
  '(;GM[1]FF[4]CA[UTF-8]SZ[19]' + '(;B[dd];W[pp])' + '(;B[pd];W[dp]))'

// --- tests -----------------------------------------------------------------

test.describe('Move Numbering', () => {
  test.describe('working behavior', () => {
    test('"from game start" numbers every move starting at 1', async ({
      page,
    }) => {
      await loadSgfStringAndWait(page, LINEAR)
      await page.evaluate(() => window.__sabaki.goToEnd())
      await setMoveNumbers(page, 'start')

      // Four moves → labels 1,2,3,4. (The first move is "1", not "0".)
      expect(await moveNumberLabels(page)).toEqual([1, 2, 3, 4])
    })

    test('"from variation start" numbers from the first move after the branch', async ({
      page,
    }) => {
      await loadSgfStringAndWait(page, MIDTREE_BRANCH)
      // Into the variation: root → dd → pp → pd(child1) → dp.
      await gotoChildPath(page, [0, 0, 1, 0])
      await setMoveNumbers(page, 'variation')

      // The variation's two moves are numbered 1,2; the shared prefix
      // (dd, pp) is not numbered.
      expect(await moveNumberLabels(page)).toEqual([1, 2])
    })

    test('"from variation start" shows nothing while on the main line', async ({
      page,
    }) => {
      await loadSgfStringAndWait(page, MIDTREE_BRANCH)
      // Main line end: root → dd → pp → dp → pd.
      await gotoChildPath(page, [0, 0, 0, 0])
      await setMoveNumbers(page, 'variation')

      expect(await moveNumberLabels(page)).toEqual([])
    })

    test('"from hotspot" numbers from the move after the most recent hotspot', async ({
      page,
    }) => {
      await loadSgfStringAndWait(page, HOTSPOT)
      await page.evaluate(() => window.__sabaki.goToEnd())
      await setMoveNumbers(page, 'hotspot')

      // Hotspot is on move 2 (W[pp]); moves 3 and 4 are numbered 1,2.
      expect(await moveNumberLabels(page)).toEqual([1, 2])
    })

    test('"from variation start" numbers a variation that branches at the root', async ({
      page,
    }) => {
      await loadSgfStringAndWait(page, ROOT_BRANCH)
      // Second first-move variation: root → pd(child1) → dp. The root itself is
      // the branch point, and this line is off the main line, so its two moves
      // are numbered 1,2.
      await gotoChildPath(page, [1, 0])
      await setMoveNumbers(page, 'variation')

      expect(await moveNumberLabels(page)).toEqual([1, 2])
    })

    test('numbers only nodes with a move', async ({page}) => {
      await loadSgfStringAndWait(page, '(;SZ[19];C[Hint];B[dd];AW[qq];W[pp])')
      await page.evaluate(() => window.__sabaki.goToEnd())
      await setMoveNumbers(page, 'start')

      expect(await moveNumberLabels(page)).toEqual([1, 2])
    })

    test('takes the move number from MN', async ({page}) => {
      await loadSgfStringAndWait(page, '(;SZ[19];B[dd]MN[3];W[pp];B[dp])')
      await page.evaluate(() => window.__sabaki.goToEnd())
      await setMoveNumbers(page, 'start')

      expect(await moveNumberLabels(page)).toEqual([3, 4, 5])
    })

    // MultiGo starts a diagram at 1 by setting MN[0] on the setup node before
    // its first move.
    test('takes the move number from MN on a node without a move', async ({
      page,
    }) => {
      await loadSgfStringAndWait(
        page,
        '(;SZ[19];B[dd];W[pp](;B[dp])(;AB[qq]MN[0];B[pd];W[qf]))',
      )
      await gotoChildPath(page, [0, 0, 1, 0, 0])
      await setMoveNumbers(page, 'start')

      expect(await moveNumberLabels(page)).toEqual([1, 1, 2, 2])
    })

    test('counts a move in the root node', async ({page}) => {
      await loadSgfStringAndWait(page, '(;SZ[19]B[dd];W[pp];B[dp])')
      await setMoveNumbers(page, 'start')
      expect(await moveNumberLabels(page)).toEqual([1])

      await page.evaluate(() => window.__sabaki.goToEnd())
      await waitForRender(page)
      expect(await moveNumberLabels(page)).toEqual([1, 2, 3])
    })

    test('MN sets the number in a variation too', async ({page}) => {
      await loadSgfStringAndWait(
        page,
        '(;SZ[19];B[dd];W[pp](;B[dp])(;B[tt]MN[0];W[pd];B[qf]))',
      )
      await gotoChildPath(page, [0, 0, 1, 0, 0])
      await setMoveNumbers(page, 'variation')

      expect(await moveNumberLabels(page)).toEqual([1, 2])
    })

    test('"from hotspot" sees a hotspot on the root node', async ({page}) => {
      await loadSgfStringAndWait(page, '(;SZ[19]HO[1];B[dd];W[pp])')
      await page.evaluate(() => window.__sabaki.goToEnd())
      await setMoveNumbers(page, 'hotspot')

      expect(await moveNumberLabels(page)).toEqual([1, 2])
    })

    test('ignores an MN that is no number', async ({page}) => {
      await loadSgfStringAndWait(page, '(;SZ[19];B[dd];W[pp]MN[];B[dp]MN[x])')
      await page.evaluate(() => window.__sabaki.goToEnd())
      await setMoveNumbers(page, 'start')

      expect(await boardLabels(page)).toHaveLength(3)
      expect(await moveNumberLabels(page)).toEqual([1, 2, 3])
    })

    // #965: enabling move numbers used to wipe every marker on the board, so
    // SGF triangles/squares/labels vanished. They must survive on the vertices
    // that don't carry a number.
    test('keeps SGF markup visible when move numbers are on (#965)', async ({
      page,
    }) => {
      // One move at pd, plus markup on three other vertices.
      await loadSgfStringAndWait(
        page,
        '(;GM[1]FF[4]CA[UTF-8]SZ[19];B[pd]TR[dd]SQ[dp]LB[qq:A])',
      )
      await page.evaluate(() => window.__sabaki.goToEnd())
      await setMoveNumbers(page, 'start')

      const shown = await page.evaluate(() => ({
        triangle: document.querySelectorAll('.shudan-marker_triangle').length,
        square: document.querySelectorAll('.shudan-marker_square').length,
      }))
      const labels = await boardLabels(page)

      expect(shown.triangle).toBe(1)
      expect(shown.square).toBe(1)
      expect(labels).toContain('A')
      expect(labels).toContain('1')
    })
  })

  test.describe('menu state at startup', () => {
    // Regression: view.move_numbers_type was missing from main's settingsKeys
    // allowlist, so the renderer settings cache never received it at startup.
    // The View → Show Move Numbers radio reads state.moveNumbersType (seeded
    // from that cache), so it showed no checkmark until the setting was changed
    // live, and reverted after a restart.
    test('move_numbers_type reaches the renderer at startup', async ({
      page,
    }) => {
      const {cached, state} = await page.evaluate(() => ({
        cached: window.sabaki.setting.get('view.move_numbers_type'),
        state: window.__sabaki.state.moveNumbersType,
      }))

      expect(cached).toBe('start')
      expect(state).toBe('start')
    })
  })

  // #964: the sidebar and "Go to Move Number" counted every node, so a setup
  // or comment node put them ahead of the moves on the board.
  test.describe('outside the board', () => {
    const PROBLEM = '(;SZ[19]AB[dd];C[Hint];B[pd];AW[qq];W[dp];B[pp];C[Done])'

    const counter = (page) => page.locator('#slider .inner span')
    const currentMove = (page) =>
      page.evaluate(() => {
        const {gameTrees, gameIndex, treePosition} = window.__sabaki.state
        const {B, W} = gameTrees[gameIndex].get(treePosition).data
        return (B || W || [null])[0]
      })

    test.beforeEach(async ({page}) => {
      await page.evaluate(() =>
        window.__sabaki.setState({showSidebar: true, showGameGraph: true}),
      )
      await loadSgfStringAndWait(page, PROBLEM)
    })

    test('the sidebar counter counts moves', async ({page}) => {
      for (const [steps, number] of [
        [0, '0'],
        [1, '0'],
        [2, '1'],
        [3, '1'],
        [4, '2'],
        [6, '3'],
      ]) {
        await gotoChildPath(page, Array(steps).fill(0))
        await expect(counter(page)).toHaveText(number)
      }
    })

    // A move in the root, a comment node, setup nodes and two MN, one of them
    // on a node without a move.
    test('the sidebar shows the number on the current stone', async ({
      page,
    }) => {
      await loadSgfStringAndWait(
        page,
        '(;SZ[19]B[aa];C[Hint];W[bb];AB[qq];B[cc]MN[7];W[dd];AE[qq]MN[0];B[ee];W[ff])',
      )
      await setMoveNumbers(page, 'start')

      const stoneLabel = () =>
        page.evaluate(() => {
          const {gameTrees, gameIndex, treePosition} = window.__sabaki.state
          const {B, W} = gameTrees[gameIndex].get(treePosition).data
          if (B == null && W == null) return null

          const [x, y] = [...(B || W)[0]].map((c) => c.charCodeAt(0) - 97)
          return document.querySelector(
            `.shudan-vertex[data-x="${x}"][data-y="${y}"] .shudan-marker`,
          ).textContent
        })

      for (const [steps, number, isMove] of [
        [0, '1', true],
        [1, '1', false],
        [2, '2', true],
        [3, '2', false],
        [4, '7', true],
        [5, '8', true],
        [6, '0', false],
        [7, '1', true],
        [8, '2', true],
      ]) {
        await gotoChildPath(page, Array(steps).fill(0))
        await expect(counter(page)).toHaveText(number)
        if (isMove) await expect.poll(stoneLabel).toBe(number)
      }
    })

    test('going to a move number finds that move', async ({page}) => {
      for (const [number, vertex] of [
        [1, 'pd'],
        [3, 'pp'],
        [2, 'dp'],
        [0, null],
      ]) {
        await page.evaluate((n) => window.__sabaki.goToMoveNumber(n), number)
        expect(await currentMove(page)).toBe(vertex)
      }
    })

    test('a number past the last move goes to the end', async ({page}) => {
      await page.evaluate(() => window.__sabaki.goToMoveNumber(50))
      expect(
        await page.evaluate(() => {
          const {gameTrees, treePosition} = window.__sabaki.state
          return gameTrees[0].getLevel(treePosition)
        }),
      ).toBe(6)
    })

    test('the slider still reaches every node', async ({page}) => {
      const box = await page.locator('#slider .inner').boundingBox()
      await page.mouse.click(box.x + box.width / 2, box.y + box.height - 1)
      await expect
        .poll(() =>
          page.evaluate(() => {
            const {gameTrees, treePosition} = window.__sabaki.state
            return gameTrees[0].getLevel(treePosition)
          }),
        )
        .toBe(6)
    })
  })
})
