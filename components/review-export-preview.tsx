'use client';
import { ExportHistoryItem } from './case-library';
import { ExportFolderButton } from './export-feedback';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './ui/select';
import type { ReviewExport } from '../lib/review/document';
import type { CaseHistorySummary } from '../lib/history/types';
type Record = Pick<
  CaseHistorySummary,
  | 'caseId'
  | 'eventId'
  | 'eventTime'
  | 'violationType'
  | 'road'
  | 'nearbyIntersection'
  | 'workflowState'
>;
export function ReviewExportPreview({
  record,
  exports,
  selected,
  onSelect,
  offline,
  onPreviewReady,
  mygo = false,
}: {
  record: Record;
  exports: ReviewExport[];
  selected: ReviewExport;
  onSelect: (id: string) => void;
  offline: boolean;
  mygo?: boolean;
  onPreviewReady?: (exportId: string, ready: boolean) => void;
}) {
  return (
    <section aria-label="已导出材料" className="review-media min-w-0 space-y-3 p-4 lg:space-y-0 lg:overflow-y-auto">
      {!mygo ? <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{offline ? '线下材料' : '待提交成品'} · 视频与三图</h2>
        <ExportVersionPicker exports={exports} selected={selected} onSelect={onSelect} />
      </div> : null}
      <ExportHistoryItem
        key={selected.caseId}
        record={record}
        item={selected}
        latest
        inline
        mygo={mygo}
        onPreviewReady={onPreviewReady}
      />
    </section>
  );
}

export function ExportVersionPicker({exports, selected, onSelect}: {
  exports: ReviewExport[];
  selected: ReviewExport;
  onSelect: (id: string) => void;
}) {
  const label = (item: ReviewExport) =>
    `版本 ${item.revision} · ${new Date(item.exportedAt).toLocaleString('zh-CN', { hour12: false })}`;
  return (
    <div className="flex min-w-0 items-center gap-1">
      {exports.length > 1 ? (
        <Select
          value={selected.caseId}
          items={exports
            .toReversed()
            .map((item) => ({ value: item.caseId, label: label(item) }))}
          onValueChange={(id) => {
            if (id) onSelect(id);
          }}
        >
          <SelectTrigger aria-label="选择导出版本">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {exports.toReversed().map((item) => (
              <SelectItem key={item.caseId} value={item.caseId}>
                {label(item)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <span
          className="text-xs text-muted-foreground"
          title={new Date(selected.exportedAt).toLocaleString('zh-CN')}
        >
          版本 {selected.revision}
        </span>
      )}
      <ExportFolderButton path={selected.casePath} compact />
    </div>
  );
}
