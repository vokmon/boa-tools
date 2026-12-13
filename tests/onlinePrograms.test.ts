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
