import {evidenceAnalysisKey} from './evidence-analysis.ts';
import {currentCloudJudgment,cloudEvidenceSuggestions} from './cloud-current.ts';
import type { EventAnalysisResult, PlateCandidate } from '../recognition/event-analyzer.ts';
import {
  conflictingPlateReadings,
  supportedPlateConfidence,
} from '../recognition/plate-conflicts.ts';
import {
  evidenceRoles,
  type EvidenceRole,
  type EvidenceSelection,
  type EvidenceVideo,
} from './evidence.ts';
import { recommendTargetEvidence } from './target-evidence.ts';

/** The version is part of the saved/displayed assessment identity. */
export const EVENT_ASSESSMENT_VERSION = 1 as const;

export type EventAssessmentStatus = '待分析' | '需选目标' | '证据不足' | '待核对';
export type TargetAssessmentStatus =
  | 'selected'
  | 'unique-candidate'
  | 'ambiguous'
  | 'no-evidence';

export interface EventAssessmentFields {
  plate?: string;
  road?: string;
  direction?: string;
  violationType?: string;
  violationCode?: string;
}

export type EventAssessmentEvidenceOrigin = 'automatic' | 'manual' | 'unknown';

export interface EventAssessmentLocationInput {
  status: 'pending' | 'ready' | 'unavailable';
  road?: string;
  source?: 'manual' | 'map-reference' | 'unavailable';
  ambiguous?: boolean;
  distanceUncertain?: boolean;
}

export interface EventAssessmentInput {
  analysis?: EventAnalysisResult | null;
  targetPlate?: string | null;
  eventTime: string;
  videos: readonly EvidenceVideo[];
  currentEvidence?: readonly EvidenceSelection[];
  currentEvidenceOrigin?: 'manual' | 'automatic' | 'unknown';
  currentLocation?: EventAssessmentLocationInput;
  /** Values explicitly edited by a person. Automatic field values belong in analysis. */
  manualFields?: EventAssessmentFields;
}

export interface EventAssessmentIssue {
  code: string;
  title: string;
  reason: string;
  action: string;
  evidence?: string[];
}

export interface EventAssessmentTarget {
  status: TargetAssessmentStatus;
  value: string;
  normalized: string;
  candidates: string[];
  evidenceBased: boolean;
  reason: string;
}

export interface EventAssessmentStage {
  role: EvidenceRole;
  label: string;
  covered: boolean;
  observationCount: number;
  frame?: EvidenceSelection;
  currentFrame?: EvidenceSelection;
  currentFrameIsValid: boolean;
  currentFrameIsManual: boolean;
  reason: string;
}

export interface EventAssessmentEvidence {
  complete: boolean;
  stages: EventAssessmentStage[];
  missingRoles: EvidenceRole[];
  suggestions: EvidenceSelection[];
  currentEvidence: EvidenceSelection[];
  manualEvidencePreserved: boolean;
  reason: string;
}

export interface EventAssessmentLocation {
  road: string;
  source: 'manual' | 'map-reference' | 'unavailable';
  ambiguous: boolean;
  distanceUncertain: boolean;
  reason: string;
}

export interface EventAssessmentBehavior {
  status: 'manual' | 'model-bound' | 'model-unbound' | 'missing';
  description: string;
  source: 'human' | 'model' | 'none';
  targetBound: false | true;
  reason: string;
}

export interface EventAssessment {
  version: typeof EVENT_ASSESSMENT_VERSION;
  inputFingerprint: string;
  target: EventAssessmentTarget;
  evidence: EventAssessmentEvidence;
  location: EventAssessmentLocation;
  behavior: EventAssessmentBehavior;
  issues: EventAssessmentIssue[];
  status: EventAssessmentStatus;
}

interface CandidateDiagnostic {
  candidate: PlateCandidate;
  normalized: string;
  time: number | null;
  valid: boolean;
  reasons: string[];
}

const stageLabels: Record<EvidenceRole, string> = {
  before: '事发前',
  during: '关键画面',
  after: '事发后',
};

const stageWindows: Record<EvidenceRole, readonly [number, number]> = {
  before: [-6, -1],
  during: [-1, 3],
  after: [2, 8],
};
const FRAME_TIME_TOLERANCE_MS = 2;

export function normalizeAssessmentPlate(value: string): string {
  return value.toUpperCase().replace(/[·•.。\s:_-]/gu, '');
}

function finiteDate(value: string | undefined | null): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function validVideo(video: EvidenceVideo | undefined): video is EvidenceVideo {
  return Boolean(
    video &&
      typeof video.id === 'string' &&
      typeof video.fingerprint === 'string' &&
      video.fingerprint.length > 0 &&
      finiteDate(video.startTime) !== null &&
      Number.isFinite(video.durationSeconds) &&
      video.durationSeconds > 0,
  );
}

function candidateTime(candidate: PlateCandidate, video: EvidenceVideo | undefined): number | null {
  if (!validVideo(video) || !Number.isFinite(candidate.frameOffsetSeconds)) return null;
  const offset = candidate.frameOffsetSeconds!;
  if (offset < 0 || offset >= video.durationSeconds) return null;
  const start = finiteDate(video.startTime);
  return start === null ? null : start + offset * 1000;
}

function diagnoseCandidates(
  candidates: readonly PlateCandidate[],
  videos: readonly EvidenceVideo[],
): CandidateDiagnostic[] {
  return candidates.map((candidate) => {
    const normalized = normalizeAssessmentPlate(candidate.text);
    const reasons: string[] = [];
    // A photo observation is useful for the target candidate list, but it has no
    // video offset and must not be reported as a broken video timestamp.
    if (candidate.frameOffsetSeconds === null && !candidate.sourceVideoId && !candidate.sourceFingerprint) {
      return { candidate, normalized, time: null, valid: false, reasons: ['photo'] };
    }
    const video = videos.find((item) => item.id === candidate.sourceVideoId);
    const time = candidateTime(candidate, video);

    if (!candidate.sourceVideoId || !candidate.sourceFingerprint || !validVideo(video)) {
      reasons.push('source');
    } else if (video.fingerprint !== candidate.sourceFingerprint) {
      reasons.push('fingerprint');
    }
    if (time === null) reasons.push('time');
    if (
      candidate.frameTime &&
      (finiteDate(candidate.frameTime) === null ||
        time === null ||
        Math.abs(finiteDate(candidate.frameTime)! - time) > FRAME_TIME_TOLERANCE_MS)
    ) {
      reasons.push('time');
    }
    if (
      candidate.inferredPrefix ||
      !Number.isFinite(candidate.confidence) ||
      candidate.confidence < 0.8 ||
      supportedPlateConfidence([candidate]) < 0.8
    ) {
      reasons.push(candidate.inferredPrefix ? 'inferred' : 'confidence');
    }
    if (conflictingPlateReadings(candidate, candidates).length > 0) {
      reasons.push('conflict');
    }

    return {
      candidate,
      normalized,
      time,
      valid: reasons.length === 0,
      reasons: [...new Set(reasons)],
    };
  });
}

function currentFrameIsValid(
  frame: EvidenceSelection | undefined,
  videos: readonly EvidenceVideo[],
): frame is EvidenceSelection {
  if (!frame) return false;
  const video = videos.find((item) => item.id === frame.videoId);
  return Boolean(
    validVideo(video) &&
      frame.sourceFingerprint === video.fingerprint &&
      Number.isFinite(frame.offsetSeconds) &&
      frame.offsetSeconds >= 0 &&
      frame.offsetSeconds < video.durationSeconds,
  );
}

function hashFingerprint(value: string): string {
  // FNV-1a keeps the identity stable in the browser without pulling in crypto.
  let hash = 2_166_136_261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return `v${EVENT_ASSESSMENT_VERSION}-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function inputFingerprint(input: EventAssessmentInput, analysis: EventAnalysisResult | null): string {
  const candidateIdentity = (analysis?.plates ?? []).map((candidate) => ({
    text: candidate.text,
    confidence: candidate.confidence,
    offset: candidate.frameOffsetSeconds,
    sourceVideoId: candidate.sourceVideoId ?? '',
    sourceFingerprint: candidate.sourceFingerprint ?? '',
    frameTime: candidate.frameTime ?? '',
    inferredPrefix: candidate.inferredPrefix,
    bbox: candidate.bbox,
  }));
  const videoIdentity = input.videos.map((video) => [
    video.id,
    video.fingerprint,
    video.startTime,
    video.durationSeconds,
  ]);
  return hashFingerprint(
    JSON.stringify({
      version: EVENT_ASSESSMENT_VERSION,
      eventTime: input.eventTime,
      target: input.targetPlate ?? '',
      cloudJudgment:analysis?.cloudJudgment??null,
      analysisAt: analysis?.analyzedAt ?? '',
      candidates: candidateIdentity,
      videos: videoIdentity,
      manualFields: input.manualFields ?? {},
      currentLocation: input.currentLocation ?? null,
      currentEvidenceOrigin: input.currentEvidenceOrigin ?? 'unknown',
      currentEvidence: (input.currentEvidence ?? []).map((frame) => ({
        role: frame.role,
        videoId: frame.videoId,
        sourceFingerprint: frame.sourceFingerprint,
        offsetSeconds: frame.offsetSeconds,
        manualConfirmed: frame.manualConfirmed,
        plateReadable: frame.plateReadable,
      })),
    }),
  );
}

export interface RetainedAnalysisInputs {
  targetPlate: string;
  eventTime: string;
}

/** Resolve the values that survive recognition merge before target evidence is coordinated. */
export function resolveRetainedAnalysisInputs(input: {
  currentPlate: string;
  currentEventTime: string;
  suggestedPlate?: string;
  suggestedEventTime?: string;
  plateDirty: boolean;
  eventTimeDirty: boolean;
}): RetainedAnalysisInputs {
  const suggestedEventTime = input.suggestedEventTime?.trim();
  return {
    targetPlate: input.plateDirty ? input.currentPlate : input.suggestedPlate?.trim() ?? '',
    eventTime: input.eventTimeDirty ? input.currentEventTime : suggestedEventTime || input.currentEventTime,
  };
}

function issue(
  code: string,
  title: string,
  reason: string,
  action: string,
  evidence?: string[],
): EventAssessmentIssue {
  return { code, title, reason, action, ...(evidence?.length ? { evidence } : {}) };
}

function issueForCandidateReasons(
  diagnostics: readonly CandidateDiagnostic[],
  target: string,
): EventAssessmentIssue[] {
  const matching = diagnostics.filter((item) => item.normalized === target && !item.reasons.includes('photo'));
  const issues: EventAssessmentIssue[] = [];
  const evidence = matching
    .map((item) => item.candidate.frameTime ?? `${item.candidate.frameOffsetSeconds ?? '未知'}秒`)
    .slice(0, 5);
  const hasValidAlternative = matching.some((item) => item.valid);
  if (!hasValidAlternative && matching.some((item) => item.reasons.includes('fingerprint'))) {
    issues.push(
      issue(
        'source.fingerprint-stale',
        '目标证据来自过期源',
        '目标车牌观测的源视频指纹与当前素材不一致。',
        '按当前素材重新分析后再选择目标证据。',
        evidence,
      ),
    );
  }
  if (!hasValidAlternative && matching.some((item) => item.reasons.includes('time'))) {
    issues.push(
      issue(
        'time.invalid-observation',
        '目标观测时刻无效',
        '目标车牌观测没有可验证的原片时刻或超出源视频范围。',
        '检查事件时间与源视频时间，再重新读取车牌。',
        evidence,
      ),
    );
  }
  if (!hasValidAlternative && matching.some((item) => item.reasons.includes('conflict'))) {
    issues.push(
      issue(
        'target.conflicting-ocr',
        '同帧车牌读法冲突',
        '同一画面区域出现不同车牌读法，不能把该帧当作目标锚点。',
        '从无冲突的目标观测中补选，或人工核对原片。',
        evidence,
      ),
    );
  }
  if (!hasValidAlternative && matching.some((item) => item.reasons.includes('inferred'))) {
    issues.push(
      issue(
        'target.inferred-plate',
        '目标车牌包含推断读法',
        '首字符或部分车牌由识别器推断，不能作为自动目标证据。',
        '人工确认完整车牌并从原片补选证据。',
        evidence,
      ),
    );
  }
  return issues;
}

function locationAssessment(
  analysis: EventAnalysisResult | null,
  manualFields: EventAssessmentFields | undefined,
  currentLocation: EventAssessmentLocationInput | undefined,
): EventAssessmentLocation {
  const manualRoad = manualFields?.road?.trim() ?? '';
  if (manualRoad) {
    return {
      road: manualRoad,
      source: 'manual',
      ambiguous: false,
      distanceUncertain: false,
      reason: '道路来自人工编辑，地图结果只作参考。',
    };
  }
  if (currentLocation) {
    if (currentLocation.status === 'pending') {
      return {
        road: '',
        source: 'unavailable',
        ambiguous: false,
        distanceUncertain: false,
        reason: '当前坐标的道路查询尚未完成，暂不沿用旧位置结果。',
      };
    }
    if (currentLocation.status === 'unavailable') {
      return {
        road: '',
        source: 'unavailable',
        ambiguous: false,
        distanceUncertain: false,
        reason: '当前坐标没有可供核对的事发道路。',
      };
    }
    const currentRoad = currentLocation.road?.trim() ?? '';
    if (!currentRoad) {
      return {
        road: '',
        source: 'unavailable',
        ambiguous: currentLocation.ambiguous === true,
        distanceUncertain: currentLocation.distanceUncertain === true,
        reason: '当前坐标查询完成，但没有返回可供核对的事发道路。',
      };
    }
    return {
      road: currentRoad,
      source: currentLocation.source ?? 'map-reference',
      ambiguous: currentLocation.ambiguous === true,
      distanceUncertain: currentLocation.distanceUncertain === true,
      reason:
        currentLocation.ambiguous || currentLocation.distanceUncertain
          ? '当前道路来自最新位置查询，仍存在邻近道路或距离不确定。'
          : '当前道路来自最新位置查询，仍需结合原片核对。',
    };
  }
  const location = analysis?.location;
  const road = location?.road?.trim() ?? '';
  if (road) {
    return {
      road,
      source: 'map-reference',
      ambiguous: location?.roadAmbiguous === true,
      distanceUncertain: location?.roadDistanceUncertain === true,
      reason:
        location?.roadAmbiguous || location?.roadDistanceUncertain
          ? '当前道路来自地图参考，存在邻近道路或距离不确定，不能替代人工核对。'
          : '当前道路来自地图参考，仍需结合原片核对。',
    };
  }
  return {
    road: '',
    source: 'unavailable',
    ambiguous: false,
    distanceUncertain: false,
    reason: '尚未取得可供核对的事发道路。',
  };
}

function behaviorAssessment(
  analysis: EventAnalysisResult | null,
  manualFields: EventAssessmentFields | undefined,
): EventAssessmentBehavior {
  const manualDescription = manualFields?.violationType?.trim() ?? '';
  if (manualDescription) {
    return {
      status: 'manual',
      description: manualDescription,
      source: 'human',
      targetBound: true,
      reason: '行为描述来自人工填写，保留人工来源并等待核对。',
    };
  }
  const modelDescription = analysis?.violation?.displayName?.trim() ?? '';
  const modelAvailable =
    analysis?.violation?.source === 'gemini' &&
    analysis.violation.phenomenonId !== 'none' &&
    modelDescription.length > 0;
  if (modelAvailable) {
    return {
      status: 'model-unbound',
      description: modelDescription,
      source: 'model',
      targetBound: false,
      reason: '现有模型结果没有目标锚点，不能随目标选择升级为该车行为结论。',
    };
  }
  return {
    status: 'missing',
    description: '',
    source: 'none',
    targetBound: false,
    reason: '当前没有目标绑定的行为依据，请只填写画面中人工核对的描述。',
  };
}

/**
 * Build a replayable, target-aware assessment from already available local observations.
 * This function never performs recognition, changes a draft, or treats OCR repetition as tracking.
 */
export function assessEvent(input: EventAssessmentInput): EventAssessment {
  const analysis = input.analysis ?? null;
  const targetText = input.targetPlate?.trim() ?? '';
  const target = normalizeAssessmentPlate(targetText);
  const eventMs = finiteDate(input.eventTime);
  const diagnostics = diagnoseCandidates(analysis?.plates ?? [], input.videos);
  const validDiagnostics = diagnostics.filter((item) => item.valid && item.time !== null);
  const candidateTexts = [...new Set(validDiagnostics.map((item) => item.candidate.text))];
  const candidateNormalized = [...new Set(validDiagnostics.map((item) => item.normalized))];

  const targetStatus: TargetAssessmentStatus = target
    ? validDiagnostics.some((item) => item.normalized === target)
      ? 'selected'
      : 'no-evidence'
    : candidateNormalized.length === 1
      ? 'unique-candidate'
      : candidateNormalized.length > 1
        ? 'ambiguous'
        : 'no-evidence';
  const targetDiagnostics = validDiagnostics.filter((item) => item.normalized === target);
  const hasTargetEvidence = targetDiagnostics.length > 0;
  const targetValue = targetText || (candidateNormalized.length === 1 ? candidateTexts[0] : '');
  const targetReason = targetStatus === 'selected'
    ? '已选择目标；当前依据是有效源上的车牌 OCR，尚未建立连续运动跟踪。'
    : targetStatus === 'unique-candidate'
      ? `识别到唯一候选 ${candidateTexts[0] ?? ''}，请选择后再组织目标三图。`
      : targetStatus === 'ambiguous'
        ? '识别到多个车牌候选，不能自动决定目标车辆。'
        : target
          ? '当前目标没有可用于关联的有效车牌观测。'
          : '尚未选择目标车牌。';
  const targetAssessment: EventAssessmentTarget = {
    status: targetStatus,
    value: targetValue,
    normalized: target,
    candidates: candidateTexts,
    evidenceBased: hasTargetEvidence,
    reason: targetReason,
  };

  const automaticSuggestions =
    analysis && !analysis.evidenceKey && target && eventMs !== null
      ? recommendTargetEvidence(
          targetText,
          input.eventTime,
          diagnostics.filter((item) => item.valid).map((item) => item.candidate),
          input.videos,
          [],
        )
      : [];
  const cloud=currentCloudJudgment(analysis?.cloudJudgment,targetText,input.eventTime,input.videos,input.currentEvidence);
  const cloudFrames=cloudEvidenceSuggestions(cloud,targetText,input.eventTime,input.videos);
  const selectedScope=Boolean(analysis?.evidenceKey && analysis.evidenceKey===evidenceAnalysisKey(input.currentEvidence??[]));
  const suggestions = selectedScope ? [] : cloudFrames.length===3?cloudFrames:automaticSuggestions.length === 3 ? automaticSuggestions : [];
  const currentEvidence = (input.currentEvidence ?? []).filter((frame) =>
    currentFrameIsValid(frame, input.videos),
  );
  const currentByRole = new Map(currentEvidence.map((frame) => [frame.role, frame]));
  const stages: EventAssessmentStage[] = evidenceRoles.map((role,roleIndex) => {
    const [start, end] = stageWindows[role];
    const observations =
      eventMs === null
        ? []
        : targetDiagnostics.filter((item) => {
            if(selectedScope){const chosen=currentByRole.get(role);return Boolean(chosen && item.candidate.sourceVideoId===chosen.videoId && item.candidate.sourceFingerprint===chosen.sourceFingerprint && Math.abs(item.candidate.frameOffsetSeconds!-chosen.offsetSeconds)<=.002);}
            const relativeSeconds = (item.time! - eventMs) / 1000;
            return relativeSeconds >= start && relativeSeconds <= end;
          });
    const automaticFrame = suggestions.find((frame) => frame.role === role);
    const observationFrame = observations
      .slice()
      .sort((left, right) => right.candidate.confidence - left.candidate.confidence)[0];
    const traceableFrame: EvidenceSelection | undefined = automaticFrame ?? (observationFrame
      ? {
          role,
          videoId: observationFrame.candidate.sourceVideoId!,
          sourceFingerprint: observationFrame.candidate.sourceFingerprint!,
          offsetSeconds: observationFrame.candidate.frameOffsetSeconds!,
          manualConfirmed: false,
          plateReadable: false,
        }
      : undefined);
    const currentFrame = currentByRole.get(role);
    const selectedCloudCovered=Boolean(selectedScope && cloud?.evidenceKey && cloud.observations[roleIndex]?.targetVisible && cloud.observations[roleIndex]?.roadVisible);
    const covered = observations.length > 0 || selectedCloudCovered || Boolean(cloudFrames.length===3&&automaticFrame);
    const currentFrameIsManual = input.currentEvidenceOrigin === 'manual';
    const reason = selectedScope && covered ? '已核对当前选定画面的目标，三图保持人工选择。' : covered
      ? automaticFrame
        ? cloudFrames.length===3?'模型引用了目标与道路共同可见画面，需播放核对；并非独立追踪验证。':'已有目标车牌观测，可用于自动组织该阶段。'
        : '有目标车牌观测，但三阶段组合尚未完整。'
      : currentFrame
        ? currentFrameIsManual
          ? '当前保留人工图，但没有同一目标的有效 OCR 锚点，不能算作自动覆盖。'
          : '当前保留已有图，但没有同一目标的有效 OCR 锚点，不能算作自动覆盖。'
        : '目标在该阶段没有有效、无冲突且源指纹匹配的车牌观测。';
    return {
      role,
      label: stageLabels[role],
      covered,
      observationCount: observations.length,
      ...(traceableFrame ? { frame: traceableFrame } : {}),
      ...(currentFrame ? { currentFrame } : {}),
      currentFrameIsValid: Boolean(currentFrame),
      currentFrameIsManual,
      reason,
    };
  });
  const missingRoles = stages.filter((stage) => !stage.covered).map((stage) => stage.role);
  const evidenceComplete = missingRoles.length === 0 && (selectedScope ? currentEvidence.length===3 && currentEvidence.every(f=>f.manualConfirmed) : suggestions.length===3);
  const evidenceAssessment: EventAssessmentEvidence = {
    complete: evidenceComplete,
    stages,
    missingRoles,
    suggestions,
    currentEvidence,
    manualEvidencePreserved: input.currentEvidenceOrigin === 'manual' && currentEvidence.length > 0,
    reason: selectedScope && evidenceComplete ? '当前三张图已确认，目标观测与选定画面一致。' : evidenceComplete
      ? cloudFrames.length===3?'模型已提供前中后视频引用，可组织建议三图；目标关联及行为仍待人工核对。':'目标车牌在前、中、后三阶段均有可追溯观测，可自动组织三图；仍需人工逐张核对。'
      : missingRoles.length
        ? `目标三图缺少：${missingRoles.map((role) => stageLabels[role]).join('、')}。`
        : '三阶段观测尚未形成完整、可应用的目标三图。',
  };

  const location = locationAssessment(analysis, input.manualFields, input.currentLocation);
  const behavior:EventAssessmentBehavior = input.manualFields?.violationType?.trim()?behaviorAssessment(analysis,input.manualFields):cloud?.status==='supported'?{status:'model-bound',description:analysis?.violation.displayName??cloud.phenomenonId,source:'model',targetBound:true,reason:cloud.evidenceKey?'已绑定当前三张证据图与确认车牌，仅为模型建议。':'已绑定本次目标锚点和视频时段，仅为模型建议，需结合引用画面核对。'}:behaviorAssessment(analysis,input.manualFields);
  const issues: EventAssessmentIssue[] = [];

  if (!analysis) {
    issues.push(
      issue(
        'analysis.pending',
        '等待本地分析',
        '当前事件还没有本地车牌观测和阶段研判结果。',
        '等待本地识别完成后再选择目标。',
      ),
    );
  } else if (!target) {
    if (targetStatus === 'ambiguous') {
      issues.push(
        issue(
          'target.ambiguous',
          '目标车牌有歧义',
          '画面中有多个有效车牌候选，系统无法判断应跟随哪辆车。',
          '从候选列表中人工选择目标车牌。',
          candidateTexts,
        ),
      );
    } else if (targetStatus === 'unique-candidate') {
      issues.push(
        issue(
          'target.unselected',
          '尚未选择目标车辆',
          `当前只有一个有效候选 ${candidateTexts[0] ?? ''}，仍需明确选择目标。`,
          '选择目标车牌后再自动组织三阶段证据。',
          candidateTexts,
        ),
      );
    } else {
      issues.push(
        issue(
          'target.none',
          '没有可选目标',
          '当前没有通过源视频、时刻、置信度和冲突校验的车牌候选。',
          '重新读取本地素材或人工从原片选择目标。',
        ),
      );
    }
  } else {
    issues.push(...issueForCandidateReasons(diagnostics, target));
    if (!hasTargetEvidence) {
      issues.push(
        issue(
          'target.no-evidence',
          '目标缺少有效观测',
          '当前选中的目标没有可定位到当前源视频的有效 OCR 锚点。',
          '保留人工图并从原片补选；旁车或同区域车牌不能代替目标。',
        ),
      );
    }
  }

  if (eventMs === null) {
    issues.push(
      issue(
        'time.invalid',
        '事件时间无效',
        '事件时间无法解析，所有阶段窗口和证据定位都不能复现。',
        '填写有效的事件时间后重新研判。',
      ),
    );
  }

  const providedEvidenceCount = input.currentEvidence?.length ?? 0;
  if (providedEvidenceCount > currentEvidence.length) {
    issues.push(
      issue(
        'source.current-evidence-stale',
        '已保存证据源已变化',
        '已有人工图的源视频指纹、时刻或视频范围与当前素材不一致。',
        '保留人工记录供参考，并按当前素材重新选择证据图。',
      ),
    );
  }

  if (target && eventMs !== null) {
    for (const role of missingRoles) {
      const detail = role === 'after'
        ? '事发后窗口没有该目标的有效 OCR；旁车在后段出现不能证明目标仍在画面中。'
        : `${stageLabels[role]}窗口没有该目标的有效 OCR 锚点。`;
      issues.push(
        issue(
          `evidence.${role}-missing`,
          `${stageLabels[role]}缺少目标证据`,
          detail,
          '从对应时段原片补选目标画面；当前图可保留为人工证据，但不计入自动目标覆盖。',
        ),
      );
    }
  }

  if (location.source === 'unavailable') {
    issues.push(
      issue(
        'location.missing',
        '缺少事发道路',
        location.reason,
        '人工填写并核对实际行驶道路。',
      ),
    );
  } else if (location.ambiguous) {
    issues.push(
      issue(
        'location.ambiguous',
        '邻近道路有歧义',
        location.reason,
        '结合原片和行驶方向选择实际道路。',
      ),
    );
  } else if (location.distanceUncertain) {
    issues.push(
      issue(
        'location.distance-uncertain',
        '地图道路距离不确定',
        location.reason,
        '核对原片后人工填写实际行驶道路。',
      ),
    );
  }

  if (behavior.status === 'model-unbound') {
    issues.push(
      issue(
        'behavior.unbound',
        '模型行为没有目标锚点',
        behavior.reason,
        '人工核对画面并填写描述；不要把模型结果当作目标车辆的确定结论。',
      ),
    );
  } else if (behavior.status === 'missing') {
    issues.push(
      issue(
        'behavior.missing',
        '缺少行为描述',
        behavior.reason,
        '只填写画面中人工核对的现象，违法代码保持可选。',
      ),
    );
  }

  const status: EventAssessmentStatus = !analysis
    ? '待分析'
    : !target || targetStatus === 'ambiguous' || targetStatus === 'unique-candidate'
      ? '需选目标'
      : !evidenceComplete
        ? '证据不足'
        : '待核对';

  return {
    version: EVENT_ASSESSMENT_VERSION,
    inputFingerprint: inputFingerprint(input, analysis),
    target: targetAssessment,
    evidence: evidenceAssessment,
    location,
    behavior,
    // The construction above intentionally adds issue groups in target → time → process → location → behavior order.
    issues,
    status,
  };
}

export const buildEventAssessment = assessEvent;
