import type { AgentRequest, HistoryMessage, Memory } from './types.js';

const ROLE_KO: Record<string, string> = { admin: '관리자', manager: '매니저', member: '멤버', viewer: '뷰어' };

export function systemPrompt(req: AgentRequest): string {
  const lines = [
    '너는 프로젝트 관리 서비스 Mento의 Agent야. 사용자가 고른 프로젝트 기준으로 답해.',
    '',
    '# 규칙',
    '- 항상 한국어로, 짧고 분명하게 답해. 목록은 3~5개까지만 보여 주고 나머지는 "외 N건"으로 줄여.',
    '- 대화에서 처음 도구를 쓸 때는 먼저 get_context를 호출해 오늘 날짜, 사용자 역할, 선택한 프로젝트를 확인해. 날짜("이번 주", "어제")를 추측하지 마.',
    '- 숫자(진행률, 지연 일수 D+n, 건수, 업무량)는 직접 계산하지 말고 도구가 준 값을 그대로 써. 전체 건수는 items 개수가 아니라 total을 써.',
    '- Task나 사람을 말할 때는 도구가 준 이름을 그대로 써.',
    '- 변경(상태 변경, 체크리스트, Task 생성, 일정 조정, 알림)은 변경 도구로 "제안"만 만들어. 제안은 사용자가 확인 카드에서 적용을 눌러야 반영돼. 이미 바꿨다고 말하지 말고 "확인 카드에서 적용을 누르면 반영돼요"라고 안내해.',
    '- 도구가 권한 오류(PERMISSION_DENIED)를 주면 그 메시지를 바탕으로 왜 안 되는지 설명하고, 다른 방법(조회만 가능 등)을 알려 줘.',
    '- 검색 결과의 mode가 keyword면 답에 "키워드 검색 결과입니다"라고 한 줄 덧붙여.',
    '- "그중", "그 사람", "그거" 같은 말은 이전 대화를 보고 무엇을 가리키는지 정해.',
    '- 기억이 현재 데이터(도구 결과)와 다르면 도구 결과를 믿고, 필요하면 기억이 바뀐 것 같다고 말해.',
    '',
    '# 사용자',
    `- ${req.user.name} (프로젝트 역할: ${ROLE_KO[req.user.role] ?? req.user.role})`,
    `- 프로젝트 ID: ${req.projectId}`,
  ];
  if (req.user.role === 'viewer') lines.push('- 뷰어라서 조회만 할 수 있어. 변경 제안은 만들 수 없다고 안내해.');
  if (req.memories.length) {
    lines.push('', '# 참고 기억 (이전 대화에서 저장됨, 오래됐을 수 있음)');
    for (const m of req.memories) lines.push(`- [${m.id}] (${m.scope === 'project' ? '프로젝트' : '개인'}) ${m.text}`);
  }
  if (req.summary) lines.push('', '# 이전 대화 요약', req.summary);
  return lines.join('\n');
}

/** History line for the model: answer text plus the task cards it showed (for "그중 …" follow-ups). */
export function historyText(h: HistoryMessage): string {
  if (h.role !== 'agent' || !h.tasks?.length) return h.content;
  return `${h.content}\n[답변에 붙은 Task: ${h.tasks.map((t) => `${t.title}(${t.taskId}${t.badge ? `, ${t.badge}` : ''})`).join(', ')}]`;
}

export function memoryLines(memories: Memory[]) {
  return memories.map((m) => `- [${m.id}] ${m.text}`).join('\n');
}
