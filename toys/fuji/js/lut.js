/**
 * Procedural 33x33x33 3D LUT generator for Fujifilm X-T3 (X-Processor 4) & X-T5 (X-Processor 5)
 * 14 base film simulations (20 total modes with Acros/Monochrome digital color filter variants).
 */

export const LUT_SIZE = 33;

export const FILM_SIMULATIONS = [
  { id: 'provia', label: 'Provia', subtitle: 'Standard', isBW: false },
  { id: 'velvia', label: 'Velvia', subtitle: 'Vivid', isBW: false },
  { id: 'astia', label: 'Astia', subtitle: 'Soft', isBW: false },
  { id: 'classic_chrome', label: 'Classic Chrome', subtitle: 'Documentary', isBW: false },
  { id: 'reala_ace', label: 'REALA ACE', subtitle: 'True Color', isBW: false },
  { id: 'pro_neg_hi', label: 'PRO Neg. Hi', subtitle: 'Portrait High', isBW: false },
  { id: 'pro_neg_std', label: 'PRO Neg. Std', subtitle: 'Portrait Soft', isBW: false },
  { id: 'classic_neg', label: 'Classic Neg.', subtitle: 'Street Negative', isBW: false },
  { id: 'nostalgic_neg', label: 'Nostalgic Neg.', subtitle: 'Amber Print', isBW: false },
  { id: 'eterna', label: 'Eterna', subtitle: 'Cinema', isBW: false },
  { id: 'eterna_bleach', label: 'Eterna Bleach Bypass', subtitle: 'High Contrast', isBW: false },
  { id: 'acros', label: 'Acros', subtitle: 'Rich Monochrome', isBW: true },
  { id: 'monochrome', label: 'Monochrome', subtitle: 'Standard B&W', isBW: true },
  { id: 'sepia', label: 'Sepia', subtitle: 'Warm Archive', isBW: false },
];

export const BW_FILTERS = [
  { id: 'std', label: 'Std', weights: [0.299, 0.587, 0.114] },
  { id: 'ye', label: 'Ye', weights: [0.40, 0.54, 0.06] },
  { id: 'r', label: 'R', weights: [0.68, 0.28, 0.04] },
  { id: 'g', label: 'G', weights: [0.18, 0.72, 0.10] },
];

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function mix(a, b, t) {
  return a + (b - a) * t;
}

function wrapHue(h) {
  return ((h % 1) + 1) % 1;
}

function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c) {
  const v = c < 0 ? 0 : c;
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

function rgbToHsl(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) * 0.5;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  return [h, s, l];
}

function hue2rgb(p, q, t) {
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function hslToRgb(h, s, l) {
  if (s === 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    hue2rgb(p, q, h + 1 / 3),
    hue2rgb(p, q, h),
    hue2rgb(p, q, h - 1 / 3),
  ];
}

/**
 * Filmic S-curve with controllable toe, shoulder, and midtone contrast.
 */
function filmCurve(x, shadowLift, contrast, shoulderSoft) {
  let v = x;
  // Lift or deepen toe
  v = v + shadowLift * (1 - v) * (1 - v) * (1 - v);
  // S-curve around 0.5
  const s = v * v * (3 - 2 * v);
  v = mix(v, s, contrast);
  // Monotonic cubic Hermite highlight shoulder pinned at f(0.55)=0.55 and f(1.0)=1.0,
  // preserving C1 continuity at 0.55 while flattening slope near white.
  if (shoulderSoft > 0 && v > 0.55) {
    const u = clamp01((v - 0.55) / 0.45);
    const k = Math.min(0.95, shoulderSoft * 1.4);
    v = 0.55 + 0.45 * (u + k * u * u * (1 - u));
  }
  return clamp01(v);
}

function applySimulation(r, g, b, simId, bwFilterId) {
  let [h, s, l] = rgbToHsl(r, g, b);

  if (simId === 'provia') {
    // Faithful, balanced contrast, clean greens and blues
    s = clamp01(s * 1.06);
    const blueMask = smoothstep(0.45, 0.65, h) * (1 - smoothstep(0.65, 0.80, h));
    l = mix(l, l * 0.97, blueMask * s);
    [r, g, b] = hslToRgb(h, s, l);
    r = filmCurve(r, 0.0, 0.14, 0.15);
    g = filmCurve(g, 0.0, 0.14, 0.15);
    b = filmCurve(b, 0.0, 0.14, 0.15);
    return [r, g, b];
  }

  if (simId === 'velvia') {
    // Vivid saturation, deep shadows, lush greens, deep blues leaning slightly magenta-violet
    s = clamp01(Math.pow(s, 0.86) * 1.28);
    const greenMask = smoothstep(0.20, 0.34, h) * (1 - smoothstep(0.40, 0.50, h));
    const blueMask = smoothstep(0.54, 0.66, h) * (1 - smoothstep(0.74, 0.84, h));
    // Push deep blues slightly toward magenta-violet (+h); keep greens lush away from cyan (-h)
    h = wrapHue(h - greenMask * 0.008 + blueMask * 0.018);
    l = mix(l, l * 0.92, (blueMask + greenMask * 0.45) * s);
    [r, g, b] = hslToRgb(h, s, l);
    r = filmCurve(r, -0.02, 0.30, 0.10);
    g = filmCurve(g, -0.02, 0.30, 0.10);
    b = filmCurve(b, -0.015, 0.30, 0.10);
    return [r, g, b];
  }

  if (simId === 'astia') {
    // Soft midtone contrast, luminous skin tones, gentle highlight rolloff
    const skinMask = (1 - smoothstep(0.08, 0.16, h)) + smoothstep(0.92, 1.0, h);
    s = clamp01(s * mix(1.08, 0.96, clamp01(skinMask)));
    l = mix(l, Math.min(1, l * 1.03), clamp01(skinMask) * 0.5);
    [r, g, b] = hslToRgb(h, s, l);
    r = filmCurve(r, 0.015, 0.08, 0.25);
    g = filmCurve(g, 0.015, 0.08, 0.25);
    b = filmCurve(b, 0.02, 0.08, 0.25);
    return [r, g, b];
  }

  if (simId === 'classic_chrome') {
    // Documentary: desaturated greens/blues, cyan-shifted sky, warm muted reds, hard midtone contrast
    const cyanBlueMask = smoothstep(0.46, 0.62, h) * (1 - smoothstep(0.68, 0.80, h));
    const greenMask = smoothstep(0.18, 0.32, h) * (1 - smoothstep(0.42, 0.50, h));
    const redAmberMask = (1 - smoothstep(0.08, 0.15, h)) + smoothstep(0.92, 1.0, h);

    h = (h - cyanBlueMask * 0.032 + clamp01(redAmberMask) * 0.012) % 1;
    if (h < 0) h += 1;
    s = clamp01(s * mix(0.76, 0.64, greenMask));
    l = mix(l, l * 0.94, cyanBlueMask * s);

    [r, g, b] = hslToRgb(h, s, l);
    // Subtle split-tone: cool shadows, slightly warm highlights
    r = filmCurve(r, -0.01, 0.28, 0.22);
    g = filmCurve(g, 0.0, 0.27, 0.22);
    b = filmCurve(b, 0.012, 0.26, 0.24);
    return [r, g, b];
  }

  if (simId === 'pro_neg_hi') {
    // Studio portrait with crisp contrast and controlled saturation
    s = clamp01(s * 0.94);
    [r, g, b] = hslToRgb(h, s, l);
    r = filmCurve(r, 0.005, 0.22, 0.18);
    g = filmCurve(g, 0.005, 0.22, 0.18);
    b = filmCurve(b, 0.008, 0.21, 0.18);
    return [r, g, b];
  }

  if (simId === 'pro_neg_std') {
    // Flattest portrait curve, soft contrast, delicate skin gradations
    s = clamp01(s * 0.88);
    [r, g, b] = hslToRgb(h, s, l);
    r = filmCurve(r, 0.025, 0.02, 0.28);
    g = filmCurve(g, 0.025, 0.02, 0.28);
    b = filmCurve(b, 0.028, 0.02, 0.28);
    return [r, g, b];
  }

  if (simId === 'eterna') {
    // Cinema log-inspired: lifted shadows, smooth highlight rolloff, muted cool-neutral palette
    s = clamp01(s * 0.70);
    [r, g, b] = hslToRgb(h, s, l);
    r = filmCurve(r, 0.055, -0.05, 0.42);
    g = filmCurve(g, 0.060, -0.05, 0.42);
    b = filmCurve(b, 0.068, -0.05, 0.40);
    return [r, g, b];
  }

  if (simId === 'reala_ace') {
    // Restrained, faithful color (lower saturation than Provia) with harder shadow contrast
    s = clamp01(s * 0.91);
    const blueMask = smoothstep(0.50, 0.66, h) * (1 - smoothstep(0.68, 0.80, h));
    l = mix(l, l * 0.96, blueMask * s);
    [r, g, b] = hslToRgb(h, s, l);
    r = filmCurve(r, -0.028, 0.30, 0.22);
    g = filmCurve(g, -0.028, 0.30, 0.22);
    b = filmCurve(b, -0.024, 0.30, 0.22);
    return [r, g, b];
  }

  if (simId === 'classic_neg') {
    // Hard-contrast negative with luminance-dependent hue twisting:
    // reds lean warm-orange in highlights and crimson in shadows; dark greens turn cool teal.
    const greenMask = smoothstep(0.20, 0.34, h) * (1 - smoothstep(0.42, 0.52, h));
    const redMask = clamp01((1 - smoothstep(0.08, 0.16, h)) + smoothstep(0.92, 1.0, h));
    const blueMask = smoothstep(0.48, 0.62, h) * (1 - smoothstep(0.70, 0.82, h));

    const hiL = smoothstep(0.45, 0.85, l);
    const loL = 1 - smoothstep(0.15, 0.55, l);

    const redShift = redMask * (0.028 * hiL - 0.024 * loL);
    const greenShift = greenMask * mix(0.010, 0.055, loL);
    const blueShift = -blueMask * 0.024;

    h = wrapHue(h + redShift + greenShift + blueShift);
    s = clamp01(s * mix(0.88, 0.56, greenMask) * mix(1.0, 0.92, redMask * loL));
    l = mix(l, l * 0.93, (redMask * loL * 0.6 + blueMask * 0.7) * s);
    [r, g, b] = hslToRgb(h, s, l);

    // Hard-contrast curve with crisp neutral shadows (no lifted blue toe)
    r = filmCurve(r, -0.024, 0.36, 0.16);
    g = filmCurve(g, -0.022, 0.35, 0.17);
    b = filmCurve(b, -0.020, 0.34, 0.19);
    return [r, g, b];
  }

  if (simId === 'nostalgic_neg') {
    // Amber highlights, cyan-teal shifted blues, rich saturated shadows, soft midtone contrast
    const amberMask = smoothstep(0.03, 0.13, h) * (1 - smoothstep(0.18, 0.28, h));
    const blueMask = smoothstep(0.48, 0.62, h) * (1 - smoothstep(0.72, 0.84, h));
    const loL = 1 - smoothstep(0.15, 0.55, l);
    const midHiL = smoothstep(0.25, 0.75, l);

    h = wrapHue(h - blueMask * mix(0.035, 0.055, midHiL));
    s = clamp01(s * mix(0.96, 1.10, amberMask) * mix(1.0, 0.88, blueMask) * (1.0 + 0.10 * loL));
    [r, g, b] = hslToRgb(h, s, l);

    // Uniform soft shadow toe (avoids yellowing shadows with a negative blue toe)
    r = filmCurve(r, 0.008, 0.12, 0.28);
    g = filmCurve(g, 0.008, 0.12, 0.28);
    b = filmCurve(b, 0.008, 0.12, 0.28);

    // Warm amber highlight cast tapering near pure white
    const luma = (r + g + b) / 3;
    const hiTint = smoothstep(0.40, 0.85, luma) * (1 - smoothstep(0.92, 1.0, luma));
    r = clamp01(r + 0.028 * hiTint);
    g = clamp01(g + 0.012 * hiTint);
    b = clamp01(b - 0.024 * hiTint);
    return [r, g, b];
  }

  if (simId === 'eterna_bleach') {
    // High-contrast, low-saturation bleach bypass
    s = clamp01(s * 0.44);
    [r, g, b] = hslToRgb(h, s, l);
    r = filmCurve(r, -0.03, 0.44, 0.12);
    g = filmCurve(g, -0.03, 0.44, 0.12);
    b = filmCurve(b, -0.025, 0.44, 0.12);
    return [r, g, b];
  }

  if (simId === 'acros' || simId === 'monochrome') {
    const filter = BW_FILTERS.find((f) => f.id === bwFilterId) || BW_FILTERS[0];
    let [wr, wg, wb] = filter.weights;
    if (simId === 'acros') {
      // Acros spectral response: brighter greens and deeper blues
      wr *= 0.95;
      wg *= 1.14;
      wb *= 0.58;
      const wSum = wr + wg + wb;
      wr /= wSum;
      wg /= wSum;
      wb /= wSum;
    }
    // Apply optical color filter weights in linear light before returning to sRGB
    const linY = clamp01(srgbToLinear(r) * wr + srgbToLinear(g) * wg + srgbToLinear(b) * wb);
    let y = clamp01(linearToSrgb(linY));
    if (simId === 'acros') {
      // Deeper blacks, rich midtone micro-contrast, and finer highlight gradation
      y = filmCurve(y, -0.018, 0.32, 0.28);
    } else {
      y = filmCurve(y, 0.0, 0.18, 0.16);
    }
    return [y, y, y];
  }

  if (simId === 'sepia') {
    const linY = clamp01(
      srgbToLinear(r) * 0.299 + srgbToLinear(g) * 0.587 + srgbToLinear(b) * 0.114
    );
    const y = filmCurve(clamp01(linearToSrgb(linY)), 0.02, 0.16, 0.22);
    // Classic warm silver-gelatin sepia tone
    const sr = clamp01(y * 1.08 + 0.04 * Math.sin(y * Math.PI));
    const sg = clamp01(y * 0.94 + 0.01 * Math.sin(y * Math.PI));
    const sb = clamp01(y * 0.74);
    return [sr, sg, sb];
  }

  return [r, g, b];
}

/**
 * Generates a 33x33x33 RGBA Float32Array 3D LUT for the requested simulation + B&W filter.
 */
export function buildFilmLut3D(simId, bwFilterId = 'std') {
  const N = LUT_SIZE;
  const data = new Float32Array(N * N * N * 4);
  let ptr = 0;

  for (let bIdx = 0; bIdx < N; bIdx++) {
    const b = bIdx / (N - 1);
    for (let gIdx = 0; gIdx < N; gIdx++) {
      const g = gIdx / (N - 1);
      for (let rIdx = 0; rIdx < N; rIdx++) {
        const r = rIdx / (N - 1);
        const [or, og, ob] = applySimulation(r, g, b, simId, bwFilterId);
        data[ptr++] = clamp01(or);
        data[ptr++] = clamp01(og);
        data[ptr++] = clamp01(ob);
        data[ptr++] = 1.0;
      }
    }
  }
  return data;
}
