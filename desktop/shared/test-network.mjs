import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { syncBuiltinESMExports } from 'node:module';

assert.equal(
  process.env.ACCIDANT_DESKTOP_CHANNEL,
  'test',
  'Network guard is for the test client only',
);
const blocked = () => {
  throw Error('测试版已禁用外部接口；请使用本地合成数据或模拟服务。');
};
globalThis.fetch = async () => blocked();
http.request = http.get = https.request = https.get = blocked;
net.connect = net.createConnection = tls.connect = blocked;
net.Socket.prototype.connect = blocked;
syncBuiltinESMExports();
