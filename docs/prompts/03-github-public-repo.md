# 03. GitHub 공개 저장소

## 1. 입력

> 지금 github가 연결되어 있나?

**Claude:** 아니요. git만 있고 GitHub CLI와 커넥터가 없어요. C:\mento 폴더들도 git 저장소가 아니에요. 하나의 저장소로 묶고 gh 로그인 후 올리는 순서를 제안했어요.

_다른 세션 메시지: /mcp/direct 준비 완료 알림 (Mento MCP 에이전트 세션)_

## 2. 입력

> 4000으로 연결해야지

**Claude:** MCP는 4200이 맞고, MCP가 백엔드 4000을 부르는 구조예요. 연결 후 도구 25개를 확인했고, "claude 시연 프로젝트"와 Task 생성 테스트도 성공했어요.

## 3. 입력

> github 를 1회성으로 브라우저로 인증해서 repo 만들고 커밋 푸시 가능?

**Claude:** 네, 브라우저 기기 인증 한 번이면 돼요. 끝나면 로그아웃하고, .env와 DB, node_modules는 커밋에서 빼요.

_다른 세션 메시지: Agent 도구 상태 표시 수정 보고 (Claude가 결과를 정리해 전달) (Mento frontend 세션)_

## 4. 입력

> github에 mento-task-manager repo public 으로 만들고 readme.md 정성스럽게 작성해서 진행해

**Claude:** README를 기능, 구성도, 실행 방법, 보안 메모까지 담아 썼어요. GitHub 기기 인증 코드를 띄워 승인을 요청했어요.

## 5. 입력

> claude 결제 API 점검을 작업 진행사항 진행된 걸로 업데이트 쳐줘  
> 다른 dummy task도 등록하고

**Claude:** "claude 결제 API 점검"을 진행중 50%로 올리고, 상태가 섞인 더미 Task 6개를 등록했어요.

## 6. 입력

> 인증 완료했어

**Claude:** 공개 저장소 escon1004/mento-task-manager를 만들고 첫 커밋(파일 276개)을 올렸어요. 실제 .env와 DB가 빠진 걸 확인했고, 인증은 로그아웃했어요. 공개된 .env.demo 때문에 비밀값 교체를 권했어요.

## 7. 입력

> 괜차나 LLM 키는 오늘 만료되고 qdrant 는 free tier야

**Claude:** 알겠어요. 비밀값 교체 없이 그대로 둘게요.

## 8. 입력

> README에 스크린샷 떠서 설명과 함께 추가해서 올려다오

**Claude:** 실제 앱 화면 12장을 캡처해 설명과 함께 README에 넣고 커밋했어요. Qdrant 주소는 가렸어요. 푸시는 GitHub 재인증이 필요해요.
