'use client';
import {ChevronLeft, ChevronRight} from 'lucide-react';
import {Button} from './ui/button';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from './ui/select';
import {neighboringVideo} from '../lib/review/video-navigation';

export function SourceVideoNavigation({videos, videoId, disabled, onSeek}: {
  videos: {id: string; name: string; durationSeconds: number}[];
  videoId: string;
  disabled: boolean;
  onSeek: (id: string, offset: number) => void;
}) {
  const previous = neighboringVideo(videos, videoId, -1);
  const next = neighboringVideo(videos, videoId, 1);
  const index = videos.findIndex(video => video.id === videoId);
  return <nav aria-label="原片切换" className="flex items-center gap-2">
    <Button size="icon-sm" variant="ghost" aria-label="上一个视频" disabled={disabled || !previous}
      title={previous ? '打开上一段末尾 10 秒，暂停后补选事发前截图' : '没有可用的连续上一段'}
      onClick={() => previous && onSeek(previous.videoId, previous.offset)}><ChevronLeft /></Button>
    <Select value={videoId} disabled={disabled} items={videos.map(video => ({value: video.id, label: video.name}))}
      onValueChange={id => {if (id && id !== videoId) onSeek(id, 0);}}>
      <SelectTrigger aria-label="当前原始视频" className="min-w-0 flex-1 bg-card">
        <SelectValue className="truncate" />
        <span className="text-xs tabular-nums text-muted-foreground">{index + 1}/{videos.length}</span>
      </SelectTrigger>
      <SelectContent>{videos.map(video => <SelectItem key={video.id} value={video.id}>{video.name}</SelectItem>)}</SelectContent>
    </Select>
    <Button size="icon-sm" variant="ghost" aria-label="下一个视频" disabled={disabled || !next}
      title={next ? '打开下一段开头，暂停后补选事发后截图' : '没有可用的连续下一段'}
      onClick={() => next && onSeek(next.videoId, next.offset)}><ChevronRight /></Button>
  </nav>;
}
