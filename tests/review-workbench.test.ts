import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bindingFromKeyboardEvent,
  DEFAULT_SHORTCUT_PREFERENCES,
  formatAriaKeyShortcuts,
  formatShortcutHint,
  formatShortcutTitle,
  matchesCharacterShortcutRelease,
  normalizeShortcutPreferences,
  plateCharacterShortcut,
  plateShortcutHelpItems,
  reviewShortcut,
  SHORTCUT_MODIFIER_PRESETS,
  validateCustomShortcutBinding,
  type ShortcutPreferences,
} from '../lib/review/shortcuts.ts';
import {
  groupedReviewIssues,
  reviewGroupForIssue,
} from '../lib/review/groups.ts';

void test('review keys cover playback, real-frame stepping, capture and trim without binding confirmation or submission', () => {
  for (const [key, action] of [
    [' ', 'play'],
    ['ArrowLeft', 'previous-frame'],
    ['ArrowRight', 'next-frame'],
    ['s', 'capture'],
    ['S', 'capture'],
    ['i', 'start'],
    ['o', 'end'],
  ])
    assert.equal(reviewShortcut({ key }), action);
  for (const key of [
    'Enter',
    'Escape',
    'Backspace',
    'Delete',
    'Tab',
    'n',
    'F5',
    'constructor',
    '__proto__',
  ]) {
    assert.equal(reviewShortcut({ key }), null, key);
  }
});

void test('text editing, overlays, composition and native shortcuts retain keyboard ownership', () => {
  for (const key of [' ', 'ArrowLeft', 'ArrowRight', 's', 'i', 'o']) {
    for (const flag of [
      'editing',
      'overlay',
      'isComposing',
      'ctrlKey',
      'altKey',
      'metaKey',
      'shiftKey',
      'defaultPrevented',
    ] as const) {
      assert.equal(
        reviewShortcut({ key, [flag]: true }),
        null,
        `${key} / ${flag}`,
      );
    }
  }
  assert.equal(
    reviewShortcut({ key: ' ', nativeSpace: true }),
    null,
    'focused buttons keep native activation',
  );
  assert.equal(
    reviewShortcut({ key: 's', nativeSpace: true }),
    'capture',
    'a click on a normal button does not disable later review keys',
  );
});

void test('holding a key cannot repeatedly capture images or rewrite trim boundaries', () => {
  for (const key of [' ', 's', 'i', 'o'])
    assert.equal(reviewShortcut({ key, repeat: true }), null);
  assert.equal(
    reviewShortcut({ key: 'ArrowLeft', repeat: true }),
    'previous-frame',
  );
  assert.equal(
    reviewShortcut({ key: 'ArrowRight', repeat: true }),
    'next-frame',
  );
});

void test('every missing review item belongs to exactly one panel and time/source issues remain reachable', () => {
  const issues = [
    { id: 'case-plate', label: '车牌' },
    { id: 'review-evidence', label: '截图' },
    { id: 'review-source', label: '素材' },
    { id: 'case-violationType', label: '行为' },
    { id: 'case-road', label: '道路' },
    { id: 'review-location', label: '坐标' },
    { id: 'reviewed-event-time', label: '时间' },
  ];
  const before = structuredClone(issues);
  const groups = groupedReviewIssues(issues);
  assert.deepEqual(
    groups.map((group) => [group.id, group.issues.length]),
    [
      ['evidence', 3],
      ['behavior', 1],
      ['location', 3],
    ],
  );
  assert.deepEqual(
    groups
      .flatMap((group) => group.issues)
      .sort((a, b) => a.id.localeCompare(b.id)),
    [...issues].sort((a, b) => a.id.localeCompare(b.id)),
  );
  assert.deepEqual(issues, before);
  assert.equal(reviewGroupForIssue('reviewed-event-time'), 'location');
  assert.equal(reviewGroupForIssue('case-violationCode'), 'behavior');
  assert.ok(
    groupedReviewIssues([]).every((group) => group.issues.length === 0),
  );
});

void test('inspector tabs wrap with arrows and support Home/End without taking unrelated keys', async () => {
  const { reviewGroupForKey } = await import('../lib/review/groups.ts');
  assert.equal(reviewGroupForKey('evidence', 'ArrowRight'), 'behavior');
  assert.equal(reviewGroupForKey('behavior', 'ArrowRight'), 'location');
  assert.equal(reviewGroupForKey('location', 'ArrowRight'), 'evidence');
  assert.equal(reviewGroupForKey('evidence', 'ArrowLeft'), 'location');
  assert.equal(reviewGroupForKey('location', 'Home'), 'evidence');
  assert.equal(reviewGroupForKey('evidence', 'End'), 'location');
  for (const key of ['Tab', 'Enter', ' ', 's', 'ArrowUp', 'ArrowDown'])
    assert.equal(reviewGroupForKey('behavior', key), null, key);
});

void test('disabling character shortcuts stops all twelve single-character keys while keeping non-character playback keys active', () => {
  const disabled: ShortcutPreferences = {
    mode: 'disabled',
    modifierPreset: 'alt+shift',
    customBindings: {},
  };

  for (const key of ['s', 'S', 'r', 'R', 'i', 'I', 'o', 'O']) {
    assert.equal(reviewShortcut({ key }, disabled), null, `review ${key}`);
  }
  for (const key of ['c', 'C', '=', '+', '-', '0', 'f', 'F', 'v', 'V', 'h', 'H']) {
    assert.equal(
      plateCharacterShortcut({ key }, disabled),
      null,
      `plate ${key}`,
    );
  }

  assert.equal(reviewShortcut({ key: ' ' }, disabled), 'play');
  assert.equal(reviewShortcut({ key: 'ArrowLeft' }, disabled), 'previous-frame');
  assert.equal(reviewShortcut({ key: 'ArrowRight' }, disabled), 'next-frame');
  assert.equal(reviewShortcut({ key: ' ', nativeSpace: true }, disabled), null);
});

void test('modifier-required presets gate all review and plate character shortcuts behind non-printable modifiers', () => {
  assert.deepEqual(
    SHORTCUT_MODIFIER_PRESETS.map((preset) => preset.value),
    ['alt+shift', 'ctrl+shift', 'ctrl'],
    'bare alt preset is excluded to avoid Alt+F/V/H browser menu conflicts',
  );

  const altShift: ShortcutPreferences = {
    mode: 'modifier',
    modifierPreset: 'alt+shift',
    customBindings: {},
  };
  const ctrlShift: ShortcutPreferences = {
    mode: 'modifier',
    modifierPreset: 'ctrl+shift',
    customBindings: {},
  };
  const ctrlOnly: ShortcutPreferences = {
    mode: 'modifier',
    modifierPreset: 'ctrl',
    customBindings: {},
  };

  for (const key of ['s', 'r', 'i', 'o']) {
    assert.equal(reviewShortcut({ key }, altShift), null, `unmodified ${key}`);
    assert.equal(
      reviewShortcut({ key, shiftKey: true }, altShift),
      null,
      `shift-only ${key}`,
    );
  }
  assert.equal(
    reviewShortcut({ key: 'S', code: 'KeyS', altKey: true, shiftKey: true }, altShift),
    'capture',
  );
  assert.equal(
    reviewShortcut({ key: 'R', code: 'KeyR', ctrlKey: true, shiftKey: true }, ctrlShift),
    'region',
  );
  assert.equal(
    reviewShortcut({ key: 'I', code: 'KeyI', ctrlKey: true, shiftKey: true }, ctrlShift),
    'start',
  );
  assert.equal(
    reviewShortcut({ key: 'O', code: 'KeyO', altKey: true, shiftKey: true }, altShift),
    'end',
  );

  for (const key of ['c', '=', '+', '-', '0', 'f', 'v', 'h']) {
    assert.equal(plateCharacterShortcut({ key }, ctrlShift), null, `unmodified ${key}`);
  }
  assert.equal(
    plateCharacterShortcut({ key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true }, ctrlShift),
    'compare',
  );
  assert.equal(
    plateCharacterShortcut({ key: '+', code: 'Equal', altKey: true, shiftKey: true }, altShift),
    'zoom-in',
  );
  assert.equal(
    plateCharacterShortcut({ key: '±', code: 'Equal', altKey: true, shiftKey: true }, altShift),
    'zoom-in',
    'macOS Option+Shift+= matches zoom-in in alt+shift mode',
  );
  assert.equal(
    plateCharacterShortcut({ key: '=', code: 'Equal', altKey: true }, altShift),
    null,
    'alt+shift mode still requires Shift for zoom-in',
  );
  assert.equal(
    plateCharacterShortcut({ key: '+', code: 'Equal', ctrlKey: true, shiftKey: true }, ctrlShift),
    'zoom-in',
  );
  assert.equal(
    plateCharacterShortcut({ key: '=', code: 'Equal', ctrlKey: true }, ctrlShift),
    null,
    'ctrl+shift mode still requires Shift for zoom-in',
  );
  assert.equal(
    plateCharacterShortcut({ key: '=', code: 'Equal', ctrlKey: true }, ctrlOnly),
    'zoom-in',
    'Ctrl+= matches zoom-in in ctrl mode',
  );
  assert.equal(
    plateCharacterShortcut({ key: '+', code: 'Equal', ctrlKey: true, shiftKey: true }, ctrlOnly),
    'zoom-in',
    'Ctrl++ (with Shift on US keyboards) matches zoom-in in ctrl mode',
  );
  assert.equal(
    plateCharacterShortcut({ key: '+', code: 'NumpadAdd', ctrlKey: true }, ctrlOnly),
    'zoom-in',
    'Ctrl+Numpad+ matches zoom-in in ctrl mode',
  );
  assert.equal(
    plateCharacterShortcut({ key: '-', code: 'Minus', ctrlKey: true, shiftKey: true }, ctrlShift),
    'zoom-out',
  );
  assert.equal(
    plateCharacterShortcut({ key: '0', code: 'Digit0', altKey: true, shiftKey: true }, altShift),
    'zoom-reset',
  );
  assert.equal(
    plateCharacterShortcut({ key: 'F', code: 'KeyF', ctrlKey: true, shiftKey: true }, ctrlShift),
    'focus-selection',
  );
  assert.equal(
    plateCharacterShortcut({ key: 'V', code: 'KeyV', altKey: true, shiftKey: true }, altShift),
    'tool-select',
  );
  assert.equal(
    plateCharacterShortcut({ key: 'H', code: 'KeyH', ctrlKey: true, shiftKey: true }, ctrlShift),
    'tool-pan',
  );
});

void test('macOS Option shortcuts match via event.code even when event.key produces special or dead characters, and ignore composing', () => {
  const altShiftMode: ShortcutPreferences = {
    mode: 'modifier',
    modifierPreset: 'alt+shift',
    customBindings: {},
  };
  const customAltMode: ShortcutPreferences = {
    mode: 'modifier',
    modifierPreset: 'alt+shift',
    customBindings: {
      capture: { key: 's', code: 'KeyS', alt: true },
      start: { key: 'i', code: 'KeyI', alt: true },
      'zoom-reset': { key: '0', code: 'Digit0', alt: true },
    },
  };

  assert.equal(
    reviewShortcut({ key: 'ß', code: 'KeyS', altKey: true }, customAltMode),
    'capture',
  );
  assert.equal(
    reviewShortcut({ key: 'Dead', code: 'KeyI', altKey: true }, customAltMode),
    'start',
  );
  assert.equal(
    reviewShortcut({ key: 'Í', code: 'KeyS', altKey: true, shiftKey: true }, altShiftMode),
    'capture',
  );
  assert.equal(
    plateCharacterShortcut({ key: 'Ç', code: 'KeyC', altKey: true, shiftKey: true }, altShiftMode),
    'compare',
  );
  assert.equal(
    plateCharacterShortcut({ key: 'º', code: 'Digit0', altKey: true }, customAltMode),
    'zoom-reset',
  );
  assert.equal(
    plateCharacterShortcut({ key: 'Ï', code: 'KeyF', altKey: true, shiftKey: true }, altShiftMode),
    'focus-selection',
  );
  assert.equal(
    reviewShortcut(
      { key: 'ß', code: 'KeyS', altKey: true, isComposing: true },
      customAltMode,
    ),
    null,
  );
  assert.equal(
    plateCharacterShortcut(
      { key: 'Ç', code: 'KeyC', altKey: true, shiftKey: true, isComposing: true },
      altShiftMode,
    ),
    null,
  );
});

void test('custom per-action remapping validates modifiers, blocks Windows/Linux Alt menu keys, and routes review and plate actions', () => {
  assert.equal(
    validateCustomShortcutBinding({ key: 'k', code: 'KeyK' }).valid,
    false,
    'unmodified custom binding is rejected',
  );
  assert.equal(
    validateCustomShortcutBinding({ key: 'k', code: 'KeyK', shift: true }).valid,
    false,
    'shift-only custom binding is rejected',
  );
  assert.equal(
    validateCustomShortcutBinding({ key: 'f', code: 'KeyF', alt: true }).valid,
    false,
    'bare Alt+F conflicts with browser File menu',
  );
  assert.equal(
    validateCustomShortcutBinding({ key: 'f', code: 'KeyF', alt: true, shift: true }).valid,
    true,
  );

  const capturedMacOption = bindingFromKeyboardEvent({
    key: '˚',
    code: 'KeyK',
    altKey: true,
    shiftKey: true,
  });
  assert.deepEqual(capturedMacOption.binding, {
    key: 'k',
    code: 'KeyK',
    alt: true,
    shift: true,
  });
  assert.ok(
    bindingFromKeyboardEvent({ key: 's', code: 'KeyS', metaKey: true }).error,
    'Meta combinations are rejected',
  );

  const customPrefs: ShortcutPreferences = {
    mode: 'modifier',
    modifierPreset: 'alt+shift',
    customBindings: {
      capture: { key: 'k', code: 'KeyK', ctrl: true, shift: true },
      compare: { key: 'p', code: 'KeyP', alt: true, shift: true },
      'zoom-in': { key: '=', code: 'Equal', ctrl: true },
    },
  };

  assert.equal(
    reviewShortcut({ key: 'S', code: 'KeyS', altKey: true, shiftKey: true }, customPrefs),
    null,
    'old binding no longer fires once remapped',
  );
  assert.equal(
    reviewShortcut({ key: 'K', code: 'KeyK', ctrlKey: true, shiftKey: true }, customPrefs),
    'capture',
  );
  assert.equal(
    plateCharacterShortcut({ key: '∏', code: 'KeyP', altKey: true, shiftKey: true }, customPrefs),
    'compare',
  );
  assert.equal(
    plateCharacterShortcut({ key: '+', code: 'Equal', ctrlKey: true, shiftKey: true }, customPrefs),
    'zoom-in',
    'custom Ctrl+= binding also matches Ctrl++ with Shift',
  );
  assert.equal(
    plateCharacterShortcut({ key: '=', code: 'Equal', ctrlKey: true }, customPrefs),
    'zoom-in',
  );
  assert.equal(
    matchesCharacterShortcutRelease('compare', { key: 'Alt' }, customPrefs),
    true,
  );
  assert.equal(
    matchesCharacterShortcutRelease('compare', { key: 'p', code: 'KeyP' }, customPrefs),
    true,
  );
  assert.equal(
    matchesCharacterShortcutRelease('compare', { key: 'c', code: 'KeyC' }, customPrefs),
    false,
  );
});

void test('shortcut formatting, aria-keyshortcuts, plate help items, and preference normalization stay synchronized', () => {
  assert.equal(formatShortcutHint('capture', DEFAULT_SHORTCUT_PREFERENCES), 'S');
  assert.equal(formatAriaKeyShortcuts('capture', DEFAULT_SHORTCUT_PREFERENCES), 'S');
  assert.equal(
    formatShortcutTitle('将当前画面设为起点', 'start', DEFAULT_SHORTCUT_PREFERENCES, '，按关键帧对齐'),
    '将当前画面设为起点 (I)，按关键帧对齐',
  );

  const disabled: ShortcutPreferences = {
    mode: 'disabled',
    modifierPreset: 'alt+shift',
    customBindings: {},
  };
  assert.equal(formatShortcutHint('capture', disabled), null);
  assert.equal(formatAriaKeyShortcuts('capture', disabled), undefined);
  assert.equal(formatAriaKeyShortcuts('zoom-in', disabled), undefined);
  assert.equal(
    formatShortcutTitle('将当前画面设为起点', 'start', disabled, '，按关键帧对齐'),
    '将当前画面设为起点，按关键帧对齐',
  );

  const disabledItems = plateShortcutHelpItems(disabled);
  assert.equal(disabledItems.find((i) => i.id === 'compare')?.keys, '已关闭');
  assert.equal(disabledItems.find((i) => i.id === 'zoom')?.keys, '已关闭');
  assert.equal(disabledItems.find((i) => i.id === 'space')?.keys, 'Space');

  const modifierPrefs: ShortcutPreferences = {
    mode: 'modifier',
    modifierPreset: 'ctrl+shift',
    customBindings: {
      capture: { key: 'k', code: 'KeyK', alt: true, shift: true },
    },
  };
  assert.equal(formatShortcutHint('capture', modifierPrefs), 'Alt+Shift+K');
  assert.equal(formatAriaKeyShortcuts('capture', modifierPrefs), 'Alt+Shift+K');
  assert.equal(formatShortcutHint('start', modifierPrefs), 'Ctrl+Shift+I');
  assert.equal(formatAriaKeyShortcuts('start', modifierPrefs), 'Control+Shift+I');

  const modifierItems = plateShortcutHelpItems(modifierPrefs);
  assert.equal(modifierItems.find((i) => i.id === 'compare')?.keys, 'Ctrl+Shift+C');
  assert.equal(
    modifierItems.find((i) => i.id === 'tools')?.keys,
    'Ctrl+Shift+V / Ctrl+Shift+H',
  );

  const normalized = normalizeShortcutPreferences({
    mode: 'modifier',
    modifierPreset: 'ctrl+shift',
    customBindings: {
      capture: { key: 'k', code: 'KeyK', alt: true, shift: true },
      start: { key: 'i', code: 'KeyI' }, // invalid: no modifier, must be dropped
      'focus-selection': { key: 'f', code: 'KeyF', alt: true }, // invalid: Alt+F menu conflict, must be dropped
    },
  });
  assert.equal(normalized.mode, 'modifier');
  assert.equal(normalized.modifierPreset, 'ctrl+shift');
  assert.deepEqual(normalized.customBindings, {
    capture: { key: 'k', code: 'KeyK', alt: true, shift: true },
  });

  const legacyAltNormalized = normalizeShortcutPreferences({
    mode: 'modifier',
    modifierPreset: 'alt',
    customBindings: {},
  });
  assert.equal(legacyAltNormalized.mode, 'modifier');
  assert.equal(
    legacyAltNormalized.modifierPreset,
    'alt+shift',
    'removed bare alt preset falls back to alt+shift',
  );
});
