'use client';
/* oxlint-disable jsx-a11y/prefer-tag-over-role -- Interactive SVG marks need group/button roles; HTML controls are used for equivalent case navigation. */
import * as React from 'react';
import { hierarchy, treemap, treemapSquarify } from 'd3-hierarchy';
import { scaleLog, scaleTime, scaleLinear } from 'd3-scale';
import { sankey, sankeyLinkHorizontal, type SankeyNode } from 'd3-sankey';
import { ArrowUpRight, ChevronRight } from 'lucide-react';
import { Button } from './ui/button';
import type {
  StatisticsGroup,
  StatisticsResponse,
  StatisticsFilter,
  StorageStatistics,
} from '../lib/statistics/model';

export type OpenStatistic = (
  dimension: StatisticsFilter['dimension'],
  key: string,
  label: string,
) => void;
export const inkPalette = [
  '#345e54',
  '#9a5219',
  '#3b5f82',
  '#665d50',
  '#6f4d68',
  '#3f665c',
  '#7c5922',
  '#385e78',
];
export function colorFor(key: string) {
  const known: Record<string, string> = {
    '81001': inkPalette[0],
    '1117': inkPalette[1],
    '80106': inkPalette[2],
    '86371': inkPalette[6],
    '8001C或8001D': inkPalette[4],
    '1373': inkPalette[3],
    '80314': inkPalette[7],
    '81030': inkPalette[5],
  };
  let hash = 0;
  for (const char of key) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return known[key] ?? inkPalette[hash % inkPalette.length];
}
export function shortName(group: StatisticsGroup) {
  const short: Record<string, string> = {
    '81001': '变道不打灯',
    '1117': '压实线',
    '80106': '一次跨多车道',
    '86371': '占用应急车道',
    '89370': '应急车道违法停车',
    '81030': '占用导流线',
    '81031': '跨越黄色实线',
    '80314': '占用公交/非机动车道',
    '8001C或8001D': '不按导向行驶',
    '8003C或8003D': '未交替通行',
  };
  return short[group.key] ?? group.label.replace(/^\S+ · /, '');
}
export function duration(ms: number | null): string {
  if (ms === null) return '—';
  if (ms < 1000) return `${Math.round(ms)} 毫秒`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} 秒`;
  if (ms < 3600000) return `${(ms / 60000).toFixed(1)} 分钟`;
  if (ms < 86400000) return `${(ms / 3600000).toFixed(1)} 小时`;
  return `${(ms / 86400000).toFixed(1)} 天`;
}
export function bytes(value: number): string {
  if (!value) return '0 MB';
  return value >= 1e9
    ? `${(value / 1e9).toFixed(2)} GB`
    : value < 1e6
      ? `${(value / 1e3).toFixed(1)} KB`
      : `${(value / 1e6).toFixed(1)} MB`;
}
export function Empty({
  children = '这个时段还没有已记录提交的举报。',
}: {
  children?: React.ReactNode;
}) {
  return (
    <div className="atlas-empty">
      <span className="atlas-empty-mark">—</span>
      <p>{children}</p>
    </div>
  );
}
function useWidth() {
  const ref = React.useRef<HTMLDivElement>(null);
  const [width, setWidth] = React.useState(0);
  React.useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) =>
      setWidth(Math.round(entry.contentRect.width)),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}
export function GroupList({
  items,
  dimension,
  onOpen,
  total,
  active,
  onActive,
}: {
  items: StatisticsGroup[];
  dimension: 'violation' | 'road' | 'plate';
  onOpen: OpenStatistic;
  total: number;
  active?: string | null;
  onActive?: (key: string | null) => void;
}) {
  return (
    <div className="atlas-ranking" role="group" aria-label="完整分类及案件入口">
      {items.map((g, i) => (
        <Button
          key={g.key}
          variant="ghost"
          className={`atlas-rank ${active === g.key ? 'is-focused' : ''}`}
          onMouseEnter={() => onActive?.(g.key)}
          onMouseLeave={() => onActive?.(null)}
          onFocus={() => onActive?.(g.key)}
          onBlur={() => onActive?.(null)}
          onClick={() => onOpen(dimension, g.key, g.label)}
          aria-label={`查看${g.label}的 ${g.count} 起案件`}
        >
          <span className="atlas-index">{String(i + 1).padStart(2, '0')}</span>
          <span className="atlas-rank-label">
            <span
              className="atlas-swatch"
              style={{ background: colorFor(g.key) }}
            />
            <span title={g.label}>
              {dimension === 'violation' ? shortName(g) : g.label}
            </span>
          </span>
          <span className="atlas-rank-count">
            {g.count}
            <small>
              {total ? ((g.count / total) * 100).toFixed(1) : '0.0'}%
            </small>
          </span>
          <ChevronRight aria-hidden="true" />
        </Button>
      ))}
    </div>
  );
}
export function ViolationAtlas({
  data,
  onOpen,
}: {
  data: StatisticsResponse;
  onOpen: OpenStatistic;
}) {
  const { ref, width } = useWidth();
  const [active, setActive] = React.useState<string | null>(null);
  const height = Math.max(270, Math.min(380, width * 0.48));
  const tiles = React.useMemo(() => {
    if (!width || !data.total) return [];
    const root = hierarchy<{
      group?: StatisticsGroup;
      children?: { group: StatisticsGroup }[];
    }>({ children: data.violations.map((group) => ({ group })) })
      .sum((d) => d.group?.count ?? 0)
      .sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
    return treemap<{
      group?: StatisticsGroup;
      children?: { group: StatisticsGroup }[];
    }>()
      .tile(treemapSquarify.ratio(1.35))
      .size([width, height])
      .paddingInner(5)
      .round(true)(root)
      .leaves();
  }, [data.violations, data.total, width, height]);
  const focus =
    data.violations.find((g) => g.key === active) ?? data.violations[0];
  return (
    <div className="atlas-split">
      <div className="atlas-main">
        <div className="atlas-section-heading">
          <h2>违法构成</h2>
          <span>{data.violations.length} 类 · 面积代表举报数</span>
        </div>
        <div
          ref={ref}
          className="atlas-treemap"
          style={{ height: data.total ? height : undefined }}
          aria-label="违法类型面积图"
        >
          {!data.total ? (
            <Empty />
          ) : (
            tiles.map((tile) => {
              const g = tile.data.group!;
              const w = tile.x1 - tile.x0;
              const h = tile.y1 - tile.y0;
              return (
                <Button
                  key={g.key}
                  variant="ghost"
                  className={`atlas-tile ${active && active !== g.key ? 'is-muted' : ''}`}
                  style={{
                    left: tile.x0,
                    top: tile.y0,
                    width: w,
                    height: h,
                    background: colorFor(g.key),
                    padding:
                      w > 100 && h > 65
                        ? '16px'
                        : w > 65 && h > 65
                          ? '12px'
                          : '6px',
                  }}
                  onMouseEnter={() => setActive(g.key)}
                  onMouseLeave={() => setActive(null)}
                  onFocus={() => setActive(g.key)}
                  onBlur={() => setActive(null)}
                  onClick={() => onOpen('violation', g.key, g.label)}
                  aria-label={`查看${g.label}的 ${g.count} 起案件`}
                  title={`${g.label} · ${g.count} 起`}
                >
                  {w > 100 && h > 65 ? (
                    <>
                      <span className="atlas-tile-name">{shortName(g)}</span>
                      {w > 175 && h > 150 ? (
                        <span className="atlas-tile-code">{g.key}</span>
                      ) : null}
                      <strong
                        style={{
                          fontSize: Math.min(70, Math.max(26, h * 0.22)),
                        }}
                      >
                        {g.count}
                        <small>起</small>
                      </strong>
                      {w > 240 && h > 190 ? (
                        <ArrowUpRight
                          className="atlas-tile-arrow"
                          aria-hidden="true"
                        />
                      ) : null}
                    </>
                  ) : w > 28 && h > 22 ? (
                    <span className="atlas-tile-compact">
                      <span>
                        {w > 60 && h > 40
                          ? g.key === '80106'
                            ? shortName(g)
                            : shortName(g).slice(0, 4)
                          : `#${String(data.violations.indexOf(g) + 1).padStart(2, '0')}`}
                      </span>
                      <strong>
                        {g.count}
                        <small> 起</small>
                      </strong>
                    </span>
                  ) : null}
                </Button>
              );
            })
          )}
        </div>
        {focus ? (
          <div className="atlas-chart-caption">
            <span
              className="atlas-swatch"
              style={{ background: colorFor(focus.key) }}
            />
            <span className="atlas-caption-label" title={focus.label}>
              {focus.label}
            </span>
            <strong>{((focus.count / data.total) * 100).toFixed(1)}%</strong>
          </div>
        ) : null}
      </div>
      <aside className="atlas-side">
        <div className="atlas-section-heading">
          <h3>按频次</h3>
          <span>点击查看案件</span>
        </div>
        <GroupList
          items={data.violations}
          dimension="violation"
          onOpen={onOpen}
          total={data.total}
          active={active}
          onActive={setActive}
        />
      </aside>
    </div>
  );
}
type FlowNode = {
  id: string;
  key: string;
  label: string;
  side: 'road' | 'violation';
  other: boolean;
};
type FlowLink = {
  source: string | SankeyNode<FlowNode, FlowLink>;
  target: string | SankeyNode<FlowNode, FlowLink>;
  value: number;
};
export function RoadAtlas({
  data,
  onOpen,
}: {
  data: StatisticsResponse;
  onOpen: OpenStatistic;
}) {
  const [focus, setFocus] = React.useState<string | null>(null);
  const { ref, width } = useWidth();
  const chartWidth = Math.max(670, width || 1000);
  const labelSize = Math.max(14, (14 * 900) / chartWidth);
  const graph = React.useMemo(() => {
    if (!data.roadFlows.length) return null;
    const roadKeys = new Set(data.roads.slice(0, 8).map((g) => g.key));
    const violationKeys = new Set(
      data.violations.slice(0, 8).map((g) => g.key),
    );
    const nodes: FlowNode[] = [];
    for (const [side, groups, keys] of [
      ['road', data.roads, roadKeys],
      ['violation', data.violations, violationKeys],
    ] as const) {
      for (const g of groups.filter((g) => keys.has(g.key)))
        nodes.push({
          id: `${side}:${g.key}`,
          key: g.key,
          label: side === 'violation' ? shortName(g) : g.label,
          side,
          other: false,
        });
      if (groups.length > keys.size)
        nodes.push({
          id: `${side}:__other`,
          key: '__other',
          label:
            side === 'road'
              ? `其余${groups.length - keys.size}条道路`
              : `其余${groups.length - keys.size}类`,
          side,
          other: true,
        });
    }
    const merged = new Map<string, FlowLink>();
    for (const f of data.roadFlows) {
      const source = `road:${roadKeys.has(f.road) ? f.road : '__other'}`;
      const target = `violation:${violationKeys.has(f.violation) ? f.violation : '__other'}`;
      const key = JSON.stringify([source, target]);
      const link = merged.get(key) ?? { source, target, value: 0 };
      link.value += f.count;
      merged.set(key, link);
    }
    return sankey<FlowNode, FlowLink>()
      .nodeId((d) => d.id)
      .nodeWidth(7)
      .nodePadding(19)
      .nodeSort(null)
      .extent([
        [165, 15],
        [765, 315],
      ])({ nodes, links: [...merged.values()] });
  }, [data.roadFlows, data.roads, data.violations]);
  return (
    <>
      <div className="atlas-section-heading">
        <h2>道路 × 违法行为</h2>
        <span>流带宽度代表举报数 · 指向查看流向</span>
      </div>
      {graph ? (
        <div ref={ref} className="atlas-flow-wrap">
          <svg
            viewBox="0 0 1000 340"
            className="atlas-flow"
            role="group"
            aria-label="道路与违法类型流向图"
          >
            {graph.links.map((link, i) => {
              const source = link.source as SankeyNode<FlowNode, FlowLink>;
              const target = link.target as SankeyNode<FlowNode, FlowLink>;
              const faded =
                focus !== null && source.id !== focus && target.id !== focus;
              return (
                <path
                  key={i}
                  d={
                    sankeyLinkHorizontal<FlowNode, FlowLink>()(link) ??
                    undefined
                  }
                  fill="none"
                  stroke={target.other ? '#a5ada9' : colorFor(target.key)}
                  strokeWidth={Math.max(0.5, link.width ?? 0)}
                  opacity={
                    faded ? 0.06 : focus ? 0.86 : link.value === 1 ? 0.72 : 0.52
                  }
                  className="atlas-flow-link"
                >
                  <title>
                    {source.label} → {target.label}：{link.value} 起
                  </title>
                </path>
              );
            })}
            {graph.nodes.map((node) => (
              <g
                key={node.id}
                className={`atlas-flow-node ${node.other ? 'is-other' : ''}`}
                role={node.other ? undefined : 'button'}
                tabIndex={node.other ? undefined : 0}
                aria-label={`${node.label}，${node.value} 起${node.other ? '，合并显示' : '，查看案件'}`}
                onMouseEnter={() => setFocus(node.id)}
                onMouseLeave={() => setFocus(null)}
                onFocus={() => setFocus(node.id)}
                onBlur={() => setFocus(null)}
                onClick={() =>
                  !node.other && onOpen(node.side, node.key, node.label)
                }
                onKeyDown={(e) => {
                  if (!node.other && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    onOpen(node.side, node.key, node.label);
                  }
                }}
              >
                <rect
                  x={node.x0}
                  y={node.y0}
                  width={7}
                  height={(node.y1 ?? 0) - (node.y0 ?? 0)}
                  rx={2}
                  fill={
                    node.side === 'road'
                      ? '#345e54'
                      : node.other
                        ? '#a5ada9'
                        : colorFor(node.key)
                  }
                />
                <text
                  x={
                    node.side === 'road'
                      ? (node.x0 ?? 0) - 12
                      : (node.x1 ?? 0) + 12
                  }
                  y={((node.y0 ?? 0) + (node.y1 ?? 0)) / 2 + 4}
                  textAnchor={node.side === 'road' ? 'end' : 'start'}
                  className="atlas-flow-label"
                  style={{ fontSize: labelSize }}
                >
                  {node.label.length > (width < 900 ? 11 : 14)
                    ? `${node.label.slice(0, width < 900 ? 10 : 13)}…`
                    : node.label}
                  <tspan
                    dx="8"
                    className="atlas-flow-count"
                    style={{ fontSize: Math.max(12, (12 * 900) / chartWidth) }}
                  >
                    {node.value}
                  </tspan>
                </text>
                <title>
                  {node.label} · {node.value} 起
                </title>
              </g>
            ))}
          </svg>
        </div>
      ) : (
        <Empty />
      )}
      <details className="atlas-disclosure">
        <summary>
          全部道路 <span>{data.roads.length}</span>
        </summary>
        <GroupList
          items={data.roads}
          dimension="road"
          total={data.total}
          onOpen={onOpen}
        />
      </details>
    </>
  );
}
export function EfficiencyAtlas({ data }: { data: StatisticsResponse }) {
  const e = data.efficiency;
  const rows = [
    { name: '前台研判（估计）', value: e.review },
    { name: '自动识别', value: e.analysis },
    { name: '生成证据包', value: e.export },
    { name: '上传与提交', value: e.submission },
    { name: '等待审核结果', value: e.result },
  ];
  const maximum = Math.max(86400000, ...rows.map((r) => r.value.p90Ms ?? 0));
  const x = scaleLog()
    .domain([100, maximum * 1.3])
    .range([0, 100]);
  const ticks = [
    1000,
    60000,
    3600000,
    86400000,
    ...(maximum > 7 * 86400000 ? [7 * 86400000] : []),
  ];
  return (
    <>
      <div className="atlas-section-heading">
        <h2>时间花在哪里</h2>
        <span>中位数 & P90</span>
      </div>
      <div className="atlas-timing-top">
        <div>
          <strong>{duration(e.review.medianMs)}</strong>
          <span>每案前台活跃时间中位数（估计）</span>
        </div>
        <div>
          <strong>{duration(e.result.medianMs)}</strong>
          <span>提交至首次同步结果中位数</span>
        </div>
      </div>
      <div className="atlas-timing">
        <div className="atlas-time-scale">
          <span>对数时间轴</span>
          <div>
            {ticks.map((t) => (
              <span key={t} style={{ left: `${x(t)}%` }}>
                {duration(t).replace('1.0 ', '1 ')}
              </span>
            ))}
          </div>
          <span>样本</span>
        </div>
        {rows.map(({ name, value }, i) => (
          <div className="atlas-time-row" key={name}>
            <span className="atlas-time-label">
              {name}
              <strong>{duration(value.medianMs)}</strong>
            </span>
            <div
              className="atlas-time-rail"
              aria-label={`${name}：中位数 ${duration(value.medianMs)}，P90 ${duration(value.p90Ms)}`}
            >
              {ticks.map((t) => (
                <i key={t} style={{ left: `${x(t)}%` }} />
              ))}
              {value.medianMs !== null && value.p90Ms !== null ? (
                <>
                  <span
                    className="atlas-time-extent"
                    style={{
                      width: `${x(Math.max(100, value.p90Ms))}%`,
                      background: inkPalette[i],
                    }}
                  />
                  <span
                    className="atlas-time-range"
                    style={{
                      left: `${x(Math.max(100, value.medianMs))}%`,
                      width: `${x(Math.max(100, value.p90Ms)) - x(Math.max(100, value.medianMs))}%`,
                      background: inkPalette[i],
                    }}
                  />
                  <span
                    className="atlas-time-dot"
                    style={{
                      left: `${x(Math.max(100, value.medianMs))}%`,
                      background: inkPalette[i],
                    }}
                    title={`中位数：${duration(value.medianMs)}`}
                  />
                  <span
                    className="atlas-time-end"
                    style={{ left: `${x(Math.max(100, value.p90Ms))}%` }}
                    title={`P90：${duration(value.p90Ms)}`}
                  />
                </>
              ) : (
                <span className="atlas-time-no-data">暂无耗时记录</span>
              )}
            </div>
            <span className="atlas-time-samples">
              {value.samples}
              <small>P90 {duration(value.p90Ms)}</small>
            </span>
          </div>
        ))}
      </div>
      <div className="atlas-caption">
        <span>● 中位数　┃ P90（90% 的样本不超过此时长）</span>
      </div>
      {e.baseline ? <section className="mt-6" aria-label="分步处理耗时">
        <div className="atlas-section-heading"><h3>分步处理耗时</h3><span>{e.baseline.summary.visits} 次访问 · {e.baseline.summary.unfinishedVisits} 次未完成</span></div>
        <div className="overflow-x-auto"><table className="w-full text-left text-sm">
          <thead><tr className="border-b border-border text-muted-foreground"><th className="py-2 font-normal">步骤</th><th className="font-normal">次数</th><th className="font-normal">中位数</th><th className="font-normal">P90</th><th className="font-normal">失败 / 取消</th></tr></thead>
          <tbody>{([['context','地点与方向'],['ocr','车牌识别'],['ai','AI 研判'],['save','保存'],['export','导出'],['submission','加入提交队列']] as const).map(([kind,label])=>{
            const s=e.baseline!.operations[kind];return <tr key={kind} className="border-b border-border/60"><td className="py-2">{label}</td><td>{s.count}</td><td>{duration(s.p50Ms)}</td><td>{duration(s.p90Ms)}</td><td>{s.failed} / {s.cancelled}</td></tr>;
          })}</tbody>
        </table></div>
        <p className="mt-3 text-xs text-muted-foreground">分步记录从新版开始积累，耗时为请求经过时间，包含失败与取消；同时运行的步骤不能相加。旧记录无法拆分，不计入此表。</p>
      </section> : null}
      <details className="atlas-disclosure">
        <summary>统计说明与异常记录</summary>
        <div className="atlas-notes">
          研判仅累计页面活跃时间。上传包含排队；审核时长止于本地首次同步结果。各阶段样本不同，时长不能相加。
          <br />
          识别失败 {e.analysisFailures} 次 · 导出失败 {e.exportFailures} 次 ·
          提交失败 / 待确认 {e.failedSubmissions} 个 · 等待登录{' '}
          {e.waitingAuthentication} 个
          {e.telemetryWarnings
            ? ` · ${e.telemetryWarnings} 条记录未能读取`
            : ''}
        </div>
      </details>
    </>
  );
}
export function StorageAtlas({
  data,
  onOpen,
}: {
  data: StorageStatistics;
  onOpen: OpenStatistic;
}) {
  const heavy = data.cases.slice(0, 8);
  const maximum = Math.max(1, heavy[0]?.bytes ?? 0);
  return (
    <>
      <div className="atlas-section-heading">
        <h2>素材的体积</h2>
        <span>全部时间 · 本地实测</span>
      </div>
      <div className="atlas-storage-total">
        <strong>{bytes(data.totalBytes).split(' ')[0]}</strong>
        <span>{bytes(data.totalBytes).split(' ')[1]}</span>
        <small>
          {data.categories.reduce((n, g) => n + g.files, 0).toLocaleString()}{' '}
          个文件
        </small>
      </div>
      <div
        className="atlas-storage-strip"
        role="img"
        aria-label={data.categories
          .map((g) => `${g.label} ${bytes(g.bytes)}`)
          .join('，')}
      >
        {data.categories.map((g, i) =>
          g.bytes > 0 ? (
            <div
              key={g.key}
              style={{
                width: `${(g.bytes / data.totalBytes) * 100}%`,
                background: inkPalette[i],
              }}
              title={`${g.label} · ${bytes(g.bytes)}`}
            />
          ) : null,
        )}
      </div>
      <div className="atlas-storage-legend">
        {data.categories.map((g, i) => (
          <div key={g.key}>
            <span
              className="atlas-swatch"
              style={{ background: inkPalette[i] }}
            />
            <span>
              {g.label}
              <small>{g.files.toLocaleString()} 个文件</small>
            </span>
            <strong>{bytes(g.bytes)}</strong>
          </div>
        ))}
      </div>
      <div className="atlas-section-heading atlas-subheading">
        <h3>占用最多的案件</h3>
        <span>点击查看</span>
      </div>
      <div className="atlas-heavy">
        {heavy.map((c, i) => (
          <Button
            key={c.caseId}
            variant="ghost"
            className="atlas-heavy-row"
            onClick={() => onOpen('case', c.caseId, c.plate || '未记录车牌')}
          >
            <span className="atlas-index">
              {String(i + 1).padStart(2, '0')}
            </span>
            <span className="atlas-heavy-plate">
              {c.plate || '未记录车牌'}
              {c.approved ? <small>已通过</small> : null}
            </span>
            <span className="atlas-heavy-rail">
              <span style={{ width: `${(c.bytes / maximum) * 100}%` }} />
            </span>
            <strong>{bytes(c.bytes)}</strong>
            <ChevronRight />
          </Button>
        ))}
      </div>
      <details className="atlas-disclosure">
        <summary>占用口径</summary>
        <p className="atlas-notes">
          只测量已登记导出、托管档案、回执及缓存，源视频和存储卡不计入。只读取文件大小，链接不跟随，硬链接不重复计入。
          APFS 克隆文件可能共享磁盘块，此处是文件大小合计，不等于实际可释放空间。
          {data.missingExports
            ? `${data.missingExports} 个导出目录已不在原位置。`
            : ''}
          {data.skipped ? `${data.skipped} 个项目跳过。` : ''}
        </p>
      </details>
    </>
  );
}
export function VehicleAtlas({
  data,
  onOpen,
}: {
  data: StatisticsResponse;
  onOpen: OpenStatistic;
}) {
  const dated = data.vehicleEpisodes.filter((e) => e.eventTime);
  const dates = dated.map((e) => new Date(e.eventTime!));
  const lo = Math.min(...dates.map((d) => +d)),
    hi = Math.max(...dates.map((d) => +d));
  const x = scaleTime()
    .domain(
      dates.length
        ? [
            new Date(lo - 3600000),
            new Date(Math.max(hi, lo + 3600000) + 3600000),
          ]
        : [new Date(0), new Date(86400000)],
    )
    .range([12, 988]);
  const formatter = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  return (
    <>
      <div className="atlas-section-heading">
        <h2>再次遇见</h2>
        <span>{data.repeatedVehicles.length} 辆 · 案件记录轨迹</span>
      </div>
      {!data.repeatedVehicles.length ? (
        <Empty>这个时段没有车牌重复出现的举报。</Empty>
      ) : (
        <>
          <div className="atlas-vehicle-intro">
            <strong>{data.repeatedVehicles.length}</strong>
            <span>
              辆车出现过不止一次
              <small>同一车牌的案件记录，可能包含同次事件</small>
            </span>
          </div>
          <div className="atlas-vehicle-tracks">
            {data.repeatedVehicles.map((g) => {
              const events = data.vehicleEpisodes.filter(
                (e) => e.plate === g.key,
              );
              return (
                <div key={g.key} className="atlas-vehicle-row">
                  <Button
                    variant="ghost"
                    className="atlas-vehicle-plate"
                    onClick={() => onOpen('plate', g.key, g.label)}
                  >
                    {g.label}
                    <small>
                      {g.count} 起 <ArrowUpRight />
                    </small>
                  </Button>
                  <svg
                    viewBox="0 0 1000 80"
                    className="atlas-vehicle-rail"
                    role="group"
                    aria-label={`${g.label}事发轨迹`}
                  >
                    <path d="M12 40H988" stroke="#d7ded8" strokeWidth="2" />
                    {events
                      .filter((e) => e.eventTime)
                      .map((e, i) => {
                        const position = x(new Date(e.eventTime!));
                        // Stagger overlapping timestamps vertically; retain their actual horizontal time position.
                        const overlap =
                          events.filter(
                            (o) =>
                              o.eventTime &&
                              Math.abs(x(new Date(o.eventTime)) - position) <
                                24,
                          ).length > 1;
                        const cy = overlap ? (i % 2 ? 53 : 27) : 40;
                        return (
                          <g
                            key={e.caseId}
                            role="button"
                            tabIndex={0}
                            className="atlas-vehicle-event"
                            aria-label={`${g.label} ${formatter.format(new Date(e.eventTime!))} ${e.road}，查看案件`}
                            onClick={() =>
                              onOpen('case', e.caseId, `${g.label} · ${e.road}`)
                            }
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                onOpen(
                                  'case',
                                  e.caseId,
                                  `${g.label} · ${e.road}`,
                                );
                              }
                            }}
                          >
                            <line
                              x1={position}
                              x2={position}
                              y1={40}
                              y2={cy}
                              stroke={colorFor(e.violation)}
                            />
                            <circle
                              cx={position}
                              cy={cy}
                              r={9}
                              fill={colorFor(e.violation)}
                              stroke="#fbfaf6"
                              strokeWidth={3}
                            />
                            <title>
                              {formatter.format(new Date(e.eventTime!))} ·{' '}
                              {e.road} ·{' '}
                              {data.violations.find(
                                (v) => v.key === e.violation,
                              )?.label ?? e.violation}{' '}
                              ·{' '}
                              {e.result === 'approved'
                                ? '已通过'
                                : e.result === 'rejected'
                                  ? '未通过'
                                  : '待审核'}
                            </title>
                          </g>
                        );
                      })}
                  </svg>
                  <details className="atlas-vehicle-details">
                    <summary>记录</summary>
                    <div>
                      {events.map((e) => (
                        <Button
                          key={e.caseId}
                          variant="ghost"
                          onClick={() =>
                            onOpen('case', e.caseId, `${g.label} · ${e.road}`)
                          }
                        >
                          {e.eventTime
                            ? formatter.format(new Date(e.eventTime))
                            : '未记录事发时间'}
                          <span>{e.road}</span>
                          <ChevronRight />
                        </Button>
                      ))}
                    </div>
                  </details>
                </div>
              );
            })}
          </div>
          {dates.length ? (
            <div className="atlas-vehicle-axis">
              <span>{formatter.format(new Date(lo))}</span>
              <span>{formatter.format(new Date(hi))}</span>
            </div>
          ) : null}
        </>
      )}
      {data.unidentifiedPlates ? (
        <p className="atlas-caption">
          另有 {data.unidentifiedPlates} 起车牌未确认，未参与车辆归并。
        </p>
      ) : null}
    </>
  );
}
export function TrendAtlas({
  data,
  onMonth,
}: {
  data: StatisticsResponse;
  onMonth: (month: string) => void;
}) {
  const max = Math.max(1, ...data.trend.map((d) => d.count));
  const y = scaleLinear().domain([0, max]).range([0, 170]);
  return (
    <div className="atlas-trend" role="group" aria-label="最近十二个月举报趋势">
      {data.trend.map((d) => (
        <Button
          variant="ghost"
          key={d.month}
          className={`atlas-trend-month ${d.month === data.month ? 'is-selected' : ''}`}
          onClick={() => onMonth(d.month)}
          aria-label={`查看 ${d.month} 月统计，${d.count} 起`}
        >
          <span className="atlas-trend-track">
            <strong>{d.count || ''}</strong>
            <span style={{ height: `${y(d.count)}px` }} />
          </span>
          <span>{Number(d.month.slice(5))}月</span>
          <small>
            {d.month.endsWith('-01') || d.month === data.trend[0].month
              ? d.month.slice(0, 4)
              : ' '}
          </small>
        </Button>
      ))}
    </div>
  );
}
