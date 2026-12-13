export function shouldPromptVideoClockCalibration(
  videos: readonly { startTime: string | null }[] | undefined,
  unmatchedCount = 0,
): boolean {
  if (!videos?.length) return false;
  return unmatchedCount > 0 || videos.some(video => !video.startTime);
}
