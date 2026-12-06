# Mento API 요청서 (Frontend → Backend)

| 항목 | 내용 |
|---|---|
| 문서 버전 | v0.1 (2026-12-06) |
| 작성 | Frontend (`mento-frontend`) |
| 대상 | Node.js API 서버 / Agent 서비스 |
| 근거 | 화면 시안 `ui-layout/`, 프런트 구현 `mento-frontend/src/api/client.ts`·`types.ts` |

프런트엔드 화면을 실제 데이터로 동작시키기 위해 필요한 API를 정리했습니다. 각 API의 **요청·응답 형식, 검증 규칙, 권한, 오류**까지 적었으니 이 문서를 기준으로 개발해 주시고, 바꿔야 할 부분이 있으면 표시해서 돌려주세요.

우선순위 표기:
- **P0**: 지금 구현된 화면이 동작하는 데 꼭 필요함 (현재 mock으로 대체 중)
- **P1**: 화면에 버튼·입력은 있지만 아직 동작하지 않음 (API가 생기면 바로 연결)
- **P2**: 시안에 언급만 있음, 나중에 진행

---

## 목차

0. [공통 규약](#0-공통-규약)
1. [데이터 모델](#1-데이터-모델)
2. [인증 Auth](#2-인증-auth)
3. [내 정보 · 워크스페이스 사용자](#3-내-정보--워크스페이스-사용자)
4. [프로젝트](#4-프로젝트)
5. [대시보드](#5-대시보드)
6. [Task](#6-task)
7. [체크리스트](#7-체크리스트)
8. [활동 · 댓글](#8-활동--댓글)
9. [마일스톤 · 선행 관계 (간트)](#9-마일스톤--선행-관계-간트)
10. [프로젝트 멤버 · 초대 · 팀원 일정](#10-프로젝트-멤버--초대--팀원-일정)
11. [권한](#11-권한)
12. [검색 · 알림](#12-검색--알림)
13. [Agent](#13-agent)
14. [설정 > LLM · 검색](#14-설정--llm--검색)
15. [오류 코드](#15-오류-코드)
16. [화면별 API 사용 표](#16-화면별-api-사용-표)
17. [결정 사항](#17-결정-사항-기존-확인-요청에-대한-답)

---

## 0. 공통 규약

### 0.1 기본

| 항목 | 규칙 |
|---|---|
| Base URL | `/api/v1` (프런트 환경변수 `VITE_API_BASE_URL`) |
| 형식 | 요청·응답 모두 `application/json; charset=utf-8` |
| 필드 이름 | camelCase |
| ID | 문자열 (UUID 권장). 프런트는 형식을 가정하지 않음 |
| 날짜 | 일정 날짜는 `YYYY-MM-DD` (예: `"2026-12-08"`), 시각은 ISO 8601 + 시간대 (예: `"2026-12-06T10:13:00+09:00"`) |
| 기준 시간대 | `Asia/Seoul`. "오늘", "이번 주", 지연 일수 계산은 서버가 이 시간대로 합니다 |
| 주 | 월요일 시작 |
| 빈 값 | 값이 없으면 키를 빼지 말고 `null`을 보냄 (목록은 `[]`) |

### 0.2 인증

- 로그인하면 `accessToken`(JWT)을 응답 본문으로, `refreshToken`을 `HttpOnly; Secure; SameSite=Lax` 쿠키로 받습니다.
- 이후 모든 요청은 `Authorization: Bearer <accessToken>` 헤더를 붙입니다.
- access token이 만료되어 `401 TOKEN_EXPIRED`가 오면 프런트가 `POST /auth/refresh`를 한 번 호출하고 원래 요청을 다시 보냅니다.

### 0.3 오류 응답

모든 오류는 아래 형식으로 통일해 주세요. 프런트는 `code`로 분기하고 `message`는 그대로 사용자에게 보여줄 수 있습니다 (한국어 문장).

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "종료일이 시작일보다 빨라요",
    "details": [{ "field": "endDate", "reason": "BEFORE_START" }]
  }
}
```

코드 전체 목록은 [15. 오류 코드](#15-오류-코드)에 있습니다.

### 0.4 목록 · 페이지

- 프로젝트 하나에 속한 목록(Task, 멤버 등)은 수십~수백 건이라 **페이지 없이 전체**를 받습니다.
- 계속 쌓이는 목록(활동, 알림, 검색)만 커서 방식을 씁니다.

```
GET /...?cursor=<불투명 문자열>&limit=20
→ { "items": [...], "nextCursor": "abc" | null }
```

### 0.5 권한 검사

- 프로젝트 안의 모든 API는 **호출한 사람이 그 프로젝트 멤버인지**, 그리고 **그 역할에 해당 권한이 켜져 있는지**를 서버가 검사합니다 (권한 표는 [11. 권한](#11-권한)).
- 권한이 없으면 `403 PERMISSION_DENIED`와 함께 `details.permission`에 권한 ID를 넣어 주세요.
- 프로젝트 멤버가 아니면 존재를 숨기기 위해 `404 NOT_FOUND`를 보냅니다.

### 0.6 동시 수정

- 수정 API(`PATCH`/`PUT`)는 응답에 항상 최신 `updatedAt`을 넣어 주세요.
- 여러 사람이 같은 값을 고치는 화면(권한 표, LLM 설정)은 요청에 `baseUpdatedAt`을 보내고, 서버 값이 더 새로우면 `409 CONFLICT`를 보냅니다.

### 0.7 서버가 계산해 주는 값

프런트도 계산할 수 있지만 **서버 값이 기준**입니다. 아래 값은 응답에 꼭 넣어 주세요.

| 값 | 계산 |
|---|---|
| `progress` | 완료 체크리스트 수 ÷ 전체 체크리스트 수 × 100, 반올림한 정수. 항목이 0개면 상태가 `done`일 때 `100`, 그 외 `0` |
| `delayDays` | 완료 상태면 `0`. `expectedEndDate`가 있으면 `expectedEndDate − endDate`, 없으면 `max(0, 오늘 − endDate)` (일 단위) |
| `isDelayed` | `delayDays > 0` |

---

## 1. 데이터 모델

### 1.1 열거형

| 이름 | 값 | 화면 표시 |
|---|---|---|
| `Role` | `admin` · `manager` · `member` · `viewer` | 관리자 · 매니저 · 멤버 · 뷰어 |
| `TaskStatus` | `todo` · `progress` · `review` · `done` | 할 일 · 진행중 · 검토 · 완료 |
| `TaskLabel` | `plan` · `design` · `front` · `back` · `qa` | 기획 · 디자인 · 프론트 · 백엔드 · QA |
| `TaskGroup` | `plan` · `design` · `dev` · `qa` | 간트 그룹: 기획 · 디자인 · 개발 · QA |
| `Priority` | `high` · `medium` · `low` | 높음 · 보통 · 낮음 |
| `MemberStatus` | `active` · `vacation` · `invited` | 활동중 · 휴가 · 초대 대기 |

> `TaskGroup`은 따로 정하지 않으면 라벨에서 정해집니다: `front`·`back` → `dev`, 나머지는 라벨과 같은 값.

### 1.2 User

```json
{
  "id": "u1",
  "name": "김하늘",
  "email": "haneul@example.com",
  "job": "PM",
  "color": "#6366F1",
  "avatarUrl": null,
  "online": true
}
```

| 필드 | 타입 | 설명 |
|---|---|---|
| `job` | string | 직무 (PM, 백엔드, 프론트엔드, 디자인, QA, 외부 협력 …) |
| `color` | string `#RRGGBB` | 아바타 배경색. 가입할 때 서버가 정해 주고 이후 바뀌지 않음 |
| `avatarUrl` | string \| null | 프로필 사진 (P2) |
| `online` | boolean | Agent 헤더·아바타의 접속 점 (P2, 지금은 `false`로 보내도 됨) |

### 1.3 Project

```json
{
  "id": "p1",
  "name": "모바일 앱 리뉴얼",
  "mark": "M",
  "description": "모바일 앱 UI 전면 개편과 로그인·결제 흐름 개선",
  "color": "#6366F1",
  "startDate": "2026-11-02",
  "endDate": "2027-01-29",
  "myRole": "admin",
  "memberCount": 6,
  "taskCount": 48,
  "lastOpenedAt": "2026-12-06T09:40:00+09:00",
  "createdAt": "2026-11-01T10:00:00+09:00",
  "updatedAt": "2026-12-01T10:00:00+09:00"
}
```

| 필드 | 설명 |
|---|---|
| `mark` | 메뉴의 색 사각형에 쓰는 한 글자. 만들 때 보내지 않으면 서버가 이름 첫 글자로 정함 |
| `myRole` | **호출한 사람**의 이 프로젝트 역할. 프로젝트 선택기 오른쪽에 표시 |
| `memberCount` | 초대 대기를 뺀 멤버 수 |
| `lastOpenedAt` | 호출한 사람이 마지막으로 연 시각. 선택기의 "최근" 정렬에 사용. 연 적 없으면 `null` |

### 1.4 ProjectMember

```json
{
  "projectId": "p1",
  "userId": "u2",
  "user": { "id": "u2", "name": "박민수", "email": "minsu@example.com", "job": "백엔드", "color": "#F59E0B" },
  "email": "minsu@example.com",
  "role": "manager",
  "status": "active",
  "vacationUntil": null,
  "invitationId": null,
  "invitedAt": null,
  "activeTaskCount": 6,
  "isOverloaded": true
}
```

| 필드 | 설명 |
|---|---|
| `userId` / `user` | 초대 대기 중이면 `null` (아직 가입 전) |
| `email` | 항상 있음. 초대 대기 행은 이메일만 표시 |
| `status` | `vacation`이면 `vacationUntil`(`YYYY-MM-DD`)이 있음, `invited`면 `invitationId`·`invitedAt`이 있음 |
| `activeTaskCount` | 이 프로젝트에서 담당 중이고 완료되지 않은(`todo` + `progress` + `review`) Task 수 |
| `isOverloaded` | `activeTaskCount >= 6` (기준값은 서버 설정으로 두면 좋겠습니다) |

### 1.5 Task (목록용 요약)

칸반·간트·대시보드·내 작업에서 쓰는 형태입니다. 체크리스트 항목 자체는 들어가지 않고 개수만 들어갑니다.

```json
{
  "id": "t6",
  "projectId": "p1",
  "title": "API 연동",
  "label": "back",
  "group": "dev",
  "status": "progress",
  "priority": "high",
  "assigneeId": "u2",
  "participantIds": ["u3", "u1"],
  "startDate": "2026-12-03",
  "endDate": "2026-12-04",
  "expectedEndDate": "2026-12-06",
  "boardOrder": 2048,
  "dependsOn": ["t5"],
  "checklistDone": 2,
  "checklistTotal": 6,
  "progress": 33,
  "delayDays": 2,
  "isDelayed": true,
  "updatedAt": "2026-12-06T09:00:00+09:00"
}
```

| 필드 | 설명 |
|---|---|
| `endDate` | 계획 종료일 (칸반 카드·대시보드의 마감) |
| `expectedEndDate` | 지연돼서 늘어난 예상 종료일. 간트의 빨간 점선 구간. 지연이 아니면 `null` |
| `boardOrder` | 칸반 열 안의 순서. 작은 값이 위. 정수 또는 실수 (아래 [6.6 이동](#66-task-이동-칸반-끌어-옮기기) 참고) |
| `dependsOn` | 선행 Task ID 목록. 간트에서 화살표로 그림 |

### 1.6 TaskDetail (상세용)

`Task` 요약의 모든 필드에 아래를 더합니다.

```json
{
  "...": "Task 요약 필드 전부",
  "description": "",
  "checklist": [ChecklistItem, "..."],
  "createdBy": "u1",
  "createdAt": "2026-12-01T10:00:00+09:00"
}
```

### 1.7 ChecklistItem

```json
{
  "id": "c14",
  "taskId": "t8",
  "text": "로그인 API 연결",
  "done": false,
  "dueDate": "2026-12-07",
  "assigneeId": "u2",
  "order": 4,
  "doneAt": null,
  "doneBy": null
}
```

### 1.8 Activity

Task 상세의 "활동" 영역입니다. 시스템 이벤트와 댓글을 한 목록으로 받습니다.

```json
{
  "id": "a2",
  "taskId": "t8",
  "type": "assignee_changed",
  "actorId": "u2",
  "text": "박민수 님이 '로그인 API 연결' 담당자로 지정됨",
  "createdAt": "2026-12-06T08:13:00+09:00",
  "comment": null
}
```

| `type` | 의미 |
|---|---|
| `created` | Task 생성 |
| `status_changed` | 상태 변경 (칸반 이동 포함) |
| `assignee_changed` | 담당자 변경 (Task 또는 체크리스트 항목) |
| `date_changed` | 기간 변경 (간트) |
| `checklist_done` / `checklist_undone` | 체크리스트 체크/해제 |
| `comment` | 댓글. `comment` 필드에 `{ "body": "...", "mentions": ["u3"] }` |

`text`는 서버가 만들어 주는 표시용 문장입니다. "2시간 전" 같은 상대 시각은 프런트가 `createdAt`으로 계산합니다.

---

## 2. 인증 Auth

### 2.1 로그인 — P0

`POST /auth/login` · 인증 불필요

계정은 관리자 초대로만 만들어지므로 회원가입 API는 없습니다.

요청
```json
{ "email": "haneul@example.com", "password": "********", "remember": true }
```

| 필드 | 필수 | 검증 |
|---|---|---|
| `email` | ✓ | 이메일 형식, 앞뒤 공백 제거, 소문자로 비교 |
| `password` | ✓ | 1자 이상 |
| `remember` | | 기본 `false`. `true`면 refresh token 쿠키를 30일 유지, `false`면 세션 쿠키 |

응답 `200`
```json
{
  "accessToken": "eyJ...",
  "expiresIn": 900,
  "user": { "id": "u1", "name": "김하늘", "email": "haneul@example.com", "job": "PM", "color": "#6366F1" }
}
```

오류
| 상태 | code | 화면 |
|---|---|---|
| 401 | `INVALID_CREDENTIALS` | 비밀번호 칸 아래 "이메일 또는 비밀번호가 올바르지 않아요". 이메일이 없는지 비밀번호가 틀린지 구분하지 않음 |
| 429 | `RATE_LIMITED` | 5분에 10회 넘게 실패하면 |

### 2.2 토큰 갱신 — P0

`POST /auth/refresh` · refresh token 쿠키로 인증

응답 `200` `{ "accessToken": "eyJ...", "expiresIn": 900 }`
오류 `401 REFRESH_INVALID` → 프런트는 로그인 화면으로 보냄

### 2.3 로그아웃 — P0

`POST /auth/logout` → `204`. refresh token을 무효화하고 쿠키를 지웁니다.

### 2.4 비밀번호 찾기 — P1

`POST /auth/password-reset` · 인증 불필요

요청 `{ "email": "haneul@example.com" }`
응답 `202` (이메일이 있든 없든 같은 응답)

### 2.5 관리자에게 초대 요청 — P1

로그인 화면 하단 "계정이 없나요? 관리자에게 초대 요청".

`POST /access-requests` · 인증 불필요

요청 `{ "email": "new@company.com", "name": "홍길동", "message": "디자인팀 합류 예정입니다" }`
응답 `202`. 워크스페이스 관리자에게 알림을 보냅니다.

### 2.6 SSO 로그인 — P2

`GET /auth/sso/start?redirect=/dashboard` → IdP로 `302`. 콜백 후 `/login?sso=ok`로 돌아오면 프런트가 `POST /auth/refresh`로 토큰을 받습니다. 사용할 IdP는 백엔드에서 정해 주세요.

---

## 3. 내 정보 · 워크스페이스 사용자

### 3.1 내 정보 — P0

`GET /me`

응답 `200`
```json
{
  "user": { "id": "u1", "name": "김하늘", "email": "haneul@example.com", "job": "PM", "color": "#6366F1" },
  "workspace": { "id": "w1", "name": "Mento", "myRole": "admin" }
}
```

`workspace.myRole`은 워크스페이스 단위 역할입니다 (`admin` · `member`). 워크스페이스 관리자만 프로젝트를 만들고 LLM 설정을 바꿀 수 있습니다 ([17. 결정 사항](#17-결정-사항-기존-확인-요청에-대한-답) 1번).

### 3.2 내 정보 수정 — P2

`PATCH /me` 요청 `{ "name": "김하늘", "job": "PM" }` → `200` User

### 3.3 워크스페이스 사용자 목록 — P0

팀원 관리의 "전체 팀원" 탭, 새 프로젝트 모달의 팀원 검색·추천에서 씁니다.

`GET /users?q=김&excludeProjectId=p1`

| 쿼리 | 설명 |
|---|---|
| `q` | 이름 또는 이메일 부분 일치 (대소문자 무시) |
| `excludeProjectId` | 이 프로젝트 멤버는 빼고 보냄 (모달의 "추천"·검색 결과용) |

응답 `200`
```json
{
  "items": [
    { "id": "u1", "name": "김하늘", "email": "haneul@example.com", "job": "PM", "color": "#6366F1", "projectCount": 4 }
  ]
}
```

`projectCount`: 참여 중인 프로젝트 수 (전체 팀원 탭의 "참여 프로젝트" 열).

---

## 4. 프로젝트

### 4.1 프로젝트 목록 — P0

좌측 메뉴(모바일은 상단) 프로젝트 선택기. **내가 멤버인 프로젝트만** 보냅니다.

`GET /projects?q=고객`

응답 `200`
```json
{ "items": [Project, "..."] }
```

정렬: `lastOpenedAt` 최신순, 연 적 없는 프로젝트는 이름순으로 뒤에. 프런트가 앞의 3개를 "최근", 나머지를 "전체 프로젝트"로 나눕니다.

### 4.2 프로젝트 만들기 — P0

새 프로젝트 모달 "프로젝트 만들기".

`POST /projects` · 권한: 워크스페이스 `admin`

요청
```json
{
  "name": "결제 시스템 고도화",
  "description": "",
  "startDate": "2026-12-14",
  "endDate": "2027-02-26",
  "color": "#0EA5E9",
  "members": [
    { "userId": "u1", "role": "admin" },
    { "userId": "u2", "role": "manager" },
    { "userId": "u3", "role": "member" }
  ]
}
```

| 필드 | 필수 | 검증 |
|---|---|---|
| `name` | ✓ | 앞뒤 공백 제거 후 1~50자. 워크스페이스 안에서 이름이 같아도 허용 |
| `description` | | 0~500자 |
| `startDate`, `endDate` | ✓ | `startDate <= endDate` |
| `color` | ✓ | `#RRGGBB`. 시안 프리셋: `#6366F1` `#0EA5E9` `#10B981` `#F59E0B` `#EC4899` `#8B5CF6` |
| `members` | | 같은 `userId`가 두 번 나오면 400. **만드는 사람은 목록에 없어도 자동으로 `admin`** |

응답 `201` Project (`myRole: "admin"`). 만든 사람의 `lastOpenedAt`을 지금으로 기록해 주세요 (선택기 맨 위에 보이도록).

새 프로젝트의 역할별 권한은 [11.4 기본 권한표](#114-기본-권한표)로 초기화합니다.

### 4.3 프로젝트 상세 — P0

`GET /projects/{projectId}` → `200` Project

### 4.4 프로젝트 수정 — P2

`PATCH /projects/{projectId}` · 권한 `project.edit`
요청: 4.2의 `name` `description` `startDate` `endDate` `color` 중 바꿀 것만 → `200` Project

### 4.5 프로젝트 열기 기록 — P0

선택기에서 프로젝트를 고를 때마다 호출합니다.

`POST /projects/{projectId}/open` → `204`. 호출한 사람의 `lastOpenedAt`을 지금으로 갱신합니다.

### 4.6 프로젝트 보관 · 삭제 — P2

`POST /projects/{projectId}/archive` → `204` · 권한 `project.archive`
`DELETE /projects/{projectId}` → `204` · 권한 `project.archive`. 보관된 프로젝트만 삭제할 수 있습니다.

---

## 5. 대시보드

### 5.1 대시보드 요약 — P0

`GET /projects/{projectId}/dashboard?weekStart=2026-11-30` · 권한 `view.boards`

| 쿼리 | 설명 |
|---|---|
| `weekStart` | 기준 주의 월요일. 생략하면 이번 주 |

응답 `200`
```json
{
  "period": { "weekStart": "2026-11-30", "weekEnd": "2026-12-06", "label": "12월 1주차" },
  "stats": {
    "total": 48,
    "done": 21,
    "progress": 17,
    "review": 4,
    "todo": 10,
    "donePercent": 44,
    "dueThisWeek": 9,
    "dueToday": 1,
    "delayed": 2
  },
  "memberProgress": [
    { "userId": "u1", "name": "김하늘", "job": "PM", "color": "#6366F1", "progress": 72 }
  ],
  "upcomingTasks": [Task, "..."]
}
```

| 값 | 계산 (시안 기준 제안) |
|---|---|
| `stats.progress` | 상태가 `progress`인 Task 수 |
| `stats.review` | 상태가 `review`인 수. "검토 대기 N"으로 표시 |
| `stats.todo` | `total − done − progress` (검토는 진행 중에 포함된 숫자로 시안에 표시됨. 다르게 정의하면 알려주세요) |
| `stats.donePercent` | `done ÷ total × 100` 반올림 |
| `stats.dueThisWeek` | 완료되지 않았고 `endDate`가 이번 주 안인 Task 수 |
| `stats.dueToday` | 그중 `endDate`가 오늘인 수 |
| `stats.delayed` | `isDelayed`인 Task 수 |
| `memberProgress` | 뷰어와 초대 대기를 뺀 멤버. 값 = **그 사람이 담당하고 마감이 이번 주인 체크리스트 항목 중 완료한 비율**. 이번 주 항목이 없으면 `0` |
| `upcomingTasks` | 상태가 `progress` 또는 `review`인 Task, 최대 4건. 정렬: `progress` 먼저 → 지연 안 된 것 먼저 → 지연 일수 큰 순 → `endDate` 빠른 순 |

---

## 6. Task

### 6.1 Task 목록 — P0

칸반, 간트, 지연 계산에 씁니다.

`GET /projects/{projectId}/tasks` · 권한 `view.boards`

| 쿼리 | 설명 |
|---|---|
| `status` | 여러 개는 쉼표로 (`todo,progress`) |
| `memberId` | 담당자 **또는** 참여자가 이 사람인 Task (칸반 "전체 팀원" 필터) |
| `label` | `TaskLabel` |
| `from`, `to` | 기간이 이 구간과 겹치는 Task (`startDate <= to` 이고 `(expectedEndDate ?? endDate) >= from`). 칸반 "이번 주" 필터, 간트 표시 범위 |

응답 `200` `{ "items": [Task, "..."] }`. 정렬: `boardOrder` 오름차순.

### 6.2 Task 상세 — P0

`GET /tasks/{taskId}` · 권한 `view.boards` → `200` TaskDetail

### 6.3 Task 만들기 — P1

칸반 "+ 새 Task", "+ Task 추가", 모바일 + 버튼.

`POST /projects/{projectId}/tasks` · 권한 `task.create`

요청
```json
{
  "title": "결제 화면 개발",
  "label": "front",
  "status": "todo",
  "priority": "medium",
  "assigneeId": "u3",
  "participantIds": [],
  "startDate": "2026-12-09",
  "endDate": "2026-12-12",
  "description": "",
  "checklist": [{ "text": "UI 마크업", "dueDate": "2026-12-10", "assigneeId": "u3" }]
}
```

| 필드 | 필수 | 검증 |
|---|---|---|
| `title` | ✓ | 1~100자 |
| `label` | ✓ | `TaskLabel` |
| `status` | | 기본 `todo` |
| `priority` | | 기본 `medium` |
| `assigneeId` | ✓ | 이 프로젝트의 멤버(초대 대기·뷰어 제외) |
| `participantIds` | | 멤버여야 함, 담당자와 겹치면 무시 |
| `startDate`, `endDate` | ✓ | `startDate <= endDate` |
| `checklist[].assigneeId` | | 생략하면 Task 담당자 |
| `checklist[].dueDate` | | 생략하면 `endDate` |

응답 `201` TaskDetail. 새 카드는 해당 열 맨 아래로 (`boardOrder` = 그 열의 최대값 + 1024).

### 6.4 Task 수정 — P0 (상태) / P1 (나머지)

Task 상세 드로어의 상태 드롭다운, 간트의 기간 변경, 담당자·참여자·우선순위 변경.

`PATCH /tasks/{taskId}`

요청 (바꿀 필드만)
```json
{ "status": "review" }
```
```json
{ "startDate": "2026-12-05", "endDate": "2026-12-09", "expectedEndDate": null }
```

| 필드 | 필요한 권한 |
|---|---|
| `status` | 내가 담당자·참여자면 `task.editOwn`, 아니면 `task.editAll` |
| `title` `label` `priority` `description` `assigneeId` `participantIds` | 위와 같음 |
| `startDate` `endDate` `expectedEndDate` | `project.gantt` |

- `expectedEndDate`는 `endDate`보다 늦어야 하고, `null`을 보내면 지연 연장을 없앱니다.
- 상태를 `done`으로 바꿔도 체크리스트는 자동으로 체크하지 않습니다 (진행률은 체크리스트 기준 그대로).

응답 `200` Task (요약). 상태·담당자·기간이 바뀌면 활동 기록을 남겨 주세요.

### 6.5 Task 삭제 — P2

`DELETE /tasks/{taskId}` · 권한 `task.delete` → `204`. 이 Task를 선행으로 가진 다른 Task의 `dependsOn`에서도 빠져야 합니다.

### 6.6 Task 이동 (칸반 끌어 옮기기) — P0

데스크톱은 카드를 다른 열로 끌어 놓고, 모바일은 카드를 길게 눌러 단계를 고릅니다.

`POST /tasks/{taskId}/move` · 권한은 6.4의 `status`와 같음

요청
```json
{ "status": "review", "beforeTaskId": null, "afterTaskId": "t7" }
```

| 필드 | 설명 |
|---|---|
| `status` | 옮길 열 |
| `afterTaskId` | 이 카드 **바로 아래**에 놓음. `null`이면 맨 위 |
| `beforeTaskId` | 이 카드 **바로 위**에 놓음. 둘 다 `null`이면 열 맨 아래 (현재 프런트 동작) |

응답 `200` Task (새 `status`, `boardOrder` 포함). `boardOrder`는 서버가 앞뒤 카드 값의 중간으로 정하고, 간격이 너무 좁아지면 그 열을 다시 번호 매겨 주세요.

### 6.7 내 작업 — P0

좌측 메뉴 "내 작업"(배지 숫자 포함), 모바일 ☰ 드로어.

`GET /projects/{projectId}/my-tasks`

응답 `200` `{ "items": [Task, "..."], "count": 5 }`
- 대상: 완료가 아니고, 내가 담당자이거나 참여자인 Task
- 정렬: `(expectedEndDate ?? endDate)` 빠른 순
- 메뉴 배지는 `count`를 씁니다

---

## 7. 체크리스트

Task의 진행률은 체크리스트로만 정해지므로, 체크리스트를 바꾸는 응답에는 **항상 바뀐 Task 진행률**을 함께 보내 주세요. 그래야 드로어 뒤의 칸반 카드와 대시보드가 바로 갱신됩니다.

공통 응답의 `task` 부분:
```json
"task": { "id": "t8", "checklistDone": 4, "checklistTotal": 5, "progress": 80, "delayDays": 0, "isDelayed": false, "updatedAt": "..." }
```

권한: 내가 Task 담당자·참여자면 `task.checklist`, 아니면 `task.editAll`도 함께 필요합니다. 단, **체크/해제만은 그 항목의 담당자라면 언제나 할 수 있게** 해 주세요 (멤버가 자기 항목을 체크하는 경우).

### 7.1 항목 추가 — P0

`POST /tasks/{taskId}/checklist`

요청 `{ "text": "에러 메시지 처리", "dueDate": "2026-12-08", "assigneeId": "u3" }`

| 필드 | 필수 | 기본값 |
|---|---|---|
| `text` | ✓ | 1~200자 |
| `dueDate` | | Task의 `expectedEndDate ?? endDate` |
| `assigneeId` | | Task 담당자 |

응답 `201` `{ "item": ChecklistItem, "task": {...} }`. 새 항목은 맨 아래.

### 7.2 항목 수정 · 체크 — P0

`PATCH /tasks/{taskId}/checklist/{itemId}`

요청 (바꿀 필드만) `{ "done": true }` 또는 `{ "text": "...", "dueDate": "...", "assigneeId": "..." }`
응답 `200` `{ "item": ChecklistItem, "task": {...} }`

### 7.3 항목 삭제 — P1

`DELETE /tasks/{taskId}/checklist/{itemId}` → `200` `{ "task": {...} }`

### 7.4 순서 바꾸기 — P1

체크리스트 항목 왼쪽의 끌기 손잡이.

`PUT /tasks/{taskId}/checklist/order`
요청 `{ "itemIds": ["c11", "c12", "c14", "c13", "c15"] }` (해당 Task의 항목 전부)
응답 `200` `{ "items": [ChecklistItem, "..."] }`. 목록이 실제 항목과 다르면 `400 VALIDATION_ERROR`.

---

## 8. 활동 · 댓글

### 8.1 활동 목록 — P0

`GET /tasks/{taskId}/activities?cursor=&limit=20` · 권한 `view.boards`

응답 `200` `{ "items": [Activity, "..."], "nextCursor": null }`. 최신순.

### 8.2 댓글 쓰기 — P1

Task 상세 하단 "댓글 입력... (@로 팀원 언급)".

`POST /tasks/{taskId}/comments` · 권한 `view.boards` (뷰어도 댓글 가능, 다르게 원하면 알려주세요)

요청 `{ "body": "@정다온 API 스펙 공유드려요", "mentions": ["u3"] }`

| 필드 | 검증 |
|---|---|
| `body` | 1~2000자 |
| `mentions` | 프로젝트 멤버 ID. 언급된 사람에게 알림 생성 |

응답 `201` Activity (`type: "comment"`)

### 8.3 댓글 수정 · 삭제 — P2

`PATCH /comments/{activityId}` `{ "body": "..." }` → `200` Activity (본인만)
`DELETE /comments/{activityId}` → `204` (본인 또는 매니저 이상)

---

## 9. 마일스톤 · 선행 관계 (간트)

### 9.1 마일스톤 목록 — P0

간트의 검은 마름모 ("마일스톤 (릴리즈)"). 지금 프런트는 Task 필드로 임시 처리하고 있어서, 별도 자원으로 받으면 그에 맞게 바꾸겠습니다.

`GET /projects/{projectId}/milestones` · 권한 `view.boards`

응답 `200`
```json
{ "items": [{ "id": "m1", "name": "릴리즈", "date": "2026-12-14", "group": "qa" }] }
```

`group`: 그 마일스톤을 그릴 간트 그룹 행. `null`이면 차트 맨 아래.

### 9.2 마일스톤 만들기 · 수정 · 삭제 — P2

`POST /projects/{projectId}/milestones` `{ "name", "date", "group" }` → `201`
`PATCH /milestones/{id}` → `200` · `DELETE /milestones/{id}` → `204`
권한 `project.gantt`

### 9.3 선행 관계 추가 · 삭제 — P2

간트 화살표 ("선행 관계"). 목록은 Task의 `dependsOn`으로 받습니다.

`POST /tasks/{taskId}/dependencies` `{ "dependsOnTaskId": "t5" }` → `200` Task
`DELETE /tasks/{taskId}/dependencies/{dependsOnTaskId}` → `200` Task
권한 `project.gantt`. 순환이 생기면 `422 DEPENDENCY_CYCLE`.

---

## 10. 프로젝트 멤버 · 초대 · 팀원 일정

### 10.1 멤버 목록 — P0

팀원 관리 "프로젝트 멤버" 탭, 대시보드 팀원별 진행률, 칸반 필터·아바타, 권한 화면의 역할별 인원.

`GET /projects/{projectId}/members?q=&role=` · 권한 `view.boards`

| 쿼리 | 설명 |
|---|---|
| `q` | 이름·이메일 부분 일치 |
| `role` | `Role` 하나 ("모든 역할" 필터) |

응답 `200`
```json
{
  "items": [ProjectMember, "..."],
  "summary": { "memberCount": 6, "invitedCount": 1 }
}
```

- 초대 대기 행도 함께 보냅니다 (`status: "invited"`).
- 정렬: `admin` → `manager` → `member` → `viewer`, 같은 역할은 이름순, 초대 대기는 맨 아래.
- `summary`는 제목 아래 "멤버 6명 · 초대 대기 1명"에 씁니다.

### 10.2 기존 사용자 할당 — P1

전체 팀원 탭의 "+ 할당", 모달의 팀원 추가.

`POST /projects/{projectId}/members` · 권한 `member.invite`
요청 `{ "userId": "u4", "role": "member" }`
응답 `201` ProjectMember. 이미 멤버면 `409 ALREADY_MEMBER`.

### 10.3 역할 변경 — P0

팀원 표의 역할 배지(▾) 드롭다운.

`PATCH /projects/{projectId}/members/{memberKey}` · 권한 `member.role`

`memberKey`: 가입한 사람은 `userId`, 초대 대기는 `invitationId`.

요청 `{ "role": "manager" }`
응답 `200` ProjectMember

규칙
| 경우 | 응답 |
|---|---|
| 프로젝트의 마지막 `admin`을 다른 역할로 바꿈 | `422 LAST_ADMIN` |
| `admin`으로 올리거나 `admin`을 내림 | 호출한 사람이 `admin`이어야 함, 아니면 `403` |

> 참고: 기본 권한표에서 `member.role`은 관리자만 켜져 있습니다. 매니저에게 이 권한을 켜도 관리자 지정·해제는 관리자만 할 수 있게 해 주세요.

### 10.4 멤버 제외 — P1

팀원 행의 "⋯" 메뉴.

`DELETE /projects/{projectId}/members/{memberKey}` · 권한 `member.remove` → `204`
- 마지막 `admin`이면 `422 LAST_ADMIN`
- 그 사람이 담당한 Task는 그대로 두고, 응답 헤더 또는 본문에 담당 Task 수를 알려주면 프런트가 경고를 띄우겠습니다: `200 { "orphanedTaskCount": 3 }` (이 경우 `204` 대신 `200`)

### 10.5 초대 (가입 전 이메일) — P1

"+ 팀원 추가" 버튼.

`POST /projects/{projectId}/invitations` · 권한 `member.invite`

요청 `{ "email": "yoon@example.com", "role": "member" }`

응답 `201` ProjectMember (`status: "invited"`, `userId: null`)
- 이미 가입한 이메일이면 초대 대신 바로 할당하고 `201` + `status: "active"`
- 이미 초대 대기면 `409 ALREADY_INVITED`
- 초대 메일 링크로 가입하면 그 사람이 지정 역할로 프로젝트에 들어갑니다

### 10.6 초대 재전송 · 취소 — P1

`POST /projects/{projectId}/invitations/{invitationId}/resend` → `200` ProjectMember (`invitedAt` 갱신). 같은 초대는 10분에 한 번만, 넘으면 `429`.
`DELETE /projects/{projectId}/invitations/{invitationId}` → `204`

### 10.7 이번 주 팀원 일정 — P0

팀원 관리 아래 "이번 주 팀원 일정" 표.

`GET /projects/{projectId}/schedule/weekly?weekStart=2026-12-07` · 권한 `view.schedule`

응답 `200`
```json
{
  "weekStart": "2026-12-07",
  "days": [
    { "date": "2026-12-07", "label": "월 7" },
    { "date": "2026-12-08", "label": "화 8" },
    { "date": "2026-12-09", "label": "수 9" },
    { "date": "2026-12-10", "label": "목 10" },
    { "date": "2026-12-11", "label": "금 11" }
  ],
  "rows": [
    {
      "userId": "u5",
      "cells": [
        { "date": "2026-12-07", "taskCount": null, "vacation": true },
        { "date": "2026-12-09", "taskCount": 3, "vacation": false }
      ]
    }
  ],
  "heavyThreshold": 4
}
```

| 값 | 설명 |
|---|---|
| `days` | 평일 5일 |
| `cells` | `days`와 같은 순서, 같은 개수 |
| `taskCount` | 그날 기간에 걸쳐 있는(`startDate <= 그날 <= expectedEndDate ?? endDate`) 완료 안 된 담당 Task 수. 0이면 `null` ("–" 표시) |
| `vacation` | 그날 휴가면 `true` (연속된 휴가는 프런트가 한 칸으로 합침) |
| `heavyThreshold` | 이 값 이상이면 빨간 칸 ("4건 이상") |

> 휴가 데이터는 `/me/absences`(관리자는 `/users/{id}/absences`)에서 옵니다. [17. 결정 사항](#17-결정-사항-기존-확인-요청에-대한-답) 3번.

---

## 11. 권한

### 11.1 역할별 권한표 조회 — P0

권한 관리 화면.

`GET /projects/{projectId}/permissions` · 권한: 프로젝트 멤버면 누구나 조회 가능

응답 `200`
```json
{
  "roles": [
    { "role": "admin", "label": "관리자", "description": "모든 권한 · 변경 불가", "memberCount": 1, "locked": true },
    { "role": "manager", "label": "매니저", "description": "일정·Task 전체 관리", "memberCount": 1, "locked": false },
    { "role": "member", "label": "멤버", "description": "담당 Task 작업", "memberCount": 4, "locked": false },
    { "role": "viewer", "label": "뷰어", "description": "조회만 가능 · 외부 협력자", "memberCount": 1, "locked": false }
  ],
  "definitions": [
    { "id": "member.invite", "group": "팀원", "label": "팀원 추가·초대" }
  ],
  "matrix": {
    "member.invite": { "admin": true, "manager": true, "member": false, "viewer": false }
  },
  "updatedAt": "2026-12-01T10:00:00+09:00",
  "updatedBy": "u1"
}
```

- `memberCount`는 **초대 대기도 포함**합니다 (시안의 "멤버 4명 · 초대 대기 1").
- `definitions`의 순서대로 화면에 그리고, `group`이 바뀌는 곳에 구분 행을 넣습니다.

### 11.2 권한표 저장 — P0

"변경사항 저장" 버튼. 프런트가 바뀐 칸을 표시하다가 한 번에 저장합니다.

`PUT /projects/{projectId}/permissions` · 권한 `member.role`

요청
```json
{
  "matrix": { "view.schedule": { "admin": true, "manager": true, "member": true, "viewer": false } },
  "baseUpdatedAt": "2026-12-01T10:00:00+09:00"
}
```

| 규칙 | |
|---|---|
| `matrix` | 바뀐 권한 행만 보내도 되고 전체를 보내도 됨. 보낸 행은 네 역할 값을 모두 포함 |
| 관리자 열 | 항상 `true`로 저장 (`false`가 와도 무시) |
| 모르는 권한 ID | `400 VALIDATION_ERROR` |
| 다른 사람이 먼저 저장함 | `409 CONFLICT`, 본문에 최신 권한표를 넣어 주면 프런트가 다시 그림 |

응답 `200` 11.1과 같은 형식 (최신 값)

### 11.3 내 권한 — P0

프런트가 버튼을 숨기거나 막을 때 씁니다 (예: 뷰어에게 "+ 새 Task" 숨김). 프로젝트를 바꿀 때마다 호출합니다.

`GET /projects/{projectId}/me/permissions`

응답 `200`
```json
{ "role": "member", "permissions": ["task.create", "task.editOwn", "task.checklist", "view.boards", "view.schedule"] }
```

### 11.4 기본 권한표

새 프로젝트를 만들 때 이 값으로 시작합니다 (시안 그대로).

| 그룹 | 권한 ID | 이름 | 관리자 | 매니저 | 멤버 | 뷰어 |
|---|---|---|:-:|:-:|:-:|:-:|
| 팀원 | `member.invite` | 팀원 추가·초대 | ✓ | ✓ | | |
| | `member.remove` | 팀원 제외 | ✓ | ✓ | | |
| | `member.role` | 역할·권한 변경 | ✓ | | | |
| 프로젝트 | `project.edit` | 프로젝트 정보 수정 | ✓ | ✓ | | |
| | `project.archive` | 프로젝트 보관·삭제 | ✓ | | | |
| | `project.gantt` | 간트 일정 수정 | ✓ | ✓ | | |
| Task | `task.create` | Task 생성 | ✓ | ✓ | ✓ | |
| | `task.editOwn` | 담당 Task 수정·상태 변경 | ✓ | ✓ | ✓ | |
| | `task.editAll` | 모든 Task 수정 | ✓ | ✓ | | |
| | `task.delete` | Task 삭제 | ✓ | ✓ | | |
| | `task.checklist` | 체크리스트 편집 | ✓ | ✓ | ✓ | |
| 조회 | `view.boards` | 대시보드·칸반·간트 조회 | ✓ | ✓ | ✓ | ✓ |
| | `view.schedule` | 팀원 일정 조회 | ✓ | ✓ | ✓ | ✓ |

### 11.5 역할 추가 — P2

권한 화면의 "+ 역할 추가" 버튼. 사용자 정의 역할이 필요하면 `Role`이 열거형에서 ID로 바뀌어야 해서 모델 변경이 큽니다. 1차에서는 버튼을 숨기고 진행하겠습니다.

---

## 12. 검색 · 알림

### 12.1 통합 검색 — P1

헤더 검색창 "Task, 팀원 검색...".

`GET /search?q=로그인&projectId=p1&limit=10`

| 쿼리 | 설명 |
|---|---|
| `q` | 2자 이상, 아니면 400 |
| `projectId` | 생략하면 내가 속한 모든 프로젝트 |

응답 `200`
```json
{
  "tasks": [{ "id": "t8", "projectId": "p1", "projectName": "모바일 앱 리뉴얼", "title": "로그인 화면 개발", "status": "progress", "assigneeId": "u3" }],
  "users": [{ "id": "u3", "name": "정다온", "email": "daon@example.com", "color": "#0EA5E9" }]
}
```

### 12.2 알림 목록 — P1

헤더·모바일 상단의 종 아이콘 (빨간 점 = 안 읽은 알림 있음).

`GET /notifications?unreadOnly=false&cursor=&limit=20`

응답 `200`
```json
{
  "items": [
    {
      "id": "n1",
      "type": "task_delayed",
      "projectId": "p1",
      "taskId": "t6",
      "actorId": null,
      "text": "'API 연동'이 2일 지연됐어요",
      "createdAt": "2026-12-06T09:00:00+09:00",
      "readAt": null
    }
  ],
  "nextCursor": null,
  "unreadCount": 3
}
```

`type`: `mention` · `assigned` · `task_delayed` · `due_today` · `invited` · `agent_nudge` (Agent의 "담당자에게 알림").

### 12.3 안 읽은 수 — P1

`GET /notifications/unread-count` → `200` `{ "unreadCount": 3 }`. 빨간 점 표시용으로 화면 이동 때마다 호출합니다. (실시간이 필요하면 13.4의 SSE에 함께 실어도 됩니다.)

### 12.4 읽음 처리 — P1

`POST /notifications/read` 요청 `{ "ids": ["n1"] }` 또는 `{ "all": true }` → `204`

---

## 13. Agent

Agent 서비스는 별도 컨테이너지만, 프런트는 **API 서버 한 곳만** 호출하도록 API 서버가 중계해 주세요 (인증·권한·프로젝트 범위를 API 서버에서 확인). 프런트 코드는 `AgentClient` 인터페이스(`src/api/agent.ts`) 하나만 바꾸면 되도록 되어 있습니다.

Agent는 항상 **선택한 프로젝트 기준**으로 답합니다.

### 13.1 대화 목록 · 대화 내역 — P0

Agent는 **여러 턴 대화**를 기억합니다(단기 기억 = 대화 기록). 대화는 **사용자별 · 프로젝트별**로 따로 있고, 프로젝트를 바꾸면 그 프로젝트에서 가장 최근 대화를 보여 줍니다. 패널 헤더에 "새 대화" 버튼과 대화 목록 드롭다운이 있습니다.

| 메서드 | 경로 | 설명 |
|---|---|---|
| `GET` | `/projects/{projectId}/agent/conversations` | 내 대화 목록, 최근 순 `[{ "id", "projectId", "title", "lastMessageAt" }]` |
| `POST` | `/projects/{projectId}/agent/conversations` | 새 대화 `201` Conversation (`title`: "새 대화", 첫 메시지 뒤 서버가 제목 갱신) |
| `GET` | `/agent/conversations/{conversationId}` | 대화 하나 (기억의 출처를 열 때). 내 대화가 아니면 `403 FORBIDDEN` |
| `GET` | `/projects/{projectId}/agent/conversations/{conversationId}/messages?cursor=&limit=30` | 대화 내역 `{ "items": [AgentMessage], "nextCursor" }` (페이지 안은 오래된 것 → 최신, `nextCursor`는 더 오래된 쪽). 패널 맨 위로 스크롤하면 다음 페이지를 불러와 앞에 붙입니다 |
| `GET` | `/projects/{projectId}/agent/messages` | **호환용**: 가장 최근 대화의 내역 |

대화 기록은 90일 보관합니다.

AgentMessage
```json
{
  "id": "m3",
  "role": "agent",
  "content": "지연된 task가 2건 있어요.",
  "createdAt": "2026-12-06T10:13:00+09:00",
  "tasks": [
    { "taskId": "t6", "title": "API 연동", "assigneeId": "u2", "badge": "D+2" },
    { "taskId": "t10", "title": "QA 시나리오 작성", "assigneeId": "u5", "badge": "D+1" }
  ],
  "actions": [
    { "id": "act_1", "type": "notify_assignees", "label": "담당자에게 알림" },
    { "id": "act_2", "type": "propose_reschedule", "label": "일정 조정 제안" }
  ],
  "model": "gpt-4o-mini"
}
```

| 필드 | 설명 |
|---|---|
| `role` | `agent` · `user` |
| `tasks` | 답변에 붙는 Task 카드 (말풍선 안 흰 상자). 없으면 `[]` |
| `actions` | 말풍선 아래 버튼. 없으면 `[]` |
| `model` | 답변한 모델 ID. 사용자 메시지는 `null` |
| `usedMemoryIds` | 이 답변이 참고한 장기 기억 id (없으면 `[]`). 말풍선 아래 "기억 2개 참고" → 누르면 목록 팝오버 (13.4 `GET /agent/memories?ids=`) |

### 13.2 메시지 보내기 — P0

`POST /projects/{projectId}/agent/conversations/{conversationId}/messages` · 권한 `view.boards`
(호환용 `POST /projects/{projectId}/agent/messages` 는 가장 최근 대화로 보냅니다)

요청 `{ "content": "이번 주 지연된 task 알려줘" }` (1~2000자)

응답은 **SSE** (`Accept: text/event-stream`, 17장 5번 결정)입니다.
```
event: user_message
data: {AgentMessage}

event: tool
data: {"name": "search_tasks", "status": "start", "label": "Task 검색 중…"}

event: tool
data: {"name": "search_tasks", "status": "end"}

event: delta
data: {"text": "지연된 task가 "}

event: delta
data: {"text": "2건 있어요."}

event: done
data: {"message": AgentMessage, "conversation": {"id", "title", "lastMessageAt"}}   ← tasks, actions, usedMemoryIds가 채워진 최종본

event: error
data: {"code": "LLM_UNAVAILABLE", "message": "모델 서버에 연결할 수 없어요"}
```

`tool` 이벤트: 도구가 실행되는 동안 "입력 중" 점 옆에 짧은 상태 줄을 보여 줍니다. `label`이 없으면 프런트가 이름으로 바꿉니다 (`search_tasks` → "Task 검색 중…", `get_members` → "팀원 현황 확인 중…", `get_schedule` → "일정 확인 중…", `recall_memory` → "기억 확인 중…", `notify` → "알림 보내는 중…"). `end`가 오면 지웁니다.

오류
| 상태 | code | 화면 |
|---|---|---|
| 409 | `LLM_NOT_CONFIGURED` | 패널에 "설정 > LLM 에서 모델을 연결하세요" + 링크 |
| 502 | `LLM_UNAVAILABLE` | 말풍선에 오류 문구, 다시 보내기 가능 |
| 429 | `RATE_LIMITED` | |

### 13.3 제안 실행 — P1

말풍선 아래 버튼("담당자에게 알림", "일정 조정 제안" 등).

`POST /projects/{projectId}/agent/actions/{actionId}`

요청 `{ "confirm": false }`

- 일정을 바꾸는 제안(`propose_reschedule`)은 먼저 `confirm: false`로 호출해 바뀔 내용을 받고, 사용자가 확인하면 `confirm: true`로 다시 호출합니다.
- 알림처럼 되돌릴 필요가 없는 동작은 바로 실행해도 됩니다.

응답 `200`
```json
{
  "status": "needs_confirmation",
  "reply": AgentMessage,
  "changes": [{ "taskId": "t9", "field": "startDate", "from": "2026-12-10", "to": "2026-12-12" }]
}
```
`status`: `done` · `needs_confirmation` · `failed`. 실행 권한은 실제로 바뀌는 대상의 권한으로 검사합니다 (일정 변경은 `project.gantt`).

### 13.4 장기 메모리 — P1

Agent가 대화에서 선호 · 결정 · 반복되는 사실을 기억해 다음 답변에 참고합니다. 화면: 설정 > 메모리 (`/settings/memory`).

**범위**: 내 `user` 기억 + 지금 선택한 프로젝트의 `project` 기억. 프로젝트 기억은 그 프로젝트 멤버 모두의 답변에 쓰입니다.

Memory
```json
{
  "id": "m2",
  "scope": "project",
  "kind": "decision",
  "text": "릴리즈 마일스톤은 12.14로 고정",
  "projectId": "p1",
  "source": { "conversationId": "c2", "conversationTitle": "릴리즈 일정 맞출 수 있어?", "messageId": "c2-u", "createdAt": "2026-12-05T15:20:00+09:00" },
  "createdAt": "2026-12-05T15:20:00+09:00",
  "lastUsedAt": "2026-12-06",
  "canDelete": false
}
```

| 필드 | 설명 |
|---|---|
| `scope` | `user` (나만) · `project` |
| `kind` | `preference` 선호 · `decision` 결정 · `fact` 사실 |
| `source` | 기억이 생긴 대화. 내 대화면 "출처 · '<대화 제목>' 대화 · 12.05"(누르면 Agent 패널에서 그 대화를 엶). **내 대화가 아니면 `conversationId` · `conversationTitle` · `messageId`를 `null`로** 내려 주세요 (제목도 개인 내용일 수 있음). 화면은 "출처 · 팀원 대화 · 12.05" 일반 텍스트 |
| `canDelete` | 서버 계산: 내 `user` 기억은 `true`, `project` 기억은 그 프로젝트에서 `task.editAll` 권한(매니저 이상)이 있을 때만 `true` |

| 메서드 | 경로 | 설명 |
|---|---|---|
| `GET` | `/agent/memories?projectId=&scope=user\|project&cursor=&limit=20` | `{ "items": [Memory], "nextCursor", "counts": { "all", "user", "project" } }`. 정렬: `lastUsedAt` 최근 순 |
| `GET` | `/agent/memories?ids=m1,m4` | 답변이 참고한 기억 (`usedMemoryIds`) |
| `GET` | `/agent/memories/search?q=&projectId=&scope=&limit=20` | 같은 모양 (`counts`는 검색 결과 기준) |
| `DELETE` | `/agent/memories/{id}` | `204`. `canDelete`가 아니면 `403 FORBIDDEN`. 없는 id도 `204` |
| `GET` · `PUT` | `/settings/agent` | `{ "memoryEnabled": true, "updatedAt", "updatedBy" }`. `PUT`은 워크스페이스 관리자만, `baseUpdatedAt` 필요 |

- `memoryEnabled: false`: 새 기억을 만들지 않고, 저장된 기억도 답변에 쓰지 않습니다. 저장된 기억은 지우지 않습니다.
- 쓰지 않은 기억은 180일 뒤 정리합니다. 비밀번호 · API 키 · 개인정보는 기억하지 않습니다.
- 프런트는 삭제를 바로 화면에서 지우고 5초 동안 "되돌리기"를 보여 준 뒤 `DELETE`를 보냅니다 (되돌리면 요청하지 않음).

### 13.5 실시간 갱신 (선택) — P2

여러 사람이 같은 칸반을 볼 때 바로 반영되도록:
`GET /projects/{projectId}/events` (SSE) → `task.updated` · `task.moved` · `checklist.updated` · `member.updated` · `notification.created` 이벤트, `data`는 각 자원의 최신 값.

---

## 14. 설정 > LLM · 검색

Agent가 쓸 채팅 모델과 RAG용 임베딩 모델을 **워크스페이스 공통**으로 설정합니다. OpenAI 호환 API(`/chat/completions`, `/models`, `/embeddings`)를 쓰는 서버라면 공급자 상관없이 연결합니다 (OpenAI, Azure OpenAI, OpenRouter, Ollama, vLLM, LM Studio …).

권한: 조회는 워크스페이스 멤버 누구나(키는 숨김), 변경·테스트·모델 목록 조회는 워크스페이스 `admin`만.

### 14.1 설정 조회 — P0

`GET /settings/llm`

응답 `200`
```json
{
  "chat": {
    "provider": "openai",
    "baseUrl": "https://api.openai.com/v1",
    "hasApiKey": true,
    "apiKeyLast4": "3f9a",
    "model": "gpt-4o-mini",
    "temperature": 0.2,
    "maxTokens": 4096
  },
  "embedding": {
    "sameAsChat": true,
    "baseUrl": null,
    "hasApiKey": false,
    "apiKeyLast4": null,
    "model": "text-embedding-3-small",
    "dimension": 1536
  },
  "updatedAt": "2026-12-05T18:20:00+09:00",
  "updatedBy": { "id": "u1", "name": "김하늘" }
}
```

| 규칙 | |
|---|---|
| API 키 | **원문은 어떤 응답에도 넣지 않습니다.** 저장 시 암호화하고 `hasApiKey`, `apiKeyLast4`만 보냄 |
| admin이 아닌 사람 | `apiKeyLast4`도 `null`로 보냄 (키를 완전히 숨김) |
| 아직 설정 안 함 | `chat.baseUrl`·`chat.model`이 `null`. 프런트는 Agent 패널에 "설정 > LLM 에서 모델을 연결하세요"를 띄움 |
| `sameAsChat: true` | 임베딩 호출에 채팅의 `baseUrl`과 키를 씀. 이때 `embedding.baseUrl`·키 필드는 `null` |
| `provider` | 화면의 공급자 선택값: `openai` · `azure` · `openrouter` · `ollama` · `vllm` · `lmstudio` · `custom`. 서버 동작에는 영향 없고 화면 복원용 |

### 14.2 설정 저장 — P0

`PUT /settings/llm` · 권한 워크스페이스 `admin`

요청
```json
{
  "chat": {
    "provider": "openai",
    "baseUrl": "https://api.openai.com/v1",
    "apiKey": "sk-proj-....",
    "model": "gpt-4o-mini",
    "temperature": 0.2,
    "maxTokens": 4096
  },
  "embedding": {
    "sameAsChat": false,
    "baseUrl": "http://localhost:11434/v1",
    "apiKey": "",
    "model": "nomic-embed-text",
    "dimension": 768
  },
  "baseUpdatedAt": "2026-12-05T18:20:00+09:00"
}
```

| 필드 | 필수 | 검증 |
|---|---|---|
| `chat.baseUrl` | ✓ | `http://` 또는 `https://`로 시작. 끝의 `/`는 서버가 제거 |
| `chat.model` | ✓ | 1~200자 |
| `chat.apiKey` | | **키를 바꿀 때만 보냄.** 키가 없으면 기존 키 유지, `""`이면 기존 키 삭제 |
| `chat.temperature` | | 0~2, 기본 0.2 |
| `chat.maxTokens` | | 1~200000 정수, 기본 4096 |
| `embedding.sameAsChat` | ✓ | boolean |
| `embedding.baseUrl` | `sameAsChat`가 false일 때 ✓ | `chat.baseUrl`과 같은 규칙 |
| `embedding.apiKey` | | `chat.apiKey`와 같은 규칙. 로컬 서버(Ollama 등)는 없어도 됨 |
| `embedding.model` | ✓ | 1~200자 |
| `embedding.dimension` | | 연결 테스트에서 감지한 값 (양의 정수). 프런트는 직접 입력받지 않음 |
| `baseUpdatedAt` | ✓ | 0.6 동시 수정 |

응답 `200`: 14.1과 같은 형식 + 재색인 정보
```json
{
  "...": "14.1 응답 필드 전부",
  "reindex": { "required": true, "jobId": "job_42" }
}
```

- **임베딩 `model` 또는 `dimension`이 바뀌면** 저장된 벡터(Qdrant)를 전부 다시 만들어야 합니다. 서버는 재색인 작업을 시작하고 `reindex.required: true`, `jobId`를 보냅니다. 바뀌지 않았으면 `{ "required": false, "jobId": null }`.
- 프런트는 저장 전에 "재색인이 필요합니다. 계속할까요?" 확인을 받은 뒤에만 이 요청을 보냅니다.
- 오류: `400 VALIDATION_ERROR` (필드별 `details`), `403 PERMISSION_DENIED`, `409 CONFLICT`

### 14.3 연결 테스트 — P0

카드 오른쪽 위 "연결 테스트". **저장하지 않은 입력값**으로 테스트합니다.

`POST /settings/llm/test` · 권한 워크스페이스 `admin`

요청
```json
{
  "target": "chat",
  "baseUrl": "https://api.openai.com/v1",
  "apiKey": "sk-proj-....",
  "model": "gpt-4o-mini"
}
```
```json
{ "target": "embedding", "sameAsChat": false, "baseUrl": "http://localhost:11434/v1", "model": "nomic-embed-text" }
```

| 필드 | 설명 |
|---|---|
| `target` | `chat` · `embedding` |
| `apiKey` | 없으면 **저장된 키**로 테스트 (사용자가 "변경"을 누르지 않은 경우) |
| `sameAsChat` | 임베딩이고 `true`면 채팅의 저장값(또는 같이 보낸 `chatBaseUrl`/`chatApiKey`)을 씀 |

서버가 할 일
- `chat`: `/chat/completions`에 짧은 요청 1회 (가능하면 tool 하나를 붙여 tool calling 지원 여부도 확인)
- `embedding`: `/embeddings`에 짧은 문자열 1회, 돌아온 벡터 길이를 `dimension`으로
- 제한 시간 15초

응답 `200` (연결이 실패해도 `200`이고 `ok: false`)
```json
{ "ok": true, "latencyMs": 412, "toolCalling": true, "dimension": null, "error": null }
```
```json
{ "ok": true, "latencyMs": 95, "toolCalling": null, "dimension": 768, "error": null }
```
```json
{ "ok": false, "latencyMs": null, "toolCalling": null, "dimension": null, "error": { "code": "UPSTREAM_401", "message": "API 키가 올바르지 않아요" } }
```

`error.code` 제안: `UPSTREAM_401` (키 오류) · `UPSTREAM_404` (주소·모델 없음) · `TIMEOUT` · `NETWORK` (연결 불가) · `INVALID_RESPONSE` (OpenAI 형식이 아님). `message`는 화면에 그대로 표시합니다.

> 보안: 이 API는 서버가 사용자가 넣은 주소로 요청을 보냅니다. 내부망 주소(169.254.x 메타데이터 등)로의 요청은 막아 주세요. 단, 시연 환경처럼 로컬 모델(`localhost:11434`)을 쓰는 경우를 위해 허용 목록을 설정으로 둘 수 있으면 좋겠습니다.

### 14.4 모델 목록 불러오기 — P0

모델 ID 옆 "목록 불러오기".

`GET /settings/llm/models?target=chat` · 권한 워크스페이스 `admin`

저장되지 않은 값으로 불러와야 하므로 아래 POST 형식도 받아 주세요 (프런트는 POST를 씁니다).

`POST /settings/llm/models` 요청 `{ "target": "chat", "baseUrl": "...", "apiKey": "..." }` (`apiKey` 없으면 저장된 키)

응답 `200` `{ "models": ["gpt-4o", "gpt-4o-mini", "o3-mini"] }` — `{baseUrl}/models` 결과의 `id`를 이름순으로.
실패하면 `502` + 14.3과 같은 `error.code`.

### 14.5 재색인 상태 (선택) — P2

`GET /settings/llm/reindex/{jobId}` → `200` `{ "status": "running", "processed": 1200, "total": 4800, "startedAt": "...", "finishedAt": null }`
`status`: `queued` · `running` · `done` · `failed`

### 14.6 설정 > 검색 (Qdrant 하이브리드 검색) — P1

화면: `/settings/search`. 워크스페이스 공통, 저장은 워크스페이스 관리자만. 헤더 검색창 · Agent가 같은 방식으로 Task를 찾습니다.

`GET /settings/search` (키 규칙은 14.1과 같음: 원문 키는 내려주지 않고, 관리자가 아니면 `apiKeyLast4: null`)
```json
{
  "qdrant": { "url": "http://localhost:6333", "hasApiKey": false, "apiKeyLast4": null, "collection": "mento_tasks" },
  "search": {
    "defaultMode": "hybrid",
    "sources": { "task": true, "checklist": true, "comment": true },
    "tokenizer": "ko_bigram",
    "candidates": 50
  },
  "index": {
    "status": "ready",
    "pending": 0,
    "counts": { "task": 127, "comment": 342, "total": 469, "sparseOnly": 0 },
    "collection": "mento_tasks_v1",
    "alias": "mento_tasks",
    "lastIndexedAt": "2026-12-06T10:12:00+09:00",
    "job": null
  },
  "updatedAt": "2026-12-06T09:40:00+09:00",
  "updatedBy": { "id": "u1", "name": "김하늘" }
}
```

| 필드 | 설명 |
|---|---|
| `search.defaultMode` | `hybrid` · `semantic` · `keyword`. hybrid는 의미 검색과 키워드(BM25) 결과를 RRF로 합침 |
| `search.sources` | 색인 대상 (Task 제목·설명 / 체크리스트 / 댓글). 하나 이상 |
| `search.tokenizer` | `ko_bigram` (한글 2글자 단위, 기본) · `whitespace` (공백 단위) |
| `search.candidates` | 검색기별 후보 수 10~200 (기본 50) |
| `index.status` | `ready` (화면 "최신 · 대기 N") · `indexing` ("색인 중 N%") · `error` |
| `index.counts.sparseOnly` | 임베딩 모델이 없을 때 색인돼 BM25 벡터만 있는 point 수. 0이면 "키워드 전용 0건", 1 이상이면 "임베딩 채우기" (전체 재색인과 같은 흐름) |
| `index.job` | 진행 중인 재색인 `{ "id", "processed", "total" }` 또는 `null` |

`PUT /settings/search`
```json
{ "qdrant": { "url": "http://localhost:6333", "collection": "mento_tasks" }, "search": { ... }, "baseUpdatedAt": "2026-12-06T09:40:00+09:00" }
```
- `qdrant.apiKey`: 생략 = 유지, `""` = 삭제, 문자열 = 교체 (14.2와 같음)
- 응답 `200` `{ "settings": SearchSettings, "reindex": { "required": true, "jobId": "job_..." } }`. `sources` · `tokenizer` · `collection`이 바뀌면 재색인이 필요하므로 서버가 작업을 시작합니다. 프런트는 저장 전에 "재색인이 필요합니다. 계속할까요?" 확인을 받습니다.
- 오류: `422 VALIDATION_ERROR` (url, collection `^[A-Za-z0-9_-]{1,64}$`, candidates, sources), `409 CONFLICT`, `403`

| 메서드 | 경로 | 설명 |
|---|---|---|
| `POST` | `/settings/search/test` | 요청 `{ "url", "apiKey?", "collection?" }` (저장 전 값, apiKey 생략 = 저장된 키) → `{ "ok", "version": "v1.15", "latencyMs", "error": { "code", "message" } \| null }` |
| `POST` | `/settings/search/reindex` | 전체 재색인 → `{ "jobId" }`. 새 컬렉션(`_v2`)을 다 만든 뒤 별칭을 옮기므로 그동안에도 검색은 계속 됨 |
| `GET` | `/settings/search/reindex/{jobId}` | `{ "status": "queued\|running\|done\|failed", "processed", "total" }` (프런트는 0.5초 간격으로 확인) |

### 14.7 Task 검색 — P1

헤더 검색창(2글자 이상), 설정 > 검색의 "검색 테스트"에서 씁니다.

`GET /projects/{projectId}/tasks/search?q=결제 오류&mode=auto&status=&assigneeId=&limit=10` · 권한 `view.boards`

- `mode`: `auto` (= 설정의 `defaultMode`) · `hybrid` · `semantic` · `keyword`. 임베딩 모델이 없으면 서버가 `keyword`로 바꾸고 응답 `mode`에 알려 줍니다.

응답 `200`
```json
{
  "mode": "hybrid",
  "tookMs": 38,
  "items": [
    {
      "task": Task,
      "score": 0.92,
      "sources": ["dense", "sparse"],
      "matches": [
        { "field": "comment", "snippet": "…결제 오류 재현 완료, 승인 실패 로그 첨부", "highlights": [[1, 3], [4, 6]], "activityId": "cm1" }
      ]
    }
  ]
}
```
| 필드 | 설명 |
|---|---|
| `sources` | `dense` = 의미, `sparse` = 키워드. 화면에 "의미" · "키워드" · "의미 + 키워드" |
| `matches[].field` | `title` 제목 · `description` 설명 · `checklist` 체크리스트 · `comment` 댓글 |
| `matches[].highlights` | `snippet` 안의 `[시작, 끝)` 글자 위치. 굵게 표시 |

---

## 15. 오류 코드

| HTTP | code | 언제 |
|---|---|---|
| 400 | `VALIDATION_ERROR` | 형식·범위 오류. `details[].field`에 필드 이름 |
| 401 | `UNAUTHENTICATED` | 토큰 없음 |
| 401 | `TOKEN_EXPIRED` | access token 만료 → 프런트가 갱신 시도 |
| 401 | `REFRESH_INVALID` | refresh token 만료·무효 → 로그인 화면 |
| 401 | `INVALID_CREDENTIALS` | 로그인 실패 |
| 403 | `PERMISSION_DENIED` | 권한 없음. `details.permission` |
| 404 | `NOT_FOUND` | 없음, 또는 멤버가 아닌 프로젝트 |
| 409 | `CONFLICT` | `baseUpdatedAt`이 옛 값 |
| 409 | `ALREADY_MEMBER` / `ALREADY_INVITED` | 멤버 추가·초대 중복 |
| 409 | `LLM_NOT_CONFIGURED` | LLM 설정 전에 Agent 호출 |
| 422 | `LAST_ADMIN` | 마지막 관리자를 바꾸거나 제외 |
| 422 | `DEPENDENCY_CYCLE` | 선행 관계 순환 |
| 429 | `RATE_LIMITED` | 요청 과다. `Retry-After` 헤더 |
| 502 | `LLM_UNAVAILABLE` | 모델 서버 응답 없음·오류 |
| 500 | `INTERNAL` | 그 외 |

---

## 16. 화면별 API 사용 표

| 화면 (라우트) | 처음 불러올 때 | 사용자 동작 |
|---|---|---|
| 로그인 `/login` | – | 2.1 로그인, 2.4 비밀번호 찾기, 2.5 초대 요청, 2.6 SSO |
| 공통 틀 (헤더·메뉴) | 3.1 내 정보, 4.1 프로젝트 목록, 11.3 내 권한, 6.7 내 작업 수(배지), 12.3 안 읽은 알림 | 4.5 프로젝트 열기, 12.1 검색, 12.2 알림 |
| 프로젝트 선택기 | (4.1 결과 사용) | 4.5 열기 |
| 새 프로젝트 `/projects/new` | 3.3 사용자 목록 (검색·추천) | 4.2 만들기 |
| 대시보드 `/dashboard` | 5.1 대시보드 | – |
| 칸반 `/kanban` | 6.1 Task 목록, 10.1 멤버 (필터·아바타) | 6.6 이동, 6.3 만들기 |
| Task 상세 `/kanban/task/:id` | 6.2 상세, 8.1 활동 | 6.4 상태·속성 변경, 7.1~7.4 체크리스트, 8.2 댓글 |
| 간트 `/gantt` | 6.1 Task 목록 (`from`·`to`), 9.1 마일스톤 | 6.4 기간 변경, 9.3 선행 관계 |
| 내 작업 `/my-tasks` | 6.7 내 작업 | – |
| 팀원 관리 `/members` | 10.1 멤버, 10.7 팀원 일정, 3.3 사용자(전체 팀원 탭) | 10.3 역할 변경, 10.2 할당, 10.4 제외, 10.5 초대, 10.6 재전송 |
| 권한 관리 `/permissions` | 11.1 권한표 | 11.2 저장 |
| 설정 > LLM `/settings/llm` | 14.1 설정 | 14.3 연결 테스트, 14.4 모델 목록, 14.2 저장 |
| Agent (우측 패널, 모바일 `/agent`) | 13.1 대화 내역, 14.1 (모델 이름·설정 여부) | 13.2 보내기, 13.3 제안 실행 |

### 프런트 mock 함수 → API 대응 (`src/api/client.ts`)

| mock 함수 | API |
|---|---|
| `api.login` | `POST /auth/login` |
| `api.getCurrentUser` | `GET /me` |
| `api.listUsers` | `GET /users` |
| `api.listProjects` | `GET /projects` |
| `api.createProject` | `POST /projects` |
| `api.touchProject` | `POST /projects/{id}/open` |
| `api.listMembers` | `GET /projects/{id}/members` |
| `api.listAllMembers` | (프로젝트 목록의 `myRole`, `memberCount`로 대체) |
| `api.updateMemberRole` | `PATCH /projects/{id}/members/{memberKey}` |
| `api.listTasks` | `GET /projects/{id}/tasks` |
| `api.updateTaskStatus` | `POST /tasks/{id}/move` |
| `api.toggleChecklistItem` | `PATCH /tasks/{id}/checklist/{itemId}` |
| `api.addChecklistItem` | `POST /tasks/{id}/checklist` |
| `api.getPermissions` | `GET /projects/{id}/permissions` |
| `api.savePermissions` | `PUT /projects/{id}/permissions` |
| `api.getWeeklySchedule` | `GET /projects/{id}/schedule/weekly` |
| `agentClient.send` | `POST /projects/{id}/agent/messages` |
| `api.getLlmSettings` 등 (추가 예정) | `/settings/llm` 일체 |

프런트의 필드 이름 일부(`start`/`end`/`delayedEnd`)는 API 연결 때 `startDate`/`endDate`/`expectedEndDate`로 맞추겠습니다. 백엔드는 이 문서의 이름을 쓰면 됩니다.

---

## 17. 결정 사항 (기존 확인 요청에 대한 답)

> 2026-12-06 mento-master 확정. 아래 내용이 본문과 다르면 이 절이 우선합니다.

1. **워크스페이스 역할**: 사용자에 별도 `workspaceRole` (`admin` | `member`) 필드를 둡니다. 프로젝트 만들기와 LLM 설정 변경은 워크스페이스 관리자만 할 수 있습니다.
2. **대시보드 계산식**: 5.1의 제안(`todo`, `memberProgress` 정의)을 그대로 씁니다.
3. **휴가 데이터**: `GET/POST/DELETE /me/absences` `{ "startDate", "endDate", "note" }` (P1). 워크스페이스 관리자는 `/users/{id}/absences`로 다른 사람의 휴가도 등록할 수 있습니다.
4. **`expectedEndDate`**: 두 경우에만 설정됩니다. (1) 간트에서 기간을 바꿀 때 (2) Agent 일정 조정 제안을 적용할 때 (13.3 `confirm: true`).
5. **Agent 응답 방식**: (B) SSE.
6. **알림 발생 조건**: `task_delayed`, `due_today`는 매일 09:00 배치와 서버 시작 시 1회 만들고, Task별·하루 1건으로 중복을 막습니다.
7. **목록 크기**: Task 목록은 페이지 없이 최대 1000건을 한 번에 돌려줍니다. MCP용으로 선택 파라미터 `limit`/`cursor`와 응답 `total`이 추가됩니다(프런트는 쓰지 않음).
8. **데모 환경**: 백엔드는 NestJS + SQLite(`./.data/mento.db`), 포트 4000, Docker·Qdrant 없이 실행합니다. 개발 중에는 Vite가 `/api`를 `http://localhost:4000`으로 프록시합니다.

**변경된 정의**
- `progress`: 체크리스트가 비어 있으면 `done`일 때 100, 그 외 0 (1장 반영).
- `activeTaskCount` / `isOverloaded`: 담당 중이고 완료되지 않은(`todo` + `progress` + `review`) Task 수, 6 이상이면 과부하 (4장 반영).
