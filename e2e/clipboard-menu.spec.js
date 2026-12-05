const {expect} = require('@playwright/test')
const {test} = require('./fixtures/electron-app')
const {loadSgfStringAndWait, waitForGameLoad} = require('./helpers')

// File > Clipboard menu items (#1129).
//
// Their click handlers live in menu.js but run in the renderer: main replaces
// every click with a `menu-click-<id>` message and MainMenu.js runs the
// original handler. Electron 44 removed `clipboard` from renderer processes, so
// these items have to go through the preload bridge to main. The tests fire
// the items the same way the real menu does and use the real system clipboard,
// read and written from main, so they exercise that whole path. The user's
// clipboard text is restored afterwards.

const SGF =
  '(;GM[1]FF[4]SZ[9]PB[Clipboard Black]PW[Clipboard White];B[cc];W[gg])'

async function clickMenuItem(electronApp, labelPath) {
  await electronApp.evaluate(({Menu, BrowserWindow}, labelPath) => {
    let items = Menu.getApplicationMenu().items
    let item

    for (let label of labelPath) {
      item = items.find((i) => i.label.replace(/&/g, '') === label)
      if (item == null) throw new Error(`No menu item "${label}"`)
      items = item.submenu ? item.submenu.items : []
    }

    BrowserWindow.getAllWindows()[0].webContents.send(`menu-click-${item.id}`)
  }, labelPath)
}

function readClipboard(electronApp) {
  return electronApp.evaluate(async ({clipboard}) => await clipboard.readText())
}

function writeClipboard(electronApp, text) {
  return electronApp.evaluate(async ({clipboard}, text) => {
    await clipboard.writeText(text)
  }, text)
}

test.describe('File > Clipboard', () => {
  let savedClipboard
  let pageErrors

  test.beforeEach(async ({electronApp, page}) => {
    savedClipboard = await readClipboard(electronApp)
    pageErrors = []
    page.on('pageerror', (err) => pageErrors.push(err.message))

    await loadSgfStringAndWait(page, SGF)
    await page.evaluate(() => window.__sabaki.goToEnd())
    await writeClipboard(electronApp, 'clipboard placeholder')
  })

  test.afterEach(async ({electronApp}) => {
    await writeClipboard(electronApp, savedClipboard)
    expect(pageErrors).toEqual([])
  })

  test('Copy SGF puts the current game on the clipboard', async ({
    electronApp,
    page,
  }) => {
    await clickMenuItem(electronApp, ['File', 'Clipboard', 'Copy SGF'])

    await expect
      .poll(() => readClipboard(electronApp))
      .toContain('PB[Clipboard Black]')
    expect(await readClipboard(electronApp)).toBe(
      await page.evaluate(() => window.__sabaki.getSGF()),
    )
  })

  test('Copy ASCII Diagram puts the board diagram on the clipboard', async ({
    electronApp,
    page,
  }) => {
    let ascii = await page.evaluate(() => window.__sabaki.getBoardAscii())

    await clickMenuItem(electronApp, [
      'File',
      'Clipboard',
      'Copy ASCII Diagram',
    ])

    await expect.poll(() => readClipboard(electronApp)).toBe(ascii)
  })

  test('Load SGF opens the game on the clipboard', async ({
    electronApp,
    page,
  }) => {
    await writeClipboard(
      electronApp,
      '(;GM[1]FF[4]SZ[13]PB[From Clipboard];B[dd];W[jj];B[dj])',
    )

    await clickMenuItem(electronApp, ['File', 'Clipboard', 'Load SGF'])

    await page.waitForFunction(
      () =>
        window.__sabaki.state.gameTrees[0].root.data.PB?.[0] ===
        'From Clipboard',
    )
    await waitForGameLoad(page)
    expect(
      await page.evaluate(
        () => window.__sabaki.state.gameTrees[0].root.data.SZ[0],
      ),
    ).toBe('13')
  })
})
