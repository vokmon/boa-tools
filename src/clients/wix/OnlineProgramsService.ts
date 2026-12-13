import { chunk, uniq } from "@/lib/collections";
import { retry } from "@/lib/retry";
import type { WixClient } from "./createWixClient";
import type { WixParticipant, WixProgram } from "./types";

const PAGE_SIZE = 100;

/** Wix Online Programs: the site's trainings and who took them. */
export class OnlineProgramsService {
  constructor(private readonly wix: Pick<WixClient, "participants" | "programs" | "onlineProgramParticipants">) {}

  /** Every participation that finished its program, across all programs. */
  async listCompletedParticipants(): Promise<WixParticipant[]> {
    const items: WixParticipant[] = [];
    let page = await retry(
      () => this.wix.participants.queryParticipants().eq("progressStatus", "COMPLETED").limit(PAGE_SIZE).find(),
      { label: "Wix query participants" },
    );
    items.push(...page.items);
    while (page.hasNext()) {
      const current = page;
      page = await retry(() => current.next(), { label: "Wix query participants" });
      items.push(...page.items);
    }
    return items;
  }

  async listPrograms(): Promise<WixProgram[]> {
    const items: WixProgram[] = [];
    let page = await retry(() => this.wix.programs.queryPrograms().limit(PAGE_SIZE).find(), { label: "Wix query programs" });
    items.push(...page.items);
    while (page.hasNext()) {
      const current = page;
      page = await retry(() => current.next(), { label: "Wix query programs" });
      items.push(...page.items);
    }
    return items;
  }

  /** Participations of the given members in one program, any status. */
  async listParticipantsOf(programId: string, memberIds: string[]): Promise<WixParticipant[]> {
    const items: WixParticipant[] = [];
    for (const batch of chunk(uniq(memberIds), PAGE_SIZE)) {
      let page = await retry(
        () => this.wix.participants.queryParticipants().eq("programId", programId).in("memberId", batch).limit(PAGE_SIZE).find(),
        { label: "Wix query participants" },
      );
      items.push(...page.items);
      while (page.hasNext()) {
        const current = page;
        page = await retry(() => current.next(), { label: "Wix query participants" });
        items.push(...page.items);
      }
    }
    return items;
  }

  /**
   * Members of the given ones with a pending invitation to the program. Invitations are not in the
   * participants list above until accepted; only the program-participants API shows them.
   */
  async listInvitedMembers(programId: string, memberIds: string[]): Promise<Set<string>> {
    const invited = new Set<string>();
    for (const batch of chunk(uniq(memberIds), PAGE_SIZE)) {
      for (let offset = 0; ; offset += PAGE_SIZE) {
        const page = await retry(
          () =>
            this.wix.onlineProgramParticipants.queryParticipants(programId, {
              filter: { memberIds: batch, states: ["INVITED"] },
              paging: { limit: PAGE_SIZE, offset },
            }),
          { label: "Wix query program invitations" },
        );
        const participants = page.participants ?? [];
        for (const p of participants) if (p.member?._id) invited.add(p.member._id);
        if (participants.length < PAGE_SIZE) break;
      }
    }
    return invited;
  }

  /** Sends the program's invitation to the members. Not retried: a write. Wix requires a GUID actionId on every call. */
  async invite(programId: string, memberIds: string[]): Promise<void> {
    await this.wix.onlineProgramParticipants.inviteParticipants(programId, { memberIds, actionId: crypto.randomUUID() });
  }
}
