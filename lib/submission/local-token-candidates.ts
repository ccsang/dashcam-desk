import type {
  LocalTokenCandidate,
  LocalTokenReadResult,
  LocalTokenUserProfile,
} from '../plugins/contracts.ts';
import type { SessionCheckResult } from './check-session.ts';

export function collectLocalTokenCandidates(
  rec: Pick<
    LocalTokenReadResult,
    'token' | 'sequence' | 'profile' | 'sourcePath' | 'updatedAtMs' | 'userInfo' | 'candidates'
  >,
): LocalTokenCandidate[] {
  const raw: LocalTokenCandidate[] =
    Array.isArray(rec.candidates) && rec.candidates.length > 0
      ? rec.candidates
      : rec.token
        ? [
            {
              token: rec.token,
              sequence: rec.sequence,
              profile: rec.profile,
              sourcePath: rec.sourcePath,
              updatedAtMs: rec.updatedAtMs,
              userInfo: rec.userInfo,
            },
          ]
        : [];
  const seen = new Set<string>();
  const deduped: LocalTokenCandidate[] = [];
  for (const cand of raw) {
    if (!cand || typeof cand.token !== 'string') continue;
    const trimmed = cand.token.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push({ ...cand, token: trimmed });
  }
  return deduped;
}

export async function verifyLocalTokenCandidates<T extends Pick<SessionCheckResult, 'status'>>(
  rec: Pick<
    LocalTokenReadResult,
    'token' | 'sequence' | 'profile' | 'sourcePath' | 'updatedAtMs' | 'userInfo' | 'candidates'
  >,
  checkOne: (token: string, userInfo?: LocalTokenUserProfile | null) => Promise<T>,
): Promise<{ check: T; matchedCandidate: LocalTokenCandidate } | null> {
  const candidates = collectLocalTokenCandidates(rec);
  if (candidates.length === 0) return null;

  let fallbackCheck = await checkOne(candidates[0].token, candidates[0].userInfo ?? rec.userInfo);
  let fallbackCandidate = candidates[0];
  if (fallbackCheck.status === 'valid') {
    return { check: fallbackCheck, matchedCandidate: fallbackCandidate };
  }

  for (let i = 1; i < candidates.length; i++) {
    const candidate = candidates[i];
    const nextCheck = await checkOne(candidate.token, candidate.userInfo ?? rec.userInfo);
    if (nextCheck.status === 'valid') {
      return { check: nextCheck, matchedCandidate: candidate };
    }
    if (fallbackCheck.status === 'unknown' && nextCheck.status === 'expired') {
      fallbackCheck = nextCheck;
      fallbackCandidate = candidate;
    }
  }

  return { check: fallbackCheck, matchedCandidate: fallbackCandidate };
}
