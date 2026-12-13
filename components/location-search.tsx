'use client';
import * as React from 'react';
import { Search, MapPin, LoaderCircle } from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import type { LocationSearchChoice } from '../lib/recognition/location-fields';
import type { PluginRef } from '../lib/plugins/contracts';
import type { GpsReview } from '../lib/review/gps';

export function LocationSearch({ initialQuery = '', inputId, compact = false, onCoordinates }: {
  initialQuery?: string;
  inputId?: string;
  compact?: boolean;
  onCoordinates: (gps: GpsReview) => void;
}) {
  const generatedId = React.useId();
  const queryId = inputId ?? generatedId;
  const [query, setQuery] = React.useState(initialQuery.slice(0, 160));
  const [choices, setChoices] = React.useState<LocationSearchChoice[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState('');
  const controller = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => controller.current?.abort(), []);
  function clearSearch() {
    controller.current?.abort();
    controller.current = null;
    setChoices([]);
    setMessage('');
    setBusy(false);
  }
  async function search() {
    clearSearch();
    const active = new AbortController();
    controller.current = active;
    setBusy(true);
    try {
      const response = await fetch('/api/local/location/search', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query }), signal: active.signal });
      const data = await response.json() as { choices?: LocationSearchChoice[]; provider?: PluginRef; uncertainty?: string[]; error?: { message?: string } };
      if (!response.ok) throw Error(data.error?.message ?? '搜索失败，请稍后重试。');
      if (!Array.isArray(data.choices)) throw Error('地图搜索响应异常，请稍后重试。');
      if (active.signal.aborted) return;
      setChoices(data.choices);
      const reasons = data.uncertainty?.join(' ');
      if (data.provider) setMessage([data.provider.name, reasons].filter(Boolean).join(' · '));
      else if (!data.choices.length) setMessage(reasons || '未找到地点，请补充路口、门牌或更具体的地址。');
    } catch (error) {
      if (!active.signal.aborted) setMessage(error instanceof Error ? error.message : '搜索失败，请稍后重试。');
    } finally {
      if (!active.signal.aborted) setBusy(false);
    }
  }
  return <section aria-label="搜索事发位置" className="space-y-2">
    <label htmlFor={queryId} className={compact ? "sr-only" : "block text-sm"}>搜索事发位置</label>
      <div className="flex gap-2">
        <Input id={queryId} value={query} maxLength={160} placeholder="输入事发路口或详细地址"
          onChange={event => { clearSearch(); setQuery(event.target.value); }}
          onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); if (query.trim().length >= 2 && !busy) void search(); } }} />
        <Button size="sm" variant="outline" disabled={busy || query.trim().length < 2} onClick={() => void search()}>
          {busy ? <LoaderCircle className="animate-spin" /> : <Search />}搜索
        </Button>
      </div>
    {message ? <output className="block text-xs text-muted-foreground">{message}</output> : null}
    <div className="grid max-h-60 gap-2 overflow-y-auto">
      {choices.map(choice => <div key={choice.id} className="rounded-md border p-2 text-sm">
        <p className="font-medium">{choice.name}</p><p className="text-xs text-muted-foreground">{choice.address}</p>
        <Button size="sm" variant="outline" className="mt-2" onClick={() => onCoordinates({
          latitude: String(choice.location.latitude), longitude: String(choice.location.longitude),
          sourceCoordinateSystem: choice.location.coordinateSystem === 'GCJ-02' ? 'GCJ-02' : 'WGS-84',
          source: `手动选位（地图搜索）：${choice.name}`, confirmed: false,
        })}><MapPin />设为事发位置</Button>
      </div>)}
    </div>
  </section>;
}
