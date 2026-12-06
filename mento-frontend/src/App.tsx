import { Navigate, Route, Routes } from 'react-router-dom';
import { AgentProvider } from './components/chat/AgentChat';
import { AppShell } from './components/layout/AppShell';
import { NewProjectModal } from './components/project/NewProjectModal';
import { DashboardPage } from './pages/DashboardPage';
import { GanttPage } from './pages/GanttPage';
import { KanbanPage } from './pages/KanbanPage';
import { LoginPage } from './pages/LoginPage';
import { MembersPage } from './pages/MembersPage';
import { AgentPage, MyTasksPage } from './pages/MiscPages';
import { SettingsPage } from './pages/SettingsPage';
import { PermissionsPage } from './pages/PermissionsPage';
import { useApp } from './store/AppContext';
import { LlmProvider } from './store/LlmContext';

function RequireAuth({ children }: { children: JSX.Element }) {
  const { authed, ready } = useApp();
  if (!authed) return <Navigate to="/login" replace />;
  if (!ready) return null;
  return children;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        element={
          <RequireAuth>
            <LlmProvider>
              <AgentProvider>
                <AppShell />
              </AgentProvider>
            </LlmProvider>
          </RequireAuth>
        }
      >
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route
          path="/projects/new"
          element={
            <>
              <DashboardPage />
              <NewProjectModal />
            </>
          }
        />
        <Route path="/kanban" element={<KanbanPage />} />
        <Route path="/kanban/task/:taskId" element={<KanbanPage />} />
        <Route path="/gantt" element={<GanttPage />} />
        <Route path="/my-tasks" element={<MyTasksPage />} />
        <Route path="/members" element={<MembersPage />} />
        <Route path="/permissions" element={<PermissionsPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/settings/:tab" element={<SettingsPage />} />
        <Route path="/agent" element={<AgentPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/dashboard" replace />} />
    </Routes>
  );
}
