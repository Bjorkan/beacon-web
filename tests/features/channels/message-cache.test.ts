import { describe, expect, it } from "vitest";
import { asLiveMessage, mergeLiveMessages, mergeMessageCount, messageObservationCount, preserveMessageCounts } from "../../../src/features/channels/message-cache";
import type { ChannelMessage } from "../../../src/features/channels/types";

const message = (packetHash: string, observationCount?: number): ChannelMessage => ({
  id: 1, packetHash, observationCount, channelHash: "01", senderName: "sender", content: "body", sentAt: 1,
});
const history = (items: ChannelMessage[]) => ({ pages: [{ items, nextCursor: 4, hasMore: true }], pageParams: [undefined] });

describe("channel message cache", () => {
  it("merges repeat observations without duplicates or changing cursors", () => {
    const old = history([message("a", 3)]);
    const next = mergeLiveMessages(old, [message("a", 5), message("a", 2), message("b"), message("b")])!;
    expect(next.pages[0]?.items.map(item => [item.packetHash, messageObservationCount(item)])).toEqual([["a", 5], ["b", 1]]);
    expect(next.pages[0]?.nextCursor).toBe(4);
    expect(old.pages[0]?.items[0]?.observationCount).toBe(3);
    expect(mergeLiveMessages(next, [message("a", 2)])).toBe(next);
  });

  it("keeps live totals across an older REST snapshot without retaining absent messages", () => {
    const old = mergeLiveMessages(history([message("a", 2), message("b", 4)]), [message("a", 5)])!;
    const next = preserveMessageCounts(old, history([message("a", 1)]));
    expect(next.pages[0]?.items).toEqual([{ ...message("a", 1), liveObservationCount: 5 }]);
    expect(messageObservationCount(next.pages[0]!.items[0]!)).toBe(5);
  });

  it("accepts a corrected REST total when no live observation established a higher watermark", () => {
    expect(preserveMessageCounts(history([message("a", 8)]), history([message("a", 2)]))).toEqual(history([message("a", 2)]));
    const withLive = mergeLiveMessages(history([message("a", 8)]), [message("a", 3)])!;
    expect(messageObservationCount(preserveMessageCounts(withLive, history([message("a", 2)])).pages[0]!.items[0]!)).toBe(3);
  });

  it("retains the highest queued live total even if later observations omit the count", () => {
    const queued = mergeMessageCount(asLiveMessage(message("a", 5)), message("a"));
    expect(messageObservationCount(queued)).toBe(5);
  });
});
