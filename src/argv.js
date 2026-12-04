// Pure main-process helpers. Lives at the src root, not src/modules: main.js
// loads it unbundled, and src/modules ships only inside the renderer bundle.

const path = require('path')

// Returns the file to open from process.argv, or null, skipping flags, the app
// path (in dev, `electron .` or `electron ./` or absolute), and the packaged
// app path.
exports.getOpenFileFromArgv = function (argv, appPath = null) {
  let isAppPath = (arg) =>
    appPath != null && path.resolve(arg) === path.resolve(appPath)

  let files = argv
    .slice(1)
    .filter(
      (arg) =>
        !arg.startsWith('-') &&
        arg !== '.' &&
        !isAppPath(arg) &&
        !arg.endsWith('.asar') &&
        !arg.endsWith('.asar/'),
    )

  return files.length > 0 ? files[0] : null
}
