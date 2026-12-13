import { describe, expect, test } from "bun:test";
import { OnlineProgramsService } from "@/clients/wix/OnlineProgramsService";

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

describe("OnlineProgramsService.invite", () => {
  test("sends the members with a fresh GUID actionId, which Wix requires", async () => {
    const calls: { programId: string; options: { memberIds?: string[]; actionId?: string } }[] = [];
    const wix = {
      onlineProgramParticipants: {
        inviteParticipants: async (programId: string, options: { memberIds?: string[]; actionId?: string }) => {
          calls.push({ programId, options });
          return { invitations: [], actionId: options.actionId ?? "" };
        },
      },
    };
    const service = new OnlineProgramsService(wix as unknown as ConstructorParameters<typeof OnlineProgramsService>[0]);

    await service.invite("program-1", ["m1", "m2"]);
    await service.invite("program-1", ["m3"]);

    expect(calls.map((c) => [c.programId, c.options.memberIds])).toEqual([["program-1", ["m1", "m2"]], ["program-1", ["m3"]]]);
    expect(calls[0]!.options.actionId).toMatch(GUID);
    expect(calls[1]!.options.actionId).toMatch(GUID);
    expect(calls[0]!.options.actionId).not.toBe(calls[1]!.options.actionId);
  });
});

describe("OnlineProgramsService.listInvitedMembers", () => {
  test("asks only for pending invitations of the given members, and pages through them", async () => {
    const calls: unknown[] = [];
    const pageOf = (from: number, count: number) => Array.from({ length: count }, (_, i) => ({ member: { _id: `m${from + i}` } }));
    const wix = {
      onlineProgramParticipants: {
        queryParticipants: async (programId: string, options: { filter?: unknown; paging?: { offset?: number } }) => {
          calls.push({ programId, ...options });
          return { participants: options.paging?.offset ? pageOf(100, 2) : pageOf(0, 100) };
        },
      },
    };
    const service = new OnlineProgramsService(wix as unknown as ConstructorParameters<typeof OnlineProgramsService>[0]);

    const invited = await service.listInvitedMembers("program-1", ["m0", "m0", "m1"]);

    expect(invited.size).toBe(102);
    expect(calls).toEqual([
      { programId: "program-1", filter: { memberIds: ["m0", "m1"], states: ["INVITED"] }, paging: { limit: 100, offset: 0 } },
      { programId: "program-1", filter: { memberIds: ["m0", "m1"], states: ["INVITED"] }, paging: { limit: 100, offset: 100 } },
    ]);
  });
});
