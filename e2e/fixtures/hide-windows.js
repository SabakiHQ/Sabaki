// Loaded with `electron -r` ahead of the app, to keep its windows off the
// screen, where they would also take the keyboard focus.

const {app} = require('electron')

// Sabaki would take the path of this file for a game to open.
process.argv.splice(process.argv.indexOf('-r'), 2)

// macOS only: no Dock icon.
app.setActivationPolicy?.('accessory')

app.on('browser-window-created', (evt, window) => {
  window.show = () => {}
})
