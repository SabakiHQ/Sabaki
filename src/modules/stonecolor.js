// Pixels that are more transparent than this belong to the padding, the
// antialiased edge or the drop shadow of a stone image, not to the stone.
const minAlpha = 128

// Share of the image size that the sampled circle around the center covers.
// It's roughly the area a move number or label is drawn on.
const sampleDiameter = 0.6

// Relative luminance from 0 to 1, as WCAG defines it
export function getLuminance(color) {
  let [r, g, b] = color.map((x) => {
    x /= 255
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
  })

  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

// Whichever of white and black has the higher contrast ratio with the color
export function getForeground(color) {
  let luminance = getLuminance(color) + 0.05

  return 1.05 / luminance > luminance / 0.05 ? 'white' : 'black'
}

// Average color of the opaque pixels around the center of an image, given as
// RGBA data like in `ImageData`. Returns `null` if there aren't any.
export function getCenterColor({data, width, height}) {
  let radius = sampleDiameter / 2
  let sum = [0, 0, 0]
  let count = 0

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let dx = (x + 0.5) / width - 0.5
      let dy = (y + 0.5) / height - 0.5
      let i = (y * width + x) * 4

      if (Math.hypot(dx, dy) > radius || data[i + 3] < minAlpha) continue

      for (let j = 0; j < 3; j++) sum[j] += data[i + j]
      count++
    }
  }

  return count === 0 ? null : sum.map((x) => x / count)
}
