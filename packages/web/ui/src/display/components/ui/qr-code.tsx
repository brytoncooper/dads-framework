import { QRCodeSVG } from "qrcode.react";

import { cn } from "../../../elements/index.js";

/**
 * A QR code for `value`, drawn as SVG in the foreground colour on a white
 * quiet zone (a camera needs the light margin, in either theme). The
 * caller names what scanning it does in `label`, which screen readers
 * read in place of the picture.
 */
function QrCode({
  value,
  label,
  size = 176,
  className,
}: {
  readonly value: string;
  readonly label: string;
  /** The code's width and height, in CSS pixels. */
  readonly size?: number;
  readonly className?: string;
}) {
  return (
    <div
      data-slot="qr-code"
      role="img"
      aria-label={label}
      className={cn("rounded-md bg-white p-2 text-black", className)}
    >
      <QRCodeSVG value={value} size={size} level="M" bgColor="transparent" fgColor="currentColor" aria-hidden />
    </div>
  );
}

export { QrCode };
