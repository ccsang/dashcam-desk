import {resolve} from 'node:path';
import {createRecoveryIndex} from '../lib/storage/recover-index';
import {MediaScanner} from '../lib/scanner/media-scanner';
import {buildScanApiResponse} from '../vite/scan-events';
const [database,source,destination]=process.argv.slice(2);
if(!database||!source||!destination) {
 console.error('用法：pnpm recover:index <损坏数据库路径> <原始素材目录> <新的恢复目录>\n请先停止本地服务。原库不会改动；历史复核和导出记录不会自动恢复。');
 process.exitCode=1;
}else {
 const index=await createRecoveryIndex(resolve(database),resolve(destination));
 try {
  const scan=await new MediaScanner(index).scan(resolve(source));
  const result=await buildScanApiResponse(index,scan,{});
  console.log(JSON.stringify({databasePath:index.databasePath,stats:result.stats,warnings:result.warnings,nextStep:'使用 LOCAL_DATABASE_PATH 指向此新数据库后运行 pnpm start。历史复核需要重新确认。'},null,2));
 }finally{index.close();}
}
