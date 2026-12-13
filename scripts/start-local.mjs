import {spawn,execFileSync} from 'node:child_process';
const env={...process.env};
// Follow an existing macOS HTTP proxy without changing any system settings.
if(process.platform==='darwin'&&!env.HTTPS_PROXY&&!env.https_proxy){
 try{
  const settings=execFileSync('/usr/sbin/scutil',['--proxy'],{encoding:'utf8',timeout:3000});
  const host=/^\s*HTTPSProxy\s*:\s*([^\s]+)\s*$/m.exec(settings)?.[1];
  const port=/^\s*HTTPSPort\s*:\s*(\d+)\s*$/m.exec(settings)?.[1];
  if(/^\s*HTTPSEnable\s*:\s*1\s*$/m.test(settings)&&host&&port&&Number(port)>0&&Number(port)<65536){env.HTTPS_PROXY=`http://${host}:${port}`;}
 }catch{/* Offline/local functions remain available without a system proxy. */}
}
const proxy=env.HTTPS_PROXY||env.https_proxy||env.HTTP_PROXY||env.http_proxy;
const supportsProxy=process.allowedNodeEnvironmentFlags.has('--use-env-proxy');
if(proxy&&!supportsProxy)console.warn('当前 Node 不支持环境代理，请使用支持 --use-env-proxy 的 Node 版本运行云端分析。');
env.NO_PROXY=[env.NO_PROXY||env.no_proxy,'localhost','127.0.0.1','::1'].filter(Boolean).join(',');
const child=spawn(process.execPath,[...(proxy&&supportsProxy?['--use-env-proxy']:[]),'dist/local/server.mjs'],{stdio:'inherit',env});
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>child.kill(signal));
child.on('error',()=>{console.error('本地服务启动失败。');process.exitCode=1;});
child.on('exit',(code)=>{process.exitCode=code??0;});
