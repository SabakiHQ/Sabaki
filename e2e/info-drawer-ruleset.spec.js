const {expect} = require('@playwright/test')
const {test} = require('./fixtures/electron-app')
const {loadSgfStringAndWait, waitForRender} = require('./helpers')

const ruleset = (page) =>
  page.evaluate(() => {
    let sabaki = window.__sabaki
    let tree = sabaki.state.gameTrees[sabaki.state.gameIndex]

    return tree.root.data.RU ?? null
  })

async function openInfoDrawer(page) {
  await page.evaluate(() => window.__sabaki.openDrawer('info'))
  await page.waitForFunction(() => window.__sabaki.state.openDrawer === 'info')
  await waitForRender(page)
}

async function submitInfoDrawer(page) {
  await page.evaluate(() =>
    document.querySelector('#info button[type="submit"]').click(),
  )
  await page.waitForFunction(() => window.__sabaki.state.openDrawer == null)
}

test.describe('Ruleset in the game info drawer', () => {
  test('shows the ruleset of the game', async ({page}) => {
    await loadSgfStringAndWait(page, '(;GM[1]FF[4]SZ[9]RU[Japanese];B[ee])')
    await openInfoDrawer(page)

    await expect(page.locator('#info input[name="ruleset"]')).toHaveValue(
      'Japanese',
    )
  })

  test('writes a new ruleset to the game', async ({page}) => {
    await loadSgfStringAndWait(page, '(;GM[1]FF[4]SZ[9];B[ee])')
    expect(await ruleset(page)).toBe(null)

    await openInfoDrawer(page)
    await expect(page.locator('#info input[name="ruleset"]')).toHaveValue('')

    await page.locator('#info input[name="ruleset"]').fill('Chinese')
    await submitInfoDrawer(page)

    expect(await ruleset(page)).toEqual(['Chinese'])
  })

  test('removes the ruleset when the field is emptied', async ({page}) => {
    await loadSgfStringAndWait(page, '(;GM[1]FF[4]SZ[9]RU[AGA];B[ee])')
    await openInfoDrawer(page)

    await page.locator('#info input[name="ruleset"]').fill('')
    await submitInfoDrawer(page)

    expect(await ruleset(page)).toBe(null)
  })
})
