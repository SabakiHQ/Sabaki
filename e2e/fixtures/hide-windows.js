// Loaded with `electron -r` ahead of the app, to keep its windows off the
// screen on macOS, where showing a window also takes the keyboard focus.

const {app} = require('electron')

// Sabaki would take the path of this file for a game to open.
process.argv.splice(process.argv.indexOf('-r'), 2)

app.setActivationPolicy('accessory')

app.on('browser-window-created', (evt, window) => {
  window.show = () => {}
})
