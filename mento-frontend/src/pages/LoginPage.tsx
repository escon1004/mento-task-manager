import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Button, Icon, TextField } from '../components/ui';
import { useBreakpoint } from '../hooks/useBreakpoint';
import { useApp } from '../store/AppContext';
import './login.css';

function LoginForm({ mobile }: { mobile?: boolean }) {
  const { login } = useApp();
  const navigate = useNavigate();
  const [email, setEmail] = useState('haneul@example.com');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await login(email, password, remember);
      navigate('/dashboard', { replace: true });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="login-form" onSubmit={submit} noValidate>
      {!mobile && (
        <div className="login-head">
          <h1>로그인</h1>
          <p>업무 관리 시스템에 오신 것을 환영합니다</p>
        </div>
      )}
      <TextField label="이메일" type="email" autoComplete="username" placeholder="name@company.com" value={email} onChange={(e) => setEmail(e.target.value)} />
      <TextField
        label="비밀번호"
        type={show ? 'text' : 'password'}
        autoComplete="current-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        error={error || undefined}
        trailing={
          <button type="button" className="eye-btn" onClick={() => setShow((s) => !s)} aria-label={show ? '비밀번호 숨기기' : '비밀번호 보기'}>
            <Icon name={show ? 'eyeOff' : 'eye'} size={18} />
          </button>
        }
      />
      <div className="login-row">
        <label className="remember">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          <span className="check-box">{remember && <Icon name="check" size={12} strokeWidth={3} />}</span>
          로그인 상태 유지
        </label>
        <button type="button" className="link-btn">
          비밀번호 찾기
        </button>
      </div>
      <Button type="submit" className="login-submit" disabled={busy}>
        {busy ? '로그인 중...' : '로그인'}
      </Button>
      <div className="divider">
        <span>또는</span>
      </div>
      <Button variant="secondary" className="login-sso" icon={mobile ? undefined : 'search'}>
        SSO로 로그인
      </Button>
      <p className="login-foot">
        계정이 없나요? <button type="button" className="link-btn">관리자에게 초대 요청</button>
      </p>
    </form>
  );
}

export function LoginPage() {
  const { authed } = useApp();
  const bp = useBreakpoint();
  if (authed) return <Navigate to="/dashboard" replace />;

  if (bp === 'mobile') {
    return (
      <div className="m-login">
        <div className="m-login-brand">
          <span className="m-login-mark" />
          <h1>Mento</h1>
          <p>팀의 모든 일정을 한 곳에서</p>
        </div>
        <LoginForm mobile />
      </div>
    );
  }

  return (
    <div className="login">
      <section className="login-hero">
        <div className="login-logo">
          <span className="logo-mark" />
          Mento
        </div>
        <div className="hero-copy">
          <h2>
            팀의 모든 일정을
            <br />한 곳에서 관리하세요
          </h2>
          <p>프로젝트별 칸반·간트로 일정을 잡고, 진행 상황은 Agent에게 물어보세요.</p>
        </div>
        <div className="hero-board" aria-hidden="true">
          {[
            { t: '할 일', dot: '#9CA3AF', cards: [['#EC4899', 0], ['#6366F1', 20]] },
            { t: '진행중', dot: '#6366F1', cards: [['#0EA5E9', 70], ['#F59E0B', 35, true]] },
            { t: '완료', dot: '#10B981', cards: [['#10B981', 100]] },
          ].map((col, ci) => (
            <div key={col.t} className="hero-col">
              <span className="hero-col-title">
                <i style={{ background: col.dot }} />
                {col.t}
              </span>
              {col.cards.map(([c, p, late], i) => (
                <div key={i} className="hero-card">
                  <span className="hero-line" />
                  <span className="hero-track">
                    <span style={{ width: `${p}%`, background: late ? '#EF4444' : ci === 2 ? '#10B981' : '#6366F1' }} />
                  </span>
                  <i className="hero-dot" style={{ background: c as string }} />
                </div>
              ))}
              {ci === 1 && <div className="hero-ghost" />}
              {ci === 2 && <div className="hero-bubble">이번 주 지연된 task 2건, 담당자에게 알릴까요?</div>}
            </div>
          ))}
        </div>
        <p className="hero-copy-foot">© 2026 Mento</p>
      </section>
      <section className="login-panel">
        <LoginForm />
      </section>
    </div>
  );
}
