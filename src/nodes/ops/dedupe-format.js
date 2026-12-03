/** 重名处理的序号格式：缺省为 " {n}"；不含 {n} 时补在末尾（否则每次生成同一个名字，找不到空位）。前后端共用。 */
export function dedupeFormat(f) { return !f ? ' {n}' : f.includes('{n}') ? f : f + '{n}'; }
