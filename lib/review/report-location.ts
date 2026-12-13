import type { LocationReference } from '../recognition/location-fields.ts';

export interface ReportLocationFields {
  province?: string;
  city?: string;
  district?: string;
  road?: string;
  direction?: string;
  nearbyIntersection?: string;
}

const text = (value: string | undefined) =>
  (value ?? '')
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
const headings = '东北|东南|西南|西北|东|南|西|北';

/** Vehicle travel direction only. A map reference's bearing is never used here. */
export function reportTravelDirection(value: string | undefined): string {
  const direction = text(value);
  if (/^(?:未知|待确认|不确定|暂无|unknown)$/iu.test(direction)) return '';
  const simple = new RegExp(
    `^(?:向|往|朝)?(${headings})(?:向|方向|行|行驶)?$`,
    'u',
  ).exec(direction);
  if (simple) return `${simple[1]}行`;
  const fromTo = new RegExp(
    `^(?:由|从)?(?:${headings})(?:向|往|至)(${headings})(?:方向|行驶)?$`,
    'u',
  ).exec(direction);
  return fromTo ? `${fromTo[1]}行` : direction;
}

function intersectionName(value: string, road: string): string {
  const name = value.replace(/(?:路口处|交叉口处|路口|交叉口)$/u, '');
  // Remove only an exact current-road prefix/suffix. Splitting on 和 would
  // corrupt road names such as 和平路 or 大和路.
  if (road)
    for (const separator of ['与', '交叉', '交汇', '×', '/', '和']) {
      if (name.startsWith(road + separator))
        return `${name.slice(road.length + separator.length)}路口`;
      if (name.endsWith(separator + road))
        return `${name.slice(0, -separator.length - road.length)}路口`;
    }
  return `${name}路口`;
}

/** One provider-backed reference, without diagnostic labels, coordinates or bearing. */
export function compactReportReference(
  reference: LocationReference,
  road = '',
): string {
  let name = text(reference.name);
  if (!name || (reference.type === 'road' && name === road)) return '';
  if (reference.type === 'intersection') name = intersectionName(name, road);
  const distance = reference.distanceMeters;
  return distance !== undefined && Number.isFinite(distance) && distance >= 0
    ? `距${name}约${Math.round(distance)}米`
    : `近${name}`;
}

function referenceFromSaved(value: string, road: string): string {
  // Old drafts contain a semicolon-delimited diagnostic list. Keep the first
  // usable reference in its saved order, never append the whole map response.
  for (const entry of value.split(/[;；\n\r]+/u)) {
    let name = text(entry);
    if (!name) continue;
    const label = /^(道路|路口|地标|地址)[:：]\s*/u.exec(name)?.[1];
    name = name.replace(/^(?:附近参照|道路|路口|地标|地址)[:：]\s*/u, '');
    let distance = '';
    name = name
      .replace(/\(([^()]*)\)/gu, (whole, detail: string) => {
        const measured =
          /^(?:距离?|约)?\s*(\d+(?:\.\d+)?\s*(?:公里|千米|米))/u.exec(detail);
        if (measured || /^(?:方位|定位参考)[:：]?/u.test(detail)) {
          if (measured) distance = `约${measured[1].replace(/\s/gu, '')}`;
          return '';
        }
        return whole; // Named entrances such as 科技馆(南门) are part of the name.
      })
      .replace(/[，,]?\s*方位[:：].*$/u, '')
      .trim();
    if (!name || name === road) continue;
    const relation = /^(近|距|距离)/u.exec(name)?.[0] ?? '';
    if (
      label === '路口' ||
      (!label &&
        !relation &&
        /[路道街巷桥](?:与|交[叉汇]).*[路道街巷桥]/u.test(name))
    )
      name = intersectionName(name, road);
    if (distance) return `距${name}${distance}`;
    if (/^(?:近|距|距离|转|上匝道|下匝道|入口|出口)/u.test(name)) return name;
    return `近${name}`;
  }
  return '';
}

function kilometreMarker(value: string): string | undefined {
  const match = /\bK\s*(\d+)\s*\+\s*(\d{1,3})(?!\d)/iu.exec(value);
  return match ? `K${match[1]}+${match[2].padStart(3, '0')}` : undefined;
}

function finishSegment(value: string): string {
  if (!value || /(?:路段|路口处|交叉口处|处)$/u.test(value)) return value;
  return /(?:路口|交叉口)$/u.test(value) ? `${value}处` : `${value}路段`;
}

function reportRoad(fields: ReportLocationFields): string {
  let road = text(fields.road);
  for (const prefix of [
    fields.province,
    '广东省',
    fields.city,
    fields.district,
  ].map(text)) {
    if (prefix && road.startsWith(prefix))
      road = road.slice(prefix.length).trim();
  }
  return road;
}

function isHighway(road: string): boolean {
  return /高速/u.test(road) && !/转|匝道/u.test(road);
}

/**
 * A single nearby reference from the current GPS lookup, within its 500 m radius.
 * Manual text and complete road descriptions win. Map bearing is not travel
 * direction, and distance to a place is never converted to a kilometre marker.
 */
export function suggestHighwayReference(
  fields: ReportLocationFields,
  references: readonly LocationReference[] = [],
  manualReference = false,
): string {
  if (manualReference && text(fields.nearbyIntersection)) return '';
  const nearby = text(fields.nearbyIntersection);
  if (
    /^(?:公里桩|里程桩|里程|桩号)?[:：]?\s*K/iu.test(nearby) &&
    kilometreMarker(nearby)
  )
    return '';
  const road = reportRoad(fields);
  if (
    !isHighway(road) ||
    kilometreMarker(road) ||
    /(?<=[路道街巷桥行速])(?:近|距|转).+/u.test(road)
  )
    return '';
  const roadName = road
    .replace(/路段$/u, '')
    .replace(new RegExp(`(?:${headings})行$`, 'u'), '');
  const candidates = references
    .filter(
      (reference) =>
        (reference.type === 'poi' || reference.type === 'intersection') &&
        text(reference.name) &&
        text(reference.name) !== roadName &&
        reference.distanceMeters !== undefined &&
        Number.isFinite(reference.distanceMeters) &&
        reference.distanceMeters >= 0 &&
        reference.distanceMeters <= 500,
    )
    .sort((left, right) => left.distanceMeters! - right.distanceMeters!);
  return candidates.length
    ? compactReportReference(candidates[0], roadName).slice(0, 200)
    : '';
}

/** Shared by the manual review preview, exported summary and actual report body. */
export function formatReportLocation(fields: ReportLocationFields): string {
  const city = text(fields.city),
    district = text(fields.district);
  let road = reportRoad(fields);
  const nearby = (fields.nearbyIntersection ?? '').normalize('NFKC');
  const direction = reportTravelDirection(fields.direction);
  const administrative = `${city}${district && district !== city ? district : ''}`;
  if (!road) return `${administrative}${referenceFromSaved(nearby, '')}`;
  const highway = isHighway(road);
  const marker = highway
    ? (kilometreMarker(road) ??
      (/^(?:公里桩|里程桩|里程|桩号)?[:：]?\s*K/iu.test(nearby)
        ? kilometreMarker(nearby)
        : undefined))
    : undefined;
  if (marker) road = road.replace(/K\s*\d+\s*\+\s*\d{1,3}(?:米)?/iu, '');
  road = road.replace(/路段$/u, '').trim();
  // A complete, manually entered road/ramp description takes precedence over
  // automatically suggested nearby references. Kilometres are never inferred.
  const complete = /(?<=[路道街巷桥行速])(?:近|距|转).+/u.exec(road);
  const mainRoad = complete ? road.slice(0, complete.index) : road;
  const heading = new RegExp(`(?:${headings})行`, 'u').test(mainRoad)
    ? ''
    : direction;
  if (complete && !marker) {
    const at = complete.index;
    return finishSegment(
      `${highway ? '' : administrative}${road.slice(0, at)}${heading}${road.slice(at)}`,
    );
  }
  const roadName = road.replace(new RegExp(`(?:${headings})行$`, 'u'), '');
  const reference = marker ?? referenceFromSaved(nearby, roadName);
  return finishSegment(
    `${highway ? '' : administrative}${road}${heading}${reference}`,
  );
}
