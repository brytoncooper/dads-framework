/**
 * What: QrCode draws an SVG QR code on a white quiet zone with a screen-reader
 * label on its outer image container.
 * Why: cameras need a light margin in every theme, and assistive technology
 * needs the purpose of scanning the code rather than raw SVG paths.
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { QrCode } from "./qr-code.js";

afterEach(cleanup);

describe("QrCode", () => {
  it("renders a labelled image container with a white quiet zone and hidden SVG", () => {
    render(
      <QrCode value="otpauth://totp/Example:user@example.com?secret=JBSWY3DPEHPK3PXP" label="Authenticator QR code" />,
    );

    const image = screen.getByRole("img", { name: "Authenticator QR code" });
    expect(image.getAttribute("data-slot")).toBe("qr-code");
    expect(image.className).toContain("bg-white");
    expect(image.className).toContain("text-black");

    const svg = image.querySelector("svg");
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute("aria-hidden")).toBe("true");
    expect(svg?.getAttribute("width")).toBe("176");
    expect(svg?.getAttribute("height")).toBe("176");
  });

  it("applies custom size and className", () => {
    render(<QrCode value="https://example.com" label="Pairing code" size={240} className="self-center" />);

    const image = screen.getByRole("img", { name: "Pairing code" });
    expect(image.className).toContain("self-center");

    const svg = image.querySelector("svg");
    expect(svg?.getAttribute("width")).toBe("240");
    expect(svg?.getAttribute("height")).toBe("240");
  });

  it("encodes exact case-sensitive payloads using currentColor foreground paths", () => {
    const first = render(<QrCode value="OTP://UPPER" label="Upper code" />);
    const upperPaths = [...first.container.querySelectorAll("svg path")].map((path) => ({
      d: path.getAttribute("d"),
      fill: path.getAttribute("fill"),
    }));
    first.unmount();

    const second = render(<QrCode value="otp://upper" label="Lower code" />);
    const lowerPaths = [...second.container.querySelectorAll("svg path")].map((path) => ({
      d: path.getAttribute("d"),
      fill: path.getAttribute("fill"),
    }));

    expect(upperPaths.some((path) => path.fill === "currentColor" && (path.d?.length ?? 0) > 0)).toBe(true);
    expect(upperPaths.map((path) => path.d)).not.toEqual(lowerPaths.map((path) => path.d));
  });
});
