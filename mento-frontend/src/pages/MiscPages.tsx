import { useNavigate } from 'react-router-dom';
import { AgentChat } from '../components/chat/AgentChat';
import { taskTone } from '../components/task/TaskParts';
import { Avatar, Button, Card, LabelTag, PageTitle, ProgressBar, StatusBadge } from '../components/ui';
import { useBreakpoint } from '../hooks/useBreakpoint';
import { checkCount, delayDays, mmdd, progressOf } from '../lib/format';
import { useApp } from '../store/AppContext';
import './pages.css';

export function MyTasksPage() {
  const bp = useBreakpoint();
  const navigate = useNavigate();
  const { tasks, me, project, userById } = useApp();
  const mine = tasks
    .filter((t) => t.status !== 'done' && !!me && (t.assigneeId === me.id || t.participantIds.includes(me.id)))
    .sort((a, b) => (a.delayedEnd ?? a.end).localeCompare(b.delayedEnd ?? b.end));
  const Title =
    bp === 'mobile' ? (
      <div className="m-page-title">
        <div>
          <h1>내 작업</h1>
          <p>{mine.length}개 · 담당·참여 Task</p>
        </div>
      </div>
    ) : (
      <PageTitle title="내 작업" description={`${project?.name ?? ''} · 담당·참여 중인 Task ${mine.length}개`} />
    );
  return (
    <div className="my-tasks">
      {Title}
      <div className="my-task-list">
        {mine.map((t) => {
          const late = delayDays(t);
          const owner = userById(t.assigneeId);
          return (
            <Card key={t.id} className={`my-task ${late ? 'alert' : ''}`} onClick={() => navigate(`/kanban/task/${t.id}`)} role="button" tabIndex={0}>
              <div className="my-task-main">
                <LabelTag label={t.label} />
                <strong>{t.title}</strong>
                <span className="muted small">
                  {t.assigneeId === me?.id ? '담당' : `참여 · 담당 ${owner?.name}`} · ☑ {checkCount(t)} · {late ? <span className="text-danger">D+{late}</span> : `마감 ${mmdd(t.end)}`}
                </span>
              </div>
              <div className="my-task-side">
                <ProgressBar value={progressOf(t)} tone={taskTone(t)} height={6} />
                {late ? <StatusBadge status="delayed" /> : <StatusBadge status={t.status} />}
                <Avatar user={owner} size={22} />
              </div>
            </Card>
          );
        })}
        {mine.length === 0 && <p className="m-empty">진행 중인 내 작업이 없어요</p>}
      </div>
    </div>
  );
}

/** Mobile Agent tab. On larger screens the Agent lives in the right panel, so this page redirects there. */
export function AgentPage() {
  const bp = useBreakpoint();
  const { project } = useApp();
  const navigate = useNavigate();
  if (bp !== 'mobile') {
    return (
      <div className="agent-page-desktop">
        <PageTitle title="Agent" description="데스크톱에서는 오른쪽 패널(태블릿은 헤더의 Agent 버튼)에서 대화할 수 있어요" />
        <Button onClick={() => navigate('/dashboard')}>대시보드로 이동</Button>
      </div>
    );
  }
  return (
    <div className="m-agent">
      <AgentChat showHeader={false} contextNote={`${project?.name ?? ''} 기준으로 답해요`} />
    </div>
  );
}
