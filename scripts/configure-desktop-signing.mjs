import { configureDesktopSigning } from './desktop-signing.mjs';

if (process.platform !== 'darwin') throw Error('代码签名配置仅支持 macOS。');
const signing = await configureDesktopSigning();
console.log(`已固定 ${signing.type === 'distribution' ? 'Developer ID' : '本机开发'}签名证书：${signing.identity}`);
console.log(`本机配置：${signing.path}`);
