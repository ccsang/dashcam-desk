import type {ExportRange} from '../export/selected-range.ts';
import { resolveReviewTiming } from './timing.ts';
import { evidenceRoles, type EvidenceSelection } from './evidence.ts';
import { resolveReviewedGps, type GpsReview, type GpsCandidate } from './gps.ts';

export const reviewFieldNames = ['province', 'city', 'district', 'plate', 'road', 'direction', 'nearbyIntersection', 'violationType', 'violationCode'] as const;
export type ReviewFieldName = typeof reviewFieldNames[number];
export type ReviewFields = Record<Exclude<ReviewFieldName,'province'|'city'|'district'>, string> & Partial<Record<'province'|'city'|'district',string>>;
export type ReviewStatus = 'unreviewed' | 'confirmed' | 'skipped' | 'exported';
export type EvidenceOrigin = 'automatic' | 'manual' | 'unknown';
export interface ReviewDraft {
  sourceKey: string;
  videoId: string;
  videoStartTime: string;
  videoDurationSeconds: number;
  originalPhotoTime: string | null;
  timeOffsetSeconds: number;
  eventTime: string;
  fields: ReviewFields;
  dirty: Partial<Record<ReviewFieldName | 'eventTime', boolean>>;
  analysis: unknown;
  evidence?: EvidenceSelection[];
  /** Source of the currently saved three-image selection; absent means legacy/unknown. */
  evidenceOrigin?: EvidenceOrigin;
  gps?: GpsReview;
  gpsCandidates?: GpsCandidate[];
  exportRange?: ExportRange;
  muteAudio?: boolean;
  uploadCodec?: 'h264' | 'hevc';
  targetPlatformId?: string;
  status: Exclude<ReviewStatus, 'exported'>;
}
export interface ReviewExport {
  reportingChannel?: string;
  /** Actual decoded during-frame time, distinct from the photo matching anchor. */
  evidenceEventTime?: string;
  contentFingerprint?: string;
  uploadSha256?: string;
  qualityReview?: {sha256:string;confirmedAt:string;plateReadable:true;processComplete:true};
  caseId: string;
  casePath: string;
  revision: number;
  exportedAt: string;
}
export interface ReviewRecord {
  eventId: string;
  revision: number;
  updatedAt: string;
  draft: ReviewDraft;
  status: ReviewStatus;
  exports: ReviewExport[];
}

/** Legacy drafts have no origin; treat saved frames as unknown so reopening cannot overwrite them. */
export function resolvedEvidenceOrigin(draft: Pick<ReviewDraft, 'evidence' | 'evidenceOrigin'>): EvidenceOrigin {
  return draft.evidenceOrigin ?? (draft.evidence?.length ? 'unknown' : 'automatic');
}

/** Validate untrusted draft JSON while allowing unfinished/invalid times in drafts. */
export function parseReviewDraft(value: unknown, options: {allowUnidentifiedPlate?:boolean; allowMissingGps?:boolean} = {}): ReviewDraft {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('复核内容格式错误。');
  const draft = value as ReviewDraft;
  if (typeof draft.sourceKey !== 'string' || !draft.sourceKey || draft.sourceKey.length > 300 ||
      typeof draft.videoId !== 'string' || !draft.videoId ||
      typeof draft.videoStartTime !== 'string' || !Number.isFinite(Date.parse(draft.videoStartTime)) ||
      !Number.isFinite(draft.videoDurationSeconds) || draft.videoDurationSeconds <= 0 ||
      !Number.isFinite(draft.timeOffsetSeconds) || Math.abs(draft.timeOffsetSeconds) > 86400 ||
      !(draft.originalPhotoTime === null || typeof draft.originalPhotoTime === 'string') ||
      typeof draft.eventTime !== 'string' || draft.eventTime.length > 100 ||
      !['unreviewed', 'confirmed', 'skipped'].includes(draft.status)) throw new Error('复核时间或素材信息无效。');
  if (!draft.fields || !draft.dirty || typeof draft.fields !== 'object' || typeof draft.dirty !== 'object') throw new Error('复核字段无效。');
  const fields = {} as ReviewFields;
  const dirty: ReviewDraft['dirty'] = {};
  for (const field of reviewFieldNames) {
    if(['province','city','district'].includes(field)&&draft.fields[field]===undefined)continue;
    if (typeof draft.fields[field] !== 'string' || draft.fields[field]!.length > 200) throw new Error('复核字段过长或类型错误。');
    fields[field] = draft.fields[field]!;
  }
  for (const field of [...reviewFieldNames, 'eventTime'] as const) {
    if (draft.dirty[field] !== undefined && typeof draft.dirty[field] !== 'boolean') throw new Error('人工编辑标记无效。');
    if (draft.dirty[field]) dirty[field] = true;
  }
  if (draft.status === 'confirmed') {
    const timing = resolveReviewTiming({ eventTime: draft.eventTime, videoStartTime: draft.videoStartTime, videoDurationSeconds: draft.videoDurationSeconds });
    if (!timing.canExport) throw new Error('确认前请修正事件时间。');
    if ((!options.allowUnidentifiedPlate && !fields.plate.trim()) || !fields.road.trim() || !fields.violationType.trim()) throw new Error('确认前请填写车牌、道路和疑似违法类型。');
    if (!options.allowMissingGps && (!draft.gps?.confirmed || !resolveReviewedGps(draft.gps))) throw new Error('确认前请核对有效 GPS 和坐标系。');
  }
  if (draft.gps && (typeof draft.gps.latitude !== 'string' || draft.gps.latitude.length > 40 || typeof draft.gps.longitude !== 'string' || draft.gps.longitude.length > 40 || !['WGS-84','GCJ-02'].includes(draft.gps.sourceCoordinateSystem) || typeof draft.gps.source !== 'string' || typeof draft.gps.confirmed !== 'boolean')) throw new Error('GPS 复核内容无效。');
  if(draft.exportRange!==undefined){const r=draft.exportRange;if(!r||!Number.isFinite(r.startSeconds)||!Number.isFinite(r.endSeconds)||r.startSeconds<0||r.endSeconds<=r.startSeconds||r.endSeconds>86400||!Array.isArray(r.sourceVideoIds)||!r.sourceVideoIds.length||r.sourceVideoIds.length>20||r.sourceVideoIds.some(id=>typeof id!=='string'||id.length>128))throw new Error('导出范围无效。');}
  if(draft.uploadCodec!==undefined&&!['h264','hevc'].includes(draft.uploadCodec))throw new Error('提交编码设置无效。');
  if(draft.muteAudio!==undefined&&typeof draft.muteAudio!=='boolean')throw new Error('音轨设置无效。');
  if(draft.targetPlatformId!==undefined&&(typeof draft.targetPlatformId!=='string'||draft.targetPlatformId.length>100||!/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/u.test(draft.targetPlatformId)))throw new Error('目标平台标识无效。');
  if(draft.evidenceOrigin!==undefined&&!['automatic','manual','unknown'].includes(draft.evidenceOrigin))throw new Error('证据图来源无效。');
  const evidence: EvidenceSelection[] = [];
  if (draft.evidence !== undefined) {
    if (!Array.isArray(draft.evidence) || draft.evidence.length > 3) throw new Error('证据帧格式无效。');
    for (const frame of draft.evidence) {
      if (!frame || !evidenceRoles.includes(frame.role) || typeof frame.videoId !== 'string' || typeof frame.sourceFingerprint !== 'string' || !Number.isFinite(frame.offsetSeconds) || frame.offsetSeconds < 0 || typeof frame.manualConfirmed !== 'boolean' || typeof frame.plateReadable !== 'boolean') throw new Error('证据帧内容无效。');
      evidence.push({role:frame.role,videoId:frame.videoId,sourceFingerprint:frame.sourceFingerprint,offsetSeconds:frame.offsetSeconds,manualConfirmed:frame.manualConfirmed,plateReadable:frame.plateReadable});
    }
  }
  return { sourceKey: draft.sourceKey, videoId: draft.videoId, videoStartTime: draft.videoStartTime,
    videoDurationSeconds: draft.videoDurationSeconds, originalPhotoTime: draft.originalPhotoTime,
    timeOffsetSeconds: draft.timeOffsetSeconds, eventTime: draft.eventTime, fields, dirty,
    analysis: draft.analysis ?? null, status: draft.status, ...(draft.exportRange?{exportRange:{startSeconds:draft.exportRange.startSeconds,endSeconds:draft.exportRange.endSeconds,sourceVideoIds:[...draft.exportRange.sourceVideoIds]}}:{}), ...(draft.uploadCodec!==undefined?{uploadCodec:draft.uploadCodec}:{}), ...(draft.muteAudio!==undefined?{muteAudio:draft.muteAudio}:{}), ...(draft.targetPlatformId?{targetPlatformId:draft.targetPlatformId}:{}), ...(draft.evidence !== undefined ? {evidence} : {}), ...(draft.evidenceOrigin!==undefined ? {evidenceOrigin:draft.evidenceOrigin} : {}),
    ...(draft.gps ? {gps:draft.gps} : {}), ...(Array.isArray(draft.gpsCandidates) ? {gpsCandidates:draft.gpsCandidates} : {}) };
}
