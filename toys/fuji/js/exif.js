/**
 * Pure-JS EXIF & Fujifilm MakerNote Parser + Original EXIF Preserver.
 */

const FUJI_FILM_MODE_MAP = {
  0x000: 'provia',
  0x100: 'provia',
  0x110: 'provia',
  0x120: 'astia',
  0x130: 'provia',
  0x200: 'velvia',
  0x300: 'provia',
  0x400: 'velvia',
  0x500: 'pro_neg_std',
  0x501: 'pro_neg_hi',
  0x600: 'classic_chrome',
  0x700: 'eterna',
  0x800: 'classic_neg',
  0x900: 'eterna_bleach',
  0xa00: 'nostalgic_neg',
  0xb00: 'reala_ace',
};

const FUJI_SATURATION_COLOR_MAP = {
  0x000: 0,
  0x080: 1,
  0x100: 2,
  0x0c0: 3,
  0x0e0: 4,
  0x180: -1,
  0x200: -2,
  0x400: -2,
  0x4c0: -3,
  0x4e0: -4,
};

const FUJI_SATURATION_MONO_MAP = {
  0x300: { filmSim: 'monochrome', bwFilter: 'std' },
  0x301: { filmSim: 'monochrome', bwFilter: 'r' },
  0x302: { filmSim: 'monochrome', bwFilter: 'ye' },
  0x303: { filmSim: 'monochrome', bwFilter: 'g' },
  0x310: { filmSim: 'sepia' },
  0x500: { filmSim: 'acros', bwFilter: 'std' },
  0x501: { filmSim: 'acros', bwFilter: 'r' },
  0x502: { filmSim: 'acros', bwFilter: 'ye' },
  0x503: { filmSim: 'acros', bwFilter: 'g' },
};

const FUJI_SHARPNESS_MAP = {
  0x00: -4,
  0x01: -3,
  0x02: -2,
  0x82: -1,
  0x03: 0,
  0x84: 1,
  0x04: 2,
  0x05: 3,
  0x06: 4,
};

const FUJI_NR_MAP = {
  0x000: 0,
  0x180: 1,
  0x100: 2,
  0x1c0: 3,
  0x1e0: 4,
  0x280: -1,
  0x200: -2,
  0x2c0: -3,
  0x2e0: -4,
};

const FUJI_WB_MAP = {
  0x000: 'auto',
  0x001: 'auto_white',
  0x002: 'auto_ambience',
  0x100: 'daylight',
  0x200: 'shade',
  0x300: 'fl1',
  0x301: 'fl2',
  0x302: 'fl3',
  0x400: 'incandescent',
  0x600: 'underwater',
  0xff0: 'custom',
};

function readStr(view, offset, len) {
  let out = '';
  for (let i = 0; i < len; i++) {
    const c = view.getUint8(offset + i);
    if (c === 0) break;
    out += String.fromCharCode(c);
  }
  return out.trim();
}

function readTagValue(view, tiffStart, entryOffset, le, type, count) {
  const typeSizes = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8 };
  const unitSize = typeSizes[type] || 1;
  const totalSize = unitSize * count;
  const valOffset = totalSize <= 4
    ? entryOffset + 8
    : tiffStart + view.getUint32(entryOffset + 8, le);

  if (valOffset + totalSize > view.byteLength) return null;

  if (type === 2) {
    return readStr(view, valOffset, count);
  }
  if (type === 3) {
    if (count === 1) return view.getUint16(valOffset, le);
    const arr = [];
    for (let i = 0; i < count; i++) arr.push(view.getUint16(valOffset + i * 2, le));
    return arr;
  }
  if (type === 4) {
    if (count === 1) return view.getUint32(valOffset, le);
    const arr = [];
    for (let i = 0; i < count; i++) arr.push(view.getUint32(valOffset + i * 4, le));
    return arr;
  }
  if (type === 6) {
    if (count === 1) return view.getInt8(valOffset);
    const arr = [];
    for (let i = 0; i < count; i++) arr.push(view.getInt8(valOffset + i));
    return arr;
  }
  if (type === 8) {
    if (count === 1) return view.getInt16(valOffset, le);
    const arr = [];
    for (let i = 0; i < count; i++) arr.push(view.getInt16(valOffset + i * 2, le));
    return arr;
  }
  if (type === 9) {
    if (count === 1) return view.getInt32(valOffset, le);
    const arr = [];
    for (let i = 0; i < count; i++) arr.push(view.getInt32(valOffset + i * 4, le));
    return arr;
  }
  if (type === 5) {
    const num = view.getUint32(valOffset, le);
    const den = view.getUint32(valOffset + 4, le);
    return den ? num / den : 0;
  }
  return { offset: valOffset, length: totalSize };
}

function parseIFD(view, tiffStart, ifdOffset, le) {
  const tags = {};
  const abs = tiffStart + ifdOffset;
  if (abs + 2 > view.byteLength) return tags;
  const count = view.getUint16(abs, le);
  for (let i = 0; i < count; i++) {
    const entry = abs + 2 + i * 12;
    if (entry + 12 > view.byteLength) break;
    const tag = view.getUint16(entry, le);
    const type = view.getUint16(entry + 2, le);
    const cnt = view.getUint32(entry + 4, le);
    tags[tag] = readTagValue(view, tiffStart, entry, le, type, cnt);
  }
  return tags;
}

/**
 * Extracts the raw APP1 EXIF segment bytes from a JPEG ArrayBuffer so it can be preserved verbatim.
 */
export function extractExifSegment(buffer) {
  const view = new DataView(buffer);
  if (view.byteLength < 12 || view.getUint16(0, false) !== 0xffd8) {
    return null;
  }
  let offset = 2;
  while (offset + 4 < view.byteLength) {
    const marker = view.getUint16(offset, false);
    if (marker === 0xffe1) {
      const len = view.getUint16(offset + 2, false);
      const header = readStr(view, offset + 4, 6);
      if (header === 'Exif' && offset + 2 + len <= view.byteLength) {
        return new Uint8Array(buffer.slice(offset, offset + 2 + len));
      }
      offset += 2 + len;
    } else if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) {
      break;
    } else {
      const len = view.getUint16(offset + 2, false);
      offset += 2 + len;
    }
  }
  return null;
}

export function decodeFujiRecipe(mnTags) {
  const recipe = {};
  if (!mnTags) return recipe;

  if (typeof mnTags[0x1401] === 'number' && FUJI_FILM_MODE_MAP[mnTags[0x1401]]) {
    recipe.filmSim = FUJI_FILM_MODE_MAP[mnTags[0x1401]];
  }
  if (typeof mnTags[0x1003] === 'number') {
    const sat = mnTags[0x1003];
    if (FUJI_SATURATION_MONO_MAP[sat]) {
      Object.assign(recipe, FUJI_SATURATION_MONO_MAP[sat]);
    } else if (sat in FUJI_SATURATION_COLOR_MAP) {
      recipe.color = FUJI_SATURATION_COLOR_MAP[sat];
    }
  }
  if (typeof mnTags[0x1402] === 'number') {
    const drs = mnTags[0x1402];
    if (drs === 0x0) {
      recipe.drMode = 'auto';
    } else if (typeof mnTags[0x1403] === 'number' && (mnTags[0x1403] === 100 || mnTags[0x1403] === 200 || mnTags[0x1403] === 400)) {
      recipe.drMode = mnTags[0x1403];
    } else if (drs === 0x100 || drs === 0x200 || drs === 0x201) {
      recipe.drMode = drs === 0x201 ? 400 : drs === 0x200 ? 200 : 100;
    }
  }
  if (typeof mnTags[0x1443] === 'number') {
    if (mnTags[0x1443] === 0) {
      recipe.dRangePriority = 'auto';
    } else if (mnTags[0x1443] === 1 && typeof mnTags[0x1445] === 'number') {
      recipe.dRangePriority = mnTags[0x1445] === 2 ? 'strong' : mnTags[0x1445] === 1 ? 'weak' : 'off';
    }
  }
  if (typeof mnTags[0x1041] === 'number') {
    const v = Math.round((-mnTags[0x1041] / 16) * 2) / 2;
    recipe.highlightTone = Math.max(-2, Math.min(4, v));
  }
  if (typeof mnTags[0x1040] === 'number') {
    const v = Math.round((-mnTags[0x1040] / 16) * 2) / 2;
    recipe.shadowTone = Math.max(-2, Math.min(4, v));
  }
  if (typeof mnTags[0x1001] === 'number' && mnTags[0x1001] in FUJI_SHARPNESS_MAP) {
    recipe.sharpness = FUJI_SHARPNESS_MAP[mnTags[0x1001]];
  }
  if (typeof mnTags[0x100e] === 'number' && mnTags[0x100e] in FUJI_NR_MAP) {
    recipe.noiseReduction = FUJI_NR_MAP[mnTags[0x100e]];
  }
  if (typeof mnTags[0x100f] === 'number') {
    recipe.clarity = Math.max(-5, Math.min(5, Math.round(mnTags[0x100f] / 1000)));
  }
  if (typeof mnTags[0x1002] === 'number' && mnTags[0x1002] in FUJI_WB_MAP) {
    recipe.wbPreset = FUJI_WB_MAP[mnTags[0x1002]];
    if (recipe.wbPreset === 'custom' && typeof mnTags[0x1005] === 'number') {
      const k = Math.round(mnTags[0x1005] / 100) * 100;
      recipe.wbTemp = Math.max(2500, Math.min(10000, k));
    }
  }
  if (typeof mnTags[0x1047] === 'number') {
    recipe.grainEffect = mnTags[0x1047] === 0x40 ? 'strong' : mnTags[0x1047] === 0x20 ? 'weak' : 'off';
  }
  if (typeof mnTags[0x104c] === 'number') {
    recipe.grainSize = mnTags[0x104c] === 32 ? 'large' : 'small';
  }
  if (typeof mnTags[0x1048] === 'number') {
    recipe.colorChrome = mnTags[0x1048] === 0x40 ? 'strong' : mnTags[0x1048] === 0x20 ? 'weak' : 'off';
  }
  if (typeof mnTags[0x104e] === 'number') {
    recipe.colorChromeBlue = mnTags[0x104e] === 0x40 ? 'strong' : mnTags[0x104e] === 0x20 ? 'weak' : 'off';
  }
  if (typeof mnTags[0x1049] === 'number') {
    recipe.bwTint = Math.max(-9, Math.min(9, mnTags[0x1049]));
  }
  if (typeof mnTags[0x104b] === 'number') {
    recipe.bwMgTint = Math.max(-9, Math.min(9, mnTags[0x104b]));
  }
  if (Array.isArray(mnTags[0x100a]) && mnTags[0x100a].length >= 2) {
    recipe.wbShiftR = Math.max(-9, Math.min(9, Math.round(mnTags[0x100a][0] / 20)));
    recipe.wbShiftB = Math.max(-9, Math.min(9, Math.round(mnTags[0x100a][1] / 20)));
  }
  return recipe;
}

/**
 * Parses standard EXIF + Fujifilm MakerNote from a JPEG ArrayBuffer.
 */
export function parseExifFromBuffer(buffer) {
  const view = new DataView(buffer);
  if (view.byteLength < 12 || view.getUint16(0, false) !== 0xffd8) {
    return null;
  }

  let offset = 2;
  while (offset + 4 < view.byteLength) {
    const marker = view.getUint16(offset, false);
    offset += 2;
    if (marker === 0xffe1) {
      const len = view.getUint16(offset, false);
      const header = readStr(view, offset + 2, 6);
      if (header === 'Exif') {
        const tiffStart = offset + 8;
        const endian = view.getUint16(tiffStart, false);
        const le = endian === 0x4949;
        const ifd0Offset = view.getUint32(tiffStart + 4, le);
        const ifd0 = parseIFD(view, tiffStart, ifd0Offset, le);

        const info = {
          make: ifd0[0x010f] || null,
          model: ifd0[0x0110] || null,
          software: ifd0[0x0131] || null,
          iso: null,
          fNumber: null,
          exposureTime: null,
          focalLength: null,
          lensModel: null,
          recipe: null,
        };

        if (typeof ifd0[0x8769] === 'number') {
          const exifIfd = parseIFD(view, tiffStart, ifd0[0x8769], le);
          info.iso = Array.isArray(exifIfd[0x8827]) ? exifIfd[0x8827][0] : exifIfd[0x8827] || null;
          info.fNumber = exifIfd[0x829d] || null;
          info.exposureTime = exifIfd[0x829a] || null;
          info.focalLength = exifIfd[0x920a] || null;
          info.lensModel = exifIfd[0xa434] || null;

          // Fujifilm MakerNote (0x927C)
          const mn = exifIfd[0x927c];
          if (mn && typeof mn.offset === 'number' && mn.length > 12) {
            const sig = readStr(view, mn.offset, 8);
            if (sig === 'FUJIFILM') {
              const mnStart = mn.offset;
              const mnIfdOffset = view.getUint32(mnStart + 8, true);
              const mnTags = parseIFD(view, mnStart, mnIfdOffset, true);
              const recipe = decodeFujiRecipe(mnTags);
              if (Object.keys(recipe).length > 0) {
                info.recipe = recipe;
              }
            }
          }
        }
        return info;
      }
      offset += len;
    } else if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) {
      break;
    } else {
      const len = view.getUint16(offset, false);
      offset += len;
    }
  }
  return null;
}

/**
 * Preserves the original EXIF APP1 segment (if present) into the exported JPEG Blob.
 */
export async function preserveExifInJpegBlob(jpegBlob, originalExifSegment) {
  if (!originalExifSegment || originalExifSegment.length < 12) {
    return jpegBlob;
  }
  const buf = await jpegBlob.arrayBuffer();
  const src = new Uint8Array(buf);
  if (src[0] !== 0xff || src[1] !== 0xd8) return jpegBlob;

  const out = new Uint8Array(src.length + originalExifSegment.length);
  out.set(src.subarray(0, 2), 0);
  out.set(originalExifSegment, 2);
  out.set(src.subarray(2), 2 + originalExifSegment.length);

  return new Blob([out], { type: 'image/jpeg' });
}
