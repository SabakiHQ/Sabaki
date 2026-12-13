const {expect} = require('@playwright/test')
const {test} = require('./fixtures/electron-app')
const {loadSgfStringAndWait, waitForRender} = require('./helpers')

// Shudan#35: hovering a labelled point used to pop up a native tooltip that
// repeated the label ("5" over a "5"), covering nearby annotations. Shudan now
// sets the tooltip only when the label isn't fully visible, which it measures
// on hover, so this needs real layout: short labels and 3-digit move numbers
// fit and get none, a long SGF label is cut off on the board and gets one.

const SGF = '(;GM[1]FF[4]SZ[9];B[ee]LB[cc:5][ce:100][gg:Ko threat])'

async function hoverTitle(page, x, y) {
  const vertex = page.locator(
    `#goban .shudan-vertex[data-x="${x}"][data-y="${y}"]`,
  )
  await vertex.hover()
  return vertex.getAttribute('title')
}

test.describe('label tooltips (Shudan#35)', () => {
  test.beforeEach(async ({page}) => {
    await loadSgfStringAndWait(page, SGF)
    await page.evaluate(() => window.__sabaki.goToEnd())
    await waitForRender(page)
  })

  test('labels that fit on the board get no tooltip', async ({page}) => {
    expect(await hoverTitle(page, 2, 2)).toBeNull()
    expect(await hoverTitle(page, 2, 4)).toBeNull()
  })

  test('a label cut off on the board shows in full as a tooltip', async ({
    page,
  }) => {
    expect(await hoverTitle(page, 6, 6)).toBe('Ko threat')
  })
})
