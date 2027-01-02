const {expect} = require('@playwright/test')
const {test} = require('./fixtures/electron-app')
const {loadSgfStringAndWait, waitForRender} = require('./helpers')

// #970: in play mode the empty intersection under the mouse shows a faint stone
// of the player to move. It is drawn by CSS on the vertex's stone layer.
const SGF = '(;GM[1]FF[4]SZ[9];B[ee])'

const vertex = (x, y) => `.shudan-vertex[data-x="${x}"][data-y="${y}"]`

// The hover stone of a vertex: null when there is none, else its background.
const hoverStone = (page, selector) =>
  page.evaluate((selector) => {
    let stone = document.querySelector(`${selector} .shudan-stone`)
    let style = getComputedStyle(stone, '::before')

    return style.content === 'none' ? null : style.backgroundColor
  }, selector)

const gobanColor = (page, name) =>
  page.evaluate((name) => {
    let probe = document.createElement('div')
    probe.style.background = `var(${name})`
    document.querySelector('#goban').appendChild(probe)

    let color = getComputedStyle(probe).backgroundColor
    probe.remove()

    return color
  }, name)

test.describe('hovered intersection (#970)', () => {
  test.beforeEach(async ({page}) => {
    await loadSgfStringAndWait(page, SGF)
    await waitForRender(page)
  })

  test('shows a faint stone of the player to move', async ({page}) => {
    // At the root it is Black's turn.
    expect(await hoverStone(page, vertex(2, 2))).toBe(null)

    await page.hover(vertex(2, 2))
    expect(await hoverStone(page, vertex(2, 2))).toBe(
      await gobanColor(page, '--shudan-black-background-color'),
    )
    expect(await hoverStone(page, vertex(3, 3))).toBe(null)

    // After Black's move it is White's turn.
    await page.evaluate(() => window.__sabaki.goToEnd())
    await waitForRender(page)

    await page.hover(vertex(6, 6))
    expect(await hoverStone(page, vertex(6, 6))).toBe(
      await gobanColor(page, '--shudan-white-background-color'),
    )
  })

  test('leaves an occupied intersection alone', async ({page}) => {
    await page.evaluate(() => window.__sabaki.goToEnd())
    await waitForRender(page)

    let before = await hoverStone(page, vertex(4, 4))

    await page.hover(vertex(4, 4))
    expect(await hoverStone(page, vertex(4, 4))).toBe(before)
  })

  test('shows nothing outside of play mode', async ({page}) => {
    await page.evaluate(() => window.__sabaki.setMode('edit'))
    await waitForRender(page)

    await page.hover(vertex(2, 2))
    expect(await hoverStone(page, vertex(2, 2))).toBe(null)
  })
})
