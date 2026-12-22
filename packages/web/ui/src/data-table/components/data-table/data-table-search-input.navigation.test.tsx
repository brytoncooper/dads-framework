/**
 * What: the search box on a page whose router holds each new URL back until
 * its list loads, and never shows a navigation that a newer one overtook.
 * Why: the box treats only its newest unanswered write as its own echo, which
 * is safe only under that rule. The router here is a stand-in that keeps the
 * rule, so the box is proven against slow and out-of-order loads without this
 * package depending on a router.
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DATA_TABLE_SEARCH_SETTLE_MS, DataTableSearchInput } from "./data-table-search-input.js";

type Navigation = { readonly term: string; readonly show: () => void };

/** A list page whose every navigation waits until the test finishes its load. */
function openListPage() {
  const navigations: Navigation[] = [];
  const shownTerms: string[] = [""];
  let navigate: (term: string) => void = () => undefined;

  function ListPage() {
    const [term, setTerm] = React.useState("");
    navigate = (next) => {
      navigations.push({
        term: next,
        show: () => {
          shownTerms.push(next);
          setTerm(next);
        },
      });
    };
    return (
      <DataTableSearchInput
        aria-label="Search"
        value={term}
        onCommit={(next) => {
          navigate(next);
        }}
      />
    );
  }
  render(<ListPage />);

  return {
    shownTerms,
    requestedTerms: () => navigations.map(({ term }) => term),
    /** A navigation from outside the box, such as Reset or Back. */
    navigate: (term: string) => {
      navigate(term);
    },
    /** Finishes a load. Only the newest navigation is ever shown. */
    finishLoading: (term: string) => {
      const finished = navigations.findLast((navigation) => navigation.term === term);
      if (finished === undefined) throw new Error(`Nothing asked for "${term}".`);
      if (finished !== navigations.at(-1)) return;
      act(finished.show);
    },
  };
}

function searchBox(): HTMLInputElement {
  return screen.getByRole<HTMLInputElement>("textbox", { name: "Search" });
}

function type(text: string): void {
  fireEvent.change(searchBox(), { target: { value: text } });
}

function settle(): void {
  act(() => {
    vi.advanceTimersByTime(DATA_TABLE_SEARCH_SETTLE_MS);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("DataTableSearchInput while its list loads", () => {
  it.each([false, true])("keeps every typed key while older loads finish (blurred: %s)", (blurs) => {
    const page = openListPage();

    type("Cl");
    settle();
    type("Clear");
    settle();
    if (blurs) fireEvent.blur(searchBox());
    expect(searchBox().value).toBe("Clear");

    page.finishLoading("Cl");
    expect(searchBox().value).toBe("Clear");
    page.finishLoading("Clear");
    expect(searchBox().value).toBe("Clear");
    expect(page.shownTerms).toEqual(["", "Clear"]);
  });

  it("keeps what is typed on while the newest write is still loading", () => {
    const page = openListPage();

    type("pump");
    settle();
    type("pumps");
    page.finishLoading("pump");
    expect(searchBox().value).toBe("pumps");

    settle();
    page.finishLoading("pumps");
    expect(page.shownTerms).toEqual(["", "pump", "pumps"]);
    expect(searchBox().value).toBe("pumps");
  });

  it("follows Reset after typing over a slow load", () => {
    const page = openListPage();

    type("ab");
    settle();
    type("");
    type("ab");
    settle();
    page.finishLoading("ab");
    expect(searchBox().value).toBe("ab");

    page.navigate("");
    page.finishLoading("");
    expect(searchBox().value).toBe("");
    expect(page.requestedTerms()).toEqual(["ab", "", "ab", ""]);
  });

  it("asks again on Enter for a term another navigation overtook", () => {
    const page = openListPage();

    type("valve");
    settle();
    page.navigate("");
    page.finishLoading("");
    fireEvent.keyDown(searchBox(), { key: "Enter" });
    page.finishLoading("valve");

    expect(searchBox().value).toBe("valve");
    expect(page.shownTerms.at(-1)).toBe("valve");
  });
});
