import { LUT_SIZE, buildFilmLut3D } from './lut.js';
import { wbPresetGains } from './wb.js';

const VERT_SRC = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

// Shared warm-hue mask for Color Chrome Effect (reds, oranges, yellows, magentas)
const COLOR_CHROME_GLSL = `
float warmHueWeight(vec3 col, out float sat, out float chroma, out float cMax) {
  cMax = max(col.r, max(col.g, col.b));
  float cMin = min(col.r, min(col.g, col.b));
  chroma = cMax - cMin;
  sat = cMax > 0.001 ? chroma / cMax : 0.0;
  if (chroma <= 0.001) return 0.0;

  float h;
  if (cMax == col.r) {
    h = (col.g - col.b) / chroma + (col.g < col.b ? 6.0 : 0.0);
  } else if (cMax == col.g) {
    h = (col.b - col.r) / chroma + 2.0;
  } else {
    h = (col.r - col.g) / chroma + 4.0;
  }
  h /= 6.0;
  float dRed = min(h, 1.0 - h);
  return 1.0 - smoothstep(0.15, 0.27, dRed);
}
`;

// Pass 1: Linear-space White Balance + Linear DR Shoulder + 3D LUT Film Simulation + B&W Warm/Cool Tint
const PASS1_FRAG = `#version 300 es
precision highp float;
precision highp sampler3D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uInput;
uniform sampler3D uLut;
uniform vec2 uWbShift;          // x: R-Cyan (-9..+9), y: B-Yellow (-9..+9)
uniform vec3 uWbGain;           // Linear RGB white balance gain
uniform float uDrLevel;         // 1.0 (DR100), 2.0 (DR200), 4.0 (DR400)
uniform float uDrPriority;      // 0.0 (Off), 1.0 (Weak), 2.0 (Strong)
uniform float uIsBW;            // 1.0 if Acros or Monochrome
uniform float uMonoLike;        // 1.0 if Acros, Monochrome, or Sepia
uniform float uColorChrome;     // 0.0 (Off), 1.0 (Weak), 2.0 (Strong)
uniform float uColorChromeBlue; // 0.0 (Off), 1.0 (Weak), 2.0 (Strong)
uniform float uBwTint;          // -9..+9 (warm/cool WC)
uniform float uBwMgTint;        // -9..+9 (magenta/green MG)
uniform float uFlipY;           // 1.0 for initial image upload, 0.0 otherwise

${COLOR_CHROME_GLSL}

vec3 srgbToLinear(vec3 c) {
  vec3 lo = c / 12.92;
  vec3 hi = pow((c + 0.055) / 1.055, vec3(2.4));
  return mix(lo, hi, step(vec3(0.04045), c));
}

vec3 linearToSrgb(vec3 c) {
  c = max(c, vec3(0.0));
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}

float applyLinearDR(float x, float dr, float prio) {
  if (dr <= 1.05 && prio < 0.5) return x;
  float k = 0.0;
  if (prio > 0.5) {
    k = prio > 1.5 ? 0.90 : 0.54;
  } else {
    if (dr > 3.5) k = 0.85;
    else if (dr > 1.5) k = 0.50;
  }
  float knee = 0.18;
  if (x > knee) {
    float t = (x - knee) / (1.0 - knee);
    float compressed = t / sqrt(1.0 + k * k * t * t);
    return knee + compressed * (1.0 - knee);
  }
  return x;
}

void main() {
  vec2 uv = uFlipY > 0.5 ? vec2(vUv.x, 1.0 - vUv.y) : vUv;
  vec4 tex = texture(uInput, uv);
  vec3 lin = srgbToLinear(tex.rgb);

  // Fujifilm -9..+9 R-Cyan / B-Yellow shift in linear space, luminance-normalized
  float rShift = uWbShift.x * 0.022;
  float bShift = uWbShift.y * 0.022;
  vec3 shiftGain = vec3(
    1.0 + rShift - bShift * 0.18,
    1.0 - rShift * 0.32 - bShift * 0.18,
    1.0 + bShift - rShift * 0.15
  );
  vec3 wbGain = uWbGain * shiftGain;
  float wbLuma = dot(wbGain, vec3(0.2126, 0.7152, 0.0722));
  wbGain /= max(wbLuma, 0.0001);
  lin *= wbGain;

  // Dynamic Range (DR200/DR400 & D-Range Priority) linear highlight shoulder prior to 3D LUT
  if (uDrLevel > 1.05 || uDrPriority > 0.5) {
    float linLuma = dot(lin, vec3(0.2126, 0.7152, 0.0722));
    if (linLuma > 0.0001) {
      float newLuma = applyLinearDR(linLuma, uDrLevel, uDrPriority);
      vec3 linLumaScaled = lin * (newLuma / linLuma);
      vec3 linPerChan = vec3(
        applyLinearDR(lin.r, uDrLevel, uDrPriority),
        applyLinearDR(lin.g, uDrLevel, uDrPriority),
        applyLinearDR(lin.b, uDrLevel, uDrPriority)
      );
      float maxLin = max(lin.r, max(lin.g, lin.b));
      float hiMix = smoothstep(0.35, 0.95, maxLin);
      lin = mix(linLumaScaled, linPerChan, hiMix * 0.45);
    }
  }

  vec3 srgb = clamp(linearToSrgb(lin), 0.0, 1.0);

  // 3D LUT lookup with half-texel inset for exact boundary mapping
  float scale = float(${LUT_SIZE} - 1) / float(${LUT_SIZE});
  float offset = 0.5 / float(${LUT_SIZE});
  vec3 lutCoord = srgb * scale + offset;
  vec3 sim = texture(uLut, lutCoord).rgb;

  // Color Chrome Effect & FX Blue on mono sims: modulate tonality from pre-LUT sRGB color
  if (uMonoLike > 0.5) {
    if (uColorChrome > 0.5) {
      float sat;
      float chroma;
      float cMax;
      float warm = warmHueWeight(srgb, sat, chroma, cMax);
      float preLuma = dot(srgb, vec3(0.2126, 0.7152, 0.0722));
      float density = max(preLuma, cMax * 0.72);
      float strength = uColorChrome > 1.5 ? 0.36 : 0.20;
      float mask = warm * smoothstep(0.28, 0.88, sat) * smoothstep(0.14, 0.70, chroma) * smoothstep(0.12, 0.65, density);
      sim *= (1.0 - strength * mask);
    }
    if (uColorChromeBlue > 0.5) {
      float bDom = srgb.b - max(srgb.r, srgb.g * 0.92);
      if (bDom > 0.01) {
        float strength = uColorChromeBlue > 1.5 ? 0.36 : 0.19;
        float preLuma = dot(srgb, vec3(0.2126, 0.7152, 0.0722));
        float blueMask = smoothstep(0.02, 0.42, bDom) * smoothstep(0.10, 0.85, max(preLuma, srgb.b * 0.65));
        sim *= (1.0 - strength * blueMask);
      }
    }
  }

  // B&W Monochromatic Color: Warm/Cool (WC) + Magenta/Green (MG) (-9..+9)
  if (uIsBW > 0.5 && (abs(uBwTint) > 0.01 || abs(uBwMgTint) > 0.01)) {
    float luma = dot(sim, vec3(0.299, 0.587, 0.114));
    float bell = 4.0 * luma * (1.0 - luma);
    float wc = uBwTint / 9.0;
    float mg = uBwMgTint / 9.0;
    vec3 wcVec = wc > 0.0
      ? vec3(0.055, 0.018, -0.065) * wc
      : vec3(-0.045, 0.005, 0.065) * (-wc);
    vec3 mgVec = mg > 0.0
      ? vec3(0.032, -0.045, 0.032) * mg
      : vec3(-0.032, 0.045, -0.028) * (-mg);
    sim = clamp(sim + (wcVec + mgVec) * bell, 0.0, 1.0);
  }

  fragColor = vec4(sim, tex.a);
}
`;

// Quarter-res Guided Filter & Local Luminance helper: init / variance / coefficients
const GUIDED_INIT_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uInput;
uniform sampler2D uMean;
uniform int uMode;   // 0: downsample luma, 1: squared residual, 2: guided coeffs (a, b, meanI)
uniform float uEps;

void main() {
  if (uMode == 0) {
    vec3 col = texture(uInput, vUv).rgb;
    float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
    fragColor = vec4(luma, 0.0, 0.0, 1.0);
  } else if (uMode == 1) {
    float iVal = texture(uInput, vUv).r;
    float meanI = texture(uMean, vUv).r;
    float d = iVal - meanI;
    fragColor = vec4(clamp(d * d * 16.0, 0.0, 1.0), 0.0, 0.0, 1.0);
  } else {
    float meanI = texture(uMean, vUv).r;
    float varI = texture(uInput, vUv).r / 16.0;
    float a = varI / (varI + uEps);
    float b = (1.0 - a) * meanI;
    fragColor = vec4(a, b, meanI, 1.0);
  }
}
`;

// Separable 25-tap Gaussian blur for wide quarter-res local luminance / guided filter
const BLUR_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uInput;
uniform vec2 uStep;

void main() {
  vec4 acc = vec4(0.0);
  float wSum = 0.0;
  for (int i = -12; i <= 12; i++) {
    float fi = float(i);
    float w = exp(-0.5 * (fi * fi) / (4.5 * 4.5));
    acc += texture(uInput, vUv + uStep * fi) * w;
    wSum += w;
  }
  fragColor = acc / wSum;
}
`;

// Pass 2: Spatially-aware D-Range Priority + Highlight & Shadow Tone Curves
const PASS2_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uInput;
uniform sampler2D uLocalLuma;
uniform float uDrPriority;   // 0.0 (Off), 1.0 (Weak), 2.0 (Strong)
uniform float uHighlight;    // -2.0 .. +4.0
uniform float uShadow;       // -2.0 .. +4.0

float applyToneCurve(float x, float hi, float sh) {
  // Anchor black point when lifting shadows (sh < 0) so deep blacks don't become milky
  float toeGuard = sh < 0.0 ? smoothstep(0.0, 0.06, x) : 1.0;
  float shMask = pow(1.0 - smoothstep(0.0, 0.58, x), 1.55) * toeGuard;
  float shDelta = -sh * 0.042 * shMask;

  // Softly taper highlight push near 1.0 so bright areas roll smoothly toward white
  float hiMask = pow(smoothstep(0.42, 1.0, x), 1.55);
  float hiDelta = hi * 0.042 * hiMask;
  if (hi > 0.0) {
    hiDelta *= (1.0 - smoothstep(0.75, 1.0, x) * 0.55);
  }

  return clamp(x + shDelta + hiDelta, 0.0, 1.0);
}

void main() {
  vec4 tex = texture(uInput, vUv);
  vec3 col = tex.rgb;

  // Spatially-aware local shadow lift for D-Range Priority
  if (uDrPriority > 0.5) {
    float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
    if (luma > 0.0001) {
      float localLuma = texture(uLocalLuma, vUv).r;
      float prioAmt = uDrPriority > 1.5 ? 1.0 : 0.55;
      float shadowRegion = pow(1.0 - smoothstep(0.02, 0.55, localLuma), 1.55);
      float toneWindow = smoothstep(0.0, 0.055, luma) * (1.0 - smoothstep(0.22, 0.65, luma));
      float gain = 1.0 + prioAmt * 0.85 * shadowRegion * toneWindow;
      float localContrast = (luma - localLuma) * (0.20 * prioAmt * shadowRegion);
      float mappedLuma = clamp(luma * gain + localContrast, 0.0, 1.0);
      col = clamp(col * (mappedLuma / luma), 0.0, 1.0);
    }
  }

  float effHi = uHighlight;
  float effSh = uShadow;
  if (uDrPriority > 1.5) { effHi = -1.0; effSh = 0.0; }
  else if (uDrPriority > 0.5) { effHi = -0.5; effSh = 0.0; }

  float luma2 = dot(col, vec3(0.2126, 0.7152, 0.0722));
  if (luma2 > 0.0001 && (abs(effHi) > 0.01 || abs(effSh) > 0.01)) {
    float newLuma = applyToneCurve(luma2, effHi, effSh);
    vec3 colLuma = clamp(col * (newLuma / luma2), 0.0, 1.0);
    vec3 colChan = vec3(
      applyToneCurve(col.r, effHi, effSh),
      applyToneCurve(col.g, effHi, effSh),
      applyToneCurve(col.b, effHi, effSh)
    );
    float maxC = max(col.r, max(col.g, col.b));
    float perChanMix = smoothstep(0.35, 0.85, max(luma2, maxC * 0.85));
    col = mix(colLuma, colChan, perChanMix);
  }

  fragColor = vec4(col, tex.a);
}
`;

// Pass 3: Color Chrome Effect (warm-selective) + FX Blue -> Global Color Saturation (-4..+4)
const PASS3_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uInput;
uniform float uColor;           // -4.0 .. +4.0
uniform float uColorChrome;     // 0.0 (Off), 1.0 (Weak), 2.0 (Strong)
uniform float uColorChromeBlue; // 0.0 (Off), 1.0 (Weak), 2.0 (Strong)

${COLOR_CHROME_GLSL}

void main() {
  vec4 tex = texture(uInput, vUv);
  vec3 col = tex.rgb;

  // 1. Color Chrome Effect (before uColor): targets dense warm tones (reds, oranges, yellows, magentas)
  if (uColorChrome > 0.5) {
    float sat;
    float chroma;
    float cMax;
    float warm = warmHueWeight(col, sat, chroma, cMax);
    if (warm > 0.001) {
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      float density = max(luma, cMax * 0.72);
      float strength = uColorChrome > 1.5 ? 0.38 : 0.21;
      float mask = warm * smoothstep(0.28, 0.88, sat) * smoothstep(0.14, 0.70, chroma) * smoothstep(0.12, 0.65, density);

      // Deepen luminance while tapering at very bright tones to preserve petal/surface gradation
      float gradGuard = 1.0 - 0.30 * smoothstep(0.60, 1.0, luma);
      float targetLuma = luma * (1.0 - strength * mask * gradGuard);
      float ratio = luma > 0.0001 ? targetLuma / luma : 1.0;
      col = clamp(col * ratio, 0.0, 1.0);
    }
  }

  // 2. Color Chrome FX Blue (before uColor): selectively deepens luminance & richness in blues
  if (uColorChromeBlue > 0.5) {
    float bDom = col.b - max(col.r, col.g * 0.92);
    if (bDom > 0.01) {
      float strength = uColorChromeBlue > 1.5 ? 0.36 : 0.19;
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      float blueMask = smoothstep(0.02, 0.42, bDom) * smoothstep(0.10, 0.85, max(luma, col.b * 0.65));
      col *= (1.0 - strength * blueMask);
      float newLuma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = clamp(mix(vec3(newLuma), col, 1.0 + strength * 0.35 * blueMask), 0.0, 1.0);
    }
  }

  // 3. Global Color Saturation (-4..+4)
  if (abs(uColor) > 0.01) {
    float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
    float satFactor = 1.0 + uColor * 0.135;
    col = clamp(mix(vec3(luma), col, satFactor), 0.0, 1.0);
  }

  fragColor = vec4(col, tex.a);
}
`;

// Pass 4A: Edge-aware Noise Reduction (-4..+4)
const PASS4_NR_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uInput;
uniform vec2 uTexelSize;
uniform float uNR;

void main() {
  vec4 tex = texture(uInput, vUv);
  vec3 center = tex.rgb;
  vec3 col = center;

  if (uNR > 0.05) {
    float nrNorm = uNR / 4.0;
    vec3 acc = vec3(0.0);
    float wSum = 0.0;
    float sigmaColor = mix(0.03, 0.14, nrNorm);

    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec3 s = texture(uInput, vUv + vec2(float(x), float(y)) * uTexelSize * 1.25).rgb;
        vec3 diff = s - center;
        float dist2 = dot(diff, diff);
        float w = exp(-dist2 / (2.0 * sigmaColor * sigmaColor));
        acc += s * w;
        wSum += w;
      }
    }
    vec3 nrCol = acc / max(wSum, 0.0001);
    float lC = dot(center, vec3(0.299, 0.587, 0.114));
    float lN = dot(nrCol, vec3(0.299, 0.587, 0.114));
    vec3 nrChroma = nrCol - lN;
    float finalL = mix(lC, lN, nrNorm * 0.65);
    col = clamp(vec3(finalL) + mix(center - lC, nrChroma, nrNorm * 0.92), 0.0, 1.0);
  } else if (uNR < -0.05) {
    vec3 n = texture(uInput, vUv + vec2(0.0, uTexelSize.y)).rgb;
    vec3 s = texture(uInput, vUv - vec2(0.0, uTexelSize.y)).rgb;
    vec3 e = texture(uInput, vUv + vec2(uTexelSize.x, 0.0)).rgb;
    vec3 w = texture(uInput, vUv - vec2(uTexelSize.x, 0.0)).rgb;
    vec3 blur = (n + s + e + w) * 0.25;
    float lumaC = dot(col, vec3(0.299, 0.587, 0.114));
    float lumaB = dot(blur, vec3(0.299, 0.587, 0.114));
    float lumaHP = clamp(lumaC - lumaB, -0.06, 0.06);
    col = clamp(col + lumaHP * (-uNR / 4.0) * 0.35, 0.0, 1.0);
  }

  fragColor = vec4(col, tex.a);
}
`;

// Pass 4B: Smooth Skin Effect (Off / Weak / Strong), chaining from post-NR output
const PASS4_SKIN_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uInput;
uniform vec2 uTexelSize;
uniform float uSmoothSkin;

void main() {
  vec4 tex = texture(uInput, vUv);
  vec3 col = tex.rgb;

  float skinMask = smoothstep(0.02, 0.15, col.r - col.b) * smoothstep(-0.02, 0.10, col.r - col.g) * smoothstep(0.12, 0.35, col.g);
  if (skinMask > 0.01) {
    vec3 sAcc = vec3(0.0);
    float sW = 0.0;
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec3 sp = texture(uInput, vUv + vec2(float(x), float(y)) * uTexelSize * 2.2).rgb;
        vec3 d = sp - col;
        float w = exp(-dot(d, d) / (2.0 * 0.055 * 0.055));
        sAcc += sp * w;
        sW += w;
      }
    }
    vec3 skinSmooth = sAcc / max(sW, 0.0001);
    float amt = (uSmoothSkin > 1.5 ? 0.65 : 0.35) * skinMask;
    col = mix(col, skinSmooth, amt);
  }

  fragColor = vec4(col, tex.a);
}
`;

// Pass 4C: Guided-Filter Wide Clarity (-5..+5) modulating luminance without edge halos
const PASS4_CLARITY_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uInput;
uniform sampler2D uGuided;  // (mean_a, mean_b, mean_I, 1.0)
uniform float uClarity;

void main() {
  vec4 tex = texture(uInput, vUv);
  vec3 col = tex.rgb;
  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));

  if (luma > 0.0001) {
    vec3 g = texture(uGuided, vUv).rgb;
    float q = g.r * luma + g.g; // Edge-preserving guided base
    float meanI = g.b;          // Wide smooth luminance

    float newLuma = luma;
    if (uClarity > 0.0) {
      float detail = clamp(luma - q, -0.22, 0.22);
      float midMask = 0.25 + 0.75 * (4.0 * luma * (1.0 - luma));
      float amt = (uClarity / 5.0) * 1.15 * midMask;
      newLuma = clamp(luma + detail * amt, 0.0, 1.0);
    } else {
      // Negative Clarity: soft halation-like highlight bloom rather than muddy edge blur
      float neg = -uClarity / 5.0;
      float hiBloom = max(0.0, meanI - luma) * smoothstep(0.16, 0.82, meanI);
      float softBase = mix(luma, meanI, neg * 0.24 * (0.35 + 0.65 * smoothstep(0.12, 0.85, meanI)));
      newLuma = clamp(softBase + hiBloom * neg * 0.52, 0.0, 1.0);
    }

    vec3 scaled = clamp(col * (newLuma / luma), 0.0, 1.0);
    vec3 shifted = clamp(col + (newLuma - luma), 0.0, 1.0);
    float maxC = max(col.r, max(col.g, col.b));
    col = mix(scaled, shifted, smoothstep(0.75, 1.0, maxC));
  }

  fragColor = vec4(col, tex.a);
}
`;

// Pass 4D: Sharpness (-4..+4) + Resolution-independent Organic Silver-Halide Grain + Split Compare
const PASS4_FINAL_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uInput;
uniform sampler2D uOriginal;
uniform vec2 uTexelSize;
uniform vec2 uImageSize;
uniform float uSharpness;    // -4.0 .. +4.0
uniform float uGrain;        // 0.0 (Off), 1.0 (Weak), 2.0 (Strong)
uniform float uGrainSize;    // 1.0 (Small), 2.0 (Large)
uniform float uSplitPos;     // < 0.0 disabled, 0.0..1.0 split x position

vec3 mod289_3(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec2 mod289_2(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec3 permute(vec3 x) { return mod289_3(((x * 34.0) + 1.0) * x); }

// 2D Simplex noise for isotropic, non-blocky silver-halide clumping
float snoise(vec2 v) {
  const vec4 C = vec4(
    0.211324865405187,
    0.366025403784439,
   -0.577350269189626,
    0.024390243902439
  );
  vec2 i = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod289_2(i);
  vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
  m = m * m;
  m = m * m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
  vec3 g;
  g.x  = a0.x  * x0.x  + h.x  * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}

void main() {
  if (uSplitPos >= 0.0 && vUv.x < uSplitPos) {
    vec3 orig = texture(uOriginal, vec2(vUv.x, 1.0 - vUv.y)).rgb;
    fragColor = vec4(orig, 1.0);
    return;
  }

  vec3 col = texture(uInput, vUv).rgb;

  // Sharpness (-4..+4) via 5-tap unsharp mask on chained post-Clarity image
  if (abs(uSharpness) > 0.05) {
    vec3 n = texture(uInput, vUv + vec2(0.0, uTexelSize.y)).rgb;
    vec3 s = texture(uInput, vUv - vec2(0.0, uTexelSize.y)).rgb;
    vec3 e = texture(uInput, vUv + vec2(uTexelSize.x, 0.0)).rgb;
    vec3 w = texture(uInput, vUv - vec2(uTexelSize.x, 0.0)).rgb;
    vec3 blur = (n + s + e + w) * 0.25;
    vec3 highPass = col - blur;

    if (uSharpness > 0.0) {
      float amount = uSharpness * 0.28;
      highPass = clamp(highPass, -0.18, 0.18);
      col = clamp(col + highPass * amount, 0.0, 1.0);
    } else {
      float soften = (-uSharpness / 4.0) * 0.55;
      col = mix(col, blur, soften);
    }
  }

  // Procedural Silver-Halide Grain normalized against longest image edge
  if (uGrain > 0.5) {
    vec2 aspect = uImageSize / max(uImageSize.x, uImageSize.y);
    vec2 gCoord = vUv * aspect;
    float baseFreq = uGrainSize > 1.5 ? 540.0 : 1080.0;
    const mat2 rot1 = mat2(0.80, -0.60, 0.60, 0.80);
    const mat2 rot2 = mat2(-0.48, -0.877, 0.877, -0.48);

    float clump   = snoise(gCoord * (baseFreq * 0.48));
    float midG    = snoise((rot1 * gCoord) * baseFreq);
    float fineG   = snoise((rot2 * gCoord) * (baseFreq * 1.95));
    float crystal = snoise((rot1 * gCoord) * (baseFreq * 3.1) + vec2(17.3, 9.2));
    float grainNoise = clump * 0.24 + midG * 0.36 + fineG * 0.26 + crystal * 0.14;

    float luma = dot(col, vec3(0.299, 0.587, 0.114));
    float midMask = 0.25 + 0.75 * (4.0 * luma * (1.0 - luma));
    float amp = uGrain > 1.5 ? 0.095 : 0.048;
    col = clamp(col + grainNoise * amp * midMask, 0.0, 1.0);
  }

  fragColor = vec4(col, 1.0);
}
`;

export class XT3Pipeline {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      preserveDrawingBuffer: true,
    });
    if (!gl) {
      throw new Error('WebGL2 is required.');
    }
    this.gl = gl;
    this.hasFloatBuffer = Boolean(gl.getExtension('EXT_color_buffer_float'));

    this.width = 1;
    this.height = 1;
    this.sceneStats = { hiFrac: 0, loFrac: 0 };
    this.lutCache = new Map();
    this.currentLutKey = null;

    this._initQuad();
    this._initPrograms();
    this._initTextures();
  }

  _compileShader(type, src) {
    const { gl } = this;
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error(`Shader compile error: ${log}`);
    }
    return sh;
  }

  _linkProgram(fragSrc) {
    const { gl } = this;
    const vs = this._compileShader(gl.VERTEX_SHADER, VERT_SRC);
    const fs = this._compileShader(gl.FRAGMENT_SHADER, fragSrc);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog);
      throw new Error(`Program link error: ${log}`);
    }
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return prog;
  }

  _initQuad() {
    const { gl } = this;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.vao = vao;
  }

  _initPrograms() {
    this.p1 = this._linkProgram(PASS1_FRAG);
    this.pGuidedInit = this._linkProgram(GUIDED_INIT_FRAG);
    this.pBlur = this._linkProgram(BLUR_FRAG);
    this.p2 = this._linkProgram(PASS2_FRAG);
    this.p3 = this._linkProgram(PASS3_FRAG);
    this.p4nr = this._linkProgram(PASS4_NR_FRAG);
    this.p4skin = this._linkProgram(PASS4_SKIN_FRAG);
    this.p4clarity = this._linkProgram(PASS4_CLARITY_FRAG);
    this.p4final = this._linkProgram(PASS4_FINAL_FRAG);
  }

  _createTex2D(w, h, internalFormat, format, type) {
    const { gl } = this;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, w, h, 0, format, type, null);
    return tex;
  }

  _createFbo(tex) {
    const { gl } = this;
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return fbo;
  }

  _initTextures() {
    const { gl } = this;
    this.origTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.origTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.lutTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, this.lutTex);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);

    this.fbos = [];
    this.fboTexs = [];
    this.gFbos = [];
    this.gTexs = [];
    this._allocFbos(2, 2);
  }

  _allocFbos(w, h) {
    const { gl } = this;
    for (const f of this.fbos) gl.deleteFramebuffer(f);
    for (const t of this.fboTexs) gl.deleteTexture(t);
    for (const f of this.gFbos) gl.deleteFramebuffer(f);
    for (const t of this.gTexs) gl.deleteTexture(t);
    this.fbos = [];
    this.fboTexs = [];
    this.gFbos = [];
    this.gTexs = [];

    const internalFormat = this.hasFloatBuffer ? gl.RGBA16F : gl.RGBA8;
    const type = this.hasFloatBuffer ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;

    for (let i = 0; i < 3; i++) {
      const tex = this._createTex2D(w, h, internalFormat, gl.RGBA, type);
      const fbo = this._createFbo(tex);
      this.fboTexs.push(tex);
      this.fbos.push(fbo);
    }

    const gw = Math.max(1, Math.round(w / 4));
    const gh = Math.max(1, Math.round(h / 4));
    this.gWidth = gw;
    this.gHeight = gh;
    for (let i = 0; i < 3; i++) {
      const tex = this._createTex2D(gw, gh, internalFormat, gl.RGBA, type);
      const fbo = this._createFbo(tex);
      this.gTexs.push(tex);
      this.gFbos.push(fbo);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  _blurQuarter(srcTex, tempFbo, tempTex, dstFbo, radiusFrac) {
    const { gl } = this;
    const gw = this.gWidth;
    const gh = this.gHeight;
    const stepPx = Math.max(0.5, (radiusFrac * Math.max(gw, gh)) / 6.0);

    gl.useProgram(this.pBlur);
    gl.uniform1i(gl.getUniformLocation(this.pBlur, 'uInput'), 0);

    // Horizontal pass
    gl.bindFramebuffer(gl.FRAMEBUFFER, tempFbo);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.uniform2f(gl.getUniformLocation(this.pBlur, 'uStep'), stepPx / gw, 0.0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // Vertical pass
    gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tempTex);
    gl.uniform2f(gl.getUniformLocation(this.pBlur, 'uStep'), 0.0, stepPx / gh);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  _buildLocalLuma(srcTex, radiusFrac = 0.028) {
    const { gl } = this;
    gl.viewport(0, 0, this.gWidth, this.gHeight);
    gl.useProgram(this.pGuidedInit);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.gFbos[2]);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.uniform1i(gl.getUniformLocation(this.pGuidedInit, 'uInput'), 0);
    gl.uniform1i(gl.getUniformLocation(this.pGuidedInit, 'uMode'), 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    this._blurQuarter(this.gTexs[2], this.gFbos[1], this.gTexs[1], this.gFbos[0], radiusFrac);
    return this.gTexs[0];
  }

  _buildGuidedFilter(srcTex, radiusFrac = 0.025, eps = 0.018) {
    const { gl } = this;
    // 1. mean_I -> gTexs[0], keeping I in gTexs[2]
    this._buildLocalLuma(srcTex, radiusFrac);

    // 2. Squared residual (I - mean_I)^2 * 16 -> gFbos[1], then blur -> gTexs[1]
    gl.useProgram(this.pGuidedInit);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.gFbos[1]);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.gTexs[2]);
    gl.uniform1i(gl.getUniformLocation(this.pGuidedInit, 'uInput'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.gTexs[0]);
    gl.uniform1i(gl.getUniformLocation(this.pGuidedInit, 'uMean'), 1);
    gl.uniform1i(gl.getUniformLocation(this.pGuidedInit, 'uMode'), 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    this._blurQuarter(this.gTexs[1], this.gFbos[2], this.gTexs[2], this.gFbos[1], radiusFrac);

    // 3. Guided coeffs (a, b, mean_I) -> gFbos[2], then blur -> gTexs[0]
    gl.useProgram(this.pGuidedInit);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.gFbos[2]);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.gTexs[1]);
    gl.uniform1i(gl.getUniformLocation(this.pGuidedInit, 'uInput'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.gTexs[0]);
    gl.uniform1i(gl.getUniformLocation(this.pGuidedInit, 'uMean'), 1);
    gl.uniform1i(gl.getUniformLocation(this.pGuidedInit, 'uMode'), 2);
    gl.uniform1f(gl.getUniformLocation(this.pGuidedInit, 'uEps'), eps);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    this._blurQuarter(this.gTexs[2], this.gFbos[1], this.gTexs[1], this.gFbos[0], radiusFrac);
    return this.gTexs[0];
  }

  setImage(img) {
    const { gl } = this;
    this.sourceImage = img;
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    this.naturalWidth = natW;
    this.naturalHeight = natH;

    // Limit interactive preview to 2048px on longest edge for smooth 60fps scrubbing
    const maxPreview = 2048;
    const scale = Math.min(1, maxPreview / Math.max(natW, natH));
    const w = Math.max(1, Math.round(natW * scale));
    const h = Math.max(1, Math.round(natH * scale));

    this.width = w;
    this.height = h;
    this.canvas.width = w;
    this.canvas.height = h;

    gl.bindTexture(gl.TEXTURE_2D, this.origTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);

    const statsCanvas = document.createElement('canvas');
    statsCanvas.width = 64;
    statsCanvas.height = 64;
    const sCtx = statsCanvas.getContext('2d');
    sCtx.drawImage(img, 0, 0, 64, 64);
    const { data } = sCtx.getImageData(0, 0, 64, 64);
    let hiCount = 0;
    let loCount = 0;
    const total = 64 * 64;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      if (Math.max(r, g, b) >= 245) hiCount++;
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      if (luma <= 10) loCount++;
    }
    this.sceneStats = { hiFrac: hiCount / total, loFrac: loCount / total };

    this._allocFbos(w, h);
  }

  _ensureLut(simId, bwFilterId) {
    const key = `${simId}:${bwFilterId}`;
    if (this.currentLutKey === key) return;
    let data = this.lutCache.get(key);
    if (!data) {
      data = buildFilmLut3D(simId, bwFilterId);
      this.lutCache.set(key, data);
    }
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_3D, this.lutTex);
    gl.texImage3D(
      gl.TEXTURE_3D,
      0,
      gl.RGBA16F,
      LUT_SIZE,
      LUT_SIZE,
      LUT_SIZE,
      0,
      gl.RGBA,
      gl.FLOAT,
      data
    );
    this.currentLutKey = key;
  }

  resolveDynamicRange(params) {
    const { hiFrac, loFrac } = this.sceneStats;
    let prio = 0.0;
    if (params.dRangePriority === 'strong') prio = 2.0;
    else if (params.dRangePriority === 'weak') prio = 1.0;
    else if (params.dRangePriority === 'auto') {
      if (hiFrac > 0.05 && loFrac > 0.05) prio = 2.0;
      else if (hiFrac > 0.01 || loFrac > 0.05) prio = 1.0;
    }

    let drLevel = 1.0;
    if (prio <= 0.5) {
      if (params.drMode === 'auto') {
        drLevel = hiFrac > 0.02 ? 2.0 : 1.0;
      } else if (params.drMode === 400) {
        drLevel = 4.0;
      } else if (params.drMode === 200) {
        drLevel = 2.0;
      }
    }
    return { drLevel, prio };
  }

  render(params, splitPos = -1.0) {
    if (!this.sourceImage) return;
    const { gl } = this;
    const w = this.width;
    const h = this.height;

    this._ensureLut(params.filmSim, params.bwFilter);
    gl.bindVertexArray(this.vao);
    gl.viewport(0, 0, w, h);

    const isBW = params.filmSim === 'acros' || params.filmSim === 'monochrome' ? 1.0 : 0.0;
    const monoLike = isBW > 0.5 || params.filmSim === 'sepia';
    const wbGain = wbPresetGains(params.wbPreset, params.wbTemp);
    const ccVal = params.colorChrome === 'strong' ? 2.0 : params.colorChrome === 'weak' ? 1.0 : 0.0;
    const ccbVal = params.colorChromeBlue === 'strong' ? 2.0 : params.colorChromeBlue === 'weak' ? 1.0 : 0.0;
    const { drLevel, prio: drPrio } = this.resolveDynamicRange(params);

    // Pass 1: WB (luminance-normalized) + Linear DR Shoulder + 3D LUT -> FBO 0
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[0]);
    gl.useProgram(this.p1);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.origTex);
    gl.uniform1i(gl.getUniformLocation(this.p1, 'uInput'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, this.lutTex);
    gl.uniform1i(gl.getUniformLocation(this.p1, 'uLut'), 1);
    gl.uniform2f(gl.getUniformLocation(this.p1, 'uWbShift'), params.wbShiftR, params.wbShiftB);
    gl.uniform3f(gl.getUniformLocation(this.p1, 'uWbGain'), wbGain[0], wbGain[1], wbGain[2]);
    gl.uniform1f(gl.getUniformLocation(this.p1, 'uDrLevel'), drLevel);
    gl.uniform1f(gl.getUniformLocation(this.p1, 'uDrPriority'), drPrio);
    gl.uniform1f(gl.getUniformLocation(this.p1, 'uIsBW'), isBW);
    gl.uniform1f(gl.getUniformLocation(this.p1, 'uMonoLike'), monoLike ? 1.0 : 0.0);
    gl.uniform1f(gl.getUniformLocation(this.p1, 'uColorChrome'), ccVal);
    gl.uniform1f(gl.getUniformLocation(this.p1, 'uColorChromeBlue'), ccbVal);
    gl.uniform1f(gl.getUniformLocation(this.p1, 'uBwTint'), params.bwTint);
    gl.uniform1f(gl.getUniformLocation(this.p1, 'uBwMgTint'), params.bwMgTint);
    gl.uniform1f(gl.getUniformLocation(this.p1, 'uFlipY'), 1.0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // Optional quarter-res local luminance map for spatially-aware D-Range Priority
    let localLumaTex = this.gTexs[0];
    if (drPrio > 0.5) {
      localLumaTex = this._buildLocalLuma(this.fboTexs[0], 0.028);
      gl.viewport(0, 0, w, h);
    }

    // Pass 2: Spatially-aware D-Range Priority + Highlight/Shadow Tone Curves -> FBO 1
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[1]);
    gl.useProgram(this.p2);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fboTexs[0]);
    gl.uniform1i(gl.getUniformLocation(this.p2, 'uInput'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, localLumaTex);
    gl.uniform1i(gl.getUniformLocation(this.p2, 'uLocalLuma'), 1);
    gl.uniform1f(gl.getUniformLocation(this.p2, 'uDrPriority'), drPrio);
    gl.uniform1f(gl.getUniformLocation(this.p2, 'uHighlight'), params.highlightTone);
    gl.uniform1f(gl.getUniformLocation(this.p2, 'uShadow'), params.shadowTone);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // Pass 3: Color Chrome Effect + FX Blue -> Global Color Saturation -> FBO 2
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[2]);
    gl.useProgram(this.p3);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fboTexs[1]);
    gl.uniform1i(gl.getUniformLocation(this.p3, 'uInput'), 0);
    gl.uniform1f(gl.getUniformLocation(this.p3, 'uColor'), monoLike ? 0.0 : params.color);
    gl.uniform1f(gl.getUniformLocation(this.p3, 'uColorChrome'), monoLike ? 0.0 : ccVal);
    gl.uniform1f(gl.getUniformLocation(this.p3, 'uColorChromeBlue'), monoLike ? 0.0 : ccbVal);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // Pass 4 (Ping-Pong): NR -> Smooth Skin -> Guided Clarity -> Sharpness + Grain -> Screen
    const grainVal = params.grainEffect === 'strong' ? 2.0 : params.grainEffect === 'weak' ? 1.0 : 0.0;
    const grainSizeVal = params.grainSize === 'large' ? 2.0 : 1.0;
    const skinVal = params.smoothSkin === 'strong' ? 2.0 : params.smoothSkin === 'weak' ? 1.0 : 0.0;
    let curIdx = 2;

    if (Math.abs(params.noiseReduction) > 0.05) {
      const nextIdx = (curIdx + 1) % 3;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[nextIdx]);
      gl.useProgram(this.p4nr);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.fboTexs[curIdx]);
      gl.uniform1i(gl.getUniformLocation(this.p4nr, 'uInput'), 0);
      gl.uniform2f(gl.getUniformLocation(this.p4nr, 'uTexelSize'), 1.0 / w, 1.0 / h);
      gl.uniform1f(gl.getUniformLocation(this.p4nr, 'uNR'), params.noiseReduction);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      curIdx = nextIdx;
    }

    if (skinVal > 0.5) {
      const nextIdx = (curIdx + 1) % 3;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[nextIdx]);
      gl.useProgram(this.p4skin);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.fboTexs[curIdx]);
      gl.uniform1i(gl.getUniformLocation(this.p4skin, 'uInput'), 0);
      gl.uniform2f(gl.getUniformLocation(this.p4skin, 'uTexelSize'), 1.0 / w, 1.0 / h);
      gl.uniform1f(gl.getUniformLocation(this.p4skin, 'uSmoothSkin'), skinVal);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      curIdx = nextIdx;
    }

    if (Math.abs(params.clarity) > 0.05) {
      const guidedTex = this._buildGuidedFilter(this.fboTexs[curIdx], 0.025, 0.018);
      gl.viewport(0, 0, w, h);
      const nextIdx = (curIdx + 1) % 3;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[nextIdx]);
      gl.useProgram(this.p4clarity);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.fboTexs[curIdx]);
      gl.uniform1i(gl.getUniformLocation(this.p4clarity, 'uInput'), 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, guidedTex);
      gl.uniform1i(gl.getUniformLocation(this.p4clarity, 'uGuided'), 1);
      gl.uniform1f(gl.getUniformLocation(this.p4clarity, 'uClarity'), params.clarity);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      curIdx = nextIdx;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(this.p4final);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fboTexs[curIdx]);
    gl.uniform1i(gl.getUniformLocation(this.p4final, 'uInput'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.origTex);
    gl.uniform1i(gl.getUniformLocation(this.p4final, 'uOriginal'), 1);
    gl.uniform2f(gl.getUniformLocation(this.p4final, 'uTexelSize'), 1.0 / w, 1.0 / h);
    gl.uniform2f(gl.getUniformLocation(this.p4final, 'uImageSize'), w, h);
    gl.uniform1f(gl.getUniformLocation(this.p4final, 'uSharpness'), params.sharpness);
    gl.uniform1f(gl.getUniformLocation(this.p4final, 'uGrain'), grainVal);
    gl.uniform1f(gl.getUniformLocation(this.p4final, 'uGrainSize'), grainSizeVal);
    gl.uniform1f(gl.getUniformLocation(this.p4final, 'uSplitPos'), splitPos);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /**
   * Computes RGB + Luminance histogram (64 bins) from the rendered canvas.
   */
  computeHistogram(bins = 64) {
    const { gl } = this;
    const w = this.width;
    const h = this.height;
    if (w < 2 || h < 2) return null;

    // Sample a clean grid of pixels via readPixels on a downscaled offscreen 2D canvas
    // or directly from WebGL canvas
    const temp = document.createElement('canvas');
    temp.width = 128;
    temp.height = 128;
    const ctx = temp.getContext('2d');
    ctx.drawImage(this.canvas, 0, 0, 128, 128);
    const { data } = ctx.getImageData(0, 0, 128, 128);

    const rHist = new Uint32Array(bins);
    const gHist = new Uint32Array(bins);
    const bHist = new Uint32Array(bins);
    const lHist = new Uint32Array(bins);

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const l = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
      rHist[(r * bins) >> 8]++;
      gHist[(g * bins) >> 8]++;
      bHist[(b * bins) >> 8]++;
      lHist[(l * bins) >> 8]++;
    }
    return { r: rHist, g: gHist, b: bHist, l: lHist, bins };
  }

  async exportJpegBlob(params, quality = 0.94) {
    // Render cleanly without split line
    this.render(params, -1.0);
    return new Promise((resolve) => {
      this.canvas.toBlob((blob) => resolve(blob), 'image/jpeg', quality);
    });
  }
}
