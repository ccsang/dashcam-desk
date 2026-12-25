export type ReviewShortcut =
  | 'play'
  | 'previous-frame'
  | 'next-frame'
  | 'capture'
  | 'region'
  | 'start'
  | 'end';

/** Resolve only unmodified review keys; native editing and widget keys keep ownership. */
export function reviewShortcut(input: {
  key: string;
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
}): ReviewShortcut | null {
  if (
    input.ctrlKey ||
    input.altKey ||
    input.metaKey ||
    input.shiftKey ||
    input.isComposing ||
    input.defaultPrevented ||
    input.editing ||
    input.overlay
  )
    return null;
  const keys: Record<string, ReviewShortcut> = {
    ' ': 'play',
    ArrowLeft: 'previous-frame',
    ArrowRight: 'next-frame',
    s: 'capture',
    r: 'region',
    i: 'start',
    o: 'end',
  };
  const key = input.key.length === 1 ? input.key.toLowerCase() : input.key;
  const action = Object.hasOwn(keys, key) ? keys[key] : undefined;
  if (!action || (action === 'play' && input.nativeSpace)) return null;
  if (input.repeat && action !== 'previous-frame' && action !== 'next-frame')
    return null;
  return action;
}

/** Keep text, sliders and keyboard-navigable controls independent of video keys. */
export function reviewShortcutContext(target: EventTarget | null) {
  const element = target instanceof Element ? target : null;
  return {
    editing: Boolean(
      element?.closest(
        'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="combobox"],[role="slider"],[role="tab"],[role="radio"],[role="listbox"],[role="menuitem"]',
      ),
    ),
    nativeSpace: Boolean(
      element?.closest(
        'button,a[href],summary,[role="button"],[role="checkbox"]',
      ),
    ),
  };
}
