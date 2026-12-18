"use strict";

// Reuse a plan across frames. Inverse includes 1/N; forward is unscaled.
function makeFFT(size) {
  const reversed = new Uint32Array(size), cos = new Float64Array(size / 2), sin = new Float64Array(size / 2);
  for (let i = 1; i < size; i++) reversed[i] = (reversed[i >> 1] >> 1) | ((i & 1) * (size >> 1));
  for (let k = 0; k < size / 2; k++) {
    cos[k] = Math.cos(2 * Math.PI * k / size);
    sin[k] = Math.sin(2 * Math.PI * k / size);
  }
  return function transform(real, imag, inverse = false) {
    for (let i = 0; i < size; i++) {
      const j = reversed[i];
      if (i < j) {
        const r = real[i], h = imag[i];
        real[i] = real[j]; imag[i] = imag[j]; real[j] = r; imag[j] = h;
      }
    }
    for (let width = 2; width <= size; width *= 2) {
      const half = width / 2, step = size / width;
      for (let base = 0; base < size; base += width) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const a = base + j, b = a + half, c = cos[k], s = inverse ? sin[k] : -sin[k];
          const r = c * real[b] - s * imag[b], h = c * imag[b] + s * real[b];
          real[b] = real[a] - r; imag[b] = imag[a] - h; real[a] += r; imag[a] += h;
        }
      }
    }
    if (inverse) for (let i = 0; i < size; i++) { real[i] /= size; imag[i] /= size; }
  };
}

module.exports = {makeFFT};
