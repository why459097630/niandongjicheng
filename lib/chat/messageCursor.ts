export type SupportMessageCursor = {
  createdAt: string;
  id: string;
};

export function readSupportMessageCursor(params: URLSearchParams) {
  const createdAt = params.get("beforeAt")?.trim() || "";
  const id = params.get("beforeId")?.trim() || "";

  if (!createdAt && !id) {
    return { ok: true as const, cursor: null };
  }

  const validTimestamp =
    /^\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2})$/.test(createdAt) &&
    Number.isFinite(Date.parse(createdAt));
  const validId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

  if (!validTimestamp || !validId) {
    return { ok: false as const, cursor: null };
  }

  return { ok: true as const, cursor: { createdAt, id } };
}

export function supportMessageBeforeFilter(cursor: SupportMessageCursor) {
  return `created_at.lt.${cursor.createdAt},and(created_at.eq.${cursor.createdAt},id.lt.${cursor.id})`;
}
