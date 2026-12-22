/**
 * What: InputOTP renders one real text input displayed as a row of card-surface
 * slots grouped around optional separators, updating slots as digits are entered.
 * Why: one-time-code entry must preserve native input paste, autofill, and
 * keyboard behavior while keeping slot presentation aligned with other fields.
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { InputOTP, InputOTPGroup, InputOTPSeparator, InputOTPSlot } from "./input-otp.js";

class ResizeObserverStub {
  observe(): undefined {
    return undefined;
  }
  unobserve(): undefined {
    return undefined;
  }
  disconnect(): undefined {
    return undefined;
  }
}

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
});
afterEach(cleanup);
afterAll(() => {
  vi.unstubAllGlobals();
});

function VerificationCodeField({
  initial = "",
  disabled = false,
  onChange,
}: {
  readonly initial?: string;
  readonly disabled?: boolean;
  readonly onChange?: (value: string) => void;
}) {
  const [value, setValue] = React.useState(initial);
  return (
    <InputOTP
      maxLength={6}
      value={value}
      disabled={disabled}
      aria-label="Verification code"
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
    >
      <InputOTPGroup>
        <InputOTPSlot index={0} />
        <InputOTPSlot index={1} />
        <InputOTPSlot index={2} />
      </InputOTPGroup>
      <InputOTPSeparator />
      <InputOTPGroup>
        <InputOTPSlot index={3} />
        <InputOTPSlot index={4} />
        <InputOTPSlot index={5} />
      </InputOTPGroup>
    </InputOTP>
  );
}

describe("InputOTP", () => {
  it("renders slots, groups, and separator over one real input", () => {
    const { container } = render(<VerificationCodeField initial="123456" />);

    const input = screen.getByRole("textbox", { name: "Verification code" });
    expect(input.getAttribute("data-slot")).toBe("input-otp");
    expect(container.querySelectorAll('[data-slot="input-otp-group"]')).toHaveLength(2);
    expect(screen.getByRole("separator").getAttribute("data-slot")).toBe("input-otp-separator");

    const slots = [...container.querySelectorAll('[data-slot="input-otp-slot"]')];
    expect(slots).toHaveLength(6);
    expect(slots.map((slot) => slot.textContent)).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(slots[0]?.className).toContain("bg-card");
    expect(slots[0]?.className).toContain("motion-reduce:transition-none");
  });

  it("updates slot characters when the input value changes", () => {
    const onChange = vi.fn();
    const { container } = render(<VerificationCodeField onChange={onChange} />);

    fireEvent.change(screen.getByRole("textbox", { name: "Verification code" }), {
      target: { value: "4829" },
    });

    expect(onChange).toHaveBeenLastCalledWith("4829");
    const slots = [...container.querySelectorAll('[data-slot="input-otp-slot"]')];
    expect(slots.map((slot) => slot.textContent)).toEqual(["4", "8", "2", "9", "", ""]);
  });

  it("propagates disabled state to the underlying input", () => {
    render(<VerificationCodeField disabled />);

    expect(screen.getByRole("textbox", { name: "Verification code" })).toHaveProperty("disabled", true);
  });

  it("marks the focused empty slot active and renders its fake caret", () => {
    const { container } = render(<VerificationCodeField initial="12" />);
    const input = screen.getByRole("textbox", { name: "Verification code" });

    fireEvent.focus(input);
    fireEvent.select(input, { target: { selectionStart: 2, selectionEnd: 2 } });

    const slots = [...container.querySelectorAll('[data-slot="input-otp-slot"]')];
    expect(slots[2]?.getAttribute("data-active")).toBe("true");
    expect(slots[0]?.getAttribute("data-active")).toBe("false");
    expect(slots[2]?.querySelector(".animate-pulse")).not.toBeNull();
    expect(slots[0]?.querySelector(".animate-pulse")).toBeNull();
  });
});
