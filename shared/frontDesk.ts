// Front Desk Management: shared constants, default settings and workflow labels (server and browser).
// Administrative operations only: employee attendance, non-customer visitors, couriers, interviews, staff movement and
// material passes. Customer walk-ins, enquiries and leads belong to the separate CRM and are deliberately not modelled here.

export const FD_SUBMODULES = ['kiosk', 'visitors', 'couriers', 'interviews', 'movement', 'materials'] as const;
export type FdSubmodule = typeof FD_SUBMODULES[number];
export const FD_SUBMODULE_LABEL: Record<FdSubmodule, string> = {
  kiosk: 'Employee Attendance Kiosk', visitors: 'Visitor Management', couriers: 'Courier Management', interviews: 'Interview Check-in',
  movement: 'Gate Pass & Employee Movement', materials: 'Material Register',
};

/** Non-customer visitor categories. Customer / sales categories are rejected by the server even if added to the master. */
export const DEFAULT_VISITOR_CATEGORIES = ['Vendor', 'Supplier', 'Contractor', 'Technician', 'Auditor', 'Consultant', 'Government official', 'Business associate', 'Personal visitor', 'Interview candidate', 'Others'];
export const FORBIDDEN_CATEGORY = /\b(customer|client|sales|enquiry|inquiry|lead|prospect|buyer)\b/i;

export const DEFAULT_PACKAGE_TYPES = ['Document', 'Envelope', 'Parcel', 'Equipment', 'Sample', 'Confidential document', 'Other'];
export const PACKAGE_CONDITIONS = ['Good', 'Damaged', 'Opened', 'Missing contents reported'];
export const DEFAULT_COURIER_COMPANIES: { name: string; tracking_url: string }[] = [
  { name: 'Blue Dart', tracking_url: '' }, { name: 'DTDC', tracking_url: '' }, { name: 'Delhivery', tracking_url: '' },
  { name: 'India Post (Speed Post)', tracking_url: '' }, { name: 'Professional Couriers', tracking_url: '' }, { name: 'Hand delivery', tracking_url: '' },
];
export const DEFAULT_MATERIAL_CATEGORIES = ['Tools & equipment', 'IT hardware', 'Electrical material', 'Spare parts', 'Samples', 'Documents & files', 'Furniture', 'Stationery', 'Other'];
export const MATERIAL_UNITS = ['Nos', 'Set', 'Box', 'Kg', 'Metre', 'Litre', 'Roll', 'Pair', 'Lot'];
export const PAYMENT_MODES_COURIER = ['Company account (credit)', 'Cash (petty cash)', 'UPI', 'To pay (receiver pays)', 'Free / no charge'];
export const MOVEMENT_CATEGORIES = ['Official duty', 'Personal work', 'Bank work', 'Site visit', 'Meeting', 'Lunch or break', 'Other'];

// ───────── workflows ─────────
export const VISIT_STATUS: Record<string, string> = {
  registered: 'Registered', awaiting_approval: 'Awaiting approval', approved: 'Approved', rejected: 'Rejected', checked_in: 'Checked in', checked_out: 'Checked out',
  cancelled: 'Cancelled', no_show: 'No-show', expired: 'Expired',
};
export const VISIT_ACTIVE = ['registered', 'awaiting_approval', 'approved', 'checked_in'];
export const CIN_STATUS: Record<string, string> = {
  received: 'Received', notified: 'Employee notified', awaiting_collection: 'Awaiting collection', collected: 'Collected', closed: 'Closed',
  refused: 'Refused', returned_to_sender: 'Returned to sender', damaged: 'Damaged (held)',
};
export const CIN_OPEN = ['received', 'notified', 'awaiting_collection', 'damaged'];
export const COUT_STATUS: Record<string, string> = {
  requested: 'Requested', ready: 'Ready for dispatch', dispatched: 'Dispatched', in_transit: 'In transit', delivered: 'Delivered', closed: 'Closed',
  cancelled: 'Cancelled', delayed: 'Delayed', undelivered: 'Undelivered', lost: 'Lost', returned: 'Returned',
};
export const COUT_OPEN = ['requested', 'ready', 'dispatched', 'in_transit', 'delayed', 'undelivered'];
export const MAT_STATUS: Record<string, string> = {
  pending_approval: 'Pending approval', rejected: 'Rejected', open: 'Recorded', out: 'Out (returnable)', partially_returned: 'Partially returned', returned: 'Fully returned',
  closed: 'Closed', cancelled: 'Cancelled',
};
export const INTERVIEW_STATUS: Record<string, string> = {
  expected: 'Expected', arrived: 'Arrived', waiting: 'Waiting', in_interview: 'Interview started', completed: 'Interview completed', departed: 'Departed', no_show: 'No-show',
};

// ───────── settings ─────────
export interface FdNumbering { visitor: string; courier_in: string; courier_out: string; material_in: string; material_out: string }
export interface FdSettings {
  modules: Record<FdSubmodule, boolean>;
  kiosk: { inactivity_seconds: number; success_reset_seconds: number; sound: boolean; require_registered_device: boolean; exit_pin_hash: string | null; language: 'en' | 'hi' };
  visitors: {
    approval_required: 'always' | 'never' | 'categories'; approval_categories: string[]; photo: 'disabled' | 'optional' | 'mandatory'; pass_validity_hours: number;
    overstay_minutes: number; id_verification: boolean; privacy_notice: string; retention_days: number; categories: string[];
  };
  couriers: {
    companies: { name: string; tracking_url: string }[]; package_types: string[]; reminder_hours: number[]; ack_method: 'self' | 'otp' | 'signature' | 'any';
    photo: 'disabled' | 'optional' | 'mandatory'; delay_alert_days: number;
  };
  materials: { categories: string[]; outward_approval: 'always' | 'returnable' | 'never'; reminder_days_before: number; photo: 'disabled' | 'optional' | 'mandatory' };
  movement: { overdue_grace_minutes: number; notify_manager: boolean };
  numbering: FdNumbering;
  branding: { pass_title: string; show_logo: boolean; footer_note: string; label_size: 'A6' | '100x150' | 'A4' };
  notifications: { in_app: boolean; email: boolean; sms: boolean; whatsapp: boolean };
}
export const DEFAULT_FD_SETTINGS: FdSettings = {
  modules: { kiosk: true, visitors: true, couriers: true, interviews: true, movement: true, materials: true },
  kiosk: { inactivity_seconds: 15, success_reset_seconds: 5, sound: true, require_registered_device: false, exit_pin_hash: null, language: 'en' },
  visitors: {
    approval_required: 'always', approval_categories: [], photo: 'optional', pass_validity_hours: 8, overstay_minutes: 30, id_verification: false,
    privacy_notice: 'Your name, mobile number and photograph (if taken) are recorded for security and kept only for the retention period set by the company. They are not shared outside the company.',
    retention_days: 180, categories: DEFAULT_VISITOR_CATEGORIES,
  },
  couriers: { companies: DEFAULT_COURIER_COMPANIES, package_types: DEFAULT_PACKAGE_TYPES, reminder_hours: [24, 48, 72], ack_method: 'any', photo: 'optional', delay_alert_days: 1 },
  materials: { categories: DEFAULT_MATERIAL_CATEGORIES, outward_approval: 'returnable', reminder_days_before: 1, photo: 'optional' },
  movement: { overdue_grace_minutes: 15, notify_manager: true },
  numbering: {
    visitor: 'VIS-{BR}-{YYYY}-{SEQ5}', courier_in: 'CIN-{BR}-{YYYY}-{SEQ5}', courier_out: 'COUT-{BR}-{YYYY}-{SEQ5}',
    material_in: 'MAT-IN-{BR}-{YYYY}-{SEQ5}', material_out: 'MAT-OUT-{BR}-{YYYY}-{SEQ5}',
  },
  branding: { pass_title: 'VISITOR PASS', show_logo: true, footer_note: 'Please wear this pass visibly and return it at the reception when leaving.', label_size: 'A6' },
  notifications: { in_app: true, email: false, sms: false, whatsapp: false },
};

/** QR payloads carry only an opaque token: FD:<kind>:<token>. No names, numbers or mobile numbers. */
export type FdQrKind = 'V' | 'M' | 'G' | 'E';
export const fdQr = (kind: FdQrKind, token: string): string => `FD:${kind}:${token}`;
export function parseFdQr(text: string): { kind: FdQrKind; token: string } | null {
  const m = /^FD:([VMGE]):([A-Za-z0-9_\-]{4,80})$/.exec(String(text ?? '').trim());
  return m ? { kind: m[1] as FdQrKind, token: m[2] } : null;
}
