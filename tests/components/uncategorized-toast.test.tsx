import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const { countUncategorized, usePathnameMock } = vi.hoisted(() => ({
  countUncategorized: vi.fn(),
  usePathnameMock: vi.fn(() => "/reports"),
}));
vi.mock("@/app/(dashboard)/transactions/actions", () => ({ countUncategorized }));
vi.mock("next/navigation", () => ({ usePathname: usePathnameMock }));

import { UncategorizedToast } from "@/components/layout/uncategorized-toast";

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  localStorage.clear();
  countUncategorized.mockResolvedValue(3);
  usePathnameMock.mockReturnValue("/reports");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("UncategorizedToast", () => {
  it("says how many are waiting on a first visit, and can be dismissed", async () => {
    render(<UncategorizedToast />);
    expect(await screen.findByText("3 transactions need review")).toHaveAttribute(
      "href",
      "/transactions?status=unreconciled",
    );
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("stays quiet when nothing is waiting", async () => {
    countUncategorized.mockResolvedValue(0);
    render(<UncategorizedToast />);
    await act(async () => {});
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("checks again only after the tab was away for a while", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-22T09:00:00Z"));
    localStorage.setItem("foqb:last-seen", String(Date.now()));
    render(<UncategorizedToast />);
    expect(countUncategorized).not.toHaveBeenCalled();

    setVisibility("hidden");
    vi.setSystemTime(new Date("2026-10-22T09:10:00Z"));
    setVisibility("visible");
    expect(countUncategorized).not.toHaveBeenCalled();

    setVisibility("hidden");
    vi.setSystemTime(new Date("2026-10-22T10:00:00Z"));
    setVisibility("visible");
    expect(countUncategorized).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("status")).toBeInTheDocument();
  });

  it("stays hidden on / when suppressed on the business dashboard", async () => {
    usePathnameMock.mockReturnValue("/");
    render(<UncategorizedToast suppressOnDashboard />);
    await act(async () => {});
    expect(countUncategorized).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
