import { useState } from 'react';
import { FileText, Eye } from 'lucide-react';
import { useApp } from '../lib/ctx.tsx';
import { fmtDate, inr } from '../lib/format.ts';
import { Button, Modal, PageHeader, PrintButton, Printable } from '../components/ui.tsx';
import { ResourceView } from '../components/ResourceView.tsx';
import type { Rec } from '../components/ResourceView.tsx';

function body(rec: Rec, company: string): { subject: string; paras: string[] } {
  const d = rec.data, name = rec.employee_name ?? 'Employee', desig = d.designation || rec.employee_designation || 'the stated position';
  const ctc = d.monthly_ctc ? ` on a monthly gross salary of ${inr(d.monthly_ctc)}` : '';
  switch (d.letter_type) {
    case 'Offer': return { subject: 'Offer of Employment', paras: [
      `We are pleased to offer you the position of ${desig} with ${company}${ctc}.`,
      `Your proposed date of joining is ${fmtDate(d.effective_date)}. This offer is subject to verification of your documents (Aadhaar, PAN, bank proof and educational / experience certificates) and satisfactory reference checks.`,
      'You will be on probation for a period of six months from your date of joining. Detailed terms and conditions will be set out in your appointment letter.',
      ...(d.details ? [d.details] : []), 'Please sign and return a copy of this letter as a token of your acceptance.'] };
    case 'Appointment': return { subject: 'Letter of Appointment', paras: [
      `With reference to your application and subsequent discussions, we are pleased to appoint you as ${desig} with ${company} with effect from ${fmtDate(d.effective_date)}${ctc}.`,
      'You will be on probation for six months, which may be extended at the discretion of the management. On satisfactory completion you will be confirmed in writing.',
      'Your working hours, leave entitlement, statutory deductions (PF, ESI, Professional Tax and TDS as applicable) and code of conduct will be governed by the company policies in force from time to time.',
      'During your employment you will not disclose any confidential information of the company. Either party may terminate this appointment by giving the notice period specified in the company policy.',
      ...(d.details ? [d.details] : [])] };
    case 'Promotion': return { subject: 'Letter of Promotion', paras: [
      `In recognition of your performance and contribution, we are delighted to inform you that you have been promoted to the position of ${desig} with effect from ${fmtDate(d.effective_date)}.`,
      ...(d.monthly_ctc ? [`Your revised monthly gross salary will be ${inr(d.monthly_ctc)}.`] : []),
      'All other terms and conditions of your employment remain unchanged.', ...(d.details ? [d.details] : []), 'We congratulate you and look forward to your continued contribution.'] };
    case 'Warning': return { subject: 'Warning Letter', paras: [
      `This letter is issued to formally bring to your notice the following concern: ${d.details || 'conduct / performance not meeting company standards'}.`,
      'Such conduct is a violation of the company\'s rules and regulations. You are hereby advised to take corrective action immediately.',
      'Please treat this as a formal warning. Any recurrence may lead to disciplinary action in accordance with company policy.'] };
    case 'Experience': return { subject: 'Experience Certificate', paras: [
      `This is to certify that ${name} (Employee ID ${rec.employee_code}) was employed with ${company} as ${desig}${d.effective_date ? ` from ${fmtDate(d.effective_date)}` : ''}${d.last_working_day ? ` to ${fmtDate(d.last_working_day)}` : ''}.`,
      'During the tenure, we found the employee to be sincere, hardworking and of good conduct.', ...(d.details ? [d.details] : []), 'We wish them all the best in their future endeavours.'] };
    default: return { subject: 'Relieving Letter', paras: [
      `This has reference to your resignation from the position of ${desig}. We confirm that your resignation has been accepted and you are relieved from the services of ${company} at the close of working hours on ${fmtDate(d.last_working_day)}.`,
      'We confirm that you have handed over all company property and that your dues will be settled as per the Full & Final settlement statement.', ...(d.details ? [d.details] : []), 'We thank you for your contribution and wish you success in your future career.'] };
  }
}

export function LetterDoc({ rec }: { rec: Rec }) {
  const { company } = useApp();
  const co = company.legal_name || company.name || 'ZKC INDIA';
  const { subject, paras } = body(rec, co);
  const cert = rec.data.letter_type === 'Experience';
  return (
    <div className="mx-auto flex min-h-[250mm] w-full max-w-[190mm] flex-col bg-white p-10 font-serif text-[13px] leading-relaxed text-black">
      <div className="border-b-2 border-emerald-700 pb-3 font-sans"><p className="text-2xl font-extrabold tracking-tight text-emerald-800">{company.name || 'ZKC INDIA'}</p><p className="text-[11px] text-slate-600">{co} · {company.address}</p><p className="text-[11px] text-slate-600">{[company.phone, company.email, company.website].filter(Boolean).join(' · ')}</p></div>
      <div className="mt-6 flex justify-between"><p>Ref: <b>{rec.data.ref_no}</b></p><p>Date: <b>{fmtDate(rec.data.issue_date)}</b></p></div>
      {!cert && <div className="mt-5"><p>To,</p><p className="font-bold">{rec.employee_name}</p><p>Employee ID: {rec.employee_code}</p></div>}
      <p className="mt-6 text-center text-[15px] font-bold tracking-wide uppercase underline">{cert ? 'To whomsoever it may concern' : subject}</p>
      {cert && <p className="mt-2 text-center font-bold">{subject}</p>}
      {!cert && <p className="mt-5">Dear {rec.employee_name?.split(' ')[0]},</p>}
      {paras.map((p, i) => <p key={i} className="mt-3 whitespace-pre-wrap text-justify">{p}</p>)}
      <div className="mt-auto pt-14"><p>For <b>{co}</b></p><div className="mt-12 w-48 border-b border-slate-600" /><p className="mt-1 font-bold">{company.signatory_name || 'Authorised Signatory'}</p><p>{company.signatory_title}</p></div>
      {['Offer', 'Appointment'].includes(rec.data.letter_type) && <p className="mt-8 border-t border-slate-300 pt-3 text-[12px]">I accept the above terms. &nbsp; Signature: ____________________ &nbsp; Date: ______________</p>}
    </div>
  );
}

export default function Letters() {
  const [open, setOpen] = useState<Rec | null>(null);
  return (
    <>
      <PageHeader title="HR Letters Generator" icon={FileText} subtitle="Generate printable Offer, Appointment, Promotion, Warning, Experience and Relieving letters. Every issued letter is numbered and logged." />
      <ResourceView collection="hr-letters" createLabel="Generate Letter"
        extraDetail={(rec) => <Button icon={Eye} variant="soft" onClick={() => setOpen(rec)}>Open printable letter</Button>} />
      <Modal open={!!open} onClose={() => setOpen(null)} size="xl" title={open ? `${open.data.letter_type} letter · ${open.data.ref_no}` : ''} footer={<><Button variant="secondary" onClick={() => setOpen(null)}>Close</Button><PrintButton /></>}>
        {open && <Printable active><LetterDoc rec={open} /></Printable>}
      </Modal>
    </>
  );
}
