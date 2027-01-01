import type { ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';
import { useAuth } from './lib/ctx.tsx';
import { Layout } from './components/Shell.tsx';
import { Empty, Spinner } from './components/ui.tsx';
import { ROLE_HOME } from '../shared/collections.ts';
import Login from './pages/Login.tsx';
import Dashboard from './pages/Dashboard.tsx';
import { OrgChart, Masters } from './pages/OrgChart.tsx';
import { Employees, EmployeeMapping } from './pages/Employees.tsx';
import { Onboarding } from './pages/OnboardingHub.tsx';
import Probation from './pages/Probation.tsx';
import Recruitment from './pages/Recruitment.tsx';
import * as S from './pages/Simple.tsx';
import Letters from './pages/Letters.tsx';
import Dossier from './pages/Dossier.tsx';
import ThirdParty from './pages/ThirdParty.tsx';
import ToolsLab from './pages/ToolsLab.tsx';
import { Attendance } from './pages/Attendance.tsx';
import FdDashboard from './pages/frontdesk/Dashboard.tsx';
import Kiosk, { KioskScreen } from './pages/frontdesk/Kiosk.tsx';
import FdVisitors from './pages/frontdesk/Visitors.tsx';
import FdCouriers from './pages/frontdesk/Couriers.tsx';
import FdInterviews from './pages/frontdesk/Interviews.tsx';
import FdMovement from './pages/frontdesk/Movement.tsx';
import FdMaterials from './pages/frontdesk/Materials.tsx';
import FdReports from './pages/frontdesk/Reports.tsx';
import FdSettings from './pages/frontdesk/Settings.tsx';
import MyFrontDesk from './pages/frontdesk/MyFrontDesk.tsx';
import Leave from './pages/Leave.tsx';
import ShiftsHolidays from './pages/ShiftsHolidays.tsx';
import GatePass from './pages/GatePass.tsx';
import Gps from './pages/Gps.tsx';
import Tasks from './pages/Tasks.tsx';
import Payroll from './pages/Payroll.tsx';
import Fnf from './pages/Fnf.tsx';
import Celebrations from './pages/Celebrations.tsx';
import Reports from './pages/Reports.tsx';
import Copilot from './pages/Copilot.tsx';
import Permissions from './pages/Permissions.tsx';
import Settings from './pages/Settings.tsx';
import OwnerConsole from './pages/Owner.tsx';
import UserAccess from './pages/UserAccess.tsx';
import ForcePasswordChange from './pages/ForcePassword.tsx';
import MobileApp from './mobile/MobileApp.tsx';
import { preferMobile } from './mobile/prefer.ts';

function Guard({ module, children }: { module: string; children: ReactNode }) {
  const { can } = useAuth();
  if (!can(module)) return <div className="card"><Empty icon={ShieldAlert} title="Access restricted" hint="Your role does not have access to this module. Contact the Super Administrator if you need it." /></div>;
  return <>{children}</>;
}
function RoleDashboard() {
  const { user } = useAuth();
  const loc = useLocation();
  if (preferMobile()) return <Navigate to="/m" replace />;
  if (loc.pathname !== ROLE_HOME[user!.role]) return <Navigate to={ROLE_HOME[user!.role]} replace />;
  return <Dashboard />;
}

const ROUTES: [string, string, ReactNode][] = [
  ['/employees', 'employees', <Employees />], ['/employee-mapping', 'employee_mapping', <EmployeeMapping />],
  ['/org-chart', 'org_chart', <OrgChart />], ['/masters', 'masters', <Masters />],
  ['/onboarding', 'onboarding', <Onboarding />], ['/provisioning', 'provisioning', <Probation />],
  ['/recruitment', 'recruitment', <Recruitment />], ['/performance', 'performance', <S.Performance />], ['/training', 'training', <S.Training />],
  ['/letters', 'letters', <Letters />], ['/dossier', 'dossier', <Dossier />], ['/third-party', 'third_party', <ThirdParty />],
  ['/attendance', 'attendance', <Attendance />], ['/leave', 'leave', <Leave />], ['/shifts-holidays', 'shifts_holidays', <ShiftsHolidays />],
  ['/gate-pass', 'gate_pass', <GatePass />], ['/rules', 'rules', <S.Rules />],
  ['/front-desk', 'front_desk', <FdDashboard />], ['/kiosk', 'kiosk', <Kiosk />], ['/front-desk/visitors', 'front_desk', <FdVisitors />],
  ['/front-desk/couriers', 'front_desk', <FdCouriers />], ['/front-desk/interviews', 'front_desk', <FdInterviews />], ['/front-desk/movement', 'front_desk', <FdMovement />],
  ['/front-desk/materials', 'front_desk', <FdMaterials />], ['/front-desk/reports', 'front_desk', <FdReports />], ['/front-desk/settings', 'front_desk', <FdSettings />],
  ['/my-front-desk', 'dashboard', <MyFrontDesk />],
  ['/activity', 'activity', <S.ActivityMonitoring />], ['/site-visits', 'site_visits', <S.SiteVisits />], ['/gps', 'gps', <Gps />],
  ['/tasks', 'tasks', <Tasks />], ['/tools-lab', 'tools_lab', <ToolsLab />], ['/assets', 'assets', <S.Assets />],
  ['/payroll', 'payroll', <Payroll />], ['/expenses-loans', 'expenses_loans', <S.ExpensesLoans />], ['/travel-claims', 'travel_claims', <S.TravelClaims />], ['/fnf', 'fnf', <Fnf />],
  ['/announcements', 'announcements', <S.Announcements />], ['/celebrations', 'celebrations', <Celebrations />], ['/travel-meetings', 'travel_meetings', <S.TravelMeetings />],
  ['/helpdesk', 'helpdesk', <S.Helpdesk />], ['/exit', 'exit', <S.Exit />],
  ['/reports', 'reports', <Reports />], ['/copilot', 'copilot', <Copilot />], ['/permissions', 'permissions', <Permissions />], ['/settings', 'settings', <Settings />],
  ['/owner', 'owner', <OwnerConsole />],
  ['/user-access', 'user_admin', <UserAccess />],
];

export default function App() {
  const { user, ready, home } = useAuth();
  const loc = useLocation();
  if (!ready) return <div className="flex min-h-screen items-center justify-center"><Spinner label="Restoring your session…" /></div>;
  if (!user) return <Routes><Route path="/login" element={<Login />} /><Route path="*" element={<Navigate to="/login" replace state={{ from: loc.pathname }} />} /></Routes>;
  // a temporary password must be changed before anything else (the server enforces the same rule)
  if (user.must_change) return <ForcePasswordChange />;
  return (
    <Routes>
      <Route path="/login" element={<Navigate to={preferMobile() ? '/m' : home} replace />} />
      <Route path="/m/*" element={<MobileApp />} />
      {/* public-facing kiosk: full screen, outside the administrative shell */}
      <Route path="/kiosk/screen" element={<Guard module="kiosk"><KioskScreen /></Guard>} />
      <Route element={<Layout />}>
        <Route path="/" element={<Navigate to={home} replace />} />
        {Object.values(ROLE_HOME).map((p) => <Route key={p} path={p} element={<RoleDashboard />} />)}
        {/* short interface entry points; the original dashboard routes stay unchanged */}
        {([['/hr', '/hr-dashboard'], ['/manager', '/manager-dashboard'], ['/employee', '/employee-dashboard']] as const).map(([from, to]) => <Route key={from} path={from} element={<Navigate to={to} replace />} />)}
        {ROUTES.map(([path, module, el]) => <Route key={path} path={path} element={<Guard module={module}>{el}</Guard>} />)}
        <Route path="*" element={<div className="card"><Empty title="Page not found" hint="Use the sidebar to navigate to a module." /></div>} />
      </Route>
    </Routes>
  );
}
