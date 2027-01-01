import { GitFork, ListTree, LayoutDashboard, Users, Network, UserPlus, PackageCheck, Briefcase, Target, GraduationCap, FileText, Contact, HardHat, Clock, CalendarDays, CalendarClock, MonitorSmartphone,
  DoorOpen, Scale, Activity, MapPinned, Satellite, KanbanSquare, Zap, Laptop, IndianRupee, Wallet, Plane, Calculator, Megaphone, PartyPopper, Handshake, LifeBuoy, LogOut, BarChart3, Sparkles, ShieldCheck, Settings, Crown, UserCog,
  ConciergeBell, BadgeCheck, Package, UserCheck, DoorClosed, Boxes, ClipboardList, SlidersHorizontal, Inbox } from 'lucide-react';
import type { ComponentType } from 'react';
import type { Role } from '../shared/collections.ts';
import { ROLE_HOME } from '../shared/collections.ts';

export interface NavItem { label: string; path: string; module: string; icon: ComponentType<{ className?: string }>; badge?: string; group?: string }
export interface NavSection { title: string; items: NavItem[] }

const DASH: Record<Role, string> = { super_admin: 'Executive Dashboard', hr: 'HR Dashboard', manager: 'Manager Dashboard', finance: 'Finance Dashboard', employee: 'Employee Dashboard' };

export function buildNav(role: Role): NavSection[] {
  const mgmt = role === 'super_admin' || role === 'hr';
  const payroll = role === 'super_admin' || role === 'finance' || role === 'hr';
  return [
    { title: 'Workspace', items: [{ label: DASH[role], path: ROLE_HOME[role], module: 'dashboard', icon: LayoutDashboard }] },
    { title: 'People & Talent', items: [
      { group: 'Employees', label: 'Employees Directory', path: '/employees', module: 'employees', icon: Users },
      { group: 'Employees', label: 'Employee Mapping', path: '/employee-mapping', module: 'employee_mapping', icon: Network },
      { group: 'Employees', label: 'Organization Chart', path: '/org-chart', module: 'org_chart', icon: GitFork },
      { group: 'Employees', label: 'Department & Designation', path: '/masters', module: 'masters', icon: ListTree },
      { group: 'Employee Lifecycle', label: 'Onboarding', path: '/onboarding', module: 'onboarding', icon: UserPlus },
      { group: 'Employee Lifecycle', label: 'Provisioning / Probation', path: '/provisioning', module: 'provisioning', icon: PackageCheck },
      { group: 'Talent & Development', label: 'Recruitment & ATS', path: '/recruitment', module: 'recruitment', icon: Briefcase },
      { group: 'Talent & Development', label: 'Performance & OKRs', path: '/performance', module: 'performance', icon: Target },
      { group: 'Talent & Development', label: 'Training & Development', path: '/training', module: 'training', icon: GraduationCap },
      { group: 'Talent & Development', label: 'HR Letters Generator', path: '/letters', module: 'letters', icon: FileText },
      { group: 'Employee Records', label: '360° Employee Dossier', path: '/dossier', module: 'dossier', icon: Contact },
      { group: 'Employee Records', label: 'Third-Party Workforce', path: '/third-party', module: 'third_party', icon: HardHat },
    ] },
    { title: 'Time & Attendance', items: [
      { label: role === 'employee' ? 'My Attendance' : 'Attendance & Punches', path: '/attendance', module: 'attendance', icon: Clock },
      { label: mgmt ? 'Leave Management' : role === 'manager' ? 'Leave Approvals' : 'My Leave', path: '/leave', module: 'leave', icon: CalendarDays },
      { label: 'Shifts & Holidays', path: '/shifts-holidays', module: 'shifts_holidays', icon: CalendarClock },
      { label: 'Staff Movement & Pass', path: '/gate-pass', module: 'gate_pass', icon: DoorOpen },
      { label: 'Rules & Regulations', path: '/rules', module: 'rules', icon: Scale },
    ] },
    { title: 'Front Desk', items: [
      { label: 'Front Desk Dashboard', path: '/front-desk', module: 'front_desk', icon: ConciergeBell },
      { label: 'Employee Attendance Kiosk', path: '/kiosk', module: 'kiosk', icon: MonitorSmartphone },
      { label: 'Visitor Management', path: '/front-desk/visitors', module: 'front_desk', icon: BadgeCheck },
      { label: 'Courier Management', path: '/front-desk/couriers', module: 'front_desk', icon: Package },
      { label: 'Interview Check-in', path: '/front-desk/interviews', module: 'front_desk', icon: UserCheck },
      { label: 'Gate Pass & Movement', path: '/front-desk/movement', module: 'front_desk', icon: DoorClosed },
      { label: 'Material Register', path: '/front-desk/materials', module: 'front_desk', icon: Boxes },
      { label: 'Front Desk Reports', path: '/front-desk/reports', module: 'front_desk', icon: ClipboardList },
      ...(role === 'super_admin' || role === 'hr' ? [{ label: 'Front Desk Settings', path: '/front-desk/settings', module: 'front_desk', icon: SlidersHorizontal }] : []),
      { label: 'My Visitors & Couriers', path: '/my-front-desk', module: 'dashboard', icon: Inbox },
    ] },
    { title: 'Field Operations', items: [
      { label: 'Activity Monitoring', path: '/activity', module: 'activity', icon: Activity },
      { label: 'Site Visits & Card OCR', path: '/site-visits', module: 'site_visits', icon: MapPinned },
      { label: 'Live GPS Telemetry', path: '/gps', module: 'gps', icon: Satellite },
    ] },
    { title: 'Projects & Lab', items: [
      { label: 'Tasks & Projects', path: '/tasks', module: 'tasks', icon: KanbanSquare },
      { label: 'Electrical Tools Lab', path: '/tools-lab', module: 'tools_lab', icon: Zap, badge: 'NABL' },
      { label: 'Asset Inventory', path: '/assets', module: 'assets', icon: Laptop },
    ] },
    { title: 'Payroll & Finance', items: [
      { label: payroll ? 'Payroll & Payments' : 'My Payslips', path: '/payroll', module: 'payroll', icon: IndianRupee },
      { label: 'Allowances, Expenses & Loans', path: '/expenses-loans', module: 'expenses_loans', icon: Wallet },
      { label: 'Tour Travel Claims', path: '/travel-claims', module: 'travel_claims', icon: Plane },
      { label: 'Full & Final (F&F)', path: '/fnf', module: 'fnf', icon: Calculator },
    ] },
    { title: 'Engagement', items: [
      { label: 'Circulars & Notices', path: '/announcements', module: 'announcements', icon: Megaphone },
      { label: 'Celebrations & Gallery', path: '/celebrations', module: 'celebrations', icon: PartyPopper },
      { label: 'Travel & Meetings', path: '/travel-meetings', module: 'travel_meetings', icon: Handshake },
    ] },
    { title: 'Support & Exit', items: [
      { label: 'Helpdesk & Grievance', path: '/helpdesk', module: 'helpdesk', icon: LifeBuoy },
      { label: 'Resignation & Exit', path: '/exit', module: 'exit', icon: LogOut },
    ] },
    { title: 'Admin & Intelligence', items: [
      { label: 'Owner Console', path: '/owner', module: 'owner', icon: Crown },
      { label: 'Reports & Export Manager', path: '/reports', module: 'reports', icon: BarChart3 },
      { label: 'INDO HR Copilot', path: '/copilot', module: 'copilot', icon: Sparkles, badge: 'AI' },
      { label: 'User & Access Management', path: '/user-access', module: 'user_admin', icon: UserCog },
      { label: 'Role Permissions', path: '/permissions', module: 'permissions', icon: ShieldCheck },
      { label: 'System Settings', path: '/settings', module: 'settings', icon: Settings },
    ] },
  ];
}
