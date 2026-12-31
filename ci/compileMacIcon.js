const {execFileSync} = require('child_process')
const {createHash} = require('crypto')
const {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} = require('fs')
const {tmpdir} = require('os')
const {join} = require('path')

// Compiles build/AppIcon.icon (edit it with Icon Composer) into
// build/Assets.car. That takes Xcode 26 or newer, so the result is committed
// and the distribution builds only copy it.
const build = join(__dirname, '..', 'build')
const checksumFile = join(build, 'Assets.car.sha256')

// One "<sha256>  <file>" line per file. Line endings are normalized because
// git may check out the text files with CRLF.
function checksums() {
  let icon = readdirSync(join(build, 'AppIcon.icon'), {recursive: true})
    .map((file) => `AppIcon.icon/${file.replace(/\\/g, '/')}`)
    .filter((file) => /\.(json|svg|png)$/.test(file))
    .sort()

  return [...icon, 'Assets.car']
    .map((file) => {
      let data = readFileSync(join(build, file))
      if (/\.(json|svg)$/.test(file)) {
        data = data.toString().replace(/\r\n/g, '\n')
      }

      return `${createHash('sha256').update(data).digest('hex')}  ${file}\n`
    })
    .join('')
}

function compile() {
  let out = mkdtempSync(join(tmpdir(), 'sabaki-icon-'))

  try {
    execFileSync(
      'xcrun',
      [
        'actool',
        join(build, 'AppIcon.icon'),
        ...['--compile', out],
        ...['--app-icon', 'AppIcon'],
        ...['--platform', 'macosx'],
        ...['--minimum-deployment-target', '26.0'],
        ...['--output-partial-info-plist', join(out, 'partial.plist')],
        ...['--output-format', 'human-readable-text'],
        ...['--errors', '--warnings'],
      ],
      {stdio: 'inherit'},
    )

    copyFileSync(join(out, 'Assets.car'), join(build, 'Assets.car'))
    writeFileSync(checksumFile, checksums())
  } finally {
    rmSync(out, {recursive: true, force: true})
  }
}

module.exports = {checksums, checksumFile}

if (require.main === module) compile()
