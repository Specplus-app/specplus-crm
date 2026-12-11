import { Routes, Route, Navigate, useParams } from 'react-router-dom'
import { AuthProvider, useAuth } from './lib/auth'
import LoginPage from './pages/LoginPage'
import ForgotPasswordPage from './pages/ForgotPasswordPage'
import ResetPasswordPage from './pages/ResetPasswordPage'
import AdminSecurityPage from './pages/AdminSecurityPage'
import ShopDashboard from './pages/ShopDashboard'
import LeadDetailPage from './pages/LeadDetailPage'
import AdminDashboard from './pages/AdminDashboard'
import AdminShopDetail from './pages/AdminShopDetail'
import AdminTemplates from './pages/AdminTemplates'
import ShopVehicles from './pages/ShopVehicles'
import VehicleBuilder from './pages/VehicleBuilder'
import CustomerCustomizer from './pages/CustomerCustomizer'
import PublicQuotePage from './pages/PublicQuotePage'
import VehicleEmbed from './pages/VehicleEmbed'
import BuildSheet from './pages/BuildSheet'
import CustomerQuotePage from './pages/CustomerQuotePage'
import QuoteBuilderPage from './pages/QuoteBuilderPage'
import SchedulePage from './pages/SchedulePage'
import NotificationsPage from './pages/NotificationsPage'
import ShopSettingsPage from './pages/ShopSettingsPage'
import ProtectedRoute from './components/ProtectedRoute'
import AppShell from './components/AppShell'
import { LoadingScreen } from './components/LoadingScreen'

function LegacyLeadRedirect() {
  const { shopId } = useParams<{ shopId: string }>()
  return <Navigate to={shopId ? `/customize/${shopId}` : '/login'} replace />
}

function AppRoutes() {
  const { loading } = useAuth()

  // While the initial session and profile are resolving, show a centered spinner
  // instead of rendering routes against not-yet-loaded user data. Per-route
  // profile refetches are handled by ProtectedRoute so public pages stay stable.
  if (loading) return <LoadingScreen />

  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/signup" element={<LoginPage mode="signup" />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/lead/:shopId" element={<LegacyLeadRedirect />} />
      <Route path="/customize/:shopId" element={<CustomerCustomizer />} />
      <Route path="/embed/vehicle/:vehicleId" element={<VehicleEmbed />} />
      <Route path="/build/:id" element={<BuildSheet />} />
      <Route path="/q/:token" element={<CustomerQuotePage />} />
      <Route path="/:shopSlug" element={<PublicQuotePage />} />
      {/* Outside the admin guard: a password-only admin session sets up or
          verifies the authenticator here. */}
      <Route path="/admin/security" element={<AdminSecurityPage />} />
      <Route
        path="/admin"
        element={
          <ProtectedRoute role="admin">
            <AppShell />
          </ProtectedRoute>
        }
      >
        <Route index element={<AdminDashboard />} />
        <Route path="shops/:shopId" element={<AdminShopDetail />} />
        <Route path="templates" element={<AdminTemplates />} />
        <Route path="templates/:vehicleId" element={<VehicleBuilder />} />
      </Route>
      <Route
        path="/dashboard"
        element={
          <ProtectedRoute role="shop_user">
            <AppShell />
          </ProtectedRoute>
        }
      >
        <Route index element={<ShopDashboard />} />
        <Route path="leads/:leadId" element={<LeadDetailPage />} />
        <Route path="leads/:leadId/quote" element={<QuoteBuilderPage />} />
        <Route path="schedule" element={<SchedulePage />} />
        <Route path="notifications" element={<NotificationsPage />} />
        <Route path="settings" element={<ShopSettingsPage />} />
        <Route path="vehicles" element={<ShopVehicles />} />
        <Route path="vehicles/:vehicleId" element={<VehicleBuilder />} />
      </Route>
      <Route path="*" element={<Navigate to="/login" replace />} />
    </Routes>
  )
}

export default function App() {
  return (
    <AuthProvider>
      <AppRoutes />
    </AuthProvider>
  )
}
