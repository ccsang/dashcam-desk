'use client';
import {featureUsed} from '../lib/telemetry/client';
import * as React from 'react';
import { Check, Copy, LoaderCircle, RefreshCw } from 'lucide-react';
import { Button } from './ui/button';
import { Tabs, TabsList, TabsTrigger, TabsContent } from './ui/tabs';
import { NativeSelect } from './ui/native-select';
import {
  ViolationAtlas,
  RoadAtlas,
  EfficiencyAtlas,
  StorageAtlas,
  VehicleAtlas,
  TrendAtlas,
} from './statistics-charts';
import type {
  StatisticsResponse,
  StatisticsFilter,
  StorageStatistics,
} from '../lib/statistics/model';
import { shanghaiMonth, previousMonth } from '../lib/statistics/model';
import './statistics.css';

async function request<T>(url: string, signal: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    });
  } catch {
    throw new Error('暂时无法连接本地服务，请稍后重试。');
  }
  const body: unknown = await response.json().catch(() => {
    throw new Error('统计读取失败，请重试。');
  });
  if (!response.ok)
    throw new Error(
      (body as { error?: { message?: string } }).error?.message ??
        '统计读取失败，请重试。',
    );
  return body as T;
}
const tabLabels = [
  ['violation', '违法类型'],
  ['road', '道路分布'],
  ['efficiency', '处理效率'],
  ['storage', '素材占用'],
  ['plate', '重复车辆'],
  ['summary', '月度小结'],
] as const;
export default function StatisticsPage({
  onFilter,
  selection,
  onSelectionChange,
  animateTabs = false,
}: {
  onFilter: (filter: StatisticsFilter) => void;
  selection: { month: string; tab: string };
  onSelectionChange: (selection: { month: string; tab: string }) => void;
  animateTabs?: boolean;
}) {
  const { month, tab } = selection;
  const monthOptions = React.useMemo(() => {
    const recent = [shanghaiMonth(new Date().toISOString())!];
    for (let i = 1; i < 12; i++) recent.push(previousMonth(recent[i - 1]));
    return recent;
  }, []);
  const [data, setData] = React.useState<StatisticsResponse | null>(null);
  const [storage, setStorage] = React.useState<StorageStatistics | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [storageLoading, setStorageLoading] = React.useState(false);
  const [error, setError] = React.useState('');
  const [storageError, setStorageError] = React.useState('');
  const [reload, setReload] = React.useState(0);
  const [storageReload, setStorageReload] = React.useState(0);
  const [copyState, setCopyState] = React.useState('');
  React.useEffect(() => {
    const controller = new AbortController();
    // oxlint-disable-next-line react/react-compiler -- Synchronize request lifecycle with the selected period.
    setLoading(true);
    setError('');
    setCopyState('');
    void request<StatisticsResponse>(
      `/api/local/statistics?month=${month}`,
      controller.signal,
    )
      .then((value) => {
        if (!controller.signal.aborted) setData(value);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [month, reload]);
  React.useEffect(() => {
    if (tab !== 'storage') return;
    const controller = new AbortController();
    // oxlint-disable-next-line react/react-compiler -- Disk inventory is independent of the selected month.
    setStorageLoading(true);
    setStorageError('');
    void request<StorageStatistics>(
      `/api/local/statistics/storage${storageReload ? '?refresh=1' : ''}`,
      controller.signal,
    )
      .then((value) => {
        if (!controller.signal.aborted) setStorage(value);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setStorageError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setStorageLoading(false);
      });
    return () => controller.abort();
  }, [tab, storageReload]);
  const filter = (
    dimension: StatisticsFilter['dimension'],
    key: string,
    label: string,
  ) =>
    onFilter({
      dimension,
      key,
      label,
      month: dimension === 'case' ? 'all' : month,
    });
  const visible = data?.month === month ? data : null;
  const refreshing = loading || (tab === 'storage' && storageLoading);
  const refresh = () => {
    setReload((n) => n + 1);
    if (tab === 'storage') setStorageReload((n) => n + 1);
  };
  const monthTitle =
    month === 'all' ? '全部时间' : `${Number(month.slice(5))} 月`;
  return (
    <div className="statistics-atlas">
      <header className="atlas-top">
        <h1>举报统计</h1>
        <div className="atlas-tools">
          <NativeSelect
            aria-label="统计月份"
            value={month}
            onChange={(e) => {
              featureUsed('statistics','filter','desktop',{source:'statistics'});
              onSelectionChange({ month:e.target.value, tab });
            }}
          >
            {[
              ...new Set([
                month === 'all'
                  ? shanghaiMonth(new Date().toISOString())!
                  : month,
                ...monthOptions,
                ...(data?.months ?? []),
              ]),
            ]
              .sort()
              .reverse()
              .map((m) => (
                <option key={m} value={m}>
                  {m.replace('-', ' 年 ')} 月
                </option>
              ))}
            <option value="all">全部时间</option>
          </NativeSelect>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="刷新统计"
            disabled={refreshing}
            onClick={refresh}
          >
            <RefreshCw className={refreshing ? 'animate-spin' : ''} />
          </Button>
        </div>
      </header>
      {error ? (
        <div role="alert" className="atlas-error">
          {error}
          <Button variant="outline" onClick={refresh}>
            重试
          </Button>
        </div>
      ) : null}
      {loading && !visible ? (
        <output className="atlas-loading">
          <LoaderCircle className="animate-spin" />
          读取统计…
        </output>
      ) : null}
      {visible ? (
        <>
          <section className="atlas-hero" aria-label="举报概览">
            <div className="atlas-hero-main">
              <Button
                variant="ghost"
                className="atlas-metric"
                onClick={() => filter('outcome', 'all', '已举报案件')}
              >
                <span className="sr-only">查看</span>
                <strong className="atlas-hero-number">
                  {visible.total.toLocaleString()}
                </strong>
                <span className="sr-only">起已举报案件</span>
              </Button>
              <div>
                <p>{month === 'all' ? '累计举报' : `${monthTitle}举报`}</p>
                {visible.previousTotal !== null ? (
                  <span className="atlas-change">
                    {visible.total - visible.previousTotal >= 0 ? '+' : ''}
                    {visible.total - visible.previousTotal} 起较上月
                  </span>
                ) : (
                  <span className="atlas-change">本地已记录提交的案件</span>
                )}
              </div>
            </div>
            <div>
              <div className="atlas-results">
                {[
                  {
                    key: 'approved',
                    label: '已通过',
                    count: visible.approved,
                    color: '#345e54',
                  },
                  {
                    key: 'pending',
                    label: '待审核',
                    count: visible.pending,
                    color: '#718cad',
                  },
                  {
                    key: 'rejected',
                    label: '未通过',
                    count: visible.rejected,
                    color: '#ca8146',
                  },
                ].map((g) => (
                  <Button
                    key={g.key}
                    variant="ghost"
                    className="atlas-metric"
                    onClick={() => filter('outcome', g.key, g.label)}
                  >
                    <span className="sr-only">查看</span>
                    <strong style={{ color: g.color }}>{g.count}</strong>
                    <span>{g.label}</span>
                    <span className="sr-only">案件</span>
                  </Button>
                ))}
              </div>
              <figure
                className="atlas-status-strip"
                aria-label={`已通过 ${visible.approved}，待审核 ${visible.pending}，未通过 ${visible.rejected}`}
              >
                {[
                  ['#345e54', visible.approved],
                  ['#718cad', visible.pending],
                  ['#ca8146', visible.rejected],
                ].map(([color, count]) => (
                  <span
                    key={color}
                    style={{
                      background: String(color),
                      width: visible.total
                        ? `${(Number(count) / visible.total) * 100}%`
                        : '0%',
                    }}
                  />
                ))}
              </figure>
              <div className="atlas-approval">
                <span>
                  已出结果通过率{' '}
                  <strong>
                    {visible.approvalRate === null
                      ? '—'
                      : `${(visible.approvalRate * 100).toFixed(1)}%`}
                  </strong>
                </span>
                <span>待审核不计入通过率</span>
              </div>
            </div>
          </section>
          <Tabs
            value={tab}
            onValueChange={(value) =>
              onSelectionChange({ month, tab: String(value) })
            }
            className="atlas-tabs"
          >
            <TabsList
              variant="line"
              aria-label="统计维度"
              animateIndicator={animateTabs}
            >
              {tabLabels.map(([value, label]) => (
                <TabsTrigger key={value} value={value}>
                  {label}
                </TabsTrigger>
              ))}
            </TabsList>
            <TabsContent value="violation">
              <ViolationAtlas data={visible} onOpen={filter} />
            </TabsContent>
            <TabsContent value="road">
              <RoadAtlas data={visible} onOpen={filter} />
            </TabsContent>
            <TabsContent value="efficiency">
              <EfficiencyAtlas data={visible} />
            </TabsContent>
            <TabsContent value="storage">
              {storageLoading && !storage ? (
                <output className="atlas-loading">
                  <LoaderCircle className="animate-spin" />
                  测量本地素材…
                </output>
              ) : null}
              {storageError ? (
                <div role="alert" className="atlas-error">
                  {storageError}
                  <Button
                    variant="outline"
                    onClick={() => setStorageReload((n) => n + 1)}
                  >
                    重新测量
                  </Button>
                </div>
              ) : null}
              {storage ? <StorageAtlas data={storage} onOpen={filter} /> : null}
            </TabsContent>
            <TabsContent value="plate">
              <VehicleAtlas data={visible} onOpen={filter} />
            </TabsContent>
            <TabsContent value="summary">
              <div className="atlas-section-heading">
                <h2>{month === 'all' ? '举报小结' : '月度小结'}</h2>
                <div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(visible.summary);
                        setCopyState('已复制');
                      } catch {
                        setCopyState('复制失败，请重试');
                      }
                    }}
                  >
                    {copyState === '已复制' ? <Check /> : <Copy />}复制小结
                  </Button>
                  <output className="atlas-copy-feedback">{copyState}</output>
                </div>
              </div>
              <div className="atlas-monthly">
                <article className="atlas-monthly-report">
                  <h3>{monthTitle}的记录</h3>
                  <p className="atlas-report-leading">
                    {visible.total
                      ? `留下 ${visible.total} 起举报，${visible.approved} 起已通过。`
                      : '这个时段尚未记录举报。'}
                  </p>
                  <p>
                    {visible.total
                      ? `最常见的是${visible.violations[0] ? `“${visible.violations[0].label}”` : '未记录类型'}，共 ${visible.violations[0]?.count ?? 0} 起。${visible.roads[0] ? `记录最多的道路是${visible.roads[0].label}，${visible.roads[0].count} 起。` : ''}`
                      : '开始提交举报后，这里会自动汇总违法类型、道路和审核结果。'}
                  </p>
                  <p>
                    {visible.pending} 起待审核 · {visible.rejected} 起未通过
                    <br />
                    {visible.repeatedVehicles.length} 辆车重复出现
                  </p>
                </article>
                <div>
                  <div className="atlas-section-heading">
                    <h3>过去十二个月</h3>
                    <span>点击切换月份</span>
                  </div>
                  <TrendAtlas
                    data={visible}
                    onMonth={(m) =>
                      onSelectionChange({ month: m, tab: 'summary' })
                    }
                  />
                </div>
              </div>
            </TabsContent>
          </Tabs>
          <footer className="atlas-footer">
            <details>
              <summary>统计口径</summary>
              <p>
                按首次举报时间归属月份，审核结果为当前已同步状态。重提仍计一个案件；素材占用为全部时间的本地实测。道路名称仅做归并，不代表事发精确定位。
              </p>
            </details>
            <time
              dateTime={
                tab === 'storage' && storage
                  ? storage.measuredAt
                  : visible.generatedAt
              }
            >
              {tab === 'storage' ? '测量' : '更新'}于{' '}
              {new Date(
                tab === 'storage' && storage
                  ? storage.measuredAt
                  : visible.generatedAt,
              ).toLocaleTimeString('zh-CN', {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </time>
          </footer>
        </>
      ) : null}
    </div>
  );
}
