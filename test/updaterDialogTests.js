import assert from 'assert/strict'
import {createRequire} from 'module'

const require = createRequire(import.meta.url)

// checkForUpdates in src/main.js has to await dialog.showMessageBox. Electron
// ignores the callback form, so the chosen button is only available from the
// promise's result.
describe('checkForUpdates dialog', () => {
  it('opens the download link when "Download Update" is chosen', async () => {
    let mainPath = require.resolve('../src/main.js')
    let stubPaths = {
      electron: require.resolve('electron'),
      i18n: require.resolve('../src/i18n.js'),
      setting: require.resolve('../src/setting.js'),
      updater: require.resolve('../src/updater.js'),
    }

    let opened = []
    let shown = []
    let electron = {
      app: {
        name: 'Sabaki',
        getVersion: () => '0.1.0',
        on() {},
        isReady: () => false,
        whenReady: () => new Promise(() => {}),
        disableHardwareAcceleration() {},
      },
      shell: {
        openExternal: (url) => opened.push(url),
      },
      dialog: {
        showMessageBox: async (options) => {
          shown.push(options)
          return {response: 0}
        },
        showErrorBox() {},
      },
      ipcMain: {on() {}},
    }
    let i18n = {
      context: () => (s) => (typeof s === 'function' ? s({}) : s),
    }
    let setting = {get: () => true}
    let updater = {
      check: async () => ({
        hasUpdates: true,
        latestVersion: '1.0.0',
        url: 'https://example.com/releases/latest',
        downloadUrl: 'https://example.com/download.dmg',
      }),
    }

    let stubs = {
      [stubPaths.electron]: electron,
      [stubPaths.i18n]: i18n,
      [stubPaths.setting]: setting,
      [stubPaths.updater]: updater,
    }

    let saved = {}
    for (let filename of Object.keys(stubs)) {
      saved[filename] = require.cache[filename]
      require.cache[filename] = {
        id: filename,
        filename,
        loaded: true,
        exports: stubs[filename],
      }
    }

    delete require.cache[mainPath]

    try {
      let {checkForUpdates} = require(mainPath)
      await checkForUpdates()
    } finally {
      delete require.cache[mainPath]
      for (let filename of Object.keys(stubs)) {
        if (saved[filename]) require.cache[filename] = saved[filename]
        else delete require.cache[filename]
      }
    }

    assert.strictEqual(shown.length, 1)
    assert.deepStrictEqual(opened, ['https://example.com/download.dmg'])
  })
})
