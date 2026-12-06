/** Copied from mento-frontend/src/api/searchMock.ts: descriptions and comments the mock tasks don't carry (search seed). */
export const taskDescriptions: Record<string, string> = {
  t1: '이해관계자 인터뷰로 앱 리뉴얼 요구사항을 정리해요',
  t2: '카드·간편결제 정책과 환불 기준을 정리해요',
  t3: '컬러·타이포·컴포넌트 규칙을 한 곳에 모아요',
  t4: '온보딩 3단계에 들어갈 일러스트를 만들어요',
  t5: '회원·주문·결제 테이블 구조를 설계해요',
  t6: '인증·결제 API를 앱과 연결하고 오류 응답 형식을 맞춰요',
  t7: '대시보드의 라인·도넛 차트를 개발해요',
  t8: '이메일·소셜 로그인 화면을 개발해요',
  t9: '푸시 알림 발송 서버를 구축해요',
  t10: '주요 흐름별 QA 시나리오를 작성해요',
  t11: '전체 기능 통합 테스트를 진행해요',
};

export interface MockComment {
  id: string;
  userId: string;
  text: string;
}
export const taskComments: Record<string, MockComment[]> = {
  t6: [
    { id: 'cm1', userId: 'u2', text: '결제 오류 재현 완료, 승인 실패 로그 첨부했어요' },
    { id: 'cm2', userId: 'u1', text: 'PG사 테스트 키 받았어요. 내일부터 연동 가능해요' },
  ],
  t10: [{ id: 'cm3', userId: 'u5', text: '카드 승인 실패 케이스도 시나리오에 넣을게요' }],
  t8: [{ id: 'cm4', userId: 'u3', text: '소셜 로그인 버튼 위치는 디자인 확인 부탁드려요' }],
  t3: [{ id: 'cm5', userId: 'u4', text: '버튼 컴포넌트 상태 정리 완료했어요' }],
  t2: [{ id: 'cm6', userId: 'u1', text: '환불 규정은 법무 검토 후 확정할게요' }],
  t9: [{ id: 'cm7', userId: 'u2', text: '푸시 발송 큐는 지연 없이 처리되도록 구성할게요' }],
};

