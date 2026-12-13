'use client';

import * as React from 'react';
import { formatSummaryTime } from '../lib/export/case-summary.ts';
import { parseExifDateTime } from '../lib/media/date.ts';
import { DAY_MS } from '../lib/submission/schedule.ts';

export type SubmissionTiming = {
  mode: 'now' | 'day' | 'twoDays' | 'custom';
  value: string;
};
export const immediateSubmission: SubmissionTiming = { mode: 'now', value: '' };

export function selectedSubmissionTime({
  mode,
  value,
}: SubmissionTiming): string | undefined {
  if (mode === 'now') return undefined;
  if (mode !== 'custom') return value;
  const time = /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}:[0-9]{2})$/u.exec(
    value,
  );
  const date =
    time && parseExifDateTime(`${time[1]}:${time[2]}:${time[3]} ${time[4]}:00`);
  if (!date) throw Error('请选择有效的预约时间。');
  return date.toISOString();
}

const timingOptions = [
  { mode: 'now', label: '立即', days: 0 },
  { mode: 'day', label: '1 天后', days: 1 },
  { mode: 'twoDays', label: '2 天后', days: 2 },
  { mode: 'custom', label: '自定义', days: 0 },
] as const;

function dateTimeInputValue(timestamp: number) {
  return formatSummaryTime(new Date(timestamp).toISOString())
    .slice(0, 16)
    .replace(' ', 'T');
}

export function SubmissionScheduleFields({
  deadline,
  timing,
  onChange,
  disabled,
}: {
  deadline: string | null;
  timing: SubmissionTiming;
  onChange: (timing: SubmissionTiming) => void;
  disabled: boolean;
}) {
  const id = React.useId();
  const [now, setNow] = React.useState(Date.now);
  const [invalid, setInvalid] = React.useState(false);
  React.useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const cutoff = Date.parse(deadline ?? '');
  const min = Math.floor(now / 60_000) * 60_000 + 60_000;
  const max = Math.floor((cutoff - 1) / 60_000) * 60_000;
  const hasTime = min <= max;
  return (
    <fieldset className="min-w-0 border-0 p-0" disabled={disabled}>
      <legend className="text-sm font-medium">提交时间</legend>
      <div
        style={{ display: 'flex', flexWrap: 'wrap', gap: '0.25rem 0.75rem' }}
      >
        {timingOptions.map(({ mode, label, days }) => (
          <label
            key={mode}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.25rem',
              minHeight: '2rem',
            }}
          >
            <input
              type="radio"
              name={`${id}-timing`}
              value={mode}
              checked={timing.mode === mode}
              disabled={
                mode !== 'now' &&
                (!hasTime || (days > 0 && now + days * DAY_MS >= cutoff))
              }
              onChange={() => {
                setInvalid(false);
                onChange({
                  mode,
                  value: days
                    ? new Date(Date.now() + days * DAY_MS).toISOString()
                    : '',
                });
              }}
            />
            {label}
          </label>
        ))}
      </div>
      {timing.mode === 'custom' ? (
        <label
          style={{ display: 'grid', gap: '0.25rem', marginBlock: '0.25rem' }}
        >
          <span>预约时间（北京时间）</span>
          <input
            className="h-8 min-w-0 rounded-md border border-input bg-card px-2 user-invalid:border-destructive"
            type="datetime-local"
            name="scheduledAt"
            value={timing.value}
            min={dateTimeInputValue(min)}
            max={Number.isFinite(max) ? dateTimeInputValue(max) : undefined}
            required
            aria-invalid={invalid}
            aria-describedby={`${id}-deadline`}
            onInvalid={() => setInvalid(true)}
            onChange={(event) => {
              const { value, validity } = event.currentTarget;
              if (validity.valid) setInvalid(false);
              onChange({ mode: 'custom', value });
            }}
          />
        </label>
      ) : null}
      <small
        id={`${id}-deadline`}
        className="muted text-muted-foreground"
        style={{ display: 'block' }}
      >
        {hasTime && deadline
          ? `${timing.mode !== 'now' && timing.mode !== 'custom' ? `预约 ${formatSummaryTime(timing.value).slice(0, 16)} · ` : ''}截止 ${formatSummaryTime(deadline)}（北京时间）`
          : '本案已无可预约时间。'}
      </small>
      {timing.mode !== 'now' ? (
        <small className="muted text-muted-foreground">
          预约时需保持电脑唤醒联网，证据台继续运行。
        </small>
      ) : null}
    </fieldset>
  );
}
