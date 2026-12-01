/**
 * Neutral camera defaults & arbitrary user-defined preset storage.
 */

export const STORAGE_KEY = 'fuji_xt3_presets_v2';

export function createDefaultParams() {
  return {
    filmSim: 'provia',
    bwFilter: 'std',
    bwTint: 0,             // -9 to +9 (Warm/Cool WC)
    bwMgTint: 0,           // -9 to +9 (Magenta/Green MG)
    wbPreset: 'auto',      // auto, auto_white, auto_ambience, daylight, shade, fl1, fl2, fl3, incandescent, underwater, custom
    wbTemp: 5500,          // 2500K to 10000K
    wbShiftR: 0,           // -9 to +9 (Red-Cyan)
    wbShiftB: 0,           // -9 to +9 (Blue-Yellow)
    drMode: 100,           // 'auto', 100, 200, 400
    dRangePriority: 'off', // 'auto', 'off', 'weak', 'strong'
    highlightTone: 0,      // -2 to +4 (0.5 steps)
    shadowTone: 0,         // -2 to +4 (0.5 steps)
    color: 0,              // -4 to +4
    colorChrome: 'off',    // off, weak, strong
    colorChromeBlue: 'off', // off, weak, strong
    clarity: 0,            // -5 to +5
    smoothSkin: 'off',     // off, weak, strong
    sharpness: 0,          // -4 to +4
    noiseReduction: 0,     // -4 to +4
    grainEffect: 'off',    // off, weak, strong
    grainSize: 'small',    // small, large
  };
}

function snapTone(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(-2, Math.min(4, Math.round(n * 2) / 2));
}

function sanitizeParams(raw) {
  const p = { ...createDefaultParams(), ...(raw || {}) };
  p.highlightTone = snapTone(p.highlightTone);
  p.shadowTone = snapTone(p.shadowTone);
  if (p.drMode !== 'auto' && p.drMode !== 100 && p.drMode !== 200 && p.drMode !== 400) {
    p.drMode = 100;
  }
  if (p.dRangePriority !== 'auto' && p.dRangePriority !== 'off' && p.dRangePriority !== 'weak' && p.dRangePriority !== 'strong') {
    p.dRangePriority = 'off';
  }
  return p;
}

export function loadPresets() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed
        .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
        .map((p) => ({
          id: p.id,
          name: p.name.trim() || 'Untitled',
          params: sanitizeParams(p.params),
        }));
    }
  } catch {
    // Ignore malformed storage
  }
  return [];
}

export function savePresets(presets) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(presets));
  } catch {
    // Ignore storage quota errors
  }
}
