// Browser stand-ins for Node globals used by the server code. Must be imported first.
import { Buffer } from 'buffer';

const B: any = Buffer;
const origFrom = B.from.bind(B);
const origToString = B.prototype.toString;
B.from = (v: any, enc?: any, len?: any) => (typeof v === 'string' && enc === 'base64url'
  ? origFrom(v.replace(/-/g, '+').replace(/_/g, '/'), 'base64') : origFrom(v, enc, len));
B.prototype.toString = function (enc?: string, ...rest: any[]) {
  if (enc === 'base64url') return origToString.call(this, 'base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return origToString.call(this, enc, ...rest);
};
const g = globalThis as any;
g.Buffer = B;
g.process = { env: { NODE_ENV: 'production', JWT_SECRET: '', HRMS_DATA_DIR: '/data' }, exit() {} };
