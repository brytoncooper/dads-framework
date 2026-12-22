/**
 * What: outline buttons sit on the card token, not the page.
 * Why: `--background` is dead concrete; a control must stay white so it reads
 * as a button instead of a hole in the page.
 */
import { describe, expect, it } from "vitest";
import { buttonVariants } from "./button.js";

describe("quiet button variant", () => {
  it("is borderless and fill-free, muted until hover or focus-visible", () => {
    const classes = buttonVariants({ variant: "quiet" }).split(" ");

    expect(classes).toContain("bg-transparent");
    expect(classes).toContain("text-muted-foreground");
    expect(classes).toContain("hover:text-primary");
    expect(classes).toContain("focus-visible:text-primary");
    expect(classes).not.toContain("border");
    expect(classes.some((name) => name.startsWith("border-primary"))).toBe(false);
  });

  it("leaves the default variant unchanged", () => {
    const classes = buttonVariants({}).split(" ");

    expect(classes).toContain("bg-primary");
    expect(classes).toContain("text-primary-foreground");
    expect(classes).toContain("hover:bg-primary-hover");
    expect(classes).not.toContain("text-muted-foreground");
    expect(classes).not.toContain("hover:text-primary");
  });
});

describe("outline button fill", () => {
  it("uses the card surface instead of the page background", () => {
    const classes = buttonVariants({ variant: "outline" });

    expect(classes).toContain("bg-card");
    expect(classes).not.toContain("bg-background");
  });
});
