import { Navigate, RouteObject } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { lazy, ReactNode, Suspense } from 'react';
import { AppShell } from './AppShell';
import { getBootstrap } from '../lib/api';
import { DashboardPage } from '../features/dashboard/DashboardPage';
import { DistributionMapPage } from '../features/dashboard/DistributionMapPage';
import { DataState } from '../components/DataState';

// Recharts stays out of the main bundle.
const SuperDashboardPage = lazy(() => import('../features/super-dashboard/SuperDashboardPage').then((m) => ({ default: m.SuperDashboardPage })));
const PertaminaPage = lazy(() => import('../features/pertamina/PertaminaPage').then((m) => ({ default: m.PertaminaPage })));
import { ProfilePage } from '../features/profile/ProfilePage';
import { MonitoringPage as DistributionMonitoringPage } from '../features/monitoring/MonitoringPage';
import { WatermarkSettingsPage } from '../features/camera/WatermarkSettingsPage';
import { UsersPage } from '../features/users/UsersPage';
import { RolesPage } from '../features/roles/RolesPage';
import { SettingsPage } from '../features/settings/SettingsPage';
import { HealthPage } from '../features/health/HealthPage';
import { AuditPage } from '../features/audit/AuditPage';
import { ProgramSetupPage } from '../features/programs/ProgramSetupPage';
import { DCP3ImportPage } from '../features/dcp3/DCP3ImportPage';
import { DistributionPage } from '../features/distribution/DistributionPage';
import { ReportsPage } from '../features/reports/ReportsPage';
import { ActivityDocumentationPage } from '../features/activities/ActivityDocumentationPage';
import SupportingDocumentsRoute from '../features/activities/SupportingDocumentsPage';
import { BeritaAcaraPage } from '../features/berita-acara/BeritaAcaraPage';
import { RequestsPage } from '../features/finance/RequestsPage';
import { RequestDetailPage } from '../features/finance/RequestDetailPage';
import { ReviewPage } from '../features/finance/ReviewPage';
import { LimitsPage } from '../features/finance/LimitsPage';
import { BannerPage } from '../features/banner/BannerPage';
import { VoucherPage } from '../features/finance/VoucherPage';
import { MonitoringPage } from '../features/finance/MonitoringPage';
import { TeamsPage } from '../features/finance/TeamsPage';
import { GuidePage } from '../features/guide/GuidePage';
import { GuideTopicPage } from '../features/guide/GuideTopicPage';
import FinalReportRoute from '../features/finalreport/FinalReportPage';
import { PresentationPage } from '../features/guide/presentation/PresentationPage';

function ProtectedPage({ permission, children }: { permission: string | string[]; children: ReactNode }) {
  const bootstrap = useQuery({ queryKey: ['bootstrap'], queryFn: getBootstrap });
  if (!bootstrap.data) return null;
  const permissions = bootstrap.data.data.permissions;
  const allowed = [permission].flat().some((code) => permissions.includes(code));
  if (permissions.includes('*') || allowed) return children;
  // Finance tidak punya halaman awal Data Penerima.
  return <Navigate to={permissions.includes('finance.review') ? '/keuangan-review' : '/profil'} replace />;
}

export const dashboardRoutes: RouteObject[] = [{
  path: '/',
  element: <AppShell />,
  children: [
    { index: true, element: <ProtectedPage permission="recipients.view"><DashboardPage /></ProtectedPage> },
    { path: 'progres', element: <ProtectedPage permission="progress_dashboard.view"><Suspense fallback={<DataState kind="loading" title="Memuat dashboard" description="Menyiapkan grafik." />}><SuperDashboardPage /></Suspense></ProtectedPage> },
    { path: 'map-distribusi', element: <ProtectedPage permission="distribution.view"><DistributionMapPage /></ProtectedPage> },
    { path: 'persiapan-program', element: <ProtectedPage permission="programs.view"><ProgramSetupPage /></ProtectedPage> },
    { path: 'dcp3', element: <ProtectedPage permission="dcp3.view"><DCP3ImportPage /></ProtectedPage> },
    { path: 'dokumentasi/pendistribusian', element: <ProtectedPage permission="distribution.view"><DistributionPage /></ProtectedPage> },
    { path: 'dokumentasi/ceremony-sosialisasi', element: <ProtectedPage permission="activities.view"><ActivityDocumentationPage activityType="ceremony_sosialisasi" label="Ceremony & Sosialisasi" /></ProtectedPage> },
    { path: 'dokumentasi/pelatihan-teknis', element: <ProtectedPage permission="activities.view"><ActivityDocumentationPage activityType="pelatihan_teknis" label="Pelatihan Teknis" /></ProtectedPage> },
    { path: 'dokumentasi/rakor', element: <ProtectedPage permission="activities.view"><ActivityDocumentationPage activityType="rakor" label="Rakor" /></ProtectedPage> },
    { path: 'dokumentasi/training-10', element: <ProtectedPage permission="activities.view"><ActivityDocumentationPage activityType="training_10" label="Training 10%" /></ProtectedPage> },
    { path: 'dokumentasi/training-100', element: <ProtectedPage permission="activities.view"><ActivityDocumentationPage activityType="training_100" label="Training 100%" /></ProtectedPage> },
    { path: 'dokumentasi/kegiatan', element: <ProtectedPage permission="activities.view"><ActivityDocumentationPage activityType="kegiatan" label="Kegiatan Lainnya" /></ProtectedPage> },
    { path: 'dokumentasi/kunjungan-dinas', element: <ProtectedPage permission="activities.view"><ActivityDocumentationPage activityType="kunjungan_dinas" label="Kunjungan Kantor Dinas" /></ProtectedPage> },
    { path: 'dokumentasi/gudang-titik-serah', element: <ProtectedPage permission="activities.view"><ActivityDocumentationPage activityType="gudang_titik_serah" label="Gudang Titik Serah" /></ProtectedPage> },
    { path: 'dokumentasi/perakitan-mesin', element: <ProtectedPage permission="activities.view"><ActivityDocumentationPage activityType="perakitan_mesin" label="Perakitan Mesin" /></ProtectedPage> },
    { path: 'dokumentasi/pemeriksaan-barang', element: <ProtectedPage permission="activities.view"><ActivityDocumentationPage activityType="pemeriksaan_barang" label="Pemeriksaan Barang" /></ProtectedPage> },
    { path: 'dokumentasi/kegiatan-pendistribusian', element: <ProtectedPage permission="activities.view"><ActivityDocumentationPage activityType="kegiatan_distribusi" label="Kegiatan Pendistribusian" /></ProtectedPage> },
    { path: 'dokumentasi/closing-kabupaten', element: <ProtectedPage permission="activities.view"><ActivityDocumentationPage activityType="closing_kabupaten" label="Closing Kabupaten" /></ProtectedPage> },
    { path: 'dokumentasi/unloading', element: <ProtectedPage permission="activities.view"><ActivityDocumentationPage label="Unloading" activityTypes={[
      { value: 'unloading_konkit', label: 'Konkit' },
      { value: 'unloading_mesin_pompa', label: 'Mesin Pompa' },
      { value: 'unloading_oli', label: 'Oli' },
      { value: 'unloading_selang', label: 'Selang Hisap & Buang' },
      { value: 'unloading_tabung_gas', label: 'Tabung Gas' },
    ]} /></ProtectedPage> },
    { path: 'dokumen-pendukung', element: <ProtectedPage permission="activities.view"><SupportingDocumentsRoute /></ProtectedPage> },
    { path: 'berita-acara', element: <ProtectedPage permission="bast.view"><BeritaAcaraPage /></ProtectedPage> },
    { path: 'laporan', element: <ProtectedPage permission="distribution.view"><ReportsPage /></ProtectedPage> },
    { path: 'laporan-akhir', element: <ProtectedPage permission="final_report.view"><FinalReportRoute /></ProtectedPage> },
    { path: 'laporan-pertamina', element: <ProtectedPage permission="pertamina.view"><Suspense fallback={<DataState kind="loading" title="Memuat Laporan Pertamina" description="Menyiapkan halaman." />}><PertaminaPage /></Suspense></ProtectedPage> },
    { path: 'keuangan', element: <ProtectedPage permission="finance.request"><RequestsPage /></ProtectedPage> },
    { path: 'keuangan/:id', element: <ProtectedPage permission={['finance.request', 'finance.review', 'finance.monitor']}><RequestDetailPage /></ProtectedPage> },
    { path: 'keuangan-review', element: <ProtectedPage permission="finance.review"><ReviewPage /></ProtectedPage> },
    { path: 'monitoring-distribusi', element: <ProtectedPage permission="monitoring.view"><DistributionMonitoringPage /></ProtectedPage> },
    { path: 'banner', element: <ProtectedPage permission="banner.view"><BannerPage /></ProtectedPage> },
    { path: 'keuangan-limit', element: <ProtectedPage permission="finance.review"><LimitsPage /></ProtectedPage> },
    { path: 'keuangan-voucher', element: <ProtectedPage permission="finance.review"><VoucherPage /></ProtectedPage> },
    { path: 'keuangan-monitoring', element: <ProtectedPage permission="finance.monitor"><MonitoringPage /></ProtectedPage> },
    { path: 'keuangan-tim', element: <ProtectedPage permission="finance.manage"><TeamsPage /></ProtectedPage> },
    { path: 'pengguna', element: <ProtectedPage permission="users.view"><UsersPage /></ProtectedPage> },
    { path: 'role', element: <ProtectedPage permission="roles.view"><RolesPage /></ProtectedPage> },
    { path: 'pengaturan', element: <ProtectedPage permission="settings.view"><SettingsPage /></ProtectedPage> },
    { path: 'kesehatan', element: <ProtectedPage permission="health.view"><HealthPage /></ProtectedPage> },
    { path: 'riwayat', element: <ProtectedPage permission="audit.view"><AuditPage /></ProtectedPage> },
    { path: 'panduan', element: <GuidePage /> },
    { path: 'panduan/presentasi', element: <PresentationPage /> },
    { path: 'panduan/:slug', element: <GuideTopicPage /> },
    { path: 'profil', element: <ProfilePage /> },
    { path: 'pengaturan-watermark', element: <WatermarkSettingsPage /> },
    { path: 'profil/password', element: <Navigate to="/profil" replace /> },
    { path: '*', element: <Navigate to="/profil" replace /> },
  ],
}];
