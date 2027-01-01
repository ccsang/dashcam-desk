import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import * as fc from 'fast-check';

import {
  alignExportRange,
  defaultExportRange,
  narrowExportRangeToUsedSources,
  rebaseExportRange,
  validateExportRange,
  type ExportRange,
} from '../lib/export/selected-range.ts';
import { formatTrimTime, parseTrimTime } from '../lib/export/trim-time.ts';
import {
  activeExport,
  contentFingerprint,
  resolveCaseState,
} from '../lib/history/lifecycle-server.ts';
import {
  gpsDistanceMeters,
  matchEventPhotoToVideos,
} from '../lib/matcher/event-matcher.ts';
import {
  parseExifDateTime,
  parseFilenameTimestamp,
} from '../lib/media/date.ts';
import { gpsAtTime, parseGpsDat } from '../lib/media/gps-dat.ts';
import type { PhotoMediaFile, VideoMediaFile } from '../lib/media/types.ts';
import {
  parseVideoClockSegments,
  videoOffsetAt,
  videoTimeAt,
  type VideoTimeline,
} from '../lib/media/video-timeline.ts';
import {
  compareVersions,
  configFingerprint,
  publicHttpsOrigin,
  satisfiesVersion,
} from '../lib/plugins/manifest.ts';
import { safePackageName } from '../lib/plugins/package-files.ts';
import {
  bd09ToGcj02,
  gcj02ToBd09,
  wgs84ToGcj02,
} from '../lib/recognition/coordinates.ts';
import { evidenceWindow } from '../lib/recognition/evidence-window.ts';
import type { ReviewDraft, ReviewExport } from '../lib/review/document.ts';
import { resolveReviewedGps } from '../lib/review/gps.ts';
import { caseSubmissionBlock } from '../lib/submission/case-lock.ts';
import {
  platformPlateNumber,
  resolvePlatformViolation,
  suggestPlatformVehicleType,
} from '../lib/submission/catalog.ts';
import { maskProfilePreview } from '../lib/submission/check-session.ts';
import type { SubmissionJob } from '../lib/submission/types.ts';
import { parseTelemetry } from '../lib/telemetry/local.ts';

const RUNS = 150;
const BASE_EPOCH = Date.UTC(2026, 8, 5, 4, 0, 0);

const PROVINCES = [
  '京',
  '津',
  '沪',
  '渝',
  '冀',
  '豫',
  '云',
  '辽',
  '黑',
  '湘',
  '皖',
  '鲁',
  '新',
  '苏',
  '浙',
  '赣',
  '鄂',
  '桂',
  '甘',
  '晋',
  '蒙',
  '陕',
  '吉',
  '闽',
  '贵',
  '粤',
  '青',
  '藏',
  '川',
  '宁',
  '琼',
] as const;

const ALPHANUM = 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789';
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const SEPARATORS = ['·', '•', '‧', '.', ' ', '-', ''] as const;

function makeDraft(overrides: Partial<ReviewDraft> = {}): ReviewDraft {
  return {
    sourceKey: 'src-key-synthetic-1',
    videoId: 'vid-synthetic-1',
    videoStartTime: '2026-09-05T04:00:00.000Z',
    videoDurationSeconds: 60,
    originalPhotoTime: '2026-09-05T04:00:20.000Z',
    timeOffsetSeconds: 0,
    eventTime: '2026-09-05T04:00:20.000Z',
    fields: {
      plate: '粤B00001',
      road: '合成测试大道',
      direction: '东行',
      nearbyIntersection: '合成路口',
      violationType: '压实线',
      violationCode: '81031',
    },
    dirty: {},
    analysis: null,
    evidence: [
      {
        role: 'during',
        videoId: 'vid-synthetic-1',
        sourceFingerprint: 'fp-synthetic-1',
        offsetSeconds: 20,
        manualConfirmed: true,
        plateReadable: true,
      },
    ],
    status: 'confirmed',
    ...overrides,
  };
}

function makeJob(overrides: Partial<SubmissionJob>): SubmissionJob {
  return {
    id: 'job-default',
    caseId: 'case-1',
    exportId: 'exp-1',
    fingerprint: 'a'.repeat(64),
    action: 'submit',
    state: 'succeeded',
    plate: '粤B00001',
    eventTime: '2026-09-05T04:00:20.000Z',
    type: 4,
    createdAt: '2026-09-05T05:00:00.000Z',
    updatedAt: '2026-09-05T05:00:00.000Z',
    message: 'synthetic',
    progress: 100,
    ...overrides,
  };
}

function isContiguousSubslice(
  full: readonly string[],
  sub: readonly string[],
): boolean {
  if (sub.length === 0 || sub.length > full.length) return false;
  for (let start = 0; start <= full.length - sub.length; start += 1) {
    let ok = true;
    for (let i = 0; i < sub.length; i += 1) {
      if (full[start + i] !== sub[i]) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

void describe('timeline, event window, and export range invariants', () => {
  void test('formatTrimTime and parseTrimTime round-trip cleanly without :60 overflow', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 7200 * 1000 }),
        fc.integer({ min: 0, max: 3 }),
        (ms, digits) => {
          const seconds = ms / 1000;
          const formatted = formatTrimTime(seconds, digits);
          assert.match(formatted, /^\d{2,}:[0-5]\d(?:\.\d+)?$/u);
          const scale = 10 ** digits;
          const expected = Math.round(seconds * scale) / scale;
          const parsed = parseTrimTime(formatted);
          assert.notEqual(parsed, null);
          assert.ok(Math.abs((parsed ?? 0) - expected) < 1e-9);
        },
      ),
      { numRuns: RUNS },
    );
  });

  void test('parseTrimTime rejects malformed or overflowing second values', async () => {
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.integer({ min: 1, max: 999 }).map((n) => `-${n}`),
          fc
            .tuple(
              fc.integer({ min: 0, max: 120 }),
              fc.integer({ min: 60, max: 99 }),
            )
            .map(([m, s]) => `${m}:${String(s).padStart(2, '0')}`),
          fc.stringMatching(/^[a-zA-Z]+$/u).map((s) => `12:34${s}`),
        ),
        (bad) => {
          assert.equal(parseTrimTime(bad), null);
        },
      ),
      { numRuns: RUNS },
    );
  });

  void test('rebaseExportRange preserves interval duration and fails closed on non-contiguous sources', async () => {
    const segArb = fc.integer({ min: 5, max: 120 });
    await fc.assert(
      fc.property(
        fc.array(segArb, { minLength: 0, maxLength: 3 }),
        fc.array(segArb, { minLength: 1, maxLength: 3 }),
        fc.array(segArb, { minLength: 0, maxLength: 3 }),
        fc.double({ min: 0, max: 0.9, noNaN: true }),
        fc.double({ min: 0.01, max: 1, noNaN: true }),
        (prefixDurs, coreDurs, suffixDurs, startFrac, spanFrac) => {
          const prefix = prefixDurs.map((d, i) => ({
            id: `p-${i}`,
            durationSeconds: d,
          }));
          const core = coreDurs.map((d, i) => ({
            id: `c-${i}`,
            durationSeconds: d,
          }));
          const suffix = suffixDurs.map((d, i) => ({
            id: `s-${i}`,
            durationSeconds: d,
          }));
          const coreDuration = core.reduce(
            (sum, s) => sum + s.durationSeconds,
            0,
          );
          const startSeconds = startFrac * coreDuration;
          const endSeconds = Math.min(
            coreDuration,
            startSeconds + Math.max(0.05, spanFrac * (coreDuration - startSeconds)),
          );
          if (endSeconds <= startSeconds) return;

          const original: ExportRange = {
            startSeconds,
            endSeconds,
            sourceVideoIds: core.map((s) => s.id),
          };
          const expanded = [...prefix, ...core, ...suffix];
          const rebased = rebaseExportRange(original, expanded);
          assert.ok(rebased !== null);
          assert.ok(
            Math.abs(
              rebased.endSeconds -
                rebased.startSeconds -
                (original.endSeconds - original.startSeconds),
            ) < 1e-9,
          );
          const totalDuration = expanded.reduce(
            (sum, s) => sum + s.durationSeconds,
            0,
          );
          validateExportRange(
            rebased,
            totalDuration,
            expanded.map((s) => s.id),
          );

          // Fail closed when a source ID is missing or broken.
          const broken = expanded.filter((s) => s.id !== core[0].id);
          assert.equal(rebaseExportRange(original, broken), null);
        },
      ),
      { numRuns: RUNS },
    );
  });

  void test('narrowExportRangeToUsedSources preserves duration, required IDs, and contiguous order', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 5, max: 60 }), {
          minLength: 2,
          maxLength: 6,
        }),
        fc.double({ min: 0, max: 0.85, noNaN: true }),
        fc.double({ min: 0.05, max: 1, noNaN: true }),
        fc.array(fc.integer({ min: 0, max: 5 }), {
          minLength: 0,
          maxLength: 3,
        }),
        (durs, startFrac, spanFrac, reqIndexes) => {
          const sources = durs.map((d, i) => ({
            id: `seg-${i}`,
            durationSeconds: d,
          }));
          const totalDuration = sources.reduce(
            (sum, s) => sum + s.durationSeconds,
            0,
          );
          const startSeconds = startFrac * totalDuration;
          const endSeconds = Math.min(
            totalDuration,
            startSeconds +
              Math.max(0.1, spanFrac * (totalDuration - startSeconds)),
          );
          const original: ExportRange = {
            startSeconds,
            endSeconds,
            sourceVideoIds: sources.map((s) => s.id),
          };
          const requiredIds = [
            ...new Set(
              reqIndexes
                .filter((i) => i < sources.length)
                .map((i) => sources[i].id),
            ),
          ];

          const narrowed = narrowExportRangeToUsedSources(
            original,
            sources,
            requiredIds,
          );
          assert.ok(narrowed !== undefined);
          assert.ok(
            isContiguousSubslice(original.sourceVideoIds, narrowed.sourceVideoIds),
          );
          for (const reqId of requiredIds) {
            assert.ok(narrowed.sourceVideoIds.includes(reqId));
          }
          assert.ok(
            Math.abs(
              narrowed.endSeconds -
                narrowed.startSeconds -
                (original.endSeconds - original.startSeconds),
            ) < 1e-9,
          );
          const keptDuration = narrowed.sourceVideoIds.reduce((sum, id) => {
            const match = sources.find((s) => s.id === id);
            return sum + (match?.durationSeconds ?? 0);
          }, 0);
          validateExportRange(narrowed, keptDuration, narrowed.sourceVideoIds);
        },
      ),
      { numRuns: RUNS },
    );
  });

  void test('defaultExportRange and alignExportRange stay bounded and enclose target boundaries', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 300 }),
        fc.array(fc.double({ min: 0, max: 1, noNaN: true }), {
          minLength: 1,
          maxLength: 5,
        }),
        fc.double({ min: 0, max: 0.85, noNaN: true }),
        fc.double({ min: 0.05, max: 1, noNaN: true }),
        (duration, fracs, startFrac, spanFrac) => {
          const offsets = fracs.map((f) => f * duration);
          const def = defaultExportRange(duration, offsets);
          assert.ok(def.startSeconds >= 0);
          assert.ok(def.endSeconds > def.startSeconds);
          assert.ok(def.endSeconds <= duration + 1e-9);

          const start = startFrac * duration;
          const end = Math.min(
            duration,
            start + Math.max(0.1, spanFrac * (duration - start)),
          );
          const keys = [0];
          for (let k = 2; k < duration; k += 2) keys.push(k);
          const aligned = alignExportRange(start, end, keys, duration);
          assert.ok(aligned.startSeconds >= 0);
          assert.ok(aligned.endSeconds > aligned.startSeconds);
          assert.ok(aligned.endSeconds <= duration + 1e-9);
          assert.ok(aligned.startSeconds <= start + 1e-5);
          assert.ok(aligned.endSeconds >= Math.min(duration, end) - 1e-9);
        },
      ),
      { numRuns: RUNS },
    );
  });

  void test('videoTimeAt and videoOffsetAt round-trip across piecewise clock segments', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1000, max: 15000 }), {
          minLength: 1,
          maxLength: 5,
        }),
        fc.array(fc.integer({ min: 0, max: 300_000 }), {
          minLength: 5,
          maxLength: 5,
        }),
        fc.double({ min: 0, max: 0.999, noNaN: true }),
        (segDursMs, driftsMs, frac) => {
          const totalMs = segDursMs.reduce((sum, d) => sum + d, 0);
          const durationSeconds = totalMs / 1000;
          let cursorOffsetMs = 0;
          let cursorClockMs = BASE_EPOCH;
          const clockSegments = segDursMs.map((durMs, idx) => {
            if (idx > 0) cursorClockMs += driftsMs[idx % driftsMs.length];
            const segment = {
              offsetSeconds: cursorOffsetMs / 1000,
              startTime: new Date(cursorClockMs).toISOString(),
            };
            cursorOffsetMs += durMs;
            cursorClockMs += durMs;
            return segment;
          });
          const timeline: VideoTimeline = {
            startTime: clockSegments[0].startTime,
            clockSegments,
          };
          const parsed = parseVideoClockSegments(
            clockSegments,
            durationSeconds,
          );
          assert.equal(parsed?.length, clockSegments.length);

          const offsetSeconds = Math.floor(frac * totalMs) / 1000;
          const iso = videoTimeAt(timeline, offsetSeconds);
          const back = videoOffsetAt(timeline, durationSeconds, iso);
          assert.notEqual(back, null);
          assert.ok(Math.abs((back ?? 0) - offsetSeconds) < 1e-3);
        },
      ),
      { numRuns: RUNS },
    );
  });

  void test('parseVideoClockSegments fails closed on invalid start, order, or out-of-range offsets', () => {
    assert.throws(() =>
      parseVideoClockSegments(
        [{ offsetSeconds: 1, startTime: '2026-09-05T04:00:00.000Z' }],
        30,
      ),
    );
    assert.throws(() =>
      parseVideoClockSegments(
        [
          { offsetSeconds: 0, startTime: '2026-09-05T04:00:00.000Z' },
          { offsetSeconds: 10, startTime: '2026-09-05T04:00:10.000Z' },
          { offsetSeconds: 10, startTime: '2026-09-05T04:00:20.000Z' },
        ],
        30,
      ),
    );
    assert.throws(() =>
      parseVideoClockSegments(
        [{ offsetSeconds: 0, startTime: '2026-09-05T04:00:00.000Z' },
          { offsetSeconds: 30, startTime: '2026-09-05T04:00:30.000Z' }],
        30,
      ),
    );
  });

  void test('evidenceWindow returns strictly increasing relativeSeconds inside [0, durationSeconds)', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 60 }),
        fc.integer({ min: 0, max: 60 }),
        fc.integer({ min: 10, max: 120 }),
        fc.integer({ min: 0, max: 90 }),
        (before, after, durationSeconds, eventShift) => {
          const eventTime = new Date(BASE_EPOCH + eventShift * 1000).toISOString();
          const videos = [
            {
              id: 'v1',
              path: '/synthetic/v1.mp4',
              startTime: new Date(BASE_EPOCH).toISOString(),
              durationSeconds,
            },
          ];
          const samples = evidenceWindow(eventTime, videos, { before, after });
          for (let i = 0; i < samples.length; i += 1) {
            const sample = samples[i];
            assert.ok(sample.relativeSeconds >= -before);
            assert.ok(sample.relativeSeconds <= after);
            assert.ok(sample.offsetSeconds >= 0);
            assert.ok(sample.offsetSeconds < durationSeconds);
            if (i > 0) {
              assert.ok(sample.relativeSeconds > samples[i - 1].relativeSeconds);
            }
          }
        },
      ),
      { numRuns: RUNS },
    );
  });

  void test('matchEventPhotoToVideos keeps inputs immutable and prefers containing interval', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 120_000 }),
        fc.integer({ min: 1_000, max: 60_000 }),
        fc.integer({ min: -50_000, max: 50_000 }),
        (startShiftMs, durMs, otherShiftMs) => {
          const containingStart = BASE_EPOCH + startShiftMs;
          const eventTimeMs = containingStart + Math.floor(durMs / 2);
          const photo: PhotoMediaFile = {
            id: 'photo-1',
            kind: 'photo',
            path: '/synthetic/photo.jpg',
            name: 'photo.jpg',
            relativePath: 'photo.jpg',
            size: 100,
            mtimeMs: eventTimeMs,
            capturedAt: new Date(eventTimeMs),
            timestampSource: 'exif',
            gps: null,
            durationMs: null,
          };
          const vNear: VideoMediaFile = {
            id: 'v-near',
            kind: 'video',
            path: '/synthetic/near.mp4',
            name: 'near.mp4',
            relativePath: 'near.mp4',
            size: 100,
            mtimeMs: BASE_EPOCH,
            capturedAt: new Date(containingStart + durMs + 500 + Math.abs(otherShiftMs)),
            timestampSource: 'filename',
            gps: null,
            durationMs: 1000,
          };
          const vContain: VideoMediaFile = {
            id: 'v-contain',
            kind: 'video',
            path: '/synthetic/contain.mp4',
            name: 'contain.mp4',
            relativePath: 'contain.mp4',
            size: 100,
            mtimeMs: containingStart,
            capturedAt: new Date(containingStart),
            timestampSource: 'filename',
            gps: null,
            durationMs: durMs,
          };
          const input = [vNear, vContain];
          const idsBefore = input.map((v) => v.id);
          const match = matchEventPhotoToVideos(photo, input);
          assert.deepEqual(
            input.map((v) => v.id),
            idsBefore,
          );
          assert.notEqual(match, null);
          assert.equal(match?.isInsideVideo, true);
          assert.equal(match?.intervalDistanceMs, 0);
          assert.equal(match?.video.id, 'v-contain');
        },
      ),
      { numRuns: RUNS },
    );
  });
});

void describe('coordinate conversion, GPS parsing, and spatial invariants', () => {
  void test('wgs84ToGcj02 is identity outside China and bounded inside China', async () => {
    await fc.assert(
      fc.property(
        fc.double({ min: -89, max: 89, noNaN: true }),
        fc.double({ min: -179, max: 179, noNaN: true }),
        (lat, lon) => {
          const outside =
            lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271;
          const converted = wgs84ToGcj02(lat, lon);
          assert.ok(Number.isFinite(converted.latitude));
          assert.ok(Number.isFinite(converted.longitude));
          if (outside) {
            assert.equal(converted.latitude, lat);
            assert.equal(converted.longitude, lon);
          } else {
            assert.ok(Math.abs(converted.latitude - lat) < 0.02);
            assert.ok(Math.abs(converted.longitude - lon) < 0.02);
          }
        },
      ),
      { numRuns: RUNS },
    );
  });

  void test('gcj02ToBd09 and bd09ToGcj02 round-trip within 2e-5 degrees inside China', async () => {
    await fc.assert(
      fc.property(
        fc.double({ min: 15, max: 50, noNaN: true }),
        fc.double({ min: 75, max: 130, noNaN: true }),
        (lat, lon) => {
          const bd = gcj02ToBd09(lat, lon);
          const back = bd09ToGcj02(bd.latitude, bd.longitude);
          assert.ok(Math.abs(back.latitude - lat) < 2e-5);
          assert.ok(Math.abs(back.longitude - lon) < 2e-5);
        },
      ),
      { numRuns: RUNS },
    );
  });

  void test('resolveReviewedGps inverts GCJ-02 accurately and rejects invalid inputs', async () => {
    await fc.assert(
      fc.property(
        fc.double({ min: 15, max: 50, noNaN: true }),
        fc.double({ min: 75, max: 130, noNaN: true }),
        (lat, lon) => {
          const gcj = wgs84ToGcj02(lat, lon);
          const resolved = resolveReviewedGps({
            latitude: gcj.latitude.toFixed(6),
            longitude: gcj.longitude.toFixed(6),
            sourceCoordinateSystem: 'GCJ-02',
            source: 'manual',
            confirmed: true,
          });
          assert.notEqual(resolved, null);
          const remapped = wgs84ToGcj02(
            resolved?.latitude ?? 0,
            resolved?.longitude ?? 0,
          );
          assert.ok(Math.abs(remapped.latitude - gcj.latitude) < 1e-5);
          assert.ok(Math.abs(remapped.longitude - gcj.longitude) < 1e-5);
        },
      ),
      { numRuns: RUNS },
    );

    const badCases = [
      { latitude: '90.1', longitude: '110', sourceCoordinateSystem: 'WGS-84' },
      { latitude: '-91', longitude: '110', sourceCoordinateSystem: 'WGS-84' },
      { latitude: '22', longitude: '180.5', sourceCoordinateSystem: 'WGS-84' },
      { latitude: '', longitude: '110', sourceCoordinateSystem: 'WGS-84' },
      { latitude: 'NaN', longitude: '110', sourceCoordinateSystem: 'WGS-84' },
      { latitude: '22', longitude: '110', sourceCoordinateSystem: 'BD-09' },
    ];
    for (const bad of badCases) {
      assert.equal(
        resolveReviewedGps({
          ...bad,
          sourceCoordinateSystem: bad.sourceCoordinateSystem as
            | 'WGS-84'
            | 'GCJ-02',
          source: 'manual',
          confirmed: false,
        }),
        null,
      );
    }
  });

  void test('gpsDistanceMeters satisfies metric space axioms', async () => {
    const ptArb = fc.record({
      latitude: fc.double({ min: -89, max: 89, noNaN: true }),
      longitude: fc.double({ min: -179, max: 179, noNaN: true }),
    });
    await fc.assert(
      fc.property(ptArb, ptArb, ptArb, (a, b, c) => {
        const dab = gpsDistanceMeters(a, b);
        const dba = gpsDistanceMeters(b, a);
        const dac = gpsDistanceMeters(a, c);
        const dbc = gpsDistanceMeters(b, c);
        assert.ok(dab >= 0);
        assert.equal(gpsDistanceMeters(a, a), 0);
        assert.ok(Math.abs(dab - dba) < 1e-6);
        assert.ok(dac <= dab + dbc + 1e-3);
      }),
      { numRuns: RUNS },
    );
  });

  void test('parseGpsDat sorts monotonically and gpsAtTime interpolates within endpoints', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 30 }),
        fc.integer({ min: 2, max: 20 }),
        fc.double({ min: 18, max: 45, noNaN: true }),
        fc.double({ min: 100, max: 125, noNaN: true }),
        fc.double({ min: -0.01, max: 0.01, noNaN: true }),
        fc.double({ min: -0.01, max: 0.01, noNaN: true }),
        fc.double({ min: 0.01, max: 0.99, noNaN: true }),
        (startSec, gapSec, lat1, lon1, dLat, dLon, frac) => {
          const lat2 = lat1 + dLat;
          const lon2 = lon1 + dLon;
          const fmtStamp = (sec: number) =>
            `202609051200${String(sec).padStart(2, '0')}`;
          const t1 = fmtStamp(startSec);
          const t2 = fmtStamp(startSec + gapSec);
          const raw = [
            `${t2},${lat2.toFixed(6)},N,${lon2.toFixed(6)},E,0,15`,
            `20260905120001,99.5,N,110.0,E,0,10`,
            `${t1},${lat1.toFixed(6)},N,${lon1.toFixed(6)},E,0,10`,
          ].join('\n');
          const points = parseGpsDat(raw);
          assert.equal(points.length, 2);
          assert.ok(
            points[0].capturedAt.getTime() <= points[1].capturedAt.getTime(),
          );
          const targetMs =
            points[0].capturedAt.getTime() +
            Math.round(
              frac *
                (points[1].capturedAt.getTime() -
                  points[0].capturedAt.getTime()),
            );
          const interp = gpsAtTime(points, new Date(targetMs));
          assert.notEqual(interp, null);
          assert.ok(
            (interp?.latitude ?? 0) >= Math.min(lat1, lat2) - 1e-6 &&
              (interp?.latitude ?? 0) <= Math.max(lat1, lat2) + 1e-6,
          );
          assert.ok(
            (interp?.longitude ?? 0) >= Math.min(lon1, lon2) - 1e-6 &&
              (interp?.longitude ?? 0) <= Math.max(lon1, lon2) + 1e-6,
          );
        },
      ),
      { numRuns: RUNS },
    );
  });
});

void describe('plate, date, package path normalization and redaction invariants', () => {
  void test('platformPlateNumber and suggestPlatformVehicleType are invariant to separators and casing', async () => {
    const suffixArb = fc
      .array(fc.constantFrom(...ALPHANUM.split('')), { minLength: 5, maxLength: 6 })
      .map((arr) => arr.join(''));
    await fc.assert(
      fc.property(
        fc.constantFrom(...PROVINCES),
        fc.constantFrom(...LETTERS.split('')),
        suffixArb,
        fc.array(fc.constantFrom(...SEPARATORS), {
          minLength: 7,
          maxLength: 9,
        }),
        fc.boolean(),
        (prov, city, suffix, seps, lower) => {
          const clean = `${prov}${city}${suffix}`;
          let noisy = '';
          for (let i = 0; i < clean.length; i += 1) {
            noisy += clean[i] + (seps[i] ?? '');
          }
          if (lower) noisy = noisy.toLowerCase();

          const normClean = platformPlateNumber(clean);
          const normNoisy = platformPlateNumber(noisy);
          assert.equal(normNoisy, normClean);
          assert.equal(platformPlateNumber(normNoisy), normNoisy);
          assert.equal(normNoisy, normNoisy.toUpperCase());
          assert.equal(/[·•‧.\s-]/u.test(normNoisy), false);
          assert.equal(
            suggestPlatformVehicleType(noisy),
            suggestPlatformVehicleType(clean),
          );
        },
      ),
      { numRuns: RUNS },
    );
  });

  void test('resolvePlatformViolation fails closed on unknown violation codes', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 90000, max: 99999 }).map(String),
        (unknownCode) => {
          assert.equal(
            resolvePlatformViolation(unknownCode, '未知合成违法类型'),
            undefined,
          );
        },
      ),
      { numRuns: RUNS },
    );
  });

  void test('parseExifDateTime and parseFilenameTimestamp match exact UTC instants and reject invalid dates', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 2020, max: 2035 }),
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1, max: 28 }),
        fc.integer({ min: 0, max: 23 }),
        fc.integer({ min: 0, max: 59 }),
        fc.integer({ min: 0, max: 59 }),
        fc.integer({ min: -12, max: 14 }),
        (year, month, day, hour, minute, second, offsetHour) => {
          const pad = (n: number) => String(n).padStart(2, '0');
          const sign = offsetHour < 0 ? '-' : '+';
          const offsetStr = `${sign}${pad(Math.abs(offsetHour))}:00`;
          const expectedMs = Date.UTC(
            year,
            month - 1,
            day,
            hour - offsetHour,
            minute,
            second,
          );

          const exif = `${year}:${pad(month)}:${pad(day)} ${pad(hour)}:${pad(minute)}:${pad(second)}${offsetStr}`;
          const parsedExif = parseExifDateTime(exif);
          assert.equal(parsedExif?.getTime(), expectedMs);

          const file = `VID_${year}${pad(month)}${pad(day)}_${pad(hour)}${pad(minute)}${pad(second)}${offsetStr}.MP4`;
          const parsedFile = parseFilenameTimestamp(file);
          assert.equal(parsedFile?.getTime(), expectedMs);
        },
      ),
      { numRuns: RUNS },
    );

    const invalidDates = [
      '2025:02:29 12:00:00Z',
      '2026:02:30 12:00:00Z',
      '2026:04:31 12:00:00Z',
      '2026:13:01 12:00:00Z',
      '2026:01:01 24:00:00Z',
      '2026:01:01 12:60:00Z',
      '2026:01:01 12:00:60Z',
    ];
    for (const invalid of invalidDates) {
      assert.equal(parseExifDateTime(invalid), null);
      const compact = invalid
        .replace(/:/gu, '')
        .replace(' ', '_');
      assert.equal(parseFilenameTimestamp(compact), null);
    }
  });

  void test('safePackageName accepts valid NFC paths and rejects traversal, reserved names, and overlong paths', async () => {
    const segArb = fc
      .stringMatching(/^[a-zA-Z0-9_-]{1,12}$/u)
      .filter((s) => !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu.test(s));
    await fc.assert(
      fc.property(
        fc.array(segArb, { minLength: 1, maxLength: 4 }),
        (segments) => {
          const valid = `${segments.join('/')}.js`;
          assert.equal(safePackageName(valid), valid);
        },
      ),
      { numRuns: RUNS },
    );

    const badNames = [
      '../secret.js',
      'a/./b.js',
      'a//b.js',
      'a\\b.js',
      'trailing. ',
      'trailing.',
      'CON',
      'prn.txt',
      'AUX.js',
      'nul',
      'COM1.js',
      'lpt9.json',
      'a'.repeat(161),
    ];
    for (const bad of badNames) {
      assert.throws(() => safePackageName(bad));
    }
  });

  void test('maskProfilePreview masks sensitive values and parseTelemetry drops all non-allowlisted fields', async () => {
    await fc.assert(
      fc.property(
        fc.stringMatching(/^[a-zA-Z]{2,12}$/u),
        fc.stringMatching(/^[0-9]{8,18}$/u),
        fc.stringMatching(/^[0-9A-Za-z]{8,18}$/u),
        (name, mobile, idCard) => {
          const masked = maskProfilePreview({
            name,
            mobile,
            id_card: idCard,
            is_real_name: 1,
          });
          assert.ok(masked.nameMasked.includes('*'));
          assert.notEqual(masked.nameMasked, name);
          assert.ok(masked.mobileMasked.includes('*'));
          assert.notEqual(masked.mobileMasked, mobile);
          assert.ok(masked.idCardMasked.includes('*'));
          assert.notEqual(masked.idCardMasked, idCard);
        },
      ),
      { numRuns: RUNS },
    );

    const forbiddenKeys = [
      'plate',
      'token',
      'receipt',
      'path',
      'gps',
      'mobile',
      'id_card',
    ];
    await fc.assert(
      fc.property(
        fc.stringMatching(/^[a-zA-Z0-9_-]{3,20}$/u),
        fc.stringMatching(/^[a-zA-Z0-9]{1,12}$/u),
        (secretVal, extraKey) => {
          const key = `x_${extraKey}`;
          const parsed = parseTelemetry({
            name: 'review_open',
            eventId: 'evt-synthetic-1',
            sessionId: 'sess-synthetic-1',
            plate: secretVal,
            token: secretVal,
            receipt: secretVal,
            path: `/tmp/${secretVal}`,
            gps: { latitude: 22.5, longitude: 113.9 },
            mobile: secretVal,
            id_card: secretVal,
            [key]: secretVal,
          });
          for (const k of [...forbiddenKeys, key]) {
            assert.equal(Object.hasOwn(parsed, k), false);
          }
        },
      ),
      { numRuns: RUNS },
    );
  });
});

void describe('plugin manifest, lifecycle state machine, and submission lock invariants', () => {
  void test('compareVersions forms a total order and satisfiesVersion respects SemVer operators', async () => {
    const verArb = fc
      .tuple(
        fc.integer({ min: 0, max: 10 }),
        fc.integer({ min: 0, max: 20 }),
        fc.integer({ min: 0, max: 20 }),
      )
      .map(([a, b, c]) => `${a}.${b}.${c}`);

    await fc.assert(
      fc.property(verArb, verArb, verArb, (a, b, c) => {
        assert.equal(compareVersions(a, a), 0);
        assert.equal(
          Math.sign(compareVersions(a, b)) + Math.sign(compareVersions(b, a)),
          0,
        );
        if (compareVersions(a, b) <= 0 && compareVersions(b, c) <= 0) {
          assert.ok(compareVersions(a, c) <= 0);
        }
        assert.equal(satisfiesVersion(a, a), true);
        assert.equal(satisfiesVersion(a, `^${a}`), true);
        assert.equal(satisfiesVersion(a, `~${a}`), true);
      }),
      { numRuns: RUNS },
    );
    assert.equal(satisfiesVersion('1.4.2', '^1.2.3'), true);
    assert.equal(satisfiesVersion('2.0.0', '^1.2.3'), false);
    assert.equal(satisfiesVersion('1.2.9', '~1.2.3'), true);
    assert.equal(satisfiesVersion('1.3.0', '~1.2.3'), false);
  });

  void test('publicHttpsOrigin blocks non-HTTPS, custom ports, IPs, credentials, and private TLDs', () => {
    const badOrigins = [
      'http://api.example.com',
      'https://api.example.com:8443',
      'https://127.0.0.1',
      'https://[::1]',
      'https://user:pass@api.example.com',
      'https://api.example.com/path',
      'https://api.example.com?a=1',
      'https://service.local',
      'https://service.localhost',
      'https://service.internal',
      'https://service.lan',
      'https://service.onion',
      'https://service.invalid',
    ];
    for (const origin of badOrigins) {
      assert.throws(() => publicHttpsOrigin(origin));
    }
    assert.equal(
      publicHttpsOrigin('https://api.example.com').origin,
      'https://api.example.com',
    );
  });

  void test('configFingerprint is invariant under key permutation', async () => {
    await fc.assert(
      fc.property(
        fc.uniqueArray(
          fc.tuple(
            fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9_]{0,12}$/u),
            fc.oneof(
              fc.string({ maxLength: 16 }),
              fc.integer({ min: -100, max: 100 }),
              fc.boolean(),
            ),
          ),
          { selector: ([k]) => k, minLength: 1, maxLength: 8 },
        ),
        (entries) => {
          const forward = Object.fromEntries(entries);
          const reversed = Object.fromEntries([...entries].reverse());
          assert.equal(configFingerprint(forward), configFingerprint(reversed));
        },
      ),
      { numRuns: RUNS },
    );
  });

  void test('contentFingerprint ignores UI flags, tracks material changes, and resolveCaseState stays idempotent and fail-closed', async () => {
    await fc.assert(
      fc.property(
        fc.stringMatching(/^[0-9A-Z]{4,6}$/u),
        fc.stringMatching(/^[a-z]{3,10}$/u),
        fc.boolean(),
        (plateSuffix, roadSuffix, manualConfirmed) => {
          const base = makeDraft({
            fields: {
              plate: `粤B${plateSuffix}`,
              road: `路-${roadSuffix}`,
              direction: '东行',
              nearbyIntersection: '合成路口',
              violationType: '压实线',
              violationCode: '81031',
            },
            status: 'confirmed',
          });
          const uiMutated = makeDraft({
            ...base,
            dirty: { road: true },
            analysis: { diagnostic: Math.random() },
            status: 'unreviewed',
            evidence: base.evidence?.map((f) => ({
              ...f,
              manualConfirmed: !manualConfirmed,
            })),
          });
          assert.equal(
            contentFingerprint(base),
            contentFingerprint(uiMutated),
          );

          const exportRecord: ReviewExport = {
            caseId: 'exp-1',
            casePath: '/synthetic/exp-1',
            revision: 1,
            exportedAt: '2026-09-05T04:10:00.000Z',
            contentFingerprint: contentFingerprint(base),
          };
          assert.equal(
            activeExport(base, [exportRecord], 'online')?.caseId,
            'exp-1',
          );

          const materialChanged = makeDraft({
            ...base,
            fields: { ...base.fields, road: `路-${roadSuffix}-changed` },
          });
          assert.notEqual(
            contentFingerprint(base),
            contentFingerprint(materialChanged),
          );
          assert.equal(
            activeExport(materialChanged, [exportRecord], 'online'),
            undefined,
          );

          const state = resolveCaseState({
            ignored: false,
            draft: base,
            exports: [exportRecord],
            submitted: false,
            boundExport: null,
            result: null,
          });
          assert.equal(state, 'awaiting_submission');
          assert.equal(
            resolveCaseState({
              ignored: false,
              draft: base,
              exports: [exportRecord],
              submitted: false,
              boundExport: null,
              result: null,
            }),
            state,
          );

          // Fail-closed: blank plate or unreadable evidence must stay unreviewed.
          assert.equal(
            resolveCaseState({
              ignored: false,
              draft: makeDraft({ ...base, fields: { ...base.fields, plate: '  ' } }),
              exports: [exportRecord],
              submitted: false,
              boundExport: null,
              result: null,
            }),
            'unreviewed',
          );
          assert.equal(
            resolveCaseState({
              ignored: false,
              draft: makeDraft({
                ...base,
                evidence: base.evidence?.map((f) => ({
                  ...f,
                  plateReadable: false,
                })),
              }),
              exports: [exportRecord],
              submitted: false,
              boundExport: null,
              result: null,
            }),
            'unreviewed',
          );
        },
      ),
      { numRuns: RUNS },
    );
  });

  void test('caseSubmissionBlock blocks uncertain/confirmed submits, clears on verified rejection, and isolates cases', async () => {
    await fc.assert(
      fc.property(
        fc.stringMatching(/^case-[a-z0-9]{1,8}$/u),
        fc.stringMatching(/^case-[a-z0-9]{1,8}$/u),
        (caseA, caseB) => {
          fc.pre(caseA !== caseB);
          const uncertain = makeJob({
            id: 'submit-uncertain',
            caseId: caseA,
            action: 'submit',
            state: 'uncertain',
          });
          assert.equal(caseSubmissionBlock([uncertain], caseA)?.id, uncertain.id);
          assert.equal(caseSubmissionBlock([uncertain], caseB), undefined);

          const submitted = makeJob({
            id: 'submit-ok',
            caseId: caseA,
            action: 'submit',
            state: 'succeeded',
            remoteId: 'remote-1',
            updatedAt: '2026-09-05T05:00:00.000Z',
          });
          assert.equal(caseSubmissionBlock([submitted], caseA)?.id, submitted.id);
          assert.equal(caseSubmissionBlock([submitted], caseB), undefined);

          const rejectedSync = makeJob({
            id: 'sync-rejected',
            caseId: caseA,
            action: 'sync',
            state: 'succeeded',
            reconciles: submitted.id,
            result: 'rejected',
            updatedAt: '2026-09-05T06:00:00.000Z',
          });
          assert.equal(
            caseSubmissionBlock([submitted, rejectedSync], caseA),
            undefined,
          );
        },
      ),
      { numRuns: RUNS },
    );
  });
});
