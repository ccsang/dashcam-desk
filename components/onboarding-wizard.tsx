'use client';

import * as React from 'react';
import { Camera, CheckCircle2, Film, FolderOpen, Lock, MapPin, ShieldCheck } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';
import { Button } from './ui/button';
import { Input } from './ui/input';
import {
  COMMON_PLATE_PREFIX_PRESETS,
  defaultOnboardingSettings,
  normalizePlatePrefix,
  type OnboardingDevicePreset,
  type OnboardingRegion,
  type OnboardingSettings,
} from '../lib/onboarding/settings';
import type { AppLocale } from '../lib/ui/brand';

export interface OnboardingWizardProps {
  open: boolean;
  locale: AppLocale;
  initialSettings?: OnboardingSettings;
  canChooseFiles?: boolean;
  onOpenChange: (open: boolean) => void;
  onComplete: (
    settings: OnboardingSettings,
    nextAction: 'files' | 'directory' | 'library',
  ) => void | Promise<void>;
}

type AnchorChoiceCard = {
  id: 'photo' | 'locked-video' | 'all-videos';
  devicePreset: OnboardingDevicePreset;
  anchorPluginId: string;
  zhTitle: string;
  enTitle: string;
  zhHint: string;
  enHint: string;
};

const ANCHOR_CARDS: readonly AnchorChoiceCard[] = [
  {
    id: 'photo',
    devicePreset: 'vantrue',
    anchorPluginId: 'builtin.anchor.photo',
    zhTitle: '万趣 / 带语音拍照',
    enTitle: 'Vantrue / Voice Photo',
    zhHint: '按抓拍照片自动定位事发视频',
    enHint: 'Match triggered photos to clips',
  },
  {
    id: 'locked-video',
    devicePreset: 'generic',
    anchorPluginId: 'builtin.anchor.locked-video',
    zhTitle: '其他记录仪 / 锁定视频',
    enTitle: 'Locked / Event Clips',
    zhHint: '自动提取 Event / RO / EMR / SOS 加锁视频',
    enHint: 'Detect Event / RO / EMR / SOS clips',
  },
  {
    id: 'all-videos',
    devicePreset: 'generic',
    anchorPluginId: 'builtin.anchor.all-videos',
    zhTitle: '手动选视频 / 全部导入',
    enTitle: 'Pick Clips / All Videos',
    zhHint: '无拍照或无锁定时自选视频片段',
    enHint: 'Pick clips directly without triggers',
  },
];

export function OnboardingWizard({
  open,
  locale,
  initialSettings,
  canChooseFiles = true,
  onOpenChange,
  onComplete,
}: OnboardingWizardProps) {
  const en = locale === 'en';
  const [step, setStep] = React.useState<1 | 2 | 3>(1);
  const [devicePreset, setDevicePreset] = React.useState<OnboardingDevicePreset>(
    initialSettings?.devicePreset ?? defaultOnboardingSettings.devicePreset,
  );
  const [anchorPluginId, setAnchorPluginId] = React.useState<string>(
    initialSettings?.anchorPluginId ?? defaultOnboardingSettings.anchorPluginId,
  );
  const [region, setRegion] = React.useState<OnboardingRegion>(
    initialSettings?.region ?? defaultOnboardingSettings.region,
  );
  const [platePrefixInput, setPlatePrefixInput] = React.useState<string>(
    initialSettings?.platePrefix ?? defaultOnboardingSettings.platePrefix,
  );
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setStep(1);
    setDevicePreset(initialSettings?.devicePreset ?? defaultOnboardingSettings.devicePreset);
    setAnchorPluginId(initialSettings?.anchorPluginId ?? defaultOnboardingSettings.anchorPluginId);
    setRegion(initialSettings?.region ?? defaultOnboardingSettings.region);
    setPlatePrefixInput(initialSettings?.platePrefix ?? defaultOnboardingSettings.platePrefix);
    setError(null);
  }, [open, initialSettings]);

  const submit = React.useCallback(
    async (nextAction: 'files' | 'directory' | 'library', skip = false) => {
      setSaving(true);
      setError(null);
      try {
        const trimmedPrefix = platePrefixInput.trim();
        const normalizedPrefix = trimmedPrefix ? normalizePlatePrefix(trimmedPrefix) : '';
        if (!skip && trimmedPrefix && !normalizedPrefix) {
          throw new Error(
            en
              ? 'Plate prefix should be 2 chars like 粤B or 沪A (or leave blank).'
              : '车牌前缀请填写“省简称 + 字母”（如 粤B、沪A），或留空。',
          );
        }
        const targetSettings: OnboardingSettings = skip
          ? { ...(initialSettings ?? defaultOnboardingSettings), completed: true }
          : {
              completed: true,
              devicePreset,
              anchorPluginId,
              region,
              cityCode: region === 'shenzhen' ? '440300' : '',
              platePrefix: normalizedPrefix,
            };
        const response = await fetch('/api/local/settings/onboarding', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(targetSettings),
        });
        const payload = (await response.json().catch(() => null)) as
          | { settings?: OnboardingSettings; error?: { message?: string } }
          | null;
        if (!response.ok) {
          throw new Error(
            payload?.error?.message ?? (en ? 'Failed to save setup.' : '保存引导配置失败。'),
          );
        }
        await onComplete(payload?.settings ?? targetSettings, nextAction);
        onOpenChange(false);
      } catch (err) {
        setError(err instanceof Error ? err.message : en ? 'Save failed' : '保存失败');
      } finally {
        setSaving(false);
      }
    },
    [
      anchorPluginId,
      devicePreset,
      en,
      initialSettings,
      onComplete,
      onOpenChange,
      platePrefixInput,
      region,
    ],
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!saving) onOpenChange(nextOpen);
      }}
    >
      <DialogContent className="sm:max-w-xl" showCloseButton={false}>
        <div className="flex items-center justify-between gap-3">
          <DialogTitle>
            {step === 1
              ? en
                ? '1/3 · Dashcam & Trigger'
                : '1/3 · 记录仪与导入方式'
              : step === 2
                ? en
                  ? '2/3 · Region & Plate Prefix'
                  : '2/3 · 地区与默认车牌'
                : en
                  ? '3/3 · Ready to Import'
                  : '3/3 · 准备就绪'}
          </DialogTitle>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={saving}
            onClick={() => void submit('library', true)}
          >
            {en ? 'Skip' : '跳过'}
          </Button>
        </div>

        <div className="flex gap-1.5" aria-hidden="true">
          {[1, 2, 3].map((dot) => (
            <span
              key={dot}
              className={`h-1 flex-1 rounded-full ${
                dot <= step ? 'bg-primary' : 'bg-muted'
              }`}
            />
          ))}
        </div>

        {step === 1 ? (
          <div className="grid gap-2.5" role="radiogroup" aria-label={en ? 'Trigger mode' : '记录仪与导入方式'}>
            {ANCHOR_CARDS.map((card) => {
              const selected = anchorPluginId === card.anchorPluginId;
              const Icon = card.id === 'photo' ? Camera : card.id === 'locked-video' ? Lock : Film;
              return (
                <button
                  key={card.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => {
                    setDevicePreset(card.devicePreset);
                    setAnchorPluginId(card.anchorPluginId);
                  }}
                  className={`flex items-center gap-3 rounded-lg border p-3.5 text-left transition-colors ${
                    selected
                      ? 'border-primary bg-primary/5'
                      : 'border-border bg-card hover:bg-muted/40'
                  }`}
                >
                  <Icon className={`size-5 shrink-0 ${selected ? 'text-primary' : 'text-muted-foreground'}`} />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium">{en ? card.enTitle : card.zhTitle}</div>
                    <div className="text-xs text-muted-foreground">{en ? card.enHint : card.zhHint}</div>
                  </div>
                </button>
              );
            })}
          </div>
        ) : null}

        {step === 2 ? (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2.5">
              {(['other', 'shenzhen'] as const).map((item) => {
                const selected = region === item;
                return (
                  <button
                    key={item}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      setRegion(item);
                      if (item === 'shenzhen' && !platePrefixInput.trim()) {
                        setPlatePrefixInput('粤B');
                      } else if (item === 'other' && platePrefixInput.trim() === '粤B') {
                        setPlatePrefixInput('');
                      }
                    }}
                    className={`flex items-center gap-2.5 rounded-lg border p-3 text-left transition-colors ${
                      selected
                        ? 'border-primary bg-primary/5'
                        : 'border-border bg-card hover:bg-muted/40'
                    }`}
                  >
                    <MapPin className={`size-4 shrink-0 ${selected ? 'text-primary' : 'text-muted-foreground'}`} />
                    <span className="text-sm font-medium">
                      {item === 'shenzhen'
                        ? en
                          ? 'Shenzhen'
                          : '深圳'
                        : en
                          ? 'Nationwide / Other'
                          : '全国通用'}
                    </span>
                  </button>
                );
              })}
            </div>

            {region === 'shenzhen' ? (
              <p className="rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                {en
                  ? 'Shenzhen online submission adapter can be installed anytime in Plugin Market.'
                  : '可在「插件市场」安装「深圳随手拍」实现一键线上提交。'}
              </p>
            ) : null}

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="onboarding-plate-prefix" className="text-sm font-medium">
                  {en ? 'Default Plate Prefix (Optional)' : '默认车牌前缀（可选）'}
                </label>
                {platePrefixInput ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setPlatePrefixInput('')}
                  >
                    {en ? 'Clear' : '清空'}
                  </Button>
                ) : null}
              </div>
              <Input
                id="onboarding-plate-prefix"
                value={platePrefixInput}
                onChange={(e) => setPlatePrefixInput(e.target.value.toUpperCase())}
                placeholder={en ? 'e.g. 沪A / 京A / leave blank' : '例如 沪A、京A（留空则不预设）'}
                maxLength={6}
              />
              <div className="flex flex-wrap gap-1.5">
                {COMMON_PLATE_PREFIX_PRESETS.map((preset) => (
                  <Button
                    key={preset}
                    type="button"
                    size="sm"
                    variant={platePrefixInput === preset ? 'default' : 'outline'}
                    onClick={() => setPlatePrefixInput(preset)}
                  >
                    {preset}
                  </Button>
                ))}
              </div>
            </div>
          </div>
        ) : null}

        {step === 3 ? (
          <div className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="flex items-center gap-2 rounded-lg border bg-card p-3 text-sm">
                <ShieldCheck className="size-4 text-emerald-600" />
                <span>{en ? 'Built-in ONNX Plate OCR' : '内置 ONNX 车牌识别'}</span>
              </div>
              <div className="flex items-center gap-2 rounded-lg border bg-card p-3 text-sm">
                <CheckCircle2 className="size-4 text-emerald-600" />
                <span>{en ? 'Offline Evidence Package' : '本地离线取证导出'}</span>
              </div>
            </div>
            <div className="grid gap-2 pt-1 sm:grid-cols-2">
              {canChooseFiles ? (
                <Button
                  type="button"
                  disabled={saving}
                  onClick={() => void submit('files')}
                >
                  <Film className="size-4" />
                  {en ? 'Select Video Files' : '选择视频文件'}
                </Button>
              ) : null}
              <Button
                type="button"
                variant={canChooseFiles ? 'outline' : 'default'}
                disabled={saving}
                onClick={() => void submit('directory')}
              >
                <FolderOpen className="size-4" />
                {en ? 'Import Dashcam Folder' : '导入记录仪目录'}
              </Button>
            </div>
          </div>
        ) : null}

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}

        <div className="flex items-center justify-between gap-2 pt-1">
          {step > 1 ? (
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
            >
              {en ? 'Back' : '上一步'}
            </Button>
          ) : (
            <span />
          )}
          {step < 3 ? (
            <Button
              type="button"
              disabled={saving}
              onClick={() => {
                setError(null);
                setStep((s) => (s === 1 ? 2 : 3));
              }}
            >
              {en ? 'Next' : '下一步'}
            </Button>
          ) : (
            <Button
              type="button"
              variant="ghost"
              disabled={saving}
              onClick={() => void submit('library')}
            >
              {en ? 'Go to Case Library' : '进入案件库'}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
