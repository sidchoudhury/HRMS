// Single source of truth for generic HRMS resources.
// Used by the server (validation, RBAC, state machine) and the client (forms, tables).
import { MOVEMENT_CATEGORIES } from './frontDesk.ts';

export type Role = 'super_admin' | 'hr' | 'manager' | 'finance' | 'employee';
export type Action = 'view' | 'create' | 'edit' | 'delete' | 'approve' | 'export';

export const ROLES: Role[] = ['super_admin', 'hr', 'manager', 'finance', 'employee'];
export const ACTIONS: Action[] = ['view', 'create', 'edit', 'delete', 'approve', 'export'];
export const ROLE_LABEL: Record<Role, string> = {
  super_admin: 'Super Administrator (Technical)',
  hr: 'HR Manager',
  manager: 'Manager',
  finance: 'Finance Manager',
  employee: 'Employee',
};
export const ROLE_HOME: Record<Role, string> = {
  super_admin: '/executive-dashboard',
  hr: '/hr-dashboard',
  manager: '/manager-dashboard',
  finance: '/finance-dashboard',
  employee: '/employee-dashboard',
};

export type FieldType =
  | 'text' | 'textarea' | 'number' | 'date' | 'time' | 'month' | 'select'
  | 'checkbox' | 'employee' | 'ref' | 'image' | 'email';

export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  options?: string[];
  ref?: string;        // collection name for type 'ref'
  refLabel?: string;   // data key used as the label of a ref
  table?: boolean;     // show as a table column
  computed?: boolean;  // set by the server only
  min?: number;
  max?: number;
  hint?: string;
}

export interface TransitionDef {
  key: string;
  label: string;
  from: string[];
  to: string;
  /** owner = the employee the record belongs to; approver = needs `approve`; editor = needs `edit` */
  by: ('owner' | 'approver' | 'editor')[];
  /** restrict approver/editor to these roles */
  roles?: Role[];
  /** approver must not be the subject or the creator of the record */
  noSelf?: boolean;
  fields?: FieldDef[];
  tone?: 'good' | 'bad' | 'neutral';
  /** payload employee_id becomes the record owner / clears it */
  assign?: boolean;
  unassign?: boolean;
}

export interface CollectionDef {
  name: string;
  label: string;
  singular: string;
  module: string;
  /** owned: record belongs to an employee (employee role sees only its own) */
  owner?: 'required' | 'optional';
  ownerLabel?: string;
  /** an employee may pick someone else as the subject (e.g. 360 feedback) */
  anyOwner?: boolean;
  /** company-scope records may be pinned to one branch */
  branchField?: boolean;
  fields: FieldDef[];
  initial?: string;
  statuses?: string[];
  transitions?: TransitionDef[];
  /** roles allowed to create / edit / delete (in addition to the RBAC matrix) */
  manageRoles?: Role[];
  /** created only by dedicated workflow endpoints */
  noCreate?: boolean;
  /** owner may edit / delete while in these statuses */
  ownerEditableIn?: string[];
  comments?: boolean;
  /** company-wide records that every role in manageRoles may edit / delete (not only their creator's branch) */
  sharedManage?: boolean;
}

type O = Partial<FieldDef>;
const t = (key: string, label: string, o: O = {}): FieldDef => ({ key, label, type: 'text', ...o });
const ta = (key: string, label: string, o: O = {}): FieldDef => ({ key, label, type: 'textarea', ...o });
const n = (key: string, label: string, o: O = {}): FieldDef => ({ key, label, type: 'number', min: 0, ...o });
const d = (key: string, label: string, o: O = {}): FieldDef => ({ key, label, type: 'date', ...o });
const tm = (key: string, label: string, o: O = {}): FieldDef => ({ key, label, type: 'time', ...o });
const s = (key: string, label: string, options: string[], o: O = {}): FieldDef => ({ key, label, type: 'select', options, ...o });
const r = (key: string, label: string, ref: string, refLabel: string, o: O = {}): FieldDef => ({ key, label, type: 'ref', ref, refLabel, ...o });
const c = (key: string, label: string, o: O = {}): FieldDef => ({ key, label, type: 'checkbox', ...o });
const img = (key: string, label: string, o: O = {}): FieldDef => ({ key, label, type: 'image', ...o });

const MGMT: Role[] = ['super_admin', 'hr', 'manager'];
const HRA: Role[] = ['super_admin', 'hr'];
const FIN: Role[] = ['super_admin', 'finance'];
const remarks = ta('decision_remarks', 'Remarks');
const payFields: FieldDef[] = [
  s('payment_mode', 'Payment mode', ['Manual UTR', 'NEFT', 'RTGS', 'Cash Receipt'], { required: true }),
  t('payment_ref', 'UTR / reference / receipt no.', { required: true }),
  d('payment_date', 'Payment date', { required: true }),
];
const approval = (o: Partial<TransitionDef> = {}): TransitionDef[] => [
  { key: 'approve', label: 'Approve', from: ['pending'], to: 'approved', by: ['approver'], noSelf: true, fields: [remarks], tone: 'good', ...o },
  { key: 'reject', label: 'Reject', from: ['pending'], to: 'rejected', by: ['approver'], noSelf: true, fields: [{ ...remarks, required: true }], tone: 'bad', ...o },
];

export const COLLECTIONS: CollectionDef[] = [
  // ───────── People & Talent ─────────
  {
    name: 'job-openings', label: 'Job Openings', singular: 'Job Opening', module: 'recruitment', branchField: true, manageRoles: MGMT,
    fields: [t('title', 'Job title', { required: true, table: true }), t('department', 'Department', { table: true }),
      n('openings', 'Openings', { table: true, min: 1 }), t('experience', 'Experience required'),
      s('employment_type', 'Employment type', ['Full-time', 'Part-time', 'Contract', 'Internship'], { table: true }), ta('skills', 'Required skills (comma separated)'), ta('description', 'Job description')],
    initial: 'open',
    transitions: [
      { key: 'hold', label: 'Put on hold', from: ['open'], to: 'on_hold', by: ['editor'] },
      { key: 'reopen', label: 'Re-open', from: ['on_hold', 'closed'], to: 'open', by: ['editor'] },
      { key: 'close', label: 'Close', from: ['open', 'on_hold'], to: 'closed', by: ['editor'], tone: 'bad' },
    ],
  },
  {
    name: 'candidates', label: 'Candidates (ATS)', singular: 'Candidate', module: 'recruitment', branchField: true, manageRoles: MGMT,
    fields: [t('name', 'Candidate name', { required: true, table: true }), r('job_id', 'Applied for', 'job-openings', 'title', { required: true, table: true }),
      { key: 'email', label: 'Email', type: 'email' }, t('phone', 'Phone', { table: true }),
      s('source', 'Source', ['Referral', 'Job Portal', 'Walk-in', 'Consultant', 'Campus', 'Website']), n('experience_years', 'Experience (years)'),
      n('expected_ctc', 'Expected monthly CTC (₹)'), d('interview_date', 'Interview date', { table: true }),
      t('current_designation', 'Current / last designation'), t('previous_companies', 'Previous companies'), t('qualifications', 'Qualifications'),
      ta('skills', 'Skills (comma separated)'), ta('education', 'Education'), ta('work_experience', 'Work experience'), ta('notes', 'Notes')],
    initial: 'applied',
    // pipeline: applied → screening → technical round → HR interview → offered → hired ('interview' is the earlier single interview stage)
    statuses: ['applied', 'screening', 'technical', 'interview', 'hr_interview', 'offered', 'hired', 'rejected'],
    transitions: [
      { key: 'screen', label: 'Move to screening', from: ['applied'], to: 'screening', by: ['editor'] },
      { key: 'technical', label: 'Technical round', from: ['screening'], to: 'technical', by: ['editor'] },
      { key: 'interview', label: 'Schedule interview', from: ['screening'], to: 'interview', by: ['editor'], fields: [d('interview_date', 'Interview date', { required: true })] },
      { key: 'hr_interview', label: 'HR interview', from: ['technical', 'interview'], to: 'hr_interview', by: ['editor'] },
      { key: 'offer', label: 'Make offer', from: ['interview', 'technical', 'hr_interview'], to: 'offered', by: ['editor'], roles: HRA, tone: 'good' },
      { key: 'hire', label: 'Mark hired', from: ['offered'], to: 'hired', by: ['editor'], roles: HRA, tone: 'good' },
      { key: 'reject', label: 'Reject', from: ['applied', 'screening', 'interview', 'technical', 'hr_interview', 'offered'], to: 'rejected', by: ['editor'], fields: [remarks], tone: 'bad' },
    ],
  },
  {
    name: 'perf-cycles', label: 'Cycles', singular: 'Performance Cycle', module: 'performance', manageRoles: HRA,
    fields: [t('name', 'Cycle name', { required: true, table: true }), s('type', 'Type', ['Quarterly', 'Half-yearly', 'Annual'], { required: true, table: true }),
      d('start_date', 'Start date', { required: true, table: true }), d('end_date', 'End date', { required: true, table: true })],
    initial: 'draft',
    transitions: [
      { key: 'activate', label: 'Activate', from: ['draft'], to: 'active', by: ['editor'], tone: 'good' },
      { key: 'close', label: 'Close cycle', from: ['active'], to: 'closed', by: ['editor'] },
    ],
  },
  {
    name: 'kpi-templates', label: 'KPI Templates', singular: 'KPI Template', module: 'performance', manageRoles: HRA,
    fields: [t('name', 'Template name', { required: true, table: true }), t('department', 'Department', { table: true }),
      t('designation', 'Applicable designation', { table: true }), ta('kpis', 'KPIs (one per line: KPI — weightage %)', { required: true })],
  },
  {
    name: 'goals', label: 'Goals & OKRs', singular: 'Goal', module: 'performance', owner: 'required', ownerEditableIn: ['active'],
    fields: [t('title', 'Objective', { required: true, table: true }), r('cycle_id', 'Cycle', 'perf-cycles', 'name', { table: true }),
      ta('key_results', 'Key results'), t('target', 'Target / metric'), n('progress', 'Progress %', { table: true, max: 100 }), d('due_date', 'Due date', { table: true })],
    initial: 'active',
    transitions: [
      { key: 'achieve', label: 'Mark achieved', from: ['active'], to: 'achieved', by: ['approver'], noSelf: true, tone: 'good' },
      { key: 'miss', label: 'Mark missed', from: ['active'], to: 'missed', by: ['approver'], noSelf: true, tone: 'bad' },
      { key: 'reopen', label: 'Re-open', from: ['achieved', 'missed'], to: 'active', by: ['approver'], noSelf: true },
    ],
  },
  {
    name: 'reviews', label: 'Quarterly Reviews', singular: 'Quarterly Review', module: 'performance', owner: 'required', ownerEditableIn: ['draft'],
    fields: [r('cycle_id', 'Cycle', 'perf-cycles', 'name', { table: true }), s('quarter', 'Quarter', ['Q1', 'Q2', 'Q3', 'Q4'], { required: true, table: true }),
      n('self_rating', 'Self rating (1–5)', { min: 1, max: 5, table: true }), ta('self_comments', 'Self assessment', { required: true }),
      n('manager_rating', 'Manager rating (1–5)', { computed: true, table: true }), ta('manager_comments', 'Manager comments', { computed: true })],
    initial: 'draft',
    transitions: [
      { key: 'submit', label: 'Submit for review', from: ['draft'], to: 'submitted', by: ['owner'] },
      { key: 'review', label: 'Complete review', from: ['submitted'], to: 'reviewed', by: ['approver'], noSelf: true, tone: 'good',
        fields: [n('manager_rating', 'Manager rating (1–5)', { min: 1, max: 5, required: true }), ta('manager_comments', 'Manager comments', { required: true })] },
      { key: 'acknowledge', label: 'Acknowledge', from: ['reviewed'], to: 'acknowledged', by: ['owner'], tone: 'good' },
    ],
  },
  {
    name: 'appraisals', label: 'Annual Appraisals', singular: 'Appraisal', module: 'performance', owner: 'required', manageRoles: MGMT,
    fields: [r('cycle_id', 'Cycle', 'perf-cycles', 'name', { table: true }), n('final_rating', 'Final rating (1–5)', { min: 1, max: 5, required: true, table: true }),
      n('increment_pct', 'Recommended increment %', { table: true, max: 100 }), ta('summary', 'Appraisal summary', { required: true })],
    initial: 'pending',
    transitions: approval({ roles: HRA }),
  },
  {
    name: 'feedback-360', label: '360° Feedback', singular: 'Feedback', module: 'performance', owner: 'required', ownerLabel: 'Feedback for', anyOwner: true,
    fields: [s('relationship', 'Your relationship', ['Peer', 'Reporting Manager', 'Direct Report', 'Cross-functional'], { required: true, table: true }),
      n('rating', 'Overall rating (1–5)', { min: 1, max: 5, required: true, table: true }), ta('strengths', 'Strengths', { required: true }), ta('improvements', 'Areas of improvement')],
  },
  {
    name: 'pips', label: 'PIPs', singular: 'Performance Improvement Plan', module: 'performance', owner: 'required', manageRoles: MGMT,
    fields: [ta('reason', 'Reason for PIP', { required: true }), d('start_date', 'Start date', { required: true, table: true }), d('end_date', 'End date', { required: true, table: true }),
      ta('objectives', 'Improvement objectives', { required: true }), t('review_frequency', 'Review frequency', { table: true })],
    initial: 'active',
    transitions: [
      { key: 'complete', label: 'Completed successfully', from: ['active', 'extended'], to: 'completed', by: ['approver'], noSelf: true, fields: [remarks], tone: 'good' },
      { key: 'extend', label: 'Extend', from: ['active'], to: 'extended', by: ['approver'], noSelf: true, fields: [d('end_date', 'New end date', { required: true }), remarks] },
      { key: 'fail', label: 'Not met', from: ['active', 'extended'], to: 'failed', by: ['approver'], noSelf: true, roles: HRA, fields: [{ ...remarks, required: true }], tone: 'bad' },
    ],
  },
  {
    name: 'promotions', label: 'Promotions', singular: 'Promotion', module: 'performance', owner: 'required', manageRoles: MGMT,
    fields: [t('current_designation', 'Current designation', { computed: true, table: true }), t('new_designation', 'New designation', { required: true, table: true }),
      d('effective_date', 'Effective date', { required: true, table: true }), n('increment_pct', 'Increment %', { max: 100 }), ta('justification', 'Justification', { required: true })],
    initial: 'pending',
    transitions: approval({ roles: HRA }),
  },
  {
    name: 'courses', label: 'LMS Courses', singular: 'Course', module: 'training', manageRoles: HRA,
    fields: [t('title', 'Course title', { required: true, table: true }), s('category', 'Category', ['Induction', 'Technical', 'Safety', 'Compliance', 'Soft Skills', 'Product'], { table: true }),
      s('mode', 'Mode', ['Classroom', 'Online', 'On-the-job'], { table: true }), n('duration_hours', 'Duration (hours)', { table: true }), c('mandatory', 'Mandatory'), ta('description', 'Description')],
    initial: 'active',
    transitions: [{ key: 'archive', label: 'Archive', from: ['active'], to: 'archived', by: ['editor'] }, { key: 'restore', label: 'Restore', from: ['archived'], to: 'active', by: ['editor'] }],
  },
  {
    name: 'training-sessions', label: 'Sessions', singular: 'Training Session', module: 'training', branchField: true, manageRoles: HRA,
    fields: [r('course_id', 'Course', 'courses', 'title', { required: true, table: true }), r('trainer_id', 'Trainer', 'trainers', 'name', { table: true }),
      d('date', 'Date', { required: true, table: true }), tm('time', 'Start time', { table: true }), t('venue', 'Venue / link', { table: true }), n('seats', 'Seats'), ta('attendees', 'Attendees')],
    initial: 'scheduled',
    transitions: [
      { key: 'complete', label: 'Mark completed', from: ['scheduled'], to: 'completed', by: ['editor'], tone: 'good' },
      { key: 'cancel', label: 'Cancel', from: ['scheduled'], to: 'cancelled', by: ['editor'], tone: 'bad' },
    ],
  },
  {
    name: 'trainers', label: 'Trainers', singular: 'Trainer', module: 'training', manageRoles: HRA,
    fields: [t('name', 'Trainer name', { required: true, table: true }), s('type', 'Type', ['Internal', 'External'], { table: true }), t('expertise', 'Expertise', { table: true }),
      { key: 'email', label: 'Email', type: 'email' }, t('phone', 'Phone', { table: true })],
  },
  {
    name: 'hr-letters', label: 'Issued Letters', singular: 'HR Letter', module: 'letters', owner: 'required', manageRoles: HRA,
    fields: [s('letter_type', 'Letter type', ['Offer', 'Appointment', 'Promotion', 'Warning', 'Experience', 'Relieving'], { required: true, table: true }),
      t('ref_no', 'Reference no.', { computed: true, table: true }), d('issue_date', 'Issue date', { required: true, table: true }),
      t('designation', 'Designation'), n('monthly_ctc', 'Monthly gross (₹)'), d('effective_date', 'Effective / joining date'), d('last_working_day', 'Last working day'), ta('details', 'Additional details / reason')],
  },
  {
    name: 'contractors', label: 'Contractor Roster', singular: 'Contract Worker', module: 'third_party', branchField: true, manageRoles: ['super_admin', 'hr', 'finance'],
    fields: [t('name', 'Worker name', { required: true, table: true }), t('vendor', 'Vendor / agency', { required: true, table: true }), t('trade', 'Trade / role', { table: true }),
      t('phone', 'Phone'), d('start_date', 'Start date', { table: true }), d('end_date', 'End date'), n('daily_rate', 'Daily rate (₹)', { table: true }), t('id_proof', 'ID proof reference')],
    initial: 'active',
    transitions: [{ key: 'deactivate', label: 'Mark inactive', from: ['active'], to: 'inactive', by: ['editor'] }, { key: 'activate', label: 'Re-activate', from: ['inactive'], to: 'active', by: ['editor'] }],
  },
  {
    name: 'vendor-payments', label: 'Vendor Payments', singular: 'Vendor Payment', module: 'third_party', branchField: true, manageRoles: ['super_admin', 'hr', 'finance'],
    fields: [t('vendor', 'Vendor / agency', { required: true, table: true }), t('invoice_no', 'Invoice no.', { required: true, table: true }), { key: 'period', label: 'Billing month', type: 'month', table: true },
      n('amount', 'Amount (₹)', { required: true, table: true }), ta('description', 'Description')],
    initial: 'pending',
    transitions: [...approval({ roles: FIN }),
      { key: 'pay', label: 'Record payment', from: ['approved'], to: 'paid', by: ['editor'], roles: FIN, fields: payFields, tone: 'good' }],
  },

  // ───────── Time & Attendance ─────────
  {
    name: 'attendance-corrections', label: 'Correction Requests', singular: 'Attendance Correction', module: 'attendance', owner: 'required', ownerEditableIn: ['pending'],
    fields: [d('date', 'Attendance date', { required: true, table: true }), tm('punch_in', 'Correct punch-in', { required: true, table: true }),
      tm('punch_out', 'Correct punch-out', { table: true }), ta('reason', 'Reason', { required: true })],
    initial: 'pending', transitions: approval(),
  },
  {
    name: 'leave-requests', label: 'Leave Requests', singular: 'Leave Request', module: 'leave', owner: 'required',
    fields: [s('leave_type', 'Leave type', ['CL', 'SL', 'EL', 'LOP'], { required: true, table: true }), d('from_date', 'From', { required: true, table: true }), d('to_date', 'To', { required: true, table: true }),
      c('half_day', 'Half day (single date only)'), n('days', 'Days', { computed: true, table: true }), ta('reason', 'Reason', { required: true })],
    initial: 'pending',
    transitions: [...approval(),
      { key: 'revoke', label: 'Revoke approval', from: ['approved'], to: 'rejected', by: ['approver'], noSelf: true, fields: [{ ...remarks, required: true }], tone: 'bad' },
      { key: 'cancel', label: 'Cancel request', from: ['pending', 'approved'], to: 'cancelled', by: ['owner'], tone: 'bad' }],
  },
  {
    name: 'departments', label: 'Department Master', singular: 'Department', module: 'masters', manageRoles: HRA,
    fields: [t('name', 'Department name', { required: true, table: true }), t('code', 'Short code', { table: true }), ta('description', 'Description', { table: true })],
  },
  {
    name: 'designations', label: 'Designation Master', singular: 'Designation', module: 'masters', manageRoles: HRA,
    fields: [t('name', 'Designation', { required: true, table: true }), t('department', 'Department (optional)', { table: true }),
      s('level', 'Level', ['Leadership', 'Senior Management', 'Middle Management', 'Executive', 'Associate', 'Trainee'], { table: true })],
  },
  {
    name: 'shifts', label: 'Shift Master', singular: 'Shift', module: 'shifts_holidays', manageRoles: HRA,
    fields: [t('name', 'Shift name', { required: true, table: true }), tm('start_time', 'Start time', { required: true, table: true }), tm('end_time', 'End time', { required: true, table: true }),
      n('grace_minutes', 'Grace period (minutes)', { table: true, max: 120 }), s('weekly_off', 'Weekly off', ['Sunday', 'Saturday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'], { table: true }), c('is_default', 'Default shift')],
  },
  {
    name: 'holidays', label: 'Holidays', singular: 'Holiday', module: 'shifts_holidays', branchField: true, manageRoles: HRA,
    fields: [t('name', 'Holiday', { required: true, table: true }), d('date', 'Date', { required: true, table: true }), s('type', 'Type', ['National', 'Festival', 'Regional', 'Company'], { table: true })],
  },
  {
    name: 'gate-passes', label: 'Gate Passes', singular: 'Gate Pass', module: 'gate_pass', owner: 'required', ownerEditableIn: ['pending'],
    fields: [s('visit_type', 'Visit type', ['Customer Visit', 'Branch Visit', 'Tool Movement'], { required: true, table: true }), t('destination', 'Customer / branch name', { required: true, table: true }),
      t('address', 'Destination address'), n('dest_lat', 'Destination latitude', { min: -90, max: 90 }), n('dest_lng', 'Destination longitude', { min: -180, max: 180 }),
      d('date', 'Date', { required: true, table: true }), tm('expected_out', 'Expected out', { required: true, table: true }), tm('expected_return', 'Expected return', { required: true, table: true }),
      ta('purpose', 'Purpose of visit', { required: true }),
      // optional Front Desk movement category (older passes without it fall back to the visit type)
      s('movement_category', 'Movement category', MOVEMENT_CATEGORIES), t('out_at', 'Actual out', { computed: true }), t('returned_at', 'Actual return', { computed: true }), t('verified_by', 'Return verified by', { computed: true }),
      // tool movement passes are raised from the Electrical Tools Lab, which fills these from the custodian's active custody
      t('tools_summary', 'Tools carried', { computed: true })],
    initial: 'pending',
    transitions: [...approval({ roles: ['manager', 'super_admin'] }),
      { key: 'depart', label: 'Mark departure', from: ['approved'], to: 'out', by: ['owner'] },
      { key: 'return', label: 'Mark returned', from: ['out'], to: 'returned', by: ['owner'] },
      { key: 'verify', label: 'Verify return', from: ['returned'], to: 'verified', by: ['approver'], roles: ['manager', 'super_admin'], noSelf: true, fields: [remarks], tone: 'good' },
      { key: 'cancel', label: 'Cancel', from: ['pending', 'approved'], to: 'cancelled', by: ['owner'], tone: 'bad' }],
  },
  {
    name: 'policy-rules', label: 'Policy Rules', singular: 'Policy Rule', module: 'rules', manageRoles: HRA,
    fields: [t('title', 'Rule title', { required: true, table: true }), s('category', 'Category', ['Attendance', 'Leave', 'Conduct', 'Dress Code', 'Safety', 'IT & Security', 'General'], { required: true, table: true }),
      d('effective_date', 'Effective from', { table: true }), ta('description', 'Rule description', { required: true })],
    initial: 'active',
    transitions: [{ key: 'archive', label: 'Archive', from: ['active'], to: 'archived', by: ['editor'] }, { key: 'restore', label: 'Restore', from: ['archived'], to: 'active', by: ['editor'] }],
  },

  // ───────── Field Operations ─────────
  {
    name: 'activity-logs', label: 'Work Activity Logs', singular: 'Activity Log', module: 'activity', owner: 'required', ownerEditableIn: ['logged'],
    fields: [d('date', 'Date', { required: true, table: true }), s('category', 'Category', ['Client Work', 'Field Work', 'Meeting', 'Documentation', 'Training', 'Support', 'Other'], { required: true, table: true }),
      t('project', 'Project / client', { table: true }), n('duration_minutes', 'Duration (minutes)', { required: true, table: true, min: 1, max: 1440 }), ta('description', 'Work done', { required: true })],
    initial: 'logged',
    transitions: [{ key: 'review', label: 'Mark reviewed', from: ['logged'], to: 'reviewed', by: ['editor'], roles: MGMT, tone: 'good' }],
  },
  {
    name: 'privacy-configs', label: 'Privacy Configuration', singular: 'Privacy Setting', module: 'activity', manageRoles: HRA,
    fields: [t('setting', 'Setting', { required: true, table: true }), s('value', 'Value', ['Enabled', 'Disabled'], { required: true, table: true }), ta('description', 'What this controls', { table: true })],
  },
  {
    name: 'site-visits', label: 'Site Visits', singular: 'Site Visit', module: 'site_visits', owner: 'required', ownerEditableIn: ['planned'],
    fields: [t('client_name', 'Client / site', { required: true, table: true }), t('contact_person', 'Contact person', { table: true }), t('address', 'Address'),
      d('visit_date', 'Visit date', { required: true, table: true }), ta('purpose', 'Purpose', { required: true }),
      n('lat', 'Check-in latitude', { min: -90, max: 90 }), n('lng', 'Check-in longitude', { min: -180, max: 180 }), ta('outcome', 'Outcome / notes'), d('next_followup', 'Next follow-up')],
    initial: 'planned',
    transitions: [
      { key: 'complete', label: 'Mark completed', from: ['planned'], to: 'completed', by: ['owner', 'editor'], fields: [ta('outcome', 'Outcome / notes', { required: true })], tone: 'good' },
      { key: 'cancel', label: 'Cancel', from: ['planned'], to: 'cancelled', by: ['owner', 'editor'], tone: 'bad' }],
  },
  {
    name: 'business-cards', label: 'Business Cards', singular: 'Business Card', module: 'site_visits', owner: 'required', ownerEditableIn: ['captured'], initial: 'captured',
    fields: [t('name', 'Name', { required: true, table: true }), t('company', 'Company', { table: true }), t('designation', 'Designation', { table: true }), t('phone', 'Phone', { table: true }),
      { key: 'email', label: 'Email', type: 'email' }, t('address', 'Address'), ta('notes', 'Notes'), img('image', 'Card image')],
  },
  {
    name: 'geofence-events', label: 'Geofence Events', singular: 'Geofence Event', module: 'gps', owner: 'required', noCreate: true,
    fields: [s('event', 'Event', ['ENTER', 'EXIT'], { table: true }), t('branch_name', 'Geofence (branch or site)', { table: true }), s('kind', 'Geofence type', ['branch', 'site'], { table: true }),
      t('at', 'Time', { table: true }), n('distance_m', 'Distance from geofence centre (m)', { table: true }), t('session_id', 'Tracking session')],
  },

  // ───────── Projects & Lab ─────────
  {
    name: 'projects', label: 'Projects', singular: 'Project', module: 'tasks', branchField: true, manageRoles: MGMT,
    fields: [t('name', 'Project name', { required: true, table: true }), t('client', 'Client', { table: true }), d('start_date', 'Start date', { table: true }), d('end_date', 'Target end date', { table: true }), ta('description', 'Description')],
    initial: 'active',
    transitions: [
      { key: 'hold', label: 'Put on hold', from: ['active'], to: 'on_hold', by: ['editor'] },
      { key: 'resume', label: 'Resume', from: ['on_hold'], to: 'active', by: ['editor'] },
      { key: 'complete', label: 'Complete', from: ['active', 'on_hold'], to: 'completed', by: ['editor'], tone: 'good' }],
  },
  {
    name: 'tasks', label: 'Tasks', singular: 'Task', module: 'tasks', owner: 'required', ownerLabel: 'Assignee', ownerEditableIn: ['todo', 'in_progress', 'review'],
    fields: [t('title', 'Task', { required: true, table: true }), r('project_id', 'Project', 'projects', 'name', { table: true }),
      s('priority', 'Priority', ['Low', 'Medium', 'High', 'Urgent'], { required: true, table: true }), d('due_date', 'Due date', { table: true }), ta('description', 'Description')],
    initial: 'todo', statuses: ['todo', 'in_progress', 'review', 'done'],
    transitions: [
      { key: 'todo', label: 'To do', from: ['in_progress', 'review', 'done'], to: 'todo', by: ['owner', 'editor'] },
      { key: 'in_progress', label: 'In progress', from: ['todo', 'review', 'done'], to: 'in_progress', by: ['owner', 'editor'] },
      { key: 'review', label: 'In review', from: ['todo', 'in_progress', 'done'], to: 'review', by: ['owner', 'editor'] },
      { key: 'done', label: 'Done', from: ['todo', 'in_progress', 'review'], to: 'done', by: ['owner', 'editor'], tone: 'good' }],
  },
  {
    name: 'lab-tools', label: 'Tool Custody', singular: 'Lab Tool', module: 'tools_lab', owner: 'optional', ownerLabel: 'Custodian', branchField: true, manageRoles: ['super_admin', 'manager'],
    fields: [t('name', 'Instrument / tool', { required: true, table: true }), t('tool_id', 'Tool ID', { required: true, table: true }), t('make', 'Make / model', { table: true }),
      t('serial_no', 'Serial no.'), t('range', 'Range / accuracy'), t('location', 'Storage location', { table: true }), d('calibration_due', 'Calibration due', { table: true }),
      // Part 2 tool master fields (all optional, so records created earlier stay valid)
      t('category', 'Category', { table: true, hint: 'Managed in Electrical Tools Lab → Categories' }), t('brand', 'Brand'), t('model', 'Model'), ta('description', 'Description'),
      d('purchase_date', 'Purchase date'), n('purchase_value', 'Purchase value (₹)'), n('current_value', 'Current value (₹)'), t('supplier', 'Supplier'),
      s('condition', 'Current condition', ['New', 'Good', 'Fair', 'Needs calibration', 'Damaged']), c('calibration_required', 'Calibration required'),
      d('next_maintenance', 'Next maintenance due'), t('asset_id', 'Linked asset (Asset Inventory)', { computed: true })],
    initial: 'available',
    statuses: ['available', 'issued', 'under_calibration', 'under_maintenance', 'damaged', 'missing', 'retired'],
    transitions: [
      { key: 'issue', label: 'Issue to custodian', from: ['available'], to: 'issued', by: ['editor'], assign: true, fields: [remarks] },
      { key: 'return', label: 'Return to store', from: ['issued'], to: 'available', by: ['editor'], unassign: true, fields: [s('return_condition', 'Condition on return', ['Good', 'Needs calibration', 'Damaged'], { required: true })] },
      { key: 'calibrate', label: 'Send for calibration', from: ['available'], to: 'under_calibration', by: ['editor'] },
      { key: 'calibrated', label: 'Back from calibration', from: ['under_calibration'], to: 'available', by: ['editor'], fields: [d('calibration_due', 'Next calibration due', { required: true })], tone: 'good' },
      { key: 'retire', label: 'Retire', from: ['available'], to: 'retired', by: ['editor'], tone: 'bad' },
      { key: 'maintain', label: 'Send for maintenance / repair', from: ['available', 'damaged'], to: 'under_maintenance', by: ['editor'], fields: [remarks] },
      { key: 'repaired', label: 'Back in service', from: ['under_maintenance', 'damaged'], to: 'available', by: ['editor'], fields: [remarks], tone: 'good' },
      { key: 'found', label: 'Found / recovered', from: ['missing'], to: 'available', by: ['editor'], fields: [remarks], tone: 'good' }],
  },
  {
    name: 'lab-calibrations', label: 'Calibration Certificates', singular: 'Calibration Certificate', module: 'tools_lab', branchField: true, manageRoles: ['super_admin', 'manager'],
    fields: [r('tool_id', 'Tool', 'lab-tools', 'name', { required: true, table: true }), t('certificate_no', 'Certificate no.', { required: true, table: true }), t('agency', 'Calibration agency', { table: true }),
      t('nabl_cert_no', 'NABL accreditation no.', { table: true }), d('calibrated_on', 'Calibrated on', { required: true, table: true }), d('due_on', 'Next due', { required: true, table: true }),
      s('result', 'Result', ['Pass', 'Pass with adjustment', 'Fail'], { required: true, table: true }), ta('remarks', 'Remarks'),
      d('certificate_expiry', 'Certificate expiry'), t('certificate_file', 'Certificate file', { computed: true })],
  },
  {
    name: 'lab-maintenance', label: 'Maintenance Logs', singular: 'Maintenance Log', module: 'tools_lab', branchField: true, manageRoles: ['super_admin', 'manager'],
    fields: [r('tool_id', 'Tool', 'lab-tools', 'name', { required: true, table: true }), d('date', 'Date', { required: true, table: true }),
      s('type', 'Type', ['Preventive', 'Breakdown', 'Inspection', 'Repair'], { required: true, table: true }), t('performed_by', 'Performed by', { table: true }), n('cost', 'Cost (₹)', { table: true }), ta('description', 'Work done', { required: true }),
      s('repair_status', 'Repair status', ['Open', 'Closed'], { table: true }), s('condition_after', 'Condition after', ['Good', 'Fair', 'Needs calibration', 'Damaged']), d('next_due', 'Next maintenance due')],
  },
  {
    name: 'assets', label: 'Asset Inventory', singular: 'Asset', module: 'assets', owner: 'optional', ownerLabel: 'Assigned to', branchField: true, manageRoles: HRA,
    fields: [s('asset_type', 'Asset type', ['Laptop', 'Mobile Phone', 'SIM Card', 'ID Card', 'Access Card', 'Desktop', 'Other'], { required: true, table: true }), t('tag', 'Asset tag', { required: true, table: true }),
      t('model', 'Make / model', { table: true }), t('serial_no', 'Serial / IMEI / number', { table: true }), d('purchase_date', 'Purchase date'), n('value', 'Value (₹)'), s('condition', 'Condition', ['New', 'Good', 'Fair', 'Damaged'])],
    initial: 'available',
    transitions: [
      { key: 'assign', label: 'Assign to employee', from: ['available'], to: 'assigned', by: ['editor'], assign: true, fields: [remarks], tone: 'good' },
      { key: 'return', label: 'Record return', from: ['assigned'], to: 'available', by: ['editor'], unassign: true, fields: [s('condition', 'Condition on return', ['Good', 'Fair', 'Damaged'], { required: true }), remarks] },
      { key: 'retire', label: 'Retire asset', from: ['available'], to: 'retired', by: ['editor'], tone: 'bad' }],
  },

  // ───────── Payroll & Finance ─────────
  {
    name: 'allowances', label: 'Staff Allowances', singular: 'Allowance', module: 'expenses_loans', owner: 'required', manageRoles: ['super_admin', 'finance', 'hr'],
    fields: [s('allowance_type', 'Allowance type', ['Travel Allowance', 'Mobile Allowance', 'Fuel Allowance', 'Site Allowance', 'Performance Incentive', 'Festival Bonus', 'Other'], { required: true, table: true }),
      n('amount', 'Amount (₹)', { required: true, table: true, min: 1 }), { key: 'month', label: 'Payroll month', type: 'month', required: true, table: true, hint: 'Paid with this month’s payroll once approved' }, ta('remarks', 'Remarks')],
    initial: 'pending', transitions: approval({ roles: FIN }),
  },
  {
    name: 'expenses', label: 'Expense Claims', singular: 'Expense Claim', module: 'expenses_loans', owner: 'required', ownerEditableIn: ['pending'],
    fields: [s('category', 'Category', ['Travel', 'Food', 'Fuel', 'Client Entertainment', 'Office Supplies', 'Communication', 'Other'], { required: true, table: true }),
      n('amount', 'Amount (₹)', { required: true, table: true, min: 1 }), d('expense_date', 'Expense date', { required: true, table: true }), ta('description', 'Description', { required: true }), img('receipt', 'Receipt / bill')],
    initial: 'pending',
    transitions: [...approval(), { key: 'pay', label: 'Record reimbursement', from: ['approved'], to: 'paid', by: ['approver'], roles: FIN, noSelf: true, fields: payFields, tone: 'good' }],
  },
  {
    name: 'loans', label: 'Loans & Advances', singular: 'Loan / Advance', module: 'expenses_loans', owner: 'required', ownerEditableIn: ['pending'],
    fields: [s('loan_type', 'Type', ['Salary Advance', 'Personal Loan', 'Emergency Loan'], { required: true, table: true }), n('amount', 'Amount (₹)', { required: true, table: true, min: 1 }),
      n('tenure_months', 'Repayment tenure (months)', { required: true, table: true, min: 1, max: 36 }), n('emi', 'Monthly EMI (₹)', { computed: true, table: true }),
      n('outstanding', 'Outstanding (₹)', { computed: true, table: true }), ta('reason', 'Reason', { required: true })],
    initial: 'pending',
    transitions: [...approval({ roles: FIN }),
      { key: 'disburse', label: 'Record disbursement', from: ['approved'], to: 'disbursed', by: ['approver'], roles: FIN, noSelf: true, fields: payFields, tone: 'good' }],
  },
  {
    name: 'travel-claims', label: 'Tour Travel Claims', singular: 'Travel Claim', module: 'travel_claims', owner: 'required', ownerEditableIn: ['pending'],
    fields: [t('purpose', 'Tour purpose', { required: true, table: true }), t('from_city', 'From', { required: true, table: true }), t('to_city', 'To', { required: true, table: true }),
      d('start_date', 'Start date', { required: true, table: true }), d('end_date', 'End date', { required: true }), s('travel_mode', 'Travel mode', ['Train', 'Bus', 'Flight', 'Own Vehicle', 'Taxi']),
      n('fare', 'Fare (₹)'), n('lodging', 'Lodging (₹)'), n('daily_allowance', 'Daily allowance (₹)'), n('other', 'Other expenses (₹)'), n('total', 'Total claim (₹)', { computed: true, table: true }), img('receipt', 'Tickets / bills')],
    initial: 'pending',
    transitions: [...approval(), { key: 'pay', label: 'Record payment', from: ['approved'], to: 'paid', by: ['approver'], roles: FIN, noSelf: true, fields: payFields, tone: 'good' }],
  },
  {
    name: 'fnf-settlements', label: 'F&F Settlements', singular: 'F&F Settlement', module: 'fnf', owner: 'required', noCreate: true, manageRoles: ['super_admin', 'finance', 'hr'],
    fields: [d('last_working_day', 'Last working day', { table: true }), n('net_payable', 'Net payable (₹)', { table: true })],
    initial: 'pending',
    transitions: [...approval({ roles: ['super_admin'] }), { key: 'pay', label: 'Record settlement payment', from: ['approved'], to: 'paid', by: ['editor'], roles: FIN, fields: payFields, tone: 'good' }],
  },

  // ───────── Engagement ─────────
  {
    name: 'announcements', label: 'Circulars & Notices', singular: 'Announcement', module: 'announcements', branchField: true, manageRoles: MGMT,
    fields: [t('title', 'Title', { required: true, table: true }), s('category', 'Category', ['Circular', 'Notice', 'Policy Update', 'Event', 'Urgent'], { required: true, table: true }),
      d('publish_date', 'Publish date', { required: true, table: true }), c('pinned', 'Pin to top'), ta('body', 'Message', { required: true })],
  },
  {
    name: 'gallery', label: 'Gallery', singular: 'Gallery Photo', module: 'celebrations', manageRoles: HRA,
    fields: [t('title', 'Title', { required: true, table: true }), d('event_date', 'Event date', { table: true }), img('image', 'Photo', { required: true }), t('caption', 'Caption')],
  },
  {
    name: 'birthday-templates', label: 'Birthday Templates', singular: 'Birthday Template', module: 'birthday_templates', manageRoles: MGMT, sharedManage: true,
    fields: [t('name', 'Template name', { required: true, table: true }), s('style', 'Card style', ['Emerald', 'Sunrise', 'Royal', 'Classic'], { required: true, table: true }),
      ta('message', 'Birthday message', { required: true, table: true, hint: 'Use {name} for the employee\'s first name.' }), c('is_default', 'Active default template', { table: true })],
  },
  {
    name: 'meetings', label: 'Travel & Meetings', singular: 'Meeting / Trip', module: 'travel_meetings', branchField: true,
    fields: [t('title', 'Title', { required: true, table: true }), s('type', 'Type', ['Meeting', 'Business Travel', 'Client Meeting', 'Review', 'Town Hall'], { required: true, table: true }),
      d('date', 'Date', { required: true, table: true }), tm('time', 'Time', { table: true }), t('location', 'Location / link', { table: true }), ta('attendees', 'Attendees'), ta('agenda', 'Agenda / itinerary')],
    initial: 'scheduled',
    transitions: [
      { key: 'complete', label: 'Mark completed', from: ['scheduled'], to: 'completed', by: ['editor'], fields: [ta('minutes', 'Minutes / outcome')], tone: 'good' },
      { key: 'cancel', label: 'Cancel', from: ['scheduled'], to: 'cancelled', by: ['editor'], tone: 'bad' }],
  },

  // ───────── Support & Exit ─────────
  {
    name: 'tickets', label: 'Helpdesk & Grievance', singular: 'Ticket', module: 'helpdesk', owner: 'required', ownerLabel: 'Raised by', ownerEditableIn: ['open'], comments: true,
    fields: [t('subject', 'Subject', { required: true, table: true }), s('category', 'Category', ['IT Support', 'HR Query', 'Payroll', 'Admin & Facilities', 'Grievance'], { required: true, table: true }),
      s('priority', 'Priority', ['Low', 'Medium', 'High'], { required: true, table: true }), ta('description', 'Describe the issue', { required: true }), ta('resolution', 'Resolution', { computed: true })],
    initial: 'open',
    transitions: [
      { key: 'start', label: 'Start work', from: ['open'], to: 'in_progress', by: ['approver'] },
      { key: 'resolve', label: 'Resolve', from: ['open', 'in_progress'], to: 'resolved', by: ['approver'], fields: [ta('resolution', 'Resolution', { required: true })], tone: 'good' },
      { key: 'close', label: 'Confirm & close', from: ['resolved'], to: 'closed', by: ['owner', 'approver'], tone: 'good' },
      { key: 'reopen', label: 'Re-open', from: ['resolved', 'closed'], to: 'open', by: ['owner'], fields: [{ ...remarks, required: true }], tone: 'bad' }],
  },
  {
    name: 'resignations', label: 'Resignation & Exit', singular: 'Resignation', module: 'exit', owner: 'required',
    fields: [ta('reason', 'Reason for resignation', { required: true }), d('resignation_date', 'Resignation date', { computed: true, table: true }), d('requested_lwd', 'Requested last working day'),
      n('notice_days', 'Notice period (days)', { computed: true, table: true }), d('last_working_day', 'Last working day', { computed: true, table: true })],
    initial: 'submitted',
    transitions: [
      { key: 'accept', label: 'Accept resignation', from: ['submitted'], to: 'accepted', by: ['approver'], noSelf: true, fields: [d('last_working_day', 'Confirmed last working day', { required: true }), remarks], tone: 'good' },
      { key: 'reject', label: 'Reject', from: ['submitted'], to: 'rejected', by: ['approver'], noSelf: true, fields: [{ ...remarks, required: true }], tone: 'bad' },
      { key: 'withdraw', label: 'Withdraw', from: ['submitted', 'accepted'], to: 'withdrawn', by: ['owner'], tone: 'bad' },
      { key: 'complete', label: 'Complete exit', from: ['accepted'], to: 'completed', by: ['approver'], roles: HRA, noSelf: true, fields: [remarks], tone: 'good' }],
  },
];

export const COLLECTION_MAP: Record<string, CollectionDef> = Object.fromEntries(COLLECTIONS.map((x) => [x.name, x]));

// ───────── RBAC modules + default matrix ─────────
export interface ModuleDef { key: string; label: string; section: string }
export const MODULES: ModuleDef[] = [
  { key: 'dashboard', label: 'Dashboard', section: 'Workspace' },
  { key: 'employees', label: 'Employees Directory', section: 'People & Talent' },
  { key: 'employee_mapping', label: 'Employee Mapping', section: 'People & Talent' },
  { key: 'org_chart', label: 'Organization Chart', section: 'People & Talent' },
  { key: 'masters', label: 'Department & Designation Master', section: 'People & Talent' },
  { key: 'onboarding', label: 'Onboarding', section: 'People & Talent' },
  { key: 'provisioning', label: 'Provisioning / Probation', section: 'People & Talent' },
  { key: 'recruitment', label: 'Recruitment & ATS', section: 'People & Talent' },
  { key: 'performance', label: 'Performance & OKRs', section: 'People & Talent' },
  { key: 'training', label: 'Training & Development', section: 'People & Talent' },
  { key: 'letters', label: 'HR Letters Generator', section: 'People & Talent' },
  { key: 'dossier', label: '360° Employee Dossier', section: 'People & Talent' },
  { key: 'third_party', label: 'Third-Party Workforce', section: 'People & Talent' },
  { key: 'attendance', label: 'Attendance & Punches', section: 'Time & Attendance' },
  { key: 'leave', label: 'Leave Management', section: 'Time & Attendance' },
  { key: 'shifts_holidays', label: 'Shifts & Holidays', section: 'Time & Attendance' },
  { key: 'gate_pass', label: 'Staff Movement & Pass', section: 'Time & Attendance' },
  { key: 'rules', label: 'Rules & Regulations', section: 'Time & Attendance' },
  { key: 'front_desk', label: 'Front Desk Management', section: 'Front Desk' },
  { key: 'kiosk', label: 'Employee Attendance Kiosk', section: 'Front Desk' },
  { key: 'activity', label: 'Activity Monitoring', section: 'Field Operations' },
  { key: 'site_visits', label: 'Site Visits & Card OCR', section: 'Field Operations' },
  { key: 'gps', label: 'Live GPS Telemetry', section: 'Field Operations' },
  { key: 'tasks', label: 'Tasks & Projects', section: 'Projects & Lab' },
  { key: 'tools_lab', label: 'Electrical Tools Lab', section: 'Projects & Lab' },
  { key: 'assets', label: 'Asset Inventory', section: 'Projects & Lab' },
  { key: 'payroll', label: 'Payroll & Payments', section: 'Payroll & Finance' },
  { key: 'expenses_loans', label: 'Allowances, Expenses & Loans', section: 'Payroll & Finance' },
  { key: 'travel_claims', label: 'Tour Travel Claims', section: 'Payroll & Finance' },
  { key: 'fnf', label: 'Full & Final Settlement', section: 'Payroll & Finance' },
  { key: 'announcements', label: 'Circulars & Notices', section: 'Engagement' },
  { key: 'celebrations', label: 'Celebrations & Gallery', section: 'Engagement' },
  { key: 'birthday_templates', label: 'Birthday Templates', section: 'Engagement' },
  { key: 'travel_meetings', label: 'Travel & Meetings', section: 'Engagement' },
  { key: 'helpdesk', label: 'Helpdesk & Grievance', section: 'Support & Exit' },
  { key: 'exit', label: 'Resignation & Exit', section: 'Support & Exit' },
  { key: 'reports', label: 'Reports & Export Manager', section: 'Admin & Intelligence' },
  { key: 'copilot', label: 'INDO HR Copilot', section: 'Admin & Intelligence' },
  { key: 'permissions', label: 'Role Permissions', section: 'Admin & Intelligence' },
  { key: 'settings', label: 'System Settings', section: 'Admin & Intelligence' },
];

// v=view c=create e=edit d=delete a=approve x=export ; order: super_admin, hr, manager, finance, employee
const M: Record<string, [string, string, string, string, string]> = {
  dashboard: ['v', 'v', 'v', 'v', 'v'],
  employees: ['vcedax', 'vcedax', 'v', 'vx', ''],
  employee_mapping: ['ve', 've', 'v', '', ''],
  onboarding: ['vcea', 'vcea', 'v', '', 'vc'],
  provisioning: ['vea', 'vea', 'va', '', 'v'],
  recruitment: ['vceda', 'vceda', 'vce', '', ''],
  org_chart: ['v', 'v', 'v', 'v', 'v'],
  masters: ['vced', 'vced', 'v', 'v', ''],
  performance: ['vceda', 'vceda', 'vcea', 'vce', 'vce'],
  training: ['vced', 'vced', 'v', 'v', 'v'],
  letters: ['vcdx', 'vcdx', '', '', ''],
  dossier: ['vx', 'vx', 'v', 'v', 'v'],
  third_party: ['vceda', 'vce', 'v', 'vcea', ''],
  attendance: ['vceax', 'vceax', 'vcax', 'vcx', 'vc'],
  leave: ['vceax', 'vceax', 'vca', 'vc', 'vc'],
  shifts_holidays: ['vced', 'vced', 'v', 'v', 'v'],
  kiosk: ['vc', 'vc', 'vc', '', ''],
  // visitors, couriers, interviews, movement, materials; receptionists / security get it through the Front Desk opt-in (util.ts)
  front_desk: ['vcedax', 'vceax', 'va', '', ''],
  gate_pass: ['vca', 'vc', 'vca', 'vc', 'vc'],
  rules: ['vced', 'vced', 'v', 'v', 'v'],
  activity: ['vced', 'vced', 'vce', 'vc', 'vc'],
  site_visits: ['vced', 'vce', 'vce', 'vc', 'vc'],
  gps: ['vc', 'vc', 'vc', 'vc', 'vc'],
  tasks: ['vced', 'vced', 'vced', 'vce', 'vce'],
  tools_lab: ['vced', 'v', 'vce', 'v', 'v'],
  assets: ['vced', 'vced', 'v', 'v', 'v'],
  payroll: ['vceax', 'v', 'v', 'vcex', 'v'],
  expenses_loans: ['vceax', 'vc', 'vca', 'vceax', 'vc'],
  travel_claims: ['vceax', 'vc', 'vca', 'vceax', 'vc'],
  fnf: ['veax', 'vc', '', 'vcex', ''],
  announcements: ['vced', 'vced', 'vce', 'v', 'v'],
  celebrations: ['vced', 'vced', 'v', 'v', 'v'],
  birthday_templates: ['vced', 'vced', 'vced', '', ''],
  travel_meetings: ['vced', 'vced', 'vced', 'vc', 'vc'],
  helpdesk: ['vceda', 'vceda', 'vc', 'vc', 'vc'],
  exit: ['vcea', 'vcea', 'vca', 'vce', 'vc'],
  reports: ['vx', 'vx', 'vx', 'vx', ''],
  copilot: ['v', 'v', 'v', 'v', 'v'],
  permissions: ['ve', '', '', '', ''],
  settings: ['ve', '', '', '', ''],
};
const LETTER: Record<string, Action> = { v: 'view', c: 'create', e: 'edit', d: 'delete', a: 'approve', x: 'export' };
export type PermissionMatrix = Record<Role, Record<string, Action[]>>;
export function defaultMatrix(): PermissionMatrix {
  const out = {} as PermissionMatrix;
  ROLES.forEach((role, i) => {
    out[role] = {};
    for (const m of MODULES) out[role][m.key] = (M[m.key]?.[i] ?? '').split('').map((ch) => LETTER[ch]);
  });
  return out;
}

export const LEAVE_TYPES: Record<string, { label: string; annual: number }> = {
  CL: { label: 'Casual Leave', annual: 12 },
  SL: { label: 'Sick Leave', annual: 12 },
  EL: { label: 'Earned Leave', annual: 15 },
};
