import { FILM_SIMULATIONS, BW_FILTERS } from './lut.js';
import { XT3Pipeline } from './pipeline.js';
import { createDefaultParams, loadPresets, savePresets } from './presets.js';
import { extractExifSegment, parseExifFromBuffer, preserveExifInJpegBlob } from './exif.js';
import { applyDR, applyToneCurve, effectiveTone } from './tone.js';

const el = (id) => document.getElementById(id);

const glCanvas = el('glCanvas');
const canvasFrame = el('canvasFrame');
const histCanvas = el('histCanvas');
const splitLine = el('splitLine');
const splitHandle = splitLine.querySelector('.split-handle');
const dropZone = el('dropZone');
const dropOverlay = el('dropOverlay');

const fileInput = el('fileInput');
const emptyFileInput = el('emptyFileInput');
const emptyState = el('emptyState');
const compareBtn = el('compareBtn');
const holdOrigBtn = el('holdOrigBtn');
const exportBtn = el('exportBtn');

const presetSelect = el('presetSelect');
const presetNameInput = el('presetNameInput');
const savePresetBtn = el('savePresetBtn');
const deletePresetBtn = el('deletePresetBtn');
const resetDefaultBtn = el('resetDefaultBtn');

const activeSimReadout = el('activeSimReadout');
const filmSimSelect = el('filmSimSelect');
const bwControls = el('bwControls');
const bwFilterSeg = el('bwFilterSeg');
const bwTintRange = el('bwTintRange');
const bwTintVal = el('bwTintVal');
const bwMgTintRange = el('bwMgTintRange');
const bwMgTintVal = el('bwMgTintVal');

const wbPresetSelect = el('wbPresetSelect');
const wbTempRow = el('wbTempRow');
const wbTempRange = el('wbTempRange');
const wbTempVal = el('wbTempVal');
const wbRVal = el('wbRVal');
const wbBVal = el('wbBVal');
const wbPad = el('wbPad');
const wbReticle = el('wbReticle');
const wbResetBtn = el('wbResetBtn');

const drModeSeg = el('drModeSeg');
const drPrioSeg = el('drPrioSeg');
const toneCurvePath = el('toneCurvePath');
const highlightRange = el('highlightRange');
const highlightVal = el('highlightVal');
const shadowRange = el('shadowRange');
const shadowVal = el('shadowVal');

const colorRange = el('colorRange');
const colorVal = el('colorVal');
const colorChromeSeg = el('colorChromeSeg');
const colorChromeBlueSeg = el('colorChromeBlueSeg');
const smoothSkinSeg = el('smoothSkinSeg');
const clarityRange = el('clarityRange');
const clarityVal = el('clarityVal');
const sharpnessRange = el('sharpnessRange');
const sharpnessVal = el('sharpnessVal');
const nrRange = el('nrRange');
const nrVal = el('nrVal');
const grainSeg = el('grainSeg');
const grainSizeRow = el('grainSizeRow');
const grainSizeSeg = el('grainSizeSeg');

const metaDims = el('metaDims');
const metaExif = el('metaExif');

const exifModal = el('exifModal');
const exifModalSubtitle = el('exifModalSubtitle');
const exifModalBody = el('exifModalBody');
const exifModalCloseBtn = el('exifModalCloseBtn');
const exifModalSkipSimBtn = el('exifModalSkipSimBtn');
const exifModalDoneBtn = el('exifModalDoneBtn');

let pipeline;
let presets = loadPresets();
let activePresetId = '';
let params = createDefaultParams();

let splitEnabled = false;
let splitPos = 0.5;
let holdingOriginal = false;
let currentFileName = 'photo.jpg';
let originalExifSegment = null;
let lastExifInfo = null;
let preImportParams = null;
let simulationAppliedOnImport = false;
let histRaf = 0;
let renderRaf = 0;

function formatSigned(v) {
  return v > 0 ? `+${v}` : `${v}`;
}

function buildSegmented(container, options, onSelect) {
  container.innerHTML = '';
  for (const opt of options) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'seg-btn';
    btn.textContent = opt.label;
    btn.dataset.value = String(opt.value);
    btn.setAttribute('role', 'radio');
    btn.addEventListener('click', () => onSelect(opt.value));
    container.appendChild(btn);
  }
}

function updateSegmented(container, activeValue) {
  for (const btn of container.children) {
    const isMatch = btn.dataset.value === String(activeValue);
    btn.setAttribute('aria-checked', isMatch ? 'true' : 'false');
  }
}

function refreshPresetDropdown() {
  presetSelect.innerHTML = '';
  const noneOpt = document.createElement('option');
  noneOpt.value = '';
  noneOpt.textContent = presets.length ? 'Select a saved preset...' : 'No saved presets';
  presetSelect.appendChild(noneOpt);

  for (const p of presets) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    presetSelect.appendChild(opt);
  }
  presetSelect.value = activePresetId;
  deletePresetBtn.hidden = !activePresetId;
}

function initUI() {
  for (const sim of FILM_SIMULATIONS) {
    const opt = document.createElement('option');
    opt.value = sim.id;
    opt.textContent = sim.label;
    filmSimSelect.appendChild(opt);
  }

  refreshPresetDropdown();

  buildSegmented(
    bwFilterSeg,
    BW_FILTERS.map((f) => ({ value: f.id, label: f.label })),
    (val) => {
      params.bwFilter = val;
      syncUIFromParams();
      scheduleRender(true);
    }
  );

  buildSegmented(
    drModeSeg,
    [
      { value: 'auto', label: 'Auto' },
      { value: 100, label: 'DR100%' },
      { value: 200, label: 'DR200%' },
      { value: 400, label: 'DR400%' },
    ],
    (val) => {
      params.drMode = val === 'auto' ? 'auto' : Number(val);
      syncUIFromParams();
      scheduleRender(true);
    }
  );

  buildSegmented(
    drPrioSeg,
    [
      { value: 'auto', label: 'Auto' },
      { value: 'off', label: 'Off' },
      { value: 'weak', label: 'Weak' },
      { value: 'strong', label: 'Strong' },
    ],
    (val) => {
      params.dRangePriority = val;
      syncUIFromParams();
      scheduleRender(true);
    }
  );

  buildSegmented(
    colorChromeSeg,
    [
      { value: 'off', label: 'Off' },
      { value: 'weak', label: 'Weak' },
      { value: 'strong', label: 'Strong' },
    ],
    (val) => {
      params.colorChrome = val;
      syncUIFromParams();
      scheduleRender(true);
    }
  );

  buildSegmented(
    colorChromeBlueSeg,
    [
      { value: 'off', label: 'Off' },
      { value: 'weak', label: 'Weak' },
      { value: 'strong', label: 'Strong' },
    ],
    (val) => {
      params.colorChromeBlue = val;
      syncUIFromParams();
      scheduleRender(true);
    }
  );

  buildSegmented(
    smoothSkinSeg,
    [
      { value: 'off', label: 'Off' },
      { value: 'weak', label: 'Weak' },
      { value: 'strong', label: 'Strong' },
    ],
    (val) => {
      params.smoothSkin = val;
      syncUIFromParams();
      scheduleRender(false);
    }
  );

  buildSegmented(
    grainSeg,
    [
      { value: 'off', label: 'Off' },
      { value: 'weak', label: 'Weak' },
      { value: 'strong', label: 'Strong' },
    ],
    (val) => {
      params.grainEffect = val;
      syncUIFromParams();
      scheduleRender(true);
    }
  );

  buildSegmented(
    grainSizeSeg,
    [
      { value: 'small', label: 'Small' },
      { value: 'large', label: 'Large' },
    ],
    (val) => {
      params.grainSize = val;
      syncUIFromParams();
      scheduleRender(false);
    }
  );
}

function updateToneCurveSvg() {
  const { drLevel, prio } = pipeline
    ? pipeline.resolveDynamicRange(params)
    : { drLevel: 1, prio: 0 };
  const { hi, sh } = effectiveTone({
    prio,
    hi: params.highlightTone,
    sh: params.shadowTone,
  });

  const pts = [];
  for (let i = 0; i <= 24; i++) {
    const x = i / 24;
    let y = applyDR(x, drLevel, prio);
    y = applyToneCurve(y, hi, sh);
    const sx = (x * 120).toFixed(1);
    const sy = ((1 - y) * 64).toFixed(1);
    pts.push(`${i === 0 ? 'M' : 'L'}${sx},${sy}`);
  }
  toneCurvePath.setAttribute('d', pts.join(' '));
}

function syncUIFromParams() {
  const simMeta = FILM_SIMULATIONS.find((s) => s.id === params.filmSim) || FILM_SIMULATIONS[0];
  activeSimReadout.textContent = simMeta.label;
  filmSimSelect.value = params.filmSim;

  const isBW = simMeta.isBW;
  bwControls.hidden = !isBW;
  updateSegmented(bwFilterSeg, params.bwFilter);
  bwTintRange.value = params.bwTint;
  bwTintVal.textContent = formatSigned(params.bwTint);
  bwMgTintRange.value = params.bwMgTint;
  bwMgTintVal.textContent = formatSigned(params.bwMgTint);

  wbPresetSelect.value = params.wbPreset;
  wbTempRow.hidden = params.wbPreset !== 'custom';
  wbTempRange.value = params.wbTemp;
  wbTempVal.textContent = `${params.wbTemp}K`;

  wbRVal.textContent = formatSigned(params.wbShiftR);
  wbBVal.textContent = formatSigned(params.wbShiftB);
  const px = ((params.wbShiftR + 9) / 18) * 100;
  const py = ((9 - params.wbShiftB) / 18) * 100;
  wbReticle.style.left = `${px}%`;
  wbReticle.style.top = `${py}%`;

  const prioLocked = params.dRangePriority !== 'off';
  updateSegmented(drModeSeg, params.drMode);
  for (const btn of drModeSeg.children) btn.disabled = prioLocked;
  updateSegmented(drPrioSeg, params.dRangePriority);

  highlightRange.disabled = prioLocked;
  shadowRange.disabled = prioLocked;
  highlightRange.value = params.highlightTone;
  highlightVal.textContent = prioLocked ? 'Auto' : formatSigned(params.highlightTone);
  shadowRange.value = params.shadowTone;
  shadowVal.textContent = prioLocked ? 'Auto' : formatSigned(params.shadowTone);
  updateToneCurveSvg();

  const monoLike = isBW || params.filmSim === 'sepia';
  colorRange.disabled = monoLike;
  colorRange.value = params.color;
  colorVal.textContent = monoLike ? '—' : formatSigned(params.color);
  updateSegmented(colorChromeSeg, params.colorChrome);
  updateSegmented(colorChromeBlueSeg, params.colorChromeBlue);
  updateSegmented(smoothSkinSeg, params.smoothSkin);

  clarityRange.value = params.clarity;
  clarityVal.textContent = formatSigned(params.clarity);
  sharpnessRange.value = params.sharpness;
  sharpnessVal.textContent = formatSigned(params.sharpness);
  nrRange.value = params.noiseReduction;
  nrVal.textContent = formatSigned(params.noiseReduction);
  updateSegmented(grainSeg, params.grainEffect);
  grainSizeRow.hidden = params.grainEffect === 'off';
  updateSegmented(grainSizeSeg, params.grainSize);
}

function updateSplitLinePosition() {
  if (!splitEnabled || holdingOriginal) {
    splitLine.hidden = true;
    return;
  }
  const frameRect = canvasFrame.getBoundingClientRect();
  const canvasRect = glCanvas.getBoundingClientRect();
  if (canvasRect.width < 2) return;

  splitLine.hidden = false;
  const leftPx = canvasRect.left - frameRect.left + canvasRect.width * splitPos;
  const topPx = canvasRect.top - frameRect.top;
  splitLine.style.left = `${leftPx}px`;
  splitLine.style.top = `${topPx}px`;
  splitLine.style.height = `${canvasRect.height}px`;
  splitHandle.setAttribute('aria-valuenow', String(Math.round(splitPos * 100)));
}

function drawHistogram() {
  if (!pipeline || !pipeline.sourceImage) return;
  const hist = pipeline.computeHistogram(64);
  if (!hist) return;

  const ctx = histCanvas.getContext('2d');
  const w = histCanvas.width;
  const h = histCanvas.height;
  ctx.clearRect(0, 0, w, h);

  let maxVal = 1;
  for (let i = 1; i < hist.bins - 1; i++) {
    maxVal = Math.max(maxVal, hist.r[i], hist.g[i], hist.b[i], hist.l[i]);
  }

  const drawChannel = (arr, color) => {
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let i = 0; i < hist.bins; i++) {
      const x = (i / (hist.bins - 1)) * w;
      const y = h - Math.min(1, arr[i] / maxVal) * (h - 6);
      ctx.lineTo(x, y);
    }
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  };

  ctx.globalCompositeOperation = 'screen';
  drawChannel(hist.r, 'rgba(239, 68, 68, 0.42)');
  drawChannel(hist.g, 'rgba(16, 185, 129, 0.42)');
  drawChannel(hist.b, 'rgba(59, 130, 246, 0.45)');
  ctx.globalCompositeOperation = 'source-over';
  drawChannel(hist.l, 'rgba(242, 244, 247, 0.16)');
}

function scheduleRender(withHistogram = false) {
  if (renderRaf) cancelAnimationFrame(renderRaf);
  renderRaf = requestAnimationFrame(() => {
    if (!pipeline || !pipeline.sourceImage) return;
    const activeSplit = holdingOriginal ? 1.0 : splitEnabled ? splitPos : -1.0;
    pipeline.render(params, activeSplit);
    updateSplitLinePosition();

    if (withHistogram) {
      if (histRaf) cancelAnimationFrame(histRaf);
      histRaf = requestAnimationFrame(drawHistogram);
    }
  });
}

const WB_PRESET_LABELS = {
  auto: 'Auto',
  auto_white: 'Auto (White Priority)',
  auto_ambience: 'Auto (Ambience Priority)',
  daylight: 'Daylight',
  shade: 'Shade',
  fl1: 'Fluorescent 1',
  fl2: 'Fluorescent 2',
  fl3: 'Fluorescent 3',
  incandescent: 'Incandescent',
  underwater: 'Underwater',
  custom: 'Color Temp (K)',
};

const capitalize = (v) => String(v).charAt(0).toUpperCase() + String(v).slice(1);

const RECIPE_FIELD_FORMATTERS = {
  filmSim: ['Film Simulation', (v) => FILM_SIMULATIONS.find((s) => s.id === v)?.label || v],
  bwFilter: ['B&W Filter', (v) => BW_FILTERS.find((f) => f.id === v)?.label || v],
  bwTint: ['Monochromatic WC', (v) => formatSigned(v)],
  bwMgTint: ['Monochromatic MG', (v) => formatSigned(v)],
  wbPreset: ['White Balance', (v) => WB_PRESET_LABELS[v] || v],
  wbTemp: ['Color Temp', (v) => `${v} K`],
  wbShiftR: ['WB Shift R', (v) => formatSigned(v)],
  wbShiftB: ['WB Shift B', (v) => formatSigned(v)],
  drMode: ['Dynamic Range', (v) => (v === 'auto' ? 'Auto' : `DR${v}`)],
  dRangePriority: ['D Range Priority', capitalize],
  highlightTone: ['Highlight Tone', (v) => formatSigned(v)],
  shadowTone: ['Shadow Tone', (v) => formatSigned(v)],
  color: ['Color', (v) => formatSigned(v)],
  colorChrome: ['Color Chrome Effect', capitalize],
  colorChromeBlue: ['Color Chrome FX Blue', capitalize],
  smoothSkin: ['Smooth Skin Effect', capitalize],
  clarity: ['Clarity', (v) => formatSigned(v)],
  sharpness: ['Sharpness', (v) => formatSigned(v)],
  noiseReduction: ['Noise Reduction', (v) => formatSigned(v)],
  grainEffect: ['Grain Effect', capitalize],
  grainSize: ['Grain Size', capitalize],
};

function formatExposureTime(val) {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) return null;
  if (val >= 1) return `${Number(val.toFixed(2))} s`;
  return `1/${Math.round(1 / val)} s`;
}

function buildExifSections(exifInfo) {
  if (!exifInfo) return [];
  const sections = [];

  const cameraRows = [];
  const addCameraRow = (label, val) => {
    if (val !== null && val !== undefined && val !== '') {
      cameraRows.push({ label, value: String(val) });
    }
  };

  addCameraRow('Make', exifInfo.make);
  addCameraRow('Model', exifInfo.model);
  addCameraRow('Lens', exifInfo.lensModel);
  if (typeof exifInfo.focalLength === 'number' && exifInfo.focalLength > 0) {
    addCameraRow('Focal Length', `${Number(exifInfo.focalLength.toFixed(1))} mm`);
  }
  if (typeof exifInfo.fNumber === 'number' && exifInfo.fNumber > 0) {
    addCameraRow('Aperture', `f/${Number(exifInfo.fNumber.toFixed(1))}`);
  }
  const shutter = formatExposureTime(exifInfo.exposureTime);
  if (shutter) addCameraRow('Shutter Speed', shutter);
  addCameraRow('ISO', exifInfo.iso);
  addCameraRow('Software', exifInfo.software);

  if (cameraRows.length > 0) {
    sections.push({ title: 'Camera & Exposure', rows: cameraRows });
  }

  if (exifInfo.recipe && typeof exifInfo.recipe === 'object') {
    const recipeRows = [];
    for (const [key, rawVal] of Object.entries(exifInfo.recipe)) {
      if (rawVal === null || rawVal === undefined || rawVal === '') continue;
      const spec = RECIPE_FIELD_FORMATTERS[key];
      const label = spec ? spec[0] : key;
      const value = spec ? spec[1](rawVal) : String(rawVal);
      recipeRows.push({ label, value: String(value) });
    }
    if (recipeRows.length > 0) {
      sections.push({ title: 'Fujifilm Recipe', rows: recipeRows });
    }
  }

  return sections;
}

function openExifModal(fileName, exifInfo) {
  const sections = buildExifSections(exifInfo);
  if (sections.length === 0) return;

  exifModalSubtitle.textContent = fileName || '';
  exifModalBody.innerHTML = '';

  for (const section of sections) {
    const wrap = document.createElement('section');
    const heading = document.createElement('h3');
    heading.className = 'exif-section-title';
    heading.textContent = section.title;
    wrap.appendChild(heading);

    const dl = document.createElement('dl');
    dl.className = 'exif-list';
    for (const row of section.rows) {
      const item = document.createElement('div');
      item.className = 'exif-row';
      const dt = document.createElement('dt');
      dt.textContent = row.label;
      const dd = document.createElement('dd');
      dd.textContent = row.value;
      item.append(dt, dd);
      dl.appendChild(item);
    }
    wrap.appendChild(dl);
    exifModalBody.appendChild(wrap);
  }

  exifModalSkipSimBtn.hidden = !simulationAppliedOnImport;
  exifModal.hidden = false;
  exifModalDoneBtn.focus();
}

function closeExifModal() {
  exifModal.hidden = true;
  simulationAppliedOnImport = false;
  preImportParams = null;
}

function loadImageElement(src, fileName, exifInfo = null) {
  const img = new Image();
  img.onload = () => {
    currentFileName = fileName;
    lastExifInfo = exifInfo;
    preImportParams = structuredClone(params);
    simulationAppliedOnImport = Boolean(exifInfo?.recipe);
    emptyState.hidden = true;
    glCanvas.hidden = false;
    pipeline.setImage(img);
    metaDims.textContent = `${img.naturalWidth} × ${img.naturalHeight} px`;
    if (exifInfo) {
      const parts = [];
      if (exifInfo.model) parts.push(exifInfo.model);
      if (exifInfo.focalLength) parts.push(`${Math.round(exifInfo.focalLength)}mm`);
      if (exifInfo.fNumber) parts.push(`f/${exifInfo.fNumber.toFixed(1)}`);
      if (exifInfo.iso) parts.push(`ISO ${exifInfo.iso}`);
      metaExif.textContent = parts.join('  ·  ');
      metaExif.classList.toggle('is-clickable', buildExifSections(exifInfo).length > 0);
      if (simulationAppliedOnImport) {
        params = { ...params, ...exifInfo.recipe };
        syncUIFromParams();
      }
      openExifModal(fileName, exifInfo);
    } else {
      metaExif.textContent = '';
      metaExif.classList.remove('is-clickable');
    }
    scheduleRender(true);
  };
  img.src = src;
}

async function handleFile(file) {
  if (!file) return;
  const buf = await file.arrayBuffer();
  originalExifSegment = extractExifSegment(buf);
  const exifInfo = parseExifFromBuffer(buf);
  const url = URL.createObjectURL(file);
  loadImageElement(url, file.name, exifInfo);
}

function bindEvents() {
  // Presets (arbitrary number)
  presetSelect.addEventListener('change', (e) => {
    const id = e.target.value;
    activePresetId = id;
    const found = presets.find((p) => p.id === id);
    if (found) {
      params = structuredClone(found.params);
      presetNameInput.value = found.name;
      syncUIFromParams();
      scheduleRender(true);
    } else {
      presetNameInput.value = '';
    }
    deletePresetBtn.hidden = !activePresetId;
  });

  savePresetBtn.addEventListener('click', () => {
    const name = presetNameInput.value.trim() || `Preset ${presets.length + 1}`;
    const existing = presets.find((p) => p.id === activePresetId && p.name === name);
    if (existing) {
      existing.params = structuredClone(params);
    } else {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      presets.push({ id, name, params: structuredClone(params) });
      activePresetId = id;
    }
    presetNameInput.value = name;
    savePresets(presets);
    refreshPresetDropdown();
    savePresetBtn.textContent = 'Saved';
    setTimeout(() => { savePresetBtn.textContent = 'Save'; }, 1000);
  });

  deletePresetBtn.addEventListener('click', () => {
    if (!activePresetId) return;
    presets = presets.filter((p) => p.id !== activePresetId);
    activePresetId = '';
    presetNameInput.value = '';
    savePresets(presets);
    refreshPresetDropdown();
  });

  resetDefaultBtn.addEventListener('click', () => {
    activePresetId = '';
    presetNameInput.value = '';
    params = createDefaultParams();
    refreshPresetDropdown();
    syncUIFromParams();
    scheduleRender(true);
  });

  filmSimSelect.addEventListener('change', (e) => {
    params.filmSim = e.target.value;
    syncUIFromParams();
    scheduleRender(true);
  });

  bwTintRange.addEventListener('input', (e) => {
    params.bwTint = Number(e.target.value);
    bwTintVal.textContent = formatSigned(params.bwTint);
    scheduleRender(true);
  });

  bwMgTintRange.addEventListener('input', (e) => {
    params.bwMgTint = Number(e.target.value);
    bwMgTintVal.textContent = formatSigned(params.bwMgTint);
    scheduleRender(true);
  });

  wbPresetSelect.addEventListener('change', (e) => {
    params.wbPreset = e.target.value;
    syncUIFromParams();
    scheduleRender(true);
  });

  wbTempRange.addEventListener('input', (e) => {
    params.wbTemp = Number(e.target.value);
    wbTempVal.textContent = `${params.wbTemp}K`;
    scheduleRender(true);
  });

  // 2D WB Shift Pad
  const updateWbFromPointer = (clientX, clientY) => {
    const rect = wbPad.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    params.wbShiftR = Math.round(nx * 18 - 9);
    params.wbShiftB = Math.round(9 - ny * 18);
    syncUIFromParams();
    scheduleRender(true);
  };

  let wbDragging = false;
  wbPad.addEventListener('pointerdown', (e) => {
    wbDragging = true;
    wbPad.setPointerCapture(e.pointerId);
    updateWbFromPointer(e.clientX, e.clientY);
  });
  wbPad.addEventListener('pointermove', (e) => {
    if (wbDragging) updateWbFromPointer(e.clientX, e.clientY);
  });
  wbPad.addEventListener('pointerup', () => { wbDragging = false; });
  wbPad.addEventListener('keydown', (e) => {
    let changed = false;
    if (e.key === 'ArrowRight') { params.wbShiftR = Math.min(9, params.wbShiftR + 1); changed = true; }
    if (e.key === 'ArrowLeft') { params.wbShiftR = Math.max(-9, params.wbShiftR - 1); changed = true; }
    if (e.key === 'ArrowUp') { params.wbShiftB = Math.min(9, params.wbShiftB + 1); changed = true; }
    if (e.key === 'ArrowDown') { params.wbShiftB = Math.max(-9, params.wbShiftB - 1); changed = true; }
    if (changed) {
      e.preventDefault();
      syncUIFromParams();
      scheduleRender(true);
    }
  });

  wbResetBtn.addEventListener('click', () => {
    params.wbShiftR = 0;
    params.wbShiftB = 0;
    syncUIFromParams();
    scheduleRender(true);
  });

  highlightRange.addEventListener('input', (e) => {
    params.highlightTone = Number(e.target.value);
    highlightVal.textContent = formatSigned(params.highlightTone);
    updateToneCurveSvg();
    scheduleRender(true);
  });

  shadowRange.addEventListener('input', (e) => {
    params.shadowTone = Number(e.target.value);
    shadowVal.textContent = formatSigned(params.shadowTone);
    updateToneCurveSvg();
    scheduleRender(true);
  });

  colorRange.addEventListener('input', (e) => {
    params.color = Number(e.target.value);
    colorVal.textContent = formatSigned(params.color);
    scheduleRender(true);
  });

  clarityRange.addEventListener('input', (e) => {
    params.clarity = Number(e.target.value);
    clarityVal.textContent = formatSigned(params.clarity);
    scheduleRender(false);
  });

  sharpnessRange.addEventListener('input', (e) => {
    params.sharpness = Number(e.target.value);
    sharpnessVal.textContent = formatSigned(params.sharpness);
    scheduleRender(false);
  });

  nrRange.addEventListener('input', (e) => {
    params.noiseReduction = Number(e.target.value);
    nrVal.textContent = formatSigned(params.noiseReduction);
    scheduleRender(false);
  });

  // File Open
  fileInput.addEventListener('change', (e) => {
    if (e.target.files?.[0]) handleFile(e.target.files[0]);
  });
  emptyFileInput.addEventListener('change', (e) => {
    if (e.target.files?.[0]) handleFile(e.target.files[0]);
  });

  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropOverlay.hidden = false;
  });
  dropZone.addEventListener('dragleave', (e) => {
    if (!dropZone.contains(e.relatedTarget)) dropOverlay.hidden = true;
  });
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropOverlay.hidden = true;
    if (e.dataTransfer?.files?.[0]) handleFile(e.dataTransfer.files[0]);
  });

  // Split Compare & Hold Original
  compareBtn.addEventListener('click', () => {
    splitEnabled = !splitEnabled;
    compareBtn.setAttribute('aria-pressed', splitEnabled ? 'true' : 'false');
    scheduleRender(false);
  });

  let splitDragging = false;
  const updateSplitFromClientX = (clientX) => {
    const rect = glCanvas.getBoundingClientRect();
    splitPos = Math.max(0.02, Math.min(0.98, (clientX - rect.left) / rect.width));
    scheduleRender(false);
  };
  splitHandle.addEventListener('pointerdown', (e) => {
    splitDragging = true;
    splitHandle.setPointerCapture(e.pointerId);
  });
  splitHandle.addEventListener('pointermove', (e) => {
    if (splitDragging) updateSplitFromClientX(e.clientX);
  });
  splitHandle.addEventListener('pointerup', () => { splitDragging = false; });

  const startHold = () => {
    holdingOriginal = true;
    holdOrigBtn.classList.add('is-active');
    scheduleRender(false);
  };
  const endHold = () => {
    if (!holdingOriginal) return;
    holdingOriginal = false;
    holdOrigBtn.classList.remove('is-active');
    scheduleRender(false);
  };
  holdOrigBtn.addEventListener('pointerdown', startHold);
  holdOrigBtn.addEventListener('pointerup', endHold);
  holdOrigBtn.addEventListener('pointerleave', endHold);

  // Export JPEG preserving original EXIF if present
  exportBtn.addEventListener('click', async () => {
    if (!pipeline || !pipeline.sourceImage) return;
    exportBtn.disabled = true;
    exportBtn.textContent = 'Exporting...';
    try {
      const rawBlob = await pipeline.exportJpegBlob(params, 0.94);
      const outBlob = await preserveExifInJpegBlob(rawBlob, originalExifSegment);
      const url = URL.createObjectURL(outBlob);
      const a = document.createElement('a');
      const base = currentFileName.replace(/\.[^.]+$/, '');
      a.href = url;
      a.download = `${base}-${params.filmSim}.jpg`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      exportBtn.disabled = false;
      exportBtn.textContent = 'Export JPEG';
      scheduleRender(false);
    }
  });

  window.addEventListener('resize', updateSplitLinePosition);

  exifModalCloseBtn.addEventListener('click', closeExifModal);
  exifModalSkipSimBtn.addEventListener('click', () => {
    if (simulationAppliedOnImport && preImportParams) {
      params = structuredClone(preImportParams);
      syncUIFromParams();
      scheduleRender(true);
    }
    closeExifModal();
  });
  exifModalDoneBtn.addEventListener('click', closeExifModal);
  exifModal.addEventListener('click', (e) => {
    if (e.target === exifModal) closeExifModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !exifModal.hidden) closeExifModal();
  });
  metaExif.addEventListener('click', () => {
    if (lastExifInfo) openExifModal(currentFileName, lastExifInfo);
  });
}

function boot() {
  try {
    pipeline = new XT3Pipeline(glCanvas);
  } catch (err) {
    metaDims.textContent = err.message;
    return;
  }
  initUI();
  syncUIFromParams();
  bindEvents();
}

boot();
