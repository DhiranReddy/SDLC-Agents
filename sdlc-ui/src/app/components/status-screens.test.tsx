import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ErrorState } from "./status-screens";
import GlobalError from "../global-error";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

it("shows a stable reference in route and root boundaries without logging the raw error", async () => {
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => new Response(JSON.stringify({
    error_id: JSON.parse(String(init?.body)).error_id, request_id: "request",
  }), { status: 202 }));
  vi.stubGlobal("fetch", fetchMock);
  window.localStorage.setItem("sdlc.access_token", "token");
  const error = new Error("private error");
  const view = render(<ErrorState error={error} reset={vi.fn()} homeHref="/" homeLabel="Home" />);
  const reference = (await screen.findByText(/^Reference:/)).textContent;
  view.rerender(<ErrorState error={error} reset={vi.fn()} homeHref="/" homeLabel="Home" />);
  expect(screen.getByText(/^Reference:/).textContent).toBe(reference);
  view.unmount();
  // The root fallback replaces the document, rather than nesting inside a React test div.
  render(<GlobalError error={error} reset={vi.fn()} />, { container: document });
  expect(within(document.body).getByRole("alert")).toBeTruthy();
  await vi.waitFor(() => expect(document.body.textContent).toContain(reference));
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
