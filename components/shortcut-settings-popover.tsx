'use client';

import * as React from 'react';
import { Keyboard, RotateCcw } from 'lucide-react';
import { Button } from './ui/button';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import {
  bindingFromKeyboardEvent,
  CHARACTER_SHORTCUT_DEFS,
  DEFAULT_SHORTCUT_PREFERENCES,
  formatShortcutHint,
  plateShortcutHelpItems,
  resolveShortcutBinding,
  SHORTCUT_MODIFIER_PRESETS,
  type CharacterShortcutAction,
  type ShortcutMode,
  type ShortcutModifierPreset,
  type ShortcutPreferences,
  type ShortcutScope,
} from '@/lib/review/shortcuts';

interface ShortcutPreferencesContextValue {
  preferences: ShortcutPreferences;
  setPreferences: React.Dispatch<React.SetStateAction<ShortcutPreferences>>;
}

const ShortcutPreferencesContext =
  React.createContext<ShortcutPreferencesContextValue>({
    preferences: DEFAULT_SHORTCUT_PREFERENCES,
    setPreferences: () => undefined,
  });

export function ShortcutPreferencesProvider({
  value,
  children,
}: {
  value: ShortcutPreferencesContextValue;
  children: React.ReactNode;
}) {
  return (
    <ShortcutPreferencesContext.Provider value={value}>
      {children}
    </ShortcutPreferencesContext.Provider>
  );
}

export function useShortcutPreferences(): ShortcutPreferencesContextValue {
  return React.useContext(ShortcutPreferencesContext);
}

const MODE_OPTIONS: ReadonlyArray<{
  value: ShortcutMode;
  label: string;
  hint: string;
}> = [
  {
    value: 'default',
    label: '默认单键',
    hint: '单字符快捷键直接生效，适合快速复核。',
  },
  {
    value: 'modifier',
    label: '修饰键模式',
    hint: '需配合修饰键触发，避免与语音输入或读屏单键冲突。',
  },
  {
    value: 'disabled',
    label: '关闭单字符',
    hint: '关闭全部 12 个单字符快捷键，保留空格、方向键、Enter 与 Esc。',
  },
];

const REVIEW_STATIC_ITEMS: ReadonlyArray<{ id: string; keys: string; desc: string }> = [
  { id: 'play', keys: 'Space', desc: '播放 / 暂停原片' },
  { id: 'frames', keys: '← / →', desc: '逐帧后退 / 前进' },
];

export function ShortcutSettingsPopover({
  scope,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  buttonSize,
  className,
}: {
  scope: ShortcutScope;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  buttonSize?: 'icon-sm' | 'icon-lg';
  className?: string;
}) {
  const { preferences, setPreferences } = useShortcutPreferences();
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const [activeScopeTab, setActiveScopeTab] = React.useState<ShortcutScope>(scope);
  const [recordingAction, setRecordingAction] =
    React.useState<CharacterShortcutAction | null>(null);
  const [recordError, setRecordError] = React.useState<string | null>(null);
  const recorderButtonRef = React.useRef<HTMLButtonElement | null>(null);

  React.useEffect(() => {
    if (recordingAction) {
      recorderButtonRef.current?.focus();
    }
  }, [recordingAction]);

  // Intercept Escape in capture phase while recording so neither Base UI Popover
  // nor PlateRegionDialog's outer Dialog closes when canceling a key capture.
  React.useEffect(() => {
    if (!recordingAction) return;
    const onCaptureKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      setRecordingAction(null);
      setRecordError(null);
    };
    window.addEventListener('keydown', onCaptureKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', onCaptureKeyDown, { capture: true });
    };
  }, [recordingAction]);

  const setOpen = React.useCallback(
    (
      next: boolean,
      eventDetails?: { reason?: string; cancel?: () => void },
    ) => {
      if (
        !next &&
        recordingAction !== null &&
        eventDetails?.reason === 'escape-key'
      ) {
        eventDetails.cancel?.();
        setRecordingAction(null);
        setRecordError(null);
        return;
      }
      if (!next) {
        setRecordingAction(null);
        setRecordError(null);
        setActiveScopeTab(scope);
      }
      if (controlledOpen === undefined) {
        setUncontrolledOpen(next);
      }
      controlledOnOpenChange?.(next);
    },
    [controlledOpen, controlledOnOpenChange, recordingAction, scope],
  );

  const setMode = (mode: ShortcutMode) => {
    setRecordingAction(null);
    setRecordError(null);
    setPreferences((current) => ({ ...current, mode }));
  };

  const setModifierPreset = (modifierPreset: ShortcutModifierPreset) => {
    setRecordingAction(null);
    setRecordError(null);
    setPreferences((current) => ({
      ...current,
      mode: 'modifier',
      modifierPreset,
    }));
  };

  const resetCustomBindings = () => {
    setRecordingAction(null);
    setRecordError(null);
    setPreferences((current) => ({
      ...current,
      customBindings: {},
    }));
  };

  const handleRecordKeyDown = (
    action: CharacterShortcutAction,
    event: React.KeyboardEvent<HTMLButtonElement>,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.nativeEvent.stopImmediatePropagation?.();
      setRecordingAction(null);
      setRecordError(null);
      return;
    }

    const result = bindingFromKeyboardEvent({
      key: event.key,
      code: event.code,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
      metaKey: event.metaKey,
      isComposing: event.nativeEvent.isComposing,
    });

    if (result.error) {
      setRecordError(result.error);
      return;
    }
    if (!result.binding) return;

    const targetDef = CHARACTER_SHORTCUT_DEFS.find((def) => def.action === action);
    if (targetDef) {
      const candidatePrefs: ShortcutPreferences = {
        ...preferences,
        mode: 'modifier',
        customBindings: {
          ...preferences.customBindings,
          [action]: result.binding,
        },
      };
      const candidateResolved = resolveShortcutBinding(action, candidatePrefs);
      const conflict = CHARACTER_SHORTCUT_DEFS.find((other) => {
        if (other.action === action || other.scope !== targetDef.scope) return false;
        const otherResolved = resolveShortcutBinding(other.action, candidatePrefs);
        return (
          otherResolved &&
          candidateResolved &&
          otherResolved.ctrl === candidateResolved.ctrl &&
          otherResolved.alt === candidateResolved.alt &&
          otherResolved.shift === candidateResolved.shift &&
          otherResolved.key === candidateResolved.key
        );
      });
      if (conflict) {
        setRecordError(`该组合键已被「${conflict.label}」占用，请选择其他按键。`);
        return;
      }
    }

    setPreferences((current) => ({
      ...current,
      mode: 'modifier',
      customBindings: {
        ...current.customBindings,
        [action]: result.binding,
      },
    }));
    setRecordingAction(null);
    setRecordError(null);
  };

  const hasCustomBindings =
    Boolean(preferences.customBindings) &&
    Object.keys(preferences.customBindings ?? {}).length > 0;

  const triggerStatus =
    preferences.mode === 'disabled'
      ? '单字符快捷键已关闭'
      : preferences.mode === 'modifier'
        ? `修饰键模式 (${SHORTCUT_MODIFIER_PRESETS.find((p) => p.value === preferences.modifierPreset)?.label ?? preferences.modifierPreset})`
        : '默认单键模式';

  const visibleDefs = CHARACTER_SHORTCUT_DEFS.filter(
    (def) => def.scope === activeScopeTab,
  );
  const plateHelpItems = plateShortcutHelpItems(preferences);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant={
              open || preferences.mode !== 'default' ? 'secondary' : 'ghost'
            }
            size={buttonSize ?? (scope === 'plate' ? 'icon-sm' : 'icon-lg')}
            aria-label="键盘快捷键设置"
            aria-expanded={open}
            title={`键盘快捷键设置（${triggerStatus}）`}
            className={className}
          />
        }
      >
        <Keyboard className={scope === 'plate' ? 'size-3.5' : 'size-5'} />
      </PopoverTrigger>
      <PopoverContent
        data-shortcut-settings-popover="true"
        aria-label="键盘快捷键设置"
        align="end"
        className="w-80 space-y-3 p-3"
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-foreground">
              键盘快捷键设置
            </p>
            <p className="text-[11px] text-muted-foreground">
              {MODE_OPTIONS.find((item) => item.value === preferences.mode)?.hint}
            </p>
          </div>
          {preferences.mode === 'modifier' && hasCustomBindings ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-6 gap-1 px-1.5 text-[11px]"
              onClick={resetCustomBindings}
              title="恢复所有自定义改键到当前修饰键预设"
            >
              <RotateCcw className="size-3" />
              恢复预设
            </Button>
          ) : null}
        </div>

        {/* Mode selector */}
        <fieldset
          aria-label="单字符快捷键模式"
          className="grid grid-cols-3 gap-1 rounded-md bg-muted p-0.5"
        >
          {MODE_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={preferences.mode === option.value}
              onClick={() => setMode(option.value)}
              className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                preferences.mode === option.value
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {option.label}
            </button>
          ))}
        </fieldset>

        {/* Modifier preset selector */}
        {preferences.mode === 'modifier' ? (
          <div className="space-y-1.5">
            <p className="text-[11px] font-medium text-muted-foreground">
              修饰键预设
            </p>
            <fieldset
              aria-label="修饰键预设"
              className="grid grid-cols-3 gap-1"
            >
              {SHORTCUT_MODIFIER_PRESETS.map((preset) => (
                <button
                  key={preset.value}
                  type="button"
                  aria-pressed={preferences.modifierPreset === preset.value}
                  title={preset.description}
                  onClick={() => setModifierPreset(preset.value)}
                  className={`rounded-md border px-2 py-1 text-left text-[11px] font-medium transition-colors ${
                    preferences.modifierPreset === preset.value
                      ? 'border-primary bg-primary/10 text-foreground'
                      : 'border-border bg-background text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </fieldset>
          </div>
        ) : null}

        {/* Scope switcher */}
        <div
          role="tablist"
          aria-label="快捷键作用范围"
          className="flex items-center gap-1 border-b border-border pb-1.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeScopeTab === 'review'}
            onClick={() => {
              setActiveScopeTab('review');
              setRecordingAction(null);
              setRecordError(null);
            }}
            className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors ${
              activeScopeTab === 'review'
                ? 'bg-secondary text-foreground'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            视频复核
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeScopeTab === 'plate'}
            onClick={() => {
              setActiveScopeTab('plate');
              setRecordingAction(null);
              setRecordError(null);
            }}
            className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors ${
              activeScopeTab === 'plate'
                ? 'bg-secondary text-foreground'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            车牌框选
          </button>
        </div>

        {recordError ? (
          <p
            role="alert"
            className="rounded-md bg-destructive/10 px-2 py-1 text-[11px] text-destructive"
          >
            {recordError}
          </p>
        ) : null}

        {/* Action bindings list */}
        <div className="max-h-56 space-y-2 overflow-y-auto pr-0.5">
          {preferences.mode === 'modifier' ? (
            <ul className="space-y-1.5 text-xs">
              {visibleDefs.map((def) => {
                const hint = formatShortcutHint(def.action, preferences);
                const isRecording = recordingAction === def.action;
                return (
                  <li
                    key={def.action}
                    className="flex items-center justify-between gap-2"
                  >
                    <span className="truncate text-muted-foreground">
                      {def.label}
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      {isRecording ? (
                        <button
                          type="button"
                          ref={recorderButtonRef}
                          data-shortcut-recorder="true"
                          aria-label={`正在为${def.label}录入组合键，按 Esc 取消`}
                          onKeyDown={(event) =>
                            handleRecordKeyDown(def.action, event)
                          }
                          onBlur={() => {
                            setRecordingAction(null);
                          }}
                          className="rounded border border-primary bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] text-primary outline-none"
                        >
                          请按组合键…
                        </button>
                      ) : (
                        <>
                          <kbd className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground">
                            {hint ?? '已关闭'}
                          </kbd>
                          <button
                            type="button"
                            aria-label={`自定义${def.label}快捷键`}
                            onClick={() => {
                              setRecordError(null);
                              setRecordingAction(def.action);
                            }}
                            className="rounded px-1 py-0.5 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
                          >
                            改键
                          </button>
                        </>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : activeScopeTab === 'plate' ? (
            <ul className="space-y-1.5 text-xs">
              {plateHelpItems.map((item) => (
                <li
                  key={item.id}
                  className="flex items-center justify-between gap-2"
                >
                  <span className="text-muted-foreground">{item.desc}</span>
                  <kbd
                    className={`rounded px-1.5 py-0.5 font-mono text-[11px] font-medium ${
                      item.disabled
                        ? 'bg-muted/50 text-muted-foreground'
                        : 'bg-muted text-foreground'
                    }`}
                  >
                    {item.keys}
                  </kbd>
                </li>
              ))}
            </ul>
          ) : (
            <ul className="space-y-1.5 text-xs">
              {REVIEW_STATIC_ITEMS.map((item) => (
                <li
                  key={item.id}
                  className="flex items-center justify-between gap-2"
                >
                  <span className="text-muted-foreground">{item.desc}</span>
                  <kbd className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground">
                    {item.keys}
                  </kbd>
                </li>
              ))}
              {visibleDefs.map((def) => {
                const hint = formatShortcutHint(def.action, preferences);
                return (
                  <li
                    key={def.action}
                    className="flex items-center justify-between gap-2"
                  >
                    <span className="text-muted-foreground">{def.label}</span>
                    <kbd
                      className={`rounded px-1.5 py-0.5 font-mono text-[11px] font-medium ${
                        hint
                          ? 'bg-muted text-foreground'
                          : 'bg-muted/50 text-muted-foreground'
                      }`}
                    >
                      {hint ?? '已关闭'}
                    </kbd>
                  </li>
                );
              })}
            </ul>
          )}

          {preferences.mode === 'modifier' ? (
            <p className="border-t border-border pt-1.5 text-[11px] text-muted-foreground">
              非字符键（Space、方向键、Enter、Esc）始终保持可用。点击“改键”后按下含 Ctrl 或 Alt 的组合键。
            </p>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
