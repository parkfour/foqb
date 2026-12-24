import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { saveRuleAction, previewRulesAction, push } = vi.hoisted(() => ({
  saveRuleAction: vi.fn(),
  previewRulesAction: vi.fn(),
  push: vi.fn(),
}));
vi.mock("@/app/(dashboard)/rules/actions", () => ({ saveRuleAction, previewRulesAction }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

import { RuleEditor } from "@/components/rules/rule-editor";

const FOOD = "00000000-0000-4000-8000-000000000001";
const props = {
  groups: [{ id: "g1", label: "Categorization rules" }],
  accounts: [{ id: FOOD, label: "6000 Food" }],
  bankAccounts: [{ id: "00000000-0000-4000-8000-000000000003", label: "1000 Checking" }],
  classes: [],
  tags: [],
  names: { accounts: { [FOOD]: "6000 Food" }, classes: {}, tags: {} },
  currency: "USD",
};

afterEach(() => {
  cleanup();
  saveRuleAction.mockReset();
  previewRulesAction.mockReset();
});

describe("RuleEditor", () => {
  it("saves a rule with its conditions and actions", async () => {
    saveRuleAction.mockResolvedValue({ error: null, id: "r1" });
    render(<RuleEditor {...props} />);
    fireEvent.change(screen.getByLabelText("Rule name"), { target: { value: "Groceries" } });
    fireEvent.change(screen.getByLabelText("Description value"), { target: { value: "costco" } });
    fireEvent.click(screen.getByRole("button", { name: "+ Add a condition" }));
    fireEvent.change(screen.getByLabelText("Condition 2 field"), { target: { value: "amount" } });
    fireEvent.change(screen.getByLabelText("Condition 2 test"), { target: { value: "gt" } });
    fireEvent.change(screen.getAllByLabelText("Amount value")[0], { target: { value: "20" } });
    fireEvent.change(screen.getByLabelText("Category"), { target: { value: FOOD } });
    fireEvent.click(screen.getByRole("button", { name: "Save rule" }));

    await waitFor(() => expect(saveRuleAction).toHaveBeenCalled());
    expect(saveRuleAction.mock.calls[0][0]).toMatchObject({
      group_id: "g1",
      name: "Groceries",
      strict: true,
      triggers: [
        { field: "description", operator: "contains", value: "costco", negate: false },
        { field: "amount", operator: "gt", value: "20", negate: false },
      ],
      actions: [{ action_type: "set_category", payload: { account_id: FOOD } }],
    });
    await waitFor(() => expect(push).toHaveBeenCalledWith("/rules"));
  });

  it("shows the server's objection and a test run's preview", async () => {
    saveRuleAction.mockResolvedValue({ error: "Add at least one action" });
    previewRulesAction.mockResolvedValue({
      error: null,
      rows: [
        {
          id: "bt1", date: "2026-03-10", description: "COSTCO", amount: -50, status: "unreconciled", currentLines: [], skipped: null,
          plan: { matchedRules: [], ignore: false, lines: [{ account_id: FOOD, amount: 50, class_id: null }], transfer: false,
            memo: "COSTCO", memoChanged: false, tagIds: [], addedTagIds: [], removedTagIds: [], warnings: [] },
        },
      ],
    });
    render(<RuleEditor {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Save rule" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Add at least one action");

    // The buttons stay disabled until the save's transition ends.
    const testButton = screen.getByRole("button", { name: "Test rule" });
    await waitFor(() => expect(testButton).toBeEnabled());
    fireEvent.click(testButton);
    expect(await screen.findByText(/nothing was changed: 1 transaction/)).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "6000 Food" })).toBeInTheDocument();
  });
});
