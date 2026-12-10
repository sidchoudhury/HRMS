const norm = (p: string) => { const out: string[] = []; for (const s of p.split('/')) { if (!s || s === '.') continue; if (s === '..') out.pop(); else out.push(s); } return '/' + out.join('/'); };
const path = { join: (...a: string[]) => norm(a.join('/')), resolve: (...a: string[]) => norm(a.join('/')) };
export default path;
