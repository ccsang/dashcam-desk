'use client';
import { CalendarDays } from 'lucide-react';
import { zhCN } from 'date-fns/locale';
import { format, subDays } from 'date-fns';
import { Calendar } from './ui/calendar';
import { Popover, PopoverTrigger, PopoverContent } from './ui/popover';
import { Button } from './ui/button';
export function CaseDateFilter({
  from,
  to,
  onChange,
}: {
  from: string;
  to: string;
  onChange: (from: string, to: string) => void;
}) {
  const date = (s: string) => (s ? new Date(`${s}T12:00:00`) : undefined);
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="outline" />}>
        <CalendarDays />
        {from ? `${from}${to && to !== from ? ` — ${to}` : ''}` : '全部日期'}
      </PopoverTrigger>
      <PopoverContent className="w-auto p-3" align="start">
        <div className="mb-2 flex gap-1">
          {[
            ['今天', 0],
            ['昨天', 1],
            ['近7天', 6],
          ].map(([label, days]) => (
            <Button
              key={label}
              variant="ghost"
              size="sm"
              onClick={() => {
                const start = format(
                  subDays(new Date(), Number(days)),
                  'yyyy-MM-dd',
                );
                onChange(
                  start,
                  label === '昨天' ? start : format(new Date(), 'yyyy-MM-dd'),
                );
              }}
            >
              {label}
            </Button>
          ))}
          <Button variant="ghost" size="sm" onClick={() => onChange('', '')}>
            清除
          </Button>
        </div>
        <Calendar
          mode="range"
          locale={zhCN}
          weekStartsOn={1}
          labels={{labelPrevious: () => '上个月', labelNext: () => '下个月', labelMonthDropdown: () => '月份', labelYearDropdown: () => '年份'}}
          captionLayout="dropdown"
          selected={{ from: date(from), to: date(to) }}
          onSelect={(range) =>
            onChange(
              range?.from ? format(range.from, 'yyyy-MM-dd') : '',
              range?.to ? format(range.to, 'yyyy-MM-dd') : '',
            )
          }
        />
      </PopoverContent>
    </Popover>
  );
}
