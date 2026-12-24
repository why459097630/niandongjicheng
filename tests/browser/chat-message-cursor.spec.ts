import { test, expect } from "@playwright/test";
import { readSupportMessageCursor, supportMessageBeforeFilter } from "../../lib/chat/messageCursor";

test("客服消息游标支持同一时间戳的稳定排序", () => {
  const params = new URLSearchParams({
    beforeAt: "2026-12-24T08:00:00.000Z",
    beforeId: "55555555-5555-4555-8555-555555555555",
  });
  const result = readSupportMessageCursor(params);
  expect(result.ok).toBe(true);
  if (!result.ok || !result.cursor) throw new Error("Expected a valid cursor.");
  expect(supportMessageBeforeFilter(result.cursor)).toBe(
    "created_at.lt.2026-12-24T08:00:00.000Z,and(created_at.eq.2026-12-24T08:00:00.000Z,id.lt.55555555-5555-4555-8555-555555555555)"
  );
});

test("客服消息游标拒绝缺项和非法过滤内容", () => {
  expect(readSupportMessageCursor(new URLSearchParams()).cursor).toBeNull();
  expect(readSupportMessageCursor(new URLSearchParams({ beforeAt: "2026-12-24T08:00:00Z" })).ok).toBe(false);
  expect(readSupportMessageCursor(new URLSearchParams({
    beforeAt: "2026-12-24T08:00:00Z,or(id.not.is.null)",
    beforeId: "55555555-5555-4555-8555-555555555555",
  })).ok).toBe(false);
});
