import { formatReportLocation } from '../review/report-location.ts';

/**
 * The small, plain-text hand-off that accompanies an exported case.
 *
 * This module deliberately has no filesystem or server dependencies.  The
 * exporter uses it for the file written into a new case folder, while the
 * review UI can use the same functions for an export result or a legacy
 * metadata.json value.  Nothing here derives a claim from recognition data:
 * the event fields are copied from the confirmed snapshot supplied by the
 * caller.
 */

export interface CaseSummaryAttachment {
  file: string;
  actualSizeBytes?: number;
  durationSeconds?: number;
  /** Requested/output mute setting.  The renderer falls back to hasAudio for legacy metadata. */
  muteAudio?: boolean;
  /** Actual output stream state, useful when a source had no audio track. */
  hasAudio?: boolean;
}

export interface CaseSummarySnapshot {
  eventTime: string;
  timeZone?: string;
  province?: string;
  city?: string;
  district?: string;
  road?: string;
  direction?: string;
  nearbyIntersection?: string;
  plate?: string;
  violation?: string;
  /** Alias accepted when a caller passes the review draft field directly. */
  violationType?: string;
  violationCode?: string;
  description?: string;
  upload: CaseSummaryAttachment;
}

export type CaseSummaryField =
  | 'eventTime'
  | 'location'
  | 'direction'
  | 'plate'
  | 'violation'
  | 'description'
  | 'attachment';

export interface CaseSummaryRow {
  key: CaseSummaryField;
  label: string;
  value: string;
  copyText: string;
}

const DEFAULT_TIME_ZONE = 'Asia/Shanghai';
const EMPTY_VALUE = '未填写';
const UNRECORDED_VALUE = '未记录';

function clean(value: unknown, maximum = 500): string {
  if (typeof value !== 'string') return '';
  // A user-entered newline must not turn one field into extra report lines.
  return value
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, maximum);
}

function display(value: unknown, maximum = 500): string {
  return clean(value, maximum) || EMPTY_VALUE;
}

function validDate(value: string): Date | null {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

/** Format an instant without relying on a locale-specific separator/order. */
export function formatSummaryTime(
  value: string,
  timeZone = DEFAULT_TIME_ZONE,
): string {
  const date = validDate(value);
  if (!date) return display(value, 100);
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const part = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((item) => item.type === type)?.value ?? '00';
    return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}:${part('second')}`;
  } catch {
    // A malformed/unsupported legacy timezone should not prevent history from
    // being displayed.  UTC is an explicit, deterministic fallback.
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const part = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((item) => item.type === type)?.value ?? '00';
    return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}:${part('second')}`;
  }
}

function joinLocation(snapshot: CaseSummarySnapshot): string {
  return formatReportLocation(snapshot) || EMPTY_VALUE;
}

function formatBytes(value: number | undefined): string {
  if (!Number.isFinite(value) || value === undefined || value < 0) {
    return UNRECORDED_VALUE;
  }
  return `${(value / 1_000_000).toFixed(1)} MB（${Math.trunc(value)} 字节）`;
}

function formatDuration(value: number | undefined): string {
  if (!Number.isFinite(value) || value === undefined || value < 0) {
    return UNRECORDED_VALUE;
  }
  return `${value.toFixed(2)} 秒`;
}

function formatAudio(attachment: CaseSummaryAttachment): string {
  if (attachment.muteAudio === true) return '静音';
  if (attachment.muteAudio === false && attachment.hasAudio === true) {
    return '有声';
  }
  if (attachment.muteAudio === false && attachment.hasAudio === false) {
    return '静音（源片无音轨）';
  }
  if (attachment.hasAudio === true) return '有声';
  if (attachment.hasAudio === false) return '静音';
  return UNRECORDED_VALUE;
}

function attachmentText(attachment: CaseSummaryAttachment): string {
  const file = clean(attachment.file, 160) || UNRECORDED_VALUE;
  return [
    `文件：${file}`,
    `大小：${formatBytes(attachment.actualSizeBytes)}`,
    `时长：${formatDuration(attachment.durationSeconds)}`,
    `声音：${formatAudio(attachment)}`,
  ].join('\n');
}

/** Build copyable fields; the single location line includes the travel direction. */
export function caseSummaryRows(
  snapshot: CaseSummarySnapshot,
): CaseSummaryRow[] {
  const time = formatSummaryTime(
    clean(snapshot.eventTime, 100),
    clean(snapshot.timeZone, 80) || DEFAULT_TIME_ZONE,
  );
  const violation = display(snapshot.violation ?? snapshot.violationType, 500);
  const code = clean(snapshot.violationCode, 100);
  const violationValue = code ? `${violation}（代码：${code}）` : violation;
  const rows: Array<[CaseSummaryField, string, string]> = [
    ['eventTime', '事发时间', time],
    ['location', '事发地点', joinLocation(snapshot)],
    ['plate', '车牌号码', display(snapshot.plate, 80)],
    ['violation', '违法行为', violationValue],
    ['description', '情况描述', display(snapshot.description, 800)],
    ['attachment', '附件', attachmentText(snapshot.upload)],
  ];
  return rows
    .filter(([key, valueLabel, value]) => {
      void valueLabel;
      return !(
        ['direction', 'description'].includes(key) && value === EMPTY_VALUE
      );
    })
    .map(([key, label, value]) => ({
      key,
      label,
      value,
      copyText:
        key === 'attachment' ? `${label}：\n${value}` : `${label}：${value}`,
    }));
}

/** Render the copy-ready text written as 举报信息.txt. */
export function renderCaseSummary(snapshot: CaseSummarySnapshot): string {
  const rows = caseSummaryRows(snapshot);
  const eventRows = rows
    .filter((row) => row.key !== 'attachment')
    .map((row) => `${row.label}：${row.value}`);
  const attachment = rows.find((row) => row.key === 'attachment')?.value ?? '';
  return ['举报信息', ...eventRows, '附件：', attachment, ''].join('\n');
}

export const OFFLINE_REPORT_REGIONS = [
  {
    id: 'shenzhen',
    label: '深圳',
    channels: ['三长信箱', '873 留言板', '民意速办', '其他'] as const,
  },
  {
    id: 'guangzhou',
    label: '广州',
    channels: ['广州交警报料台', '12345 政务服务便民热线', '其他'] as const,
  },
  {
    id: 'dongguan',
    label: '东莞',
    channels: ['东莞交警留言反馈', '12345 政务服务便民热线', '其他'] as const,
  },
  {
    id: 'nanning',
    label: '南宁',
    channels: ['南宁微交管/网上督察', '12345 政务服务便民热线', '其他'] as const,
  },
  {
    id: 'other',
    label: '其他地区',
    channels: ['12345 政务服务便民热线', '交警窗口/局长信箱', '其他'] as const,
  },
] as const;

export type OfflineReportRegionId = (typeof OFFLINE_REPORT_REGIONS)[number]['id'];

export interface OfflineReporterSettings {
  name: string;
  phone: string;
  region: OfflineReportRegionId;
  channel: string;
  customChannel: string;
}

export const defaultOfflineReporterSettings: OfflineReporterSettings = {
  name: '',
  phone: '',
  region: 'other',
  channel: '12345 政务服务便民热线',
  customChannel: '',
};

/** True when value looks like a dialable phone number rather than an encrypted/opaque platform ID. */
export function isPlainPhoneNumber(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || /[a-zA-Z]/u.test(trimmed)) return false;
  const digits = trimmed.replace(/\D/gu, '');
  return /^[0-9+\-\s()]{5,30}$/u.test(trimmed) && digits.length >= 5;
}

export function offlineRegionChannels(regionId: string): readonly string[] {
  return (
    OFFLINE_REPORT_REGIONS.find((r) => r.id === regionId)?.channels ??
    OFFLINE_REPORT_REGIONS[OFFLINE_REPORT_REGIONS.length - 1].channels
  );
}

export function effectiveOfflineChannel(
  channel: string,
  customChannel: string,
): string {
  return channel === '其他' ? customChannel.trim() || '其他' : channel.trim();
}

export function parseOfflineReporterSettings(
  value: unknown,
): OfflineReporterSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw Error('线下举报默认设置格式无效。');
  }
  const raw = value as Record<string, unknown>;
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 100) : '';
  const phone = typeof raw.phone === 'string' ? raw.phone.trim().slice(0, 100) : '';
  const regionRaw = typeof raw.region === 'string' ? raw.region : 'other';
  const region: OfflineReportRegionId = OFFLINE_REPORT_REGIONS.some(
    (r) => r.id === regionRaw,
  )
    ? (regionRaw as OfflineReportRegionId)
    : 'other';
  const validChannels = offlineRegionChannels(region);
  const channelRaw =
    typeof raw.channel === 'string' ? raw.channel.trim().slice(0, 100) : '';
  const channel = validChannels.includes(channelRaw)
    ? channelRaw
    : validChannels[0];
  const customChannel =
    typeof raw.customChannel === 'string'
      ? raw.customChannel.trim().slice(0, 100)
      : '';
  return { name, phone, region, channel, customChannel };
}

export interface OfflineReportMaterials {
  snapshot: CaseSummarySnapshot;
  reporter: { name: string; phone: string };
  savedChannel?: {
    region: OfflineReportRegionId;
    channel: string;
    customChannel: string;
  };
  originalVideo?: string;
  exportFolder?: string;
  needsReexport?: boolean;
}

export function renderOfflineReport(
  { snapshot }: OfflineReportMaterials,
  { name, phone, channel }: { name: string; phone: string; channel: string },
): string {
  const details = caseSummaryRows(snapshot)
    .filter((row) => row.key !== 'attachment')
    .map((row) =>
      row.key === 'plate' && row.value === EMPTY_VALUE
        ? '车牌号码：未能辨认，请核查原始画面'
        : row.copyText,
    );
  return [
    `举报人姓名：${display(name, 100)}`,
    `举报人报警电话：${display(phone, 100)}`,
    ...details,
    `举报渠道：${display(channel, 100)}`,
  ].join('\n');
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

/**
 * Read both current and legacy exporter metadata into the pure snapshot shape.
 * Recognition output is intentionally ignored: it is not a confirmed field.
 */
export function caseSummaryFromMetadata(
  metadata: unknown,
  options: { timeZone?: string } = {},
): CaseSummarySnapshot | null {
  const root = record(metadata);
  if (!root) return null;
  const event = record(root.event) ?? root;
  const location = record(event.location) ?? record(root.location);
  const upload = record(root.upload);
  if (!event && !upload) return null;
  const eventTime =
    stringValue(event?.time) ??
    stringValue(event?.eventTime) ??
    stringValue(root.eventTime);
  if (!eventTime && !upload) return null;
  const hasAudio = upload ? upload.hasAudio : undefined;
  const muteAudio = upload
    ? typeof upload.muteAudio === 'boolean'
      ? upload.muteAudio
      : typeof upload.muted === 'boolean'
        ? upload.muted
        : undefined
    : undefined;
  const file = upload ? (stringValue(upload.file) ?? 'upload.mp4') : '';
  return {
    eventTime: eventTime ?? '',
    timeZone:
      stringValue(event?.timeZone) ??
      stringValue(root.timeZone) ??
      options.timeZone,
    province: stringValue(event?.province) ?? stringValue(location?.province),
    city: stringValue(event?.city) ?? stringValue(location?.city),
    district: stringValue(event?.district) ?? stringValue(location?.district),
    road: stringValue(event?.road) ?? stringValue(location?.road),
    direction:
      stringValue(event?.direction) ?? stringValue(location?.direction),
    nearbyIntersection:
      stringValue(event?.nearbyIntersection) ??
      stringValue(location?.nearbyIntersection),
    plate: stringValue(event?.plate) ?? stringValue(root.plate),
    violation:
      stringValue(event?.violationType) ??
      stringValue(event?.violation) ??
      stringValue(root.violation),
    violationCode:
      stringValue(event?.violationCode) ?? stringValue(root.violationCode),
    description:
      stringValue(event?.description) ??
      stringValue(event?.violationDescription) ??
      stringValue(root.description),
    upload: {
      file,
      actualSizeBytes:
        numberValue(upload?.actualSizeBytes) ?? numberValue(upload?.sizeBytes),
      durationSeconds:
        numberValue(upload?.durationSeconds) ??
        numberValue(upload?.actualDurationSeconds),
      ...(muteAudio === undefined ? {} : { muteAudio }),
      ...(typeof hasAudio === 'boolean' ? { hasAudio } : {}),
    },
  };
}

/** Convenience alias for callers rendering a history entry directly. */
export function renderCaseSummaryFromMetadata(
  metadata: unknown,
  options: { timeZone?: string } = {},
): string {
  const snapshot = caseSummaryFromMetadata(metadata, options);
  return snapshot ? renderCaseSummary(snapshot) : '';
}

// Kept as short aliases so integrations can use the natural “summary from
// metadata” wording without importing a second adapter.
export const summaryFromMetadata = caseSummaryFromMetadata;
export const renderSummaryFromMetadata = renderCaseSummaryFromMetadata;
