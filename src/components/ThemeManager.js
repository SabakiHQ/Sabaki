import {join} from 'path'
import {h, Component} from 'preact'
import sabaki from '../modules/sabaki.js'
import {getCenterColor, getForeground} from '../modules/stonecolor.js'
import ColorThief from '@mariotacke/color-thief'

const setting = {
  get: (key) => window.sabaki.setting.get(key),
  getThemes: () => window.sabaki.setting.getThemes(),
  get stylesPath() {
    return window.sabaki.setting.stylesPath
  },
  onDidChange: (callback) => window.sabaki.setting.onDidChange(callback),
}
const colorThief = new ColorThief()

async function loadImage(path) {
  let img = new Image()
  img.src = path
  await new Promise((resolve) => img.addEventListener('load', resolve))

  return img
}

async function getColorFromPath(path) {
  try {
    return colorThief.getColor(await loadImage(path))
  } catch (err) {}
}

// The dominant color can come from the edge or the shadow of a stone, but labels
// sit on its center, so that's what their color has to contrast with.
async function getForegroundFromPath(path) {
  try {
    let img = await loadImage(path)
    let size = 64
    let canvas = document.createElement('canvas')
    canvas.width = canvas.height = size

    let ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0, size, size)

    let color =
      getCenterColor(ctx.getImageData(0, 0, size, size)) ??
      colorThief.getColor(img)

    return getForeground(color)
  } catch (err) {}
}

export default class ThemeManager extends Component {
  constructor() {
    super()

    this.updateSettingState()

    setting.onDidChange(({key}) => this.updateSettingState(key))
  }

  shouldComponentUpdate(_, state) {
    return (
      state.currentThemeId !== this.state.currentThemeId ||
      state.blackStonePath !== this.state.blackStonePath ||
      state.whiteStonePath !== this.state.whiteStonePath ||
      state.boardPath !== this.state.boardPath ||
      state.backgroundPath !== this.state.backgroundPath ||
      state.boardBackground !== this.state.boardBackground ||
      state.blackStoneBackground !== this.state.blackStoneBackground ||
      state.blackStoneForeground !== this.state.blackStoneForeground ||
      state.whiteStoneBackground !== this.state.whiteStoneBackground ||
      state.whiteStoneForeground !== this.state.whiteStoneForeground
    )
  }

  updateSettingState(key) {
    let data = {
      'theme.current': 'currentThemeId',
      'theme.custom_blackstones': 'blackStonePath',
      'theme.custom_whitestones': 'whiteStonePath',
      'theme.custom_board': 'boardPath',
      'theme.custom_background': 'backgroundPath',
    }

    if (key == null) {
      for (let k in data) this.updateSettingState(k)
      return
    }

    if (key in data) {
      this.setState({[data[key]]: setting.get(key)})
    }
  }

  componentDidMount() {
    this.componentDidUpdate(null, {})
  }

  componentDidUpdate(_, prevState) {
    let {currentThemeId, blackStonePath, whiteStonePath, boardPath} = this.state

    if (prevState.currentThemeId !== currentThemeId) {
      setTimeout(() => window.dispatchEvent(new Event('resize')), 0)
    }

    if (boardPath != null && prevState.boardPath !== boardPath) {
      getColorFromPath(boardPath).then((color) =>
        this.setState({
          boardBackground: color ? `rgb(${color.join(',')})` : undefined,
        }),
      )
    }

    if (blackStonePath != null && prevState.blackStonePath !== blackStonePath) {
      Promise.all([
        getColorFromPath(blackStonePath),
        getForegroundFromPath(blackStonePath),
      ]).then(([color, foreground]) =>
        this.setState({
          blackStoneBackground: color ? `rgb(${color.join(',')})` : undefined,
          blackStoneForeground: foreground,
        }),
      )
    }

    if (whiteStonePath != null && prevState.whiteStonePath !== whiteStonePath) {
      Promise.all([
        getColorFromPath(whiteStonePath),
        getForegroundFromPath(whiteStonePath),
      ]).then(([color, foreground]) =>
        this.setState({
          whiteStoneBackground: color ? `rgb(${color.join(',')})` : undefined,
          whiteStoneForeground: foreground,
        }),
      )
    }
  }

  render(
    _,
    {
      currentThemeId,
      blackStonePath,
      whiteStonePath,
      boardPath,
      backgroundPath,
      boardBackground = '#EBB55B',
      blackStoneBackground = 'black',
      blackStoneForeground = 'white',
      whiteStoneBackground = 'white',
      whiteStoneForeground = 'black',
    },
  ) {
    let currentTheme = setting.getThemes()[currentThemeId]

    return h(
      'section',
      {},
      // Theme stylesheet

      currentTheme != null &&
        h('link', {
          rel: 'stylesheet',
          type: 'text/css',
          href: join(currentTheme.path, currentTheme.main || 'styles.css'),
        }),

      // Custom images

      h(
        'style',
        {},
        blackStonePath != null &&
          `.shudan-stone-image.shudan-sign_1 {
                    background-image: url('${blackStonePath.replace(
                      /\\/g,
                      '/',
                    )}');
                } .shudan-goban {
                    --shudan-black-background-color: ${blackStoneBackground};
                    --shudan-black-foreground-color: ${blackStoneForeground};
                }`,

        whiteStonePath != null &&
          `.shudan-stone-image.shudan-sign_-1 {
                    background-image: url('${whiteStonePath.replace(
                      /\\/g,
                      '/',
                    )}');
                } .shudan-goban {
                    --shudan-white-background-color: ${whiteStoneBackground};
                    --shudan-white-foreground-color: ${whiteStoneForeground};
                }`,

        boardPath != null &&
          `.shudan-goban-image {
                    background-image: url('${boardPath.replace(/\\/g, '/')}');
                } .shudan-goban {
                    --shudan-board-background-color: ${boardBackground};
                    --shudan-board-border-color: rgba(33, 24, 9, .2);
                    --shudan-board-foreground-color: rgba(33, 24, 9, 1);
                }`,

        backgroundPath != null &&
          // Match theme selectors such as `#main main` so the user-selected
          // background wins by source order instead of losing on specificity.
          `#main main {
                    background-image: url('${backgroundPath.replace(
                      /\\/g,
                      '/',
                    )}');
                }`,
      ),

      // Userstyles

      h('link', {
        rel: 'stylesheet',
        type: 'text/css',
        href: setting.stylesPath,
      }),
    )
  }
}
