const {expect} = require('@playwright/test')
const {test} = require('./fixtures/electron-app')
const {loadSgfAndWait} = require('./helpers')
const fs = require('fs')
const os = require('os')
const path = require('path')

// #1096: a file changed outside Sabaki got the "reload?" prompt twice.
// askForReload() runs whenever the window gains focus, and closing its dialog
// gives focus back to the window, so a second call came in while the first was
// still waiting on the dialog and before it had recorded the new file hash.
// (Until the dialogs went async over IPC, the first call blocked and this
// couldn't happen.)

test.describe('Reload prompt (#1096)', () => {
  let file

  test.beforeEach(async ({page, electronApp}) => {
    let dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sabaki-reload-'))
    file = path.join(dir, 'game.sgf')
    fs.writeFileSync(file, '(;GM[1]FF[4]SZ[19];B[dd])')

    await loadSgfAndWait(page, file)
    await page.waitForFunction(() => window.__sabaki.fileHash != null)

    // Count reload prompts (other dialogs aside), and answer "Don't Reload"
    // only after a delay so another call can arrive while one is still open,
    // like the refocus does.
    await electronApp.evaluate(({dialog}) => {
      globalThis.__reloadPrompts = 0
      dialog.showMessageBox = (...args) => {
        let options = args.find((arg) => arg && arg.message)
        if (options && options.message.includes('changed outside')) {
          globalThis.__reloadPrompts++
        }
        return new Promise((resolve) =>
          setTimeout(() => resolve({response: 1}), 300),
        )
      }
    })
  })

  let prompts = (electronApp) =>
    electronApp.evaluate(() => globalThis.__reloadPrompts)

  test('asks once when focus comes back while the prompt is open', async ({
    page,
    electronApp,
  }) => {
    fs.writeFileSync(file, '(;GM[1]FF[4]SZ[19];B[dd];W[pp])')

    await page.evaluate(() =>
      Promise.all([
        window.__sabaki.askForReload(),
        window.__sabaki.askForReload(),
      ]),
    )

    expect(await prompts(electronApp)).toBe(1)
  })

  test('asks again after a further outside change', async ({
    page,
    electronApp,
  }) => {
    fs.writeFileSync(file, '(;GM[1]FF[4]SZ[19];B[dd];W[pp])')
    await page.evaluate(() => window.__sabaki.askForReload())

    fs.writeFileSync(file, '(;GM[1]FF[4]SZ[19];B[dd];W[pp];B[dp])')
    await page.evaluate(() => window.__sabaki.askForReload())

    expect(await prompts(electronApp)).toBe(2)
  })

  test('does not ask when the file is unchanged', async ({
    page,
    electronApp,
  }) => {
    await page.evaluate(() => window.__sabaki.askForReload())

    expect(await prompts(electronApp)).toBe(0)
  })
})

// #952: reloading the page (e.g. Cmd+R in the developer tools) closed the
// window, because beforeunload fires for a reload as well as for a close.

test.describe('Page reload (#952)', () => {
  test('reloads the page and keeps the window open', async ({
    page,
    electronApp,
  }) => {
    // The fixture accepts every dialog; a reload's beforeunload dialog would
    // race that handler, so leave this test's dialogs alone.
    page.removeAllListeners('dialog')

    // Chromium only lets beforeunload cancel a reload after a user gesture.
    await page.mouse.click(5, 5)
    await page.evaluate(() => {
      window.__beforeReload = true
    })

    await electronApp.evaluate(({BrowserWindow}) => {
      BrowserWindow.getAllWindows()[0].webContents.reload()
    })

    await page.waitForFunction(
      () => !window.__beforeReload && document.querySelector('#goban') != null,
      null,
      {timeout: 10000},
    )

    let windowCount = await electronApp.evaluate(
      ({BrowserWindow}) => BrowserWindow.getAllWindows().length,
    )
    expect(windowCount).toBe(1)
  })
})
