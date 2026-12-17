(() => {
  const call = (method, ...args) => window.mygo.call(`Desktop.${method}`, ...args);
  const store = (action, value = null) => call('Store', action, value);
  const requests = new Set();
  const accepted = new Set();
  const subscribe = (listeners, listener) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };

  if (platform !== 'darwin') {
    const applyPlatformInsets = () => {
      document.documentElement?.style.setProperty('--mygo-titlebar-inset-left', '0px');
    };
    applyPlatformInsets();
    if (!document.documentElement) {
      window.addEventListener('DOMContentLoaded', applyPlatformInsets, { once: true });
    }
  }

  Object.defineProperty(window, 'evidenceDesktop', { value: Object.freeze({
    channel,
    shell: 'mygo',
    platform,
    canOpenPrivacySettings: channel === 'production' && platform === 'darwin',
    choosePluginPackage: kind => call('ChoosePluginPackage', kind),
    pluginMarketRequest: (path, method, body) => call('PluginMarketRequest', path, method, body ?? null),
    openExternalUrl: url => call('OpenExternalUrl', String(url ?? '')),
    ...(nativePlayer ? {
      nativeReviewPlayer: Object.freeze({
        open: request => call('OpenNativeReviewPlayer', request),
        update: request => call('UpdateNativeReviewPlayer', request),
        onState: handler => window.mygo.on('evidence-native-review-state', handler),
        close: session => call('CloseNativeReviewPlayer', session),
      }),
    } : {}),
    chooseDirectory: (purpose = '') => call('ChooseDirectory', purpose),
    chooseMediaFiles: () => call('ChooseMediaFiles'),
    ...(channel === 'production' ? {
      openPrivacySettings: () => call('OpenPrivacySettings'),
      getAmapSettings: () => call('GetAmapSettings'),
      saveAmapSettings: key => call('SaveAmapSettings', key),
    } : {}),
    getPreferences: () => store('preferences-get'),
    setPreferences: value => store('preferences-set', value),
    getLibraryQuery: () => store('library-get'),
    setLibraryQuery: value => store('library-set', value),
    readClipboardImage: () => call('ReadClipboardImage'),
    saveCaseArchive: ids => call('SaveCaseArchive', ids),
    notifyExport: value => call('NotifyExport', value),
    revealExportFolder: path => call('RevealExportFolder', path),
    onCloseRequested: handler => subscribe(requests, handler),
    onCloseAccepted: handler => subscribe(accepted, handler),
    cacheRecoveryDraft: value => call('CacheRecoveryDraft', value),
    listRecoveryDrafts: () => store('recovery-list'),
    readRecoveryDraft: id => store('recovery-read', id),
    persistRecoveryDraft: value => store('recovery-persist', value),
    deleteRecoveryDraft: id => store('recovery-delete', id),
    appUpdater: Object.freeze({
      getState: () => call('GetAppUpdateState'),
      check: () => call('CheckForAppUpdates'),
      checkIfDue: () => call('CheckAppUpdatesIfDue'),
      download: () => call('DownloadAppUpdate'),
      cancel: () => call('CancelAppUpdate'),
      relaunch: () => call('RelaunchToApplyUpdate'),
      setAutoCheck: enabled => call('SetAutoCheckAppUpdates', Boolean(enabled)),
      onState: handler => window.mygo.on('evidence-app-update-state', handler),
      onOpenRequest: handler => window.mygo.on('evidence-app-update-open', handler),
    }),
  }) });

  Object.defineProperty(window, '__evidenceMyGoClose', { value: Object.freeze({
    hasHandler: () => requests.size > 0,
    async request(request) {
      try {
        const results = await Promise.all([...requests].map(handler => handler(Object.freeze(request))));
        return results.find(result => result?.status !== 'saved') ?? { status: 'saved' };
      } catch {
        return { status: 'failed' };
      }
    },
    accepted(result) {
      for (const handler of accepted) {
        try { handler(Object.freeze(result)); } catch { /* The window is closing. */ }
      }
    },
  }) });
})();
