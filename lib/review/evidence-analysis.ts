import { evidenceRoles, validateEvidence, type EvidenceSelection, type EvidenceVideo } from './evidence.ts';
import { samePlateText } from './plate-change.ts';

/** Identity follows the chosen source frames, independent of display order or checkboxes. */
export function evidenceAnalysisKey(frames: readonly EvidenceSelection[]): string {
  return JSON.stringify(evidenceRoles.map(role => {
    const frame = frames.find(item => item.role === role);
    return frame ? [role, frame.videoId, frame.sourceFingerprint, frame.offsetSeconds] : null;
  }));
}

export function selectedAnalysisIssue(frames: readonly EvidenceSelection[], videos: readonly EvidenceVideo[], plate?: string, plateConfirmed = false): string | null {
  const issue = validateEvidence(frames, videos, false);
  if (issue) return issue;
  if (frames.some(frame => !frame.manualConfirmed)) return '请先确认三张证据图。';
  if (plate !== undefined && (!plate.trim() || !plateConfirmed)) return '请先确认目标车牌。';
  return null;
}

export function confirmedAnalysisPlate(scope: { evidenceKey?: string; confirmedPlate?: string } | null, frames: readonly EvidenceSelection[], plate: string): boolean {
  return Boolean(frames.length===3 && evidenceRoles.every(role=>frames.some(f=>f.role===role)) && scope?.evidenceKey === evidenceAnalysisKey(frames) && scope.confirmedPlate && samePlateText(scope.confirmedPlate, plate) && frames.every(frame => frame.manualConfirmed));
}
