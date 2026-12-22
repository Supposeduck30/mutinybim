/**
 * @jest-environment node
 *
 * What the client's approval box said, read in one place. MCP elicitation
 * ends in accept, decline or cancel, or the request fails. Only accept with
 * approve on lands a change, and only an explicit no is a decline. A box
 * closed without a choice is neither.
 */
import { APPROVAL_UNANSWERED, ELICITATION_UNSUPPORTED, approvalIo, approvalIoFromRequest, elicitationAnswer, elicitationApproval, type ApprovalIo, type ApprovalProposal, type ConfirmAnswer } from "@permitzip/bim-mcp";

type Result = { action: string; content?: Record<string, unknown> };

const ANSWERS: readonly (readonly [string, Result, ConfirmAnswer])[] = [
  ["accept with approve on", { action: "accept", content: { approve: true } }, "approved"],
  ["accept with approve off", { action: "accept", content: { approve: false } }, "declined"],
  ["decline", { action: "decline" }, "declined"],
  ["cancel", { action: "cancel" }, "unanswered"],
  // Whatever else came with it, a dismissed or declined box never approves.
  ["cancel carrying approve", { action: "cancel", content: { approve: true } }, "unanswered"],
  ["decline carrying approve", { action: "decline", content: { approve: true } }, "declined"],
  ["accept without the field", { action: "accept" }, "unanswered"],
  ["accept with a word for yes", { action: "accept", content: { approve: "true" } }, "unanswered"],
  ["an action this version doesn't know", { action: "snooze", content: { approve: true } }, "unanswered"],
];

const PROPOSAL: ApprovalProposal = { tool: "bim_apply_output", projectId: "demo", modelId: "demo", summary: "land \"Add a level\"", tier: "session_allowed" };

const requestIo = (send: () => Promise<Result>) => approvalIoFromRequest({ sendRequest: send });
const serverIo = (send: () => Promise<Result>) => approvalIo({ server: { getClientCapabilities: () => ({ elicitation: {} }), elicitInput: send } } as unknown as Parameters<typeof approvalIo>[0]);
const CHANNELS: readonly (readonly [string, (send: () => Promise<Result>) => ApprovalIo])[] = [["the request's own channel", requestIo], ["the server", serverIo]];

it.each(ANSWERS)("reads %s", async (_name, result, expected) => {
  expect(elicitationAnswer(result)).toBe(expected);
  for (const [, io] of CHANNELS) expect(await io(async () => result).confirm("Approve?")).toBe(expected);
});

describe.each(CHANNELS)("the local gate asking through %s", (_channel, io) => {
  const decide = (send: () => Promise<Result>) => elicitationApproval().decide({}, PROPOSAL, io(send));

  it("approves only on accept with approve on, and flags only an explicit no as declined", async () => {
    for (const [, result, answer] of ANSWERS) {
      expect(await decide(async () => result)).toEqual(
        answer === "approved" ? { approved: true, by: "person" }
          : answer === "declined" ? { approved: false, declined: true, message: "Not applied: you declined it. Nothing changed." }
            : { approved: false, message: APPROVAL_UNANSWERED });
    }
    expect(APPROVAL_UNANSWERED).not.toContain("declined");
  });

  it.each(["MCP error -32001: Request timed out", "Request was cancelled", "Connection closed", "The operation was aborted"])("is neither a yes nor a decline when asking fails with “%s”", async (message) => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      const decision = await decide(async () => { throw new Error(message); });
      expect(decision).toEqual({ approved: false, message: `Not applied: asking you to approve failed (${message}). Nothing changed.` });
    } finally {
      error.mockRestore();
    }
  });
});

it("says the client can't ask when it can't", async () => {
  expect(await elicitationApproval().decide({}, PROPOSAL, approvalIoFromRequest({}))).toEqual({ approved: false, message: ELICITATION_UNSUPPORTED });
});
