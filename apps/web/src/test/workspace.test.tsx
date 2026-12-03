import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PriorityBadge, RoleBadge, StatusBadge } from "../components/Badges";
import { TicketTable } from "../components/TicketTable";
import { defaultPathForRole } from "../lib/auth";
import { seedTickets } from "../lib/fixtures";

afterEach(cleanup);
describe("role routes and ticket presentation", () => {
  it("labels each account role in full and compact layouts", () => {
    render(
      <>
        <RoleBadge accountRole="REPORTER" />
        <RoleBadge accountRole="SUPPORT_AGENT" />
        <RoleBadge accountRole="ADMIN" />
        <RoleBadge accountRole="SUPPORT_AGENT" compact />
      </>,
    );
    expect(screen.getByText("Reporter").classList.contains("role-reporter")).toBe(true);
    expect(
      screen.getByText("Support agent").classList.contains("role-support-agent"),
    ).toBe(true);
    expect(screen.getByText("Administrator").classList.contains("role-admin")).toBe(
      true,
    );
    expect(screen.getByText("Agent").getAttribute("title")).toBe("Support agent");
  });
  it("uses a separate home for each role", () => {
    expect(defaultPathForRole("REPORTER")).toBe("/requests");
    expect(defaultPathForRole("SUPPORT_AGENT")).toBe("/inbox");
    expect(defaultPathForRole("ADMIN")).toBe("/all-tickets");
  });
  it("shows an explicit unassigned priority and a distinct status", () => {
    render(
      <>
        <PriorityBadge priority={null} />
        <StatusBadge status="IN_PROGRESS" />
      </>,
    );
    expect(screen.getByText("Not set")).toBeTruthy();
    expect(screen.getByText("In progress")).toBeTruthy();
  });
  it("renders the ticket detail route for each seeded ticket", () => {
    const ticket = seedTickets[0];
    if (!ticket) throw new Error("Missing seed ticket");
    render(
      <MemoryRouter>
        <TicketTable tickets={[ticket]} />
      </MemoryRouter>,
    );
    const links = screen.getAllByRole("link");
    expect(
      links.every((link) => link.getAttribute("href") === `/tickets/${ticket.id}`),
    ).toBe(true);
  });
  it("offers claim without exposing an unauthorized detail link in the available queue", () => {
    const ticket = seedTickets.find((item) => item.status === "OPEN");
    if (!ticket) throw new Error("Missing OPEN ticket");
    const claim = vi.fn();
    render(
      <MemoryRouter>
        <TicketTable tickets={[ticket]} onClaim={claim} />
      </MemoryRouter>,
    );
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(screen.getAllByText(ticket.title)).toHaveLength(2);
    for (const button of screen.getAllByRole("button", { name: "Claim" })) {
      fireEvent.click(button);
    }
    expect(claim).toHaveBeenCalledTimes(2);
    expect(claim).toHaveBeenCalledWith(ticket);
  });
});
