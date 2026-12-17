import { reviewAiConnection } from './review-ai.ts';
import {cachedFileJson} from '../media/file-cache.ts';
import type { OcrCacheStats } from './ocr-cache.ts';
import { PlateRecognitionCoordinator } from '../plugins/plate-coordinator.ts';
import { legacyRecognizers } from '../plugins/legacy-plate.ts';
import { legacyJudgment } from '../plugins/legacy.ts';
import type { LegacyOcr } from '../plugins/plate-script.ts';
import type { JudgmentAdapter, PluginRef, SourceDevice } from '../plugins/contracts.ts';
import { recorderGpsTrack } from '../media/event-gps.ts';
import {
  extractWatermarkGpsFromObservations,
  readWatermarkGpsFromImage,
  readWatermarkGpsFromVideoFrame,
} from '../media/watermark-gps.ts';
import {plateRangeSamples,type PlateCoverage} from './plate-range.ts';
import {trackTarget} from './target-track.ts';
import {resolvePlateConsensus,type PlateConsensus} from './plate-consensus.ts';
import type { CloudJudgment } from './cloud-judgment.ts';
import {conflictingPlateReadings} from './plate-conflicts.ts';
import {supportedPlateConfidence} from './plate-conflicts.ts';
import type { MapRoadCandidate } from './map-roads.ts';
import { reverseGeocode } from '../plugins/legacy-geo.ts';
import type { ProviderTrace } from '../plugins/contracts.ts';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import {exactFrame} from '../export/exact-frame.ts';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {spreadFrames, type SemanticEvidence} from './semantic-evidence.ts';
import {createAiProxy} from './ai-proxy.ts';
import type { GeocodedLocationFields } from './location-fields.ts';
import {parseExifDateTime} from '../media/date.ts';
import {sourceBox,plateCrop,type NormalizedBox} from './ocr-geometry.ts';
import type { GeoPoint } from '../media/types.ts';
import {measureFrame,scoreFrame,recommendFrames,type FrameQuality} from './frame-quality.ts';
import {evidenceWindow,type AnalysisVideo,type EvidenceWindow} from './evidence-window.ts';
import {evidenceTiming,evidenceSpacing,validateEvidence,type EvidenceSelection} from '../review/evidence.ts';
import {evidenceAnalysisKey,selectedAnalysisIssue} from '../review/evidence-analysis.ts';
import {roadWindow} from './road-window.ts';
import {roadCandidates,type RoadCandidate} from './road-candidates.ts';
import {analyzeTrackDirection} from './track-direction.ts';
import {readEmbeddedGpsTrack} from '../media/exiftool.ts';
import {parseMp4Metadata} from '../media/mp4-metadata.ts';
import { loadViolationRules, activeRuleCode } from './violation-rules.ts';

export interface EventAnalysisInput {
  signal?: AbortSignal;
  evidence?: EvidenceSelection[];
  metadataOnly?: boolean;
  plateConfirmed?: boolean;
  contextVideos?: AnalysisVideo[];
  samplingWindow?: Readonly<EvidenceWindow>;
  photoPath: string;
  videoPath: string;
  eventTime: string;
  eventOffsetSeconds: number;
  videoDurationSeconds: number;
  gps?: GeoPoint;
  detectWatermarkGps?: boolean;
  targetPlate?: string;
  enableAi: boolean;
  sourceRoot?: string;
  sourceDevice?: SourceDevice;
  defaultRegionPrefix?: string;
  plateCoordinator?: PlateRecognitionCoordinator;
  judgment?: JudgmentAdapter | null;
  aiMediaMode?: 'frames'|'proxy';
}

export interface VisionObservation {
  detectionConfidence?: number;
  recognitionPass?: 'full-region' | 'target-rectangle';
  text: string;
  confidence: number;
  box: { x: number; y: number; width: number; height: number };
}

export interface VisionResult {
  engine?: 'hyperlpr3' | 'plate-aux' | 'vision' | `local.${string}` | string;
  pluginId?: string;
  path: string;
  observations: VisionObservation[];
  regions?: VisionObservation[];
  error?: string;
  minConfidence?: number;
  emitsRegions?: boolean;
  allowPrefixInference?: boolean;
  defaultRegionPrefix?: string;
}

export interface PlateCandidate {
  /** Adaptive crops add reading support, not independent target-selection votes. */
  samplingOrigin?: 'refinement';
  detectionConfidence?: number;
  recognitionPass?: 'full-region' | 'target-rectangle';
  engine?: VisionResult['engine'];
  pluginId?: string;
  bboxCoordinateSystem: 'source-normalized-top-left';
  sourceVideoId?: string;
  sourceFingerprint?: string;
  frameTime?: string;
  text: string;
  /** Original OCR text, before formatting and serial O-to-0 normalization. */
  rawText: string;
  confidence: number;
  frameOffsetSeconds: number | null;
  bbox: VisionObservation['box'];
  inferredPrefix: boolean;
}

export interface EventAnalysisResult {
  /** User-directed reads outside the formal three-image analysis; never AI evidence. */
  regionPlates?: PlateCandidate[];
  evidenceKey?: string;
  confirmedPlate?: string;
  plateCoverage?: PlateCoverage[];
  plateConsensus?:PlateConsensus;
  cloudJudgment?: CloudJudgment;
  cloudAttempts?: CloudJudgment[];
  cloudRounds?:Array<{phase:'initial'|'audited';judgment:CloudJudgment}>;
  analyzedAt: string;
  roadCandidates?:RoadCandidate[];
  timingsMs?: Record<string,number>;
  cacheCounts?: Record<string,number>;
  recognitionVersions?: Record<string,string>;
  platePlugins?: PluginRef[];
  semanticEvidence?:SemanticEvidence|null;
  semanticFrameTimes?:string[];
  aiMedia?: {mode:'frames'|'proxy';proxy?:Awaited<ReturnType<typeof createAiProxy>>};
  eventTime: {
    value: string;
    confidence: number;
    source: 'overlay-ocr' | 'media-timestamp';
  };
  detectedGps?: {
    latitude: number;
    longitude: number;
    source: 'overlay-ocr';
    coordinateSystem: 'WGS-84';
  };
  location: GeocodedLocationFields & {
    province:string;city:string;
    roadAlternatives?:MapRoadCandidate[];
    roadAmbiguous?:boolean;
    roadDistanceUncertain?:boolean;
    road: string;
    nearbyIntersection: string;
    district: string;
    confidence: number;
    provider: string;
    providerTrace?: ProviderTrace[];
    providerName?: string;
  };
  direction: {
    value: string;
    bearingDegrees: number | null;
    confidence: number;
    source: 'gps-track' | 'video-track' | 'unavailable';
    assessment?: ReturnType<typeof analyzeTrackDirection> & {source:'gps-track'|'video-track'};
  };
  plates: PlateCandidate[];
  /** Detection geometry only: partial/weak text must never become a plate vote. */
  plateRegions?: PlateCandidate[];
  violation: {
    phenomenonId: string;
    displayName: string;
    confidence: number;
    explanation: string;
    source: 'gemini' | 'unavailable';
    candidateCode: string;
    ruleContext?: {schemaVersion:number;jurisdiction:string;revision:string|null;rule:import('./violation-rules.ts').ViolationRule|null;eventTime:string};
    requiresHumanConfirmation: true;
  };
  roadSignWindow?: {sampledRelativeSeconds:number[];missingRelativeSeconds:number[]};
  frameQuality?: FrameQuality[];
  recommendedFrameOffsets?: number[];
  recommendedEvidence?: EvidenceSelection[];
  frameOffsetsSeconds: number[];
  warnings: string[];
}

const PLATE_PATTERN = /[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼][A-Z][A-Z0-9]{5,6}/u;
const OVERLAY_TIME = /(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})日?\s+(\d{1,2}):(\d{2}):(\d{2})/u;

function execText(command: string, args: readonly string[], timeout = 120_000): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    execFile(command, [...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout, windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        const failure = new Error(stderr.trim() || error.message);
        Object.assign(failure, {
          code: (error as NodeJS.ErrnoException).code,
          signal: error.signal,
          killed: error.killed,
        });
        reject(failure);
      }
      else resolvePromise(stdout);
    });
  });
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

async function extractFrames(
  videoPath: string,
  offsets: readonly number[],
  directory: string,
  warnings: string[],
): Promise<{ scenePaths: string[]; fullPaths:string[]; visionPaths: string[]; offsetByPath: Map<string, number>;cropByPath:Map<string,NormalizedBox> }> {
  const fullPaths:string[]=[];
  const scenePaths: string[] = [];
  const visionPaths: string[] = [];
  const offsetByPath = new Map<string, number>();
  const cropByPath=new Map<string,NormalizedBox>();
  const probe = await cachedFileJson(videoPath, 'dimensions-v2', async () => {
    const mp4 = await parseMp4Metadata(videoPath);
    if (mp4?.video && mp4.video.width > 0 && mp4.video.height > 0) {
      return { streams: [{ width: mp4.video.width, height: mp4.video.height }] };
    }
    return JSON.parse(
      await execText('ffprobe', [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height',
        '-of',
        'json',
        videoPath,
      ]),
    ) as { streams: Array<{ width: number; height: number }> };
  });
  const dimensions=probe.streams[0];
  if(!dimensions?.width||!dimensions.height)throw new Error('无法读取画面尺寸。');
  for (let index = 0; index < offsets.length; index += 1) {
    try {
    const path = join(directory, `frame-${index}-${offsets[index].toFixed(1)}.jpg`);
    const decoded=await exactFrame(videoPath,offsets[index]);
    const rawPath=join(directory,`source-${index}.jpg`);
    await writeFile(rawPath,decoded.jpeg);
    fullPaths.push(rawPath);offsetByPath.set(rawPath,decoded.offsetSeconds);
    const transformArgs=['-hide_banner','-loglevel','error','-y','-i',rawPath,'-frames:v','1','-vf','scale=1920:-2:flags=lanczos','-q:v','2',path];
    scenePaths.push(path);
    visionPaths.push(path);
    offsetByPath.set(path, decoded.offsetSeconds);
    for (const tile of [0,1,2]) {
      const crop=plateCrop(dimensions.width,dimensions.height,tile);
      const cropPath = join(directory, `plate-${index}-${tile}.jpg`);
      transformArgs.push('-frames:v','1','-vf',`${crop.filter},scale=2880:-2:flags=lanczos,unsharp=5:5:0.6`,'-q:v','2',cropPath);
      cropByPath.set(cropPath,crop.normalized);
      visionPaths.push(cropPath);
      offsetByPath.set(cropPath, decoded.offsetSeconds);
    }
    await execText('ffmpeg',transformArgs);
    }catch{warnings.push(`第 ${offsets[index]} 秒候选抽帧失败，其余候选继续处理。`);}
  }
  return { scenePaths, fullPaths, visionPaths, offsetByPath, cropByPath };
}

function cleanOcrText(value: string): string {
  return value.normalize('NFKC').toUpperCase().replace(/[·•.。\s:_-]/gu, '');
}

function normalizePlateSerial(value: string): string {
  // GA 36-2018, 5.9.1: serials exclude O; issuing-authority codes are separate.
  return value.replace(/O/gu, '0');
}

export function plateCandidates(
  results: readonly VisionResult[],
  offsetByPath: ReadonlyMap<string, number>,
  cropByPath: ReadonlyMap<string, NormalizedBox>,
  defaultRegionPrefix?: string,
): PlateCandidate[] {
  const candidates: PlateCandidate[] = [];
  for (const result of results) {
    for (const observation of result.observations) {
      if(!Number.isFinite(observation.confidence)||observation.confidence<0||observation.confidence>1)continue;
      const isLiteralPlateAux = result.engine === 'plate-aux';
      const minConfidence = result.minConfidence ?? (isLiteralPlateAux ? 0.9 : result.engine === 'hyperlpr3' ? 0.8 : 0);
      if (minConfidence > 0 && (observation.confidence < minConfidence || !new RegExp(`^${PLATE_PATTERN.source}$`, 'u').test(cleanOcrText(observation.text)))) {
        if (result.engine === 'hyperlpr3' || isLiteralPlateAux) continue;
      }
      if (result.engine === 'hyperlpr3' && (observation.confidence < 0.8 || !new RegExp(`^${PLATE_PATTERN.source}$`, 'u').test(observation.text))) continue;
      const bbox=sourceBox(observation.box,cropByPath.get(result.path));
      if(!bbox)continue;
      const cleaned = cleanOcrText(observation.text);
      // Supplemental reading must be a complete literal plate. Never repair a
      // province, extract a plausible substring or normalize ambiguous glyphs.
      if (isLiteralPlateAux) {
        if (observation.confidence < (result.minConfidence ?? .9) || !new RegExp(`^${PLATE_PATTERN.source}$`, 'u').test(cleaned)) continue;
        candidates.push({ pluginId:result.pluginId, recognitionPass: 'target-rectangle', engine: 'plate-aux', samplingOrigin: 'refinement',
          text: `${cleaned.slice(0, 2)}·${cleaned.slice(2)}`, rawText: observation.text,
          confidence: observation.confidence, frameOffsetSeconds: offsetByPath.get(result.path) ?? null,
          bbox, bboxCoordinateSystem: 'source-normalized-top-left', inferredPrefix: false });
        continue;
      }
      // Match the complete reading before normalizing its serial; never truncate it.
      const exact = cleaned.match(new RegExp(`${PLATE_PATTERN.source}(?![A-Z0-9])`, 'u'))?.[0];
      if (exact) {
        candidates.push({ pluginId:result.pluginId, recognitionPass:observation.recognitionPass,engine:result.engine??'vision',text: `${exact.slice(0, 2)}·${normalizePlateSerial(exact.slice(2))}`, rawText: observation.text, confidence: observation.confidence, frameOffsetSeconds: offsetByPath.get(result.path) ?? null, bbox, bboxCoordinateSystem:'source-normalized-top-left', inferredPrefix: false });
        continue;
      }

      // Apple Vision can confuse the first Chinese province glyph on a small plate.
      // Only infer when the user explicitly configured a regional plate prefix (never hardcode a city).
      const regionPrefixRaw = (result.defaultRegionPrefix ?? defaultRegionPrefix ?? '').trim().toUpperCase().replace(/[·•.\-\s]/gu, '');
      const validPrefix = /^[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼][A-Z]$/u.test(regionPrefixRaw) ? regionPrefixRaw : '';
      const cityLetter = validPrefix ? regionPrefixRaw[1] : '';
      const local = cityLetter ? cleaned.match(new RegExp(`^[QS8]?${cityLetter}([A-Z0-9]{5,6})$`, 'u')) : null;
      const localSerial = local ? normalizePlateSerial(local[1]) : '';
      const allowPrefix = result.allowPrefixInference ?? (!result.engine || result.engine === 'vision');
      if (validPrefix && allowPrefix && local && (localSerial.match(/\d/gu)?.length ?? 0) >= 2) {
        candidates.push({ pluginId:result.pluginId, engine:result.engine ?? 'vision', text: `${validPrefix}·${localSerial}`, rawText: observation.text, confidence: observation.confidence * 0.65, frameOffsetSeconds: offsetByPath.get(result.path) ?? null, bbox, bboxCoordinateSystem:'source-normalized-top-left', inferredPrefix: true });
      }
    }
  }

  const retained:PlateCandidate[]=[];
  for(const candidate of candidates.sort((a,b)=>Number(b.recognitionPass==='full-region')-Number(a.recognitionPass==='full-region')||b.confidence-a.confidence)) {
    const duplicate=retained.some(previous=>{
      if(previous.text!==candidate.text||previous.frameOffsetSeconds!==candidate.frameOffsetSeconds||previous.engine!==candidate.engine)return false;
      const a=previous.bbox,b=candidate.bbox;
      const intersection=Math.max(0,Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y));
      return intersection/(a.width*a.height+b.width*b.height-intersection)>0.5;
    });
    if(!duplicate)retained.push(candidate);
  }
  return retained;
}

/** Localizations can seed a source crop, but are not accepted OCR suggestions. */
export function plateRegions(results:readonly VisionResult[],offsetByPath:ReadonlyMap<string,number>,cropByPath:ReadonlyMap<string,NormalizedBox>):PlateCandidate[]{
 const retained:PlateCandidate[]=[];
 const regions=results.filter(r=>r.emitsRegions??r.engine==='hyperlpr3').flatMap(result=>(result.regions??[]).flatMap(o=>{
  if(typeof o.text!=='string'||o.text.length>64||!Number.isFinite(o.confidence)||o.confidence<0||o.confidence>1)return [];
  const bbox=sourceBox(o.box,cropByPath.get(result.path));if(!bbox)return [];
  return [{text:o.text,rawText:o.text,confidence:o.confidence,
   detectionConfidence:Number.isFinite(o.detectionConfidence)&&o.detectionConfidence!>=0&&o.detectionConfidence!<=1?o.detectionConfidence:undefined,
   bbox,frameOffsetSeconds:offsetByPath.get(result.path)??null,
   bboxCoordinateSystem:'source-normalized-top-left' as const,engine:result.engine??'hyperlpr3',pluginId:result.pluginId,inferredPrefix:false}];
 })).sort((a,b)=>b.confidence-a.confidence);
 for(const p of regions){
  if(retained.some(s=>{
   if(s.frameOffsetSeconds!==p.frameOffsetSeconds)return false;
   const a=p.bbox,b=s.bbox,intersection=Math.max(0,Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y));
   return intersection/Math.min(a.width*a.height,b.width*b.height)>=.7;
  }))continue;
  retained.push(p);
 }
 return retained;
}

export function overlayEventTime(results: readonly VisionResult[]): { value: string; confidence: number } | null {
  let best: { value: string; confidence: number } | null = null;
  for (const result of results) {
    for (const observation of result.observations) {
      const match = OVERLAY_TIME.exec(observation.text);
      if (!match) continue;
      const parsed=parseExifDateTime(`${match[1]}:${match[2].padStart(2,'0')}:${match[3].padStart(2,'0')} ${match[4].padStart(2,'0')}:${match[5]}:${match[6]}`,{offset:'+08:00'});
      if(!parsed)continue;
      const value=parsed.toISOString();
      if (!best || observation.confidence > best.confidence) best = { value, confidence: observation.confidence };
    }
  }
  return best;
}

async function gpsDirection(input: EventAnalysisInput, iso: string, videoPaths: string[]): Promise<EventAnalysisResult['direction']> {
  const points = await recorderGpsTrack(input.photoPath, input.sourceRoot ?? dirname(input.photoPath), new Date(iso), {device: input.sourceDevice});
  const result=(assessment:ReturnType<typeof analyzeTrackDirection>,source:'gps-track'|'video-track'):EventAnalysisResult['direction']=>({
    value:assessment.direction?.value??'',bearingDegrees:assessment.direction?.bearingDegrees??null,
    confidence:assessment.direction?0.86:0,source:assessment.direction?source:'unavailable',assessment:{...assessment,source},
  });
  const daily=analyzeTrackDirection(points,iso);
  // Do not hide a measured turn, stationary interval, or corrupt track behind a fallback source.
  if(daily.reason!=='insufficient-track')return result(daily,'gps-track');
  const embedded=(await Promise.all(videoPaths.map(path=>readEmbeddedGpsTrack(path)))).flat();
  return result(analyzeTrackDirection(embedded,iso),'video-track');
}

export {amapLocationFromRegeocode, reverseGeocode} from '../plugins/legacy-geo.ts';

export interface AnalysisProgress { label: string; completed?: number; total?: number }
type ReverseGeocoder = (gps: GeoPoint | undefined) => ReturnType<typeof reverseGeocode>;

export async function analyzeEvent(input: EventAnalysisInput, onProgress?: (progress: AnalysisProgress) => void, geocode: ReverseGeocoder = reverseGeocode): Promise<EventAnalysisResult> {
  if(input.metadataOnly || input.evidence) return analyzeSelectedEvidence(input,onProgress,undefined,geocode);
  const judgment = input.judgment === undefined ? legacyJudgment : input.judgment;
  if (input.enableAi && !judgment) throw Error('云端研判插件已停用。');
  if (input.enableAi && input.judgment === undefined) reviewAiConnection();
  if(input.enableAi&&input.aiMediaMode==='proxy'&&!input.targetPlate?.trim())throw Error('请先选择目标车辆。');
  const directory = await mkdtemp(join(tmpdir(), 'dashcam-desk-analysis-'));
  const warnings: string[] = [];
  const started=performance.now();
  const timingsMs:Record<string,number>={};
  const cacheCounts:Record<string,number>={},recognitionVersions:Record<string,string>={};
  const recordCache=(prefix:string)=>(stats:OcrCacheStats)=>{
    cacheCounts[`${prefix}Hits`]=stats.hits;cacheCounts[`${prefix}Misses`]=stats.misses;
    if(stats.engine)recognitionVersions[prefix]=stats.engine;
  };
  let checkpoint=started;
  const mark=(stage:string)=>{const now=performance.now();timingsMs[stage]=Math.round(now-checkpoint);checkpoint=now;};
  const rules = await loadViolationRules().catch(error => {warnings.push(String(error)); return {schemaVersion:0,jurisdiction:'深圳',rules:[],revision:undefined};});
  const phenomena: Record<string,string> = Object.fromEntries(rules.rules.map(rule=>[rule.id,rule.displayName]));
  phenomena.none ??= '未识别到明确违法现象';
  try {
    onProgress?.({label:'读取视频画面'});
    const samples=evidenceWindow(input.eventTime,input.contextVideos??[{path:input.videoPath,startTime:new Date(Date.parse(input.eventTime)-input.eventOffsetSeconds*1000).toISOString(),durationSeconds:input.videoDurationSeconds}],input.samplingWindow);
    const locationPromise = geocode(input.gps);
    const directionPromise = gpsDirection(input, input.eventTime,[...new Set((input.contextVideos??[{path:input.videoPath}]).map(video=>video.path))]).catch(() => null);
    const frames: Awaited<ReturnType<typeof extractFrames>> = {scenePaths:[],fullPaths:[],visionPaths:[],offsetByPath:new Map(),cropByPath:new Map()};
    // Two independent decoders at most; merge in sample order for stable recommendations.
    for(let base=0;base<samples.length;base+=2) {
      const batch=await Promise.all(samples.slice(base,base+2).map(async(sample,index)=>{
        const localWarnings:string[]=[];
        try {
          const subdirectory=join(directory,`candidate-${base+index}`);await mkdir(subdirectory);
          const extracted=await extractFrames(sample.video.path,[sample.offsetSeconds],subdirectory,localWarnings);
          return {sample,extracted,localWarnings};
        }catch {
          localWarnings.push(`候选片段读取失败：事件相对 ${sample.relativeSeconds} 秒。`);
          return {sample,extracted:null,localWarnings};
        }
      }));
      for(const {sample,extracted,localWarnings} of batch) {
        warnings.push(...localWarnings);
        if(!extracted)continue;
        const actual=extracted.offsetByPath.get(extracted.scenePaths[0]);
        if(actual===undefined)continue;
        sample.relativeSeconds+=actual-sample.offsetSeconds;
        sample.offsetSeconds=actual;
        for(const [path,crop] of extracted.cropByPath)frames.cropByPath.set(path,crop);
        frames.scenePaths.push(...extracted.scenePaths);frames.visionPaths.push(...extracted.visionPaths);
        frames.fullPaths.push(...extracted.fullPaths);
        for(const path of extracted.offsetByPath.keys())frames.offsetByPath.set(path,input.eventOffsetSeconds+sample.relativeSeconds);
      }
      onProgress?.({label:'读取视频画面',completed:Math.min(base+2,samples.length),total:samples.length});
    }
    mark('evidenceExtraction');
    const roadPlan=roadWindow(input.eventTime,input.contextVideos??[{path:input.videoPath,startTime:new Date(Date.parse(input.eventTime)-input.eventOffsetSeconds*1000).toISOString(),durationSeconds:input.videoDurationSeconds}]);
    const roadPaths:string[]=[];
    onProgress?.({label:'读取道路标志'});
    const roadTimes=new Map<string,number>();
    const sampledRelativeSeconds:number[]=[];
    for(const [i,frame] of roadPlan.frames.entries()) {
      const path=join(directory,`road-${i}.jpg`);
      try {
        await execText('ffmpeg',['-hide_banner','-loglevel','error','-y','-ss',String(frame.offsetSeconds),'-i',frame.path,'-frames:v','1','-vf','crop=iw:ih/2:0:0,scale=1920:-2','-q:v','2',path]);
        roadPaths.push(path);roadTimes.set(path,frame.relativeSeconds);sampledRelativeSeconds.push(frame.relativeSeconds);
      }catch{warnings.push(`路牌窗口 ${frame.relativeSeconds} 秒抽帧失败，继续人工复核。`);}
    }
    if(roadPlan.missingSeconds.length)warnings.push(`路牌窗口缺少或重叠的上下文时刻：${roadPlan.missingSeconds.join('、')} 秒。`);
    mark('roadExtraction');
    const isVideoAnchor = /\.(?:mp4|mov|mkv|avi|ts|mts|m4v)$/iu.test(input.photoPath);
    let anchorImagePath: string | null = isVideoAnchor ? null : input.photoPath;
    if (isVideoAnchor) {
      const anchorFrameOut = join(directory, 'anchor-frame.jpg');
      try {
        const extractedAnchor = await exactFrame(input.videoPath, input.eventOffsetSeconds);
        await writeFile(anchorFrameOut, extractedAnchor.jpeg);
        anchorImagePath = anchorFrameOut;
      } catch {
        // Fallback: rely on sampled scene/full frames if direct anchor extraction fails.
      }
    }
    const anchorPaths = anchorImagePath ? [anchorImagePath] : [];
    const visionPaths = [...anchorPaths, ...frames.visionPaths, ...roadPaths];
    onProgress?.({label:'识别画面文字与车牌'});
    const reads = await (input.plateCoordinator ?? new PlateRecognitionCoordinator(legacyRecognizers())).sampled({
      scene: visionPaths, full: [...anchorPaths, ...frames.fullPaths], signal: input.signal,
      onStats: (stage, stats) => recordCache(stage)(stats),
    });
    const vision = reads.results;
    warnings.push(...reads.warnings);
    mark('visionOcr');
    mark('plateOcr');
    const overlay = anchorImagePath ? overlayEventTime(vision.filter((item) => item.path === anchorImagePath)) : null;
    const watermarkGps = !input.gps
      ? extractWatermarkGpsFromObservations(
          vision
            .filter((item) => (anchorImagePath ? item.path === anchorImagePath : true))
            .flatMap((item) => item.observations),
        ) ??
        extractWatermarkGpsFromObservations(vision.flatMap((item) => item.observations))
      : null;
    onProgress?.({label:'核对道路位置'});
    const [initialLocation, direction] = await Promise.all([
      locationPromise,
      directionPromise,
    ]);
    const geocodedLocation = !input.gps && watermarkGps ? await geocode(watermarkGps) : initialLocation;
    const detectedGps = watermarkGps
      ? { ...watermarkGps, source: 'overlay-ocr' as const, coordinateSystem: 'WGS-84' as const }
      : undefined;
    mark('locationWait');
    const signs=roadCandidates(vision.filter(item=>roadPaths.includes(item.path)),roadTimes);
    const location=geocodedLocation;
    if(!direction?.value){
      const reason=direction?.assessment?.reason;
      warnings.push(reason==='turning'?'事件前后轨迹方向变化较大，可能正在转弯或存在定位漂移；未自动填写行驶方向，请结合原片确认。':
        reason==='insufficient-motion'?'事件前后GPS位移不足，无法可靠区分行驶方向与定位漂移；请人工确认。':
        reason==='conflicting-track'||reason==='discontinuous-track'?'事件附近GPS轨迹存在冲突、跳点或断档，未自动填写行驶方向。':
        '事件附近缺少可用的连续GPS轨迹，未自动填写行驶方向。');
    }
    if(location.roadDistanceUncertain)warnings.push('地图最近道路与GPS位置相距较远，可能存在定位偏移或道路数据缺失，请核对后选择道路。');
    if(location.roadAmbiguous)warnings.push('地图返回距离接近的多条道路，可能涉及主辅路或交叉道路；请核对原片后选择。');
    if(signs.length)warnings.push('路牌可能标注目的地或分支道路，请结合原片和位置核对后采用。');

    const bindSource = (candidate:PlateCandidate)=>{
        const sample=samples.find(item=>input.eventOffsetSeconds+item.relativeSeconds===candidate.frameOffsetSeconds);
        return sample?{...candidate,sourceVideoId:sample.video.id,sourceFingerprint:sample.video.fingerprint,frameOffsetSeconds:sample.offsetSeconds,frameTime:new Date(Date.parse(input.eventTime)+sample.relativeSeconds*1000).toISOString()}:candidate;
      };
    const anchoredPlates = plateCandidates(vision, frames.offsetByPath, frames.cropByPath, input.defaultRegionPrefix).map(bindSource);
    const localizedPlates = plateRegions(vision,frames.offsetByPath,frames.cropByPath).map(bindSource);
    let ai: Awaited<ReturnType<JudgmentAdapter['judgeFrames']>> = null;
    let aiMedia:EventAnalysisResult['aiMedia'];
    let cloudJudgment:CloudJudgment|undefined;
    const cloudAttempts:CloudJudgment[]=[];
    if (input.enableAi && judgment && frames.scenePaths.length) {
      onProgress?.({label:'准备云端分析素材'});
      try {
        let proxyPath:string|undefined;
        if(input.aiMediaMode==='proxy'&&process.env.GEMINI_API_KEY) {
          proxyPath=join(directory,'ai-proxy.mp4');
          aiMedia={mode:'proxy',proxy:await createAiProxy(input.videoPath,proxyPath,input.eventOffsetSeconds)};
          warnings.push('AI视频副本仅覆盖匹配原片内事件前后最多10秒；片段边界外过程未包含。');
        }else aiMedia={mode:input.aiMediaMode??'frames'};
        if (proxyPath) {
          const normalize=(text:string)=>text.toUpperCase().replace(/[·•.。\s:_-]/gu,'');
          const target=normalize(input.targetPlate??'');
          const anchor=anchoredPlates.filter(p=>target&&normalize(p.text)===target&&p.sourceVideoId&&input.contextVideos?.some(v=>v.id===p.sourceVideoId&&v.path===input.videoPath)&&p.sourceFingerprint&&p.frameOffsetSeconds!==null&&supportedPlateConfidence([p])>=.8&&!conflictingPlateReadings(p,anchoredPlates).length).sort((a,b)=>b.confidence-a.confidence)[0];
          const source=input.contextVideos?.find(v=>v.id===anchor?.sourceVideoId&&v.fingerprint===anchor?.sourceFingerprint);
          if(!anchor||!source)throw Error('请先选择有清晰、无冲突来源画面的目标车牌，再运行云端视频研判。');
          const anchorPath=join(directory,'target-anchor.jpg');
          await writeFile(anchorPath,(await exactFrame(source.path,anchor.frameOffsetSeconds!)).jpeg);
          const identityAnchors=anchoredPlates.filter(p=>!p.inferredPrefix&&p.frameOffsetSeconds!==null&&p.sourceVideoId===source.id&&p.sourceFingerprint===source.fingerprint).map(p=>({plate:p.text,videoId:p.sourceVideoId!,fingerprint:p.sourceFingerprint!,offsetSeconds:p.frameOffsetSeconds!,bbox:p.bbox,confidence:p.confidence,unambiguous:!conflictingPlateReadings(p,anchoredPlates).length}));
          const targetAnchor={plate:input.targetPlate!,videoId:anchor.sourceVideoId!,fingerprint:anchor.sourceFingerprint!,offsetSeconds:anchor.frameOffsetSeconds!,bbox:anchor.bbox};
          for(let round=0;round<2;round++) {
            if(round===1){
              const widenedPath=join(directory,'ai-proxy-expanded.mp4');
              const widened=await createAiProxy(input.videoPath,widenedPath,input.eventOffsetSeconds,15);
              if(widened.startSeconds===aiMedia!.proxy!.startSeconds&&widened.durationSeconds<=aiMedia!.proxy!.durationSeconds+.1)break;
              proxyPath=widenedPath;aiMedia={mode:'proxy',proxy:widened};
            }
            const scope=aiMedia!.proxy!;
            onProgress?.({label:round===0?'云端研判目标车辆':'补充上下文并重新研判'});
            cloudJudgment=await judgment.judgeVideo({identityAnchors,originalVideoPath:input.videoPath,videoPath:proxyPath,anchorPath,target:targetAnchor,eventTime:input.eventTime,startSeconds:scope.startSeconds,durationSeconds:scope.durationSeconds,phenomena:Object.keys(phenomena)});
            cloudAttempts.push(cloudJudgment);
            if(cloudJudgment.status!=='insufficient'||!cloudJudgment.missing.length||cloudJudgment.targetTrack?.samples.some(s=>s.state==='uncertain')||cloudJudgment.identityAudit?.some(check=>check.matchesTarget===false))break;
          }
          ai={phenomenonId:cloudJudgment?.status==='supported'?cloudJudgment.phenomenonId:'none',explanation:cloudJudgment?.explanation,confidence:0};
        } else { onProgress?.({label:'云端分析画面'}); ai = await judgment.judgeFrames(frames.scenePaths, phenomena); }

      }
      catch (error) { warnings.push(`疑似违法现象识别暂不可用：${error instanceof Error ? error.message : String(error)}`); }
    }
    const phenomenonId = ai?.phenomenonId && phenomena[ai.phenomenonId] ? ai.phenomenonId : 'none';
    if (!input.enableAi) warnings.push('未启用外部 AI，疑似违法现象保持待识别。');
    if (location.provider === 'unavailable') warnings.push('GPS 逆地理编码未返回可用地点。');
    if(geocodedLocation.road&&signs.some(sign=>sign.road!==geocodedLocation.road))warnings.push('路牌候选与地图道路存在差异，请结合行驶方向核对。');

    mark('semanticAnalysis');
    const frameQuality:FrameQuality[]=[];
    onProgress?.({label:'检查截图清晰度'});
    for(const path of frames.scenePaths) {
      const offset=frames.offsetByPath.get(path)!;
      try {
        const candidates=plateCandidates(vision.filter(item=>frames.offsetByPath.get(item.path)===offset),frames.offsetByPath,frames.cropByPath, input.defaultRegionPrefix);
        frameQuality.push(scoreFrame(offset,await measureFrame(path),supportedPlateConfidence(candidates)));
      }catch{warnings.push(`第 ${offset} 秒清晰度评估失败，可手工选图。`);}
    }
    const semanticPaths=spreadFrames(frames.scenePaths);
    const rankedQuality=frameQuality.map(frame=>{
      const semantic=ai?.evidence?.frames.find(item=>frames.offsetByPath.get(semanticPaths[item.frameIndex])===frame.offsetSeconds);
      // A limited semantic weight cannot bypass source/timing or human checks.
      return semantic?{...frame,score:frame.score*0.8+0.2*semantic.usefulness*(semantic.targetAndRoadVisible===false?0.5:1)}:frame;
    });
    const recommended=recommendFrames(rankedQuality,input.eventOffsetSeconds);
    if(recommended.length&&!recommended.some(frame=>frame.plateConfidence>=0.8))warnings.push('推荐图片中没有无冲突的高置信度车牌候选，请从原片另选可辨车牌画面；OCR结果不等于肉眼可辨。');
    const recommendedEvidence:EvidenceSelection[]=recommended.flatMap((frame,i)=>{
      const sample=samples.find(item=>input.eventOffsetSeconds+item.relativeSeconds===frame.offsetSeconds);
      return sample?.video.id&&sample.video.fingerprint?[{role:(['before','during','after'] as const)[i],videoId:sample.video.id,sourceFingerprint:sample.video.fingerprint,offsetSeconds:sample.offsetSeconds,manualConfirmed:false,plateReadable:false}]:[];
    });
    let plateConsensus=cloudJudgment?.targetTrack?resolvePlateConsensus(anchoredPlates,cloudJudgment.target,cloudJudgment.targetTrack):undefined;
    if(!plateConsensus&&input.targetPlate){
      const normalize=(s:string)=>s.toUpperCase().replace(/[·•.。\s:_-]/gu,'');
      const candidate=anchoredPlates.filter(p=>normalize(p.text)===normalize(input.targetPlate!)&&!p.inferredPrefix&&p.confidence>=.9&&p.frameOffsetSeconds!==null&&!conflictingPlateReadings(p,anchoredPlates).length&&input.contextVideos?.some(v=>v.id===p.sourceVideoId&&v.fingerprint===p.sourceFingerprint&&v.path===input.videoPath)).sort((a,b)=>b.confidence-a.confidence)[0];
      if(candidate){try{
        const target={plate:input.targetPlate,videoId:candidate.sourceVideoId!,fingerprint:candidate.sourceFingerprint!,offsetSeconds:candidate.frameOffsetSeconds!,bbox:candidate.bbox};
        const start=Math.max(0,target.offsetSeconds-10),duration=Math.min(20,input.videoDurationSeconds-start);
        onProgress?.({label:'核对车牌多帧一致性'});
        const track=await trackTarget(input.videoPath,target,start,duration);
        plateConsensus=resolvePlateConsensus(anchoredPlates,target,track);
      }catch{warnings.push('车牌多帧关联未完成，保留原始候选，不自动消除冲突。');}}
    }
    mark('qualityAndRecommendation');
    timingsMs.total=Math.round(performance.now()-started);
    return {
      plateCoverage: samples.filter(sample=>sample.video.id&&sample.video.fingerprint&&frames.fullPaths.length===samples.length&&!warnings.some(w=>/OCR|HyperLPR|抽帧|识别失败/.test(w))).map(sample=>({
        videoId:sample.video.id!,fingerprint:sample.video.fingerprint!,startSeconds:sample.offsetSeconds,endSeconds:Math.min(sample.video.durationSeconds,sample.offsetSeconds+1)})),
      timingsMs,cacheCounts,recognitionVersions,roadCandidates:signs,platePlugins:reads.attempts,
      cloudJudgment,cloudAttempts,aiMedia,semanticEvidence:ai?.evidence??null,
      semanticFrameTimes:aiMedia?.mode==='frames'?semanticPaths.map(path=>new Date(Date.parse(input.eventTime)+(frames.offsetByPath.get(path)!-input.eventOffsetSeconds)*1000).toISOString()):[],
      recommendedEvidence:recommendedEvidence.length===3?recommendedEvidence:[],
      frameQuality,
      recommendedFrameOffsets:recommended.map(frame=>frame.offsetSeconds),
      analyzedAt: new Date().toISOString(),
      eventTime: overlay ? { value: overlay.value, confidence: overlay.confidence, source: 'overlay-ocr' } : { value: input.eventTime, confidence: 0.75, source: 'media-timestamp' },
      ...(detectedGps ? { detectedGps } : {}),
      location,
      direction: direction ?? { value: '', bearingDegrees: null, confidence: 0, source: 'unavailable' },
      plates: anchoredPlates,
      plateRegions: localizedPlates,
      plateConsensus,
      violation: {
        phenomenonId,
        displayName: phenomena[phenomenonId],
        confidence: clamp(typeof ai?.confidence === 'number' ? ai.confidence : 0, 0, 1),
        explanation: ai?.explanation ?? '',
        source: ai ? 'gemini' : 'unavailable',
        ruleContext:{schemaVersion:rules.schemaVersion,jurisdiction:rules.jurisdiction,revision:rules.revision??null,rule:rules.rules.find(rule=>rule.id===phenomenonId)??null,eventTime:input.eventTime},
        candidateCode: activeRuleCode(rules.rules.find(rule=>rule.id===phenomenonId), input.eventTime),
        requiresHumanConfirmation: true,
      },
      roadSignWindow:{sampledRelativeSeconds,missingRelativeSeconds:roadPlan.missingSeconds},
      frameOffsetsSeconds: [...new Set(frames.offsetByPath.values())],
      warnings,
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** The interactive review recognizes exactly the three confirmed source frames. */
export async function analyzeSelectedEvidence(input: EventAnalysisInput, progress?: (value: AnalysisProgress) => void, recognize?: LegacyOcr, geocode: ReverseGeocoder = reverseGeocode): Promise<EventAnalysisResult> {
  const started=performance.now();let phase=started;
  const timingsMs:Record<string,number>={},cacheCounts:Record<string,number>={};
  const mark=(name:string)=>{const now=performance.now();timingsMs[name]=Math.round(now-phase);phase=now;};
  const warnings: string[] = [];
  const videos = (input.contextVideos ?? []).map(v => ({...v,id:v.id!,fingerprint:v.fingerprint!}));
  if (!input.metadataOnly) {
    const issue = selectedAnalysisIssue(input.evidence ?? [], videos, input.enableAi ? input.targetPlate ?? '' : undefined, input.plateConfirmed);
    if (issue) throw Error(issue);
    if(input.enableAi && input.judgment === undefined && !process.env.GEMINI_API_KEY)throw Error('未配置 GEMINI_API_KEY，无法运行云端研判。');
  }
  const judgment = input.judgment === undefined ? legacyJudgment : input.judgment;
  if (input.enableAi && !judgment) throw Error('云端研判插件已停用。');
  const timing = input.metadataOnly ? null : evidenceTiming(input.evidence!,videos)!;
  const eventTime = timing?.eventTime ?? input.eventTime;
  const result: EventAnalysisResult = {
    analyzedAt:new Date().toISOString(), eventTime:{value:eventTime,confidence:1,source:'media-timestamp'},
    location:await geocode(input.metadataOnly ? input.gps : undefined),
    direction:{value:'',bearingDegrees:null,confidence:0,source:'unavailable'},
    plates:[], violation:{phenomenonId:'none',displayName:'未识别到明确违法现象',confidence:0,explanation:'',source:'unavailable',candidateCode:'',requiresHumanConfirmation:true},
    frameOffsetsSeconds:[], warnings,timingsMs,cacheCounts,recognitionVersions:{pipeline:'selected-evidence-v2'},
  };
  mark('locationWait');
  if (input.metadataOnly) {
    progress?.({label:'读取地点与行驶方向'});
    if (!input.gps && input.detectWatermarkGps) {
      const coordinator = input.plateCoordinator ?? new PlateRecognitionCoordinator(legacyRecognizers());
      const watermarkGps =
        (await readWatermarkGpsFromImage(input.photoPath, coordinator, input.signal)) ??
        (await readWatermarkGpsFromVideoFrame(input.videoPath, input.eventOffsetSeconds, coordinator, input.signal));
      if (watermarkGps) {
        result.detectedGps = {
          ...watermarkGps,
          source: 'overlay-ocr',
          coordinateSystem: 'WGS-84',
        };
        result.location = await geocode(watermarkGps);
      }
    }
    result.direction = await gpsDirection(input,eventTime,videos.map(v=>v.path)).catch(()=>null) ?? result.direction;
    mark('gpsDirection');timingsMs.total=Math.round(performance.now()-started);
    return result;
  }
  const directory = await mkdtemp(join(tmpdir(),'dashcam-desk-selected-'));
  try {
    const frames = [...input.evidence!].sort((a,b)=>['before','during','after'].indexOf(a.role)-['before','during','after'].indexOf(b.role));
    const extracted = [];
    for (const [i,frame] of frames.entries()) {
      const source=videos.find(v=>v.id===frame.videoId && v.fingerprint===frame.sourceFingerprint)!;
      const folder=join(directory,String(i));await mkdir(folder);
      const images=await extractFrames(source.path,[frame.offsetSeconds],folder,warnings);
      if(images.fullPaths.length!==1)throw Error('选定证据图读取失败，请重新选图。');
      extracted.push({frame,source,images});
      progress?.({label:'读取已确认的证据图',completed:i+1,total:3});
    }
    const decodedFrames=extracted.map(x=>({...x.frame,offsetSeconds:x.images.offsetByPath.get(x.images.fullPaths[0])!}));
    const decodedIssue=validateEvidence(decodedFrames,videos,false);if(decodedIssue)throw Error(decodedIssue);
    mark('evidenceExtraction');
    progress?.({label:'识别三张图中的车牌（复用已识别画面）'});
    const cacheReport=(prefix:'vision'|'plate',stats:OcrCacheStats)=>{
      cacheCounts[`${prefix}Hits`]=stats.hits;cacheCounts[`${prefix}Misses`]=stats.misses;
      timingsMs[`${prefix}Queue`]=stats.queueMs;timingsMs[`${prefix}Compute`]=stats.recognitionMs;
      if(stats.engine)result.recognitionVersions![prefix]=stats.engine;
    };
    const reads = await (input.plateCoordinator ?? new PlateRecognitionCoordinator(legacyRecognizers(recognize))).sampled({
      scene: extracted.flatMap(item => item.images.visionPaths), full: extracted.flatMap(item => item.images.fullPaths),
      crops: new Map(extracted.flatMap(item => [...item.images.cropByPath])), explicit: true, signal: input.signal, onStats: cacheReport,
    });
    const vision = reads.results;
    result.platePlugins = reads.attempts;
    warnings.push(...reads.warnings);
    if (!reads.available) warnings.push('车牌识别暂不可用，可手动输入车牌后继续。');
    mark('visionOcr');mark('plateOcr');
    result.plates=extracted.flatMap(({frame,source,images})=>{
      const paths=new Set([...images.visionPaths,...images.fullPaths]);
      return plateCandidates(vision.filter(x=>paths.has(x.path)),images.offsetByPath,images.cropByPath,input.defaultRegionPrefix).map(p=>({...p,sourceVideoId:source.id,sourceFingerprint:source.fingerprint,frameOffsetSeconds:frame.offsetSeconds,frameTime:new Date(Date.parse(source.startTime)+frame.offsetSeconds*1000).toISOString()}));
    });
    result.evidenceKey=evidenceAnalysisKey(frames);
    result.frameOffsetsSeconds=frames.map(f=>f.offsetSeconds);
    mark('qualityAndRecommendation');
    if(input.enableAi && judgment){
      const rules=await loadViolationRules();
      const phenomena=Object.fromEntries(rules.rules.map(r=>[r.id,r.displayName]));phenomena.none ??= '未识别到明确违法现象';
      const normalize=(s:string)=>s.toUpperCase().replace(/[·•.。\s:_-]/gu,'');
      const anchor=result.plates.filter(p=>normalize(p.text)===normalize(input.targetPlate!)).sort((a,b)=>b.confidence-a.confidence)[0];
      const anchorFrame=frames.find(f=>f.videoId===anchor?.sourceVideoId && f.offsetSeconds===anchor?.frameOffsetSeconds) ?? frames.find(f=>f.plateReadable) ?? frames[1];
      const spacing=evidenceSpacing(frames,videos)!;
      const times=[0,spacing.beforeDuringSeconds,spacing.beforeDuringSeconds+spacing.duringAfterSeconds];
      const media=await Promise.all(extracted.map(async (x,i)=>({role:x.frame.role,seconds:times[i],jpeg:await readFile(x.images.fullPaths[0])})));
      progress?.({label:'AI 研判已确认的三张图与目标车牌'});
      result.cloudRounds=[];
      result.cloudJudgment=await judgment.judgeEvidence({frames:media,target:{plate:input.targetPlate!,videoId:anchorFrame.videoId,fingerprint:anchorFrame.sourceFingerprint,offsetSeconds:anchorFrame.offsetSeconds,bbox:anchor?.bbox ?? {x:0,y:0,width:1,height:1}},eventTime,startSeconds:frames[0].offsetSeconds,durationSeconds:media[2].seconds+.001,phenomena:Object.keys(phenomena),evidenceKey:result.evidenceKey,anchorRole:anchorFrame.role},(phase,judgment)=>result.cloudRounds!.push({phase,judgment}),{signal:input.signal,onDiagnostic:label=>progress?.({label})});
      result.cloudAttempts=[result.cloudJudgment];
      result.confirmedPlate=input.targetPlate;
      result.aiMedia={mode:'frames'};
      const cloud=result.cloudJudgment;
      result.violation={phenomenonId:cloud.status==='supported'?cloud.phenomenonId:'none',displayName:phenomena[cloud.phenomenonId]??phenomena.none,confidence:0,explanation:cloud.explanation,source:'gemini',candidateCode:cloud.status==='supported'?activeRuleCode(rules.rules.find(r=>r.id===cloud.phenomenonId),eventTime):'',requiresHumanConfirmation:true};
      mark('semanticAnalysis');
    }
    timingsMs.total=Math.round(performance.now()-started);
    return result;
  }finally{await rm(directory,{recursive:true,force:true});}
}

/** Only recognizes plates; never changes the selected vehicle, location or evidence. */
export async function recognizePlateRange(videos:AnalysisVideo[],segments:PlateCoverage[],onProgress?:(value:AnalysisProgress)=>void, coordinator = new PlateRecognitionCoordinator(legacyRecognizers()), signal?: AbortSignal, defaultRegionPrefix?: string) {
  const plan=plateRangeSamples(segments);
  if(!plan.length||plan.length>180)throw Error('单次请选择不超过 180 秒的视频区间。');
  const directory=await mkdtemp(join(tmpdir(),'dashcam-desk-plates-'));
  const extracted:Array<{sample:typeof plan[number];frames:Awaited<ReturnType<typeof extractFrames>>}>=[];
  const warnings:string[]=[];
  try {
    for(let base=0;base<plan.length;base+=2){
      signal?.throwIfAborted();
      const batch=await Promise.all(plan.slice(base,base+2).map(async(sample,i)=>{
        const source=videos.find(v=>v.id===sample.videoId&&v.fingerprint===sample.fingerprint);
        if(!source)throw Error('识别视频已变化。');
        const folder=join(directory,String(base+i));await mkdir(folder);
        return {sample,frames:await extractFrames(source.path,[sample.offsetSeconds],folder,warnings)};
      }));
      extracted.push(...batch);
      onProgress?.({label:'读取区间画面',completed:Math.min(base+2,plan.length),total:plan.length});
    }
    onProgress?.({label:'识别车牌（复用已识别画面）'});
    const reads = await coordinator.sampled({scene: extracted.flatMap(item => item.frames.visionPaths),
      full: extracted.flatMap(item => item.frames.fullPaths), crops: new Map(extracted.flatMap(item => [...item.frames.cropByPath])),
      explicit: true, signal}, true);
    if (!reads.attempts.length) warnings.push('当前没有启用的区间车牌识别插件。');
    warnings.push(...reads.warnings);
    const vision = reads.results;
    const plates=extracted.flatMap(({sample,frames})=>{
      const paths=new Set([...frames.visionPaths,...frames.fullPaths]);
      const source=videos.find(v=>v.id===sample.videoId)!;
      return plateCandidates(vision.filter(item=>paths.has(item.path)),frames.offsetByPath,frames.cropByPath,defaultRegionPrefix).map(plate=>({...plate,
        sourceVideoId:sample.videoId,sourceFingerprint:sample.fingerprint,
        frameTime:new Date(Date.parse(source.startTime)+(plate.frameOffsetSeconds??sample.offsetSeconds)*1000).toISOString()}));
    });
    // Partial engine/extraction failures stay retryable; do not mark the whole range as covered.
    const complete=reads.complete&&!warnings.length;
    return {plates,complete,platePlugins:reads.attempts,plateCoverage:complete?segments:[],warnings,sampledFrames:extracted.filter(item=>item.frames.fullPaths.length).length};
  }finally{await rm(directory,{recursive:true,force:true});}
}
