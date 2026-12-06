import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from '../api/client';
import { notifyError, tokens, UNAUTHORIZED_EVENT, USE_MOCK } from '../api/http';
import type { NewProjectInput, Project, ProjectMember, Role, Task, TaskStatus, User } from '../api/types';

interface AppState {
  ready: boolean;
  authed: boolean;
  me: User | null;
  users: User[];
  projects: Project[];
  project: Project | null;
  allMembers: ProjectMember[];
  members: ProjectMember[];
  tasks: Task[];
  /** project id the current `tasks` were loaded for */
  tasksProjectId: string | null;
  userById: (id: string | null | undefined) => User | undefined;
  myRoleIn: (projectId: string) => Role | undefined;
  login: (email: string, password: string, remember: boolean) => Promise<void>;
  logout: () => void;
  switchProject: (id: string) => void;
  createProject: (input: NewProjectInput) => Promise<Project>;
  toggleChecklist: (taskId: string, itemId: string) => void;
  addChecklistItem: (taskId: string, text: string) => void;
  moveTask: (taskId: string, status: TaskStatus) => void;
  changeRole: (email: string, role: Role) => void;
}

const Ctx = createContext<AppState | null>(null);
const AUTH_KEY = 'mento.authed';
const PROJECT_KEY = 'mento.project';
const USER_KEY = 'mento.user'; // mock only: the real API reads the user from the token
const storedUserId = () => localStorage.getItem(USER_KEY) ?? sessionStorage.getItem(USER_KEY) ?? undefined;

export function AppProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  // real API: signed in = we hold an access token (a 401 that can't be refreshed signs out)
  const [authed, setAuthed] = useState(() => (localStorage.getItem(AUTH_KEY) ?? sessionStorage.getItem(AUTH_KEY)) === '1' && (USE_MOCK || !!tokens.get()));
  const [me, setMe] = useState<User | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState(() => localStorage.getItem(PROJECT_KEY) ?? 'p1');
  const [allMembers, setAllMembers] = useState<ProjectMember[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [tasksProjectId, setTasksProjectId] = useState<string | null>(null);
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;

  const clearAuth = useCallback(() => {
    for (const k of [AUTH_KEY, USER_KEY]) {
      localStorage.removeItem(k);
      sessionStorage.removeItem(k);
    }
    setAuthed(false);
    setReady(false);
  }, []);

  // 401 the refresh cookie couldn't fix → back to the login screen
  useEffect(() => {
    window.addEventListener(UNAUTHORIZED_EVENT, clearAuth);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, clearAuth);
  }, [clearAuth]);

  useEffect(() => {
    // the mock has no auth: load right away so the login screen can list users
    if (!authed && !USE_MOCK) return;
    let live = true;
    Promise.all([api.getCurrentUser(storedUserId()), api.listUsers(), api.listProjects(), api.listAllMembers()])
      .then(([u, us, ps, ms]) => {
        if (!live) return;
        setMe(u);
        setUsers(us);
        setProjects(ps);
        setAllMembers(ms);
        if (ps.length && !ps.some((p) => p.id === projectId)) setProjectId(ps[0].id);
        setReady(true);
      })
      .catch(() => undefined); // 401 → UNAUTHORIZED_EVENT; others were toasted
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authed]);

  /** current project's rows carry workload (activeTaskCount) and pending invites: refresh them in place */
  const refreshProjectMembers = useCallback(
    (pid: string) =>
      api
        .listMembers(pid)
        .then((fresh) => setAllMembers((ms) => [...ms.filter((m) => m.projectId !== pid), ...fresh]))
        .catch(() => undefined),
    [],
  );

  useEffect(() => {
    if (ready && projects.some((p) => p.id === projectId)) refreshProjectMembers(projectId);
  }, [ready, projectId, projects, refreshProjectMembers]);

  useEffect(() => {
    if (!ready || !projects.some((p) => p.id === projectId)) return;
    localStorage.setItem(PROJECT_KEY, projectId);
    let live = true;
    api
      .listTasks(projectId)
      .then((ts) => {
        if (!live) return;
        setTasks(ts);
        setTasksProjectId(projectId);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [projectId, ready, projects]);

  const userById = useCallback((id: string | null | undefined) => users.find((u) => u.id === id), [users]);
  const myRoleIn = useCallback(
    (pid: string) => allMembers.find((m) => m.projectId === pid && m.userId === me?.id)?.role,
    [allMembers, me],
  );

  const login = useCallback(async (email: string, password: string, remember: boolean) => {
    const u = await api.login(email, password, remember);
    setMe(u);
    const store = remember ? localStorage : sessionStorage;
    store.setItem(AUTH_KEY, '1');
    store.setItem(USER_KEY, u.id);
    setAuthed(true);
  }, []);

  const logout = useCallback(() => {
    api.logout();
    clearAuth();
  }, [clearAuth]);

  const switchProject = useCallback((id: string) => {
    setProjectId(id);
    setProjects((ps) => ps.map((p) => (p.id === id ? { ...p, lastOpenedAt: Date.now() } : p)));
    api.touchProject(id);
  }, []);

  const createProject = useCallback(async (input: NewProjectInput) => {
    const p = await api.createProject(input);
    const [ps, ms] = await Promise.all([api.listProjects(), api.listAllMembers()]);
    setProjects(ps);
    setAllMembers(ms);
    setProjectId(p.id);
    return p;
  }, []);

  const patchTask = (taskId: string, fn: (t: Task) => Task) => setTasks((ts) => ts.map((t) => (t.id === taskId ? fn(t) : t)));

  const toggleChecklist = useCallback((taskId: string, itemId: string) => {
    const item = tasksRef.current.find((t) => t.id === taskId)?.checklist.find((c) => c.id === itemId);
    if (!item) return;
    const next = !item.done;
    const set = (done: boolean) => patchTask(taskId, (t) => ({ ...t, checklist: t.checklist.map((c) => (c.id === itemId ? { ...c, done } : c)) }));
    set(next);
    // 403 (not my item) / 404: put it back; the request already toasted the reason
    api.toggleChecklistItem(taskId, itemId, next).catch(() => set(!next));
  }, []);

  const addChecklistItem = useCallback(
    (taskId: string, text: string) => {
      const task = tasksRef.current.find((t) => t.id === taskId);
      if (!task) return;
      const item = { id: `c${Date.now()}`, text, done: false, due: task.delayedEnd ?? task.end, assigneeId: task.assigneeId };
      patchTask(taskId, (t) => ({ ...t, checklist: [...t.checklist, item] }));
      // swap the temporary item for the server's (real id) or drop it on failure
      api
        .addChecklistItem(taskId, text, item.assigneeId, item.due)
        .then((saved) => patchTask(taskId, (t) => ({ ...t, checklist: saved.checklist })))
        .catch((e: Error) => {
          patchTask(taskId, (t) => ({ ...t, checklist: t.checklist.filter((c) => c.id !== item.id) }));
          if (!('status' in e) || ![403, 404].includes((e as { status: number }).status)) notifyError(e.message);
        });
    },
    [],
  );

  const moveTask = useCallback((taskId: string, status: TaskStatus) => {
    // a moved card goes to the bottom of its new column
    patchTask(taskId, (t) => ({ ...t, status, boardOrder: Date.now() }));
    // workload (activeTaskCount) is a server value: refetch it after the status change lands
    const prev = tasksRef.current.find((t) => t.id === taskId);
    api
      .updateTaskStatus(taskId, status)
      .then((saved) => {
        patchTask(taskId, (t) => ({ ...t, boardOrder: saved.boardOrder ?? t.boardOrder }));
        return refreshProjectMembers(saved.projectId);
      })
      .catch(() => prev && patchTask(taskId, () => prev));
  }, [refreshProjectMembers]);

  const changeRole = useCallback(
    (email: string, role: Role) => {
      setAllMembers((ms) => ms.map((m) => (m.projectId === projectId && m.email === email ? { ...m, role } : m)));
      api.updateMemberRole(projectId, email, role).catch(() => refreshProjectMembers(projectId));
    },
    [projectId, refreshProjectMembers],
  );

  const value = useMemo<AppState>(
    () => ({
      ready,
      authed,
      me,
      users,
      projects,
      project: projects.find((p) => p.id === projectId) ?? null,
      allMembers,
      members: allMembers.filter((m) => m.projectId === projectId),
      tasks,
      tasksProjectId,
      userById,
      myRoleIn,
      login,
      logout,
      switchProject,
      createProject,
      toggleChecklist,
      addChecklistItem,
      moveTask,
      changeRole,
    }),
    [ready, authed, me, users, projects, projectId, allMembers, tasks, tasksProjectId, userById, myRoleIn, login, logout, switchProject, createProject, toggleChecklist, addChecklistItem, moveTask, changeRole],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useApp() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp outside AppProvider');
  return v;
}
