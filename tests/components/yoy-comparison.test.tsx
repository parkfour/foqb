import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { YoyComparison, type MonthComparison } from "@/components/dashboard/yoy-comparison";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const data = (income: number): MonthComparison[] =>
  MONTHS.map((month) => ({ month, thisYearIncome: income, thisYearExpense: 0, lastYearIncome: 0, lastYearExpense: 0 }));

// Reports the given width for whatever the chart observes.
function stubResizeObserver(width: number) {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: ResizeObserverCallback) {}
      observe() {
        this.callback([{ contentRect: { width } } as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      disconnect() {}
    },
  );
}

describe("YoyComparison", () => {
  it("draws at the width it's shown, so labels keep their size on a phone", () => {
    stubResizeObserver(360);
    act(() => {
      render(<YoyComparison data={data(500)} thisYear={2026} lastYear={2025} />);
    });
    const svg = screen.getByRole("img", { name: /year-over-year/i });
    expect(svg.getAttribute("viewBox")).toBe("0 0 360 280");
    // Twelve single-letter months: "Jan" no longer fits.
    expect(screen.getAllByText("J")).toHaveLength(3);
    expect(screen.queryByText("Jan")).not.toBeInTheDocument();
  });

  it("keeps full month names on a wide screen", () => {
    stubResizeObserver(1000);
    act(() => {
      render(<YoyComparison data={data(500)} thisYear={2026} lastYear={2025} />);
    });
    expect(screen.getByText("Jan")).toBeInTheDocument();
  });

  it("says so when there's nothing to chart", () => {
    render(<YoyComparison data={data(0)} thisYear={2026} lastYear={2025} />);
    expect(screen.getByText(/no income or expense activity/i)).toBeInTheDocument();
  });

  it("uses clean 1/2/5 axis intervals formatted compactly", () => {
    render(<YoyComparison data={data(14957)} thisYear={2026} lastYear={2025} />);
    expect(screen.getByText("$0")).toBeInTheDocument();
    expect(screen.getByText("$5K")).toBeInTheDocument();
    expect(screen.getByText("$10K")).toBeInTheDocument();
    expect(screen.getByText("$15K")).toBeInTheDocument();
    expect(screen.getByText("$20K")).toBeInTheDocument();
  });

  it("hides the prior-year series and comparison heading when last year has no activity", () => {
    render(<YoyComparison data={data(500)} thisYear={2026} lastYear={2025} />);
    expect(screen.getByRole("heading", { name: "2026: Income & Expenses" })).toBeInTheDocument();
    expect(screen.queryByText("Last Year Income")).not.toBeInTheDocument();
    expect(screen.getByText("This Year Income")).toBeInTheDocument();
  });

  it("omits empty months and renders a totals row in Table view", () => {
    const partial = MONTHS.map((month, i) => ({
      month,
      thisYearIncome: i === 0 ? 1000 : 0,
      thisYearExpense: i === 0 ? 400 : 0,
      lastYearIncome: 0,
      lastYearExpense: 0,
    }));
    render(<YoyComparison data={partial} thisYear={2026} lastYear={2025} />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));
    expect(screen.getByText("Jan")).toBeInTheDocument();
    expect(screen.queryByText("Feb")).not.toBeInTheDocument();
    expect(screen.getByText("Total")).toBeInTheDocument();
  });

  it("summarizes annual totals in the chart aria-label for non-hover users", () => {
    render(<YoyComparison data={data(500)} thisYear={2026} lastYear={2025} />);
    const svg = screen.getByRole("img", { name: /year-over-year/i });
    expect(svg.getAttribute("aria-label")).toContain("2026: $6,000.00 income");
    expect(svg.getAttribute("aria-label")).not.toContain("2025");
    expect(svg.getAttribute("aria-label")).toContain("Table view");
  });
});
