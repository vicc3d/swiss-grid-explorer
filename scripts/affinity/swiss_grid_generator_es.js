/**
 * name: swiss_grid_generator_es
 * description: Parametric grid generator for Affinity Designer, Publisher, and Photo (Spanish UI). Supports columns, rows, margins, gutter, iconic presets, harmonic ratio mode, artboard targeting, and mm/cm/in/px units.
 * version: 1.4.0
 * author: Victor Crespo (3dvic.com, github.com/vicc3d)
 * contributors: olliollio (analog digitalagentur) for artboard targeting and readout unit support
 */
'use strict';

const { Document } = require('/document');
const { Dialog, DialogResult } = require('/dialog');
const { UnitType } = require('/units');
const { DocumentCommand, CompoundCommandBuilder } = require('/commands');

const VERSION = 'v1.4';

const RATIO_VALUES = [1.618, 1.414, 1.5, 1.333, 1.25, 2];

const UI = {
  dialogTitle: 'Swiss Grid Explorer',
  wholeDocument: 'Documento completo',
  artboardFallback: 'Artboard',
  artboardWarnLines: [
    'Este documento tiene artboards, pero no hay ninguno seleccionado.',
    'Selecciona el artboard donde quieres la retícula y ejecuta el script de nuevo.',
    'Affinity asocia las guías nuevas al artboard activo, por lo que la retícula debe crearse sobre el seleccionado.',
  ],
  grpTarget: 'Destino',
  lblArtboard: 'Artboard',
  grpUnits: 'Unidades',
  lblReadoutUnit: 'Unidad de lectura',
  grpGrid: 'Retícula',
  lblColumns: 'Columnas',
  lblRows: 'Filas',
  lblMargins: 'Márgenes',
  lblGutter: 'Medianil',
  grpGenerate: 'Generar',
  chkOuterMargins: 'Márgenes exteriores',
  chkInnerGuides: 'Guías interiores',
  chkBaselineGrid: 'Retícula base',
  lblBaselineSpacing: 'Espaciado base',
  grpPresets: 'Retículas icónicas',
  lblPreset: 'Preset',
  presetOptions: [
    'Ninguno',
    'Brockmann  8x8',
    'Gerstner   6x6',
    'Vignelli   3x4',
    'Tschichold 2x3',
    'Digital 12',
    'Slides 4x3',
  ],
  grpHarmonic: 'Modo armónico',
  chkHarmonicLink: 'Vincular margen y medianil',
  lblRatio: 'Proporción',
  ratioOptions: [
    'Phi - Áurea (1.618)',
    'sqrt(2) (1.414)',
    'Quinta - 3:2 (1.5)',
    'Cuarta - 4:3 (1.333)',
    'Tercera mayor - 5:4 (1.25)',
    'Octava - 2:1 (2.0)',
  ],
  lblBaseUnit: 'Unidad base',
  grpCalculated: 'Módulo calculado',
  lblSize: 'Tamaño',
  lblModRatio: 'Proporción',
  lblTotal: 'Total',
  unitModules: 'módulos',
  errMarginsTooLarge: 'Márgenes excesivos',
};

const doc = Document.current;
if (!doc) {
  console.log('[Swiss Grid] No document open.');
} else {

  const dpi = doc.dpi;
  const conv = doc.unitValueConverter;

  // All internal geometry is computed in pixels, while input defaults, rounding
  // steps, and readouts adapt to the active unit. Point is excluded because
  // getConversionFactor between Pixel and Point returns 1 regardless of DPI.
  const UNIT_DEFS = [
    {
      name: 'mm',
      type: UnitType.Millimetre,
      sdkName: 'Millimetre',
      dec: 2,
      snap: 0.5,
      defaults: { margin: 12, gutter: 4, baseline: 5, harmBase: 8, minBase: 0.5 },
    },
    {
      name: 'cm',
      type: UnitType.Centimetre,
      sdkName: 'Centimetre',
      dec: 3,
      snap: 0.05,
      defaults: { margin: 1.2, gutter: 0.4, baseline: 0.5, harmBase: 0.8, minBase: 0.05 },
    },
    {
      name: 'in',
      type: UnitType.Inch,
      sdkName: 'Inch',
      dec: 3,
      snap: 0.05,
      defaults: { margin: 0.5, gutter: 0.15, baseline: 0.2, harmBase: 0.25, minBase: 0.02 },
    },
    {
      name: 'px',
      type: UnitType.Pixel,
      sdkName: 'Pixel',
      dec: 0,
      snap: 1,
      defaults: { margin: 48, gutter: 16, baseline: 20, harmBase: 32, minBase: 1 },
    },
  ];

  for (const u of UNIT_DEFS) {
    u.pxTo = conv.getConversionFactor(UnitType.Pixel, u.type);
    u.toPx = conv.getConversionFactor(u.type, UnitType.Pixel);
    u.snapPx = u.snap * u.toPx;
  }

  // Match the document unit directly against the SDK enum or its string name,
  // falling back to millimetres if the document uses another unit such as points.
  function detectUnitIndex(docUnits) {
    if (docUnits != null) {
      const directIdx = UNIT_DEFS.findIndex(u =>
        u.type === docUnits ||
        (u.type && docUnits.value !== undefined && u.type.value === docUnits.value)
      );
      if (directIdx >= 0) return directIdx;

      const raw = String(docUnits).trim().toLowerCase();
      const strIdx = UNIT_DEFS.findIndex(u =>
        raw === u.name || raw.startsWith(u.sdkName.toLowerCase())
      );
      if (strIdx >= 0) return strIdx;
    }
    return 0;
  }

  const unitDefaultIdx = detectUnitIndex(doc.units);
  let U = UNIT_DEFS[unitDefaultIdx];
  function fmt(px) { return (px * U.pxTo).toFixed(U.dec); }

  // UnitValueEditor display units are fixed at creation time because the SDK
  // exposes units as read-only. Setting them to the detected document unit lets
  // users work natively in mm, cm, in, or px, while the readout dropdown can
  // still switch calculated measurements live.
  const fieldUnitDef = UNIT_DEFS[unitDefaultIdx];
  const FIELD_UNIT = fieldUnitDef.type;
  const STEP_PX = fieldUnitDef.snapPx;

  function snapToStep(px) {
    return Math.round(px / STEP_PX) * STEP_PX;
  }

  // Guides use absolute spread coordinates, and Affinity assigns guide ownership
  // to whichever artboard currently has UI focus. Because the SDK cannot change
  // artboard focus programmatically, we derive the target from the current
  // selection so guide positions and ownership always match.
  // Checking artboardInterface.isArtboardEnabled reliably identifies artboard
  // nodes when walking up from a selected child object.
  function findSelectedArtboard() {
    const sel = doc.selection;
    if (!sel || sel.length === 0) return null;
    for (let i = 0; i < sel.length; i++) {
      let node = null;
      try { node = sel.at(i).node; } catch (e) { continue; }
      let depth = 0;
      while (node && depth < 12) {
        const ai = node.artboardInterface;
        if (ai && ai.isArtboardEnabled === true) {
          const box = ai.spreadBaseBox;
          const desc = (ai.description && String(ai.description).trim())
            ? String(ai.description).trim()
            : UI.artboardFallback;
          return { x: box.x, y: box.y, w: box.width, h: box.height, desc: desc };
        }
        node = node.parent;
        depth++;
      }
    }
    return null;
  }

  const hasArtboards = !!(doc.hasArtboards && doc.artboards && doc.artboards.length);
  const selectedArtboard = hasArtboards ? findSelectedArtboard() : null;

  if (hasArtboards && !selectedArtboard) {
    const warn = Dialog.create(UI.dialogTitle + ' ' + VERSION);
    warn.initialWidth = 480;
    const wcol = warn.addColumn();
    const wgrp = wcol.addGroup('');
    for (const line of UI.artboardWarnLines) {
      const item = wgrp.addStaticText('', line);
      item.isFullWidth = true;
    }
    warn.runModal();
    console.log('[Swiss Grid] Aborted: document has artboards but none selected.');
    throw new Error('No artboard selected');
  }

  const TARGET = selectedArtboard || {
    x: 0, y: 0, w: doc.widthPixels, h: doc.heightPixels, desc: UI.wholeDocument,
  };

  const X = TARGET.x;
  const Y = TARGET.y;
  const W = TARGET.w;
  const H = TARGET.h;

  console.log(
    '[Swiss Grid] Target: ' + TARGET.desc + ' ('
    + fmt(W) + 'x' + fmt(H) + ' ' + U.name + ' @ ' + dpi + 'dpi)'
  );

  const PRESETS = [
    null,
    { cols: 8,  rows: 8,  marginR: 0.057, gutterR: 0.019 },
    { cols: 6,  rows: 6,  marginR: 0.048, gutterR: 0.024 },
    { cols: 3,  rows: 4,  marginR: 0.086, gutterR: 0.029 },
    { cols: 2,  rows: 3,  marginR: 0.119, gutterR: 0.038 },
    { cols: 12, rows: 1,  marginR: 0.067, gutterR: 0.022 },
    { cols: 4,  rows: 3,  marginR: 0.083, gutterR: 0.033 },
  ];

  const COL_OPTIONS = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 24, 32];
  const ROW_OPTIONS = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 32];

  const initMarginPx   = fieldUnitDef.defaults.margin   * fieldUnitDef.toPx;
  const initGutterPx   = fieldUnitDef.defaults.gutter   * fieldUnitDef.toPx;
  const initBaselinePx = fieldUnitDef.defaults.baseline * fieldUnitDef.toPx;
  const initHarmBasePx = fieldUnitDef.defaults.harmBase * fieldUnitDef.toPx;
  const minBasePx      = fieldUnitDef.defaults.minBase  * fieldUnitDef.toPx;

  // Helper to create unit editors consistently. Reassigning value works around
  // an Affinity SDK quirk where a null maximum resets the initial value to zero.
  function createUnitEditor(group, label, initialPx, minPx) {
    const editor = group.addUnitValueEditor(label, UnitType.Pixel, FIELD_UNIT, initialPx, minPx, null);
    editor.value = initialPx;
    try { editor.precision = fieldUnitDef.dec; } catch (e) {}
    return editor;
  }

  const dlg = Dialog.create(UI.dialogTitle + ' ' + VERSION);
  dlg.initialWidth = 620;
  try { dlg.isResizable = true; } catch (e) {}

  const col1 = dlg.addColumn();
  col1.widthProportion = 1;
  const col2 = dlg.addColumn();
  col2.widthProportion = 1;

  // Left column: target confirmation, readout unit, core grid dimensions, and guide toggles.
  const grpTarget = col1.addGroup(UI.grpTarget);
  grpTarget.addStaticText(UI.lblArtboard, TARGET.desc);

  const grpUnits = col1.addGroup(UI.grpUnits);
  const unitCombo = grpUnits.addComboBox(UI.lblReadoutUnit, UNIT_DEFS.map(u => u.name), unitDefaultIdx);

  const grpGrid   = col1.addGroup(UI.grpGrid);
  const colsCombo = grpGrid.addComboBox(UI.lblColumns, COL_OPTIONS.map(String), COL_OPTIONS.indexOf(8));
  const rowsCombo = grpGrid.addComboBox(UI.lblRows,    ROW_OPTIONS.map(String), ROW_OPTIONS.indexOf(8));
  const margEdit  = createUnitEditor(grpGrid, UI.lblMargins, initMarginPx, 0);
  const guttEdit  = createUnitEditor(grpGrid, UI.lblGutter,  initGutterPx, 0);

  const grpOpts  = col1.addGroup(UI.grpGenerate);
  const chkOuter = grpOpts.addCheckBox(UI.chkOuterMargins, true);
  chkOuter.isFullWidth = true;
  const chkInner = grpOpts.addCheckBox(UI.chkInnerGuides, true);
  chkInner.isFullWidth = true;
  const chkBase  = grpOpts.addCheckBox(UI.chkBaselineGrid, false);
  chkBase.isFullWidth = true;
  const baseEdit = createUnitEditor(grpOpts, UI.lblBaselineSpacing, initBaselinePx, minBasePx);
  baseEdit.isEnabled = false;

  // Right column: historical presets, harmonic ratio mode, and calculated module readout.
  // Making checkboxes full width prevents Affinity from confining them to the narrow
  // right subcolumn where multi-word labels wrap and clip vertically.
  const grpPresets  = col2.addGroup(UI.grpPresets);
  const presetCombo = grpPresets.addComboBox(UI.lblPreset, UI.presetOptions, 0);

  const grpHarmonic = col2.addGroup(UI.grpHarmonic);
  const chkHarmonic = grpHarmonic.addCheckBox(UI.chkHarmonicLink, false);
  chkHarmonic.isFullWidth = true;
  const ratioCombo = grpHarmonic.addComboBox(UI.lblRatio, UI.ratioOptions, 0);
  ratioCombo.isEnabled = false;
  const harmBaseEdit = createUnitEditor(grpHarmonic, UI.lblBaseUnit, initHarmBasePx, minBasePx);
  harmBaseEdit.isEnabled = false;

  const grpInfo   = col2.addGroup(UI.grpCalculated);
  const infoSize  = grpInfo.addStaticText(UI.lblSize,     '-');
  const infoRatio = grpInfo.addStaticText(UI.lblModRatio, '-');
  const infoCnt   = grpInfo.addStaticText(UI.lblTotal,    '-');

  function getCols() { return COL_OPTIONS[colsCombo.selectedIndex]; }
  function getRows() { return ROW_OPTIONS[rowsCombo.selectedIndex]; }

  function syncUnit() {
    U = UNIT_DEFS[unitCombo.selectedIndex] || UNIT_DEFS[0];
  }

  function updateInfo() {
    const cols = getCols(), rows = getRows();
    const m = margEdit.value, g = guttEdit.value;
    const modW = (W - 2 * m - (cols - 1) * g) / cols;
    const modH = (H - 2 * m - (rows - 1) * g) / rows;
    if (modW > 0 && modH > 0) {
      infoSize.text  = fmt(modW) + ' x ' + fmt(modH) + ' ' + U.name;
      infoRatio.text = (modW / modH).toFixed(3);
      infoCnt.text   = (cols * rows) + ' ' + UI.unitModules;
    } else {
      infoSize.text  = UI.errMarginsTooLarge;
      infoRatio.text = '-';
      infoCnt.text   = '-';
    }
  }

  function buildCmds() {
    const cols = getCols(), rows = getRows();
    const m = margEdit.value, g = guttEdit.value;
    const modW = (W - 2 * m - (cols - 1) * g) / cols;
    const modH = (H - 2 * m - (rows - 1) * g) / rows;
    if (modW <= 0 || modH <= 0) return null;

    // Guide coordinates live in document space, so each position is offset by
    // the target frame origin (X for vertical guides, Y for horizontal guides).
    const cmds = [];
    if (chkOuter.value) {
      cmds.push(DocumentCommand.createAddGuide(false, X + m));
      cmds.push(DocumentCommand.createAddGuide(false, X + W - m));
      cmds.push(DocumentCommand.createAddGuide(true,  Y + m));
      cmds.push(DocumentCommand.createAddGuide(true,  Y + H - m));
    }
    if (chkInner.value) {
      let x = m;
      for (let c = 0; c < cols - 1; c++) {
        x += modW; cmds.push(DocumentCommand.createAddGuide(false, X + x));
        x += g;    cmds.push(DocumentCommand.createAddGuide(false, X + x));
      }
      let y = m;
      for (let r = 0; r < rows - 1; r++) {
        y += modH; cmds.push(DocumentCommand.createAddGuide(true, Y + y));
        y += g;    cmds.push(DocumentCommand.createAddGuide(true, Y + y));
      }
    }
    if (chkBase.value && baseEdit.value > 0) {
      const step = baseEdit.value;
      let count = 0;
      for (let y = step; y < H && count < 300; y += step, count++) {
        cmds.push(DocumentCommand.createAddGuide(true, Y + y));
      }
    }
    return cmds;
  }

  // Remembers manual margin and gutter values before harmonic mode is enabled,
  // so turning it back off restores the previous manual settings.
  let lastHarmonicOn = false;
  let preHarmonicSnapshot = null;
  let applyingPreset = false;

  // Derives margin, gutter, and optional baseline spacing from a base unit and
  // a master ratio, matching the web app: gutter equals base, margin equals
  // base times ratio, and baseline equals base divided by ratio.
  function applyHarmonic() {
    const on = chkHarmonic.value;

    if (on && !lastHarmonicOn) {
      preHarmonicSnapshot = { margin: margEdit.value, gutter: guttEdit.value };
    } else if (!on && lastHarmonicOn) {
      // If a preset turned harmonic mode off, keep the preset's own values.
      if (preHarmonicSnapshot && !applyingPreset) {
        const cols = getCols(), rows = getRows();
        const fits = (m, g) =>
          (W - 2 * m - (cols - 1) * g) / cols > 0 &&
          (H - 2 * m - (rows - 1) * g) / rows > 0;
        let m = preHarmonicSnapshot.margin;
        let g = preHarmonicSnapshot.gutter;
        let attempts = 0;
        while (!fits(m, g) && attempts < 30) {
          m = snapToStep(m * 0.8);
          g = Math.max(STEP_PX, snapToStep(g * 0.8));
          attempts++;
        }
        margEdit.value = m;
        guttEdit.value = g;
      }
      preHarmonicSnapshot = null;
    }
    lastHarmonicOn = on;

    ratioCombo.isEnabled   = on;
    harmBaseEdit.isEnabled = on;
    margEdit.isEnabled     = !on;
    guttEdit.isEnabled     = !on;
    baseEdit.isEnabled     = chkBase.value && !on;
    if (!on) return;

    const cols = getCols(), rows = getRows();
    const r = RATIO_VALUES[ratioCombo.selectedIndex];
    const fits = (m, g) =>
      (W - 2 * m - (cols - 1) * g) / cols > 0 &&
      (H - 2 * m - (rows - 1) * g) / rows > 0;

    let base = harmBaseEdit.value;
    let m = snapToStep(base * r);
    let g = Math.max(STEP_PX, snapToStep(base));
    let attempts = 0;
    while (!fits(m, g) && attempts < 30) {
      base *= 0.85;
      m = snapToStep(base * r);
      g = Math.max(STEP_PX, snapToStep(base));
      attempts++;
    }

    margEdit.value = m;
    guttEdit.value = g;
    if (chkBase.value) {
      baseEdit.value = Math.max(minBasePx, snapToStep(base / r));
    }
  }

  // Tracks inputs that affect guide geometry. Switching the readout unit only
  // changes formatted text, so we skip rebuilding preview guides in that case.
  let lastGeomKey = null;
  function geomKey() {
    return [
      getCols(), getRows(),
      margEdit.value, guttEdit.value,
      chkOuter.value, chkInner.value, chkBase.value,
      baseEdit.value,
    ].join('|');
  }

  function runPreview() {
    syncUnit();
    applyHarmonic();

    const key = geomKey();
    if (key === lastGeomKey) {
      updateInfo();
      return;
    }
    lastGeomKey = key;

    doc.clearPreviews();
    const cmds = buildCmds();
    if (!cmds || cmds.length === 0) { updateInfo(); return; }
    const builder = CompoundCommandBuilder.create();
    for (const cmd of cmds) builder.addCommand(cmd);
    doc.executeCommand(builder.createCommand(), true);
    updateInfo();
  }

  function applyPreset(idx) {
    if (idx === 0) return;
    const p = PRESETS[idx];
    const minDim = Math.min(W, H);
    let m = snapToStep(minDim * p.marginR);
    let g = Math.max(STEP_PX, snapToStep(minDim * p.gutterR));
    for (let i = 0; i < 20; i++) {
      if ((W - 2 * m - (p.cols - 1) * g) / p.cols > 0 &&
          (H - 2 * m - (p.rows - 1) * g) / p.rows > 0) break;
      m = snapToStep(m * 0.8);
      g = Math.max(STEP_PX, snapToStep(g * 0.8));
    }
    // Selecting an iconic preset applies deliberate historical proportions,
    // so it turns off harmonic mode for this selection.
    chkHarmonic.value = false;
    const ci = COL_OPTIONS.indexOf(p.cols);
    const ri = ROW_OPTIONS.indexOf(p.rows);
    if (ci >= 0) colsCombo.selectedIndex = ci;
    if (ri >= 0) rowsCombo.selectedIndex = ri;
    margEdit.value = m;
    guttEdit.value = g;
  }

  chkBase.onValueChangedHandler = () => {
    baseEdit.isEnabled = chkBase.value && !chkHarmonic.value;
    runPreview();
  };

  presetCombo.onValueChangedHandler = () => {
    if (presetCombo.selectedIndex === 0) return;
    applyingPreset = true;
    applyPreset(presetCombo.selectedIndex);
    runPreview();
    applyingPreset = false;
  };

  dlg.onControlValueChangedHandler = () => {
    if (!applyingPreset) runPreview();
  };

  runPreview();

  const modalResult = dlg.runModal();
  const accepted = modalResult === DialogResult.Ok ||
    (modalResult && DialogResult.Ok && modalResult.value !== undefined && modalResult.value === DialogResult.Ok.value);

  if (accepted) {
    syncUnit();
    doc.clearPreviews();
    const cmds = buildCmds();
    if (cmds && cmds.length > 0) {
      const builder = CompoundCommandBuilder.create();
      for (const cmd of cmds) builder.addCommand(cmd);
      doc.executeCommand(builder.createCommand());
      const cols = getCols(), rows = getRows();
      const m = margEdit.value, g = guttEdit.value;
      const modW = fmt((W - 2 * m - (cols - 1) * g) / cols);
      const modH = fmt((H - 2 * m - (rows - 1) * g) / rows);
      console.log(
        '[Swiss Grid] OK ' + cmds.length + ' guides | '
        + cols + 'x' + rows + ' | module ' + modW + 'x' + modH + ' ' + U.name
        + ' | ' + TARGET.desc
      );
    }
  } else {
    doc.clearPreviews();
    console.log('[Swiss Grid] Cancelled.');
  }

}
