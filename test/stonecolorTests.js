import assert from 'assert/strict'

import {
  getCenterColor,
  getForeground,
  getLuminance,
} from '../src/modules/stonecolor.js'

const size = 40
const transparent = [0, 0, 0, 0]

// Draws an image from a function that gets the distance from the center, where
// 1 is the edge of the image, and the position from -1 to 1.
function draw(getPixel) {
  let data = new Uint8ClampedArray(size * size * 4)

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let [dx, dy] = [x, y].map((c) => ((c + 0.5) / size) * 2 - 1)
      data.set(getPixel(Math.hypot(dx, dy), dx, dy), (y * size + x) * 4)
    }
  }

  return {data, width: size, height: size}
}

function getStoneForeground(getPixel) {
  return getForeground(getCenterColor(draw(getPixel)))
}

describe('stonecolor', () => {
  describe('getForeground', () => {
    it('contrasts with plain stones', () => {
      assert.strictEqual(getForeground([255, 255, 255]), 'black')
      assert.strictEqual(getForeground([0, 0, 0]), 'white')
    })

    it('goes by perceived brightness, not by the strongest channel', () => {
      assert.strictEqual(getForeground([0, 0, 255]), 'white')
      assert.strictEqual(getForeground([200, 0, 0]), 'white')
      assert.strictEqual(getForeground([255, 255, 0]), 'black')
    })

    // The center of the red stones in the Starfield theme: black has a
    // contrast ratio of 6.3 on it, white of 3.4.
    it('picks the color with the higher contrast on a saturated stone', () => {
      assert.strictEqual(getForeground([255, 75, 0]), 'black')
    })
  })

  describe('getLuminance', () => {
    it('ranges from 0 to 1', () => {
      assert.strictEqual(getLuminance([0, 0, 0]), 0)
      assert.ok(Math.abs(getLuminance([255, 255, 255]) - 1) < 1e-9)
    })
  })

  describe('getCenterColor', () => {
    it('reads a white stone with a thick dark edge as light', () => {
      assert.strictEqual(
        getStoneForeground((r) =>
          r > 1
            ? transparent
            : r > 0.65
              ? [20, 20, 20, 255]
              : [250, 250, 250, 255],
        ),
        'black',
      )
    })

    it('reads a black stone with a highlight as dark', () => {
      assert.strictEqual(
        getStoneForeground((r, x, y) =>
          r > 1
            ? transparent
            : Math.hypot(x + 0.3, y + 0.3) < 0.25
              ? [255, 255, 255, 255]
              : [15, 15, 15, 255],
        ),
        'white',
      )
    })

    it('ignores transparent pixels and shadows', () => {
      let color = getCenterColor(
        draw((_, x) => (x < 0 ? [0, 0, 0, 100] : [240, 230, 220, 255])),
      )

      assert.deepStrictEqual(color, [240, 230, 220])
    })

    it('returns null if the center is empty', () => {
      assert.strictEqual(getCenterColor(draw(() => transparent)), null)
    })
  })
})
