// Pixels that are more transparent than this belong to the padding, the
// antialiased edge or the drop shadow of a stone image, not to the stone.
const minAlpha = 128

// Share of the image size that the sampled circle around the center covers.
// It's roughly the area a move number or label is drawn on.
const sampleDiameter = 0.6

// Perceived brightness from 0 to 255 (Rec. 709 luma coefficients)
export function getLuminance([r, g, b]) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function getForeground(color) {
  return getLuminance(color) < 255 / 2 ? 'white' : 'black'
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
