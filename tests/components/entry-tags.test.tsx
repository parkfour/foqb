import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { setEntryTagsAction, refresh } = vi.hoisted(() => ({ setEntryTagsAction: vi.fn(), refresh: vi.fn() }));
vi.mock("@/app/(dashboard)/tags/actions", () => ({ setEntryTagsAction }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

import { EntryTags } from "@/components/tags/entry-tags";

const tags = [
  { id: "t1", name: "Trip", color: "#336699" },
  { id: "t2", name: "Work", color: null },
];

afterEach(() => {
  cleanup();
  setEntryTagsAction.mockReset();
});

describe("EntryTags", () => {
  it("shows a viewer the entry's tags without a way to change them", () => {
    render(<EntryTags entryId="e1" tags={tags} selected={["t1"]} canEdit={false} label="Costco" />);
    expect(screen.getByText("Trip")).toBeInTheDocument();
    expect(screen.queryByText("Work")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Tags for Costco")).not.toBeInTheDocument();
  });

  it("adds a tag by ticking it and makes a new one by name", async () => {
    setEntryTagsAction.mockResolvedValueOnce({ error: null, tagIds: ["t1", "t2"] });
    render(<EntryTags entryId="e1" tags={tags} selected={["t1"]} canEdit label="Costco" />);
    fireEvent.click(screen.getByLabelText("Tags for Costco"));
    fireEvent.click(screen.getByRole("checkbox", { name: "Work" }));
    await waitFor(() => expect(setEntryTagsAction).toHaveBeenCalledWith("e1", ["t1", "t2"], undefined));
    await waitFor(() => expect(refresh).toHaveBeenCalled());

    setEntryTagsAction.mockResolvedValueOnce({ error: "There's already a tag with that name" });
    fireEvent.change(screen.getByLabelText("New tag name"), { target: { value: "trip" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("already a tag");
  });
});
