const {execFileSync} = require('child_process')
const {createHash} = require('crypto')
const {
  copyFileSync,
  existsSync,
  mkdirSync,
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
//
// macOS 15 and older can't read the layered icon and use the bitmaps stored
// under the same name. actool always renders those from the .icon, so they are
// replaced with the ones in build/icon.icns.
const build = join(__dirname, '..', 'build')
const checksumFile = join(build, 'Assets.car.sha256')
const iconSizes = [16, 32, 128, 256, 512].flatMap((size) =>
  [1, 2].map((scale) => ({
    size,
    scale,
    filename: `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`,
  })),
)

// One "<sha256>  <file>" line per file. Line endings are normalized because
// git may check out the text files with CRLF.
function checksums() {
  let icon = readdirSync(join(build, 'AppIcon.icon'), {recursive: true})
    .map((file) => `AppIcon.icon/${file.replace(/\\/g, '/')}`)
    .filter((file) => /\.(json|svg|png)$/.test(file))
    .sort()

  return [...icon, 'icon.icns', 'Assets.car']
    .map((file) => {
      let data = readFileSync(join(build, file))
      if (/\.(json|svg)$/.test(file)) {
        data = data.toString().replace(/\r\n/g, '\n')
      }

      return `${createHash('sha256').update(data).digest('hex')}  ${file}\n`
    })
    .join('')
}

let xcrun = (...args) => execFileSync('xcrun', args, {stdio: 'inherit'})

function actool(input, out) {
  mkdirSync(out)
  xcrun(
    'actool',
    input,
    ...['--compile', out],
    ...['--app-icon', 'AppIcon'],
    ...['--platform', 'macosx'],
    ...['--minimum-deployment-target', '26.0'],
    ...['--output-partial-info-plist', join(out, 'partial.plist')],
    ...['--output-format', 'human-readable-text'],
    ...['--errors', '--warnings'],
  )

  return join(out, 'Assets.car')
}

function createLegacyCatalog(tmp) {
  let catalog = join(tmp, 'Legacy.xcassets')
  let iconset = join(tmp, 'icon.iconset')
  let appiconset = join(catalog, 'AppIcon.appiconset')
  let info = {author: 'xcode', version: 1}

  mkdirSync(appiconset, {recursive: true})
  xcrun('iconutil', '-c', 'iconset', join(build, 'icon.icns'), '-o', iconset)

  for (let {size, scale, filename} of iconSizes) {
    let target = join(appiconset, filename)

    if (existsSync(join(iconset, filename))) {
      copyFileSync(join(iconset, filename), target)
    } else {
      let source = join(iconset, 'icon_512x512@2x.png')
      let pixels = `${size * scale}`
      execFileSync('sips', ['-z', pixels, pixels, source, '--out', target])
    }
  }

  let images = iconSizes.map(({size, scale, filename}) => ({
    idiom: 'mac',
    size: `${size}x${size}`,
    scale: `${scale}x`,
    filename,
  }))

  writeFileSync(join(catalog, 'Contents.json'), JSON.stringify({info}))
  writeFileSync(
    join(appiconset, 'Contents.json'),
    JSON.stringify({images, info}),
  )

  return catalog
}

function compile() {
  let tmp = mkdtempSync(join(tmpdir(), 'sabaki-icon-'))

  try {
    let car = actool(join(build, 'AppIcon.icon'), join(tmp, 'icon'))
    let legacyCar = actool(createLegacyCatalog(tmp), join(tmp, 'legacy'))
    let swap = join(tmp, 'swapIconBitmaps')

    xcrun(
      ...['--sdk', 'macosx', 'clang', '-fobjc-arc', '-framework', 'Foundation'],
      ...[join(__dirname, 'swapIconBitmaps.m'), '-o', swap],
    )
    execFileSync(swap, [car, legacyCar], {stdio: 'inherit'})
    xcrun('assetutil', '--update-bitmap', car)
    xcrun('assetutil', '--validate-file', car)

    copyFileSync(car, join(build, 'Assets.car'))
    writeFileSync(checksumFile, checksums())
  } finally {
    rmSync(tmp, {recursive: true, force: true})
  }
}

module.exports = {checksums, checksumFile, iconSizes}

if (require.main === module) compile()
