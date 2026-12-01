/**
 * Planckian locus white balance model (Kim et al. cubic spline) and Fujifilm presets.
 */

export const WB_PRESET_KELVIN = {
  auto_white: 5300,
  auto_ambience: 5850,
  daylight: 5500,
  shade: 7500,
  fl1: 6500,
  fl2: 3200,
  fl3: 4100,
  incandescent: 3000,
  underwater: 9000,
};

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

/**
 * Converts a correlated color temperature (1667K - 25000K) to linear sRGB.
 */
export function kelvinToLinearSrgb(K) {
  const T = clamp(K, 1667, 25000);
  const T2 = T * T;
  const T3 = T2 * T;

  let x;
  if (T <= 4000) {
    x = -0.2661239e9 / T3 - 0.2343589e6 / T2 + 0.8776956e3 / T + 0.179910;
  } else {
    x = -3.0258469e9 / T3 + 2.1070379e6 / T2 + 0.2226347e3 / T + 0.240390;
  }

  const x2 = x * x;
  const x3 = x2 * x;
  let y;
  if (T <= 2222) {
    y = -1.1063814 * x3 - 1.34811020 * x2 + 2.18555832 * x - 0.20219683;
  } else if (T <= 4000) {
    y = -0.9549476 * x3 - 1.37418593 * x2 + 2.09137015 * x - 0.16748867;
  } else {
    y = 3.0817580 * x3 - 5.87338670 * x2 + 3.75112997 * x - 0.37001483;
  }

  const X = x / y;
  const Y = 1.0;
  const Z = (1.0 - x - y) / y;

  const r = Math.max(1e-4, 3.2406 * X - 1.5372 * Y - 0.4986 * Z);
  const g = Math.max(1e-4, -0.9689 * X + 1.8758 * Y + 0.0415 * Z);
  const b = Math.max(1e-4, 0.0557 * X - 0.2040 * Y + 1.0570 * Z);
  return [r, g, b];
}

function normalizeLuma(g) {
  const luma = 0.2126 * g[0] + 0.7152 * g[1] + 0.0722 * g[2];
  return luma > 1e-6 ? [g[0] / luma, g[1] / luma, g[2] / luma] : [1, 1, 1];
}

/**
 * Returns luminance-normalized linear RGB gains for a given Kelvin relative to refK.
 */
export function wbGainsForKelvin(K, refK = 5500) {
  const wRef = kelvinToLinearSrgb(refK);
  const wK = kelvinToLinearSrgb(K);
  return normalizeLuma([wRef[0] / wK[0], wRef[1] / wK[1], wRef[2] / wK[2]]);
}

/**
 * Returns luminance-normalized linear RGB gains for a Fujifilm WB preset.
 */
export function wbPresetGains(preset, customK = 5500) {
  if (preset === 'auto') {
    return [1, 1, 1];
  }
  const K = preset === 'custom' ? customK : (WB_PRESET_KELVIN[preset] ?? 5500);
  const gains = wbGainsForKelvin(K);

  if (preset === 'fl1' || preset === 'fl2' || preset === 'fl3') {
    gains[1] *= 0.96;
    return normalizeLuma(gains);
  }
  if (preset === 'underwater') {
    gains[1] *= 0.97;
    return normalizeLuma(gains);
  }
  return gains;
}
