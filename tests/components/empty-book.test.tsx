import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { EmptyBook } from "@/components/dashboard/empty-book";

afterEach(cleanup);

describe("EmptyBook", () => {
  it("gives someone who can edit the book its first steps", () => {
    render(<EmptyBook canWrite />);
    expect(screen.getByRole("link", { name: "Connect a bank" })).toHaveAttribute("href", "/settings#bank-connections");
    expect(screen.getByRole("link", { name: "Create an invoice" })).toHaveAttribute("href", "/customers/invoices/new");
    expect(screen.getByRole("link", { name: /check your chart of accounts/i })).toHaveAttribute("href", "/accounts");
    expect(screen.getByRole("link", { name: /getting started guide/i })).toHaveAttribute(
      "href",
      expect.stringContaining("docs/GETTING_STARTED.md"),
    );
  });

  it("tells a viewer the book is empty, with nothing to click", () => {
    render(<EmptyBook canWrite={false} />);
    expect(screen.getByText(/nothing has been booked in this book yet/i)).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});
