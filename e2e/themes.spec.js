const {expect} = require('@playwright/test')
const fs = require('fs')
const path = require('path')
const {test} = require('./fixtures/electron-app')

// A theme is data: its manifest is read as JSON and never loaded as a module.
// `require()` on the path of a theme's package.json also resolves a
// package.json.js file or a package.json directory, and ran their code in the
// main process when the theme was installed and at every launch after that.

const manifest = (name) => JSON.stringify({name, version: '1.0.0'})
const code = `global.__themeCode = true\nmodule.exports = {name: 'code'}\n`

async function loadThemes(page, themes) {
  const themesDirectory = await page.evaluate(
    () => window.sabaki.setting.themesDirectory,
  )

  for (const [id, files] of Object.entries(themes)) {
    for (const [file, content] of Object.entries(files)) {
      const filePath = path.join(themesDirectory, id, file)

      fs.mkdirSync(path.dirname(filePath), {recursive: true})
      fs.writeFileSync(filePath, content)
    }
  }

  return page.evaluate(async () => {
    await window.sabaki.setting.loadThemes()
    return window.sabaki.setting.getThemes()
  })
}

test.describe('Themes', () => {
  test('lists a theme by its manifest', async ({page}) => {
    const themes = await loadThemes(page, {
      plain: {'package.json': manifest('plain-theme')},
      // Some editors on Windows save JSON with a byte order mark.
      bom: {'package.json': '﻿' + manifest('bom-theme')},
    })

    expect(Object.keys(themes).sort()).toEqual(['bom', 'plain'])
    expect(themes.plain).toMatchObject({name: 'Plain Theme', version: '1.0.0'})
    expect(themes.bom.name).toBe('Bom Theme')
    expect(fs.existsSync(path.join(themes.plain.path, 'package.json'))).toBe(
      true,
    )
  })

  test('does not run code that stands in for a manifest', async ({
    electronApp,
    page,
  }) => {
    const themes = await loadThemes(page, {
      plain: {'package.json': manifest('plain-theme')},
      script: {'package.json.js': code},
      directory: {'package.json/index.js': code},
    })

    expect(Object.keys(themes)).toEqual(['plain'])
    expect(await electronApp.evaluate(() => global.__themeCode)).toBeUndefined()
  })

  // Electron hands a URL of any scheme to the system, which opens a file: URL
  // with whatever application is registered for it.
  test('links a homepage only when it is a web address', async ({page}) => {
    await loadThemes(page, {
      web: {
        'package.json': JSON.stringify({
          name: 'web-theme',
          homepage: 'https://example.com/theme',
        }),
      },
      local: {
        'package.json': JSON.stringify({
          name: 'local-theme',
          author: 'Someone',
          homepage: 'file:///Applications',
        }),
      },
    })
    await page.evaluate(() => {
      window.__opened = []
      require('electron').shell.openExternal = async (url) => {
        window.__opened.push(url)
      }

      window.__sabaki.setState({preferencesTab: 'themes'})
      window.__sabaki.openDrawer('preferences')
    })

    const meta = page.locator('#preferences .themes .meta')
    const homepage = meta.locator('a.homepage')
    const select = (id) =>
      page.evaluate((id) => window.sabaki.setting.set('theme.current', id), id)

    await select('web')
    await homepage.click()
    expect(await page.evaluate(() => window.__opened)).toEqual([
      'https://example.com/theme',
    ])

    await select('local')
    await expect(meta).toHaveText('by Someone')
    await expect(homepage).toHaveCount(0)
  })
})
