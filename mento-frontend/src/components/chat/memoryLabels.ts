import type { MemoryKind, MemoryScope } from '../../api/types';

export const KIND_LABEL: Record<MemoryKind, string> = { preference: '선호', decision: '결정', fact: '사실' };
export const SCOPE_LABEL: Record<MemoryScope, string> = { user: '나만', project: '프로젝트' };
