// A small, dependency-free A4 PDF writer for HR letters: letterhead, reference block, wrapped paragraphs, signature block
// and a round digital seal carrying the letter's integrity code. Uses the PDF standard Helvetica fonts (WinAnsi text).

// Helvetica advance widths (1/1000 em) for ASCII 32–126
const HW = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const width = (s: string, size: number, bold = false) => [...s].reduce((w, ch) => w + (HW[ch.charCodeAt(0) - 32] ?? 556), 0) * size / 1000 * (bold ? 1.06 : 1);

const WIN: Record<string, string> = { '₹': 'Rs. ', '–': '\x96', '—': '\x97', '‘': '\x91', '’': '\x92', '“': '\x93', '”': '\x94', '•': '\x95', '…': '\x85', '·': '\xb7', '°': '\xb0', '×': '\xd7', '\u00a0': ' ' };
/** to WinAnsi: characters outside Latin-1 become "?" (Helvetica cannot draw them) */
export const winAnsi = (s: string): string => [...String(s ?? '')].map((ch) => WIN[ch] ?? (ch.charCodeAt(0) < 256 ? ch : '?')).join('');
const esc = (s: string) => winAnsi(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)').replace(/[\r\n]/g, ' ');

function wrap(text: string, size: number, max: number, bold = false): string[] {
  const out: string[] = [];
  for (const para of winAnsi(text).split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? line + ' ' + word : word;
      if (width(next, size, bold) <= max) line = next;
      else { if (line) out.push(line); line = word; }
    }
    out.push(line);
  }
  return out;
}

export interface LetterPdf {
  company: { name: string; legal_name?: string; address?: string; contact?: string };
  ref_no: string; issue_date: string; to?: { name: string; code?: string | null } | null;
  subject: string; body: string; signatory: { name: string; title?: string; signed_by?: string | null; signed_at?: string | null };
  seal?: { code: string; issued_at: string } | null; status_note?: string | null; acceptance?: boolean;
}

export function letterPdf(L: LetterPdf): Buffer {
  const W = 595.28, H = 841.89, M = 56, CW = W - 2 * M;
  const pages: string[][] = [[]];
  let y = H - M;
  const ops = () => pages[pages.length - 1];
  const text = (s: string, x: number, yy: number, size: number, bold = false, rgb = '0 0 0') => ops().push(`BT ${rgb} rg /${bold ? 'F2' : 'F1'} ${size} Tf ${x.toFixed(2)} ${yy.toFixed(2)} Td (${esc(s)}) Tj ET`);
  const newPage = () => { pages.push([]); y = H - M; };
  const need = (h: number) => { if (y - h < M + 40) newPage(); };

  // letterhead
  text(L.company.name || '', M, y - 18, 20, true, '0.02 0.37 0.27');
  y -= 34;
  const sub = [L.company.legal_name && L.company.legal_name !== L.company.name ? L.company.legal_name : '', L.company.address ?? ''].filter(Boolean).join(' · ');
  for (const ln of wrap(sub, 8.5, CW)) { if (ln) { text(ln, M, y, 8.5, false, '0.35 0.38 0.42'); y -= 11; } }
  if (L.company.contact) { text(L.company.contact, M, y, 8.5, false, '0.35 0.38 0.42'); y -= 11; }
  ops().push(`0.02 0.47 0.34 RG 1.6 w ${M} ${y - 2} m ${W - M} ${y - 2} l S`);
  y -= 26;
  if (L.status_note) { text(L.status_note, M, y, 9, true, '0.75 0.1 0.1'); y -= 16; }
  text(`Ref: ${L.ref_no}`, M, y, 10.5, true);
  const dt = `Date: ${L.issue_date}`; text(dt, W - M - width(dt, 10.5, true), y, 10.5, true);
  y -= 26;
  if (L.to) { text('To,', M, y, 10.5); y -= 14; text(L.to.name, M, y, 10.5, true); y -= 14; if (L.to.code) { text(`Employee ID: ${L.to.code}`, M, y, 10.5); y -= 14; } y -= 8; }
  const subj = L.subject.toUpperCase();
  text(subj, (W - width(subj, 12, true)) / 2, y, 12, true); ops().push(`0 0 0 RG 0.6 w ${((W - width(subj, 12, true)) / 2).toFixed(2)} ${y - 2} m ${((W + width(subj, 12, true)) / 2).toFixed(2)} ${y - 2} l S`);
  y -= 26;
  for (const para of String(L.body ?? '').split(/\n\s*\n/)) {
    const lines = wrap(para.trim(), 10.5, CW);
    for (const ln of lines) { need(15); text(ln, M, y, 10.5); y -= 15; }
    y -= 7;
  }
  // signature + seal
  need(150);
  y -= 16;
  text(`For ${L.company.legal_name || L.company.name}`, M, y, 10.5, true);
  y -= 50;
  ops().push(`0.3 0.3 0.3 RG 0.6 w ${M} ${y} m ${M + 170} ${y} l S`);
  y -= 13; text(L.signatory.name || 'Authorised Signatory', M, y, 10.5, true);
  if (L.signatory.title) { y -= 13; text(L.signatory.title, M, y, 10); }
  if (L.signatory.signed_by) { y -= 13; text(`Digitally approved by ${L.signatory.signed_by}${L.signatory.signed_at ? ' on ' + L.signatory.signed_at : ''}`, M, y, 8, false, '0.35 0.38 0.42'); }
  if (L.seal) {
    const cx = W - M - 62, cy = y + 52, r = 50, k = 0.5523 * r;
    const circle = (rr: number) => { const kk = 0.5523 * rr; return `${cx + rr} ${cy} m ${cx + rr} ${cy + kk} ${cx + kk} ${cy + rr} ${cx} ${cy + rr} c ${cx - kk} ${cy + rr} ${cx - rr} ${cy + kk} ${cx - rr} ${cy} c ${cx - rr} ${cy - kk} ${cx - kk} ${cy - rr} ${cx} ${cy - rr} c ${cx + kk} ${cy - rr} ${cx + rr} ${cy - kk} ${cx + rr} ${cy} c S`; };
    void k;
    ops().push(`0.02 0.37 0.27 RG 1.8 w ${circle(r)}`, `0.6 w ${circle(r - 5)}`);
    const name = winAnsi(L.company.name || '').slice(0, 22).toUpperCase();
    const fs = Math.min(9, (2 * (r - 10)) / Math.max(1, width(name, 1, true)));
    text(name, cx - width(name, fs, true) / 2, cy + 14, fs, true, '0.02 0.37 0.27');
    text('DIGITAL SEAL', cx - width('DIGITAL SEAL', 7.5, true) / 2, cy + 1, 7.5, true, '0.02 0.37 0.27');
    text(L.seal.code, cx - width(L.seal.code, 7, false) / 2, cy - 11, 7, false, '0.02 0.37 0.27');
    text(L.seal.issued_at, cx - width(L.seal.issued_at, 6.5) / 2, cy - 22, 6.5, false, '0.02 0.37 0.27');
  }
  if (L.acceptance) { y -= 40; need(20); ops().push(`0.7 0.7 0.7 RG 0.5 w ${M} ${y + 12} m ${W - M} ${y + 12} l S`); text('I accept the above terms.   Signature: ____________________   Date: ______________', M, y, 9.5); }

  // assemble
  const objs: string[] = [];
  const add = (s: string) => { objs.push(s); return objs.length; };
  const catalog = add(''), pagesId = add(''), f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'), f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const kids: number[] = [];
  pages.forEach((p, i) => {
    const content = [...p, `BT 0.55 0.55 0.55 rg /F1 7.5 Tf ${M} 28 Td (${esc(`${L.ref_no}  ·  Page ${i + 1} of ${pages.length}`)}) Tj ET`].join('\n');
    const c = add(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${c} 0 R >>`));
  });
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objs[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offs: number[] = [];
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info << /Producer (INDO HRMS) /Title (${esc(L.subject)} ${esc(L.ref_no)}) >> >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** Landscape A4 register / report table: title block, repeated header row on every page, truncated cells, page numbers. */
export function tablePdf(title: string, subtitle: string, columns: string[], rows: (string | number | null | undefined)[][], footer = ''): Buffer {
  const W = 841.89, H = 595.28, M = 28, CW = W - 2 * M, FS = 7, RH = 12;
  const sample = rows.slice(0, 300);
  const natural = columns.map((c, i) => Math.max(width(c, FS, true), ...sample.map((r) => width(winAnsi(String(r[i] ?? '')), FS))) + 8);
  const capped = natural.map((w) => Math.min(w, 180));
  const k = CW / capped.reduce((a, b) => a + b, 0);
  const cols = capped.map((w) => w * k);
  const fit = (s: string, w: number, bold = false) => { let t = winAnsi(s); if (width(t, FS, bold) <= w - 4) return t; while (t.length > 1 && width(t + '...', FS, bold) > w - 4) t = t.slice(0, -1); return t + '...'; };
  const pages: string[][] = [];
  let y = 0;
  const ops = () => pages[pages.length - 1];
  const txt = (s: string, x: number, yy: number, size: number, bold = false, rgb = '0 0 0') => ops().push(`BT ${rgb} rg /${bold ? 'F2' : 'F1'} ${size} Tf ${x.toFixed(2)} ${yy.toFixed(2)} Td (${esc(s)}) Tj ET`);
  const header = () => {
    let x = M;
    ops().push(`0.93 0.96 0.95 rg ${M} ${y - 3} ${CW} ${RH} re f`);
    columns.forEach((c, i) => { txt(fit(c, cols[i], true), x + 2, y, FS, true, '0.02 0.3 0.22'); x += cols[i]; });
    y -= RH;
  };
  const page = () => { pages.push([]); y = H - M - 8; if (pages.length === 1) { txt(title, M, y, 13, true, '0.02 0.37 0.27'); y -= 14; if (subtitle) { txt(subtitle, M, y, 8, false, '0.35 0.38 0.42'); y -= 14; } } header(); };
  page();
  if (!rows.length) { txt('No records for the selected filters.', M, y - 4, 9); }
  rows.forEach((r, ri) => {
    if (y < M + 20) page();
    if (ri % 2) ops().push(`0.98 0.98 0.98 rg ${M} ${y - 3} ${CW} ${RH} re f`);
    let x = M;
    columns.forEach((_c, i) => { txt(fit(String(r[i] ?? ''), cols[i]), x + 2, y, FS); x += cols[i]; });
    y -= RH;
  });
  const objs: string[] = [];
  const add = (s: string) => { objs.push(s); return objs.length; };
  const catalog = add(''), pagesId = add(''), f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'), f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const kids: number[] = [];
  pages.forEach((p, i) => {
    const content = [...p, `BT 0.55 0.55 0.55 rg /F1 7 Tf ${M} 14 Td (${esc(`${footer ? footer + '  ·  ' : ''}Page ${i + 1} of ${pages.length}`)}) Tj ET`].join('\n');
    const c = add(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${c} 0 R >>`));
  });
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objs[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k2) => `${k2} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offs: number[] = [];
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info << /Producer (INDO HRMS) /Title (${esc(title)}) >> >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
