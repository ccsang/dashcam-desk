export type ReviewCharacterShortcut = 'capture' | 'region' | 'start' | 'end';

export type ReviewShortcut =
  | 'play'
  | 'previous-frame'
  | 'next-frame'
  | ReviewCharacterShortcut;

export type PlateCharacterShortcut =
  | 'compare'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'
  | 'focus-selection'
  | 'tool-select'
  | 'tool-pan';

export type CharacterShortcutAction =
  | ReviewCharacterShortcut
  | PlateCharacterShortcut;

export type ShortcutScope = 'review' | 'plate';

export type ShortcutMode = 'default' | 'disabled' | 'modifier';

export type ShortcutModifierPreset = 'alt+shift' | 'ctrl+shift' | 'ctrl';

export interface CustomShortcutBinding {
  /** Normalized base key: lowercase ASCII letter ('a'-'z'), digit ('0'-'9'), or '=', '-' */
  key: string;
  /** Physical KeyboardEvent.code (e.g. 'KeyS', 'Digit0', 'Equal', 'Minus') */
  code: string;
  ctrl?: boolean;
  alt?: boolean;
  shift?: boolean;
}

export interface ShortcutPreferences {
  mode: ShortcutMode;
  modifierPreset: ShortcutModifierPreset;
  customBindings?: Partial<Record<CharacterShortcutAction, CustomShortcutBinding>>;
}

export interface CharacterShortcutDefinition {
  action: CharacterShortcutAction;
  scope: ShortcutScope;
  label: string;
  defaultKey: string;
  defaultCodes: readonly string[];
  extraKeys?: readonly string[];
  displayKey: string;
}

export interface ResolvedShortcutBinding {
  action: CharacterShortcutAction;
  scope: ShortcutScope;
  label: string;
  key: string;
  keys: readonly string[];
  codes: readonly string[];
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  /** True when the action is using its default unmodified binding in default mode. */
  isDefaultSingleKey: boolean;
  /** Compact human-readable label for KeyHint, title, and help lists. */
  display: string;
  /** WAI-ARIA aria-keyshortcuts value. */
  ariaKeyShortcuts: string;
}

export interface ShortcutKeyInput {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  repeat?: boolean;
  defaultPrevented?: boolean;
  editing?: boolean;
  overlay?: boolean;
  nativeSpace?: boolean;
}

export const DEFAULT_SHORTCUT_PREFERENCES: ShortcutPreferences = {
  mode: 'default',
  modifierPreset: 'alt+shift',
  customBindings: {},
};

export const SHORTCUT_MODIFIER_PRESETS: ReadonlyArray<{
  value: ShortcutModifierPreset;
  label: string;
  description: string;
}> = [
  { value: 'alt+shift', label: 'Alt + Shift', description: '推荐，避免与浏览器菜单冲突' },
  { value: 'ctrl+shift', label: 'Ctrl + Shift', description: '跨平台通用修饰键组合' },
  {
    value: 'ctrl',
    label: 'Ctrl',
    description: '使用 Control 修饰键触发（车牌框选缩放 Ctrl+=/-/0 将优先控制画布缩放）',
  },
];

export const CHARACTER_SHORTCUT_DEFS: ReadonlyArray<CharacterShortcutDefinition> = [
  {
    action: 'capture',
    scope: 'review',
    label: '截取当前帧',
    defaultKey: 's',
    defaultCodes: ['KeyS'],
    displayKey: 'S',
  },
  {
    action: 'region',
    scope: 'review',
    label: '框选补识别车牌',
    defaultKey: 'r',
    defaultCodes: ['KeyR'],
    displayKey: 'R',
  },
  {
    action: 'start',
    scope: 'review',
    label: '设为导出起点',
    defaultKey: 'i',
    defaultCodes: ['KeyI'],
    displayKey: 'I',
  },
  {
    action: 'end',
    scope: 'review',
    label: '设为导出终点',
    defaultKey: 'o',
    defaultCodes: ['KeyO'],
    displayKey: 'O',
  },
  {
    action: 'compare',
    scope: 'plate',
    label: '按住对比原图 1×',
    defaultKey: 'c',
    defaultCodes: ['KeyC'],
    displayKey: 'C',
  },
  {
    action: 'focus-selection',
    scope: 'plate',
    label: '聚焦并放大选区',
    defaultKey: 'f',
    defaultCodes: ['KeyF'],
    displayKey: 'F',
  },
  {
    action: 'tool-select',
    scope: 'plate',
    label: '切换到框选工具',
    defaultKey: 'v',
    defaultCodes: ['KeyV'],
    displayKey: 'V',
  },
  {
    action: 'tool-pan',
    scope: 'plate',
    label: '切换到拖动工具',
    defaultKey: 'h',
    defaultCodes: ['KeyH'],
    displayKey: 'H',
  },
  {
    action: 'zoom-in',
    scope: 'plate',
    label: '放大画面',
    defaultKey: '=',
    defaultCodes: ['Equal', 'NumpadAdd'],
    extraKeys: ['+'],
    displayKey: '+',
  },
  {
    action: 'zoom-out',
    scope: 'plate',
    label: '缩小画面',
    defaultKey: '-',
    defaultCodes: ['Minus', 'NumpadSubtract'],
    displayKey: '−',
  },
  {
    action: 'zoom-reset',
    scope: 'plate',
    label: '复位视图缩放',
    defaultKey: '0',
    defaultCodes: ['Digit0', 'Numpad0'],
    displayKey: '0',
  },
];

const DEF_BY_ACTION: Record<CharacterShortcutAction, CharacterShortcutDefinition> =
  Object.fromEntries(CHARACTER_SHORTCUT_DEFS.map((def) => [def.action, def])) as Record<
    CharacterShortcutAction,
    CharacterShortcutDefinition
  >;

const REVIEW_CHARACTER_ACTIONS: readonly ReviewCharacterShortcut[] = [
  'capture',
  'region',
  'start',
  'end',
];

const PLATE_CHARACTER_ACTIONS: readonly PlateCharacterShortcut[] = [
  'compare',
  'zoom-in',
  'zoom-out',
  'zoom-reset',
  'focus-selection',
  'tool-select',
  'tool-pan',
];

/** Standard Windows/Linux browser menu accelerators that conflict with bare Alt+<key>. */
const RESERVED_ALT_MENU_KEYS = new Set(['f', 'e', 'v', 'h', 'd']);

function isValidMode(value: unknown): value is ShortcutMode {
  return value === 'default' || value === 'disabled' || value === 'modifier';
}

function isValidModifierPreset(value: unknown): value is ShortcutModifierPreset {
  return value === 'alt+shift' || value === 'ctrl+shift' || value === 'ctrl';
}

function isPrintableAsciiShortcutKey(key: string): boolean {
  return /^[a-z0-9=+-]$/i.test(key);
}

function normalizeBaseKey(rawKey: string): string | null {
  if (rawKey === '+') return '=';
  if (/^[a-zA-Z]$/.test(rawKey)) return rawKey.toLowerCase();
  if (/^[0-9]$/.test(rawKey) || rawKey === '=' || rawKey === '-') return rawKey;
  return null;
}

function defaultCodeForKey(key: string): string | null {
  if (/^[a-z]$/.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  if (key === '=') return 'Equal';
  if (key === '-') return 'Minus';
  return null;
}

function keyFromCode(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return code.slice(6);
  if (code === 'Equal' || code === 'NumpadAdd') return '=';
  if (code === 'Minus' || code === 'NumpadSubtract') return '-';
  return null;
}

function extraCodesForCode(code: string): string[] {
  if (code === 'Equal') return ['Equal', 'NumpadAdd'];
  if (code === 'Minus') return ['Minus', 'NumpadSubtract'];
  if (code === 'Digit0') return ['Digit0', 'Numpad0'];
  return [code];
}

function displayKeyForBase(key: string): string {
  if (key === '=') return '+';
  if (key === '-') return '−';
  return key.toUpperCase();
}

function ariaKeyForBase(key: string): string {
  if (key === '=') return '=';
  if (key === '-') return '-';
  return key.toUpperCase();
}

function presetModifiers(preset: ShortcutModifierPreset): {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
} {
  switch (preset) {
    case 'alt+shift':
      return { ctrl: false, alt: true, shift: true };
    case 'ctrl+shift':
      return { ctrl: true, alt: false, shift: true };
    case 'ctrl':
      return { ctrl: true, alt: false, shift: false };
  }
}

export function validateCustomShortcutBinding(
  binding: CustomShortcutBinding,
): { valid: boolean; reason?: string } {
  const key = normalizeBaseKey(binding.key);
  if (!key) {
    return { valid: false, reason: '仅支持字母、数字或 + / - 作为基础键。' };
  }
  const expectedCode = defaultCodeForKey(key);
  const code = typeof binding.code === 'string' && binding.code ? binding.code : expectedCode;
  if (!code || !keyFromCode(code)) {
    return { valid: false, reason: '无法识别该按键的物理键位编码。' };
  }
  if (!binding.ctrl && !binding.alt) {
    return {
      valid: false,
      reason: '自定义快捷键必须包含 Ctrl 或 Alt 修饰键（不能仅使用单键或 Shift）。',
    };
  }
  if (binding.alt && !binding.ctrl && !binding.shift && RESERVED_ALT_MENU_KEYS.has(key)) {
    return {
      valid: false,
      reason: `Alt+${displayKeyForBase(key)} 与 Windows/Linux 浏览器菜单快捷键冲突，请改用 Alt+Shift 或 Ctrl+Shift。`,
    };
  }
  return { valid: true };
}

/** Capture a validated modifier-qualified binding from a KeyboardEvent during remapping. */
export function bindingFromKeyboardEvent(event: {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
  isComposing?: boolean;
}): { binding?: CustomShortcutBinding; error?: string } {
  if (event.isComposing) {
    return { error: '请先结束输入法组合后再录入快捷键。' };
  }
  if (event.metaKey) {
    return { error: '请使用 Ctrl 或 Alt（避免占用系统 Cmd / Win 快捷键）。' };
  }
  if (
    event.key === 'Control' ||
    event.key === 'Alt' ||
    event.key === 'Shift' ||
    event.key === 'Meta'
  ) {
    return {};
  }
  const keyFromPhysical = event.code ? keyFromCode(event.code) : null;
  const key =
    (event.altKey && keyFromPhysical) ||
    normalizeBaseKey(event.key) ||
    keyFromPhysical;
  if (!key) {
    return { error: '请按下字母、数字或 + / - 键，并同时按住 Ctrl 或 Alt。' };
  }
  const code = defaultCodeForKey(key) ?? event.code ?? '';
  const candidate: CustomShortcutBinding = {
    key,
    code,
    ...(event.ctrlKey ? { ctrl: true } : {}),
    ...(event.altKey ? { alt: true } : {}),
    ...(event.shiftKey ? { shift: true } : {}),
  };
  const validation = validateCustomShortcutBinding(candidate);
  if (!validation.valid) {
    return { error: validation.reason };
  }
  return { binding: candidate };
}

/** Safely parse and sanitize persisted shortcut preferences from storage or IPC. */
export function normalizeShortcutPreferences(raw: unknown): ShortcutPreferences {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_SHORTCUT_PREFERENCES, customBindings: {} };
  }
  const record = raw as Record<string, unknown>;
  const mode: ShortcutMode = isValidMode(record.mode)
    ? record.mode
    : DEFAULT_SHORTCUT_PREFERENCES.mode;
  const modifierPreset: ShortcutModifierPreset = isValidModifierPreset(record.modifierPreset)
    ? record.modifierPreset
    : DEFAULT_SHORTCUT_PREFERENCES.modifierPreset;
  const customBindings: Partial<Record<CharacterShortcutAction, CustomShortcutBinding>> = {};

  if (
    record.customBindings &&
    typeof record.customBindings === 'object' &&
    !Array.isArray(record.customBindings)
  ) {
    const entries = record.customBindings as Record<string, unknown>;
    for (const def of CHARACTER_SHORTCUT_DEFS) {
      const candidate = entries[def.action];
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue;
      const item = candidate as Record<string, unknown>;
      if (typeof item.key !== 'string') continue;
      const normalizedKey = normalizeBaseKey(item.key);
      if (!normalizedKey) continue;
      const code =
        typeof item.code === 'string' && keyFromCode(item.code)
          ? item.code
          : defaultCodeForKey(normalizedKey) ?? '';
      const binding: CustomShortcutBinding = {
        key: normalizedKey,
        code,
        ...(item.ctrl === true ? { ctrl: true } : {}),
        ...(item.alt === true ? { alt: true } : {}),
        ...(item.shift === true ? { shift: true } : {}),
      };
      if (validateCustomShortcutBinding(binding).valid) {
        customBindings[def.action] = binding;
      }
    }
  }

  return { mode, modifierPreset, customBindings };
}

function formatBindingDisplay(
  keyDisplay: string,
  modifiers: { ctrl: boolean; alt: boolean; shift: boolean },
): string {
  const parts: string[] = [];
  if (modifiers.ctrl) parts.push('Ctrl');
  if (modifiers.alt) parts.push('Alt');
  if (modifiers.shift) parts.push('Shift');
  parts.push(keyDisplay);
  return parts.join('+');
}

function formatBindingAria(
  baseKey: string,
  extraKeys: readonly string[] | undefined,
  modifiers: { ctrl: boolean; alt: boolean; shift: boolean },
): string {
  const prefixParts: string[] = [];
  if (modifiers.ctrl) prefixParts.push('Control');
  if (modifiers.alt) prefixParts.push('Alt');
  if (modifiers.shift) prefixParts.push('Shift');
  const prefix = prefixParts.length > 0 ? `${prefixParts.join('+')}+` : '';
  const allKeys = [ariaKeyForBase(baseKey), ...(extraKeys ?? [])];
  return allKeys.map((k) => `${prefix}${k}`).join(' ');
}

export function resolveShortcutBinding(
  action: CharacterShortcutAction,
  preferences: ShortcutPreferences = DEFAULT_SHORTCUT_PREFERENCES,
): ResolvedShortcutBinding | null {
  if (preferences.mode === 'disabled') return null;
  const def = DEF_BY_ACTION[action];

  if (preferences.mode === 'default') {
    const keys = [def.defaultKey, ...(def.extraKeys ?? [])];
    return {
      action,
      scope: def.scope,
      label: def.label,
      key: def.defaultKey,
      keys,
      codes: def.defaultCodes,
      ctrl: false,
      alt: false,
      shift: false,
      isDefaultSingleKey: true,
      display: def.displayKey,
      ariaKeyShortcuts: formatBindingAria(def.defaultKey, def.extraKeys, {
        ctrl: false,
        alt: false,
        shift: false,
      }),
    };
  }

  const custom = preferences.customBindings?.[action];
  if (custom && validateCustomShortcutBinding(custom).valid) {
    const key = normalizeBaseKey(custom.key) ?? def.defaultKey;
    const ctrl = Boolean(custom.ctrl);
    const alt = Boolean(custom.alt);
    const shift = Boolean(custom.shift);
    const extraKeys = key === '=' ? ['+'] : undefined;
    return {
      action,
      scope: def.scope,
      label: def.label,
      key,
      keys: [key, ...(extraKeys ?? [])],
      codes: extraCodesForCode(custom.code),
      ctrl,
      alt,
      shift,
      isDefaultSingleKey: false,
      display: formatBindingDisplay(displayKeyForBase(key), { ctrl, alt, shift }),
      ariaKeyShortcuts: formatBindingAria(key, extraKeys, { ctrl, alt, shift }),
    };
  }

  const mods = presetModifiers(preferences.modifierPreset);
  const keys = [def.defaultKey, ...(def.extraKeys ?? [])];
  return {
    action,
    scope: def.scope,
    label: def.label,
    key: def.defaultKey,
    keys,
    codes: def.defaultCodes,
    ctrl: mods.ctrl,
    alt: mods.alt,
    shift: mods.shift,
    isDefaultSingleKey: false,
    display: formatBindingDisplay(def.displayKey, mods),
    ariaKeyShortcuts: formatBindingAria(def.defaultKey, def.extraKeys, mods),
  };
}

export function formatShortcutHint(
  action: CharacterShortcutAction,
  preferences: ShortcutPreferences = DEFAULT_SHORTCUT_PREFERENCES,
): string | null {
  return resolveShortcutBinding(action, preferences)?.display ?? null;
}

export function formatAriaKeyShortcuts(
  action: CharacterShortcutAction,
  preferences: ShortcutPreferences = DEFAULT_SHORTCUT_PREFERENCES,
): string | undefined {
  return resolveShortcutBinding(action, preferences)?.ariaKeyShortcuts;
}

export function formatShortcutTitle(
  baseTitle: string,
  action: CharacterShortcutAction,
  preferences: ShortcutPreferences = DEFAULT_SHORTCUT_PREFERENCES,
  suffix = '',
): string {
  const hint = formatShortcutHint(action, preferences);
  return hint ? `${baseTitle} (${hint})${suffix}` : `${baseTitle}${suffix}`;
}

function matchesResolvedBinding(
  input: ShortcutKeyInput,
  binding: ResolvedShortcutBinding,
): boolean {
  if (input.metaKey) return false;
  const ctrl = Boolean(input.ctrlKey);
  const alt = Boolean(input.altKey);
  const shift = Boolean(input.shiftKey);

  if (ctrl !== binding.ctrl || alt !== binding.alt) return false;

  const normalizedKey = input.key.length === 1 ? input.key.toLowerCase() : input.key;
  // On US and similar layouts, typing '+' requires holding Shift with '='.
  // Relax the Shift check when the resolved binding's base key is '=' (displayed as '+') and
  // does not itself require Shift, so '+', 'Ctrl++', and custom 'Alt++' match while
  // 'ctrl+shift' and 'alt+shift' still strictly require Shift.
  // Note: In 'ctrl' mode, PlateRegionDialog calls event.preventDefault() on matched zoom-in,
  // zoom-out, and zoom-reset shortcuts (Ctrl+= / Ctrl++ / Ctrl+- / Ctrl+0) so they control
  // canvas zoom instead of browser page zoom while the dialog is open.
  const isShiftedPlusForEqualBinding =
    binding.key === '=' && !binding.shift && shift && normalizedKey === '+';

  if (!isShiftedPlusForEqualBinding && shift !== binding.shift) {
    return false;
  }

  if (binding.keys.includes(normalizedKey)) return true;

  // On macOS, Option (Alt) + key produces dead keys or special characters (e.g. Option+S -> 'ß',
  // Option+I -> 'Dead'). Fall back to physical event.code when Alt is held or event.key is non-ASCII.
  if (
    input.code &&
    binding.codes.includes(input.code) &&
    (alt || !isPrintableAsciiShortcutKey(input.key))
  ) {
    return true;
  }

  return false;
}

/** Resolve review playback & action shortcuts according to the shared shortcut preferences. */
export function reviewShortcut(
  input: ShortcutKeyInput,
  preferences: ShortcutPreferences = DEFAULT_SHORTCUT_PREFERENCES,
): ReviewShortcut | null {
  if (
    input.isComposing ||
    input.defaultPrevented ||
    input.editing ||
    input.overlay ||
    input.metaKey
  ) {
    return null;
  }

  // Non-character playback keys stay active regardless of the character-shortcut preference.
  if (!input.ctrlKey && !input.altKey && !input.shiftKey) {
    const nonCharacterKeys: Record<string, 'play' | 'previous-frame' | 'next-frame'> = {
      ' ': 'play',
      ArrowLeft: 'previous-frame',
      ArrowRight: 'next-frame',
    };
    const nonCharAction = Object.hasOwn(nonCharacterKeys, input.key)
      ? nonCharacterKeys[input.key]
      : undefined;
    if (nonCharAction) {
      if (nonCharAction === 'play' && input.nativeSpace) return null;
      if (input.repeat && nonCharAction === 'play') return null;
      return nonCharAction;
    }
  }

  if (preferences.mode === 'disabled' || input.repeat) return null;

  for (const action of REVIEW_CHARACTER_ACTIONS) {
    const binding = resolveShortcutBinding(action, preferences);
    if (binding && matchesResolvedBinding(input, binding)) {
      return action;
    }
  }

  return null;
}

export type ViewportZoomShortcut = 'zoom-in' | 'zoom-out' | 'zoom-reset';

const VIEWPORT_ZOOM_ACTIONS: readonly ViewportZoomShortcut[] = [
  'zoom-in',
  'zoom-out',
  'zoom-reset',
];

/** Resolve zoom/reset shortcuts on a focused viewport stage according to shared shortcut preferences. */
export function viewportZoomShortcut(
  input: ShortcutKeyInput,
  preferences: ShortcutPreferences = DEFAULT_SHORTCUT_PREFERENCES,
): ViewportZoomShortcut | null {
  if (
    preferences.mode === 'disabled' ||
    input.isComposing ||
    input.defaultPrevented ||
    input.editing ||
    input.overlay ||
    input.metaKey
  ) {
    return null;
  }

  for (const action of VIEWPORT_ZOOM_ACTIONS) {
    const binding = resolveShortcutBinding(action, preferences);
    if (binding && matchesResolvedBinding(input, binding)) {
      return action;
    }
  }

  return null;
}

/** Resolve plate region dialog character shortcuts according to the shared shortcut preferences. */
export function plateCharacterShortcut(
  input: ShortcutKeyInput,
  preferences: ShortcutPreferences = DEFAULT_SHORTCUT_PREFERENCES,
): PlateCharacterShortcut | null {
  if (
    preferences.mode === 'disabled' ||
    input.isComposing ||
    input.defaultPrevented ||
    input.editing ||
    input.overlay ||
    input.metaKey
  ) {
    return null;
  }

  for (const action of PLATE_CHARACTER_ACTIONS) {
    const binding = resolveShortcutBinding(action, preferences);
    if (!binding) continue;
    if (matchesResolvedBinding(input, binding)) {
      if (input.repeat && action === 'compare') return null;
      return action;
    }
  }

  return null;
}

/** Check whether a keyup event should release a hold-style character shortcut (such as compare). */
export function matchesCharacterShortcutRelease(
  action: CharacterShortcutAction,
  event: { key: string; code?: string },
  preferences: ShortcutPreferences = DEFAULT_SHORTCUT_PREFERENCES,
): boolean {
  const binding = resolveShortcutBinding(action, preferences);
  if (!binding) return true;
  if (
    (binding.alt && event.key === 'Alt') ||
    (binding.ctrl && event.key === 'Control') ||
    (binding.shift && event.key === 'Shift')
  ) {
    return true;
  }
  const normalizedKey = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (binding.keys.includes(normalizedKey)) return true;
  if (event.code && binding.codes.includes(event.code)) return true;
  return false;
}

/** Build the synchronized shortcut help list for PlateRegionDialog. */
export function plateShortcutHelpItems(
  preferences: ShortcutPreferences = DEFAULT_SHORTCUT_PREFERENCES,
): Array<{ id: string; keys: string; desc: string; disabled?: boolean }> {
  const compareHint = formatShortcutHint('compare', preferences);
  const focusHint = formatShortcutHint('focus-selection', preferences);
  const selectHint = formatShortcutHint('tool-select', preferences);
  const panHint = formatShortcutHint('tool-pan', preferences);
  const zoomInHint = formatShortcutHint('zoom-in', preferences);
  const zoomOutHint = formatShortcutHint('zoom-out', preferences);
  const zoomResetHint = formatShortcutHint('zoom-reset', preferences);

  const toolKeys =
    selectHint && panHint ? `${selectHint} / ${panHint}` : '已关闭';
  const zoomKeys =
    zoomInHint && zoomOutHint && zoomResetHint
      ? `${zoomInHint} / ${zoomOutHint} / ${zoomResetHint}`
      : '已关闭';

  return [
    { id: 'drag', keys: '拖动', desc: '框选车辆或车牌' },
    { id: 'enter', keys: 'Enter', desc: '填入首选车牌 / 识别' },
    {
      id: 'compare',
      keys: compareHint ?? '已关闭',
      desc: '按住对比原图 1×',
      disabled: !compareHint,
    },
    {
      id: 'focus-selection',
      keys: focusHint ?? '已关闭',
      desc: '聚焦并放大选区',
      disabled: !focusHint,
    },
    {
      id: 'tools',
      keys: toolKeys,
      desc: '切换框选 / 拖动',
      disabled: !selectHint && !panHint,
    },
    { id: 'space', keys: 'Space', desc: '按住临时拖动画布' },
    { id: 'arrows', keys: '方向键', desc: '微调选框（+Shift 加快）' },
    {
      id: 'zoom',
      keys: zoomKeys,
      desc: '缩放与复位视图',
      disabled: !zoomInHint && !zoomOutHint && !zoomResetHint,
    },
    { id: 'escape', keys: 'Esc', desc: '取消识别 / 清除选框' },
  ];
}

/** Keep text, sliders and keyboard-navigable controls independent of video keys. */
export function reviewShortcutContext(target: EventTarget | null) {
  const element = target instanceof Element ? target : null;
  return {
    editing: Boolean(
      element?.closest(
        'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="combobox"],[role="slider"],[role="tab"],[role="radio"],[role="listbox"],[role="menuitem"],[data-shortcut-recorder="true"]',
      ),
    ),
    nativeSpace: Boolean(
      element?.closest(
        'button,a[href],summary,[role="button"],[role="checkbox"]',
      ),
    ),
  };
}
