type Source = {id: string; durationSeconds: number};
/** Pause near the shared boundary so neighboring incident context is easy to capture. */
export function neighboringVideo(sources: readonly Source[], currentId: string, direction: -1 | 1) {
  const index = sources.findIndex(source => source.id === currentId);
  if (index < 0) return null;
  const source = sources[index + direction];
  return source ? {videoId: source.id, offset: direction === -1 ? Math.max(0, source.durationSeconds - 10) : 0} : null;
}
