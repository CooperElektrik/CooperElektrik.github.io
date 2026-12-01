/**
 * Tone curve & Dynamic Range math.
 * Keep in sync with PASS1_FRAG and PASS2_FRAG in pipeline.js.
 */

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function mix(a, b, t) {
  return a + (b - a) * t;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c) {
  const v = Math.max(0, c);
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

// Keep in sync with applyLinearDR in PASS1_FRAG
export function applyLinearDR(lin, dr, prio) {
  if (dr <= 1.05 && prio < 0.5) return lin;
  let k = 0.0;
  if (prio > 0.5) {
    k = prio > 1.5 ? 0.90 : 0.54;
  } else {
    if (dr > 3.5) k = 0.85;
    else if (dr > 1.5) k = 0.50;
  }

  const knee = 0.18;
  if (lin > knee) {
    const t = (lin - knee) / (1.0 - knee);
    const compressed = t / Math.sqrt(1.0 + k * k * t * t);
    return knee + compressed * (1.0 - knee);
  }
  return lin;
}

// Keep in sync with PASS1_FRAG + PASS2_FRAG D-Range Priority curve
export function applyDR(x, dr, prio) {
  let y = clamp01(linearToSrgb(applyLinearDR(srgbToLinear(x), dr, prio)));

  // Representative uniform-region shadow lift for D-Range Priority (localLuma == y)
  if (prio > 0.5 && y > 0.0001) {
    const prioAmt = prio > 1.5 ? 1.0 : 0.55;
    const shadowRegion = Math.pow(1.0 - smoothstep(0.02, 0.55, y), 1.55);
    const toneWindow = smoothstep(0.0, 0.055, y) * (1.0 - smoothstep(0.22, 0.65, y));
    const gain = 1.0 + prioAmt * 0.85 * shadowRegion * toneWindow;
    y = clamp01(y * gain);
  }
  return y;
}

// Keep in sync with PASS2_FRAG
export function applyToneCurve(x, hi, sh) {
  const toeGuard = sh < 0.0 ? smoothstep(0.0, 0.06, x) : 1.0;
  const shMask = Math.pow(1.0 - smoothstep(0.0, 0.58, x), 1.55) * toeGuard;
  const shDelta = -sh * 0.042 * shMask;

  const hiMask = Math.pow(smoothstep(0.42, 1.0, x), 1.55);
  let hiDelta = hi * 0.042 * hiMask;
  if (hi > 0.0) {
    hiDelta *= 1.0 - smoothstep(0.75, 1.0, x) * 0.55;
  }

  return clamp01(x + shDelta + hiDelta);
}

// Keep in sync with PASS2_FRAG
export function effectiveTone({ prio, hi, sh }) {
  if (prio > 1.5) return { hi: -1.0, sh: 0.0 };
  if (prio > 0.5) return { hi: -0.5, sh: 0.0 };
  return { hi, sh };
}
