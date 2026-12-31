import assert from 'assert/strict'
import {existsSync, readFileSync, readdirSync, statSync} from 'fs'
import {builtinModules, createRequire} from 'module'
import {fileURLToPath} from 'url'
import {basename, dirname, join, relative, sep} from 'path'
import {Minimatch} from 'minimatch'
import {checksumFile, checksums, iconSizes} from '../ci/compileMacIcon.js'

// The packaged app is not the repo: electron-builder copies only what
// package.json's build.files allows into app.asar. The main process
// (package.json's main and everything it requires, including preload.js) runs
// unbundled from there, and the renderer loads bundle.js plus whatever
// index.html, its stylesheets and asset paths in renderer code point at.
//
// These tests derive that set from the code and check each file is packaged,
// so build.files only changes when something new has to ship, and forgetting
// to change it fails here instead of in a release. Source-based e2e runs can't
// catch this because they never load the asar. History: #1058 (main.js
// required src/modules/utils, which is renderer code compiled into bundle.js
// and not packaged, so the packaged v0.60.1 crashed on launch), and the old
// `**/*` denylist, which shipped e2e specs, scripts and configs and swept up
// untracked local files.

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const rel = (file) => relative(root, file).split(sep).join('/')

// Mirrors app-builder-lib (fileMatcher.js, util/filter.js): patterns apply in
// order and the last one that matches wins; a pattern with no dot and no glob
// also covers everything below it; `!**/node_modules/**` goes in before the
// first node_modules include; the build resources and output directories are
// excluded. Inside a package, its dependency copier (util/NodeModuleCopyHelper)
// skips nested node_modules, which ship only as production dependencies and so
// not at all with "!node_modules". Its other exclusions (a package's docs,
// tests and examples) and the default ones (lockfiles, VCS files, ...) never
// cover files the app loads, so they're left out.
function createPackagedFilter(build) {
  let patterns = [...build.files]
  let custom = [
    `!${build.directories?.buildResources ?? 'build'}{,/**/*}`,
    `!${build.directories?.output ?? 'dist'}{,/**/*}`,
  ]
  let modulesInclude = patterns.findIndex(
    (p) =>
      !p.startsWith('!') &&
      (p.includes('/node_modules') || p.includes('node_modules/')),
  )

  if (modulesInclude !== -1) {
    patterns.splice(modulesInclude, 0, '!**/node_modules/**')
  } else {
    custom.push('!**/node_modules/**')
  }

  let lastAll = patterns.findLastIndex((p) => p.startsWith('**/'))
  patterns.splice(lastAll + 1, 0, ...custom)
  if (!patterns.includes('package.json')) patterns.push('package.json')

  let matchers = patterns.flatMap((p) => {
    let m = new Minimatch(p, {dot: true})
    return !p.includes('.') && !m.hasMagic()
      ? [m, new Minimatch(`${p}/**/*`, {dot: true})]
      : [m]
  })

  return (file) => {
    if (/(^|\/)node_modules\/.+\/node_modules\//.test(file)) return false

    let match = false

    for (let m of matchers) {
      if (match !== m.negate) continue
      match = m.match(file)
    }

    return match
  }
}

const isPackaged = createPackagedFilter(pkg.build)
const builtins = new Set(builtinModules)

// Follows require() and nativeRequire() calls with literal specifiers, and
// files opened as resolve/join(__dirname, '...'). A require written as
// `isRenderer ? require(...)` sits in a file shared with the renderer and only
// runs there, where it comes from bundle.js.
function walkRequires(entries) {
  let seen = new Set()

  let visit = (file) => {
    if (seen.has(file)) return
    seen.add(file)
    if (!/\.c?js$/.test(file) || !existsSync(file)) return

    let source = readFileSync(file, 'utf8')
    let req = createRequire(file)

    for (let m of source.matchAll(
      /\b(?:require|nativeRequire)\(\s*['"]([^'"]+)['"]\s*\)/g,
    )) {
      let spec = m[1]
      if (spec === 'electron' || builtins.has(spec.replace(/^node:/, '')))
        continue
      if (/isRenderer\s*\?\s*$/.test(source.slice(0, m.index))) continue

      visit(req.resolve(spec))
    }

    for (let m of source.matchAll(
      /\b(?:resolve|join)\(\s*__dirname\s*,\s*['"]([^'"]+)['"]\s*\)/g,
    )) {
      visit(join(dirname(file), m[1]))
    }
  }

  for (let entry of entries) visit(entry)
  return [...seen]
}

// index.html's scripts and stylesheets, plus everything those stylesheets pull
// in through url() and @import, recursively.
function documentFiles() {
  let seen = new Set()

  let visit = (file) => {
    if (seen.has(file)) return
    seen.add(file)
    if (!file.endsWith('.css') || !existsSync(file)) return

    let source = readFileSync(file, 'utf8')
    let refs = [
      ...source.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g),
      ...source.matchAll(/@import\s+(['"])([^'"]+)\1/g),
    ].map((m) => m[2])

    for (let ref of refs) {
      if (/^(data|https?):|^#/.test(ref)) continue
      visit(join(dirname(file), ref.replace(/[?#].*$/, '')))
    }
  }

  let html = readFileSync(join(root, 'index.html'), 'utf8')

  for (let m of html.matchAll(/\b(?:src|href)="([^"]+)"/g)) {
    if (/^(data|https?):|^#/.test(m[1])) continue
    visit(join(root, m[1]))
  }

  return [...seen]
}

function jsFilesUnder(dir) {
  return readdirSync(dir, {withFileTypes: true}).flatMap((entry) => {
    let path = join(dir, entry.name)
    if (entry.isDirectory()) return jsFilesUnder(path)
    return entry.name.endsWith('.js') ? [path] : []
  })
}

// Asset paths in renderer code are relative to index.html, the app root:
// './img/ui/black.svg', `./data/${i}.mp3`. Only paths whose first segment
// exists at the root count, which leaves out relative imports. A template
// literal stands for every file in its directory that fits its static prefix
// and suffix, and must match at least one.
function rendererAssetFiles() {
  let topLevel = new Set(readdirSync(root).filter((name) => name !== 'src'))
  let files = []
  let unmatched = []

  for (let file of ['components', 'modules'].flatMap((dir) =>
    jsFilesUnder(join(root, 'src', dir)),
  )) {
    let source = readFileSync(file, 'utf8')
    let literals = [
      ...source.matchAll(/(['"])\.\/([^'"\n]+)\1/g),
      ...source.matchAll(/`\.\/([^`]+)`/g),
    ]

    for (let m of literals) {
      let path = m[2] ?? m[1]
      if (!topLevel.has(path.split('/')[0])) continue
      if (/(?:from|import|require)\s*\(?\s*$/.test(source.slice(0, m.index)))
        continue

      if (!path.includes('${')) {
        files.push(join(root, path))
        continue
      }

      let prefix = path.slice(0, path.indexOf('${'))
      let suffix = path.slice(path.lastIndexOf('}') + 1)
      let dir = join(root, dirname(prefix + 'x'))
      let start = basename(prefix + 'x').slice(0, -1)
      let matches = existsSync(dir)
        ? readdirSync(dir)
            .filter((name) => name.startsWith(start) && name.endsWith(suffix))
            .map((name) => join(dir, name))
            .filter((p) => statSync(p).isFile())
        : []

      if (matches.length === 0) unmatched.push(`${rel(file)}: ./${path}`)
      files.push(...matches)
    }
  }

  return {files, unmatched}
}

function notPackaged(files) {
  return files.filter((file) => !isPackaged(rel(file))).map(rel)
}

describe('packaged app contents (build.files)', () => {
  it('lists "!node_modules" before the node_modules includes', () => {
    let files = pkg.build.files
    let exclude = files.indexOf('!node_modules')
    let firstInclude = files.findIndex((p) => p.startsWith('node_modules/'))

    // electron-builder copies every production dependency into the asar
    // unless node_modules is excluded explicitly; its own
    // `!**/node_modules/**` only applies to the pattern list. Measured on
    // 0.60.3: 3800 asar entries instead of 929.
    assert.ok(
      exclude !== -1 && (firstInclude === -1 || exclude < firstInclude),
      'build.files must list "!node_modules" before any node_modules/ include, or every production dependency gets packaged.',
    )
  })

  it('packages every file the main process and preload load', () => {
    let files = walkRequires([join(root, pkg.main)])
    let names = files.map(rel)

    assert.ok(names.includes('src/preload.js'), 'walk missed preload.js')
    assert.ok(names.includes('index.html'), 'walk missed index.html')
    assert.ok(
      names.some((name) => name.startsWith('node_modules/dolm/')),
      'walk missed npm packages',
    )

    assert.deepStrictEqual(
      notPackaged(files),
      [],
      'The main process loads these from the asar, but build.files does not package them. Main-process code runs unbundled: keep it at the src root (src/*.js), and add npm packages it requires to build.files. src/modules and src/components are renderer code, compiled into bundle.js and not packaged (move shared logic to the src root, like src/argv.js).',
    )
  })

  it('packages the npm packages the renderer bundle requires at runtime', () => {
    let config = createRequire(import.meta.url)(
      join(root, 'webpack.config.js'),
    )({}, {mode: 'production'})
    let externals = Object.values(config.externals)
      .map((value) => value.match(/^require\(["']([^"']+)["']\)$/)?.[1])
      .filter(Boolean)
    let req = createRequire(join(root, 'package.json'))

    assert.ok(externals.length > 0, 'no require() externals found')

    assert.deepStrictEqual(
      notPackaged(walkRequires(externals.map((name) => req.resolve(name)))),
      [],
      'webpack leaves these out of bundle.js (externals) and the renderer requires them at runtime, but build.files does not package them.',
    )
  })

  it('packages index.html and everything its stylesheets reference', () => {
    let files = documentFiles()

    assert.ok(files.map(rel).includes('bundle.js'), 'walk missed bundle.js')
    assert.ok(
      files.some((file) =>
        rel(file).startsWith('node_modules/@sabaki/shudan/'),
      ),
      'walk missed stylesheet references',
    )

    assert.deepStrictEqual(
      notPackaged(files),
      [],
      'index.html or a stylesheet references these, but build.files does not package them.',
    )
  })

  it('packages the asset paths used in renderer code', () => {
    let {files, unmatched} = rendererAssetFiles()

    assert.deepStrictEqual(
      unmatched,
      [],
      'These asset path templates match no files.',
    )
    assert.ok(files.length > 0, 'no asset paths found')

    assert.deepStrictEqual(
      [
        ...files.filter((file) => !existsSync(file)).map(rel),
        ...notPackaged(files),
      ],
      [],
      'Renderer code loads these relative to index.html, but they are missing or build.files does not package them.',
    )
  })

  it('leaves out tests, tooling, docs and renderer sources', () => {
    let shipped = [
      'e2e/smoke.spec.js',
      'test/packagingTests.js',
      'scripts/engine-transcripts/capture.mjs',
      'webpack.config.js',
      'playwright.config.js',
      'README.md',
      'screenshot.png',
      'NOTES.md',
      '.claude/settings.local.json',
      'src/modules/sabaki.js',
      'src/components/App.js',
      'node_modules/preact/dist/preact.mjs',
      'node_modules/dolm/node_modules/yargs/index.cjs',
    ].filter((file) => isPackaged(file))

    assert.deepStrictEqual(shipped, [])
  })
})

// macOS 26 and later take the layered icon from Assets.car, looked up by
// CFBundleIconName. electron-builder only copies that file, so nothing in a
// build notices when it no longer belongs to build/AppIcon.icon.
describe('macOS app icon', () => {
  let build = join(root, 'build')
  let {mac} = pkg.build
  let iconName = mac.extendInfo?.CFBundleIconName

  it('ships Assets.car with the icon CFBundleIconName asks for', () => {
    assert.ok(iconName, 'build.mac.extendInfo sets no CFBundleIconName')
    assert.ok(existsSync(join(build, `${iconName}.icon`, 'icon.json')))
    assert.deepEqual(
      mac.extraResources.filter(({to}) => to === 'Assets.car'),
      [{from: 'build/Assets.car', to: 'Assets.car'}],
    )
    assert.ok(
      readFileSync(join(build, 'Assets.car')).includes(`${iconName}.iconstack`),
      `Assets.car holds no layered icon named ${iconName}`,
    )

    // An .icon file here would make every macOS build need Xcode 26.
    assert.ok(!mac.icon?.endsWith('.icon'))
  })

  it('has an Assets.car compiled from the current .icon', () => {
    assert.equal(
      readFileSync(checksumFile, 'utf8').replace(/\r\n/g, '\n'),
      checksums(),
      'build/AppIcon.icon, build/icon.icns or build/Assets.car changed on its own. Run `npm run icon:macos` on a Mac with Xcode 26 or newer and commit the result.',
    )
  })

  // macOS 15 and older show the bitmaps in Assets.car. The ones actool renders
  // from the .icon are named like AppIcon16x16_NSAppearanceNameSystem_<id>.png.
  it('holds only bitmaps from icon.icns for older macOS versions', () => {
    let car = readFileSync(join(build, 'Assets.car'), 'latin1')
    let bitmaps = new Set(car.match(/[\w@-]+\.png/g))

    assert.deepEqual(
      [...bitmaps].sort(),
      iconSizes.map(({filename}) => filename).sort(),
    )
  })

  it('uses every layer image of the .icon', () => {
    let icon = join(build, `${iconName}.icon`)
    let {groups} = JSON.parse(readFileSync(join(icon, 'icon.json'), 'utf8'))
    let images = groups.flatMap(({layers}) =>
      layers.map((layer) => layer['image-name']),
    )

    assert.deepEqual(images.sort(), readdirSync(join(icon, 'Assets')).sort())
  })
})
