import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Header } from "@/components/layout/header";

const { useOnlineStatusMock, switchOrganizationMock } = vi.hoisted(() => ({
  useOnlineStatusMock: vi.fn(() => true),
  switchOrganizationMock: vi.fn(),
}));

vi.mock("@/components/providers/online-status-provider", () => ({
  useOnlineStatus: useOnlineStatusMock,
}));
vi.mock("@/app/logout/actions", () => ({ logout: vi.fn() }));
vi.mock("@/app/(dashboard)/actions", () => ({ switchOrganization: switchOrganizationMock }));

const organizations = [
  { id: "org-1", name: "Org One", logoDataUrl: null },
  { id: "org-2", name: "Org Two", logoDataUrl: null },
];

afterEach(() => {
  cleanup();
  switchOrganizationMock.mockClear();
});

describe("Header org switcher", () => {
  it("lists every organization plus a trailing link to create or restore another when opened", () => {
    render(<Header organizations={organizations} currentOrgId="org-1" role="owner" />);

    fireEvent.click(screen.getByRole("button", { name: /switch organization/i }));

    expect(screen.getByRole("button", { name: "Org One" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Org Two" })).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /create or restore another organization/i }),
    ).toHaveAttribute("href", "/organizations/new");
  });

  it("does not switch organizations until an item is explicitly chosen", () => {
    render(<Header organizations={organizations} currentOrgId="org-1" role="owner" />);

    const trigger = screen.getByRole("button", { name: /switch organization/i });
    fireEvent.click(trigger);
    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(switchOrganizationMock).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("button", { name: "Org Two" })).not.toBeInTheDocument();
  });

  it("keeps a chosen book's form in the page so it can submit", () => {
    render(<Header organizations={organizations} currentOrgId="org-1" role="owner" />);

    fireEvent.click(screen.getByRole("button", { name: /switch organization/i }));
    const orgTwoBtn = screen.getByRole("button", { name: "Org Two" });
    const form = orgTwoBtn.closest("form") as HTMLFormElement;
    form.addEventListener("submit", (e) => e.preventDefault());
    fireEvent.click(orgTwoBtn);

    expect(form.isConnected).toBe(true);
  });

  it("wires each organization to a switch form with its organizationId", () => {
    render(<Header organizations={organizations} currentOrgId="org-1" role="owner" />);

    fireEvent.click(screen.getByRole("button", { name: /switch organization/i }));
    const orgTwoBtn = screen.getByRole("button", { name: "Org Two" });
    const form = orgTwoBtn.closest("form") as HTMLFormElement;
    const input = form.querySelector('input[name="organizationId"]') as HTMLInputElement;
    expect(input.value).toBe("org-2");
    expect(orgTwoBtn).toHaveAttribute("type", "submit");
  });

  it("shows the book switched to when the page re-renders after a switch", () => {
    const { rerender } = render(<Header organizations={organizations} currentOrgId="org-1" role="owner" />);
    expect(screen.getByRole("button", { name: /switch organization: org one/i })).toBeInTheDocument();

    rerender(<Header organizations={organizations} currentOrgId="org-2" role="owner" />);
    expect(screen.getByRole("button", { name: /switch organization: org two/i })).toBeInTheDocument();
  });

  it("shows 'No organization' with no switcher when the user has none", () => {
    render(<Header organizations={[]} currentOrgId={null} role={null} />);

    expect(screen.getByText("No organization")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /switch organization/i })).not.toBeInTheDocument();
  });
});
