export interface RoadVideo {path:string;startTime:string;durationSeconds:number}
/** Sample a bounded long window without clamping unavailable times to repeated edges. */
export function roadWindow(eventTime:string,videos:readonly RoadVideo[]) {
  const event=Date.parse(eventTime);
  if(!Number.isFinite(event))throw new Error('路牌窗口事件时间无效。');
  const frames:Array<{path:string;offsetSeconds:number;relativeSeconds:number}>=[];
  const missingSeconds:number[]=[];
  for(let relativeSeconds=-60;relativeSeconds<=30;relativeSeconds+=10) {
    const time=event+relativeSeconds*1000;
    const matches=videos.filter(video=>time>=Date.parse(video.startTime)&&time<Date.parse(video.startTime)+video.durationSeconds*1000);
    if(matches.length!==1){missingSeconds.push(relativeSeconds);continue;}
    frames.push({path:matches[0].path,offsetSeconds:(time-Date.parse(matches[0].startTime))/1000,relativeSeconds});
  }
  return {frames,missingSeconds};
}
