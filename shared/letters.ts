// HR letter templates and tokens, shared by the server (PDF, issue) and the browser (editor, live preview).
// Templates hold no company data: everything company- or employee-specific comes from tokens filled at render time.

export const LETTER_TOKENS: { key: string; label: string; sensitive?: boolean }[] = [
  { key: 'COMPANY_NAME', label: 'Company name' }, { key: 'EMPLOYEE_NAME', label: 'Employee name' }, { key: 'EMPLOYEE_CODE', label: 'Employee code' },
  { key: 'DESIGNATION', label: 'Designation' }, { key: 'DEPARTMENT', label: 'Department' }, { key: 'BRANCH_NAME', label: 'Branch' },
  { key: 'JOINING_DATE', label: 'Joining date' }, { key: 'REPORTING_MANAGER', label: 'Reporting manager' }, { key: 'SALARY', label: 'Monthly salary', sensitive: true },
  { key: 'ISSUE_DATE', label: 'Issue date' }, { key: 'EFFECTIVE_DATE', label: 'Effective date' }, { key: 'LAST_WORKING_DAY', label: 'Last working day' },
  { key: 'DETAILS', label: 'Additional details' }, { key: 'REF_NO', label: 'Reference no.' },
];
export const TOKEN_KEYS = LETTER_TOKENS.map((t) => t.key);

export const LETTER_TYPES = ['Offer', 'Appointment', 'Promotion', 'Warning', 'Experience', 'Relieving', 'General'] as const;
export const TYPE_CODE: Record<string, string> = { Offer: 'OFR', Appointment: 'APT', Promotion: 'PRM', Warning: 'WRN', Experience: 'EXP', Relieving: 'REL', General: 'GEN' };

export interface LetterTemplate {
  key: string; name: string; letter_type: string; subject: string; body: string; active: boolean;
  builtin?: boolean; version?: number; updated_at?: string; updated_by?: string;
}

export const DEFAULT_TEMPLATES: LetterTemplate[] = [
  { key: 'offer', name: 'Offer Letter', letter_type: 'Offer', subject: 'Offer of Employment', active: true, builtin: true, body:
`Dear {{EMPLOYEE_NAME}},

We are pleased to offer you the position of {{DESIGNATION}} in the {{DEPARTMENT}} department of {{COMPANY_NAME}} at our {{BRANCH_NAME}} branch, on a monthly gross salary of {{SALARY}}.

Your proposed date of joining is {{JOINING_DATE}}. This offer is subject to verification of your documents (Aadhaar, PAN, bank proof and educational / experience certificates) and satisfactory reference checks.

You will be on probation for six months from your date of joining and will report to {{REPORTING_MANAGER}}. Detailed terms will be set out in your appointment letter.

{{DETAILS}}

Please sign and return a copy of this letter as a token of your acceptance.` },
  { key: 'appointment', name: 'Appointment Letter', letter_type: 'Appointment', subject: 'Letter of Appointment', active: true, builtin: true, body:
`Dear {{EMPLOYEE_NAME}},

With reference to your application and subsequent discussions, we are pleased to appoint you as {{DESIGNATION}} in the {{DEPARTMENT}} department of {{COMPANY_NAME}}, {{BRANCH_NAME}}, with effect from {{JOINING_DATE}}, on a monthly gross salary of {{SALARY}}. You will report to {{REPORTING_MANAGER}}.

You will be on probation for six months, which may be extended at the discretion of the management. On satisfactory completion you will be confirmed in writing.

Your working hours, leave entitlement, statutory deductions (PF, ESI, Professional Tax and TDS as applicable) and code of conduct are governed by the company policies in force from time to time.

During your employment you will not disclose any confidential information of the company. Either party may end this appointment by giving the notice period in the company policy.

{{DETAILS}}` },
  { key: 'promotion', name: 'Promotion Letter', letter_type: 'Promotion', subject: 'Letter of Promotion', active: true, builtin: true, body:
`Dear {{EMPLOYEE_NAME}},

In recognition of your performance and contribution, we are delighted to inform you that you have been promoted to the position of {{DESIGNATION}} with effect from {{EFFECTIVE_DATE}}.

Your revised monthly gross salary will be {{SALARY}}. All other terms and conditions of your employment remain unchanged.

{{DETAILS}}

We congratulate you and look forward to your continued contribution.` },
  { key: 'warning', name: 'Warning Letter', letter_type: 'Warning', subject: 'Warning Letter', active: true, builtin: true, body:
`Dear {{EMPLOYEE_NAME}},

This letter formally brings to your notice the following concern: {{DETAILS}}

Such conduct is a violation of the company's rules and regulations. You are advised to take corrective action immediately.

Please treat this as a formal warning. Any recurrence may lead to disciplinary action in accordance with company policy.` },
  { key: 'experience', name: 'Experience Certificate', letter_type: 'Experience', subject: 'Experience Certificate', active: true, builtin: true, body:
`TO WHOMSOEVER IT MAY CONCERN

This is to certify that {{EMPLOYEE_NAME}} (Employee ID {{EMPLOYEE_CODE}}) was employed with {{COMPANY_NAME}} as {{DESIGNATION}} in the {{DEPARTMENT}} department from {{JOINING_DATE}} to {{LAST_WORKING_DAY}}.

During the tenure, we found the employee to be sincere, hardworking and of good conduct.

{{DETAILS}}

We wish them all the best in their future endeavours.` },
  { key: 'relieving', name: 'Relieving Letter', letter_type: 'Relieving', subject: 'Relieving Letter', active: true, builtin: true, body:
`Dear {{EMPLOYEE_NAME}},

This has reference to your resignation from the position of {{DESIGNATION}}. We confirm that your resignation has been accepted and you are relieved from the services of {{COMPANY_NAME}} at the close of working hours on {{LAST_WORKING_DAY}}.

We confirm that you have handed over all company property and that your dues will be settled as per the Full & Final settlement statement.

{{DETAILS}}

We thank you for your contribution and wish you success in your future career.` },
];

/** replace {{TOKEN}} with its value; unknown or empty tokens are left visible as [TOKEN] so nothing is silently invented */
export function renderTokens(text: string, values: Record<string, string | null | undefined>): string {
  return String(text ?? '').replace(/\{\{\s*([A-Z_]+)\s*\}\}/g, (_m, k: string) => {
    const v = values[k];
    if (k === 'DETAILS') return v ?? '';
    return v === null || v === undefined || v === '' ? `[${k}]` : String(v);
  }).replace(/\n{3,}/g, '\n\n').trim();
}
export const unknownTokens = (text: string): string[] => [...new Set([...String(text ?? '').matchAll(/\{\{\s*([A-Za-z_]+)\s*\}\}/g)].map((m) => m[1]))].filter((k) => !TOKEN_KEYS.includes(k));
export const missingTokens = (text: string): string[] => [...new Set([...String(text ?? '').matchAll(/\[([A-Z_]+)\]/g)].map((m) => m[1]))].filter((k) => TOKEN_KEYS.includes(k));
